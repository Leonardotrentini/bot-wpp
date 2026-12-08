const express = require("express")
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js")
const {
  mcpAuthMetadataRouter,
  getOAuthProtectedResourceMetadataUrl,
  createOAuthMetadata,
} = require("@modelcontextprotocol/sdk/server/auth/router.js")
const {
  InvalidTokenError,
  InsufficientScopeError,
} = require("@modelcontextprotocol/sdk/server/auth/errors.js")
const {
  mcpOAuthProvider,
  publicBackendUrl,
  mcpScannerResourceUrl,
  mcpResourceUrl,
  isScannerResource,
} = require("../mcp/oauthProvider")
const { createScannerOAuthUiRouter } = require("../mcp/scanner/oauthUi")
const { createScannerMcpServer } = require("../mcp/scanner/createScannerServer")
const {
  isScannerEnabled,
  isScannerEmailAllowed,
  scannerRateLimitPerMin,
} = require("../mcp/scanner/config")
const { assertReadonlyConfigured } = require("../lib/prismaReadonly")
const { prisma } = require("../lib/prisma")

const rateBuckets = new Map()

function readBearerToken(req) {
  const header = String(req.headers.authorization || "")
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : ""
}

function resourceMetadataUrl() {
  return getOAuthProtectedResourceMetadataUrl(mcpScannerResourceUrl())
}

function comparableResource(value) {
  const text = String(value || "")
  const hash = text.indexOf("#")
  return (hash === -1 ? text : text.slice(0, hash)).replace(/\/$/, "")
}

function sameResource(a, b) {
  if (!a || !b) return false
  return comparableResource(a) === comparableResource(b)
}

function jsonRpcError(res, status, message) {
  if (res.headersSent) return
  return res.status(status).json({
    jsonrpc: "2.0",
    error: { code: status === 401 ? -32001 : status === 403 ? -32003 : -32603, message },
    id: null,
  })
}

function wwwAuthenticate(errorCode, message, { scope } = {}) {
  let header = `Bearer error="${errorCode}", error_description="${message}"`
  if (scope) header += `, scope="${scope}"`
  header += `, resource_metadata="${resourceMetadataUrl()}"`
  return header
}

function rateLimited(email) {
  const key = String(email || "unknown").toLowerCase()
  const now = Date.now()
  const windowMs = 60_000
  const limit = scannerRateLimitPerMin()
  let bucket = rateBuckets.get(key)
  if (!bucket || now - bucket.start >= windowMs) {
    bucket = { start: now, count: 0 }
    rateBuckets.set(key, bucket)
  }
  bucket.count += 1
  return bucket.count > limit
}

function requestLog(req, res, next) {
  const start = Date.now()
  const methodName =
    req.body && typeof req.body === "object" ? req.body.method || (Array.isArray(req.body) ? "batch" : null) : null
  res.on("finish", () => {
    console.log(
      JSON.stringify({
        scope: "mcp-scanner",
        method: req.method,
        path: req.originalUrl || req.url,
        rpc: methodName,
        status: res.statusCode,
        ms: Date.now() - start,
        hasAuth: Boolean(readBearerToken(req)),
      }),
    )
  })
  next()
}

async function handleScannerPost(req, res) {
  if (!isScannerEnabled()) {
    return jsonRpcError(res, 503, "Scanner desligado (SCANNER_ENABLED=false).")
  }

  const userId = req.mcpScannerUserId
  const email = req.mcpScannerEmail
  if (!userId || !email) return jsonRpcError(res, 401, "Unauthorized")
  if (!isScannerEmailAllowed(email)) return jsonRpcError(res, 403, "403: e-mail não autorizado no scanner.")
  if (rateLimited(email)) {
    res.setHeader("Retry-After", "60")
    return jsonRpcError(res, 429, "Rate limit: máximo 60 chamadas/min.")
  }

  let server
  try {
    server = createScannerMcpServer({ userId, email })
  } catch (err) {
    console.error("[mcp-scanner] createServer failed:", err?.stack || err?.message || err)
    return jsonRpcError(res, 500, `Falha ao criar servidor MCP: ${err?.message || "erro"}`)
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })

  const cleanup = () => {
    try {
      transport.close()
    } catch {
      /* ignore */
    }
    try {
      server.close()
    } catch {
      /* ignore */
    }
  }
  res.on("close", cleanup)

  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (err) {
    console.error("[mcp-scanner] handle error:", err?.stack || err?.message || err)
    cleanup()
    return jsonRpcError(res, 500, `Internal MCP scanner error: ${err?.message || "erro"}`)
  }
}

function handleStateless(_req, res) {
  return res.status(405).json({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "Method not allowed in stateless MCP mode. Use POST /mcp-scanner.",
    },
    id: null,
  })
}

/**
 * Auth próprio do scanner (não reusa requireBearerAuth com fallback quebrado).
 * Aceita scope mcp-scanner:tools OU mcp:tools, desde que o resource seja o scanner.
 */
async function scannerUserResolver(req, res, next) {
  if (!isScannerEnabled()) {
    return res.status(503).json({
      error: "SCANNER_DISABLED",
      message: "Scanner desligado (SCANNER_ENABLED=false).",
    })
  }

  const allowStatic = ["1", "true", "yes"].includes(
    String(process.env.MCP_SCANNER_ALLOW_STATIC_TOKEN || process.env.MCP_ALLOW_STATIC_TOKEN || "").toLowerCase(),
  )
  if (allowStatic) {
    const expected = String(process.env.MCP_SCANNER_TOKEN || process.env.MCP_TOKEN || "").trim()
    const userId = String(process.env.MCP_SCANNER_USER_ID || process.env.MCP_USER_ID || "").trim()
    const token = readBearerToken(req)
    if (expected && userId && token && token === expected) {
      try {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true } })
        if (!user || !isScannerEmailAllowed(user.email)) {
          return res.status(403).json({ error: "FORBIDDEN", message: "403: e-mail não autorizado no scanner." })
        }
        req.mcpScannerUserId = user.id
        req.mcpScannerEmail = user.email
        return next()
      } catch (e) {
        return next(e)
      }
    }
  }

  try {
    const token = readBearerToken(req)
    if (!token) throw new InvalidTokenError("Missing Authorization header")

    const authInfo = await mcpOAuthProvider.verifyAccessToken(token)
    const tokenResource = authInfo.resource ? String(authInfo.resource.href || authInfo.resource) : null
    const scannerUrl = mcpScannerResourceUrl()
    const crmUrl = mcpResourceUrl()

    // Token do MCP antigo (resource=/mcp) não vale no scanner
    if (tokenResource && sameResource(tokenResource, crmUrl)) {
      throw new InvalidTokenError("Token was not issued for this resource")
    }
    // Se tem resource, deve ser o scanner
    if (tokenResource && !isScannerResource(tokenResource) && !sameResource(tokenResource, scannerUrl)) {
      throw new InvalidTokenError("Token was not issued for this resource")
    }
    // Token sem resource: só aceita se tiver scope do scanner (legado)
    const scopes = Array.isArray(authInfo.scopes) ? authInfo.scopes : []
    const hasScannerScope = scopes.includes("mcp-scanner:tools")
    const hasMcpScope = scopes.includes("mcp:tools")
    if (!hasScannerScope && !hasMcpScope) {
      throw new InsufficientScopeError("Insufficient scope")
    }
    if (!tokenResource && !hasScannerScope) {
      throw new InvalidTokenError("Token was not issued for this resource")
    }

    req.auth = authInfo
    const userId = authInfo?.extra?.userId
    if (!userId) {
      res.setHeader("WWW-Authenticate", wwwAuthenticate("invalid_token", "Token sem userId"))
      return res.status(401).json({ error: "UNAUTHORIZED", message: "Token OAuth sem usuário." })
    }
    const user = await prisma.user.findUnique({
      where: { id: String(userId) },
      select: { id: true, email: true },
    })
    if (!user || !isScannerEmailAllowed(user.email)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "403: e-mail não autorizado no scanner." })
    }
    req.mcpScannerUserId = user.id
    req.mcpScannerEmail = user.email
    return next()
  } catch (error) {
    if (error instanceof InvalidTokenError) {
      res.setHeader("WWW-Authenticate", wwwAuthenticate(error.errorCode || "invalid_token", error.message, { scope: "mcp-scanner:tools" }))
      return res.status(401).json(error.toResponseObject ? error.toResponseObject() : { error: "invalid_token", error_description: error.message })
    }
    if (error instanceof InsufficientScopeError) {
      res.setHeader(
        "WWW-Authenticate",
        wwwAuthenticate(error.errorCode || "insufficient_scope", error.message, { scope: "mcp-scanner:tools" }),
      )
      return res.status(403).json(error.toResponseObject ? error.toResponseObject() : { error: "insufficient_scope", error_description: error.message })
    }
    console.error("[mcp-scanner] auth error:", error?.stack || error?.message || error)
    return next(error)
  }
}

function createMcpScannerRouter() {
  assertReadonlyConfigured()

  const router = express.Router()
  router.use(requestLog)
  router.use(scannerUserResolver)
  router.post("/", handleScannerPost)
  router.get("/", handleStateless)
  router.delete("/", handleStateless)
  return router
}

function tryCreateMcpScannerRouter() {
  try {
    return createMcpScannerRouter()
  } catch (err) {
    console.error("[mcp-scanner] não montado:", err?.message || err)
    const router = express.Router()
    router.use((_req, res) => {
      res.status(503).json({
        error: "SCANNER_NOT_READY",
        message: err?.message || "Scanner indisponível",
        code: err?.code || "SCANNER_ERROR",
      })
    })
    return router
  }
}

function mountMcpScannerOAuth(app) {
  const issuerUrl = new URL(publicBackendUrl())
  const resourceServerUrl = mcpScannerResourceUrl()

  // Só metadata do resource scanner — NÃO remonta /authorize /token /register
  // (o AS único já está em mountMcpOAuth, com scopes_supported incluindo mcp-scanner:tools)
  const oauthMetadata = createOAuthMetadata({
    provider: mcpOAuthProvider,
    issuerUrl,
    baseUrl: issuerUrl,
    scopesSupported: ["mcp:tools", "mcp-scanner:tools"],
  })

  app.use(
    mcpAuthMetadataRouter({
      oauthMetadata,
      resourceServerUrl,
      scopesSupported: ["mcp-scanner:tools", "mcp:tools"],
      resourceName: "Vesto CRM Scanner",
    }),
  )

  app.use("/mcp-scanner/oauth", createScannerOAuthUiRouter())
}

module.exports = {
  createMcpScannerRouter,
  tryCreateMcpScannerRouter,
  mountMcpScannerOAuth,
  resourceMetadataUrl,
}

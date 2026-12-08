const express = require("express")
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js")
const { requireBearerAuth } = require("@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js")
const {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} = require("@modelcontextprotocol/sdk/server/auth/router.js")
const {
  mcpOAuthProvider,
  publicBackendUrl,
  mcpScannerResourceUrl,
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

function jsonRpcError(res, status, message) {
  if (res.headersSent) return
  return res.status(status).json({
    jsonrpc: "2.0",
    error: { code: status === 401 ? -32001 : status === 403 ? -32003 : -32603, message },
    id: null,
  })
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

  const server = createScannerMcpServer({ userId, email })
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
    console.error("[mcp-scanner] handle error:", err?.message || err)
    cleanup()
    return jsonRpcError(res, 500, "Internal MCP scanner error")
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

function scannerUserResolver(req, res, next) {
  if (!isScannerEnabled()) {
    return res.status(503).json({
      error: "SCANNER_DISABLED",
      message: "Scanner desligado (SCANNER_ENABLED=false).",
    })
  }

  // Static token opcional só se e-mail allowlist do user MCP_USER_ID
  const allowStatic = ["1", "true", "yes"].includes(
    String(process.env.MCP_SCANNER_ALLOW_STATIC_TOKEN || process.env.MCP_ALLOW_STATIC_TOKEN || "").toLowerCase(),
  )
  if (allowStatic) {
    const expected = String(process.env.MCP_SCANNER_TOKEN || process.env.MCP_TOKEN || "").trim()
    const userId = String(process.env.MCP_SCANNER_USER_ID || process.env.MCP_USER_ID || "").trim()
    const token = readBearerToken(req)
    if (expected && userId && token && token === expected) {
      return prisma.user
        .findUnique({ where: { id: userId }, select: { id: true, email: true } })
        .then((user) => {
          if (!user || !isScannerEmailAllowed(user.email)) {
            return res.status(403).json({ error: "FORBIDDEN", message: "403: e-mail não autorizado no scanner." })
          }
          req.mcpScannerUserId = user.id
          req.mcpScannerEmail = user.email
          return next()
        })
        .catch(next)
    }
  }

  return requireBearerAuth({
    verifier: mcpOAuthProvider,
    requiredScopes: ["mcp-scanner:tools"],
    resourceMetadataUrl: resourceMetadataUrl(),
    expectedResource: mcpScannerResourceUrl(),
  })(req, res, async (err) => {
    // Aceita também scope mcp:tools se o resource for o scanner (clientes que pedem só mcp:tools)
    if (err) {
      return requireBearerAuth({
        verifier: mcpOAuthProvider,
        requiredScopes: ["mcp:tools"],
        resourceMetadataUrl: resourceMetadataUrl(),
        expectedResource: mcpScannerResourceUrl(),
      })(req, res, async (err2) => {
        if (err2) return next(err2)
        return finishOAuth(req, res, next)
      })
    }
    return finishOAuth(req, res, next)
  })
}

async function finishOAuth(req, res, next) {
  try {
    const userId = req.auth?.extra?.userId
    if (!userId) {
      res.setHeader(
        "WWW-Authenticate",
        `Bearer error="invalid_token", error_description="Token sem userId", resource_metadata="${resourceMetadataUrl()}"`,
      )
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
  } catch (e) {
    return next(e)
  }
}

function createMcpScannerRouter() {
  // Falha explícita na criação do router se readonly não estiver configurado
  assertReadonlyConfigured()

  const router = express.Router()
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

  // Metadata do resource scanner (AS já montado pelo MCP principal; reforça resource próprio)
  app.use(
    mcpAuthRouter({
      provider: mcpOAuthProvider,
      issuerUrl,
      baseUrl: issuerUrl,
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

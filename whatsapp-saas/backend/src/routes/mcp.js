const express = require("express")
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js")
const { requireBearerAuth } = require("@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js")
const {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} = require("@modelcontextprotocol/sdk/server/auth/router.js")
const { createCrmMcpServer } = require("../mcp/createServer")
const { createSdrMcpServer } = require("../mcp/createSdrServer")
const { resolveMusePrincipal, museRateLimited } = require("../mcp/agentAuth")
const {
  mcpOAuthProvider,
  publicBackendUrl,
  mcpResourceUrl,
} = require("../mcp/oauthProvider")
const { createMcpOAuthUiRouter } = require("../mcp/oauthUi")

function readBearerToken(req) {
  const header = String(req.headers.authorization || "")
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : ""
}

function staticTokenEnabled() {
  const raw = String(process.env.MCP_ALLOW_STATIC_TOKEN || "").toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes"
}

function tryStaticToken(req) {
  if (!staticTokenEnabled()) return null
  const expected = String(process.env.MCP_TOKEN || "").trim()
  const userId = String(process.env.MCP_USER_ID || "").trim()
  if (!expected || !userId) return null
  const token = readBearerToken(req)
  if (!token || token !== expected) return null
  return userId
}

function resourceMetadataUrl() {
  return getOAuthProtectedResourceMetadataUrl(mcpResourceUrl())
}

function jsonRpcError(res, status, message) {
  if (res.headersSent) return
  return res.status(status).json({
    jsonrpc: "2.0",
    error: { code: status === 401 ? -32001 : -32603, message },
    id: null,
  })
}

async function handleMcpPost(req, res) {
  const userId = req.mcpUserId
  const agent = req.mcpAgent
  if (!userId && !agent) {
    return jsonRpcError(res, 401, "Unauthorized")
  }

  const server = agent ? createSdrMcpServer(agent) : createCrmMcpServer(userId)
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
    console.error("[mcp] handle error:", err?.message || err)
    cleanup()
    return jsonRpcError(res, 500, "Internal MCP server error")
  }
}

async function handleMcpStatelessGetDelete(_req, res) {
  return res.status(405).json({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "Method not allowed in stateless MCP mode. Use POST /mcp.",
    },
    id: null,
  })
}

function mcpUserResolver(req, res, next) {
  const musePrincipal = resolveMusePrincipal(readBearerToken(req))
  if (musePrincipal) {
    if (museRateLimited(musePrincipal.tokenFingerprint)) {
      res.setHeader("Retry-After", "60")
      return res.status(429).json({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Rate limit excedido. Tente novamente em 60s." },
        id: null,
      })
    }
    req.mcpAgent = musePrincipal
    req.mcpAuthMode = "muse"
    return next()
  }

  const staticUserId = tryStaticToken(req)
  if (staticUserId) {
    req.mcpUserId = staticUserId
    req.mcpAuthMode = "static"
    return next()
  }

  // OAuth Bearer via SDK middleware
  return requireBearerAuth({
    verifier: mcpOAuthProvider,
    requiredScopes: ["mcp:tools"],
    resourceMetadataUrl: resourceMetadataUrl(),
    expectedResource: mcpResourceUrl(),
  })(req, res, (err) => {
    if (err) return next(err)
    const userId = req.auth?.extra?.userId
    if (!userId) {
      res.setHeader(
        "WWW-Authenticate",
        `Bearer error="invalid_token", error_description="Token sem userId", resource_metadata="${resourceMetadataUrl()}"`,
      )
      return res.status(401).json({
        error: "UNAUTHORIZED",
        message: "Token OAuth sem usuário vinculado.",
      })
    }
    req.mcpUserId = String(userId)
    req.mcpAuthMode = "oauth"
    return next()
  })
}

function createMcpRouter() {
  const router = express.Router()
  router.use(mcpUserResolver)
  router.post("/", handleMcpPost)
  router.get("/", handleMcpStatelessGetDelete)
  router.delete("/", handleMcpStatelessGetDelete)
  return router
}

function mountMcpOAuth(app) {
  const issuerUrl = new URL(publicBackendUrl())
  const resourceServerUrl = mcpResourceUrl()

  app.use(
    mcpAuthRouter({
      provider: mcpOAuthProvider,
      issuerUrl,
      baseUrl: issuerUrl,
      resourceServerUrl,
      // Inclui scope do scanner no AS único (Claude descobre via /.well-known/oauth-authorization-server)
      scopesSupported: ["mcp:tools", "mcp-scanner:tools"],
      resourceName: "Vesto CRM MCP",
    }),
  )

  app.use("/mcp/oauth", createMcpOAuthUiRouter())
}

module.exports = {
  createMcpRouter,
  mountMcpOAuth,
  resourceMetadataUrl,
}

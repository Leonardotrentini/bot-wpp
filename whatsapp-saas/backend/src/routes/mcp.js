const express = require("express")
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js")
const { createCrmMcpServer } = require("../mcp/createServer")

function readBearerToken(req) {
  const header = String(req.headers.authorization || "")
  const match = header.match(/^Bearer\s+(.+)$/i)
  return match ? match[1].trim() : ""
}

function mcpAuth(req, res, next) {
  const expected = String(process.env.MCP_TOKEN || "").trim()
  const userId = String(process.env.MCP_USER_ID || "").trim()

  if (!expected || !userId) {
    return res.status(503).json({
      error: "MCP_NOT_CONFIGURED",
      message: "Defina MCP_TOKEN e MCP_USER_ID no ambiente do backend.",
    })
  }

  const token = readBearerToken(req)
  if (!token || token !== expected) {
    return res.status(401).json({
      error: "UNAUTHORIZED",
      message: "Authorization Bearer MCP_TOKEN inválido ou ausente.",
    })
  }

  req.mcpUserId = userId
  return next()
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
  const server = createCrmMcpServer(userId)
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
  // Modo stateless: sem sessão SSE persistente.
  return res.status(405).json({
    jsonrpc: "2.0",
    error: {
      code: -32000,
      message: "Method not allowed in stateless MCP mode. Use POST /mcp.",
    },
    id: null,
  })
}

function createMcpRouter() {
  const router = express.Router()
  router.use(mcpAuth)
  router.post("/", handleMcpPost)
  router.get("/", handleMcpStatelessGetDelete)
  router.delete("/", handleMcpStatelessGetDelete)
  return router
}

module.exports = { createMcpRouter, mcpAuth }

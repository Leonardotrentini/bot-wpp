#!/usr/bin/env node
/**
 * Smoke test do MCP via Streamable HTTP com o token do Muse (somente leitura).
 * Uso: node scripts/mcp-muse-smoke.js [url] [tool] [argsJson]
 *   url   padrão: MCP_URL ou https://backend-production-7a466.up.railway.app/mcp
 *   token: MCP_MUSE_TOKEN ou arquivo MCP_MUSE_TOKEN_FILE (padrão ~/.vesto-mcp/muse-token.txt)
 */
const fs = require("fs")
const os = require("os")
const path = require("path")

const url = process.argv[2] || process.env.MCP_URL || "https://backend-production-7a466.up.railway.app/mcp"
const toolName = process.argv[3] || "listar_leads"
const toolArgs = process.argv[4] ? JSON.parse(process.argv[4]) : { limite: 3 }
const tokenFile = process.env.MCP_MUSE_TOKEN_FILE || path.join(os.homedir(), ".vesto-mcp", "muse-token.txt")
const token = (process.env.MCP_MUSE_TOKEN || fs.readFileSync(tokenFile, "utf8")).trim()

const PROTOCOL = "2025-11-25"
let nextId = 1

async function rpc(method, params, { notification = false } = {}) {
  const body = { jsonrpc: "2.0", method, ...(params ? { params } : {}) }
  if (!notification) body.id = nextId++
  const res = await fetch(url, {
    method: "POST",
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL,
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    const dataLine = text.split("\n").find((l) => l.startsWith("data:"))
    json = dataLine ? JSON.parse(dataLine.slice(5)) : null
  }
  return { status: res.status, sessionId: res.headers.get("mcp-session-id"), json }
}

;(async () => {
  const init = await rpc("initialize", {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: "muse-smoke", version: "1.0.0" },
  })
  console.log("initialize:", init.status, "protocolVersion=", init.json?.result?.protocolVersion, "server=", init.json?.result?.serverInfo?.name)
  if (init.status !== 200) {
    console.log(JSON.stringify(init.json))
    process.exit(1)
  }

  const notif = await rpc("notifications/initialized", undefined, { notification: true })
  console.log("notifications/initialized:", notif.status)

  const list = await rpc("tools/list", {})
  const tools = list.json?.result?.tools || []
  console.log("tools/list:", list.status, `${tools.length} tools`)
  for (const t of tools) {
    console.log(`  - ${t.name} readOnly=${t.annotations?.readOnlyHint} params=${Object.keys(t.inputSchema?.properties || {}).join(",")}`)
  }

  const call = await rpc("tools/call", { name: toolName, arguments: toolArgs })
  const result = call.json?.result
  console.log(`tools/call ${toolName}:`, call.status, "isError=", Boolean(result?.isError))
  const text = result?.content?.[0]?.text || JSON.stringify(call.json)
  console.log(text.length > 3000 ? `${text.slice(0, 3000)}\n...[truncado]` : text)
})().catch((err) => {
  console.error("Falha:", err?.message || err)
  process.exit(1)
})

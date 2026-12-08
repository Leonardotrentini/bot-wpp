/**
 * E2E OAuth + MCP do scanner (register → authorize simulado → token → initialize → tools/list).
 * Uso:
 *   DATABASE_URL=... BACKEND_PUBLIC_URL=https://backend-production-7a466.up.railway.app \
 *     node scripts/_e2e-mcp-scanner-oauth.js
 */
const crypto = require("crypto")
const { PrismaClient } = require("@prisma/client")

const BASE = String(process.env.BACKEND_PUBLIC_URL || "https://backend-production-7a466.up.railway.app").replace(
  /\/+$/,
  "",
)
const RESOURCE = `${BASE}/mcp-scanner`
const prisma = new PrismaClient()

function sha256(v) {
  return crypto.createHash("sha256").update(String(v)).digest("hex")
}
function b64url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

async function http(method, path, { headers, body, form } = {}) {
  const url = path.startsWith("http") ? path : `${BASE}${path}`
  const init = { method, headers: { ...(headers || {}) }, redirect: "manual" }
  if (form) {
    init.headers["content-type"] = "application/x-www-form-urlencoded"
    init.body = new URLSearchParams(form).toString()
  } else if (body !== undefined) {
    init.headers["content-type"] = "application/json"
    init.body = typeof body === "string" ? body : JSON.stringify(body)
  }
  const res = await fetch(url, init)
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* ignore */
  }
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), text, json }
}

async function main() {
  console.log("=== discovery ===")
  const prm = await http("GET", "/.well-known/oauth-protected-resource/mcp-scanner")
  console.log("PRM", prm.status, JSON.stringify(prm.json))
  const as = await http("GET", "/.well-known/oauth-authorization-server")
  console.log("AS scopes", as.json?.scopes_supported)

  console.log("\n=== register ===")
  const reg = await http("POST", "/register", {
    body: {
      client_name: "scanner-e2e",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  })
  console.log("register", reg.status, reg.json?.client_id)
  if (reg.status !== 201) throw new Error(`register failed: ${reg.text}`)
  const clientId = reg.json.client_id

  const user = await prisma.user.findFirst({
    where: { email: { equals: "vestocooficial@gmail.com", mode: "insensitive" } },
    select: { id: true, email: true },
  })
  if (!user) throw new Error("vestocooficial user not found")

  const verifier = b64url(crypto.randomBytes(32))
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest())
  const code = b64url(crypto.randomBytes(32))
  await prisma.mcpOAuthAuthCode.create({
    data: {
      code,
      clientId,
      userId: user.id,
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: challenge,
      scopes: ["mcp-scanner:tools", "mcp:tools"],
      resource: RESOURCE,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
  })

  console.log("\n=== token ===")
  const tok = await http("POST", "/token", {
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      client_id: clientId,
      code_verifier: verifier,
      resource: RESOURCE,
    },
  })
  console.log("token", tok.status, {
    scope: tok.json?.scope,
    expires_in: tok.json?.expires_in,
    has_access: Boolean(tok.json?.access_token),
  })
  if (tok.status !== 200) throw new Error(`token failed: ${tok.text}`)
  const access = tok.json.access_token

  // Confirma resource no DB
  const row = await prisma.mcpOAuthToken.findUnique({
    where: { accessTokenHash: sha256(access) },
    select: { resource: true, scopes: true },
  })
  console.log("token_db", row)

  console.log("\n=== initialize ===")
  const init = await http("POST", "/mcp-scanner", {
    headers: {
      Authorization: `Bearer ${access}`,
      Accept: "application/json, text/event-stream",
    },
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "scanner-e2e", version: "1.0.0" },
      },
    },
  })
  console.log("initialize", init.status, init.text.slice(0, 500))

  console.log("\n=== notifications/initialized ===")
  const noti = await http("POST", "/mcp-scanner", {
    headers: {
      Authorization: `Bearer ${access}`,
      Accept: "application/json, text/event-stream",
    },
    body: { jsonrpc: "2.0", method: "notifications/initialized" },
  })
  console.log("initialized_notification", noti.status, noti.text.slice(0, 200))

  console.log("\n=== tools/list ===")
  const tools = await http("POST", "/mcp-scanner", {
    headers: {
      Authorization: `Bearer ${access}`,
      Accept: "application/json, text/event-stream",
    },
    body: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
  })
  console.log("tools/list", tools.status)
  const names = (tools.json?.result?.tools || []).map((t) => t.name)
  console.log("tools", names.length, names)
  if (tools.json?.error) console.log("rpc_error", tools.json.error)
  if (tools.status !== 200 || !names.length) throw new Error("tools/list failed")

  console.log("\n=== 401 WWW-Authenticate check ===")
  const unauth = await http("POST", "/mcp-scanner", {
    body: { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
  })
  console.log("unauth", unauth.status, unauth.headers["www-authenticate"])

  console.log("\nOK")
}

main()
  .catch((e) => {
    console.error("FAIL", e)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })

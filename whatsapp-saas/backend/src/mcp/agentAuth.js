/**
 * Tokens de agentes externos (Muse) para o MCP.
 * Só o SHA-256 do token fica no ambiente; o token em si nunca é armazenado nem logado.
 *
 * MCP_MUSE_TOKEN_SHA256  hash(es) hex separados por vírgula (permite rotação sem downtime)
 * MCP_MUSE_CLIENT_IDS    userIds (contas do CRM) que o Muse pode acessar, separados por vírgula
 * MCP_MUSE_DISABLED      "true" desliga o acesso do Muse imediatamente
 */

const crypto = require("crypto")

const RATE_WINDOW_MS = 60_000
const RATE_MAX = Math.max(10, Number(process.env.MCP_MUSE_RATE_PER_MIN || 120))
const rateBuckets = new Map()

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex")
}

function splitList(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
}

function isTruthy(raw) {
  const v = String(raw || "").toLowerCase()
  return v === "1" || v === "true" || v === "yes"
}

function museConfig() {
  const hashes = splitList(process.env.MCP_MUSE_TOKEN_SHA256)
    .map((h) => h.toLowerCase())
    .filter((h) => /^[a-f0-9]{64}$/.test(h))
  const clientIds = splitList(process.env.MCP_MUSE_CLIENT_IDS)
  const enabled = !isTruthy(process.env.MCP_MUSE_DISABLED) && hashes.length > 0 && clientIds.length > 0
  return { enabled, hashes, clientIds }
}

function timingSafeHexEqual(a, b) {
  const ba = Buffer.from(a, "hex")
  const bb = Buffer.from(b, "hex")
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb)
}

/** Retorna o principal do Muse se o Bearer bater com algum hash configurado; senão null. */
function resolveMusePrincipal(bearerToken) {
  if (!bearerToken) return null
  const cfg = museConfig()
  if (!cfg.enabled) return null
  const hash = sha256Hex(bearerToken)
  const match = cfg.hashes.find((h) => timingSafeHexEqual(h, hash))
  if (!match) return null
  return {
    agent: "muse",
    tokenFingerprint: match.slice(0, 8),
    clientIds: cfg.clientIds,
  }
}

function museRateLimited(fingerprint) {
  const now = Date.now()
  const bucket = rateBuckets.get(fingerprint)
  if (!bucket || now - bucket.start >= RATE_WINDOW_MS) {
    rateBuckets.set(fingerprint, { start: now, count: 1 })
    return false
  }
  bucket.count += 1
  return bucket.count > RATE_MAX
}

module.exports = { resolveMusePrincipal, museRateLimited, sha256Hex }

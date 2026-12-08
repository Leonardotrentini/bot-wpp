const { prisma } = require("../../lib/prisma")

/**
 * Grava um ScannerAccessLog por chamada.
 * Usa o Prisma normal (escrita de auditoria) — não o readonly.
 * params não devem conter corpo de mensagem.
 */
async function logScannerAccess({
  actorEmail,
  actorUserId,
  tool,
  accountId,
  params,
  resultCount,
}) {
  const safeParams = sanitizeParams(params)
  try {
    await prisma.scannerAccessLog.create({
      data: {
        actorEmail: String(actorEmail || "").toLowerCase(),
        actorUserId: actorUserId || null,
        tool: String(tool || ""),
        accountId: accountId || null,
        paramsJson: safeParams,
        resultCount: Number.isFinite(resultCount) ? Math.max(0, Math.floor(resultCount)) : 0,
      },
    })
  } catch (err) {
    console.error("[mcp-scanner] access log failed:", err?.message || err)
  }
}

const BLOCKED_PARAM_KEYS = new Set([
  "texto",
  "text",
  "body",
  "mensagem",
  "message",
  "conteudo",
  "content",
  "transcricao",
  "password",
  "senha",
  "token",
])

function sanitizeParams(params) {
  if (!params || typeof params !== "object") return null
  const out = {}
  for (const [k, v] of Object.entries(params)) {
    const key = String(k)
    if (BLOCKED_PARAM_KEYS.has(key.toLowerCase())) {
      out[key] = "[omitido]"
      continue
    }
    if (v == null) {
      out[key] = v
      continue
    }
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[key] = typeof v === "string" && v.length > 200 ? `${v.slice(0, 200)}…` : v
      continue
    }
    if (Array.isArray(v)) {
      out[key] = { tipo: "array", length: v.length }
      continue
    }
    if (typeof v === "object") {
      out[key] = { tipo: "objeto", keys: Object.keys(v).slice(0, 20) }
    }
  }
  return out
}

module.exports = { logScannerAccess, sanitizeParams }

const jwt = require("jsonwebtoken")
const { prisma } = require("./prisma")
const { loadAuthContext, resolveDataScope } = require("./orgScope")
const { can } = require("./adminPermissions")

const IMPERSONATION_TTL = "8h"
const SEEN_INTERVAL_MS = 10 * 60 * 1000
const lastSeenWrites = new Map()

async function signToken(user, { impersonation } = {}) {
  const orgCtx = await loadAuthContext(user.id)
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      orgId: orgCtx.orgId,
      orgRole: orgCtx.orgRole,
      ...(impersonation ? { imp: impersonation.adminId, impMode: impersonation.mode } : {}),
    },
    process.env.JWT_SECRET,
    { expiresIn: impersonation ? IMPERSONATION_TTL : "7d" },
  )
}

/** Conta ou empresa suspensa pelo admin. */
function isSuspended(dataScope) {
  return Boolean(dataScope?.userSuspendedAt || dataScope?.organization?.suspendedAt)
}

async function isUserSuspended(userId) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { suspendedAt: true, organizationMember: { select: { organization: { select: { suspendedAt: true } } } } },
  })
  return !u || Boolean(u.suspendedAt || u.organizationMember?.organization?.suspendedAt)
}

/** "Último acesso": no máximo uma gravação por usuário a cada 10 min, sem segurar a requisição. */
function touchLastSeen(userId) {
  const now = Date.now()
  if (now - (lastSeenWrites.get(userId) || 0) < SEEN_INTERVAL_MS) return
  lastSeenWrites.set(userId, now)
  prisma.user
    .updateMany({ where: { id: userId }, data: { lastSeenAt: new Date(now) } })
    .catch((err) => console.warn("[auth] lastSeenAt:", err?.message || err))
}

async function authMiddleware(req, res, next) {
  const header = req.headers.authorization || ""
  const token = header.startsWith("Bearer ") ? header.slice(7) : null
  if (!token) return res.status(401).json({ error: "UNAUTHORIZED", message: "Token ausente." })
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET)
    req.user = payload
    if (payload.imp) {
      // Equipe dentro da conta do cliente: revalida o nível a cada chamada (rebaixou, caiu).
      const staff = await prisma.user.findUnique({
        where: { id: payload.imp },
        select: { role: true, staffLevel: true, suspendedAt: true },
      })
      const needed = payload.impMode === "full" ? "impersonate.full" : "impersonate.view"
      if (!staff || staff.suspendedAt || !can(staff, needed)) {
        return res.status(401).json({ error: "IMPERSONATION_REVOKED", message: "Seu acesso a esta conta foi encerrado." })
      }
      if (payload.impMode !== "full" && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        return res.status(403).json({ error: "READ_ONLY", message: "Modo somente leitura: você está apenas visualizando esta conta." })
      }
    }
    req.dataScope = await resolveDataScope(payload.sub)
    if (!payload.imp) {
      if (isSuspended(req.dataScope)) {
        return res.status(401).json({ error: "ACCOUNT_SUSPENDED", message: "Acesso suspenso. Fale com o suporte." })
      }
      touchLastSeen(payload.sub)
    }
    return next()
  } catch (err) {
    if (err?.name === "JsonWebTokenError" || err?.name === "TokenExpiredError") {
      return res.status(401).json({ error: "INVALID_TOKEN", message: "Token inválido ou expirado." })
    }
    console.error("[auth] scope:", err)
    return res.status(500).json({ error: "SCOPE_FAILED", message: "Falha ao resolver escopo da empresa." })
  }
}

module.exports = { signToken, authMiddleware, isSuspended, isUserSuspended }

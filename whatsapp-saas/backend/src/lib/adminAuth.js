const jwt = require("jsonwebtoken")
const { prisma } = require("./prisma")
const { can } = require("./adminPermissions")

const STAFF_SELECT = { id: true, name: true, email: true, role: true, staffLevel: true, suspendedAt: true }

/** Membro da equipe ativo (não suspenso) ou null. Sempre lê do banco: rebaixar vale na hora. */
async function loadStaff(userId) {
  if (!userId) return null
  const user = await prisma.user.findUnique({ where: { id: userId }, select: STAFF_SELECT })
  return user && user.role === "ADMIN" && !user.suspendedAt ? user : null
}

function forbidden(res, message = "Seu nível de acesso não permite esta ação.") {
  return res.status(403).json({ error: "FORBIDDEN", message })
}

/** Depois do authMiddleware: exige uma permissão do painel admin. */
function requirePermission(permission) {
  const mw = async (req, res, next) => {
    try {
      // Token de "entrar como cliente" nunca opera o painel admin.
      const staff = req.user?.imp ? null : await loadStaff(req.user.sub)
      if (!staff) return forbidden(res, "Acesso restrito à equipe da plataforma.")
      if (!can(staff, permission)) return forbidden(res)
      req.adminUser = staff
      return next()
    } catch (e) {
      console.error("[admin] permissão:", e?.message || e)
      return res.status(500).json({ error: "INTERNAL_ERROR", message: "Erro ao validar permissões." })
    }
  }
  mw.permission = permission
  return mw
}

/**
 * Equipe direta OU equipe visualizando outra conta (impersonação), sempre com a permissão pedida.
 * Bearer = conta visualizada; header X-Vesto-Admin-Token = JWT da pessoa da equipe.
 */
function requirePermissionOrImpersonation(permission) {
  return async (req, res, next) => {
    try {
      let staff = req.user?.imp ? null : await loadStaff(req.user.sub)
      let impersonating = false
      const adminHeader = req.headers["x-vesto-admin-token"]
      if (!staff && adminHeader && typeof adminHeader === "string") {
        try {
          const payload = jwt.verify(adminHeader, process.env.JWT_SECRET)
          staff = payload.imp ? null : await loadStaff(payload.sub)
          impersonating = Boolean(staff)
        } catch (err) {
          if (err?.name !== "JsonWebTokenError" && err?.name !== "TokenExpiredError") throw err
        }
      }
      if (!staff || !can(staff, permission)) return forbidden(res)
      req.adminUser = staff
      if (impersonating) req.adminImpersonation = true
      return next()
    } catch (e) {
      console.error("[admin] permissão:", e?.message || e)
      return res.status(500).json({ error: "INTERNAL_ERROR", message: "Erro ao validar permissões." })
    }
  }
}

module.exports = { loadStaff, requirePermission, requirePermissionOrImpersonation }

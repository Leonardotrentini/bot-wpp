/** Trilha de auditoria do painel admin. Nunca gravar senha, token ou conteúdo de conversa. */
const { prisma } = require("./prisma")
const { levelOf } = require("./adminPermissions")

/** Só os campos que mudaram: { campo: { de, para } }. */
function diff(before, after) {
  const out = {}
  for (const k of Object.keys(after || {})) {
    const de = before?.[k] ?? null
    const para = after[k] ?? null
    if (String(de) !== String(para)) out[k] = { de, para }
  }
  return out
}

async function writeAudit(req, { action, targetType, targetId, targetLabel, organizationId, detail }) {
  const a = req.adminUser
  return prisma.adminAuditLog.create({
    data: {
      actorId: a.id,
      actorName: a.name || "",
      actorEmail: a.email || "",
      actorLevel: levelOf(a),
      action,
      targetType: targetType || null,
      targetId: targetId || null,
      targetLabel: targetLabel || null,
      organizationId: organizationId || null,
      detail: detail && Object.keys(detail).length ? detail : undefined,
      ip: String(req.ip || "").slice(0, 64) || null,
    },
  })
}

/** Registro após uma ação já concluída: falha aqui não desfaz a ação, mas fica no log do servidor. */
async function audit(req, entry) {
  try {
    await writeAudit(req, entry)
  } catch (err) {
    console.error("[admin-audit] falha ao gravar:", entry?.action, entry?.targetId, err?.message || err)
  }
}

module.exports = { audit, writeAudit, diff }

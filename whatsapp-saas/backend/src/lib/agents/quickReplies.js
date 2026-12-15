/**
 * Atalhos (respostas rápidas) que um agente enxerga: os das contas onde ele roda e, depois, os do OWNER da mesma empresa.
 * Contas fora da empresa do agente são ignoradas, mesmo que apareçam no rascunho.
 */

const limpo = (s) => String(s || "").trim().replace(/^\/+/, "").toLowerCase()

/** Contas onde procurar, na ordem: primeiro as do agente, depois a do dono. */
async function contasDeAtalho(prisma, { organizationId, userIds = [] }) {
  if (!organizationId) return []
  const members = await prisma.organizationMember.findMany({ where: { organizationId }, select: { userId: true, role: true } })
  const proprias = userIds.filter((id) => members.some((m) => m.userId === id))
  const donos = members.filter((m) => m.role === "OWNER").map((m) => m.userId)
  return [...new Set([...proprias, ...donos])]
}

async function listar(prisma, { organizationId, userIds }) {
  const contas = await contasDeAtalho(prisma, { organizationId, userIds })
  if (!contas.length) return []
  const rows = await prisma.crmQuickReply.findMany({ where: { userId: { in: contas } }, select: { id: true, userId: true, shortcut: true, title: true } })
  return rows.sort((a, b) => contas.indexOf(a.userId) - contas.indexOf(b.userId))
}

/** A lista aceita o id (painel) ou o nome do atalho (MCP). */
const permitido = (permitidas = [], q) => permitidas.some((p) => p === q.id || limpo(p) === limpo(q.shortcut))

/** Escolhe o atalho pelo nome; lista já vem com a conta do agente na frente. */
function escolher(quickReplies = [], permitidas = [], nome) {
  const achados = quickReplies.filter((q) => limpo(q.shortcut) === limpo(nome))
  if (!achados.length) return { error: `O atalho "${limpo(nome)}" não existe na conta do agente nem na conta do dono.` }
  const qr = achados.find((q) => permitido(permitidas, q))
  return qr ? { qr } : { error: "Atalho não permitido." }
}

module.exports = { contasDeAtalho, listar, permitido, escolher }

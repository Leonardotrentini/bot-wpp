/**
 * Follow-up do agente v2: toques por estágio, ação do último toque, marcos combinados com o lead,
 * janela de silêncio com distribuição aleatória na abertura, pós-venda.
 *
 * Cada toque é um CrmDelivery kind "agent_fu" (sourceId agent:<id>) com actionPayload descrevendo o toque.
 */

const { stageByKey } = require("./prompt")
const { clampToWindow, unitMs, inHourWindow } = require("./timeutil")

const SOURCE = (agentId) => `agent:${agentId}`

function activeTouches(list) {
  return (list || []).filter((t) => t && t.ativo !== false && Number(t.apos) > 0)
}

/** Sequência que vale para o estágio (pós-venda tem a própria). */
function sequenceFor(config, stageKey) {
  if (config.posVenda?.ativo && config.posVenda.estagio && stageKey === config.posVenda.estagio) {
    return { touches: activeTouches(config.posVenda.toques), ultimo: null, posVenda: true }
  }
  const st = stageByKey(config, stageKey)
  if (!st || st.quemAtua !== "agente" || !st.followUp?.ativo) return { touches: [], ultimo: null, posVenda: false }
  return { touches: activeTouches(st.followUp.toques), ultimo: st.followUp.ultimo || null, posVenda: false }
}

async function cancelTouches(prisma, conversationId, reason, { keepMilestones = true } = {}) {
  const rows = await prisma.crmDelivery.findMany({ where: { conversationId, status: "pending", kind: "agent_fu" }, select: { id: true, actionPayload: true } })
  const ids = rows.filter((r) => !(keepMilestones && r.actionPayload?.marco)).map((r) => r.id)
  if (!ids.length) return 0
  const r = await prisma.crmDelivery.updateMany({ where: { id: { in: ids } }, data: { status: "cancelled", error: reason } })
  return r.count
}

/**
 * Agenda o próximo toque do estágio atual (se houver). Base: último envio do agente (ou agora).
 * Não duplica: se já existe toque pendente (não-marco), não cria outro.
 */
async function scheduleNext(deps, { conv, agent, config, state, from = new Date(), rand = Math.random }) {
  const { prisma } = deps
  const stageKey = state?.stageKey || config.funil.estagioInicial
  const seq = sequenceFor(config, stageKey)
  const idx = Number(state?.fuTouches || 0)
  if (idx >= seq.touches.length) return null
  const pend = await prisma.crmDelivery.findMany({ where: { conversationId: conv.id, status: "pending", kind: "agent_fu" }, select: { id: true, actionPayload: true } })
  if (pend.some((p) => !p.actionPayload?.marco)) return null
  const t = seq.touches[idx]
  const raw = new Date(from.getTime() + unitMs(t.apos, t.unidade))
  const at = clampToWindow(raw, config.followUp.janela, { spreadMin: config.followUp.distribuirMin, tz: config.equipe.timezone, rand })
  const row = await prisma.crmDelivery.create({
    data: {
      userId: conv.userId,
      conversationId: conv.id,
      remoteJid: conv.remoteJid,
      kind: "agent_fu",
      sourceId: SOURCE(agent.id),
      status: "pending",
      scheduledAt: at,
      actionPayload: { stageKey, touchIndex: idx, total: seq.touches.length, angulo: t.angulo, posVenda: seq.posVenda },
    },
  })
  return row
}

/** Marco combinado com o lead ("me chama sexta"). Mantido mesmo se o lead responder antes. */
async function scheduleMilestone(deps, { conv, agent, config, marco, rand = Math.random }) {
  const { prisma } = deps
  const at = clampToWindow(new Date(marco.at), config.followUp.janela, { spreadMin: Math.min(30, config.followUp.distribuirMin), tz: config.equipe.timezone, rand })
  const row = await prisma.crmDelivery.create({
    data: {
      userId: conv.userId,
      conversationId: conv.id,
      remoteJid: conv.remoteJid,
      kind: "agent_fu",
      sourceId: SOURCE(agent.id),
      status: "pending",
      scheduledAt: at,
      actionPayload: { marco: true, motivo: marco.motivo, data: marco.data },
    },
  })
  const st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conv.id } })
  const marcos = [...(st?.marcos || []), { ...marco, deliveryId: row.id }].slice(-10)
  await prisma.crmAiAgentConvState.updateMany({ where: { conversationId: conv.id }, data: { marcos } })
  return row
}

/** Ação do último toque: muda estágio / tags / etapa. Devolve a chave do novo estágio (ou null). */
async function applyLastTouch(deps, { conv, agent, config, state, ultimo }) {
  if (!ultimo) return null
  const ops = require("./crmOps")
  for (const t of ultimo.addTags || []) await ops.addTag(deps, conv, t, { agentId: agent.id })
  if (ultimo.etapaId) await ops.moveKanban(deps, conv, ultimo.etapaId, { agentId: agent.id, motivo: "último follow-up sem resposta" })
  if (ultimo.estagio) {
    const next = stageByKey(config, ultimo.estagio)
    const prev = stageByKey(config, state.stageKey)
    if (next) {
      await ops.applyStage(deps, conv, { prev, next, agentId: agent.id, motivo: "último follow-up sem resposta" })
      return next.key
    }
  }
  return null
}

/** Lista para o Chat (seção 18). */
async function listForConversation(prisma, conversationId) {
  return prisma.crmDelivery.findMany({
    where: { conversationId, status: "pending", kind: { in: ["agent", "agent_fu"] } },
    orderBy: { scheduledAt: "asc" },
    select: { id: true, kind: true, scheduledAt: true, actionPayload: true },
  })
}

async function postpone(prisma, { deliveryId, conversationId, until, config }) {
  const row = await prisma.crmDelivery.findFirst({ where: { id: deliveryId, conversationId, status: "pending", kind: "agent_fu" } })
  if (!row) return null
  const at = config ? clampToWindow(new Date(until), config.followUp.janela, { tz: config.equipe.timezone }) : new Date(until)
  return prisma.crmDelivery.update({ where: { id: row.id }, data: { scheduledAt: at } })
}

async function cancelOne(prisma, { deliveryId, conversationId, actor }) {
  const row = await prisma.crmDelivery.findFirst({ where: { id: deliveryId, conversationId, status: "pending", kind: { in: ["agent", "agent_fu"] } } })
  if (!row) return null
  return prisma.crmDelivery.update({ where: { id: row.id }, data: { status: "cancelled", error: `Cancelado no Chat${actor ? ` por ${actor}` : ""}.` } })
}

module.exports = { sequenceFor, scheduleNext, scheduleMilestone, applyLastTouch, cancelTouches, listForConversation, postpone, cancelOne, inHourWindow, SOURCE }

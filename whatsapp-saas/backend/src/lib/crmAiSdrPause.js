/**
 * Pausa de emergência do SDR Vesto v2 (botão no painel).
 *
 * Pausado = nada automático do SDR sai para o lead:
 *  - resposta a mensagem nova: não é gerada (a conversa entra na lista "escreveram durante a pausa");
 *  - follow-up: fica segurado, com o espaçamento entre os toques preservado, e volta depois da retomada;
 *  - abertura fixa de segurança: não sai.
 * Os fluxos antigos (BOAS VINDAS, QUALIFICANDO...) continuam silenciados: pausar não pode ligar outro robô.
 * Não mexe em AI_SDR_ENABLED / AI_SDR_MODE (Railway) nem na configuração das mensagens.
 */

const REASON = "sdr_pausado"
const EVENT_INBOUND = "paused_inbound"
const HOLD_MS = 15 * 60_000
const WAITING_DAYS = 7

const cfg = () => require("./crmAiSdrConfig")

/** Último estado lido do banco: se o banco falhar durante uma pausa, continua pausado. */
let last = { paused: false, pausedAt: null, pausedBy: null, reason: null, resumedAt: null, resumedBy: null }

function shape(row) {
  return {
    paused: row?.paused === true,
    pausedAt: row?.pausedAt || null,
    pausedBy: row?.pausedByName || null,
    reason: row?.pauseReason || null,
    resumedAt: row?.resumedAt || null,
    resumedBy: row?.resumedByName || null,
  }
}

/** Lê sempre do banco (vale na hora em qualquer processo). Nunca lança. */
async function getPause(prisma) {
  if (require("./crmAiSdrSettings").isSimulation()) return shape(null)
  if (!prisma?.crmAiSdrControl) return last
  try {
    last = shape(await prisma.crmAiSdrControl.findUnique({ where: { userId: cfg().VESTO_USER_ID } }))
  } catch (err) {
    console.warn("[sdr-pausa] leitura falhou, mantendo o último estado:", String(err?.message || err).slice(0, 160))
  }
  return last
}

async function isPaused(prisma) {
  return (await getPause(prisma)).paused
}

async function setPaused(prisma, { paused, reason = null, actorId = null, actorName = null }) {
  const userId = cfg().VESTO_USER_ID
  const before = shape(await prisma.crmAiSdrControl.findUnique({ where: { userId } }))
  if (before.paused === Boolean(paused)) {
    last = before
    return { changed: false, ...before }
  }
  const now = new Date()
  const data = paused
    ? {
        paused: true,
        pausedAt: now,
        pausedById: actorId,
        pausedByName: actorName ? String(actorName).slice(0, 120) : null,
        pauseReason: reason ? String(reason).trim().slice(0, 300) || null : null,
        resumedAt: null,
        resumedByName: null,
      }
    : { paused: false, resumedAt: now, resumedByName: actorName ? String(actorName).slice(0, 120) : null }
  last = shape(await prisma.crmAiSdrControl.upsert({ where: { userId }, create: { userId, ...data }, update: data }))
  console.log(`[sdr-pausa] SDR ${paused ? "PAUSADO" : "RETOMADO"} pelo painel`)
  return { changed: true, ...last }
}

/** Anota que o lead escreveu durante a pausa (alimenta a lista do painel). */
async function recordInbound(prisma, conversation) {
  await require("./crmAiSdrLearning").trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: EVENT_INBOUND,
    payload: { reason: REASON },
  })
}

/** Adia os follow-ups pendentes da conversa pelo mesmo tempo, para não saírem todos juntos na retomada. */
async function holdFollowUps(prisma, delivery) {
  const delta = Date.now() + HOLD_MS - new Date(delivery.scheduledAt || delivery.createdAt).getTime()
  const rows = await prisma.crmDelivery.findMany({
    where: { conversationId: delivery.conversationId, kind: cfg().KIND_FU, status: "pending" },
  })
  for (const r of rows) {
    if (r.id === delivery.id) continue
    await prisma.crmDelivery.update({
      where: { id: r.id },
      data: { scheduledAt: new Date(new Date(r.scheduledAt).getTime() + delta) },
    })
  }
  await prisma.crmDelivery.update({
    where: { id: delivery.id },
    data: { status: "pending", scheduledAt: new Date(Date.now() + HOLD_MS), error: REASON },
  })
}

/** Conversas em que o lead escreveu durante a última pausa e ainda está sem resposta. */
async function waitingConversations(prisma, state) {
  if (!state?.pausedAt || !prisma?.crmAiSdrEvent) return []
  if (state.resumedAt && Date.now() - new Date(state.resumedAt).getTime() > WAITING_DAYS * 86400_000) return []
  const events = await prisma.crmAiSdrEvent.findMany({
    where: { userId: cfg().VESTO_USER_ID, type: EVENT_INBOUND, createdAt: { gte: new Date(state.pausedAt) } },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: { conversationId: true, createdAt: true },
  })
  const ids = [...new Set(events.map((e) => e.conversationId).filter(Boolean))].slice(0, 100)
  if (!ids.length) return []
  const convos = await prisma.crmConversation.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      contact: { select: { name: true, pushName: true } },
      messages: { orderBy: { timestamp: "desc" }, take: 1, select: { fromMe: true, timestamp: true } },
    },
  })
  return convos
    .filter((c) => c.messages?.[0] && !c.messages[0].fromMe)
    .map((c) => ({ conversationId: c.id, name: c.contact?.name || c.contact?.pushName || "Lead", since: c.messages[0].timestamp }))
    .sort((a, b) => new Date(a.since) - new Date(b.since))
}

module.exports = { REASON, EVENT_INBOUND, HOLD_MS, getPause, isPaused, setPaused, recordInbound, holdFollowUps, waitingConversations }

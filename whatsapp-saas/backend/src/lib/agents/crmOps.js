/**
 * Ações reais do agente v2 no CRM + estado por conversa + log de eventos.
 * Reaproveita só funções neutras do CRM (tag/atividade/evento Meta/socket), sem nada da Vesto.
 */

const { stageByKey } = require("./prompt")
const alerts = require("./alerts")
const cfgLib = require("./config")
const rules = require("../handoffRules")
const runs = require("../handoffRuns")
const pending = require("../humanPending")

/** Gatilho que não para o agente: o mesmo aviso não se repete na conversa dentro deste prazo. */
const REPEAT_ALERT_MS = 24 * 3600000

function emitConversation(deps, conversationId) {
  if (!deps?.io || !conversationId) return
  setImmediate(async () => {
    try {
      const { emitCrmEvent, formatConversationRow, CONVERSATION_INCLUDE } = require("../crmCore")
      const row = await deps.prisma.crmConversation.findUnique({ where: { id: conversationId }, include: CONVERSATION_INCLUDE })
      if (row) emitCrmEvent(deps.io, row.userId, "crm:conversation", { conversation: formatConversationRow(row) })
    } catch {
      /* socket é melhor-esforço */
    }
  })
}

function emitAgentState(deps, userId, payload) {
  if (!deps?.io) return
  try {
    require("../crmCore").emitCrmEvent(deps.io, userId, "crm:agent_v2", payload)
  } catch {
    /* ok */
  }
}

async function activity(prisma, conv, payload) {
  try {
    const { logContactActivity } = require("../crmContactActivity")
    await logContactActivity(prisma, { userId: conv.userId, contactId: conv.contactId, type: "ai_tool", payload: { ...payload, source: "agente_ia" } })
  } catch {
    /* ok */
  }
}

async function ensureTag(prisma, userId, name) {
  const existing = await prisma.crmTag.findFirst({ where: { userId, name: { equals: name, mode: "insensitive" } } })
  if (existing) return existing
  return prisma.crmTag.create({ data: { userId, name, color: /humano/i.test(name) ? "#ef4444" : "#22c55e" } })
}

async function addTag(deps, conv, name, { agentId = null } = {}) {
  const { prisma } = deps
  const tag = await ensureTag(prisma, conv.userId, name)
  let created = true
  try {
    await prisma.crmContactTag.create({ data: { contactId: conv.contactId, tagId: tag.id } })
  } catch (err) {
    if (err?.code !== "P2002") throw err
    created = false
  }
  if (created) {
    try {
      require("../metaConversions").fireMetaForNewContactTag(prisma, { userId: conv.userId, contactId: conv.contactId, tagName: tag.name }).catch(() => {})
    } catch {
      /* ok */
    }
    await activity(prisma, conv, { action: "add_tag", tagId: tag.id, tagName: tag.name, agentId })
    emitConversation(deps, conv.id)
  }
  return { tag, created }
}

async function removeTag(deps, conv, name) {
  const { prisma } = deps
  const tag = await prisma.crmTag.findFirst({ where: { userId: conv.userId, name: { equals: name, mode: "insensitive" } } })
  if (!tag) return { removed: false }
  const r = await prisma.crmContactTag.deleteMany({ where: { contactId: conv.contactId, tagId: tag.id } })
  if (r.count) {
    await activity(prisma, conv, { action: "remove_tag", tagId: tag.id, tagName: tag.name })
    emitConversation(deps, conv.id)
  }
  return { removed: r.count > 0 }
}

async function moveKanban(deps, conv, etapaId, extra = {}) {
  if (!etapaId) return false
  const { prisma } = deps
  const stage = await prisma.crmKanbanStage.findFirst({ where: { id: etapaId, userId: conv.userId } })
  if (!stage) return false // etapa de outra conta: ignora (isolamento)
  await prisma.crmConversation.update({ where: { id: conv.id }, data: { kanbanStageId: stage.id } })
  await activity(prisma, conv, { action: "move_stage", stageId: stage.id, stageName: stage.name, ...extra })
  emitConversation(deps, conv.id)
  return true
}

/** Saída do estágio anterior (tags/etapa) + entrada no novo (etapa do Kanban). */
async function applyStage(deps, conv, { prev, next, agentId = null, motivo = "" }) {
  if (prev && prev.key !== next.key) {
    for (const t of prev.aoSair?.addTags || []) await addTag(deps, conv, t, { agentId })
    for (const t of prev.aoSair?.removeTags || []) await removeTag(deps, conv, t)
    if (prev.aoSair?.etapaId && !next.etapaId) await moveKanban(deps, conv, prev.aoSair.etapaId, { agentId })
  }
  if (next.etapaId) await moveKanban(deps, conv, next.etapaId, { agentId, estagio: next.key, motivo })
  const data = { stageKey: next.key, stageEnteredAt: new Date(), fuTouches: 0 }
  if (next.quemAtua !== "agente") Object.assign(data, { humanSince: new Date(), humanReason: `estagio:${next.key}` })
  await deps.prisma.crmAiAgentConvState.updateMany({ where: { conversationId: conv.id }, data })
}

async function lastInboundText(prisma, conversationId) {
  const m = await prisma.crmMessage.findFirst({ where: { conversationId, fromMe: false }, orderBy: { timestamp: "desc" }, select: { body: true } })
  return m?.body || ""
}

async function sendAlert(deps, { conv, agent, config, alert, lead, state }) {
  const vars = alerts.alertVars(config, { alert, lead, state, conversationId: conv.id, lastInbound: await lastInboundText(deps.prisma, conv.id) })
  return sendAlertText(deps, { conv, agent, config, tipo: alert.tipo, motivo: alert.motivo, text: alerts.renderAlert(config, vars) })
}

/** Manda um texto já pronto aos responsáveis do tipo, com reenvio se falhar. */
async function sendAlertText(deps, { conv, agent, config, tipo, motivo, text }) {
  const out = await alerts.sendAlert(deps, { config, tipo: tipo || "humano", text, fallbackUserId: conv.userId })
  // Falhou: fica guardado e é reenviado (antes só contava a falha).
  for (const f of out.failedTo || []) {
    await require("../alertRetry").queueFailedAlert(deps.prisma, {
      system: "agente",
      conversation: conv,
      text,
      error: f.error,
      agentId: agent?.id || null,
      instanceUserId: config.alertas.instanciaUserId || conv.userId,
      to: f.to,
      tipo: tipo || "humano",
    })
  }
  await logEvent(deps.prisma, { agent, conv, type: "alerta", payload: { tipo, motivo, enviados: out.sent, falhas: out.failed, semDestinatario: out.skipped > 0 } })
  return out
}

/** O agente parou e o lead espera uma pessoa. alertIssue = por que ninguém recebeu aviso. */
function openPending(prisma, { conv, agent, config, reasonKey, reason, leadMessage = null, alertIssue = null, now = new Date() }) {
  return pending.open(prisma, {
    system: "agente",
    agentId: agent?.id || null,
    conversation: conv,
    reasonKey,
    reason,
    leadMessage,
    alertIssue,
    prazoMin: config.alertas.sla?.minutos,
    tz: config.equipe.timezone,
    now,
  })
}

async function applyEscalation(deps, { conv, agent, config, gatilho, input, stageKey, lead, state, dados = {}, collected = null, leadMessage = null, since = null }) {
  const { prisma } = deps
  // Gatilho que NÃO para o agente: avisa uma vez por motivo e segue (sem marcar a conversa como "com humano").
  const continua = !cfgLib.gatilhoPara(config, gatilho)
  if (continua) {
    const recentes = await prisma.crmAiAgentEvent.findMany({
      where: { conversationId: conv.id, type: "escalou", createdAt: { gte: new Date(Date.now() - REPEAT_ALERT_MS) } },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { payload: true },
    })
    if (recentes.some((e) => e.payload?.gatilho === gatilho.key)) return { repetido: true }
  }
  for (const t of gatilho.acao.tags || []) await addTag(deps, conv, t, { agentId: agent?.id })
  const st = stageKey ? stageByKey(config, stageKey) : null
  const etapaId = gatilho.acao.etapaId || st?.etapaId || null
  if (etapaId) await moveKanban(deps, conv, etapaId, { agentId: agent?.id, gatilho: gatilho.key })
  const now = new Date()
  const data = continua ? { lastAlertAt: now } : { humanSince: now, humanReason: gatilho.key, lastAlertAt: now, slaAlerts: 0 }
  if (st) Object.assign(data, { stageKey: st.key, stageEnteredAt: now, fuTouches: 0 })
  if (!continua && config.alertas.sla?.ativo && !rules.temLembretes(gatilho)) data.slaDueAt = new Date(now.getTime() + Number(config.alertas.sla.minutos || 30) * 60000)
  await prisma.crmAiAgentConvState.updateMany({ where: { conversationId: conv.id }, data })
  if (!continua) await cancelPendingAgentDeliveries(prisma, conv.id, "Passado para humano.")
  const aviso = alerts.ruleAlert(config, gatilho, {
    lead,
    state: { ...state, stageKey: st?.key || state?.stageKey },
    conversationId: conv.id,
    lastInbound: await lastInboundText(prisma, conv.id),
    input,
    dados,
  })
  // Regra com coleta ou lembretes: fica um acionamento aberto até uma pessoa responder.
  let aberto = null
  if (rules.temColeta(gatilho) || rules.temLembretes(gatilho)) {
    aberto = await runs.open(prisma, {
      system: "agente",
      agentId: agent?.id || null,
      conversation: conv,
      regra: gatilho,
      vars: aviso.vars,
      modelo: aviso.modelo,
      aviso: aviso.text,
      leadMessage,
      collected,
      tz: config.equipe.timezone,
      now,
    })
  }
  let semAviso = null
  if (!aberto?.duplicado) {
    const envio = await sendAlertText(deps, { conv, agent, config, tipo: aviso.alert.tipo, motivo: gatilho.nome, text: aviso.text })
    if (envio.skipped) semAviso = "sem_destinatario"
    if (aberto?.run && since) await runs.catchUp(deps, { conversationId: conv.id, since })
  }
  if (!continua) await openPending(prisma, { conv, agent, config, reasonKey: gatilho.key, reason: gatilho.nome || input.motivo, leadMessage, alertIssue: semAviso, now })
  await logEvent(prisma, { agent, conv, type: "escalou", payload: { gatilho: gatilho.key, motivo: input.motivo, ...(continua ? { continua: true } : {}) } })
  emitAgentState(deps, conv.userId, { conversationId: conv.id, humanSince: continua ? null : now, reason: gatilho.key })
  return { repetido: false }
}

async function annotate(deps, conv, { campo, valor, config }) {
  const { prisma } = deps
  if (campo === "nota") {
    const contact = await prisma.crmContact.findUnique({ where: { id: conv.contactId }, select: { notes: true } })
    const line = `[Agente IA ${new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}] ${valor}`
    await prisma.crmContact.update({ where: { id: conv.contactId }, data: { notes: contact?.notes ? `${contact.notes}\n${line}` : line } })
    return
  }
  const st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conv.id } })
  const ficha = { ...(st?.ficha || {}), [campo]: valor }
  await prisma.crmAiAgentConvState.updateMany({ where: { conversationId: conv.id }, data: { ficha } })
  const map = (config.ficha.campos || []).find((c) => c.key === campo)
  if (map?.campoKey) {
    const contact = await prisma.crmContact.findUnique({ where: { id: conv.contactId }, select: { customFields: true } })
    await prisma.crmContact.update({ where: { id: conv.contactId }, data: { customFields: { ...(contact?.customFields || {}), [map.campoKey]: valor } } })
  }
  await activity(prisma, conv, { action: "ficha", campo, valor })
}

async function cancelPendingAgentDeliveries(prisma, conversationId, reason, kinds = ["agent", "agent_fu"]) {
  const r = await prisma.crmDelivery.updateMany({
    where: { conversationId, status: "pending", kind: { in: kinds } },
    data: { status: "cancelled", error: reason },
  })
  return r.count
}

async function logEvent(prisma, { agent, conv = null, type, payload = null, usage = null, model = null, costUsd = 0 }) {
  try {
    await prisma.crmAiAgentEvent.create({
      data: {
        agentId: agent?.id || "desconhecido",
        organizationId: agent?.organizationId || "desconhecido",
        userId: conv?.userId || null,
        conversationId: conv?.id || null,
        contactId: conv?.contactId || null,
        type,
        payload: payload ?? undefined,
        model,
        inputTokens: usage?.inputTokens || 0,
        outputTokens: usage?.outputTokens || 0,
        cacheReadTokens: usage?.cacheReadTokens || 0,
        cacheWriteTokens: usage?.cacheWriteTokens || 0,
        costUsd: Number(costUsd) || 0,
      },
    })
  } catch (err) {
    console.warn("[agents] evento não gravado:", err?.message || err)
  }
}

/** Estado da conversa (cria no estágio inicial). Isolado: chave é a conversa, sempre com agentId/organizationId. */
async function loadState(prisma, conv, agent, config) {
  let st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conv.id } })
  if (st && st.agentId !== agent.id) {
    // Conversa trocou de agente (ex.: outro agente da mesma empresa assumiu a conta): recomeça o estado.
    if (st.organizationId !== agent.organizationId) return null
    st = await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: { agentId: agent.id, stageKey: config.funil.estagioInicial, fuTouches: 0 } })
  }
  if (!st) {
    try {
      st = await prisma.crmAiAgentConvState.create({
        data: {
          agentId: agent.id,
          organizationId: agent.organizationId,
          userId: conv.userId,
          conversationId: conv.id,
          contactId: conv.contactId,
          stageKey: config.funil.estagioInicial,
          stageEnteredAt: new Date(),
        },
      })
    } catch (err) {
      if (err?.code !== "P2002") throw err
      st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conv.id } })
    }
  }
  return st
}

module.exports = {
  emitConversation,
  emitAgentState,
  addTag,
  removeTag,
  moveKanban,
  applyStage,
  applyEscalation,
  openPending,
  sendAlert,
  sendAlertText,
  annotate,
  cancelPendingAgentDeliveries,
  logEvent,
  loadState,
  lastInboundText,
}

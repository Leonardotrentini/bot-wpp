/**
 * FlowEngine — automações de conversa do CRM.
 *
 * Gatilhos: new_conversation | keyword | no_reply | stage_change | tag_added | contact_reply
 * Gatilhos adicionais (AND): has_tag | not_has_tag via flow.conditions
 * Ações: send_message | add_tag | remove_tag | move_stage | assign_ai | set_status | stop_flows
 *
 * Guard-rails anti-loop/anti-ban:
 * - Nunca reage a mensagens fromMe nem a mensagens geradas por fluxo/IA.
 * - Cooldown por contato (default 24h) via CrmFlowRun.
 * - Envios entram na fila CrmDelivery (processada com delay + jitter).
 * - Quiet hours: adia só mensagens (não bloqueia o fluxo).
 * - tag_added só dispara quando o vínculo tag↔contato é criado de fato (não no re-add).
 * - no_reply ancora em noReplySinceAt (envio humano); flow/IA não reiniciam o timer.
 * - contact_reply: tags opcionais; só roda em conversa já existente (!isNewConversation).
 * - cancelIfHumanReplies (default true): cancela fila pendente se humano falar.
 * - Regra de ativação: fluxos só reagem a eventos DEPOIS de enabledAt (última vez que ficou ativo).
 *   stage_change NÃO varre quem já está no estágio — só dispara na entrada após ativar.
 */

const { CONVERSATION_INCLUDE, emitCrmEvent, formatConversationRow } = require("./crmCore")
const { processPendingCrmDeliveries, flushCrmDeliveries } = require("./crmDelivery")
const { isFlowsStopped, isFlowsStoppedForContact, stopFlowsForContact } = require("./crmFlowStop")
const { logContactActivity } = require("./crmContactActivity")
const { resolveSendMessageBody, resolveSendMessageBodyWithMeta } = require("./flowMessageText")
const {
  normalizeQuietHours,
  isWithinQuietHours,
  bumpScheduledAtPastQuietHours,
} = require("./flowQuietHours")
const CRM_DELIVERY_MIN_DELAY_MS = Number(process.env.CRM_DELIVERY_MIN_DELAY_MS || 800)
const CRM_DELIVERY_JITTER_MS = Number(process.env.CRM_DELIVERY_JITTER_MS || 1200)
/** Pausa entre nota de voz e texto de continuação na mesma ação. */
const TEXT_AFTER_AUDIO_MS = Number(process.env.CRM_TEXT_AFTER_AUDIO_MS || 2000)
const { resolveActionDelayMs } = require("./flowActionDelay")
const { resolveRecordingDelayMs, MAX_RECORDING_DELAY_SECONDS } = require("./flowRecordingDelay")

/** Cancelamento in-memory de ações atrasadas via setTimeout (conversationId:flowId). */
const cancelledDelayedActions = new Set()

function delayedActionKey(conversationId, flowId) {
  return `${conversationId || ""}:${flowId || ""}`
}

function markDelayedActionsCancelled(conversationId, flowId = null) {
  if (!conversationId) return
  if (flowId) {
    cancelledDelayedActions.add(delayedActionKey(conversationId, flowId))
    return
  }
  cancelledDelayedActions.add(delayedActionKey(conversationId, "*"))
}

function isDelayedActionCancelled(conversationId, flowId) {
  if (!conversationId) return false
  if (cancelledDelayedActions.has(delayedActionKey(conversationId, "*"))) return true
  if (flowId && cancelledDelayedActions.has(delayedActionKey(conversationId, flowId))) return true
  return false
}

function clearDelayedActionCancel(conversationId, flowId) {
  if (!conversationId) return
  // Novo run do fluxo: limpa cancelamento prévio desta conversa (inclui wildcard de humano).
  cancelledDelayedActions.delete(delayedActionKey(conversationId, "*"))
  if (flowId) cancelledDelayedActions.delete(delayedActionKey(conversationId, flowId))
}

function resolveNoReplyMinutes(trigger) {
  if (!trigger) return 24 * 60
  const rawMinutes = Number(trigger.minutes)
  if (Number.isFinite(rawMinutes) && rawMinutes > 0) {
    return Math.min(720 * 60, Math.max(1, Math.round(rawMinutes)))
  }
  if (trigger.delayUnit === "minutes") {
    const v = Number(trigger.delayValue)
    if (Number.isFinite(v) && v > 0) return Math.min(720 * 60, Math.max(1, Math.round(v)))
  }
  if (trigger.delayUnit === "hours") {
    const v = Number(trigger.delayValue)
    if (Number.isFinite(v) && v > 0) return Math.min(720 * 60, Math.max(1, Math.round(v * 60)))
  }
  const h = Number(trigger.hours)
  if (Number.isFinite(h) && h > 0) {
    return Math.min(720 * 60, Math.max(1, Math.round(h * 60)))
  }
  return 24 * 60
}

/**
 * Âncora temporal da ativação do fluxo.
 * Preferência: enabledAt (última vez que ligou) → createdAt (legado / já ativo sem stamp).
 * Eventos e varreduras (no_reply) só consideram o que veio depois disso.
 */
function resolveFlowActiveSince(flow) {
  if (!flow) return null
  const raw = flow.enabledAt || flow.createdAt
  if (!raw) return null
  const d = raw instanceof Date ? raw : new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

/** true se o evento (ex.: agora, createdAt da conversa) é estritamente após a ativação. */
function isEventAfterFlowActivation(flow, eventAt = new Date()) {
  const since = resolveFlowActiveSince(flow)
  if (!since) return true
  const at = eventAt instanceof Date ? eventAt : new Date(eventAt)
  if (Number.isNaN(at.getTime())) return false
  return at.getTime() >= since.getTime()
}

function normalizeTrigger(trigger) {
  if (!trigger || typeof trigger !== "object") return null
  const type = String(trigger.type || "")
  if (
    !["new_conversation", "keyword", "no_reply", "stage_change", "tag_added", "contact_reply"].includes(type)
  ) {
    return null
  }
  const out = { type }
  if (type === "keyword") {
    const keywords = Array.isArray(trigger.keywords)
      ? trigger.keywords.map((k) => normalizeKeywordText(k)).filter(Boolean)
      : []
    if (!keywords.length) return null
    out.keywords = keywords
    out.matchMode = trigger.matchMode === "exact" ? "exact" : "contains"
  }
  if (type === "no_reply") {
    const minutes = resolveNoReplyMinutes(trigger)
    out.minutes = minutes
    out.hours = Math.ceil(minutes / 60)
    if (trigger.delayUnit === "hours" || trigger.delayUnit === "minutes") {
      out.delayUnit = trigger.delayUnit
      out.delayValue = Number(trigger.delayValue) || (trigger.delayUnit === "minutes" ? minutes : out.hours)
    }
    // Default ON: não varre histórico antigo — só conversas criadas após a ativação do fluxo.
    out.onlyAfterFlowCreated = trigger.onlyAfterFlowCreated !== false
  }
  if (type === "stage_change") {
    out.stageId = trigger.stageId ? String(trigger.stageId) : null
  }
  if (type === "tag_added") {
    const tagId = trigger.tagId ? String(trigger.tagId) : ""
    if (!tagId) return null
    out.tagId = tagId
  }
  if (type === "contact_reply") {
    const raw = Array.isArray(trigger.tagIds) ? trigger.tagIds : Array.isArray(trigger.conditionTags) ? trigger.conditionTags : []
    const tagIds = [...new Set(raw.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, 20)
    out.tagIds = tagIds
    out.firstReplyOnly = trigger.firstReplyOnly === true
  }
  return out
}

async function contactHasAnyTag(prisma, contactId, tagIds) {
  if (!contactId || !Array.isArray(tagIds) || !tagIds.length) return false
  const count = await prisma.crmContactTag.count({
    where: { contactId, tagId: { in: tagIds.map(String) } },
  })
  return count > 0
}

function normalizeKeywordText(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
}

function keywordMatches(trigger, body) {
  const text = normalizeKeywordText(body)
  if (!text) return false
  for (const kw of trigger.keywords) {
    const normalizedKw = normalizeKeywordText(kw)
    if (!normalizedKw) continue
    if (trigger.matchMode === "exact" ? text === normalizedKw : text.includes(normalizedKw)) return true
  }
  return false
}

async function conditionsPass(prisma, flow, conversation) {
  const conditions = Array.isArray(flow.conditions) ? flow.conditions : []
  for (const cond of conditions) {
    const type = String(cond?.type || "")
    if (type === "stage_is") {
      const want = cond.value === "__none__" ? null : cond.value
      if ((conversation.kanbanStageId || null) !== want) return false
    } else if (type === "status_is") {
      if (conversation.status !== cond.value) return false
    } else if (type === "has_tag" || type === "not_has_tag") {
      const count = await prisma.crmContactTag.count({
        where: { contactId: conversation.contactId, tagId: String(cond.value || "") },
      })
      if (type === "has_tag" && count === 0) return false
      if (type === "not_has_tag" && count > 0) return false
    } else if (type === "has_any_tag") {
      let tagIds = []
      try {
        tagIds = JSON.parse(String(cond.value || "[]"))
      } catch {
        tagIds = []
      }
      if (!(await contactHasAnyTag(prisma, conversation.contactId, tagIds))) return false
    } else if (type === "keyword_in_last") {
      let parsed = { keywords: [], matchMode: "contains" }
      try {
        parsed = JSON.parse(String(cond.value || "{}"))
      } catch {
        parsed = { keywords: [], matchMode: "contains" }
      }
      const last = await prisma.crmMessage.findFirst({
        where: {
          conversationId: conversation.id,
          fromMe: false,
          source: { notIn: ["flow", "ai"] },
        },
        orderBy: { timestamp: "desc" },
        select: { body: true },
      })
      if (!keywordMatches(parsed, last?.body)) return false
    } else if (type === "no_reply_minutes") {
      const minutes = Math.max(1, Number(cond.value) || 1)
      const threshold = new Date(Date.now() - minutes * 60 * 1000)
      if (!conversation.lastMessageFromMe) return false
      const anchor = conversation.noReplySinceAt || conversation.lastMessageAt
      if (!anchor || new Date(anchor) >= threshold) return false
    } else if (type === "respostas_incompletas") {
      // VESTO: FU QUAL só se <3 respostas (estruturadas OU freestyle textual).
      const contact = await prisma.crmContact.findUnique({
        where: { id: conversation.contactId },
        select: { customFields: true },
      })
      const custom =
        contact?.customFields && typeof contact.customFields === "object" ? contact.customFields : {}
      const bucket = custom.custom && typeof custom.custom === "object" ? custom.custom : custom
      if (bucket.respostas_completas === true) return false
      const count = Number(bucket.respostas_count)
      if (Number.isFinite(count) && count >= 3) return false
      // Recalcula freestyle a partir das msgs após as 4Q (caso customFields atrasado).
      try {
        const { isFourQuestionsMessage, parseAnswerFields } = require("./leadAlertParse")
        const outs = await prisma.crmMessage.findMany({
          where: {
            conversationId: conversation.id,
            fromMe: true,
            source: { in: ["flow", "ai"] },
          },
          orderBy: { timestamp: "desc" },
          take: 30,
          select: { body: true, timestamp: true },
        })
        const fourQ = outs.find((m) => isFourQuestionsMessage(m.body))
        if (fourQ) {
          const replies = await prisma.crmMessage.findMany({
            where: {
              conversationId: conversation.id,
              fromMe: false,
              source: { notIn: ["flow", "ai", "import"] },
              timestamp: { gt: fourQ.timestamp },
            },
            orderBy: { timestamp: "asc" },
            take: 20,
            select: { body: true },
          })
          const parsed = parseAnswerFields(replies.map((m) => m.body).filter(Boolean))
          if (parsed.answeredCount >= 3) return false
        }
      } catch (err) {
        console.warn("[crm-flow] respostas_incompletas freestyle:", err?.message || err)
      }
    }
  }
  return true
}

const CRM_FLOW_DEFAULT_COOLDOWN_HOURS = 24
/** 0 = sem teto global (recomendado). Defina CRM_FLOW_MAX_RUNS_PER_DAY só como proteção anti-abuso. */
const CRM_FLOW_MAX_RUNS_PER_DAY = Number(process.env.CRM_FLOW_MAX_RUNS_PER_DAY ?? 0)

const PROD_RUN_WHERE = {
  status: "ok",
  NOT: { detail: { startsWith: "test:" } },
}

const VESTO_USER_ID = "cmwehh3490rbpmt01rfyypirl"
const TAG_ATENDIMENTO_HUMANO = "ATENDIMENTO HUMANO"
const TAG_LISTA_BROADCAST = "LISTA/BROADCAST"

/** FU QUAL 1–4 e FU REC 1–3 — cadências que param quando Leo assume. */
function isVestoFuCadenceFlow(flow) {
  const name = String(flow?.name || "")
  return /^(FU\s*QUALIFICANDO|FU\s*QUAL\b|FU\s*RECEP[CÇ][AÃ]O|FU\s*REC\b)/i.test(name.trim())
}

async function contactHasTagNamed(prisma, contactId, userId, tagName) {
  if (!contactId || !userId || !tagName) return false
  const row = await prisma.crmContactTag.findFirst({
    where: { contactId, tag: { userId, name: tagName } },
    select: { id: true },
  })
  return Boolean(row)
}

async function ensureContactTagNamed(prisma, { contactId, userId, tagName, color = "#64748b" }) {
  if (!contactId || !userId || !tagName) return null
  let tag = await prisma.crmTag.findFirst({ where: { userId, name: tagName } })
  if (!tag) {
    tag = await prisma.crmTag.create({ data: { userId, name: tagName, color } })
  }
  await prisma.crmContactTag.upsert({
    where: { contactId_tagId: { contactId, tagId: tag.id } },
    create: { contactId, tagId: tag.id },
    update: {},
  })
  return tag
}

/** Por que runFlow não executou — null = pode rodar. */
async function getFlowBlockReason(prisma, flow, conversation) {
  if (isFlowsStopped(conversation?.contact)) return "flows_stopped"
  if (await isFlowsStoppedForContact(prisma, conversation?.contactId, conversation?.contact)) {
    return "flows_stopped"
  }
  // VESTO: Leo assumiu (manual/MCP) → FU QUAL / FU REC param.
  if (
    String(conversation?.userId) === VESTO_USER_ID &&
    isVestoFuCadenceFlow(flow) &&
    (await contactHasTagNamed(prisma, conversation.contactId, conversation.userId, TAG_ATENDIMENTO_HUMANO))
  ) {
    return "human_attendance"
  }
  // Quiet hours não bloqueiam o fluxo — só adiam mensagens na fila (CrmDelivery).
  if (!(await conditionsPass(prisma, flow, conversation))) return "conditions"

  const raw = Number(flow.cooldownPerContactHours ?? CRM_FLOW_DEFAULT_COOLDOWN_HOURS)
  const cooldownHours = Number.isFinite(raw) ? Math.min(720, Math.max(0, Math.round(raw))) : CRM_FLOW_DEFAULT_COOLDOWN_HOURS

  if (cooldownHours > 0) {
    const since = new Date(Date.now() - cooldownHours * 3600 * 1000)
    const recent = await prisma.crmFlowRun.count({
      where: {
        flowId: flow.id,
        conversationId: conversation.id,
        createdAt: { gte: since },
        ...PROD_RUN_WHERE,
      },
    })
    if (recent > 0) return "cooldown_contact"
  }

  if (CRM_FLOW_MAX_RUNS_PER_DAY > 0) {
    const dayAgo = new Date(Date.now() - 24 * 3600 * 1000)
    const runsToday = await prisma.crmFlowRun.count({
      where: {
        flowId: flow.id,
        createdAt: { gte: dayAgo },
        ...PROD_RUN_WHERE,
      },
    })
    if (runsToday >= CRM_FLOW_MAX_RUNS_PER_DAY) return "daily_cap"
  }

  return null
}

/** Chave de exactly-once: reason + bucket da janela de cooldown.
 * new_conversation: chave permanente por conversa (BOAS VINDAS 1x). */
function buildTriggerKey(flow, reason, nowMs = Date.now()) {
  const r = String(reason || "run")
  if (r === "new_conversation") return "new_conversation:once"
  const raw = Number(flow?.cooldownPerContactHours ?? CRM_FLOW_DEFAULT_COOLDOWN_HOURS)
  const cooldownHours = Number.isFinite(raw) ? Math.min(720, Math.max(0, Math.round(raw))) : CRM_FLOW_DEFAULT_COOLDOWN_HOURS
  const windowMs = Math.max(1, cooldownHours || 24) * 3600 * 1000
  const bucket = Math.floor(Number(nowMs) / windowMs)
  return `${r}:${bucket}`
}

/**
 * Reserva CrmFlowRun antes de executar ações (exactly-once entre workers).
 * Retorna a row criada ou null se outro worker já reivindicou a janela.
 */
async function claimFlowRun(prisma, flow, conversation, reason) {
  if (!flow?.id || !conversation?.id) return null
  const triggerKey = buildTriggerKey(flow, reason)
  try {
    return await prisma.crmFlowRun.create({
      data: {
        userId: conversation.userId,
        flowId: flow.id,
        conversationId: conversation.id,
        status: "claimed",
        triggerKey,
        detail: `${reason}: claimed`,
        stageBeforeId: conversation.kanbanStageId || null,
      },
    })
  } catch (err) {
    if (err?.code === "P2002") return null
    throw err
  }
}

async function recordSkippedFlowRun(prisma, flow, conversation, reason, blockReason) {
  if (!flow?.id) return

  // Skips rotineiros (cooldown/conditions) não gravam no DB — inundavam disco e I/O.
  const noisy = new Set([
    "cooldown_contact",
    "conditions",
    "daily_cap",
    "flows_stopped",
    "disabled",
    "race_lost",
    "human_attendance",
  ])
  if (noisy.has(String(blockReason || ""))) return

  const triggerKey = `skip:${buildTriggerKey(flow, reason)}:${blockReason || "x"}`
  await prisma.crmFlowRun
    .create({
      data: {
        userId: conversation.userId,
        flowId: flow.id,
        conversationId: conversation.id,
        status: "skipped",
        triggerKey,
        detail: `${reason}: skipped (${blockReason})`,
      },
    })
    .catch((err) => {
      if (err?.code === "P2002") return
      console.warn("[crm-flow] skipped run log:", err?.message || err)
    })
}

const skipWarnThrottle = new Map()
function warnSkippedFlow(flow, conversation, reason, blockReason) {
  const key = `${flow?.id || "?"}:${blockReason}`
  const now = Date.now()
  const last = skipWarnThrottle.get(key) || 0
  if (now - last < 60_000) return
  skipWarnThrottle.set(key, now)
  if (skipWarnThrottle.size > 2000) {
    for (const [k, t] of skipWarnThrottle) {
      if (now - t > 300_000) skipWarnThrottle.delete(k)
    }
  }
  console.warn(
    `[crm-flow] skipped flow=${flow?.id || flow?.name || "?"} conv=${conversation?.id} reason=${blockReason} trigger=${reason}`,
  )
}

function deliveryDelayMs() {
  return CRM_DELIVERY_MIN_DELAY_MS + Math.floor(Math.random() * CRM_DELIVERY_JITTER_MS)
}

function recordingDelayMsForAction(action) {
  const sec = Number(action.recordingDelayValue)
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(sec, MAX_RECORDING_DELAY_SECONDS) * 1000
  }
  return resolveRecordingDelayMs(action)
}

async function executeActions(deps, flow, conversation, options = {}) {
  const { prisma, io, sendText } = deps
  const immediate = options.immediate === true
  const flowRunId = options.flowRunId || null
  const actions = Array.isArray(flow.actions) ? flow.actions : []
  const detail = []
  let stageChangedTo = null
  const newlyAddedTagIds = []
  let tagsMutated = false
  let cumulativeDelayMs = 0
  let deliveryQueued = false
  let flowsStopped = false
  let firstDeliveryId = null
  let lastVariantIndex = null
  const stageBeforeId = conversation.kanbanStageId || null

  if (flow?.id && conversation?.id) {
    clearDelayedActionCancel(conversation.id, flow.id)
  }

  async function queueDeliveryRow(data, { delayAfterPreviousMs = 0, requiresPreviousSent = false } = {}) {
    const isFirstInChain = !deliveryQueued
    const chainDelayMs = Math.max(0, Number(delayAfterPreviousMs) || 0)
    deliveryQueued = true
    const jitter = immediate ? 0 : deliveryDelayMs()
    let scheduledAt
    if (isFirstInChain) {
      scheduledAt = new Date(Date.now() + chainDelayMs + jitter)
    } else if (chainDelayMs > 0) {
      scheduledAt = new Date(Date.now() + 86400000)
    } else {
      scheduledAt = new Date(Date.now() + jitter)
    }
    if (!immediate) {
      scheduledAt = bumpScheduledAtPastQuietHours(flow.quietHours, scheduledAt)
    }
    const row = await prisma.crmDelivery.create({
      data: {
        userId: conversation.userId,
        conversationId: conversation.id,
        remoteJid: conversation.remoteJid,
        kind: data.kind || options.deliveryKind || "flow",
        sourceId: flow.id || null,
        body: data.body ?? null,
        mediaType: data.mediaType || "none",
        mediaBase64: data.mediaBase64 || null,
        mediaMime: data.mediaMime || null,
        mediaName: data.mediaName || null,
        presenceDelayMs: data.presenceDelayMs || 0,
        delayAfterPreviousMs: chainDelayMs,
        requiresPreviousSent: Boolean(requiresPreviousSent),
        scheduledAt,
        variantIndex: data.variantIndex != null ? Number(data.variantIndex) : null,
        flowRunId: flowRunId || null,
        actionType: data.actionType || null,
        actionPayload: data.actionPayload || null,
      },
    })
    if (!firstDeliveryId) firstDeliveryId = row.id
    return row
  }

  async function queueMessageDelivery(
    { body, mediaType, mediaBase64, mediaMime, mediaName, presenceDelayMs, variantIndex },
    { delayAfterPreviousMs = 0, requiresPreviousSent = false } = {},
  ) {
    const mt = mediaType && mediaType !== "none" ? String(mediaType) : "none"
    const hasMedia = ["image", "video", "audio", "document"].includes(mt)
    const text = String(body || "").trim()
    if (!text && !hasMedia) return
    if (hasMedia && !String(mediaBase64 || "").trim()) {
      console.error(`[crm-flow] mídia ausente (${mt}) no fluxo ${flow.id || "?"} — ação ignorada`)
      return
    }

    await queueDeliveryRow(
      {
        kind: options.deliveryKind || "flow",
        body: text || null,
        mediaType: mt,
        mediaBase64: hasMedia ? String(mediaBase64 || "") : null,
        mediaMime: hasMedia ? mediaMime || null : null,
        mediaName: hasMedia ? mediaName || null : null,
        presenceDelayMs: mt === "audio" ? Number(presenceDelayMs) || 0 : 0,
        variantIndex,
      },
      { delayAfterPreviousMs, requiresPreviousSent },
    )
  }

  async function queueDelayedAction(action, delayMs, { requiresPreviousSent = false } = {}) {
    const type = String(action?.type || "")
    if (!type || type === "send_message") return
    // Wall-clock absoluto (como o antigo setTimeout): NÃO depende da cadeia de mensagens.
    // Exceção: requiresPreviousSent=true (ex.: add_tag FU QUAL após envio real).
    let scheduledAt = new Date(Date.now() + Math.max(0, Number(delayMs) || 0))
    scheduledAt = bumpScheduledAtPastQuietHours(flow.quietHours, scheduledAt)
    const row = await prisma.crmDelivery.create({
      data: {
        userId: conversation.userId,
        conversationId: conversation.id,
        remoteJid: conversation.remoteJid,
        kind: "flow_action",
        sourceId: flow.id || null,
        body: null,
        mediaType: "none",
        actionType: type,
        actionPayload: action,
        flowRunId: flowRunId || null,
        delayAfterPreviousMs: requiresPreviousSent ? Math.max(500, Number(delayMs) || 500) : 0,
        requiresPreviousSent: Boolean(requiresPreviousSent),
        scheduledAt,
      },
    })
    if (!firstDeliveryId) firstDeliveryId = row.id
    detail.push(`${type}:queued`)
  }

  function recordSendMetric(variantIndex, actionIndex, deliveryId = null) {
    // Testes manuais (immediate) não entram na métrica A/B.
    if (!flow?.id || !conversation?.id || immediate) return
    prisma.crmFlowSendMetric
      .create({
        data: {
          userId: conversation.userId,
          flowId: flow.id,
          conversationId: conversation.id,
          contactId: conversation.contactId || null,
          variantIndex: Number(variantIndex) || 0,
          actionIndex: Number(actionIndex) || 0,
          deliveryId: deliveryId || firstDeliveryId || null,
          flowRunId: flowRunId || null,
          stageBeforeId,
          stageAfterId: conversation.kanbanStageId || null,
        },
      })
      .catch((err) => console.warn("[crm-flow] send metric:", err?.message || err))
  }

  async function runOneAction(action, stepDelayMs, actionIndex = 0) {
    if (flowsStopped) return true
    if (isDelayedActionCancelled(conversation.id, flow.id)) {
      flowsStopped = true
      return true
    }
    // Fluxo pausado no meio da execução: não segue para as próximas ações.
    if (!immediate && flowRunId && flow?.id) {
      const live = await prisma.crmFlow.findUnique({ where: { id: flow.id }, select: { enabled: true, deletedAt: true } })
      if (!live || !live.enabled || live.deletedAt) {
        flowsStopped = true
        return true
      }
    }
    if (await isFlowsStoppedForContact(prisma, conversation.contactId, conversation.contact)) {
      flowsStopped = true
      return true
    }

    const type = String(action?.type || "")
    try {
      if (type === "send_message") {
        let { body, variantIndex } = resolveSendMessageBodyWithMeta(action, conversation.contact)
        lastVariantIndex = variantIndex
        // VESTO: abertura contextual SOMENTE no fluxo QUALIFICANDO (msg das 4 perguntas).
        // NÃO aplicar em FU QUALIFICANDO / FU REC / FU AGEND / DESQUALIFICADO.
        if (
          body &&
          /^QUALIFICANDO$/i.test(String(flow?.name || "").trim()) &&
          String(conversation.userId) === "cmwehh3490rbpmt01rfyypirl"
        ) {
          try {
            const { resolveQualificandoOpening } = require("./leadAlert")
            const recent = await prisma.crmMessage.findMany({
              where: {
                conversationId: conversation.id,
                fromMe: false,
                source: { notIn: ["flow", "ai", "import"] },
              },
              orderBy: { timestamp: "desc" },
              take: 5,
              select: { body: true, type: true },
            })
            const texts = recent
              .reverse()
              .map((m) => {
                if (/image|audio|ptt/i.test(String(m.type || ""))) return "[áudio]"
                return String(m.body || "")
              })
              .filter(Boolean)
            const opening = resolveQualificandoOpening(conversation.contact, texts)
            // Troca só a 1ª linha se parecer saudação genérica; senão prefixa.
            const lines = String(body).split("\n")
            // Troca a 1ª linha se for saudação/abertura genérica do template (ex.: "show, já vou dar uma olhada").
            if (
              lines.length >= 1 &&
              /^(oi|ol[aá]|show|e a[ií])/i.test(lines[0].trim())
            ) {
              lines[0] = opening
              body = lines.join("\n")
            } else {
              body = `${opening}\n\n${body}`
            }
          } catch (err) {
            console.warn("[crm-flow] abertura QUALIFICANDO:", err?.message || err)
          }
        }
        const mediaType = action.mediaType && action.mediaType !== "none" ? String(action.mediaType) : "none"
        const hasMedia = ["image", "video", "audio", "document"].includes(mediaType)
        if (!body && !hasMedia) return false

        const presenceDelayMs = recordingDelayMsForAction(action)

        // Nota de voz: áudio primeiro, texto depois (WhatsApp não aceita legenda em PTT).
        if (hasMedia && mediaType === "audio" && body) {
          await queueMessageDelivery(
            {
              body: null,
              mediaType,
              mediaBase64: action.mediaBase64,
              mediaMime: action.mediaMime,
              mediaName: action.mediaName,
              presenceDelayMs,
              variantIndex,
            },
            { delayAfterPreviousMs: stepDelayMs },
          )
          await queueMessageDelivery(
            { body, mediaType: "none", variantIndex },
            { delayAfterPreviousMs: TEXT_AFTER_AUDIO_MS, requiresPreviousSent: true },
          )
          recordSendMetric(variantIndex, actionIndex)
          detail.push("send_message:audio+text")
          return
        }

        await queueMessageDelivery(
          {
            body,
            mediaType,
            mediaBase64: action.mediaBase64,
            mediaMime: action.mediaMime,
            mediaName: action.mediaName,
            presenceDelayMs,
            variantIndex,
          },
          { delayAfterPreviousMs: stepDelayMs },
        )
        recordSendMetric(variantIndex, actionIndex)
        detail.push(hasMedia ? `send_message:${mediaType}` : "send_message")
      } else if (type === "add_tag" && action.tagId) {
        const tagId = String(action.tagId)
        const existing = await prisma.crmContactTag.findUnique({
          where: { contactId_tagId: { contactId: conversation.contactId, tagId } },
        })
        if (!existing) {
          try {
            await prisma.crmContactTag.create({
              data: { contactId: conversation.contactId, tagId },
            })
            newlyAddedTagIds.push(tagId)
            const tag = await prisma.crmTag.findUnique({ where: { id: tagId }, select: { name: true } })
            await logContactActivity(prisma, {
              userId: conversation.userId,
              contactId: conversation.contactId,
              type: "tag_added",
              payload: { tagId, tagName: tag?.name || null, source: "flow", flowId: flow.id || null },
            }).catch((err) => console.error("[crm-activity] flow tag_added:", err?.message || err))
            if (tag?.name) {
              const { fireMetaForNewContactTag } = require("./metaConversions")
              fireMetaForNewContactTag(prisma, {
                userId: conversation.userId,
                contactId: conversation.contactId,
                tagName: tag.name,
              }).catch(() => {})
            }
          } catch (err) {
            if (err?.code !== "P2002") throw err
          }
        }
        detail.push("add_tag")
      } else if (type === "remove_tag" && action.tagId) {
        const tagId = String(action.tagId)
        const deleted = await prisma.crmContactTag.deleteMany({
          where: { contactId: conversation.contactId, tagId },
        })
        if (deleted.count > 0) tagsMutated = true
        detail.push("remove_tag")
      } else if (type === "move_stage" && action.stageId) {
        const stageId = String(action.stageId)
        if ((conversation.kanbanStageId || null) === stageId) {
          detail.push("move_stage:already")
        } else {
          const previousStageId = conversation.kanbanStageId || null
          await prisma.crmConversation.update({
            where: { id: conversation.id },
            data: { kanbanStageId: stageId },
          })
          conversation.kanbanStageId = stageId
          stageChangedTo = stageId
          const stage = await prisma.crmKanbanStage.findUnique({ where: { id: stageId }, select: { name: true } })
          await logContactActivity(prisma, {
            userId: conversation.userId,
            contactId: conversation.contactId,
            type: "stage_changed",
            payload: {
              stageId,
              stageName: stage?.name || null,
              previousStageId,
              source: "flow",
              flowId: flow.id || null,
            },
          }).catch((err) => console.error("[crm-activity] flow stage_changed:", err?.message || err))
          detail.push("move_stage")
        }
      } else if (type === "assign_ai") {
        await prisma.crmConversation.update({
          where: { id: conversation.id },
          data: { aiEnabled: true, assignedTo: "ai", aiAgentId: action.agentId ? String(action.agentId) : undefined },
        })
        await require("./humanPending").closeIfAgentBack(prisma, conversation.id)
        detail.push("assign_ai")
      } else if (type === "set_status" && action.value) {
        await prisma.crmConversation.update({
          where: { id: conversation.id },
          data: { status: String(action.value) },
        })
        detail.push("set_status")
      } else if (type === "stop_flows") {
        await stopFlowsForContact(prisma, {
          contactId: conversation.contactId,
          conversationId: conversation.id,
          userId: conversation.userId,
          reason: `flow:${flow.id || "test"}`,
        })
        flowsStopped = true
        if (conversation.contact) conversation.contact.flowsStoppedAt = new Date()
        detail.push("stop_flows")
        return true
      }
    } catch (err) {
      console.error(`[crm-flow] ação ${type} falhou (flow ${flow.id}):`, err?.message || err)
    }
    return false
  }

  let queuedSendInRun = false
  const pendingTagsAfterSend = []
  for (let actionIndex = 0; actionIndex < actions.length; actionIndex += 1) {
    const action = actions[actionIndex]
    if (flowsStopped) break
    const stepDelayMs = immediate ? 0 : resolveActionDelayMs(action)
    cumulativeDelayMs += stepDelayMs
    const type = String(action?.type || "")

    // add_tag amarrado ao envio WhatsApp (não no agendamento / quiet hours).
    if (!immediate && type === "add_tag") {
      const hasLaterSend = actions
        .slice(actionIndex + 1)
        .some((a) => String(a?.type || "") === "send_message")
      if (queuedSendInRun) {
        await queueDelayedAction(action, Math.max(cumulativeDelayMs, 800), { requiresPreviousSent: true })
        continue
      }
      if (hasLaterSend) {
        pendingTagsAfterSend.push(action)
        continue
      }
    }

    // Ações não-send com delay: mesma fila persistente (CrmDelivery kind=flow_action).
    if (!immediate && cumulativeDelayMs > 0 && type !== "send_message") {
      await queueDelayedAction(action, cumulativeDelayMs)
      continue
    }

    const stopped = await runOneAction(action, stepDelayMs, actionIndex)
    if (type === "send_message") {
      queuedSendInRun = true
      for (const tagAction of pendingTagsAfterSend) {
        // eslint-disable-next-line no-await-in-loop
        await queueDelayedAction(tagAction, 800, { requiresPreviousSent: true })
      }
      pendingTagsAfterSend.length = 0
    }
    if (stopped) break
  }

  if ((stageChangedTo || newlyAddedTagIds.length || tagsMutated) && io) {
    const updated = await prisma.crmConversation.findUnique({
      where: { id: conversation.id },
      include: CONVERSATION_INCLUDE,
    })
    if (updated) {
      emitCrmEvent(io, conversation.userId, "crm:conversation", {
        conversation: formatConversationRow(updated),
      })
      if (stageChangedTo) {
        onStageChange({ prisma, io, sendText }, { conversation: updated, stageId: stageChangedTo }).catch((err) =>
          console.error("[crm-flow] stage_change:", err?.message || err),
        )
      }
      for (const tagId of newlyAddedTagIds) {
        onTagAdded({ prisma, io, sendText }, { conversation: updated, tagId }).catch((err) =>
          console.error("[crm-flow] tag_added:", err?.message || err),
        )
      }
    }
  }

  return {
    detail,
    firstDeliveryId,
    variantIndex: lastVariantIndex,
    stageBeforeId,
    stageAfterId: conversation.kanbanStageId || stageChangedTo || null,
  }
}

/**
 * Simula (dry-run) o que o endpoint /crm/flows/:id/test faria — sem enviar nem mutar.
 * Retorna mensagens, tags e etapas que mudariam.
 */
async function previewFlowOnConversation(prisma, { flow, conversationId, userId }) {
  const conversation = await prisma.crmConversation.findFirst({
    where: { id: String(conversationId), userId },
    include: CONVERSATION_INCLUDE,
  })
  if (!conversation) {
    const err = new Error("Conversa não encontrada.")
    err.code = "NOT_FOUND"
    throw err
  }

  const actions = Array.isArray(flow.actions) ? flow.actions : []
  const mensagens = []
  const tagsAdd = []
  const tagsRemove = []
  let etapaDestino = null
  const outros = []

  const tagIds = [
    ...new Set(
      actions
        .filter((a) => a?.tagId && (a.type === "add_tag" || a.type === "remove_tag"))
        .map((a) => String(a.tagId)),
    ),
  ]
  const stageIds = [
    ...new Set(actions.filter((a) => a?.type === "move_stage" && a.stageId).map((a) => String(a.stageId))),
  ]
  const [tags, stages] = await Promise.all([
    tagIds.length
      ? prisma.crmTag.findMany({ where: { id: { in: tagIds } }, select: { id: true, name: true } })
      : [],
    stageIds.length
      ? prisma.crmKanbanStage.findMany({ where: { id: { in: stageIds } }, select: { id: true, name: true } })
      : [],
  ])
  const tagById = Object.fromEntries(tags.map((t) => [t.id, t.name]))
  const stageById = Object.fromEntries(stages.map((s) => [s.id, s.name]))
  const currentStageName = conversation.kanbanStage?.name || null

  for (const action of actions) {
    const type = String(action?.type || "")
    if (type === "send_message") {
      const body = resolveSendMessageBody(action, conversation.contact)
      const mediaType = action.mediaType && action.mediaType !== "none" ? String(action.mediaType) : "none"
      const hasMedia = ["image", "video", "audio", "document"].includes(mediaType)
      if (!body && !hasMedia) continue
      mensagens.push({
        texto: body || null,
        midia: hasMedia ? mediaType : null,
        delay_ms: resolveActionDelayMs(action),
      })
    } else if (type === "add_tag" && action.tagId) {
      tagsAdd.push(tagById[String(action.tagId)] || String(action.tagId))
    } else if (type === "remove_tag" && action.tagId) {
      tagsRemove.push(tagById[String(action.tagId)] || String(action.tagId))
    } else if (type === "move_stage" && action.stageId) {
      const sid = String(action.stageId)
      etapaDestino = {
        de: currentStageName,
        para: stageById[sid] || sid,
        ja_esta: (conversation.kanbanStageId || null) === sid,
      }
    } else if (type === "assign_ai") {
      outros.push({ tipo: "assign_ai", agentId: action.agentId || null })
    } else if (type === "set_status") {
      outros.push({ tipo: "set_status", value: action.value || null })
    } else if (type === "stop_flows") {
      outros.push({ tipo: "stop_flows" })
    }
  }

  const trigger = normalizeTrigger(flow.trigger)
  return {
    dry_run: true,
    flowId: flow.id,
    flowName: flow.name,
    trigger,
    cooldownHorasPorContato: flow.cooldownPerContactHours,
    conversationId: conversation.id,
    contato: conversation.contact?.savedName || conversation.contact?.pushName || conversation.contact?.phone || "",
    telefone: conversation.contact?.phone || null,
    mensagens,
    tags_adicionar: tagsAdd,
    tags_remover: tagsRemove,
    etapa: etapaDestino,
    outros,
  }
}

/** Executa um fluxo manualmente em uma conversa (teste) — ignora cooldown e quiet hours. */
async function testFlowOnConversation(deps, { flow, conversationId, userId }) {
  const { prisma } = deps
  const conversation = await prisma.crmConversation.findFirst({
    where: { id: String(conversationId), userId },
    include: CONVERSATION_INCLUDE,
  })
  if (!conversation) {
    const err = new Error("Conversa não encontrada.")
    err.code = "NOT_FOUND"
    throw err
  }

  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (!conn?.connected) {
    const err = new Error("WhatsApp desconectado. Conecte antes de testar.")
    err.code = "WHATSAPP_NOT_CONNECTED"
    throw err
  }

  const result = await executeActions(deps, flow, conversation, { immediate: true, deliveryKind: "flow" })
  const detail = Array.isArray(result?.detail) ? result.detail : result

  if (flow.id) {
    await prisma.crmFlowRun.create({
      data: {
        userId,
        flowId: flow.id,
        conversationId: conversation.id,
        status: "ok",
        triggerKey: `test:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
        detail: `test: ${(detail || []).join(", ") || "sem ações"}`,
        variantIndex: result?.variantIndex ?? null,
        deliveryId: result?.firstDeliveryId || null,
        stageBeforeId: result?.stageBeforeId || null,
        stageAfterId: result?.stageAfterId || null,
      },
    })
  }

  return {
    detail,
    conversationId: conversation.id,
    contactName: conversation.contact?.savedName || conversation.contact?.pushName || conversation.contact?.phone || "",
  }
}

async function runFlow(deps, flow, conversation, reason) {
  const { prisma } = deps
  // SDR ativo nesta conversa: silencia BOAS VINDAS / QUALIFICANDO / FUs antigos (sem duplicar).
  // Contatos com ATENDIMENTO HUMANO / excluídos continuam com os fluxos.
  try {
    const { shouldSuppressFlowForCutover, shouldSuppressFlowForSdr, getSdrMode } = require("./crmAiSdrConfig")
    let sdrState = conversation.sdrState || null
    if (!sdrState && conversation?.id && prisma.crmAiSdrState) {
      sdrState = await prisma.crmAiSdrState.findUnique({ where: { conversationId: conversation.id } }).catch(() => null)
    }
    const convoWithState = { ...conversation, sdrState }
    const modeHint = getSdrMode() === "auto" ? "auto" : undefined
    if (shouldSuppressFlowForSdr(flow?.name, convoWithState, { effectiveMode: modeHint })) {
      await recordSkippedFlowRun(prisma, flow, conversation, reason, "sdr_active_suppress")
      warnSkippedFlow(flow, conversation, reason, "sdr_active_suppress")
      return false
    }
    if (shouldSuppressFlowForCutover(flow?.name, conversation)) {
      await recordSkippedFlowRun(prisma, flow, conversation, reason, "sdr_cutover_suppress")
      warnSkippedFlow(flow, conversation, reason, "sdr_cutover_suppress")
      return false
    }
  } catch {
    /* ok */
  }
  // Agentes IA v2: fluxos marcados para silenciar na convivência com o agente.
  try {
    if (await require("./agents/engine").shouldSuppressFlow(prisma, flow, conversation)) {
      await recordSkippedFlowRun(prisma, flow, conversation, reason, "agente_ia_suppress")
      warnSkippedFlow(flow, conversation, reason, "agente_ia_suppress")
      return false
    }
  } catch (err) {
    console.warn("[agents] suprimir fluxo:", err?.message || err)
  }
  const blockReason = await getFlowBlockReason(prisma, flow, conversation)
  if (blockReason) {
    await recordSkippedFlowRun(prisma, flow, conversation, reason, blockReason)
    warnSkippedFlow(flow, conversation, reason, blockReason)
    return false
  }

  // Exactly-once: reivindica a janela antes de executar (dois workers → um ganha).
  const claimed = await claimFlowRun(prisma, flow, conversation, reason)
  if (!claimed) {
    warnSkippedFlow(flow, conversation, reason, "race_lost")
    return false
  }

  let result
  try {
    result = await executeActions(deps, flow, conversation, { flowRunId: claimed.id })
  } catch (err) {
    await prisma.crmFlowRun
      .update({
        where: { id: claimed.id },
        data: { status: "error", detail: `${reason}: ${err?.message || err}` },
      })
      .catch(() => {})
    throw err
  }
  const detail = Array.isArray(result?.detail) ? result.detail : result
  // Só no-op (ex.: já estava no estágio) → marca claimed como skipped sem queimar fila.
  const meaningful = (detail || []).filter((d) => {
    const s = String(d || "")
    return s && !s.endsWith(":already")
  })
  if (!meaningful.length) {
    await prisma.crmFlowRun
      .update({
        where: { id: claimed.id },
        data: {
          status: "skipped",
          detail: `${reason}: noop`,
          stageAfterId: conversation.kanbanStageId || null,
        },
      })
      .catch(() => {})
    return false
  }

  await processPendingCrmDeliveries(deps).catch((err) =>
    console.error("[crm-flow] processPendingCrmDeliveries:", err?.message || err),
  )
  // Flush curto: o scheduler (30s) entrega o restante — evita segurar event loop 90s por fluxo.
  flushCrmDeliveries(deps, { conversationId: conversation.id, maxMs: 8000 }).catch((err) =>
    console.error("[crm-flow] flushCrmDeliveries:", err?.message || err),
  )

  const hasSend = meaningful.some((d) => String(d).startsWith("send_message"))
  let runStatus = "ok"
  if (hasSend && flow.id) {
    const deliveries = await prisma.crmDelivery.findMany({
      where: {
        conversationId: conversation.id,
        sourceId: flow.id,
        kind: { in: ["flow", "flow_action"] },
        createdAt: { gte: new Date(Date.now() - 120000) },
      },
      select: { status: true },
    })
    const sent = deliveries.some((d) => d.status === "sent")
    const pending = deliveries.some((d) => ["pending", "sending"].includes(d.status))
    const allFailed = deliveries.length > 0 && deliveries.every((d) => d.status === "failed")
    if (allFailed && !sent && !pending) runStatus = "failed"
  }

  await prisma.crmFlowRun
    .update({
      where: { id: claimed.id },
      data: {
        status: runStatus,
        detail: `${reason}: ${meaningful.join(", ") || "sem ações"}${runStatus === "failed" ? " (envio falhou)" : ""}`,
        variantIndex: result?.variantIndex ?? null,
        deliveryId: result?.firstDeliveryId || null,
        stageAfterId: result?.stageAfterId || conversation.kanbanStageId || null,
      },
    })
    .catch((err) => console.error("[crm-flow] finalize run:", err?.message || err))
  return runStatus === "ok"
}

async function loadEnabledFlows(prisma, userId, triggerType) {
  const flows = await prisma.crmFlow.findMany({ where: { userId, enabled: true, deletedAt: null } })
  return flows.filter((f) => normalizeTrigger(f.trigger)?.type === triggerType)
}

/**
 * Lead respondeu: cancela CrmDelivery pendentes de fluxos no_reply desta conversa.
 * Motivo fixo "lead_respondeu" (auditoria / métricas).
 */
async function onLeadInboundCancelNoReply(deps, { conversation }) {
  const { prisma } = deps
  if (!conversation?.id || !conversation?.userId) return { cancelled: 0 }
  const noReplyFlows = await loadEnabledFlows(prisma, conversation.userId, "no_reply")
  const flowIds = noReplyFlows.map((f) => f.id).filter(Boolean)
  if (!flowIds.length) {
    // Ainda cancela qualquer delivery kind=flow desta conversa cujo fluxo fonte seja no_reply
    // (mesmo se o fluxo foi pausado depois de enfileirar).
    const pending = await prisma.crmDelivery.findMany({
      where: { conversationId: conversation.id, kind: { in: ["flow", "flow_action"] }, status: "pending" },
      select: { sourceId: true },
    })
    const sourceIds = [...new Set(pending.map((d) => d.sourceId).filter(Boolean))]
    if (!sourceIds.length) return { cancelled: 0 }
    const flows = await prisma.crmFlow.findMany({
      where: { id: { in: sourceIds } },
      select: { id: true, trigger: true },
    })
    const ids = flows.filter((f) => normalizeTrigger(f.trigger)?.type === "no_reply").map((f) => f.id)
    if (!ids.length) return { cancelled: 0 }
    return cancelPendingFlowDeliveries(prisma, conversation.id, {
      flowIds: ids,
      reason: "lead_respondeu",
    })
  }
  return cancelPendingFlowDeliveries(prisma, conversation.id, {
    flowIds,
    reason: "lead_respondeu",
  })
}

/**
 * Remove tags de gatilho contact_reply após tentativa (mesmo se cooldown bloqueou o fluxo).
 * Evita cadência cruzada FU RECEPÇÃO × QUALIFICANDO.
 */
async function clearContactReplyTriggerTags(prisma, conversation, matchedTagIds) {
  const ids = [...new Set((matchedTagIds || []).filter(Boolean).map(String))]
  if (!ids.length || !conversation?.contactId) return []
  const removed = []
  for (const tagId of ids) {
    const deleted = await prisma.crmContactTag.deleteMany({
      where: { contactId: conversation.contactId, tagId },
    })
    if (deleted.count > 0) removed.push(tagId)
  }
  return removed
}

/** Chamado quando chega mensagem do contato (nunca fromMe/flow/ai). */
/** Mensagens da conversa anteriores a esta (qualquer direção/origem). */
async function countMessagesBefore(prisma, conversationId, message) {
  const at = message?.timestamp || message?.createdAt || null
  const where = { conversationId }
  if (message?.id) where.id = { not: message.id }
  if (at) where.timestamp = { lt: new Date(at) }
  return prisma.crmMessage.count({ where })
}

async function onCrmMessage(deps, { conversation, message, isNewConversation, dispatchNewConversation }) {
  if (!conversation || !message) return
  if (message.fromMe || ["flow", "ai"].includes(message.source)) return
  if (isFlowsStopped(conversation.contact)) return
  if (await isFlowsStoppedForContact(deps.prisma, conversation.contactId, conversation.contact)) return
  try {
    const { isInternalNotifyContact } = require("./internalNotify")
    if (isInternalNotifyContact(conversation.contact)) return
  } catch {
    /* ignore */
  }
  const { prisma } = deps

  const eventAt = message.timestamp || message.createdAt || new Date()

  // VESTO: lista/broadcast (catálogo/promo) — não conta como resposta, não dispara fluxos.
  if (String(conversation.userId) === VESTO_USER_ID) {
    try {
      const { isBroadcastListMessage } = require("./leadAlertParse")
      if (isBroadcastListMessage(message.body)) {
        const alreadyTagged = await contactHasTagNamed(
          prisma,
          conversation.contactId,
          conversation.userId,
          TAG_LISTA_BROADCAST,
        )
        await ensureContactTagNamed(prisma, {
          contactId: conversation.contactId,
          userId: conversation.userId,
          tagName: TAG_LISTA_BROADCAST,
          color: "#f59e0b",
        }).catch((err) => console.warn("[crm-flow] LISTA/BROADCAST tag:", err?.message || err))
        // Alerta leve ao Leo (1x) — nunca envia nada ao lead.
        if (!alreadyTagged && deps?.sendText) {
          try {
            const { formatAlertMessage, VESTO_USER_ID: VU } = require("./leadAlert")
            if (String(conversation.userId) === String(VU)) {
              const text = formatAlertMessage({
                kind: "broadcast",
                contact: conversation.contact,
              })
              require("./alertRetry").alertLeo(deps, { conversation, text, kind: "broadcast" }).catch((err) =>
                console.warn("[crm-flow] broadcast alert:", err?.message || err),
              )
            }
          } catch (alertErr) {
            console.warn("[crm-flow] broadcast alert require:", alertErr?.message || alertErr)
          }
        }
        return { skipped: true, reason: "broadcast_list" }
      }
    } catch (err) {
      console.warn("[crm-flow] broadcast check:", err?.message || err)
    }
  }

  // Auto-resposta / ausência WA Business: ANTES de cancelar no_reply ou disparar contact_reply.
  // Regra: <15s após nossa msg + (padrão | texto repetido | flag automática da API).
  try {
    const { isAutoReplyMessage } = require("./leadAlertParse")
    const lastOut = await prisma.crmMessage.findFirst({
      where: {
        conversationId: conversation.id,
        fromMe: true,
        timestamp: { lt: eventAt },
        source: { notIn: ["import"] },
      },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true },
    })
    const delta = lastOut ? new Date(eventAt) - new Date(lastOut.timestamp) : null
    const prevInbound = await prisma.crmMessage.findMany({
      where: {
        conversationId: conversation.id,
        fromMe: false,
        timestamp: { lt: eventAt },
        source: { notIn: ["flow", "ai", "import"] },
        id: message.id ? { not: message.id } : undefined,
      },
      orderBy: { timestamp: "desc" },
      take: 20,
      select: { body: true },
    })
    const autoReply = isAutoReplyMessage(message.body, delta, {
      previousBodies: prevInbound.map((m) => m.body).filter(Boolean),
      raw: message.raw,
    })
    if (autoReply) {
      // Skip SÓ desta mensagem. Tag AUTO-RESPOSTA é marcador informativo —
      // não pausa fluxos nem bloqueia respostas reais posteriores do mesmo contato.
      try {
        if (conversation.contactId && conversation.userId) {
          let tag = await prisma.crmTag.findFirst({
            where: { userId: conversation.userId, name: "AUTO-RESPOSTA" },
          })
          if (!tag) {
            tag = await prisma.crmTag.create({
              data: { userId: conversation.userId, name: "AUTO-RESPOSTA", color: "#a78bfa" },
            })
          }
          await prisma.crmContactTag.upsert({
            where: { contactId_tagId: { contactId: conversation.contactId, tagId: tag.id } },
            create: { contactId: conversation.contactId, tagId: tag.id },
            update: {},
          })
        }
      } catch (tagErr) {
        console.warn("[crm-flow] AUTO-RESPOSTA tag:", tagErr?.message || tagErr)
      }
      return { skipped: true, reason: "auto_reply" }
    }
  } catch (err) {
    console.warn("[crm-flow] auto_reply check:", err?.message || err)
  }

  // Resposta do lead cancela follow-ups no_reply pendentes (antes de disparar novos fluxos).
  if (!isNewConversation) {
    await onLeadInboundCancelNoReply(deps, { conversation }).catch((err) =>
      console.error("[crm-flow] lead cancel no_reply:", err?.message || err),
    )
  }

  if (isNewConversation || dispatchNewConversation) {
    // BOAS VINDAS só em conversa sem NENHUMA mensagem anterior (enviada ou recebida, qualquer origem).
    const priorAny = await countMessagesBefore(prisma, conversation.id, message)
    const newConversationFlows =
      priorAny === 0 ? await loadEnabledFlows(prisma, conversation.userId, "new_conversation") : []
    for (const flow of newConversationFlows) {
      if (!isEventAfterFlowActivation(flow, eventAt)) continue
      await runFlow(deps, flow, conversation, "new_conversation").catch((err) =>
        console.error("[crm-flow] new_conversation:", err?.message || err),
      )
    }
    // VESTO: perfil WhatsApp Business na 1ª mensagem (não bloqueia fluxos)
    if (String(conversation.userId) === "cmwehh3490rbpmt01rfyypirl" && conversation.contact) {
      try {
        const { enrichContactWaBusinessProfile } = require("./waBusinessProfile")
        enrichContactWaBusinessProfile(deps, {
          userId: conversation.userId,
          contact: conversation.contact,
        }).catch((err) => console.warn("[wa-biz] new_conversation:", err?.message || err))
      } catch (err) {
        console.warn("[wa-biz] require:", err?.message || err)
      }
    }
  }

  for (const flow of await loadEnabledFlows(prisma, conversation.userId, "keyword")) {
    const trigger = normalizeTrigger(flow.trigger)
    if (trigger && keywordMatches(trigger, message.body)) {
      if (!isEventAfterFlowActivation(flow, eventAt)) continue
      await runFlow(deps, flow, conversation, "keyword").catch((err) =>
        console.error("[crm-flow] keyword:", err?.message || err),
      )
    }
  }

  // Resposta do lead em conversa existente; tags opcionais; firstReplyOnly opcional.
  if (!isNewConversation) {
    const tagsToClear = new Set()
    for (const flow of await loadEnabledFlows(prisma, conversation.userId, "contact_reply")) {
      const trigger = normalizeTrigger(flow.trigger)
      if (!trigger) continue
      if (!isEventAfterFlowActivation(flow, eventAt)) continue
      if (trigger.tagIds?.length) {
        const ok = await contactHasAnyTag(prisma, conversation.contactId, trigger.tagIds)
        if (!ok) continue
        // Marca para remoção mesmo se cooldown/conditions bloquearem o run.
        for (const tid of trigger.tagIds) tagsToClear.add(String(tid))
      }
      if (trigger.firstReplyOnly) {
        const inboundCount = await prisma.crmMessage.count({
          where: {
            conversationId: conversation.id,
            fromMe: false,
            source: { notIn: ["flow", "ai"] },
          },
        })
        // Conta inclui a mensagem atual já persistida → só a 1ª inbound.
        if (inboundCount > 1) continue
      }
      await runFlow(deps, flow, conversation, "contact_reply").catch((err) =>
        console.error("[crm-flow] contact_reply:", err?.message || err),
      )
    }
    // Garante remoção das tags de gatilho (ex.: RECEPÇÃO) mesmo com QUALIFICANDO em cooldown.
    if (tagsToClear.size) {
      const removed = await clearContactReplyTriggerTags(prisma, conversation, [...tagsToClear]).catch((err) => {
        console.error("[crm-flow] clear contact_reply tags:", err?.message || err)
        return []
      })
      if (removed?.length) {
        for (const tagId of removed) {
          await cancelFlowsBrokenByStageOrTag(deps, { conversation, removedTagId: tagId }).catch(() => {})
        }
      }
    }
  }
}

/**
 * Cancela CrmDelivery pendentes de fluxos (e ações setTimeout) para uma conversa.
 * @param {{ flowIds?: string[]|null, reason?: string }} opts
 *   flowIds null/undefined = todos os kind=flow da conversa com cancelIfHumanReplies
 *   (quando reason é human). Para condition-broken, passa flowIds explícitos.
 */
async function cancelPendingFlowDeliveries(prisma, conversationId, opts = {}) {
  if (!prisma || !conversationId) return { cancelled: 0 }
  const reason = String(opts.reason || "cancelled")
  const flowIds = Array.isArray(opts.flowIds) ? opts.flowIds.filter(Boolean) : null

  const where = {
    conversationId,
    kind: { in: ["flow", "flow_action"] },
    status: "pending",
  }
  if (flowIds?.length) {
    where.sourceId = { in: flowIds }
  } else if (opts.onlyCancelIfHumanReplies) {
    const flows = await prisma.crmFlow.findMany({
      where: { cancelIfHumanReplies: true },
      select: { id: true },
    })
    const ids = flows.map((f) => f.id)
    if (!ids.length) return { cancelled: 0 }
    where.sourceId = { in: ids }
  }

  const result = await prisma.crmDelivery.updateMany({
    where,
    data: { status: "cancelled", error: reason },
  })

  if (flowIds?.length) {
    for (const id of flowIds) markDelayedActionsCancelled(conversationId, id)
  } else {
    markDelayedActionsCancelled(conversationId, null)
  }

  return { cancelled: result.count || 0 }
}

/**
 * Fluxo pausado/excluído: cancela TODAS as execuções pendentes dele (todas as conversas),
 * inclusive as que estão esperando o delay entre ações.
 */
async function cancelPendingDeliveriesForFlow(prisma, flowId, reason = "fluxo_pausado") {
  if (!prisma || !flowId) return { cancelled: 0 }
  const result = await prisma.crmDelivery.updateMany({
    where: { sourceId: String(flowId), kind: { in: ["flow", "flow_action"] }, status: "pending" },
    data: { status: "cancelled", error: reason },
  })
  return { cancelled: result.count || 0 }
}

/**
 * Entrega de fluxo real (não teste manual) cujo fluxo está pausado, excluído ou não existe mais.
 * Teste manual (flowRunId nulo) roda mesmo com o fluxo pausado, como antes.
 */
async function isDeliveryFlowPaused(prisma, delivery) {
  if (!delivery?.sourceId || !delivery.flowRunId) return false
  if (delivery.kind !== "flow" && delivery.kind !== "flow_action") return false
  const flow = await prisma.crmFlow.findUnique({
    where: { id: String(delivery.sourceId) },
    select: { enabled: true, deletedAt: true },
  })
  return !flow || !flow.enabled || Boolean(flow.deletedAt)
}

/**
 * Humano enviou mensagem (CRM manual, celular/webhook, ou Claude MCP).
 * Cancela fila cancelIfHumanReplies; na VESTO marca ATENDIMENTO HUMANO (bloqueia FU QUAL/FU REC).
 */
async function onHumanOutboundMessage(deps, { conversationId, userId = null }) {
  const { prisma } = deps
  if (!conversationId) return { cancelled: 0 }
  require("./humanPending").onHumanOutbound(prisma, conversationId)
  // Agentes IA v2: humano respondeu → pausa o agente nesta conversa (ignora eco dos envios do próprio agente).
  try {
    require("./agents/engine")
      .onHumanOutbound(deps, { conversationId })
      .catch((err) => console.warn("[agents] pausa humana:", err?.message || err))
  } catch {
    /* ok */
  }
  const cancelled = await cancelPendingFlowDeliveries(prisma, conversationId, {
    onlyCancelIfHumanReplies: true,
    reason: "Humano respondeu antes do envio automático.",
  })

  try {
    const convo =
      userId
        ? { id: conversationId, userId, contactId: null }
        : await prisma.crmConversation.findUnique({
            where: { id: conversationId },
            select: { id: true, userId: true, contactId: true },
          })
    const uid = userId || convo?.userId
    let contactId = convo?.contactId
    if (String(uid) === VESTO_USER_ID) {
      if (!contactId) {
        const full = await prisma.crmConversation.findUnique({
          where: { id: conversationId },
          select: { contactId: true },
        })
        contactId = full?.contactId
      }
      if (contactId) {
        await ensureContactTagNamed(prisma, {
          contactId,
          userId: uid,
          tagName: TAG_ATENDIMENTO_HUMANO,
          color: "#38bdf8",
        })
        // Interruptor "IA ativa" passa a mostrar o estado real (SDR bloqueado pela tag).
        const { syncConversationAiFlag } = require("./crmAiSdrVesto")
        await syncConversationAiFlag(deps, { conversationId, userId: uid, enabled: false })
      }
    }
  } catch (err) {
    console.warn("[crm-flow] ATENDIMENTO HUMANO tag:", err?.message || err)
  }

  return cancelled
}

/** Extrai stageId / tagIds que o fluxo exige como condição de disparo. */
function flowRequiredStageAndTags(flow) {
  const stages = new Set()
  const tags = new Set()
  const trigger = normalizeTrigger(flow?.trigger)
  if (trigger?.type === "stage_change" && trigger.stageId) stages.add(String(trigger.stageId))
  if (trigger?.type === "contact_reply" && Array.isArray(trigger.tagIds)) {
    for (const id of trigger.tagIds) tags.add(String(id))
  }
  if (trigger?.type === "tag_added" && trigger.tagId) tags.add(String(trigger.tagId))

  const conditions = Array.isArray(flow?.conditions) ? flow.conditions : []
  for (const cond of conditions) {
    const type = String(cond?.type || "")
    if (type === "stage_is") {
      stages.add(cond.value === "__none__" || cond.value == null ? "__none__" : String(cond.value))
    } else if (type === "has_tag") {
      if (cond.value) tags.add(String(cond.value))
    } else if (type === "has_any_tag") {
      try {
        const ids = JSON.parse(String(cond.value || "[]"))
        if (Array.isArray(ids)) for (const id of ids) tags.add(String(id))
      } catch {
        /* ignore */
      }
    }
  }
  return { stages, tags }
}

/**
 * Quando o card sai do estágio ou perde tag que era condição do fluxo,
 * cancela deliveries pendentes daquele fluxo nesta conversa.
 */
async function cancelFlowsBrokenByStageOrTag(deps, { conversation, previousStageId = undefined, removedTagId = null }) {
  const { prisma } = deps
  if (!conversation?.id || !conversation?.userId) return { cancelled: 0 }

  const flows = await prisma.crmFlow.findMany({
    where: { userId: conversation.userId, enabled: true, deletedAt: null },
  })
  const brokenIds = []
  const currentStageKey =
    conversation.kanbanStageId == null || conversation.kanbanStageId === ""
      ? "__none__"
      : String(conversation.kanbanStageId)

  for (const flow of flows) {
    const { stages, tags } = flowRequiredStageAndTags(flow)
    let broken = false
    if (previousStageId !== undefined && stages.size && !stages.has(currentStageKey)) {
      broken = true
    }
    if (removedTagId && tags.has(String(removedTagId))) {
      // Para has_any_tag / contact_reply com várias tags: só quebra se NÃO restar nenhuma.
      if (tags.size <= 1) {
        broken = true
      } else {
        const stillHas = await contactHasAnyTag(prisma, conversation.contactId, [...tags])
        if (!stillHas) broken = true
      }
    }
    if (broken) brokenIds.push(flow.id)
  }

  if (!brokenIds.length) return { cancelled: 0 }
  return cancelPendingFlowDeliveries(prisma, conversation.id, {
    flowIds: brokenIds,
    reason: "Condição do fluxo deixou de ser verdadeira (estágio/tag).",
  })
}

/**
 * Chamado quando um card muda de estágio no Kanban (só na transição — não varre quem já está).
 * `cancelBrokenConditions` + `previousStageId`: use em mudanças externas (UI/WA),
 * NÃO ao mover estágio de dentro do próprio fluxo (senão cancela a fila do run atual).
 */
async function onStageChange(deps, { conversation, stageId, eventAt = null, previousStageId = undefined, cancelBrokenConditions = false }) {
  const { prisma } = deps
  try {
    require("./agents/engine")
      .onKanbanStageChanged(deps, { conversation, stageId })
      .catch((err) => console.warn("[agents] etapa:", err?.message || err))
  } catch {
    /* ok */
  }
  if (cancelBrokenConditions) {
    await cancelFlowsBrokenByStageOrTag(deps, {
      conversation: { ...conversation, kanbanStageId: stageId },
      previousStageId: previousStageId !== undefined ? previousStageId : conversation?.kanbanStageId,
    }).catch((err) => console.warn("[crm-flow] cancel on stage leave:", err?.message || err))
  }
  if (isFlowsStopped(conversation?.contact)) return
  if (await isFlowsStoppedForContact(prisma, conversation?.contactId, conversation?.contact)) return
  // Coluna virtual "Sem estágio" no board = kanbanStageId null → chave __none__ no trigger.
  const targetKey = stageId == null || stageId === "" ? "__none__" : String(stageId)
  const happenedAt = eventAt ? new Date(eventAt) : new Date()
  for (const flow of await loadEnabledFlows(prisma, conversation.userId, "stage_change")) {
    const trigger = normalizeTrigger(flow.trigger)
    if (!trigger) continue
    // Só dispara se a entrada no estágio for depois da ativação do fluxo.
    if (!isEventAfterFlowActivation(flow, happenedAt)) continue
    if (!trigger.stageId || trigger.stageId === targetKey) {
      await runFlow(deps, flow, conversation, "stage_change").catch((err) =>
        console.error("[crm-flow] stage_change:", err?.message || err),
      )
    }
  }
}

/** Tag removida do contato — cancela filas cujas condições dependiam dela. */
async function onTagRemoved(deps, { conversation, tagId }) {
  if (!conversation || !tagId) return
  try {
    const { isEnviarProRaulTag, handleEnviarProRaulTagRemoved } = require("./crmAiSdrEnviarProRaul")
    if (isEnviarProRaulTag(tagId)) {
      await handleEnviarProRaulTagRemoved(deps, { conversation, tagId }).catch(() => {})
    }
  } catch {
    /* ok */
  }
  await cancelFlowsBrokenByStageOrTag(deps, {
    conversation,
    removedTagId: String(tagId),
  }).catch((err) => console.warn("[crm-flow] cancel on tag remove:", err?.message || err))
}

/** Chamado quando uma tag é vinculada de fato ao contato (não no re-add). */
async function onTagAdded(deps, { conversation, tagId }) {
  if (!conversation || !tagId) return
  const { prisma } = deps
  if (isFlowsStopped(conversation.contact)) return
  if (await isFlowsStoppedForContact(prisma, conversation.contactId, conversation.contact)) return
  const wanted = String(tagId)
  const eventAt = new Date()

  // ENVIAR PRO RAUL (manual Leo) — pacote ao Raul sem avisar o lead
  try {
    const { isEnviarProRaulTag, handleEnviarProRaulTag } = require("./crmAiSdrEnviarProRaul")
    if (isEnviarProRaulTag(wanted)) {
      await handleEnviarProRaulTag(deps, { conversation, tagId: wanted }).catch((err) =>
        console.error("[crm-flow] enviar_pro_raul:", err?.message || err),
      )
    }
  } catch (err) {
    console.warn("[crm-flow] enviar_pro_raul hook:", err?.message || err)
  }

  for (const flow of await loadEnabledFlows(prisma, conversation.userId, "tag_added")) {
    const trigger = normalizeTrigger(flow.trigger)
    if (trigger && trigger.tagId === wanted) {
      if (!isEventAfterFlowActivation(flow, eventAt)) continue
      await runFlow(deps, flow, conversation, "tag_added").catch((err) =>
        console.error("[crm-flow] tag_added:", err?.message || err),
      )
    }
  }
}

/**
 * Dispara fluxos tag_added a partir de contactId (rotas/CRM commerce).
 * No-op se não houver conversa ou se tagId estiver vazio.
 */
async function notifyTagAddedForContact(deps, { userId, contactId, tagId }) {
  if (!deps?.prisma || !userId || !contactId || !tagId) return
  const conversation = await deps.prisma.crmConversation.findFirst({
    where: { contactId, userId },
    include: CONVERSATION_INCLUDE,
  })
  if (!conversation) return
  await onTagAdded(deps, { conversation, tagId: String(tagId) })
}

/** Where do scheduler no_reply — âncora humana com fallback legado. */
function noReplyCandidateWhere(userId, threshold) {
  return {
    userId,
    status: "open",
    lastMessageFromMe: true,
    OR: [
      { noReplySinceAt: { lt: threshold } },
      { noReplySinceAt: null, disparoEm: null, lastMessageAt: { lt: threshold } },
    ],
  }
}

/** Lote por tick/fluxo — backlog grande (ex. Bina) não pode ficar preso em 20 cards. */
const NO_REPLY_BATCH = Math.max(20, Math.min(200, Number(process.env.CRM_NO_REPLY_BATCH || 80)))

/**
 * Tick do scheduler: fluxos "sem resposta há X tempo".
 * Usa `noReplySinceAt` (último outbound humano). Envios de flow/IA atualizam
 * lastMessageAt mas NÃO reiniciam este timer — só resposta do lead zera a âncora.
 *
 * Importante: exclui quem já está no estágio destino (move_stage-only) e quem
 * está em cooldown — senão o mesmo take:N engasga o lote e o resto nunca move.
 */
async function processNoReplyFlows(deps) {
  const { prisma } = deps
  const flows = await prisma.crmFlow.findMany({ where: { enabled: true, deletedAt: null } })
  for (const flow of flows) {
    const trigger = normalizeTrigger(flow.trigger)
    if (trigger?.type !== "no_reply") continue
    const threshold = new Date(Date.now() - trigger.minutes * 60 * 1000)
    const where = { ...noReplyCandidateWhere(flow.userId, threshold) }
    const andFilters = []

    // Default: só conversas criadas depois que o fluxo ficou ativo (não backfill).
    if (trigger.onlyAfterFlowCreated !== false) {
      const since = resolveFlowActiveSince(flow)
      if (since) andFilters.push({ createdAt: { gte: since } })
    }

    const actions = Array.isArray(flow.actions) ? flow.actions : []
    const moveOnly =
      actions.length > 0 && actions.every((a) => a?.type === "move_stage" && a.stageId)
    if (moveOnly) {
      const stageIds = [...new Set(actions.map((a) => String(a.stageId)))]
      // Prisma `{ not: id }` NÃO inclui null — precisa OR explícito.
      andFilters.push({
        OR: [{ kanbanStageId: null }, { kanbanStageId: { notIn: stageIds } }],
      })
    }
    if (andFilters.length) where.AND = andFilters

    const rawCd = Number(flow.cooldownPerContactHours ?? CRM_FLOW_DEFAULT_COOLDOWN_HOURS)
    const cooldownHours = Number.isFinite(rawCd)
      ? Math.min(720, Math.max(0, Math.round(rawCd)))
      : CRM_FLOW_DEFAULT_COOLDOWN_HOURS
    if (cooldownHours > 0) {
      const since = new Date(Date.now() - cooldownHours * 3600 * 1000)
      const recent = await prisma.crmFlowRun.findMany({
        where: {
          flowId: flow.id,
          createdAt: { gte: since },
          ...PROD_RUN_WHERE,
        },
        select: { conversationId: true },
        distinct: ["conversationId"],
        take: 8000,
      })
      const excludeIds = [...new Set(recent.map((r) => r.conversationId).filter(Boolean))]
      if (excludeIds.length) where.id = { notIn: excludeIds }
    }

    const candidates = await prisma.crmConversation.findMany({
      where,
      take: NO_REPLY_BATCH,
      orderBy: [{ noReplySinceAt: "asc" }, { lastMessageAt: "asc" }],
      include: CONVERSATION_INCLUDE,
    })
    let moved = 0
    for (const conversation of candidates) {
      const ok = await runFlow(deps, flow, conversation, "no_reply").catch((err) => {
        console.error("[crm-flow] no_reply:", err?.message || err)
        return false
      })
      if (ok) moved += 1
    }
    if (candidates.length || moved) {
      console.log(
        `[crm-flow] no_reply flow=${flow.id.slice(0, 8)}… user=${flow.userId.slice(0, 8)}… candidates=${candidates.length} ranOk=${moved}`,
      )
    }
  }
}

/** Dispara fluxos (e opcionalmente IA) após ingestCrmMessage quando shouldDispatchFlows. */
async function dispatchCrmMessageFlows(deps, result, { includeAi = false } = {}) {
  if (!result?.shouldDispatchFlows || !result.message || result.message.fromMe) return
  const { conversation, message, isNewConversation, dispatchNewConversation } = result
  // SDR Vesto: conversa nova sem resposta em 3 min → abertura fixa + alerta (agendado só agora, por esta mensagem).
  try {
    const { maybeScheduleOpeningFallback } = require("./crmAiSdrFallback")
    await maybeScheduleOpeningFallback(deps, { conversation, message })
  } catch (err) {
    console.warn("[ai-sdr] fallback schedule:", err?.message || err)
  }
  await onCrmMessage(deps, {
    conversation,
    message,
    isNewConversation,
    dispatchNewConversation,
  }).catch((err) => console.error("[crm-flow] dispatch:", err?.message || err))

  if (includeAi) {
    try {
      const sdr = require("./crmAiSdrVesto")
      if (await sdr.isSdrCandidate(deps, conversation)) {
        await sdr.maybeReplyWithSdr(deps, { conversation, message }).catch((err) =>
          console.error("[ai-sdr] dispatch:", err?.message || err),
        )
      } else {
        // Agentes IA v2 (por empresa): se a conta é atendida por um, o agente antigo não roda.
        let handledByV2 = false
        try {
          handledByV2 = await require("./agents/engine").onInbound(deps, { conversation, message })
        } catch (err) {
          console.error("[agents] dispatch:", err?.message || err)
        }
        if (!handledByV2) {
          const { maybeReplyWithAi } = require("./crmAiAgent")
          await maybeReplyWithAi(deps, { conversation, message }).catch((err) =>
            console.error("[crm-ai] dispatch:", err?.message || err),
          )
        }
      }
    } catch (err) {
      console.error("[crm-ai] dispatch gate:", err?.message || err)
    }
  }
}

module.exports = {
  onCrmMessage,
  dispatchCrmMessageFlows,
  onStageChange,
  onTagAdded,
  onTagRemoved,
  notifyTagAddedForContact,
  onHumanOutboundMessage,
  onLeadInboundCancelNoReply,
  cancelPendingFlowDeliveries,
  cancelPendingDeliveriesForFlow,
  isDeliveryFlowPaused,
  countMessagesBefore,
  cancelFlowsBrokenByStageOrTag,
  processNoReplyFlows,
  noReplyCandidateWhere,
  contactHasAnyTag,
  testFlowOnConversation,
  previewFlowOnConversation,
  normalizeTrigger,
  keywordMatches,
  normalizeKeywordText,
  conditionsPass,
  isWithinQuietHours,
  normalizeQuietHours,
  bumpScheduledAtPastQuietHours,
  deliveryDelayMs,
  getFlowBlockReason,
  resolveFlowActiveSince,
  isEventAfterFlowActivation,
  buildTriggerKey,
  claimFlowRun,
  runFlow,
}

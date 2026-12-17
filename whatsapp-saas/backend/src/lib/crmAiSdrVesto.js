/**
 * Agente SDR Vesto — Anthropic Opus 5.5 (fallback Sonnet 5.5), draft/auto, só VESTO OFICIAL.
 * Não altera Evolution/webhook/inbox/zombie.
 */

const { defaultBoardStageWhere } = require("./crmQuadros")
const fs = require("fs")
const path = require("path")
const { anthropicConfigured, callSdrModel, PRIMARY_MODEL } = require("./crmAiAnthropic")
const {
  VESTO_USER_ID,
  VESTO_INSTANCE_PHONE,
  SOURCE_ID,
  KIND,
  KIND_FU,
  EXCLUDED_STAGES,
  EXCLUDED_TAGS,
  HUMAN_TAG,
  AUTO_CONTINUE_MS,
  DRAFT_REMIND_MS,
  ACTIVE_IDLE_MS,
  PROACTIVE_MAX_LEAD_SILENCE_MS,
  isSdrGloballyEnabled,
  getSdrMode,
  resolveSdrMode,
  resolveEffectiveSdrMode,
  debounceMs,
  isWithinSendWindow,
  isWithinActiveSendWindow,
  nextSendWindowAt,
  normalizePhone,
  phoneMatchesBlocked,
  isExcludedTagName,
  isProactiveExcludedTagName,
  isProactiveExcludedStageName,
  isVestoOfficialUser,
  isGroupOrBroadcast,
  tagTriggersAutoOff,
  clampProactiveAt,
  conversationCrmUrl,
} = require("./crmAiSdrConfig")
const { buildSdrTools, executeSdrTool, resolveStageBetween, ensureTag } = require("./crmAiSdrTools")
const { trackEvent, saveEditDiff, pickVariant, bumpAbShown } = require("./crmAiSdrLearning")
const { textForAgentMessage } = require("./crmAiAudio")
const { emitCrmEvent, formatConversationRow, CONVERSATION_INCLUDE } = require("./crmCore")
const { logContactActivity } = require("./crmContactActivity")
const { buildOpeningReply } = require("./crmAiSdrOpening")
const {
  cancelPendingFollowUps,
  scheduleFollowUpCadence,
  isHotLead,
  recordFollowUpTouch,
  maybeAlertHotLeadStalled,
  resetHotSilentStreak,
  FU_ANGLES,
} = require("./crmAiSdrFollowUp")
const sdrPause = require("./crmAiSdrPause")
const fuGuard = require("./crmAiSdrFollowUpGuard")
const { isRaulInbound, handleRaulInbound } = require("./crmAiSdrRaul")
const { isLeoInbound, handleLeoInbound } = require("./crmAiSdrLeo")
const { appendSdrNote } = require("./crmAiSdrNotes")
const { resolveSdrConversation, openingGuard, isLidJid } = require("./crmAiSdrIdentity")

const burstTimers = new Map()

/**
 * Trava por conversa (o backend roda em 1 réplica). Duas travas:
 *  - "fila": curta, protege criar/reaproveitar a linha da fila (nunca duas linhas reativas pendentes);
 *  - "execução": só uma geração/envio do SDR por conversa por vez.
 */
const queueLocks = new Map()
function withQueueLock(conversationId, fn) {
  const prev = queueLocks.get(conversationId) || Promise.resolve()
  const run = prev.catch(() => {}).then(fn)
  const tail = run.catch(() => {})
  queueLocks.set(conversationId, tail)
  tail.then(() => {
    if (queueLocks.get(conversationId) === tail) queueLocks.delete(conversationId)
  })
  return run
}
const runningExec = new Set()
/** Mensagem do lead @lid que parece ser de uma conversa por número: espera a unificação antes de responder. */
const LID_TWIN_HOLD_MS = 90_000
/** Resposta reativa que ficou presa na fila por mais que isso não sai mais (nunca disparar coisa velha). */
const REACTIVE_MAX_LATE_MS = 30 * 60 * 1000
/** Máx. nossas seguidas sem lead (abertura 01+02=2; reforço/msg03 em turnos separados). */
const MAX_OUTBOUND_WITHOUT_REPLY = 5
const CONTEXT_LIMIT = 40
/** Configuração em vigor (painel do SDR). */
const sdrCfg = () => require("./crmAiSdrSettings").get()
const contextLimit = () => Math.max(10, Math.min(120, Number(sdrCfg()["cerebro.contexto"]) || CONTEXT_LIMIT))
const SCHEDULING_TOOLS = new Set([
  "horarios_livres",
  "criar_evento_call",
  "remarcar_evento_call",
  "pedir_agendamento_manual",
])

/** Base de conhecimento em vigor (painel do SDR; padrão = config/sdr-vesto.md). */
function loadKnowledgeText() {
  try {
    return require("./crmAiSdrSettings").knowledgeText()
  } catch (err) {
    console.warn("[ai-sdr] knowledge settings:", err?.message || err)
  }
  return loadKnowledgeFile()
}

function loadKnowledgeFile() {
  const candidates = [
    path.join(__dirname, "../../config/sdr-vesto.md"),
    path.join(process.cwd(), "config/sdr-vesto.md"),
  ]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return fs.readFileSync(p, "utf8")
    } catch {
      /* next */
    }
  }
  return "Vesto — agência de crescimento para moda."
}

async function getSdrState(prisma, conversationId) {
  if (!prisma.crmAiSdrState) return null
  return prisma.crmAiSdrState.findUnique({ where: { conversationId } })
}

async function upsertSdrState(prisma, conversationId, userId, data) {
  if (!prisma.crmAiSdrState) return null
  return prisma.crmAiSdrState.upsert({
    where: { conversationId },
    create: { conversationId, userId, enabled: true, ...data },
    update: data,
  })
}

async function isSdrCandidate(deps, conversation) {
  if (!isSdrGloballyEnabled()) return false
  if (!anthropicConfigured()) return false
  if (!isVestoOfficialUser(conversation?.userId)) return false
  if (isGroupOrBroadcast(conversation?.remoteJid)) return false

  const { prisma } = deps
  // Confirma que o WhatsApp da conta é o VESTO OFICIAL
  try {
    const row = await prisma.whatsAppConnection.findFirst({
      where: { userId: conversation.userId },
      select: { phone: true, phoneDigits: true },
    })
    const phone = normalizePhone(row?.phoneDigits || row?.phone || "")
    if (phone.length >= 10 && !phone.endsWith(VESTO_INSTANCE_PHONE) && phone !== VESTO_INSTANCE_PHONE) {
      return false
    }
  } catch {
    /* userId Vesto já é o gate principal */
  }
  return true
}

/**
 * @param {object} opts
 * @param {'reactive'|'proactive'} [opts.mode='reactive']
 *   reactive = resposta a mensagem nova do lead (só bloqueia ATENDIMENTO HUMANO + bloqueados/grupo)
 *   proactive = FU / cadência / mensagem sem inbound recente
 * @param {boolean} [opts.allowFollowUp] — alias de mode=proactive (legado)
 */
async function shouldSkipSdr(deps, conversation, opts = {}) {
  const { prisma } = deps
  const mode = opts.mode === "proactive" || opts.allowFollowUp ? "proactive" : "reactive"
  let full = conversation
  const needsLoad =
    !conversation?.contact ||
    !Array.isArray(conversation.contact?.tags) ||
    (mode === "proactive" && conversation.contact?.archived == null)
  if (needsLoad && conversation?.id) {
    full = await prisma.crmConversation.findUnique({
      where: { id: conversation.id },
      include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
    })
  }

  if (!full) return { skip: true, reason: "no_conversation" }
  if (isGroupOrBroadcast(full.remoteJid)) return { skip: true, reason: "group" }

  // Bloqueio fixo (Lania / AI_SDR_BLOCKED_PHONES) — nunca enviar
  if (phoneMatchesBlocked(full.remoteJid) || phoneMatchesBlocked(full.contact?.phone)) {
    return { skip: true, reason: "blocked_phone" }
  }

  const tags = (full.contact?.tags || []).map((t) => String(t.tag?.name || "").toLowerCase())
  if (tags.some((t) => t === HUMAN_TAG.toLowerCase() || t.includes("atendimento humano"))) {
    return { skip: true, reason: "excluded_tag" }
  }

  const state = await getSdrState(prisma, full.id)
  if (state && state.enabled === false) return { skip: true, reason: "sdr_disabled" }
  if (state?.pausedUntil && new Date(state.pausedUntil) > new Date()) {
    return { skip: true, reason: "paused_24h" }
  }

  // ── REATIVO: lead mandou mensagem agora → responde (exceto HUMANO acima) ──
  if (mode === "reactive") {
    // Etapas escolhidas no painel em que o SDR não responde (vazio = responde em todas).
    const naoResponde = sdrCfg()["onde.etapasNaoResponde"]
    if (naoResponde.length && full.kanbanStageId) {
      const etapa = full.kanbanStage || (await prisma.crmKanbanStage.findUnique({ where: { id: full.kanbanStageId } }))
      if (require("./crmAiSdrSettings").tagMatches("onde.etapasNaoResponde", etapa?.name)) return { skip: true, reason: "excluded_stage" }
    }
    // Pausa de emergência do painel. (Follow-up não é pulado: fica segurado em materializeSdrDelivery.)
    if (await sdrPause.isPaused(prisma)) return { skip: true, reason: sdrPause.REASON }
    const recent = await prisma.crmMessage.findMany({
      where: { conversationId: full.id },
      orderBy: { timestamp: "desc" },
      take: 8,
      select: { fromMe: true, source: true },
    })
    let streak = 0
    for (const m of recent) {
      if (!m.fromMe) break
      if (["ai", "ai_sdr", "flow", "sdr"].includes(m.source)) streak += 1
      else break
    }
    if (streak >= MAX_OUTBOUND_WITHOUT_REPLY) return { skip: true, reason: "max_outbound_streak" }
    return { skip: false, conversation: full }
  }

  // ── PROATIVO / CADÊNCIA ──
  if (full.contact?.archived) return { skip: true, reason: "archived" }

  const stageName = String(full.kanbanStage?.name || "")
  if (isProactiveExcludedStageName(stageName) || EXCLUDED_STAGES.has(stageName.toLowerCase())) {
    return { skip: true, reason: "excluded_stage" }
  }

  if (tags.some((t) => isProactiveExcludedTagName(t) || isExcludedTagName(t) || EXCLUDED_TAGS.has(t))) {
    return { skip: true, reason: "excluded_tag" }
  }

  if (full.contact?.flowsStoppedAt) {
    return { skip: true, reason: "exclusion_list" }
  }
  if (tags.some((t) => t.includes("exclus") && t.includes("sdr"))) {
    return { skip: true, reason: "exclusion_list" }
  }

  // Lead pediu para falar só depois de uma data: nenhum follow-up até lá, mesmo que ele volte a escrever.
  const pausadoAte = await fuGuard.followUpPausedUntil(prisma, { contactId: full.contactId, contact: full.contact })
  if (pausadoAte) return { skip: true, reason: "fu_pausado", until: pausadoAte }

  // Lead sem mensagem há > 30 dias → não iniciar/continuar cadência
  const lastInbound = await prisma.crmMessage.findFirst({
    where: { conversationId: full.id, fromMe: false },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  if (!lastInbound?.timestamp) return { skip: true, reason: "no_inbound" }
  const silenceMs = Date.now() - new Date(lastInbound.timestamp).getTime()
  if (silenceMs > require("./crmAiSdrConfig").proactiveMaxSilenceMs()) {
    return { skip: true, reason: "lead_silent_30d", silenceDays: Math.round(silenceMs / 86400000) }
  }

  return { skip: false, conversation: full }
}

async function clearAutoContinue(prisma, conversationId, userId, reason) {
  if (!prisma.crmAiSdrState) return null
  const state = await getSdrState(prisma, conversationId)
  if (!state?.autoContinueUntil && state?.modeOverride !== "auto") return state
  const updated = await upsertSdrState(prisma, conversationId, userId, {
    autoContinueUntil: null,
    modeOverride: "draft",
    lastEscalateReason: reason ? String(reason).slice(0, 200) : state.lastEscalateReason,
  })
  await trackEvent(prisma, {
    conversationId,
    userId,
    type: "auto_continue_off",
    payload: { reason: reason || "cleared" },
  })
  return updated
}

/** IA ativa permanente: modeOverride=auto sem expiração (AUTO_CONTINUE_MS=0). */
async function enableAutoContinue(prisma, conversationId, userId, { minutes } = {}) {
  const permanent = !(Number(minutes) > 0) && !(AUTO_CONTINUE_MS > 0)
  const until =
    permanent
      ? null
      : new Date(Date.now() + (Number(minutes) > 0 ? Number(minutes) * 60_000 : AUTO_CONTINUE_MS))
  const updated = await upsertSdrState(prisma, conversationId, userId, {
    modeOverride: "auto",
    autoContinueUntil: until,
    enabled: true,
    pausedUntil: null,
  })
  await trackEvent(prisma, {
    conversationId,
    userId,
    type: "auto_continue_on",
    payload: { until: until?.toISOString() || null, permanent },
  })
  return updated
}

async function extendAutoContinueIfActive(prisma, conversationId, userId) {
  const state = await getSdrState(prisma, conversationId)
  // Permanente (modeOverride=auto sem until): não expira, não renova.
  if (state?.modeOverride === "auto" && !state?.autoContinueUntil) return state
  if (!state?.autoContinueUntil) return state
  if (AUTO_CONTINUE_MS <= 0) {
    // Migra legado com until → permanente
    return upsertSdrState(prisma, conversationId, userId, {
      modeOverride: "auto",
      autoContinueUntil: null,
    })
  }
  if (new Date(state.autoContinueUntil).getTime() <= Date.now()) {
    return clearAutoContinue(prisma, conversationId, userId, "idle_expired")
  }
  const until = new Date(Date.now() + AUTO_CONTINUE_MS)
  return upsertSdrState(prisma, conversationId, userId, {
    modeOverride: "auto",
    autoContinueUntil: until,
  })
}

async function pauseSdrForManualReply(deps, conversationId, userId) {
  const { prisma, io } = deps
  if (!isVestoOfficialUser(userId)) return
  if (!isSdrGloballyEnabled()) return
  const until = new Date(Date.now() + 24 * 3600 * 1000)
  await upsertSdrState(prisma, conversationId, userId, {
    pausedUntil: until,
    autoContinueUntil: null,
    modeOverride: "draft",
  })
  await prisma.crmDelivery.updateMany({
    where: { conversationId, kind: KIND, status: { in: ["pending", "sending"] } },
    data: { status: "cancelled", error: "paused_manual" },
  })
  if (prisma.crmAiSdrDraft) {
    const discarded = await prisma.crmAiSdrDraft.updateMany({
      where: { conversationId, status: "pending" },
      data: { status: "discarded", reviewedAt: new Date() },
    })
    if (discarded.count) {
      await trackEvent(prisma, {
        conversationId,
        userId,
        type: "draft_discarded",
        payload: { reason: "human_outbound", count: discarded.count },
      })
    }
  }
  await trackEvent(prisma, {
    conversationId,
    userId,
    type: "paused_manual",
    payload: { until: until.toISOString(), autoContinueCleared: true },
  })
  emitSdrStateSocket(io, userId, {
    conversationId,
    autoContinueUntil: null,
    mode: "draft",
    reason: "human_outbound",
  })
}

async function onSdrTagAdded(deps, { conversationId, userId, tagName }) {
  if (!tagTriggersAutoOff(tagName)) return null
  const { prisma, io } = deps
  const updated = await clearAutoContinue(prisma, conversationId, userId, `tag:${tagName}`)
  if (/atendimento\s*humano|desqualificado/i.test(String(tagName || ""))) {
    await upsertSdrState(prisma, conversationId, userId, { enabled: false })
  }
  if (isHumanTagName(tagName)) {
    await syncConversationAiFlag(deps, { conversationId, userId, enabled: false }).catch(() => {})
  }
  emitSdrStateSocket(io, userId, {
    conversationId,
    autoContinueUntil: null,
    mode: "draft",
    reason: `tag:${tagName}`,
  })
  return updated
}

const isHumanTagName = (name) => /atendimento\s*humano/i.test(String(name || ""))

/** Espelha o estado real do SDR no interruptor "IA ativa" da conversa (aiEnabled). */
async function syncConversationAiFlag(deps, { conversationId, userId, enabled }) {
  const { prisma, io } = deps
  const convo = await prisma.crmConversation.findUnique({ where: { id: conversationId }, select: { aiEnabled: true } })
  if (!convo) return null
  if (convo.aiEnabled !== Boolean(enabled)) {
    await prisma.crmConversation.update({
      where: { id: conversationId },
      data: { aiEnabled: Boolean(enabled), assignedTo: enabled ? "ai" : "human" },
    })
  }
  const updated = await prisma.crmConversation.findUnique({ where: { id: conversationId }, include: CONVERSATION_INCLUDE })
  if (io && updated) emitCrmEvent(io, userId, "crm:conversation", { conversation: formatConversationRow(updated) })
  return updated
}

/**
 * Libera o SDR nesta conversa (ligou "IA ativa" ou tirou ATENDIMENTO HUMANO):
 * tira a tag, reativa o SDR (sem pausa de 24h nem rascunho forçado) e, se a última
 * mensagem da conversa é do lead e ainda não foi respondida, o SDR responde agora.
 * Age SÓ nesta conversa, no momento do clique — nunca em lote.
 */
async function releaseSdrForConversation(deps, { conversationId, userId, source = "ui", answerPending = true }) {
  const { prisma, io } = deps
  if (!isVestoOfficialUser(userId)) return { ok: false, reason: "not_vesto" }
  const convo = await prisma.crmConversation.findUnique({ where: { id: conversationId }, include: CONVERSATION_INCLUDE })
  if (!convo || convo.userId !== userId) return { ok: false, reason: "not_found" }
  if (isGroupOrBroadcast(convo.remoteJid)) return { ok: false, reason: "group" }

  let tagRemoved = 0
  if (convo.contactId) {
    const links = await prisma.crmContactTag.findMany({ where: { contactId: convo.contactId }, include: { tag: true } })
    const human = links.filter((l) => isHumanTagName(l.tag?.name))
    if (human.length) {
      const r = await prisma.crmContactTag.deleteMany({ where: { id: { in: human.map((l) => l.id) } } })
      tagRemoved = r.count || 0
    }
  }

  const prev = await getSdrState(prisma, conversationId)
  const data = { enabled: true, pausedUntil: null }
  if (prev?.modeOverride === "draft") data.modeOverride = null
  await upsertSdrState(prisma, conversationId, userId, data)
  await syncConversationAiFlag(deps, { conversationId, userId, enabled: true })
  await require("./handoffRuns").closeForConversation(prisma, conversationId, "devolvida_ao_sdr").catch(() => {})
  await require("./humanPending").closeForConversation(prisma, conversationId, "devolvida_ao_agente")
  const st = await getSdrState(prisma, conversationId)
  emitSdrStateSocket(io, userId, {
    conversationId,
    autoContinueUntil: st?.autoContinueUntil || null,
    enabled: true,
    mode: resolveEffectiveSdrMode(st),
    reason: `release:${source}`,
  })
  await trackEvent(prisma, {
    conversationId,
    contactId: convo.contactId,
    userId,
    type: "sdr_released",
    payload: { source, tagRemoved },
  }).catch(() => {})

  let reply = null
  if (answerPending) {
    const last = await prisma.crmMessage.findFirst({ where: { conversationId }, orderBy: { timestamp: "desc" } })
    if (last && !last.fromMe && !["flow", "ai", "import", "sdr", "ai_sdr"].includes(last.source)) {
      const fresh = await prisma.crmConversation.findUnique({ where: { id: conversationId }, include: CONVERSATION_INCLUDE })
      reply = await maybeReplyWithSdr(deps, { conversation: fresh, message: last })
    } else {
      reply = { skipped: true, reason: last ? "last_message_not_from_lead" : "no_messages" }
    }
  }
  return { ok: true, enabled: true, tagRemoved, reply }
}

/** Desliga o SDR nesta conversa ("IA ativa" desligado): aplica ATENDIMENTO HUMANO. */
async function holdSdrForConversation(deps, { conversationId, userId, source = "ui" }) {
  const { prisma } = deps
  if (!isVestoOfficialUser(userId)) return setConversationSdrEnabled(deps, { conversationId, userId, enabled: false })
  const convo = await prisma.crmConversation.findUnique({ where: { id: conversationId }, select: { contactId: true } })
  if (convo?.contactId) {
    const tag = await ensureTag(prisma, userId, HUMAN_TAG, "#38bdf8")
    await prisma.crmContactTag.create({ data: { contactId: convo.contactId, tagId: tag.id } }).catch(() => {})
  }
  const out = await setConversationSdrEnabled(deps, { conversationId, userId, enabled: false })
  await syncConversationAiFlag(deps, { conversationId, userId, enabled: false })
  await cancelPendingFollowUps(prisma, conversationId, "bloqueado tag:ATENDIMENTO HUMANO").catch(() => {})
  await trackEvent(prisma, { conversationId, userId, type: "sdr_held", payload: { source } }).catch(() => {})
  return { ...out, tagAdded: Boolean(convo?.contactId) }
}

function emitDraftSocket(io, userId, conversationId, draft) {
  if (!io || !userId) return
  // Usa emitCrmEvent (user: + org: quando seller) — evita UI “morta” para dono/equipe.
  emitCrmEvent(io, userId, "crm:sdr_draft", {
    conversationId,
    draft,
    pendingCountHint: true,
  })
}

function emitSdrStateSocket(io, userId, payload) {
  if (!io || !userId) return
  emitCrmEvent(io, userId, "crm:sdr_state", payload)
}

async function notifyDraftCreated(deps, { draft, conversation, leadPreview }) {
  const { prisma, io } = deps
  const leadName =
    conversation?.contact?.name ||
    conversation?.contact?.phone ||
    conversation?.remoteJid?.split("@")[0] ||
    "Lead"
  const draftPreview = String(draft.originalText || "").slice(0, 120)
  const bodyParts = []
  if (leadPreview) bodyParts.push(`Lead: ${String(leadPreview).slice(0, 80)}`)
  if (draftPreview) bodyParts.push(`Rascunho: ${draftPreview}`)
  const chatUrl = `/dashboard/chat?c=${encodeURIComponent(draft.conversationId)}&sdrDraft=${encodeURIComponent(draft.id)}`

  emitDraftSocket(io, draft.userId, draft.conversationId, {
    id: draft.id,
    text: draft.originalText,
    status: draft.status,
    model: draft.model,
    costUsd: draft.costUsd,
    createdAt: draft.createdAt,
    blockReason: draft.blockReason || null,
    leadName,
    leadPreview: leadPreview || null,
  })

  try {
    const { sendPushToUser } = require("./webPush")
    await sendPushToUser(draft.userId, {
      title: `Rascunho SDR · ${leadName}`,
      body: bodyParts.join(" · ") || "Novo rascunho para aprovar",
      tag: `sdr-draft-${draft.id}`,
      requireInteraction: true,
      data: {
        url: chatUrl,
        conversationId: draft.conversationId,
        draftId: draft.id,
        type: "sdr_draft",
        actions: ["accept", "accept_continue", "open"],
      },
    })
  } catch (err) {
    console.warn("[ai-sdr] push draft:", err?.message || err)
  }

  await prisma.crmAiSdrDraft
    .update({ where: { id: draft.id }, data: { notifiedAt: new Date() } })
    .catch(() => {})

  await trackEvent(prisma, {
    conversationId: draft.conversationId,
    contactId: draft.contactId,
    userId: draft.userId,
    type: "draft_created",
    payload: { draftId: draft.id, balloons: draft.meta?.balloons?.length || 1 },
    costUsd: draft.costUsd,
    model: draft.model,
  })
}

function armBurst(deps, conversationId, waitMs) {
  const prev = burstTimers.get(conversationId)
  if (prev) clearTimeout(prev)
  const ms = Math.max(500, waitMs || debounceMs())
  const t = setTimeout(() => {
    burstTimers.delete(conversationId)
    const { processPendingCrmDeliveries } = require("./crmDelivery")
    processPendingCrmDeliveries(deps).catch((err) => console.warn("[ai-sdr] flush:", err?.message || err))
  }, ms + 50)
  burstTimers.set(conversationId, t)
}

async function maybeReplyWithSdr(deps, { conversation, message }) {
  if (message?.fromMe || ["flow", "ai", "import", "sdr", "ai_sdr"].includes(message?.source)) {
    return { skipped: true, reason: "not_contact_message" }
  }
  if (!(await isSdrCandidate(deps, conversation))) {
    return { skipped: true, reason: "not_sdr_target" }
  }

  const { prisma, io } = deps

  // Parser de respostas do Raul (não gera rascunho SDR na conversa do Raul)
  if (isRaulInbound(message, conversation)) {
    const raulOut = await handleRaulInbound(deps, { conversation, message })
    return { skipped: true, reason: "raul_inbound", raul: raulOut }
  }

  // Parser OK/NÃO do Leo (horário fora da agenda)
  if (isLeoInbound(message, conversation)) {
    const leoOut = await handleLeoInbound(deps, { conversation, message })
    if (leoOut?.handled) return { skipped: true, reason: "leo_inbound", leo: leoOut }
  }

  // Uma pessoa, uma conversa: mensagem que chegou pelo identificador oculto (@lid) é unificada
  // com a conversa do número antes de qualquer ação (senão o SDR trata como lead novo).
  let lidTwin = null
  if (isLidJid(conversation.remoteJid)) {
    const ident = await resolveSdrConversation(deps, conversation)
    if (ident.merged && ident.conversation?.id && ident.conversation.id !== conversation.id) {
      await trackEvent(prisma, {
        conversationId: ident.conversation.id,
        contactId: ident.conversation.contactId,
        userId: ident.conversation.userId,
        type: "lid_unified",
        payload: { from: conversation.id },
      })
      conversation = ident.conversation
    } else if (ident.twin) {
      lidTwin = ident.twin
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "lid_twin_hold",
        payload: { twin: ident.twin.id },
      })
    }
  }

  // Lead respondeu → cancela follow-ups pendentes na hora
  await cancelPendingFollowUps(prisma, conversation.id).catch(() => {})
  await resetHotSilentStreak(prisma, conversation.contactId).catch(() => {})

  // Regra de passagem esperando um dado do lead (ex.: Pix ou cartão): guarda e repassa, mesmo com o SDR já parado.
  await require("./handoffRuns")
    .onLeadMessage(deps, { conversationId: conversation.id, message })
    .catch((e) => console.warn("[ai-sdr] coleta da regra:", e?.message || e))

  const gate = await shouldSkipSdr(deps, conversation)
  if (gate.skip) {
    if (gate.reason === sdrPause.REASON) await sdrPause.recordInbound(prisma, conversation)
    return { skipped: true, reason: gate.reason }
  }

  conversation = gate.conversation

  // Tag RESPONDEU na 1ª resposta do lead (nunca remove)
  try {
    const priorInbound = await prisma.crmMessage.count({
      where: { conversationId: conversation.id, fromMe: false },
    })
    if (priorInbound <= 1 && conversation.contactId) {
      const tag = await ensureTag(prisma, conversation.userId, "RESPONDEU", "#22c55e")
      await prisma.crmContactTag.create({
        data: { contactId: conversation.contactId, tagId: tag.id },
      }).catch(() => {})
    }
  } catch {
    /* ignore */
  }

  // Lead novo inbound com rascunho pendente → descarta o antigo (nunca enviar desatualizado).
  if (prisma.crmAiSdrDraft) {
    const superseded = await prisma.crmAiSdrDraft.updateMany({
      where: { conversationId: conversation.id, status: "pending" },
      data: { status: "superseded", reviewedAt: new Date() },
    })
    if (superseded.count) {
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "draft_superseded",
        payload: { reason: "new_inbound", count: superseded.count },
      })
      emitDraftSocket(io, conversation.userId, conversation.id, {
        status: "superseded",
        reason: "new_inbound",
      })
    }
  }

  // Renova janela de "Aceitar e continuar" enquanto o lead responde.
  await extendAutoContinueIfActive(prisma, conversation.id, conversation.userId)

  // Garante etapa Agendado no board (idempotente)
  await resolveStageBetween(prisma, conversation.userId).catch(() => {})

  await upsertSdrState(prisma, conversation.id, conversation.userId, { enabled: true })

  // Liga aiEnabled só como sinal visual; envio controlado pelo modo draft/auto
  if (!conversation.aiEnabled) {
    await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: { aiEnabled: true, assignedTo: "ai" },
    })
  }

  // Resposta a mensagem do lead sai NA HORA, 24h por dia (só o debounce que junta mensagens picadas).
  // A janela 08–23 vale só para follow-up e mensagem proativa.
  const wait = lidTwin ? Math.max(debounceMs(), LID_TWIN_HOLD_MS) : debounceMs()
  const scheduledAt = new Date(Date.now() + wait)
  const convId = conversation.id
  const convo = conversation

  // Fila: no máximo UMA resposta reativa pendente por conversa. Se o SDR está gerando/enviando agora,
  // esta mensagem fica numa linha pendente que só roda quando a execução atual terminar (com o
  // histórico atualizado); a execução atual descarta a própria resposta se esta mensagem chegou
  // depois que ela começou a gerar.
  await withQueueLock(convId, async () => {
    const open = await prisma.crmDelivery.findMany({
      where: { conversationId: convId, kind: KIND, status: { in: ["pending", "sending"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true },
    })
    const pending = open.find((r) => r.status === "pending")
    if (pending) {
      await prisma.crmDelivery.update({
        where: { id: pending.id },
        data: { scheduledAt, body: null, error: null, sourceId: SOURCE_ID },
      })
    } else {
      await prisma.crmDelivery.create({
        data: {
          userId: convo.userId,
          conversationId: convId,
          remoteJid: convo.remoteJid,
          kind: KIND,
          sourceId: SOURCE_ID,
          body: null,
          scheduledAt,
        },
      })
    }
  })

  armBurst(deps, convId, wait)
  const st = await getSdrState(prisma, convId)
  return {
    queued: true,
    burstMs: wait,
    mode: resolveEffectiveSdrMode(st),
    sdr: true,
    active: true,
    lidTwin: lidTwin ? lidTwin.id : null,
  }
}

/**
 * Já existe resposta nossa depois da última mensagem do lead? (resposta reativa velha não sai)
 * Uma resposta do SDR só "cobre" a mensagem se a geração começou depois que ela chegou
 * (actionPayload.coveredUntil); mensagem que chegou durante o envio dos balões continua pendente.
 */
async function lastInboundAlreadyAnswered(prisma, conversationId) {
  const [lastIn, lastOut] = await Promise.all([
    prisma.crmMessage.findFirst({
      where: { conversationId, fromMe: false },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true, createdAt: true },
    }),
    prisma.crmMessage.findFirst({
      where: { conversationId, fromMe: true },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true },
    }),
  ])
  if (!lastIn?.timestamp) return true
  if (!(lastOut?.timestamp && new Date(lastOut.timestamp) > new Date(lastIn.timestamp))) return false
  const inAt = new Date(lastIn.createdAt || lastIn.timestamp)
  const blind = await prisma.crmDelivery.findFirst({
    where: { conversationId, kind: KIND, status: "sent", sentAt: { gte: inAt } },
    orderBy: { sentAt: "desc" },
    select: { actionPayload: true },
  })
  const covered = blind?.actionPayload?.coveredUntil
  if (covered && new Date(covered) < inAt) return false
  return true
}

/** Garante uma linha reativa pendente (para responder mensagem que chegou durante a execução). */
async function ensurePendingReactive(prisma, conversation, scheduledAt) {
  return withQueueLock(conversation.id, async () => {
    const pending = await prisma.crmDelivery.findFirst({
      where: { conversationId: conversation.id, kind: KIND, status: "pending" },
      select: { id: true },
    })
    if (pending) return pending.id
    const row = await prisma.crmDelivery.create({
      data: {
        userId: conversation.userId,
        conversationId: conversation.id,
        remoteJid: conversation.remoteJid,
        kind: KIND,
        sourceId: SOURCE_ID,
        body: null,
        scheduledAt,
      },
    })
    return row.id
  })
}

async function ensureVisionOnRecentImages(deps, conversation) {
  const { prisma } = deps
  const imgs = await prisma.crmMessage.findMany({
    where: {
      conversationId: conversation.id,
      fromMe: false,
      OR: [{ type: "image" }, { mediaMime: { contains: "image" } }],
    },
    orderBy: { timestamp: "desc" },
    take: 3,
  })
  if (!imgs.length) return
  const contact =
    conversation.contact ||
    (conversation.contactId ? await prisma.crmContact.findUnique({ where: { id: conversation.contactId } }) : null)
  if (!contact) return
  const { analyzeLeadImage } = require("./leadImageVision")
  const { getBase64FromMediaMessage } = require("./evolution")
  const { ensureWhatsAppConnected } = require("./whatsappConnection")
  let conn = null
  for (const msg of imgs) {
    const cf = (() => {
      try {
        return typeof contact.customFields === "string"
          ? JSON.parse(contact.customFields || "{}")
          : { ...(contact.customFields || {}) }
      } catch {
        return {}
      }
    })()
    if (cf.vision_by_message?.[msg.id]) continue
    try {
      if (!conn) conn = await ensureWhatsAppConnected(prisma, conversation.userId)
      if (!conn || !msg.raw) continue
      const resp = await getBase64FromMediaMessage(conn.instanceName, msg.raw, {})
      const b64 = resp?.base64 || resp?.data?.base64 || resp?.media || null
      if (!b64) continue
      const buf = Buffer.from(String(b64).replace(/^data:[^;]+;base64,/, ""), "base64")
      const vision = await analyzeLeadImage(deps, {
        userId: conversation.userId,
        contact,
        conversation,
        message: msg,
        imageBuffer: buf,
        mime: msg.mediaMime || "image/jpeg",
        forSdr: true,
      })
      if (vision?.ok && vision.print_ig && vision.username) {
        await saveInstagramOnContact(prisma, contact.id, vision.username)
        // refresh contact customFields in memory
        contact.customFields = {
          ...(typeof contact.customFields === "object" ? contact.customFields : {}),
          instagram: vision.username,
        }
      }
    } catch (err) {
      console.warn("[ai-sdr] vision:", err?.message || err)
    }
  }
}

async function buildSdrMessages(prisma, conversation) {
  const rows = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { timestamp: "desc" },
    take: contextLimit(),
  })
  const chronological = rows.reverse()
  let visionMap = {}
  try {
    const contact =
      conversation.contact ||
      (conversation.contactId ? await prisma.crmContact.findUnique({ where: { id: conversation.contactId } }) : null)
    const cf =
      typeof contact?.customFields === "string"
        ? JSON.parse(contact?.customFields || "{}")
        : { ...(contact?.customFields || {}) }
    visionMap = cf.vision_by_message || {}
  } catch {
    visionMap = {}
  }
  const messages = []
  let audioBudget = 4
  for (const row of chronological) {
    let text = ""
    if (row.type === "audio" || row.mediaMime?.includes("audio")) {
      if (audioBudget > 0) {
        audioBudget -= 1
        try {
          text = await textForAgentMessage(prisma, row, {
            apiKey: process.env.OPENAI_API_KEY,
            baseUrl: "https://api.openai.com/v1",
          })
        } catch {
          text = "[Áudio — falha ao transcrever]"
        }
      } else text = "[Áudio]"
    } else if (row.type === "image" || row.mediaMime?.includes("image")) {
      const v = visionMap[row.id]
      if (v?.print_ig && v.username) {
        text = `[Print Instagram @${v.username}${v.seguidores != null ? ` · ${v.seguidores} seguidores` : ""}${v.bio ? ` · bio: ${String(v.bio).slice(0, 120)}` : ""}${v.nome_loja ? ` · ${v.nome_loja}` : ""}]`
      } else if (v?.summary) {
        text = `[Imagem: ${v.summary}]`
      } else {
        text = String(row.body || "").trim() || "[image]"
      }
    } else {
      text = String(row.body || "").trim() || `[${row.type || "msg"}]`
      // Frase pronta do anúncio: não é fala do lead (não vira "você comentou que…").
      if (!row.fromMe && require("./crmAiSdrSettings").isAdPhrase(text)) {
        text = `[Mensagem automática do anúncio — o lead não escreveu isso: "${text}"]`
      }
    }
    if (!text) continue
    messages.push({
      role: row.fromMe ? "assistant" : "user",
      content: text.slice(0, 2000),
    })
  }
  // Anthropic exige alternância; merge se necessário
  const merged = []
  for (const m of messages) {
    const last = merged[merged.length - 1]
    if (last && last.role === m.role) last.content += `\n${m.content}`
    else merged.push({ ...m })
  }
  if (merged[0]?.role === "assistant") {
    merged.unshift({ role: "user", content: "(início da conversa)" })
  }
  return merged
}

/**
 * Divide a resposta em balões (máx. do painel: Formato).
 * followUp: aplica o máx. de balões e de linhas do follow-up SEM cortar texto (o excedente é juntado).
 */
function splitBalloons(text, { followUp = false } = {}) {
  const raw = String(text || "").trim()
  if (!raw) return []
  const st = sdrCfg()
  const max = Math.max(1, Number(followUp ? st["formato.maxBaloesFu"] : st["formato.maxBaloes"]) || 3)
  const parts = raw
    .split(/\n{2,}|---|\|\|\|/)
    .map((p) => p.trim())
    .filter(Boolean)
  let out
  if (parts.length <= 1) {
    // Frases curtas: se muito longo, quebra por linha
    const lines = raw.split(/\n+/).map((l) => l.trim()).filter(Boolean)
    out = followUp ? [lines.join("\n")] : lines.slice(0, max)
  } else if (followUp && parts.length > max) {
    out = [...parts.slice(0, max - 1), parts.slice(max - 1).join("\n")]
  } else {
    out = parts.slice(0, max)
  }
  if (followUp) {
    const maxLines = Math.max(1, Number(st["formato.maxLinhasFu"]) || 2)
    out = out.map((b) => {
      const lines = b.split(/\n+/).map((l) => l.trim()).filter(Boolean)
      if (lines.length <= maxLines) return lines.join("\n")
      return [...lines.slice(0, maxLines - 1), lines.slice(maxLines - 1).join(" ")].join("\n")
    })
  }
  return out.filter(Boolean)
}

async function saveInstagramOnContact(prisma, contactId, username) {
  if (!contactId || !username) return
  const handle = String(username).replace(/^@/, "").trim().toLowerCase()
  if (!handle) return
  const contact = await prisma.crmContact.findUnique({
    where: { id: contactId },
    select: { customFields: true },
  })
  let cf = {}
  try {
    cf = typeof contact?.customFields === "string" ? JSON.parse(contact.customFields || "{}") : { ...(contact?.customFields || {}) }
  } catch {
    cf = {}
  }
  if (String(cf.instagram || "").toLowerCase() === handle) return
  cf.instagram = handle
  await prisma.crmContact.update({
    where: { id: contactId },
    data: { customFields: cf },
  })
  await appendSdrNote(prisma, { contactId, note: `Instagram salvo: @${handle}` })
}

/** Registra (log + nota [SDR] + evento) toda vez que o texto fixo de reserva substitui uma resposta vazia do modelo. */
async function logFallbackText(prisma, conversation, { kind, balloons, emptyDiag = [], toolResults = [], finalResult = null }) {
  if (finalResult) {
    const blocks = Array.isArray(finalResult.rawContent) ? finalResult.rawContent.map((b) => b?.type).join("+") : null
    emptyDiag = [
      ...emptyDiag,
      {
        stage: "final",
        stop: finalResult.stopReason || null,
        outTokens: finalResult.usage?.output_tokens ?? null,
        blocks: `${blocks} content=${JSON.stringify(String(finalResult.content || "").slice(0, 80))} toolCalls=${finalResult.toolCalls?.length || 0}`,
      },
    ]
  }
  const diag = emptyDiag.map((d) => `${d.stage}:stop=${d.stop},out=${d.outTokens},blocks=${d.blocks || "-"}`).join(" | ")
  const hhmm = new Date().toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })
  console.warn(`[ai-sdr] FALLBACK texto fixo (${kind}) conv=${conversation.id} tools=${toolResults.map((t) => t.name).join(">")} diag=${diag || "n/d"}`)
  try {
    await appendSdrNote(prisma, {
      contactId: conversation.contactId,
      note: `Texto fixo de reserva usado às ${hhmm} (${kind}) — resposta vazia do modelo`,
    })
  } catch (err) {
    console.warn("[ai-sdr] fallback note:", err?.message || err)
  }
  try {
    await trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "sdr_fallback_text",
      payload: { kind, text: String((balloons || []).join(" ")).slice(0, 300), diag: emptyDiag, tools: toolResults.map((t) => t.name) },
    })
  } catch {
    /* ignore */
  }
}

/** Modelo principal e reserva do painel (Cérebro). */
function modelOpts() {
  const st = sdrCfg()
  return { model: st["cerebro.modelo"] || undefined, fallbackModel: st["cerebro.modeloReserva"] || undefined }
}

const OUR_SOURCES = ["ai", "ai_sdr", "flow", "sdr"]
/**
 * Primeiras 24h desde a 1ª mensagem do lead: no máximo N mensagens nossas sem resposta (a abertura conta).
 * Devolve a data para segurar o toque (fim das 24h) ou null.
 */
async function fuHoldFor24hLimit(prisma, conversationId) {
  const limit = Number(sdrCfg()["cadencia.limite24h"])
  if (!Number.isFinite(limit) || limit <= 0) return null
  const first = await prisma.crmMessage.findFirst({
    where: { conversationId, fromMe: false },
    orderBy: { timestamp: "asc" },
    select: { timestamp: true },
  })
  if (!first?.timestamp) return null
  const end = new Date(first.timestamp).getTime() + 24 * 3600_000
  if (Date.now() >= end) return null
  const recent = await prisma.crmMessage.findMany({
    where: { conversationId },
    orderBy: { timestamp: "desc" },
    take: 30,
    select: { fromMe: true, source: true, body: true, type: true },
  })
  const isAd = require("./crmAiSdrSettings").isAdPhrase
  let ours = 0
  for (const m of recent) {
    if (!m.fromMe) {
      // Frase pronta do anúncio não é resposta: continua contando por cima dela.
      if ((!m.type || m.type === "text" || m.type === "conversation") && isAd(m.body)) continue
      break
    }
    if (OUR_SOURCES.includes(m.source)) ours += 1
  }
  return ours >= limit ? new Date(end) : null
}

/**
 * @param {object} opts
 * @param {number|null} opts.followUpTouch — toque de FU (sem tools).
 * @param {boolean} opts.dryRun — só gera o texto: sem tools, sem eventos/contadores/notas (usado no dry-run do pipeline).
 */
/** Agora em Brasília: "quinta-feira, 2026-12-17, 18:58". */
function nowLabel(now = new Date()) {
  const f = (locale, opts) => new Intl.DateTimeFormat(locale, { timeZone: "America/Sao_Paulo", ...opts }).format(now)
  return `${f("pt-BR", { weekday: "long" })}, ${f("en-CA", {})}, ${f("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
}

/**
 * Fecha o follow-up: só o campo "mensagem" do formato combinado pode virar texto para o lead.
 * Cortado ou fora do formato → 1 nova tentativa; se repetir, não envia nada.
 */
async function finishFollowUp(deps, conversation, { result, retry, dryRun, variant }) {
  const { prisma } = deps
  const read = (r) => (r?.stopReason === "max_tokens" ? null : fuGuard.parseFollowUpOutput(r?.content))
  let out = read(result)
  if (!out) {
    console.warn("[ai-sdr] follow-up fora do formato (stop=%s) conv=%s — nova tentativa", result?.stopReason, conversation.id)
    result = await retry()
    out = read(result)
  }
  const base = { costUsd: result.costUsd, model: result.model || PRIMARY_MODEL, toolResults: [] }
  const track = (type, payload) =>
    dryRun
      ? null
      : trackEvent(prisma, {
          conversationId: conversation.id,
          contactId: conversation.contactId,
          userId: conversation.userId,
          type,
          payload,
          costUsd: result.costUsd,
          model: result.model,
          variantKey: `${variant.key}:${variant.variant}`,
        })
  if (!out) {
    const reason = result?.stopReason === "max_tokens" ? "fu_cortado" : "fu_formato_invalido"
    await track("fu_invalid_output", { reason, preview: String(result?.content || "").slice(0, 300) })
    return { empty: true, reason, ...base }
  }
  if (!out.enviar) return { empty: true, reason: "fu_nao_enviar", noSend: { motivo: out.motivo, ate: out.ate }, ...base }
  const balloons = splitBalloons(out.mensagem, { followUp: true })
  await track("first_reply", { balloons: balloons.length, tools: [] })
  return { text: balloons.join("\n\n"), balloons, ...base }
}

async function composeSdrReply(deps, conversation, { followUpTouch = null, followUp = null, dryRun = false, simulate = null } = {}) {
  const { prisma } = deps
  // simulate = "Testar" do painel: prisma em memória, ferramentas simuladas, nada é gravado ou enviado.
  if (simulate) dryRun = true
  await require("./crmAiSdrSettings").ensureFresh(prisma)

  // Roteiro fixo 01/02/03 (sem LLM) — só em respostas reativas, não em FU
  if (!followUpTouch) {
    const latestInbound = await prisma.crmMessage.findFirst({
      where: { conversationId: conversation.id, fromMe: false },
      orderBy: { timestamp: "desc" },
      select: { body: true },
    })
    const opening = await buildOpeningReply(prisma, conversation, {
      latestInboundText: latestInbound?.body || "",
    })
    if (opening) {
      if (!simulate && (opening.saveInstagram || opening.needsIgEval)) {
        const handle = opening.saveInstagram || opening.ig
        if (handle) {
          await saveInstagramOnContact(prisma, conversation.contactId, handle)
          try {
            const { avaliarInstagram } = require("./mcpInstagramEval")
            const igResult = await avaliarInstagram(conversation.userId, {
              usernames: [handle],
              salvar_no_contato: {
                contactId: conversation.contactId,
                conversation_id: conversation.id,
                username: handle,
              },
            })
            // Msg 03: citar algo real do perfil
            if (opening.openingPhase === "03" && igResult && !igResult.erro) {
              const { buildMsg03 } = require("./crmAiSdrOpening")
              const MSG_03_Q1 = require("./crmAiSdrSettings").get()["mensagens.pergunta1"]
              const perfil = Array.isArray(igResult.perfis) ? igResult.perfis[0] : igResult.perfil || igResult
              const igHint = {
                handle,
                followers: perfil?.seguidores ?? perfil?.followers ?? perfil?.followers_count,
                bio: perfil?.bio || perfil?.biography || null,
                lastPost: perfil?.ultimo_post || perfil?.last_post || perfil?.caption || null,
              }
              const msg03 = buildMsg03(igHint)
              opening.balloons = opening.q1Answered ? [msg03] : [msg03, MSG_03_Q1]
              opening.text = opening.q1Answered ? msg03 : `${msg03}\n\n${MSG_03_Q1}`
              opening.igHint = igHint
              opening.toolResults = [...(opening.toolResults || []), { name: "avaliar_instagram", out: igResult }]
            }
          } catch (err) {
            console.warn("[ai-sdr] ig on opening:", err?.message || err)
          }
        }
      }
      if (!dryRun) await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "opening_fixed",
        payload: { phase: opening.openingPhase, ig: opening.ig || null },
      })
      return opening
    }
  }

  // Print de IG: analisa imagens recentes do lead antes de montar o contexto
  if (!dryRun) {
    await ensureVisionOnRecentImages(deps, conversation).catch((e) =>
      console.warn("[ai-sdr] ensureVision:", e?.message || e),
    )
  }

  const knowledge = loadKnowledgeText()
  const history = await buildSdrMessages(prisma, conversation)
  if (!history.filter((m) => m.role === "user").length && !followUpTouch) {
    return { empty: true, reason: "sem_texto" }
  }
  // Modelos sem prefill: a conversa precisa terminar em user (FU/proativo após nosso último balão)
  if (followUpTouch && history.length && history[history.length - 1]?.role === "assistant") {
    history.push({
      role: "user",
      content: `[Sistema: lead ainda não respondeu. Escreva o follow-up toque ${followUpTouch}: contexto + dado específico + 1 pergunta fácil. Proibido genérico. ${fuGuard.FU_REPLY_PUSH}]`,
    })
  } else if (dryRun && !simulate && history.length && history[history.length - 1]?.role === "user") {
    // Dry-run de retomada: a última fala foi do lead e a conversa esfriou.
    history[history.length - 1] = {
      role: "user",
      content: `${history[history.length - 1].content}\n\n[Sistema: a conversa parou aí há dias. Escreva a mensagem de RETOMADA como Leonardo: 1 linha de contexto específico DESTE lead (algo que ele disse, IG, produto, volume) + 1 pergunta fácil que ele AINDA NÃO respondeu. Proibido frase genérica ("voltei com calma", "sem cobrança", "quando puder"). Não repita pergunta já respondida.]`,
    }
  }

  const state = await getSdrState(prisma, conversation.id)
  const tags = await prisma.crmContactTag.findMany({
    where: { contactId: conversation.contactId },
    include: { tag: true },
  })
  const stage = conversation.kanbanStageId
    ? await prisma.crmKanbanStage.findUnique({ where: { id: conversation.kanbanStageId } })
    : null

  const variant = await pickVariant(prisma, "abertura")
  if (!dryRun) await bumpAbShown(prisma, variant.key, variant.variant)

  // Ficha do lead (notas [SDR], campos salvos, nome do WhatsApp) — o modelo não pode perguntar o que já está aqui.
  let leadSheet = ""
  try {
    const contactRow =
      conversation.contact && "notes" in conversation.contact
        ? conversation.contact
        : await prisma.crmContact.findUnique({ where: { id: conversation.contactId } })
    let cf = {}
    try {
      cf = typeof contactRow?.customFields === "string" ? JSON.parse(contactRow.customFields || "{}") : { ...(contactRow?.customFields || {}) }
    } catch {
      cf = {}
    }
    const cfLine = Object.entries(cf)
      .filter(([, v]) => v != null && String(v).trim() && typeof v !== "object")
      .map(([k, v]) => `${k}=${String(v).slice(0, 80)}`)
      .join("; ")
    const notesTail = String(contactRow?.notes || "").replace(/\s+/g, " ").trim().slice(-900)
    leadSheet = `FICHA DO LEAD — nome no WhatsApp: "${String(contactRow?.name || contactRow?.pushName || "").slice(0, 60)}" (pode ser loja/apelido/emoji: só use como nome se for nome de PESSOA) | campos: ${cfLine || "—"} | notas: ${notesTail || "—"}\nO que está na ficha/conversa/tags (faturamento, atacado/varejo, @, equipe, anúncio) JÁ FOI respondido: nunca pergunte de novo.`
  } catch {
    leadSheet = ""
  }

  // Faturamento: extraído pelo modelo SÓ das falas do lead (valor exato citado) — nunca estimado.
  let revenueLine = ""
  try {
    const { syncRevenueFromLead } = require("./crmAiSdrRevenue")
    const rev = await syncRevenueFromLead(prisma, conversation, { dryRun: dryRun && !simulate })
    revenueLine = require("./crmAiSdrSettings").revenueBlock(rev)
  } catch (err) {
    console.warn("[ai-sdr] revenue line:", err?.message || err)
  }

  // Horários já oferecidos a este lead (holds ativos) — o modelo usa startAt/endAt/holdId para criar o evento.
  let offersBlock = ""
  try {
    const { activeOffersForConversation } = require("./crmAiGoogleCalendar")
    const offers = await activeOffersForConversation(prisma, conversation.id)
    if (offers.length) {
      offersBlock = `HORÁRIOS JÁ OFERECIDOS A ESTE LEAD (reservados): ${offers
        .map((o) => `"${o.labelSp}" → startAt=${o.startAt} endAt=${o.endAt} holdId=${o.holdId}`)
        .join(" | ")}. Se o lead escolheu um deles, chame criar_evento_call direto com esses valores (NÃO chame horarios_livres de novo).`
    }
  } catch {
    offersBlock = ""
  }

  const fuAngles = require("./crmAiSdrSettings").fuAngles()
  const fuInfo = followUp || {}
  const fuAngle = followUpTouch ? fuInfo.angle || fuAngles[followUpTouch] || fuAngles.hot : null
  const fuIsLast = fuInfo.last != null ? Boolean(fuInfo.last) : followUpTouch === 7
  const stCfg = sdrCfg()
  const fuBal = Number(stCfg["formato.maxBaloesFu"]) || 1
  const fuHint = followUpTouch
    ? `\nMODO FOLLOW-UP toque ${followUpTouch}${followUpTouch >= 8 ? " (lead quente — NÃO encerre)" : ""}: contexto + algo NOVO (${fuAngle}) + pergunta fácil. Proibido genérico. Nunca repita ângulo. ${fuIsLast ? `Se NÃO for lead quente: ${stCfg["mensagens.encerramento"]}. Se for quente: continue com ângulo novo.` : ""}${fuInfo.cadence === "nova" ? " O lead ainda não escreveu nada dele (só a mensagem pronta do anúncio): não repita o pedido de nome/@." : ""} FORMATO: ${fuBal} ${fuBal > 1 ? "balões" : "balão"}, no máximo ${stCfg["formato.maxLinhasFu"]} linhas cada.`
    : ""

  const fixedInstructions = require("./crmAiSdrSettings").renderInstructions({
    etapa: stage?.name || "?",
    tags: tags.map((t) => t.tag.name).join(", ") || "—",
    eventId: state?.calendarEventId || "nenhum",
    meet: state?.meetLink || "—",
    ficha: leadSheet,
    faturamento: revenueLine,
    horarios: offersBlock,
    variante: variant.variant,
    varianteTexto: variant.text || "padrão da base",
    followup: fuHint,
  })

  const systemBlocks = [
    { type: "text", text: fixedInstructions, cache_control: { type: "ephemeral" } },
    { type: "text", text: knowledge, cache_control: { type: "ephemeral" } },
  ]
  const sdrRules = require("./crmAiSdrRules")

  // FU: sem tools (evita thinking-block bind no loop) — só texto
  const tools = followUpTouch || (dryRun && !simulate) ? [] : buildSdrTools()
  const rulesText = tools.length ? sdrRules.rulesPrompt() : ""
  const offersText = require("./crmAiSdrSettings").offersPrompt({ comFerramentas: tools.length > 0 })
  if (offersText) systemBlocks.push({ type: "text", text: offersText })
  if (rulesText) systemBlocks.push({ type: "text", text: rulesText })
  // Sem a data de hoje o modelo erra "amanhã", "sexta" e "em janeiro".
  systemBlocks.push({ type: "text", text: `AGORA: ${nowLabel()} (horário de Brasília).` })
  if (followUpTouch) systemBlocks.push({ type: "text", text: fuGuard.FU_OUTPUT_CONTRACT })
  let result = await callSdrModel({
    systemBlocks,
    messages: history,
    tools,
    maxTokens: followUpTouch ? Number(stCfg["cerebro.tokensFu"]) : Number(stCfg["cerebro.tokens"]),
    effort: followUpTouch ? stCfg["cerebro.esforcoFu"] : stCfg["cerebro.esforco"],
    ...modelOpts(),
  })
  // Resposta vazia (ex.: estourou max_tokens só com raciocínio) → 1 retry com esforço baixo.
  const emptyDiag = []
  const diagOf = (stage, r) => ({
    stage,
    stop: r?.stopReason || null,
    outTokens: r?.usage?.output_tokens ?? null,
    blocks: Array.isArray(r?.rawContent) ? r.rawContent.map((b) => b?.type).join("+") : null,
  })
  if (!result.content && !result.toolCalls?.length) {
    emptyDiag.push(diagOf("first", result))
    console.warn("[ai-sdr] resposta vazia (stop=%s) — retry effort low", result.stopReason)
    result = await callSdrModel({
      systemBlocks,
      messages: history,
      tools,
      maxTokens: followUpTouch ? Number(stCfg["cerebro.tokensFu"]) + 200 : Number(stCfg["cerebro.tokens"]) + 500,
      effort: "low",
      ...modelOpts(),
    })
    if (!result.content && !result.toolCalls?.length) emptyDiag.push(diagOf("first_retry", result))
  }

  if (followUpTouch) {
    return finishFollowUp(deps, conversation, {
      result,
      dryRun,
      variant,
      retry: () =>
        callSdrModel({
          systemBlocks,
          messages: history,
          tools,
          maxTokens: Number(stCfg["cerebro.tokensFu"]) + 700,
          effort: "low",
          ...modelOpts(),
        }),
    })
  }

  // Cortada no limite de tokens: pede de novo com mais espaço.
  const isCut = (r) => r?.stopReason === "max_tokens" && Boolean(r.content) && !r.toolCalls?.length
  const retryIfCut = async (opts) => {
    if (!isCut(result)) return
    console.warn("[ai-sdr] resposta cortada no limite — nova tentativa com mais tokens")
    try {
      const again = await callSdrModel({ systemBlocks, tools, maxTokens: Number(stCfg["cerebro.tokens"]) + 1200, effort: "low", ...modelOpts(), ...opts })
      if (again.content || again.toolCalls?.length) result = again
    } catch (err) {
      console.warn("[ai-sdr] nova tentativa falhou:", err?.message || err)
    }
  }
  await retryIfCut({ messages: history })

  // Executa tool calls em loop curto
  let guard = 0
  let handoff = false
  let handoffLeadMessage = null
  const toolResults = []
  const MAX_TOOL_ROUNDS = 5
  const loopMessages = [...history]
  while (result.toolCalls?.length && guard < MAX_TOOL_ROUNDS) {
    guard += 1
    // Strip thinking blocks — binding quebra no 2º turno
    const assistantContent = (Array.isArray(result.rawContent) ? result.rawContent : [])
      .filter((b) => b && b.type !== "thinking")
      .map((b) => (b.type === "thinking" ? null : b))
      .filter(Boolean)
    const toolResultMessages = []
    // Regra de passagem vem primeiro: ela decide o aviso deste evento.
    const isRule = (c) => c.function.name === sdrRules.TOOL
    const calls = [...result.toolCalls.filter(isRule), ...result.toolCalls.filter((c) => !isRule(c))]
    for (const call of calls) {
      let args = {}
      try {
        args = JSON.parse(call.function.arguments || "{}")
      } catch {
        args = {}
      }
      const out = sdrRules.fired(toolResults) && sdrRules.MESMO_EVENTO.includes(call.function.name)
        ? { ok: true, ignorada: true, aviso: "A pessoa já foi avisada por uma regra de passagem nesta resposta." }
        : simulate
        ? await simulate.executeTool(call.function.name, args)
        : await executeSdrTool(deps, {
            conversation,
            toolName: call.function.name,
            args,
          })
      toolResults.push({ name: call.function.name, out })
      if (out?.leadMessage && !handoffLeadMessage) {
        handoffLeadMessage = out.leadMessage
      }
      if (out?.handoff) {
        handoff = true
      }
      toolResultMessages.push({
        type: "tool_result",
        tool_use_id: call.id,
        content: JSON.stringify(out).slice(0, 8000),
      })
    }
    if (handoff) break
    // Texto de empurrão junto dos tool_results: o modelo às vezes "pensa" e encerra o turno sem escrever a resposta.
    const NUDGE = {
      type: "text",
      text: "[Sistema: as ferramentas acima JÁ foram executadas — não repita as mesmas chamadas. Escreva AGORA a mensagem final ao lead (1–3 balões curtos). Só chame outra ferramenta se faltar algo essencial.]",
    }
    const NUDGE_STRICT = {
      type: "text",
      text: "[Sistema: responda SOMENTE com o texto da mensagem ao lead, agora. Sem ferramentas, sem explicações.]",
    }
    // Histórico ACUMULADO entre rodadas (antes cada rodada perdia as tools anteriores e o modelo as repetia).
    const assistantMsg = { role: "assistant", content: assistantContent.length ? assistantContent : result.text || "…" }
    loopMessages.push(assistantMsg, { role: "user", content: [...toolResultMessages, NUDGE] })
    result = await callSdrModel({
      systemBlocks,
      messages: loopMessages,
      tools,
      maxTokens: 1200,
      effort: "low",
      ...modelOpts(),
      // Última rodada permitida: obriga resposta em texto (sem novas tools), evitando loop de tools sem texto final.
      ...(guard >= MAX_TOOL_ROUNDS - 1 ? { toolChoice: { type: "none" } } : {}),
    })
    // Resposta vazia depois das tools: até 2 retries sem tools, pedindo só o texto.
    for (let retry = 1; retry <= 2 && !result.content && !result.toolCalls?.length; retry++) {
      emptyDiag.push(diagOf(`after_tool_${guard}`, result))
      console.warn("[ai-sdr] resposta vazia após tools (stop=%s) — retry %d só-texto", result.stopReason, retry)
      result = await callSdrModel({
        systemBlocks,
        messages: [...loopMessages.slice(0, -1), { role: "user", content: [...toolResultMessages, NUDGE_STRICT] }],
        tools,
        toolChoice: { type: "none" },
        maxTokens: Number(stCfg["cerebro.tokens"]),
        effort: retry === 1 ? "low" : stCfg["cerebro.esforco"],
        ...modelOpts(),
      })
    }
  }

  if (handoffLeadMessage && (handoff || toolResults.some((t) => t.out?.leadMessage))) {
    return {
      text: handoffLeadMessage,
      balloons: [handoffLeadMessage],
      handoff: Boolean(handoff),
      reason: handoff ? "tool_escalate_with_msg" : "tool_lead_message",
      costUsd: result.costUsd,
      model: result.model,
      toolResults,
    }
  }
  if (handoff) {
    return { handoff: true, reason: "tool_escalate", costUsd: result.costUsd, model: result.model, toolResults }
  }

  if (guard > 0) await retryIfCut({ messages: loopMessages, toolChoice: { type: "none" } })
  // Ainda cortada: vai só até a última frase completa.
  let balloons = splitBalloons(isCut(result) ? fuGuard.trimToCompleteSentence(result.content) : result.content)

  // Link do Meet é determinístico: usa SEMPRE o retornado pela tool (o modelo pode errar/copiar link antigo).
  const schedOut = [...toolResults]
    .reverse()
    .find((t) => ["criar_evento_call", "remarcar_evento_call"].includes(t.name) && t.out?.ok && t.out?.meetLink)?.out
  const realMeet = schedOut?.meetLink || null

  if (!balloons.length && schedOut) {
    // Evento já foi criado mas o modelo não escreveu a confirmação: texto fixo (nunca deixar o lead sem link).
    const when = schedOut.startAt
      ? new Intl.DateTimeFormat("pt-BR", {
          timeZone: "America/Sao_Paulo",
          weekday: "long",
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(schedOut.startAt))
      : ""
    balloons = [`Fechado! Call agendada${when ? ` pra ${when}` : ""} 🙂`]
    await logFallbackText(prisma, conversation, { kind: "confirmacao_evento", balloons, emptyDiag, toolResults, finalResult: result })
  }
  if (!balloons.length) {
    const offered = [...toolResults].reverse().find((t) => t.name === "horarios_livres" && t.out?.ok)?.out?.slots || []
    if (offered.length >= 2) {
      balloons = [`Consegue ${offered[0].labelSp} ou ${offered[1].labelSp}?`]
      await logFallbackText(prisma, conversation, { kind: "oferta_horarios", balloons, emptyDiag, toolResults, finalResult: result })
    }
  }
  if (!balloons.length) {
    return { empty: true, reason: "sem_resposta", costUsd: result.costUsd, model: result.model, toolResults }
  }
  if (realMeet) {
    const urlRe = /https?:\/\/meet\.google\.com\/[a-z0-9-]+/gi
    if (balloons.some((b) => b.search(urlRe) >= 0)) {
      balloons = balloons.map((b) => b.replace(/https?:\/\/meet\.google\.com\/[a-z0-9-]+/gi, realMeet))
    } else {
      balloons = [...balloons, `Link da call: ${realMeet}`]
    }
  }

  if (!dryRun) await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: "first_reply",
    payload: { balloons: balloons.length, tools: toolResults.map((t) => t.name) },
    costUsd: result.costUsd,
    model: result.model,
    variantKey: `${variant.key}:${variant.variant}`,
  })

  return {
    text: balloons.join("\n\n"),
    balloons,
    costUsd: result.costUsd,
    model: result.model || PRIMARY_MODEL,
    toolResults,
  }
}

/**
 * Materializa entrega SDR: em draft cria CrmAiSdrDraft e cancela envio;
 * em auto devolve delivery com body para o worker enviar.
 */
async function materializeSdrDelivery(deps, delivery) {
  const isFu = delivery?.kind === KIND_FU
  if (delivery?.kind !== KIND && !isFu) return delivery
  const { prisma, io } = deps

  // Debounce só para resposta reativa (não FU)
  if (!isFu) {
    const latestInbound = await prisma.crmMessage.findFirst({
      where: { conversationId: delivery.conversationId, fromMe: false },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true, createdAt: true },
    })
    const lastAt = latestInbound?.timestamp || latestInbound?.createdAt
    if (lastAt) {
      const elapsed = Date.now() - new Date(lastAt).getTime()
      const need = Number(sdrCfg()["formato.debounceMinSeg"]) * 1000 || Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 15000)
      if (elapsed < need - 400) {
        const waitMs = need - elapsed
        await prisma.crmDelivery.update({
          where: { id: delivery.id },
          data: { status: "pending", body: null, scheduledAt: new Date(Date.now() + waitMs) },
        })
        armBurst(deps, delivery.conversationId, waitMs)
        return null
      }
    }
  }

  const conversation = await prisma.crmConversation.findUnique({
    where: { id: delivery.conversationId },
    include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
  })
  if (!conversation) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "cancelled", error: "no_conversation" },
    })
    return null
  }

  if (isFu && (await sdrPause.isPaused(prisma))) {
    await sdrPause.holdFollowUps(prisma, delivery)
    return null
  }

  // FU / proativo: janela 08–23. Resposta a mensagem do lead: 24h, na hora (nunca espera a janela).
  if (isFu && !isWithinSendWindow()) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "pending", scheduledAt: nextSendWindowAt(), error: "outside_window" },
    })
    return null
  }

  if (!isFu) {
    const cancelReactive = async (reason, payload = {}) => {
      await prisma.crmDelivery.update({ where: { id: delivery.id }, data: { status: "cancelled", error: reason } })
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "reply_skipped",
        payload: { reason, ...payload },
      })
      return null
    }
    // Nunca disparar resposta velha (ex.: linha presa na fila e liberada por um deploy).
    const lateMs = Date.now() - new Date(delivery.scheduledAt || delivery.createdAt).getTime()
    if (lateMs > REACTIVE_MAX_LATE_MS) return cancelReactive("vencida", { lateMin: Math.round(lateMs / 60000) })
    if (await lastInboundAlreadyAnswered(prisma, conversation.id)) return cancelReactive("ja_respondida")

    // Conversa @lid: unifica com a do número antes de responder; se não der e parecer a mesma
    // pessoa de outra conversa, não responde como lead novo (avisa o Leo).
    if (isLidJid(conversation.remoteJid)) {
      const ident = await resolveSdrConversation(deps, conversation)
      if (ident.merged && ident.conversation?.id && ident.conversation.id !== conversation.id) {
        // A unificação move a fila junto: a linha roda de novo pela conversa do número.
        await prisma.crmDelivery
          .update({ where: { id: delivery.id }, data: { status: "pending", scheduledAt: new Date(), error: null } })
          .catch(() => {})
        armBurst(deps, ident.conversation.id, 500)
        return null
      }
      if (ident.twin) {
        await notifyLidTwin(deps, conversation, ident.twin).catch((e) => console.warn("[ai-sdr] alerta @lid:", e?.message || e))
        return cancelReactive("lid_gemeo_sem_unificacao", { twin: ident.twin.id })
      }
    }
    // Lead falou: follow-up pendente não pode sair nem segurar a fila (inclusive os que vieram de uma unificação).
    await cancelPendingFollowUps(prisma, conversation.id).catch(() => {})
  }

  const fuTouchPreview = isFu
    ? Number(delivery.actionPayload?.touch || String(delivery.sourceId || "").match(/fu(\d+)/i)?.[1] || 1)
    : null
  const gate = await shouldSkipSdr(deps, conversation, { mode: isFu ? "proactive" : "reactive" })
  if (gate.skip) {
    if (gate.reason === sdrPause.REASON) await sdrPause.recordInbound(prisma, conversation)
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "cancelled", error: gate.reason },
    })
    return null
  }

  // IA ativa permanente: não expira por silêncio. Só limpa until legado se AUTO_CONTINUE_MS>0.
  let stMode = await getSdrState(prisma, conversation.id)
  if (
    AUTO_CONTINUE_MS > 0 &&
    stMode?.autoContinueUntil &&
    new Date(stMode.autoContinueUntil).getTime() <= Date.now() &&
    stMode?.modeOverride !== "auto"
  ) {
    stMode = await clearAutoContinue(prisma, conversation.id, conversation.userId, "idle_expired")
    emitSdrStateSocket(io, conversation.userId, {
      conversationId: conversation.id,
      autoContinueUntil: null,
      mode: "draft",
      reason: "idle_expired",
    })
  }

  // Só uma execução do SDR por conversa por vez.
  if (runningExec.has(conversation.id)) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "pending", scheduledAt: new Date(Date.now() + 5000) },
    })
    armBurst(deps, conversation.id, 5000)
    return null
  }
  runningExec.add(conversation.id)

  await prisma.crmDelivery.update({ where: { id: delivery.id }, data: { status: "sending", error: null } })

  try {
    const fuTouch = fuTouchPreview
    // Limite de mensagens nossas sem resposta nas primeiras 24h (a abertura conta): adia o toque.
    if (isFu) {
      const hold = await fuHoldFor24hLimit(prisma, conversation.id)
      if (hold) {
        await prisma.crmDelivery.update({
          where: { id: delivery.id },
          data: { status: "pending", scheduledAt: clampProactiveAt(hold), error: "limite_24h" },
        })
        return null
      }
    }
    const genStart = new Date()
    const compose = deps.composeSdrReply || composeSdrReply // deps.composeSdrReply: só em teste local
    const composed = await compose(deps, conversation, {
      followUpTouch: fuTouch,
      followUp: isFu ? delivery.actionPayload || null : null,
    })
    // Resposta desatualizada: se o lead mandou mensagem depois que a geração começou, esta resposta
    // é descartada e o SDR gera de novo com o histórico atual (nunca pergunta o que o lead já respondeu).
    const newer = await prisma.crmMessage.findFirst({
      where: { conversationId: conversation.id, fromMe: false, createdAt: { gt: genStart } },
      select: { id: true },
    })
    // Regra de passagem já avisou a pessoa: a mensagem dela tem que sair, senão o lead fica sem retorno.
    const ruleFired = require("./crmAiSdrRules").fired(composed.toolResults)
    if (newer && !ruleFired) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "descartada_msg_nova", body: composed.text || null },
      })
      if (!isFu) await ensurePendingReactive(prisma, conversation, new Date(Date.now() + debounceMs()))
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "reply_discarded_stale",
        payload: { fu: isFu, fuTouch: fuTouch || null },
        costUsd: composed.costUsd,
        model: composed.model,
      })
      armBurst(deps, conversation.id, debounceMs())
      return null
    }
    if (newer) await require("./handoffRuns").catchUp(deps, { conversationId: conversation.id, since: genStart }).catch((e) => console.warn("[ai-sdr] coleta da regra:", e?.message || e))
    // Pausaram enquanto a resposta era gerada: não sai.
    if (await sdrPause.isPaused(prisma)) {
      if (isFu) {
        await sdrPause.holdFollowUps(prisma, delivery)
      } else {
        await sdrPause.recordInbound(prisma, conversation)
        await prisma.crmDelivery.update({
          where: { id: delivery.id },
          data: { status: "cancelled", error: sdrPause.REASON, body: composed.text || null },
        })
      }
      return null
    }
    // O modelo decidiu não escrever (lead disse "agora não", pediu para parar…): nada sai e a cadência para.
    if (composed.noSend) {
      const { motivo, ate } = composed.noSend
      await cancelPendingFollowUps(prisma, conversation.id, "fu_nao_enviar")
      await prisma.crmDelivery.update({ where: { id: delivery.id }, data: { status: "cancelled", error: "fu_nao_enviar" } })
      if (ate) await fuGuard.setFollowUpPause(prisma, { conversation, ate, motivo })
      else await appendSdrNote(prisma, { contactId: conversation.contactId, note: `Follow-up encerrado: ${motivo || "sem motivo informado"}` })
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "fu_nao_enviar",
        payload: { motivo, ate, fuTouch: fuTouch || null },
        costUsd: composed.costUsd,
        model: composed.model,
      })
      return null
    }
    if (composed.handoff && !composed.text) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "escalated" },
      })
      return null
    }
    if (!composed.text) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: composed.reason || "empty" },
      })
      return null
    }

    // Última trava antes do lead: texto com cara de nota interna não sai (nem vira rascunho). O Leo é avisado.
    const leak = [composed.text, ...(composed.balloons || [])].map((t) => fuGuard.internalLeakReason(t, { followUp: isFu })).find(Boolean)
    if (leak) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "nota_interna_bloqueada", body: composed.text },
      })
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "internal_note_blocked",
        payload: { motivo: leak, fuTouch: fuTouch || null, preview: composed.text.slice(0, 300) },
        costUsd: composed.costUsd,
        model: composed.model,
      })
      await require("./alertRetry").alertLeo(deps, {
        conversation,
        kind: "nota_interna_bloqueada",
        text: `⚠️ Segurei uma mensagem do SDR que parecia nota interna (${leak}). Nada foi enviado ao lead${isFu ? "" : ", que está esperando resposta"}.\n${conversationCrmUrl(conversation.id)}`,
      })
      return null
    }

    stMode = await getSdrState(prisma, conversation.id)
    let mode = resolveEffectiveSdrMode(stMode)

    // Em auto 24h: agenda/Meet segue automático (não força draft).
    const usedScheduling = (composed.toolResults || []).some((t) => SCHEDULING_TOOLS.has(t.name))
    void usedScheduling

    if (mode === "draft") {
      if (prisma.crmAiSdrDraft) {
        await prisma.crmAiSdrDraft.updateMany({
          where: { conversationId: conversation.id, status: "pending" },
          data: { status: "superseded" },
        })
        const draft = await prisma.crmAiSdrDraft.create({
          data: {
            userId: conversation.userId,
            conversationId: conversation.id,
            contactId: conversation.contactId,
            originalText: composed.text,
            status: "pending",
            model: composed.model,
            costUsd: composed.costUsd,
            meta: {
              balloons: composed.balloons,
              tools: composed.toolResults?.map((t) => t.name),
              scheduling: usedScheduling,
            },
          },
        })
        const leadPreview = String(
          (
            await prisma.crmMessage.findFirst({
              where: { conversationId: conversation.id, fromMe: false },
              orderBy: { timestamp: "desc" },
              select: { body: true },
            })
          )?.body || "",
        ).slice(0, 120)
        await notifyDraftCreated(deps, { draft, conversation, leadPreview })
      }
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "draft_pending", body: composed.text },
      })
      return null
    }

    // auto: envia todos os balões juntos (burst atômico).
    const { sendCrmTextBurst } = require("./mcpScheduledSend")
    const rawParts =
      Array.isArray(composed.balloons) && composed.balloons.length
        ? composed.balloons
        : splitBalloons(composed.text)
    // Checagem no código, imediatamente antes do envio: abertura (msg 01/02) nunca em conversa com
    // histórico (nem em @lid que é a mesma pessoa de outra conversa); reforço do @ no máximo 1 vez.
    const guarded = await openingGuard(prisma, conversation, rawParts.length ? rawParts : [composed.text])
    if (guarded.dropped.length) {
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "opening_blocked",
        payload: { dropped: guarded.dropped },
      })
    }
    if (!guarded.parts.length) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "abertura_bloqueada", body: composed.text },
      })
      return null
    }
    const parts = guarded.parts
    const burst = await sendCrmTextBurst(deps, {
      userId: conversation.userId,
      conversationId: conversation.id,
      parts,
      source: "sdr",
      modeHint: "auto",
    })
    if (!burst.ok) {
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "send_blocked",
        payload: {
          reason: burst.error,
          code: burst.code,
          partial: Boolean(burst.partial),
          sentParts: burst.sentParts || 0,
        },
      })
    } else {
      await extendAutoContinueIfActive(prisma, conversation.id, conversation.userId)
      if (conversation.contactId) {
        await logContactActivity(prisma, {
          contactId: conversation.contactId,
          userId: conversation.userId,
          type: "sdr_auto_sent",
          payload: {
            text: composed.text.slice(0, 1500),
            parts: parts.length || 1,
            model: composed.model,
          },
        }).catch(() => {})
      }
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "auto_sent",
        payload: { parts: burst.sentParts, isActive: burst.isActive, fuTouch },
        costUsd: composed.costUsd,
        model: composed.model,
      })
      // Após envio reativo (não FU), agenda cadência só se elegível a PROATIVO
      if (!isFu) {
        const proGate = await shouldSkipSdr(deps, conversation, { mode: "proactive" })
        if (!proGate.skip) {
          await scheduleFollowUpCadence(prisma, {
            conversationId: conversation.id,
            userId: conversation.userId,
            remoteJid: conversation.remoteJid,
            fromTouch: 1,
            conversation,
          }).catch((e) => console.warn("[ai-sdr] fu schedule:", e?.message || e))
        } else {
          await cancelPendingFollowUps(prisma, conversation.id).catch(() => {})
        }
      } else if (fuTouch) {
        const curAngles = require("./crmAiSdrSettings").fuAngles()
        const angle = delivery.actionPayload?.angle || curAngles[fuTouch] || curAngles.hot
        await recordFollowUpTouch(prisma, {
          conversation,
          touch: fuTouch,
          angle,
          text: composed.text,
        }).catch(() => {})
        await maybeAlertHotLeadStalled(deps, conversation, {
          touch: fuTouch,
          composedText: composed.text,
        }).catch((e) => console.warn("[ai-sdr] hot alert:", e?.message || e))

        // Último toque: encerra SÓ se NÃO for lead quente
        const isLastTouch =
          delivery.actionPayload?.last != null ? Boolean(delivery.actionPayload.last) : fuTouch === 7
        if (isLastTouch && conversation.contactId) {
          const hot = await isHotLead(prisma, conversation)
          if (!hot.hot) {
            const tag = await ensureTag(prisma, conversation.userId, "SEM RESPOSTA SDR", "#64748b")
            await prisma.crmContactTag.create({
              data: { contactId: conversation.contactId, tagId: tag.id },
            }).catch(() => {})
            const motivo = await ensureTag(prisma, conversation.userId, "MOTIVO: SUMIU", "#64748b")
            await prisma.crmContactTag.create({
              data: { contactId: conversation.contactId, tagId: motivo.id },
            }).catch(() => {})
            // Etapa do encerramento (painel: Onde atua). Se não existir no CRM, usa "Não agora".
            const wanted = String(sdrCfg()["onde.etapaEncerramento"] || "Recuperar").trim()
            let recuperar = await prisma.crmKanbanStage.findFirst({
              where: defaultBoardStageWhere(conversation.userId, { name: { equals: wanted, mode: "insensitive" } }),
            })
            if (!recuperar) {
              recuperar = await prisma.crmKanbanStage.findFirst({
                where: defaultBoardStageWhere(conversation.userId, { name: { equals: "Não agora", mode: "insensitive" } }),
              })
            }
            if (recuperar) {
              await prisma.crmConversation.update({
                where: { id: conversation.id },
                data: { kanbanStageId: recuperar.id },
              }).catch(() => {})
            }
          }
        }
      }
    }
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: {
        body: composed.text,
        status: burst.ok ? "sent" : "failed",
        sentAt: burst.ok ? new Date() : null,
        error: burst.ok ? null : String(burst.error || "burst_failed").slice(0, 500),
        ...(isFu ? {} : { actionPayload: { coveredUntil: genStart.toISOString() } }),
      },
    })
    // Lead escreveu enquanto os balões saíam: essa mensagem ganha a própria resposta (com o histórico novo).
    if (burst.ok) {
      const lateInbound = await prisma.crmMessage.findFirst({
        where: { conversationId: conversation.id, fromMe: false, createdAt: { gt: genStart } },
        select: { id: true },
      })
      if (lateInbound) {
        await ensurePendingReactive(prisma, conversation, new Date(Date.now() + debounceMs()))
        armBurst(deps, conversation.id, debounceMs())
      }
    }
    return null
  } catch (err) {
    console.error("[ai-sdr] compose:", err?.message || err)
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "cancelled", error: "compose_error" },
    })
    return null
  } finally {
    runningExec.delete(conversation.id)
  }
}

/** Mensagem @lid que parece ser de outra conversa (sem unificar): avisa o Leo uma vez por conversa. */
async function notifyLidTwin(deps, conversation, twin) {
  const { prisma } = deps
  if (prisma.crmAiSdrEvent) {
    const already = await prisma.crmAiSdrEvent.count({ where: { conversationId: conversation.id, type: "lid_twin_alert" } })
    if (already) return { skipped: true }
  }
  const name = conversation.contact?.name || "Lead"
  const text = [
    "⚠️ Mensagem de lead chegou por número oculto (@lid) e parece ser de uma conversa que já existe.",
    `👤 ${name}`,
    "O SDR não respondeu nessa conversa para não repetir a abertura. Confira e responda pela conversa do número:",
    conversationCrmUrl(twin.id),
  ].join("\n")
  let alert = { ok: false }
  try {
    const { sendAlertToLeo } = require("./leadAlert")
    alert = await sendAlertToLeo(deps, { userId: conversation.userId, text })
  } catch (err) {
    alert = { ok: false, error: err?.message || String(err) }
  }
  await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: "lid_twin_alert",
    payload: { twin: twin.id, alertOk: Boolean(alert.ok) },
  })
  return alert
}

async function listPendingDrafts(prisma, { userId, conversationId }) {
  if (!prisma.crmAiSdrDraft) return []
  return prisma.crmAiSdrDraft.findMany({
    where: {
      userId,
      ...(conversationId ? { conversationId } : {}),
      status: { in: ["pending", "blocked"] },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  })
}

async function countPendingDrafts(prisma, userId) {
  if (!prisma.crmAiSdrDraft) return 0
  return prisma.crmAiSdrDraft.count({
    where: { userId, status: "pending" },
  })
}

async function getConversationSdrState(prisma, conversationId, userId) {
  // SDR só existe na conta Vesto: nas demais a UI não deve mostrar "IA ativa"
  // (AI_SDR_MODE global = auto valeria para qualquer conta).
  if (!isVestoOfficialUser(userId)) {
    return { enabled: false, modeOverride: null, effectiveMode: "draft", autoContinueUntil: null, pausedUntil: null }
  }
  const state = await getSdrState(prisma, conversationId)
  if (state && userId && state.userId !== userId) return null
  return {
    enabled: state?.enabled !== false,
    modeOverride: state?.modeOverride || null,
    effectiveMode: resolveEffectiveSdrMode(state),
    autoContinueUntil: state?.autoContinueUntil || null,
    pausedUntil: state?.pausedUntil || null,
  }
}

async function sendDraft(deps, { draftId, userId, editedText, acceptAndContinue = false }) {
  const { prisma, io } = deps
  const draft = await prisma.crmAiSdrDraft.findFirst({
    where: { id: draftId, userId, status: { in: ["pending", "blocked"] } },
  })
  if (!draft) {
    const err = new Error("Rascunho não encontrado.")
    err.code = "NOT_FOUND"
    throw err
  }
  const text = String(editedText != null ? editedText : draft.editedText || draft.originalText).trim()
  if (!text) {
    const err = new Error("Texto vazio.")
    err.code = "VALIDATION"
    throw err
  }
  if (editedText != null && editedText !== draft.originalText) {
    await saveEditDiff(prisma, {
      conversationId: draft.conversationId,
      userId,
      draftId: draft.id,
      originalText: draft.originalText,
      editedText: text,
      action: "edit_send",
    })
  }

  const approveLatencyMs = Date.now() - new Date(draft.createdAt).getTime()
  const { sendCrmTextBurst } = require("./mcpScheduledSend")
  const balloons = splitBalloons(text)
  const started = Date.now()
  const sent = await sendCrmTextBurst(deps, {
    userId: draft.userId,
    conversationId: draft.conversationId,
    parts: balloons.length ? balloons : [text],
    source: "sdr",
    modeHint: "active",
    draftApproval: true,
  })
  if (!sent?.ok) {
    // Atômico: se nada saiu, marca blocked e mostra motivo no card (sem parcial).
    if (!sent?.partial && (sent?.sentParts || 0) === 0) {
      await prisma.crmAiSdrDraft.update({
        where: { id: draft.id },
        data: {
          status: "blocked",
          blockReason: String(sent?.error || "Bloqueado").slice(0, 500),
          editedText: text !== draft.originalText ? text : draft.editedText,
        },
      })
      await trackEvent(prisma, {
        conversationId: draft.conversationId,
        contactId: draft.contactId,
        userId,
        type: "send_blocked",
        payload: {
          draftId: draft.id,
          reason: sent?.error,
          code: sent?.code,
          approveLatencyMs,
        },
      })
      emitDraftSocket(io, userId, draft.conversationId, {
        id: draft.id,
        status: "blocked",
        blockReason: sent?.error,
        text,
      })
    }
    const err = new Error(sent?.error || "Falha ao enviar rascunho.")
    err.code = "SEND_FAILED"
    err.blockReason = sent?.error
    err.partial = Boolean(sent?.partial)
    throw err
  }

  await prisma.crmAiSdrDraft.update({
    where: { id: draft.id },
    data: {
      status: "sent",
      blockReason: null,
      editedText: text !== draft.originalText ? text : null,
      reviewedAt: new Date(),
    },
  })

  await trackEvent(prisma, {
    conversationId: draft.conversationId,
    contactId: draft.contactId,
    userId,
    type: "draft_approved",
    payload: {
      draftId: draft.id,
      approveLatencyMs,
      sendMs: Date.now() - started,
      parts: sent.sentParts,
      isActive: sent.isActive,
      acceptAndContinue: Boolean(acceptAndContinue),
    },
  })

  let autoContinueUntil = null
  if (acceptAndContinue) {
    const st = await enableAutoContinue(prisma, draft.conversationId, userId)
    autoContinueUntil = st?.autoContinueUntil || null
    emitSdrStateSocket(io, userId, {
      conversationId: draft.conversationId,
      autoContinueUntil,
      mode: "auto",
      reason: "accept_and_continue",
    })
  }

  if (draft.contactId) {
    await logContactActivity(prisma, {
      contactId: draft.contactId,
      userId,
      type: "sdr_draft_sent",
      payload: {
        draftId: draft.id,
        text: text.slice(0, 1500),
        parts: sent.sentParts,
        acceptAndContinue: Boolean(acceptAndContinue),
      },
    }).catch(() => {})
  }

  emitDraftSocket(io, userId, draft.conversationId, { id: draft.id, status: "sent" })
  return {
    ok: true,
    draftId: draft.id,
    sentParts: sent.sentParts,
    isActive: sent.isActive,
    sendMs: Date.now() - started,
    approveLatencyMs,
    autoContinueUntil,
  }
}

async function discardDraft(deps, { draftId, userId }) {
  const { prisma, io } = deps
  const draft = await prisma.crmAiSdrDraft.findFirst({
    where: { id: draftId, userId, status: { in: ["pending", "blocked"] } },
  })
  if (!draft) {
    const err = new Error("Rascunho não encontrado.")
    err.code = "NOT_FOUND"
    throw err
  }
  await saveEditDiff(prisma, {
    conversationId: draft.conversationId,
    userId,
    draftId: draft.id,
    originalText: draft.originalText,
    editedText: "",
    action: "discard",
  })
  await prisma.crmAiSdrDraft.update({
    where: { id: draft.id },
    data: { status: "discarded", reviewedAt: new Date() },
  })
  await trackEvent(prisma, {
    conversationId: draft.conversationId,
    contactId: draft.contactId,
    userId,
    type: "draft_discarded",
    payload: { draftId: draft.id, ageMs: Date.now() - new Date(draft.createdAt).getTime() },
  })
  emitDraftSocket(io, userId, draft.conversationId, { id: draft.id, status: "discarded" })
  return { ok: true }
}

async function setConversationSdrEnabled(deps, { conversationId, userId, enabled }) {
  const { prisma, io } = deps
  const data = { enabled: Boolean(enabled) }
  if (!enabled) {
    data.autoContinueUntil = null
    data.modeOverride = "draft"
  }
  await upsertSdrState(prisma, conversationId, userId, data)
  if (!enabled) {
    await prisma.crmDelivery.updateMany({
      where: { conversationId, kind: KIND, status: { in: ["pending", "sending"] } },
      data: { status: "cancelled", error: "disabled" },
    })
  }
  const updated = await prisma.crmConversation.findUnique({
    where: { id: conversationId },
    include: CONVERSATION_INCLUDE,
  })
  if (io && updated) {
    emitCrmEvent(io, userId, "crm:conversation", { conversation: formatConversationRow(updated) })
    emitSdrStateSocket(io, userId, {
      conversationId,
      autoContinueUntil: null,
      enabled: Boolean(enabled),
      mode: "draft",
    })
  }
  return { ok: true, enabled: Boolean(enabled) }
}

async function setConversationSdrMode(deps, { conversationId, userId, mode }) {
  const { prisma, io } = deps
  const normalized = String(mode || "").trim().toLowerCase()
  if (normalized === "off_auto" || normalized === "stop_auto") {
    await clearAutoContinue(prisma, conversationId, userId, "manual_stop")
    emitSdrStateSocket(io, userId, {
      conversationId,
      autoContinueUntil: null,
      mode: "draft",
      reason: "manual_stop",
    })
    return { ok: true, modeOverride: "draft", autoContinueUntil: null, effective: "draft" }
  }
  const value = normalized === "auto" || normalized === "draft" ? normalized : null
  const data = { modeOverride: value }
  if (value === "auto") {
    // Permanente: sem autoContinueUntil (a menos que AUTO_CONTINUE_MS legado > 0)
    data.autoContinueUntil = AUTO_CONTINUE_MS > 0 ? new Date(Date.now() + AUTO_CONTINUE_MS) : null
    data.pausedUntil = null
    data.enabled = true
  } else if (value === "draft" || value == null) {
    data.autoContinueUntil = null
  }
  const st = await upsertSdrState(prisma, conversationId, userId, data)
  emitSdrStateSocket(io, userId, {
    conversationId,
    autoContinueUntil: st?.autoContinueUntil || null,
    mode: resolveEffectiveSdrMode(st),
  })
  return {
    ok: true,
    modeOverride: value,
    autoContinueUntil: st?.autoContinueUntil || null,
    effective: resolveEffectiveSdrMode(st),
  }
}

/** Re-notifica rascunhos pendentes >5min com lead ainda ativo (uma vez). */
async function remindStaleSdrDrafts(deps) {
  const { prisma } = deps
  if (!prisma.crmAiSdrDraft) return 0
  const { isActiveConversation } = require("./mcpScheduledSend")
  const cutoff = new Date(Date.now() - DRAFT_REMIND_MS)
  const rows = await prisma.crmAiSdrDraft.findMany({
    where: {
      status: "pending",
      createdAt: { lte: cutoff },
      lastRemindedAt: null,
    },
    take: 20,
    orderBy: { createdAt: "asc" },
  })
  let n = 0
  for (const draft of rows) {
    const convo = await prisma.crmConversation.findUnique({
      where: { id: draft.conversationId },
      include: { contact: true },
    })
    if (!convo) continue
    const active = await isActiveConversation(prisma, convo)
    if (!active) continue
    const leadPreview = String(
      (
        await prisma.crmMessage.findFirst({
          where: { conversationId: draft.conversationId, fromMe: false },
          orderBy: { timestamp: "desc" },
          select: { body: true },
        })
      )?.body || "",
    ).slice(0, 80)
    try {
      const { sendPushToUser } = require("./webPush")
      await sendPushToUser(draft.userId, {
        title: `Rascunho SDR ainda pendente · ${convo.contact?.name || "Lead"}`,
        body: leadPreview || String(draft.originalText || "").slice(0, 100),
        tag: `sdr-draft-remind-${draft.id}`,
        requireInteraction: true,
        data: {
          url: `/dashboard/chat?c=${encodeURIComponent(draft.conversationId)}&sdrDraft=${encodeURIComponent(draft.id)}`,
          conversationId: draft.conversationId,
          draftId: draft.id,
          type: "sdr_draft_remind",
        },
      })
    } catch {
      /* ignore */
    }
    await prisma.crmAiSdrDraft.update({
      where: { id: draft.id },
      data: { lastRemindedAt: new Date() },
    })
    await trackEvent(prisma, {
      conversationId: draft.conversationId,
      contactId: draft.contactId,
      userId: draft.userId,
      type: "draft_reminded",
      payload: { draftId: draft.id, ageMs: Date.now() - new Date(draft.createdAt).getTime() },
    })
    n += 1
  }
  return n
}

async function getSdrMetrics(prisma, { userId, days = 7 } = {}) {
  if (!prisma.crmAiSdrEvent) return { events: [] }
  const since = new Date(Date.now() - Math.max(1, days) * 86400_000)
  const types = [
    "draft_created",
    "draft_approved",
    "draft_discarded",
    "draft_superseded",
    "draft_reminded",
    "send_blocked",
    "auto_sent",
    "auto_continue_on",
    "auto_continue_off",
  ]
  const rows = await prisma.crmAiSdrEvent.findMany({
    where: { userId, createdAt: { gte: since }, type: { in: types } },
    orderBy: { createdAt: "desc" },
    take: 500,
  })
  const approveLatencies = rows
    .filter((r) => r.type === "draft_approved" && r.payload?.approveLatencyMs != null)
    .map((r) => Number(r.payload.approveLatencyMs))
  const avgApproveMs = approveLatencies.length
    ? Math.round(approveLatencies.reduce((a, b) => a + b, 0) / approveLatencies.length)
    : null
  const count = (t) => rows.filter((r) => r.type === t).length
  const blockedReasons = {}
  for (const r of rows.filter((x) => x.type === "send_blocked")) {
    const key = String(r.payload?.code || r.payload?.reason || "unknown").slice(0, 120)
    blockedReasons[key] = (blockedReasons[key] || 0) + 1
  }
  return {
    since: since.toISOString(),
    pendingDrafts: await countPendingDrafts(prisma, userId),
    draftCreated: count("draft_created"),
    draftApproved: count("draft_approved"),
    draftDiscarded: count("draft_discarded"),
    draftSuperseded: count("draft_superseded"),
    draftReminded: count("draft_reminded"),
    sendBlocked: count("send_blocked"),
    autoSent: count("auto_sent"),
    avgApproveLatencyMs: avgApproveMs,
    blockedReasons,
  }
}

module.exports = {
  KIND,
  KIND_FU,
  SOURCE_ID,
  VESTO_USER_ID,
  isSdrCandidate,
  shouldSkipSdr,
  maybeReplyWithSdr,
  materializeSdrDelivery,
  pauseSdrForManualReply,
  onSdrTagAdded,
  releaseSdrForConversation,
  holdSdrForConversation,
  syncConversationAiFlag,
  isHumanTagName,
  clearAutoContinue,
  enableAutoContinue,
  listPendingDrafts,
  countPendingDrafts,
  getConversationSdrState,
  sendDraft,
  discardDraft,
  setConversationSdrEnabled,
  setConversationSdrMode,
  remindStaleSdrDrafts,
  getSdrMetrics,
  composeSdrReply,
  loadKnowledgeText,
  getSdrMode,
  resolveSdrMode,
  resolveEffectiveSdrMode,
  isSdrGloballyEnabled,
  splitBalloons,
  fuHoldFor24hLimit,
  ACTIVE_IDLE_MS,
  scheduleFollowUpCadence,
  cancelPendingFollowUps,
}

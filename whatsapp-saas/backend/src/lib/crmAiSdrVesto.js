/**
 * Agente SDR Vesto — Anthropic Opus 5.5 (fallback Sonnet 5.5), draft/auto, só VESTO OFICIAL.
 * Não altera Evolution/webhook/inbox/zombie.
 */

const fs = require("fs")
const path = require("path")
const { anthropicConfigured, callSdrModel, PRIMARY_MODEL } = require("./crmAiAnthropic")
const {
  VESTO_USER_ID,
  VESTO_INSTANCE_PHONE,
  SOURCE_ID,
  KIND,
  EXCLUDED_STAGES,
  EXCLUDED_TAGS,
  HUMAN_TAG,
  isSdrGloballyEnabled,
  getSdrMode,
  resolveSdrMode,
  debounceMs,
  isWithinSendWindow,
  nextSendWindowAt,
  normalizePhone,
  isVestoOfficialUser,
  isGroupOrBroadcast,
} = require("./crmAiSdrConfig")
const { buildSdrTools, executeSdrTool, resolveStageBetween } = require("./crmAiSdrTools")
const { trackEvent, saveEditDiff, pickVariant, bumpAbShown } = require("./crmAiSdrLearning")
const { textForAgentMessage } = require("./crmAiAudio")
const { emitCrmEvent, formatConversationRow, CONVERSATION_INCLUDE } = require("./crmCore")

const burstTimers = new Map()
const MAX_OUTBOUND_WITHOUT_REPLY = 3
const CONTEXT_LIMIT = 40

function loadKnowledgeText() {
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

async function shouldSkipSdr(deps, conversation) {
  const { prisma } = deps
  const full = conversation.contact
    ? conversation
    : await prisma.crmConversation.findUnique({
        where: { id: conversation.id },
        include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
      })

  if (!full) return { skip: true, reason: "no_conversation" }
  if (isGroupOrBroadcast(full.remoteJid)) return { skip: true, reason: "group" }

  const stageName = String(full.kanbanStage?.name || "").toLowerCase()
  if (EXCLUDED_STAGES.has(stageName)) return { skip: true, reason: "excluded_stage" }

  const tags = (full.contact?.tags || []).map((t) => String(t.tag?.name || "").toLowerCase())
  if (tags.some((t) => EXCLUDED_TAGS.has(t) || t === HUMAN_TAG.toLowerCase())) {
    return { skip: true, reason: "excluded_tag" }
  }

  const state = await getSdrState(prisma, full.id)
  if (state && state.enabled === false) return { skip: true, reason: "sdr_disabled" }
  if (state?.pausedUntil && new Date(state.pausedUntil) > new Date()) {
    return { skip: true, reason: "paused_24h" }
  }

  if (full.contact?.flowsStoppedAt) {
    return { skip: true, reason: "exclusion_list" }
  }
  if (tags.some((t) => t.includes("exclus") && t.includes("sdr"))) {
    return { skip: true, reason: "exclusion_list" }
  }

  // Máx. 3 mensagens nossas seguidas sem resposta do lead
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

async function pauseSdrForManualReply(deps, conversationId, userId) {
  const { prisma } = deps
  if (!isVestoOfficialUser(userId)) return
  if (!isSdrGloballyEnabled()) return
  const until = new Date(Date.now() + 24 * 3600 * 1000)
  await upsertSdrState(prisma, conversationId, userId, { pausedUntil: until })
  await prisma.crmDelivery.updateMany({
    where: { conversationId, kind: KIND, status: { in: ["pending", "sending"] } },
    data: { status: "cancelled", error: "paused_manual" },
  })
  if (prisma.crmAiSdrDraft) {
    await prisma.crmAiSdrDraft.updateMany({
      where: { conversationId, status: "pending" },
      data: { status: "discarded", reviewedAt: new Date() },
    })
  }
  await trackEvent(prisma, {
    conversationId,
    userId,
    type: "paused_manual",
    payload: { until: until.toISOString() },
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
  if (message?.fromMe || ["flow", "ai", "import", "sdr"].includes(message?.source)) {
    return { skipped: true, reason: "not_contact_message" }
  }
  if (!(await isSdrCandidate(deps, conversation))) {
    return { skipped: true, reason: "not_sdr_target" }
  }

  const gate = await shouldSkipSdr(deps, conversation)
  if (gate.skip) return { skipped: true, reason: gate.reason }

  const { prisma } = deps
  conversation = gate.conversation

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

  const wait = debounceMs()
  let scheduledAt = new Date(Date.now() + wait)
  if (!isWithinSendWindow()) {
    scheduledAt = nextSendWindowAt()
  }

  const inflight = await prisma.crmDelivery.findFirst({
    where: {
      conversationId: conversation.id,
      kind: KIND,
      status: { in: ["pending", "sending"] },
    },
    orderBy: { createdAt: "desc" },
  })

  if (inflight?.status === "sending") {
    armBurst(deps, conversation.id, wait)
    return { queued: true, waiting: true, sdr: true }
  }

  if (inflight) {
    await prisma.crmDelivery.update({
      where: { id: inflight.id },
      data: { scheduledAt, body: null, error: null, sourceId: SOURCE_ID },
    })
  } else {
    await prisma.crmDelivery.create({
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
  }

  armBurst(deps, conversation.id, Math.max(0, scheduledAt.getTime() - Date.now()))
  const st = await getSdrState(prisma, conversation.id)
  return { queued: true, burstMs: wait, mode: resolveSdrMode(st?.modeOverride), sdr: true }
}

async function buildSdrMessages(prisma, conversation) {
  const rows = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { timestamp: "desc" },
    take: CONTEXT_LIMIT,
  })
  const chronological = rows.reverse()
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
    } else {
      text = String(row.body || "").trim() || `[${row.type || "msg"}]`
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

function splitBalloons(text) {
  const raw = String(text || "").trim()
  if (!raw) return []
  const parts = raw
    .split(/\n{2,}|---|\|\|\|/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length <= 1) {
    // Frases curtas: se muito longo, quebra por linha
    const lines = raw.split(/\n+/).map((l) => l.trim()).filter(Boolean)
    return lines.slice(0, 3)
  }
  return parts.slice(0, 3)
}

async function composeSdrReply(deps, conversation) {
  const { prisma } = deps
  const knowledge = loadKnowledgeText()
  const history = await buildSdrMessages(prisma, conversation)
  if (!history.filter((m) => m.role === "user").length) {
    return { empty: true, reason: "sem_texto" }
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
  await bumpAbShown(prisma, variant.key, variant.variant)

  const fixedInstructions = `Você é o Leo (SDR da Vesto) no WhatsApp da VESTO OFICIAL.
Modo: rascunho/auto interno — responda como Leo.
Regras inegociáveis da base de conhecimento.
Ferramentas: use quando precisar (horários, tags, etapas, escalar, IG, áudio).
Nunca invente horário — chame horarios_livres.
Máximo 1–3 balões curtos. Separe balões com linha em branco.
Se áudio não transcreveu ou pediu Leo / desconto / contrato / reclamação → escalar_humano.
Tag QUALIFICADO já dispara Meta — não invente evento CAPI.
Estado: etapa=${stage?.name || "?"} tags=${tags.map((t) => t.tag.name).join(", ") || "—"}
eventId=${state?.calendarEventId || "nenhum"} meet=${state?.meetLink || "—"}
Variante A/B (${variant.variant}): ${variant.text || "padrão da base"}.`

  const systemBlocks = [
    { type: "text", text: fixedInstructions, cache_control: { type: "ephemeral" } },
    { type: "text", text: knowledge, cache_control: { type: "ephemeral" } },
  ]

  const tools = buildSdrTools()
  let result = await callSdrModel({
    systemBlocks,
    messages: history,
    tools,
    maxTokens: 900,
    effort: "medium",
  })

  // Executa tool calls em loop curto
  let guard = 0
  let handoff = false
  const toolResults = []
  while (result.toolCalls?.length && guard < 4) {
    guard += 1
    const assistantContent = result.rawContent || []
    const toolResultMessages = []
    for (const call of result.toolCalls) {
      let args = {}
      try {
        args = JSON.parse(call.function.arguments || "{}")
      } catch {
        args = {}
      }
      const out = await executeSdrTool(deps, {
        conversation,
        toolName: call.function.name,
        args,
      })
      toolResults.push({ name: call.function.name, out })
      if (out?.handoff) handoff = true
      toolResultMessages.push({
        type: "tool_result",
        tool_use_id: call.id,
        content: JSON.stringify(out).slice(0, 8000),
      })
    }
    if (handoff) break
    const nextMessages = [
      ...history,
      { role: "assistant", content: assistantContent },
      { role: "user", content: toolResultMessages },
    ]
    result = await callSdrModel({
      systemBlocks,
      messages: nextMessages,
      tools,
      maxTokens: 700,
      effort: "low",
    })
  }

  if (handoff) return { handoff: true, reason: "tool_escalate", costUsd: result.costUsd, model: result.model }

  const balloons = splitBalloons(result.content)
  if (!balloons.length) return { empty: true, reason: "sem_resposta", costUsd: result.costUsd, model: result.model }

  await trackEvent(prisma, {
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
  if (delivery?.kind !== KIND) return delivery
  const { prisma, io } = deps

  const latestInbound = await prisma.crmMessage.findFirst({
    where: { conversationId: delivery.conversationId, fromMe: false },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true, createdAt: true },
  })
  const lastAt = latestInbound?.timestamp || latestInbound?.createdAt
  if (lastAt) {
    const elapsed = Date.now() - new Date(lastAt).getTime()
    const need = Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 60000)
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

  if (!isWithinSendWindow()) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "pending", scheduledAt: nextSendWindowAt(), error: "outside_window" },
    })
    return null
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

  const gate = await shouldSkipSdr(deps, conversation)
  if (gate.skip) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "cancelled", error: gate.reason },
    })
    return null
  }

  await prisma.crmDelivery.update({ where: { id: delivery.id }, data: { status: "sending", error: null } })

  try {
    const composed = await composeSdrReply(deps, conversation)
    if (composed.handoff) {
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

    const stMode = await getSdrState(prisma, conversation.id)
    const mode = resolveSdrMode(stMode?.modeOverride)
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
            meta: { balloons: composed.balloons, tools: composed.toolResults?.map((t) => t.name) },
          },
        })
        if (io) {
          io.to(`user:${conversation.userId}`).emit("crm:sdr_draft", {
            conversationId: conversation.id,
            draft: {
              id: draft.id,
              text: draft.originalText,
              status: draft.status,
              model: draft.model,
              costUsd: draft.costUsd,
              createdAt: draft.createdAt,
            },
          })
        }
      }
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "draft_pending", body: composed.text },
      })
      return null
    }

    // auto: envia todos os balões juntos (burst) — sem 2h entre partes.
    const { sendCrmTextBurst } = require("./mcpScheduledSend")
    const parts =
      Array.isArray(composed.balloons) && composed.balloons.length
        ? composed.balloons
        : splitBalloons(composed.text)
    const burst = await sendCrmTextBurst(deps, {
      userId: conversation.userId,
      conversationId: conversation.id,
      parts: parts.length ? parts : [composed.text],
      source: "sdr",
    })
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: {
        body: composed.text,
        status: burst.ok ? "sent" : "failed",
        sentAt: burst.ok ? new Date() : null,
        error: burst.ok ? null : String(burst.error || "burst_failed").slice(0, 500),
      },
    })
    // Já enviado — worker não deve reenviar.
    return null
  } catch (err) {
    console.error("[ai-sdr] compose:", err?.message || err)
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "cancelled", error: "compose_error" },
    })
    return null
  }
}

async function listPendingDrafts(prisma, { userId, conversationId }) {
  if (!prisma.crmAiSdrDraft) return []
  return prisma.crmAiSdrDraft.findMany({
    where: {
      userId,
      ...(conversationId ? { conversationId } : {}),
      status: "pending",
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  })
}

async function sendDraft(deps, { draftId, userId, editedText }) {
  const { prisma, io } = deps
  const draft = await prisma.crmAiSdrDraft.findFirst({
    where: { id: draftId, userId, status: "pending" },
  })
  if (!draft) {
    const err = new Error("Rascunho não encontrado.")
    err.code = "NOT_FOUND"
    throw err
  }
  const text = String(editedText != null ? editedText : draft.originalText).trim()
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

  const { sendCrmTextBurst } = require("./mcpScheduledSend")
  // Partes do mesmo rascunho saem juntas (burst): sem cooldown 2h / gap entre balões.
  const balloons = splitBalloons(text)
  const sent = await sendCrmTextBurst(deps, {
    userId: draft.userId,
    conversationId: draft.conversationId,
    parts: balloons.length ? balloons : [text],
    source: "sdr",
  })
  if (!sent?.ok) {
    const err = new Error(
      sent?.error ||
        (sent?.sentParts
          ? `Rascunho parcial: ${sent.sentParts}/${balloons.length} partes enviadas.`
          : "Falha ao enviar rascunho."),
    )
    err.code = "SEND_FAILED"
    throw err
  }

  await prisma.crmAiSdrDraft.update({
    where: { id: draft.id },
    data: {
      status: "sent",
      editedText: text !== draft.originalText ? text : null,
      reviewedAt: new Date(),
    },
  })

  if (io) {
    io.to(`user:${userId}`).emit("crm:sdr_draft", {
      conversationId: draft.conversationId,
      draft: { id: draft.id, status: "sent" },
    })
  }
  return { ok: true, draftId: draft.id }
}

async function discardDraft(deps, { draftId, userId }) {
  const { prisma, io } = deps
  const draft = await prisma.crmAiSdrDraft.findFirst({
    where: { id: draftId, userId, status: "pending" },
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
  if (io) {
    io.to(`user:${userId}`).emit("crm:sdr_draft", {
      conversationId: draft.conversationId,
      draft: { id: draft.id, status: "discarded" },
    })
  }
  return { ok: true }
}

async function setConversationSdrEnabled(deps, { conversationId, userId, enabled }) {
  const { prisma, io } = deps
  await upsertSdrState(prisma, conversationId, userId, { enabled: Boolean(enabled) })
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
  }
  return { ok: true, enabled: Boolean(enabled) }
}

async function setConversationSdrMode(deps, { conversationId, userId, mode }) {
  const { prisma } = deps
  const normalized = String(mode || "").trim().toLowerCase()
  const value = normalized === "auto" || normalized === "draft" ? normalized : null
  await upsertSdrState(prisma, conversationId, userId, { modeOverride: value })
  return { ok: true, modeOverride: value, effective: resolveSdrMode(value) }
}

module.exports = {
  KIND,
  SOURCE_ID,
  VESTO_USER_ID,
  isSdrCandidate,
  maybeReplyWithSdr,
  materializeSdrDelivery,
  pauseSdrForManualReply,
  listPendingDrafts,
  sendDraft,
  discardDraft,
  setConversationSdrEnabled,
  setConversationSdrMode,
  composeSdrReply,
  loadKnowledgeText,
  getSdrMode,
  resolveSdrMode,
  isSdrGloballyEnabled,
}

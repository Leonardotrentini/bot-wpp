/**
 * Envio imediato e worker de ScheduledMessage (MCP / Claude).
 * Reaproveita o mesmo caminho Evolution do CRM (ACK + persistência).
 */

const { enqueueUserSend } = require("./sendQueue")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const {
  CONVERSATION_INCLUDE,
  emitCrmEvent,
  formatConversationRow,
  formatMessageRow,
  previewFromBody,
} = require("./crmCore")
const { onHumanOutboundMessage } = require("./crmFlows")
const {
  confirmEvolutionDelivery,
  assertOutboundRecipient,
  extractProviderMessageId,
} = require("./crmOutboundSend")

const SP_TZ = "America/Sao_Paulo"
const WINDOW_START_HOUR = 8
const WINDOW_END_HOUR = 21
const MAX_SENDS_PER_HOUR = 30
const MIN_GAP_MS = 20_000
const MAX_GAP_MS = 90_000
const COOLDOWN_MS = 2 * 60 * 60 * 1000
const WORKER_BATCH = 40

/** userId → timestamp em que o próximo envio MCP fica liberado */
const nextEligibleAtByUser = new Map()

function randomGapMs() {
  return MIN_GAP_MS + Math.floor(Math.random() * (MAX_GAP_MS - MIN_GAP_MS + 1))
}

function getSaoPauloParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: SP_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const parts = {}
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value
  }
  let hour = Number(parts.hour)
  if (hour === 24) hour = 0
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    second: Number(parts.second),
  }
}

/** Converte Y-M-D H:M:S em America/Sao_Paulo para Date UTC. */
function saoPauloLocalToDate(y, m, d, h = 0, min = 0, sec = 0) {
  const utcGuess = new Date(Date.UTC(y, m - 1, d, h, min, sec))
  const shown = getSaoPauloParts(utcGuess)
  const wanted = Date.UTC(y, m - 1, d, h, min, sec)
  const actual = Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute, shown.second)
  return new Date(utcGuess.getTime() + (wanted - actual))
}

function isWithinSendWindow(date = new Date()) {
  const p = getSaoPauloParts(date)
  return p.hour >= WINDOW_START_HOUR && p.hour < WINDOW_END_HOUR
}

/**
 * Se `date` estiver fora de 08:00–21:00 (SP), empurra para 08:00 do próximo dia útil da janela
 * (hoje às 08:00 se ainda for manhã; senão amanhã 08:00).
 */
function clampToSendWindow(date) {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return d
  if (isWithinSendWindow(d)) return d
  const p = getSaoPauloParts(d)
  let y = p.year
  let m = p.month
  let day = p.day
  if (p.hour >= WINDOW_END_HOUR) {
    const next = new Date(Date.UTC(y, m - 1, day + 1))
    y = next.getUTCFullYear()
    m = next.getUTCMonth() + 1
    day = next.getUTCDate()
  }
  // Antes das 08:00 → hoje 08:00; após 21:00 → amanhã 08:00 (já avançou o dia)
  return saoPauloLocalToDate(y, m, day, WINDOW_START_HOUR, 0, 0)
}

async function countSentLastHour(prisma, userId) {
  const since = new Date(Date.now() - 60 * 60 * 1000)
  return prisma.scheduledMessage.count({
    where: {
      userId,
      status: "sent",
      sentAt: { gte: since },
    },
  })
}

/**
 * Cooldown de 2h: só para follow-up / agendamento / disparo (lead ainda não respondeu).
 * Resposta a lead ativo (última msg do lead, ou inbound recente) → sem cooldown de 2h.
 */
async function recentOutboundCooldown(prisma, conversation, { bypass = false } = {}) {
  if (bypass) return null
  if (!conversation?.id) return null

  // Flag rápida: se a conversa diz que a última é do lead, libera.
  if (conversation.lastMessageFromMe === false) return null

  // Prova real: se o lead escreveu depois do nosso último outbound (ou há pouco), é resposta ativa.
  try {
    const [lastInbound, lastOutbound] = await Promise.all([
      prisma.crmMessage.findFirst({
        where: { conversationId: conversation.id, fromMe: false },
        orderBy: { timestamp: "desc" },
        select: { timestamp: true },
      }),
      prisma.crmMessage.findFirst({
        where: { conversationId: conversation.id, fromMe: true },
        orderBy: { timestamp: "desc" },
        select: { timestamp: true },
      }),
    ])
    const inAt = lastInbound?.timestamp ? new Date(lastInbound.timestamp).getTime() : 0
    const outAt = lastOutbound?.timestamp ? new Date(lastOutbound.timestamp).getTime() : 0
    if (inAt && inAt >= outAt) return null
    // Lead escreveu nos últimos 30 min → trata como conversa ativa (só gap curto).
    if (inAt && Date.now() - inAt < 30 * 60 * 1000) return null
  } catch {
    if (!conversation?.lastMessageFromMe) return null
  }

  const at = conversation.lastMessageAt ? new Date(conversation.lastMessageAt).getTime() : 0
  if (!at) return null
  const age = Date.now() - at
  if (age < COOLDOWN_MS) {
    const mins = Math.ceil((COOLDOWN_MS - age) / 60000)
    return `Contato recebeu mensagem nossa há menos de 2h (faltam ~${mins} min).`
  }
  return null
}

/**
 * Envia texto 1:1 pelo mesmo caminho do CRM manual.
 * options:
 *   bypassOutboundCooldown — ignora cooldown 2h (burst SDR / resposta a lead ativo)
 *   bypassGap — ignora intervalo 20–90s entre partes do mesmo envio
 *   skipHumanHook — não dispara onHumanOutboundMessage (evita cancelar fluxos no meio do burst)
 *   applyGapAfter — arma o gap 20–90s depois deste envio (default true)
 */
async function sendCrmTextMessage(deps, { userId, conversationId, body, source = "mcp", options = {} }) {
  const { prisma, io, sendText, fetchChatMessages, findMessageById } = deps
  const text = String(body || "").trim()
  if (!text) return { ok: false, error: "Texto vazio." }
  const bypassOutboundCooldown = Boolean(options.bypassOutboundCooldown)
  const bypassGap = Boolean(options.bypassGap)
  const skipHumanHook = Boolean(options.skipHumanHook)
  const applyGapAfter = options.applyGapAfter !== false

  const convo = await prisma.crmConversation.findFirst({
    where: {
      id: String(conversationId),
      userId,
      NOT: { remoteJid: { endsWith: "@g.us" } },
    },
    include: CONVERSATION_INCLUDE,
  })
  if (!convo) return { ok: false, error: "Conversa não encontrada." }

  const { isInternalNotifyPhone } = require("./internalNotify")
  const notifyExempt = isInternalNotifyPhone(convo?.contact?.phone || convo?.remoteJid)

  const cooldown = notifyExempt
    ? null
    : await recentOutboundCooldown(prisma, convo, { bypass: bypassOutboundCooldown })
  if (cooldown) return { ok: false, error: cooldown, canceled: true }

  if (!notifyExempt) {
    const sentHour = await countSentLastHour(prisma, userId)
    if (sentHour >= MAX_SENDS_PER_HOUR) {
      return { ok: false, error: `Limite de ${MAX_SENDS_PER_HOUR} envios/hora atingido.` }
    }
  }

  const eligibleAt = nextEligibleAtByUser.get(userId) || 0
  if (!bypassGap && Date.now() < eligibleAt) {
    return {
      ok: false,
      error: `Aguarde o intervalo anti-spam (${Math.ceil((eligibleAt - Date.now()) / 1000)}s).`,
      retryAfterMs: eligibleAt - Date.now(),
    }
  }

  if (!isWithinSendWindow()) {
    return {
      ok: false,
      error: "Fora da janela 08:00–21:00 (America/Sao_Paulo).",
      outsideWindow: true,
      nextWindowAt: clampToSendWindow(new Date()).toISOString(),
    }
  }

  const conn = await ensureWhatsAppConnected(prisma, userId)
  if (!conn) return { ok: false, error: "WhatsApp não está conectado." }

  try {
    const resp = await enqueueUserSend(userId, async () => {
      const to = assertOutboundRecipient(convo)
      const sendResp = await sendText(conn.instanceName, to, text)
      const { messageId, crmStatus, ackOk, detail } = await confirmEvolutionDelivery(
        { fetchChatMessages, findMessageById },
        {
          instanceName: conn.instanceName,
          conversation: convo,
          to,
          resp: sendResp,
          context: "texto (mcp)",
          mediaType: "none",
        },
      )
      return {
        ...sendResp,
        key: { ...(sendResp?.key || {}), id: messageId },
        _crmStatus: crmStatus,
        _ackOk: ackOk,
        _ackDetail: detail,
      }
    })

    const providerMessageId = resp?.key?.id || extractProviderMessageId(resp)
    const now = new Date()
    const message = await prisma.crmMessage.upsert({
      where: {
        conversationId_messageId: { conversationId: convo.id, messageId: providerMessageId },
      },
      create: {
        userId,
        conversationId: convo.id,
        messageId: providerMessageId,
        fromMe: true,
        type: "text",
        body: text,
        status: resp?._crmStatus || "sent",
        source: source || "mcp",
        timestamp: now,
      },
      update: {
        body: text,
        type: "text",
        status: resp?._crmStatus || "sent",
        source: source || "mcp",
      },
    })

    const updated = await prisma.crmConversation.update({
      where: { id: convo.id },
      data: {
        lastMessageAt: now,
        lastMessagePreview: previewFromBody(text, "text"),
        lastMessageFromMe: true,
        noReplySinceAt: now,
        status: convo.status === "resolved" ? "open" : convo.status,
      },
      include: CONVERSATION_INCLUDE,
    })

    emitCrmEvent(io, userId, "crm:message", {
      conversationId: convo.id,
      message: formatMessageRow(message),
      conversation: formatConversationRow(updated),
    })
    emitCrmEvent(io, userId, "crm:message_status", {
      conversationId: convo.id,
      messageId: providerMessageId,
      status: message.status,
      message: formatMessageRow(message),
    })

    if (!skipHumanHook) {
      onHumanOutboundMessage(deps, { conversationId: convo.id, userId }).catch((err) =>
        console.warn("[mcp-send] cancel on human send:", err?.message || err),
      )
    }

    if (applyGapAfter) {
      nextEligibleAtByUser.set(userId, Date.now() + randomGapMs())
    }

    return {
      ok: true,
      message: formatMessageRow(message),
      conversation: formatConversationRow(updated),
      ackOk: resp?._ackOk !== false,
    }
  } catch (err) {
    console.error("[mcp-send] falhou:", err?.message || err)
    return { ok: false, error: err?.message || "Falha ao enviar." }
  }
}

const BURST_PART_GAP_MS = Number(process.env.SDR_BURST_PART_GAP_MS || 1200)

/**
 * Envia 1–N balões do mesmo rascunho/resposta SDR em sequência, como um único envio:
 * sem cooldown 2h entre partes, sem gap 20–90s entre partes, hook humano só no fim.
 */
async function sendCrmTextBurst(deps, { userId, conversationId, parts, source = "sdr" }) {
  const balloons = (Array.isArray(parts) ? parts : [parts])
    .map((p) => String(p || "").trim())
    .filter(Boolean)
  if (!balloons.length) return { ok: false, error: "Texto vazio." }

  const sent = []
  for (let i = 0; i < balloons.length; i += 1) {
    const isLast = i === balloons.length - 1
    const result = await sendCrmTextMessage(deps, {
      userId,
      conversationId,
      body: balloons[i],
      source,
      options: {
        // Resposta a lead / partes do mesmo rascunho: nunca 2h entre balões.
        bypassOutboundCooldown: true,
        bypassGap: true,
        skipHumanHook: !isLast,
        applyGapAfter: isLast,
      },
    })
    if (!result?.ok) {
      return {
        ok: false,
        error: result?.error || `Falha na parte ${i + 1}/${balloons.length}`,
        sentParts: sent.length,
        partial: sent,
      }
    }
    sent.push(result)
    if (!isLast && BURST_PART_GAP_MS > 0) {
      await new Promise((r) => setTimeout(r, BURST_PART_GAP_MS))
    }
  }
  return { ok: true, sentParts: sent.length, messages: sent }
}

async function processOneScheduled(deps, row) {
  const { prisma } = deps
  const convo = await prisma.crmConversation.findFirst({
    where: { id: row.conversationId, userId: row.userId },
    include: CONVERSATION_INCLUDE,
  })
  if (!convo) {
    await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { status: "failed", error: "Conversa não encontrada." },
    })
    return { handled: true }
  }

  const cooldown = await recentOutboundCooldown(prisma, convo)
  if (cooldown) {
    await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { status: "canceled", error: cooldown },
    })
    return { handled: true, canceled: true }
  }

  if (!isWithinSendWindow()) {
    const next = clampToSendWindow(new Date())
    await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { sendAt: next, error: null },
    })
    return { handled: true, deferred: true }
  }

  const result = await sendCrmTextMessage(deps, {
    userId: row.userId,
    conversationId: row.conversationId,
    body: row.body,
    source: "mcp_scheduled",
  })

  if (result.canceled) {
    await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { status: "canceled", error: result.error },
    })
    return { handled: true, canceled: true }
  }

  if (result.outsideWindow) {
    await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { sendAt: new Date(result.nextWindowAt) },
    })
    return { handled: true, deferred: true }
  }

  if (result.retryAfterMs) {
    return { handled: false }
  }

  if (!result.ok) {
    const deferRate = /Limite de|Aguarde o intervalo/i.test(String(result.error || ""))
    if (deferRate) return { handled: false }
    await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { status: "failed", error: String(result.error || "Falha").slice(0, 500) },
    })
    return { handled: true, failed: true }
  }

  await prisma.scheduledMessage.update({
    where: { id: row.id },
    data: { status: "sent", sentAt: new Date(), error: null },
  })
  return { handled: true, sent: true }
}

async function processPendingScheduledMessages(deps) {
  const { prisma } = deps
  const now = new Date()
  const due = await prisma.scheduledMessage.findMany({
    where: { status: "pending", sendAt: { lte: now } },
    orderBy: { sendAt: "asc" },
    take: WORKER_BATCH,
  })
  if (!due.length) return 0

  const byUser = new Map()
  for (const row of due) {
    if (!byUser.has(row.userId)) byUser.set(row.userId, [])
    byUser.get(row.userId).push(row)
  }

  let processed = 0
  for (const [userId, rows] of byUser) {
    const sentHour = await countSentLastHour(prisma, userId)
    if (sentHour >= MAX_SENDS_PER_HOUR) continue

    const eligibleAt = nextEligibleAtByUser.get(userId) || 0
    if (Date.now() < eligibleAt) continue

    // Um envio por conta por tick (respeita intervalo 20–90s)
    const row = rows[0]
    const outcome = await processOneScheduled(deps, row)
    if (outcome.handled) processed += 1
  }
  return processed
}

module.exports = {
  sendCrmTextMessage,
  sendCrmTextBurst,
  processPendingScheduledMessages,
  clampToSendWindow,
  isWithinSendWindow,
  recentOutboundCooldown,
  MAX_SENDS_PER_HOUR,
  COOLDOWN_MS,
}

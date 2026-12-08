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

const {
  ACTIVE_IDLE_MS,
  ACTIVE_LOOP_MAX,
  ACTIVE_LOOP_WINDOW_MS,
  ACTIVE_WINDOW_START,
  ACTIVE_WINDOW_END,
  PROACTIVE_WINDOW_START,
  PROACTIVE_WINDOW_END,
  randomActiveTypingGapMs,
  isWithinActiveSendWindow,
} = require("./crmAiSdrConfig")

const SP_TZ = "America/Sao_Paulo"
const WINDOW_START_HOUR = PROACTIVE_WINDOW_START
const WINDOW_END_HOUR = PROACTIVE_WINDOW_END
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
 * Conversa ativa = última mensagem é do lead OU lead mandou nos últimos ACTIVE_IDLE_MS (30 min).
 */
async function isActiveConversation(prisma, conversation) {
  if (!conversation?.id) return false
  if (conversation.lastMessageFromMe === false) return true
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
    if (inAt && inAt >= outAt) return true
    if (inAt && Date.now() - inAt < ACTIVE_IDLE_MS) return true
  } catch {
    if (conversation.lastMessageFromMe === false) return true
  }
  return false
}

async function countConversationOutboundSince(prisma, conversationId, sinceMs) {
  const since = new Date(Date.now() - sinceMs)
  return prisma.crmMessage.count({
    where: {
      conversationId,
      fromMe: true,
      timestamp: { gte: since },
      // Sistema/eco não contam no anti-loop de conversa ativa
      NOT: { source: { in: ["system", "echo", "status"] } },
    },
  })
}

/**
 * Quantas mensagens nossas seguidas desde a última do lead.
 * Loop real = SDR falando sozinho; turnos legítimos (01+02, multi-balão) ok se o lead acabou de falar.
 */
async function countOutboundStreakSinceLead(prisma, conversationId) {
  const recent = await prisma.crmMessage.findMany({
    where: { conversationId },
    orderBy: { timestamp: "desc" },
    take: 40,
    select: { fromMe: true, source: true, body: true },
  })
  let streak = 0
  for (const m of recent) {
    if (!m.fromMe) break
    const src = String(m.source || "")
    if (["system", "echo", "status"].includes(src)) continue
    streak += 1
  }
  return streak
}

/** Detecta eco óbvio: texto idêntico ao último inbound do lead. */
async function wouldEchoLastInbound(prisma, conversationId, parts) {
  const lastIn = await prisma.crmMessage.findFirst({
    where: { conversationId, fromMe: false },
    orderBy: { timestamp: "desc" },
    select: { body: true },
  })
  if (!lastIn?.body) return false
  const inbound = String(lastIn.body || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
  if (!inbound || inbound.length < 8) return false
  return (parts || []).some((p) => {
    const t = String(p || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
    return t && t === inbound
  })
}

/**
 * Cooldown de 2h: só para follow-up / agendamento / disparo (lead ainda não respondeu).
 * Resposta a lead ativo → sem cooldown de 2h.
 */
async function recentOutboundCooldown(prisma, conversation, { bypass = false } = {}) {
  if (bypass) return null
  if (!conversation?.id) return null

  if (await isActiveConversation(prisma, conversation)) return null

  const at = conversation.lastMessageAt ? new Date(conversation.lastMessageAt).getTime() : 0
  if (!at) return null
  // Só aplica se a última mensagem for nossa (proativo).
  if (conversation.lastMessageFromMe === false) return null
  const age = Date.now() - at
  if (age < COOLDOWN_MS) {
    const mins = Math.ceil((COOLDOWN_MS - age) / 60000)
    return `Contato recebeu mensagem nossa há menos de 2h (faltam ~${mins} min).`
  }
  return null
}

/**
 * Pré-voo atômico de um burst (todas as partes ou nenhuma).
 * modeHint: "active" | "proactive" | "auto" (auto detecta).
 */
async function assessOutboundBurstGate(prisma, conversation, { partsCount = 1, modeHint = "auto" } = {}) {
  if (!conversation?.id) {
    return { ok: false, error: "Conversa não encontrada.", code: "NO_CONVERSATION" }
  }
  const active =
    modeHint === "active"
      ? true
      : modeHint === "proactive"
        ? false
        : await isActiveConversation(prisma, conversation)

  const skipWindow = /^(1|true|yes)$/i.test(String(process.env.AI_SDR_SKIP_WINDOW_CHECK || ""))

  if (active) {
    if (!skipWindow && !isWithinActiveSendWindow()) {
      return {
        ok: false,
        error: `Fora da janela ativa ${ACTIVE_WINDOW_START}:00–${ACTIVE_WINDOW_END}:00 (America/Sao_Paulo).`,
        code: "OUTSIDE_ACTIVE_WINDOW",
        isActive: true,
      }
    }
    const need = Math.max(1, Number(partsCount) || 1)
    // Anti-loop de conversa ativa: streak sem resposta do lead (não o total em 15 min).
    // Permite 01+02 e multi-balão legítimo; bloqueia SDR falando sozinho / eco.
    const streak = await countOutboundStreakSinceLead(prisma, conversation.id)
    // Folga generosa: até 6 nossas seguidas (ex.: abertura 2 + reforço 1 + msg03 2 + 1).
    const ACTIVE_STREAK_MAX = Number(process.env.AI_SDR_ACTIVE_STREAK_MAX || 6)
    if (streak + need > ACTIVE_STREAK_MAX) {
      return {
        ok: false,
        error: `Limite anti-loop: ${streak} mensagens nossas seguidas sem resposta do lead (máx ${ACTIVE_STREAK_MAX}).`,
        code: "ACTIVE_LOOP_LIMIT",
        isActive: true,
        recentOutbound: streak,
      }
    }
    // Safety net absoluto (spam extremo) — bem acima de um funil normal
    const hardCap = Math.max(ACTIVE_LOOP_MAX * 3, 24)
    const recent = await countConversationOutboundSince(prisma, conversation.id, ACTIVE_LOOP_WINDOW_MS)
    if (recent + need > hardCap) {
      return {
        ok: false,
        error: `Limite anti-spam: ${recent} envios / 15 min (cap ${hardCap}).`,
        code: "ACTIVE_LOOP_LIMIT",
        isActive: true,
        recentOutbound: recent,
      }
    }
    return { ok: true, isActive: true, recentOutbound: recent, streak }
  }

  // Proativo: janela 08–21, cooldown 2h, cota 30/h, gap 20–90s
  if (!skipWindow && !isWithinSendWindow()) {
    return {
      ok: false,
      error: `Fora da janela ${WINDOW_START_HOUR}:00–${WINDOW_END_HOUR}:00 (America/Sao_Paulo).`,
      code: "OUTSIDE_WINDOW",
      isActive: false,
      outsideWindow: true,
      nextWindowAt: clampToSendWindow(new Date()).toISOString(),
    }
  }
  const cooldown = await recentOutboundCooldown(prisma, conversation)
  if (cooldown) {
    return { ok: false, error: cooldown, code: "COOLDOWN_2H", isActive: false }
  }
  const sentHour = await countSentLastHour(prisma, conversation.userId)
  if (sentHour >= MAX_SENDS_PER_HOUR) {
    return {
      ok: false,
      error: `Limite de ${MAX_SENDS_PER_HOUR} envios proativos/hora atingido.`,
      code: "HOURLY_LIMIT",
      isActive: false,
    }
  }
  const eligibleAt = nextEligibleAtByUser.get(conversation.userId) || 0
  if (Date.now() < eligibleAt) {
    return {
      ok: false,
      error: `Aguarde o intervalo anti-spam (${Math.ceil((eligibleAt - Date.now()) / 1000)}s).`,
      code: "GAP_WAIT",
      isActive: false,
      retryAfterMs: eligibleAt - Date.now(),
    }
  }
  return { ok: true, isActive: false }
}

/**
 * Envia texto 1:1 pelo mesmo caminho do CRM manual.
 * options:
 *   bypassOutboundCooldown — ignora cooldown 2h (burst SDR / resposta a lead ativo)
 *   bypassGap — ignora intervalo 20–90s entre partes do mesmo envio
 *   bypassHourlyLimit — não consome / não checa cota proativa ≤30/h
 *   bypassWindow — pula checagem de janela (já feita no pré-voo)
 *   skipHumanHook — não dispara onHumanOutboundMessage (evita cancelar fluxos no meio do burst)
 *   applyGapAfter — arma o gap 20–90s depois deste envio (default true)
 *   applyActiveTypingGapAfter — arma gap curto 3–10s (conversa ativa)
 *   sendMode — "active" | "proactive"
 */
async function sendCrmTextMessage(deps, { userId, conversationId, body, source = "mcp", options = {} }) {
  const { prisma, io, sendText, fetchChatMessages, findMessageById } = deps
  const text = String(body || "").trim()
  if (!text) return { ok: false, error: "Texto vazio." }
  const bypassOutboundCooldown = Boolean(options.bypassOutboundCooldown)
  const bypassGap = Boolean(options.bypassGap)
  const bypassHourlyLimit = Boolean(options.bypassHourlyLimit)
  const bypassWindow = Boolean(options.bypassWindow)
  const skipHumanHook = Boolean(options.skipHumanHook)
  const applyGapAfter = options.applyGapAfter !== false
  const applyActiveTypingGapAfter = Boolean(options.applyActiveTypingGapAfter)
  const sendMode = options.sendMode === "active" ? "active" : "proactive"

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

  const activeMode =
    sendMode === "active" || (!notifyExempt && (await isActiveConversation(prisma, convo)))

  const cooldown = notifyExempt || activeMode
    ? null
    : await recentOutboundCooldown(prisma, convo, { bypass: bypassOutboundCooldown })
  if (cooldown) return { ok: false, error: cooldown, canceled: true }

  // Cota ≤30/h só para envio proativo (não consome resposta a lead ativo).
  if (!notifyExempt && !bypassHourlyLimit && !activeMode) {
    const sentHour = await countSentLastHour(prisma, userId)
    if (sentHour >= MAX_SENDS_PER_HOUR) {
      return { ok: false, error: `Limite de ${MAX_SENDS_PER_HOUR} envios proativos/hora atingido.` }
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

  if (!bypassWindow) {
    if (activeMode) {
      if (!isWithinActiveSendWindow()) {
        return {
          ok: false,
          error: `Fora da janela ativa ${ACTIVE_WINDOW_START}:00–${ACTIVE_WINDOW_END}:00 (America/Sao_Paulo).`,
          outsideWindow: true,
        }
      }
    } else if (!isWithinSendWindow()) {
      return {
        ok: false,
        error: `Fora da janela ${WINDOW_START_HOUR}:00–${WINDOW_END_HOUR}:00 (America/Sao_Paulo).`,
        outsideWindow: true,
        nextWindowAt: clampToSendWindow(new Date()).toISOString(),
      }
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
    const src = source || "mcp"
    const sentBySource =
      src === "sdr" || src === "ai" || src === "ai_sdr"
        ? "agente_ia"
        : src === "flow"
          ? "fluxo"
          : "api"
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
        source: src,
        sentBySource,
        sentByUserId: sentBySource === "api" ? userId : null,
        timestamp: now,
      },
      update: {
        body: text,
        type: "text",
        status: resp?._crmStatus || "sent",
        source: src,
        sentBySource,
        sentByUserId: sentBySource === "api" ? userId : null,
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

    // SDR/auto NÃO é humano — não marcar ATENDIMENTO HUMANO nem pausar SDR.
    const isBotSource = ["sdr", "ai_sdr", "ai", "flow"].includes(String(source || ""))
    if (!skipHumanHook && !isBotSource) {
      onHumanOutboundMessage(deps, { conversationId: convo.id, userId }).catch((err) =>
        console.warn("[mcp-send] cancel on human send:", err?.message || err),
      )
    }

    if (applyActiveTypingGapAfter) {
      nextEligibleAtByUser.set(userId, Date.now() + randomActiveTypingGapMs())
    } else if (applyGapAfter) {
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

/**
 * Envia 1–N balões do mesmo rascunho como unidade atômica:
 * pré-voo checa tudo; se bloquear, não envia nenhuma parte.
 * Em conversa ativa: sem 2h / sem cota proativa; gap 3–10s entre balões.
 *
 * draftApproval=true: resposta já aprovada — não bloqueia por janela fora
 * (só bloqueia madrugada 0–7) nem por anti-loop se couber no limite com folga.
 */
async function sendCrmTextBurst(deps, { userId, conversationId, parts, source = "sdr", modeHint = "auto", draftApproval = false }) {
  const { prisma } = deps
  const balloons = (Array.isArray(parts) ? parts : [parts])
    .map((p) => String(p || "").trim())
    .filter(Boolean)
  if (!balloons.length) return { ok: false, error: "Texto vazio.", sentParts: 0 }

  const convo = await prisma.crmConversation.findFirst({
    where: {
      id: String(conversationId),
      userId,
      NOT: { remoteJid: { endsWith: "@g.us" } },
    },
    include: CONVERSATION_INCLUDE,
  })
  if (!convo) return { ok: false, error: "Conversa não encontrada.", sentParts: 0 }

  let gate = await assessOutboundBurstGate(prisma, convo, {
    partsCount: balloons.length,
    modeHint: draftApproval ? "active" : modeHint,
  })
  // Rascunho aprovado: se só a janela bloqueou, libera 08h–23h (só madrugada 0–7 trava).
  if (!gate.ok && draftApproval && (gate.code === "OUTSIDE_ACTIVE_WINDOW" || gate.code === "OUTSIDE_WINDOW")) {
    const { getSaoPauloHour } = require("./crmAiSdrConfig")
    const hour = getSaoPauloHour()
    if (hour >= 8 && hour <= 23) {
      gate = { ok: true, isActive: true, windowBypass: "draft_approval" }
    }
  }
  // Eco: nunca reenviar o mesmo texto que o lead acabou de mandar
  if (gate.ok && (await wouldEchoLastInbound(prisma, convo.id, balloons))) {
    return {
      ok: false,
      error: "Anti-loop: texto idêntico ao último inbound do lead (eco).",
      code: "ECHO_BLOCK",
      sentParts: 0,
      partial: false,
      isActive: Boolean(gate.isActive),
      blocked: true,
    }
  }
  if (!gate.ok) {
    return {
      ok: false,
      error: gate.error,
      code: gate.code,
      sentParts: 0,
      partial: false,
      isActive: Boolean(gate.isActive),
      blocked: true,
    }
  }

  const conn = await ensureWhatsAppConnected(prisma, userId)
  if (!conn) {
    return {
      ok: false,
      error: "WhatsApp não está conectado.",
      code: "WA_DISCONNECTED",
      sentParts: 0,
      partial: false,
      blocked: true,
      isActive: gate.isActive,
    }
  }

  const isActive = Boolean(gate.isActive)
  const sent = []
  for (let i = 0; i < balloons.length; i += 1) {
    const isLast = i === balloons.length - 1
    const result = await sendCrmTextMessage(deps, {
      userId,
      conversationId,
      body: balloons[i],
      source,
      options: {
        bypassOutboundCooldown: true,
        bypassGap: true,
        bypassHourlyLimit: isActive,
        bypassWindow: true,
        // Nunca tratar envio SDR como humano (evita tag ATENDIMENTO HUMANO + pause 24h).
        skipHumanHook: true,
        applyGapAfter: isLast && !isActive,
        applyActiveTypingGapAfter: isLast && isActive,
        sendMode: isActive ? "active" : "proactive",
      },
    })
    if (!result?.ok) {
      // Pré-voo passou; falha de rede no meio — reporta o que saiu (não dá para desfazer WA).
      return {
        ok: false,
        error: result?.error || `Falha na parte ${i + 1}/${balloons.length}`,
        code: "MID_BURST_FAIL",
        sentParts: sent.length,
        partial: sent.length > 0,
        isActive,
      }
    }
    sent.push(result)
    if (!isLast) {
      const gap = isActive ? randomActiveTypingGapMs() : Math.min(1500, randomActiveTypingGapMs())
      await new Promise((r) => setTimeout(r, gap))
    }
  }
  return {
    ok: true,
    sentParts: sent.length,
    messages: sent,
    isActive,
    elapsedMs: null,
  }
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
  isWithinActiveSendWindow,
  recentOutboundCooldown,
  isActiveConversation,
  assessOutboundBurstGate,
  countOutboundStreakSinceLead,
  wouldEchoLastInbound,
  MAX_SENDS_PER_HOUR,
  COOLDOWN_MS,
  ACTIVE_LOOP_MAX,
  ACTIVE_LOOP_WINDOW_MS,
}

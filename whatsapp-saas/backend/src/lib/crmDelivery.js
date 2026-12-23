/**
 * Fila de envio do CRM (fluxos e IA).
 * Processada pelo tick do scheduler — envia 1 por vez com pequenas pausas.
 */

const { emitCrmEvent, formatMessageRow, formatConversationRow, previewFromBody, CONVERSATION_INCLUDE } = require("./crmCore")
const { buildOutboundMessageRaw, stripMediaBase64 } = require("./crmMedia")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const { resolveRecordingDelayMs } = require("./flowRecordingDelay")
const { probeMediaDurationSeconds } = require("./whatsappAudio")
const {
  validateOutboundSendResponse,
  pollOutboundDeliveryAck,
  assertOutboundRecipient,
  validateOutboundMediaPayload,
} = require("./crmOutboundSend")
const { bumpScheduledAtPastQuietHours, isWithinQuietHours } = require("./flowQuietHours")

const CRM_DELIVERY_BATCH = Number(process.env.CRM_DELIVERY_BATCH || 5)
const CRM_DELIVERY_GAP_MS = Number(process.env.CRM_DELIVERY_GAP_MS || 2000)
const { SOURCE_VIDEO } = require("./crmAiSdrCampanhas")
const CRM_DELIVERY_STALE_MS = Number(process.env.CRM_DELIVERY_STALE_MS || 5 * 60 * 1000)

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let busy = false

/** WhatsApp expira “gravando…” ~3s — renovar antes (1,8s). */
const PRESENCE_PULSE_MS = Number(process.env.CRM_PRESENCE_PULSE_MS || 1800)
const PRESENCE_PULSE_DELAY_MS = Number(process.env.CRM_PRESENCE_PULSE_DELAY_MS || 2200)

async function sendRecordingPulse(deps, instanceName, to, delayMs = PRESENCE_PULSE_DELAY_MS) {
  if (typeof deps.sendPresence !== "function") return false
  try {
    await deps.sendPresence(instanceName, to, { presence: "recording", delayMs })
    return true
  } catch (err) {
    console.warn(`[crm-delivery] presence recording falhou (${delayMs}ms → ${to}):`, err?.message || err)
    return false
  }
}

/** Renova “gravando…” sem gap entre pulsos. */
async function playRecordingPresence(deps, instanceName, to, totalMs) {
  if (!totalMs || totalMs <= 0) return
  if (typeof deps.sendPresence !== "function") {
    console.warn("[crm-delivery] sendPresence indisponível — aguardando localmente", totalMs, "ms")
    await wait(totalMs)
    return
  }

  const started = Date.now()
  await sendRecordingPulse(deps, instanceName, to)
  while (Date.now() - started < totalMs) {
    const remaining = totalMs - (Date.now() - started)
    const sleepMs = Math.min(PRESENCE_PULSE_MS, remaining)
    if (sleepMs <= 0) break
    await wait(sleepMs)
    if (Date.now() - started >= totalMs) break
    await sendRecordingPulse(deps, instanceName, to, Math.min(PRESENCE_PULSE_DELAY_MS, totalMs - (Date.now() - started)))
  }
}

async function resolveAudioPresenceMs(delivery, mediaBase64, mediaMime) {
  let storedMs = Number(delivery.presenceDelayMs) || 0
  // Compat: valores antigos gravados em segundos (ex.: 43 em vez de 43000).
  if (storedMs > 0 && storedMs < 1000) storedMs *= 1000

  if (storedMs > 0) {
    return storedMs
  }

  let audioSec = null
  try {
    audioSec = await probeMediaDurationSeconds({ media: mediaBase64, mimetype: mediaMime })
  } catch {
    /* auto */
  }
  return resolveRecordingDelayMs({ mediaType: "audio", recordingDelayValue: 0 }, { audioDurationSec: audioSec })
}

async function drainReadyDeliveriesForConversation(deps, conversationId) {
  const maxChain = Number(process.env.CRM_DELIVERY_CHAIN_MAX || 12)
  for (let i = 0; i < maxChain; i += 1) {
    const sending = await deps.prisma.crmDelivery.findFirst({
      where: { conversationId, status: "sending" },
      select: { id: true },
    })
    if (sending) break

    const next = await deps.prisma.crmDelivery.findFirst({
      where: { conversationId, status: "pending" },
      orderBy: { createdAt: "asc" },
    })
    if (!next) break

    const waitMs = next.scheduledAt.getTime() - Date.now()
    if (waitMs > 5000) break
    if (waitMs > 0) await wait(waitMs)

    await processOneDelivery(deps, next, { chain: false })
  }
}

async function resolveFlowQuietHours(prisma, delivery) {
  if (!delivery?.sourceId || delivery.kind !== "flow") return null
  const flow = await prisma.crmFlow.findUnique({
    where: { id: delivery.sourceId },
    select: { quietHours: true },
  })
  return flow?.quietHours || null
}

async function activateNextDelivery(prisma, completedRow) {
  const next = await prisma.crmDelivery.findFirst({
    where: {
      conversationId: completedRow.conversationId,
      status: "pending",
      createdAt: { gt: completedRow.createdAt },
    },
    orderBy: { createdAt: "asc" },
  })
  if (!next) return
  const delayMs = Number(next.delayAfterPreviousMs) || 0
  let scheduledAt = new Date(Date.now() + delayMs)
  const quietHours = await resolveFlowQuietHours(prisma, next)
  scheduledAt = bumpScheduledAtPastQuietHours(quietHours, scheduledAt)
  await prisma.crmDelivery.update({
    where: { id: next.id },
    data: { scheduledAt },
  })
}

async function recoverStaleSendingDeliveries(prisma) {
  const cutoff = new Date(Date.now() - CRM_DELIVERY_STALE_MS)
  // Áudio do SDR interrompido (ex.: deploy no meio): não reenvia sozinho, a resposta é que roda de novo.
  await prisma.crmDelivery.updateMany({
    where: { status: "sending", kind: "agent_media", sourceId: "sdr:audio", updatedAt: { lt: cutoff } },
    data: { status: "cancelled", error: "Áudio interrompido.", mediaBase64: null },
  })
  await prisma.crmDelivery.updateMany({
    where: { status: "sending", kind: "agent_media", sourceId: { startsWith: SOURCE_VIDEO }, updatedAt: { lt: cutoff } },
    data: { status: "cancelled", error: "Vídeo interrompido.", mediaBase64: null },
  })
  const { count } = await prisma.crmDelivery.updateMany({
    where: { status: "sending", updatedAt: { lt: cutoff } },
    data: { status: "pending", error: null },
  })
  if (count > 0) console.warn(`[crm-delivery] ${count} envio(s) preso(s) em "sending" — reenfileirados.`)
}

/** Executa ação atrasada não-send enfileirada em CrmDelivery (kind=flow_action). */
async function processFlowActionDelivery(deps, delivery, conversation) {
  const { prisma, io } = deps
  const action = delivery.actionPayload && typeof delivery.actionPayload === "object" ? delivery.actionPayload : null
  const type = String(delivery.actionType || action?.type || "")
  await prisma.crmDelivery.update({ where: { id: delivery.id }, data: { status: "sending" } })
  try {
    if (type === "add_tag" && (action?.tagId || delivery.actionPayload?.tagId)) {
      const tagId = String(action?.tagId || delivery.actionPayload.tagId)
      const existing = await prisma.crmContactTag.findUnique({
        where: { contactId_tagId: { contactId: conversation.contactId, tagId } },
      })
      if (!existing) {
        try {
          await prisma.crmContactTag.create({ data: { contactId: conversation.contactId, tagId } })
          const tag = await prisma.crmTag.findUnique({ where: { id: tagId }, select: { name: true } })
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
    } else if (type === "remove_tag" && (action?.tagId || delivery.actionPayload?.tagId)) {
      const tagId = String(action?.tagId || delivery.actionPayload.tagId)
      await prisma.crmContactTag.deleteMany({ where: { contactId: conversation.contactId, tagId } })
    } else if (type === "move_stage" && (action?.stageId || delivery.actionPayload?.stageId)) {
      const stageId = String(action?.stageId || delivery.actionPayload.stageId)
      if ((conversation.kanbanStageId || null) !== stageId) {
        await prisma.crmConversation.update({
          where: { id: conversation.id },
          data: { kanbanStageId: stageId },
        })
      }
    } else if (type === "assign_ai") {
      await prisma.crmConversation.update({
        where: { id: conversation.id },
        data: {
          aiEnabled: true,
          assignedTo: "ai",
          aiAgentId: action?.agentId ? String(action.agentId) : undefined,
        },
      })
      await require("./humanPending").closeIfAgentBack(prisma, conversation.id)
    } else if (type === "set_status" && action?.value) {
      await prisma.crmConversation.update({
        where: { id: conversation.id },
        data: { status: String(action.value) },
      })
    } else if (type === "stop_flows") {
      const { stopFlowsForContact } = require("./crmFlowStop")
      await stopFlowsForContact(prisma, {
        contactId: conversation.contactId,
        conversationId: conversation.id,
        userId: conversation.userId,
        reason: `flow_action:${delivery.sourceId || "delayed"}`,
      })
    }

    const now = new Date()
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "sent", sentAt: now, error: null },
    })
    if (io) {
      const updated = await prisma.crmConversation.findUnique({
        where: { id: conversation.id },
        include: CONVERSATION_INCLUDE,
      })
      if (updated) {
        emitCrmEvent(io, delivery.userId, "crm:conversation", {
          conversation: formatConversationRow(updated),
        })
      }
    }
    await activateNextDelivery(prisma, delivery)
  } catch (err) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "failed", error: String(err?.message || err).slice(0, 500) },
    })
    await activateNextDelivery(prisma, delivery)
  }
}

async function processOneDelivery(deps, delivery, options = {}) {
  const { prisma, sendText, sendMedia, sendWhatsAppAudio, sendPresence, io } = deps

  const conversation = await prisma.crmConversation.findUnique({
    where: { id: delivery.conversationId },
    include: CONVERSATION_INCLUDE,
  })
  if (!conversation) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "cancelled", error: "Conversa não existe mais." },
    })
    return
  }

  // Fluxo pausado/excluído depois de enfileirar: não envia nem executa a ação.
  if (delivery.kind === "flow" || delivery.kind === "flow_action") {
    const { isDeliveryFlowPaused } = require("./crmFlows")
    if (await isDeliveryFlowPaused(prisma, delivery)) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "cancelled", error: "fluxo_pausado" },
      })
      return
    }
  }

  // Ações atrasadas não-send: não precisam de WhatsApp conectado.
  // SDR (ai_sdr / ai_sdr_fu) nunca entra aqui — mesmo se actionType estiver setado.
  if (
    delivery.kind !== "ai_sdr" &&
    delivery.kind !== "ai_sdr_fu" &&
    (delivery.kind === "flow_action" || delivery.actionType)
  ) {
    const quietHours = delivery.sourceId ? await resolveFlowQuietHours(prisma, { ...delivery, kind: "flow" }) : null
    if (isWithinQuietHours(quietHours)) {
      const nextAt = bumpScheduledAtPastQuietHours(quietHours, new Date())
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "pending", scheduledAt: nextAt, error: null },
      })
      return
    }
    await processFlowActionDelivery(deps, delivery, conversation)
    return
  }

  const conn = await ensureWhatsAppConnected(prisma, delivery.userId)
  if (!conn) {
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "failed", error: "WhatsApp desconectado." },
    })
    return
  }

  if (delivery.kind === "ai") {
    const { materializeAiDelivery } = require("./crmAiAgent")
    const ready = await materializeAiDelivery(deps, delivery)
    if (!ready) return
    delivery = ready
  }

  if (delivery.kind === "agent" || delivery.kind === "agent_fu") {
    // Agentes IA v2: roda em segundo plano (não segura a fila do SDR/fluxos) e finaliza a entrega sozinho.
    await require("./agents/engine").dispatchDelivery(deps, delivery)
    return
  }

  if (delivery.kind === "ai_sdr" || delivery.kind === "ai_sdr_fu") {
    const { materializeSdrDelivery } = require("./crmAiSdrVesto")
    const ready = await materializeSdrDelivery(deps, delivery)
    if (!ready) return
    delivery = ready
  }

  // Quiet hours do fluxo: se ainda estamos no silêncio, reagenda e não envia.
  if (delivery.kind === "flow" && delivery.sourceId) {
    const quietHours = await resolveFlowQuietHours(prisma, delivery)
    if (isWithinQuietHours(quietHours)) {
      const nextAt = bumpScheduledAtPastQuietHours(quietHours, new Date())
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: {
          status: "pending",
          scheduledAt: nextAt,
          error: null,
        },
      })
      return
    }
  }

  await prisma.crmDelivery.update({ where: { id: delivery.id }, data: { status: "sending" } })

  try {
    if (delivery.requiresPreviousSent) {
      const prev = await prisma.crmDelivery.findFirst({
        where: {
          conversationId: delivery.conversationId,
          createdAt: { lt: delivery.createdAt },
        },
        orderBy: { createdAt: "desc" },
      })
      if (prev && prev.status !== "sent") {
        if (["pending", "sending"].includes(prev.status)) {
          await prisma.crmDelivery.update({
            where: { id: delivery.id },
            data: {
              status: "pending",
              scheduledAt: new Date(Date.now() + 1500),
              error: null,
            },
          })
          return
        }
        await prisma.crmDelivery.update({
          where: { id: delivery.id },
          data: {
            status: "cancelled",
            error: prev.status === "failed" ? "Mídia anterior falhou." : "Aguardando mídia anterior.",
          },
        })
        if (prev.status === "failed") await activateNextDelivery(prisma, delivery)
        return
      }
    }

    const to = assertOutboundRecipient(conversation)
    const mediaType = delivery.mediaType && delivery.mediaType !== "none" ? delivery.mediaType : "none"
    const hasMedia = ["image", "video", "audio", "document"].includes(mediaType)
    // Vídeo de campanha do SDR: já convertido no upload e guardado uma vez só (a conversa guarda só a referência).
    const videoDaCampanha = String(delivery.sourceId || "").startsWith(SOURCE_VIDEO)
    const sendContext = hasMedia ? `mídia (${mediaType})` : "texto"

    validateOutboundMediaPayload({
      body: delivery.body,
      mediaType,
      mediaBase64: delivery.mediaBase64,
      mediaMime: delivery.mediaMime,
      mediaName: delivery.mediaName,
    })

    let resp
    if (hasMedia) {
      const media = stripMediaBase64(delivery.mediaBase64)
      if (mediaType === "audio") {
        const presenceMs = await resolveAudioPresenceMs(delivery, media, delivery.mediaMime)
        if (presenceMs > 0) {
          console.log(`[crm-delivery] gravando ${Math.round(presenceMs / 1000)}s antes do áudio (${delivery.id})`)
          await playRecordingPresence(deps, conn.instanceName, to, presenceMs)
        }
        if (typeof sendWhatsAppAudio === "function") {
          resp = await sendWhatsAppAudio(conn.instanceName, to, {
            audio: media,
            mimetype: delivery.mediaMime || "audio/ogg; codecs=opus",
            encoding: true,
          })
        } else {
          resp = await sendMedia(conn.instanceName, to, {
            mediatype: "audio",
            media,
            mimetype: delivery.mediaMime || "audio/ogg; codecs=opus",
          })
        }
      } else {
        resp = await sendMedia(conn.instanceName, to, {
          mediatype: mediaType,
          media,
          mimetype: delivery.mediaMime || undefined,
          caption: delivery.body || undefined,
          fileName: delivery.mediaName || undefined,
          ...(videoDaCampanha ? { jaConvertido: true } : {}),
        })
      }
    } else {
      resp = await sendText(conn.instanceName, to, delivery.body || "")
    }

    const providerMessageId = validateOutboundSendResponse(resp, {
      context: sendContext,
      mediaType: hasMedia ? mediaType : "none",
    })

    const now = new Date()
    const msgType = hasMedia ? mediaType : "text"
    const mediaB64 = hasMedia && !videoDaCampanha ? stripMediaBase64(delivery.mediaBase64) : null
    const storedMime = hasMedia
      ? mediaType === "audio"
        ? resp?._vestoAudio?.mimetype || delivery.mediaMime || "audio/ogg; codecs=opus"
        : delivery.mediaMime || null
      : null
    const messageRaw = hasMedia
      ? buildOutboundMessageRaw({
          providerMessageId,
          remoteJid: delivery.remoteJid,
          evolutionResp: resp,
          mediaBase64: mediaB64,
          mediaMime: storedMime,
          mediaName: delivery.mediaName,
        })
      : null

    const kind = String(delivery.kind || "flow")
    const isFlow = kind === "flow" || kind === "flow_action"
    const isAi = kind === "ai" || kind === "ai_sdr" || kind === "sdr" || kind === "agent_media"
    const sentBySource = isFlow ? "fluxo" : isAi ? "agente_ia" : "api"
    const flowId = isFlow ? delivery.sourceId || delivery.flowRunId || null : null

    let message = await prisma.crmMessage.upsert({
      where: {
        conversationId_messageId: {
          conversationId: conversation.id,
          messageId: providerMessageId,
        },
      },
      create: {
        userId: delivery.userId,
        conversationId: conversation.id,
        messageId: providerMessageId,
        fromMe: true,
        type: msgType,
        body: delivery.body || "",
        mediaMime: storedMime,
        status: "pending",
        source: delivery.kind,
        sentBySource,
        flowId: flowId ? String(flowId) : null,
        timestamp: now,
        raw: messageRaw,
      },
      update: {
        body: delivery.body || "",
        type: msgType,
        mediaMime: storedMime,
        status: "pending",
        source: delivery.kind,
        sentBySource,
        flowId: flowId ? String(flowId) : null,
        raw: messageRaw ?? undefined,
      },
    })

    let updatedConversation = await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: {
        lastMessageAt: now,
        lastMessagePreview: previewFromBody(delivery.body, msgType),
        lastMessageFromMe: true,
      },
      include: CONVERSATION_INCLUDE,
    })

    emitCrmEvent(io, delivery.userId, "crm:message", {
      conversationId: conversation.id,
      message: formatMessageRow(message),
      conversation: formatConversationRow(updatedConversation),
    })

    const ack = await pollOutboundDeliveryAck(deps, {
      instanceName: conn.instanceName,
      conversation,
      to,
      messageId: providerMessageId,
      mediaType: hasMedia ? mediaType : "none",
      sendResp: resp,
    })

    message = await prisma.crmMessage.update({
      where: { id: message.id },
      data: { status: ack.crmStatus },
    })

    if (ack.ackOk) {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: { status: "sent", sentAt: now, providerMessageId, error: null, mediaBase64: null },
      })
    } else {
      await prisma.crmDelivery.update({
        where: { id: delivery.id },
        data: {
          status: "failed",
          providerMessageId,
          error: String(ack.detail || "WhatsApp não confirmou entrega.").slice(0, 500),
          mediaBase64: null,
        },
      })
      emitCrmEvent(io, delivery.userId, "crm:delivery_failed", {
        conversationId: delivery.conversationId,
        deliveryId: delivery.id,
        kind: delivery.kind,
        error: ack.detail || "WhatsApp não confirmou a entrega.",
      })
    }

    emitCrmEvent(io, delivery.userId, "crm:message_status", {
      conversationId: conversation.id,
      messageId: providerMessageId,
      status: ack.crmStatus,
      message: formatMessageRow(message),
    })

    await activateNextDelivery(prisma, delivery)
    if (options.chain !== false) {
      await drainReadyDeliveriesForConversation(deps, delivery.conversationId)
    }
  } catch (err) {
    const errMsg = String(err?.message || "Falha no envio.")
    console.error(`[crm-delivery] envio falhou (${delivery.id}):`, errMsg)
    await prisma.crmDelivery.update({
      where: { id: delivery.id },
      data: { status: "failed", error: errMsg.slice(0, 500), mediaBase64: null },
    })
    emitCrmEvent(io, delivery.userId, "crm:delivery_failed", {
      conversationId: delivery.conversationId,
      deliveryId: delivery.id,
      kind: delivery.kind,
      error: errMsg,
    })
    await activateNextDelivery(prisma, delivery)
    if (options.chain !== false) {
      await drainReadyDeliveriesForConversation(deps, delivery.conversationId)
    }
  }
}

async function pickEligibleDeliveries(prisma, limit) {
  const now = new Date()
  const candidates = await prisma.crmDelivery.findMany({
    where: { status: "pending", scheduledAt: { lte: now } },
    orderBy: [{ conversationId: "asc" }, { createdAt: "asc" }],
    take: Math.max(limit * 4, limit),
  })
  if (!candidates.length) return []

  const sendingRows = await prisma.crmDelivery.findMany({
    where: { status: "sending" },
    select: { conversationId: true },
  })
  const blocked = new Set(sendingRows.map((r) => r.conversationId))
  const picked = []
  const pickedConversations = new Set()

  for (const row of candidates) {
    if (blocked.has(row.conversationId)) continue
    if (pickedConversations.has(row.conversationId)) continue
    const olderPending = await prisma.crmDelivery.findFirst({
      where: {
        conversationId: row.conversationId,
        status: "pending",
        createdAt: { lt: row.createdAt },
        // Resposta do SDR a mensagem do lead nunca espera follow-up agendado (que é cancelado quando o lead fala).
        ...(row.kind === "ai_sdr" ? { kind: { not: "ai_sdr_fu" } } : {}),
        // Idem para os agentes v2: resposta ao lead não espera toque de follow-up agendado.
        ...(row.kind === "agent" ? { kind: { not: "agent_fu" } } : {}),
      },
      select: { id: true },
    })
    if (olderPending) continue
    picked.push(row)
    pickedConversations.add(row.conversationId)
    if (picked.length >= limit) break
  }
  return picked
}

async function processPendingCrmDeliveries(deps) {
  if (busy) return 0
  busy = true
  try {
    await recoverStaleSendingDeliveries(deps.prisma)
    try {
      await require("./agents/engine").sweep(deps)
    } catch (err) {
      console.warn("[agents] varredura:", err?.message || err)
    }
    try {
      const { remindStaleSdrDrafts } = require("./crmAiSdrVesto")
      await remindStaleSdrDrafts(deps)
    } catch (err) {
      console.warn("[crm-delivery] sdr remind:", err?.message || err)
    }
    try {
      const { runDueOpeningFallbacks } = require("./crmAiSdrFallback")
      await runDueOpeningFallbacks(deps)
    } catch (err) {
      console.warn("[crm-delivery] sdr fallback:", err?.message || err)
    }
    try {
      await require("./alertRetry").runDueAlertRetries(deps)
    } catch (err) {
      console.warn("[crm-delivery] reenvio de avisos:", err?.message || err)
    }
    try {
      await require("./handoffRuns").runDueReminders(deps)
    } catch (err) {
      console.warn("[crm-delivery] lembretes das regras:", err?.message || err)
    }
    try {
      await require("./humanPending").runDue(deps)
    } catch (err) {
      console.warn("[crm-delivery] esperando a gente:", err?.message || err)
    }
    const pending = await pickEligibleDeliveries(deps.prisma, CRM_DELIVERY_BATCH)
    for (let i = 0; i < pending.length; i += 1) {
      await processOneDelivery(deps, pending[i])
      if (i < pending.length - 1) await wait(CRM_DELIVERY_GAP_MS)
    }
    return pending.length
  } finally {
    busy = false
  }
}

/** Aguarda e processa entregas pendentes (teste manual / retry). */
async function flushCrmDeliveries(deps, { conversationId, maxMs = 120000 } = {}) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (conversationId) {
      const open = await deps.prisma.crmDelivery.count({
        where: { conversationId, status: { in: ["pending", "sending"] } },
      })
      if (open === 0) return { flushed: true }
    }

    while (busy) {
      await wait(250)
      if (Date.now() >= deadline) return { flushed: false, reason: "timeout_busy" }
    }

    const processed = await processPendingCrmDeliveries(deps)
    if (!conversationId && processed === 0) return { flushed: true }

    if (conversationId) {
      const open = await deps.prisma.crmDelivery.count({
        where: { conversationId, status: { in: ["pending", "sending"] } },
      })
      if (open === 0) return { flushed: true }
      const failed = await deps.prisma.crmDelivery.count({
        where: { conversationId, status: "failed", createdAt: { gte: new Date(Date.now() - 60000) } },
      })
      if (failed > 0) return { flushed: false, reason: "delivery_failed" }
    }

    await wait(400)
  }
  return { flushed: false, reason: "timeout" }
}

module.exports = { processPendingCrmDeliveries, flushCrmDeliveries, processOneDelivery, playRecordingPresence }

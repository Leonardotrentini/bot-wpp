/**
 * Parser OK/NÃO do Leo (horário fora da agenda) + helpers de alerta.
 */

const {
  LEO_ALERT_PHONE,
  VESTO_USER_ID,
  conversationCrmUrl,
  normalizePhone,
} = require("./crmAiSdrConfig")
const { appendSdrNote } = require("./crmAiSdrNotes")
const { trackEvent } = require("./crmAiSdrLearning")

function isLeoInbound(message, conversation) {
  if (message?.fromMe) return false
  const candidates = [
    conversation?.remoteJid,
    conversation?.contact?.remoteJid,
    conversation?.contact?.phone,
  ]
  for (const raw of candidates) {
    const phone = normalizePhone(raw)
    if (!phone) continue
    for (const leo of require("./crmAiSdrConfig").leoPhones()) {
      if (phone === leo || phone.endsWith(leo.slice(-10)) || leo.endsWith(phone.slice(-10))) return true
    }
  }
  return false
}

/**
 * @returns {{ action: 'OK'|'NAO', leadHint?: string }|null}
 */
function parseLeoReply(text) {
  const raw = String(text || "").trim()
  if (!raw) return null
  if (/^\s*OK\b/i.test(raw) || /^✅/.test(raw)) {
    const hint = raw.replace(/^\s*OK\b\s*/i, "").replace(/^✅\s*/, "").trim()
    return { action: "OK", leadHint: hint || null }
  }
  if (/^\s*N[ÃA]O\b/i.test(raw) || /^\s*NAO\b/i.test(raw)) {
    const hint = raw.replace(/^\s*N[ÃA]O\b\s*/i, "").replace(/^\s*NAO\b\s*/i, "").trim()
    return { action: "NAO", leadHint: hint || null }
  }
  return null
}

async function findPendingSlotRequest(prisma, leadHint) {
  if (!prisma?.crmAiSdrEvent) return null
  const since = new Date(Date.now() - 7 * 24 * 3600_000)
  const rows = await prisma.crmAiSdrEvent.findMany({
    where: {
      userId: VESTO_USER_ID,
      type: "leo_slot_pending",
      createdAt: { gte: since },
    },
    orderBy: { createdAt: "desc" },
    take: 20,
  })
  if (!rows.length) return null
  if (leadHint) {
    const hit = rows.find((r) => {
      const name = String(r.payload?.leadName || "").toLowerCase()
      return name && name.includes(String(leadHint).toLowerCase())
    })
    if (hit) return hit
  }
  const open = rows.filter((r) => !r.payload?.resolved)
  if (open.length === 1) return open[0]
  if (open.length > 1) return { ambiguous: true, count: open.length, rows: open }
  return open[0] || rows[0]
}

async function markPendingResolved(prisma, eventId, resolution) {
  if (!prisma?.crmAiSdrEvent || !eventId) return
  const row = await prisma.crmAiSdrEvent.findUnique({ where: { id: eventId } })
  if (!row) return
  const payload = { ...(row.payload || {}), resolved: true, resolution, resolvedAt: new Date().toISOString() }
  await prisma.crmAiSdrEvent.update({ where: { id: eventId }, data: { payload } }).catch(() => {})
}

/**
 * Registra pedido fora da agenda e avisa o Leo.
 */
async function requestOutOfHoursConfirm(deps, { conversation, requestedWhen, startAt, endAt }) {
  const { prisma } = deps
  const leadName = conversation.contact?.name || "Lead"
  const text = `🗓️ ${leadName} pediu call ${requestedWhen || startAt || ""}, fora da agenda. Responde *OK* ou *NÃO*`
  try {
    await require("./alertRetry").alertLeo(deps, {
      conversation,
      kind: "fora_da_agenda",
      text: `${text}\n${conversationCrmUrl(conversation.id)}`,
    })
  } catch (err) {
    console.warn("[ai-sdr] leo slot alert:", err?.message || err)
  }
  await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: "leo_slot_pending",
    payload: {
      leadName,
      requestedWhen: requestedWhen || null,
      startAt: startAt || null,
      endAt: endAt || null,
      resolved: false,
    },
  })
  await appendSdrNote(prisma, {
    contactId: conversation.contactId,
    note: `Horário fora da agenda pedido (${requestedWhen || startAt}) — aguardando OK/NÃO do Leo`,
  })
  return { ok: true, text }
}

async function handleLeoInbound(deps, { conversation, message }) {
  if (!isLeoInbound(message, conversation)) return { handled: false }
  if (String(conversation.userId) !== String(VESTO_USER_ID)) return { handled: false }

  const parsed = parseLeoReply(message.body)
  if (!parsed) return { handled: false, reason: "unparsed" }

  const { prisma, sendText } = deps
  const pending = await findPendingSlotRequest(prisma, parsed.leadHint)
  if (pending?.ambiguous) {
    if (typeof sendText === "function") {
      try {
        const { ensureWhatsAppConnected } = require("./whatsappConnection")
        const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
        if (conn) {
          await sendText(
            conn.instanceName,
            conversation.remoteJid,
            "Qual lead? Responde ex.: OK Patrícia ou NÃO Patrícia",
          )
        }
      } catch {
        /* ignore */
      }
    }
    return { handled: true, needsClarify: true }
  }
  if (!pending || pending.ambiguous) {
    return { handled: true, reason: "no_pending" }
  }

  const leadConvoId = pending.conversationId
  const leadConvo = await prisma.crmConversation.findUnique({
    where: { id: leadConvoId },
    include: { contact: true },
  })
  if (!leadConvo) return { handled: true, reason: "lead_missing" }

  const { offerFreeSlots, createCallEvent, calendarConfigured } = require("./crmAiGoogleCalendar")
  const { resolveStageBetween } = require("./crmAiSdrTools")

  if (parsed.action === "OK") {
    const startAt = pending.payload?.startAt
    const endAt = pending.payload?.endAt
    let meetLink = null
    let eventId = null
    if (await calendarConfigured()) {
      try {
        const company = leadConvo.contact?.name || "Lead"
        const created = await createCallEvent({
          title: `Call Vesto — ${company}`,
          startAt,
          endAt,
          description: `Confirmado pelo Leo (fora da agenda). CRM ${conversationCrmUrl(leadConvo.id)}`,
          prisma,
        })
        meetLink = created.meetLink
        eventId = created.eventId
        if (prisma.crmAiSdrState) {
          await prisma.crmAiSdrState.upsert({
            where: { conversationId: leadConvo.id },
            create: {
              conversationId: leadConvo.id,
              userId: VESTO_USER_ID,
              calendarEventId: eventId,
              meetLink,
            },
            update: { calendarEventId: eventId, meetLink },
          })
        }
      } catch (err) {
        console.warn("[ai-sdr] leo OK create event:", err?.message || err)
      }
    }
    const stage = await resolveStageBetween(prisma, VESTO_USER_ID)
    await prisma.crmConversation.update({
      where: { id: leadConvo.id },
      data: { kanbanStageId: stage.id },
    })
    const humanPending = require("./humanPending")
    let enviado = false
    let leadMessage = null
    if (typeof sendText === "function" && leadConvo.remoteJid) {
      try {
        const { ensureWhatsAppConnected } = require("./whatsappConnection")
        const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
        const when = pending.payload?.requestedWhen || ""
        const msg = meetLink
          ? `Fechado! Ficou agendado${when ? ` pra ${when}` : ""}. Link do Meet: ${meetLink}`
          : `Fechado! Ficou agendado${when ? ` pra ${when}` : ""}. Te mando o link do Meet em seguida 🙂`
        leadMessage = msg
        await humanPending.noteAutoMessage(prisma, { conversationId: leadConvo.id, text: msg })
        if (conn) {
          await sendText(conn.instanceName, leadConvo.remoteJid, msg)
          enviado = true
        }
      } catch (err) {
        console.warn("[ai-sdr] leo OK notify:", err?.message || err)
      }
    }
    await appendSdrNote(prisma, {
      contactId: leadConvo.contactId,
      note: `Leo OK horário fora da agenda${meetLink ? ` — ${meetLink}` : ""}`,
    })
    await markPendingResolved(prisma, pending.id, "OK")
    await humanPending.afterCallConfirmed(prisma, { conversation: leadConvo, meetLink, enviado, leadMessage, only: ["agenda", "fora_da_agenda"], reason: "leo_respondeu" })
    return { handled: true, action: "OK", leadConversationId: leadConvo.id, meetLink }
  }

  // NÃO → oferecer 2 horários livres mais próximos
  let labels = []
  let enviado = false
  const calOk = await calendarConfigured()
  if (calOk) {
    try {
      const slots = await offerFreeSlots(prisma, { count: 2, conversationId: leadConvo.id })
      labels = (slots?.slots || []).map((s) => s.labelSp || s.startAt).filter(Boolean)
    } catch {
      labels = []
    }
  }
  if (typeof sendText === "function" && leadConvo.remoteJid) {
    try {
      const { ensureWhatsAppConnected } = require("./whatsappConnection")
      const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
      const msg =
        labels.length >= 2
          ? `Nesse horário não rolou 🙂 Consegue ${labels[0]} ou ${labels[1]}?`
          : calOk
            ? `Nesse horário não rolou 🙂 Me fala outro horário dentro da agenda (seg–sex 08–20 / sáb 08–12)?`
            : `Nesse horário não rolou 🙂 Me fala outra opção que eu confirmo contigo.`
      await require("./humanPending").noteAutoMessage(prisma, { conversationId: leadConvo.id, text: msg })
      if (conn) {
        await sendText(conn.instanceName, leadConvo.remoteJid, msg)
        enviado = true
      }
    } catch (err) {
      console.warn("[ai-sdr] leo NAO notify:", err?.message || err)
    }
  }
  await appendSdrNote(prisma, {
    contactId: leadConvo.contactId,
    note: "Leo NÃO no horário fora da agenda — oferecidos horários livres",
  })
  await markPendingResolved(prisma, pending.id, "NAO")
  if (enviado) await require("./humanPending").closeForConversation(prisma, leadConvo.id, "leo_respondeu", { only: ["agenda", "fora_da_agenda"] })
  return { handled: true, action: "NAO", leadConversationId: leadConvo.id, slots: labels }
}

module.exports = {
  isLeoInbound,
  parseLeoReply,
  requestOutOfHoursConfirm,
  handleLeoInbound,
  LEO_ALERT_PHONE,
}

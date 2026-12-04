/**
 * Diagnóstico + envio forçado SDR agora (3 partes) no número de teste.
 * LIVE_SEND=1 para enviar de verdade.
 */
require("dotenv").config({ override: false })
const { PrismaClient } = require("@prisma/client")

const VESTO = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const TEST_PHONE = process.env.SDR_TEST_PHONE || "5545999049134"
const LIVE = /^(1|true|yes)$/i.test(String(process.env.LIVE_SEND || "1"))

async function main() {
  const prisma = new PrismaClient()
  const report = { at: new Date().toISOString(), live: LIVE }
  try {
    const { getSaoPauloHour, isWithinActiveSendWindow, isWithinSendWindow, ACTIVE_WINDOW_START, ACTIVE_WINDOW_END } =
      require("../src/lib/crmAiSdrConfig")
    report.window = {
      spHour: getSaoPauloHour(),
      activeOk: isWithinActiveSendWindow(),
      proactiveOk: isWithinSendWindow(),
      activeRange: `${ACTIVE_WINDOW_START}-${ACTIVE_WINDOW_END}`,
    }

    const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
    const conn = await ensureWhatsAppConnected(prisma, VESTO)
    report.wa = conn
      ? { ok: true, instance: conn.instanceName, host: conn.evolutionHost }
      : { ok: false }

    const waRow = await prisma.whatsAppConnection.findFirst({
      where: { userId: VESTO },
      select: {
        status: true,
        connected: true,
        syncHealth: true,
        bridgeMode: true,
        needsReconnectQr: true,
        lastWebhookAt: true,
        evolutionHost: true,
      },
    })
    report.waRow = waRow

    const remoteJid = `${TEST_PHONE}@s.whatsapp.net`
    let contact = await prisma.crmContact.findFirst({
      where: { userId: VESTO, OR: [{ phone: { contains: TEST_PHONE.slice(-8) } }, { remoteJid }] },
    })
    if (!contact) {
      contact = await prisma.crmContact.create({
        data: { userId: VESTO, remoteJid, phone: TEST_PHONE, name: "SDR Force Send" },
      })
    }
    // Remove tag humana se existir
    const humanTags = await prisma.crmContactTag.findMany({
      where: { contactId: contact.id, tag: { name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } } },
      select: { id: true },
    })
    if (humanTags.length) {
      await prisma.crmContactTag.deleteMany({ where: { id: { in: humanTags.map((t) => t.id) } } })
      report.removedHumanTag = true
    }

    let convo = await prisma.crmConversation.findFirst({ where: { contactId: contact.id } })
    if (!convo) {
      convo = await prisma.crmConversation.create({
        data: {
          userId: VESTO,
          contactId: contact.id,
          remoteJid,
          status: "open",
          aiEnabled: true,
          lastMessageFromMe: false,
          lastMessageAt: new Date(),
        },
      })
    }

    await prisma.crmMessage.create({
      data: {
        userId: VESTO,
        conversationId: convo.id,
        messageId: `force-in-${Date.now()}`,
        fromMe: false,
        type: "text",
        body: "[force] lead ativo — pode enviar",
        source: "webhook",
        status: "received",
        timestamp: new Date(),
      },
    })
    convo = await prisma.crmConversation.update({
      where: { id: convo.id },
      data: { lastMessageFromMe: false, lastMessageAt: new Date(), lastMessagePreview: "[force] lead ativo" },
    })

    await prisma.crmAiSdrState.upsert({
      where: { conversationId: convo.id },
      create: {
        conversationId: convo.id,
        userId: VESTO,
        enabled: true,
        pausedUntil: null,
        modeOverride: "draft",
        autoContinueUntil: null,
      },
      update: { enabled: true, pausedUntil: null },
    })

    const {
      isActiveConversation,
      assessOutboundBurstGate,
      sendCrmTextBurst,
    } = require("../src/lib/mcpScheduledSend")

    const active = await isActiveConversation(prisma, convo)
    const gate = await assessOutboundBurstGate(prisma, convo, { partsCount: 3, modeHint: "auto" })
    report.gate = { active, ...gate }
    report.conversationId = convo.id

    if (!LIVE) {
      console.log(JSON.stringify(report, null, 2))
      return
    }
    if (!report.wa.ok) {
      report.send = { ok: false, error: "WA disconnected" }
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = 2
      return
    }
    if (!gate.ok) {
      report.send = { ok: false, blocked: true, error: gate.error, code: gate.code }
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = 3
      return
    }

    const evolution = require("../src/lib/evolution")
    const deps = {
      prisma,
      io: null,
      sendText: evolution.sendText,
      sendMedia: evolution.sendMedia,
      sendWhatsAppAudio: evolution.sendWhatsAppAudio,
      fetchChatMessages: evolution.fetchChatMessages,
      findMessageById: evolution.findMessageById,
    }
    process.env.AI_SDR_ACTIVE_TYPING_MIN_MS = "600"
    process.env.AI_SDR_ACTIVE_TYPING_MAX_MS = "900"
    const t0 = Date.now()
    const burst = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [
        "[force 1/3] teste envio agora",
        "[force 2/3] sem cooldown",
        "[force 3/3] ok se chegou",
      ],
      source: "sdr",
      modeHint: "active",
    })
    report.send = {
      ok: burst.ok,
      sentParts: burst.sentParts,
      error: burst.error || null,
      code: burst.code || null,
      elapsedMs: Date.now() - t0,
      under1min: Date.now() - t0 < 60_000,
    }
    const msgs = await prisma.crmMessage.findMany({
      where: { conversationId: convo.id, fromMe: true, timestamp: { gte: new Date(t0 - 1000) } },
      orderBy: { timestamp: "asc" },
      select: { body: true, status: true, source: true, timestamp: true },
    })
    report.messages = msgs.map((m) => ({
      status: m.status,
      source: m.source,
      at: m.timestamp,
      body: String(m.body || "").slice(0, 60),
    }))
    console.log(JSON.stringify(report, null, 2))
    if (!burst.ok || burst.sentParts !== 3) process.exitCode = 4
  } catch (err) {
    report.fatal = err.message
    report.stack = err.stack
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

main()

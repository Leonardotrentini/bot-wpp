/**
 * Diagnóstico + smoke de envio SDR (conversa ativa / burst 3 partes).
 * Não mexe em Evolution/webhook/zombie — só lê status e testa sendCrmTextBurst.
 *
 *   railway run node scripts/_probe-sdr-send-health.js
 *   LIVE_SEND=1 railway run node scripts/_probe-sdr-send-health.js
 */
require("dotenv").config()

const { PrismaClient } = require("@prisma/client")

const VESTO_USER_ID = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const DOMINYK_CONV = process.env.SDR_PROBE_CONVERSATION_ID || "cmwsh2zu20fedpc011130jt7z"
const TEST_PHONE = process.env.SDR_TEST_PHONE || "5545999049134"
const LIVE_SEND = /^(1|true|yes)$/i.test(String(process.env.LIVE_SEND || ""))

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function main() {
  process.env.AI_SDR_SKIP_WINDOW_CHECK = process.env.AI_SDR_SKIP_WINDOW_CHECK || "0"
  const prisma = new PrismaClient()
  const report = {
    at: new Date().toISOString(),
    aiSdrEnabled: process.env.AI_SDR_ENABLED,
    aiSdrMode: process.env.AI_SDR_MODE,
    liveSend: LIVE_SEND,
  }

  try {
    const {
      isSdrGloballyEnabled,
      getSdrMode,
      isWithinActiveSendWindow,
      isWithinSendWindow,
    } = require("../src/lib/crmAiSdrConfig")
    const {
      isActiveConversation,
      assessOutboundBurstGate,
      sendCrmTextBurst,
    } = require("../src/lib/mcpScheduledSend")
    const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
    const { anthropicConfigured } = require("../src/lib/crmAiAnthropic")

    report.gates = {
      sdrEnabled: isSdrGloballyEnabled(),
      mode: getSdrMode(),
      anthropic: anthropicConfigured(),
      activeWindow: isWithinActiveSendWindow(),
      proactiveWindow: isWithinSendWindow(),
      spHour: new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Sao_Paulo",
        hour: "numeric",
        hour12: false,
      }).format(new Date()),
    }

    const wa = await prisma.whatsAppConnection.findFirst({
      where: { userId: VESTO_USER_ID },
      select: {
        id: true,
        instanceName: true,
        phone: true,
        phoneDigits: true,
        status: true,
        connected: true,
        evolutionHost: true,
        lastWebhookAt: true,
        lastInboundAt: true,
        lastFromMeAt: true,
        syncHealth: true,
        bridgeMode: true,
        needsReconnectQr: true,
        staleDetectedAt: true,
        updatedAt: true,
      },
    })
    report.waRow = wa
      ? {
          ...wa,
          webhookAgeMin: wa.lastWebhookAt
            ? Math.round((Date.now() - new Date(wa.lastWebhookAt).getTime()) / 60000)
            : null,
          looksZombie:
            wa.connected &&
            (wa.syncHealth === "STALE" ||
              wa.bridgeMode ||
              wa.needsReconnectQr ||
              (wa.lastWebhookAt && Date.now() - new Date(wa.lastWebhookAt).getTime() > 2 * 60 * 60 * 1000)),
        }
      : null
    const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
    report.waEnsure = conn
      ? { ok: true, instanceName: conn.instanceName, host: conn.evolutionHost || conn.host || null }
      : { ok: false }

    // Dominyk / conversa alvo
    const convo = await prisma.crmConversation.findUnique({
      where: { id: DOMINYK_CONV },
      include: { contact: { select: { id: true, name: true, phone: true } } },
    })
    report.dominyk = convo
      ? {
          id: convo.id,
          name: convo.contact?.name,
          phone: convo.contact?.phone,
          lastMessageAt: convo.lastMessageAt,
          lastMessageFromMe: convo.lastMessageFromMe,
          lastMessagePreview: convo.lastMessagePreview,
          aiEnabled: convo.aiEnabled,
        }
      : null

    if (convo) {
      const active = await isActiveConversation(prisma, convo)
      const gate = await assessOutboundBurstGate(prisma, convo, { partsCount: 3, modeHint: "auto" })
      report.dominykActive = active
      report.dominykGate = gate

      const recent = await prisma.crmMessage.findMany({
        where: { conversationId: convo.id },
        orderBy: { timestamp: "desc" },
        take: 8,
        select: { fromMe: true, body: true, source: true, timestamp: true, status: true },
      })
      report.dominykRecent = recent.map((m) => ({
        fromMe: m.fromMe,
        source: m.source,
        status: m.status,
        at: m.timestamp,
        body: String(m.body || "").slice(0, 80),
      }))

      try {
        const drafts = await prisma.$queryRawUnsafe(
          `SELECT id, status, "blockReason", "createdAt", "reviewedAt", LEFT("originalText", 120) AS preview
           FROM "CrmAiSdrDraft" WHERE "conversationId" = $1
           ORDER BY "createdAt" DESC LIMIT 5`,
          convo.id,
        )
        report.dominykDrafts = drafts
      } catch (err) {
        const drafts = await prisma.crmAiSdrDraft.findMany({
          where: { conversationId: convo.id },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: { id: true, status: true, createdAt: true, reviewedAt: true, originalText: true },
        })
        report.dominykDrafts = drafts.map((d) => ({
          id: d.id,
          status: d.status,
          createdAt: d.createdAt,
          preview: String(d.originalText || "").slice(0, 100),
          note: err?.message?.slice(0, 80),
        }))
      }

      const deliveries = await prisma.crmDelivery.findMany({
        where: { conversationId: convo.id, kind: "ai_sdr" },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, status: true, error: true, scheduledAt: true, sentAt: true, createdAt: true },
      })
      report.dominykDeliveries = deliveries

      try {
        const stateRows = await prisma.$queryRawUnsafe(
          `SELECT enabled, "modeOverride", "autoContinueUntil", "pausedUntil"
           FROM "CrmAiSdrState" WHERE "conversationId" = $1 LIMIT 1`,
          convo.id,
        )
        report.dominykSdrState = stateRows?.[0] || null
      } catch {
        const state = await prisma.crmAiSdrState.findUnique({ where: { conversationId: convo.id } })
        report.dominykSdrState = state
          ? {
              enabled: state.enabled,
              modeOverride: state.modeOverride,
              pausedUntil: state.pausedUntil,
            }
          : null
      }
    }

    // Conversa de teste interno
    const testRemote = `${TEST_PHONE}@s.whatsapp.net`
    let testContact = await prisma.crmContact.findFirst({
      where: {
        userId: VESTO_USER_ID,
        OR: [{ phone: { contains: TEST_PHONE.slice(-8) } }, { remoteJid: testRemote }],
      },
    })
    if (!testContact) {
      testContact = await prisma.crmContact.create({
        data: {
          userId: VESTO_USER_ID,
          remoteJid: testRemote,
          phone: TEST_PHONE,
          name: "SDR Probe Interno",
        },
      })
    }
    let testConvo = await prisma.crmConversation.findFirst({ where: { contactId: testContact.id } })
    if (!testConvo) {
      testConvo = await prisma.crmConversation.create({
        data: {
          userId: VESTO_USER_ID,
          contactId: testContact.id,
          remoteJid: testRemote,
          status: "open",
          aiEnabled: true,
          lastMessageFromMe: false,
          lastMessageAt: new Date(),
        },
      })
    } else {
      // Força conversa ativa (última do lead)
      await prisma.crmMessage.create({
        data: {
          userId: VESTO_USER_ID,
          conversationId: testConvo.id,
          messageId: `sdr-probe-in-${Date.now()}`,
          fromMe: false,
          type: "text",
          body: "[probe] lead ativo — liberar burst",
          source: "webhook",
          status: "received",
          timestamp: new Date(),
        },
      })
      testConvo = await prisma.crmConversation.update({
        where: { id: testConvo.id },
        data: {
          lastMessageAt: new Date(),
          lastMessageFromMe: false,
          lastMessagePreview: "[probe] lead ativo",
        },
      })
    }

    const testActive = await isActiveConversation(prisma, testConvo)
    const testGate = await assessOutboundBurstGate(prisma, testConvo, {
      partsCount: 3,
      modeHint: "auto",
    })
    report.testConvo = {
      id: testConvo.id,
      phone: TEST_PHONE,
      active: testActive,
      gate: testGate,
    }

    if (!LIVE_SEND) {
      report.send = { skipped: true, reason: "set LIVE_SEND=1 to actually send 3 balloons to test phone" }
      console.log(JSON.stringify(report, null, 2))
      return
    }

    if (!report.waEnsure?.ok) {
      report.send = { ok: false, error: "WhatsApp não conectado (ensureWhatsAppConnected falhou) — possível zombie/offline" }
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = 2
      return
    }
    if (!testGate.ok) {
      report.send = { ok: false, error: testGate.error, code: testGate.code, blockedBeforeSend: true }
      console.log(JSON.stringify(report, null, 2))
      process.exitCode = 3
      return
    }

    // deps mínimos de envio (iguais ao CRM)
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

    const parts = [
      "[SDR probe 1/3] Oi — teste de burst ativo.",
      "[SDR probe 2/3] Sem cooldown 2h entre balões.",
      "[SDR probe 3/3] Se chegou as 3, ok.",
    ]
    const t0 = Date.now()
    // Gaps curtos só no probe
    process.env.AI_SDR_ACTIVE_TYPING_MIN_MS = "800"
    process.env.AI_SDR_ACTIVE_TYPING_MAX_MS = "1200"

    const burst = await sendCrmTextBurst(deps, {
      userId: VESTO_USER_ID,
      conversationId: testConvo.id,
      parts,
      source: "sdr",
      modeHint: "active",
    })
    const elapsedMs = Date.now() - t0
    report.send = {
      ok: Boolean(burst?.ok),
      sentParts: burst?.sentParts,
      isActive: burst?.isActive,
      error: burst?.error || null,
      code: burst?.code || null,
      partial: burst?.partial || false,
      elapsedMs,
      under1min: elapsedMs < 60_000,
    }

    await sleep(500)
    const out = await prisma.crmMessage.findMany({
      where: {
        conversationId: testConvo.id,
        fromMe: true,
        timestamp: { gte: new Date(t0 - 1000) },
      },
      orderBy: { timestamp: "asc" },
      select: { body: true, status: true, source: true, timestamp: true },
    })
    report.send.messages = out.map((m) => ({
      status: m.status,
      source: m.source,
      at: m.timestamp,
      body: String(m.body || "").slice(0, 80),
    }))

    console.log(JSON.stringify(report, null, 2))
    if (!burst?.ok || burst.sentParts !== 3 || elapsedMs >= 60_000) process.exitCode = 4
  } catch (err) {
    report.fatal = err?.message || String(err)
    report.stack = err?.stack
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

main()

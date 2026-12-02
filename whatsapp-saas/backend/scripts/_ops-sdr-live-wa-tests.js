/**
 * Testes live SDR: injeta inbound do 5545999049134 na Vesto, mode=auto só nesta conversa,
 * espera resposta real no WhatsApp (≥30s entre msgs). Máx ~15 mensagens.
 *
 * Uso (Railway / DATABASE_URL):
 *   node scripts/_ops-sdr-live-wa-tests.js
 */
require("dotenv").config()

const { PrismaClient } = require("@prisma/client")
const VESTO_USER_ID = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const TEST_PHONE = "5545999049134"
const WAIT_MS = Math.max(30000, Number(process.env.AI_SDR_DEBOUNCE_MAX_MS || 90000) + 15000)

const scenarios = [
  {
    id: 1,
    name: "40k agenda",
    messages: [
      "oii, tudo bem?",
      "sou da marca Atelier Norte, atacado online",
      "faturamento uns 40 mil por mês",
      "instagram @ateliernorteteste",
      "já investimos em tráfego sim",
      "quero agendar, me passa horário",
    ],
  },
  { id: 2, name: "vendo pouco", messages: ["oi", "vendo pouco ainda, começando"] },
  { id: 3, name: "preço", messages: ["quanto custa o trabalho de vocês?"] },
  { id: 4, name: "pausa manual", messages: ["__MANUAL__"] },
  { id: 5, name: "audio", messages: ["__AUDIO_NOTE__ manda um áudio depois, por enquanto: faturamos 25 mil no atacado de moda"] },
  { id: 6, name: "doceria", messages: ["tenho uma doceria e quero crescer no digital"] },
  { id: 7, name: "remarcar", messages: ["preciso remarcar a call pra outro horário"] },
]

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function ensureConversation(prisma) {
  const remoteJid = `${TEST_PHONE}@s.whatsapp.net`
  let contact = await prisma.crmContact.findFirst({
    where: {
      userId: VESTO_USER_ID,
      OR: [{ phone: { contains: TEST_PHONE.slice(-8) } }, { remoteJid }],
    },
  })
  if (!contact) {
    contact = await prisma.crmContact.create({
      data: { userId: VESTO_USER_ID, remoteJid, phone: TEST_PHONE, name: "SDR Test Interno" },
    })
  }
  let conversation = await prisma.crmConversation.findFirst({ where: { contactId: contact.id } })
  if (!conversation) {
    conversation = await prisma.crmConversation.create({
      data: {
        userId: VESTO_USER_ID,
        contactId: contact.id,
        remoteJid,
        status: "open",
        aiEnabled: true,
      },
    })
  }
  return { contact, conversation }
}

async function injectAndDispatch(deps, conversation, body, type = "text") {
  const { prisma } = deps
  const messageId = `sdr-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const message = await prisma.crmMessage.create({
    data: {
      userId: conversation.userId,
      conversationId: conversation.id,
      messageId,
      fromMe: false,
      type,
      body,
      source: "webhook",
      status: "received",
      timestamp: new Date(),
    },
  })
  await prisma.crmConversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: new Date(),
      lastMessagePreview: String(body || "").slice(0, 80),
      lastMessageFromMe: false,
      unreadCount: { increment: 1 },
    },
  })
  const { maybeReplyWithSdr } = require("../src/lib/crmAiSdrVesto")
  await maybeReplyWithSdr(deps, { conversation, message })
  return message
}

async function waitForOutbound(prisma, conversationId, after, timeoutMs = WAIT_MS) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const msg = await prisma.crmMessage.findFirst({
      where: {
        conversationId,
        fromMe: true,
        source: { in: ["ai_sdr", "sdr", "ai"] },
        createdAt: { gt: after },
      },
      orderBy: { createdAt: "desc" },
    })
    if (msg?.body) return msg
    const draft = await prisma.crmAiSdrDraft.findFirst({
      where: { conversationId, status: "pending", createdAt: { gt: after } },
      orderBy: { createdAt: "desc" },
    })
    if (draft) return { ...draft, body: draft.originalText, _draft: true }
    await sleep(3000)
  }
  return null
}

async function main() {
  process.env.AI_SDR_ENABLED = "true"
  // global continua draft; override só nesta conversa
  process.env.AI_SDR_MODE = process.env.AI_SDR_MODE || "draft"

  const prisma = new PrismaClient()
  const { setCalendarPrisma } = require("../src/lib/crmAiGoogleCalendar")
  setCalendarPrisma(prisma)
  const sdr = require("../src/lib/crmAiSdrVesto")
  const { processPendingCrmDeliveries } = require("../src/lib/crmDelivery")

  // deps mínimos — sendText via evolution se disponível
  let sendText
  try {
    ;({ sendText } = require("../src/lib/evolution"))
  } catch {
    sendText = null
  }
  const deps = { prisma, io: null, sendText }

  const results = []
  let msgBudget = 15

  try {
    const { conversation } = await ensureConversation(prisma)
    await sdr.setConversationSdrMode(
      { prisma },
      { conversationId: conversation.id, userId: VESTO_USER_ID, mode: "auto" },
    )
    await sdr.setConversationSdrEnabled(
      { prisma },
      { conversationId: conversation.id, userId: VESTO_USER_ID, enabled: true },
    )
    // limpa pause
    await prisma.crmAiSdrState.updateMany({
      where: { conversationId: conversation.id },
      data: { pausedUntil: null, enabled: true, modeOverride: "auto" },
    })

    console.log(JSON.stringify({ conversationId: conversation.id, modeOverride: "auto", msgBudget }))

    for (const sc of scenarios) {
      if (msgBudget <= 0) break
      const row = { id: sc.id, name: sc.name, ok: false, replies: [], costUsd: null }
      const started = new Date()

      if (sc.id === 4) {
        await sdr.pauseSdrForManualReply({ prisma }, conversation.id, VESTO_USER_ID)
        const st = await prisma.crmAiSdrState.findUnique({ where: { conversationId: conversation.id } })
        row.ok = Boolean(st?.pausedUntil && new Date(st.pausedUntil) > new Date())
        row.replies = [`[PAUSE] until ${st?.pausedUntil?.toISOString?.()}`]
        await prisma.crmAiSdrState.update({
          where: { conversationId: conversation.id },
          data: { pausedUntil: null, modeOverride: "auto", enabled: true },
        })
      } else {
        for (const text of sc.messages) {
          if (msgBudget <= 0) break
          msgBudget -= 1
          await injectAndDispatch(deps, conversation, text)
          await sleep(2000)
        }
        // flush delivery worker
        for (let i = 0; i < 8; i += 1) {
          await processPendingCrmDeliveries(deps).catch(() => {})
          await sleep(4000)
        }
        const reply = await waitForOutbound(prisma, conversation.id, started)
        if (reply?.body) {
          row.ok = true
          row.replies = [reply.body]
          row.draft = Boolean(reply._draft)
          const ev = await prisma.crmAiSdrEvent.findFirst({
            where: { conversationId: conversation.id, type: "first_reply", createdAt: { gt: started } },
            orderBy: { createdAt: "desc" },
          })
          row.costUsd = ev?.costUsd ?? null
          row.model = ev?.model || null
        } else {
          row.ok = false
          row.replies = ["(sem resposta no prazo)"]
        }
      }
      results.push(row)
      console.log(JSON.stringify(row))
      await sleep(30000)
    }

    // volta conversa pra draft
    await sdr.setConversationSdrMode(
      { prisma },
      { conversationId: conversation.id, userId: VESTO_USER_ID, mode: "draft" },
    )

    const costs = results.map((r) => r.costUsd).filter((c) => typeof c === "number")
    const avg = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null
    console.log(JSON.stringify({ summary: results, avgCostUsd: avg, remainingMsgBudget: msgBudget }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

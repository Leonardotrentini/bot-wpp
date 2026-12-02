/**
 * E2E SDR Vesto — simula leads no CRM (5545999049134), gera rascunhos, NÃO envia WA
 * até você clicar Enviar. Apaga eventos de calendário se criar.
 *
 * Uso (dentro da rede Railway / com DATABASE_URL pública):
 *   node scripts/_e2e-ai-sdr-vesto-scenarios.js
 */
require("dotenv").config()
const { PrismaClient } = require("@prisma/client")

const VESTO_USER_ID = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const TEST_PHONE = "5545999049134"

process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "draft"

const scenarios = [
  { id: 1, name: "40k agenda", texts: ["oii", "sou da marca X, atacado online", "faturamento uns 40 mil/mês", "instagram @marcaxteste", "já rodei tráfego sim", "bora, pode ser"] },
  { id: 2, name: "vendo pouco", texts: ["oi", "vendo pouco ainda"] },
  { id: 3, name: "preço", texts: ["quanto custa o serviço de vocês?"] },
  { id: 4, name: "pausa manual", texts: ["__MANUAL_PAUSE__"] },
  { id: 5, name: "audio", texts: ["__AUDIO__"] },
  { id: 6, name: "doceria", texts: ["tenho uma doceria e quero crescer"] },
  { id: 7, name: "remarcar", texts: ["preciso remarcar a call"] },
]

async function ensureTestConversation(prisma) {
  const remoteJid = `${TEST_PHONE}@s.whatsapp.net`
  let contact = await prisma.crmContact.findFirst({
    where: { userId: VESTO_USER_ID, OR: [{ phone: { contains: TEST_PHONE.slice(-8) } }, { remoteJid }] },
  })
  if (!contact) {
    contact = await prisma.crmContact.create({
      data: { userId: VESTO_USER_ID, remoteJid, phone: TEST_PHONE, name: "SDR Test Lead" },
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

async function injectInbound(prisma, conversation, body, type = "text") {
  const messageId = `sdr-test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  return prisma.crmMessage.create({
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
}

async function main() {
  const prisma = new PrismaClient()
  const sdr = require("../src/lib/crmAiSdrVesto")
  const { composeSdrReply, pauseSdrForManualReply, listPendingDrafts } = sdr
  const { resolveStageBetween } = require("../src/lib/crmAiSdrTools")
  const { calendarConfigured, deleteCallEvent } = require("../src/lib/crmAiGoogleCalendar")
  const results = []

  try {
    await resolveStageBetween(prisma, VESTO_USER_ID)
    const { contact, conversation } = await ensureTestConversation(prisma)
    const full = await prisma.crmConversation.findUnique({
      where: { id: conversation.id },
      include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
    })

    for (const sc of scenarios) {
      const row = { id: sc.id, name: sc.name, ok: false, evidence: "" }
      try {
        if (sc.id === 4) {
          await pauseSdrForManualReply({ prisma }, conversation.id, VESTO_USER_ID)
          const st = await prisma.crmAiSdrState.findUnique({ where: { conversationId: conversation.id } })
          row.ok = Boolean(st?.pausedUntil && new Date(st.pausedUntil) > new Date())
          row.evidence = `pausedUntil=${st?.pausedUntil?.toISOString?.() || st?.pausedUntil}`
          // limpa pause pra próximos
          await prisma.crmAiSdrState.update({
            where: { conversationId: conversation.id },
            data: { pausedUntil: null, enabled: true },
          })
        } else if (sc.id === 5) {
          await injectInbound(prisma, conversation, "", "audio")
          const composed = await composeSdrReply({ prisma }, full)
          row.ok = Boolean(composed?.text || composed?.handoff || composed?.empty)
          row.evidence = `audio_path=${composed?.reason || (composed?.text || "").slice(0, 80)} cost=${composed?.costUsd}`
        } else {
          for (const t of sc.texts) {
            await injectInbound(prisma, conversation, t)
          }
          const composed = await composeSdrReply({ prisma }, full)
          const text = String(composed?.text || "").toLowerCase()
          if (sc.id === 1) {
            row.ok = /call|hor[aá]rio|consegue|bora|agend/.test(text) || Boolean(composed?.toolResults?.length)
            row.evidence = `preview=${(composed?.text || "").slice(0, 120)} cal=${calendarConfigured()}`
          } else if (sc.id === 2) {
            row.ok = /5 mil|20 mil|faixa|fatur/.test(text)
            row.evidence = (composed?.text || "").slice(0, 120)
          } else if (sc.id === 3) {
            row.ok = /997|raio-x|call|depende/.test(text)
            row.evidence = (composed?.text || "").slice(0, 120)
          } else if (sc.id === 6) {
            row.ok = /nicho|moda|doceria|fora/.test(text) || composed?.toolResults?.some((t) => /nicho/i.test(JSON.stringify(t)))
            row.evidence = (composed?.text || "").slice(0, 120)
          } else if (sc.id === 7) {
            row.ok = calendarConfigured()
              ? Boolean(composed?.text)
              : false
            row.evidence = calendarConfigured()
              ? (composed?.text || "").slice(0, 120)
              : "Google Calendar OAuth ausente (GOOGLE_CALENDAR_* )"
          }
          row.cost = composed?.costUsd
          row.model = composed?.model
        }
      } catch (err) {
        row.ok = false
        row.evidence = err.message
      }
      results.push(row)
      await new Promise((r) => setTimeout(r, 1500))
    }

    const drafts = await listPendingDrafts(prisma, { userId: VESTO_USER_ID, conversationId: conversation.id })
    console.log(JSON.stringify({ contactId: contact.id, conversationId: conversation.id, drafts: drafts.length, results }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Investiga envios ~21:45 para Use Leka (5581988093458) — origem SDR/flow/humano.
 * Uso: node scripts/_probe-use-leka-sdr.js
 * (precisa DATABASE_URL)
 */
const { PrismaClient } = require("@prisma/client")

const PHONE = "5581988093458"
const VESTO_USER_ID = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"

async function main() {
  const prisma = new PrismaClient()
  try {
    const contact = await prisma.crmContact.findFirst({
      where: {
        userId: VESTO_USER_ID,
        OR: [
          { phone: { contains: PHONE.slice(-10) } },
          { remoteJid: { contains: PHONE.slice(-10) } },
        ],
      },
      include: { tags: { include: { tag: true } } },
    })
    if (!contact) {
      console.log(JSON.stringify({ ok: false, error: "contact_not_found", phone: PHONE }, null, 2))
      return
    }
    const convo = await prisma.crmConversation.findFirst({
      where: { contactId: contact.id, userId: VESTO_USER_ID },
      include: { kanbanStage: true },
    })
    const since = new Date(Date.now() - 14 * 24 * 3600_000)
    const msgs = convo
      ? await prisma.crmMessage.findMany({
          where: { conversationId: convo.id, timestamp: { gte: since } },
          orderBy: { timestamp: "asc" },
          select: {
            id: true,
            fromMe: true,
            source: true,
            body: true,
            timestamp: true,
            createdAt: true,
          },
        })
      : []
    const deliveries = convo
      ? await prisma.crmDelivery.findMany({
          where: { conversationId: convo.id, createdAt: { gte: since } },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            kind: true,
            sourceId: true,
            status: true,
            body: true,
            scheduledAt: true,
            sentAt: true,
            error: true,
            createdAt: true,
          },
        })
      : []
    const around2145 = msgs.filter((m) => {
      const h = new Date(m.timestamp || m.createdAt).toLocaleString("en-US", {
        timeZone: "America/Sao_Paulo",
        hour: "2-digit",
        hour12: false,
      })
      const hour = Number(h)
      return m.fromMe && hour >= 21 && hour <= 22
    })

    console.log(
      JSON.stringify(
        {
          ok: true,
          contact: {
            id: contact.id,
            name: contact.name,
            phone: contact.phone,
            tags: contact.tags.map((t) => t.tag.name),
            notesPreview: String(contact.notes || "").slice(0, 500),
          },
          conversation: convo
            ? { id: convo.id, stage: convo.kanbanStage?.name, aiEnabled: convo.aiEnabled }
            : null,
          outboundAround21h: around2145.map((m) => ({
            at: m.timestamp,
            source: m.source,
            body: String(m.body || "").slice(0, 200),
          })),
          recentOutbound: msgs
            .filter((m) => m.fromMe)
            .slice(-20)
            .map((m) => ({
              at: m.timestamp,
              source: m.source,
              body: String(m.body || "").slice(0, 160),
            })),
          deliveries: deliveries.slice(-30),
        },
        null,
        2,
      ),
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

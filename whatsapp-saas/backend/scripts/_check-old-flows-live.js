/** Somente leitura: confirma webhook ativo e fluxos antigos (BOAS VINDAS) atendendo leads novos. */
const { PrismaClient } = require("@prisma/client")
async function main() {
  const prisma = new PrismaClient()
  const uid = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
  const since = new Date(Date.now() - 20 * 60 * 1000)
  const inbound = await prisma.crmMessage.count({ where: { userId: uid, fromMe: false, createdAt: { gte: since } } })
  const lastIn = await prisma.crmMessage.findFirst({ where: { userId: uid, fromMe: false }, orderBy: { createdAt: "desc" }, select: { createdAt: true } })
  console.log("inbound_ultimos_20min", inbound, "ultimo_inbound", lastIn?.createdAt?.toISOString())
  const convos = await prisma.crmConversation.findMany({
    where: { userId: uid, createdAt: { gte: new Date(Date.now() - 6 * 3600 * 1000) } },
    orderBy: { createdAt: "desc" },
    take: 8,
    include: { contact: { select: { name: true, phone: true } } },
  })
  for (const c of convos) {
    const out = await prisma.crmMessage.findMany({ where: { conversationId: c.id, fromMe: true }, orderBy: { timestamp: "asc" }, take: 2, select: { body: true, source: true, timestamp: true } })
    const phone = String(c.contact?.phone || "")
    console.log(
      JSON.stringify({
        criada: c.createdAt.toISOString(),
        lead: "..." + phone.slice(-4),
        primeiras_saidas: out.map((m) => ({ src: m.source, ts: m.timestamp.toISOString(), txt: String(m.body || "").slice(0, 50) })),
      }),
    )
  }
  const rec = await prisma.crmMessage.findMany({ where: { userId: uid, fromMe: false, NOT: { messageId: { startsWith: 'e2e' } } }, orderBy: { createdAt: 'desc' }, take: 5, select: { createdAt: true, messageId: true, conversationId: true } })
  console.log('ultimos_inbound_reais', JSON.stringify(rec.map((r) => ({ at: r.createdAt.toISOString(), id: String(r.messageId).slice(0, 8) }))))
  await prisma.$disconnect()
}
main().catch((e) => console.log('ERR', e.message)).catch((e) => console.log('ERR', e.message))


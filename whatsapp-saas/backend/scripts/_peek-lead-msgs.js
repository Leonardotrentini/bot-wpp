const { PrismaClient } = require("@prisma/client")
async function main() {
  const prisma = new PrismaClient()
  for (const suf of (process.env.PEEK||"").split(",")) {
    const cs = await prisma.crmConversation.findMany({
      where: { userId: process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl", contact: { phone: { endsWith: suf } } },
      take: 1,
    })
    for (const c of cs) {
      const m = await prisma.crmMessage.findMany({ where: { conversationId: c.id, fromMe: false }, orderBy: { timestamp: "asc" }, take: 30, select: { body: true } })
      console.log("== ..." + suf)
      m.forEach((x) => console.log("LEAD:", JSON.stringify(String(x.body || "").slice(0, 700))))
    }
  }
  await prisma.$disconnect()
}
main()


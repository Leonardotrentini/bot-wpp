const { PrismaClient } = require("@prisma/client")
async function main() {
  const prisma = new PrismaClient()
  const uid = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
  const tags = await prisma.crmTag.findMany({ where: { id: { in: ["cmwq1d6fl0040mo01n9q0wtx2", "cmwq5t0h600k1qr012l843txg", "cmwq5t0ro00k2qr01rlf8h5yp"] } }, select: { id: true, name: true } })
  console.log("TAGS", JSON.stringify(tags))
  const f = await prisma.crmFlow.findFirst({ where: { userId: uid, name: { contains: "BOAS VINDAS" }, deletedAt: null } })
  console.log("BV keys", Object.keys(f).join(","))
  for (const k of Object.keys(f)) if (/action|step|node|graph|definition/i.test(k)) console.log(k, JSON.stringify(f[k]).slice(0, 1800))
  await prisma.$disconnect()
}
main()

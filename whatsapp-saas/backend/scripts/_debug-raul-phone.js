process.env.AI_SDR_RAUL_PHONE = "554599061907"
const { PrismaClient } = require("@prisma/client")
const { RAUL_PHONE, normalizePhone } = require("../src/lib/crmAiSdrConfig")
const { isRaulInbound, handleRaulInbound } = require("../src/lib/crmAiSdrRaul")

async function main() {
  const p = new PrismaClient()
  const c = await p.crmContact.findFirst({
    where: {
      userId: "cmwehh3490rbpmt01rfyypirl",
      OR: [{ phone: { contains: "554599061907" } }, { remoteJid: { contains: "554599061907" } }],
    },
  })
  const convo = c
    ? await p.crmConversation.findFirst({
        where: { contactId: c.id },
        include: { contact: true },
      })
    : null
  console.log(
    JSON.stringify(
      {
        RAUL_PHONE,
        contact: c && { phone: c.phone, remoteJid: c.remoteJid, name: c.name },
        digits: normalizePhone(c?.phone || c?.remoteJid),
        match: isRaulInbound({ fromMe: false }, { contact: c, remoteJid: c?.remoteJid }),
        userId: convo?.userId,
      },
      null,
      2,
    ),
  )
  if (convo) {
    const out = await handleRaulInbound(
      { prisma: p },
      { conversation: convo, message: { fromMe: false, body: "AGENDADO terça 10h30" } },
    )
    console.log("handle", out)
  }
  await p.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

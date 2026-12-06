/**
 * Garante que shouldSkipSdr bloqueia ATENDIMENTO HUMANO e Lania.
 */
const assert = require("assert")
const { shouldSkipSdr } = require("../src/lib/crmAiSdrVesto")

async function main() {
  const baseConvo = {
    id: "c1",
    userId: process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl",
    remoteJid: "5511999999999@s.whatsapp.net",
    contactId: "ct1",
    contact: {
      id: "ct1",
      phone: "5511999999999",
      tags: [{ tag: { name: "ATENDIMENTO HUMANO" } }],
      flowsStoppedAt: null,
    },
    kanbanStage: { name: "Qualificando" },
  }

  const prisma = {
    crmConversation: {
      findUnique: async () => baseConvo,
    },
    crmAiSdrState: {
      findUnique: async () => ({ enabled: true, pausedUntil: null }),
    },
    crmMessage: {
      findMany: async () => [],
    },
  }

  const human = await shouldSkipSdr({ prisma }, baseConvo)
  assert.equal(human.skip, true)
  assert.equal(human.reason, "excluded_tag")

  const lania = await shouldSkipSdr(
    { prisma },
    {
      ...baseConvo,
      remoteJid: "5585987530915@s.whatsapp.net",
      contact: { ...baseConvo.contact, phone: "5585987530915", tags: [] },
    },
  )
  assert.equal(lania.skip, true)
  assert.equal(lania.reason, "blocked_phone")

  const ok = await shouldSkipSdr(
    { prisma },
    {
      ...baseConvo,
      contact: { ...baseConvo.contact, tags: [{ tag: { name: "RESPONDEU" } }] },
    },
  )
  assert.equal(ok.skip, false)

  console.log("PASS shouldSkip human + Lania + ok")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

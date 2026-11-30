/**
 * Backfill adId/sourceId/sourceApp a partir do raw da 1ª msg CTWA (VESTO).
 * Só preenche meta quando ainda falta adId.
 */
const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
const { PrismaClient } = require("@prisma/client")
const {
  extractCtwaReferralFromRecord,
  storeContactCtwaClid,
} = require("../src/lib/metaMessaging")

const p = new PrismaClient()
const VESTO = "cmwehh3490rbpmt01rfyypirl"
const LIMIT = Number(process.env.BACKFILL_LIMIT || 200)

async function main() {
  const contacts = await p.crmContact.findMany({
    where: {
      userId: VESTO,
      archived: false,
      customFields: { path: ["meta", "ctwaClid"], not: null },
    },
    select: { id: true, phone: true, customFields: true },
    orderBy: { updatedAt: "desc" },
    take: LIMIT,
  })

  let updated = 0
  let skipped = 0
  let noRaw = 0
  const adIdCounts = {}

  for (const c of contacts) {
    const meta = c.customFields?.meta || {}
    if (meta.adId || meta.sourceId) {
      skipped += 1
      continue
    }
    const conv = await p.crmConversation.findFirst({
      where: { contactId: c.id },
      select: { id: true },
    })
    if (!conv) {
      noRaw += 1
      continue
    }
    const msg = await p.crmMessage.findFirst({
      where: { conversationId: conv.id, fromMe: false },
      orderBy: { timestamp: "asc" },
      select: { raw: true },
    })
    if (!msg?.raw) {
      noRaw += 1
      continue
    }
    const referral = extractCtwaReferralFromRecord(msg.raw)
    if (!referral?.ctwaClid) {
      noRaw += 1
      continue
    }
    await storeContactCtwaClid(p, c, referral)
    updated += 1
    if (referral.adId) adIdCounts[referral.adId] = (adIdCounts[referral.adId] || 0) + 1
  }

  console.log(JSON.stringify({ scanned: contacts.length, updated, skipped, noRaw, adIdCounts }, null, 2))
  await p.$disconnect()
}
main().catch(async (e) => {
  console.error(e)
  await p.$disconnect()
  process.exit(1)
})

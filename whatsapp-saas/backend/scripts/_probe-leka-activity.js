const { PrismaClient } = require("@prisma/client")
const CONTACT_ID = "cmx85n7x90a9srt02ef31h8is"

async function main() {
  const p = new PrismaClient()
  try {
    const acts = await p.crmContactActivity.findMany({
      where: { contactId: CONTACT_ID },
      orderBy: { createdAt: "asc" },
      take: 80,
    })
    const drafts = await p.crmAiSdrDraft.findMany({
      where: { contactId: CONTACT_ID },
      orderBy: { createdAt: "asc" },
    }).catch(() => [])
    console.log(
      JSON.stringify(
        {
          activities: acts.map((a) => ({ t: a.createdAt, type: a.type, payload: a.payload })),
          drafts: drafts.map((d) => ({
            t: d.createdAt,
            status: d.status,
            reviewedAt: d.reviewedAt,
            text: String(d.editedText || d.originalText || "").slice(0, 120),
          })),
        },
        null,
        2,
      ),
    )
  } finally {
    await p.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

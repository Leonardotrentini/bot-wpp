require("dotenv").config({ override: false })
const { PrismaClient } = require("@prisma/client")

async function main() {
  const p = new PrismaClient()
  try {
    const draftCols = await p.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns WHERE table_name='CrmAiSdrDraft' ORDER BY 1`,
    )
    const stateCols = await p.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns WHERE table_name='CrmAiSdrState' ORDER BY 1`,
    )
    const msgs = await p.crmMessage.findMany({
      where: {
        conversationId: "cmwehzvl80rermt017ewlpm9z",
        fromMe: true,
        timestamp: { gte: new Date(Date.now() - 20 * 60 * 1000) },
      },
      orderBy: { timestamp: "asc" },
      select: { body: true, status: true, source: true, timestamp: true },
    })
    const draft = await p.crmAiSdrDraft.findFirst({
      where: { id: "cmx87vazu0002ulfkhqikfl68" },
    })
    console.log(
      JSON.stringify(
        {
          hasBlockReason: draftCols.some((c) => c.column_name === "blockReason"),
          hasAutoContinue: stateCols.some((c) => c.column_name === "autoContinueUntil"),
          draftCols: draftCols.map((c) => c.column_name),
          stateCols: stateCols.map((c) => c.column_name),
          recentOutbound: msgs.map((m) => ({
            status: m.status,
            source: m.source,
            at: m.timestamp,
            body: String(m.body || "").slice(0, 80),
          })),
          draftStatus: draft
            ? { id: draft.id, status: draft.status, blockReason: draft.blockReason || null }
            : null,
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

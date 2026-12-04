/**
 * Reclaim imediato de WebhookInbox status=processing órfãos (crash/timeout).
 * node scripts/_ops-reclaim-stale-processing-now.js [olderThanMs=90000]
 */
const { execSync } = require("child_process")
const { PrismaClient } = require("@prisma/client")

async function main() {
  const olderThanMs = Math.max(30_000, Number(process.argv[2] || 90_000))
  const pg = JSON.parse(
    execSync("railway variables -s Postgres -e production --json", { encoding: "utf8" }),
  )
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
  const p = new PrismaClient()
  const cutoff = new Date(Date.now() - olderThanMs)

  const before = await p.$queryRawUnsafe(`
    SELECT COUNT(*)::int AS c FROM "WebhookInbox" WHERE status = 'processing'
  `)

  const result = await p.webhookInbox.updateMany({
    where: {
      status: "processing",
      updatedAt: { lt: cutoff },
    },
    data: {
      status: "pending",
      nextAttemptAt: new Date(),
      lastError: "ops_reclaim_stale_processing",
    },
  })

  const after = await p.$queryRawUnsafe(`
    SELECT COUNT(*)::int AS c FROM "WebhookInbox" WHERE status = 'processing'
  `)

  console.log(
    JSON.stringify(
      {
        olderThanMs,
        processingBefore: before[0]?.c,
        reclaimed: result.count,
        processingAfter: after[0]?.c,
      },
      null,
      2,
    ),
  )
  await p.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

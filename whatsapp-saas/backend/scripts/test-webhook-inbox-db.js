/**
 * Smoke DB: WebhookInbox + cooldown cols + enqueue/claim ciclo leve (sem processar webhook real).
 * node scripts/test-webhook-inbox-db.js
 */
const { execSync } = require("child_process")
const assert = require("assert")

function loadVars(service) {
  return JSON.parse(execSync(`railway variables --service ${service} --json`, { encoding: "utf8" }))
}

const pg = loadVars("Postgres")
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL || pg.DATABASE_URL

const { PrismaClient } = require("@prisma/client")

async function main() {
  const prisma = new PrismaClient()

  const cols = await prisma.$queryRaw`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'WhatsAppConnection'
      AND column_name IN ('lastSoftRestartAt','lastBackfillAt','lastChatActivityBackfillAt')
    ORDER BY 1
  `
  assert.strictEqual(cols.length, 3, "cooldown columns missing")
  console.log("✓ cooldown columns")

  const table = await prisma.$queryRaw`SELECT to_regclass('public."WebhookInbox"')::text AS t`
  assert.ok(table[0].t, "WebhookInbox missing")
  console.log("✓ WebhookInbox table")

  const row = await prisma.webhookInbox.create({
    data: {
      instanceName: "test-inbox-smoke",
      event: "SMOKE_TEST",
      jobKind: "full",
      priority: "high",
      messageKey: `smoke|${Date.now()}`,
      payload: { smoke: true, at: new Date().toISOString() },
      status: "pending",
      nextAttemptAt: new Date(),
    },
  })
  assert.ok(row.id)
  console.log("✓ enqueue create", row.id)

  await prisma.webhookInbox.update({
    where: { id: row.id },
    data: { status: "done", processedAt: new Date() },
  })
  const done = await prisma.webhookInbox.findUnique({ where: { id: row.id } })
  assert.strictEqual(done.status, "done")
  console.log("✓ mark done")

  await prisma.webhookInbox.delete({ where: { id: row.id } })
  console.log("✓ cleanup")

  await prisma.$disconnect()
  console.log("All webhook inbox DB smoke tests OK")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Validação 48h pós-deploy modo zombie P0.
 * Por conta: chat_activity, backfills, msgs recuperadas, fila inbox, retries/falhas.
 *
 * Uso: node scripts/_report-zombie-validation-48h.js
 *      node scripts/_report-zombie-validation-48h.js --hours=48
 */
const { execSync } = require("child_process")

function loadVars(service) {
  try {
    return JSON.parse(execSync(`railway variables --service ${service} --json`, { encoding: "utf8" }))
  } catch {
    return {}
  }
}

const args = process.argv.slice(2)
const hoursArg = args.find((a) => a.startsWith("--hours="))
const HOURS = Math.max(1, Number(hoursArg?.split("=")[1] || 48))

const pg = loadVars("Postgres")
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL || pg.DATABASE_URL

const { PrismaClient } = require("@prisma/client")

async function main() {
  const prisma = new PrismaClient()
  const since = new Date(Date.now() - HOURS * 60 * 60 * 1000)

  const events = await prisma.whatsAppZombieEvent.findMany({
    where: { createdAt: { gte: since } },
    select: {
      instanceName: true,
      userId: true,
      host: true,
      eventType: true,
      proofReason: true,
      outcome: true,
      messagesRecovered: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 20000,
  })

  const userIds = [...new Set(events.map((e) => e.userId).filter(Boolean))]
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true },
      })
    : []
  const userMap = Object.fromEntries(users.map((u) => [u.id, u]))

  const byInstance = Object.create(null)
  for (const ev of events) {
    const key = ev.instanceName
    if (!byInstance[key]) {
      byInstance[key] = {
        instanceName: key,
        userId: ev.userId,
        name: userMap[ev.userId]?.name || null,
        email: userMap[ev.userId]?.email || null,
        host: ev.host,
        chat_activity: 0,
        mutual_freeze_zombie: 0,
        backfill: 0,
        webhook_loss_confirmed: 0,
        banner_qr: 0,
        banner_qr_blocked: 0,
        soft_restart: 0,
        messagesRecovered: 0,
        byOutcome: {},
      }
    }
    const row = byInstance[key]
    const t = ev.eventType
    if (t === "chat_activity" || ev.proofReason === "chat_activity") row.chat_activity += 1
    if (t === "mutual_freeze_zombie" || ev.proofReason === "mutual_freeze_zombie") row.mutual_freeze_zombie += 1
    if (t === "backfill") row.backfill += 1
    if (t === "webhook_loss_confirmed") row.webhook_loss_confirmed += 1
    if (t === "banner_qr" || ev.outcome === "banner_qr") row.banner_qr += 1
    if (t === "banner_qr_blocked") row.banner_qr_blocked += 1
    if (t === "soft_restart") row.soft_restart += 1
    row.messagesRecovered += Number(ev.messagesRecovered) || 0
    if (ev.outcome) row.byOutcome[ev.outcome] = (row.byOutcome[ev.outcome] || 0) + 1
  }

  let inbox = { available: false }
  try {
    const depths = await prisma.$queryRawUnsafe(`
      SELECT status, COUNT(*)::int AS n,
             COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE("processedAt", NOW()) - "receivedAt"))) FILTER (WHERE status = 'done'), 0)::float AS avg_wait_s
      FROM "WebhookInbox"
      GROUP BY status
    `)
    const retries = await prisma.$queryRaw`
      SELECT "instanceName", COUNT(*)::int AS retries
      FROM "WebhookInbox"
      WHERE attempts > 1 AND "receivedAt" >= ${since}
      GROUP BY "instanceName"
      ORDER BY retries DESC
      LIMIT 30
    `
    const fails = await prisma.$queryRaw`
      SELECT "instanceName", status, COUNT(*)::int AS n
      FROM "WebhookInbox"
      WHERE status IN ('failed','dead') AND "receivedAt" >= ${since}
      GROUP BY "instanceName", status
      ORDER BY n DESC
      LIMIT 30
    `
    const maxPending = await prisma.$queryRawUnsafe(`
      SELECT COUNT(*)::int AS pending FROM "WebhookInbox" WHERE status IN ('pending','processing')
    `)
    inbox = {
      available: true,
      byStatus: depths,
      retriesByInstance: retries,
      failsByInstance: fails,
      currentPending: maxPending?.[0]?.pending ?? 0,
    }
  } catch (err) {
    inbox = { available: false, error: err?.message || String(err) }
  }

  const instances = Object.values(byInstance).sort((a, b) => b.messagesRecovered - a.messagesRecovered || b.backfill - a.backfill)

  const report = {
    generatedAt: new Date().toISOString(),
    windowHours: HOURS,
    since: since.toISOString(),
    totals: {
      events: events.length,
      instances: instances.length,
      messagesRecovered: instances.reduce((s, i) => s + i.messagesRecovered, 0),
      chat_activity: instances.reduce((s, i) => s + i.chat_activity, 0),
      backfill: instances.reduce((s, i) => s + i.backfill, 0),
      webhook_loss_confirmed: instances.reduce((s, i) => s + i.webhook_loss_confirmed, 0),
      banner_qr: instances.reduce((s, i) => s + i.banner_qr, 0),
      banner_qr_blocked: instances.reduce((s, i) => s + i.banner_qr_blocked, 0),
    },
    inbox,
    instances,
  }

  console.log(JSON.stringify(report, null, 2))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

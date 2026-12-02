/**
 * Fase 1: scan global de contas paradas / zombie candidates.
 * Sem envio. Compara lastWebhookAt vs atividade CRM.
 */
process.stdout.write("boot\n")
const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
for (const k of Object.keys(be)) if (be[k] != null) process.env[k] = String(be[k])
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL

const { PrismaClient } = require("@prisma/client")
const prisma = new PrismaClient()

const NOW = Date.now()
const TWO_H = 2 * 60 * 60 * 1000
const PRIORITY = new Set([
  "cmwehh3490rbpmt01rfyypirl", // Vesto/Leonardo
  "cmwjs3f8n093cq501g7udou33", // Juliana
  "cmrf8a10o00wlk20pt159ouxo", // Luis Baseset
  "cmrifc6e70016lg0pv3ov5xyx", // Alessandra
  "cmu3iq3ju1t8ro501k7z6c4ly", // Sabrina
  "cmu3iqscs1t90o501ti7n367w", // Andressa
])

async function main() {
  const conns = await prisma.whatsAppConnection.findMany({
    where: { connected: true },
    select: {
      userId: true,
      instanceName: true,
      evolutionHost: true,
      status: true,
      syncHealth: true,
      phone: true,
      lastWebhookAt: true,
      lastInboundAt: true,
      lastFromMeAt: true,
      lastSoftRestartAt: true,
      lastBackfillAt: true,
      user: { select: { name: true, email: true } },
    },
  })

  const rows = []
  for (const c of conns) {
    const lastMsg = await prisma.crmMessage.findFirst({
      where: { conversation: { userId: c.userId } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true, timestamp: true, fromMe: true, source: true },
    })
    const msgs7d = await prisma.crmMessage.count({
      where: {
        conversation: { userId: c.userId },
        createdAt: { gte: new Date(NOW - 7 * 24 * 3600e3) },
      },
    })
    const webhookAgeMs = c.lastWebhookAt ? NOW - new Date(c.lastWebhookAt).getTime() : null
    const msgAgeMs = lastMsg?.createdAt ? NOW - new Date(lastMsg.createdAt).getTime() : null
    const staleWebhook = webhookAgeMs == null || webhookAgeMs > TWO_H
    const hasTraffic = msgs7d >= 20
    rows.push({
      userId: c.userId,
      name: c.user?.name || c.user?.email,
      email: c.user?.email,
      instance: c.instanceName,
      host: c.evolutionHost || "primary",
      phone: c.phone,
      status: c.status,
      syncHealth: c.syncHealth,
      lastWebhookAt: c.lastWebhookAt,
      lastInboundAt: c.lastInboundAt,
      lastFromMeAt: c.lastFromMeAt,
      lastMsgCreatedAt: lastMsg?.createdAt || null,
      msgs7d,
      webhookAgeMin: webhookAgeMs == null ? null : Math.round(webhookAgeMs / 60000),
      msgAgeMin: msgAgeMs == null ? null : Math.round(msgAgeMs / 60000),
      staleWebhook,
      hasTraffic,
      priorityNamed: PRIORITY.has(c.userId),
      evo1: (c.evolutionHost || "primary") === "primary",
      candidate: Boolean(c.connected && staleWebhook && (hasTraffic || PRIORITY.has(c.userId))),
    })
  }

  const candidates = rows.filter((r) => r.candidate).sort((a, b) => (b.webhookAgeMin || 0) - (a.webhookAgeMin || 0))
  const evo1Stuck = candidates.filter((r) => r.evo1)
  const evo2Stuck = candidates.filter((r) => !r.evo1)

  // inbox: UPDATE vs UPSERT last 2h per instance
  const since = new Date(NOW - TWO_H)
  let inboxMix = []
  try {
    inboxMix = await prisma.$queryRaw`
      SELECT "instanceName",
             COUNT(*) FILTER (WHERE event = 'MESSAGES_UPSERT')::int AS upserts,
             COUNT(*) FILTER (WHERE event = 'MESSAGES_UPDATE')::int AS updates,
             MAX("receivedAt") AS last_at
      FROM "WebhookInbox"
      WHERE "receivedAt" >= ${since}
      GROUP BY 1
      ORDER BY last_at DESC NULLS LAST`
  } catch (err) {
    inboxMix = [{ error: err.message }]
  }

  console.log(
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        connected: rows.length,
        candidates: candidates.length,
        evo1Stuck: evo1Stuck.length,
        evo2Stuck: evo2Stuck.length,
        candidatesList: candidates,
        inboxMix2h: inboxMix,
      },
      null,
      2,
    ),
  )
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

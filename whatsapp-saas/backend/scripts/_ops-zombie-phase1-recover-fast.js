/** Fase1 recover rápido: restart+reassert+bridge; backfill máx 8 chats / 20s timeout cada. */
process.stdout.write("boot\n")
const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
for (const k of Object.keys(be)) if (be[k] != null) process.env[k] = String(be[k])
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL

const { PrismaClient } = require("@prisma/client")
const {
  bindInstanceHost,
  restartInstance,
  reassertInstanceWebhook,
  fetchChatMessages,
  getConnectionState,
} = require("../src/lib/evolution")
const { syncSingleChat } = require("../src/lib/crmSync")
const { recordZombieEvent } = require("../src/lib/zombieEvents")

const NAMED_IDS = [
  "cmwehh3490rbpmt01rfyypirl",
  "cmwjs3f8n093cq501g7udou33",
  "cmrf8a10o00wlk20pt159ouxo",
  "cmrifc6e70016lg0pv3ov5xyx",
  "cmu3iq3ju1t8ro501k7z6c4ly",
  "cmu3iqscs1t90o501ti7n367w",
]

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout:${label}`)), ms)),
  ])
}

async function main() {
  const prisma = new PrismaClient()
  const since2h = new Date(Date.now() - 2 * 3600e3)
  const inbox = await prisma.$queryRaw`
    SELECT "instanceName",
           COUNT(*) FILTER (WHERE event = 'MESSAGES_UPSERT')::int AS upserts,
           COUNT(*) FILTER (WHERE event = 'MESSAGES_UPDATE')::int AS updates
    FROM "WebhookInbox" WHERE "receivedAt" >= ${since2h} GROUP BY 1`
  const silence = new Set((inbox || []).filter((r) => r.updates > 0 && r.upserts === 0).map((r) => r.instanceName))

  const conns = await prisma.whatsAppConnection.findMany({
    where: { OR: [{ userId: { in: NAMED_IDS } }, { instanceName: { in: [...silence] } }] },
    include: { user: { select: { name: true, email: true } } },
  })

  const needsQr = []
  const results = []

  for (const conn of conns) {
    const label = conn.user?.name || conn.user?.email || conn.instanceName
    const evo1 = (conn.evolutionHost || "primary") === "primary"
    const ageMin = conn.lastWebhookAt
      ? Math.round((Date.now() - new Date(conn.lastWebhookAt).getTime()) / 60000)
      : 9999
    const zombie = silence.has(conn.instanceName) || ageMin >= 90
    process.stdout.write(`\n=== ${label} zombie=${zombie} evo1=${evo1} age=${ageMin}m connected=${conn.connected}\n`)
    if (!zombie) {
      results.push({ label, action: "ok" })
      continue
    }
    if (evo1) {
      needsQr.push({
        name: label,
        phone: conn.phone,
        instance: conn.instanceName,
        host: "Evo1",
        reason: "evo1_priority_qr",
        hours: Math.round(ageMin / 60),
      })
      results.push({ label, action: "evo1_needs_qr_list" })
      continue
    }
    if (!conn.connected) {
      needsQr.push({
        name: label,
        phone: conn.phone,
        instance: conn.instanceName,
        host: "Evo2",
        reason: "disconnected",
      })
      results.push({ label, action: "disconnected" })
      continue
    }

    bindInstanceHost(conn.instanceName, conn.evolutionHost || "secondary")
    let restartOk = false
    try {
      await withTimeout(
        restartInstance(conn.instanceName, {
          source: "ops.phase1-fast",
          reason: "upsert_silence",
          host: conn.evolutionHost || "secondary",
          manual: true,
        }),
        45000,
        "restart",
      )
      restartOk = true
      process.stdout.write("restart ok\n")
    } catch (e) {
      process.stdout.write(`restart fail ${e.message}\n`)
    }
    await new Promise((r) => setTimeout(r, 4000))
    const hook = await reassertInstanceWebhook(conn.instanceName)
    await prisma.whatsAppConnection.update({
      where: { userId: conn.userId },
      data: {
        lastSoftRestartAt: new Date(),
        bridgeMode: true,
        bridgeModeAt: new Date(),
        syncHealth: "RECOVERING",
        lastBackfillAt: new Date(),
      },
    })

    let imported = 0
    const convos = await prisma.crmConversation.findMany({
      where: {
        userId: conn.userId,
        lastMessageAt: { gte: new Date(Date.now() - 12 * 3600e3) },
      },
      orderBy: { lastMessageAt: "desc" },
      take: 8,
      select: {
        remoteJid: true,
        contact: { select: { remoteJid: true, lidJid: true, phone: true } },
      },
    })
    const deps = {
      prisma,
      io: null,
      sendText: async () => {
        throw new Error("BLOCKED")
      },
      fetchChatMessages,
    }
    for (const c of convos) {
      const remoteJid = c.contact?.lidJid || c.contact?.remoteJid || c.remoteJid
      if (!remoteJid || String(remoteJid).endsWith("@g.us")) continue
      try {
        const r = await withTimeout(
          syncSingleChat(deps, {
            userId: conn.userId,
            instanceName: conn.instanceName,
            remoteJid,
            cutoffMs: Date.now() - 12 * 3600e3,
            alternateJids: [c.contact?.remoteJid, c.contact?.lidJid, c.remoteJid].filter(Boolean),
          }),
          25000,
          remoteJid,
        )
        imported += Number(r?.imported) || 0
        process.stdout.write(`  +${r?.imported || 0} ${remoteJid}\n`)
      } catch (e) {
        process.stdout.write(`  skip ${remoteJid}: ${e.message}\n`)
      }
    }

    await recordZombieEvent(prisma, {
      instanceName: conn.instanceName,
      userId: conn.userId,
      host: conn.evolutionHost || "secondary",
      eventType: imported > 0 ? "webhook_loss_confirmed" : "soft_restart",
      proofReason: "upsert_silence",
      outcome: imported > 0 ? "recovered" : "bridge_armed",
      messagesRecovered: imported,
      meta: { restartOk, hookOk: Boolean(hook?.ok) },
    }).catch(() => {})

    results.push({ label, action: "recover_bridge", restartOk, hookOk: Boolean(hook?.ok), imported })
  }

  // Estado Vesto atual
  const vesto = await prisma.whatsAppConnection.findUnique({
    where: { userId: "cmwehh3490rbpmt01rfyypirl" },
    select: { lastWebhookAt: true, lastMessageUpdateAt: true, bridgeMode: true, needsReconnectQr: true, status: true, connected: true },
  })

  console.log(JSON.stringify({ needsQr, results, vesto }, null, 2))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

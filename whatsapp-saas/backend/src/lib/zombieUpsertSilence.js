/**
 * Detecção/cura de zombie por silêncio de MESSAGES_UPSERT.
 * - upsert_silence: UPDATE chega e UPSERT não (>30 min) em conta com tráfego esperado
 * - store×CRM gap > 10 min
 * Ação: alerta → soft-restart + reassert + backfill → se 15 min sem UPSERT → ponte + needsReconnectQr
 */

const { bindInstanceHost, restartInstance, reassertInstanceWebhook, fetchChatMessages, findChats } =
  require("./evolution")
const { recordZombieEvent, mapHostLabel } = require("./zombieEvents")
const { notifyWebhookLossConfirmed } = require("./webhookLossAlert")
const { isInternalNotifyPhone, normalizeNotifyDigits } = require("./internalNotify")

const TICK_MS = Number(process.env.ZOMBIE_UPSERT_TICK_MS || 10 * 60 * 1000)
const UPSERT_SILENCE_MS = Number(process.env.ZOMBIE_UPSERT_SILENCE_MS || 30 * 60 * 1000)
const STORE_GAP_MS = Number(process.env.ZOMBIE_STORE_GAP_MS || 10 * 60 * 1000)
const CURE_WAIT_MS = Number(process.env.ZOMBIE_CURE_WAIT_MS || 15 * 60 * 1000)
const BRIDGE_INTERVAL_MS = Number(process.env.ZOMBIE_BRIDGE_INTERVAL_MS || 15 * 60 * 1000)
const ALERT_COOLDOWN_MS = Number(process.env.ZOMBIE_ALERT_COOLDOWN_MS || 30 * 60 * 1000)
const LEO = normalizeNotifyDigits(process.env.WEBHOOK_LOSS_ALERT_TO || "5545999049134")
const MIN_MSGS_7D = Number(process.env.ZOMBIE_MIN_MSGS_7D || 30)
const TEST_IGNORE_UPSERT =
  String(process.env.ZOMBIE_TEST_IGNORE_UPSERT_INSTANCE || "").trim() || null

let busy = false

function blockedSendText() {
  return async () => {
    throw new Error("BLOCKED: zombie recovery must not send to leads")
  }
}

async function accountHasTraffic(prisma, userId) {
  const n = await prisma.crmMessage.count({
    where: {
      conversation: { userId },
      createdAt: { gte: new Date(Date.now() - 7 * 24 * 3600e3) },
    },
  })
  return n >= MIN_MSGS_7D
}

async function sendZombieAlert(deps, { userId, instanceName, host, text }) {
  if (!isInternalNotifyPhone(LEO)) return { skipped: true, reason: "phone" }
  const prisma = deps.prisma
  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } }).catch(() => null)
  const last = conn?.lastZombieAlertAt ? new Date(conn.lastZombieAlertAt).getTime() : 0
  if (last && Date.now() - last < ALERT_COOLDOWN_MS) return { skipped: true, reason: "cooldown" }

  await prisma.whatsAppConnection
    .update({ where: { userId }, data: { lastZombieAlertAt: new Date() } })
    .catch(() => {})

  const sendText = deps.sendText
  if (typeof sendText !== "function") return { ok: false, error: "no_sendText" }
  const from = instanceName || conn?.instanceName
  try {
    await sendText(from, LEO, text)
    return { ok: true }
  } catch (err) {
    const fallback = process.env.WEBHOOK_LOSS_ALERT_INSTANCE || "vesto-cmwehh3490rbpmt01rfyypirl"
    try {
      if (fallback !== from) await sendText(fallback, LEO, text)
      return { ok: true, via: fallback }
    } catch (e2) {
      return { ok: false, error: e2.message || err.message }
    }
  }
}

async function markUpdateWebhook(prisma, instanceName) {
  if (!instanceName || !prisma?.whatsAppConnection) return
  await prisma.whatsAppConnection
    .updateMany({
      where: { instanceName },
      data: { lastMessageUpdateAt: new Date() },
    })
    .catch(() => {})
}

async function backfillSafe(deps, { userId, instanceName, sinceMs }) {
  const { syncSingleChat } = require("./crmSync")
  const prisma = deps.prisma
  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (!conn) return { imported: 0 }
  bindInstanceHost(instanceName, conn.evolutionHost || "primary")
  const cutoff = Date.now() - (sinceMs || 6 * 3600e3)
  const convos = await prisma.crmConversation.findMany({
    where: { userId, lastMessageAt: { gte: new Date(cutoff - 24 * 3600e3) } },
    orderBy: { lastMessageAt: "desc" },
    take: 25,
    select: {
      remoteJid: true,
      contact: { select: { remoteJid: true, lidJid: true, phone: true } },
    },
  })
  let imported = 0
  const syncDeps = {
    prisma,
    io: deps.io || null,
    sendText: blockedSendText(),
    fetchChatMessages,
    findChats,
  }
  for (const c of convos) {
    const remoteJid = c.contact?.lidJid || c.contact?.remoteJid || c.remoteJid
    if (!remoteJid || String(remoteJid).endsWith("@g.us")) continue
    const alts = [c.contact?.remoteJid, c.contact?.lidJid, c.remoteJid]
    if (c.contact?.phone) alts.push(`${String(c.contact.phone).replace(/\D/g, "")}@s.whatsapp.net`)
    try {
      const r = await syncSingleChat(syncDeps, {
        userId,
        instanceName,
        remoteJid,
        cutoffMs: cutoff,
        alternateJids: [...new Set(alts.filter(Boolean))],
      })
      imported += Number(r?.imported) || 0
    } catch {
      /* ignore per chat */
    }
  }
  await prisma.whatsAppConnection
    .update({ where: { userId }, data: { lastBackfillAt: new Date() } })
    .catch(() => {})
  if (imported > 0) {
    await notifyWebhookLossConfirmed(
      { ...deps, sendText: deps.sendText },
      {
        userId,
        instanceName,
        host: conn.evolutionHost || "primary",
        messagesRecovered: imported,
        meta: { source: "zombieUpsertSilence" },
      },
    ).catch(() => {})
  }
  return { imported, chats: convos.length }
}

async function proveUpsertSilence(prisma, row) {
  const now = Date.now()
  if (TEST_IGNORE_UPSERT && row.instanceName === TEST_IGNORE_UPSERT) {
    return { zombie: true, reason: "upsert_silence_test_flag" }
  }
  const updateAt = row.lastMessageUpdateAt ? new Date(row.lastMessageUpdateAt).getTime() : 0
  const upsertAt = row.lastWebhookAt ? new Date(row.lastWebhookAt).getTime() : 0
  if (updateAt && now - updateAt < 60 * 60 * 1000 && (!upsertAt || now - upsertAt >= UPSERT_SILENCE_MS)) {
    if (updateAt > upsertAt) {
      return { zombie: true, reason: "upsert_silence", gapMs: now - upsertAt }
    }
  }
  // Fallback: WebhookInbox últimos 40 min
  if (prisma.webhookInbox) {
    const since = new Date(now - Math.max(UPSERT_SILENCE_MS, 40 * 60 * 1000))
    const rows = await prisma.$queryRaw`
      SELECT
        COUNT(*) FILTER (WHERE event = 'MESSAGES_UPSERT')::int AS upserts,
        COUNT(*) FILTER (WHERE event = 'MESSAGES_UPDATE')::int AS updates
      FROM "WebhookInbox"
      WHERE "instanceName" = ${row.instanceName}
        AND "receivedAt" >= ${since}
    `.catch(() => null)
    const u = rows?.[0]
    if (u && Number(u.updates) >= 3 && Number(u.upserts) === 0) {
      return { zombie: true, reason: "upsert_silence_inbox", updates: u.updates }
    }
  }
  return { zombie: false }
}

async function recoverOne(deps, row, proof) {
  const { prisma, emitWhatsAppToUser, formatConnectionPayload } = deps
  const user = await prisma.user
    .findUnique({ where: { id: row.userId }, select: { name: true, email: true } })
    .catch(() => null)
  const label = user?.name || user?.email || row.instanceName
  const hostLabel = mapHostLabel(row.evolutionHost || "primary")

  await sendZombieAlert(deps, {
    userId: row.userId,
    instanceName: row.instanceName,
    host: row.evolutionHost,
    text: `⚠️ zombie: conta ${label} (${hostLabel}) — recuperando`,
  })

  bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
  let restartOk = false
  try {
    await restartInstance(row.instanceName, {
      source: "zombie.upsert_silence",
      reason: proof.reason,
      host: row.evolutionHost || "primary",
    })
    restartOk = true
  } catch (err) {
    console.warn(`[zombie-upsert] restart fail ${row.instanceName}:`, err?.message || err)
  }
  await new Promise((r) => setTimeout(r, 4000))
  await reassertInstanceWebhook(row.instanceName)
  await prisma.whatsAppConnection
    .update({
      where: { userId: row.userId },
      data: {
        lastSoftRestartAt: new Date(),
        syncHealth: "RECOVERING",
        staleDetectedAt: new Date(),
      },
    })
    .catch(() => {})

  const sinceMs = Math.max(
    UPSERT_SILENCE_MS,
    row.lastWebhookAt ? Date.now() - new Date(row.lastWebhookAt).getTime() : 6 * 3600e3,
  )
  const bf = await backfillSafe(deps, {
    userId: row.userId,
    instanceName: row.instanceName,
    sinceMs: sinceMs + 3600e3,
  })

  await recordZombieEvent(prisma, {
    instanceName: row.instanceName,
    userId: row.userId,
    host: row.evolutionHost || "primary",
    eventType: "soft_restart",
    proofReason: proof.reason,
    outcome: bf.imported > 0 ? "recovered" : "observe",
    messagesRecovered: bf.imported,
    meta: { restartOk, cureWaitMs: CURE_WAIT_MS },
  }).catch(() => {})

  // Agenda verificação de cura em 15 min
  setTimeout(() => {
    void verifyCure(deps, row.userId, row.instanceName, label, hostLabel).catch((err) =>
      console.warn("[zombie-upsert] verifyCure:", err?.message || err),
    )
  }, CURE_WAIT_MS).unref?.()

  if (emitWhatsAppToUser && formatConnectionPayload) {
    const conn = await prisma.whatsAppConnection.findUnique({ where: { userId: row.userId } })
    if (conn) emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(conn))
  }

  return { restartOk, imported: bf.imported }
}

async function verifyCure(deps, userId, instanceName, label, hostLabel) {
  const prisma = deps.prisma
  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (!conn) return
  const upsertAt = conn.lastWebhookAt ? new Date(conn.lastWebhookAt).getTime() : 0
  const cured = upsertAt && Date.now() - upsertAt < CURE_WAIT_MS + 5 * 60 * 1000
  if (cured) {
    await prisma.whatsAppConnection
      .update({
        where: { userId },
        data: {
          bridgeMode: false,
          bridgeModeAt: null,
          needsReconnectQr: false,
          needsReconnectQrAt: null,
          syncHealth: "HEALTHY",
          staleDetectedAt: null,
          staleRecoveryCount: 0,
        },
      })
      .catch(() => {})
    await recordZombieEvent(prisma, {
      instanceName,
      userId,
      host: conn.evolutionHost || "primary",
      eventType: "upsert_silence",
      proofReason: "cured",
      outcome: "cured",
    }).catch(() => {})
    return { cured: true }
  }

  await prisma.whatsAppConnection
    .update({
      where: { userId },
      data: {
        bridgeMode: true,
        bridgeModeAt: conn.bridgeModeAt || new Date(),
        needsReconnectQr: true,
        needsReconnectQrAt: new Date(),
        syncHealth: "STALE",
      },
    })
    .catch(() => {})

  await sendZombieAlert(deps, {
    userId,
    instanceName,
    host: conn.evolutionHost,
    text: `⚠️ conta ${label} (${hostLabel}) precisa de QR`,
  })
  await recordZombieEvent(prisma, {
    instanceName,
    userId,
    host: conn.evolutionHost || "primary",
    eventType: "upsert_silence",
    proofReason: "needs_qr",
    outcome: "bridge_mode",
  }).catch(() => {})
  return { cured: false, bridge: true }
}

async function runBridgeTick(deps) {
  const prisma = deps.prisma
  const rows = await prisma.whatsAppConnection.findMany({
    where: { connected: true, bridgeMode: true },
    take: 20,
  })
  const out = []
  for (const row of rows) {
    const lastBf = row.lastBackfillAt ? new Date(row.lastBackfillAt).getTime() : 0
    if (lastBf && Date.now() - lastBf < BRIDGE_INTERVAL_MS) continue
    const bf = await backfillSafe(deps, {
      userId: row.userId,
      instanceName: row.instanceName,
      sinceMs: BRIDGE_INTERVAL_MS + 30 * 60 * 1000,
    })
    out.push({ instance: row.instanceName, imported: bf.imported })
  }
  return out
}

async function runZombieUpsertSilenceTick(deps) {
  if (busy) return { skipped: true, reason: "busy" }
  busy = true
  try {
    const prisma = deps.prisma
    const rows = await prisma.whatsAppConnection.findMany({
      where: { connected: true, status: { not: "NUMBER_CONFLICT" } },
      take: 40,
      orderBy: [{ lastWebhookAt: "asc" }],
    })
    let checked = 0
    let marked = 0
    for (const row of rows) {
      checked += 1
      if (row.bridgeMode || row.needsReconnectQr) continue
      const lastRestart = row.lastSoftRestartAt ? new Date(row.lastSoftRestartAt).getTime() : 0
      if (lastRestart && Date.now() - lastRestart < CURE_WAIT_MS) continue

      const traffic = await accountHasTraffic(prisma, row.userId)
      if (!traffic && !(TEST_IGNORE_UPSERT && row.instanceName === TEST_IGNORE_UPSERT)) continue

      const proof = await proveUpsertSilence(prisma, row)
      if (!proof.zombie) continue
      marked += 1
      await recoverOne(deps, row, proof)
    }
    const bridge = await runBridgeTick(deps)
    return { checked, marked, bridge }
  } finally {
    busy = false
  }
}

function listZombieStatuses(prisma) {
  return prisma.whatsAppConnection.findMany({
    where: { connected: true },
    select: {
      userId: true,
      instanceName: true,
      evolutionHost: true,
      phone: true,
      status: true,
      syncHealth: true,
      lastWebhookAt: true,
      lastMessageUpdateAt: true,
      bridgeMode: true,
      needsReconnectQr: true,
      bridgeModeAt: true,
      needsReconnectQrAt: true,
      user: { select: { name: true, email: true } },
    },
    orderBy: [{ needsReconnectQr: "desc" }, { bridgeMode: "desc" }, { lastWebhookAt: "asc" }],
  }).then((rows) =>
    rows.map((r) => {
      let state = "OK"
      if (r.needsReconnectQr) state = "PRECISA_QR"
      else if (r.bridgeMode) state = "MODO_PONTE"
      else if (String(r.syncHealth).toUpperCase() === "RECOVERING") state = "ZOMBIE_RECOVERING"
      else if (String(r.syncHealth).toUpperCase() === "STALE") state = "ZOMBIE"
      return {
        state,
        name: r.user?.name || r.user?.email,
        email: r.user?.email,
        phone: r.phone,
        instance: r.instanceName,
        host: r.evolutionHost,
        lastWebhookAt: r.lastWebhookAt,
        lastMessageUpdateAt: r.lastMessageUpdateAt,
        bridgeMode: r.bridgeMode,
        needsReconnectQr: r.needsReconnectQr,
      }
    }),
  )
}

module.exports = {
  TICK_MS,
  UPSERT_SILENCE_MS,
  markUpdateWebhook,
  runZombieUpsertSilenceTick,
  runBridgeTick,
  listZombieStatuses,
  proveUpsertSilence,
  backfillSafe,
  TEST_IGNORE_UPSERT_ENV: "ZOMBIE_TEST_IGNORE_UPSERT_INSTANCE",
}

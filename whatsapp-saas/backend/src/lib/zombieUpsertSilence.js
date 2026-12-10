/**
 * Detecção/cura de zombie por silêncio de MESSAGES_UPSERT + gap store×CRM.
 * Ação: alerta (só relatório) → soft-restart + reassert + backfill →
 * se 15 min sem UPSERT → ponte + needsReconnectQr.
 * Kill switch: NUNCA WhatsApp.
 */

const {
  bindInstanceHost,
  restartInstance,
  reassertInstanceWebhook,
  fetchChatMessages,
  findChats,
  findRecentMessages,
  checkWhatsappNumbers,
} = require("./evolution")
const { computeZombieShadow } = require("./zombieShadow")
const { evaluateZombieRestartGate, inSkipCooldown, markSkipped } = require("./zombieRestartGate")
const { RESTART_MAX_PER_DAY } = require("./evolutionActionGuard")
const { recordZombieEvent, mapHostLabel } = require("./zombieEvents")
const { notifyWebhookLossConfirmed } = require("./webhookLossAlert")
const { normalizeNotifyDigits } = require("./internalNotify")
const { recordSystemAlert } = require("./systemAlertReport")

const TICK_MS = Number(process.env.ZOMBIE_UPSERT_TICK_MS || 10 * 60 * 1000)
const UPSERT_SILENCE_MS = Number(process.env.ZOMBIE_UPSERT_SILENCE_MS || 30 * 60 * 1000)
const STORE_GAP_MS = Number(process.env.ZOMBIE_STORE_GAP_MS || 10 * 60 * 1000)
const CURE_WAIT_MS = Number(process.env.ZOMBIE_CURE_WAIT_MS || 15 * 60 * 1000)
const BRIDGE_INTERVAL_MS = Number(process.env.ZOMBIE_BRIDGE_INTERVAL_MS || 15 * 60 * 1000)
const ALERT_COOLDOWN_MS = Number(process.env.ZOMBIE_ALERT_COOLDOWN_MS || 30 * 60 * 1000)
const FRESH_UPSERT_CLEAR_MS = Number(process.env.ZOMBIE_FRESH_UPSERT_CLEAR_MS || 15 * 60 * 1000)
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

function chatTsMs(ch) {
  const raw =
    ch?.updatedAt ||
    ch?.lastMsgTimestamp ||
    ch?.lastMessageTimestamp ||
    ch?.conversationTimestamp ||
    ch?.lastMessage?.messageTimestamp ||
    null
  if (raw == null) return 0
  const n = Number(raw)
  if (!Number.isFinite(n)) {
    const d = new Date(raw).getTime()
    return Number.isFinite(d) ? d : 0
  }
  // Evolution às vezes manda segundos
  return n < 1e12 ? n * 1000 : n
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
  const prisma = deps.prisma
  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } }).catch(() => null)
  const last = conn?.lastZombieAlertAt ? new Date(conn.lastZombieAlertAt).getTime() : 0
  if (last && Date.now() - last < ALERT_COOLDOWN_MS) return { skipped: true, reason: "cooldown", waSent: false }

  await prisma.whatsAppConnection
    .update({ where: { userId }, data: { lastZombieAlertAt: new Date() } })
    .catch(() => {})

  await recordSystemAlert(prisma, {
    kind: "zombie_alert",
    eventType: "upsert_silence",
    proofReason: "alert_report_only",
    text,
    instanceName: instanceName || conn?.instanceName,
    userId,
    host,
    meta: { wouldHaveSentTo: LEO },
  })
  return { ok: true, recorded: true, waSent: false }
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

/** B4: UPSERT fresco atualiza lastWebhookAt e limpa ponte/QR. */
async function markUpsertWebhook(prisma, instanceName, { at = new Date() } = {}) {
  if (!instanceName || !prisma?.whatsAppConnection) return null
  const conn = await prisma.whatsAppConnection
    .findUnique({
      where: { instanceName },
      select: {
        userId: true,
        bridgeMode: true,
        needsReconnectQr: true,
        evolutionHost: true,
      },
    })
    .catch(() => null)
  if (!conn) return null

  const data = {
    lastWebhookAt: at,
    lastSync: at,
    syncHealth: "HEALTHY",
    staleDetectedAt: null,
  }
  const clearFlags = conn.bridgeMode || conn.needsReconnectQr
  if (clearFlags) {
    data.bridgeMode = false
    data.bridgeModeAt = null
    data.needsReconnectQr = false
    data.needsReconnectQrAt = null
    data.cureVerifyDueAt = null
    data.staleRecoveryCount = 0
  }

  await prisma.whatsAppConnection.update({ where: { instanceName }, data }).catch(() => {})

  if (clearFlags) {
    await recordZombieEvent(prisma, {
      instanceName,
      userId: conn.userId,
      host: conn.evolutionHost || "primary",
      eventType: "upsert_silence",
      proofReason: "fresh_upsert_cleared_flags",
      outcome: "cured",
    }).catch(() => {})
  }
  return { cleared: clearFlags }
}

async function recordBridgeLeads(prisma, { userId, instanceName, importedByJid }) {
  if (!prisma?.bridgeImportLead || !importedByJid?.size) return
  for (const [remoteJid, info] of importedByJid.entries()) {
    if (!remoteJid || String(remoteJid).endsWith("@g.us")) continue
    if (!(info.imported > 0)) continue
    const phone = String(info.phone || remoteJid.split("@")[0] || "").replace(/\D/g, "") || null
    try {
      await prisma.bridgeImportLead.upsert({
        where: { userId_remoteJid: { userId, remoteJid: String(remoteJid) } },
        create: {
          userId,
          instanceName,
          remoteJid: String(remoteJid),
          phone,
          contactName: info.name || null,
          contactId: info.contactId || null,
          conversationId: info.conversationId || null,
          messagesImported: info.imported,
          meta: { source: "bridge_backfill" },
        },
        update: {
          lastImportAt: new Date(),
          messagesImported: { increment: info.imported },
          contactName: info.name || undefined,
          phone: phone || undefined,
        },
      })
    } catch {
      /* ignore per lead */
    }
  }
}

async function backfillSafe(deps, { userId, instanceName, sinceMs, viaBridge = false }) {
  const { syncSingleChat, extractIndividualChats } = require("./crmSync")
  const prisma = deps.prisma
  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (!conn) return { imported: 0, chats: 0 }
  bindInstanceHost(instanceName, conn.evolutionHost || "primary")
  const cutoff = Date.now() - (sinceMs || 6 * 3600e3)

  const targets = new Map() // jid -> { alts, phone, name }

  const convos = await prisma.crmConversation.findMany({
    where: { userId, lastMessageAt: { gte: new Date(cutoff - 24 * 3600e3) } },
    orderBy: { lastMessageAt: "desc" },
    take: 40,
    select: {
      id: true,
      remoteJid: true,
      contact: { select: { id: true, remoteJid: true, lidJid: true, phone: true, name: true } },
    },
  })
  for (const c of convos) {
    const jid = c.contact?.lidJid || c.contact?.remoteJid || c.remoteJid
    if (!jid || String(jid).endsWith("@g.us")) continue
    const alts = [c.contact?.remoteJid, c.contact?.lidJid, c.remoteJid]
    if (c.contact?.phone) alts.push(`${String(c.contact.phone).replace(/\D/g, "")}@s.whatsapp.net`)
    targets.set(String(jid), {
      alts: [...new Set(alts.filter(Boolean))],
      phone: c.contact?.phone || null,
      name: c.contact?.name || null,
      contactId: c.contact?.id || null,
      conversationId: c.id,
    })
  }

  // B2: também findChats da Evolution (pega lead novo fora do CRM)
  try {
    const raw = await Promise.race([
      findChats(instanceName, { limit: 80, offset: 0 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("findChats_timeout")), 20000)),
    ])
    const list = extractIndividualChats
      ? extractIndividualChats(raw, { limit: 60 })
      : Array.isArray(raw)
        ? raw
        : raw?.chats || raw?.records || []
    for (const ch of list || []) {
      const jid = ch.remoteJid || ch.id || ch.jid
      if (!jid || String(jid).endsWith("@g.us")) continue
      const ts = ch.lastActivityAt ? new Date(ch.lastActivityAt).getTime() : chatTsMs(ch)
      if (ts && ts < cutoff - 24 * 3600e3) continue
      if (targets.has(String(jid))) continue
      const alt = ch.remoteJidAlt || ch.jidAlt || null
      const digits = String(ch.phone || alt || jid)
        .split("@")[0]
        .replace(/\D/g, "")
      const alts = [alt, digits.length >= 10 ? `${digits}@s.whatsapp.net` : null].filter(Boolean)
      targets.set(String(jid), {
        alts,
        phone: digits || null,
        name: ch.pushName || ch.name || null,
        contactId: null,
        conversationId: null,
        fromStore: true,
      })
    }
  } catch (err) {
    console.warn(`[zombie-upsert] findChats ${instanceName}:`, err?.message || err)
  }

  let imported = 0
  const importedByJid = new Map()
  const syncDeps = {
    prisma,
    io: deps.io || null,
    sendText: blockedSendText(),
    fetchChatMessages,
    findChats,
  }

  let i = 0
  for (const [remoteJid, info] of targets.entries()) {
    if (i++ >= 35) break
    try {
      const r = await syncSingleChat(syncDeps, {
        userId,
        instanceName,
        remoteJid,
        cutoffMs: cutoff,
        alternateJids: info.alts || [],
      })
      const n = Number(r?.imported) || 0
      imported += n
      if (n > 0 && (viaBridge || info.fromStore)) {
        importedByJid.set(remoteJid, { ...info, imported: n })
      }
    } catch {
      /* ignore per chat */
    }
  }

  await prisma.whatsAppConnection
    .update({ where: { userId }, data: { lastBackfillAt: new Date() } })
    .catch(() => {})

  if (viaBridge && importedByJid.size) {
    await recordBridgeLeads(prisma, { userId, instanceName, importedByJid })
  }

  if (imported > 0) {
    await notifyWebhookLossConfirmed(
      { prisma: deps.prisma },
      {
        userId,
        instanceName,
        host: conn.evolutionHost || "primary",
        messagesRecovered: imported,
        meta: { source: "zombieUpsertSilence", viaBridge: Boolean(viaBridge) },
      },
    ).catch(() => {})
  }
  return { imported, chats: targets.size }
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
  if (prisma.$queryRaw) {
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

/** B1: store×CRM — última atividade do store vs última CrmMessage. */
async function proveStoreCrmGap(deps, row) {
  const prisma = deps.prisma
  bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
  let storeMax = 0
  try {
    const raw = await Promise.race([
      findChats(row.instanceName, { limit: 40, offset: 0 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 15000)),
    ])
    const list = Array.isArray(raw) ? raw : raw?.chats || raw?.records || raw?.data || []
    for (const ch of list) {
      if (String(ch.remoteJid || ch.id || "").endsWith("@g.us")) continue
      storeMax = Math.max(storeMax, chatTsMs(ch))
    }
  } catch (err) {
    return { zombie: false, reason: "store_probe_failed", error: err?.message }
  }
  if (!storeMax) return { zombie: false, reason: "store_empty_or_unknown" }

  const lastCrm = await prisma.crmMessage.findFirst({
    // userId direto usa o índice (userId, timestamp); via JOIN em conversa levava 10–16s.
    where: { userId: row.userId },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  const crmTs = lastCrm?.timestamp ? new Date(lastCrm.timestamp).getTime() : 0
  const gap = storeMax - crmTs
  if (gap > STORE_GAP_MS) {
    return { zombie: true, reason: "store_crm_gap", gapMs: gap, storeMax, crmTs }
  }
  return { zombie: false, gapMs: gap }
}

async function recoverOne(deps, row, proof) {
  const { prisma, emitWhatsAppToUser, formatConnectionPayload } = deps

  // MODO SOMBRA: só leitura, antes de qualquer ação. Desde 09/12/2026 o resultado
  // alimenta o portão abaixo (zombieRestartGate): só reinicia com prova.
  bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
  const shadow = await computeZombieShadow(
    { prisma, findRecentMessages, restartMaxPerDay: RESTART_MAX_PER_DAY },
    row,
    proof,
  )
  if (shadow) {
    console.log(JSON.stringify({ tag: "zombie-shadow", instance: row.instanceName, ...shadow }))
  }

  const gate = await evaluateZombieRestartGate({
    shadow,
    instanceName: row.instanceName,
    checkWhatsappNumbers,
  })
  console.log(JSON.stringify({ tag: "zombie-gate", instance: row.instanceName, ...gate }))
  if (!gate.restart) {
    markSkipped(row.instanceName)
    await recordZombieEvent(prisma, {
      instanceName: row.instanceName,
      userId: row.userId,
      host: row.evolutionHost || "primary",
      eventType: "soft_restart_skipped",
      proofReason: proof.reason,
      outcome: gate.reason,
      messagesRecovered: 0,
      meta: { gate, ...(shadow ? { shadow } : {}) },
    }).catch(() => {})
    return { restartOk: false, imported: 0, skipped: gate.reason }
  }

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
  await reassertInstanceWebhook(row.instanceName).catch(() => {})
  const due = new Date(Date.now() + CURE_WAIT_MS)
  await prisma.whatsAppConnection
    .update({
      where: { userId: row.userId },
      data: {
        lastSoftRestartAt: new Date(),
        cureVerifyDueAt: due,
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
    meta: {
      restartOk,
      cureWaitMs: CURE_WAIT_MS,
      cureVerifyDueAt: due.toISOString(),
      gate,
      ...(shadow ? { shadow } : {}),
    },
  }).catch(() => {})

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
          cureVerifyDueAt: null,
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

  // Sessão ainda OPEN/connected: ponte + sync morta — NÃO pedir QR (falso positivo do Leonardo).
  const status = String(conn.status || "").toUpperCase()
  const sessionDown =
    conn.connected === false ||
    ["CLOSE", "CLOSED", "DISCONNECTED", "LOGOUT", "REFUSED"].includes(status)
  const askQr = sessionDown

  await prisma.whatsAppConnection
    .update({
      where: { userId },
      data: {
        bridgeMode: true,
        bridgeModeAt: conn.bridgeModeAt || new Date(),
        needsReconnectQr: askQr,
        needsReconnectQrAt: askQr ? new Date() : null,
        cureVerifyDueAt: null,
        syncHealth: "STALE",
      },
    })
    .catch(() => {})

  await sendZombieAlert(deps, {
    userId,
    instanceName,
    host: conn.evolutionHost,
    text: askQr
      ? `⚠️ conta ${label} (${hostLabel}) precisa de QR`
      : `⚠️ conta ${label} (${hostLabel}) — CRM silencioso (sessão ainda aberta; ponte/backfill, sem QR)`,
  })
  await recordZombieEvent(prisma, {
    instanceName,
    userId,
    host: conn.evolutionHost || "primary",
    eventType: "upsert_silence",
    proofReason: askQr ? "needs_qr" : "bridge_open_session",
    outcome: "bridge_mode",
  }).catch(() => {})
  return { cured: false, bridge: true, askQr }
}

async function runPendingCureVerifies(deps) {
  const prisma = deps.prisma
  const due = await prisma.whatsAppConnection.findMany({
    where: { cureVerifyDueAt: { lte: new Date() } },
    take: 20,
    include: { user: { select: { name: true, email: true } } },
  })
  const out = []
  for (const row of due) {
    const label = row.user?.name || row.user?.email || row.instanceName
    const hostLabel = mapHostLabel(row.evolutionHost || "primary")
    const r = await verifyCure(deps, row.userId, row.instanceName, label, hostLabel)
    out.push({ instance: row.instanceName, ...r })
  }
  return out
}

async function clearFlagsIfFreshUpsert(deps) {
  const prisma = deps.prisma
  const since = new Date(Date.now() - FRESH_UPSERT_CLEAR_MS)
  const rows = await prisma.whatsAppConnection.findMany({
    where: {
      OR: [{ bridgeMode: true }, { needsReconnectQr: true }],
      lastWebhookAt: { gte: since },
    },
    take: 40,
  })
  let cleared = 0
  for (const row of rows) {
    await prisma.whatsAppConnection
      .update({
        where: { id: row.id },
        data: {
          bridgeMode: false,
          bridgeModeAt: null,
          needsReconnectQr: false,
          needsReconnectQrAt: null,
          cureVerifyDueAt: null,
          syncHealth: "HEALTHY",
          staleDetectedAt: null,
        },
      })
      .catch(() => {})
    cleared += 1
    await recordZombieEvent(prisma, {
      instanceName: row.instanceName,
      userId: row.userId,
      host: row.evolutionHost || "primary",
      eventType: "upsert_silence",
      proofReason: "auto_clear_fresh_upsert",
      outcome: "cured",
    }).catch(() => {})
  }
  return { cleared }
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
      viaBridge: true,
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
    const cleared = await clearFlagsIfFreshUpsert(deps)
    const cures = await runPendingCureVerifies(deps)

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
      if (row.cureVerifyDueAt) continue
      if (inSkipCooldown(row.instanceName)) continue

      const traffic = await accountHasTraffic(prisma, row.userId)
      if (!traffic && !(TEST_IGNORE_UPSERT && row.instanceName === TEST_IGNORE_UPSERT)) continue

      let proof = await proveUpsertSilence(prisma, row)
      if (!proof.zombie) {
        proof = await proveStoreCrmGap(deps, row)
      }
      if (!proof.zombie) continue
      const rec = await recoverOne(deps, row, proof)
      if (!rec?.skipped) marked += 1
    }
    const bridge = await runBridgeTick(deps)
    return { checked, marked, bridge, cures, cleared }
  } finally {
    busy = false
  }
}

function listZombieStatuses(prisma) {
  return prisma.whatsAppConnection
    .findMany({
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
        cureVerifyDueAt: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: [{ needsReconnectQr: "desc" }, { bridgeMode: "desc" }, { lastWebhookAt: "asc" }],
    })
    .then((rows) =>
      rows.map((r) => {
        const st = String(r.status || "").toUpperCase()
        const sessionDown =
          r.connected === false ||
          ["CLOSE", "CLOSED", "DISCONNECTED", "LOGOUT", "REFUSED"].includes(st)
        let state = "OK"
        // OPEN + needsReconnectQr legado = ponte/sync morta, não QR
        if (r.needsReconnectQr && sessionDown) state = "PRECISA_QR"
        else if (r.bridgeMode || (r.needsReconnectQr && !sessionDown)) state = "MODO_PONTE"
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
          cureVerifyDueAt: r.cureVerifyDueAt,
        }
      }),
    )
}

async function listBridgeLeads(prisma, { limit = 100, attended = null } = {}) {
  if (!prisma?.bridgeImportLead) return []
  const where = {}
  if (attended === true || attended === false) where.attended = attended
  return prisma.bridgeImportLead.findMany({
    where,
    orderBy: { firstSeenAt: "desc" },
    take: Math.min(500, Math.max(1, limit)),
  })
}

module.exports = {
  TICK_MS,
  UPSERT_SILENCE_MS,
  STORE_GAP_MS,
  markUpdateWebhook,
  markUpsertWebhook,
  runZombieUpsertSilenceTick,
  runBridgeTick,
  listZombieStatuses,
  listBridgeLeads,
  proveUpsertSilence,
  proveStoreCrmGap,
  backfillSafe,
  verifyCure,
  clearFlagsIfFreshUpsert,
  TEST_IGNORE_UPSERT_ENV: "ZOMBIE_TEST_IGNORE_UPSERT_INSTANCE",
}

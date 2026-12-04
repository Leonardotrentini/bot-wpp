/**
 * Inbox persistente de webhooks Evolution.
 * - Grava payload bruto ANTES do ACK HTTP 200
 * - Worker com retry/backoff (até 5) + prioridade high (1:1) > normal (grupos)
 * - SIGTERM: para de claimar; in-flight terminam; pendentes ficam na tabela
 * - Limpeza: done/failed há >7d
 */

const WEBHOOK_CONCURRENCY = Math.max(1, Math.min(12, Number(process.env.WEBHOOK_CONCURRENCY || 6)))
const WEBHOOK_HIGH_RESERVED = Math.max(
  1,
  Math.min(WEBHOOK_CONCURRENCY, Number(process.env.WEBHOOK_HIGH_RESERVED || 3)),
)
const MAX_ATTEMPTS = Math.max(1, Math.min(10, Number(process.env.WEBHOOK_INBOX_MAX_ATTEMPTS || 5)))
const POLL_MS = Math.max(200, Math.min(5000, Number(process.env.WEBHOOK_INBOX_POLL_MS || 400)))
const CLEANUP_DAYS = Math.max(1, Number(process.env.WEBHOOK_INBOX_RETENTION_DAYS || 7))
// Alinha ao PROCESS_TIMEOUT (120s): órfãos de deploy/crash liberam em ~2 min, não 5+.
const STALE_PROCESSING_MS = Math.max(
  60_000,
  Math.min(30 * 60_000, Number(process.env.WEBHOOK_STALE_PROCESSING_MS || 2 * 60_000)),
)
const BACKOFF_MS = [0, 5_000, 30_000, 120_000, 600_000]

function eventClaimRankSql() {
  // UPSERT 1:1 primeiro; UPDATE/ACK depois; SET/histórico e labels por último.
  return `
    CASE
      WHEN event = 'MESSAGES_UPSERT' THEN 0
      WHEN event = 'MESSAGES_UPDATE' THEN 1
      WHEN event = 'MESSAGES_SET' THEN 2
      WHEN event LIKE 'LABELS_%' THEN 4
      ELSE 3
    END`
}

function jobKindClaimRankSql() {
  // CRM realtime antes de sync-health/full — evita starvation do path 1:1.
  return `
    CASE
      WHEN "jobKind" = 'crm' THEN 0
      WHEN "jobKind" = 'sync-health' THEN 1
      WHEN "jobKind" = 'groups' THEN 2
      ELSE 3
    END`
}

let prismaRef = null
/** @type {null | ((row: any) => Promise<void>)} */
let processHandler = null
let draining = false
let active = 0
let activeHigh = 0
let timer = null
let cleanupTimer = null
let wakeScheduled = false
let pumping = false
const LIVE_WINDOW_SQL = `interval '20 minutes'`
const PROCESS_TIMEOUT_MS = Math.max(
  30_000,
  Math.min(10 * 60_000, Number(process.env.WEBHOOK_PROCESS_TIMEOUT_MS || 120_000)),
)

const counters = {
  enqueued: 0,
  claimed: 0,
  done: 0,
  failed: 0,
  dead: 0,
  retries: 0,
  queueWaitMsSum: 0,
  queueWaitN: 0,
  maxPendingSeen: 0,
  byInstanceFail: Object.create(null),
  byInstanceRetry: Object.create(null),
}

function normalizePriority(priority) {
  return String(priority || "normal").toLowerCase() === "high" ? "high" : "normal"
}

function backoffMs(attempt) {
  const idx = Math.max(0, Math.min(BACKOFF_MS.length - 1, Number(attempt) || 0))
  return BACKOFF_MS[idx]
}

function extractMessageKey(instanceName, body) {
  const data = body?.data || body?.payload || body
  const raw = Array.isArray(data) ? data[0] : data?.messages?.[0] || data?.message || data
  const key = raw?.key || body?.key || null
  if (!key?.id) return null
  const remote = String(key.remoteJid || key.remoteJidAlt || "").trim()
  const fromMe = key.fromMe === true ? "1" : "0"
  return `${instanceName}|${key.id}|${fromMe}|${remote}`.slice(0, 240)
}

function stats() {
  const avgWait =
    counters.queueWaitN > 0 ? Math.round(counters.queueWaitMsSum / counters.queueWaitN) : 0
  return {
    mode: "persistent",
    draining,
    active,
    activeHigh,
    concurrency: WEBHOOK_CONCURRENCY,
    highReserved: WEBHOOK_HIGH_RESERVED,
    maxAttempts: MAX_ATTEMPTS,
    enqueued: counters.enqueued,
    claimed: counters.claimed,
    done: counters.done,
    failed: counters.failed,
    dead: counters.dead,
    retries: counters.retries,
    avgQueueWaitMs: avgWait,
    maxPendingSeen: counters.maxPendingSeen,
    byInstanceFail: { ...counters.byInstanceFail },
    byInstanceRetry: { ...counters.byInstanceRetry },
  }
}

async function refreshQueueDepth() {
  if (!prismaRef?.webhookInbox) return 0
  try {
    const n = await prismaRef.webhookInbox.count({
      where: { status: { in: ["pending", "processing"] } },
    })
    if (n > counters.maxPendingSeen) counters.maxPendingSeen = n
    return n
  } catch {
    return 0
  }
}

/**
 * @param {{ prisma: any, processRow: (row: any) => Promise<void> }} opts
 */
async function reclaimStaleProcessing() {
  if (!prismaRef?.webhookInbox) return { reclaimed: 0 }
  const cutoff = new Date(Date.now() - STALE_PROCESSING_MS)
  try {
    const result = await prismaRef.webhookInbox.updateMany({
      where: {
        status: "processing",
        updatedAt: { lt: cutoff },
      },
      data: {
        status: "pending",
        nextAttemptAt: new Date(),
        lastError: "reclaimed_stale_processing",
      },
    })
    if (result.count > 0) {
      console.warn(
        `[webhook-inbox] reclaim stale processing=${result.count} olderThanMs=${STALE_PROCESSING_MS}`,
      )
    }
    return { reclaimed: result.count }
  } catch (err) {
    console.warn("[webhook-inbox] reclaim failed:", err?.message || err)
    return { reclaimed: 0 }
  }
}

function initWebhookInbox(opts = {}) {
  prismaRef = opts.prisma || null
  processHandler = typeof opts.processRow === "function" ? opts.processRow : null
  draining = false
  if (timer) clearInterval(timer)
  timer = setInterval(() => {
    void pump().catch((err) => console.error("[webhook-inbox] pump:", err?.message || err))
  }, POLL_MS)
  if (cleanupTimer) clearInterval(cleanupTimer)
  cleanupTimer = setInterval(() => {
    void cleanupProcessed().catch((err) => console.warn("[webhook-inbox] cleanup:", err?.message || err))
    void reclaimStaleProcessing().catch(() => {})
  }, 60 * 60 * 1000)
  // Reclaim de zumbis com mais frequência que o cleanup de done.
  setInterval(() => {
    void reclaimStaleProcessing().catch(() => {})
  }, Math.min(60_000, STALE_PROCESSING_MS))
  setTimeout(() => {
    void reclaimStaleProcessing().catch(() => {})
    void cleanupProcessed().catch(() => {})
    void pump().catch(() => {})
  }, 2500)
  console.log(
    `[webhook-inbox] persistente ativo concurrency=${WEBHOOK_CONCURRENCY} highReserved=${WEBHOOK_HIGH_RESERVED} maxAttempts=${MAX_ATTEMPTS} staleProcessingMs=${STALE_PROCESSING_MS}`,
  )
}

function setWebhookInboxDraining(value) {
  draining = Boolean(value)
  console.warn(JSON.stringify({ tag: "webhook-inbox", action: draining ? "drain_start" : "drain_stop" }))
}

function isWebhookInboxDraining() {
  return draining
}

function getActiveWebhookJobs() {
  return active
}

async function waitForWebhookInboxIdle(timeoutMs = 25_000) {
  const start = Date.now()
  while (active > 0 && Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 200))
  }
  return { active, drained: active === 0, waitedMs: Date.now() - start }
}

/**
 * Persiste job ANTES do ACK HTTP. Nunca descarta 1:1 por flood de grupo.
 */
async function enqueueWebhookInbox({
  instanceName,
  event,
  payload,
  priority = "normal",
  jobKind = "full",
  messageKey = null,
} = {}) {
  if (!prismaRef?.webhookInbox) {
    throw new Error("webhook_inbox_uninitialized")
  }
  const prio = normalizePriority(priority)
  const row = await prismaRef.webhookInbox.create({
    data: {
      instanceName: String(instanceName || "").slice(0, 190),
      event: String(event || "UNKNOWN").slice(0, 80),
      jobKind: String(jobKind || "full").slice(0, 40),
      priority: prio,
      messageKey: messageKey ? String(messageKey).slice(0, 240) : null,
      payload: payload && typeof payload === "object" ? payload : { raw: payload },
      status: "pending",
      attempts: 0,
      nextAttemptAt: new Date(),
    },
  })
  counters.enqueued += 1
  void refreshQueueDepth()
  scheduleWake()
  return row
}

function scheduleWake() {
  if (wakeScheduled) return
  wakeScheduled = true
  setImmediate(() => {
    wakeScheduled = false
    void pump().catch(() => {})
  })
}

async function claimNext(preferHigh) {
  if (!prismaRef) return null
  // Raw SQL com SKIP LOCKED — seguro sob concorrência / multi-réplica.
  const prioClause = preferHigh
    ? `AND priority = 'high'`
    : `AND (
         priority = 'normal'
         OR NOT EXISTS (
           SELECT 1 FROM "WebhookInbox" h
           WHERE h.status = 'pending'
             AND h.priority = 'high'
             AND (h."nextAttemptAt" IS NULL OR h."nextAttemptAt" <= NOW())
         )
       )`

  // Ao vivo (últimos 20 min) antes do backlog antigo; dentro da janela, mais recente primeiro.
  const sql = `
    UPDATE "WebhookInbox" AS w
    SET
      status = 'processing',
      attempts = w.attempts + 1,
      "updatedAt" = NOW()
    WHERE w.id = (
      SELECT id FROM "WebhookInbox"
      WHERE status = 'pending'
        AND ("nextAttemptAt" IS NULL OR "nextAttemptAt" <= NOW())
        ${prioClause}
      ORDER BY
        CASE WHEN priority = 'high' THEN 0 ELSE 1 END,
        ${eventClaimRankSql()},
        ${jobKindClaimRankSql()},
        CASE
          WHEN coalesce("receivedAt", "createdAt") > NOW() - ${LIVE_WINDOW_SQL} THEN 0
          ELSE 1
        END,
        CASE
          WHEN coalesce("receivedAt", "createdAt") > NOW() - ${LIVE_WINDOW_SQL}
          THEN coalesce("receivedAt", "createdAt")
        END DESC NULLS LAST,
        coalesce("receivedAt", "createdAt") ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING *
  `
  try {
    const rows = await prismaRef.$queryRawUnsafe(sql)
    return Array.isArray(rows) && rows[0] ? rows[0] : null
  } catch (err) {
    console.error("[webhook-inbox] claim failed:", err?.message || err)
    return null
  }
}

function canClaimHigh() {
  return active < WEBHOOK_CONCURRENCY
}

function canClaimNormal() {
  if (active >= WEBHOOK_CONCURRENCY) return false
  const normalActive = active - activeHigh
  const normalSlots = Math.max(0, WEBHOOK_CONCURRENCY - WEBHOOK_HIGH_RESERVED)
  // Reserva slots para high; se não houver high pending o claimNext(false) libera.
  return normalActive < normalSlots || activeHigh >= WEBHOOK_HIGH_RESERVED
}

async function healActiveCounter() {
  if (!prismaRef?.webhookInbox) return
  try {
    const n = await prismaRef.webhookInbox.count({ where: { status: "processing" } })
    // Processing no DB >> slots locais = órfãos de crash/timeout; reclaim imediato.
    if (n > WEBHOOK_CONCURRENCY) {
      await reclaimStaleProcessing()
    }
    if (active <= 0) return
    if (n === 0 && active > 0) {
      console.warn(`[webhook-inbox] heal active ${active}->0 (db processing=0)`)
      active = 0
      activeHigh = 0
    } else if (active > WEBHOOK_CONCURRENCY * 2) {
      // Contador vazou por pump reentrante; alinha ao DB.
      console.warn(`[webhook-inbox] heal active clamp ${active}->${n}`)
      active = Math.min(n, WEBHOOK_CONCURRENCY)
      activeHigh = Math.min(activeHigh, active)
    }
  } catch {
    /* ignore */
  }
}

async function pump() {
  if (pumping || draining || !processHandler || !prismaRef) return
  pumping = true
  try {
    await healActiveCounter()
    while (!draining) {
      let row = null
      if (canClaimHigh()) {
        row = await claimNext(true)
      }
      if (!row && canClaimNormal()) {
        row = await claimNext(false)
      }
      if (!row) break

      const isHigh = String(row.priority || "") === "high"
      active += 1
      if (isHigh) activeHigh += 1
      counters.claimed += 1
      const receivedAt = row.receivedAt ? new Date(row.receivedAt).getTime() : Date.now()
      const waitMs = Math.max(0, Date.now() - receivedAt)
      counters.queueWaitMsSum += waitMs
      counters.queueWaitN += 1

      void runOne(row, isHigh)
    }
  } finally {
    pumping = false
  }
}

function withTimeout(promise, ms, label) {
  let timer = null
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer)
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`webhook_process_timeout_${ms}ms:${label}`)), ms)
    }),
  ])
}

async function runOne(row, isHigh) {
  const inst = String(row.instanceName || "?")
  try {
    await withTimeout(
      processHandler(row),
      PROCESS_TIMEOUT_MS,
      `${row.event}:${inst}:${row.jobKind || "full"}`,
    )
    await prismaRef.webhookInbox
      .update({
        where: { id: row.id },
        data: { status: "done", processedAt: new Date(), lastError: null },
      })
      .catch(() => {})
    counters.done += 1
  } catch (err) {
    const msg = String(err?.message || err).slice(0, 500)
    const attempts = Number(row.attempts) || 1
    const instKey = inst
    if (attempts >= MAX_ATTEMPTS) {
      await prismaRef.webhookInbox
        .update({
          where: { id: row.id },
          data: { status: "dead", lastError: msg, processedAt: new Date() },
        })
        .catch(() => {})
      counters.dead += 1
      counters.failed += 1
      counters.byInstanceFail[instKey] = (counters.byInstanceFail[instKey] || 0) + 1
      console.error(`[webhook-inbox] DEAD ${row.event}:${inst} attempts=${attempts}: ${msg}`)
    } else {
      const delay = backoffMs(attempts)
      await prismaRef.webhookInbox
        .update({
          where: { id: row.id },
          data: {
            status: "pending",
            lastError: msg,
            nextAttemptAt: new Date(Date.now() + delay),
          },
        })
        .catch(() => {})
      counters.retries += 1
      counters.byInstanceRetry[instKey] = (counters.byInstanceRetry[instKey] || 0) + 1
      console.warn(
        `[webhook-inbox] retry ${row.event}:${inst} attempt=${attempts}/${MAX_ATTEMPTS} in ${delay}ms: ${msg}`,
      )
    }
  } finally {
    active -= 1
    if (isHigh) activeHigh -= 1
    if (!draining) scheduleWake()
  }
}

async function cleanupProcessed() {
  if (!prismaRef?.webhookInbox) return { deleted: 0 }
  const cutoff = new Date(Date.now() - CLEANUP_DAYS * 24 * 60 * 60 * 1000)
  const result = await prismaRef.webhookInbox.deleteMany({
    where: {
      status: { in: ["done", "failed", "dead"] },
      processedAt: { lt: cutoff },
    },
  })
  if (result.count > 0) {
    console.warn(`[webhook-inbox] cleanup deleted=${result.count} olderThan=${CLEANUP_DAYS}d`)
  }
  return { deleted: result.count }
}

async function inboxDepthByStatus() {
  if (!prismaRef?.webhookInbox) return {}
  const rows = await prismaRef.webhookInbox.groupBy({
    by: ["status"],
    _count: { _all: true },
  })
  const out = {}
  for (const r of rows) out[r.status] = r._count._all
  return out
}

module.exports = {
  initWebhookInbox,
  enqueueWebhookInbox,
  extractMessageKey,
  setWebhookInboxDraining,
  isWebhookInboxDraining,
  getActiveWebhookJobs,
  waitForWebhookInboxIdle,
  webhookInboxStats: stats,
  cleanupProcessed,
  reclaimStaleProcessing,
  inboxDepthByStatus,
  refreshQueueDepth,
  eventClaimRankSql,
  jobKindClaimRankSql,
  WEBHOOK_CONCURRENCY,
  WEBHOOK_HIGH_RESERVED,
  MAX_ATTEMPTS,
  STALE_PROCESSING_MS,
  PROCESS_TIMEOUT_MS,
}

/**
 * Compat layer: fila de webhooks agora é persistente (webhookInbox.js).
 * Mantém exports antigos para /health e callers legados.
 *
 * WEBHOOK_QUEUE_MEMORY=true → volta ao comportamento antigo (Map/array em RAM, dropOldest).
 * Padrão: persistente (sem perda em deploy).
 */

const inbox = require("./webhookInbox")
const { createSemaphore } = require("./semaphore")

const USE_MEMORY =
  String(process.env.WEBHOOK_QUEUE_MEMORY || "false").toLowerCase() === "true"

const WEBHOOK_CONCURRENCY = inbox.WEBHOOK_CONCURRENCY
const WEBHOOK_QUEUE_MAX = Math.max(50, Math.min(2000, Number(process.env.WEBHOOK_QUEUE_MAX || 400)))
const WEBHOOK_HIGH_RESERVED = inbox.WEBHOOK_HIGH_RESERVED
/** Side-effects (Meta/fluxos/lead-alert): semáforo — modo persistente não pode ser unbounded. */
const SIDE_EFFECT_CONCURRENCY = Math.max(
  1,
  Math.min(8, Number(process.env.WEBHOOK_SIDE_EFFECT_CONCURRENCY || 2)),
)
const sideEffectSemaphore = createSemaphore(SIDE_EFFECT_CONCURRENCY)

const highQueue = []
const normalQueue = []
let active = 0
let activeHigh = 0
let dropped = 0
let droppedHigh = 0
let processed = 0
let processedHigh = 0

function memStats() {
  return {
    mode: "memory",
    queued: highQueue.length + normalQueue.length,
    queuedHigh: highQueue.length,
    queuedNormal: normalQueue.length,
    active,
    activeHigh,
    processed,
    processedHigh,
    dropped,
    droppedHigh,
    concurrency: WEBHOOK_CONCURRENCY,
    highReserved: WEBHOOK_HIGH_RESERVED,
  }
}

function normalizePriority(priority) {
  return String(priority || "normal").toLowerCase() === "high" ? "high" : "normal"
}

function totalQueued() {
  return highQueue.length + normalQueue.length
}

function dropOldestJob() {
  if (normalQueue.length) {
    const discarded = normalQueue.shift()
    dropped += 1
    return discarded
  }
  if (highQueue.length) {
    const discarded = highQueue.shift()
    dropped += 1
    droppedHigh += 1
    return discarded
  }
  return null
}

function pickNextJob() {
  const normalActive = active - activeHigh
  const normalSlots = Math.max(0, WEBHOOK_CONCURRENCY - WEBHOOK_HIGH_RESERVED)

  if (highQueue.length && active < WEBHOOK_CONCURRENCY) {
    return highQueue.shift()
  }
  if (normalQueue.length && active < WEBHOOK_CONCURRENCY && normalActive < normalSlots) {
    return normalQueue.shift()
  }
  if (!highQueue.length && normalQueue.length && active < WEBHOOK_CONCURRENCY) {
    return normalQueue.shift()
  }
  return null
}

async function pump() {
  while (active < WEBHOOK_CONCURRENCY) {
    const job = pickNextJob()
    if (!job) break
    const isHigh = job.priority === "high"
    active += 1
    if (isHigh) activeHigh += 1
    Promise.resolve()
      .then(() => job.fn())
      .catch((err) => {
        console.error(`[webhook-queue] job failed (${job.label}):`, err?.message || err)
      })
      .finally(() => {
        active -= 1
        if (isHigh) activeHigh -= 1
        processed += 1
        if (isHigh) processedHigh += 1
        pump()
      })
  }
}

/**
 * @param {string} label
 * @param {() => (void|Promise<void>)} fn
 * @param {{ priority?: 'high'|'normal' }} [opts]
 */
function enqueueWebhookJob(label, fn, opts = {}) {
  // Modo persistente: a fila HTTP vai para WebhookInbox, mas side-effects internos
  // (crm-side: Meta/fluxos) ainda usam este helper — NUNCA descartar.
  // Semáforo evita tempestade de Prisma/Meta competindo com UPSERT crm.
  if (!USE_MEMORY) {
    const priority = normalizePriority(opts.priority)
    void sideEffectSemaphore
      .run(() => (typeof fn === "function" ? fn() : null))
      .catch((err) => {
        console.error(`[webhook-queue] inline job failed (${label}):`, err?.message || err)
      })
    return {
      ...inbox.webhookInboxStats(),
      mode: "persistent+inline",
      lastLabel: String(label || ""),
      priority,
      sideEffect: sideEffectSemaphore.stats(),
    }
  }
  const priority = normalizePriority(opts.priority)
  while (totalQueued() >= WEBHOOK_QUEUE_MAX) {
    const discarded = dropOldestJob()
    if (!discarded) break
    console.warn(
      `[webhook-queue] fila cheia (${WEBHOOK_QUEUE_MAX}) — descartando job antigo (${discarded?.label || "?"}, prio=${discarded?.priority || "?"}). stats=${JSON.stringify(memStats())}`,
    )
  }

  const job = { label: String(label || "job"), fn, priority }
  if (priority === "high") highQueue.push(job)
  else normalQueue.push(job)
  pump()
  return memStats()
}

function webhookQueueStats() {
  if (!USE_MEMORY) return inbox.webhookInboxStats()
  return memStats()
}

module.exports = {
  enqueueWebhookJob,
  webhookQueueStats,
  WEBHOOK_CONCURRENCY,
  WEBHOOK_QUEUE_MAX,
  WEBHOOK_HIGH_RESERVED,
  SIDE_EFFECT_CONCURRENCY,
  USE_MEMORY_WEBHOOK_QUEUE: USE_MEMORY,
}

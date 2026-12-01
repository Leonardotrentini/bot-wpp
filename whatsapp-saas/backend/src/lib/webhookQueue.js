/**
 * Fila leve em memória para webhooks Evolution.
 * ACK HTTP imediato + concorrência limitada.
 *
 * Prioridade:
 * - high → CRM 1:1 / ACKs (nunca perde espaço para flood de grupo/labels)
 * - normal → grupos, labels, resto
 */

const WEBHOOK_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.WEBHOOK_CONCURRENCY || 3)))
const WEBHOOK_QUEUE_MAX = Math.max(50, Math.min(2000, Number(process.env.WEBHOOK_QUEUE_MAX || 400)))
/** Reserva mínima de slots para jobs high (CRM 1:1), mesmo com flood normal. */
const WEBHOOK_HIGH_RESERVED = Math.max(
  1,
  Math.min(WEBHOOK_CONCURRENCY, Number(process.env.WEBHOOK_HIGH_RESERVED || 2)),
)

const highQueue = []
const normalQueue = []
let active = 0
let activeHigh = 0
let dropped = 0
let droppedHigh = 0
let processed = 0
let processedHigh = 0

function stats() {
  return {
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

/** Descarta o job menos crítico primeiro (normal antes de high). */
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

  // Prefere CRM 1:1 enquanto houver slot global.
  if (highQueue.length && active < WEBHOOK_CONCURRENCY) {
    // Se normals estão ocupando além do permitido e ainda há high esperando,
    // só segue high (normals já em voo terminam sozinhas).
    return highQueue.shift()
  }

  if (normalQueue.length && active < WEBHOOK_CONCURRENCY && normalActive < normalSlots) {
    return normalQueue.shift()
  }

  // Sem high na fila: libera o resto dos slots para normal.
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
  const priority = normalizePriority(opts.priority)
  while (totalQueued() >= WEBHOOK_QUEUE_MAX) {
    const discarded = dropOldestJob()
    if (!discarded) break
    console.warn(
      `[webhook-queue] fila cheia (${WEBHOOK_QUEUE_MAX}) — descartando job antigo (${discarded?.label || "?"}, prio=${discarded?.priority || "?"}). stats=${JSON.stringify(stats())}`,
    )
  }

  const job = { label: String(label || "job"), fn, priority }
  if (priority === "high") highQueue.push(job)
  else normalQueue.push(job)
  pump()
  return stats()
}

module.exports = {
  enqueueWebhookJob,
  webhookQueueStats: stats,
  WEBHOOK_CONCURRENCY,
  WEBHOOK_QUEUE_MAX,
  WEBHOOK_HIGH_RESERVED,
}

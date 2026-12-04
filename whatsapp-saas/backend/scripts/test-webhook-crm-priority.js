/**
 * Unit smoke: prioridade crm na claim + stale default + side-effect semáforo.
 * node scripts/test-webhook-crm-priority.js
 */
const assert = require("assert")

async function main() {
  const inbox = require("../src/lib/webhookInbox")
  const queue = require("../src/lib/webhookQueue")
  const { createSemaphore } = require("../src/lib/semaphore")
  const zombieEvents = require("../src/lib/zombieEvents")

  assert.ok(inbox.jobKindClaimRankSql().includes("'crm'"), "jobKind rank must prefer crm")
  assert.ok(inbox.eventClaimRankSql().includes("MESSAGES_UPSERT"), "event rank must prefer UPSERT")
  assert.ok(
    inbox.STALE_PROCESSING_MS <= 2 * 60_000,
    `stale default should be ≤2min, got ${inbox.STALE_PROCESSING_MS}`,
  )
  assert.ok(inbox.PROCESS_TIMEOUT_MS >= 30_000, "process timeout present")
  assert.ok(queue.SIDE_EFFECT_CONCURRENCY >= 1, "side-effect concurrency export")

  const sem = createSemaphore(1)
  let concurrent = 0
  let maxConcurrent = 0
  async function work() {
    concurrent += 1
    maxConcurrent = Math.max(maxConcurrent, concurrent)
    await new Promise((r) => setTimeout(r, 30))
    concurrent -= 1
  }
  await Promise.all([sem.run(work), sem.run(work), sem.run(work)])
  assert.strictEqual(maxConcurrent, 1, "heavy semaphore max 1")

  let allowed = 0
  let blocked = 0
  const inst = `rate-test-${Date.now()}`
  for (let i = 0; i < 50; i++) {
    const ok = zombieEvents.allowZombieEventWrite(inst, "disconnect")
    if (ok) allowed += 1
    else blocked += 1
  }
  assert.ok(allowed <= zombieEvents.ZOMBIE_EVENT_RATE_LIMIT_PER_HOUR, "cap writes")
  assert.ok(blocked > 0, "must block after cap")

  console.log("✓ jobKind crm priority SQL")
  console.log("✓ stale processing ≤2min")
  console.log("✓ side-effect concurrency export")
  console.log("✓ heavy semaphore serializes")
  console.log("✓ zombie event rate limit")
  console.log("All test-webhook-crm-priority OK")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

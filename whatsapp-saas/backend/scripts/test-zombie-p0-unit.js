/**
 * Testes unitários P0 zombie (sem rede / sem envio WhatsApp).
 * node scripts/test-zombie-p0-unit.js
 */
const assert = require("assert")

function pass(name) {
  console.log(`✓ ${name}`)
}

async function main() {
  // --- extractMessageKey ---
  const { extractMessageKey } = require("../src/lib/webhookInbox")
  const key = extractMessageKey("inst-a", {
    data: { key: { id: "ABC123", fromMe: false, remoteJid: "5511999999999@s.whatsapp.net" } },
  })
  assert.strictEqual(key, "inst-a|ABC123|0|5511999999999@s.whatsapp.net")
  assert.strictEqual(extractMessageKey("x", {}), null)
  pass("extractMessageKey")

  // --- banner_qr guard ---
  const { recordZombieEvent } = require("../src/lib/zombieEvents")
  const created = []
  const fakePrisma = {
    whatsAppZombieEvent: {
      create: async ({ data }) => {
        created.push(data)
        return data
      },
    },
  }
  await recordZombieEvent(fakePrisma, {
    instanceName: "t1",
    eventType: "banner_qr",
    proofReason: "mutual_freeze_zombie",
    outcome: "banner_qr",
  })
  assert.strictEqual(created[0].eventType, "banner_qr_blocked")
  assert.strictEqual(created[0].outcome, "ignored")
  await recordZombieEvent(fakePrisma, {
    instanceName: "t1",
    eventType: "banner_qr",
    proofReason: "statusCode_401",
    outcome: "banner_qr",
    disconnectCode: 401,
  })
  assert.strictEqual(created[1].eventType, "banner_qr")
  assert.strictEqual(created[1].outcome, "banner_qr")
  pass("banner_qr guard blocks mutual_freeze / allows 401")

  // --- railway.json zero-downtime ---
  const cfg = require("../railway.json")
  assert.strictEqual(cfg.deploy.healthcheckPath, "/health")
  assert.ok(Number(cfg.deploy.healthcheckTimeout) >= 60)
  assert.ok(Number(cfg.deploy.overlapSeconds) >= 30)
  assert.ok(Number(cfg.deploy.drainingSeconds) >= 30)
  assert.ok(String(cfg.deploy.startCommand).startsWith("node "))
  pass("railway.json overlap/drain/healthcheck")

  // --- internal notify ---
  const { isInternalNotifyPhone } = require("../src/lib/internalNotify")
  assert.strictEqual(isInternalNotifyPhone("5545999049134"), true)
  assert.strictEqual(isInternalNotifyPhone("5511999999999"), false)
  pass("internal notify allowlist")

  // --- webhookLossAlert ---
  const mod = require("../src/lib/webhookLossAlert")
  assert.strictEqual(typeof mod.notifyWebhookLossConfirmed, "function")
  assert.ok(mod.COOLDOWN_MS >= 30 * 60 * 1000)
  pass("webhookLossAlert exports")

  // --- schema fields present in prisma schema text ---
  const fs = require("fs")
  const path = require("path")
  const schema = fs.readFileSync(path.join(__dirname, "../prisma/schema.prisma"), "utf8")
  assert.ok(schema.includes("model WebhookInbox"))
  assert.ok(schema.includes("lastSoftRestartAt"))
  assert.ok(schema.includes("lastBackfillAt"))
  assert.ok(schema.includes("lastChatActivityBackfillAt"))
  pass("prisma schema WebhookInbox + cooldown cols")

  console.log("All zombie P0 unit tests OK")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Política: ponte de etiquetas desligada por padrão.
 */
const assert = require("assert")

function withEnv(key, value, fn) {
  const prev = process.env[key]
  if (value == null) delete process.env[key]
  else process.env[key] = value
  try {
    for (const rel of [
      "../src/lib/whatsappLabelBridge",
      "../src/lib/evolution",
      "../src/lib/crmWhatsappLabels",
    ]) {
      try {
        delete require.cache[require.resolve(rel)]
      } catch {
        /* ignore */
      }
    }
    return fn()
  } finally {
    if (prev == null) delete process.env[key]
    else process.env[key] = prev
    for (const rel of [
      "../src/lib/whatsappLabelBridge",
      "../src/lib/evolution",
      "../src/lib/crmWhatsappLabels",
    ]) {
      try {
        delete require.cache[require.resolve(rel)]
      } catch {
        /* ignore */
      }
    }
  }
}

function testDefaultOff() {
  withEnv("WHATSAPP_LABEL_BRIDGE_ENABLED", undefined, () => {
    const mod = require("../src/lib/whatsappLabelBridge")
    assert.strictEqual(mod.labelBridgeEnabled(), false)
    assert.strictEqual(mod.isLabelsWebhookEvent("LABELS_ASSOCIATION"), true)
    assert.strictEqual(mod.isLabelsWebhookEvent("MESSAGES_UPSERT"), false)
  })
}

function testOptIn() {
  withEnv("WHATSAPP_LABEL_BRIDGE_ENABLED", "true", () => {
    const mod = require("../src/lib/whatsappLabelBridge")
    assert.strictEqual(mod.labelBridgeEnabled(), true)
  })
}

function testStripEvents() {
  withEnv("WHATSAPP_LABEL_BRIDGE_ENABLED", "false", () => {
    const { stripLabelsWebhookEvents, normalizeWebhook, DEFAULT_WEBHOOK_EVENTS } = require("../src/lib/evolution")
    const stripped = stripLabelsWebhookEvents([
      "MESSAGES_UPSERT",
      "LABELS_ASSOCIATION",
      "LABELS_EDIT",
      "MESSAGES_UPDATE",
    ])
    assert.deepStrictEqual(stripped, ["MESSAGES_UPSERT", "MESSAGES_UPDATE"])
    assert.ok(!DEFAULT_WEBHOOK_EVENTS.some((e) => String(e).startsWith("LABELS_")))
    const normalized = normalizeWebhook({
      url: "https://example.com/hook",
      events: ["MESSAGES_UPSERT", "LABELS_ASSOCIATION"],
    })
    assert.deepStrictEqual(normalized.events, ["MESSAGES_UPSERT"])
  })
}

async function testMirrorsNoop() {
  await withEnv("WHATSAPP_LABEL_BRIDGE_ENABLED", "false", async () => {
    const {
      mirrorStageChangeToWhatsapp,
      mirrorQualifiedTagToWhatsapp,
      handleWhatsappLabelsWebhook,
    } = require("../src/lib/crmWhatsappLabels")
    const a = await mirrorStageChangeToWhatsapp(
      {},
      { userId: "x", conversation: { remoteJid: "1@s.whatsapp.net" } },
    )
    const b = await mirrorQualifiedTagToWhatsapp({}, { userId: "x", contact: { id: "c" } })
    const c = await handleWhatsappLabelsWebhook({}, null, null, "inst", "LABELS_ASSOCIATION", {})
    assert.strictEqual(a?.reason, "label_bridge_disabled")
    assert.strictEqual(b?.reason, "label_bridge_disabled")
    assert.strictEqual(c?.reason, "label_bridge_disabled")
  })
}

async function main() {
  testDefaultOff()
  testOptIn()
  testStripEvents()
  await testMirrorsNoop()
  console.log("PASS whatsapp label bridge policy")
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

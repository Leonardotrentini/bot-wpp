/**
 * Relatório de alertas do sistema — NUNCA envia WhatsApp.
 * Persistência: WhatsAppZombieEvent (meta) + arquivo local rotativo + log JSON.
 */
const fs = require("fs")
const path = require("path")
const { recordZombieEvent } = require("./zombieEvents")

const REPORT_DIR = process.env.SYSTEM_ALERT_REPORT_DIR || path.join(process.cwd(), "data")
const REPORT_FILE = path.join(REPORT_DIR, "system-alerts.jsonl")

function waAlertsDisabled() {
  // Kill switch: default DISABLED. Só religa com SYSTEM_WA_ALERTS_DISABLED=false explicitamente.
  const v = String(process.env.SYSTEM_WA_ALERTS_DISABLED ?? "true").toLowerCase()
  if (v === "false" || v === "0" || v === "off") return false
  return true
}

function appendReportFile(entry) {
  try {
    fs.mkdirSync(REPORT_DIR, { recursive: true })
    fs.appendFileSync(REPORT_FILE, `${JSON.stringify(entry)}\n`, "utf8")
  } catch (err) {
    console.warn("[system-alert-report] file append failed:", err?.message || err)
  }
}

/**
 * Registra alerta operacional sem WhatsApp.
 */
async function recordSystemAlert(prisma, payload = {}) {
  const entry = {
    at: new Date().toISOString(),
    kind: payload.kind || "system_alert",
    text: payload.text || null,
    instanceName: payload.instanceName || null,
    userId: payload.userId || null,
    host: payload.host || null,
    meta: payload.meta || null,
    waBlocked: true,
  }
  appendReportFile(entry)
  console.warn(JSON.stringify({ tag: "system-alert-report", ...entry }))

  if (prisma) {
    await recordZombieEvent(prisma, {
      instanceName: payload.instanceName || "system",
      userId: payload.userId || null,
      host: payload.host || "primary",
      eventType: payload.eventType || "system_alert",
      proofReason: payload.proofReason || "report_only",
      outcome: "recorded_no_wa",
      messagesRecovered: payload.messagesRecovered || null,
      meta: { text: payload.text, ...(payload.meta || {}), waBlocked: true },
    }).catch(() => {})
  }
  return { ok: true, recorded: true, waSent: false }
}

function readRecentAlerts(limit = 200) {
  try {
    if (!fs.existsSync(REPORT_FILE)) return []
    const lines = fs.readFileSync(REPORT_FILE, "utf8").split(/\r?\n/).filter(Boolean)
    return lines.slice(-Math.max(1, limit)).map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return { raw: l }
      }
    })
  } catch {
    return []
  }
}

module.exports = {
  waAlertsDisabled,
  recordSystemAlert,
  readRecentAlerts,
  REPORT_FILE,
}

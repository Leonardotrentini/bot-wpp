/**
 * Gates e constantes do Agente SDR — só VESTO OFICIAL.
 */

const VESTO_USER_ID = process.env.AI_SDR_USER_ID || process.env.LEAD_ALERT_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const VESTO_ORG_ID = process.env.AI_SDR_ORG_ID || process.env.IG_TOOL_ALLOWED_ORG_ID || "cmwehh30r0rbomt01nbgz19zm"
const VESTO_INSTANCE_PHONE = String(process.env.AI_SDR_INSTANCE_PHONE || "554599061907").replace(/\D/g, "")
const SOURCE_ID = "sdr:vesto"
const KIND = "ai_sdr"

const EXCLUDED_STAGES = new Set(
  ["reunião realizada", "reuniao realizada", "fechado", "descarte"].map((s) => s.toLowerCase()),
)
const EXCLUDED_TAGS = new Set(["auto-resposta", "auto resposta", "atendimento humano"].map((s) => s.toLowerCase()))
const HUMAN_TAG = "ATENDIMENTO HUMANO"
const VIP_REVENUE = 60000
const DISQUALIFY_REVENUE = 10000
const INVITE_REVENUE = 20000

function envFlag(name, fallback = false) {
  const raw = process.env[name]
  if (raw == null || raw === "") return fallback
  return /^(1|true|yes|on)$/i.test(String(raw).trim())
}

function isSdrGloballyEnabled() {
  return envFlag("AI_SDR_ENABLED", false)
}

function getSdrMode() {
  const mode = String(process.env.AI_SDR_MODE || "draft").trim().toLowerCase()
  return mode === "auto" ? "auto" : "draft"
}

/** Resolve modo efetivo: override por conversa > env global. */
function resolveSdrMode(modeOverride) {
  const o = String(modeOverride || "").trim().toLowerCase()
  if (o === "auto" || o === "draft") return o
  return getSdrMode()
}

function debounceMs() {
  const min = Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 60000)
  const max = Number(process.env.AI_SDR_DEBOUNCE_MAX_MS || 90000)
  const lo = Math.min(min, max)
  const hi = Math.max(min, max)
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

/** Janela de envio 08–21 America/Sao_Paulo. */
function isWithinSendWindow(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo",
      hour: "numeric",
      hour12: false,
    }).formatToParts(now)
    const hour = Number(parts.find((p) => p.type === "hour")?.value || 0)
    return hour >= 8 && hour < 21
  } catch {
    const h = now.getUTCHours() - 3
    const hour = (h + 24) % 24
    return hour >= 8 && hour < 21
  }
}

function nextSendWindowAt(now = new Date()) {
  // Reagenda para 08:00 BRT do mesmo dia ou do próximo.
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]))
  const hour = Number(parts.hour)
  let y = Number(parts.year)
  let m = Number(parts.month)
  let d = Number(parts.day)
  if (hour >= 21) {
    const dt = new Date(Date.UTC(y, m - 1, d + 1, 11, 0, 0)) // approx 08 BRT
    return dt
  }
  // Antes das 08h → hoje 08:00 BRT ≈ 11:00 UTC (sem DST BR)
  return new Date(Date.UTC(y, m - 1, d, 11, 0, 0))
}

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "")
}

function isVestoOfficialUser(userId) {
  return String(userId || "") === String(VESTO_USER_ID)
}

function isGroupOrBroadcast(remoteJid = "") {
  const jid = String(remoteJid || "").toLowerCase()
  return jid.includes("@g.us") || jid.includes("broadcast") || jid.includes("@newsletter")
}

module.exports = {
  VESTO_USER_ID,
  VESTO_ORG_ID,
  VESTO_INSTANCE_PHONE,
  SOURCE_ID,
  KIND,
  EXCLUDED_STAGES,
  EXCLUDED_TAGS,
  HUMAN_TAG,
  VIP_REVENUE,
  DISQUALIFY_REVENUE,
  INVITE_REVENUE,
  isSdrGloballyEnabled,
  getSdrMode,
  resolveSdrMode,
  debounceMs,
  isWithinSendWindow,
  nextSendWindowAt,
  normalizePhone,
  isVestoOfficialUser,
  isGroupOrBroadcast,
}

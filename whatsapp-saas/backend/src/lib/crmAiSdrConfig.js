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
/** Tags que desligam "Aceitar e continuar" (voltam para draft). */
const AUTO_OFF_TAGS = new Set(
  ["atendimento humano", "qualificado", "desqualificado"].map((s) => s.toLowerCase()),
)
const VIP_REVENUE = 60000
const DISQUALIFY_REVENUE = 10000
const INVITE_REVENUE = 20000

const ACTIVE_IDLE_MS = Number(process.env.AI_SDR_ACTIVE_IDLE_MS || 30 * 60 * 1000)
const AUTO_CONTINUE_MS = Number(process.env.AI_SDR_AUTO_CONTINUE_MS || 30 * 60 * 1000)
const DRAFT_REMIND_MS = Number(process.env.AI_SDR_DRAFT_REMIND_MS || 5 * 60 * 1000)
const ACTIVE_LOOP_MAX = Number(process.env.AI_SDR_ACTIVE_LOOP_MAX || 8)
const ACTIVE_LOOP_WINDOW_MS = Number(process.env.AI_SDR_ACTIVE_LOOP_WINDOW_MS || 15 * 60 * 1000)
const ACTIVE_TYPING_MIN_MS = Number(process.env.AI_SDR_ACTIVE_TYPING_MIN_MS || 3000)
const ACTIVE_TYPING_MAX_MS = Number(process.env.AI_SDR_ACTIVE_TYPING_MAX_MS || 10000)
// Janelas usam fim EXCLUSIVO (hour < END).
// "08–22" = até 22:59 → END=23. "Não madrugada" → ativo até 23:59 (END=24).
const ACTIVE_WINDOW_START = Number(process.env.AI_SDR_ACTIVE_WINDOW_START || 8)
const ACTIVE_WINDOW_END = Number(process.env.AI_SDR_ACTIVE_WINDOW_END || 24)
const PROACTIVE_WINDOW_START = Number(process.env.AI_SDR_PROACTIVE_WINDOW_START || 8)
const PROACTIVE_WINDOW_END = Number(process.env.AI_SDR_PROACTIVE_WINDOW_END || 22)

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

/**
 * Modo efetivo considerando "Aceitar e continuar" (autoContinueUntil).
 * Se o prazo expirou, cai no modeOverride / global.
 */
function resolveEffectiveSdrMode(state) {
  if (state?.autoContinueUntil && new Date(state.autoContinueUntil).getTime() > Date.now()) {
    return "auto"
  }
  return resolveSdrMode(state?.modeOverride)
}

function debounceMs() {
  const min = Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 60000)
  const max = Number(process.env.AI_SDR_DEBOUNCE_MAX_MS || 90000)
  const lo = Math.min(min, max)
  const hi = Math.max(min, max)
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

function getSaoPauloHour(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo",
      hour: "numeric",
      hour12: false,
    }).formatToParts(now)
    return Number(parts.find((p) => p.type === "hour")?.value || 0)
  } catch {
    const h = now.getUTCHours() - 3
    return (h + 24) % 24
  }
}

/** Janela proativa padrão 08–21 America/Sao_Paulo. */
function isWithinSendWindow(now = new Date()) {
  const hour = getSaoPauloHour(now)
  return hour >= PROACTIVE_WINDOW_START && hour < PROACTIVE_WINDOW_END
}

/** Janela para resposta a lead ativo (padrão 08–22). */
function isWithinActiveSendWindow(now = new Date()) {
  const hour = getSaoPauloHour(now)
  return hour >= ACTIVE_WINDOW_START && hour < ACTIVE_WINDOW_END
}

function nextSendWindowAt(now = new Date()) {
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
  if (hour >= PROACTIVE_WINDOW_END) {
    return new Date(Date.UTC(y, m - 1, d + 1, 11, 0, 0))
  }
  return new Date(Date.UTC(y, m - 1, d, 11, 0, 0))
}

function randomActiveTypingGapMs() {
  const lo = Math.min(ACTIVE_TYPING_MIN_MS, ACTIVE_TYPING_MAX_MS)
  const hi = Math.max(ACTIVE_TYPING_MIN_MS, ACTIVE_TYPING_MAX_MS)
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

function tagTriggersAutoOff(tagName) {
  const n = String(tagName || "")
    .trim()
    .toLowerCase()
  return AUTO_OFF_TAGS.has(n)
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
  AUTO_OFF_TAGS,
  VIP_REVENUE,
  DISQUALIFY_REVENUE,
  INVITE_REVENUE,
  ACTIVE_IDLE_MS,
  AUTO_CONTINUE_MS,
  DRAFT_REMIND_MS,
  ACTIVE_LOOP_MAX,
  ACTIVE_LOOP_WINDOW_MS,
  ACTIVE_TYPING_MIN_MS,
  ACTIVE_TYPING_MAX_MS,
  ACTIVE_WINDOW_START,
  ACTIVE_WINDOW_END,
  PROACTIVE_WINDOW_START,
  PROACTIVE_WINDOW_END,
  isSdrGloballyEnabled,
  getSdrMode,
  resolveSdrMode,
  resolveEffectiveSdrMode,
  debounceMs,
  getSaoPauloHour,
  isWithinSendWindow,
  isWithinActiveSendWindow,
  nextSendWindowAt,
  randomActiveTypingGapMs,
  tagTriggersAutoOff,
  normalizePhone,
  isVestoOfficialUser,
  isGroupOrBroadcast,
}

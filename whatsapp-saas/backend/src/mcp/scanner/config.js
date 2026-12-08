const DEFAULT_ALLOWED = ["vestocooficial@gmail.com"]

function parseCsvEnv(name, fallback = []) {
  const raw = String(process.env[name] || "").trim()
  if (!raw) return [...fallback]
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

function isScannerKillSwitchOff() {
  const raw = String(process.env.SCANNER_ENABLED ?? "true").toLowerCase()
  return raw === "0" || raw === "false" || raw === "no" || raw === "off"
}

function isScannerEnabled() {
  return !isScannerKillSwitchOff()
}

function scannerAllowedEmails() {
  return parseCsvEnv("SCANNER_ALLOWED_EMAILS", DEFAULT_ALLOWED)
}

function isScannerEmailAllowed(email) {
  const needle = String(email || "")
    .trim()
    .toLowerCase()
  if (!needle) return false
  return scannerAllowedEmails().includes(needle)
}

function scannerAudioDailyLimit() {
  const n = Number(process.env.SCANNER_AUDIO_DAILY_LIMIT || 100)
  if (!Number.isFinite(n) || n <= 0) return 100
  return Math.floor(n)
}

function scannerRateLimitPerMin() {
  const n = Number(process.env.SCANNER_RATE_LIMIT_PER_MIN || 60)
  if (!Number.isFinite(n) || n <= 0) return 60
  return Math.floor(n)
}

const MAX_OUTPUT_CHARS = 25000
const MAX_MESSAGE_CHARS = 1500
const TZ = "America/Sao_Paulo"

module.exports = {
  isScannerEnabled,
  isScannerKillSwitchOff,
  scannerAllowedEmails,
  isScannerEmailAllowed,
  scannerAudioDailyLimit,
  scannerRateLimitPerMin,
  MAX_OUTPUT_CHARS,
  MAX_MESSAGE_CHARS,
  TZ,
}

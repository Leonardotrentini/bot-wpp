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

/**
 * Contas que o scanner NÃO pode ler (teste/smoke/admin ou cliente que recusou auditoria).
 * Admin da allowlist acessa todas as demais. Sobrescreva com SCANNER_BLOCKED_ACCOUNT_IDS (CSV de User.id).
 */
const DEFAULT_BLOCKED_ACCOUNT_IDS = [
  "cmpwc84tj0009ra0phtrlb00y", // teste
  "cmq1o3ey0000orv0pvs08jg74", // Smoke Test
  "cmq1o5uee0004nj0pv9bdqcu1", // Smoke Test
  "cmp2jh7660002ni2mvq16enro", // Administrador
]

function scannerBlockedAccountIds() {
  const raw = String(process.env.SCANNER_BLOCKED_ACCOUNT_IDS ?? "").trim()
  if (!raw) return new Set(DEFAULT_BLOCKED_ACCOUNT_IDS)
  if (raw === "-" || raw.toLowerCase() === "none") return new Set()
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

function isAccountBlocked(accountId) {
  return scannerBlockedAccountIds().has(String(accountId || ""))
}

/**
 * Apelidos de conta → User.id. Ex.: "VESTO OFICIAL" é a conta LEONARDO.
 * SCANNER_ACCOUNT_ALIASES="vesto oficial=cmwehh...;outra=cm..."
 */
const DEFAULT_ACCOUNT_ALIASES = {
  "vesto oficial": "cmwehh3490rbpmt01rfyypirl",
  vesto: "cmwehh3490rbpmt01rfyypirl",
}

function normalizeAlias(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
}

function scannerAccountAliases() {
  const raw = String(process.env.SCANNER_ACCOUNT_ALIASES || "").trim()
  const map = new Map()
  for (const [k, v] of Object.entries(DEFAULT_ACCOUNT_ALIASES)) map.set(normalizeAlias(k), v)
  if (raw) {
    for (const pair of raw.split(";")) {
      const [k, v] = pair.split("=").map((s) => String(s || "").trim())
      if (k && v) map.set(normalizeAlias(k), v)
    }
  }
  return map
}

/**
 * Marcador (escrita) do scanner. Desligado por padrão: sem SCANNER_WRITE_ENABLED=true as tools
 * de marcação nem são registradas no MCP. Mesmo ligado, só escreve nas contas de SCANNER_WRITE_CONTAS
 * (CSV de User.id). "*" libera todas as contas visíveis ao scanner.
 */
function isScannerWriteEnabled() {
  const raw = String(process.env.SCANNER_WRITE_ENABLED ?? "false").toLowerCase().trim()
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on"
}

function scannerWriteAccountIds() {
  const raw = String(process.env.SCANNER_WRITE_CONTAS || "").trim()
  if (!raw) return new Set()
  return new Set(
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
}

function isScannerWriteAccountAllowed(accountId) {
  const ids = scannerWriteAccountIds()
  if (ids.has("*")) return true
  return ids.has(String(accountId || ""))
}

/**
 * Critério de "lead qualificado" por conta: mínimo de respostas do lead depois da 1ª resposta nossa.
 * Padrão 2. SCANNER_QUALIFICADO_MIN_RESPOSTAS="2" (global) ou "padrao=2;cmabc...=3" (por conta).
 */
function scannerQualificadoMinRespostas(accountId) {
  const raw = String(process.env.SCANNER_QUALIFICADO_MIN_RESPOSTAS || "").trim()
  let fallback = 2
  if (!raw) return fallback
  if (/^\d+$/.test(raw)) return Math.max(1, Number(raw))
  for (const pair of raw.split(";")) {
    const [k, v] = pair.split("=").map((s) => String(s || "").trim())
    const n = Number(v)
    if (!k || !Number.isFinite(n) || n < 1) continue
    if (k === String(accountId)) return Math.floor(n)
    if (k === "padrao" || k === "default") fallback = Math.floor(n)
  }
  return fallback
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
  scannerBlockedAccountIds,
  isAccountBlocked,
  scannerAccountAliases,
  normalizeAlias,
  isScannerWriteEnabled,
  scannerWriteAccountIds,
  isScannerWriteAccountAllowed,
  scannerQualificadoMinRespostas,
  MAX_OUTPUT_CHARS,
  MAX_MESSAGE_CHARS,
  TZ,
}

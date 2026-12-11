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

// ------------------------------------------------------------ escrita (marcações)

function envFlag(name, fallback = false) {
  const raw = String(process.env[name] ?? "").trim().toLowerCase()
  if (!raw) return fallback
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on"
}

/** Trava global das ferramentas de escrita (default false). */
function isScannerWriteEnabled() {
  return envFlag("SCANNER_WRITE_ENABLED", false)
}

/** Valores de SCANNER_WRITE_CONTAS que liberam todas as contas legíveis. */
const WRITE_ALL_TOKENS = new Set(["*", "todas", "todos", "all"])

/** Ids de conta (User.id) liberados para escrita. CSV. Vazio = nenhuma. "*" / "todas" = todas. */
function scannerWriteContas() {
  const raw = String(process.env.SCANNER_WRITE_CONTAS || "").trim()
  if (!raw) return []
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** true quando SCANNER_WRITE_CONTAS libera todas as contas ("*" ou "todas"). */
function isScannerWriteAllContas() {
  return scannerWriteContas().some((s) => WRITE_ALL_TOKENS.has(s.toLowerCase()))
}

/**
 * Verifica a trava de escrita para uma conta.
 * Retorna { ok: true } ou { ok: false, erro }.
 * Blocklist (SCANNER_BLOCKED_ACCOUNT_IDS) fica SEMPRE fora, inclusive com "*".
 */
function checkScannerWriteAllowed(accountId) {
  if (!isScannerWriteEnabled()) {
    return {
      ok: false,
      erro: "Escrita do Scanner desligada (SCANNER_WRITE_ENABLED != true). Nada foi feito.",
    }
  }
  if (!accountId) {
    return { ok: false, erro: "Conta não informada — escrita recusada. Nada foi feito." }
  }
  if (isAccountBlocked(accountId)) {
    return { ok: false, erro: "scanner bloqueado para esta conta — escrita recusada. Nada foi feito." }
  }
  if (isScannerWriteAllContas()) return { ok: true }
  if (!scannerWriteContas().includes(String(accountId))) {
    return {
      ok: false,
      erro: `Conta ${accountId} não está em SCANNER_WRITE_CONTAS — escrita recusada. Nada foi feito.`,
    }
  }
  return { ok: true }
}

/**
 * Textos padrão de anúncio de clique para WhatsApp (mensagem pré-preenchida da Meta).
 * Comparação normalizada (sem acento/pontuação, minúsculas, "começa com").
 */
const DEFAULT_TEXTOS_ANUNCIO = [
  "ola tenho interesse e queria mais informacoes",
  "ola tenho interesse e gostaria de mais informacoes",
  "tenho interesse e queria mais informacoes",
  "ola pode me dar mais informacoes sobre isso",
  "ola quero saber mais",
  "ola gostaria de saber mais",
  "quero mais informacoes",
  "gostaria de mais informacoes",
]

const DEFAULT_CONTA_CONFIG = Object.freeze({
  /** Qualificado: lead respondeu ≥ N vezes depois da 1ª resposta do atendente. */
  qualificado_min_respostas_lead: 2,
  /** Textos extras de anúncio (somados aos padrão). */
  textos_anuncio: [],
})

/**
 * Config por conta via SCANNER_CONTA_CONFIG (JSON):
 *   {"<contaId>": {"qualificado_min_respostas_lead": 3, "textos_anuncio": ["Oi! Vi o anúncio..."]}}
 */
function scannerContaConfig(accountId) {
  let all = {}
  const raw = String(process.env.SCANNER_CONTA_CONFIG || "").trim()
  if (raw) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) all = parsed
    } catch (err) {
      console.warn("[mcp-scanner] SCANNER_CONTA_CONFIG inválido:", err?.message || err)
    }
  }
  const own = all[String(accountId)] && typeof all[String(accountId)] === "object" ? all[String(accountId)] : {}
  const min = Number(own.qualificado_min_respostas_lead)
  return {
    qualificado_min_respostas_lead:
      Number.isFinite(min) && min >= 1 ? Math.floor(min) : DEFAULT_CONTA_CONFIG.qualificado_min_respostas_lead,
    textos_anuncio: [
      ...DEFAULT_TEXTOS_ANUNCIO,
      ...(Array.isArray(own.textos_anuncio) ? own.textos_anuncio.map(String) : []),
    ],
    personalizado: Object.keys(own).length > 0,
  }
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
  scannerWriteContas,
  isScannerWriteAllContas,
  checkScannerWriteAllowed,
  scannerContaConfig,
  DEFAULT_TEXTOS_ANUNCIO,
  DEFAULT_CONTA_CONFIG,
  MAX_OUTPUT_CHARS,
  MAX_MESSAGE_CHARS,
  TZ,
}

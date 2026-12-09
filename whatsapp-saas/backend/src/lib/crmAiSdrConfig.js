/**
 * Gates e constantes do Agente SDR Vesto v2 — só VESTO OFICIAL.
 */

const VESTO_USER_ID = process.env.AI_SDR_USER_ID || process.env.LEAD_ALERT_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const VESTO_ORG_ID = process.env.AI_SDR_ORG_ID || process.env.IG_TOOL_ALLOWED_ORG_ID || "cmwehh30r0rbomt01nbgz19zm"
const VESTO_INSTANCE_PHONE = String(process.env.AI_SDR_INSTANCE_PHONE || "554599061907").replace(/\D/g, "")
const SOURCE_ID = "sdr:vesto"
const KIND = "ai_sdr"
const KIND_FU = "ai_sdr_fu"

const LEO_ALERT_PHONE = String(process.env.AI_SDR_LEO_PHONE || process.env.LEAD_ALERT_TO || "5545999049134").replace(/\D/g, "")
/** Em testes, AI_SDR_RAUL_PHONE pode apontar para o número interno (não o Raul real). */
const RAUL_PHONE = String(process.env.AI_SDR_RAUL_PHONE || "5548996928657").replace(/\D/g, "")
const CRM_PUBLIC_BASE = String(process.env.FRONTEND_URL || process.env.APP_PUBLIC_URL || "https://vestogroup.up.railway.app").replace(/\/$/, "")

/** Bloqueio fixo — Lania + números internos (nunca pipeline / nunca atuar). */
const DEFAULT_BLOCKED =
  "5585987530915,5545999061907,554599061907,5545999049134"
const BLOCKED_PHONES = new Set(
  String(process.env.AI_SDR_BLOCKED_PHONES || DEFAULT_BLOCKED)
    .split(/[,;\s]+/)
    .map((p) => p.replace(/\D/g, ""))
    .filter((p) => p.length >= 10),
)

const EXCLUDED_STAGES = new Set(
  [
    "reunião realizada",
    "reuniao realizada",
    "fechado",
    "descarte",
    "agendado",
    "consultoria (downsell)",
    "consultoria",
  ].map((s) => s.toLowerCase()),
)

const EXCLUDED_TAGS = new Set(
  [
    "auto-resposta",
    "auto resposta",
    "atendimento humano",
    "base antiga",
    "lista/broadcast",
    "lista",
    "broadcast",
    "passado pro raul",
    "desqualificado",
    "enviar pro raul",
  ].map((s) => s.toLowerCase()),
)

/** Tags que bloqueiam cadência / mensagem proativa (FU). */
const PROACTIVE_EXCLUDED_TAGS = new Set(
  ["base antiga", "desqualificado", "passado pro raul", "enviar pro raul"].map((s) => s.toLowerCase()),
)

/** Etapas que bloqueiam cadência / mensagem proativa. */
const PROACTIVE_EXCLUDED_STAGES = new Set(
  ["descarte", "consultoria (downsell)", "consultoria", "agendado", "fechado"].map((s) => s.toLowerCase()),
)

/** Lead sem mensagem inbound há mais que isto → sem FU/proativo. */
const PROACTIVE_MAX_LEAD_SILENCE_MS = Number(process.env.AI_SDR_PROACTIVE_MAX_SILENCE_MS || 30 * 24 * 3600_000)

const HUMAN_TAG = "ATENDIMENTO HUMANO"
/** Tags que desligam o SDR nesta conversa (override draft / enabled=false). */
const AUTO_OFF_TAGS = new Set(
  ["atendimento humano", "desqualificado", "passado pro raul", "enviar pro raul"].map((s) => s.toLowerCase()),
)

/** Fluxos a silenciar onde o SDR está ativo (por conversa). Nomes casam por includes. */
const SDR_ACTIVE_SUPPRESS_FLOWS = [
  "BOAS VINDAS",
  "QUALIFICANDO",
  "FU RECEPÇÃO 1",
  "FU RECEPÇÃO 2",
  "FU RECEPÇÃO 3",
  "FU QUALIFICANDO 1",
  "FU QUALIFICANDO 2",
  "FU QUALIFICANDO 3",
  "FU QUALIFICANDO 4",
  "FU AGENDANDO 1",
  "FU AGENDANDO 2",
  "FU AGENDANDO 3",
]

/** Fluxos a pausar na virada auto FULL (não excluir). Cutover parcial NÃO pausa. */
const FLOWS_TO_PAUSE_ON_AUTO = [
  "BOAS VINDAS",
  "QUALIFICANDO",
  "FU RECEPÇÃO 1",
  "FU RECEPÇÃO 2",
  "FU RECEPÇÃO 3",
  "FU QUALIFICANDO 1",
]

/** Tag manual do Leo → pacote Raul sem avisar o lead. */
const ENVIAR_PRO_RAUL_TAG_ID = String(process.env.AI_SDR_ENVIAR_PRO_RAUL_TAG_ID || "cmxdp312e08rsnw02llbf2c3m")
const ENVIAR_PRO_RAUL_TAG_NAME = "ENVIAR PRO RAUL"

const VIP_REVENUE = Number(process.env.AI_SDR_VIP_REVENUE || 60000)
/** Abaixo disso → downsell manual (aviso Leo). */
const DISQUALIFY_REVENUE = Number(process.env.AI_SDR_MIN_PLAN_REVENUE || 15000)
const INVITE_REVENUE = Number(process.env.AI_SDR_MIN_PLAN_REVENUE || 15000)
/** Faixa tier2 (R$1397); vazio = desativado. */
const PRICE_TIER2_MIN_REVENUE = (() => {
  const raw = process.env.PRICE_TIER2_MIN_REVENUE
  if (raw == null || String(raw).trim() === "") return null
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : null
})()

const ACTIVE_IDLE_MS = Number(process.env.AI_SDR_ACTIVE_IDLE_MS || 30 * 60 * 1000)
/** 0 = IA ativa permanente (sem expiração). Legacy: 30 min. */
const AUTO_CONTINUE_MS = Number(process.env.AI_SDR_AUTO_CONTINUE_MS || 0)
const IG_STRONG_FOLLOWERS = Number(process.env.AI_SDR_IG_STRONG_FOLLOWERS || 10000)
const DRAFT_REMIND_MS = Number(process.env.AI_SDR_DRAFT_REMIND_MS || 5 * 60 * 1000)
const ACTIVE_LOOP_MAX = Number(process.env.AI_SDR_ACTIVE_LOOP_MAX || 8)
const ACTIVE_LOOP_WINDOW_MS = Number(process.env.AI_SDR_ACTIVE_LOOP_WINDOW_MS || 15 * 60 * 1000)
const ACTIVE_TYPING_MIN_MS = Number(process.env.AI_SDR_ACTIVE_TYPING_MIN_MS || 2000)
const ACTIVE_TYPING_MAX_MS = Number(process.env.AI_SDR_ACTIVE_TYPING_MAX_MS || 4000)

// Respostas a lead: 24h (sempre). Proativo/FU: 08–23 (END exclusivo → até 22:59).
const ACTIVE_WINDOW_START = Number(process.env.AI_SDR_ACTIVE_WINDOW_START || 0)
const ACTIVE_WINDOW_END = Number(process.env.AI_SDR_ACTIVE_WINDOW_END || 24)
const PROACTIVE_WINDOW_START = Number(process.env.AI_SDR_PROACTIVE_WINDOW_START || 8)
const PROACTIVE_WINDOW_END = Number(process.env.AI_SDR_PROACTIVE_WINDOW_END || 23)

const RAUL_CALL_HOURS = String(process.env.RAUL_CALL_HOURS || "mon-fri:09-19;sat:09-12")
const RAUL_REMIND_MS = Number(process.env.AI_SDR_RAUL_REMIND_MS || 30 * 60 * 1000)
const FU1_MIN_MS = Number(process.env.AI_SDR_FU1_MIN_MS || 10 * 60 * 1000)
const FU1_MAX_MS = Number(process.env.AI_SDR_FU1_MAX_MS || 15 * 60 * 1000)
const PROACTIVE_GAP_MS = Number(process.env.AI_SDR_PROACTIVE_GAP_MS || 45_000)

/** 1º contato proativo no pipeline: 09–20 SP, máx. 20/dia, gap 45s. */
const PIPELINE_WINDOW_START = Number(process.env.AI_SDR_PIPELINE_WINDOW_START || 9)
const PIPELINE_WINDOW_END = Number(process.env.AI_SDR_PIPELINE_WINDOW_END || 20)
const PIPELINE_MAX_PER_DAY = Number(process.env.AI_SDR_PIPELINE_MAX_PER_DAY || 20)
const PIPELINE_GAP_MS = Number(process.env.AI_SDR_PIPELINE_GAP_MS || PROACTIVE_GAP_MS)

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

/**
 * Cutover parcial: ISO date. SDR auto só em conversas criadas DEPOIS deste instante.
 * BOAS VINDAS / QUALIFICANDO também não disparam nessas conversas novas.
 * Vazio = desligado (comportamento atual).
 */
function getSdrCutoverAfter() {
  const raw = String(process.env.AI_SDR_CUTOVER_AFTER || "").trim()
  if (!raw) return null
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return null
  return d
}

/** true = conversa elegível ao SDR pós-cutover (ou cutover desligado). */
function conversationIsPostCutover(conversation) {
  const after = getSdrCutoverAfter()
  if (!after) return true
  const created = conversation?.createdAt ? new Date(conversation.createdAt) : null
  if (!created || Number.isNaN(created.getTime())) return false
  return created.getTime() >= after.getTime()
}

/** Fluxos de recepção a silenciar em conversas pós-cutover (legado). */
const CUTOVER_SUPPRESS_FLOWS = ["BOAS VINDAS", "QUALIFICANDO"]

function flowNameInList(flowName, list) {
  const n = String(flowName || "").toLowerCase()
  return (list || []).some((t) => {
    const tLow = String(t || "").toLowerCase()
    return n === tLow || n.includes(tLow)
  })
}

function shouldSuppressFlowForCutover(flowName, conversation) {
  const after = getSdrCutoverAfter()
  if (!after) return false
  if (!conversationIsPostCutover(conversation)) return false
  return flowNameInList(flowName, CUTOVER_SUPPRESS_FLOWS)
}

/**
 * Silencia fluxos antigos onde o SDR está ativo nesta conversa.
 * Ativo = global auto (ou modeOverride auto) + sem ATENDIMENTO HUMANO / tags excluídas / grupo.
 * Contatos fora do SDR (HUMANO etc.) continuam com os fluxos.
 */
function shouldSuppressFlowForSdr(flowName, conversation, { effectiveMode } = {}) {
  if (!isSdrGloballyEnabled()) return false
  // SDR só roda na conta Vesto: nunca silenciar fluxos de outras contas.
  if (!isVestoOfficialUser(conversation?.userId)) return false
  if (!flowNameInList(flowName, SDR_ACTIVE_SUPPRESS_FLOWS)) return false
  if (isGroupOrBroadcast(conversation?.remoteJid)) return false
  const tags = (conversation?.contact?.tags || []).map((t) => String(t.tag?.name || "").toLowerCase())
  if (tags.some((t) => t === HUMAN_TAG.toLowerCase() || isExcludedTagName(t) || EXCLUDED_TAGS.has(t))) {
    return false
  }
  if (phoneMatchesBlocked(conversation?.remoteJid) || phoneMatchesBlocked(conversation?.contact?.phone)) {
    return false
  }
  const mode = effectiveMode || resolveEffectiveSdrMode(conversation?.sdrState || null)
  // Se modeOverride=draft explícito nesta conversa → SDR off → fluxos antigos seguem
  if (String(conversation?.sdrState?.modeOverride || "").toLowerCase() === "draft") return false
  if (conversation?.sdrState?.enabled === false) return false
  return mode === "auto"
}

function resolveSdrMode(modeOverride) {
  const o = String(modeOverride || "").trim().toLowerCase()
  if (o === "auto" || o === "draft") return o
  return getSdrMode()
}

/**
 * Precedência: autoContinueUntil futuro → auto; modeOverride auto/draft → esse;
 * senão AI_SDR_MODE global. IA ativa permanente = modeOverride=auto sem until.
 */
function resolveEffectiveSdrMode(state) {
  if (state?.autoContinueUntil && new Date(state.autoContinueUntil).getTime() > Date.now()) {
    return "auto"
  }
  const o = String(state?.modeOverride || "").trim().toLowerCase()
  if (o === "auto") return "auto"
  if (o === "draft") return "draft"
  return getSdrMode()
}

/** Debounce curto v2: 15–20s (juntar msgs picadas). */
function debounceMs() {
  const st = settingsGet()
  const min = Number(st["formato.debounceMinSeg"]) * 1000 || Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 15000)
  const max = Number(st["formato.debounceMaxSeg"]) * 1000 || Number(process.env.AI_SDR_DEBOUNCE_MAX_MS || 20000)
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
    let hour = Number(parts.find((p) => p.type === "hour")?.value || 0)
    if (hour === 24) hour = 0
    return hour
  } catch {
    const h = now.getUTCHours() - 3
    return (h + 24) % 24
  }
}

function getSaoPauloWeekday(now = new Date()) {
  try {
    const wd = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo",
      weekday: "short",
    }).format(now)
    return String(wd || "").toLowerCase().slice(0, 3)
  } catch {
    return ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][now.getUTCDay()]
  }
}

/** Configuração editável (painel). Carregada sob demanda para evitar ciclo de require. */
function sdrSettings() {
  return require("./crmAiSdrSettings").get()
}

/** Janela proativa / FU (padrão 08–23 America/Sao_Paulo; editável no painel). */
function proactiveWindow() {
  const s = sdrSettings()
  return { start: s["horarios.proativoInicio"], end: s["horarios.proativoFim"] }
}

/** Janela proativa / FU: 08–23 America/Sao_Paulo. */
function isWithinSendWindow(now = new Date()) {
  const hour = getSaoPauloHour(now)
  const win = proactiveWindow()
  return hour >= win.start && hour < win.end
}

/** Respostas a lead ativo: 24h (madrugada inclusive). */
function isWithinActiveSendWindow(now = new Date()) {
  if (ACTIVE_WINDOW_START === 0 && ACTIVE_WINDOW_END === 24) return true
  const hour = getSaoPauloHour(now)
  return hour >= ACTIVE_WINDOW_START && hour < ACTIVE_WINDOW_END
}

/** Próximo 08:00 America/Sao_Paulo (BRT -03). */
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
  let y = Number(parts.year)
  let m = Number(parts.month)
  let d = Number(parts.day)
  const hour = Number(parts.hour)
  const win = proactiveWindow()
  // Se ainda não abriu hoje (< 08h), hoje 08:00; senão (≥23h ou fora) → amanhã 08:00
  if (hour >= win.end || hour >= 23) {
    const next = new Date(Date.UTC(y, m - 1, d + 1))
    y = next.getUTCFullYear()
    m = next.getUTCMonth() + 1
    d = next.getUTCDate()
  } else if (hour >= win.start) {
    // dentro da janela — não deveria chamar; se chamar, mantém "agora+1min" via clamp
    return new Date(now.getTime() + 60_000)
  }
  // 08:00 SP = 11:00 UTC (BRT)
  return new Date(Date.UTC(y, m - 1, d, win.start + 3, 0, 0))
}

/** Clamp horário proativo: se cair fora 08–23, empurra para 08h do próximo dia útil SP. */
function clampProactiveAt(date) {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return nextSendWindowAt()
  if (isWithinSendWindow(d)) return d
  const hour = getSaoPauloHour(d)
  const win = proactiveWindow()
  if (hour < win.start) {
    // mesmo dia às 08h
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
    const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]))
    return new Date(
      Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), win.start + 3, 0, 0),
    )
  }
  return nextSendWindowAt(d)
}

function isWithinPipelineSendWindow(now = new Date()) {
  const hour = getSaoPauloHour(now)
  return hour >= PIPELINE_WINDOW_START && hour < PIPELINE_WINDOW_END
}

function randomActiveTypingGapMs() {
  const st = settingsGet()
  const min = Number(st["formato.intervaloMinSeg"]) * 1000
  const max = Number(st["formato.intervaloMaxSeg"]) * 1000
  const a = Number.isFinite(min) ? min : ACTIVE_TYPING_MIN_MS
  const b = Number.isFinite(max) ? max : ACTIVE_TYPING_MAX_MS
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

function randomFu1DelayMs() {
  return require("./crmAiSdrSettings").randomFu1DelayMs()
}

/** Configuração do painel (cai nos valores deste arquivo se o módulo ainda não carregou). */
function settingsGet() {
  try {
    return require("./crmAiSdrSettings").get()
  } catch {
    return {}
  }
}
function listFromSettings(key) {
  const v = settingsGet()[key]
  return Array.isArray(v) ? v : null
}
const matchesList = (name, list) => require("./crmAiSdrSettings").matchesList(name, list)

/** Tags que, ao serem colocadas, desligam o SDR na conversa (painel: Onde atua). */
function tagTriggersAutoOff(tagName) {
  const n = String(tagName || "")
    .trim()
    .toLowerCase()
  const list = listFromSettings("onde.tagsDesligam")
  if (list) return matchesList(n, list)
  return AUTO_OFF_TAGS.has(n)
}

/** Telefones bloqueados = AI_SDR_BLOCKED_PHONES (env) + lista do painel. */
function blockedPhones() {
  const extra = (listFromSettings("onde.telefonesBloqueados") || []).map((p) => normalizePhone(p)).filter(Boolean)
  return [...new Set([...BLOCKED_PHONES, ...extra])]
}

/**
 * Números do Leo: o do ambiente + o do painel (Agenda), este só se estiver em INTERNAL_NOTIFY_NUMBERS
 * (o painel nunca libera um número fora da lista de números internos).
 */
function leoPhones() {
  const out = [normalizePhone(LEO_ALERT_PHONE)]
  const panel = normalizePhone(settingsGet()["agenda.telefoneLeo"])
  if (panel && panel !== out[0]) {
    try {
      if (require("./internalNotify").isInternalNotifyPhone(panel)) out.push(panel)
    } catch {
      /* sem lista interna: ignora o número do painel */
    }
  }
  return out.filter(Boolean)
}

/** Dias sem mensagem do lead para parar o follow-up (painel). */
function proactiveMaxSilenceMs() {
  const d = Number(settingsGet()["onde.diasSemMensagem"])
  return Number.isFinite(d) && d > 0 ? d * 24 * 3600_000 : PROACTIVE_MAX_LEAD_SILENCE_MS
}

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "")
}

function phoneMatchesBlocked(phoneOrJid) {
  const digits = normalizePhone(phoneOrJid)
  if (!digits) return false
  for (const blocked of blockedPhones()) {
    if (digits === blocked || digits.endsWith(blocked) || blocked.endsWith(digits.slice(-10))) return true
  }
  return false
}

function isExcludedTagName(tagName) {
  const n = String(tagName || "")
    .trim()
    .toLowerCase()
  if (!n) return false
  const list = listFromSettings("onde.tagsBloqueiamFu")
  if (list) return matchesList(n, list)
  if (EXCLUDED_TAGS.has(n)) return true
  if (n.includes("base antiga")) return true
  if (n.includes("broadcast") || n.includes("lista/")) return true
  if (n.includes("auto-resposta") || n.includes("auto resposta")) return true
  if (n.includes("desqualificado")) return true
  if (n.includes("passado pro raul")) return true
  if (n.includes("enviar pro raul")) return true
  return false
}

function isProactiveExcludedTagName(tagName) {
  const n = String(tagName || "")
    .trim()
    .toLowerCase()
  if (!n) return false
  const list = listFromSettings("onde.tagsBloqueiamFu")
  if (list) return matchesList(n, list)
  if (PROACTIVE_EXCLUDED_TAGS.has(n)) return true
  if (n.includes("base antiga")) return true
  if (n.includes("desqualificado")) return true
  if (n.includes("passado pro raul")) return true
  if (n.includes("enviar pro raul")) return true
  return false
}

function isProactiveExcludedStageName(stageName) {
  const n = String(stageName || "")
    .trim()
    .toLowerCase()
  if (!n) return false
  const list = listFromSettings("onde.etapasBloqueiamFu")
  if (list) return matchesList(n, list)
  if (PROACTIVE_EXCLUDED_STAGES.has(n)) return true
  if (n.includes("descarte")) return true
  if (n.includes("consultoria")) return true
  if (n === "agendado" || n.startsWith("agendado ")) return true
  if (n === "fechado" || n.startsWith("fechado ")) return true
  return false
}

function isVestoOfficialUser(userId) {
  return String(userId || "") === String(VESTO_USER_ID)
}

function isGroupOrBroadcast(remoteJid = "") {
  const jid = String(remoteJid || "").toLowerCase()
  return jid.includes("@g.us") || jid.includes("broadcast") || jid.includes("@newsletter")
}

function conversationCrmUrl(conversationId) {
  return `${CRM_PUBLIC_BASE}/dashboard/chat?c=${encodeURIComponent(conversationId)}`
}

/** Raul em horário de ligação? */
function isWithinRaulCallHours(now = new Date()) {
  const hour = getSaoPauloHour(now)
  const wd = getSaoPauloWeekday(now)
  if (wd === "sun") return false
  const s = sdrSettings()
  if (wd === "sat") return hour >= s["horarios.raulSabInicio"] && hour < s["horarios.raulSabFim"]
  if (["mon", "tue", "wed", "thu", "fri"].includes(wd)) {
    return hour >= s["horarios.raulSemanaInicio"] && hour < s["horarios.raulSemanaFim"]
  }
  return false
}

module.exports = {
  VESTO_USER_ID,
  VESTO_ORG_ID,
  VESTO_INSTANCE_PHONE,
  SOURCE_ID,
  KIND,
  KIND_FU,
  LEO_ALERT_PHONE,
  RAUL_PHONE,
  CRM_PUBLIC_BASE,
  BLOCKED_PHONES,
  EXCLUDED_STAGES,
  EXCLUDED_TAGS,
  PROACTIVE_EXCLUDED_TAGS,
  PROACTIVE_EXCLUDED_STAGES,
  PROACTIVE_MAX_LEAD_SILENCE_MS,
  HUMAN_TAG,
  AUTO_OFF_TAGS,
  SDR_ACTIVE_SUPPRESS_FLOWS,
  FLOWS_TO_PAUSE_ON_AUTO,
  ENVIAR_PRO_RAUL_TAG_ID,
  ENVIAR_PRO_RAUL_TAG_NAME,
  VIP_REVENUE,
  DISQUALIFY_REVENUE,
  INVITE_REVENUE,
  PRICE_TIER2_MIN_REVENUE,
  ACTIVE_IDLE_MS,
  AUTO_CONTINUE_MS,
  IG_STRONG_FOLLOWERS,
  DRAFT_REMIND_MS,
  ACTIVE_LOOP_MAX,
  ACTIVE_LOOP_WINDOW_MS,
  ACTIVE_TYPING_MIN_MS,
  ACTIVE_TYPING_MAX_MS,
  ACTIVE_WINDOW_START,
  ACTIVE_WINDOW_END,
  PROACTIVE_WINDOW_START,
  PROACTIVE_WINDOW_END,
  PIPELINE_WINDOW_START,
  PIPELINE_WINDOW_END,
  PIPELINE_MAX_PER_DAY,
  PIPELINE_GAP_MS,
  RAUL_CALL_HOURS,
  RAUL_REMIND_MS,
  FU1_MIN_MS,
  FU1_MAX_MS,
  PROACTIVE_GAP_MS,
  isSdrGloballyEnabled,
  getSdrMode,
  getSdrCutoverAfter,
  conversationIsPostCutover,
  shouldSuppressFlowForCutover,
  shouldSuppressFlowForSdr,
  CUTOVER_SUPPRESS_FLOWS,
  flowNameInList,
  resolveSdrMode,
  resolveEffectiveSdrMode,
  debounceMs,
  getSaoPauloHour,
  getSaoPauloWeekday,
  isWithinSendWindow,
  isWithinActiveSendWindow,
  isWithinPipelineSendWindow,
  nextSendWindowAt,
  clampProactiveAt,
  randomActiveTypingGapMs,
  blockedPhones,
  proactiveMaxSilenceMs,
  leoPhones,
  randomFu1DelayMs,
  tagTriggersAutoOff,
  normalizePhone,
  phoneMatchesBlocked,
  isExcludedTagName,
  isProactiveExcludedTagName,
  isProactiveExcludedStageName,
  isVestoOfficialUser,
  isGroupOrBroadcast,
  conversationCrmUrl,
  isWithinRaulCallHours,
}

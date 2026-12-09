/**
 * Portão do soft-restart do detector de sessão travada (zombie upsert-silence).
 *
 * Histórico (09/12/2026): o detector reiniciava contas só porque ficaram em silêncio
 * (ninguém mandou mensagem — madrugada, por exemplo). O modo sombra mostrou reinícios
 * sem nenhuma mensagem perdida (Vesto 09:22 e 10:52), e a Baseset levou ~3 reinícios
 * por dia até o WhatsApp derrubar a sessão (401). Reiniciar sem necessidade é o que
 * desestabiliza o número.
 *
 * Regra: só reinicia com PROVA.
 *   1. Evolution com histórico (sombra legível):
 *      - faltam mensagens recebidas no CRM (evidence=true)  → reinicia
 *      - nada faltando (evidence=false)                       → NÃO reinicia
 *   2. Evolution sem histórico (sombra cega / indisponível):
 *      - sonda de socket falha (timeout / Connection Closed)  → reinicia
 *      - madrugada (00h–07h BRT): silêncio é normal           → NÃO reinicia
 *      - já houve reinício hoje                                → NÃO reinicia
 *      - senão                                                 → reinicia (no máx. 1/dia)
 *
 * Kill switch: ZOMBIE_RESTART_REQUIRE_PROOF=false volta ao comportamento antigo.
 */

const QUIET_START_HOUR = Number(process.env.ZOMBIE_QUIET_START_HOUR_BRT ?? 0)
const QUIET_END_HOUR = Number(process.env.ZOMBIE_QUIET_END_HOUR_BRT ?? 7)
const BLIND_MAX_PER_DAY = Number(process.env.ZOMBIE_BLIND_RESTART_MAX_PER_DAY ?? 1)
const SOCKET_PROBE_TIMEOUT_MS = Number(process.env.ZOMBIE_GATE_PROBE_TIMEOUT_MS ?? 10000)
/** Depois de decidir NÃO reiniciar, não reavalia a mesma conta por este tempo. */
const SKIP_COOLDOWN_MS = Number(process.env.ZOMBIE_GATE_SKIP_COOLDOWN_MS ?? 30 * 60 * 1000)

const skipUntil = new Map()

function requireProofEnabled() {
  return String(process.env.ZOMBIE_RESTART_REQUIRE_PROOF ?? "true").toLowerCase() !== "false"
}

function brtHour(nowMs = Date.now()) {
  return new Date(nowMs - 3 * 3600e3).getUTCHours()
}

function isQuietHour(hour) {
  if (QUIET_START_HOUR <= QUIET_END_HOUR) return hour >= QUIET_START_HOUR && hour < QUIET_END_HOUR
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR
}

/**
 * Decisão pura (testável). socket: "alive" | "dead" | "unknown" | null (não sondado).
 * @returns {{ restart: boolean, reason: string }}
 */
function decideZombieRestart({ shadow, socket = null, restartsToday = 0, hourBrt, requireProof = true }) {
  if (!requireProof) return { restart: true, reason: "legacy_no_gate" }
  const evidence = shadow && !shadow.error ? shadow.evidence : null
  if (evidence === true) return { restart: true, reason: "store_missing_messages" }
  if (evidence === false) return { restart: false, reason: "store_ok_no_loss" }
  if (socket === "dead") return { restart: true, reason: "socket_dead" }
  if (isQuietHour(hourBrt)) return { restart: false, reason: "quiet_hours" }
  if (restartsToday >= BLIND_MAX_PER_DAY) return { restart: false, reason: "blind_daily_cap" }
  return { restart: true, reason: "blind_once_per_day" }
}

/** Sonda leve do socket. Número inexistente (DDD 00): nunca vem do cache, sempre passa pelo socket. */
async function probeSocket(checkWhatsappNumbers, instanceName) {
  if (typeof checkWhatsappNumbers !== "function") return "unknown"
  try {
    await Promise.race([
      checkWhatsappNumbers(instanceName, ["5500000000000"], { timeoutMs: SOCKET_PROBE_TIMEOUT_MS }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("probe_timeout")), SOCKET_PROBE_TIMEOUT_MS + 200)),
    ])
    return "alive"
  } catch (err) {
    const msg = String(err?.message || err).toLowerCase()
    const status = Number(err?.status || 0)
    if (msg.includes("probe_timeout") || msg.includes("não respondeu a tempo")) return "dead"
    if (msg.includes("connection closed") || status === 428) return "dead"
    if (msg.includes("not connected")) return "dead"
    return "unknown"
  }
}

function inSkipCooldown(instanceName, nowMs = Date.now()) {
  const until = skipUntil.get(instanceName) || 0
  return until > nowMs
}

function markSkipped(instanceName, nowMs = Date.now()) {
  skipUntil.set(instanceName, nowMs + SKIP_COOLDOWN_MS)
}

/** Avalia o portão; só sonda o socket quando a sombra não decide sozinha. */
async function evaluateZombieRestartGate({ shadow, instanceName, checkWhatsappNumbers, nowMs = Date.now() }) {
  const requireProof = requireProofEnabled()
  const hourBrt = brtHour(nowMs)
  const restartsToday = Number(shadow?.restartsTodayBrt) || 0
  const evidence = shadow && !shadow.error ? shadow.evidence : null
  let socket = null
  if (requireProof && evidence !== true && evidence !== false) {
    socket = await probeSocket(checkWhatsappNumbers, instanceName)
  }
  const decision = decideZombieRestart({ shadow, socket, restartsToday, hourBrt, requireProof })
  return { ...decision, socket, hourBrt, restartsToday, requireProof }
}

function _resetGateState() {
  skipUntil.clear()
}

module.exports = {
  decideZombieRestart,
  evaluateZombieRestartGate,
  probeSocket,
  inSkipCooldown,
  markSkipped,
  isQuietHour,
  brtHour,
  _resetGateState,
}

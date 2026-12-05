/**
 * Health real da sync WhatsApp além do state "open" da Evolution.
 *
 * Problema: sessão Baileys zombie reporta open, mas para de emitir MESSAGES_UPSERT.
 *
 * Padrão (híbrido / always-on):
 * - Silêncio quieto (sem baseline de tráfego) → NÃO é bug (limpa STALE falso)
 * - Prova DURA = só sonda de socket (WHATSAPP_PROBE_AS_HARD_PROOF) → soft-restart SEM logout
 * - mutual_freeze / empty_store / chat_activity → só evento informativo (nunca restart/banner)
 * - Banner QR só com loggedOut 401 ou state close confirmado (não por esgotar soft-restart)
 * - RECOVERING não gera banner de erro (só chip discreto)
 * - HEALTHY só via webhook de mensagem realtime (não via CONNECTION_UPDATE open)
 *
 * Opt-in agressivo: WHATSAPP_STALE_AUTO_RECOVER=true → soft-restart + logout (legado).
 */

const {
  bindInstanceHost,
  getConnectionStateForProbe,
  restartInstance,
  logoutInstance,
  pickConnected,
  pickStatus,
  pickPhone,
  findChats,
  fetchChatMessages,
  fetchInstanceInfo,
  reassertInstanceWebhook,
} = require("./evolution")
const { connectionPhoneData } = require("./whatsappPhoneClaim")

/**
 * Resolve syncSingleChat / extractIndividualChats sem cache quebrado por circular dep.
 * Preferir deps injetados (server.js); fallback require a cada chamada (nunca cacheia módulo incompleto).
 */
function resolveCrmSyncFns(deps = {}) {
  const fromDeps = {
    syncSingleChat: typeof deps?.syncSingleChat === "function" ? deps.syncSingleChat : null,
    extractIndividualChats:
      typeof deps?.extractIndividualChats === "function" ? deps.extractIndividualChats : null,
  }
  if (fromDeps.syncSingleChat && fromDeps.extractIndividualChats) return fromDeps
  try {
    const mod = require("./crmSync")
    return {
      syncSingleChat: fromDeps.syncSingleChat || (typeof mod?.syncSingleChat === "function" ? mod.syncSingleChat : null),
      extractIndividualChats:
        fromDeps.extractIndividualChats ||
        (typeof mod?.extractIndividualChats === "function" ? mod.extractIndividualChats : null),
      _keys: mod && typeof mod === "object" ? Object.keys(mod) : [],
    }
  } catch (err) {
    return { ...fromDeps, _error: err?.message || String(err) }
  }
}

/** @deprecated use resolveCrmSyncFns — mantido pra callers internos legados */
function crmSyncApi(deps) {
  const fns = resolveCrmSyncFns(deps)
  return {
    syncSingleChat: fns.syncSingleChat,
    extractIndividualChats: fns.extractIndividualChats,
  }
}

/**
 * Silêncio sem mensagem *nova* antes de marcar STALE.
 * 45 min (antes 20): horário parado / almoço não deve reiniciar sessão saudável.
 */
const WEBHOOK_SILENCE_MS = Number(process.env.WHATSAPP_WEBHOOK_SILENCE_MS || 45 * 60 * 1000)
/**
 * Detecção mais rápida em horário comercial — DESLIGADA por padrão.
 * WHATSAPP_STALE_BUSINESS_HOURS_ENABLED=true
 */
const BUSINESS_HOURS_ENABLED =
  String(process.env.WHATSAPP_STALE_BUSINESS_HOURS_ENABLED || "false").toLowerCase() === "true"
const WEBHOOK_SILENCE_BUSINESS_MS = Number(
  process.env.WHATSAPP_WEBHOOK_SILENCE_BUSINESS_MS || 15 * 60 * 1000,
)
const BUSINESS_HOURS_TZ = String(process.env.WHATSAPP_STALE_BUSINESS_TZ || "America/Sao_Paulo")
const BUSINESS_HOUR_START = Math.max(0, Math.min(23, Number(process.env.WHATSAPP_STALE_BUSINESS_HOUR_START || 8)))
const BUSINESS_HOUR_END = Math.max(1, Math.min(24, Number(process.env.WHATSAPP_STALE_BUSINESS_HOUR_END || 20)))
/** Conta “interessante” pro watchdog (teve msg no CRM recentemente). */
const ACTIVE_RECENT_MS = Number(process.env.WHATSAPP_STALE_ACTIVE_RECENT_MS || 6 * 60 * 60 * 1000)
/**
 * Só soft-restart/logout se houve tráfego recente o bastante pra esperar webhook.
 * Evita derrubar conta quieta (última msg há 3–5h) só porque o silêncio passou do limiar.
 */
const TRAFFIC_EXPECT_MS = Number(process.env.WHATSAPP_STALE_TRAFFIC_EXPECT_MS || 2 * 60 * 60 * 1000)
const NEW_CONNECTION_GRACE_MS = Number(process.env.WHATSAPP_STALE_NEW_GRACE_MS || 30 * 60 * 1000)
/** Cooldown entre soft-restarts no híbrido. */
const RECOVERY_COOLDOWN_MS = Number(process.env.WHATSAPP_STALE_RECOVERY_COOLDOWN_MS || 20 * 60 * 1000)
const MAX_SOFT_RECOVERIES = Math.max(1, Math.min(5, Number(process.env.WHATSAPP_STALE_MAX_RECOVERIES || 2)))
/**
 * true: modo agressivo legado (soft-restart → logout).
 * false (padrão): híbrido — soft-restart só com prova de zombie, nunca logout automático.
 */
const AUTO_RECOVER =
  String(process.env.WHATSAPP_STALE_AUTO_RECOVER || "false").toLowerCase() === "true"
/** Tentativa de voltar sessão após CLOSE real (sem logout/QR). */
const KEEP_ALIVE_ENABLED =
  String(process.env.WHATSAPP_KEEP_ALIVE_ENABLED || "true").toLowerCase() !== "false"
/** Antes 3min: keep-alive em rajada flapa UI. 8min reduz restart em loop. */
const KEEP_ALIVE_COOLDOWN_MS = Number(process.env.WHATSAPP_KEEP_ALIVE_COOLDOWN_MS || 8 * 60 * 1000)
const { BOOT_GRACE_MS, inBootGrace, bootGraceRemainingMs } = require("./bootGrace")
/** Evo precisa estar pelo menos isto à frente do CRM para contar como gap de zombie. */
const ZOMBIE_GAP_MS = Number(process.env.WHATSAPP_ZOMBIE_GAP_MS || 2 * 60 * 1000)
const ZOMBIE_PROBE_CHATS = Math.max(2, Math.min(10, Number(process.env.WHATSAPP_ZOMBIE_PROBE_CHATS || 5)))
const WATCHDOG_BATCH = Math.max(5, Math.min(40, Number(process.env.WHATSAPP_STALE_WATCHDOG_BATCH || 25)))
const keepAliveLastAt = new Map()
/** instanceName → falhas seguidas de “ainda fechado” (anti-loop). */
const keepAliveFailStreak = new Map()
/** Evita flood de zombie events quando syncSingleChat não resolve (circular dep). */
const syncUnavailableCooldown = new Map()
/** Cooldown de backfill disparado por chat_activity — agora também em WhatsAppConnection.lastChatActivityBackfillAt. */
const CHAT_ACTIVITY_BACKFILL_COOLDOWN_MS = Number(
  process.env.WHATSAPP_CHAT_ACTIVITY_BACKFILL_COOLDOWN_MS || 5 * 60 * 1000,
)
const BACKFILL_COOLDOWN_MS = Number(process.env.WHATSAPP_BACKFILL_COOLDOWN_MS || 5 * 60 * 1000)
/** Backfill pós-recovery: curto de propósito (não dispara sync full de milhares de chats). */
const BACKFILL_CHAT_LIMIT = Math.max(5, Math.min(80, Number(process.env.WHATSAPP_STALE_BACKFILL_CHATS || 50)))
/** Reconexão matinal: menos chats / delay menor (store ainda esquentando). */
const BACKFILL_RECONNECT_CHAT_LIMIT = Math.max(
  5,
  Math.min(30, Number(process.env.WHATSAPP_STALE_BACKFILL_RECONNECT_CHATS || 15)),
)
const BACKFILL_LOOKBACK_MS = Number(process.env.WHATSAPP_STALE_BACKFILL_LOOKBACK_MS || 48 * 60 * 60 * 1000)
const BACKFILL_CHAT_DELAY_MS = Number(process.env.WHATSAPP_STALE_BACKFILL_DELAY_MS || 1200)
const BACKFILL_RECONNECT_DELAY_MS = Number(process.env.WHATSAPP_STALE_BACKFILL_RECONNECT_DELAY_MS || 350)
/**
 * Única prova DURA que autoriza soft-restart: sonda de socket (timeout / Connection Closed).
 * mutual_freeze / empty_store / chat_activity / findMessages → informativo apenas.
 */
const HARD_ZOMBIE_PROOF_REASONS = new Set(["socket_probe_fail"])
/** @deprecated provas de store local não disparam mais recovery one-shot. */
const ONE_SHOT_RECOVERY_REASONS = new Set()
/** Motivos que ainda registramos como evento, sem restart/banner. */
const INFO_ONLY_PROOF_REASONS = new Set([
  "chat_activity",
  "findMessages",
  "empty_store_zombie",
  "mutual_freeze_zombie",
])
/**
 * Quais hosts persistem chats no DB da Evolution (findChats confiável).
 * Evo1 produção: DATABASE_SAVE_DATA_CHATS=false → findChats=0 mesmo open/saudável.
 * Formato: primary:false,secondary:true,canary:true
 */
const HOST_PERSIST_CHATS = (() => {
  const raw = String(process.env.WHATSAPP_HOST_PERSIST_CHATS || "primary:false,secondary:true")
  const map = new Map()
  for (const part of raw.split(",")) {
    const [k, v] = part.split(":").map((s) => String(s || "").trim().toLowerCase())
    if (!k) continue
    map.set(k, v === "1" || v === "true" || v === "yes")
  }
  return map
})()
function hostPersistsChats(evolutionHost) {
  const id = String(evolutionHost || "primary").trim().toLowerCase() || "primary"
  if (HOST_PERSIST_CHATS.has(id)) return HOST_PERSIST_CHATS.get(id)
  if (id === "primary" || id === "evo1" || id === "1") return false
  // secondary / evoN / canary: assume persistido (como Evo2)
  return true
}
/** Mínimo de contatos no CRM para store vazio / freeze contar como zombie (não conta nova). */
const EMPTY_STORE_CONTACT_MIN = Math.max(
  10,
  Math.min(200, Number(process.env.WHATSAPP_EMPTY_STORE_CONTACT_MIN || 30)),
)
/**
 * Silêncio mínimo (Evo+CRM) pra mutual_freeze. Default 60min — acima do WEBHOOK_SILENCE
 * pra não confundir almoço curto com zombie.
 */
const MUTUAL_FREEZE_SILENCE_MS = Number(
  process.env.WHATSAPP_MUTUAL_FREEZE_SILENCE_MS || 60 * 60 * 1000,
)
/** Janela ANTES do silêncio pra medir se a conta era “quente”. */
const MUTUAL_FREEZE_BASELINE_MS = Number(
  process.env.WHATSAPP_MUTUAL_FREEZE_BASELINE_MS || 12 * 60 * 60 * 1000,
)
/** Mínimo de msgs na baseline pra mutual_freeze (anti falso-positivo noturno). */
const MUTUAL_FREEZE_MIN_MSGS = Math.max(
  5,
  Math.min(500, Number(process.env.WHATSAPP_MUTUAL_FREEZE_MIN_MSGS || 25)),
)
/** Evo e CRM “juntos” se a diferença de newest for menor que isto. */
const MUTUAL_FREEZE_ALIGN_MS = Number(
  process.env.WHATSAPP_MUTUAL_FREEZE_ALIGN_MS || 30 * 60 * 1000,
)
/**
 * Msg com timestamp mais velho que isto = replay/histórico, NÃO prova sessão viva.
 * (Home Lisas recebia webhook de msgs de ontem e o health ficava falso-positivo.)
 */
const REALTIME_MAX_AGE_MS = Number(process.env.WHATSAPP_REALTIME_MAX_AGE_MS || 2 * 60 * 60 * 1000)

const SYNC_HEALTH = {
  UNKNOWN: "UNKNOWN",
  HEALTHY: "HEALTHY",
  STALE: "STALE",
  RECOVERING: "RECOVERING",
}

/**
 * Estado de UI (Camada 3) — derivado, não grava no banco.
 * ok = prova CRM recente; delayed = conectado sem prova fresca;
 * dead = STALE open (sync morta); needs_qr = precisa escanear.
 */
const SYNC_DISPLAY = {
  OK: "ok",
  DELAYED: "delayed",
  DEAD: "dead",
  NEEDS_QR: "needs_qr",
  RECOVERING: "recovering",
  DISCONNECTED: "disconnected",
  CONFLICT: "conflict",
}

/** HEALTHY na UI só com lastWebhookAt/lastInboundAt dentro desta janela. */
const HEALTHY_PROOF_MS = Math.max(
  5 * 60 * 1000,
  Math.min(60 * 60 * 1000, Number(process.env.WHATSAPP_HEALTHY_PROOF_MS || 20 * 60 * 1000)),
)

const NUMBER_CONFLICT_STATUS = "NUMBER_CONFLICT"

const activeBackfills = new Set()
const pendingBackfill = new Set()

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/** Sessão Evolution realmente caída (não confundir com zumbi OPEN sem UPSERT). */
function sessionReallyDown(conn) {
  if (!conn) return true
  if (conn.connected === false) return true
  const status = String(conn.status || "").toUpperCase()
  return ["CLOSE", "CLOSED", "DISCONNECTED", "LOGOUT", "REFUSED"].includes(status)
}

/**
 * Banner QR só com sessão caída de verdade.
 * OPEN + needsReconnectQr / OPEN+STALE = sync morta / bridge — não pede QR à toa.
 */
function needsManualReconnect(conn) {
  if (!sessionReallyDown(conn)) return false
  if (conn?.needsReconnectQr === true) return true
  const health = String(conn?.syncHealth || "").toUpperCase()
  // Sessão down + STALE → precisa parear de novo
  if (health === SYNC_HEALTH.STALE) return true
  return false
}

function isRecoveringSync(conn) {
  return displayStateOf(conn) === SYNC_DISPLAY.RECOVERING
}

function isHardZombieProof(proof) {
  return Boolean(proof?.proven && HARD_ZOMBIE_PROOF_REASONS.has(String(proof.reason || "")))
}

/** Timestamp mais recente que prova vida CRM/webhook (não CONNECTION_UPDATE). */
function proofOfLifeMs(conn) {
  const times = [conn?.lastWebhookAt, conn?.lastInboundAt]
    .map((t) => {
      if (!t) return 0
      const ms = t instanceof Date ? t.getTime() : new Date(t).getTime()
      return Number.isFinite(ms) ? ms : 0
    })
    .filter((n) => n > 0)
  return times.length ? Math.max(...times) : null
}

/**
 * Camada 3: estado honesto pra UI.
 * HEALTHY no banco sem prova recente → delayed (não “Conectado”).
 * OPEN+STALE → dead (não “Conectado”).
 */
function resolveSyncDisplayState(conn, now = Date.now()) {
  if (!conn) return SYNC_DISPLAY.DISCONNECTED
  if (conn.status === NUMBER_CONFLICT_STATUS) return SYNC_DISPLAY.CONFLICT
  if (needsManualReconnect(conn)) return SYNC_DISPLAY.NEEDS_QR
  if (!conn.connected) return SYNC_DISPLAY.DISCONNECTED

  const health = String(conn.syncHealth || SYNC_HEALTH.UNKNOWN).toUpperCase()
  if (health === SYNC_HEALTH.RECOVERING) return SYNC_DISPLAY.RECOVERING
  if (health === SYNC_HEALTH.STALE) return SYNC_DISPLAY.DEAD

  const proof = proofOfLifeMs(conn)
  const silence = proof == null ? Number.POSITIVE_INFINITY : Math.max(0, now - proof)

  if (health === SYNC_HEALTH.HEALTHY || health === SYNC_HEALTH.UNKNOWN) {
    if (silence <= HEALTHY_PROOF_MS) return SYNC_DISPLAY.OK
    return SYNC_DISPLAY.DELAYED
  }
  return SYNC_DISPLAY.DELAYED
}

/**
 * Alerta amarelo “precisa QR”. Sync morta (OPEN+STALE) usa syncDead — não pede QR à toa.
 * Modo agressivo: qualquer STALE ainda alerta como stale.
 */
function displayStateOf(conn) {
  if (conn?.syncState != null && String(conn.syncState).trim() !== "") {
    return String(conn.syncState)
  }
  return resolveSyncDisplayState(conn)
}

function isStaleSync(conn) {
  if (AUTO_RECOVER) {
    const health = String(conn?.syncHealth || "").toUpperCase()
    if (health === SYNC_HEALTH.STALE) return true
  }
  return displayStateOf(conn) === SYNC_DISPLAY.NEEDS_QR
}

function isDeadSync(conn) {
  return displayStateOf(conn) === SYNC_DISPLAY.DEAD
}

function isDelayedSync(conn) {
  const state = displayStateOf(conn)
  return state === SYNC_DISPLAY.DELAYED || state === SYNC_DISPLAY.RECOVERING
}

function isHealthySync(conn) {
  return displayStateOf(conn) === SYNC_DISPLAY.OK
}

function syncHealthLabel(conn) {
  const state = resolveSyncDisplayState(conn)
  if (state === SYNC_DISPLAY.CONFLICT) return "Conflito de número"
  if (state === SYNC_DISPLAY.DISCONNECTED) return "Desconectado"
  if (state === SYNC_DISPLAY.NEEDS_QR) return "Precisa QR"
  if (state === SYNC_DISPLAY.DEAD) return "Sync morta"
  if (state === SYNC_DISPLAY.RECOVERING) return "CRM atrasado — recuperando"
  if (state === SYNC_DISPLAY.DELAYED) return "Sync atrasada"
  return "Conectado"
}

function syncHealthDescription(conn) {
  const state = resolveSyncDisplayState(conn)
  if (state === SYNC_DISPLAY.RECOVERING) {
    return "CRM atrasado — recuperando sessão em segundo plano (sem pedir QR)."
  }
  if (state === SYNC_DISPLAY.DELAYED) {
    return "WhatsApp conectado, mas o CRM não recebeu mensagem recente. Acompanhe; se persistir, a sync pode estar parada."
  }
  if (state === SYNC_DISPLAY.DEAD) {
    return "WhatsApp parece conectado, mas o CRM parou de receber mensagens novas. Não escaneie QR às cegas — recuperação em segundo plano (ponte/backfill)."
  }
  if (state === SYNC_DISPLAY.NEEDS_QR) {
    return "A sessão caiu de verdade. Use Reconectar e escaneie o QR."
  }
  return null
}

function appendSyncHealthPayload(conn, payload = {}) {
  const health = String(conn?.syncHealth || SYNC_HEALTH.UNKNOWN).toUpperCase()
  const syncState = resolveSyncDisplayState(conn)
  const recovering = syncState === SYNC_DISPLAY.RECOVERING
  const stale = isStaleSync(conn)
  const syncDead = syncState === SYNC_DISPLAY.DEAD
  const delayed = syncState === SYNC_DISPLAY.DELAYED || recovering
  return {
    ...payload,
    syncHealth: health,
    syncState,
    syncHealthy: isHealthySync(conn),
    recovering,
    delayed,
    syncDead,
    stale,
    lastWebhookAt: conn?.lastWebhookAt?.toISOString?.() || conn?.lastWebhookAt || null,
    lastInboundAt: conn?.lastInboundAt?.toISOString?.() || conn?.lastInboundAt || null,
    staleDetectedAt: conn?.staleDetectedAt?.toISOString?.() || conn?.staleDetectedAt || null,
    syncHealthLabel: syncHealthLabel(conn),
    syncHealthMessage: syncHealthDescription(conn),
  }
}

function extractNewestMessageMs(records = []) {
  const { toIsoFromEvolutionTimestamp } = require("./evolutionMessages")
  let newest = 0
  for (const record of records) {
    const iso = toIsoFromEvolutionTimestamp(
      record?.messageTimestamp ??
        record?.messageTimestampMs ??
        record?.key?.messageTimestamp ??
        record?.timestamp ??
        null,
    )
    if (!iso) continue
    const ms = new Date(iso).getTime()
    if (Number.isFinite(ms) && ms > newest) newest = ms
  }
  return newest || null
}

function isRealtimeMessageMs(ms, now = Date.now()) {
  if (!ms) return false
  const age = now - ms
  // Futuro pequeno (skew) ok; muito antigo = replay.
  if (age < -5 * 60 * 1000) return false
  return age <= REALTIME_MAX_AGE_MS
}

/**
 * Touch no webhook de mensagem.
 * Só atualiza lastWebhookAt / HEALTHY se houver msg com timestamp recente (não replay).
 */
async function touchLastWebhookAt(prisma, instanceName, { at = new Date(), records = null, body = null } = {}) {
  if (!instanceName) return null
  const existing = await prisma.whatsAppConnection.findUnique({
    where: { instanceName },
    select: {
      userId: true,
      instanceName: true,
      connected: true,
      status: true,
      syncHealth: true,
      staleDetectedAt: true,
      phone: true,
      lastSync: true,
      lastWebhookAt: true,
      qrCode: true,
      groupSyncStatus: true,
      groupSyncProgress: true,
      groupSyncMessage: true,
      groupSyncError: true,
      msgImportStatus: true,
      msgImportTotal: true,
      msgImportDone: true,
      msgImportMessage: true,
      msgImportError: true,
      msgImportRetryAfter: true,
    },
  })
  if (!existing) return null

  let list = records
  if (!list && body) {
    const { collectWebhookMessageRecords } = require("./evolutionMessages")
    list = collectWebhookMessageRecords(body)
  }
  const newestMsgMs = extractNewestMessageMs(Array.isArray(list) ? list : [])
  const realtime = isRealtimeMessageMs(newestMsgMs, at.getTime())

  // Batimento passivo: fromMe / inbound (mesmo em replay antigo atualiza direção se houver key).
  try {
    const { touchMessageDirection } = require("./whatsappSocketProbe")
    await touchMessageDirection(prisma, instanceName, Array.isArray(list) ? list : [])
  } catch {
    /* ignore */
  }

  // Replay/histórico: não prova vida — só refresca lastSync leve.
  if (!realtime) {
    const conn = await prisma.whatsAppConnection.update({
      where: { instanceName },
      data: { lastSync: at },
    })
    return { conn, recoveredFromStale: false, skippedReplay: true, newestMsgMs }
  }

  const prevHealth = String(existing.syncHealth || "").toUpperCase()
  const wasUnhealthy =
    isStaleSync(existing) ||
    prevHealth === SYNC_HEALTH.RECOVERING ||
    prevHealth === SYNC_HEALTH.STALE ||
    prevHealth === SYNC_HEALTH.UNKNOWN
  const data = {
    lastWebhookAt: at,
    lastSync: at,
  }
  if (wasUnhealthy) {
    data.syncHealth = SYNC_HEALTH.HEALTHY
    data.staleDetectedAt = null
    data.staleRecoveryCount = 0
    data.staleLastRecoveryAt = null
  }
  // UPSERT realtime limpa modo ponte / PRECISA_QR (falso positivo Larissa etc.).
  data.bridgeMode = false
  data.bridgeModeAt = null
  data.needsReconnectQr = false
  data.needsReconnectQrAt = null
  data.cureVerifyDueAt = null

  const conn = await prisma.whatsAppConnection.update({
    where: { instanceName },
    data,
  })

  return { conn, recoveredFromStale: wasUnhealthy, skippedReplay: false, newestMsgMs }
}

async function markSyncHealthy(prisma, { userId, instanceName }) {
  const where = instanceName ? { instanceName } : { userId }
  return prisma.whatsAppConnection.update({
    where,
    data: {
      syncHealth: SYNC_HEALTH.HEALTHY,
      staleDetectedAt: null,
      staleRecoveryCount: 0,
      staleLastRecoveryAt: null,
    },
  })
}

async function resetSyncHealthOnDisconnect(prisma, userId) {
  return prisma.whatsAppConnection.update({
    where: { userId },
    data: {
      syncHealth: SYNC_HEALTH.UNKNOWN,
      staleDetectedAt: null,
      staleRecoveryCount: 0,
      staleLastRecoveryAt: null,
    },
  }).catch(() => null)
}

async function accountLooksActive(prisma, userId, { sinceMs = ACTIVE_RECENT_MS } = {}) {
  const since = new Date(Date.now() - sinceMs)
  const recent = await prisma.crmMessage.findFirst({
    where: { userId, timestamp: { gte: since } },
    select: { id: true },
  })
  return Boolean(recent)
}

/** Tráfego recente o bastante para esperar webhook contínuo (zombie vs só quieto). */
async function accountHasExpectedTraffic(prisma, userId, { sinceMs = TRAFFIC_EXPECT_MS } = {}) {
  return accountLooksActive(prisma, userId, { sinceMs })
}

/**
 * Conta msgs na janela ANTES do silêncio começar.
 * Usado pra distinguir conta quente congelada vs loja fechada à noite.
 */
async function countBaselineMessagesBeforeSilence(prisma, userId, silenceRefMs, {
  windowMs = MUTUAL_FREEZE_BASELINE_MS,
} = {}) {
  if (!userId || !silenceRefMs) return 0
  const end = new Date(silenceRefMs)
  const start = new Date(silenceRefMs - windowMs)
  const row = await prisma.crmMessage
    .count({
      where: {
        userId,
        timestamp: { gte: start, lt: end },
      },
    })
    .catch(() => 0)
  return Number(row) || 0
}

async function accountHadBaselineTraffic(prisma, userId, silenceRefMs, {
  windowMs = MUTUAL_FREEZE_BASELINE_MS,
  minMsgs = MUTUAL_FREEZE_MIN_MSGS,
} = {}) {
  const n = await countBaselineMessagesBeforeSilence(prisma, userId, silenceRefMs, { windowMs })
  return { hot: n >= minMsgs, count: n, minMsgs, windowMs }
}

/**
 * Confirma se a Evolution ainda reporta sessão open (candidato a zombie).
 * Se já fechou, o reconcile normal cuida — não reiniciar/logout à toa.
 */
async function probeEvolutionStillOpen(instanceName, evolutionHost) {
  if (!instanceName) return { open: false, probed: false, reason: "missing_instance" }
  try {
    bindInstanceHost(instanceName, evolutionHost || "primary")
    const state = await getConnectionStateForProbe(instanceName)
    const open = Boolean(pickConnected(state))
    return { open, probed: true, status: pickStatus(state) || null }
  } catch (err) {
    return { open: false, probed: false, reason: err?.message || String(err) }
  }
}

/** Newest activity em findChats bruto (1:1 + grupos) — freeze Outlet congela em @g.us. */
function newestActivityMsFromRawChats(raw) {
  const { toIsoFromEvolutionTimestamp } = require("./evolutionMessages")
  const list = Array.isArray(raw) ? raw : raw?.chats || raw?.data || raw?.records || []
  let newest = null
  for (const chat of list) {
    const lm = chat?.lastMessage || {}
    const iso = toIsoFromEvolutionTimestamp(
      lm.messageTimestamp ||
        lm.msgTimestamp ||
        chat?.updatedAt ||
        chat?.lastMsgTimestamp ||
        chat?.lastMessageTimestamp ||
        chat?.conversationTimestamp ||
        null,
    )
    if (!iso) continue
    const ms = new Date(iso).getTime()
    if (Number.isFinite(ms) && (newest == null || ms > newest)) newest = ms
  }
  return newest
}

/**
 * Prova de zombie: Evolution tem atividade/msg mais nova que o CRM (gap >= ZOMBIE_GAP_MS).
 * Silêncio sozinho NÃO prova — evita soft-restart em horário parado.
 */
async function recentSocketProbeOk(prisma, instanceName, withinMs = 20 * 60 * 1000) {
  if (!instanceName) return false
  try {
    // Raw: Prisma `NOT: { error: "…" }` exclui error IS NULL (sondas OK) — bug que ignorava sonda.
    if (typeof prisma?.$queryRawUnsafe === "function") {
      const rows = await prisma.$queryRawUnsafe(
        `SELECT id, "probedAt", "latencyMs" FROM "WhatsAppProbeResult"
         WHERE "instanceName" = $1
           AND "probeOk" = true
           AND "probedAt" >= $2
           AND (error IS NULL OR error <> 'skipped_not_open')
         ORDER BY "probedAt" DESC
         LIMIT 1`,
        instanceName,
        new Date(Date.now() - withinMs),
      )
      return Array.isArray(rows) && rows.length > 0
    }
    if (!prisma?.whatsAppProbeResult) return false
    const row = await prisma.whatsAppProbeResult.findFirst({
      where: {
        instanceName,
        probeOk: true,
        probedAt: { gte: new Date(Date.now() - withinMs) },
        OR: [{ error: null }, { error: { not: "skipped_not_open" } }],
      },
      orderBy: { probedAt: "desc" },
      select: { id: true, probedAt: true, latencyMs: true },
    })
    return Boolean(row)
  } catch {
    return false
  }
}

async function proveEvolutionAheadOfCrm(prisma, row) {
  const crmNewestMs = row.newestMsgAt
    ? new Date(row.newestMsgAt).getTime()
    : silenceReferenceMs(row) || 0
  if (!crmNewestMs) return { proven: false, reason: "no_crm_baseline" }

  bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
  const { extractIndividualChats } = resolveCrmSyncFns()

  // Webhook recente = socket entregando ao CRM — não é zumbi para restart/banner.
  const lastWhMs = row.lastWebhookAt ? new Date(row.lastWebhookAt).getTime() : 0
  if (lastWhMs && Date.now() - lastWhMs < 15 * 60 * 1000) {
    return {
      proven: false,
      reason: "recent_webhook_overrides",
      sampleJid: null,
      evoNewestMs: null,
      crmNewestMs,
      gapMs: Date.now() - crmNewestMs,
    }
  }

  // Sonda socket OK recente: store/findChats local NÃO autoriza restart/banner.
  if (await recentSocketProbeOk(prisma, row.instanceName)) {
    return {
      proven: false,
      reason: "socket_probe_ok_overrides",
      sampleJid: null,
      evoNewestMs: null,
      crmNewestMs,
      gapMs: Date.now() - crmNewestMs,
    }
  }

  // Única prova dura: sonda (flag WHATSAPP_PROBE_AS_HARD_PROOF).
  try {
    const { getProbeHardProof } = require("./whatsappSocketProbe")
    const probeProof = getProbeHardProof(row.instanceName)
    if (probeProof?.proven) {
      return {
        proven: true,
        reason: probeProof.reason || "socket_probe_fail",
        sampleJid: null,
        evoNewestMs: null,
        crmNewestMs,
        gapMs: Date.now() - crmNewestMs,
        streak: probeProof.streak,
      }
    }
  } catch {
    /* ignore */
  }

  // Provas de store local: só informativas (nunca proven:true para restart/banner).
  let evoNewestFromChats = null
  let contactCountCache = null
  try {
    const raw = await findChats(row.instanceName, { limit: 80 })
    evoNewestFromChats = newestActivityMsFromRawChats(raw)
    const chats =
      typeof extractIndividualChats === "function" ? extractIndividualChats(raw, { limit: 80 }) : []
    if (!chats.length && evoNewestFromChats == null) {
      contactCountCache = await prisma.crmContact.count({ where: { userId: row.userId } })
      if (!hostPersistsChats(row.evolutionHost)) {
        console.warn(
          JSON.stringify({
            tag: "sync-health",
            action: "skip_empty_store_proof",
            instance: row.instanceName,
            host: row.evolutionHost || "primary",
            contactCount: contactCountCache,
            message: "findChats vazio ignorado — host sem persistência de chats",
          }),
        )
      } else if (contactCountCache >= EMPTY_STORE_CONTACT_MIN) {
        return {
          proven: false,
          infoOnly: true,
          reason: "empty_store_zombie",
          sampleJid: null,
          evoNewestMs: null,
          crmNewestMs,
          gapMs: Date.now() - crmNewestMs,
          contactCount: contactCountCache,
        }
      } else {
        return {
          proven: false,
          reason: "empty_findChats_store",
          sampleJid: null,
          evoNewestMs: null,
          crmNewestMs,
          gapMs: Date.now() - crmNewestMs,
          contactCount: contactCountCache,
        }
      }
    }
    for (const chat of chats) {
      const evoMs = chat.lastActivityAt ? new Date(chat.lastActivityAt).getTime() : 0
      if (evoMs && evoMs > (evoNewestFromChats || 0)) evoNewestFromChats = evoMs
    }
    for (const chat of chats.slice(0, ZOMBIE_PROBE_CHATS)) {
      const evoMs = chat.lastActivityAt ? new Date(chat.lastActivityAt).getTime() : 0
      if (evoMs && evoMs > crmNewestMs + ZOMBIE_GAP_MS) {
        return {
          proven: false,
          infoOnly: true,
          reason: "chat_activity",
          sampleJid: chat.remoteJid,
          evoNewestMs: evoMs,
          crmNewestMs,
          gapMs: evoMs - crmNewestMs,
        }
      }
    }

    const nowMs = Date.now()
    const crmSilenceMs = nowMs - crmNewestMs
    const evoSilenceMs = evoNewestFromChats ? nowMs - evoNewestFromChats : null
    const aligned =
      evoNewestFromChats != null &&
      Math.abs(evoNewestFromChats - crmNewestMs) <= Math.max(ZOMBIE_GAP_MS, MUTUAL_FREEZE_ALIGN_MS)
    if (
      crmSilenceMs >= MUTUAL_FREEZE_SILENCE_MS &&
      evoSilenceMs != null &&
      evoSilenceMs >= MUTUAL_FREEZE_SILENCE_MS &&
      aligned
    ) {
      if (contactCountCache == null) {
        contactCountCache = await prisma.crmContact.count({ where: { userId: row.userId } })
      }
      const baseline = await accountHadBaselineTraffic(prisma, row.userId, crmNewestMs)
      if (contactCountCache >= EMPTY_STORE_CONTACT_MIN && baseline.hot) {
        return {
          proven: false,
          infoOnly: true,
          reason: "mutual_freeze_zombie",
          sampleJid: null,
          evoNewestMs: evoNewestFromChats,
          crmNewestMs,
          gapMs: 0,
          contactCount: contactCountCache,
          baselineMsgs: baseline.count,
          crmSilenceMs,
          evoSilenceMs,
        }
      }
    }
  } catch (err) {
    console.warn(`[sync-health] zombie findChats ${row.instanceName}:`, err?.message || err)
  }

  // 2) Fallback: últimas conversas do CRM × findMessages na Evo
  const convos = await prisma.crmConversation.findMany({
    where: {
      userId: row.userId,
      lastMessageAt: { gte: new Date(Date.now() - ACTIVE_RECENT_MS) },
    },
    orderBy: { lastMessageAt: "desc" },
    take: ZOMBIE_PROBE_CHATS,
    select: {
      remoteJid: true,
      lastMessageAt: true,
      contact: { select: { remoteJid: true, lidJid: true, phone: true } },
    },
  })

  for (const c of convos) {
    const remoteJid = c.contact?.remoteJid || c.remoteJid
    if (!remoteJid || String(remoteJid).endsWith("@g.us")) continue
    const alternateJids = [
      c.contact?.lidJid,
      c.contact?.phone ? `${String(c.contact.phone).replace(/\D/g, "")}@s.whatsapp.net` : null,
    ].filter(Boolean)
    try {
      const fetched = await fetchChatMessages(row.instanceName, remoteJid, {
        page: 1,
        pageSize: 15,
        alternateJids,
      })
      const records = Array.isArray(fetched?.records)
        ? fetched.records
        : (() => {
            const { normalizeEvolutionMessages } = require("./evolutionMessages")
            return normalizeEvolutionMessages(fetched?.payload || fetched)
          })()
      const evoMs = extractNewestMessageMs(records)
      const baseline = Math.max(
        crmNewestMs,
        c.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0,
      )
      if (evoMs && evoMs > baseline + ZOMBIE_GAP_MS) {
        return {
          proven: false,
          infoOnly: true,
          reason: "findMessages",
          sampleJid: remoteJid,
          evoNewestMs: evoMs,
          crmNewestMs: baseline,
          gapMs: evoMs - baseline,
        }
      }
    } catch (err) {
      console.warn(`[sync-health] zombie probe msg ${remoteJid}:`, err?.message || err)
    }
  }

  return { proven: false, reason: "no_gap", crmNewestMs }
}

async function newestCrmMessageTimestamp(prisma, userId) {
  const row = await prisma.crmMessage.findFirst({
    where: { userId },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  return row?.timestamp || null
}

/**
 * Referência de silêncio: usa o MENOR entre lastWebhookAt "vivo" e a msg mais nova no CRM.
 * Assim replay antigo que atualiza createdAt não esconde zombie.
 */
function silenceReferenceMs(conn) {
  const webhookMs = conn.lastWebhookAt ? new Date(conn.lastWebhookAt).getTime() : 0
  const newestMsgMs = conn.newestMsgAt ? new Date(conn.newestMsgAt).getTime() : 0
  const createdMs = conn.createdAt ? new Date(conn.createdAt).getTime() : 0

  // Se temos timestamp de msg no CRM, ele manda (é o que a UI mostra).
  if (newestMsgMs) {
    // lastWebhookAt só conta se for mais antigo que a msg (sinal adicional de silêncio de evento).
    // Se webhook está "fresco" mas msg está velha → replay → usa newestMsgMs.
    if (webhookMs && webhookMs > newestMsgMs + 5 * 60 * 1000) {
      return newestMsgMs
    }
    return Math.min(webhookMs || newestMsgMs, newestMsgMs)
  }
  return webhookMs || createdMs || 0
}

/** Hora local (0–23) em America/Sao_Paulo (ou TZ configurado). */
function localHourInBusinessTz(now = Date.now()) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: BUSINESS_HOURS_TZ,
      hour: "numeric",
      hour12: false,
    }).formatToParts(new Date(now))
    const hour = Number(parts.find((p) => p.type === "hour")?.value)
    return Number.isFinite(hour) ? hour % 24 : new Date(now).getHours()
  } catch {
    return new Date(now).getHours()
  }
}

function isBusinessHours(now = Date.now()) {
  if (!BUSINESS_HOURS_ENABLED) return false
  const hour = localHourInBusinessTz(now)
  return hour >= BUSINESS_HOUR_START && hour < BUSINESS_HOUR_END
}

/** Limiar de silêncio efetivo (comercial mais curto só com flag ligada). */
function effectiveWebhookSilenceMs(now = Date.now()) {
  if (isBusinessHours(now)) {
    return Math.min(WEBHOOK_SILENCE_MS, Math.max(5 * 60 * 1000, WEBHOOK_SILENCE_BUSINESS_MS))
  }
  return WEBHOOK_SILENCE_MS
}

function shouldEvaluateStale(conn, now = Date.now()) {
  if (!conn?.connected || !conn.instanceName) return false
  if (conn.status === NUMBER_CONFLICT_STATUS) return false
  const status = String(conn.status || "").toUpperCase()
  if (status === "CONNECTING" || status === "QRCODE") return false
  if (String(conn.syncHealth || "").toUpperCase() === SYNC_HEALTH.RECOVERING) {
    const last = conn.staleLastRecoveryAt ? new Date(conn.staleLastRecoveryAt).getTime() : 0
    if (last && now - last < RECOVERY_COOLDOWN_MS) return false
  }
  const ref = silenceReferenceMs(conn)
  if (!ref) return false
  const age = now - ref
  if (!conn.lastWebhookAt && !conn.newestMsgAt && age < NEW_CONNECTION_GRACE_MS) return false
  return age >= effectiveWebhookSilenceMs(now)
}

function normalizeBackfillTarget(t) {
  const remoteJid = String(t?.remoteJid || t || "").trim()
  if (!remoteJid || remoteJid.endsWith("@g.us")) return null
  const alts = Array.isArray(t?.alternateJids)
    ? t.alternateJids
    : t?.remoteJidAlt
      ? [t.remoteJidAlt]
      : []
  return {
    remoteJid,
    alternateJids: [...new Set(alts.map((j) => String(j || "").trim()).filter(Boolean))],
  }
}

/** Une alvos priorizando JIDs extras (ex.: sampleJid do chat_activity) e evitando duplicata. */
function mergeBackfillTargets(priority = [], evo = [], crm = [], limit = BACKFILL_CHAT_LIMIT) {
  const byKey = new Map()
  const order = []
  const add = (raw) => {
    const t = normalizeBackfillTarget(raw)
    if (!t) return
    const prev = byKey.get(t.remoteJid)
    if (!prev) {
      byKey.set(t.remoteJid, t)
      order.push(t.remoteJid)
      return
    }
    prev.alternateJids = [...new Set([...prev.alternateJids, ...t.alternateJids, t.remoteJid].filter((j) => j !== prev.remoteJid))]
  }
  for (const t of priority) add(t)
  for (const t of evo) add(t)
  for (const t of crm) add(t)
  return order.slice(0, limit).map((k) => byKey.get(k))
}

async function backfillRecentCrmAfterRecovery(
  deps,
  { userId, instanceName, sinceMs, mode = "default", extraTargets = [] } = {},
) {
  if (!userId || !instanceName) return { skipped: true, reason: "missing" }
  if (activeBackfills.has(userId)) {
    pendingBackfill.add(userId)
    return { skipped: true, reason: "busy" }
  }

  const { prisma, io } = deps
  activeBackfills.add(userId)
  const reconnectMode = mode === "reconnect" || mode === "connection-update"
  const chatLimit = reconnectMode ? BACKFILL_RECONNECT_CHAT_LIMIT : BACKFILL_CHAT_LIMIT
  const chatDelayMs = reconnectMode ? BACKFILL_RECONNECT_DELAY_MS : BACKFILL_CHAT_DELAY_MS
  const cutoffMs = Date.now() - (sinceMs || BACKFILL_LOOKBACK_MS)
  let importedTotal = 0
  let chatsTried = 0
  let evolutionHost = deps?.evolutionHost || "primary"

  try {
    const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
    if (!conn?.connected) return { skipped: true, reason: "disconnected" }
    evolutionHost = conn.evolutionHost || evolutionHost
    bindInstanceHost(instanceName, evolutionHost)

    // Cooldown persistente (sobrevive deploy).
    const lastBf = conn.lastBackfillAt ? new Date(conn.lastBackfillAt).getTime() : 0
    if (lastBf && Date.now() - lastBf < BACKFILL_COOLDOWN_MS && !(extraTargets && extraTargets.length)) {
      return { skipped: true, reason: "backfill_cooldown", cooldownMs: BACKFILL_COOLDOWN_MS }
    }
    await prisma.whatsAppConnection
      .update({ where: { userId }, data: { lastBackfillAt: new Date() } })
      .catch(() => {})

    // Reconexão: se findChats ainda vazio, não gasta N×delay puxando 0 msgs.
    if (reconnectMode) {
      try {
        const probe = await findChats(instanceName, { limit: 5 })
        const probeList = Array.isArray(probe) ? probe : probe?.records || probe?.chats || probe?.data || []
        if (!Array.isArray(probeList) || probeList.length === 0) {
          console.warn(
            JSON.stringify({
              tag: "sync-health",
              action: "backfill_skip_empty_store",
              instance: instanceName,
              mode,
            }),
          )
          return { skipped: true, reason: "empty_store", chatsTried: 0, imported: 0, chats: 0 }
        }
      } catch (err) {
        console.warn(`[sync-health] backfill probe ${instanceName}:`, err?.message || err)
        return { skipped: true, reason: "probe_failed", chatsTried: 0, imported: 0, chats: 0 }
      }
    }

    // Preferir conversas recentes do CRM (Evo muitas vezes não persiste findChats).
    // Evitar `{ not: null }` no Prisma 6 — filtrar remoteJid em JS.
    const recentConvos = await prisma.crmConversation.findMany({
      where: {
        userId,
        lastMessageAt: { gte: new Date(cutoffMs - 7 * 24 * 3600e3) },
      },
      orderBy: { lastMessageAt: "desc" },
      take: chatLimit * 2,
      select: {
        remoteJid: true,
        contact: { select: { remoteJid: true, lidJid: true, phone: true } },
      },
    })

    const crmTargets = recentConvos
      .map((c) => ({
        remoteJid: c.contact?.remoteJid || c.remoteJid,
        alternateJids: [
          c.contact?.lidJid,
          c.contact?.phone ? `${String(c.contact.phone).replace(/\D/g, "")}@s.whatsapp.net` : null,
        ].filter(Boolean),
      }))
      .filter((t) => t.remoteJid && !String(t.remoteJid).endsWith("@g.us"))

    let { syncSingleChat, extractIndividualChats, _keys, _error } = resolveCrmSyncFns(deps)
    if (typeof syncSingleChat !== "function") {
      await wait(800)
      ;({ syncSingleChat, extractIndividualChats, _keys, _error } = resolveCrmSyncFns(deps))
    }
    if (typeof syncSingleChat !== "function") {
      // Cooldown: evita storm de zombie events + pool Prisma (derruba envio manual).
      const coolKey = `nosync:${instanceName || userId}`
      const last = syncUnavailableCooldown.get(coolKey) || 0
      const nowMs = Date.now()
      if (nowMs - last > 5 * 60 * 1000) {
        syncUnavailableCooldown.set(coolKey, nowMs)
        console.error(
          `[sync-health] backfill aborted ${instanceName}: syncSingleChat unavailable keys=${JSON.stringify(
            _keys || [],
          )} err=${_error || ""} depsHas=${typeof deps?.syncSingleChat}`,
        )
        const { recordZombieEvent } = require("./zombieEvents")
        await recordZombieEvent(prisma, {
          instanceName,
          userId,
          host: evolutionHost,
          eventType: "backfill",
          proofReason: "syncSingleChat_unavailable",
          outcome: "failed",
          messagesRecovered: 0,
          meta: { keys: _keys || [], depsHas: typeof deps?.syncSingleChat === "function" },
        }).catch(() => {})
      }
      // NÃO reagenda em loop — storm de eventos. Caller/deploy deve injetar deps.syncSingleChat.
      return { ok: false, error: "syncSingleChat_unavailable", chatsTried: 0, importedTotal: 0 }
    }

    // SEMPRE mesclar findChats recentes da Evo — leads novos (CTWA) não existem no CRM ainda.
    let evoTargets = []
    if (typeof extractIndividualChats === "function") {
      try {
        const raw = await findChats(instanceName, { limit: Math.max(200, chatLimit * 4) })
        evoTargets = extractIndividualChats(raw, { limit: chatLimit * 2 })
          .filter((c) => {
            const act = c.lastActivityAt ? new Date(c.lastActivityAt).getTime() : 0
            return !act || act >= cutoffMs
          })
          .map((c) => ({
            // Preferir LID como primário quando a Evo guarda o histórico nele.
            remoteJid: /@lid$/i.test(c.remoteJid) ? c.remoteJid : c.remoteJidAlt && /@lid$/i.test(c.remoteJidAlt) ? c.remoteJidAlt : c.remoteJid,
            alternateJids: [c.remoteJid, c.remoteJidAlt].filter(Boolean),
          }))
      } catch (err) {
        console.warn(`[sync-health] findChats backfill ${instanceName}:`, err?.message || err)
      }
    }

    const priorityTargets = (Array.isArray(extraTargets) ? extraTargets : [])
      .map((j) => (typeof j === "string" ? { remoteJid: j } : j))
      .filter(Boolean)

    let targets = mergeBackfillTargets(priorityTargets, evoTargets, crmTargets, chatLimit)

    const syncDeps = {
      prisma,
      io,
      fetchChatMessages,
      findChats,
      findContacts: deps?.findContacts,
      findChatsPaginated: deps?.findChatsPaginated,
    }

    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i]
      chatsTried += 1
      try {
        const result = await syncSingleChat(syncDeps, {
          userId,
          instanceName,
          remoteJid: t.remoteJid,
          cutoffMs,
          alternateJids: t.alternateJids || [],
        })
        importedTotal += Number(result?.imported) || 0
      } catch (err) {
        console.warn(`[sync-health] backfill chat ${t.remoteJid}:`, err?.message || err)
      }
      if (i < targets.length - 1) await wait(chatDelayMs)
    }

    console.log(
      JSON.stringify({
        tag: "sync-health",
        action: "backfill",
        instance: instanceName,
        chatsTried,
        messagesRecovered: importedTotal,
      }),
    )
    try {
      const { recordZombieEvent } = require("./zombieEvents")
      await recordZombieEvent(prisma, {
        instanceName,
        userId,
        host: evolutionHost,
        eventType: "backfill",
        proofReason: "post_recovery",
        outcome: importedTotal > 0 ? "recovered" : "empty",
        messagesRecovered: importedTotal,
        meta: { chatsTried },
      })
    } catch {
      /* ignore */
    }
    if (importedTotal > 0) {
      try {
        const { notifyWebhookLossConfirmed } = require("./webhookLossAlert")
        await notifyWebhookLossConfirmed(deps, {
          userId,
          instanceName,
          host: evolutionHost,
          messagesRecovered: importedTotal,
          meta: { chatsTried, mode },
        })
      } catch (err) {
        console.warn("[webhook-loss-alert]", err?.message || err)
      }
    }
    return {
      ok: true,
      chatsTried,
      chats: chatsTried,
      imported: importedTotal,
      importedTotal,
      messagesRecovered: importedTotal,
    }
  } catch (err) {
    console.error(`[sync-health] backfill failed ${instanceName}:`, err?.message || err)
    return { ok: false, error: err?.message || String(err) }
  } finally {
    activeBackfills.delete(userId)
    if (pendingBackfill.has(userId)) {
      pendingBackfill.delete(userId)
      setTimeout(() => {
        void backfillRecentCrmAfterRecovery(deps, { userId, instanceName, sinceMs }).catch(() => {})
      }, 5000)
    }
  }
}

/**
 * @param {object} ctx
 * @param {import('@prisma/client').PrismaClient} ctx.prisma
 * @param {(userId: string, event: string, payload: any) => void} ctx.emitWhatsAppToUser
 * @param {(conn: any, groupsCount?: number) => object} ctx.formatConnectionPayload
 * @param {(userId: string, existing: any, opts?: object) => Promise<any>} ctx.markConnectionDisconnected
 */
async function seedLastWebhookAtFromCrm(prisma, row) {
  if (row.lastWebhookAt) return row
  // Seed pelo timestamp da msg (não createdAt) — evita baseline "agora" via replay.
  const newest = await prisma.crmMessage.findFirst({
    where: { userId: row.userId },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  const seedAt = newest?.timestamp || row.lastSync || null
  if (!seedAt) return row
  const updated = await prisma.whatsAppConnection.update({
    where: { userId: row.userId },
    data: {
      lastWebhookAt: seedAt,
      syncHealth:
        String(row.syncHealth || "").toUpperCase() === SYNC_HEALTH.UNKNOWN
          ? SYNC_HEALTH.HEALTHY
          : row.syncHealth,
    },
  })
  return { ...row, ...updated, newestMsgAt: newest?.timestamp || null }
}

async function runWhatsappSyncHealthWatchdog(ctx) {
  const { prisma, emitWhatsAppToUser, formatConnectionPayload, markConnectionDisconnected } = ctx
  const now = Date.now()

  const connections = await prisma.whatsAppConnection.findMany({
    where: {
      connected: true,
      // instanceName é obrigatório no schema — não usar `{ not: null }` (quebra no Prisma 6).
      status: { not: NUMBER_CONFLICT_STATUS },
    },
    select: {
      userId: true,
      instanceName: true,
      evolutionHost: true,
      status: true,
      connected: true,
      phone: true,
      qrCode: true,
      lastSync: true,
      lastWebhookAt: true,
      syncHealth: true,
      staleDetectedAt: true,
      staleRecoveryCount: true,
      staleLastRecoveryAt: true,
      lastSoftRestartAt: true,
      lastBackfillAt: true,
      lastChatActivityBackfillAt: true,
      createdAt: true,
      groupSyncStatus: true,
      groupSyncProgress: true,
      groupSyncMessage: true,
      groupSyncError: true,
      msgImportStatus: true,
      msgImportTotal: true,
      msgImportDone: true,
      msgImportMessage: true,
      msgImportError: true,
      msgImportRetryAfter: true,
    },
    take: WATCHDOG_BATCH,
    orderBy: [{ lastWebhookAt: "asc" }, { updatedAt: "asc" }],
  })

  let checked = 0
  let markedStale = 0
  let recovering = 0
  let forcedDisconnect = 0
  let seeded = 0

  for (const raw of connections) {
    checked += 1
    let row = raw
    if (!row.lastWebhookAt) {
      row = await seedLastWebhookAtFromCrm(prisma, row)
      if (row.lastWebhookAt) seeded += 1
      // Após seed, só avalia no próximo tick (evita storm de restart no deploy).
      continue
    }

    const newestMsgAt = await newestCrmMessageTimestamp(prisma, row.userId)
    row = { ...row, newestMsgAt }

    const health = String(row.syncHealth || SYNC_HEALTH.UNKNOWN).toUpperCase()
    const unhealthy = health === SYNC_HEALTH.STALE || health === SYNC_HEALTH.RECOVERING
    // Contas já STALE/RECOVERING entram mesmo sem silêncio longo (ex.: outbound manual
    // refresca newestMsgAt e esconderia o clear de falso positivo).
    if (!shouldEvaluateStale(row, now) && !unhealthy) continue

    const active = await accountLooksActive(prisma, row.userId)
    const contactCount = await prisma.crmContact
      .count({ where: { userId: row.userId } })
      .catch(() => 0)
    // Conta madura (muitos contatos) + silêncio longo: CRM quieto PODE ser o próprio zombie.
    // Antes pulávamos por "sem tráfego esperado" e o Luis ficava 3–4h congelado.
    const matureAccount = contactCount >= EMPTY_STORE_CONTACT_MIN
    if (!active && !unhealthy && !matureAccount) continue

    const probe = await probeEvolutionStillOpen(row.instanceName, row.evolutionHost)
    const recoveryCount = Number(row.staleRecoveryCount || 0)
    const scheduleBackfill = typeof ctx.scheduleBackfill === "function" ? ctx.scheduleBackfill : null

    // --- Híbrido (padrão): só soft-restart com prova DURA (Evo > CRM | empty_store) ---
    if (!AUTO_RECOVER) {
      if (!probe.open) {
        console.warn(
          `[sync-health] hybrid evo-not-open ${row.instanceName} status=${probe.status || probe.reason || "n/a"} (keep-alive/reconcile)`,
        )
        continue
      }

      // Cooldown entre soft-restarts
      if (health === SYNC_HEALTH.RECOVERING) {
        const last = row.staleLastRecoveryAt ? new Date(row.staleLastRecoveryAt).getTime() : 0
        if (last && now - last < RECOVERY_COOLDOWN_MS) continue
      }

      const proof = await proveEvolutionAheadOfCrm(prisma, row)
      const hard = isHardZombieProof(proof)

      // Provas de store/silêncio: sem soft-restart/banner — mas backfill o sampleJid (cura real).
      if (proof?.infoOnly || INFO_ONLY_PROOF_REASONS.has(String(proof?.reason || ""))) {
        try {
          const { recordZombieEvent } = require("./zombieEvents")
          await recordZombieEvent(prisma, {
            instanceName: row.instanceName,
            userId: row.userId,
            host: row.evolutionHost || "primary",
            eventType: String(proof.reason || "info_proof"),
            proofReason: proof.reason,
            outcome: "info_only",
            softRestartsTried: recoveryCount,
            meta: {
              gapMs: proof.gapMs || null,
              sampleJid: proof.sampleJid || null,
              contactCount: proof.contactCount || null,
              baselineMsgs: proof.baselineMsgs || null,
            },
          })
        } catch {
          /* ignore */
        }
        console.warn(
          JSON.stringify({
            tag: "sync-health",
            action: "info_only_proof",
            instance: row.instanceName,
            proof: proof?.reason || null,
            sampleJid: proof?.sampleJid || null,
            message: "prova de store/silêncio — sem soft-restart; agenda backfill do gap",
          }),
        )
        // chat_activity/findMessages: Evo tem msg que o CRM não tem → backfill (não restart).
        if (proof?.sampleJid && scheduleBackfill) {
          const lastCa = row.lastChatActivityBackfillAt
            ? new Date(row.lastChatActivityBackfillAt).getTime()
            : 0
          if (Date.now() - lastCa >= CHAT_ACTIVITY_BACKFILL_COOLDOWN_MS) {
            try {
              await prisma.whatsAppConnection
                .update({
                  where: { userId: row.userId },
                  data: { lastChatActivityBackfillAt: new Date() },
                })
                .catch(() => {})
              row.lastChatActivityBackfillAt = new Date()
              scheduleBackfill(row.userId, row.instanceName, String(proof.reason || "chat_activity"), {
                extraTargets: [{ remoteJid: proof.sampleJid }],
              })
            } catch (err) {
              console.warn(`[sync-health] schedule backfill gap ${row.instanceName}:`, err?.message || err)
            }
          }
        }
        // Se estava STALE/RECOVERING por FP antigo e sonda OK → limpa.
        if (unhealthy && (await recentSocketProbeOk(prisma, row.instanceName))) {
          const cleared = await prisma.whatsAppConnection.update({
            where: { userId: row.userId },
            data: {
              syncHealth: SYNC_HEALTH.HEALTHY,
              staleDetectedAt: null,
              staleRecoveryCount: 0,
              staleLastRecoveryAt: null,
            },
          })
          emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(cleared))
          console.warn(`[sync-health] cleared FP banner ${row.instanceName} (sonda OK + prova informativa)`)
        }
        continue
      }

      if (!hard) {
        const silenceRef =
          silenceReferenceMs(row) ||
          (row.newestMsgAt ? new Date(row.newestMsgAt).getTime() : 0) ||
          now
        const expectedTraffic = await accountHasExpectedTraffic(prisma, row.userId)
        const baseline = await accountHadBaselineTraffic(prisma, row.userId, silenceRef)
        const hotAccount =
          expectedTraffic ||
          baseline.hot ||
          (matureAccount && baseline.count >= Math.ceil(MUTUAL_FREEZE_MIN_MSGS / 2))

        // Conta quieta de verdade → pode limpar falso STALE.
        if (!hotAccount) {
          if (unhealthy) {
            const cleared = await prisma.whatsAppConnection.update({
              where: { userId: row.userId },
              data: {
                syncHealth: SYNC_HEALTH.HEALTHY,
                staleDetectedAt: null,
                staleRecoveryCount: 0,
                staleLastRecoveryAt: null,
              },
            })
            emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(cleared))
            console.warn(`[sync-health] cleared quiet ${row.instanceName} (sem baseline quente — tira falso STALE)`)
          } else {
            console.warn(
              `[sync-health] skip quiet ${row.instanceName} silenceMs=${now - silenceRef} baseline=${baseline.count}`,
            )
          }
          continue
        }

        // Conta quente + open + silêncio + sem prova dura: se sonda OK, limpa FP; senão observa.
        if (unhealthy && (await recentSocketProbeOk(prisma, row.instanceName))) {
          const cleared = await prisma.whatsAppConnection.update({
            where: { userId: row.userId },
            data: {
              syncHealth: SYNC_HEALTH.HEALTHY,
              staleDetectedAt: null,
              staleRecoveryCount: 0,
              staleLastRecoveryAt: null,
            },
          })
          emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(cleared))
          console.warn(`[sync-health] cleared FP ${row.instanceName} (sonda OK, sem prova dura)`)
          continue
        }

        console.warn(
          JSON.stringify({
            tag: "sync-health",
            action: "hold_hot_silence",
            instance: row.instanceName,
            proof: proof?.reason || "no_gap",
            silenceMs: now - silenceRef,
            baselineMsgs: baseline.count,
            unhealthy,
            message: "sem prova dura de sonda — observa (sem restart/banner)",
          }),
        )
        continue
      }

      console.warn(
        JSON.stringify({
          tag: "sync-health",
          action: "zombie_proven",
          instance: row.instanceName,
          proof: proof.reason,
          gapMs: proof.gapMs || null,
          jid: proof.sampleJid || null,
          contactCount: proof.contactCount || null,
          baselineMsgs: proof.baselineMsgs || null,
          silenceMs: now - silenceReferenceMs(row),
        }),
      )

      try {
        const { recordZombieEvent } = require("./zombieEvents")
        await recordZombieEvent(prisma, {
          instanceName: row.instanceName,
          userId: row.userId,
          host: row.evolutionHost || "primary",
          eventType: String(proof.reason || "zombie"),
          proofReason: proof.reason,
          outcome: "proven",
          softRestartsTried: recoveryCount,
          meta: {
            gapMs: proof.gapMs || null,
            sampleJid: proof.sampleJid || null,
            contactCount: proof.contactCount || null,
            baselineMsgs: proof.baselineMsgs || null,
          },
        })
      } catch {
        /* ignore */
      }

      const maxRecoveries = MAX_SOFT_RECOVERIES

      if (recoveryCount < maxRecoveries) {
        if (inBootGrace()) {
          console.warn(
            `[sync-health] soft-restart skipped (boot grace) ${row.instanceName} proof=${proof.reason}`,
          )
          continue
        }
        const { assertEvolutionActionAllowed } = require("./evolutionActionGuard")
        const gate = await assertEvolutionActionAllowed({
          action: "restart",
          instanceName: row.instanceName,
          manual: false,
          source: "sync-health.hybrid",
          reason: proof.reason,
          host: row.evolutionHost || "primary",
        })
        if (!gate.allowed) {
          console.warn(
            `[sync-health] soft-restart blocked by guard ${row.instanceName} code=${gate.code}`,
          )
          continue
        }
        recovering += 1
        const recoveringConn = await prisma.whatsAppConnection.update({
          where: { userId: row.userId },
          data: {
            syncHealth: SYNC_HEALTH.RECOVERING,
            staleDetectedAt: row.staleDetectedAt || new Date(),
            staleRecoveryCount: recoveryCount + 1,
            staleLastRecoveryAt: new Date(),
            lastSoftRestartAt: new Date(),
          },
        })
        emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(recoveringConn))

        bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
        let restartOk = false
        try {
          await restartInstance(row.instanceName, {
            source: "sync-health.hybrid",
            reason: proof.reason,
            host: row.evolutionHost || "primary",
          })
          restartOk = true
          console.warn(
            JSON.stringify({
              tag: "sync-health",
              action: "restart",
              mode: "hybrid",
              instance: row.instanceName,
              proof: proof.reason,
              attempt: recoveryCount + 1,
              max: maxRecoveries,
            }),
          )
        } catch (err) {
          console.warn(`[sync-health] restart failed ${row.instanceName}:`, err?.message || err)
          if (err?.code === "EVOLUTION_ACTION_BLOCKED") continue
        }

        await wait(2500)
        const hook = await reassertInstanceWebhook(row.instanceName)
        if (!hook.ok && !hook.skipped) {
          console.warn(`[sync-health] webhook reassert failed ${row.instanceName}:`, hook.error)
        }
        const post = await probeEvolutionStillOpen(row.instanceName, row.evolutionHost)
        if (post.open && scheduleBackfill) {
          scheduleBackfill(row.userId, row.instanceName, `zombie-soft-restart:${proof.reason}`)
        } else if (!post.open) {
          console.warn(
            `[sync-health] pós-restart não-open ${row.instanceName} — mantém connected=false via keep-alive/reconcile (sem logout)`,
          )
        }
        try {
          const { recordZombieEvent } = require("./zombieEvents")
          await recordZombieEvent(prisma, {
            instanceName: row.instanceName,
            userId: row.userId,
            host: row.evolutionHost || "primary",
            eventType: "soft_restart",
            proofReason: proof.reason,
            outcome: restartOk && post.open ? "soft_restart_ok" : "soft_restart_failed",
            softRestartsTried: recoveryCount + 1,
            meta: { postOpen: Boolean(post.open), maxRecoveries },
          })
        } catch {
          /* ignore */
        }
        continue
      }

      // Soft-restarts esgotados: NÃO sobe banner QR (só 401/close confirmado fazem isso).
      // Mantém RECOVERING/observação; espera Evolution reportar close ou nova falha de sonda.
      console.warn(
        JSON.stringify({
          tag: "sync-health",
          action: "soft_restart_exhausted",
          instance: row.instanceName,
          proof: proof.reason,
          recoveries: recoveryCount,
          message: "sem banner QR — aguarda 401/close da Evolution",
        }),
      )
      try {
        const { recordZombieEvent } = require("./zombieEvents")
        await recordZombieEvent(prisma, {
          instanceName: row.instanceName,
          userId: row.userId,
          host: row.evolutionHost || "primary",
          eventType: "soft_restart_exhausted",
          proofReason: proof.reason,
          outcome: "observe",
          softRestartsTried: Math.max(recoveryCount, MAX_SOFT_RECOVERIES),
        })
      } catch {
        /* ignore */
      }
      continue
    }

    // --- Modo agressivo (WHATSAPP_STALE_AUTO_RECOVER=true) ---
    if (!probe.open) {
      forcedDisconnect += 1
      console.warn(
        `[sync-health] evo-not-open ${row.instanceName} probed=${probe.probed} status=${probe.status || probe.reason || "n/a"} → disconnect`,
      )
      const disconnected = await markConnectionDisconnected(row.userId, row, { clearQr: true })
      await prisma.whatsAppConnection
        .update({
          where: { userId: row.userId },
          data: {
            syncHealth: SYNC_HEALTH.UNKNOWN,
            staleDetectedAt: row.staleDetectedAt || new Date(),
          },
        })
        .catch(() => {})
      emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(disconnected))
      continue
    }

    if (health !== SYNC_HEALTH.STALE && health !== SYNC_HEALTH.RECOVERING) {
      const conn = await prisma.whatsAppConnection.update({
        where: { userId: row.userId },
        data: {
          syncHealth: SYNC_HEALTH.STALE,
          staleDetectedAt: row.staleDetectedAt || new Date(),
        },
      })
      markedStale += 1
      console.warn(
        `[sync-health] STALE ${row.instanceName} silenceMs=${now - silenceReferenceMs(row)} lastWebhook=${row.lastWebhookAt?.toISOString?.() || "never"} newestMsg=${newestMsgAt?.toISOString?.() || "never"}`,
      )
      emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(conn))
      row.syncHealth = SYNC_HEALTH.STALE
      row.staleDetectedAt = conn.staleDetectedAt
    }

    if (recoveryCount < MAX_SOFT_RECOVERIES) {
      if (inBootGrace()) {
        console.warn(`[sync-health] aggressive restart skipped (boot grace) ${row.instanceName}`)
        continue
      }
      recovering += 1
      const recoveringConn = await prisma.whatsAppConnection.update({
        where: { userId: row.userId },
        data: {
          syncHealth: SYNC_HEALTH.RECOVERING,
          staleDetectedAt: row.staleDetectedAt || new Date(),
          staleRecoveryCount: recoveryCount + 1,
          staleLastRecoveryAt: new Date(),
          lastSoftRestartAt: new Date(),
        },
      })
      emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(recoveringConn))

      bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
      try {
        await restartInstance(row.instanceName, {
          source: "sync-health.aggressive",
          reason: "auto_recover",
          host: row.evolutionHost || "primary",
        })
        console.warn(
          JSON.stringify({
            tag: "sync-health",
            action: "restart",
            mode: "aggressive",
            instance: row.instanceName,
            attempt: recoveryCount + 1,
            max: MAX_SOFT_RECOVERIES,
          }),
        )
      } catch (err) {
        console.warn(`[sync-health] restart failed ${row.instanceName}:`, err?.message || err)
        if (err?.code === "EVOLUTION_ACTION_BLOCKED") continue
      }

      await wait(2500)
      const hookAgg = await reassertInstanceWebhook(row.instanceName)
      if (!hookAgg.ok && !hookAgg.skipped) {
        console.warn(`[sync-health] webhook reassert failed ${row.instanceName}:`, hookAgg.error)
      }
      const post = await probeEvolutionStillOpen(row.instanceName, row.evolutionHost)
      if (!post.open) {
        console.warn(`[sync-health] pós-restart não-open ${row.instanceName} → disconnect`)
        forcedDisconnect += 1
        const disconnected = await markConnectionDisconnected(row.userId, row, { clearQr: true })
        await prisma.whatsAppConnection
          .update({
            where: { userId: row.userId },
            data: { syncHealth: SYNC_HEALTH.UNKNOWN },
          })
          .catch(() => {})
        emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(disconnected))
      } else if (scheduleBackfill) {
        scheduleBackfill(row.userId, row.instanceName, "aggressive-soft-restart")
      }
      continue
    }

    const stillOpen = await probeEvolutionStillOpen(row.instanceName, row.evolutionHost)
    if (!stillOpen.open) {
      forcedDisconnect += 1
      console.warn(
        `[sync-health] recoveries esgotadas mas evo já fechou ${row.instanceName} → disconnect sem logout`,
      )
      const disconnected = await markConnectionDisconnected(row.userId, row, { clearQr: true })
      await prisma.whatsAppConnection
        .update({
          where: { userId: row.userId },
          data: { syncHealth: SYNC_HEALTH.UNKNOWN, staleDetectedAt: row.staleDetectedAt || new Date() },
        })
        .catch(() => {})
      emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(disconnected))
      continue
    }

    forcedDisconnect += 1
    console.error(
      `[sync-health] forcing disconnect ${row.instanceName} after ${recoveryCount} recoveries (zombie open)`,
    )
    bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
    // logout automático PROIBIDO pela guarda — só marca CRM disconnect.
    console.warn(
      `[sync-health] skip auto logout ${row.instanceName} (guard) — disconnect só no CRM`,
    )
    const disconnected = await markConnectionDisconnected(row.userId, row, { clearQr: true })
    await prisma.whatsAppConnection
      .update({
        where: { userId: row.userId },
        data: {
          syncHealth: SYNC_HEALTH.UNKNOWN,
          staleDetectedAt: row.staleDetectedAt || new Date(),
        },
      })
      .catch(() => {})
    emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(disconnected))
  }

  if (markedStale || recovering || forcedDisconnect || seeded) {
    console.warn(
      `[sync-health] watchdog checked=${checked} seeded=${seeded} stale=${markedStale} recovering=${recovering} disconnected=${forcedDisconnect}`,
    )
  }

  return { checked, seeded, markedStale, recovering, forcedDisconnect }
}

/**
 * Após CLOSE real: tenta restart da instância (sem logout) para voltar online sem QR.
 * Cooldown por instância para não loopar.
 */
async function tryKeepAliveAfterClose(deps, { userId, instanceName, evolutionHost, reason } = {}) {
  if (!KEEP_ALIVE_ENABLED || !instanceName || !userId) {
    return { attempted: false, reason: "disabled_or_missing" }
  }
  if (inBootGrace()) {
    console.warn(
      `[sync-health] keep-alive skipped (boot grace ${Math.round(bootGraceRemainingMs() / 1000)}s) ${instanceName}`,
    )
    return { attempted: false, reason: "boot_grace" }
  }
  // connecting é transitório — restart aqui flapa sessão saudável (ex.: pós-deploy).
  const why = String(reason || "").toLowerCase()
  if (why.includes("connecting")) {
    console.warn(`[sync-health] keep-alive skipped (connecting) ${instanceName}`)
    return { attempted: false, reason: "connecting_transient" }
  }
  const failStreak = keepAliveFailStreak.get(instanceName) || 0
  const cooldown = KEEP_ALIVE_COOLDOWN_MS * Math.min(4, 1 + failStreak)
  const last = keepAliveLastAt.get(instanceName) || 0
  const now = Date.now()
  if (now - last < cooldown) {
    return { attempted: false, reason: "cooldown" }
  }
  keepAliveLastAt.set(instanceName, now)

  const { prisma, emitWhatsAppToUser, formatConnectionPayload } = deps

  await prisma.whatsAppConnection
    .update({
      where: { userId },
      data: {
        syncHealth: SYNC_HEALTH.RECOVERING,
        staleLastRecoveryAt: new Date(),
      },
    })
    .catch(() => {})

  bindInstanceHost(instanceName, evolutionHost || "primary")
  console.warn(`[sync-health] keep-alive restart ${instanceName}`)
  try {
    await restartInstance(instanceName, {
      source: "sync-health.keep-alive",
      reason: why || "close",
      host: evolutionHost || "primary",
    })
  } catch (err) {
    console.warn(`[sync-health] keep-alive restart failed ${instanceName}:`, err?.message || err)
    return {
      attempted: err?.code !== "EVOLUTION_ACTION_BLOCKED",
      ok: false,
      error: err?.message || String(err),
      blocked: err?.code === "EVOLUTION_ACTION_BLOCKED",
    }
  }

  await wait(2500)
  const probe = await probeEvolutionStillOpen(instanceName, evolutionHost)
  if (probe.open) {
    keepAliveFailStreak.delete(instanceName)
    const prev = await prisma.whatsAppConnection
      .findUnique({ where: { userId }, select: { phone: true, phoneDigits: true } })
      .catch(() => null)
    let phonePatch = {}
    if (!prev?.phone) {
      try {
        const info = await fetchInstanceInfo(instanceName).catch(() => null)
        const phone = pickPhone(info)
        if (phone) phonePatch = connectionPhoneData(phone)
      } catch (_) {
        /* phone restore best-effort */
      }
    }
    const conn = await prisma.whatsAppConnection.update({
      where: { userId },
      data: {
        connected: true,
        status: "OPEN",
        qrCode: null,
        // Não marca HEALTHY aqui — só webhook realtime prova sync viva (anti falso-positivo).
        syncHealth: SYNC_HEALTH.RECOVERING,
        staleLastRecoveryAt: new Date(),
        lastSync: new Date(),
        ...phonePatch,
      },
    })
    if (emitWhatsAppToUser && formatConnectionPayload) {
      emitWhatsAppToUser(userId, "whatsapp:status", formatConnectionPayload(conn))
    }
    console.warn(`[sync-health] keep-alive ok ${instanceName}`)
    return { attempted: true, ok: true, conn }
  }

  keepAliveFailStreak.set(instanceName, failStreak + 1)
  await prisma.whatsAppConnection
    .update({
      where: { userId },
      data: { syncHealth: SYNC_HEALTH.UNKNOWN },
    })
    .catch(() => {})
  console.warn(
    `[sync-health] keep-alive ainda fechado ${instanceName} — precisa QR (failStreak=${failStreak + 1})`,
  )
  return { attempted: true, ok: false, reason: "still_closed" }
}

/**
 * Contas connected com silêncio de webhook acima do limiar (alerta admin / ops).
 * Não reinicia sessão — só inventário para /admin/crm-sync-health.
 */
async function getWebhookSilenceAlerts(prisma, { limit = 25, now = Date.now() } = {}) {
  const rows = await prisma.whatsAppConnection.findMany({
    where: {
      connected: true,
      status: { not: NUMBER_CONFLICT_STATUS },
    },
    select: {
      userId: true,
      instanceName: true,
      phone: true,
      status: true,
      connected: true,
      lastWebhookAt: true,
      syncHealth: true,
      staleDetectedAt: true,
      staleRecoveryCount: true,
      staleLastRecoveryAt: true,
      createdAt: true,
    },
    orderBy: [{ lastWebhookAt: "asc" }, { updatedAt: "asc" }],
    take: Math.max(limit * 4, 40),
  })

  const alerts = []
  for (const raw of rows) {
    const newestMsgAt = await newestCrmMessageTimestamp(prisma, raw.userId)
    const conn = { ...raw, newestMsgAt }
    const health = String(conn.syncHealth || SYNC_HEALTH.UNKNOWN).toUpperCase()
    const unhealthy = health === SYNC_HEALTH.STALE || health === SYNC_HEALTH.RECOVERING
    if (!shouldEvaluateStale(conn, now) && !unhealthy) continue

    const expectedTraffic = await accountHasExpectedTraffic(prisma, raw.userId).catch(() => false)
    // Conta quieta sem tráfego esperado: não é alerta (silêncio legítimo).
    if (!expectedTraffic && !unhealthy) continue

    const ref = silenceReferenceMs(conn)
    const silenceAgeMs = ref ? Math.max(0, now - ref) : null
    const user = await prisma.user.findUnique({
      where: { id: raw.userId },
      select: { email: true, name: true },
    })
    alerts.push({
      userId: raw.userId,
      email: user?.email || null,
      name: user?.name || null,
      instanceName: raw.instanceName,
      phone: raw.phone || null,
      status: raw.status,
      syncHealth: health,
      staleRecoveryCount: Number(raw.staleRecoveryCount || 0),
      needsManualReconnect: needsManualReconnect(conn),
      lastWebhookAt: raw.lastWebhookAt,
      newestMsgAt,
      silenceAgeMs,
      silenceAgeMin: silenceAgeMs != null ? Math.round(silenceAgeMs / 60000) : null,
      expectedTraffic: Boolean(expectedTraffic),
      alert:
        unhealthy || needsManualReconnect(conn)
          ? "zombie_or_stale"
          : "webhook_silence",
    })
    if (alerts.length >= limit) break
  }

  alerts.sort((a, b) => (b.silenceAgeMs || 0) - (a.silenceAgeMs || 0))
  return {
    thresholdMs: WEBHOOK_SILENCE_MS,
    thresholdMin: Math.round(WEBHOOK_SILENCE_MS / 60000),
    silentAccounts: alerts.length,
    alerts,
  }
}

module.exports = {
  SYNC_HEALTH,
  SYNC_DISPLAY,
  HEALTHY_PROOF_MS,
  WEBHOOK_SILENCE_MS,
  WEBHOOK_SILENCE_BUSINESS_MS,
  BUSINESS_HOURS_ENABLED,
  BUSINESS_HOUR_START,
  BUSINESS_HOUR_END,
  TRAFFIC_EXPECT_MS,
  RECOVERY_COOLDOWN_MS,
  REALTIME_MAX_AGE_MS,
  ZOMBIE_GAP_MS,
  EMPTY_STORE_CONTACT_MIN,
  hostPersistsChats,
  MUTUAL_FREEZE_SILENCE_MS,
  MUTUAL_FREEZE_BASELINE_MS,
  MUTUAL_FREEZE_MIN_MSGS,
  MUTUAL_FREEZE_ALIGN_MS,
  ONE_SHOT_RECOVERY_REASONS,
  HARD_ZOMBIE_PROOF_REASONS,
  AUTO_RECOVER,
  KEEP_ALIVE_ENABLED,
  BOOT_GRACE_MS,
  inBootGrace,
  bootGraceRemainingMs,
  MAX_SOFT_RECOVERIES,
  touchLastWebhookAt,
  markSyncHealthy,
  resetSyncHealthOnDisconnect,
  appendSyncHealthPayload,
  isHealthySync,
  isStaleSync,
  isDeadSync,
  isDelayedSync,
  isRecoveringSync,
  isHardZombieProof,
  needsManualReconnect,
  sessionReallyDown,
  syncHealthLabel,
  resolveSyncDisplayState,
  proofOfLifeMs,
  runWhatsappSyncHealthWatchdog,
  backfillRecentCrmAfterRecovery,
  tryKeepAliveAfterClose,
  proveEvolutionAheadOfCrm,
  accountLooksActive,
  accountHasExpectedTraffic,
  accountHadBaselineTraffic,
  countBaselineMessagesBeforeSilence,
  newestActivityMsFromRawChats,
  shouldEvaluateStale,
  silenceReferenceMs,
  effectiveWebhookSilenceMs,
  isBusinessHours,
  isRealtimeMessageMs,
  extractNewestMessageMs,
  getWebhookSilenceAlerts,
}

/**
 * Testes unitários leves do watchdog de sync (sem DB/rede).
 * Uso: node scripts/test-whatsapp-sync-health.js
 */
const assert = require("assert")
const {
  shouldEvaluateStale,
  isHealthySync,
  isStaleSync,
  isDeadSync,
  isDelayedSync,
  isRecoveringSync,
  isHardZombieProof,
  appendSyncHealthPayload,
  resolveSyncDisplayState,
  isRealtimeMessageMs,
  newestActivityMsFromRawChats,
  effectiveWebhookSilenceMs,
  isBusinessHours,
  SYNC_HEALTH,
  SYNC_DISPLAY,
  HEALTHY_PROOF_MS,
  WEBHOOK_SILENCE_MS,
  WEBHOOK_SILENCE_BUSINESS_MS,
  BUSINESS_HOURS_ENABLED,
  REALTIME_MAX_AGE_MS,
  AUTO_RECOVER,
  MAX_SOFT_RECOVERIES,
  TRAFFIC_EXPECT_MS,
  RECOVERY_COOLDOWN_MS,
  MUTUAL_FREEZE_SILENCE_MS,
  MUTUAL_FREEZE_MIN_MSGS,
  ONE_SHOT_RECOVERY_REASONS,
  HARD_ZOMBIE_PROOF_REASONS,
  hostPersistsChats,
} = require("../src/lib/whatsappSyncHealth")
const { extractDisconnectCode } = require("../src/lib/zombieEvents")
const { alertConfig } = require("../src/lib/zombieAlerts")

function testShouldEvaluate() {
  const now = Date.now()
  assert.strictEqual(
    shouldEvaluateStale(
      {
        connected: true,
        instanceName: "x",
        status: "OPEN",
        syncHealth: "HEALTHY",
        lastWebhookAt: new Date(now - WEBHOOK_SILENCE_MS - 1000),
        newestMsgAt: new Date(now - WEBHOOK_SILENCE_MS - 1000),
        createdAt: new Date(now - 86400000),
      },
      now,
    ),
    true,
    "conta ativa com silêncio longo deve avaliar",
  )

  assert.strictEqual(
    shouldEvaluateStale(
      {
        connected: true,
        instanceName: "x",
        status: "OPEN",
        syncHealth: "HEALTHY",
        lastWebhookAt: new Date(now - 60_000),
        newestMsgAt: new Date(now - 60_000),
        createdAt: new Date(now - 86400000),
      },
      now,
    ),
    false,
    "silêncio curto não avalia",
  )

  assert.strictEqual(
    shouldEvaluateStale(
      {
        connected: true,
        instanceName: "x",
        status: "OPEN",
        syncHealth: "HEALTHY",
        lastWebhookAt: new Date(now - 30_000),
        newestMsgAt: new Date(now - WEBHOOK_SILENCE_MS - 60_000),
        createdAt: new Date(now - 86400000),
      },
      now,
    ),
    true,
    "replay fresco com msg antiga deve avaliar stale",
  )

  assert.strictEqual(
    shouldEvaluateStale(
      {
        connected: true,
        instanceName: "x",
        status: "OPEN",
        syncHealth: "HEALTHY",
        lastWebhookAt: null,
        createdAt: new Date(now - 60_000),
      },
      now,
    ),
    false,
    "conexão nova sem webhook tem grace",
  )

  assert.strictEqual(
    shouldEvaluateStale(
      {
        connected: true,
        instanceName: "x",
        status: "NUMBER_CONFLICT",
        syncHealth: "HEALTHY",
        lastWebhookAt: new Date(now - WEBHOOK_SILENCE_MS * 3),
        createdAt: new Date(now - 86400000),
      },
      now,
    ),
    false,
    "conflito de número não avalia",
  )
}

function testRealtime() {
  const now = Date.now()
  assert.strictEqual(isRealtimeMessageMs(now - 60_000, now), true)
  assert.strictEqual(isRealtimeMessageMs(now - REALTIME_MAX_AGE_MS - 1000, now), false)
  assert.strictEqual(isRealtimeMessageMs(null, now), false)
}

function testHardProof() {
  // Só socket_probe_fail é prova dura; store/chat_activity = informativo.
  assert.strictEqual(isHardZombieProof({ proven: true, reason: "socket_probe_fail" }), true)
  assert.strictEqual(isHardZombieProof({ proven: true, reason: "chat_activity" }), false)
  assert.strictEqual(isHardZombieProof({ proven: true, reason: "empty_store_zombie" }), false)
  assert.strictEqual(isHardZombieProof({ proven: false, reason: "no_gap" }), false)
  assert.ok(HARD_ZOMBIE_PROOF_REASONS.has("socket_probe_fail"))
  assert.strictEqual(ONE_SHOT_RECOVERY_REASONS.size, 0)
}

function testNewestFromRawChats() {
  const ts = Math.floor(Date.now() / 1000) - 3600
  const newest = newestActivityMsFromRawChats([
    {
      remoteJid: "120363@g.us",
      lastMessage: { messageTimestamp: ts },
    },
    {
      remoteJid: "5511999999999@s.whatsapp.net",
      updatedAt: new Date(Date.now() - 7200e3).toISOString(),
    },
  ])
  assert.ok(newest, "deve ler timestamp de grupo via lastMessage")
  assert.ok(Math.abs(newest - ts * 1000) < 2000)
}

function testLazyCrmSync() {
  const crm = require("../src/lib/crmSync")
  assert.strictEqual(typeof crm.syncSingleChat, "function")
  assert.strictEqual(typeof crm.extractIndividualChats, "function")
  assert.strictEqual(typeof crm.cancelStuckCrmSyncJobs, "function")
  const api = require("../src/lib/whatsappSyncHealth")
  assert.strictEqual(typeof api.backfillRecentCrmAfterRecovery, "function")
}

function testDisconnectExtract() {
  assert.strictEqual(extractDisconnectCode({ data: { statusReason: 440 } }), 440)
  assert.strictEqual(extractDisconnectCode({ data: { statusCode: 401 } }), 401)
  assert.strictEqual(
    extractDisconnectCode({ data: { error: { output: { statusCode: 515 } } } }),
    515,
  )
  assert.strictEqual(extractDisconnectCode({ message: "Timed Out 408" }), 408)
  assert.strictEqual(extractDisconnectCode({ data: { state: "open" } }), null)
}

function testBusinessHoursFlagDefaultOff() {
  assert.strictEqual(BUSINESS_HOURS_ENABLED, false, "business hours deve nascer desligado")
  assert.ok(WEBHOOK_SILENCE_BUSINESS_MS >= 10 * 60 * 1000)
  assert.ok(effectiveWebhookSilenceMs() >= WEBHOOK_SILENCE_MS - 1000 || isBusinessHours())
}

function testHostPersistChatsDefaults() {
  assert.strictEqual(hostPersistsChats("primary"), false, "Evo1/primary não persiste chats")
  assert.strictEqual(hostPersistsChats("secondary"), true, "Evo2/secondary persiste chats")
  assert.strictEqual(hostPersistsChats("canary"), true)
}

function testCamada3DisplayStates() {
  const now = Date.now()

  const ok = appendSyncHealthPayload({
    connected: true,
    status: "OPEN",
    syncHealth: SYNC_HEALTH.HEALTHY,
    lastWebhookAt: new Date(now - 60_000),
  })
  assert.strictEqual(ok.syncState, SYNC_DISPLAY.OK)
  assert.strictEqual(ok.syncHealthy, true)
  assert.strictEqual(ok.syncHealthLabel, "Conectado")
  assert.strictEqual(ok.stale, false)
  assert.strictEqual(ok.syncDead, false)

  const delayed = appendSyncHealthPayload({
    connected: true,
    status: "OPEN",
    syncHealth: SYNC_HEALTH.HEALTHY,
    lastWebhookAt: new Date(now - HEALTHY_PROOF_MS - 60_000),
  })
  assert.strictEqual(delayed.syncState, SYNC_DISPLAY.DELAYED)
  assert.strictEqual(delayed.syncHealthy, false)
  assert.strictEqual(delayed.delayed, true)
  assert.strictEqual(delayed.syncHealthLabel, "Sync atrasada")

  const recovering = appendSyncHealthPayload({
    connected: true,
    status: "OPEN",
    syncHealth: SYNC_HEALTH.RECOVERING,
    lastWebhookAt: new Date(now - 3600e3),
  })
  assert.strictEqual(recovering.syncState, SYNC_DISPLAY.RECOVERING)
  assert.strictEqual(recovering.recovering, true)
  assert.strictEqual(recovering.stale, false)
  assert.strictEqual(recovering.syncHealthy, false)
  assert.strictEqual(isRecoveringSync(recovering), true)

  // OPEN+STALE = sync morta (não "Conectado", não pede QR)
  if (!AUTO_RECOVER) {
    const dead = appendSyncHealthPayload({
      connected: true,
      status: "OPEN",
      syncHealth: SYNC_HEALTH.STALE,
      staleRecoveryCount: 0,
      lastWebhookAt: new Date(now - 3600e3),
    })
    assert.strictEqual(dead.syncState, SYNC_DISPLAY.DEAD)
    assert.strictEqual(dead.syncDead, true)
    assert.strictEqual(dead.syncHealthy, false)
    assert.strictEqual(dead.stale, false)
    assert.strictEqual(dead.syncHealthLabel, "Sync morta")
    assert.strictEqual(isDeadSync(dead), true)

    const needsQr = appendSyncHealthPayload({
      connected: false,
      status: "CLOSE",
      syncHealth: SYNC_HEALTH.STALE,
      lastWebhookAt: new Date(now - 3600e3),
    })
    assert.strictEqual(needsQr.syncState, SYNC_DISPLAY.NEEDS_QR)
    assert.strictEqual(needsQr.stale, true)
    assert.strictEqual(needsQr.syncHealthLabel, "Precisa QR")
  }

  assert.strictEqual(
    resolveSyncDisplayState({
      connected: true,
      status: "OPEN",
      syncHealth: SYNC_HEALTH.UNKNOWN,
      lastInboundAt: new Date(now - 30_000),
    }),
    SYNC_DISPLAY.OK,
  )
  assert.strictEqual(isDelayedSync(delayed), true)
  assert.ok(HEALTHY_PROOF_MS <= 20 * 60_000)
}

testShouldEvaluate()
testRealtime()
testHardProof()
testNewestFromRawChats()
testLazyCrmSync()
testDisconnectExtract()
testBusinessHoursFlagDefaultOff()
testHostPersistChatsDefaults()
testCamada3DisplayStates()
assert.ok(WEBHOOK_SILENCE_MS >= 40 * 60 * 1000, "silêncio default deve ser >= 40min")
assert.ok(TRAFFIC_EXPECT_MS >= 60 * 60 * 1000, "tráfego esperado default >= 1h")
assert.ok(RECOVERY_COOLDOWN_MS >= 15 * 60 * 1000, "cooldown default >= 15min")
assert.ok(MUTUAL_FREEZE_SILENCE_MS >= 45 * 60 * 1000, "mutual freeze silence >= 45min")
assert.ok(MUTUAL_FREEZE_MIN_MSGS >= 10, "mutual freeze min msgs >= 10")
console.log(
  JSON.stringify(
    {
      ok: true,
      silenceMs: WEBHOOK_SILENCE_MS,
      healthyProofMs: HEALTHY_PROOF_MS,
      silenceBusinessMs: WEBHOOK_SILENCE_BUSINESS_MS,
      businessHoursEnabled: BUSINESS_HOURS_ENABLED,
      trafficExpectMs: TRAFFIC_EXPECT_MS,
      recoveryCooldownMs: RECOVERY_COOLDOWN_MS,
      realtimeMaxAgeMs: REALTIME_MAX_AGE_MS,
      mutualFreezeSilenceMs: MUTUAL_FREEZE_SILENCE_MS,
      mutualFreezeMinMsgs: MUTUAL_FREEZE_MIN_MSGS,
      zombieAlertEnabled: alertConfig().enabled,
    },
    null,
    2,
  ),
)

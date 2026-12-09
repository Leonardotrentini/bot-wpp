/* Portão do soft-restart do detector de sessão travada: só reinicia com prova. */
const assert = require("assert")
const path = require("path")

process.env.ZOMBIE_SHADOW_TIMEOUT_MS = "300"
delete process.env.ZOMBIE_RESTART_REQUIRE_PROOF

// Relógio fixo às 14:00 BRT (fora da madrugada) para os cenários integrados.
const realNow = Date.now.bind(Date)
const t = new Date(realNow()); t.setUTCHours(17, 0, 0, 0)
const shift = t.getTime() - realNow()
Date.now = () => realNow() + shift

const pass = (n) => console.log(`✓ ${n}`)
const lib = (f) => require.resolve(path.join("..", "src", "lib", f))
const stub = (file, exports) => { const id = lib(file); require.cache[id] = { id, filename: id, loaded: true, exports } }

const ctx = { calls: [], events: [], findRecent: async () => ({ records: [], pages: 1 }), socket: async () => [] }
stub("evolution.js", {
  bindInstanceHost: () => {},
  restartInstance: async (name, opts) => { ctx.calls.push(["restartInstance", name, opts.reason]) },
  reassertInstanceWebhook: async () => {},
  fetchChatMessages: async () => [],
  findChats: async () => [],
  findRecentMessages: (...a) => ctx.findRecent(...a),
  checkWhatsappNumbers: (...a) => { ctx.calls.push(["probe"]); return ctx.socket(...a) },
})
stub("crmSync.js", { syncSingleChat: async () => ({ imported: 0 }), extractIndividualChats: (r) => r })
stub("webhookLossAlert.js", { notifyWebhookLossConfirmed: async () => {} })
stub("systemAlertReport.js", { recordSystemAlert: async () => {} })
stub("zombieEvents.js", { mapHostLabel: () => "Evo", recordZombieEvent: async (_p, e) => { ctx.events.push(e) } })

const { runZombieUpsertSilenceTick } = require("../src/lib/zombieUpsertSilence")
const gate = require("../src/lib/zombieRestartGate")

function makePrisma({ crmIds = [], restartsToday = 0 } = {}) {
  const now = Date.now()
  const row = {
    id: "c1", userId: "u1", instanceName: "vesto-u1", evolutionHost: "primary", connected: true, status: "open",
    lastMessageUpdateAt: new Date(now - 5 * 60 * 1000), lastWebhookAt: new Date(now - 45 * 60 * 1000),
  }
  return {
    whatsAppConnection: {
      findMany: async ({ where }) => (where?.connected === true && where?.status ? [row] : []),
      findUnique: async () => ({ ...row }),
      update: async () => row,
    },
    user: { findUnique: async () => ({ name: "Conta Teste" }) },
    crmConversation: { findMany: async () => [] },
    crmMessage: {
      count: async () => 100,
      findMany: async ({ where }) => crmIds.filter((id) => where.messageId.in.includes(id)).map((messageId) => ({ messageId })),
      findFirst: async () => null,
    },
    whatsAppEvolutionActionAudit: { count: async () => restartsToday },
  }
}
const rec = (id, fromMe = false) => ({
  key: { id, fromMe, remoteJid: "5511999990000@s.whatsapp.net" },
  messageTimestamp: Math.floor((Date.now() - 20 * 60000) / 1000),
})
const blindStore = async () => ({ records: [], total: 0, pages: 1 })

async function run({ findRecent = blindStore, socket = async () => [], prismaOpts } = {}) {
  gate._resetGateState()
  ctx.calls = []; ctx.events = []; ctx.findRecent = findRecent; ctx.socket = socket
  const res = await runZombieUpsertSilenceTick({ prisma: makePrisma(prismaOpts) })
  return {
    res,
    restarted: ctx.calls.some((c) => c[0] === "restartInstance"),
    probed: ctx.calls.some((c) => c[0] === "probe"),
    skipped: ctx.events.find((e) => e.eventType === "soft_restart_skipped"),
    soft: ctx.events.find((e) => e.eventType === "soft_restart"),
  }
}

;(async () => {
  // --- decisão pura ---
  const d = (o) => gate.decideZombieRestart({ hourBrt: 14, restartsToday: 0, requireProof: true, ...o })
  assert.deepStrictEqual(d({ shadow: { evidence: true } }), { restart: true, reason: "store_missing_messages" })
  assert.deepStrictEqual(d({ shadow: { evidence: false } }), { restart: false, reason: "store_ok_no_loss" })
  assert.strictEqual(d({ shadow: { evidence: null }, socket: "dead", hourBrt: 3 }).reason, "socket_dead")
  assert.strictEqual(d({ shadow: { evidence: null }, socket: "alive", hourBrt: 3 }).reason, "quiet_hours")
  assert.strictEqual(d({ shadow: null, socket: "alive", hourBrt: 6 }).reason, "quiet_hours")
  assert.strictEqual(d({ shadow: null, socket: "alive", hourBrt: 7 }).reason, "blind_once_per_day")
  assert.strictEqual(d({ shadow: null, socket: "alive", restartsToday: 1 }).reason, "blind_daily_cap")
  assert.strictEqual(d({ shadow: { error: "timeout", evidence: false }, socket: "alive" }).reason, "blind_once_per_day")
  assert.strictEqual(d({ shadow: { evidence: false }, requireProof: false }).reason, "legacy_no_gate")
  assert.strictEqual(gate.brtHour(Date.UTC(2026, 11, 9, 2, 30)), 23)
  pass("decisão pura: prova, madrugada, limite diário, kill switch")

  // --- sonda ---
  const err = (m, status) => async () => { const e = new Error(m); if (status) e.status = status; throw e }
  assert.strictEqual(await gate.probeSocket(async () => [], "x"), "alive")
  assert.strictEqual(await gate.probeSocket(err("Connection Closed", 400), "x"), "dead")
  assert.strictEqual(await gate.probeSocket(err("A Evolution não respondeu a tempo (timeout 10s)."), "x"), "dead")
  assert.strictEqual(await gate.probeSocket(err("Evolution HTTP 500", 500), "x"), "unknown")
  assert.strictEqual(await gate.probeSocket(undefined, "x"), "unknown")
  pass("sonda de socket classifica vivo / morto / desconhecido")

  // --- integrado ao detector ---
  const proved = await run({ findRecent: async () => ({ records: [rec("a"), rec("b")], total: 2, pages: 1 }), prismaOpts: { crmIds: ["a"] } })
  assert.ok(proved.restarted && !proved.probed && proved.soft.meta.gate.reason === "store_missing_messages")
  pass("mensagem recebida faltando no CRM → reinicia (sem sondar)")

  const healthy = await run({ findRecent: async () => ({ records: [rec("a")], total: 1, pages: 1 }), prismaOpts: { crmIds: ["a"] } })
  assert.ok(!healthy.restarted && healthy.skipped?.outcome === "store_ok_no_loss" && healthy.res.marked === 0)
  pass("store em dia (caso Vesto 09:22) → NÃO reinicia, registra soft_restart_skipped")

  const dead = await run({ socket: err("Connection Closed", 400), prismaOpts: { restartsToday: 2 } })
  assert.ok(dead.restarted && dead.soft.meta.gate.reason === "socket_dead")
  pass("Evolution sem histórico + socket morto → reinicia mesmo com reinícios no dia")

  const blindOk = await run({ prismaOpts: { restartsToday: 0 } })
  assert.ok(blindOk.restarted && blindOk.soft.meta.gate.reason === "blind_once_per_day")
  const blindCap = await run({ prismaOpts: { restartsToday: 1 } })
  assert.ok(!blindCap.restarted && blindCap.skipped?.outcome === "blind_daily_cap")
  pass("Evolution sem histórico + socket vivo → no máximo 1 reinício por dia (caso Baseset)")

  // cooldown: depois de pular, o tick seguinte não reavalia
  gate._resetGateState()
  ctx.calls = []; ctx.events = []; ctx.findRecent = async () => ({ records: [rec("a")], total: 1, pages: 1 })
  const prisma = makePrisma({ crmIds: ["a"] })
  await runZombieUpsertSilenceTick({ prisma })
  const before = ctx.events.length
  await runZombieUpsertSilenceTick({ prisma })
  assert.strictEqual(ctx.events.filter((e) => e.eventType === "soft_restart_skipped").length, 1)
  assert.ok(ctx.events.length === before)
  pass("após pular, a conta fica 30 min sem reavaliação (sem spam de eventos)")

  process.env.ZOMBIE_RESTART_REQUIRE_PROOF = "false"
  const legacy = await run({ findRecent: async () => ({ records: [rec("a")], total: 1, pages: 1 }), prismaOpts: { crmIds: ["a"] } })
  assert.ok(legacy.restarted && !legacy.skipped)
  delete process.env.ZOMBIE_RESTART_REQUIRE_PROOF
  pass("kill switch ZOMBIE_RESTART_REQUIRE_PROOF=false → comportamento antigo")

  console.log("\nOK — detector só reinicia com prova")
})().catch((e) => { console.error("FALHOU:", e); process.exit(1) })

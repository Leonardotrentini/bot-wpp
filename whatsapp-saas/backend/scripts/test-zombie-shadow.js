/**
 * Modo sombra do detector de zombie — sem rede, sem banco, sem envio.
 * Prova que o cálculo sombra NÃO altera o que o detector faz:
 * a sequência de ações é idêntica com sombra desligada, ligada, com erro e com timeout.
 *
 * node scripts/test-zombie-shadow.js
 */
const assert = require("assert")
const path = require("path")

process.env.ZOMBIE_SHADOW_TIMEOUT_MS = "300"
// Este teste cobre a sombra PASSIVA (comportamento legado). O portão é testado em test-zombie-restart-gate.js.
process.env.ZOMBIE_RESTART_REQUIRE_PROOF = "false"

function pass(name) {
  console.log(`✓ ${name}`)
}

const lib = (f) => require.resolve(path.join("..", "src", "lib", f))
function stub(file, exports) {
  const id = lib(file)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

/** Estado trocado por cenário. */
const ctx = { calls: [], findRecent: async () => ({ records: [], pages: 1 }), events: [] }

stub("evolution.js", {
  bindInstanceHost: () => {},
  restartInstance: async (name, opts) => {
    ctx.calls.push(["restartInstance", name, opts.source, opts.reason])
  },
  reassertInstanceWebhook: async (name) => {
    ctx.calls.push(["reassertInstanceWebhook", name])
  },
  fetchChatMessages: async () => [],
  findChats: async () => {
    ctx.calls.push(["findChats"])
    return []
  },
  findRecentMessages: (...a) => ctx.findRecent(...a),
})
stub("crmSync.js", {
  syncSingleChat: async () => ({ imported: 0 }),
  extractIndividualChats: (raw) => raw,
})
stub("webhookLossAlert.js", { notifyWebhookLossConfirmed: async () => {} })
stub("systemAlertReport.js", {
  recordSystemAlert: async (_p, a) => {
    ctx.calls.push(["recordSystemAlert", a.kind])
  },
})
stub("zombieEvents.js", {
  mapHostLabel: () => "Evo2",
  recordZombieEvent: async (_p, e) => {
    ctx.calls.push(["recordZombieEvent", e.eventType, e.proofReason, e.outcome, e.messagesRecovered])
    ctx.events.push(e)
  },
})

const { runZombieUpsertSilenceTick } = require("../src/lib/zombieUpsertSilence")
const shadowLib = require("../src/lib/zombieShadow")

function makePrisma({ crmIds = [], restartsToday = 0 } = {}) {
  const now = Date.now()
  const row = {
    id: "c1",
    userId: "u1",
    instanceName: "vesto-u1",
    evolutionHost: "secondary",
    connected: true,
    status: "open",
    lastMessageUpdateAt: new Date(now - 5 * 60 * 1000),
    lastWebhookAt: new Date(now - 45 * 60 * 1000),
  }
  return {
    whatsAppConnection: {
      findMany: async ({ where }) => (where?.connected === true && where?.status ? [row] : []),
      findUnique: async () => ({ ...row }),
      update: async ({ data }) => {
        ctx.calls.push(["connection.update", Object.keys(data).sort().join(",")])
        return row
      },
    },
    user: { findUnique: async () => ({ name: "Conta Teste" }) },
    crmConversation: { findMany: async () => [] },
    crmMessage: {
      count: async () => 100,
      findMany: async ({ where }) =>
        crmIds.filter((id) => where.messageId.in.includes(id)).map((messageId) => ({ messageId })),
      findFirst: async () => null,
    },
    whatsAppEvolutionActionAudit: { count: async () => restartsToday },
  }
}

async function runScenario({ disabled = false, findRecent, prismaOpts } = {}) {
  ctx.calls = []
  ctx.events = []
  ctx.findRecent = findRecent || (async () => ({ records: [], pages: 1 }))
  if (disabled) process.env.ZOMBIE_SHADOW_DISABLED = "true"
  else delete process.env.ZOMBIE_SHADOW_DISABLED
  const res = await runZombieUpsertSilenceTick({ prisma: makePrisma(prismaOpts) })
  const soft = ctx.events.find((e) => e.eventType === "soft_restart")
  return { res, calls: ctx.calls, soft }
}

function rec(id, { fromMe = false, jid = "5511999990000@s.whatsapp.net", agoMin = 20 } = {}) {
  return {
    key: { id, fromMe, remoteJid: jid },
    messageTimestamp: Math.floor((Date.now() - agoMin * 60000) / 1000),
  }
}

async function main() {
  // --- helpers puros ---
  const day = shadowLib.brtDayStart(Date.parse("2026-12-08T02:30:00Z")) // 23:30 BRT do dia 07
  assert.strictEqual(day.toISOString(), "2026-12-07T03:00:00.000Z")
  const day2 = shadowLib.brtDayStart(Date.parse("2026-12-08T03:00:00Z")) // 00:00 BRT do dia 08
  assert.strictEqual(day2.toISOString(), "2026-12-08T03:00:00.000Z")
  pass("brtDayStart usa o dia de Brasília")

  const now = Date.now()
  const picked = shadowLib.pickInboundOneToOne(
    [
      rec("in1"),
      rec("out1", { fromMe: true }),
      rec("grp1", { jid: "1203630@g.us" }),
      rec("st1", { jid: "status@broadcast" }),
      rec("old1", { agoMin: 900 }),
      rec("fresh1", { agoMin: 0 }),
      rec("lid1", { jid: "123456@lid" }),
    ],
    { fromMs: now - 3 * 3600e3, toMs: now - 90e3 },
  )
  assert.deepStrictEqual([...picked.keys()].sort(), ["in1", "lid1"])
  pass("pickInboundOneToOne: só recebidas 1:1 dentro da janela")

  // --- comportamento idêntico em todos os cenários ---
  const off = await runScenario({ disabled: true })
  assert.strictEqual(off.res.marked, 1)
  assert.ok(off.soft, "soft_restart gravado")
  assert.ok(!("shadow" in off.soft.meta), "sem sombra quando desligado")
  assert.ok(off.calls.some((c) => c[0] === "restartInstance"))
  pass("sombra desligada: detector roda como hoje, sem campo shadow")

  const on = await runScenario({
    findRecent: async () => ({ records: [rec("a"), rec("b"), rec("c", { fromMe: true })], pages: 1 }),
    prismaOpts: { crmIds: ["a"], restartsToday: 1 },
  })
  assert.deepStrictEqual(on.calls, off.calls)
  assert.strictEqual(on.soft.meta.shadow.inbound1to1, 2)
  assert.strictEqual(on.soft.meta.shadow.missingInCrm, 1)
  assert.strictEqual(on.soft.meta.shadow.evidence, true)
  assert.strictEqual(on.soft.meta.shadow.restartsTodayBrt, 1)
  assert.strictEqual(on.soft.meta.shadow.wouldRestart, true)
  assert.strictEqual(on.soft.meta.restartOk, true)
  pass("sombra ligada (com prova): mesmas ações + shadow no meta")

  const noEvidence = await runScenario({
    findRecent: async () => ({ records: [rec("a")], pages: 1 }),
    prismaOpts: { crmIds: ["a"], restartsToday: 5 },
  })
  assert.deepStrictEqual(noEvidence.calls, off.calls)
  assert.strictEqual(noEvidence.soft.meta.shadow.missingInCrm, 0)
  assert.strictEqual(noEvidence.soft.meta.shadow.wouldRestart, false)
  assert.strictEqual(noEvidence.soft.meta.shadow.capWouldBlock, true)
  pass("sombra diz 'não reiniciaria' e o detector reinicia igual (não aplica o veredito)")

  const blind = await runScenario({ findRecent: async () => ({ records: [], total: 0, pages: 1 }) })
  assert.deepStrictEqual(blind.calls, off.calls)
  assert.strictEqual(blind.soft.meta.shadow.evidence, null)
  assert.strictEqual(blind.soft.meta.shadow.wouldRestart, null)
  pass("Evolution sem histórico: veredito desconhecido (null), não 'não reiniciaria'")

  const boom = await runScenario({
    findRecent: async () => {
      throw new Error("evolution 500")
    },
  })
  assert.deepStrictEqual(boom.calls, off.calls)
  assert.strictEqual(boom.soft.meta.shadow.error, "evolution 500")
  pass("erro na sombra não propaga")

  const t0 = Date.now()
  const hang = await runScenario({ findRecent: () => new Promise(() => {}) })
  assert.deepStrictEqual(hang.calls, off.calls)
  assert.strictEqual(hang.soft.meta.shadow.error, "timeout")
  assert.ok(Date.now() - t0 < 4000 + 300 + 1500, "timeout da sombra respeitado")
  pass("sombra travada estoura o tempo e o detector segue")

  console.log("\nOK — modo sombra não altera o comportamento do detector")
}

main().catch((err) => {
  console.error("FALHOU:", err)
  process.exit(1)
})

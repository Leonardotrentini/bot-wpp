/* Botão Conectar: cliques repetidos não podem reiniciar a sessão a cada clique. */
const assert = require("assert")
const path = require("path")

process.env.EVOLUTION_BASE_URL = "http://evo.test"
process.env.EVOLUTION_API_KEY = "k"
process.env.QR_RECOVER_RESTART_COOLDOWN_MS = "180000"

const guardId = require.resolve(path.join("..", "src", "lib", "evolutionActionGuard"))
require.cache[guardId] = {
  id: guardId, filename: guardId, loaded: true,
  exports: { runGuardedEvolutionAction: async (_meta, fn) => fn(), RESTART_MAX_PER_DAY: 3 },
}

const calls = []
let qrAvailable = false
global.fetch = async (url, opts = {}) => {
  const p = new URL(url).pathname
  calls.push(`${opts.method || "GET"} ${p.split("/").slice(0, 3).join("/")}`)
  const body = p.startsWith("/instance/connect/") && qrAvailable ? { base64: "data:image/png;base64,QR" } : { instance: { state: "open" } }
  return { ok: true, status: 200, text: async () => JSON.stringify(body) }
}

const realNow = Date.now.bind(Date)
let offset = 0
Date.now = () => realNow() + offset

const evo = require("../src/lib/evolution")
// Host já conhecido: evita consultar o banco para descobrir o servidor.
for (const n of ["vesto-a", "vesto-b"]) evo.bindInstanceHost(n, "primary")
const restarts = () => calls.filter((c) => c.includes("/instance/restart")).length

;(async () => {
  const r1 = await evo.recoverQrIfStuck("vesto-a")
  assert.strictEqual(restarts(), 1, "primeiro clique sem QR reinicia uma vez")
  assert.ok(!r1.restartThrottled)

  for (let i = 0; i < 13; i++) await evo.recoverQrIfStuck("vesto-a")
  assert.strictEqual(restarts(), 1, "cliques seguintes dentro de 3 min não reiniciam")
  const r2 = await evo.recoverQrIfStuck("vesto-a")
  assert.strictEqual(r2.restartThrottled, true)
  console.log("✓ 15 cliques em sequência = 1 reinício (antes eram 15)")

  await evo.recoverQrIfStuck("vesto-b")
  assert.strictEqual(restarts(), 2)
  console.log("✓ outra conta não é afetada pelo limite da primeira")

  offset += 181000
  await evo.recoverQrIfStuck("vesto-a")
  assert.strictEqual(restarts(), 3)
  console.log("✓ passado o intervalo, volta a poder reiniciar")

  qrAvailable = true
  const before = restarts()
  const r3 = await evo.recoverQrIfStuck("vesto-a")
  assert.strictEqual(r3.qrReady, true)
  assert.strictEqual(restarts(), before)
  console.log("✓ com QR disponível, nunca reinicia")

  console.log("\nOK — Conectar limitado a 1 reinício a cada 3 min por conta")
})().catch((e) => { console.error("FALHOU:", e); process.exit(1) })

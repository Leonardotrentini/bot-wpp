/* Sonda de socket: precisa consultar número externo (o próprio número vem do cache). */
const assert = require("assert")
const path = require("path")

process.env.WHATSAPP_PROBE_AS_HARD_PROOF = "true"
const lib = (f) => require.resolve(path.join("..", "src", "lib", f))
const stub = (file, exports) => { const id = lib(file); require.cache[id] = { id, filename: id, loaded: true, exports } }

const seen = []
let socketDead = false
stub("evolution.js", {
  bindInstanceHost: () => {},
  getConnectionStateForProbe: async () => ({ instance: { state: "open" } }),
  pickStatus: (d) => d?.instance?.state || "",
  pickConnected: (d) => d?.instance?.state === "open",
  // Simula o Evolution de 09/12: próprio número responde do cache; outros dão 428.
  checkWhatsappNumbers: async (_inst, numbers) => {
    seen.push(numbers[0])
    if (numbers[0] === "5511900000001") return [{ jid: "5511900000001@s.whatsapp.net", exists: true }]
    if (socketDead) { const e = new Error("Connection Closed"); e.status = 400; throw e }
    return [{ jid: `${numbers[0]}@s.whatsapp.net`, exists: false }]
  },
})
stub("evolutionHosts.js", { normalizeHostId: (h) => h || "primary" })

const probe = require("../src/lib/whatsappSocketProbe")
const conn = { instanceName: "vesto-baseset", evolutionHost: "primary", phone: "5511900000001", phoneDigits: "5511900000001" }
const prisma = { whatsAppProbeResult: { create: async () => ({}) } }

;(async () => {
  const ok = await probe.probeOneInstance(prisma, conn)
  assert.strictEqual(seen[0], "5500000000000", "sonda não pode usar o próprio número")
  assert.notStrictEqual(seen[0], conn.phoneDigits)
  assert.strictEqual(ok.probeOk, true)
  assert.strictEqual(ok.zombieSuspect, false)
  console.log("✓ sonda consulta número externo, não o próprio")

  socketDead = true
  for (let i = 1; i <= 3; i++) {
    const r = await probe.probeOneInstance(prisma, conn)
    assert.strictEqual(r.probeOk, false)
    assert.strictEqual(r.zombieSuspect, true)
    assert.strictEqual(r.meta.failStreak, i)
  }
  assert.deepStrictEqual(probe.getProbeHardProof("vesto-baseset")?.reason, "socket_probe_fail")
  console.log("✓ caso Baseset (state open + socket morto): suspeita de zumbi e prova dura após 3 falhas")

  socketDead = false
  await probe.probeOneInstance(prisma, conn)
  assert.strictEqual(probe.getProbeHardProof("vesto-baseset"), null)
  console.log("✓ socket volta → sequência zera")

  console.log("\nOK — sonda enxerga sessão morta que o Evolution marca como aberta")
})().catch((e) => { console.error("FALHOU:", e); process.exit(1) })

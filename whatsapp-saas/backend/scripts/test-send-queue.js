/* Teste da fila de envio por usuário: falha não contamina envios seguintes. */
const assert = require("assert")
const { enqueueUserSend, _chains } = require("../src/lib/sendQueue")

const unhandled = []
process.on("unhandledRejection", (e) => unhandled.push(e))
const silence = console.error
console.error = () => {}

const tick = () => new Promise((r) => setTimeout(r, 20))

;(async () => {
  // 1) falha seguida de sucesso: o segundo envio precisa rodar de verdade
  let calls = 0
  await assert.rejects(enqueueUserSend("u1", async () => { calls++; throw new Error("Connection Closed") }), /Connection Closed/)
  assert.strictEqual(await enqueueUserSend("u1", async () => { calls++; return "ok2" }), "ok2")
  assert.strictEqual(await enqueueUserSend("u1", async () => { calls++; return "ok3" }), "ok3")
  assert.strictEqual(calls, 3)

  // 2) ordem preservada e sem paralelismo, mesmo com falha no meio da fila
  const order = []
  let running = 0
  const mk = (id, fail) => async () => {
    running++; assert.strictEqual(running, 1, "dois envios ao mesmo tempo")
    await tick(); order.push(id); running--
    if (fail) throw new Error("falha " + id)
    return id
  }
  const ps = [enqueueUserSend("u2", mk("a")), enqueueUserSend("u2", mk("b", true)), enqueueUserSend("u2", mk("c"))]
  const settled = await Promise.allSettled(ps)
  assert.deepStrictEqual(order, ["a", "b", "c"])
  assert.deepStrictEqual(settled.map((s) => s.status), ["fulfilled", "rejected", "fulfilled"])

  // 3) usuários diferentes não se bloqueiam
  let slowDone = false
  const slow = enqueueUserSend("u3", async () => { await tick(); await tick(); slowDone = true })
  await enqueueUserSend("u4", async () => "rapido")
  assert.strictEqual(slowDone, false)
  await slow

  // 4) o mapa esvazia e nenhuma promessa fica sem tratamento
  await tick()
  assert.strictEqual(_chains.size, 0, "fila não esvaziou")
  assert.strictEqual(unhandled.length, 0, "promessa sem tratamento")

  console.error = silence
  console.log("test-send-queue: OK (4 cenários)")
})().catch((e) => { console.error = silence; console.error("FALHOU:", e.message); process.exit(1) })

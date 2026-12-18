// Barra de quadros do CRM: timeout não pode esconder os quadros. node backend/scripts/test-quadros-barra-timeout.mjs
import assert from 'node:assert/strict'
import { loadQuadrosWithRetry, readQuadrosCache, writeQuadrosCache } from '../../src/lib/quadrosState.js'

const mem = new Map()
const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) }
const ok = { habilitado: true, quadros: [{ id: 'p', nome: 'Principal' }, { id: 'a', nome: 'Agente IA' }], podeGerenciar: true }
const tick = () => new Promise((r) => setImmediate(r))
const timers = []
const opts = { delays: [1, 2], setTimer: (fn) => timers.push(fn), clearTimer: () => { timers.length = 0 } }
const run = async () => { timers.shift()(); await tick() }

// 1. falha não chama onData (não apaga a lista); a tentativa seguinte traz os quadros
let calls = 0, got = []
let l = loadQuadrosWithRetry(async () => { if (++calls < 2) throw new Error('timeout'); return { data: ok } }, (d) => got.push(d), opts)
assert.equal(await l.promise, null)
assert.equal(got.length, 0)
await run()
assert.deepEqual(got, [ok])
assert.equal(timers.length, 0)

// 2. para de tentar no limite
calls = 0
l = loadQuadrosWithRetry(async () => { calls++; throw new Error('x') }, () => assert.fail(), opts)
await l.promise; await run(); await run()
assert.equal(calls, 3); assert.equal(timers.length, 0)

// 3. trocou de conta: resposta atrasada da anterior é descartada
let done
l = loadQuadrosWithRetry(() => new Promise((r) => (done = r)), () => assert.fail('vazou'), opts)
l.cancel(); done({ data: ok })
assert.equal(await l.promise, null)

// 4. cache é por conta; desligado pelo servidor fica desligado; lixo não quebra
writeQuadrosCache('luis', ok, storage)
assert.equal(readQuadrosCache('luis', storage).quadros.length, 2)
assert.equal(readQuadrosCache('outra', storage).habilitado, false)
writeQuadrosCache('luis', { habilitado: false, quadros: [] }, storage)
assert.equal(readQuadrosCache('luis', storage).habilitado, false)
mem.set('vesto.crm.quadros.cache.z', '{x')
assert.equal(readQuadrosCache('z', storage).habilitado, false)
console.log('OK: barra de quadros resiste a timeout (4 cenários)')

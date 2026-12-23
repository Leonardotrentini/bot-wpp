#!/usr/bin/env node
/**
 * API de mentira para desenhar e testar o CRM sem encostar na produção.
 *
 *   node scripts/mock-api.mjs            porta 4999 (ou MOCK_PORT)
 *   MOCK_EMPTY=1       listas vazias     MOCK_ERROR=1  leituras respondem 500
 *   MOCK_OFFLINE_WA=1  WhatsApp desconectado, com QR
 *
 * Tudo fica na memória até reiniciar. Só usa módulos do Node e não abre nenhuma conexão de saída.
 */
import http from 'node:http'
import { ERROR, HttpError } from './mock-api/util.mjs'
import { users } from './mock-api/seed.mjs'
import registerCrm from './mock-api/crm.mjs'
import registerAgents from './mock-api/agents.mjs'
import registerSdr from './mock-api/sdr.mjs'
import registerMisc from './mock-api/misc.mjs'
import registerAdmin, { clientAccount } from './mock-api/admin.mjs'
import registerMetas from './mock-api/metas.mjs'
import registerChecklist from './mock-api/checklist.mjs'
import registerDisparos from './mock-api/disparos.mjs'
import registerRoteiros from './mock-api/roteiros.mjs'

const PORT = Number(process.env.MOCK_PORT) || 4999
const routes = []
const router = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map((m) => [m, (path, handler) => routes.push({ method: m.toUpperCase(), parts: path.split('/').filter(Boolean), handler })]))
router.get('/health', () => ({ ok: true, mock: true }))
;[registerCrm, registerAgents, registerSdr, registerMisc, registerAdmin, registerMetas, registerChecklist, registerDisparos, registerRoteiros].forEach((register) => register(router))
// Rotas fixas ganham das que têm parâmetro no mesmo lugar.
const rank = (r) => r.parts.map((p) => (p[0] === ':' ? '1' : '0')).join('')
routes.sort((a, b) => (rank(a) < rank(b) ? -1 : 1))

const match = (method, parts) => {
  for (const route of routes) {
    if (route.method !== method || route.parts.length !== parts.length) continue
    const params = {}
    if (route.parts.every((p, i) => (p[0] === ':' ? ((params[p.slice(1)] = parts[i]), true) : p === parts[i]))) return { route, params }
  }
  return null
}
const userOf = (req) => {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  const id = token === 'mock-seller' ? 'u2' : token.startsWith('mock-u:') ? token.slice(7) : 'u1'
  return users.find((u) => u.id === id) || clientAccount(id) || users[0]
}
const readBody = async (req) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try { return JSON.parse(text) ?? {} } catch { throw new HttpError(400, 'BAD_JSON', 'Corpo da requisição inválido.') }
}
const cors = (req) => ({ 'Access-Control-Allow-Origin': req.headers.origin || '*', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS', Vary: 'Origin' })

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const send = (status, body, type = 'application/json; charset=utf-8') => {
    if (res.writableEnded) return
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...cors(req) })
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body)
  }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors(req)); return res.end() }
  if (url.pathname.startsWith('/socket.io')) return send(404, { error: 'NO_SOCKET', message: 'Sem tempo real no servidor de mentira.' })
  try {
    const body = await readBody(req)
    await new Promise((r) => setTimeout(r, 80 + Math.random() * 170))
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    const hit = parts[0] === 'api' ? match(req.method, parts.slice(1)) : null
    if (!hit) {
      console.warn(`UNMOCKED ${req.method} ${url.pathname}`)
      return send(404, { error: 'NOT_FOUND', message: `Rota sem simulação: ${req.method} ${url.pathname}` })
    }
    if (ERROR && req.method === 'GET' && parts[1] !== 'auth') return send(500, { error: 'MOCK_ERROR', message: 'Erro simulado: o servidor não conseguiu responder.' })
    const out = await hit.route.handler({ params: hit.params, query: Object.fromEntries(url.searchParams), body, user: userOf(req) })
    if (out?.__raw) return send(200, out.body, out.type)
    return out?.__status ? send(out.__status, out.body) : send(200, out ?? { ok: true })
  } catch (err) {
    if (err instanceof HttpError) {
      console.warn(`${err.status} ${req.method} ${url.pathname}: ${err.message}`)
      return send(err.status, err.body)
    }
    console.error(`ERRO ${req.method} ${url.pathname}\n${err?.stack || err}`)
    return send(500, { error: 'MOCK_CRASH', message: 'O servidor de mentira falhou. Veja o terminal.' })
  }
})
server.on('error', (err) => { console.error(err.code === 'EADDRINUSE' ? `A porta ${PORT} já está em uso.` : err.stack); process.exit(1) })
server.listen(PORT, 'localhost', () => console.log(`mock-api em http://localhost:${PORT}/api (${routes.length} rotas)`))

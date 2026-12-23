// Administração da plataforma: empresas, usuários, equipe, auditoria e servidores. Pessoas e lojas inventadas.
// Níveis e permissões vêm do próprio backend (arquivo sem dependências), para o mock nunca ficar diferente dele.
import { createRequire } from 'node:module'
import * as S from './seed.mjs'
import { EMPTY, OFFLINE_WA, MIN, HOUR, DAY, iso, ago, ts, newId, norm, round2, spDay, notFound, bad, created, HttpError } from './util.mjs'
import { allSales } from './crm.mjs'

const { LEVELS, LEVEL_KEYS, levelOf, can, staffSessionFields, catalog } = createRequire(import.meta.url)('../../backend/src/lib/adminPermissions.js')
export { staffSessionFields }

const by = (list, id, what) => list.find((x) => x.id === id) || (() => { throw notFound(what) })()
const drop = (list, id) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) list.splice(i, 1) }
/** Número entre 0 e 1 sempre igual para o mesmo texto. */
export const fixed = (text) => { let h = 2166136261; for (const c of String(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); h ^= h >>> 15; h = Math.imul(h, 2246822507); return ((h ^ (h >>> 13)) >>> 0) / 4294967296 }
const FIRST = ['Marina', 'Paulo', 'Sônia', 'Rogério', 'Camila', 'Helena', 'Jéssica', 'Bruno', 'Cláudia', 'Luana', 'Aline', 'Gabriela', 'Renata', 'Daniel', 'Priscila', 'Viviane', 'Sandra', 'Kelly', 'Tereza', 'Isabela', 'Cristiane', 'Débora', 'Natália']
const LAST = ['Ribeiro', 'Lemos', 'Duarte', 'Teixeira', 'Moura', 'Freitas', 'Tavares', 'Fontes', 'Castilho', 'Barreto', 'Nunes', 'Sampaio', 'Coelho', 'Andrade', 'Meireles', 'Campos', 'Porto', 'Lins', 'Brito']
export const person = (i) => `${FIRST[i % FIRST.length]} ${LAST[(i * 7 + 3) % LAST.length]}`
const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '')

// ── contas ──
const plans = [{ id: 'plan-start', name: 'Start', slug: 'start', maxGroups: 10 }, S.plan, { id: 'plan-scale', name: 'Scale', slug: 'scale', maxGroups: 200 }]
// [nome, dias de casa, situação, mensagens por dia, pessoas]
const COMPANIES = EMPTY ? [] : [
  ['Boutique Girassol', 2, 'nao_ativada', 0, 1], ['Ateliê Norte', 6, 'nao_ativada', 0, 2], ['Vila Jeans', 17, 'ok', 90, 2], ['Moda Serra Azul', 33, 'ok', 120, 3],
  ['Jeans do Agreste Confecções e Distribuidora de Moda Masculina', 60, 'ok', 940, 6], ['Grupo Vitória Têxtil', 87, 'precisa_qr', 410, 4], ['Praia & Cia', 114, 'em_queda', 95, 2], ['Rainha do Tricô', 141, 'parada', 40, 1],
  ['Malharia Bom Preço', 168, 'sync_parada', 180, 3], ['Studio Fit', 195, 'suspensa', 60, 2], ['Lingerie Encanto', 222, 'desconectada', 70, 2], ['Kids Mania', 249, 'ok', 560, 3],
  ['Outlet Central', 276, 'vazia', 0, 0], ['Trama Fina', 303, 'ok', 1310, 5], ['Casa do Linho', 330, 'ok', 150, 2], ['Ponto da Malha', 357, 'precisa_qr', 130, 1],
]
const waOf = (kind, k) => {
  if (kind === 'nao_ativada') return null
  if (kind === 'desconectada') return 'disconnected'
  if (k === 0) return { precisa_qr: 'needs_qr', sync_parada: 'dead' }[kind] || 'ok'
  return kind === 'ok' ? [null, 'delayed', 'recovering', null, 'conflict', 'ok'][k] : ['ok', 'ok', 'disconnected', null][k]
}
const seenOf = (kind, k, i) => (kind === 'nao_ativada' && k ? null : ago({ parada: 16 * DAY, suspensa: 25 * DAY, desconectada: 5 * DAY }[kind] || [9 * MIN, 5 * HOUR, 3 * DAY, 19 * DAY][(i + k) % 4]))

const orgs = [{ id: S.org.id, name: S.org.name, createdAt: S.org.createdAt, suspendedAt: null, suspendedReason: null, kind: 'ok', base: EMPTY ? 0 : 180 }]
const accounts = S.users.map((u, i) => ({
  id: u.id, name: u.name, email: u.email, role: u.role, staffLevel: u.role === 'ADMIN' ? 'SUPER' : null, createdAt: ago((400 - i * 40) * DAY), plan: S.plan, org: S.org.id, orgRole: u.orgRole,
  lastSeenAt: ago([MIN, 12 * MIN, 2 * DAY, 3 * HOUR][i]), suspendedAt: null, suspendedReason: null, scannerEnabled: false, quadrosHabilitado: true,
  wa: EMPTY ? null : OFFLINE_WA || u.id === 'u3' ? 'disconnected' : 'ok', phone: u.phone,
}))
let n = 0
const account = (o) => ({ id: `ux${++n}`, role: 'USER', staffLevel: null, plan: plans[0], org: null, orgRole: null, lastSeenAt: null, suspendedAt: null, suspendedReason: null, scannerEnabled: false, quadrosHabilitado: false, wa: null, phone: `551190000${4000 + n}`, ...o })
COMPANIES.forEach(([name, days, kind, base, people], i) => {
  const suspended = kind === 'suspensa'
  orgs.push({ id: `ox${i + 1}`, name, createdAt: ago(days * DAY), suspendedAt: suspended ? ago(20 * DAY) : null, suspendedReason: suspended ? 'Pediu pausa até a próxima coleção' : null, kind, base })
  for (let k = 0; k < people; k++) {
    const who = person(n)
    accounts.push(account({ name: who, email: `${slug(who)}@${slug(name).split('.').slice(0, 2).join('')}.test`, createdAt: ago(Math.max(1, days - k * 9) * DAY), plan: plans[(i + (people > 2 ? 1 : 0)) % 3], org: `ox${i + 1}`, orgRole: k ? 'SELLER' : 'OWNER', wa: waOf(kind, k), lastSeenAt: seenOf(kind, k, i), quadrosHabilitado: i % 2 === 0 }))
  }
})
if (!EMPTY) {
  const blocked = accounts.find((u) => u.org === 'ox12' && u.orgRole === 'SELLER')
  Object.assign(blocked, { suspendedAt: ago(4 * DAY), suspendedReason: 'Saiu da loja' })
  ;[['Renan Siqueira', 'GESTOR', 2 * HOUR], ['Talita Moraes', 'SUPORTE', 25 * MIN], ['Igor Paiva', 'TECNICO', 3 * DAY], ['Marcela Dutra', 'FINANCEIRO', 9 * DAY], ['Otávio Lins', 'ANALISTA', null]].forEach(([name, staffLevel, seen], i) =>
    accounts.push(account({ name, email: `${slug(name)}@plataforma.test`, role: 'ADMIN', staffLevel, createdAt: ago((210 - i * 35) * DAY), lastSeenAt: seen && ago(seen) })))
}
const staffOf = (id) => accounts.find((u) => u.id === id)
const membersOf = (o) => accounts.filter((u) => u.org === o.id).sort((a, b) => (a.orgRole === b.orgRole ? (a.createdAt < b.createdAt ? -1 : 1) : a.orgRole === 'OWNER' ? -1 : 1))
const label = (u) => `${u.name} (${u.email})`
/** Conta de cliente aberta pela equipe ("Ver" ou "Entrar"): usa os dados da loja do mock com o nome dela. */
export const clientAccount = (id) => { const u = accounts.find((x) => x.id === id && x.role !== 'ADMIN'); return u && { id: u.id, name: u.name, email: u.email, phone: u.phone, role: 'USER', orgRole: u.orgRole, orgId: u.org, orgName: orgs.find((o) => o.id === u.org)?.name || null, plan: u.plan } }

// ── indicadores ──
const CONNECTED = ['ok', 'delayed', 'dead', 'recovering']
const dayVolume = (o, back) => {
  const age = (Date.now() - ts(o.createdAt)) / DAY
  if (!o.base || back > age || back < ({ parada: 5, suspensa: 20, desconectada: 2 }[o.kind] || 0)) return 0
  const d = new Date(Date.now() - back * DAY)
  const week = [0.3, 1, 1.1, 1.05, 1, 1.15, 0.6][d.getDay()]
  return Math.round(o.base * week * (0.8 + fixed(`${o.id}${back}`) * 0.4) * (o.kind === 'em_queda' && back < 7 ? 0.2 : 1) * (back ? 1 : Math.max(0.05, d.getHours() / 24)))
}
const daysBack = (from, to) => Array.from({ length: to - from }, (_, i) => from + i)
const total = (o, from, to) => daysBack(from, to).reduce((s, b) => s + dayVolume(o, b), 0)
const situationOf = (c) => {
  if (c.suspendedAt) return { key: 'suspensa', level: 'muted', label: 'Suspensa', reason: 'Acesso ao painel bloqueado.' }
  if (!c.memberCount) return { key: 'vazia', level: 'muted', label: 'Sem usuários', reason: 'Ninguém tem acesso a esta empresa.' }
  if (!c.whatsapp.total) return { key: 'nao_ativada', level: 'warning', label: 'Não ativada', reason: 'Nunca conectou um WhatsApp.' }
  if (c.whatsapp.needsQr) return { key: 'precisa_qr', level: 'critical', label: 'Precisa de QR', reason: c.whatsapp.needsQr === 1 ? '1 número precisa ler o QR Code de novo.' : `${c.whatsapp.needsQr} números precisam ler o QR Code de novo.` }
  if (!c.whatsapp.connected) return { key: 'desconectada', level: 'critical', label: 'Desconectada', reason: 'Nenhum WhatsApp conectado.' }
  if (c.whatsapp.dead) return { key: 'sync_parada', level: 'critical', label: 'Sem sincronizar', reason: c.whatsapp.dead === 1 ? '1 número conectado sem receber mensagens.' : `${c.whatsapp.dead} números conectados sem receber mensagens.` }
  if (Date.now() - (c.lastMessageAt ? ts(c.lastMessageAt) : 0) > 3 * DAY) return { key: 'parada', level: 'warning', label: 'Parada', reason: 'Sem mensagens há mais de 3 dias.' }
  if (c.messages.previous >= 50 && c.messages.total < c.messages.previous / 2) return { key: 'em_queda', level: 'warning', label: 'Em queda', reason: `Mensagens caíram ${Math.round((1 - c.messages.total / c.messages.previous) * 100)}% contra o período anterior.` }
  return { key: 'ok', level: 'ok', label: 'Saudável', reason: null }
}
const periodOf = (q) => ([7, 14, 30].includes(Number(q.days)) ? Number(q.days) : 7)
const salesOf = (o, days, t, previous) => {
  if (o.id !== S.org.id) { const count = (m) => Math.round(m / 85); const value = (m) => round2(count(m) * (640 + fixed(o.id) * 900)); return { count: count(t), amount: value(t), previousCount: count(previous), previousAmount: value(previous) } }
  const rows = allSales(); const cut = Date.now() - days * DAY
  const now = rows.filter((r) => ts(r.confirmedAt) >= cut); const old = rows.filter((r) => ts(r.confirmedAt) < cut && ts(r.confirmedAt) >= cut - days * DAY)
  const sum = (list) => round2(list.reduce((s, r) => s + r.amount, 0))
  return { count: now.length, amount: sum(now), previousCount: old.length, previousAmount: sum(old) }
}
const companyView = (o, days, revenue) => {
  const ms = membersOf(o); const owner = ms.find((u) => u.orgRole === 'OWNER'); const was = ms.filter((u) => u.wa)
  const t = total(o, 0, days); const previous = total(o, days, days * 2); const sent = Math.round(t * 0.46)
  const last = daysBack(0, days * 2).find((b) => dayVolume(o, b))
  const seen = ms.map((u) => u.lastSeenAt).filter(Boolean).sort().pop() || null
  const c = {
    id: o.id, name: o.name, createdAt: o.createdAt, suspendedAt: o.suspendedAt, suspendedReason: o.suspendedReason, memberCount: ms.length, hasStaff: ms.some((u) => u.role === 'ADMIN'),
    owner: owner ? { id: owner.id, name: owner.name, email: owner.email, isStaff: owner.role === 'ADMIN' } : null, plan: owner?.plan ? { id: owner.plan.id, name: owner.plan.name } : null,
    whatsapp: { total: was.length, connected: was.filter((u) => CONNECTED.includes(u.wa)).length, needsQr: was.filter((u) => u.wa === 'needs_qr').length, dead: was.filter((u) => u.wa === 'dead').length },
    messages: { sent, received: t - sent, ai: Math.round(sent * fixed(`ia${o.id}`) * 0.6), total: t, previous }, contacts: { current: Math.round(t / 14), previous: Math.round(previous / 14) },
    sales: revenue ? salesOf(o, days, t, previous) : null, lastMessageAt: last == null ? null : ago(last * DAY + (4 + fixed(o.id) * 40) * MIN), lastSeenAt: seen,
  }
  return { ...c, situation: situationOf(c) }
}
const dailyOf = (list, days) => daysBack(0, days).reverse().map((b) => { const t = list.reduce((s, o) => s + dayVolume(o, b), 0); const sent = Math.round(t * 0.46); return { day: spDay(Date.now() - b * DAY), sent, received: t - sent } })
const overview = (days, revenue) => {
  const list = orgs.map((o) => companyView(o, days, revenue)); const sum = (f) => list.reduce((s, c) => s + (f(c) || 0), 0)
  const situations = {}
  for (const { situation: s } of list) (situations[s.key] ||= { key: s.key, label: s.label, level: s.level, count: 0 }).count += 1
  const rank = { critical: 0, warning: 1 }
  const attention = list.filter((c) => c.situation.level in rank).sort((a, b) => rank[a.situation.level] - rank[b.situation.level] || b.messages.previous - a.messages.previous).map(({ id, name, owner, situation, lastMessageAt }) => ({ id, name, owner, situation, lastMessageAt }))
  const activeIn = (ms) => accounts.filter((u) => u.lastSeenAt && Date.now() - ts(u.lastSeenAt) <= ms).length
  return {
    days, generatedAt: iso(Date.now() - 3 * MIN),
    companies: { total: list.length, new: list.filter((c) => Date.now() - ts(c.createdAt) <= days * DAY).length, situations: Object.values(situations).sort((a, b) => b.count - a.count) },
    users: { total: accounts.length, staff: accounts.filter((u) => levelOf(u)).length, suspended: accounts.filter((u) => u.suspendedAt).length, active24h: activeIn(DAY), active7d: activeIn(7 * DAY) },
    whatsapp: { total: sum((c) => c.whatsapp.total), connected: sum((c) => c.whatsapp.connected), needsQr: sum((c) => c.whatsapp.needsQr), dead: sum((c) => c.whatsapp.dead) },
    messages: { total: sum((c) => c.messages.total), previous: sum((c) => c.messages.previous), sent: sum((c) => c.messages.sent), received: sum((c) => c.messages.received), ai: sum((c) => c.messages.ai) },
    contacts: { current: sum((c) => c.contacts.current), previous: sum((c) => c.contacts.previous) },
    sales: revenue ? { count: sum((c) => c.sales.count), amount: round2(sum((c) => c.sales.amount)), previousCount: sum((c) => c.sales.previousCount), previousAmount: round2(sum((c) => c.sales.previousAmount)) } : null,
    daily: dailyOf(orgs, days), attentionTotal: attention.length, attention: attention.slice(0, 12),
  }
}

// ── auditoria ──
const auditLog = []
const entry = (actor, action, target, organizationId, detail, when) => ({ id: newId('au'), actor: { id: actor.id, name: actor.name, email: actor.email, level: levelOf(actor) }, action, targetType: action.startsWith('empresa') ? 'empresa' : action.startsWith('infra') ? 'servidor' : 'usuario', targetId: target?.id || null, targetLabel: target?.email ? label(target) : target?.name || target?.label || null, organizationId: organizationId || null, detail: detail || null, ip: '192.0.2.10', createdAt: iso(when) })
const record = (user, action, target, org, detail) => auditLog.unshift(entry(staffOf(user.id), action, target, org, detail, Date.now()))
const change = (before, after) => { const out = {}; for (const k of Object.keys(after)) if (String(before[k] ?? null) !== String(after[k] ?? null)) out[k] = { de: before[k] ?? null, para: after[k] ?? null }; return Object.keys(out).length ? out : null }
if (!EMPTY) {
  const staff = accounts.filter((u) => u.role === 'ADMIN'); const clients = accounts.filter((u) => u.org?.startsWith('ox')); const org = (i) => orgs[i % orgs.length]
  const [carlos, renan, talita, igor, marcela, otavio] = staff
  const acts = [
    [talita, 'conta.entrar'], [talita, 'usuario.editar', () => ({ senha: 'redefinida' })], [marcela, 'usuario.plano', () => ({ plano: { de: 'Start', para: 'Pro' } })], [renan, 'empresa.renomear', () => ({ name: { de: 'Trama Fina ME', para: 'Trama Fina' } })],
    [otavio, 'conta.visualizar'], [igor, 'usuario.editar', () => ({ quadrosHabilitado: { de: false, para: true } })], [renan, 'empresa.membro_adicionar', () => ({ papel: 'SELLER' })], [talita, 'usuario.criar'], [carlos, 'infra.criar_servidor'],
    [renan, 'empresa.membro_papel', () => ({ papel: { de: 'SELLER', para: 'OWNER' } })], [renan, 'usuario.suspender', () => ({ motivo: 'Saiu da loja' })], [carlos, 'equipe.nivel', () => ({ nivel: { de: 'Analista', para: 'Suporte' } })], [renan, 'empresa.criar', () => ({ dono: 'marina.duarte@boutiquegirassol.test' })],
    [renan, 'usuario.reativar'], [igor, 'infra.manutencao'], [renan, 'empresa.membro_remover'], [carlos, 'equipe.adicionar', () => ({ nivel: { de: null, para: 'Analista' } })],
    [carlos, 'usuario.excluir'], [renan, 'empresa.reativar'], [carlos, 'empresa.excluir', () => ({ contasExcluidas: 3 })], [carlos, 'equipe.remover', () => ({ nivel: { de: 'Gestor', para: null } })],
  ]
  auditLog.push(entry(renan, 'empresa.suspender', orgs.find((o) => o.kind === 'suspensa'), 'ox10', { motivo: 'Pediu pausa até a próxima coleção' }, Date.now() - 20 * DAY))
  for (let i = 0; i < 46; i++) {
    const [actor, action, detail] = acts[i % acts.length]; const person0 = clients[(i * 5) % clients.length]
    const isTeam = action.startsWith('equipe'); const isOrg = /^empresa\.(criar|renomear|reativar|excluir)/.test(action)
    const target = action.startsWith('infra') ? { id: 'evo2', label: 'Evo 2' } : isTeam ? staff[1 + (i % (staff.length - 1))] : isOrg ? org(i + 1) : person0
    auditLog.push(entry(actor, action, target, isTeam || action.startsWith('infra') ? null : isOrg ? target.id : person0.org, detail?.(), Date.now() - (i * 9 + 1) * HOUR - fixed(i) * 50 * MIN))
  }
  auditLog.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
}

// ── telas ──
const paged = (rows, q, key, size) => { const page = Math.max(1, Number(q.page) || 1); const pageSize = size || Math.min(50, Number(q.pageSize) || 20); return { [key]: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize } }
const userRow = (u) => {
  const o = orgs.find((x) => x.id === u.org)
  return { id: u.id, name: u.name, email: u.email, phone: u.phone || '', role: u.role, scannerEnabled: u.scannerEnabled, scannerEnabledAt: null, quadrosHabilitado: u.quadrosHabilitado, createdAt: u.createdAt, staffLevel: levelOf(u), staffLabel: LEVELS[levelOf(u)]?.label || null, suspendedAt: u.suspendedAt, suspendedReason: u.suspendedReason, lastSeenAt: u.lastSeenAt, whatsappConnected: u.wa ? CONNECTED.includes(u.wa) : null, plan: u.plan, organization: o ? { id: o.id, name: o.name, role: u.orgRole, suspended: Boolean(o.suspendedAt) } : null }
}
const FILTERS = {
  staff: (u) => u.role === 'ADMIN', suspended: (u) => u.suspendedAt || orgs.find((o) => o.id === u.org)?.suspendedAt,
  dormant: (u) => u.role === 'USER' && (!u.lastSeenAt || Date.now() - ts(u.lastSeenAt) > 14 * DAY), no_whatsapp: (u) => u.role === 'USER' && !CONNECTED.includes(u.wa),
}
const orgView = (o) => { const ms = membersOf(o); const owner = ms.find((u) => u.orgRole === 'OWNER'); return { id: o.id, name: o.name, createdAt: o.createdAt, members: ms.map((u) => ({ userId: u.id, name: u.name, email: u.email, role: u.orgRole, joinedAt: u.createdAt, whatsappConnected: CONNECTED.includes(u.wa), whatsappPhone: u.wa ? u.phone : null })), memberCount: ms.length, owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null } }
const teamRow = (u) => ({ id: u.id, name: u.name, email: u.email, level: levelOf(u), levelLabel: LEVELS[levelOf(u)]?.label || 'Sem nível', lastSeenAt: u.lastSeenAt, createdAt: u.createdAt })
const newAccount = (body, extra) => {
  const email = String(body.email || '').trim().toLowerCase()
  if (String(body.name || '').trim().length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || String(body.password || '').length < 6) throw bad('Confira nome, e-mail e senha.')
  if (accounts.some((u) => u.email === email)) throw new HttpError(409, 'EMAIL_IN_USE', 'Este e-mail já está em uso.')
  const u = account({ name: body.name.trim(), email, createdAt: iso(Date.now()), ...extra })
  accounts.push(u)
  return u
}
const newOrg = (name) => { const o = { id: newId('ox'), name, createdAt: iso(Date.now()), suspendedAt: null, suspendedReason: null, kind: 'ok', base: 0 }; orgs.push(o); return o }

const evoExtra = []
const T = { heavyContactsMin: 2000, heavyMsgs24hMin: 400, heavyCap: 12, yellowHeavy: 8, yellowOpen: 40, redOpen: 55, yellowUnhealthy: 2, redUnhealthy: 3, redEmptyStore7d: 5 }
const HEALTH = { ok: 'HEALTHY', delayed: 'UNKNOWN', dead: 'STALE', needs_qr: 'STALE', recovering: 'RECOVERING' }
const SIGNAL = { ok: 'ok', delayed: 'watch', dead: 'watch', needs_qr: 'reconnect', recovering: 'recovering' }
const connections = () => accounts.filter((u) => u.wa).map((u) => {
  const o = orgs.find((x) => x.id === u.org); const second = o && o.id !== S.org.id && Number(o.id.slice(2)) % 3 === 1
  const contacts = 300 + Math.round(fixed(`c${u.id}`) * 3400); const msgs24h = u.wa === 'ok' || u.wa === 'delayed' ? Math.round(((o ? dayVolume(o, 1) : 0) / Math.max(1, membersOf(o).length)) * (0.6 + fixed(u.id))) : 0
  return { userId: u.id, email: u.email, name: u.name, orgId: o?.id || null, orgName: o?.name || null, instanceName: `mock-${u.id}`, evolutionHost: second ? 'secondary' : 'primary', hostLabel: second ? 'Evo 2' : 'Evo 1', connected: CONNECTED.includes(u.wa), status: CONNECTED.includes(u.wa) ? 'OPEN' : 'CLOSE', syncHealth: HEALTH[u.wa] || 'UNKNOWN', syncState: u.wa, needsManualReconnect: u.wa === 'needs_qr', lastWebhookAt: ago({ ok: 2 * MIN, delayed: 50 * MIN, recovering: 25 * MIN }[u.wa] || 30 * HOUR), phone: u.phone, contacts, msgs24h, weight: contacts >= T.heavyContactsMin || msgs24h >= T.heavyMsgs24hMin ? 'heavy' : 'light', signal: SIGNAL[u.wa] || 'offline' }
})
const troubled = (c) => ['reconnect', 'recovering'].includes(c.signal) || ['STALE', 'RECOVERING'].includes(c.syncHealth)
const evoHost = (id, name, rows) => {
  const count = (f) => rows.filter(f).length
  const h = { id, label: name, configured: true, open: count((c) => c.connected), total: rows.length, heavy: count((c) => c.weight === 'heavy'), heavyCap: T.heavyCap, stale: count((c) => c.syncHealth === 'STALE'), recovering: count((c) => c.syncHealth === 'RECOVERING'), unknown: count((c) => c.syncHealth === 'UNKNOWN'), healthy: count((c) => c.syncHealth === 'HEALTHY'), emptyStorePartials7d: 0 }
  const sick = h.stale + h.recovering
  h.emptyStorePartials7d = sick
  h.healthPct = Math.max(0, Math.min(100, Math.round(100 - (h.heavy / T.heavyCap) * 35 - (sick / Math.max(h.open, 1)) * 40 - Math.min(sick, 10) * 2.5)))
  h.level = h.healthPct < 50 || h.heavy >= T.heavyCap || sick >= T.redUnhealthy ? 'red' : h.healthPct < 80 || h.heavy >= T.yellowHeavy || sick >= T.yellowUnhealthy ? 'yellow' : 'green'
  h.advice = { red: `Sobrecarga — hora de subir outra Evolution (${h.heavy}/${T.heavyCap} pesadas, ${h.open} OPEN)`, yellow: `Atenção: ${h.heavy}/${T.heavyCap} pesadas — planejar próxima Evo`, green: 'Capacidade ok' }[h.level]
  return h
}
const evoUsage = (q) => {
  const all = connections(); const term = norm(q.q)
  const hosts = [evoHost('primary', 'Evo 1', all.filter((c) => c.evolutionHost === 'primary')), evoHost('secondary', 'Evo 2', all.filter((c) => c.evolutionHost === 'secondary')), ...evoExtra.filter((h) => h.status === 'ready').map((h) => evoHost(h.slug, h.label, []))]
  const weight = hosts.reduce((s, h) => s + Math.max(h.open, 1), 0)
  const rank = (c) => (c.signal === 'reconnect' ? 0 : c.signal === 'recovering' ? 1 : c.weight === 'heavy' ? 2 : c.connected ? 3 : 4)
  return {
    ok: true, generatedAt: iso(Date.now()), thresholds: T, hosts,
    connections: all.filter((c) => (!q.host || c.evolutionHost === q.host) && (!q.weight || c.weight === q.weight) && (q.unhealthy !== '1' || troubled(c)) && (!term || norm(`${c.orgName} ${c.name} ${c.email} ${c.instanceName}`).includes(term))).sort((a, b) => rank(a) - rank(b) || b.msgs24h - a.msgs24h),
    summary: { totalConnections: all.length, open: all.filter((c) => c.connected).length, heavy: all.filter((c) => c.weight === 'heavy').length, unhealthy: all.filter(troubled).length, avgHealthPct: Math.round(hosts.reduce((s, h) => s + h.healthPct * Math.max(h.open, 1), 0) / weight) },
    provision: { enabled: true, canProvision: true, missingEnv: [], mock: true },
  }
}

export default function register(router) {
  const denied = (message = 'Seu nível de acesso não permite esta ação.') => new HttpError(403, 'FORBIDDEN', message)
  /** Toda rota daqui exige a mesma permissão que no backend. */
  const route = (method, path, permission, handler) => router[method](`/admin${path}`, (req) => {
    const me = staffOf(req.user.id)
    if (!me || !levelOf(me)) throw denied('Acesso restrito à equipe da plataforma.')
    if (!can(me, permission)) throw denied()
    return handler({ ...req, me })
  })
  const notStaff = (u) => { if (u.role === 'ADMIN') throw denied('Esta pessoa é da equipe da plataforma. Remova da equipe antes.') }
  const account0 = (id) => by(accounts, id, 'Usuário'); const company = (id) => orgs.find((o) => o.id === id) || (() => { throw new HttpError(404, 'NOT_FOUND', 'Empresa não encontrada.') })()

  route('get', '/overview', 'overview.view', ({ query, me }) => overview(periodOf(query), can(me, 'revenue.view')))
  route('get', '/companies', 'companies.view', ({ query, me }) => ({ days: periodOf(query), generatedAt: iso(Date.now()), companies: orgs.map((o) => companyView(o, periodOf(query), can(me, 'revenue.view'))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)) }))
  route('get', '/companies/:id', 'companies.view', ({ params, query, me }) => {
    const o = company(params.id); const days = periodOf(query)
    return {
      days, generatedAt: iso(Date.now()), company: companyView(o, days, can(me, 'revenue.view')), daily: dailyOf([o], days),
      members: membersOf(o).map((u) => ({ userId: u.id, name: u.name, email: u.email, role: u.orgRole, isStaff: u.role === 'ADMIN', suspendedAt: u.suspendedAt, lastSeenAt: u.lastSeenAt, whatsapp: u.wa ? { phone: u.phone, connected: CONNECTED.includes(u.wa), state: u.wa } : null })),
      ...(can(me, 'audit.view') ? { audit: auditLog.filter((a) => a.organizationId === o.id).slice(0, 10) } : {}),
    }
  })
  const suspend = (row, body) => Object.assign(row, { suspendedAt: body.suspended ? iso(Date.now()) : null, suspendedReason: (body.suspended && body.reason) || null })
  route('post', '/companies/:id/suspension', 'accounts.suspend', ({ params, body, user }) => {
    const o = company(params.id)
    if (body.suspended && membersOf(o).some((u) => u.role === 'ADMIN')) throw denied('Esta empresa tem alguém da equipe da plataforma e não pode ser suspensa.')
    suspend(o, body); record(user, body.suspended ? 'empresa.suspender' : 'empresa.reativar', o, o.id, body.reason ? { motivo: body.reason } : null)
    return { ok: true, suspended: Boolean(body.suspended) }
  })
  route('post', '/users/:id/suspension', 'accounts.suspend', ({ params, body, user }) => {
    const u = account0(params.id); notStaff(u)
    suspend(u, body); record(user, body.suspended ? 'usuario.suspender' : 'usuario.reativar', u, u.org, body.reason ? { motivo: body.reason } : null)
    return { ok: true, suspended: Boolean(body.suspended) }
  })

  // ── usuários ──
  route('get', '/users', 'users.view', ({ query }) => paged(accounts.filter((u) => (!query.q || norm(`${u.name} ${u.email} ${orgs.find((o) => o.id === u.org)?.name || ''}`).includes(norm(query.q))) && (!FILTERS[query.filter] || FILTERS[query.filter](u))).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(userRow), query, 'users'))
  route('post', '/users', 'users.manage', ({ body, user }) => { const u = newAccount(body, { orgRole: 'OWNER' }); u.org = newOrg(u.name).id; record(user, 'usuario.criar', u, u.org); return created({ user: userRow(u) }) })
  route('patch', '/users/:id', 'users.view', ({ params, body, user, me }) => {
    const u = account0(params.id)
    if (u.role === 'ADMIN' && u.id !== me.id && !can(me, 'team.manage')) throw denied('Só quem gerencia a equipe altera contas da equipe.')
    if (body.email && accounts.some((x) => x.id !== u.id && x.email === body.email)) throw new HttpError(409, 'EMAIL_IN_USE', 'Este e-mail já está em uso.')
    const next = Object.fromEntries(['name', 'email', 'scannerEnabled', 'quadrosHabilitado'].filter((k) => body[k] !== undefined).map((k) => [k, body[k]]))
    if (!Object.keys(next).length && !body.password) throw new HttpError(400, 'EMPTY_UPDATE', 'Nada para atualizar.')
    const detail = { ...change(u, next), ...(body.password ? { senha: 'redefinida' } : {}) }
    Object.assign(u, next); record(user, 'usuario.editar', u, u.org, detail)
    return { user: userRow(u) }
  })
  route('delete', '/users/:id', 'accounts.delete', ({ params, user }) => { const u = account0(params.id); notStaff(u); drop(accounts, u.id); record(user, 'usuario.excluir', u, u.org); return { ok: true } })
  route('patch', '/users/:id/subscription', 'plans.manage', ({ params, body, user }) => { const u = account0(params.id); const p = by(plans, body.planId, 'Plano'); const de = u.plan?.name || null; u.plan = p; record(user, 'usuario.plano', u, u.org, { plano: { de, para: p.name } }); return { user: userRow(u) } })
  route('post', '/users/:id/impersonate', 'impersonate.view', ({ params, body, user, me }) => {
    const mode = body.mode === 'view' ? 'view' : 'full'; const u = account0(params.id)
    if (mode === 'full' && !can(me, 'impersonate.full')) throw denied('Seu nível só permite entrar em modo de visualização.')
    if (u.role === 'ADMIN') throw denied('Não é possível acessar a conta de outro administrador.')
    record(user, mode === 'full' ? 'conta.entrar' : 'conta.visualizar', u, u.org)
    return { token: `mock-u:${u.id}`, mode, user: clientAccount(u.id) }
  })
  route('get', '/plans', 'users.view', () => ({ plans }))

  // ── empresas ──
  route('get', '/organizations', 'companies.view', ({ query }) => paged(orgs.map(orgView).filter((o) => !query.q || norm(`${o.name} ${o.members.map((m) => `${m.name} ${m.email}`).join(' ')}`).includes(norm(query.q))), query, 'organizations'))
  route('get', '/organizations/:id', 'companies.view', ({ params }) => ({ organization: orgView(company(params.id)) }))
  route('post', '/organizations', 'companies.manage', ({ body, user }) => { if (String(body.name || '').trim().length < 2) throw bad('Informe o nome da empresa.'); const u = body.owner ? newAccount(body.owner, { orgRole: 'OWNER' }) : null; const o = newOrg(body.name.trim()); if (u) u.org = o.id; record(user, 'empresa.criar', o, o.id, u ? { dono: u.email } : null); return created({ organization: orgView(o) }) })
  route('patch', '/organizations/:id', 'companies.manage', ({ params, body, user }) => { const o = company(params.id); const detail = change(o, { name: body.name }); o.name = body.name; if (o.id === S.org.id) S.org.name = body.name; record(user, 'empresa.renomear', o, o.id, detail); return { organization: orgView(o) } })
  route('delete', '/organizations/:id', 'accounts.delete', ({ params, user }) => { const o = company(params.id); const ms = membersOf(o); ms.forEach(notStaff); ms.forEach((u) => drop(accounts, u.id)); drop(orgs, o.id); record(user, 'empresa.excluir', o, o.id, { contasExcluidas: ms.length }); return { ok: true } })
  route('post', '/organizations/:id/members/create', 'companies.manage', ({ params, body, user }) => {
    const o = company(params.id); const role = body.role === 'OWNER' ? 'OWNER' : 'SELLER'
    if (role === 'OWNER' && membersOf(o).some((u) => u.orgRole === 'OWNER')) throw new HttpError(409, 'OWNER_EXISTS', 'Esta empresa já tem dono.')
    const u = newAccount(body, { org: o.id, orgRole: role }); record(user, 'empresa.membro_adicionar', u, o.id, { papel: role })
    return created({ organization: orgView(o) })
  })
  route('patch', '/organizations/:id/members/:uid', 'companies.manage', ({ params, body, user }) => {
    const o = company(params.id); const u = account0(params.uid); const de = u.orgRole
    if (body.role === 'OWNER') membersOf(o).forEach((m) => { m.orgRole = 'SELLER' })
    u.orgRole = body.role || de; record(user, 'empresa.membro_papel', u, o.id, { papel: { de, para: u.orgRole } })
    return { organization: orgView(o) }
  })
  route('delete', '/organizations/:id/members/:uid', 'companies.manage', ({ params, user }) => { const o = company(params.id); const u = account0(params.uid); Object.assign(u, { org: null, orgRole: null }); record(user, 'empresa.membro_remover', u, o.id); return { ok: true, organization: orgView(o) } })

  // ── equipe e auditoria ──
  route('get', '/team', 'team.manage', () => ({ team: accounts.filter((u) => u.role === 'ADMIN').sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).map(teamRow), ...catalog() }))
  const setLevel = (user, u, level) => {
    if (u.id === user.id) throw denied('Você não pode mudar o próprio nível.')
    if (level && u.suspendedAt) throw new HttpError(409, 'SUSPENDED', 'Reative esta conta antes de colocar na equipe.')
    const de = LEVELS[levelOf(u)]?.label || null; const action = !level ? 'equipe.remover' : u.role === 'ADMIN' ? 'equipe.nivel' : 'equipe.adicionar'
    Object.assign(u, level ? { role: 'ADMIN', staffLevel: level } : { role: 'USER', staffLevel: null }); record(user, action, u, null, { nivel: { de, para: LEVELS[level]?.label || null } })
    return teamRow(u)
  }
  const inTeam = (id) => { const u = accounts.find((x) => x.id === id && x.role === 'ADMIN'); if (!u) throw new HttpError(404, 'NOT_FOUND', 'Esta pessoa não está na equipe.'); return u }
  route('post', '/team', 'team.manage', ({ body, user }) => {
    const email = String(body.email || '').trim().toLowerCase(); const found = accounts.find((u) => u.email === email)
    if (!LEVEL_KEYS.includes(body.level)) throw bad('Confira e-mail, nível e senha (mínimo 8 caracteres).')
    if (found?.role === 'ADMIN') throw new HttpError(409, 'ALREADY_STAFF', 'Esta pessoa já está na equipe.')
    if (found) return { member: setLevel(user, found, body.level), created: false }
    if (!body.name || !body.password) throw new HttpError(422, 'NEEDS_ACCOUNT', 'Este e-mail ainda não tem conta. Informe nome e senha inicial.')
    return created({ member: setLevel(user, newAccount(body), body.level), created: true })
  })
  route('patch', '/team/:id', 'team.manage', ({ params, body, user }) => { if (!LEVEL_KEYS.includes(body.level)) throw bad('Nível inválido.'); return { member: setLevel(user, inTeam(params.id), body.level) } })
  route('delete', '/team/:id', 'team.manage', ({ params, user }) => { setLevel(user, inTeam(params.id), null); return { ok: true } })
  route('get', '/audit', 'audit.view', ({ query }) => paged(auditLog.filter((a) => (!query.area || a.action.startsWith(`${query.area}.`)) && (!query.q || norm(`${a.targetLabel} ${a.actor.name} ${a.actor.email}`).includes(norm(query.q)))), query, 'entries', 30))

  // ── servidores ──
  route('get', '/evo-usage', 'infra.view', ({ query }) => evoUsage(query))
  route('post', '/evo-hosts', 'infra.manage', ({ user }) => { const k = evoExtra.length + 3; const h = { id: newId('evo'), slug: `evo${k}`, label: `Evo ${k}`, baseUrl: null, status: 'provisioning', railwayServiceId: null, provisionStep: 'create_service', lastError: null, createdAt: iso(Date.now()), updatedAt: iso(Date.now()) }; evoExtra.push(h); record(user, 'infra.criar_servidor', h); setTimeout(() => Object.assign(h, { status: 'ready', provisionStep: 'ready', baseUrl: 'http://localhost/evo-mock' }), 4000).unref?.(); return { ok: true, host: h } })
  route('get', '/evo-hosts/:id', 'infra.view', ({ params }) => ({ ok: true, host: by(evoExtra, params.id, 'Servidor') }))
}

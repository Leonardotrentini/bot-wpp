// Demais rotas: login, empresa, grupos, membros, mensagens, automações, relatórios, Meta, WhatsApp, push e análise.
import * as S from './seed.mjs'
import { EMPTY, OFFLINE_WA, MIN, HOUR, DAY, NOW, iso, ago, ahead, ts, newId, int, pick, chance, sample, round2, norm, clone, spDay, notFound, bad, created, raw, HttpError, avatarUri, productImage, productDataUri, voiceNote, fakeQr } from './util.mjs'
import { allSales, salesSummary, sellerFilter, contactView, visible } from './crm.mjs'
import { staffSessionFields } from './admin.mjs'

const { users, org, plan } = S
const some = (rows) => (EMPTY ? [] : rows())
const by = (list, id, what) => list.find((x) => x.id === id) || (() => { throw notFound(what) })()
const drop = (list, id) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) list.splice(i, 1) }
const userView = (u) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone || '', avatar: u.avatar || null, role: u.role, showReadReceipts: u.showReadReceipts !== false, orgId: u.orgId || org.id, orgRole: u.orgRole, orgName: u.orgName || org.name, plan: u.plan || plan, ...staffSessionFields(u), disparos: u.id === 'u1', checklist: (u.orgId || org.id) === org.id })
const session = (u) => ({ user: userView(u), token: u.orgRole === 'OWNER' ? 'mock' : u.id === 'u2' ? 'mock-seller' : `mock-u:${u.id}` })

// ── grupos, participantes e mensagens de grupo ──
const FIRST = ['Mariana', 'Patrícia', 'Simone', 'Rogério', 'Camila', 'Helena', 'Jéssica', 'Bruno', 'Cláudia', 'Luana', 'Aline', 'Gabriela', 'Renata', 'Daniela', 'Priscila', 'Viviane', 'Sandra', 'Kelly', 'Tereza', 'Isabela', 'Cristiane', 'Débora', 'Natália', 'Lorena', 'Michele', 'Joana', 'Raquel', 'Elaine', 'Tamires', 'Yasmin']
const LAST = ['Ribeiro', 'Lemos', 'Duarte', 'Teixeira', 'Moura', 'Freitas', 'Tavares', 'Fontes', 'Castilho', 'Barreto', 'Nunes', 'Sampaio', 'Coelho', 'Andrade', 'Rocha', 'Meireles', 'Campos', 'Porto', 'Lins', 'Brito']
const people = some(() => Array.from({ length: 120 }, (_, i) => {
  const lead = i < 34 ? S.contacts[i] : null
  const phone = lead?.phone || `551190000${String(3000 + i)}`
  return { id: `${phone}@s.whatsapp.net`, name: lead ? lead.name || 'Sem nome' : i % 17 === 0 ? 'Sem nome' : `${FIRST[i % 30]} ${LAST[(i * 7) % 20]}`, phone, crmContactId: lead?.id || null, memberships: [] }
}))
const groups = some(() => [
  ['g1', 'Lumi Atacado · Lançamentos VIP', 64, 'ativo'], ['g2', 'Revendedoras Lumi — Sudeste', 52, 'ativo'], ['g3', 'Lojistas Jeans e Alfaiataria', 38, 'ativo'], ['g4', 'Promoções relâmpago', 44, 'ativo'], ['g5', 'Feira de Julho 2ª edição — lista de espera e novidades do polo de moda', 27, 'ativo'],
  ['g6', 'Clientes Plus Size', 21, 'pendente'], ['g7', 'Equipe interna Lumi', 6, 'pendente'], ['g8', 'Fornecedores de tecido', 12, 'inativo'], ['g9', 'Black Friday do ano passado', 33, 'inativo'],
].map(([id, name, memberCount, status], i) => ({ id, name, memberCount, status, lastMessage: '', lastMessageAt: null, image: avatarUri(name, i), messagesPerDay: 0, activeMembers: 0, peakHour: '—', description: i % 2 ? '' : 'Novidades toda quinta-feira às 10h. Pedidos pelo privado.', announce: i === 0, restrict: i < 3, owner: '5511900000001@s.whatsapp.net', monitoringEnabled: status === 'ativo', activatedAt: status === 'ativo' ? ago((30 + i * 9) * DAY) : null, messageSyncStatus: status === 'ativo' ? (id === 'g5' ? 'SYNCING' : 'DONE') : 'IDLE', messageSyncProgress: status === 'ativo' ? (id === 'g5' ? 62 : 100) : 0, messagesSyncedCount: 0, messagesLastSyncAt: status === 'ativo' ? ago((i + 1) * 17 * MIN) : null })))
const GROUP_LINES = ['Bom dia meninas! Chegou reposição do vestido midi 😍', 'Eu quero 2 terracota M', 'Qual o valor no atacado?', 'R$ 42,90 a partir de 12 peças, chama no privado pra fechar', 'Alguém já recebeu o pedido de segunda?', 'O meu chegou hoje, veio tudo certinho', 'Tem calça wide leg 44?', 'Segue a foto da coleção nova', 'Amei!!', 'Que horas abre a loja no sábado?', 'Abrimos das 7h às 13h', 'Consegue mandar pelo ônibus da excursão?', 'Quem vai na feira?', 'Eu vou! Bora combinar de ir juntas', 'O link do catálogo é https://catalogo.lumiatacado.test/verao', 'Obrigada 🙏']
const members = {}
const groupMessages = {}
const groupMedia = {}
groups.forEach((g, gi) => {
  const chosen = sample(people, g.memberCount)
  members[g.id] = chosen.map((p, i) => {
    const status = i % 13 === 7 ? 'saiu' : i % 5 === 3 ? 'inativo' : 'ativo'
    const joined = NOW - int(2, 200) * DAY - int(1, 20) * HOUR
    const m = { id: p.id, name: p.name, phone: p.phone, role: i === 0 ? 'superadmin' : i < 3 ? 'admin' : 'member', status, tags: i < 3 ? ['admin'] : [], groups: [g.name], lastActivity: status === 'ativo' ? ago(int(4, 2600) * MIN) : i % 3 ? ago(int(5, 40) * DAY) : null, lastSyncedAt: ago(40 * MIN), joinedAt: iso(joined), leftAt: status === 'saiu' ? ago(int(1, 20) * HOUR + (i % 2 ? 0 : 3 * DAY)) : null, messageCount: status === 'ativo' ? int(1, 46) : 0, avatar: avatarUri(p.name, i) }
    p.memberships.push({ groupId: g.id, groupName: g.name, groupStatus: g.status, member: m })
    return m
  })
  // Alguns entraram nos últimos dias, para "novos membros" ter número.
  members[g.id].slice(4, 4 + int(3, 8)).forEach((m) => { m.joinedAt = ago(int(2, 150) * HOUR) })
  const active = members[g.id].filter((m) => m.status === 'ativo')
  const n = g.status === 'ativo' ? [96, 74, 48, 60, 31][gi] : 0
  let t = NOW - 47 * HOUR
  const list = []
  for (let k = 0; k < n; k++) {
    t += int(2, Math.max(4, Math.floor(((47 * 60) / n) * 1.2))) * MIN
    // De madrugada o grupo fica quieto.
    const h = new Date(t).getHours()
    if (h < 7) t += (7 - h) * HOUR
    if (t > NOW - MIN) t = NOW - (n - k) * MIN
    const fromMe = k % 9 === 0
    const body = GROUP_LINES[(k * 5 + gi) % GROUP_LINES.length]
    const type = body.includes('foto') ? 'image' : k % 23 === 11 ? 'audio' : 'text'
    const m = { id: `${g.id}-m${k}`, messageId: `WG${g.id}${k}`, fromMe, sender: fromMe ? 'Você' : pick(active).name, body: type === 'audio' ? '' : body, type, timestamp: iso(t) }
    if (type === 'image') groupMedia[m.id] = productImage('Coleção nova', k)
    if (type === 'audio') groupMedia[m.id] = voiceNote(5)
    list.push(m)
  }
  groupMessages[g.id] = list
  const last = list[list.length - 1]
  g.lastMessage = last ? (last.body || '🎤 Áudio') : 'Grupo sincronizado do WhatsApp.'
  g.lastMessageAt = last?.timestamp || null
  g.messagesSyncedCount = n
  g.activeMembers = active.length
})
const groupConfigs = {}
const governance = { postingWindowEnabled: true, postingStart: '08:00', postingEnd: '22:00', adminsFullAccess: true, admins: ['+55 (11) 90000-0001'], mediaPolicies: { text: true, image: true, audio: true, video: true, document: false }, antiFloodPerMinute: 6, removeForeignNumbers: true, blockedDdis: ['+1', '+44'], whitelist: '', blacklist: '', keywordRules: [{ id: 'kr1', keyword: 'golpe', action: 'remover' }] }
const x1 = (text) => ({ templates: [{ text, mediaType: 'none', mediaBase64: null, mediaMime: null, mediaName: null }], template: text, minDelaySec: 20, maxDelaySec: 75, maxX1PerUser24h: 2, quietHoursEnabled: true, quietHoursStart: '22:00', quietHoursEnd: '08:00' })
const configOf = (id) => (groupConfigs[id] ||= { governance: clone(governance), statusRules: { enabled: id === 'g1', inactiveAfterHours: 72 }, routines: [{ id: 'r1', type: 'privacidade', description: 'Fechar grupo 22:00 e abrir 08:00', enabled: true }, { id: 'r2', type: 'mensagem-fixada', description: 'Atualizar mensagem fixada toda manhã', enabled: false }], x1Automation: { enabled: id === 'g1', sendX1OnJoin: true, sendX1OnLeave: false, join: x1('Oi! Que bom ter você no grupo 😊 Quer receber o catálogo aqui no privado?'), leave: x1('Vi que você saiu do grupo. Posso te ajudar por aqui?') }, auditLog: id === 'g1' ? [{ id: 'al1', at: ago(5 * HOUR), action: 'governance.save', details: 'Regras de governança atualizadas' }, { id: 'al2', at: ago(2 * DAY), action: 'tag.create', details: 'compradora-frequente' }] : [], snapshots: [], catalogExtras: id === 'g1' ? ['compradora-frequente', 'aniversariante'] : [] })
const syncView = () => ({ status: groups.length ? 'DONE' : 'IDLE', progress: groups.length ? 100 : 0, message: null, error: null, retryAfter: null, groupsLastSync: groups.length ? ago(22 * MIN) : null, groupsCount: groups.length })
const importView = () => { const busy = groups.filter((g) => g.messageSyncStatus === 'SYNCING').length; const total = groups.filter((g) => g.monitoringEnabled).length; return { status: busy ? 'RUNNING' : total ? 'DONE' : 'IDLE', total, done: total - busy, message: null, error: null, retryAfter: null, backfillDays: 2 } }
const limits = () => { const monitored = groups.filter((g) => g.monitoringEnabled).length; return { maxGroups: plan.maxGroups, monitored, remaining: plan.maxGroups - monitored } }
const groupsBody = () => ({ groups, sync: syncView(), import: importView(), limits: limits() })
const setStatus = (ids, status) => { const rows = groups.filter((g) => ids.includes(g.id)); rows.forEach((g) => { g.status = status; g.monitoringEnabled = status === 'ativo'; if (status === 'ativo') { g.activatedAt ||= iso(Date.now()); g.messageSyncStatus = 'DONE'; g.messageSyncProgress = 100; g.messagesLastSyncAt = iso(Date.now()) } }); return rows.length }

// ── mensagens de grupo programadas ──
const media0 = { mediaType: 'none', mediaMime: null, mediaName: null, hasMedia: false }
const templates = some(() => [
  ['Lançamento de quinta', 'Bom dia, meninas! 🌸\n\nA coleção nova já está no catálogo: https://catalogo.lumiatacado.test\n\nPedido mínimo de 12 peças, sortidas.', 'image'], ['Aviso de reposição', 'Voltou! Vestido midi canelado em todas as cores. Quem quer garantir a grade?', 'image'], ['Regras do grupo', 'Bem-vindas! Aqui a gente posta novidades toda quinta. Pedidos só no privado 😊'], ['Horário de feriado', 'Amanhã não teremos expediente. Voltamos na segunda às 8h.'], ['Áudio da Juliana', '', 'audio'],
].map(([name, body, mt], i) => ({ id: `tp${i + 1}`, name, body, ...media0, ...(mt ? { mediaType: mt, mediaMime: mt === 'image' ? 'image/svg+xml' : 'audio/wav', mediaName: mt === 'image' ? 'colecao.svg' : 'recado.wav', hasMedia: true } : {}), mentionsJson: null, linkPreview: true, updatedAt: ago((i * 3 + 1) * DAY) })))
const cadences = some(() => [{ id: 'cd1', name: 'Semana de lançamento', status: 'ativa' }, { id: 'cd2', name: 'Boas-vindas do mês', status: 'pausada' }, { id: 'cd3', name: 'Black Friday', status: 'concluida' }])
const automations = some(() => [
  ['Catálogo toda quinta às 10h', 'ativa', 'weekly', ['g1', 'g2'], 'cd1', 0], ['Bom dia com oferta', 'ativa', 'daily', ['g4'], 'cd1', 1], ['Aviso da feira', 'ativa', 'once', ['g5'], null, 2], ['Lembrete de pagamento', 'pausada', 'weekly', ['g2', 'g3', 'g4'], 'cd2', 3], ['Convite para live', 'concluida', 'once', ['g1'], 'cd3', 1], ['Boas-vindas do grupo de jeans', 'pausada', 'daily', ['g3'], 'cd2', 2],
].map(([name, status, frequency, ids, cadenceId, t], i) => ({ id: `au${i + 1}`, cadenceId, name, status, groupJids: ids, groupNames: ids.map((g) => groups.find((x) => x.id === g).name), templateId: `tp${t + 1}`, body: templates[t]?.body, ...media0, ...(templates[t]?.hasMedia ? { mediaType: 'image', mediaMime: 'image/svg+xml', mediaName: 'colecao.svg', hasMedia: true } : {}), mentionsJson: null, linkPreview: true, frequency, scheduledAt: frequency === 'once' ? (status === 'concluida' ? ago(9 * DAY) : ahead(4 * DAY)) : null, timeOfDay: ['10:00', '08:30', '14:00', '17:00', '19:30', '09:00'][i], weekday: frequency === 'weekly' ? 4 : null, lastRunAt: i % 2 ? ago((i + 1) * 11 * HOUR) : ago(7 * DAY) })))
const history = some(() => Array.from({ length: 46 }, (_, i) => ({ id: `h${i}`, group: groups[i % 5].name, body: templates[i % 4].body, mediaType: i % 4 < 2 ? 'image' : 'none', status: i % 15 === 7 ? 'falhou' : ['lido', 'entregue', 'enviado', 'lido'][i % 4], error: i % 15 === 7 ? 'O WhatsApp não respondeu a tempo.' : null, sentAt: ago((i * 9 + 1) * HOUR) })))
const jobs = {}
const mediaOf = (x) => (x.mediaBase64 !== undefined ? x.mediaBase64 : x.mediaType === 'image' ? productImage('Coleção nova', 2).base64 : x.mediaType === 'audio' ? voiceNote(6).base64 : null)
const lite = ({ mediaBase64, ...x }) => x
const mediaIn = (b, old = {}) => { const mediaType = b.mediaType ?? old.mediaType ?? 'none'; return { mediaType, mediaMime: b.mediaMime ?? old.mediaMime ?? null, mediaName: b.mediaName ?? old.mediaName ?? null, hasMedia: mediaType !== 'none', ...(b.mediaBase64 ? { mediaBase64: b.mediaBase64 } : {}) } }
// Próximo horário de verdade: hoje ou nos próximos 7 dias, no horário e no dia da semana marcados.
const nextRun = (a) => {
  if (a.status !== 'ativa' || a.frequency === 'now') return null
  if (a.frequency === 'once') return a.scheduledAt && ts(a.scheduledAt) > Date.now() ? a.scheduledAt : null
  for (let i = 0; i < 8; i++) {
    const day = spDay(Date.now() + i * DAY)
    const at = ts(`${day}T${a.timeOfDay || '09:00'}:00-03:00`)
    if (at > Date.now() && (a.frequency !== 'weekly' || new Date(`${day}T12:00:00Z`).getUTCDay() === Number(a.weekday))) return iso(at)
  }
  return null
}
automations.forEach((a) => { if (a.frequency === 'once' && a.status === 'ativa') a.scheduledAt = iso(ts(`${spDay(Date.now() + 4 * DAY)}T${a.timeOfDay}:00-03:00`)); a.nextRunAt = nextRun(a) })

// ── relatórios ──
const range = (q) => {
  const now = Date.now()
  if (q.period === 'custom' && q.startDate) return [ts(`${q.startDate}T00:00:00-03:00`), ts(`${q.endDate || q.startDate}T23:59:59-03:00`)]
  if (q.period === 'hoje') return [ts(`${spDay(now)}T00:00:00-03:00`), now]
  return [now - ({ '2d': 2, '7d': 7, '30d': 30 }[q.period] || 7) * DAY, now]
}
const daysOf = ([a, b]) => { const out = []; for (let t = a; spDay(t) <= spDay(b); t += DAY) out.push(spDay(t)); return out }
const overview = (q) => {
  const wanted = String(q.groupIds || q.groupId || '').split(',').filter(Boolean)
  const connected = groups.filter((g) => g.monitoringEnabled)
  const scope = wanted.length ? connected.filter((g) => wanted.includes(g.id)) : connected
  const [a, b] = range(q)
  const inRange = (v) => v && ts(v) >= a && ts(v) <= b
  const all = scope.flatMap((g) => groupMessages[g.id].map((m) => ({ ...m, g })))
  const msgs = all.filter((m) => ts(m.timestamp) >= Math.max(a, NOW - 2 * DAY) && ts(m.timestamp) <= b)
  const mem = scope.flatMap((g) => members[g.id])
  const active = mem.filter((m) => m.status === 'ativo').length
  const pct = (x, y) => (y ? round2((x / y) * 100) : 0)
  const byDay = daysOf([Math.max(a, NOW - 2 * DAY), b]).map((d) => ({ full: d, day: `${d.slice(8)}/${d.slice(5, 7)}`, msgs: msgs.filter((m) => spDay(m.timestamp) === d).length }))
  const tally = {}; msgs.filter((m) => !m.fromMe).forEach((m) => { tally[m.sender] = (tally[m.sender] || 0) + 1 })
  const topMembers = Object.entries(tally).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([name, n]) => ({ name, msgs: n }))
  const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: `${h}h`, count: msgs.filter((m) => new Date(m.timestamp).getHours() === h).length }))
  const comparison = scope.map((g) => { const l = members[g.id]; return { id: g.id, name: g.name, status: g.status, messages: msgs.filter((m) => m.g.id === g.id).length, members: l.length, engagement: pct(l.filter((m) => m.status === 'ativo').length, l.length) } })
  const joins = mem.filter((m) => inRange(m.joinedAt)).length
  return {
    totalGroups: scope.length, totalMembers: new Set(mem.map((m) => m.id)).size, messagesToday: all.filter((m) => spDay(m.timestamp) === spDay(Date.now())).length, engagementRate: pct(active, mem.length), activeLeadsPct: pct(active, mem.length), messagesByDay: byDay, messagesLast7Days: byDay,
    topGroups: scope.map((g) => ({ id: g.id, name: g.name, messages24h: all.filter((m) => m.g.id === g.id && ts(m.timestamp) > NOW - DAY).length })).sort((x, y) => y.messages24h - x.messages24h).slice(0, 5),
    recentActivities: all.slice().sort((x, y) => (x.timestamp < y.timestamp ? 1 : -1)).slice(0, 6).map((m) => ({ id: m.id, text: `${m.sender} em ${m.g.name}: ${m.body || 'áudio'}`, time: `há ${Math.max(1, Math.round((Date.now() - ts(m.timestamp)) / MIN))} min` })),
    period: q.period || '2d', connectedGroupsCount: scope.length, connectedGroups: scope.map(({ id, name }) => ({ id, name })), connectedGroupsLabel: !connected.length ? 'Nenhum grupo conectado' : scope.length === 1 ? scope[0].name : `${scope.length} grupos ${wanted.length ? 'selecionados' : 'conectados'}`, filterMode: wanted.length ? 'selected' : 'all', selectedGroupJids: wanted,
    newLeads: joins, exits: mem.filter((m) => inRange(m.leftAt)).length, activeLeads: active, inactiveLeads: mem.length - active, eligibleLeads: mem.length, totalMessagesInPeriod: msgs.length, totalMessages: msgs.length, topMembers, topMessages: msgs.filter((m) => m.body.length > 18).slice(0, 8).map((m, i) => ({ id: m.id, title: m.body, group: m.g.name, senderName: m.sender, interactions: Math.max(0, 9 - i * 2), replies: 2, reactions: 3 })), groupComparison: comparison, messagesByHour: byHour, responseRate: pct(Object.keys(tally).length, mem.length), memberGrowthPct: pct(joins, mem.length), engagementByGroup: comparison.map((c) => ({ name: c.name, value: Math.max(1, Math.round((c.members * c.engagement) / 100)) })), activeMembers: active, inactiveMembers: mem.length - active,
    meta: { whatsappConnected: connected.length > 0 && !OFFLINE_WA, groupsCount: scope.length, messagesImported: msgs.length > 0, outboundCount: msgs.filter((m) => m.fromMe).length, hasActivity: msgs.length > 0, hasInboundMessages: msgs.some((m) => !m.fromMe), onlyPlatformOutbound: false, messageRetentionDays: 2, periodStart: iso(a), periodEnd: iso(b) },
  }
}
const ADS = ['Vídeo provador midi', 'Carrossel jeans wide leg', 'Foto loja cheia', 'Depoimento lojista', 'Stories · frete grátis', 'Conjunto fitness em movimento'].map((n, i) => ({ id: `ad${i + 1}`, name: n, campaignName: ['Atacado · Coleção Verão', 'Jeans · clique no WhatsApp', 'Atacado · Coleção Verão', 'Remarketing catálogo', 'Lookalike lojistas SP', 'Lookalike lojistas SP'][i], thumbnailUrl: i === 3 ? null : productDataUri(n, i), status: i === 4 ? 'PAUSED' : 'ACTIVE', w: [9, 7, 6, 4, 3, 2][i] }))
const metaDash = (days) => {
  const k = Math.max(0.35, days)
  const row = (base, w) => { const spend = round2(base * w * k); const clicks = Math.round(spend * 1.32); const impressions = Math.round(clicks * 41); return { spend, clicks, impressions, cpc: round2(spend / clicks), cpm: round2((spend / impressions) * 1000), ctr: round2((clicks / impressions) * 100) } }
  const campaigns = [['Atacado · Coleção Verão', 41], ['Jeans · clique no WhatsApp', 28], ['Lookalike lojistas SP', 19], ['Remarketing catálogo', 9]].map(([name, b], i) => ({ id: `camp${i + 1}`, name, ...row(b, 1 + i * 0.04) }))
  const t = (f) => round2(campaigns.reduce((s, c) => s + c[f], 0))
  const summary = { spend: t('spend'), clicks: t('clicks'), impressions: t('impressions'), reach: Math.round(t('impressions') * 0.62) }
  Object.assign(summary, { cpc: round2(summary.spend / summary.clicks), cpm: round2((summary.spend / summary.impressions) * 1000), ctr: round2((summary.clicks / summary.impressions) * 100) })
  const topAds = ADS.map((x) => ({ id: x.id, name: x.name, campaignName: x.campaignName, thumbnailUrl: x.thumbnailUrl, clicks: Math.round(x.w * 5 * k), leads: x.w > 2 ? Math.max(1, Math.round(x.w * k * 0.35)) : 0, sales: x.w > 3 ? Math.round(x.w * k * 0.06) : 0, spend: round2(x.w * 3 * k), destinationUrl: 'https://catalogo.lumiatacado.test', storyUrl: null, adsManagerUrl: null }))
  return { ok: true, account: { id: 'act_1000200030004000', name: 'Lumi Atacado · Anúncios', currency: 'BRL', status: 1 }, summary, campaigns, topAds, syncedAt: iso(Date.now()) }
}
let meta = EMPTY ? null : { pixelId: '100020003000400', facebookPageId: '200030004000500', wabaIds: ['200030004000500'], sendMode: 'automatico_por_origem', sendModeLabel: 'Automático por origem', sendModes: [{ id: 'pixel_site', label: 'Pixel do site' }, { id: 'dataset_whatsapp', label: 'Dataset do WhatsApp' }, { id: 'automatico_por_origem', label: 'Automático por origem' }], enabled: true, sendQuotes: true, sendPurchases: true, testEventCode: '', hasAccessToken: true, accessTokenHint: '••••k3Fq', connected: true, lastEventAt: ago(18 * MIN), lastEventName: 'LeadQualified', lastError: null, lastSuccess: true, updatedAt: ago(6 * DAY), wabaDatasetId: '300040005000600', adAccountId: 'act_1000200030004000', adsEnabled: true, hasAdsAccessToken: true, adsAccessTokenHint: '••••Zp81', adsConfigured: true, adsVerified: true, adsConnected: true, lastAdsSyncAt: ago(34 * MIN), lastAdsError: null, vestoPublicKey: 'pk_mock_lumi_0001', allowedOrigins: ['https://lp.lumiatacado.test'], lpWhatsapp: '5511900000001', lpWhatsappMsg: 'Oi! Vi o site e quero comprar no atacado.', lpMessages: ['Oi! Vi o site e quero comprar no atacado.', 'Olá, quero o catálogo de vocês'], lpRotatorMode: 'sequential', lpSellers: [{ label: 'Juliana', phone: '5511900000002' }, { label: 'Rafael', phone: '5511900000003' }], lpGroupInviteUrl: '' }
const count = (rows, f) => { const m = {}; rows.forEach((r) => { const k = f(r); m[k] = (m[k] || 0) + 1 }); return Object.entries(m).sort((a, b) => b[1] - a[1]) }
const dashboard = ({ query: q, user }) => {
  const rng = range(q)
  const inR = (v) => ts(v) >= rng[0] && ts(v) <= rng[1]
  const scope = sellerFilter(user, q.sellerUserId)
  const cs = S.contacts.filter(scope).filter((c) => !c.archived)
  const convs = S.conversations.filter(scope).filter((v) => v.status !== 'archived')
  const acts = cs.flatMap((c) => S.activities[c.id] || []).filter((x) => inR(x.at))
  const of = (t) => acts.filter((x) => x.type === t)
  const sales = allSales().filter(scope).filter((s) => inR(s.confirmedAt))
  const sm = salesSummary(sales)
  const g = overview(q)
  const newContacts = cs.filter((c) => inR(c.createdAt)).length
  const inBoth = Math.round(newContacts * 0.18)
  const groupOnly = Math.max(0, g.newLeads - inBoth)
  const total = newContacts + groupOnly
  const quotes = of('quote_saved')
  const qualified = new Set(cs.filter((c) => c.tagIds.includes('t1') && (S.activities[c.id] || []).some((x) => inR(x.at)))).size
  const conversions = { conversationStarted: newContacts, leadQualified: qualified, quote: quotes.length, purchase: sm.count, metaConversationStarted: newContacts }
  const days = daysOf(rng)
  const m = meta?.adsEnabled ? metaDash((rng[1] - rng[0]) / DAY) : null
  const spend = m?.summary.spend || 0
  const per = (n) => (spend && n ? round2(spend / n) : null)
  const attrRows = cs.filter((c) => c.attribution && c.attribution.source !== 'ctwa')
  const tagGroups = String(q.funnelTagGroups || '').split(';').map((x) => x.split(',').filter(Boolean)).filter((x) => x.length)
  const status = (s) => convs.filter((v) => v.status === s).length
  const padrao = S.stages.filter((s) => s.quadroId === 'qd1').sort((x, y) => x.sortOrder - y.sortOrder)
  return {
    filters: { period: q.period || '7d', periodStart: iso(rng[0]), periodEnd: iso(rng[1]), startDate: spDay(rng[0]), endDate: spDay(rng[1]), groupIds: String(q.groupIds || '').split(',').filter(Boolean), metaPeriod: q.metaPeriod || '7d' },
    groups: g,
    crm: {
      overview: { open: status('open'), pending: status('pending'), resolved: status('resolved'), unread: convs.filter((v) => v.unreadCount).length, contacts: cs.length, conversationsStarted: newContacts },
      funnel: padrao.map((s) => ({ stageId: s.id, stageName: s.name, color: s.color, count: convs.filter((v) => v.kanbanStageId === s.id).length })),
      funnelEvents: days.map((date) => { const d = acts.filter((x) => spDay(x.at) === date); const n = (t) => d.filter((x) => x.type === t).length; return { date, lead_created: n('lead_created'), quote_saved: n('quote_saved'), purchase_confirmed: n('purchase_confirmed'), stage_changed: n('stage_changed') } }),
      conversions, quotes: { count: quotes.length, withAmount: quotes.length, totalAmount: round2(quotes.reduce((s, x) => s + (x.payload.amount || 0), 0)) },
      sales: { summary: sm, byDay: days.map((date) => { const d = sales.filter((s) => spDay(s.confirmedAt) === date); return { date, count: d.length, amount: round2(d.reduce((s, x) => s + x.amount, 0)) } }) },
      tags: S.tags, tagFunnelCounts: tagGroups.map((ids) => cs.filter((c) => c.tagIds.some((t) => ids.includes(t))).length), funnelTagGroups: tagGroups,
    },
    meta: { connected: Boolean(meta?.enabled), adsEnabled: Boolean(meta?.adsEnabled), adsConfigured: Boolean(meta?.adsConfigured), summary: m?.summary || null, conversions, campaigns: m?.campaigns || [], topAdsByClicks: m?.topAds || [], topAds: m?.topAds || [], account: m?.account || null, syncedAt: m?.syncedAt || null, error: m ? null : 'NOT_CONNECTED', message: m ? null : 'Integração Meta não configurada.', lastSyncAt: meta?.lastAdsSyncAt || null },
    attribution: { total: attrRows.length * 3, bySource: some(() => [['facebook', 21], ['instagram', 17], ['google', 5], ['direto', 3]].map(([source, c]) => ({ source, count: c }))), byCampaign: count(cs.filter((c) => c.attribution), (c) => c.attribution.campaign).map(([campaign, c]) => ({ campaign, count: c })), byContent: some(() => ADS.slice(0, 4).map((x) => ({ content: x.name, count: x.w }))) },
    leads: { total, fromCrm: newContacts, fromGroups: g.newLeads, crmOnly: newContacts - inBoth, groupOnly, both: inBoth, conversationsStarted: newContacts, newGroupMembers: g.newLeads },
    computed: { costPerLead: per(total), costPerQualifiedLead: per(qualified), costPerSale: per(sm.count), costPerNewSale: per(sm.byCustomerType.new.count), roas: spend && sm.totalAmount ? round2(sm.totalAmount / spend) : null, roasNew: spend && sm.byCustomerType.new.totalAmount ? round2(sm.byCustomerType.new.totalAmount / spend) : null },
    meta_info: { groupsRetentionDays: 2, groupsRetentionMode: 'rolling', crmRangeNote: 'CRM usa o período completo selecionado.', metaLastSyncAt: meta?.lastAdsSyncAt || null, partialErrors: [] },
  }
}

// ── WhatsApp ──
let wa = { connected: !OFFLINE_WA && !EMPTY, pairing: null, since: null }
const waView = () => ({ connected: wa.connected, qr: wa.connected || (EMPTY && !wa.since) ? null : fakeQr(), pairingCode: wa.pairing?.code || null, pairingPhone: wa.pairing?.phone || null, lastSync: wa.connected ? iso(Date.now() - 40_000) : null, status: wa.connected ? 'OPEN' : 'CONNECTING', phone: wa.connected ? '5511900000001' : null, phoneFormatted: wa.connected ? '+55 (11) 90000-0001' : null, numberConflict: false, instanceName: 'lumi-carlos', sync: syncView(), import: importView(), syncState: wa.connected ? 'ok' : null, syncHealth: wa.connected ? 'HEALTHY' : null, syncHealthLabel: null, syncHealthMessage: null, stale: false, syncDead: false, delayed: false, recovering: false, lastWebhookAt: wa.connected ? iso(Date.now() - 25_000) : null })

// ── análise de conversas ──
const criteria = [['primeira_resposta', 'Primeira resposta e saudação', 'A primeira mensagem é personalizada e termina com pergunta?', 1], ['regra_ouro_perguntas', 'Regra de Ouro — Perguntas', 'Quantas mensagens terminam sem pergunta?', 1.2], ['qualificacao', 'Qualificação antes de apresentar', 'O vendedor entendeu o perfil antes de mostrar produto?', 1], ['apresentacao_preco', 'Apresentação direcionada com preço', 'Mandou foto com preço e sugestão para o perfil?', 1], ['pedido_fechamento', 'Pedido de fechamento', 'Fez pergunta de ação para fechar?', 1.2], ['follow_up', 'Follow-up e retomada', 'Retomou com abordagens diferentes quando o lead parou?', 1]].map(([id, label, description, weight]) => ({ id, label, description, weight }))
const systemPrompt = 'Você é um auditor de vendas por WhatsApp para o atacado de moda. Avalie cada critério de 1 a 5, cite trechos curtos da conversa e diga o que deveria ter sido feito.'
const profile = (name) => ({ id: newId('pf'), name, enabled: true, criteria: clone(criteria), systemPrompt, model: 'gpt-4o-mini', temperature: 0.2, maxTokens: 2500, minMessages: 2, maxMessages: 80, locale: 'pt-BR', createdAt: ago(50 * DAY), updatedAt: ago(8 * DAY) })
const profiles = some(() => [profile('Análise de vendas'), profile('Só follow-up')])
const runs = {}
const eligible = (q, user) => { const ids = [].concat(q.sellerUserIds || []).flatMap((x) => String(x).split(',')).filter(Boolean); const min = Number(q.minMessages) || 2; return S.conversations.filter((v) => (user.orgRole === 'OWNER' ? !ids.length || ids.includes(v.userId) : v.userId === user.id)).filter((v) => { const l = S.messages[v.id]; const last = l[l.length - 1]?.timestamp; return l.length >= min && (!q.periodFrom || last >= iso(ts(q.periodFrom))) && (!q.periodTo || last <= iso(ts(q.periodTo))) }) }
const FAILS = { primeira_resposta: ['Respondeu com saudação genérica, sem falar do produto do anúncio.', 'Chame pelo nome e cite a peça que trouxe o lead.'], regra_ouro_perguntas: ['Várias mensagens terminaram sem pergunta.', 'Termine cada mensagem com uma pergunta simples.'], qualificacao: ['Mandou o catálogo antes de saber se era loja ou revenda.', 'Pergunte primeiro para quem a pessoa vende.'], apresentacao_preco: ['Enviou foto sem o preço.', 'Mande foto, preço e a grade sugerida juntos.'], pedido_fechamento: ['Informou o total e esperou o cliente decidir.', 'Pergunte: fica melhor PIX ou cartão?'], follow_up: ['Parou na primeira mensagem sem resposta.', 'Tente até três vezes, com assuntos diferentes.'] }
const analyze = (run, v, i) => {
  const c = S.contacts.find((x) => x.id === v.contactId)
  const scores = Object.fromEntries(criteria.map((k, n) => [k.id, 1 + ((i * 3 + n * 2 + v.userId.charCodeAt(1)) % 5)]))
  const overallScore = round2(Object.values(scores).reduce((a, b) => a + b, 0) / criteria.length)
  const quote = (me) => S.messages[v.id].find((m) => m.fromMe === me && m.body && m.body.length < 90)?.body || null
  const failures = criteria.filter((k) => scores[k.id] <= 3).map((k) => ({ criterionId: k.id, criterionName: k.label, nota: scores[k.id], issue: FAILS[k.id][0], quote: quote(true), positiveQuote: scores[k.id] === 3 ? quote(true) : null, suggestion: FAILS[k.id][1] }))
  return { id: `${run.id}-${i}`, runId: run.id, profileId: run.profileId, userId: v.userId, conversationId: v.id, messageCount: S.messages[v.id].length, scores, failures, summary: overallScore >= 3.4 ? 'Boa condução: entendeu o perfil, mostrou opções com preço e puxou o fechamento.' : 'O lead demonstrou interesse, mas ficou sem próxima pergunta depois do preço.', strengths: ['Resposta rápida', 'Tom simpático'].slice(0, 1 + (i % 2)), weaknesses: failures.slice(0, 3).map((f) => FAILS[f.criterionId][0]), overallScore, resumoGeral: { momentoCritico: 'Depois do preço, a conversa ficou sem pergunta e o lead parou de responder.', acaoPrioritaria: 'Retome hoje com uma sugestão de grade e pergunte a forma de pagamento.' }, analyzedAt: iso(Date.now()), contactName: c?.name || null, lastMessagePreview: S.previewOf(S.messages[v.id].at(-1)) }
}
const summarize = (rows) => {
  const label = (id) => criteria.find((c) => c.id === id)?.label || id
  const top = (list, n) => count(list, (f) => f.criterionId).slice(0, n).map(([criterionId, c]) => ({ criterionId, label: label(criterionId), count: c }))
  const sellers = users.map((u) => { const mine = rows.filter((r) => r.userId === u.id); const fails = mine.flatMap((r) => r.failures); return { userId: u.id, sellerName: u.name, conversationCount: mine.length, avgScores: Object.fromEntries(criteria.map((k) => [k.id, mine.length ? round2(mine.reduce((s, r) => s + r.scores[k.id], 0) / mine.length) : null])), overallAvg: mine.length ? round2(mine.reduce((s, r) => s + r.overallScore, 0) / mine.length) : null, topFailureAreas: top(fails, 5), recurringWeaknesses: count(mine.flatMap((r) => r.weaknesses), (w) => w.toLowerCase()).slice(0, 8).map(([text, c]) => ({ text, count: c })), sampleSummaries: mine.slice(0, 3).map((r) => r.summary) } }).filter((s) => s.conversationCount).sort((a, b) => a.overallAvg - b.overallAvg)
  const orgTopIssues = top(rows.flatMap((r) => r.failures), 6)
  return { sellers, orgTopIssues, totalAnalyzed: rows.length, narrative: rows.length ? [`Foram analisadas ${rows.length} conversa(s) de ${sellers.length} vendedor(es).`, `Principais áreas com falhas na equipe: ${orgTopIssues.map((i) => `${i.label} (${i.count}x)`).join(', ')}.`, ...sellers.map((s) => `${s.sellerName}: ${s.conversationCount} conversa(s), nota média ${s.overallAvg}/5.`)].join('\n') : 'Nenhuma conversa analisada neste lote.' }
}
const tick = (run) => {
  if (run.status !== 'running') return run
  run.doneConversations = Math.min(run.totalConversations, Math.floor((Date.now() - ts(run.startedAt)) / (6000 / Math.max(1, run.totalConversations))))
  if (run.doneConversations >= run.totalConversations) Object.assign(run, { status: 'done', finishedAt: iso(Date.now()), sellerSummaries: summarize(run._rows) })
  return run
}
const runView = ({ _rows, ...r }) => r

export default function register(r) {
  // ── login e empresa ──
  r.post('/auth/login', ({ body }) => { const email = norm(body.email); return session(users.find((u) => u.email === email) || (email.includes('vendedor') ? users[1] : users[0])) })
  r.post('/auth/register', ({ body }) => { if (body.name) users[0].name = body.name; return created(session(users[0])) })
  r.post('/auth/accept-invite', () => session(users[1]))
  r.get('/auth/me', ({ user }) => ({ user: userView(user) }))
  r.put('/auth/profile', ({ user, body }) => { for (const k of ['name', 'phone', 'avatar', 'showReadReceipts']) if (k in body) user[k] = body[k]; return { user: userView(user) } })
  const memberView = (u, i) => ({ userId: u.id, name: u.name, email: u.email, avatarUrl: u.avatar || null, role: u.orgRole, joinedAt: ago((400 - i * 60) * DAY), invitedAt: null, whatsapp: { connected: !OFFLINE_WA && u.id !== 'u3', status: !OFFLINE_WA && u.id !== 'u3' ? 'connected' : 'disconnected', phone: u.phone, updatedAt: ago(HOUR) } })
  const invites = some(() => [{ id: 'inv1', email: 'nova.vendedora@lumiatacado.test', name: 'Larissa Pontes', role: 'SELLER', expiresAt: ahead(5 * DAY), createdAt: ago(2 * DAY) }])
  const ownerOnly = (user) => { if (user.orgRole !== 'OWNER') throw new HttpError(403, 'FORBIDDEN', 'Disponível só para o dono da empresa.') }
  r.get('/org', ({ user }) => ({ organization: org, role: user.orgRole, isOwner: user.orgRole === 'OWNER' }))
  r.get('/org/members', ({ user }) => { ownerOnly(user); return { members: users.map(memberView), pendingInvites: invites } })
  r.get('/org/sellers', ({ user }) => { ownerOnly(user); return { sellers: users.map(memberView) } })
  r.post('/org/members/invite', ({ body }) => { const inv = { id: newId('inv'), email: body.email, name: body.name, role: 'SELLER', expiresAt: ahead(7 * DAY), createdAt: iso(Date.now()) }; invites.unshift(inv); return created({ invite: { ...inv, inviteUrl: `http://localhost:5181/accept-invite?token=${inv.id}` } }) })
  r.delete('/org/members/:id', ({ params, user }) => { if (params.id === user.id) throw new HttpError(400, 'CANNOT_REMOVE_SELF', 'O dono não pode remover a si mesmo.'); drop(users, params.id); return { ok: true } })
  r.patch('/org/members/:id/avatar', ({ params, body }) => { const u = by(users, params.id, 'Membro'); u.avatar = body.avatar || null; return { member: memberView(u, 0) } })

  // ── grupos ──
  r.get('/groups', groupsBody)
  r.post('/groups/discover', () => ({ ok: true, message: `${groups.length} grupos encontrados.`, ...groupsBody() }))
  r.post('/groups/sync', () => ({ ok: true, message: 'Grupos sincronizados.', ...groupsBody() }))
  r.post('/groups/select', ({ body }) => { const n = setStatus(body.groupIds || [], 'ativo'); return { ok: true, updated: n, activated: n, skipped: 0, message: `${n} grupo(s) ativado(s).`, ...groupsBody() } })
  r.post('/groups/status', ({ body }) => { const n = setStatus(body.groupIds || [], body.status); return { ok: true, updated: n, activated: n, skipped: 0, status: body.status, ...groupsBody() } })
  r.get('/groups/messages/:id/media', ({ params }) => groupMedia[params.id] || (() => { throw notFound('Mídia') })())
  r.get('/groups/:id/messages', ({ params, query }) => { const g = by(groups, params.id, 'Grupo'); return { groupName: g.name, messages: groupMessages[g.id].slice(-(Number(query.limit) || 100)) } })
  r.get('/groups/:id', ({ params }) => {
    const g = by(groups, params.id, 'Grupo'); const l = groupMessages[g.id]; const hours = count(l, (m) => new Date(m.timestamp).getHours())
    const cfg = configOf(g.id)
    return { group: { ...g, messagesPerDay: Math.round(l.length / 2), peakHour: hours[0] ? `${hours[0][0]}h` : '—' }, members: members[g.id], activity: daysOf([NOW - 6 * DAY, NOW]).map((d, i) => ({ day: `${d.slice(8)}/${d.slice(5, 7)}`, msgs: l.filter((m) => spDay(m.timestamp) === d).length || (g.status === 'ativo' && i < 5 ? 14 + ((i * 17) % 30) : 0) })), settings: cfg.settings || { governance: cfg.governance }, config: cfg, meta: { messageRetentionDays: 2 } }
  })
  r.get('/groups/:id/members/:mid/timeline', ({ params }) => {
    const g = by(groups, params.id, 'Grupo'); const m = by(members[g.id], params.mid, 'Membro')
    const events = groupMessages[g.id].filter((x) => x.sender === m.name).map((x) => ({ type: 'message', at: x.timestamp, label: x.body || 'Enviou um áudio', messageType: x.type, messageId: x.messageId }))
    if (m.joinedAt) events.push({ type: 'joined', at: m.joinedAt, label: 'Entrou no grupo', messageType: null, messageId: null })
    if (m.leftAt) events.push({ type: 'left', at: m.leftAt, label: 'Saiu do grupo', messageType: null, messageId: null })
    return { member: m, events: events.sort((a, b) => (a.at < b.at ? 1 : -1)), meta: { retentionFloor: ago(2 * DAY), retentionDays: 2, source: 'database', messageSyncStatus: g.messageSyncStatus, messagesSyncedCount: g.messagesSyncedCount, messagesLastSyncAt: g.messagesLastSyncAt } }
  })
  r.post('/groups/:id/messages/sync', ({ params }) => { const g = by(groups, params.id, 'Grupo'); Object.assign(g, { messageSyncStatus: 'DONE', messageSyncProgress: 100, messagesLastSyncAt: iso(Date.now()) }); return { ok: true, message: 'Mensagens sincronizadas.', import: importView() } })
  r.put('/groups/:id/config', ({ params, body }) => {
    const g = by(groups, params.id, 'Grupo'); const cfg = configOf(g.id)
    const parts = ['settings', 'governance', 'statusRules', 'routines', 'x1Automation', 'auditLog', 'snapshots', 'catalogExtras'].filter((k) => body[k] !== undefined); if (!parts.length) throw bad('Informe ao menos uma seção para salvar.'); for (const k of parts) cfg[k] = body[k]
    let updated = 0
    if (cfg.statusRules?.enabled) members[g.id].forEach((m) => { if (m.role === 'member' && m.status === 'ativo' && Date.now() - ts(m.lastActivity || m.joinedAt) > cfg.statusRules.inactiveAfterHours * HOUR) { m.status = 'inativo'; updated++ } })
    return { ok: true, settings: cfg.settings || { governance: cfg.governance }, config: cfg, statusRulesApplied: cfg.statusRules?.enabled ? { updated } : null }
  })
  const deliveries = {}
  const dels = (id) => (deliveries[id] ||= id === 'g1' ? members.g1.slice(5, 14).map((m, i) => ({ id: `x${i}`, kind: i % 4 === 3 ? 'leave' : 'join', participantJid: m.id, participantName: m.name, phone: m.phone, status: ['sent', 'sent', 'pending', 'failed', 'skipped'][i % 5], error: i % 5 === 3 ? 'Número não aceita mensagens.' : null, body: 'Oi! Que bom ter você no grupo 😊', source: 'auto', createdAt: ago((i * 5 + 1) * HOUR), sentAt: i % 5 < 2 ? ago((i * 5 + 1) * HOUR) : null })) : [])
  r.get('/groups/:id/x1/deliveries', ({ params }) => ({ deliveries: dels(params.id) }))
  r.post('/groups/:id/x1/test', ({ params, body }) => { const d = { id: newId('x'), kind: body.kind, participantJid: body.participantJid, status: 'sent', source: 'test', createdAt: iso(Date.now()), sentAt: iso(Date.now()) }; dels(params.id).unshift(d); return { ok: true, delivery: d } })
  r.post('/groups/:id/participants/status', ({ params, body }) => { const rows = (members[params.id] || []).filter((m) => (body.participantIds || []).includes(m.id)); rows.forEach((m) => { m.status = body.status }); return { updated: rows.length, status: body.status } })

  // ── contatos (membros + CRM) ──
  r.get('/members', ({ query: q, user }) => {
    const linked = new Set(people.map((p) => p.crmContactId).filter(Boolean))
    const crm = S.contacts.filter((c) => visible(user, c))
    const row = (p, c, ms) => {
      const v = c && contactView(c); const isLead = Boolean(c); const src = c?.attribution
      const conv = c && S.conversations.find((x) => x.contactId === c.id); const last = conv && S.messages[conv.id]?.at(-1)?.timestamp
      const acts = [last, ...ms.map((m) => m.member.lastActivity)].filter(Boolean).sort()
      return { id: p?.id || c.id, name: c ? c.savedName || c.name || 'Sem nome' : p.name, phone: p?.phone || c.phone || '—', groupIds: ms.map((m) => m.groupId), groups: ms.map((m) => m.groupName), groupNames: ms.map((m) => m.groupName), hasX1: isLead, hasGroup: ms.length > 0, isCrmLead: isLead, origin: isLead && ms.length ? 'both' : isLead ? 'x1' : 'group', tags: [], crmTags: v ? v.tags.map((t) => t.name) : [], crmContactId: c?.id || null, conversationId: conv?.id || null, archived: Boolean(c?.archived), avatar: c?.avatarUrl || avatarUri(p?.name || c.name || 'Sem nome', (p?.phone || c.phone || '0').slice(-2) * 1), lastActivity: acts.at(-1) || null, joinedAt: ms[0]?.member.joinedAt || c?.createdAt || null, messageCount: ms.reduce((s, m) => s + (m.member.messageCount || 0), 0), tagAppliedAt: v?.tags.length ? (S.activities[c.id] || []).find((a) => a.type === 'tag_added')?.at || null : null, metaAttribution: { hasAttribution: Boolean(src), source: src?.source || null, campaign: src?.campaign || null, qualifiedSentToMeta: Boolean(c?.tagIds.includes('t1')), campaignComputed: Boolean(src && c.tagIds.includes('t1')) } }
    }
    const activeOnly = q.activeGroupsOnly === 'true' || q.activeGroupsOnly === '1'
    const all = [...people.map((p) => row(p, crm.find((c) => c.id === p.crmContactId), p.memberships.filter((m) => !activeOnly || m.groupStatus === 'ativo'))), ...crm.filter((c) => !linked.has(c.id)).map((c) => row(null, c, []))].filter((m) => m.hasGroup || m.hasX1)
    const from = q.dateFrom ? ts(String(q.dateFrom).length === 10 ? `${q.dateFrom}T00:00:00-03:00` : q.dateFrom) : null
    const to = q.dateTo ? ts(String(q.dateTo).length === 10 ? `${q.dateTo}T23:59:59-03:00` : q.dateTo) : null
    const arch = q.showArchived === '1' || q.showArchived === 'true'
    const rows = all.filter((m) => {
      if (m.archived !== arch) return false
      if (q.groupId && q.groupId !== 'all' && !m.groupIds.includes(q.groupId)) return false
      if (q.origin && q.origin !== 'all' && q.origin !== m.origin) return false
      if (q.tag && q.tag !== 'all' && !m.crmTags.some((t) => norm(t) === norm(q.tag))) return false
      if (q.q && !norm(`${m.name} ${m.phone}`).includes(norm(q.q))) return false
      const d = q.dateMode === 'joined' ? m.joinedAt : q.dateMode === 'tag' ? m.tagAppliedAt : m.lastActivity
      return !(from && !(d && ts(d) >= from)) && !(to && !(d && ts(d) <= to))
    })
    const n = (f) => rows.filter(f).length
    return { members: rows, groups: groups.map(({ id, name, status, memberCount }) => ({ id, name, status, memberCount })), total: rows.length, meta: { groupsTotal: groups.length, groupsWithParticipants: groups.length, crmLeadsTotal: crm.length, crmLeadsMerged: linked.size, crmLeadsX1Only: crm.length - linked.size, filteredTotal: rows.length, filteredX1Only: n((m) => m.origin === 'x1'), filteredGroupOnly: n((m) => m.origin === 'group'), filteredBoth: n((m) => m.origin === 'both'), withMetaAttribution: n((m) => m.metaAttribution.hasAttribution), qualifiedSentToMeta: n((m) => m.metaAttribution.qualifiedSentToMeta), campaignComputed: n((m) => m.metaAttribution.campaignComputed), dateMode: q.dateMode || null, dateFrom: q.dateFrom || null, dateTo: q.dateTo || null, tag: q.tag || null, origin: q.origin || null } }
  })
  r.post('/members/sync-participants', () => ({ synced: groups.length, failed: 0, attempted: groups.length }))

  // ── mensagens, automações e cadências ──
  r.get('/messages/templates', () => ({ templates: templates.map(lite) }))
  r.get('/messages/templates/:id', ({ params }) => { const t = by(templates, params.id, 'Modelo'); return { template: { ...t, mediaBase64: mediaOf(t) } } })
  const saveTpl = (b, old = {}) => ({ ...old, name: b.name ?? old.name, body: b.body ?? old.body ?? '', ...mediaIn(b, old), mentionsJson: b.mentionsJson ?? old.mentionsJson ?? null, linkPreview: b.linkPreview ?? old.linkPreview ?? true, updatedAt: iso(Date.now()) })
  r.post('/messages/templates', ({ body }) => { if (!body.name?.trim()) throw bad('Dê um nome para o modelo.'); const t = { id: newId('tp'), ...saveTpl(body) }; templates.unshift(t); return created({ template: lite(t) }) })
  r.put('/messages/templates/:id', ({ params, body }) => { const t = by(templates, params.id, 'Modelo'); Object.assign(t, saveTpl(body, t)); return { template: lite(t) } })
  r.delete('/messages/templates/:id', ({ params }) => { drop(templates, params.id); return { ok: true } })
  const namesOf = (ids) => (ids || []).map((id) => groups.find((g) => g.id === id)?.name || 'Grupo')
  const startJob = (ids, b) => { if (OFFLINE_WA) throw new HttpError(409, 'WHATSAPP_NOT_CONNECTED', 'Conecte o WhatsApp para enviar.'); const j = { id: newId('job'), label: b.name || 'Envio', total: ids.length, _t: Date.now() }; jobs[j.id] = j; namesOf(ids).forEach((group) => history.unshift({ id: newId('h'), group, body: b.body || '', mediaType: b.mediaType || 'none', status: 'enviado', error: null, sentAt: iso(Date.now()) })); return jobView(j) }
  const jobView = ({ _t, ...j }) => { const done = Math.min(j.total, Math.floor((Date.now() - _t) / 700)); return { ...j, done, sent: done, failed: 0, status: done >= j.total ? 'done' : 'running', error: null } }
  r.post('/messages/send', ({ body }) => { const ids = body.groupIds || body.groupJids || []; if (!ids.length) throw bad('Escolha pelo menos um grupo.'); return { ok: true, job: startJob(ids, body) } })
  r.get('/messages/jobs/:id', ({ params }) => ({ job: jobs[params.id] ? jobView(jobs[params.id]) : (() => { throw notFound('Envio') })() }))
  r.get('/messages/history', ({ query: q }) => { const rows = history.filter((h) => (!q.status || q.status === 'all' || h.status === q.status) && (!q.group || q.group === 'all' || h.group === q.group || groups.find((g) => g.id === q.group)?.name === h.group)); const limit = Number(q.limit) || 50; const offset = Number(q.offset) || 0; return { total: rows.length, limit, offset, source: 'database', items: rows.slice(offset, offset + limit) } })
  r.get('/messages/activity', ({ query }) => ({ items: groups.flatMap((g) => groupMessages[g.id].map((m) => ({ id: m.id, group: g.name, body: m.body || '🎤 Áudio', fromMe: m.fromMe, senderName: m.sender, isPlatformOutbound: m.fromMe, sentAt: m.timestamp }))).sort((a, b) => (a.sentAt < b.sentAt ? 1 : -1)).slice(0, Number(query.limit) || 50), meta: { messageRetentionDays: 2 } }))
  r.get('/automations', () => ({ automations: automations.map(lite) }))
  r.get('/automations/:id', ({ params }) => { const a = by(automations, params.id, 'Automação'); return { automation: { ...a, mediaBase64: mediaOf(a) } } })
  const saveAuto = (b, old = {}) => { const groupJids = b.groupJids || b.groupIds || old.groupJids || []; const x = { ...old, name: b.name ?? old.name ?? 'Automação', status: b.status ?? old.status ?? 'ativa', cadenceId: b.cadenceId !== undefined ? b.cadenceId : old.cadenceId ?? null, groupJids, groupNames: namesOf(groupJids), templateId: b.templateId !== undefined ? b.templateId : old.templateId ?? null, body: b.body ?? old.body ?? '', ...mediaIn(b, old), mentionsJson: b.mentionsJson ?? old.mentionsJson ?? null, linkPreview: b.linkPreview ?? old.linkPreview ?? true, frequency: b.frequency ?? old.frequency ?? 'once', scheduledAt: b.scheduledAt !== undefined ? b.scheduledAt : old.scheduledAt ?? null, timeOfDay: b.timeOfDay ?? old.timeOfDay ?? null, weekday: b.weekday ?? old.weekday ?? null, lastRunAt: old.lastRunAt || null }; x.nextRunAt = nextRun(x); return x }
  r.post('/automations', ({ body }) => { const a = { id: newId('au'), ...saveAuto(body) }; let job = null; if (a.frequency === 'now') { job = startJob(a.groupJids, a); Object.assign(a, { status: 'concluida', lastRunAt: iso(Date.now()), nextRunAt: null }) } automations.unshift(a); return created({ automation: lite(a), ...(job ? { job } : {}) }) })
  const editAuto = ({ params, body }) => { const a = by(automations, params.id, 'Automação'); Object.assign(a, saveAuto(body, a)); return { automation: lite(a) } }
  r.put('/automations/:id', editAuto); r.patch('/automations/:id', editAuto)
  r.delete('/automations/:id', ({ params }) => { drop(automations, params.id); return { ok: true } })
  r.get('/cadences', () => ({ cadences }))
  r.post('/cadences', ({ body }) => { const c = { id: newId('cd'), name: body.name, status: 'pausada' }; cadences.unshift(c); return created({ cadence: c }) })
  r.patch('/cadences/:id', ({ params, body }) => ({ cadence: Object.assign(by(cadences, params.id, 'Cadência'), body.name ? { name: body.name } : {}) }))
  r.delete('/cadences/:id', ({ params }) => { drop(cadences, params.id); automations.forEach((a) => { if (a.cadenceId === params.id) a.cadenceId = null }); return { ok: true } })
  r.post('/cadences/:id/automations', ({ params, body }) => { by(cadences, params.id, 'Cadência'); automations.forEach((a) => { if ((body.automationIds || []).includes(a.id)) a.cadenceId = params.id; else if (a.cadenceId === params.id) a.cadenceId = null }); return { ok: true, automations: automations.map(lite) } })
  r.post('/cadences/:id/status', ({ params, body }) => { const c = by(cadences, params.id, 'Cadência'); c.status = body.status; automations.filter((a) => a.cadenceId === c.id && a.status !== 'concluida').forEach((a) => { a.status = body.status; a.nextRunAt = nextRun(a) }); return { cadence: c, automations: automations.map(lite) } })

  // ── relatórios ──
  r.get('/overview', ({ query }) => overview(query))
  r.post('/overview/refresh', ({ body }) => { if (OFFLINE_WA) throw new HttpError(409, 'WHATSAPP_NOT_CONNECTED', 'WhatsApp desconectado.'); return overview({ ...body, groupIds: (body.groupIds || []).join?.(',') }) })
  r.get('/analytics', ({ query }) => { const o = overview(query); return { ...o, messagesByDay: o.messagesByDay.map((d) => ({ day: d.day, full: d.full, count: d.msgs })) } })
  r.get('/reports/dashboard', dashboard)
  r.get('/reports/meta/ads/:id/preview', ({ params }) => { const ad = by(ADS, params.id, 'Anúncio'); const i = ADS.indexOf(ad); return { ok: true, adId: ad.id, adFormat: 'MOBILE_FEED_STANDARD', html: `<div style="font-family:Arial;color:#111;max-width:360px;margin:auto"><p style="font-weight:700;margin:8px 0">Lumi Atacado</p><p style="margin:8px 0">Moda feminina no atacado a partir de 12 peças. Chama no WhatsApp!</p><img alt="" style="width:100%" src="${productDataUri(ad.name, i)}"></div>`, iframeSrc: null } })

  // ── Meta ──
  r.get('/integrations', () => ({ integrations: [{ id: 'meta', name: 'Meta (Facebook)', description: 'Envia o funil do WhatsApp para o Pixel pela API de Conversões.', connected: Boolean(meta?.connected), provider: 'meta' }] }))
  r.get('/integrations/meta', () => ({ integration: meta }))
  const saveMeta = ({ body }) => { const { accessToken, adsAccessToken, ...rest } = body; meta = { wabaIds: [], sendModes: [], allowedOrigins: [], lpMessages: [], lpSellers: [], lpRotatorMode: 'sequential', vestoPublicKey: 'pk_mock_lumi_0001', enabled: true, sendQuotes: true, sendPurchases: true, adAccountId: '', adsEnabled: false, ...meta, ...rest, updatedAt: iso(Date.now()) }; if (accessToken) Object.assign(meta, { hasAccessToken: true, accessTokenHint: `••••${String(accessToken).slice(-4)}` }); if (adsAccessToken) Object.assign(meta, { hasAdsAccessToken: true, adsAccessTokenHint: `••••${String(adsAccessToken).slice(-4)}` }); meta.connected = Boolean(meta.pixelId && meta.hasAccessToken && meta.enabled); meta.adsConfigured = Boolean(meta.adAccountId); meta.adsConnected = Boolean(meta.adsConfigured && meta.adsEnabled); return { integration: meta } }
  r.put('/integrations/meta', saveMeta)
  r.patch('/integrations/meta/lp', saveMeta)
  r.post('/integrations/meta/test', () => { if (!meta?.connected) throw new HttpError(400, 'NOT_CONFIGURED', 'Configure o Pixel e o token antes de testar.'); return { ok: true, message: 'Eventos de teste enviados (simulação).', results: [{ name: 'ConversationStarted', ok: true, eventsReceived: 1 }, { name: 'LeadQualified', ok: true, eventsReceived: 1 }, { name: 'Purchase', ok: true, eventsReceived: 1 }, { name: 'LeadSubmitted (WhatsApp)', ok: false, optional: true, error: 'Sem clique de anúncio no teste.' }] } })
  r.post('/integrations/meta/validate-ctwa', () => ({ ok: true, overall: 'warn', summary: 'Quase tudo certo: falta aceitar uma permissão no token.', readyForMessagingCampaigns: false, checks: [{ id: 'token', label: 'Token de acesso', status: 'ok', detail: 'Válido e sem data para expirar.' }, { id: 'scopes', label: 'Permissões do token', status: 'warn', detail: 'Falta whatsapp_business_manage_events.' }, { id: 'waba_configured', label: 'WABA informado', status: 'ok', detail: '1 conta.' }, { id: 'pixel', label: 'Pixel', status: 'ok', detail: 'Pixel encontrado.' }, { id: 'bm_pixel_probe', label: 'Envio de teste pelo WhatsApp', status: 'fail', detail: 'A Meta recusou o evento de teste.' }], nextSteps: ['Gere um token novo com a permissão que falta.', 'Rode esta verificação de novo.'], wabaResults: [] }))
  r.get('/integrations/meta/ads', ({ query }) => { if (!meta?.adsConfigured) throw new HttpError(400, 'NOT_CONFIGURED', 'Configure a conta de anúncios.'); const m = metaDash({ today: 1, '7d': 7, '14d': 14, '30d': 30 }[query.period] || 7); return { ok: true, period: query.period || '7d', account: m.account, summary: m.summary, campaigns: m.campaigns, creatives: ADS.map((x) => ({ id: x.id, name: x.name, status: x.status, campaignName: x.campaignName, thumbnailUrl: x.thumbnailUrl, title: 'Moda feminina no atacado', body: 'A partir de 12 peças, sortidas. Chama no WhatsApp e receba o catálogo.', destinationUrl: null, callToAction: null })), topAdsByClicks: m.topAds, syncedAt: m.syncedAt } })
  r.post('/integrations/meta/ads/test', ({ body }) => { const id = body.adAccountId || meta?.adAccountId || 'act_1000200030004000'; return { ok: true, matchesRequested: true, message: 'Conta de anúncios encontrada (simulação).', account: { id, name: 'Lumi Atacado · Anúncios', currency: 'BRL' } } })

  // ── WhatsApp e push ──
  r.get('/whatsapp/status', () => { if (!wa.connected && wa.since && !OFFLINE_WA && Date.now() - wa.since > 25_000) wa = { connected: true, pairing: null, since: null }; return waView() })
  r.post('/whatsapp/connect', ({ body }) => { wa.since = Date.now(); wa.pairing = body.phone || body.number ? { code: 'LUMI-2468', phone: body.phone || body.number } : null; return created(waView()) })
  r.post('/whatsapp/disconnect', () => { wa = { connected: false, pairing: null, since: null }; return { ...waView(), qr: null, status: 'DISCONNECTED' } })
  r.get('/push/vapid-public-key', () => ({ publicKey: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' }))
  let push = 0
  r.get('/push/status', () => ({ configured: true, subscribed: push > 0, devices: push }))
  r.post('/push/subscribe', () => { push = 1; return { ok: true, id: 'push1' } })
  r.post('/push/unsubscribe', () => { push = 0; return { ok: true, removed: 1 } })

  // ── análise de conversas ──
  r.get('/crm/analysis/status', () => ({ aiConfigured: true }))
  r.get('/crm/analysis/defaults', () => ({ criteria, systemPrompt }))
  r.get('/crm/analysis/profiles', () => ({ profiles }))
  r.post('/crm/analysis/profiles/default', () => { const old = profiles.find((p) => p.name === 'Análise de vendas'); if (old) return { profile: old, created: false }; const p = profile('Análise de vendas'); profiles.unshift(p); return created({ profile: p, created: true }) })
  r.post('/crm/analysis/profiles', ({ body }) => { const p = { ...profile(body.name), ...body, createdAt: iso(Date.now()), updatedAt: iso(Date.now()) }; profiles.unshift(p); return created({ profile: p }) })
  r.put('/crm/analysis/profiles/:id', ({ params, body }) => ({ profile: Object.assign(by(profiles, params.id, 'Perfil'), body, { id: params.id, updatedAt: iso(Date.now()) }) }))
  r.delete('/crm/analysis/profiles/:id', ({ params }) => { drop(profiles, params.id); return { ok: true } })
  r.get('/crm/analysis/preview', ({ query, user }) => { const n = eligible(query, user).length; const max = Number(query.maxConversations) || null; return { totalEligible: n, willAnalyze: max ? Math.min(max, n) : n, capped: Boolean(max && n > max), maxConversations: max, minMessages: Number(query.minMessages) || 2 } })
  r.post('/crm/analysis/runs', ({ body, user }) => {
    const list = eligible(body, user).slice(0, Number(body.maxConversations) || 500)
    const run = { id: newId('run'), profileId: body.profileId, scopeUserIds: body.sellerUserIds || [], periodFrom: body.periodFrom || null, periodTo: body.periodTo || null, maxConversations: body.maxConversations ?? null, minMessages: body.minMessages ?? null, status: 'running', totalConversations: list.length, doneConversations: 0, error: null, sellerSummaries: null, startedAt: iso(Date.now()), finishedAt: null }
    run._rows = list.map((v, i) => analyze(run, v, i)); runs[run.id] = run
    return { __status: 202, body: { run: runView(run) } }
  })
  const runOf = (id) => tick(runs[id] || (() => { throw notFound('Execução') })())
  r.get('/crm/analysis/runs/:id', ({ params }) => ({ run: runView(runOf(params.id)) }))
  r.get('/crm/analysis/runs/:id/results', ({ params, query }) => { const run = runOf(params.id); return { run: runView(run), results: run._rows.slice(0, run.doneConversations).filter((x) => !query.sellerUserId || x.userId === query.sellerUserId).slice(0, Number(query.limit) || 100) } })
}

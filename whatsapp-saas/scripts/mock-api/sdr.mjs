// Painel, configuração, rascunhos e agenda do SDR (/api/crm/sdr).
import * as S from './seed.mjs'
import { EMPTY, MIN, HOUR, DAY, NOW, iso, ago, newId, clone, notFound, bad, HttpError } from './util.mjs'
import { registerScenarios, rulePreview } from './agents.mjs'

const regra = (key, nome, descricao, palavras, extra = {}) => ({
  key, ativo: true, nome, descricao, palavras, naoDispara: extra.naoDispara || [], condicao: extra.condicao || { tipo: 'nenhuma', valores: [] }, dados: extra.dados || [], substitui: [],
  acao: { tags: extra.tags || ['ATENDIMENTO HUMANO'], etapaNome: extra.etapa || '', mensagem: extra.mensagem || 'Perfeito! Vou chamar o Marcos pra te ajudar com isso 😊', parar: true, mensagemForaHorario: '', aviso: '', coletar: { ativo: false, chave: '', nome: '', opcoes: [], aviso: '', mensagemJaInformado: '' }, lembretes: { ativo: Boolean(extra.lembretes), minutos: [15, 60], inicio: 8, fim: 21 } },
})
const oferta = { key: 'mentoria', nome: 'Mentoria de vendas', estado: 'teste', paraQuem: 'Lojista que fatura menos de R$ 20 mil por mês.', preco: 497, parcelas: '3x de R$ 169', inclui: ['4 encontros ao vivo', 'Roteiros prontos', 'Grupo de apoio'], etapas: [{ nome: 'Entender', objetivo: 'Saber como vende hoje', texto: 'Hoje você vende mais pelo WhatsApp ou na loja?', pergunta: 'Quem responde as mensagens?', avancar: 'Contou como atende.' }, { nome: 'Apresentar', objetivo: 'Mostrar o valor', texto: 'A mentoria organiza seu atendimento em 4 semanas.', pergunta: 'Quer saber como funciona?', avancar: 'Demonstrou interesse.' }], precoAntes: 'Depois de entender como a loja vende.', faq: [{ pergunta: 'Fica gravado?', resposta: 'Sim, por 90 dias.' }], objecoes: [{ objecao: 'Não tenho tempo', resposta: 'São 40 minutos por semana.' }], nuncaPrometer: ['Resultado garantido'], regra: 'fechar', substitui: [] }

const campanha = {
  key: 'janeiro', nome: 'Oferta Janeiro', ativo: false, frases: ['Quero garantir minha vaga!'], tags: ['OFERTA JANEIRO'], etapaNome: '',
  abertura: ['Oi! Você chegou na hora certa 😊', 'Me conta: você já tem loja?'], roteiro: 'Explique a oferta de janeiro em mensagens curtas e pergunte sobre a loja.', video: null, legenda: 'Faz sentido para a sua loja?'
}

/** key → [rótulo, tipo, valor padrão, extras] */
const F = {
  'onde.modo': ['Modo de resposta', 'enum', 'auto', { options: [{ value: 'auto', label: 'Automático' }, { value: 'draft', label: 'Rascunho para aprovar' }] }],
  'onde.telefonesBloqueados': ['Telefones que o SDR ignora', 'phones', ['5511900009999']],
  'horarios.proativoInicio': ['Follow-up a partir das', 'hour', 8], 'horarios.proativoFim': ['Follow-up até as', 'hour', 21],
  'formato.maxBaloes': ['Máx. de balões por resposta', 'int', 3, { min: 1, max: 6 }], 'formato.intervaloMinSeg': ['Intervalo entre balões, mínimo (s)', 'number', 2], 'formato.intervaloMaxSeg': ['Intervalo entre balões, máximo (s)', 'number', 5],
  'cerebro.modelo': ['Modelo principal', 'enum', 'claude-sonnet-5-5', { options: [{ value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }, { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' }] }], 'cerebro.contexto': ['Mensagens de contexto', 'int', 30],
  'mensagens.msg01': ['Mensagem 1', 'long', 'Oi! Aqui é a Lumi, tudo bem? 😊'], 'mensagens.msg02': ['Mensagem 2', 'long', 'Vi que você pediu informações sobre o nosso programa para lojistas.'], 'mensagens.msg03': ['Mensagem 3', 'long', 'A gente ajuda lojas de moda a venderem mais pelo WhatsApp, do anúncio ao fechamento.\n\nAntes de te explicar, queria entender um pouco da sua loja.'], 'mensagens.pergunta1': ['Primeira pergunta', 'long', 'Qual o @ da sua loja no Instagram?'],
  'mensagens.foraDaAgenda': ['Lead pediu horário fora da agenda', 'long', 'Nesse horário não consigo. Tenho {{horarios}}, algum serve?', { requires: ['horarios'] }],
  'preco.corteDownsell': ['Faturamento mínimo para a consultoria (R$/mês)', 'money', 20000], 'preco.plano1Preco': ['Mensalidade da proposta 1', 'money', 1490], 'preco.corteTier2': ['Faturamento para a proposta 2', 'moneyOrEmpty', null],
  'ofertas.lista': ['Ofertas', 'offers', [oferta]],
  'campanhas.lista': ['Campanhas', 'campaigns', [campanha], { stages: ['Novo lead', 'Qualificação', 'Negociação'] }],
  'regras.passagem': ['Regras', 'rules', [regra('fechar', 'Quer fechar', 'O lead aceitou a proposta ou perguntou como pagar.', ['fechar', 'contrato', 'como pago'], { etapa: 'Negociação', lembretes: true, condicao: { tipo: 'texto_enviado', valores: ['1.490'] }, naoDispara: ['quanto custa?', 'vou pensar'], dados: [{ chave: 'pagamento', nome: 'Forma de pagamento', descricao: 'PIX ou cartão' }] }), regra('ligacao', 'Pediu ligação', 'O lead quer falar por telefone.', ['ligar', 'ligação', 'me liga']), regra('reclamacao', 'Reclamação', 'O lead reclamou de algo.', ['reclamação', 'cancelar'])], { stages: S.stages.slice(0, 7).map((s) => s.name) }],
  'pendencia.prazoMin': ['Prazo para uma pessoa responder (min)', 'int', 30], 'pendencia.lembrar': ['Lembrar o responsável quando o prazo vencer', 'bool', true],
  'horarios.agendaSemanaAbre': ['Seg a sex, abre às', 'hour', 9], 'horarios.agendaSemanaFecha': ['Seg a sex, fecha às', 'hour', 18],
  'cadencia.toques': ['Toques para quem parou de responder', 'touches', [{ horas: 0.5, angulo: 'retomar a última pergunta', ativo: true }, { horas: 4, angulo: 'contar um caso de loja parecida', ativo: true }, { horas: 24, angulo: 'perguntar se ainda faz sentido', ativo: true }, { horas: 72, angulo: 'última tentativa, educada', ativo: false }]],
}
const defaults = Object.fromEntries(Object.entries(F).map(([k, v]) => [k, v[2]]))
let overrides = EMPTY ? {} : { 'formato.maxBaloes': 2, 'mensagens.pergunta1': 'Me passa o @ da sua loja? Quero dar uma olhada antes de te explicar 😊' }
const versions = EMPTY ? [] : [
  { version: 3, by: 'Carlos Mendes', at: ago(4 * DAY), note: 'Pergunta do Instagram mais leve', changes: [], snap: clone(overrides) },
  { version: 2, by: 'Carlos Mendes', at: ago(12 * DAY), note: null, changes: [], snap: { 'formato.maxBaloes': 2 } }, { version: 1, by: 'Beatriz Amaral', at: ago(33 * DAY), note: 'Configuração inicial', changes: [], snap: {} },
]
let draft = EMPTY ? null : { changes: { 'horarios.proativoFim': 20, 'mensagens.msg01': 'Oi! Aqui é a Lumi 😊 Tudo bem por aí?' }, by: 'Carlos Mendes', at: ago(50 * MIN), rev: 2, base: 3 }
const pause = { paused: false, pausedAt: null, pausedBy: null, reason: null }
const current = () => versions[0]?.version || 0
const value = (k) => (k in overrides ? overrides[k] : defaults[k])
const fmt = (k, v) => { const [, type, , x = {}] = F[k]; if (v == null || v === '') return type === 'moneyOrEmpty' ? 'desligado (vazio)' : '—'; if (type === 'bool') return v ? 'ligado' : 'desligado'; if (type === 'enum') return x.options.find((o) => o.value === v)?.label || v; if (type === 'hour') return `${String(v).padStart(2, '0')}h`; if (type.startsWith('money')) return `R$ ${Number(v).toLocaleString('pt-BR')}`; if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? 'item' : 'itens'}`; return String(v) }
const diff = (changes) => Object.entries(changes).map(([key, after]) => ({ key, label: F[key]?.[0] || key, before: fmt(key, value(key)), after: fmt(key, after) }))
versions.forEach((v, i) => { const prev = versions[i + 1]?.snap || {}; v.changes = Object.keys({ ...v.snap, ...prev }).filter((k) => JSON.stringify(v.snap[k]) !== JSON.stringify(prev[k])).map((key) => ({ key, label: F[key][0], before: fmt(key, prev[key] ?? defaults[key]), after: fmt(key, v.snap[key] ?? defaults[key]) })) })
const draftView = () => ({ exists: Boolean(draft), changes: draft ? diff(draft.changes) : [], values: draft?.changes || {}, overrides: draft?.changes || {}, updatedBy: draft?.by || null, updatedAt: draft?.at || null, channel: draft ? 'painel' : null, baseVersion: draft?.base ?? null, currentVersion: current(), rev: draft?.rev ?? 0, stale: Boolean(draft && draft.base !== current()), conflicts: [], errors: [], warnings: draft?.changes['horarios.proativoFim'] > 21 ? ['Follow-up depois das 21h costuma incomodar.'] : [], inactiveFields: [] })
const item = (k, extra = {}) => { const [label, type, def, x = {}] = F[k]; const v = value(k); const kind = { long: 'long', list: 'list', phones: 'phones', touches: 'timeline' }[type] || 'text'; const shown = type === 'touches' ? v.map((t, i) => ({ touch: i + 1, after: t.horas < 1 ? `${t.horas * 60} min` : `${t.horas} h`, hot: false, angle: t.angulo })) : type === 'phones' ? v.map((p) => `••••${p.slice(-4)}`) : type === 'long' ? v : fmt(k, v); return { label, kind, value: shown, ...(type === 'phones' ? { reveal: v } : {}), origin: k in overrides ? `painel · versão ${current()}` : 'padrão', changed: k in overrides, edit: { key: k, type, value: v, defaultValue: def, hint: x.hint || null, requires: x.requires || null, ...x }, ...extra } }
const text = (label, v, extra = {}) => ({ label, kind: 'text', value: v, origin: 'sistema', ...extra })
const google = { connected: !EMPTY, email: EMPTY ? null : 'agenda@lumiatacado.test', calendarId: 'primary', calendarName: 'Reuniões', connectedAt: ago(40 * DAY), configured: true, lastError: null }
const name = (i) => S.contacts[i]?.name || 'Sem nome'
const panel = () => {
  const phone = (i) => S.contacts[i].phone
  const nomes = (n, f) => (EMPTY ? [] : Array.from({ length: n }, (_, i) => f(i)))
  return {
    name: 'SDR Lumi', enabled: true, mode: value('onde.modo'), generatedAt: iso(Date.now()), config: { version: current(), changedFields: Object.keys(overrides).length }, draft: draftView(),
    pause: { ...pause, waiting: pause.paused ? nomes(2, (i) => ({ conversationId: `mock-c${i + 4}`, name: name(i + 3), since: ago((i + 1) * 9 * MIN) })) : [] }, staleSummaries: [],
    sections: [
      { id: 'status', title: 'Status', items: [text('SDR', 'Ligado', { badge: 'success' }), item('onde.modo'), text('Chave Anthropic', 'configurada (final x7Qa)'), { label: 'Última atualização', kind: 'datetime', value: ago(26 * HOUR), datetime: ago(26 * HOUR), origin: 'sistema' }] },
      { id: 'onde_atua', title: 'Onde atua', items: [{ label: 'Requisitos para atuar', kind: 'list', value: ['Lead novo que chegou por anúncio', 'Sem a tag ATENDIMENTO HUMANO', 'Etapa Novo lead ou Qualificação'], origin: 'sistema' }, item('onde.telefonesBloqueados'), item('horarios.proativoInicio'), item('horarios.proativoFim')] },
      { id: 'formato', title: 'Formato', items: [item('formato.maxBaloes'), item('formato.intervaloMinSeg'), item('formato.intervaloMaxSeg')] },
      { id: 'cerebro', title: 'Cérebro', items: [item('cerebro.modelo', { note: 'Cerca de US$ 0,004 por resposta.' }), item('cerebro.contexto'), { label: 'Instruções completas', kind: 'long', value: 'Você é a assistente de vendas da Lumi.\nFale de forma simples, uma pergunta por vez.\nNunca invente preço, prazo ou estoque.\n'.repeat(4), copy: true, origin: 'sistema' }] },
      { id: 'mensagens', title: 'Mensagens', items: ['mensagens.msg01', 'mensagens.msg02', 'mensagens.msg03', 'mensagens.pergunta1', 'mensagens.foraDaAgenda'].map((k) => item(k, { copy: true })) },
      { id: 'qualificacao_preco', title: 'Qualificação e preço', items: [item('preco.corteDownsell'), item('preco.plano1Preco'), item('preco.corteTier2')] },
      { id: 'ofertas', title: 'Ofertas com roteiro', items: [{ ...item('ofertas.lista'), kind: 'list', value: value('ofertas.lista').map((o) => `${o.nome} · R$ ${o.preco} · ${o.estado}`) }] },
      { id: 'campanhas', title: 'Campanhas', items: [{ ...item('campanhas.lista'), kind: 'list', value: value('campanhas.lista').map((c) => `${c.nome} · ${c.ativo ? 'ligada' : 'desligada'}`) }] },
      { id: 'regras', title: 'Quando chamar uma pessoa', items: [{ ...item('regras.passagem'), kind: 'list', value: value('regras.passagem').map((r) => `${r.ativo ? '' : '(desligada) '}${r.nome}: ${r.descricao}`) }, item('pendencia.prazoMin'), item('pendencia.lembrar')] },
      { id: 'agenda', title: 'Agenda', items: [text('Google Agenda', google.connected ? `Conectada · ${google.email}` : 'Não conectada', { badge: google.connected ? 'success' : 'muted' }), item('horarios.agendaSemanaAbre'), item('horarios.agendaSemanaFecha')] },
      { id: 'follow_up', title: 'Follow-up', items: [item('cadencia.toques'), text('Cancelamento', 'Qualquer resposta do lead cancela os toques pendentes.')] },
      { id: 'fluxos', title: 'Fluxos suprimidos', items: [{ label: 'Automações silenciadas onde o SDR atua', kind: 'flows', value: [{ target: 'Boas-vindas para lead novo', found: [{ name: 'Boas-vindas para lead novo', enabled: true }] }, { target: 'Fluxo de anúncio antigo', found: [] }], origin: 'sistema' }] },
    ],
    activity: { lastActivityAt: EMPTY ? null : ago(7 * MIN), loadErrors: [], conversations: { active: EMPTY ? 0 : 23, withState: EMPTY ? 0 : 41, paused: EMPTY ? 0 : 4, disabled: EMPTY ? 0 : 6, blockedHidden: 0, recent: nomes(8, (i) => ({ conversationId: `mock-c${i + 1}`, name: name(i), phone: phone(i), mode: i % 3 === 1 ? 'draft' : 'auto', hasEvent: i % 4 === 2, updatedAt: ago((i * 14 + 7) * MIN) })) }, followUps: { pending: EMPTY ? 0 : 17, next: nomes(6, (i) => ({ conversationId: `mock-c${i + 11}`, name: name(i + 10), phone: phone(i + 10), touch: (i % 4) + 1, hot: i === 2, scheduledAt: iso(Date.now() + (i + 1) * 35 * MIN) })) }, events: nomes(9, (i) => ({ at: ago((i * 31 + 7) * MIN), type: ['reply', 'followup', 'handoff'][i % 3], name: name(i + 2), detail: ['Respondeu com 2 balões', 'Enviou o toque 2', 'Passou para uma pessoa: quer fechar'][i % 3] })), errors: EMPTY ? [] : [{ at: ago(27 * HOUR), type: 'error', name: name(8), detail: 'O modelo demorou demais; usou o modelo reserva.' }] },
  }
}
const drafts = EMPTY ? [] : [
  { id: 'sd1', conversationId: 'mock-c4', text: 'Oi! Vi seu perfil, que loja linda 😍 Hoje você vende mais pelo Instagram ou na loja física?', status: 'pending', blockReason: null },
  { id: 'sd2', conversationId: 'mock-c8', text: 'Nosso programa começa em R$ 1.490 por mês e inclui os anúncios e o atendimento.', status: 'blocked', blockReason: 'Citou preço antes de saber o faturamento da loja.' },
].map((d, i) => ({ originalText: d.text, editedText: null, model: 'claude-sonnet-5-5', costUsd: 0.0041, createdAt: ago((i + 1) * 13 * MIN), ...d }))
const states = {}
const state = (id) => (states[id] ||= { enabled: true, modeOverride: drafts.some((d) => d.conversationId === id) ? 'draft' : null, autoContinueUntil: null, block: { off: false, fuBlocked: false } })
const stateView = (id) => { const s = state(id); return { ...s, effectiveMode: s.modeOverride || value('onde.modo') } }

export default function register(r) {
  r.get('/crm/sdr/status', () => ({ enabled: true, mode: value('onde.modo'), paused: pause.paused, anthropic: true, calendar: google.connected, google, vestoOnly: true }))
  r.get('/crm/sdr/panel', panel)
  r.get('/crm/sdr/config/draft', draftView)
  r.put('/crm/sdr/config/draft', ({ body, user }) => { const next = { ...(draft?.changes || {}), ...(body.changes || {}) }; (body.remove || []).forEach((k) => delete next[k]); Object.keys(next).forEach((k) => { if (!F[k]) throw bad(`Campo desconhecido: ${k}`); if (JSON.stringify(next[k]) === JSON.stringify(value(k))) delete next[k] }); draft = Object.keys(next).length ? { changes: next, by: user.name, at: iso(Date.now()), rev: (draft?.rev || 0) + 1, base: draft?.base ?? current() } : null; return draftView() })
  r.delete('/crm/sdr/config/draft', () => { draft = null; return draftView() })
  const publish = (user, next, note, changes) => { overrides = next; versions.unshift({ version: current() + 1, by: user.name, at: iso(Date.now()), note: note || null, changes, snap: clone(next) }); draft = null; return { ok: true, version: current(), changes, inactiveFields: [] } }
  r.post('/crm/sdr/config/publish', ({ body, user }) => { if (!draft) throw new HttpError(400, 'NO_CHANGE', 'Não há mudanças para publicar.'); return publish(user, { ...overrides, ...draft.changes }, body.note, diff(draft.changes)) })
  r.get('/crm/sdr/config/versions', () => ({ current: current(), versions: versions.map(({ snap, ...v }) => v) }))
  r.post('/crm/sdr/config/restore', ({ body, user }) => { const v = versions.find((x) => x.version === Number(body.version)); if (!v) throw notFound('Versão'); const keys = [...new Set([...Object.keys(overrides), ...Object.keys(v.snap)])]; const changes = keys.map((k) => ({ key: k, label: F[k][0], before: fmt(k, value(k)), after: fmt(k, v.snap[k] ?? defaults[k]) })).filter((c) => c.before !== c.after); return publish(user, clone(v.snap), `Voltou para a versão ${v.version}`, changes) })
  let video = null
  r.post('/crm/sdr/campanhas/video', ({ body }) => { video = Buffer.from(body.base64, 'base64'); return { video: { id: newId('vid'), nome: body.nome, tamanho: video.length } } })
  r.get('/crm/sdr/campanhas/video/:id', () => { if (!video) throw notFound('Vídeo'); return { __raw: true, body: video, type: 'video/mp4' } })
  r.post('/crm/sdr/config/rule-preview', ({ body }) => rulePreview(body.rule || {}))
  r.post('/crm/sdr/config/test', ({ body }) => { const n = (body.messages || []).length; return { ok: true, simulated: true, balloons: n > 2 ? ['Pelo que você contou, faz sentido sim.', 'A mensalidade é de R$ 1.490. Quer que o Marcos te ligue pra explicar?'] : ['Que legal! 😊', 'Hoje você vende mais pelo WhatsApp ou na loja física?'], actions: n > 2 ? [{ what: 'Aplicaria a tag QUALIFICADO' }] : [], revenue: n > 2 ? { valor: 35000, faixa: 'R$ 20 a 50 mil' } : null, handoff: null, openingPhase: n <= 1, model: 'claude-sonnet-5-5', costUsd: 0.0043, usedDraft: Boolean(body.changes || draft), reason: null } })
  r.post('/crm/sdr/pause', ({ body, user }) => { Object.assign(pause, body.paused ? { paused: true, pausedAt: iso(Date.now()), pausedBy: user.name, reason: body.reason || null } : { paused: false, pausedAt: null, pausedBy: null, reason: null }); return { ok: true, paused: pause.paused } })
  r.get('/crm/sdr/drafts', ({ query }) => { const rows = drafts.filter((d) => !query.conversationId || d.conversationId === query.conversationId); return { pendingCount: drafts.length, drafts: rows } })
  const take = (id) => { const i = drafts.findIndex((d) => d.id === id); if (i < 0) throw notFound('Rascunho'); return drafts.splice(i, 1)[0] }
  r.post('/crm/sdr/drafts/:id/send', ({ params, body }) => { const d = take(params.id); const v = S.conversations.find((c) => c.id === d.conversationId); S.messages[v.id].push(S.makeMessage(v, { id: newId('m'), fromMe: true, body: body.text || d.text, source: 'ai_sdr', status: 'sent', timestamp: iso(Date.now()) })); if (body.acceptAndContinue) Object.assign(state(v.id), { modeOverride: 'auto', autoContinueUntil: iso(Date.now() + DAY) }); return { ok: true, draft: { ...d, status: 'sent' }, autoContinueUntil: state(v.id).autoContinueUntil } })
  r.post('/crm/sdr/drafts/:id/discard', ({ params }) => { take(params.id); return { ok: true } })
  r.get('/crm/sdr/conversations/:id/state', ({ params }) => stateView(params.id))
  r.patch('/crm/sdr/conversations/:id', ({ params, body }) => { const s = state(params.id); if ('enabled' in body) s.enabled = body.enabled; if ('mode' in body) s.modeOverride = body.mode; if (body.stopAutoContinue) Object.assign(s, { autoContinueUntil: null, modeOverride: null }); return { ok: true, ...stateView(params.id) } })
  r.get('/crm/sdr/metrics', ({ query }) => ({ days: Number(query.days) || 7, conversations: EMPTY ? 0 : 41, replies: EMPTY ? 0 : 126, drafts: drafts.length, handoffs: EMPTY ? 0 : 9, meetings: EMPTY ? 0 : 4, costUsd: EMPTY ? 0 : 1.92 }))
  r.get('/crm/sdr/google/status', () => google)
  r.get('/crm/sdr/google/connect', () => ({ url: null, message: 'Servidor de mentira: a conexão real com o Google não está disponível.' }))
  r.delete('/crm/sdr/google/connect', () => { Object.assign(google, { connected: false, email: null }); return google })
  r.post('/crm/sdr/google/test', () => ({ ok: google.connected, message: google.connected ? 'Agenda respondeu.' : 'Conecte a agenda primeiro.', slots: [iso(NOW + DAY)] }))
  registerScenarios(r, '/crm/sdr', () => 'sdr')
}

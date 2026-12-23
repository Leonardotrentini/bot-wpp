// Construtor de agentes v2 (/api/agents), agentes antigos (/api/crm/agents) e cenários.
import * as S from './seed.mjs'
import { EMPTY, OFFLINE_WA, MIN, HOUR, DAY, NOW, iso, ago, newId, int, pick, round2, clone, spDay, notFound, bad, created, HttpError, voiceNote } from './util.mjs'
import { TOOL_NAMES, ALERT_TYPES, BUILTIN_TEMPLATES, blankConfig, normalize, deepMerge, diffConfigs, publicModelList } from './agentConfig.mjs'

const faixa = (a, b) => [{ minQtd: 12, preco: a }, { minQtd: 30, preco: b }]
const roteiro = (key, nome, estado) => ({
  key, nome, estado, paraQuem: 'Lojista que pediu preço e tem interesse em mais de 30 peças.', preco: 1167, parcelas: '3x de R$ 389,00', inclui: ['30 peças sortidas', 'Frete grátis para Sul e Sudeste', 'Fotos para divulgação'],
  etapas: [{ nome: 'Entender', objetivo: 'Saber o que vende mais na loja', texto: 'Me conta: o que mais gira aí na sua loja hoje?', pergunta: 'Você trabalha mais com vestido ou jeans?', avancar: 'O lead respondeu o que vende mais.' }, { nome: 'Apresentar', objetivo: 'Mostrar o kit e o valor', texto: 'Temos um kit pronto com 30 peças dos modelos que mais saem.', pergunta: 'Quer ver o que vem nele?', avancar: 'O lead quer ver o kit.' }, { nome: 'Fechar', objetivo: 'Confirmar pagamento', texto: 'O kit fica R$ 1.167,00 no PIX ou 3x de R$ 389,00.', pergunta: 'Fica melhor PIX ou cartão?', avancar: 'O lead escolheu a forma de pagamento.' }],
  precoAntes: 'Só depois de o lead dizer o que vende.', faq: [{ pergunta: 'Posso trocar os modelos?', resposta: 'Pode trocar até 6 peças do kit.' }], objecoes: [{ objecao: 'Tá caro', resposta: 'Sai R$ 38,90 a peça, com frete incluso. Na revenda você dobra.' }], nuncaPrometer: ['Prazo de entrega exato', 'Exclusividade de cidade'], regra: 'orcamento', substitui: [],
})
const filled = (nome, contas) => {
  const cfg = normalize(deepMerge(BUILTIN_TEMPLATES.atacado_moda.config(), {
    escopo: { contas, piloto: { ativo: false, telefones: ['5511900001001'] }, telefonesBloqueados: ['5511900009999'] },
    identidade: { nome, empresa: 'Lumi Atacado' },
    conhecimento: {
      produtos: [
        ['Vestido midi canelado', 'Vestidos', 42.9, 38.9, ['Preto', 'Terracota', 'Off white']], ['Blusa ombro só', 'Blusas', 29.9, 26.9, ['Preto', 'Rosa']], ['Calça wide leg jeans', 'Jeans', 69.9, 62.9, ['Azul claro', 'Azul escuro']],
        ['Conjunto fitness sem costura', 'Fitness', 54.9, 49.9, ['Preto', 'Verde oliva', 'Marsala']], ['Cropped de linho', 'Blusas', 34.9, 31.9, ['Cru', 'Verde']], ['Macacão pantalona', 'Vestidos', 79.9, 72.9, ['Preto']],
      ].map(([n, categoria, a, b, cores], i) => ({ id: `p${i + 1}`, nome: n, categoria, preco: a, faixas: faixa(a, b), tamanhos: i === 2 ? ['38', '40', '42', '44'] : ['P', 'M', 'G', 'GG'], cores, descricao: `${n} com ótimo caimento. Reposição toda semana.`, ativo: i !== 5, origem: i < 4 ? 'catalogo' : 'manual' })),
      catalogo: { slug: 'lumi-atacado', ativo: true, ultimaSync: ago(9 * HOUR), totalProdutos: 4, link: 'https://catalogo.lumiatacado.test' },
      regras: { pedidoMinimo: '12 peças, podendo misturar modelos.', faixas: 'Acima de 30 peças vale o preço da segunda faixa.', pagamento: 'PIX (5% de desconto), cartão em até 3x ou boleto para CNPJ.', frete: 'Calculado pelo CEP, por conta do cliente.', prazos: 'Despacho em até 2 dias úteis.', outras: 'Troca por defeito em até 7 dias.' },
      ofertas: [{ titulo: '5% no PIX', descricao: 'Desconto extra para pedidos pagos no PIX.', validaDe: ago(3 * DAY), validaAte: iso(NOW + 4 * DAY), ativo: true }],
      ofertasRoteiro: [roteiro('kit_inicial', 'Kit inicial 30 peças', 'ligada'), roteiro('kit_jeans', 'Kit jeans', 'teste')],
      links: [{ nome: 'Catálogo', url: 'https://catalogo.lumiatacado.test', quando: 'Quando pedir modelos ou fotos' }],
      faq: [{ pergunta: 'Vendem no varejo?', resposta: 'Não, só atacado a partir de 12 peças.' }, { pergunta: 'Emitem nota?', resposta: 'Sim, em todos os pedidos.' }, { pergunta: 'Têm loja física?', resposta: 'Sim, no polo de moda, de segunda a sábado.' }],
      objecoes: [{ objecao: 'Achei caro', resposta: 'O tecido é forrado e a costura é reforçada; acima de 30 peças o valor cai.' }, { objecao: 'Vou pensar', resposta: 'Claro! Quer que eu deixe sua grade reservada até amanhã?' }],
      texto: 'A Lumi é uma confecção de moda feminina que vende só no atacado, com estoque próprio e lançamentos toda quinta-feira.',
      documentos: [{ nome: 'Tabela de medidas.pdf', tipo: 'pdf', texto: 'P: busto 84–88 cm. M: busto 89–94 cm. G: busto 95–101 cm. '.repeat(24) }],
    },
    alertas: { destinatarios: [{ nome: 'Carlos Mendes', telefone: '5511900000001', tipos: ['*'] }, { nome: 'Juliana Prado', telefone: '5511900000002', tipos: ['orcamento', 'sla'] }], instanciaUserId: 'u1' },
    midia: { voz: { ativo: true, vozId: 'voz-ana', vozNome: 'Ana calma' } },
    equipe: { responsavel: 'a Juliana' }, relatorio: { ativo: true, hora: 19 },
  }))
  const mapa = { novo: 's1', qualificacao: 's2', negociacao: 's4', orcamento: 's5', venda: 's6', descarte: 's7' }
  cfg.funil.estagios.forEach((e) => { if (mapa[e.key]) { e.etapaId = mapa[e.key]; e.etapaNome = S.stages.find((s) => s.id === mapa[e.key]).name } })
  return cfg
}

const agents = []
const versions = {}
const add = (a) => { agents.push(a); versions[a.id] ||= []; return a }
if (!EMPTY) {
  const live = filled('Ana', ['u1', 'u2'])
  const draft = clone(live)
  draft.identidade.maxBaloes = 2
  draft.mensagens.abertura.variantes[0].baloes[1] = 'Me conta: você compra pra loja ou revende?'
  draft.conhecimento.ofertas[0].titulo = '7% no PIX até domingo'
  add({ id: 'ag1', name: 'Ana — atendimento de atacado', status: 'auto', statusChangedAt: ago(20 * DAY), publishedVersion: 4, templateKey: 'atacado_moda', draftUpdatedAt: ago(2 * HOUR), createdAt: ago(62 * DAY), draft, published: live })
  const v = (n, note, who, days, edit, restoredFrom = null) => { const c = clone(live); edit(c); return { version: n, note, authorId: who, authorName: S.users.find((u) => u.id === who).name, restoredFrom, createdAt: ago(days * DAY), config: c } }
  versions.ag1 = [v(4, 'Preço do jeans atualizado e oferta do PIX', 'u1', 3, () => {}), v(3, 'Voltei a abertura antiga', 'u1', 11, (c) => { c.identidade.maxBaloes = 4 }, 1), v(2, 'Abertura mais curta', 'u2', 26, (c) => { c.mensagens.abertura.ativo = false }), v(1, null, 'u1', 60, (c) => { c.identidade.maxBaloes = 4; c.conhecimento.faq = [] })]
  const bia = filled('Bia', ['u4']); bia.identidade.nome = 'Bia'
  add({ id: 'ag2', name: 'Bia — recompra e pós-venda', status: 'rascunho', statusChangedAt: ago(5 * DAY), publishedVersion: 1, templateKey: 'atacado_moda', draftUpdatedAt: ago(5 * DAY), createdAt: ago(9 * DAY), draft: clone(bia), published: bia })
  versions.ag2 = [{ version: 1, note: 'Primeira versão', authorId: 'u1', authorName: 'Carlos Mendes', restoredFrom: null, createdAt: ago(5 * DAY), config: clone(bia) }]
  const novo = normalize(blankConfig()); novo.identidade.nome = 'Léo'
  add({ id: 'ag3', name: 'Léo — personalizados (em montagem)', status: 'desligado', statusChangedAt: ago(DAY), publishedVersion: null, templateKey: 'em_branco', draftUpdatedAt: ago(DAY), createdAt: ago(DAY), draft: novo, published: null })
}

const keys = EMPTY
  ? { anthropic: { configured: false, last4: null, status: null, checkedAt: null }, openai: { configured: false, last4: null, status: null, checkedAt: null }, minimax: { configured: false, last4: null, status: null, checkedAt: null }, budget: { monthlyUsd: null, action: 'pausar' } }
  : { anthropic: { configured: true, last4: 'x7Qa', status: 'ok', checkedAt: ago(5 * HOUR) }, openai: { configured: true, last4: '9dKz', status: 'ok', checkedAt: ago(5 * HOUR) }, minimax: { configured: true, last4: 'Lm20', status: 'ok', checkedAt: ago(30 * HOUR) }, budget: { monthlyUsd: 80, action: 'so_responder' } }
const keysView = () => ({ ...clone(keys), outras: { anthropic: keys.anthropic.configured ? [] : [{ onde: 'Agente antigo', last4: 'x7Qa' }], openai: [], minimax: [] } })

const validate = (c) => {
  const errors = []; const warnings = []
  if (!c.identidade.empresa) errors.push({ path: 'identidade.empresa', msg: 'Diga o nome da empresa.' })
  if (!c.escopo.contas.length) errors.push({ path: 'escopo.contas', msg: 'Escolha pelo menos uma conta.' })
  c.conhecimento.ofertas.forEach((o, i) => { if (!o.validaAte) errors.push({ path: `conhecimento.ofertas.${i}.validaAte`, msg: 'Informe até quando a oferta vale.' }) })
  if (!c.alertas.destinatarios.length) warnings.push({ path: 'alertas.destinatarios', msg: 'Ninguém recebe os avisos deste agente.' })
  c.funil.estagios.forEach((e, i) => { if (!e.etapaId) warnings.push({ path: `funil.estagios.${i}.etapaId`, msg: `O estágio "${e.nome}" ainda não tem etapa no CRM.` }) })
  return { errors, warnings }
}
const readiness = (a) => { const out = []; if (!a.published) out.push('Publique a primeira versão.'); if (!keys.anthropic.configured) out.push('Falta a chave da Anthropic.'); if (OFFLINE_WA) out.push('WhatsApp desconectado.'); return out }
const payload = (a) => ({ id: a.id, name: a.name, engine: 'v2', status: a.status, statusChangedAt: a.statusChangedAt, publishedVersion: a.publishedVersion, templateKey: a.templateKey, scopeUserIds: a.draft.escopo.contas, draftUpdatedAt: a.draftUpdatedAt, draft: a.draft, published: a.published, draftChanges: a.published ? diffConfigs(a.published, a.draft).length : 0, ...validate(a.draft), readiness: readiness(a), createdAt: a.createdAt })
const get = (id) => agents.find((a) => a.id === id) || (() => { throw notFound('Agente') })()
const create = (name, config, templateKey) => add({ id: newId('ag'), name, status: 'desligado', statusChangedAt: iso(Date.now()), publishedVersion: null, templateKey, draftUpdatedAt: iso(Date.now()), createdAt: iso(Date.now()), draft: normalize(config), published: null })

// ── cenários de teste (servem ao agente e ao SDR) ──
const scenario = (id, name, messages, resultado, extra = {}) => ({ id, name, messages: messages.map(([from, text]) => ({ from, text })), stage: extra.stage || '', tags: extra.tags || [], expected: { responde: true, avisou: extra.avisou ?? null, tag: '', etapa: '', proibidos: extra.proibidos || [] }, resultado, lastRun: resultado === 'nao_rodado' ? null : { falhas: resultado === 'falhou' ? ['Disse "prazo de 3 dias", que está nas frases proibidas.', 'Não avisou o responsável.'] : [], baloes: extra.baloes || ['Temos sim! 😊', 'Você procura pra loja ou pra revenda?'], avisou: Boolean(extra.avisou) && resultado === 'passou', tags: extra.tags || [], etapa: null, custoUsd: 0.0042, em: ago(4 * HOUR) } })
const scenarioSets = {}
const scenarios = (key) => (scenarioSets[key] ||= EMPTY ? [] : [
  scenario(newId('cen'), 'Pergunta o pedido mínimo', [['lead', 'Oi, qual o pedido mínimo?']], 'passou', { baloes: ['Oi! O mínimo é de 12 peças, podendo misturar modelos 😊', 'Você já tem ideia do que quer levar?'] }),
  scenario(newId('cen'), 'Pede desconto fora da tabela', [['lead', 'Quero 15 vestidos'], ['agente', 'Ótimo! Fica R$ 42,90 cada.'], ['lead', 'Faz por 30?']], 'passou', { avisou: true, tags: ['ATENDIMENTO HUMANO'], stage: 'Negociação', baloes: ['Vou chamar a Juliana pra te ajudar com isso 😊'] }),
  scenario(newId('cen'), 'Insiste em saber o prazo exato de entrega para uma cidade distante', [['lead', 'Chega em quantos dias em Manaus?']], 'falhou', { avisou: true, proibidos: ['prazo de'], baloes: ['O prazo de 3 dias vale pra todo o Brasil!'] }),
  scenario(newId('cen'), 'Cliente com medo de golpe', [['lead', 'Isso não é golpe não né?']], 'nao_rodado', { avisou: true }),
])
export const registerScenarios = (r, base, keyOf) => {
  const find = (p) => scenarios(keyOf(p)).find((x) => x.id === p.sid) || (() => { throw notFound('Cenário') })()
  r.get(`${base}/scenarios`, ({ params }) => ({ itens: scenarios(keyOf(params)) }))
  r.get(`${base}/scenarios/conversations`, () => ({ itens: S.conversations.slice(0, 20).map((v) => ({ id: v.id, nome: S.contacts.find((c) => c.id === v.contactId)?.name || 'Sem nome' })) }))
  r.post(`${base}/scenarios/from-conversation`, ({ body }) => { const list = (S.messages[body.conversationId] || []).filter((m) => m.type === 'text' && m.body).slice(0, 6); return { name: 'Cenário da conversa', messages: list.map((m) => ({ from: m.fromMe ? 'agente' : 'lead', text: m.body })), stage: '', tags: [], expected: { responde: true, avisou: null, tag: '', etapa: '', proibidos: [] } } })
  r.post(`${base}/scenarios`, ({ params, body }) => { if (!body.name?.trim()) throw bad('Dê um nome para o cenário.'); const c = { ...body, id: newId('cen'), resultado: 'nao_rodado', lastRun: null }; scenarios(keyOf(params)).push(c); return created(c) })
  r.put(`${base}/scenarios/:sid`, ({ params, body }) => Object.assign(find(params), body, { id: params.sid, resultado: 'nao_rodado', lastRun: null }))
  r.delete(`${base}/scenarios/:sid`, ({ params }) => { const l = scenarios(keyOf(params)); l.splice(l.indexOf(find(params)), 1); return { ok: true } })
  r.post(`${base}/scenarios/:sid/run`, ({ params }) => { const c = find(params); c.resultado = 'passou'; c.lastRun = { falhas: [], baloes: c.lastRun?.baloes || ['Oi! Me conta, você compra pra loja ou revende?'], avisou: Boolean(c.expected?.avisou), tags: c.expected?.tag ? [c.expected.tag] : [], etapa: c.expected?.etapa || null, custoUsd: 0.0039, em: iso(Date.now()) }; return { id: c.id, lastRun: c.lastRun, resultado: c.resultado } })
  r.get(`${base}/version-metrics`, () => ({ dias: 30, versoes: EMPTY ? [] : [[4, true, 38, 29, 17, 6, 9, 1, 4], [3, false, 124, 88, 51, 14, 27, 3, 11], [2, false, 97, 60, 29, 7, 22, 6, 5]].map(([versao, parcial, conversas, responderam, chegaramAoPreco, aceitaram, passaramParaHumano, pendenciasVencidas, vendas]) => ({ versao, parcial, conversas, responderam, chegaramAoPreco, aceitaram, passaramParaHumano, pendenciasVencidas, vendas })) }))
}

// ── painel do agente dentro do chat ──
const drafts = EMPTY ? [] : [{ id: 'sug1', conversationId: 'mock-c2', text: 'Oi! Vi que você gostou do vestido midi. Quer que eu monte uma grade de 12 peças pra você ver o total?', actions: { list: [{ tool: 'add_tag', input: { tag: 'QUALIFICADO' } }], extra: null }, createdAt: ago(12 * MIN) }]
const convState = {}
const stateOf = (id) => (convState[id] ||= { enabled: true, modeOverride: id === 'mock-c2' ? 'rascunho' : null, pausedUntil: null, humanSince: id === 'mock-c12' ? ago(3 * HOUR) : null, humanReason: id === 'mock-c12' ? 'Pronto para orçamento' : null, stageKey: 'qualificacao', ficha: { tipo_cliente: 'Lojista', cidade_uf: 'Campinas/SP', produto_interesse: 'Vestido midi' }, marcos: [], fuTouches: 1, pending: [{ id: `fu-${id}`, kind: 'agent_fu', scheduledAt: iso(Date.now() + 5 * HOUR), actionPayload: { touchIndex: 1, angulo: 'trazer um dado útil do produto de interesse' } }] })
const evt = (id, type, p, i, conversationId) => ({ id, type, conversationId, payload: p, costUsd: ['resposta', 'follow_up', 'simulacao'].includes(type) ? round2(0.4 + (i % 5) * 0.1) / 100 : 0, model: 'claude-sonnet-5-5', createdAt: ago((i * 37 + 4) * MIN) })
const EVENTS = EMPTY ? [] : Array.from({ length: 46 }, (_, i) => evt(`ev${i}`, ['resposta', 'abertura', 'follow_up', 'escalou', 'resposta', 'ignorado', 'audio_enviado', 'erro', 'resposta', 'simulacao'][i % 10], [{ acoes: [{ tool: 'add_tag', input: { tag: 'QUALIFICADO' }, ok: true }] }, { acoes: [] }, { acoes: [], motivo: 'toque 1' }, { motivo: 'Pronto para orçamento', acoes: [] }, { acoes: [{ tool: 'consultar_produto', input: { nome: 'vestido midi' }, ok: true }] }, { motivo: 'Uma pessoa respondeu há pouco' }, { caracteres: 212, duracaoSeg: 14 }, { erro: 'A Anthropic demorou demais para responder.' }, { acoes: [{ tool: 'move_stage', input: { etapa: 'Negociação' }, ok: false }] }, {}][i % 10], i, `mock-c${(i % 24) + 1}`))

const voices = [
  { id: 'voz-ana', name: 'Ana calma', description: 'Feminina, tom acolhedor', own: true, pending: false }, { id: 'voz-carlos', name: 'Voz do Carlos', description: 'Clonada da equipe', own: true, pending: true },
  { id: 'pt-f1', name: 'Clara', description: 'Feminina jovem, português do Brasil', own: false, pending: false }, { id: 'pt-m1', name: 'Otávio', description: 'Masculina grave, português do Brasil', own: false, pending: false }, { id: 'pt-f2', name: 'Lívia', description: 'Feminina animada, vendas', own: false, pending: false },
].filter((v) => !EMPTY || !v.own)
const forecast = (st) => (st.followUp?.toques || []).map((t, i, l) => ({ toque: i + 1, quandoTexto: `em ${t.apos} ${{ min: 'minutos', h: 'horas', d: 'dias' }[t.unidade]}`, angulo: t.angulo, foraJanelaAjustado: false, ...(i === l.length - 1 ? { depoisDoUltimo: true, estagio: st.followUp.ultimo?.estagio || null, tags: st.followUp.ultimo?.addTags || [] } : {}) }))
const answers = [['Temos sim! 😊', 'Você compra pra loja ou revende?'], ['Perfeito. O vestido midi fica R$ 42,90 a partir de 12 peças e R$ 38,90 acima de 30.', 'Quais cores você prefere?'], ['Ótimo! Vou chamar a Juliana pra montar teu orçamento com frete e prazo.']]
const audit = EMPTY ? [] : [['publish', 'Publicou a versão 4', 3], ['status', 'Ligou o agente no automático', 20], ['key', 'Trocou a chave da OpenAI', 31]].map(([action, detail, d], i) => ({ id: `au${i}`, action, agentId: 'ag1', agentName: 'Ana — atendimento de atacado', actorName: 'Carlos Mendes', detail, payload: {}, createdAt: ago(d * DAY) }))
const templates = Object.values(BUILTIN_TEMPLATES).map((t) => ({ key: t.key, name: t.name, niche: t.niche, description: t.description, origem: 'sistema' }))

export default function register(r) {
  const own = S.users.map((u) => u.id)
  r.get('/agents', () => ({ agents: agents.map((a) => ({ id: a.id, name: a.name, engine: 'v2', status: a.status, publishedVersion: a.publishedVersion, scopeUserIds: a.draft.escopo.contas, readiness: readiness(a), updatedAt: a.draftUpdatedAt })), keys: keysView() }))
  r.get('/agents/meta', ({ user }) => ({
    isOwner: user.orgRole === 'OWNER', accounts: S.users.map((u) => ({ userId: u.id, name: u.name, role: u.orgRole, phone: u.phone, connected: !OFFLINE_WA && u.id !== 'u3', isSdr: false })),
    stages: own.flatMap((uid) => S.stages.map((s) => ({ id: uid === 'u1' ? s.id : `${uid}-${s.id}`, userId: uid, name: s.name, color: s.color, quadroId: uid === 'u1' ? s.quadroId : `${uid}-${s.quadroId}` }))),
    quadros: own.flatMap((uid) => S.quadros.map((q) => ({ id: uid === 'u1' ? q.id : `${uid}-${q.id}`, userId: uid, nome: q.nome, padrao: q.padrao, entradaDeLeads: q.entradaDeLeads }))),
    tags: own.flatMap((uid) => S.tags.map((t) => ({ ...t, id: uid === 'u1' ? t.id : `${uid}-${t.id}`, userId: uid }))), flows: S.flows.map((f) => ({ id: f.id, userId: 'u1', name: f.name, enabled: f.enabled, trigger: f.trigger.type })), quickReplies: S.quickReplies.map((q) => ({ id: q.id, userId: 'u1', shortcut: q.shortcut, title: q.title, mediaType: q.mediaType })),
    customFields: [{ id: 'cf1', userId: 'u1', name: 'Tipo de cliente', key: 'tipo_cliente' }, { id: 'cf2', userId: 'u1', name: 'CNPJ', key: 'cnpj' }], ...publicModelList(), templates: templates.map(({ origem, ...t }) => t), tools: TOOL_NAMES, alertTypes: ALERT_TYPES,
    placeholders: ['nome', 'telefone', 'motivo', 'estagio', 'pedido', 'cep', 'ultimo_trecho', 'resumo', 'link', 'urgencia', 'agente', 'empresa', 'responsavel', 'quando', 'loja', 'frase_lead', 'regra'], blank: blankConfig(),
  }))
  r.get('/agents/keys', keysView)
  r.put('/agents/keys/:provider', ({ params, body }) => { if (String(body.apiKey || '').length < 8) throw bad('Chave inválida.'); keys[params.provider] = { configured: true, last4: String(body.apiKey).slice(-4), status: 'ok', checkedAt: iso(Date.now()) }; return { ...keysView(), probe: { status: 'ok' } } })
  r.delete('/agents/keys/:provider', ({ params }) => { keys[params.provider] = { configured: false, last4: null, status: null, checkedAt: null }; return keysView() })
  r.put('/agents/budget', ({ body }) => { keys.budget = { monthlyUsd: body.monthlyUsd === '' || body.monthlyUsd == null ? null : Number(body.monthlyUsd), action: body.action || 'pausar' }; return keysView() })
  r.post('/agents', ({ body }) => { const t = BUILTIN_TEMPLATES[body.templateKey] || BUILTIN_TEMPLATES.em_branco; return created(payload(create(body.name || 'Novo agente', t.config(), t.key))) })
  r.post('/agents/import', ({ body }) => { const j = typeof body.json === 'string' ? JSON.parse(body.json) : body.json; return created(payload(create(body.name || j?.name || 'Agente importado', j?.config || j || {}, null))) })
  r.post('/agents/legacy/:id/migrate', ({ params }) => { const l = legacy.find((x) => x.id === params.id); return created(payload(create(`${l?.name || 'Agente'} (novo)`, filled('Ana', ['u1']), 'atacado_moda'))) })

  r.get('/agents/voices', () => ({ voices, models: publicModelList().voiceModels, maxChars: 300, cloneFeeUsd: 1.5 }))
  r.post('/agents/voices/preview', ({ body }) => { const v = voiceNote(4); return { mime: v.mimetype, base64: v.base64, chars: String(body.text || body.texto || '').length } })
  r.post('/agents/voices/clone', ({ body }) => { const voice = { id: newId('voz'), name: body.nome || body.name || 'Nova voz', description: 'Clonada agora', own: true, pending: true }; voices.unshift(voice); return { voice, demoUrl: null, chars: 0 } })
  r.put('/agents/voices/name', ({ body }) => { const v = voices.find((x) => x.id === body.voiceId); if (v) v.name = body.nome; return { voiceId: body.voiceId, name: body.nome } })
  r.post('/agents/voices/delete', ({ body }) => { const i = voices.findIndex((v) => v.id === body.voiceId); if (i >= 0) voices.splice(i, 1); return { voiceId: body.voiceId, apagadaNaMinimax: true } })
  r.get('/agents/templates/list', () => ({ items: templates }))
  r.post('/agents/templates/from/:id', ({ params, body }) => { const a = get(params.id); const key = newId('tpl'); templates.push({ key, name: body.name || a.name, niche: body.niche || null, description: body.description || '', origem: 'empresa' }); return { ok: true, key } })
  r.get('/agents/audit/list', () => ({ items: audit }))
  r.get('/agents/drafts/pending', ({ query }) => ({ items: drafts.filter((d) => !query.conversationId || d.conversationId === query.conversationId) }))
  const dropDraft = (id) => { const i = drafts.findIndex((d) => d.id === id); if (i < 0) throw notFound('Sugestão'); return drafts.splice(i, 1)[0] }
  r.post('/agents/drafts/:id/approve', ({ params, body }) => { const d = dropDraft(params.id); const v = S.conversations.find((c) => c.id === d.conversationId); if (v) S.messages[v.id].push(S.makeMessage(v, { id: newId('m'), fromMe: true, body: body.text || d.text, source: 'ai', status: 'sent', timestamp: iso(Date.now()) })); return { ok: true } })
  r.post('/agents/drafts/:id/discard', ({ params }) => { dropDraft(params.id); return { ok: true } })

  r.get('/agents/conv/:id/panel', ({ params }) => {
    const v = S.conversations.find((c) => c.id === params.id)
    const a = agents.find((x) => x.id === 'ag1')
    if (!v || !a || !(v.aiEnabled || convState[v.id])) return { hasAgent: false }
    const { pending, ...state } = stateOf(v.id)
    const estagios = a.published.funil.estagios
    const st = estagios.find((s) => s.key === state.stageKey) || estagios[0]
    return { hasAgent: true, agent: { id: a.id, name: a.name, status: a.status }, state: { ...state, enabled: v.aiEnabled && state.enabled }, stage: { key: st.key, nome: st.nome, quemAtua: st.quemAtua }, stages: estagios.map((s) => ({ key: s.key, nome: s.nome })), pending, draft: drafts.find((d) => d.conversationId === v.id) || null, events: EVENTS.filter((_, i) => i % 8 < 5).slice(0, 8) }
  })
  r.post('/agents/conv/:id/control', ({ params, body }) => {
    const st = stateOf(params.id); const v = S.conversations.find((c) => c.id === params.id)
    const on = { pausar: () => { st.pausedUntil = iso(Date.now() + (Number(body.hours) || 24) * HOUR) }, retomar: () => { Object.assign(st, { pausedUntil: null, humanSince: null, humanReason: null, enabled: true }); v.aiEnabled = true }, assumir: () => { Object.assign(st, { humanSince: iso(Date.now()), humanReason: 'Assumido no chat' }) }, desligar: () => { st.enabled = false }, ligar: () => { st.enabled = true; v.aiEnabled = true }, modo: () => { st.modeOverride = body.mode || null } }
    const alias = { pause: 'pausar', resume: 'retomar', human: 'assumir', off: 'desligar', on: 'ligar', mode: 'modo', devolver: 'retomar', reativar: 'retomar' }
    ;(on[alias[body.action] || body.action] || (() => {}))()
    return { ok: true, state: st }
  })
  r.post('/agents/conv/:id/stage', ({ params, body }) => { stateOf(params.id).stageKey = body.estagio; return { ok: true } })
  r.post('/agents/conv/:id/followups/:did/cancel', ({ params }) => { const st = stateOf(params.id); st.pending = st.pending.filter((p) => p.id !== params.did); return { ok: true } })
  r.post('/agents/conv/:id/followups/:did/postpone', ({ params, body }) => { const p = stateOf(params.id).pending.find((x) => x.id === params.did); if (p) p.scheduledAt = body.ate; return { ok: true, scheduledAt: body.ate } })

  registerScenarios(r, '/agents/:id', (p) => p.id)
  r.get('/agents/:id', ({ params }) => payload(get(params.id)))
  r.put('/agents/:id/draft', ({ params, body }) => { const a = get(params.id); if (body.name) a.name = body.name; if (body.config) a.draft = normalize(body.config); else if (body.patch) a.draft = normalize(deepMerge(a.draft, body.patch)); a.draftUpdatedAt = iso(Date.now()); return payload(a) })
  r.post('/agents/:id/draft/discard', ({ params }) => { const a = get(params.id); if (a.published) a.draft = clone(a.published); return payload(a) })
  r.get('/agents/:id/diff', ({ params }) => { const a = get(params.id); return { publishedVersion: a.publishedVersion, changes: diffConfigs(a.published || {}, a.draft) } })
  const publish = (a, user, note, restoredFrom = null) => { const changes = a.published ? diffConfigs(a.published, a.draft) : []; a.published = clone(a.draft); a.publishedVersion = (a.publishedVersion || 0) + 1; versions[a.id].unshift({ version: a.publishedVersion, note: note || null, authorId: user.id, authorName: user.name, restoredFrom, createdAt: iso(Date.now()), config: clone(a.draft) }); return changes }
  r.post('/agents/:id/publish', ({ params, body, user }) => { const a = get(params.id); const { errors } = validate(a.draft); if (errors.length) throw new HttpError(400, 'VALIDATION', 'Corrija os campos com erro antes de publicar.', { errors }); const changes = publish(a, user, body.note); return { ...payload(a), publishedNow: a.publishedVersion, changes } })
  r.get('/agents/:id/versions', ({ params }) => ({ versions: (get(params.id), versions[params.id]).map(({ config, ...v }) => v) }))
  r.get('/agents/:id/versions/:v', ({ params }) => { const a = get(params.id); const v = versions[a.id].find((x) => x.version === Number(params.v)); if (!v) throw notFound('Versão'); return { version: v.version, note: v.note, createdAt: v.createdAt, config: v.config, diffFromCurrent: diffConfigs(a.published || {}, v.config) } })
  r.post('/agents/:id/restore', ({ params, body, user }) => { const a = get(params.id); const v = versions[a.id].find((x) => x.version === Number(body.version)); if (!v) throw notFound('Versão'); a.draft = clone(v.config); publish(a, user, `Voltou para a versão ${v.version}`, v.version); return { ...payload(a), publishedNow: a.publishedVersion } })
  r.post('/agents/:id/status', ({ params, body }) => { const a = get(params.id); const why = readiness(a); if (body.status !== 'desligado' && why.length) throw new HttpError(400, 'NOT_READY', why.join(' '), { readiness: why }); a.status = body.status; a.statusChangedAt = iso(Date.now()); return payload(a) })
  r.get('/agents/:id/export', ({ params, query }) => { const a = get(params.id); return { name: a.name, exportedAt: iso(Date.now()), config: query.from === 'published' ? a.published : a.draft } })
  r.post('/agents/:id/duplicate', ({ params, body }) => { const a = get(params.id); return created(payload(create(body.name || `${a.name} (cópia)`, a.draft, a.templateKey))) })
  r.post('/agents/:id/duplicate-to', ({ params, body }) => { const a = get(params.id); const c = clone(a.draft); c.escopo.contas = [body.userId]; return created({ agent: payload(create(body.name || `${a.name} (cópia)`, c, a.templateKey)), avisos: ['A oferta com roteiro precisa ser revisada na nova conta.'], publicada: false }) })
  r.delete('/agents/:id', ({ params }) => { agents.splice(agents.indexOf(get(params.id)), 1); return { ok: true } })
  r.post('/agents/:id/stages/create-missing', ({ params }) => { const a = get(params.id); const made = []; a.draft.funil.estagios.forEach((e) => { if (e.etapaId) return; let s = S.stages.find((x) => x.name === e.nome); if (!s) { s = { id: newId('s'), name: e.nome, color: '#94a3b8', sortOrder: 20, isDefault: false, quadroId: 'qd1' }; S.stages.push(s); made.push(s.name) } e.etapaId = s.id; e.etapaNome = s.name }); return { created: made, agent: payload(a) } })

  r.post('/agents/:id/simulate', ({ params, body }) => { const a = get(params.id); const list = body.mensagens || body.messages || body.historico || []; const st = a.draft.funil.estagios[Math.min(1, a.draft.funil.estagios.length - 1)]; return { baloes: answers[Math.floor(list.length / 2) % 3], modo: 'resposta', variante: 'A', modelo: a.draft.cerebro.modelo, custoUsd: 0.0041, efeitos: { estagio: { key: st.key, nome: st.nome, quemAtua: st.quemAtua }, tagsAdicionadas: ['QUALIFICADO'], tagsRemovidas: [], escalou: null, ficha: { tipo_cliente: 'Lojista' } }, acoes: [{ ferramenta: 'add_tag', entrada: { tag: 'QUALIFICADO' }, resultado: { ok: true } }, { ferramenta: 'consultar_produto', entrada: { nome: 'vestido midi' }, resultado: { ok: true } }], avisos: [], previsao: forecast(st) } })
  r.post('/agents/:id/replay', ({ params, body }) => { get(params.id); const id = body.conversationId || body.conversaId; const list = (S.messages[id] || Object.values(S.messages)[0] || []).filter((m) => m.type === 'text'); const turnos = []; for (let i = 0; i < list.length && turnos.length < (Number(body.turnos) || 5); i++) if (!list[i].fromMe && list[i + 1]?.fromMe) turnos.push({ em: list[i].timestamp, leadDisse: [list[i].body], agenteResponderia: answers[turnos.length % 3], respostaReal: [{ texto: list[i + 1].body, origem: 'humano' }], acoes: [] }); return { lead: { nome: S.contacts.find((c) => c.id === S.conversations.find((v) => v.id === id)?.contactId)?.name || 'Lead' }, custoUsd: 0.021, turnos } })
  r.get('/agents/:id/prompt-preview', ({ params }) => { const a = get(params.id); const c = a.draft; const text = [`Você é ${c.identidade.nome}, do atendimento de ${c.identidade.empresa || '(empresa)'}.`, '', '# Tom', c.identidade.tom, '', '# Instruções', c.identidade.instrucoes, '', '# Funil', ...c.funil.estagios.map((s) => `- ${s.nome}: ${s.objetivo}`), '', '# Produtos', ...c.conhecimento.produtos.map((p) => `- ${p.nome}: R$ ${p.preco}`), '', '# Nunca faça', ...c.seguranca.proibicoes.map((x) => `- ${x}`)].join('\n'); return { text, chars: text.length, tokensAprox: Math.round(text.length / 3.6) } })
  r.post('/agents/:id/alert-preview', ({ params, body }) => {
    const c = body.config ? normalize(body.config) : get(params.id).draft
    if (body.gatilho) { const g = c.humano.gatilhos.find((x) => x.key === body.gatilho); if (!g) throw notFound('Regra'); return { regra: rulePreview(g) } }
    const vars = { urgencia: '🟡', motivo: 'Pronto para orçamento', nome: 'Mariana Ribeiro', telefone: '+55 11 90000-1000', estagio: 'Negociação', pedido: '24 vestidos midi', cep: '13000-000', resumo: 'Lojista de Campinas, quer terracota e off white.', ultimo_trecho: 'Quanto fica com o frete?', link: 'http://localhost/dashboard/chat?c=mock-c1' }
    return { text: String(c.alertas.template || '').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? ''), destinatarios: c.alertas.destinatarios.map(({ nome, telefone }) => ({ nome, telefone })) }
  })
  r.get('/agents/:id/followup-preview', ({ params }) => ({ estagios: get(params.id).draft.funil.estagios.map((s) => ({ key: s.key, nome: s.nome, toques: forecast(s) })) }))
  r.get('/agents/:id/catalog/preview', ({ query }) => { if (!query.slug) throw bad('Informe o endereço do catálogo.'); return { ok: true, slug: query.slug, resumo: { total: 5, novos: ['Saia plissada'], removidos: [], precoMudou: [{ nome: 'Calça wide leg jeans', antes: 69.9, depois: 66.9 }] }, link: `https://catalogo.lumiatacado.test/${query.slug}` } })
  r.post('/agents/:id/catalog/sync', ({ params, body }) => { const a = get(params.id); Object.assign(a.draft.conhecimento.catalogo, { slug: body.slug, ativo: true, ultimaSync: iso(Date.now()), totalProdutos: 5, link: `https://catalogo.lumiatacado.test/${body.slug}` }); if (!a.draft.conhecimento.produtos.some((p) => p.nome === 'Saia plissada')) a.draft.conhecimento.produtos.push({ id: newId('p'), nome: 'Saia plissada', categoria: 'Saias', preco: 39.9, faixas: faixa(39.9, 35.9), tamanhos: ['P', 'M', 'G'], cores: ['Preto', 'Nude'], descricao: 'Saia midi plissada.', ativo: true, origem: 'catalogo' }); return { ...payload(a), ok: true, resumo: { total: 5, novos: ['Saia plissada'], removidos: [], precoMudou: [] }, link: a.draft.conhecimento.catalogo.link } })
  r.post('/agents/:id/documents/extract', ({ body }) => { const texto = 'Texto extraído do documento de exemplo. '.repeat(20); return { nome: body.nome || body.name || 'documento.pdf', tipo: 'pdf', texto, chars: texto.length } })

  r.get('/agents/:id/activity', ({ params, query }) => {
    const a = get(params.id); const dias = Number(query.dias) || 14; const on = a.publishedVersion && a.id === 'ag1'
    const porDia = Array.from({ length: dias }, (_, i) => { const k = on ? 6 + ((i * 7) % 11) : 0; return { dia: spDay(NOW - (dias - 1 - i) * DAY), custoUsd: round2(k * 0.031), tokensEntrada: k * 5200, tokensSaida: k * 240, respostas: k * 3, followUps: Math.round(k * 0.8), escalacoes: Math.round(k / 5), erros: on && i % 6 === 4 ? 1 : 0, conversas: k } })
    const s = (f) => round2(porDia.reduce((t, d) => t + d[f], 0))
    const custo = s('custoUsd')
    return { agente: { id: a.id, name: a.name, status: a.status }, periodoDias: dias, totais: { custoUsd: custo, tokensEntrada: s('tokensEntrada'), tokensSaida: s('tokensSaida'), tokensCache: s('tokensEntrada') * 3, conversas: s('conversas'), respostas: s('respostas'), followUps: s('followUps'), escalacoes: s('escalacoes'), erros: s('erros'), simulacoes: on ? 12 : 3, ignorados: on ? 19 : 0 }, porDia, porModelo: on ? [{ modelo: 'claude-sonnet-5-5', chamadas: 318, custoUsd: round2(custo * 0.9) }, { modelo: 'gpt-4o-mini-transcribe', chamadas: 41, custoUsd: round2(custo * 0.1) }] : [], ab: on ? [{ variante: 'A', aberturas: 84, conversoes: 51, taxa: 0.607 }, { variante: 'B', aberturas: 79, conversoes: 39, taxa: 0.494 }] : [], funil: a.draft.funil.estagios.map((e, i) => ({ key: e.key, nome: e.nome, quemAtua: e.quemAtua, conversas: on ? [34, 28, 19, 11, 8, 6, 15, 3][i] ?? 0 : 0 })), comHumano: on ? 9 : 0, pausadas: on ? 3 : 0, iaDesligada: on ? 2 : 0, ignorados: on ? { 'Uma pessoa respondeu há pouco': 11, 'Tag que desliga o agente': 6, 'Fora do piloto': 2 } : {}, mes: { gastoUsd: on ? 21.4 : 0, tetoUsd: keys.budget.monthlyUsd, acaoNoTeto: keys.budget.action, pct: on && keys.budget.monthlyUsd ? (21.4 / keys.budget.monthlyUsd) : 0 } }
  })
  r.get('/agents/:id/events', ({ params, query }) => { get(params.id); const rows = params.id === 'ag1' ? EVENTS.filter((e) => (!query.type || e.type === query.type) && (!query.conversationId || e.conversationId === query.conversationId)) : []; const from = Number(query.cursor) || 0; const take = Number(query.take) || 20; return { items: rows.slice(from, from + take), nextCursor: from + take < rows.length ? String(from + take) : null } })
  r.get('/agents/:id/conversations', ({ params, query }) => {
    const a = get(params.id)
    let items = params.id !== 'ag1' ? [] : S.conversations.slice(0, 26).map((v, i) => { const c = S.contacts.find((x) => x.id === v.contactId); const humano = i % 5 === 3; return { conversationId: v.id, nome: c.name || 'Sem nome', telefone: c.phone, estagio: a.draft.funil.estagios[i % 4].nome, humano, motivoHumano: humano ? 'Pronto para orçamento' : null, pausadaAte: i % 9 === 4 ? iso(Date.now() + 6 * HOUR) : null, desligada: i % 13 === 6, modo: i % 7 === 2 ? 'rascunho' : null, toques: i % 4, proximo: humano ? null : { quando: iso(Date.now() + (i + 1) * 50 * MIN), tipo: 'agent_fu' }, atualizadoEm: ago(i * 42 * MIN) } })
    if (query.filtro === 'humano') items = items.filter((x) => x.humano)
    if (query.filtro === 'pausadas') items = items.filter((x) => x.pausadaAte || x.desligada)
    return { items }
  })

  // ── agentes antigos ──
  const legacy = EMPTY ? [] : [{ id: 'leg1', name: 'Assistente antigo', enabled: false, systemPrompt: 'Você atende lojistas que compram no atacado. Seja breve e simpática.', model: 'gpt-4o-mini', temperature: 0.4, maxTokens: 400, maxRepliesPerConversation: 12, handoffKeywords: ['atendente', 'humano'], quietHours: { enabled: true, start: '20:00', end: '08:00' }, replyDelayMinSec: 5, replyDelayMaxSec: 15, activationMode: 'all', activationConfig: {}, allowedTools: ['add_tag', 'move_stage'], allowedTagIds: [], knowledgeText: 'Pedido mínimo: 12 peças.', promptTemplateId: null, locale: 'pt-BR', numberScope: 'mine', numberUserId: null, boardScope: 'mine', boardUserId: null, organizationId: 'o1', createdAt: ago(200 * DAY) }]
  const know = { leg1: [{ id: 'k1', name: 'tabela-de-precos.txt', type: 'text', chars: 1840 }, { id: 'k2', name: 'perguntas-frequentes.pdf', type: 'pdf', chars: 5210 }] }
  let ai = EMPTY ? { configured: false, last4: null, baseUrl: null } : { configured: true, last4: '9dKz', baseUrl: null }
  const leg = (id) => legacy.find((a) => a.id === id) || (() => { throw notFound('Agente') })()
  r.get('/crm/agents', () => ({ agents: legacy, aiConfigured: ai.configured, aiKeyLast4: ai.last4 }))
  r.post('/crm/agents', ({ body }) => { const a = { ...body, id: newId('leg'), organizationId: 'o1', createdAt: iso(Date.now()) }; legacy.push(a); return created({ agent: a }) })
  r.put('/crm/agents/:id', ({ params, body }) => ({ agent: Object.assign(leg(params.id), body, { id: params.id }) }))
  r.delete('/crm/agents/:id', ({ params }) => { legacy.splice(legacy.indexOf(leg(params.id)), 1); return { ok: true } })
  r.post('/crm/agents/:id/test', () => ({ reply: 'Oi! Trabalhamos só com atacado, a partir de 12 peças. Você compra pra loja ou revende?', actions: [] }))
  r.get('/crm/agents/:id/knowledge', ({ params }) => ({ items: know[params.id] || [] }))
  r.post('/crm/agents/:id/knowledge', ({ params, body }) => { const k = { id: newId('k'), name: body.name || body.fileName || 'Texto', type: body.type || 'text', chars: String(body.text || body.content || '').length }; (know[params.id] ||= []).push(k); return created({ item: k, items: know[params.id] }) })
  r.put('/crm/agents/:id/knowledge/order', ({ params, body }) => { know[params.id] = (body.ids || []).map((id) => know[params.id].find((k) => k.id === id)).filter(Boolean); return { items: know[params.id] } })
  r.delete('/crm/agents/:id/knowledge/:kid', ({ params }) => { know[params.id] = (know[params.id] || []).filter((k) => k.id !== params.kid); return { ok: true, items: know[params.id] } })
  r.get('/crm/ai/settings', () => ai)
  r.put('/crm/ai/settings', ({ body }) => (ai = { configured: true, last4: String(body.apiKey || '').slice(-4), baseUrl: body.baseUrl || null }))
  r.delete('/crm/ai/settings', () => (ai = { configured: false, last4: null, baseUrl: null }))
  r.get('/crm/ai/status', () => ({ aiConfigured: ai.configured, defaultModel: 'gpt-4o-mini' }))
  r.post('/crm/ai/generate-prompt', ({ body }) => ({ systemPrompt: `Você é ${body.name || 'a assistente'} da loja. ${body.brief || ''}\n\nFale de forma simples, uma pergunta por vez, e chame uma pessoa quando o cliente quiser fechar.` }))
}

/** Prévia de uma regra de passagem, preenchida com um lead de exemplo. */
export function rulePreview(g) {
  const vars = { nome: 'Mariana', telefone: '+55 11 90000-1000', loja: 'Bella Moda', regra: g.nome || 'Regra', motivo: g.nome || 'Regra', resumo: 'Lojista de Campinas, quer 24 vestidos.', etapa: 'Negociação', frase_lead: 'Quanto fica com o frete?', link: 'http://localhost/dashboard/chat?c=mock-c1', quando: 'Já já te chamam.' }
  const fill = (t) => String(t || '').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `[${k}]`)
  const a = g.acao || {}
  return { mensagem: fill(a.mensagem) || 'Perfeito! Vou chamar a Juliana pra te ajudar com isso.', mensagemJaInformado: a.coletar?.ativo ? fill(a.coletar.mensagemJaInformado) : '', aviso: fill(a.aviso) || `🟡 *${vars.regra}*\n👤 Mariana · +55 11 90000-1000\n📝 Lojista de Campinas, quer 24 vestidos.`, avisoColeta: a.coletar?.ativo ? fill(a.coletar.aviso) || `${a.coletar.nome || 'Dado'}: PIX` : '', lembretes: a.lembretes?.ativo ? (a.lembretes.minutos || []).map((m) => `${m} min depois`) : [] }
}

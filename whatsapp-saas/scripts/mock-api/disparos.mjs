// Disparo em massa: público, prévia, criação, andamento e quem pediu para sair. Nada é enviado de verdade.
import * as S from './seed.mjs'
import { EMPTY, OFFLINE_WA, MIN, HOUR, DAY, iso, ago, ahead, ts, newId, notFound, bad, created, raw, HttpError, productSvg } from './util.mjs'
import { fixed, person } from './admin.mjs'

const { users, contacts, conversations, messages, tags, stages, quadros } = S
const RITMOS = {
  seguro: { intervaloMin: 60, intervaloMax: 180, pausaCada: 20, pausaMin: 10, pausaMax: 20, limiteDiario: 50 },
  moderado: { intervaloMin: 40, intervaloMax: 120, pausaCada: 25, pausaMin: 8, pausaMax: 15, limiteDiario: 120 },
  rapido: { intervaloMin: 25, intervaloMax: 60, pausaCada: 30, pausaMin: 5, pausaMax: 10, limiteDiario: 200 },
}
const AQUECIMENTO = [20, 30, 45, 70, 100, 150, 220]
const PUBLICO = { tagIds: [], tagsModo: 'qualquer', listaIds: [], etapaIds: [], excluirTagIds: [], diasSemDisparo: 7, horasSemConversa: 24, compra: 'todos', diasCompra: 60, orcamento: 'todos' }
const JANELA = { horaInicio: 9, horaFim: 18, dias: [1, 2, 3, 4, 5], aquecer: false }
const MOTIVOS = { arquivado: 'Contato arquivado', saiu: 'Pediu para não receber', tag: 'Tem tag excluída', recente: 'Recebeu disparo há poucos dias', conversa: 'Conversa em andamento', invalido: 'Sem número válido' }
const LISTAS = EMPTY ? [] : [{ id: 'lote-1', nome: 'Feira de julho', total: 45, criadaEm: ago(18 * DAY) }, { id: 'lote-3', nome: 'Lojistas do interior de São Paulo e do sul de Minas', total: 320, criadaEm: ago(52 * DAY) }]
const conectado = (id) => !OFFLINE_WA && !EMPTY && id !== 'u3'

// ── texto e horário (mesmas regras do backend) ──
const SORTEIO = /\{([^{}]*\|[^{}]*)\}/g
const montar = (modelo, nome, k = 0) => modelo.replace(SORTEIO, (_, o) => { const l = o.split('|'); return l[k % l.length] }).replace(/\{nome\}/gi, nome).replace(/\{primeiro_nome\}/gi, nome.split(' ')[0]).replace(/,\s*(?=[!.?])/g, '').replace(/^[\s,]+| +(?=[,!.?])/g, '').trim()
const combinacoes = (ms) => ms.reduce((s, m) => s + [...m.matchAll(SORTEIO)].reduce((t, [, o]) => t * new Set(o.split('|')).size, 1), 0)
const FUSO = 3 * HOUR
const diaDe = (t) => Math.floor((t - FUSO) / DAY) * DAY + FUSO
const aberta = (r, t) => { const d = new Date(t - FUSO); return r.dias.includes(d.getUTCDay()) && d.getUTCHours() >= r.horaInicio && d.getUTCHours() < r.horaFim }
const janela = (r, t) => { if (aberta(r, t)) return t; for (let d = 0; d <= 7; d++) { const abre = diaDe(t) + d * DAY + r.horaInicio * HOUR; if (abre > t && aberta(r, abre)) return abre } return t + DAY }
const termino = (r, total, inicio, usados = 0) => {
  if (!total) return null
  const medio = ((r.intervaloMin + r.intervaloMax) / 2) * 1000; const pausa = ((r.pausaMin + r.pausaMax) / 2) * MIN; const limite = () => Math.min(r.limiteDiario, r.aquecer ? AQUECIMENTO[usados] ?? 300 : 300)
  let t = janela(r, inicio); let hoje = 0
  for (let i = 1; i <= total; i++) {
    if (hoje >= limite()) { t = janela(r, diaDe(t) + DAY); hoje = 0; usados += 1 }
    hoje += 1
    if (i === total) break
    const dia = diaDe(t); t = janela(r, t + medio + (r.pausaCada && i % r.pausaCada === 0 ? pausa : 0))
    if (diaDe(t) !== dia) { hoje = 0; usados += 1 }
  }
  return t
}
const risco = ({ total, semConversa, mensagens, ritmo, usados }) => {
  const pontos = []; const ponto = (nivel, texto) => pontos.push({ nivel, texto }); const frio = total ? semConversa / total : 0; const n = combinacoes(mensagens)
  if (frio > 0.2) ponto(frio > 0.5 ? 'alto' : 'medio', `${Math.round(frio * 100)}% do público nunca conversou com este número. É o que mais gera denúncia e bloqueio.`)
  if (n < 3 && total > 10) ponto(n === 1 ? 'alto' : 'medio', n === 1 ? 'Todos recebem o mesmo texto. Crie pelo menos 3 variações.' : 'Poucas variações. O ideal é 3 ou mais.')
  if (ritmo.intervaloMin < 40) ponto(ritmo.intervaloMin < 25 ? 'alto' : 'medio', `Intervalo mínimo curto (${ritmo.intervaloMin} s). Prefira 60 s ou mais.`)
  if (ritmo.limiteDiario > 80 && total > 80) ponto(ritmo.limiteDiario > 150 ? 'alto' : 'medio', `Até ${ritmo.limiteDiario} mensagens por dia. Suba o volume aos poucos, principalmente em número novo.`)
  if (usados < 3 && total > 20 && !ritmo.aquecer) ponto('medio', 'Este número quase não fez disparos ainda. Ligue o aquecimento para começar com poucos por dia.')
  if (mensagens.some((m) => /https?:\/\/|www\./i.test(m))) ponto('medio', 'Há link no texto. Link para quem não espera aumenta as denúncias.')
  if (!mensagens.every((m) => /\bsair\b/i.test(m))) ponto('medio', 'Falta dizer como sair em alguma variação. Ex.: "Responda SAIR para não receber mais".')
  return { nivel: pontos.some((p) => p.nivel === 'alto') ? 'alto' : pontos.length > 1 ? 'medio' : 'baixo', pontos, combinacoes: n }
}

// ── pessoas ──
const nomeDe = (c) => c.savedName || c.name || c.phone || 'Contato'
const convOf = (c) => conversations.find((v) => v.contactId === c.id)
const doCrm = (c) => ({ contactId: c.id, conversationId: convOf(c)?.id || null, nome: nomeDe(c), telefone: c.phone })
/** Gente de planilha: ainda sem conversa no CRM. */
const daPlanilha = (k) => ({ contactId: null, conversationId: null, nome: k % 9 === 4 ? null : person(k), telefone: `551190001${String(1000 + k).slice(-4)}` })
const descadastros = EMPTY ? [] : [
  { id: 'ds1', nome: 'Lorena Pacheco', telefone: '5511900001058', origem: 'resposta', em: ago(2 * DAY) }, { id: 'ds2', nome: null, telefone: '5511900017788', origem: 'manual', em: ago(9 * DAY) }, { id: 'ds3', nome: null, telefone: null, origem: 'resposta', em: ago(27 * DAY) },
]

const VARIACOES = ['{Oi|Olá} {primeiro_nome}, chegou reposição do vestido midi canelado! Quer que eu te mande as fotos?\n\nResponda SAIR para não receber mais.', '{primeiro_nome}, separei as novidades da semana para a sua loja. Posso te enviar o catálogo?\n\nResponda SAIR para não receber mais.', 'Bom dia, {primeiro_nome}! A grade nova do atacado já está disponível, a partir de 12 peças. Te mando os valores?\n\nResponda SAIR para não receber mais.']
/** Fim de expediente de N dias atrás. */
const tarde = (dias) => { const d = new Date(Date.now() - dias * DAY); d.setHours(17, 20, 0, 0); return iso(d.getTime()) }
const disparos = []; const destinos = {}; const midias = {}
/** Monta quem recebe; os `feitos` primeiros já saíram, com entrega, resposta e venda sorteadas sempre iguais. */
const montarDestinos = (d, pessoas, feitos, fim = Date.now()) => {
  destinos[d.id] = pessoas.map((p, i) => {
    const x = fixed(`${d.id}s${i}`); const y = fixed(`${d.id}r${i}`); const variante = i % d.mensagens.length
    const row = { id: `${d.id}-${i}`, disparoId: d.id, ...p, ordem: i, variante, corpo: null, status: 'pendente', motivo: null, enviadoEm: null, respondidoEm: null, saiuEm: null, entrega: null, vendas: 0, receita: 0, orcou: false }
    if (i >= feitos) return row
    if (x < 0.04) return Object.assign(row, { status: 'falhou', motivo: x < 0.02 ? 'Número sem WhatsApp.' : 'Envio incerto: o WhatsApp não respondeu a tempo. Não reenviamos para não duplicar.' })
    if (x < 0.1) return Object.assign(row, { status: 'pulado', motivo: [MOTIVOS.conversa, MOTIVOS.recente, MOTIVOS.saiu][i % 3] })
    const quando = fim - (feitos - i) * 3 * MIN
    Object.assign(row, { status: 'enviado', enviadoEm: iso(quando), corpo: montar(d.mensagens[variante], p.nome || '', i), entrega: x < 0.12 ? 'failed' : x < 0.24 ? 'sent' : x < 0.52 ? 'delivered' : 'read' })
    if (row.entrega !== 'failed' && y < 0.13 + variante * 0.06) {
      row.respondidoEm = iso(Math.min(Date.now() - MIN, quando + (4 + y * 600) * MIN))
      if (y < 0.02) row.saiuEm = row.respondidoEm
      else if (y < 0.06) Object.assign(row, { vendas: 1, receita: Math.round(600 + y * 60000) + 0.9, orcou: true })
      else if (y < 0.1) row.orcou = true
    }
    return row
  })
}
if (!EMPTY) {
  // [id, nome, conta, situação, total, feitos, dias desde a criação, campos]
  const wa = 'WhatsApp desconectado. Reconecte e retome.'
  ;[
    ['dp1', 'Reposição do vestido midi', 'u2', 'rodando', 180, 96, 1, { iniciadoEm: ago(26 * HOUR), proximoEnvioEm: ahead(70_000), agendadoPara: ago(26 * HOUR) }],
    ['dp2', 'Convite para a live de sexta', 'u2', 'agendado', 64, 0, 0.2, { agendadoPara: ago(2 * HOUR) }],
    ['dp3', 'Lista da feira, com aquecimento', 'u1', 'rodando', 150, 45, 3, { iniciadoEm: ago(3 * DAY), proximoEnvioEm: ahead(14 * HOUR), agendadoPara: ago(3 * DAY), ritmo: { ...RITMOS.seguro, ...JANELA, aquecer: true } }],
    ['dp4', 'Coleção de verão para lojistas', 'u4', 'agendado', 120, 0, 0.5, { agendadoPara: ahead(2 * DAY), midiaTipo: 'image' }],
    ['dp5', 'Clientes que pararam de comprar', 'u3', 'pausado', 90, 31, 5, { motivoPausa: wa, agendadoPara: ago(5 * DAY) }],
    ['dp6', 'Grade fechada de jeans para quem pediu orçamento e ainda não respondeu', 'u4', 'pausado', 75, 12, 6, { motivoPausa: '3 falhas seguidas. Confira a conexão do WhatsApp antes de retomar.', agendadoPara: ago(6 * DAY) }],
    ['dp7', 'Boas-vindas às revendedoras', 'u4', 'concluido', 40, 40, 12, { concluidoEm: tarde(11), agendadoPara: ago(12 * DAY) }],
    ['dp8', 'Black Friday do atacado', 'u2', 'concluido', 210, 210, 28, { concluidoEm: tarde(25), agendadoPara: ago(28 * DAY), midiaTipo: 'image' }],
    ['dp9', 'Frete grátis no interior', 'u3', 'cancelado', 100, 22, 36, { concluidoEm: tarde(35), agendadoPara: ago(36 * DAY) }],
  ].forEach(([id, nome, userId, status, total, feitos, dias, extra]) => {
    const d = { id, userId, criadoPorId: 'u1', nome, status, motivoPausa: null, publico: { ...PUBLICO, tagIds: ['t2'], listaIds: ['lote-3'] }, mensagens: id === 'dp7' ? VARIACOES.slice(0, 1) : VARIACOES, ritmo: { ...RITMOS.moderado, ...JANELA }, midiaTipo: null, agendadoPara: null, proximoEnvioEm: null, enviadosNoBloco: 0, falhasSeguidas: 0, iniciadoEm: null, retomadoEm: null, concluidoEm: null, createdAt: ago(dias * DAY), updatedAt: ago(HOUR), ...extra }
    if (OFFLINE_WA && status === 'rodando') Object.assign(d, { status: 'pausado', motivoPausa: wa, proximoEnvioEm: null })
    disparos.push(d)
    if (d.midiaTipo) midias[id] = { mime: 'image/svg+xml', dados: productSvg('Coleção nova', 2) }
    const reais = contacts.filter((c) => c.userId === userId && !c.archived && c.phone).map(doCrm)
    montarDestinos(d, [...reais, ...Array.from({ length: total }, (_, k) => daPlanilha(k + disparos.length * 40))].slice(0, total), feitos, d.concluidoEm ? ts(d.concluidoEm) : Date.now() - 2 * MIN)
  })
}

const contar = (rows) => {
  const c = (f) => rows.filter(f).length; const env = (r) => r.status === 'enviado'
  return { total: rows.length, pendentes: c((r) => r.status === 'pendente'), enviados: c((r) => env(r) && r.entrega !== 'failed'), entregues: c((r) => env(r) && (['delivered', 'read'].includes(r.entrega) || r.respondidoEm)), lidas: c((r) => env(r) && r.entrega === 'read'), falhas: c((r) => r.status === 'falhou' || r.entrega === 'failed'), pulados: c((r) => r.status === 'pulado'), respostas: c((r) => r.respondidoEm), saidas: c((r) => r.saiuEm), vendas: rows.reduce((s, r) => s + r.vendas, 0), receita: Math.round(rows.reduce((s, r) => s + r.receita, 0) * 100) / 100, orcamentos: c((r) => r.orcou) }
}
const usados = (id) => ({ u2: 9, u4: 4 }[id] || (id === 'u1' ? 2 : 0))
/** Anda sozinho a cada leitura: envia o próximo quando chega a hora e passa a vez na fila do número. */
const andar = () => {
  const agora = Date.now()
  for (const d of [...disparos].sort((a, b) => ts(a.agendadoPara) - ts(b.agendadoPara))) {
    if (d.status === 'agendado' && ts(d.agendadoPara) <= agora && !disparos.some((x) => x.userId === d.userId && x.status === 'rodando')) Object.assign(d, { status: 'rodando', iniciadoEm: d.iniciadoEm || iso(agora), proximoEnvioEm: iso(agora + 5000) })
    if (d.status !== 'rodando') continue
    if (!conectado(d.userId)) { Object.assign(d, { status: 'pausado', proximoEnvioEm: null, motivoPausa: 'WhatsApp desconectado. Reconecte e retome.' }); continue }
    if (ts(d.proximoEnvioEm) > agora) continue
    const r = destinos[d.id].find((x) => x.status === 'pendente')
    if (r) Object.assign(r, { status: 'enviado', enviadoEm: iso(agora), entrega: 'sent', corpo: montar(d.mensagens[r.variante], r.nome || '', r.ordem) })
    if (destinos[d.id].some((x) => x.status === 'pendente')) d.proximoEnvioEm = iso(agora + d.ritmo.intervaloMin * 1000)
    else Object.assign(d, { status: 'concluido', proximoEnvioEm: null, concluidoEm: iso(agora) })
  }
}
const ver = (d) => {
  const n = contar(destinos[d.id]); const ativo = ['agendado', 'rodando'].includes(d.status)
  return { ...d, remetente: users.find((u) => u.id === d.userId)?.name || null, numeros: n, naFila: d.status === 'agendado' && ts(d.agendadoPara) <= Date.now(), previsao: ativo ? iso(termino(d.ritmo, n.pendentes, ts(d.proximoEnvioEm || d.agendadoPara), usados(d.userId))) : null }
}

const alcance = (userId, pedido) => {
  const p = { ...PUBLICO, ...pedido }; const soFiltro = !p.tagIds.length && !p.etapaIds.length && !p.listaIds.length
  if (soFiltro && p.compra === 'todos' && p.orcamento === 'todos') throw bad('Escolha pelo menos uma tag, lista, etapa ou um filtro de compra.')
  const passa = (c) => {
    const compra = c.purchase ? ts(c.purchase.confirmedAt) : 0; const recente = Date.now() - compra <= p.diasCompra * DAY
    if (p.compra === 'nunca' && compra) return false
    if (p.compra === 'recente' && !recente) return false
    if (p.compra === 'sumiu' && (!compra || recente)) return false
    return p.orcamento !== 'aberto' || Boolean(c.quote && ts(c.quote.savedAt) > compra)
  }
  const achados = contacts.filter((c) => c.userId === userId && passa(c) && (soFiltro || p.tagIds[p.tagsModo === 'todas' ? 'every' : 'some']((t) => c.tagIds.includes(t)) && p.tagIds.length || p.etapaIds.includes(convOf(c)?.kanbanStageId)))
  const recentes = new Set(p.diasSemDisparo ? Object.values(destinos).flat().filter((r) => r.enviadoEm && Date.now() - ts(r.enviadoEm) < p.diasSemDisparo * DAY).map((r) => r.telefone) : [])
  const saiu = new Set(descadastros.map((x) => x.telefone).filter(Boolean)); const fora = {}; const dentro = []
  const pessoa = (row, motivo) => { if (motivo) fora[motivo] = (fora[motivo] || 0) + 1; else dentro.push(row) }
  for (const c of achados) {
    const ultima = messages[convOf(c)?.id]?.at(-1)?.timestamp
    pessoa(doCrm(c), !c.phone ? 'invalido' : saiu.has(c.phone) ? 'saiu' : c.archived ? 'arquivado' : c.tagIds.some((t) => p.excluirTagIds.includes(t)) ? 'tag' : recentes.has(c.phone) ? 'recente' : p.horasSemConversa && ultima && Date.now() - ts(ultima) < p.horasSemConversa * HOUR ? 'conversa' : null)
  }
  let base = 2000
  for (const l of LISTAS) { if (p.listaIds.includes(l.id) && ['todos', 'nunca'].includes(p.compra) && p.orcamento === 'todos') for (let k = 0; k < l.total; k++) { const x = daPlanilha(base + k); pessoa(x, k % 40 === 7 ? 'invalido' : recentes.has(x.telefone) ? 'recente' : null) } base += l.total }
  return { dentro, resumo: { encontrados: dentro.length + Object.values(fora).reduce((a, b) => a + b, 0), total: dentro.length, semConversa: dentro.filter((x) => !x.conversationId).length, excluidos: Object.entries(fora).map(([id, total]) => ({ id, motivo: MOTIVOS[id], total })) } }
}
const textos = (lista, comMidia) => {
  const ms = (lista || []).map((m) => String(m).trim())
  if (!ms.length || ms.some((m) => !m)) throw bad('Escreva o texto de todas as variações.')
  for (const m of ms) { const sobra = m.replace(SORTEIO, '').replace(/\{(nome|primeiro_nome)\}/gi, '').match(/\{[^{}]*\}?|\}/); if (sobra) throw bad(`Não entendi "${sobra[0].slice(0, 40)}". Use {nome}, {primeiro_nome} ou {oi|olá}.`) }
  if (comMidia && ms.some((m) => m.length > 1024)) throw bad('Com foto ou vídeo, cada variação pode ter até 1.024 caracteres.')
  return ms
}
const ritmoDe = (b) => {
  const r = { ...JANELA, ...b }
  if (!(r.intervaloMin >= 20)) throw bad('O intervalo mínimo é de 20 segundos.')
  if (r.intervaloMax < r.intervaloMin) throw bad('O intervalo máximo precisa ser maior que o mínimo.')
  if (r.pausaMax < r.pausaMin) throw bad('A pausa máxima precisa ser maior que a mínima.')
  if (r.horaFim <= r.horaInicio) throw bad('O horário final precisa ser depois do inicial.')
  if (!r.dias.length) throw bad('Escolha pelo menos um dia da semana.')
  return r
}

export default function register(router) {
  /** Só a empresa liberada usa Disparos; a conta de vendedor do mock fica sem, para testar os dois lados. */
  const rota = (method, path, handler) => router[method](`/crm/disparos${path}`, (req) => {
    if (req.user.id !== 'u1') throw new HttpError(403, 'FORBIDDEN', 'Disparos ainda não está disponível para a sua empresa.')
    andar()
    return handler(req)
  })
  const conta = (id, user) => { const u = users.find((x) => x.id === (id || user.id)); if (!u) throw new HttpError(403, 'FORBIDDEN', 'Sem permissão para usar este número.'); return u.id }
  const buscar = (id) => disparos.find((d) => d.id === id) || (() => { throw notFound('Disparo') })()

  rota('get', '', () => {
    const lista = [...disparos].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map(ver)
    const resumo = { enviados: 0, entregues: 0, respostas: 0, saidas: 0, vendas: 0, receita: 0, orcamentos: 0 }
    for (const d of lista) if (Date.now() - ts(d.createdAt) < 30 * DAY) for (const k of Object.keys(resumo)) resumo[k] += d.numeros[k]
    return { disparos: lista, resumo }
  })
  rota('get', '/opcoes', ({ query, user }) => {
    const userId = conta(query.userId, user); const meus = contacts.filter((c) => c.userId === userId)
    return {
      userId, contas: users.map((u) => ({ id: u.id, nome: u.name, conectado: conectado(u.id), telefone: u.phone })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
      tags: tags.map((t) => ({ id: t.id, nome: t.name, cor: t.color, total: meus.filter((c) => c.tagIds.includes(t.id)).length })), listas: LISTAS,
      etapas: stages.map((e) => ({ id: e.id, nome: e.name, cor: e.color, quadro: quadros.find((q) => q.id === e.quadroId)?.nome || null, total: conversations.filter((v) => v.userId === userId && v.kanbanStageId === e.id).length })),
      ritmos: RITMOS, limites: { destinos: 5000, porDia: 300, legenda: 1024, foto: 5 * 1048576, video: 16 * 1048576 }, aquecimento: AQUECIMENTO, diasUsados: usados(userId),
    }
  })
  rota('post', '/previa', ({ body, user }) => {
    const userId = conta(body.userId, user); const { dentro, resumo } = alcance(userId, body.publico)
    if (!body.mensagens) return resumo
    const mensagens = textos(body.mensagens, body.comMidia); const ritmo = ritmoDe(body.ritmo); const inicio = Math.max(Date.now(), body.agendadoPara ? ts(body.agendadoPara) : 0)
    return { ...resumo, risco: risco({ ...resumo, mensagens, ritmo, usados: usados(userId) }), comeca: iso(janela(ritmo, inicio)), termina: iso(termino(ritmo, dentro.length, inicio, usados(userId))), amostras: dentro.slice(0, Math.max(3, mensagens.length)).map((p, i) => ({ nome: p.nome || p.telefone, texto: montar(mensagens[i % mensagens.length], p.nome || '', i) })) }
  })
  rota('post', '/variacoes', ({ body }) => { const [texto] = textos([body.texto]); return { variacoes: ['Passando para te contar: ', 'Novidade para a sua loja! ', 'Lembrei de você: ', 'Olha só, {primeiro_nome}: ', 'Aviso rápido: '].slice(0, Math.min(5, Number(body.quantas) || 3)).map((abre) => abre + texto) } })
  rota('post', '', ({ body, user }) => {
    const userId = conta(body.userId, user); const nome = String(body.nome || '').trim()
    if (!nome) throw bad('Dê um nome ao disparo.')
    const midia = body.midia ? { tipo: body.midia.tipo, mime: body.midia.mime, dados: Buffer.from(body.midia.base64, 'base64') } : body.midiaDe && midias[body.midiaDe] ? { tipo: buscar(body.midiaDe).midiaTipo, ...midias[body.midiaDe] } : null
    const mensagens = textos(body.mensagens, midia); const ritmo = ritmoDe(body.ritmo); const { dentro } = alcance(userId, body.publico)
    if (!dentro.length) throw bad('Ninguém entrou neste público. Ajuste a seleção ou os filtros.')
    const agora = iso(Date.now())
    const d = { id: newId('dp'), userId, criadoPorId: user.id, nome, status: 'agendado', motivoPausa: null, publico: { ...PUBLICO, ...body.publico }, mensagens, ritmo, midiaTipo: midia?.tipo || null, agendadoPara: body.agendadoPara || agora, proximoEnvioEm: null, enviadosNoBloco: 0, falhasSeguidas: 0, iniciadoEm: null, retomadoEm: null, concluidoEm: null, createdAt: agora, updatedAt: agora }
    disparos.push(d); montarDestinos(d, dentro, 0)
    if (midia) midias[d.id] = midia
    return created({ disparo: ver(d) })
  })

  rota('get', '/descadastros', () => ({ descadastros: [...descadastros].sort((a, b) => (a.em < b.em ? 1 : -1)) }))
  rota('post', '/descadastros', ({ body }) => {
    const n = String(body.telefone || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '')
    if (!/^\d{10,11}$/.test(n)) throw bad('Informe o telefone com DDD.')
    if (!descadastros.some((x) => x.telefone === `55${n}`)) descadastros.push({ id: newId('ds'), nome: null, telefone: `55${n}`, origem: 'manual', em: iso(Date.now()) })
    return created({ ok: true })
  })
  rota('delete', '/descadastros/:id', ({ params }) => { const i = descadastros.findIndex((x) => x.id === params.id); if (i < 0) throw notFound('Registro'); descadastros.splice(i, 1); return { ok: true } })

  rota('get', '/:id', ({ params }) => { const d = buscar(params.id); return { disparo: ver(d), variantes: d.mensagens.map((_, variante) => ({ variante, ...contar(destinos[d.id].filter((r) => r.variante === variante)) })).filter((v) => v.total), diasAtribuicao: 7 } })
  rota('get', '/:id/midia', ({ params }) => { const m = midias[buscar(params.id).id]; if (!m) throw notFound('Disparo'); return raw(m.mime, m.dados) })
  const FILTROS = { compraram: (r) => r.vendas, orcaram: (r) => r.orcou, pendentes: (r) => r.status === 'pendente', enviados: (r) => r.status === 'enviado', responderam: (r) => r.respondidoEm, sem_resposta: (r) => r.status === 'enviado' && !r.respondidoEm, sairam: (r) => r.saiuEm, falhas: (r) => r.status === 'falhou', pulados: (r) => r.status === 'pulado' }
  rota('get', '/:id/destinos', ({ params, query }) => {
    const rows = destinos[buscar(params.id).id].filter(FILTROS[query.filtro] || (() => true)).sort((a, b) => (b.enviadoEm || '').localeCompare(a.enviadoEm || '') || a.ordem - b.ordem); const page = Math.max(1, Number(query.page) || 1)
    return { destinos: rows.slice((page - 1) * 50, page * 50), total: rows.length, page, pages: Math.max(1, Math.ceil(rows.length / 50)) }
  })
  const ACOES = {
    pausar: [['rodando', 'agendado'], () => ({ status: 'pausado', proximoEnvioEm: null, motivoPausa: 'Pausado por você.' })],
    retomar: [['pausado'], (d) => ({ status: 'agendado', motivoPausa: null, retomadoEm: iso(Date.now()), agendadoPara: iso(Math.max(Date.now(), ts(d.agendadoPara))) })],
    cancelar: [['rodando', 'agendado', 'pausado'], () => ({ status: 'cancelado', proximoEnvioEm: null, concluidoEm: iso(Date.now()) })],
  }
  for (const [acao, [de, novo]] of Object.entries(ACOES)) rota('post', `/:id/${acao}`, ({ params }) => { const d = buscar(params.id); if (!de.includes(d.status)) throw new HttpError(409, 'ESTADO', 'O disparo mudou de situação. Atualize a página.'); Object.assign(d, novo(d)); return { disparo: ver(d) } })
}

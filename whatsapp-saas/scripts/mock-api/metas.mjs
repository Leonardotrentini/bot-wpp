// Metas do mês, ranking e avisos. A conta é a do backend (metasCalculo.js, sem dependências); o faturamento sai das vendas do mock.
import { createRequire } from 'node:module'
import * as S from './seed.mjs'
import { EMPTY, spDay, bad, HttpError } from './util.mjs'
import { allSales } from './crm.mjs'
import { fixed } from './admin.mjs'

const calc = createRequire(import.meta.url)('../../backend/src/lib/metasCalculo.js')
const FIELDS = ['leads', 'qualificados', 'orcamentos', 'vendas', 'vendasNovas', 'vendasRecorrentes', 'faturamento', 'faturamentoNovo', 'faturamentoRecorrente']
const today = () => spDay(Date.now())
const monthBefore = (mes) => { const [y, m] = mes.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7) }

const premissas = { faturamento: 9_000_000, ticketNovo: 290_000, ticketRecorrente: 310_000, pctRecorrente: 40, cpaNovo: 18_000, taxaQualificacao: 35, taxaOrcamento: 60, taxaFechamento: 20, investimentoDisponivel: 300_000, investimentoManual: null }
const equipe = [['u1', 1_500_000, false], ['u2', 3_500_000, true], ['u3', 2_200_000, true], ['u4', 1_800_000, true]].map(([userId, faturamento, participa]) => ({ userId, faturamento, participa }))
const atual = today().slice(0, 7)
const metas = EMPTY ? {} : { [atual]: { ...premissas, vendedores: equipe }, [monthBefore(atual)]: { ...premissas, faturamento: 6_500_000, investimentoManual: 280_000, vendedores: equipe.map((v) => ({ ...v, faturamento: Math.round(v.faturamento * 0.72) })) } }
const config = { ativo: !EMPTY, corrida: true, avisarDono: true, frasesIncentivo: EMPTY ? [] : ['Tá voando, {nome}! {vendas} vendas hoje'], frasesCorrida: [] }
const prefs = {}
const prefsOf = (id) => (prefs[id] ||= { venda: true, incentivo: true, corrida: true, checklist: true })
const members = () => S.users.map((u) => ({ userId: u.id, nome: u.name, dono: u.orgRole === 'OWNER' }))

/** Linhas { userId, dia, ...números }: vendas de verdade do mock; contatos novos, qualificados e orçamentos inventados e fixos por dia. */
const linhas = (from, to) => {
  if (EMPTY) return []
  const rows = allSales().map((s) => { const v = Math.round(s.amount * 100); const novo = s.customerType === 'new'; const antigo = s.customerType === 'returning'; return { userId: s.userId, dia: spDay(s.confirmedAt), vendas: 1, vendasNovas: +novo, vendasRecorrentes: +antigo, faturamento: v, faturamentoNovo: novo ? v : 0, faturamentoRecorrente: antigo ? v : 0 } }).filter((l) => l.dia >= from && l.dia <= to)
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`) && spDay(t) <= today(); t += 86_400_000) {
    const dia = spDay(t)
    S.users.forEach((u) => { const leads = Math.round(({ u1: 2, u2: 5, u3: 3 }[u.id] || 2) * (0.4 + fixed(`${u.id}${dia}`) * 1.2)); const qualificados = Math.round(leads * (0.2 + fixed(`q${u.id}${dia}`) * 0.35)); rows.push({ userId: u.id, dia, leads, qualificados, orcamentos: Math.min(qualificados, Math.round(fixed(`o${u.id}${dia}`) * 1.3)) }) })
  }
  return rows
}
const somar = (rows) => Object.fromEntries(FIELDS.map((c) => [c, rows.reduce((s, l) => s + (l[c] || 0), 0)]))
const porSemana = (rows, mes) => calc.semanasDoMes(mes).map((s) => somar(rows.filter((l) => l.dia >= s.inicio && l.dia <= s.fim)))
const gastoDoDia = (dia) => 9_000 + Math.round(fixed(`g${dia}`) * 5_000)
const dias = (mes) => Array.from({ length: calc.diasDecorridos(mes, today()) }, (_, i) => `${mes}-${String(i + 1).padStart(2, '0')}`)

function painel(user, mes) {
  const dono = user.orgRole === 'OWNER'; const hoje = today(); const membros = members(); const meta = metas[mes]
  const base = { mes, hoje, dono, config: dono ? config : { ativo: config.ativo, corrida: config.corrida }, prefs: prefsOf(user.id), membros: dono ? membros : undefined }
  if (!meta) return { ...base, meta: null }
  const ultimo = `${mes}-${calc.diasNoMes(mes)}`; const rows = linhas(`${mes}-01`, ultimo)
  const { vendedores: alvosSalvos, ...entrada } = meta; const plano = calc.calcularPlano(meta); const diasMes = calc.diasNoMes(mes); const decorridos = calc.diasDecorridos(mes, hoje)
  const vendedores = membros.filter((m) => alvosSalvos.some((v) => v.userId === m.userId)).map((m) => {
    const v = alvosSalvos.find((x) => x.userId === m.userId); const minhas = rows.filter((l) => l.userId === m.userId); const alvos = calc.alvosDoVendedor(plano, v.faturamento)
    return { ...m, participa: v.participa, alvos, realizado: somar(minhas), semanas: calc.quebrarEmSemanas({ mes, hoje, alvos, realizadoPorSemana: porSemana(minhas, mes) }) }
  })
  const ranking = calc.montarRanking(vendedores.map((v) => ({ userId: v.userId, nome: v.nome, participa: v.participa, meta: v.alvos.faturamento, realizado: v.realizado.faturamento, vendas: v.realizado.vendas }))).map((l) => ({ posicao: l.posicao, nome: l.nome, pct: l.pct, vendas: l.vendas, voce: l.userId === user.id }))
  const comum = { ...base, diasMes, decorridos, ranking, eu: vendedores.find((v) => v.userId === user.id) || null }
  if (!dono) return { ...comum, meta: { mes } }

  const realizado = somar(rows); const semanal = porSemana(rows, mes); const manual = meta.investimentoManual != null
  const investimento = manual ? meta.investimentoManual : dias(mes).reduce((s, d) => s + gastoDoDia(d), 0)
  const alvos = Object.fromEntries(['faturamento', 'leads', 'qualificados', 'orcamentos', 'vendasNovas', 'vendas', 'investimento'].map((k) => [k, plano[k]]))
  if (manual) delete alvos.investimento
  else calc.semanasDoMes(mes).forEach((s, i) => { semanal[i].investimento = dias(mes).filter((d) => d >= s.inicio && d <= s.fim).reduce((a, d) => a + gastoDoDia(d), 0) })
  const custo = (qtd) => (qtd > 0 ? Math.round(investimento / qtd) : null)
  return {
    ...comum, meta: { mes, ...entrada }, plano, vendedores, semanas: calc.quebrarEmSemanas({ mes, hoje, alvos, realizadoPorSemana: semanal }),
    realizado: { ...realizado, investimento, investimentoOrigem: manual ? 'manual' : 'meta_ads', investimentoErro: null, custoLead: custo(realizado.leads), custoQualificado: custo(realizado.qualificados), cpaNovo: custo(realizado.vendasNovas), conversaoNovos: calc.pct(realizado.vendasNovas, realizado.leads), conversaoTotal: calc.pct(realizado.vendas, realizado.leads), vendasSemTipo: realizado.vendas - realizado.vendasNovas - realizado.vendasRecorrentes },
  }
}

const NOMES = { faturamento: 'meta de faturamento', ticketNovo: 'ticket médio de cliente novo', cpaNovo: 'CPA de novos', taxaQualificacao: '% de leads que qualificam', taxaFechamento: '% de qualificados que compram' }
const conferir = (b) => {
  for (const [k, nome] of Object.entries(NOMES)) if (!(Number(b[k]) > 0) || (k.startsWith('taxa') && b[k] > 100)) throw bad(`Confira o campo: ${nome}.`)
  return Object.fromEntries(Object.keys(premissas).map((k) => [k, b[k] ?? (k === 'pctRecorrente' ? 0 : null)]))
}

export default function register(r) {
  const dono = (handler) => (req) => { if (req.user.orgRole !== 'OWNER') throw new HttpError(403, 'FORBIDDEN', 'Disponível só para o dono da empresa.'); return handler(req) }
  const mesDe = (p) => { if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(p.mes)) throw bad('Mês inválido.'); return p.mes }
  r.get('/metas/sugestao', dono(() => {
    const t = somar(linhas(spDay(Date.now() - 90 * 86_400_000), today())); const media = (v, q) => (q && v ? Math.round(v / q) : null); const taxa = (a, b) => { const p = calc.pct(a, b); return p ? Math.min(100, Math.round(p * 10) / 10) : null }; const comTipo = t.faturamentoNovo + t.faturamentoRecorrente
    return { dias: 90, vendas: t.vendas, leads: t.leads, ticketNovo: media(t.faturamentoNovo, t.vendasNovas), ticketRecorrente: media(t.faturamentoRecorrente, t.vendasRecorrentes), pctRecorrente: comTipo ? Math.round((t.faturamentoRecorrente / comTipo) * 1000) / 10 : null, cpaNovo: EMPTY ? null : 17_400, taxaQualificacao: taxa(t.qualificados, t.leads), taxaOrcamento: taxa(t.orcamentos, t.qualificados), taxaFechamento: taxa(t.vendasNovas, t.qualificados) }
  }))
  r.post('/metas/simular', dono(({ body }) => ({ plano: calc.calcularPlano(conferir(body)) })))
  r.put('/metas/config', dono(({ body }) => { for (const k of Object.keys(config)) if (body[k] !== undefined) config[k] = body[k]; return { config } }))
  r.put('/metas/preferencias', ({ body, user }) => { const p = prefsOf(user.id); for (const k of Object.keys(p)) if (body[k] !== undefined) p[k] = Boolean(body[k]); return { prefs: p } })
  r.post('/metas/teste', ({ body }) => { if (!['venda', 'incentivo', 'corrida'].includes(body.tipo)) throw bad('Confira os dados informados.'); return { ok: true } })
  r.get('/metas/:mes', ({ params, user }) => painel(user, mesDe(params)))
  r.put('/metas/:mes', dono(({ params, body, user }) => {
    const mes = mesDe(params); const campos = conferir(body); const vendedores = (body.vendedores || []).map((v) => ({ userId: v.userId, faturamento: v.faturamento, participa: v.participa !== false }))
    if (new Set(vendedores.map((v) => v.userId)).size !== vendedores.length || vendedores.some((v) => !S.users.some((u) => u.id === v.userId))) throw bad('Vendedor fora da empresa.')
    metas[mes] = { ...campos, vendedores }
    return painel(user, mes)
  }))
}

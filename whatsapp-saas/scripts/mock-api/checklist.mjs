// Checklist diário inventado. As regras e a conta dos pontos são as do backend (checklistRegras.js, sem banco).
import { createRequire } from 'node:module'
import * as S from './seed.mjs'
import { EMPTY, spDay, bad, HttpError } from './util.mjs'
import { fixed } from './admin.mjs'

const R = createRequire(import.meta.url)('../../backend/src/lib/checklistRegras.js')
let pontos = R.lerPontos()
const NOMES = ['Helena Duarte', 'Boutique Aurora', 'Marcos Vinícius', 'Loja Bem Vestir', 'Patrícia Lemos', 'Ateliê da Rua', 'Sandro Reis', 'Casa Flor de Lis']
const TAREFAS = [
  ['prometido', 'Pediu uma pessoa, há 2 h', 'Consigo falar com alguém da loja?'], ['sem_resposta', 'Esperando há 9 h', 'Vocês têm no tamanho 44?'], ['ligacao', 'Hoje às 15:00: apresentar a coleção', null],
  ['lembrete', 'Hoje às 10:30: confirmar o frete', null], ['orcamento_vencendo', 'Orçamento de R$ 2.480,00 vence em 24/12', null], ['orcamento_parado', 'Orçamento de R$ 1.150,00, sem conversa há 3 dias', null],
  ['pos_venda', 'Comprou há 9 dias', null], ['retomar', 'Sem conversa há 5 dias', null],
]
// Como a IA escreve nas empresas de atacado (null = a tarefa veio só da regra).
const IA = [null, ['Passar o preço da polo tamanho 44', 'escolhendo', 'Perguntou o tamanho e ninguém respondeu'], null, null, ['Fechar o pagamento de R$ 2.480,00 antes de vencer', 'pagamento', 'Aprovou o orçamento e perguntou se parcela em 3 vezes'], ['Cobrar a resposta do orçamento de 40 camisetas', 'orcamento', 'Recebeu o valor com frete e disse que ia analisar com a sócia'], ['Perguntar como foram as vendas da primeira grade', 'pos_venda', 'Recebeu o pedido na semana passada'], ['Pedir a quantidade e o CEP para calcular o frete', 'falta_dado', 'Gostou do moletom, mas não disse quantas peças quer']]
const listas = {}
const listaDe = (id) => (listas[id] ||= TAREFAS.map(([regra, detalhe, ultima], i) => {
  const r = R.REGRAS[regra]; const item = { id: `${id}-${i}`, regra, titulo: r.titulo, prioridade: r.prioridade, detalhe, pontos: pontos[regra], status: 'aberto', origem: null, pontosGanhos: 0, conversationId: 'mock-c1', nome: NOMES[i], ultima }
  if (IA[i]) Object.assign(item, { titulo: IA[i][0], situacao: R.SITUACOES[IA[i][1]], detalhe: `${detalhe} · ${IA[i][2]}` })
  item.pontosSeManual = R.pontosDaTarefa(item, 'manual')
  if (i === 1) Object.assign(item, { status: 'feito', origem: 'auto', pontosGanhos: item.pontos })
  if (i === 3) Object.assign(item, { status: 'feito', origem: 'manual', pontosGanhos: item.pontosSeManual })
  if (i === 7) Object.assign(item, { status: 'dispensado', origem: 'manual' })
  return item
}))
const ver = (id) => {
  const itens = EMPTY ? [] : listaDe(id); const fechada = R.listaFechada(itens); const bonus = fechada ? pontos.lista_fechada : 0
  return { hoje: spDay(Date.now()), sequencia: EMPTY ? 0 : 3 + fechada, lista: { geradoEm: new Date().toISOString(), sobraram: EMPTY ? 0 : 4, analisadas: EMPTY ? 0 : 62, bonus, fechada, pontos: bonus + itens.reduce((a, i) => a + i.pontosGanhos, 0), itens } }
}
const tabela = () => { const linha = ([chave, r]) => ({ chave, titulo: r.titulo, ajuda: r.ajuda || null, prioridade: r.prioridade || null, pontos: pontos[chave], padrao: r.pontos }); return { tarefas: Object.entries(R.REGRAS).map(linha), resultados: Object.entries(R.RESULTADOS).map(linha) } }

export default function register(r) {
  const dono = (handler) => (req) => { if (req.user.orgRole !== 'OWNER') throw new HttpError(403, 'FORBIDDEN', 'Disponível só para o dono da empresa.'); return handler(req) }
  r.get('/checklist', ({ query, user }) => {
    const id = query.usuario || user.id
    if (id !== user.id && user.orgRole !== 'OWNER') throw new HttpError(404, 'NOT_FOUND', 'Vendedor não encontrado.')
    return ver(id)
  })
  r.post('/checklist/itens/:id/:acao', ({ params, user }) => {
    const item = listaDe(user.id).find((i) => i.id === params.id)
    if (!item) throw new HttpError(404, 'NOT_FOUND', 'Esta tarefa não está na sua lista de hoje.')
    if (params.acao === 'reabrir') Object.assign(item, { status: 'aberto', origem: null, pontosGanhos: 0 })
    else Object.assign(item, { status: params.acao === 'feito' ? 'feito' : 'dispensado', origem: 'manual', pontosGanhos: params.acao === 'feito' ? item.pontosSeManual : 0 })
    return ver(user.id)
  })
  r.get('/checklist/equipe', dono(() => ({
    equipe: S.users.map((u) => { const { lista, sequencia } = ver(u.id); const conta = (f) => lista.itens.filter(f).length; return { userId: u.id, nome: u.name, dono: u.orgRole === 'OWNER', temLista: true, total: lista.itens.length, feitas: conta((i) => i.status === 'feito'), manuais: conta((i) => i.status === 'feito' && i.origem === 'manual'), dispensadas: conta((i) => i.status === 'dispensado'), urgentesAbertas: conta((i) => i.status === 'aberto' && i.prioridade === 1), pontos: lista.pontos, sequencia } }),
  })))
  r.get('/checklist/ranking', ({ query, user }) => {
    const linhas = EMPTY ? [] : S.users.filter((u) => u.orgRole !== 'OWNER').map((u) => { const tarefas = Math.round(fixed(`t${u.id}${query.mes}`) * 900); const listas = Math.round(fixed(`l${u.id}`) * 12) * 30; const resultados = Math.round(fixed(`r${u.id}`) * 60) * 10; return { nome: u.name, dono: false, voce: u.id === user.id, tarefasFeitas: Math.round(tarefas / 12), tarefas, listas, resultados, pontos: tarefas + listas + resultados } }).sort((a, b) => b.pontos - a.pontos)
    return { mes: query.mes, ranking: linhas.map((l, i) => ({ ...l, posicao: i + 1 })) }
  })
  r.get('/checklist/pontos', () => tabela())
  r.put('/checklist/pontos', dono(({ body }) => { if (Object.values(body).some((v) => !Number.isInteger(v) || v < 0 || v > 1000)) throw bad('Use pontos inteiros de 0 a 1.000.'); pontos = { ...pontos, ...body }; return tabela() }))
}

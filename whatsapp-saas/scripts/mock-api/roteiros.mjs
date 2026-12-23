// Gerador de Roteiro de mentira. Usa o estudo e a biblioteca de verdade; só a IA é simulada.
import { createRequire } from 'node:module'
import { EMPTY, HttpError, ago, HOUR, newId } from './util.mjs'

const require = createRequire(import.meta.url)
const { NICHOS } = require('../../backend/src/lib/roteiros/nichos.js')
const { TIPOS, ESTILOS } = require('../../backend/src/lib/roteiros/tipos.js')
const { ETAPAS } = require('../../backend/src/lib/roteiros/mensagens.js')
const { BIBLIOTECA } = require('../../backend/src/lib/roteiros/biblioteca.js')

const feito = (tipo, nicho) => ({ ...(BIBLIOTECA.find((r) => r.tipo === tipo.id && r.nicho === nicho) || BIBLIOTECA.find((r) => r.tipo === tipo.id)), situacao: 'pronto', nota: 7.2, aprovado: true, rodadas: [6.4, 7.2] })
const texto = (tipo) => ({ tipo: tipo.id, nome: tipo.nome, situacao: 'pronto', titulo: 'Primeira grade sem apertar o caixa', mensagens: ['Dá para montar a primeira grade com [pedido mínimo], misturando modelo e tamanho.', 'Quer que eu te mande as cores que tenho hoje?'], dica: 'Mande junto uma foto da arara.', lacunas: ['[pedido mínimo]'], nota: 7.1, aprovado: true, rodadas: [7.1], conferir: ['Dá para misturar modelo e tamanho no mesmo pedido.'] })
const geracoes = EMPTY || !BIBLIOTECA.length ? [] : [{ id: 'rt1', status: 'pronto', pedido: { destino: 'anuncio', nichos: ['fitness'], venda: 'atacado' }, roteiros: TIPOS.map((t) => feito(t, 'fitness')), erro: null, createdAt: ago(3 * HOUR) }, { id: 'rt2', status: 'pronto', pedido: { formato: 'mensagem', destino: 'conversa', etapa: 'orcamento', nichos: ['fitness'], venda: 'atacado' }, roteiros: TIPOS.map(texto), erro: null, createdAt: ago(5 * HOUR) }]
// Um item abaixo da nota, para a tela de aviso também aparecer.
if (geracoes[0]) geracoes[0].roteiros[4] = { ...geracoes[0].roteiros[4], nota: 6.2, aprovado: false, rodadas: [5.9, 6.2], pendencias: ['A prova só aparece na fala.'] }

/** Cada consulta mostra o quanto já teria andado. */
const agora = ({ inicio, ...g }) => {
  if (g.status !== 'rodando') return g
  const s = (Date.now() - inicio) / 1000
  const tipos = TIPOS.filter((t) => !g.pedido.tipos?.length || g.pedido.tipos.includes(t.id))
  const roteiros = tipos.map((t, i) => (s > 6 + i * 2 ? (g.pedido.formato === 'mensagem' ? texto(t) : feito(t, g.pedido.nichos[0])) : { tipo: t.id, nome: t.nome, situacao: s > 3 ? 'julgando' : 'escrevendo', rodada: 1 }))
  return { ...g, roteiros, status: roteiros.every((r) => r.situacao === 'pronto') ? 'pronto' : 'rodando' }
}

export default function register(r) {
  r.get('/roteiros/opcoes', () => ({ iaPronta: process.env.MOCK_SEM_IA !== '1', nichos: NICHOS.map(({ id, nome, exemplo }) => ({ id, nome, exemplo })), tipos: TIPOS.map(({ id, nome }) => ({ id, nome })), estilos: ESTILOS.map(({ id, nome }) => ({ id, nome })), etapas: ETAPAS.map(({ id, nome }) => ({ id, nome })) }))
  r.get('/roteiros/biblioteca', ({ query }) => ({ roteiros: BIBLIOTECA.filter((x) => !query.nicho || x.nicho === query.nicho) }))
  r.get('/roteiros', () => ({ geracoes: geracoes.map(agora) }))
  r.get('/roteiros/:id', ({ params }) => {
    const g = geracoes.find((x) => x.id === params.id)
    if (!g) throw new HttpError(404, 'NOT_FOUND', 'Roteiro não encontrado.')
    return { geracao: agora(g) }
  })
  r.post('/roteiros', ({ body }) => {
    if (!body.nichos?.length) throw new HttpError(400, 'VALIDATION_ERROR', 'Escolha o destino e pelo menos um nicho.')
    const g = { id: newId('rt'), status: 'rodando', pedido: body, roteiros: [], erro: null, createdAt: new Date().toISOString(), inicio: Date.now() }
    geracoes.unshift(g)
    return { __status: 202, body: { geracao: agora(g) } }
  })
}

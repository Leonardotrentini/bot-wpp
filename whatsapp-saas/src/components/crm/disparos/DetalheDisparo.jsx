import { useCallback, useEffect, useState, useRef } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, Loader2, MessageSquare } from 'lucide-react'
import { Card } from '../../common/Card.jsx'
import { ErrorState } from '../../common/States.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { getDisparo, getDisparoDestinos } from '../../../services/api.js'
import { brl, erroDe, pct, plural, quando } from '../../../lib/disparo.js'
import { inputClass } from './campos.jsx'
import { VerMidia, useMidiaDoDisparo } from './MidiaDisparo.jsx'

const FILTROS = {
  '': 'Todos',
  responderam: 'Responderam',
  orcaram: 'Pediram orçamento',
  compraram: 'Compraram',
  sem_resposta: 'Enviados sem resposta',
  pendentes: 'Na fila',
  sairam: 'Pediram para sair',
  falhas: 'Falhas',
  pulados: 'Pulados',
}
const ENTREGA = { sent: 'Enviada', delivered: 'Entregue', read: 'Lida', failed: 'Não entregue' }

function situacao(d) {
  if (d.vendas) return [`Comprou ${brl(d.receita)}`, 'text-go']
  if (d.saiuEm) return ['Pediu para sair', 'text-err']
  if (d.orcou) return ['Pediu orçamento', 'text-info']
  if (d.respondidoEm) return ['Respondeu', 'text-go']
  if (d.status === 'enviado') return [ENTREGA[d.entrega] || 'Enviada', d.entrega === 'failed' ? 'text-err' : 'text-ink2']
  if (d.status === 'falhou') return ['Falhou', 'text-err']
  if (d.status === 'pulado') return ['Pulado', 'text-ink3']
  return ['Na fila', 'text-ink3']
}

export function DetalheDisparo({ id, cabecalho }) {
  const toast = useToast()
  const [dados, setDados] = useState(null)
  const [falhou, setFalhou] = useState('')
  const [tentativa, setTentativa] = useState(0)
  const [filtro, setFiltro] = useState({ filtro: '', page: 1 })
  const [lista, setLista] = useState({ destinos: [], total: 0, pages: 1 })

  const carregar = useCallback(async () => {
    const [d, l] = await Promise.all([getDisparo(id), getDisparoDestinos(id, filtro)])
    return { d: d.data, l: l.data }
  }, [id, filtro])

  // Com o disparo já na tela, uma falha ao trocar o filtro vira só aviso.
  const aberto = useRef(false)
  useEffect(() => {
    aberto.current = Boolean(dados)
  }, [dados])

  useEffect(() => {
    let fora = false
    const ir = (silencioso) =>
      carregar()
        .then(({ d, l }) => {
          if (fora) return
          setFalhou('')
          setDados(d)
          setLista(l)
        })
        .catch((err) => {
          if (fora || silencioso) return
          const texto = erroDe(err, 'Não deu para abrir o disparo')
          setFalhou(texto)
          if (aberto.current) toast.error(texto)
        })
    ir(false)
    const t = setInterval(() => ir(true), 10000)
    return () => {
      fora = true
      clearInterval(t)
    }
  }, [carregar, toast, tentativa])

  const midiaUrl = useMidiaDoDisparo(dados?.disparo.midiaTipo ? id : null)

  if (!dados && falhou) return <ErrorState title={falhou} onRetry={() => setTentativa((n) => n + 1)} />
  if (!dados) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-go" />
      </div>
    )
  }
  const { disparo, variantes } = dados
  const n = disparo.numeros
  const funil = [
    ['Enviadas', n.enviados, n.total],
    ['Entregues', n.entregues, n.enviados],
    ['Lidas', n.lidas, n.enviados],
    ['Responderam', n.respostas, n.enviados],
    ['Pediram para sair', n.saidas, n.enviados],
  ]
  const comEnvio = variantes.filter((v) => v.enviados)
  // Só aponta uma melhor quando há envios suficientes para comparar.
  const comparavel = comEnvio.length > 1 && comEnvio.every((v) => v.enviados >= 20)
  const melhor = comparavel ? comEnvio.reduce((a, b) => (b.respostas / b.enviados > a.respostas / a.enviados ? b : a)) : null

  return (
    <div className="space-y-5">
      {cabecalho(disparo)}

      <Card>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            ['Vendas após o envio', brl(n.receita)],
            ['Compras', n.vendas],
            ['Ticket médio', n.vendas ? brl(n.receita / n.vendas) : '–'],
            ['Orçamentos', n.orcamentos],
          ].map(([t, v]) => (
            <div key={t}>
              <dt className="text-xs text-ink2">{t}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums text-ink">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-xs text-ink3">
          Vendas e orçamentos registrados no CRM até {dados.diasAtribuicao} dias depois do envio. Cada um conta só para o último disparo que a pessoa recebeu.
        </p>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <p className="mb-4 text-sm font-medium text-ink2">Resultado</p>
          <ul className="space-y-3">
            {funil.map(([nome, v, base]) => (
              <li key={nome}>
                <div className="mb-1 flex justify-between text-sm">
                  <span className="text-ink2">{nome}</span>
                  <span className="text-ink">
                    {v} <span className="text-xs text-ink3">{pct(v, base)}</span>
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-track">
                  <div className="h-full rounded-full bg-go" style={{ width: base ? `${Math.min(100, (v / base) * 100)}%` : 0 }} />
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs text-ink3">“Lidas” só conta quem deixa a confirmação de leitura ligada. Respostas valem por até 7 dias.</p>
        </Card>
        <Card>
          <p className="mb-4 text-sm font-medium text-ink2">Resultado por variação</p>
          {disparo.midiaTipo ? <VerMidia tipo={disparo.midiaTipo} url={midiaUrl} className="mb-4 max-h-40 max-w-full" /> : null}
          <ul className="max-h-80 space-y-4 overflow-y-auto">
            {disparo.mensagens.map((texto, i) => {
              const v = variantes.find((x) => x.variante === i)
              return (
                <li key={i} className="text-sm">
                  <div className="flex justify-between gap-3">
                    <span className="text-ink2">
                      Variação {i + 1}
                      {melhor?.variante === i ? <span className="ml-2 text-xs text-go">mais respostas</span> : null}
                    </span>
                    <span className="shrink-0 text-ink">
                      {pct(v?.respostas || 0, v?.enviados)} <span className="text-xs text-ink3">{v?.respostas || 0} de {v?.enviados || 0}</span>
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs text-ink3">{texto}</p>
                  {v?.vendas ? <p className="mt-1 text-xs text-go">{plural(v.vendas, 'venda', 'vendas')}, {brl(v.receita)}</p> : null}
                </li>
              )
            })}
          </ul>
          {disparo.mensagens.length > 1 && !comparavel ? <p className="mt-4 text-xs text-ink3">Para comparar com segurança, espere pelo menos 20 envios de cada.</p> : null}
        </Card>
      </div>

      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm font-medium text-ink2">{lista.total} contatos</p>
          <select className={`${inputClass} !w-56`} aria-label="Filtrar contatos" value={filtro.filtro} onChange={(e) => setFiltro({ filtro: e.target.value, page: 1 })}>
            {Object.entries(FILTROS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        <ul className="divide-y divide-line">
          {lista.destinos.map((d) => {
            const [texto, cor] = situacao(d)
            return (
              <li key={d.id} className="flex items-center gap-4 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-ink">{d.nome || d.telefone || 'Contato'}</p>
                  <p className="truncate text-xs text-ink3">{d.motivo || d.corpo || d.telefone}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className={cor}>{texto}</p>
                  <p className="text-xs text-ink3">{quando(d.respondidoEm || d.enviadoEm)}</p>
                </div>
                {d.conversationId ? (
                  <Link className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink2 hover:bg-s2 hover:text-ink" aria-label="Abrir conversa" title="Abrir conversa" to={`/dashboard/chat?c=${encodeURIComponent(d.conversationId)}`}>
                    <MessageSquare className="h-4 w-4" />
                  </Link>
                ) : (
                  <span className="w-8" />
                )}
              </li>
            )
          })}
          {!lista.destinos.length ? <li className="py-8 text-center text-sm text-ink3">Ninguém neste filtro.</li> : null}
        </ul>
        {lista.pages > 1 ? (
          <div className="mt-4 flex items-center justify-end gap-2 text-xs text-ink2">
            <button type="button" className="grid h-11 w-11 place-items-center rounded-lg disabled:opacity-30" aria-label="Página anterior" disabled={filtro.page <= 1} onClick={() => setFiltro((f) => ({ ...f, page: f.page - 1 }))}>
              <ChevronLeft className="h-4 w-4" />
            </button>
            {filtro.page} de {lista.pages}
            <button type="button" className="grid h-11 w-11 place-items-center rounded-lg disabled:opacity-30" aria-label="Próxima página" disabled={filtro.page >= lista.pages} onClick={() => setFiltro((f) => ({ ...f, page: f.page + 1 }))}>
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        ) : null}
      </Card>
    </div>
  )
}

// Atividade (números, etapas e eventos) e Versões (histórico, comparação e voltar).
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { Button, IconButton } from '../../common/Button.jsx'
import { ConfirmModal } from '../../common/Modal.jsx'
import { ListSkeleton, Skeleton } from '../../common/Skeleton.jsx'
import { EmptyState, ErrorState } from '../../common/States.jsx'
import { SectionTitle } from '../../layout/Page.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { agentScenarios } from '../../../services/scenariosApi.js'
import { dayTime } from '../../../lib/relativeTime.js'
import { VersionMetrics } from '../AgentScenarios.jsx'
import { ChangeList } from './Changes.jsx'
import { eventText } from './events.js'
import { Callout, SelectInput, plural, usd } from './ui.jsx'

const PAGE = 20
const n = (v) => Number(v || 0).toLocaleString('pt-BR')
const QUEM = { agente: 'o agente atende', humano: 'uma pessoa atende', encerrado: 'encerrada' }
const dia = (d) => d?.split('-').reverse().slice(0, 2).join('/')

export function Numbers({ items, cols = 'lg:grid-cols-4' }) {
  return (
    <dl className={`grid grid-cols-2 gap-x-4 gap-y-6 ${cols}`}>
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-sm text-ink2">{k}</dt>
          <dd className="v-title v-num mt-0.5 truncate text-2xl leading-8 text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Rows({ items }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map(([k, note, v]) => (
        <li key={k} className="flex min-h-11 items-center gap-3 py-2 text-sm">
          <span className="min-w-0 flex-1 text-ink">
            {k} {note ? <span className="text-xs text-ink3">{note}</span> : null}
          </span>
          <span className="v-num shrink-0 text-ink">{v}</span>
        </li>
      ))}
    </ul>
  )
}

export function AgentV2Activity({ agent }) {
  const [dias, setDias] = useState(14)
  const [data, setData] = useState(null)
  const [events, setEvents] = useState([])
  const [cursor, setCursor] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const toast = useToast()

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [a, e] = await Promise.all([agentsV2.activity(agent.id, dias), agentsV2.events(agent.id, { take: PAGE })])
      setData(a.data)
      setEvents(e.data.items || [])
      setCursor((e.data.items?.length >= PAGE && e.data.nextCursor) || null)
      setError('')
    } catch (err) {
      setError(apiError(err, 'Não deu para carregar a atividade.'))
    } finally {
      setLoading(false)
    }
  }, [agent.id, dias])
  useEffect(() => {
    load()
  }, [load])

  const more = async () => {
    try {
      const { data: d } = await agentsV2.events(agent.id, { take: PAGE, cursor })
      setEvents((l) => [...l, ...(d.items || [])])
      setCursor((d.items?.length >= PAGE && d.nextCursor) || null)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para carregar mais.'))
    }
  }

  if (!data) {
    if (error) return <ErrorState onRetry={load}>{error}</ErrorState>
    return (
      <div className="space-y-8">
        <Skeleton className="h-24 w-full" />
        <ListSkeleton rows={6} avatar={false} />
      </div>
    )
  }
  const t = data.totais
  const mes = data.mes
  const maxCost = Math.max(0.0001, ...data.porDia.map((d) => d.custoUsd))
  const ignorados = Object.entries(data.ignorados || {})
  return (
    <div className="space-y-10">
      <div className="flex items-center gap-1">
        <div className="w-48">
          <SelectInput ariaLabel="Período" value={dias} onChange={(v) => setDias(Number(v) || 14)} options={[7, 14, 30, 60, 90].map((x) => ({ value: x, label: `Últimos ${x} dias` }))} />
        </div>
        <IconButton icon={RefreshCw} label="Atualizar" onClick={load} disabled={loading} />
      </div>
      {error && <Callout tone="error">{error} Os números podem estar antigos.</Callout>}
      {mes?.tetoUsd != null && (
        <Callout tone={mes.pct >= 1 ? 'error' : mes.pct >= 0.8 ? 'warn' : 'info'}>
          A empresa gastou {usd(mes.gastoUsd)} de {usd(mes.tetoUsd)} neste mês ({Math.round((mes.pct || 0) * 100)}%). No limite, {mes.acaoNoTeto === 'so_responder' ? 'os agentes só respondem, sem retomar contato' : 'os agentes param'}.
        </Callout>
      )}
      <Numbers
        items={[
          ['Conversas atendidas', n(t.conversas)],
          ['Respostas enviadas', n(t.respostas)],
          ['Contatos retomados', n(t.followUps)],
          ['Passaram para uma pessoa', n(t.escalacoes)],
          ['Gasto', usd(t.custoUsd)],
          ['Erros', n(t.erros)],
        ]}
      />
      <section>
        <SectionTitle>Gasto por dia</SectionTitle>
        <div className="flex h-28 items-end gap-[3px]" role="img" aria-label={`Gasto por dia, no total ${usd(t.custoUsd)}`}>
          {data.porDia.map((d) => (
            <div
              key={d.dia}
              className="flex h-full flex-1 items-end"
              title={`${dia(d.dia)}: ${usd(d.custoUsd)}, ${plural(d.respostas, 'resposta', 'respostas')}, ${plural(d.followUps, 'retomada', 'retomadas')}`}
            >
              <div className={`w-full rounded-t-[3px] ${d.custoUsd ? 'bg-primary' : 'bg-track'}`} style={{ height: `${Math.max(2, (d.custoUsd / maxCost) * 100)}%` }} />
            </div>
          ))}
        </div>
        <div className="v-num mt-1.5 flex justify-between text-xs text-ink3">
          <span>{dia(data.porDia[0]?.dia)}</span>
          <span>{dia(data.porDia.at(-1)?.dia)}</span>
        </div>
      </section>
      <div className="grid gap-x-8 gap-y-10 lg:grid-cols-2">
        <section>
          <SectionTitle>Conversas por etapa, agora</SectionTitle>
          <Rows
            items={[
              ...data.funil.map((s) => [s.nome, QUEM[s.quemAtua] || '', n(s.conversas)]),
              ['Com uma pessoa', '', n(data.comHumano)],
              ['Em pausa', '', n(data.pausadas)],
              ['IA desligada no contato', '', n(data.iaDesligada)],
            ]}
          />
        </section>
        <section className="space-y-10">
          <div>
            <SectionTitle>Primeira mensagem</SectionTitle>
            {data.ab.length ? <Rows items={data.ab.map((v) => [`Versão ${v.variante}`, `${n(v.conversoes)} de ${n(v.aberturas)} funcionaram`, `${Math.round(v.taxa * 100)}%`])} /> : <p className="text-sm text-ink2">Nenhuma primeira mensagem pronta no período.</p>}
          </div>
          <div>
            <SectionTitle>Uso da IA</SectionTitle>
            <Rows
              items={[
                ...data.porModelo.map((m) => [m.modelo, plural(m.chamadas, 'uso', 'usos'), usd(m.custoUsd)]),
                ['Texto lido', 'em milhares de unidades', n(Math.round(t.tokensEntrada / 1000))],
                ['Texto lido com desconto', 'em milhares de unidades', n(Math.round(t.tokensCache / 1000))],
                ['Texto escrito', 'em milhares de unidades', n(Math.round(t.tokensSaida / 1000))],
              ]}
            />
          </div>
        </section>
      </div>
      {ignorados.length > 0 && (
        <section>
          <SectionTitle>Mensagens que ele não respondeu</SectionTitle>
          <Rows items={ignorados.map(([k, v]) => [k.replace(/_/g, ' '), '', n(v)])} />
        </section>
      )}
      <section>
        <SectionTitle>Últimos eventos</SectionTitle>
        {events.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {events.map((e) => (
              <li key={e.id} className="flex min-h-11 items-center gap-3 py-2 text-sm">
                <span className="v-num w-24 shrink-0 text-xs text-ink3">{dayTime(e.createdAt)}</span>
                <span className="min-w-0 flex-1 break-words text-ink2">
                  <EventText e={e} />
                </span>
                {e.costUsd > 0 && <span className="v-num shrink-0 text-xs text-ink3 max-lg:hidden">{usd(e.costUsd)}</span>}
                <OpenChat id={e.conversationId} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-ink2">Nada aconteceu ainda.</p>
        )}
        {cursor && (
          <Button size="sm" variant="secondary" className="mt-3" onClick={more}>
            Mostrar mais
          </Button>
        )}
      </section>
    </div>
  )
}

export function EventText({ e }) {
  const [what, detail] = eventText(e)
  return (
    <>
      <span className={e.type === 'erro' ? 'text-err' : ''}>{what}</span>
      {detail ? `: ${detail}` : ''}
    </>
  )
}

export function OpenChat({ id }) {
  if (!id) return null
  return (
    <Link to={`/dashboard/chat?c=${encodeURIComponent(id)}`} className="relative shrink-0 text-xs text-ink2 underline underline-offset-4 after:absolute after:-inset-3.5 hover:text-ink">
      Abrir conversa
    </Link>
  )
}

export function AgentV2Versions({ agent, names, onChanged }) {
  const toast = useToast()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(null)
  const [detail, setDetail] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const { data } = await agentsV2.versions(agent.id)
      setRows(data.versions || [])
      setError('')
    } catch (err) {
      setError(apiError(err, 'Não deu para carregar as versões.'))
    }
  }, [agent.id])
  useEffect(() => {
    load()
  }, [load, agent.publishedVersion])

  const show = async (v) => {
    if (open === v) {
      setOpen(null)
      return
    }
    setOpen(v)
    setDetail(null)
    try {
      const { data } = await agentsV2.version(agent.id, v)
      setDetail(data)
    } catch (err) {
      setOpen(null)
      toast.error(apiError(err, 'Não deu para abrir a versão.'))
    }
  }

  const restore = async () => {
    setBusy(true)
    try {
      const { data } = await agentsV2.restore(agent.id, confirm)
      toast.success(`A versão ${confirm} voltou como versão ${data.publishedNow}. Já vale no atendimento.`)
      onChanged?.(data)
      setOpen(null)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para voltar a versão.'))
    } finally {
      setBusy(false)
      setConfirm(null)
    }
  }

  if (error && !rows) return <ErrorState onRetry={load}>{error}</ErrorState>
  if (!rows) return <ListSkeleton rows={4} avatar={false} />
  if (!rows.length) return <EmptyState title="Nenhuma versão ainda">Quando você publicar, cada versão fica guardada aqui e dá para voltar.</EmptyState>
  return (
    <div className="space-y-10">
      <ul className="divide-y divide-line rounded-xl border border-line bg-s1">
        {rows.map((r) => {
          const live = agent.publishedVersion === r.version
          return (
            <li key={r.version} className="px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-52">
                  <p className="text-sm font-semibold text-ink">
                    Versão {r.version}
                    {live ? <span className="ml-2 text-xs font-medium text-go">No ar</span> : null}
                  </p>
                  <p className="text-xs text-ink3">
                    {dayTime(r.createdAt)}
                    {r.authorName ? `, por ${r.authorName}` : ''}
                    {r.restoredFrom ? `, volta da versão ${r.restoredFrom}` : ''}
                  </p>
                  {r.note && <p className="mt-0.5 break-words text-sm text-ink2">{r.note}</p>}
                </div>
                {!live && (
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" aria-expanded={open === r.version} onClick={() => show(r.version)}>
                      {open === r.version ? 'Fechar' : 'Comparar'}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setConfirm(r.version)}>
                      Voltar para esta
                    </Button>
                  </div>
                )}
              </div>
              {open === r.version && (
                <div className="pt-3">
                  {!detail ? (
                    <ListSkeleton rows={2} avatar={false} />
                  ) : detail.diffFromCurrent.length ? (
                    <>
                      <p className="mb-2 text-sm text-ink2">Se voltar para a versão {r.version}, muda isto:</p>
                      <ChangeList changes={detail.diffFromCurrent} names={names} />
                    </>
                  ) : (
                    <p className="text-sm text-ink2">Igual à versão que está no ar.</p>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {agent.publishedVersion > 0 && <VersionMetrics key={agent.publishedVersion} api={agentScenarios(agent.id)} />}
      <ConfirmModal
        isOpen={confirm != null}
        onClose={() => setConfirm(null)}
        onConfirm={restore}
        loading={busy}
        loadingLabel="Voltando"
        variant="primary"
        title={`Voltar para a versão ${confirm}`}
        message="Ela vale no atendimento agora, como uma versão nova, e o rascunho passa a ser igual a ela."
        confirmLabel="Voltar versão"
      />
    </div>
  )
}

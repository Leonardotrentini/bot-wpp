import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarX2, CircleAlert, Layers, RefreshCw, X } from 'lucide-react'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { Modal } from '../../components/common/Modal.jsx'
import { EmptyState, ErrorState } from '../../components/common/States.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { AutomationsTabs } from '../../components/layout/AutomationsTabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { plural, serverMessage } from '../../components/crm/funnel/funnelHelpers.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { formatPhoneBr } from '../../lib/contactDisplay.js'
import { hhmm } from '../../lib/relativeTime.js'
import { cancelCrmScheduledBatch, cancelCrmScheduledMessage, getCrmScheduledMessages } from '../../services/api.js'

const LIMIT = 100
const FILTERS = [
  ['pending', 'Pendentes', 'Nada agendado'],
  ['sent', 'Enviadas', 'Nenhuma mensagem enviada.'],
  ['failed', 'Falhas', 'Nenhuma mensagem com falha.'],
  ['canceled', 'Canceladas', 'Nenhuma mensagem cancelada.'],
  ['', 'Todas', 'Nada agendado'],
]
const STATUS = { pending: 'Pendente', sent: 'Enviada', failed: 'Falhou', canceled: 'Cancelada' }

const ZONE = 'America/Sao_Paulo'
const dayKey = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: ZONE })
const hour = (value) => (value ? new Date(value).toLocaleTimeString('pt-BR', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' }) : '')
/** Mensagens seguidas do mesmo dia ficam sob um só título. */
function byDay(items) {
  const days = []
  for (const item of items) {
    const key = item.sendAt ? dayKey(item.sendAt) : ''
    if (days.at(-1)?.key !== key) days.push({ key, title: when(item.sendAt).replace(/ às .*/, '') || 'Sem data', items: [] })
    days.at(-1).items.push(item)
  }
  return days
}
/** "Hoje às 15:00", no horário em que o envio acontece (São Paulo). */
function when(value) {
  if (!value) return ''
  const time = new Date(value).toLocaleTimeString('pt-BR', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' })
  const days = Math.round((Date.parse(dayKey(value)) - Date.parse(dayKey(Date.now()))) / 86_400_000)
  const near = { '-1': 'Ontem', 0: 'Hoje', 1: 'Amanhã' }[days]
  if (near) return `${near} às ${time}`
  const other = new Date(value).getFullYear() !== new Date().getFullYear()
  const day = new Date(value).toLocaleDateString('pt-BR', { timeZone: ZONE, weekday: 'short', day: 'numeric', month: 'short', ...(other ? { year: 'numeric' } : null) }).replace(/\./g, '')
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} às ${time}`
}
const onlyDigits = (s) => /^\+?[\d\s()-]+$/.test(s)
function who(item) {
  const phone = item.contactPhone ? formatPhoneBr(item.contactPhone) : ''
  const named = item.contactName && !onlyDigits(item.contactName)
  return { name: named ? item.contactName : phone || 'Contato', phone: named ? phone : '' }
}

export function Scheduled() {
  const { user } = useAuth()
  return <ScheduledScreen key={user?.id || 'anon'} />
}

function ScheduledScreen() {
  const toast = useToast()
  const [view, setView] = useState({ status: 'pending', batchId: null })
  const [data, setData] = useState({ state: 'loading', items: [], stale: null, at: null })
  const [refreshing, setRefreshing] = useState(false)
  const [ask, setAsk] = useState(null)
  const [canceling, setCanceling] = useState(false)
  const [problem, setProblem] = useState('')
  const run = useRef(0)

  const load = useCallback(async ({ status, batchId }) => {
    const id = ++run.current
    setRefreshing(true)
    try {
      const res = await getCrmScheduledMessages({ status: status || undefined, batchId: batchId || undefined, limit: LIMIT })
      if (id === run.current) setData({ state: 'ready', items: res.data?.items || [], stale: false, at: Date.now() })
    } catch {
      if (id === run.current) setData((d) => (d.state === 'ready' ? { ...d, stale: true } : { ...d, state: 'error' }))
    } finally {
      if (id === run.current) setRefreshing(false)
    }
  }, [])
  useEffect(() => {
    void load(view)
  }, [load, view])

  const show = (next) => {
    setData({ state: 'loading', items: [], stale: false, at: null })
    setView(next)
  }
  const confirm = async () => {
    setCanceling(true)
    setProblem('')
    try {
      if (ask.batch) {
        const { data: r } = await cancelCrmScheduledBatch(ask.item.batchId)
        const n = Number(r?.cancelados) || 0
        toast.success(n ? `${plural(n, 'mensagem cancelada', 'mensagens canceladas')}.` : 'Não havia mais nada para cancelar neste lote.')
      } else {
        await cancelCrmScheduledMessage(ask.item.id)
        toast.success('Mensagem cancelada.')
      }
      setAsk(null)
      await load(view)
    } catch (err) {
      setProblem(serverMessage(err, ask.batch ? 'Não deu para cancelar o lote.' : 'Não deu para cancelar.'))
    } finally {
      setCanceling(false)
    }
  }
  const open = (item, batch) => {
    setProblem('')
    setAsk({ item, batch })
  }

  const { items } = data
  const inBatch = Boolean(view.batchId)
  // Com o filtro em uma situação só, repetir a palavra em cada linha não diz nada.
  const showStatus = !view.status
  const pending = items.find((i) => i.status === 'pending')
  const current = FILTERS.find((f) => f[0] === view.status) || FILTERS[4]

  return (
    <Page
      title="Automações"
      tabs={<AutomationsTabs active="agendadas" />}
      actions={<IconButton icon={RefreshCw} label="Atualizar" disabled={refreshing} onClick={() => load(view)} />}
      contentClassName="lg:pt-5"
    >
      <p className="text-sm text-ink2 max-lg:text-[15px]">Mensagens que o Claude agendou. Saem entre 8h e 21h, com intervalo entre uma e outra.</p>

      {inBatch ? (
        <div className="mt-4 flex min-h-9 flex-wrap items-center gap-2">
          <h2 className="mr-auto text-base font-semibold">{data.state === 'ready' ? `Lote com ${plural(items.length, 'mensagem', 'mensagens')}` : 'Lote'}</h2>
          {pending ? <Button variant="secondary" size="sm" onClick={() => open(pending, true)}>Cancelar lote</Button> : null}
          <Button variant="ghost" size="sm" onClick={() => show({ status: view.back ?? 'pending', batchId: null })}>
            <X size={18} strokeWidth={1.6} aria-hidden /> Sair do lote
          </Button>
        </div>
      ) : (
        <div role="radiogroup" aria-label="Situação" className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 [scrollbar-width:none] lg:mx-0 lg:px-0">
          {FILTERS.map(([id, label]) => {
            const on = view.status === id
            return (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => (on ? null : show({ status: id, batchId: null }))}
                className={`h-8 shrink-0 rounded-lg border px-3 text-sm max-lg:h-11 max-lg:text-[15px] ${on ? 'border-go bg-sel font-semibold text-ink' : 'border-line text-ink2 hover:bg-s2 hover:text-ink'}`}
              >
                {label}
              </button>
            )
          })}
        </div>
      )}

      <div className="mt-4">
        {data.stale ? (
          <p role="status" className="mb-3 flex flex-wrap items-center gap-3 text-sm text-ink2">
            Não deu para atualizar. Mostrando os dados das {hhmm(data.at)}.
            <Button variant="secondary" size="sm" onClick={() => load(view)}>Tentar de novo</Button>
          </p>
        ) : null}
        {data.state === 'loading' ? (
          <ListSkeleton rows={5} avatar={false} />
        ) : data.state === 'error' ? (
          <ErrorState
            title="Não deu para carregar as agendadas"
            onRetry={() => {
              setData((d) => ({ ...d, state: 'loading' }))
              void load(view)
            }}
          >
            O que já está agendado continua saindo na hora marcada.
          </ErrorState>
        ) : items.length ? (
          <>
            {byDay(items).map((day, at) => (
            <section key={`${day.key}${at}`} aria-label={day.title} className={at ? 'mt-7' : ''}>
            <h2 className="mb-2.5 text-base font-semibold max-lg:mb-1">{day.title}</h2>
            <ul className="overflow-hidden rounded-xl border border-line bg-s1 max-lg:rounded-none max-lg:border-0 max-lg:bg-transparent">
              {day.items.map((item) => {
                const { name, phone } = who(item)
                const waiting = item.status === 'pending'
                const menu = [
                  waiting && { label: 'Cancelar esta', icon: CalendarX2, danger: true, onSelect: () => open(item, false) },
                  waiting && item.batchId && { label: 'Cancelar lote', icon: Layers, danger: true, onSelect: () => open(item, true) },
                ].filter(Boolean)
                const batchLink = (className) =>
                  item.batchId && !inBatch ? (
                    <button type="button" onClick={() => show({ status: '', batchId: item.batchId, back: view.status })} className={`relative shrink-0 text-sm font-medium text-go after:absolute after:-inset-x-2 max-lg:after:-inset-y-3 hover:underline ${className}`}>
                      Ver lote
                    </button>
                  ) : null
                return (
                  <li key={item.id} data-scheduled={item.id} className="flex items-start gap-4 border-t border-line py-3 pl-4 pr-3 first:border-t-0 max-lg:gap-1 max-lg:px-0">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-baseline gap-x-2.5 text-sm max-lg:text-base">
                        {item.conversationId ? (
                          <Link to={`/dashboard/chat?c=${encodeURIComponent(item.conversationId)}`} className="relative min-w-0 truncate font-semibold hover:underline max-lg:-my-2.5 max-lg:py-2.5">{name}</Link>
                        ) : (
                          <span className="min-w-0 truncate font-semibold">{name}</span>
                        )}
                        {phone ? <span className="v-num text-xs text-ink3">{phone}</span> : null}
                        {batchLink('after:-inset-y-1 max-lg:hidden')}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-ink2 max-lg:text-[15px] max-lg:leading-[22px]">{item.body}</p>
                      {item.error ? (
                        <p className="mt-1.5 flex items-start gap-1.5 text-sm text-err">
                          <CircleAlert size={16} strokeWidth={1.8} className="mt-0.5 shrink-0" aria-hidden />
                          {item.error}
                        </p>
                      ) : null}
                      <p className="v-num mt-2 flex flex-wrap items-center gap-x-3 text-sm text-ink2 lg:hidden">
                        <span className="font-medium text-ink">{hour(item.sendAt)}</span>
                        {showStatus ? <span className={item.status === 'failed' ? 'text-err' : ''}>{STATUS[item.status] || ''}</span> : null}
                        {batchLink('after:-inset-y-3')}
                      </p>
                    </div>
                    <p className="v-num w-24 shrink-0 text-right text-sm max-lg:hidden">
                      <span className="block font-medium">{hour(item.sendAt)}</span>
                      {showStatus ? <span className={`block text-xs leading-5 ${item.status === 'failed' ? 'text-err' : 'text-ink3'}`}>{STATUS[item.status] || ''}</span> : null}
                    </p>
                    {menu.length ? <Menu label={`Mais opções de ${name}`} title={name} items={menu} /> : <span className="w-9 shrink-0 max-lg:hidden" />}
                  </li>
                )
              })}
            </ul>
            </section>
            ))}
            {items.length >= LIMIT ? <p className="mt-3 text-xs text-ink3">Mostrando as 100 primeiras.</p> : null}
          </>
        ) : view.status === 'pending' || (!view.status && !inBatch) ? (
          <EmptyState title={current[2]}>Quando o Claude agendar mensagens, elas aparecem aqui antes de sair.</EmptyState>
        ) : (
          <EmptyState title={inBatch ? 'Este lote está vazio.' : current[2]} />
        )}
      </div>

      <Modal
        isOpen={Boolean(ask)}
        onClose={() => (canceling ? null : setAsk(null))}
        dismissible={!canceling}
        size="sm"
        title={ask?.batch ? 'Cancelar o lote?' : 'Cancelar esta mensagem?'}
        footer={
          <>
            <Button variant="ghost" disabled={canceling} onClick={() => setAsk(null)}>Manter</Button>
            <Button variant="danger" loading={canceling} onClick={confirm}>{canceling ? 'Cancelando' : ask?.batch ? 'Cancelar lote' : 'Cancelar mensagem'}</Button>
          </>
        }
      >
        <p className="text-sm leading-[21px] text-ink2 max-lg:text-base max-lg:leading-6">
          {ask?.batch ? 'Cancela todas as mensagens pendentes deste lote, inclusive as que não aparecem neste filtro.' : ask ? `A mensagem para ${who(ask.item).name}, marcada para ${when(ask.item.sendAt).toLowerCase()}, não sai mais.` : ''}
        </p>
        {problem ? <p role="alert" className="mt-3 text-sm text-err">{problem}</p> : null}
      </Modal>
    </Page>
  )
}

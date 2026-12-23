import { useState } from 'react'
import { Check, CheckCheck, CircleAlert, ChevronLeft, ChevronRight } from 'lucide-react'
import { IconButton, Button } from '../common/Button.jsx'
import { DarkDropdown } from '../common/DarkDropdown.jsx'
import { EmptyState, ErrorState, NoResults } from '../common/States.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { getGroupMessageActivity, getMessageHistory } from '../../services/api.js'
import { messageLine, plural, whenText } from './sendForm.js'
import { useResource } from './useResource.js'

const STATUS = {
  enviado: { label: 'Enviado', icon: Check },
  entregue: { label: 'Entregue', icon: CheckCheck },
  lido: { label: 'Lido', icon: CheckCheck, tone: 'text-go' },
  falhou: { label: 'Falhou', icon: CircleAlert, tone: 'text-err' },
}
const PAGE = 20
const MORE = 15

/** Duas linhas do texto; o clique mostra o resto. */
function Clamped({ children }) {
  const [open, setOpen] = useState(false)
  return (
    <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={`relative w-full break-words rounded text-left after:absolute after:-inset-y-3 after:inset-x-0 ${open ? 'whitespace-pre-wrap' : 'line-clamp-2'}`}>
      {children}
    </button>
  )
}

/** Grupo, mensagem, situação e quando. */
export function HistoryRows({ items, showError = false }) {
  return (
    <ul>
      {items.map((h) => {
        const s = STATUS[h.status] || STATUS.enviado
        return (
          <li key={h.id} className="grid min-h-11 grid-cols-[212px_minmax(0,1fr)_110px_112px] items-center gap-x-4 border-t border-line py-2 text-sm max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:gap-x-3 max-lg:py-2.5">
            <span className="truncate font-semibold">{h.group}</span>
            <span className="min-w-0 text-ink2 max-lg:order-3">
              <Clamped>{messageLine(h) || 'Mensagem'}</Clamped>
              {showError && h.error ? <span className="block text-xs text-ink3">{h.error}</span> : null}
            </span>
            <span className={`flex items-center gap-1.5 max-lg:order-4 max-lg:justify-end max-lg:text-xs ${s.tone || 'text-ink2'}`}>
              <s.icon size={16} strokeWidth={1.6} aria-hidden />
              {s.label}
            </span>
            <span className="v-num text-right text-xs text-ink3 max-lg:order-2">{whenText(h.sentAt)}</span>
          </li>
        )
      })}
    </ul>
  )
}

function Sends({ groups, filter, setFilter }) {
  const [page, setPage] = useState(0)
  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <DarkDropdown
          className="w-44 max-lg:flex-1"
          ariaLabel="Situação"
          value={filter.status}
          onChange={(e) => {
            setPage(0)
            setFilter({ ...filter, status: e.target.value })
          }}
          options={[{ value: '', label: 'Toda situação' }, ...Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label }))]}
        />
        <DarkDropdown
          className="w-64 min-w-0 max-lg:flex-1"
          ariaLabel="Grupo"
          value={filter.group}
          onChange={(e) => {
            setPage(0)
            setFilter({ ...filter, group: e.target.value })
          }}
          options={[{ value: '', label: 'Todos os grupos' }, ...(groups || []).map((g) => ({ value: g.name, label: g.name }))]}
        />
      </div>
      <SendsPage key={`${filter.status}|${filter.group}|${page}`} filter={filter} page={page} setPage={setPage} onClear={() => setFilter({ status: '', group: '' })} />
    </>
  )
}

function SendsPage({ filter, page, setPage, onClear }) {
  const list = useResource(() =>
    getMessageHistory({ limit: PAGE, offset: page * PAGE, ...(filter.status && { status: filter.status }), ...(filter.group && { group: filter.group }) }).then((r) => r.data),
  )
  if (list.error && !list.data) return <ErrorState title="Não deu para carregar o histórico" onRetry={list.reload} />
  if (!list.data) return <ListSkeleton rows={8} avatar={false} />
  const { items = [], total = 0 } = list.data
  if (!items.length) {
    return filter.status || filter.group ? <NoResults title="Nenhum envio com esses filtros." onClear={onClear} /> : <EmptyState title="Nada enviado ainda">O que sair para os grupos aparece aqui.</EmptyState>
  }
  const pages = Math.ceil(total / PAGE) || 1
  return (
    <>
      <HistoryRows items={items} showError />
      <div className="flex items-center gap-1 border-t border-line pt-3 text-sm text-ink2">
        <span className="flex-1">{plural(total, 'envio', 'envios')}</span>
        {pages > 1 ? (
          <>
            <IconButton icon={ChevronLeft} label="Página anterior" disabled={page === 0} onClick={() => setPage(page - 1)} />
            <span className="v-num px-1">{page + 1} de {pages}</span>
            <IconButton icon={ChevronRight} label="Próxima página" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} />
          </>
        ) : null}
      </div>
    </>
  )
}

function Activity() {
  const list = useResource(() => getGroupMessageActivity(40).then((r) => r.data))
  const [shown, setShown] = useState(MORE)
  if (list.error && !list.data) return <ErrorState title="Não deu para carregar a atividade" onRetry={list.reload} />
  if (!list.data) return <ListSkeleton rows={8} avatar={false} />
  const { items = [], meta } = list.data
  if (!items.length) return <EmptyState title="Nenhuma mensagem no período">As conversas dos grupos que você acompanha aparecem aqui.</EmptyState>
  return (
    <>
      <p className="mb-3 text-sm text-ink2">
        Últimas mensagens dos grupos que você acompanha{meta?.messageRetentionDays ? `, de até ${plural(meta.messageRetentionDays, 'dia', 'dias')} atrás` : ''}.
        {meta?.onlyPlatformOutbound ? ' Por enquanto só há mensagens enviadas pelo Vesto. Para trazer as outras, abra o grupo e use Sincronizar mensagens.' : ''}
      </p>
      <ul>
        {items.slice(0, shown).map((m) => (
          <li key={m.id} className="grid min-h-11 grid-cols-[212px_minmax(0,1fr)_112px] items-center gap-x-4 border-t border-line py-2 text-sm max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:gap-x-3 max-lg:py-2.5">
            <span className="truncate font-semibold">{m.group}</span>
            <span className="min-w-0 text-ink2 max-lg:order-3 max-lg:col-span-2">
              <Clamped>
              <span className="text-ink">{m.isPlatformOutbound ? 'Enviado pelo Vesto' : m.fromMe ? 'Você' : m.senderName || 'Participante'}</span>
              {m.body ? `: ${String(m.body).replace(/\s+/g, ' ')}` : ''}
              </Clamped>
            </span>
            <span className="v-num text-right text-xs text-ink3 max-lg:order-2">{whenText(m.sentAt)}</span>
          </li>
        ))}
      </ul>
      {items.length > MORE ? (
        <Button variant="ghost" className="mt-2 w-full" onClick={() => setShown(shown < items.length ? shown + MORE : MORE)}>
          {shown < items.length ? `Ver mais ${Math.min(MORE, items.length - shown)}` : 'Ver menos'}
        </Button>
      ) : null}
    </>
  )
}

/** Histórico inteiro: envios com filtros e páginas, e a atividade dos grupos. */
export function SendHistory({ groups, status = '', group = '' }) {
  const [view, setView] = useState('sends')
  const [filter, setFilter] = useState({ status, group })
  return (
    <div className="max-w-[1160px]">
      <Segmented className="mb-4 max-lg:w-full" label="O que ver" options={[{ value: 'sends', label: 'Seus envios' }, { value: 'activity', label: 'Atividade dos grupos' }]} value={view} onChange={setView} />
      {view === 'sends' ? <Sends groups={groups} filter={filter} setFilter={setFilter} /> : <Activity />}
    </div>
  )
}

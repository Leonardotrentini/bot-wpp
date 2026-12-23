import { useMemo, useState } from 'react'
import { CircleAlert, Clock, Columns3, FileText, Film, Image as ImageIcon, MessageCirclePlus, MessageCircleReply, MessageSquareText, Mic, Pencil, Play, Search, Tag, Trash2 } from 'lucide-react'
import { Input } from '../../common/Input.jsx'
import { Menu } from '../../common/Menu.jsx'
import { NoResults } from '../../common/States.jsx'
import { Segmented } from '../../common/Tabs.jsx'
import { Toggle } from '../../common/Toggle.jsx'
import { dayTime } from '../../../lib/relativeTime.js'
import { actionsSentence, delayText, effectsText, firstMessage, groupFlows, triggerSentence, whenShort } from './flowText.js'

const ICON = { new_conversation: MessageCirclePlus, keyword: MessageSquareText, no_reply: Clock, stage_change: Columns3, tag_added: Tag, contact_reply: MessageCircleReply }
const MEDIA_ICON = { image: ImageIcon, video: Film, audio: Mic, document: FileText }
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
/** Com poucos fluxos, busca e filtro só ocupariam espaço. */
const FILTER_FROM = 7

function LastTime({ flow, run }) {
  if (!flow.enabled || !run) return null
  if (!run.at) return 'Ainda não rodou'
  if (run.failed)
    return (
      <span className="inline-flex items-center gap-1 text-err">
        <CircleAlert size={14} strokeWidth={1.8} aria-hidden /> Falhou {dayTime(run.at)}
      </span>
    )
  return `Rodou ${dayTime(run.at)}`
}

function Message({ message, className = '' }) {
  if (!message) return null
  const Icon = MEDIA_ICON[message.media]
  return (
    <span className={`min-w-0 text-ink3 ${className}`}>
      {Icon ? <Icon size={15} strokeWidth={1.6} className="mr-1.5 inline-block align-[-2px]" aria-hidden /> : null}
      {message.text}
    </span>
  )
}

/** Uma linha por fluxo: o nome que a pessoa deu, a regra curta e o que o cliente recebe. */
function FlowRow({ flow, ctx, run, busy, onToggle, onEdit, onTest, onDelete }) {
  const Icon = ICON[flow.trigger?.type] || MessageCirclePlus
  const message = firstMessage(flow)
  const last = <LastTime flow={flow} run={run} />
  return (
    <li data-flow={flow.id} className="flex items-center gap-2 border-t border-line pl-4 pr-2 transition-colors duration-[120ms] first:border-t-0 max-lg:gap-1 max-lg:px-0 lg:hover:bg-s2">
      <button type="button" onClick={onEdit} title={`${triggerSentence(flow, ctx)}: ${actionsSentence(flow, ctx)}.`} className="flex min-h-[68px] min-w-0 flex-1 items-center gap-4 py-3 text-left focus-visible:-outline-offset-2 max-lg:gap-3">
        <span className={`v-num grid h-9 w-[52px] shrink-0 place-items-center rounded-lg text-xs font-semibold max-lg:h-10 max-lg:text-[13px] ${flow.enabled ? 'bg-sel text-go' : 'bg-s2 text-ink2'}`}>
          {flow.trigger?.type === 'no_reply' ? delayText(flow.trigger) : <Icon size={18} strokeWidth={1.6} aria-hidden />}
        </span>
        <span className="min-w-0 flex-1 lg:max-w-[440px]">
          <span className="block truncate text-sm font-semibold leading-5 max-lg:line-clamp-2 max-lg:whitespace-normal max-lg:text-[15px]">{flow.name}</span>
          <span className="block truncate text-sm leading-5 text-ink2">{[whenShort(flow, ctx), effectsText(flow, ctx)].filter(Boolean).join(', ')}</span>
          <Message message={message} className="mt-0.5 block truncate text-[13px] leading-[18px] lg:hidden" />
          {flow.enabled ? <span className="mt-0.5 block truncate text-xs text-ink3 lg:hidden">{last}</span> : null}
        </span>
        <Message message={message} className="line-clamp-2 flex-1 text-[13px] leading-[18px] max-lg:hidden" />
        {flow.enabled ? <span className="w-[136px] shrink-0 text-right text-xs text-ink3 max-lg:hidden">{last}</span> : null}
      </button>
      <span className="grid h-11 w-12 shrink-0 place-items-center">
        <Toggle checked={flow.enabled} disabled={busy} onChange={onToggle} ariaLabel={`Ligar o fluxo ${flow.name}`} />
      </span>
      <Menu
        label={`Mais opções de ${flow.name}`}
        title={flow.name}
        className="max-lg:-mr-2.5"
        items={[
          { label: 'Testar', icon: Play, onSelect: onTest },
          { label: 'Editar', icon: Pencil, onSelect: onEdit },
          { divider: true },
          { label: 'Excluir', icon: Trash2, danger: true, onSelect: onDelete },
        ]}
      />
    </li>
  )
}

const box = 'overflow-hidden rounded-xl border border-line bg-s1 max-lg:overflow-visible max-lg:rounded-none max-lg:border-0 max-lg:bg-transparent'

/** Fluxos agrupados: "FU RECEPÇÃO 1, 2 e 3" viram um bloco só, na ordem em que saem. */
export function FlowList({ flows, ctx, runs, busyId, onToggle, onEdit, onTest, onDelete }) {
  const [query, setQuery] = useState('')
  const [show, setShow] = useState('all')
  const on = flows.filter((f) => f.enabled).length
  const filters = flows.length >= FILTER_FROM
  const groups = useMemo(() => {
    const q = plain(query.trim())
    const list = flows.filter((f) => {
      if (filters && show !== 'all' && f.enabled !== (show === 'on')) return false
      return !filters || !q || plain(`${f.name} ${triggerSentence(f, ctx)} ${(f.actions || []).map((a) => `${a.body || ''} ${(a.bodyVariants || []).join(' ')}`).join(' ')}`).includes(q)
    })
    return groupFlows(list)
  }, [flows, ctx, query, show, filters])
  const row = (f) => <FlowRow key={f.id} flow={f} ctx={ctx} run={runs[f.id]} busy={busyId === f.id} onToggle={(v) => onToggle(f, v)} onEdit={() => onEdit(f)} onTest={() => onTest(f)} onDelete={() => onDelete(f)} />
  return (
    <>
      {filters ? (
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <div className="w-72 max-lg:w-full">
            <Input icon={Search} type="search" aria-label="Buscar fluxo" placeholder="Buscar por nome ou mensagem" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <Segmented
            className="max-lg:w-full"
            label="Mostrar"
            value={show}
            onChange={setShow}
            options={[
              { value: 'all', label: `Todos ${flows.length}` },
              { value: 'on', label: `Ligados ${on}` },
              { value: 'off', label: `Desligados ${flows.length - on}` },
            ]}
          />
        </div>
      ) : null}
      {on ? null : <p className="mb-4 text-sm text-ink2">Todos os fluxos estão desligados. Nada sai sozinho até você ligar um.</p>}
      {groups.length ? (
        <div className="space-y-7">
          {groups.map((g) => (
            <section key={g.key} aria-label={g.name || 'Fluxos'}>
              {g.name ? (
                <div className="mb-2.5 flex items-baseline gap-3 max-lg:mb-1">
                  <h2 className="min-w-0 truncate text-base font-semibold">{g.name}</h2>
                  <span className="v-num shrink-0 text-xs text-ink3">{g.flows.filter((f) => f.enabled).length} de {g.flows.length} ligados</span>
                </div>
              ) : null}
              <ul className={box}>{g.flows.map(row)}</ul>
            </section>
          ))}
        </div>
      ) : (
        <NoResults
          title={query.trim() ? `Nenhum fluxo com "${query.trim()}".` : show === 'on' ? 'Nenhum fluxo ligado.' : 'Nenhum fluxo desligado.'}
          onClear={() => {
            setQuery('')
            setShow('all')
          }}
        />
      )}
    </>
  )
}

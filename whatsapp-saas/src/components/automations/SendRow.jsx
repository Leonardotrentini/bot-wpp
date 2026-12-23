import { CircleAlert, CircleX, Pause, Pencil, Play, Send, Trash2 } from 'lucide-react'
import { Menu } from '../common/Menu.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { groupsText, messageLine, sendSentence, whenText } from './sendForm.js'

const isDone = (a) => a.status === 'concluida' || a.frequency === 'now'

/** Lista de envios carregando. */
export function RowsSkeleton({ rows = 4 }) {
  return (
    <div role="status" aria-label="Carregando" className="lg:rounded-xl lg:border lg:border-line lg:bg-s1">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`flex h-16 flex-col justify-center gap-2 lg:px-4 ${i ? 'border-t border-line' : ''}`}>
          <Skeleton className="h-3 w-44" />
          <Skeleton className="h-3 w-60" />
        </div>
      ))}
    </div>
  )
}

/** O que dizer de um envio agora: falhou, pausado, próximo ou quando saiu. */
export function sendState(a, failed = 0, held = false) {
  if (failed) return { text: `Falhou em ${groupsText(failed)}`, bad: true }
  if (isDone(a)) return { text: a.lastRunAt ? `Enviado ${whenText(a.lastRunAt)}` : 'Concluído' }
  if (a.status === 'pausada') return { text: 'Pausado' }
  // O servidor não solta nada de uma sequência pausada, mesmo com o envio ligado.
  if (held) return { text: 'Não sai: sequência pausada' }
  return { text: a.nextRunAt ? `Próximo ${whenText(a.nextRunAt)}` : 'Sem próxima data' }
}

/** Linha de um envio. A linha abre a edição; a chave pausa; o "…" tem tudo. */
export function SendRow({ item: a, failed = 0, held, first, busy, onEdit, onToggle, onDelete, onSeeFailure, onDetach, note }) {
  const done = isDone(a)
  const on = a.status === 'ativa'
  const state = sendState(a, failed, held)
  const Body = done ? 'div' : 'button'
  const message = messageLine(a)
  const stateText = (
    <>
      {state.bad ? <CircleAlert size={14} strokeWidth={1.8} className="shrink-0" aria-hidden /> : null}
      {state.text}
    </>
  )
  return (
    <li className={`flex items-center gap-3 pl-4 pr-1.5 transition-colors duration-[120ms] max-lg:gap-1 max-lg:px-0 ${first ? '' : 'border-t border-line'} ${done ? '' : 'lg:hover:bg-s2'}`}>
      <Body {...(done ? {} : { type: 'button', onClick: () => onEdit(a), 'aria-label': `Editar ${a.name}` })} className="flex min-h-16 min-w-0 flex-1 items-center gap-4 py-2.5 text-left focus-visible:-outline-offset-2">
        <Send size={20} strokeWidth={1.5} className="shrink-0 text-ink2 max-lg:hidden" aria-hidden />
        <span className="min-w-0 flex-1 lg:max-w-[440px]">
          <span className="block truncate text-sm font-semibold leading-5 max-lg:text-[15px]">{a.name}</span>
          <span className="block text-sm leading-5 text-ink2 lg:truncate">{done && a.frequency === 'now' ? groupsText(a.groupNames?.length || 0) : sendSentence(a)}</span>
          {message ? <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-ink3 lg:hidden">{message}</span> : null}
          <span className={`mt-0.5 flex items-center gap-1 text-xs lg:hidden ${state.bad ? 'text-err' : 'text-ink3'}`}>{stateText}</span>
        </span>
        <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-[18px] text-ink3 max-lg:hidden">{message}</span>
        <span className={`w-[190px] shrink-0 text-right text-sm max-lg:hidden ${state.bad ? 'text-err' : on && !done && !held ? 'text-ink' : 'text-ink3'}`}>
          <span className="flex items-center justify-end gap-1.5">{stateText}</span>
          {note ? <span className="block truncate text-xs text-ink3">{note}</span> : null}
        </span>
      </Body>
      {done ? null : (
        <span className="grid h-11 shrink-0 place-items-center lg:pl-1">
          <Toggle checked={on} disabled={busy} onChange={() => onToggle(a)} ariaLabel={`${a.name}: ${on ? 'ligado' : 'pausado'}`} />
        </span>
      )}
      <Menu
        label={`Opções de ${a.name}`}
        title={a.name}
        className="max-lg:-mr-2.5"
        items={[
          !done && { label: 'Editar', icon: Pencil, onSelect: () => onEdit(a) },
          !done && { label: on ? 'Pausar' : 'Retomar', icon: on ? Pause : Play, disabled: busy, onSelect: () => onToggle(a) },
          failed && onSeeFailure ? { label: 'Ver falha', icon: CircleAlert, onSelect: () => onSeeFailure(a) } : null,
          onDetach && { label: 'Tirar da sequência', icon: CircleX, onSelect: () => onDetach(a) },
          { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => onDelete(a) },
        ]}
      />
    </li>
  )
}

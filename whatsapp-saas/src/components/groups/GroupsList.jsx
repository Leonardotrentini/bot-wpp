import { useRef } from 'react'
import { Eye, EyeOff, ListChecks, SquareArrowOutUpRight } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Menu } from '../common/Menu.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { listTime } from '../../lib/relativeTime.js'
import { isMonitoredGroup } from '../../lib/chatGroups.js'
import { plural } from '../automations/sendForm.js'

const lastLine = (g) => (g.lastMessageAt ? g.lastMessage : '')

/** Lista de grupos: tabela no computador, linhas no celular. `selecting` mostra as caixas em todas. */
export function GroupsList({ rows, phone, selecting, selected, onToggle, onToggleAll, onHold, onOpen, onRules, onFollow, onStop, pendingTab, busy, full }) {
  const timer = useRef(0)
  const held = useRef(false)
  const cancel = () => clearTimeout(timer.current)
  const press = (g) => {
    held.current = false
    timer.current = setTimeout(() => {
      held.current = true
      onHold(g)
    }, 450)
  }
  const menuFor = (g) => [
    { label: 'Abrir', icon: SquareArrowOutUpRight, onSelect: () => onOpen(g) },
    { label: 'Regras', icon: ListChecks, onSelect: () => onRules(g) },
    !isMonitoredGroup(g) && { label: 'Acompanhar', icon: Eye, disabled: busy || full, onSelect: () => onFollow(g) },
    g.status !== 'inativo' && { label: isMonitoredGroup(g) ? 'Parar de acompanhar' : 'Não acompanhar', icon: EyeOff, disabled: busy, onSelect: () => onStop(g) },
  ]
  if (phone) {
    return (
      <ul className="-mx-4">
        {rows.map((g) => {
          const on = selected.has(g.id)
          return (
            <li key={g.id} className={`flex items-center ${selecting ? 'pr-4' : 'pr-0.5'} ${on ? 'bg-sel' : ''}`}>
              <button
                type="button"
                aria-pressed={selecting ? on : undefined}
                onPointerDown={() => press(g)}
                onPointerUp={cancel}
                onPointerLeave={cancel}
                onPointerCancel={cancel}
                onContextMenu={(e) => e.preventDefault()}
                onClick={() => {
                  if (held.current) held.current = false
                  else if (selecting) onToggle(g)
                  else onOpen(g)
                }}
                className="flex min-h-[68px] min-w-0 flex-1 select-none items-center gap-3 py-2 pl-4 text-left"
              >
                {selecting ? <input type="checkbox" className="vg-checkbox pointer-events-none" checked={on} readOnly tabIndex={-1} aria-hidden /> : null}
                <UserAvatar name={g.name} src={g.image} size="list" autoFetch={false} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-3"><span className={`min-w-0 flex-1 text-base font-semibold leading-[22px] ${pendingTab ? 'line-clamp-2' : 'truncate'}`}>{g.name}</span><span className="v-num shrink-0 text-xs text-ink3">{listTime(g.lastMessageAt)}</span></span>
                  <span className="block truncate text-sm text-ink2">{plural(g.memberCount, 'participante', 'participantes')}</span>
                </span>
              </button>
              {pendingTab && !selecting ? <Button variant="secondary" size="sm" className="ml-2" disabled={busy || full} onClick={() => onFollow(g)}>Acompanhar</Button> : null}
              {selecting ? null : <Menu label={`Opções de ${g.name}`} title={g.name} items={menuFor(g)} />}
            </li>
          )
        })}
      </ul>
    )
  }
  const all = rows.length > 0 && rows.every((g) => selected.has(g.id))
  const talks = rows.some((g) => g.lastMessageAt)
  const box = selecting ? '' : 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100'
  const th = 'h-10 truncate px-3 text-left text-xs font-normal text-ink3'
  return (
    <div className="-mx-3">
      <table className="w-full table-fixed text-sm">
        <colgroup><col className="w-11" />{talks ? <><col className="xl:w-[36%]" /><col className="w-32" /><col className="max-xl:hidden" /><col className="w-28" /></> : <><col /><col className="w-32" /></>}<col className="w-48" /><col className="w-12" /></colgroup>
        <thead>
          <tr className="group">
            <th className={th}><input type="checkbox" className={`vg-checkbox align-middle ${box}`} checked={all} ref={(el) => { if (el) el.indeterminate = !all && selected.size > 0 }} onChange={() => onToggleAll(all)} aria-label="Selecionar todos os grupos da lista" /></th>
            <th className={th}>Grupo</th><th className={th}>Participantes</th>{talks ? <><th className={`${th} max-xl:hidden`}>Última mensagem</th><th className={th}>Quando</th></> : null}<th colSpan={2}><span className="sr-only">Ações</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((g) => {
            const on = selected.has(g.id)
            return (
              <tr key={g.id} onClick={() => (selecting ? onToggle(g) : onOpen(g))} className={`group h-[52px] cursor-pointer border-t border-line transition-colors ${on ? 'bg-sel' : 'hover:bg-s1'}`}>
                <td className="px-3" onClick={(e) => e.stopPropagation()}><input type="checkbox" className={`vg-checkbox align-middle ${box}`} checked={on} onChange={() => onToggle(g)} aria-label={`Selecionar ${g.name}`} /></td>
                <td className="px-3">
                  <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(g) }} className="flex max-w-full items-center gap-3 text-left">
                    <UserAvatar name={g.name} src={g.image} size="sm" autoFetch={false} />
                    <span data-nome className="truncate font-semibold" title={g.name}>{g.name}</span>
                  </button>
                </td>
                <td className="v-num px-3">{g.memberCount}</td>
                {talks ? <><td className="truncate px-3 text-ink2 max-xl:hidden">{lastLine(g)}</td><td className="v-num truncate px-3 text-ink2">{listTime(g.lastMessageAt)}</td></> : null}
                <td className="px-3 text-right" onClick={(e) => e.stopPropagation()}>
                  {isMonitoredGroup(g) ? (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => onStop(g)} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100">Parar de acompanhar</Button>
                  ) : (
                    <Button variant="secondary" size="sm" disabled={busy || full} onClick={() => onFollow(g)}>Acompanhar</Button>
                  )}
                </td>
                <td className="px-1" onClick={(e) => e.stopPropagation()}><Menu items={menuFor(g)} label={`Opções de ${g.name}`} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100" /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

import { useRef } from 'react'
import { listTime } from '../../lib/relativeTime.js'
import { showPhone } from '../../lib/money.js'
import { displayTag, normalizeTag } from '../../utils/memberTagsStorage.js'
import { Menu } from '../common/Menu.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { groupsOf, ORIGIN, originOf, useWindowRows } from './useContacts.js'

export const phoneText = (m) => showPhone(m.phone) || 'Sem telefone'
/** Quem não tem nome vem com o número no lugar dele. */
export const nameOf = (m) => (!m.name || /^[\d\s()+-]+$/.test(m.name) ? 'Sem nome' : m.name)
const seen = (m, byTag) => listTime(byTag ? m.tagAppliedAt || m.lastActivity : m.lastActivity)

export function TagNames({ contact, colors, max = 2, className = '' }) {
  const all = [...(contact.crmTags || []).map((t) => ({ name: t, color: colors.get(String(t).toLowerCase()) })), ...(contact.tags || []).map((t) => ({ name: normalizeTag(t) === 'admin' ? 'Admin do grupo' : displayTag(t) }))]
  if (!all.length) return null
  return (
    <span className={`flex min-w-0 items-center gap-3 text-xs ${className}`} title={all.map((t) => t.name).join(', ')}>
      {all.slice(0, max).map((t) => (
        <span key={t.name} className="flex min-w-0 items-center gap-1.5">
          <i className="h-2 w-2 shrink-0 rounded-full border border-line" style={{ backgroundColor: t.color || 'var(--v-ink3)' }} aria-hidden />
          <span className="truncate">{t.name}</span>
        </span>
      ))}
      {all.length > max ? <span className="v-num text-ink3">+{all.length - max}</span> : null}
    </span>
  )
}

export function ContactsTable({ rows, selected, onToggle, onToggleAll, onOpen, menuFor, colors, byTagDate }) {
  const { ref, start, end, before, after } = useWindowRows(rows.length, 52)
  const all = rows.length > 0 && rows.every((r) => selected.has(r.id))
  const th = 'h-10 truncate px-3 text-left text-xs font-normal text-ink3'
  const wide = 'max-xl:hidden'
  const widest = 'max-[1439px]:hidden' // antes disso o telefone vai embaixo do nome
  return (
    <div className="-mx-3">
      <table className="w-full table-fixed">
        <colgroup>
          <col className="w-11" /><col /><col className={`w-[156px] ${widest}`} /><col className={`w-[120px] ${wide}`} /><col className={`w-[128px] ${wide}`} /><col className={`w-[110px] ${wide}`} /><col className="w-[196px]" /><col className="w-[112px]" /><col className="w-12" />
        </colgroup>
        <thead>
          <tr>
            <th className={th}><input type="checkbox" className="vg-checkbox align-middle" checked={all} ref={(el) => { if (el) el.indeterminate = !all && selected.size > 0 }} onChange={() => onToggleAll(all)} aria-label="Selecionar todos os contatos da lista" /></th>
            <th className={th}>Contato</th><th className={`${th} ${widest}`}>Telefone</th><th className={`${th} ${wide}`}>Origem</th><th className={`${th} ${wide}`}>Anúncio</th><th className={`${th} ${wide}`}>Grupos</th><th className={th}>Tags</th><th className={th}>{byTagDate ? 'Tag aplicada' : 'Última atividade'}</th><th><span className="sr-only">Ações</span></th>
          </tr>
        </thead>
        <tbody ref={ref}>
          {before ? <tr aria-hidden><td style={{ height: before }} /></tr> : null}
          {rows.slice(start, end).map((m) => {
            const on = selected.has(m.id)
            const groups = groupsOf(m)
            return (
              <tr key={m.id} onClick={() => onOpen(m)} className={`group h-[52px] cursor-pointer border-t border-line transition-colors ${on ? 'bg-sel' : 'hover:bg-s1'}`}>
                <td className="px-3" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="vg-checkbox align-middle" checked={on} onChange={() => onToggle(m)} aria-label={`Selecionar ${m.name || phoneText(m)}`} /></td>
                <td className="px-3">
                  <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(m) }} className="flex max-w-full items-center gap-3 text-left">
                    <UserAvatar name={nameOf(m) === 'Sem nome' ? '' : m.name} src={m.avatar} size="sm" className="!h-7 !w-7 !text-xs" autoFetch={false} />
                    <span className="min-w-0">
                      <span data-nome className="block truncate font-semibold">{nameOf(m)}</span>
                      <span className="v-num block truncate text-xs text-ink2 min-[1440px]:hidden">{phoneText(m)}</span>
                    </span>
                  </button>
                </td>
                <td className={`v-num truncate px-3 ${widest}`}>{phoneText(m)}</td>
                <td className={`truncate px-3 ${wide}`}>{ORIGIN[originOf(m)]}</td>
                <td className={`truncate px-3 text-ink2 ${wide}`} title={m.metaAttribution?.campaign || undefined}>{m.metaAttribution?.campaign || (m.metaAttribution?.hasAttribution ? 'Sem nome' : '')}</td>
                <td className={`truncate px-3 text-ink2 ${wide}`} title={groups.join(', ') || undefined}>{groups.length > 1 ? `${groups.length} grupos` : groups[0] || ''}</td>
                <td className="px-3"><TagNames contact={m} colors={colors} /></td>
                <td className="v-num truncate px-3 text-ink2">{seen(m, byTagDate)}</td>
                <td className="px-1" onClick={(e) => e.stopPropagation()}><Menu items={menuFor(m)} label={`Ações de ${m.name || phoneText(m)}`} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100" /></td>
              </tr>
            )
          })}
          {after ? <tr aria-hidden><td style={{ height: after }} /></tr> : null}
        </tbody>
      </table>
    </div>
  )
}

export function ContactsCards({ rows, selected, selecting, onToggle, onOpen, onHold, colors, byTagDate }) {
  const { ref, start, end, before, after } = useWindowRows(rows.length, 68)
  const timer = useRef(0)
  const held = useRef(false)
  const press = (m) => {
    held.current = false
    timer.current = setTimeout(() => {
      held.current = true
      navigator.vibrate?.(12)
      onHold(m)
    }, 450)
  }
  const cancel = () => clearTimeout(timer.current)
  return (
    <ul ref={ref} style={{ paddingTop: before, paddingBottom: after }} className="-mx-4">
      {rows.slice(start, end).map((m) => {
        const on = selected.has(m.id)
        return (
          <li key={m.id} className="h-[68px]">
            <button
              type="button"
              aria-pressed={selecting ? on : undefined}
              onPointerDown={() => press(m)}
              onPointerUp={cancel}
              onPointerLeave={cancel}
              onPointerCancel={cancel}
              onContextMenu={(e) => e.preventDefault()}
              onClick={() => {
                if (held.current) held.current = false
                else if (selecting) onToggle(m)
                else onOpen(m)
              }}
              className={`flex h-[68px] w-full select-none items-center gap-3 px-4 text-left active:bg-s1 ${on ? 'bg-sel' : ''}`}
            >
              {selecting ? <input type="checkbox" className="vg-checkbox pointer-events-none" checked={on} readOnly tabIndex={-1} aria-hidden /> : null}
              <UserAvatar name={nameOf(m) === 'Sem nome' ? '' : m.name} src={m.avatar} size="list" autoFetch={false} />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate text-base font-semibold leading-[22px]">{nameOf(m)}</span><span className="v-num shrink-0 text-xs text-ink3">{seen(m, byTagDate)}</span></span>
                <span className="flex items-center gap-3 text-ink2">
                  <span className="v-num flex-1 shrink-0 whitespace-nowrap">{phoneText(m)}{originOf(m) === 'group' ? ', só grupo' : ''}</span>
                  <TagNames contact={m} colors={colors} max={1} className="shrink" />
                </span>
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

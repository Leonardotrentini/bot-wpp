import { useMemo, useRef, useState } from 'react'
import { History, Minus, Search, Tag, UserCheck, UserX } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Menu } from '../common/Menu.jsx'
import { Modal } from '../common/Modal.jsx'
import { SelectionBar } from '../common/SelectionBar.jsx'
import { EmptyState, NoResults } from '../common/States.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { listTime } from '../../lib/relativeTime.js'
import { showPhone } from '../../lib/money.js'
import { displayTag, normalizeTag } from '../../utils/memberTagsStorage.js'
import { matches } from '../automations/GroupPicker.jsx'
import { plural } from '../automations/sendForm.js'
import { isAdmin, wouldGoInactive } from './groupConfig.js'
import { ParticipantHistory } from './ParticipantHistory.jsx'

const PAGE = 50
export const STATUS = { ativo: 'Ativo', inativo: 'Inativo', saiu: 'Saiu' }
const nameOf = (m) => (!m.name || /^[\d\s()+-]+$/.test(m.name) ? 'Sem nome' : m.name)
const phoneOf = (m) => showPhone(m.phone) || 'Sem telefone'
const FILTERS = [
  { value: 'todos', label: 'Todos', test: () => true },
  { value: 'ativos', label: 'Ativos', test: (m) => m.status === 'ativo' },
  { value: 'inativos', label: 'Inativos', test: (m) => m.status === 'inativo' },
  { value: 'admins', label: 'Administradores', test: isAdmin },
]

function TagList({ tags, max = 2 }) {
  const list = tags.map(displayTag)
  return list.length ? <span className="truncate text-xs text-ink2" title={list.join(', ')}>{list.slice(0, max).join(', ')}{list.length > max ? ` +${list.length - max}` : ''}</span> : null
}

/** Escolher tags para pôr ou tirar. `mode`: add | remove. */
function TagsModal({ mode, count, catalog, onApply, onClose }) {
  const [sel, setSel] = useState([])
  const [fresh, setFresh] = useState('')
  const adding = mode === 'add'
  const list = [...new Set([...sel, normalizeTag(adding ? fresh : '')])].filter(Boolean)
  const submit = (e) => {
    e?.preventDefault()
    if (list.length) onApply(list)
  }
  return (
    <Modal
      isOpen
      onClose={onClose}
      size="sm"
      title={adding ? `Pôr tag em ${plural(count, 'participante', 'participantes')}` : `Tirar tag de ${plural(count, 'participante', 'participantes')}`}
      footer={<><Button variant="ghost" onClick={onClose}>Cancelar</Button><Button onClick={submit} disabled={!list.length}>{adding ? 'Pôr tag' : 'Tirar tag'}</Button></>}
    >
      <p className="mb-3 text-sm text-ink2">As tags de participantes ficam salvas só neste navegador.</p>
      {catalog.map((t) => (
        <label key={t} className="flex min-h-10 cursor-pointer items-center gap-3 text-sm max-lg:min-h-11 max-lg:text-base">
          <input type="checkbox" className="vg-checkbox" checked={sel.includes(t)} onChange={() => setSel((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t]))} />
          {displayTag(t)}
        </label>
      ))}
      {!catalog.length && !adding ? <p className="text-sm text-ink2">Nenhum dos escolhidos tem tag.</p> : null}
      {adding ? <form onSubmit={submit} className="mt-3"><Input label="Nova tag" value={fresh} onChange={(e) => setFresh(e.target.value)} placeholder="Ex.: Lead quente" maxLength={40} /></form> : null}
    </Modal>
  )
}

/** Tags do grupo: ver e criar. */
export function GroupTagsModal({ catalog, onCreate, onClose }) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const submit = (e) => {
    e.preventDefault()
    const t = normalizeTag(name)
    if (!t) return setError('Escreva o nome da tag.')
    if (catalog.includes(t)) return setError('Essa tag já existe.')
    if (onCreate(t)) setName('')
  }
  return (
    <Modal isOpen onClose={onClose} title="Tags do grupo" size="sm">
      <p className="mb-4 text-sm text-ink2">Salvo só neste navegador. Para usar uma tag, marque participantes e toque em Pôr tag.</p>
      <form onSubmit={submit} className="flex items-start gap-2" noValidate>
        <div className="flex-1"><Input aria-label="Nova tag" placeholder="Nova tag" value={name} error={error} maxLength={40} onChange={(e) => { setName(e.target.value); setError('') }} /></div>
        <Button type="submit">Criar</Button>
      </form>
      <ul className="mt-3">
        {catalog.map((t) => <li key={t} className="flex min-h-10 items-center border-b border-line text-sm last:border-0">{displayTag(t)}</li>)}
      </ul>
      {catalog.length ? null : <p className="py-3 text-sm text-ink2">Nenhuma tag ainda.</p>}
    </Modal>
  )
}

export function Participants({ groupId, members, rule, catalog, filter, setFilter, busy, syncing, onSync, onStatus, onAddTags, onRemoveTags }) {
  const phone = useMobileLayout()
  const [q, setQ] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [sel, setSel] = useState(() => new Set())
  const [selecting, setSelecting] = useState(false)
  const [tagging, setTagging] = useState(null)
  const [openId, setOpenId] = useState(null)
  const timer = useRef(0)
  const held = useRef(false)
  const [now] = useState(() => Date.now())
  const filters = useMemo(() => (rule.enabled ? [...FILTERS, { value: 'regra', label: 'Vão ficar inativos', test: (m) => wouldGoInactive(m, rule, now) }] : FILTERS), [rule, now])
  const test = (filters.find((f) => f.value === filter) || filters[0]).test
  const digits = q.replace(/\D/g, '')
  const rows = useMemo(
    () => members.filter((m) => test(m) && (!q.trim() || matches(m.name, q) || (digits && String(m.phone || '').replace(/\D/g, '').includes(digits)))),
    [members, test, q, digits],
  )
  const picked = members.filter((m) => sel.has(m.id))
  const open = members.find((m) => m.id === openId)
  if (!members.length) {
    return <EmptyState title="Sem participantes carregados." action={<Button onClick={onSync} loading={syncing}>Sincronizar</Button>}>Busque a lista de novo no WhatsApp.</EmptyState>
  }
  const clear = () => {
    setSel(new Set())
    setSelecting(false)
  }
  const toggle = (m) =>
    setSel((s) => {
      const n = new Set(s)
      if (!n.delete(m.id)) n.add(m.id)
      return n
    })
  const all = rows.length > 0 && rows.every((m) => sel.has(m.id))
  const toggleAll = () => setSel((s) => (all ? new Set([...s].filter((id) => !rows.some((m) => m.id === id))) : new Set([...s, ...rows.map((m) => m.id)])))
  const change = async (list, status) => {
    if (await onStatus(list, status)) clear()
  }
  const menuFor = (m) => [
    { label: 'Histórico de mensagens', icon: History, onSelect: () => setOpenId(m.id) },
    m.status === 'inativo' && { label: 'Marcar como ativo', icon: UserCheck, disabled: busy, onSelect: () => change([m], 'ativo') },
    m.status === 'ativo' && { label: 'Marcar como inativo', icon: UserX, disabled: busy, onSelect: () => change([m], 'inativo') },
    { label: 'Pôr tag', icon: Tag, onSelect: () => setTagging({ mode: 'add', list: [m] }) },
    m.localTags.length > 0 && { label: 'Tirar tag', icon: Minus, onSelect: () => setTagging({ mode: 'remove', list: [m] }) },
  ]
  const press = (m) => {
    held.current = false
    timer.current = setTimeout(() => {
      held.current = true
      setSelecting(true)
      setSel((s) => new Set(s).add(m.id))
    }, 450)
  }
  const cancel = () => clearTimeout(timer.current)
  const visible = rows.slice(0, shown)
  const th = 'h-10 truncate px-3 text-left text-xs font-normal text-ink3'
  return (
    <div className="flex flex-1 flex-col pt-3">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <div className="w-72 max-lg:w-full"><Input icon={Search} type="search" aria-label="Buscar participante" placeholder="Nome ou telefone" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE) }} /></div>
        <Segmented label="Mostrar" options={filters} value={filter} onChange={(v) => { setFilter(v); setShown(PAGE) }} />
        <span className="ml-auto text-sm text-ink2 max-lg:ml-0" aria-live="polite">{plural(rows.length, 'participante', 'participantes')}</span>
        {phone && rows.length ? <Button variant="ghost" size="sm" className="ml-auto" onClick={() => (selecting ? toggleAll() : setSelecting(true))}>{selecting ? (all ? 'Desmarcar todos' : 'Marcar todos') : 'Selecionar'}</Button> : null}
      </div>
      {!rows.length ? (
        <NoResults title="Nenhum participante com esses filtros." onClear={() => { setQ(''); setFilter('todos') }} />
      ) : phone ? (
        <ul className="-mx-4">
          {visible.map((m) => {
            const on = sel.has(m.id)
            return (
              <li key={m.id} className={`flex items-center ${selecting ? 'pr-4' : 'pr-0.5'} ${on ? 'bg-sel' : ''}`}>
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
                    else if (selecting) toggle(m)
                    else setOpenId(m.id)
                  }}
                  className="flex min-h-[68px] min-w-0 flex-1 select-none items-center gap-3 py-2 pl-4 text-left"
                >
                  {selecting ? <input type="checkbox" className="vg-checkbox pointer-events-none" checked={on} readOnly tabIndex={-1} aria-hidden /> : null}
                  <UserAvatar name={nameOf(m) === 'Sem nome' ? '' : m.name} src={m.avatar} size="list" autoFetch={false} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-3"><span className="min-w-0 flex-1 truncate text-base font-semibold leading-[22px]">{nameOf(m)}</span><span className="v-num shrink-0 text-xs text-ink3">{listTime(m.lastActivity)}</span></span>
                    <span className="v-num block truncate text-sm text-ink2">{phoneOf(m)}</span>
                    <span className="flex items-center gap-2 text-xs text-ink3">{STATUS[m.status] || 'Ativo'}{isAdmin(m) ? ', administrador' : ''}<TagList tags={m.localTags} max={1} /></span>
                  </span>
                </button>
                {selecting ? null : <Menu label={`Opções de ${nameOf(m)}`} title={nameOf(m)} items={menuFor(m)} />}
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="-mx-3">
          <table className="w-full table-fixed text-sm">
            <colgroup><col className="w-11" /><col /><col className="w-40" /><col className="w-28" /><col className="w-32 max-xl:hidden" /><col className="w-44 max-xl:hidden" /><col className="w-14" /></colgroup>
            <thead>
              <tr>
                <th className={th}><input type="checkbox" className="vg-checkbox align-middle" checked={all} ref={(el) => { if (el) el.indeterminate = !all && sel.size > 0 }} onChange={toggleAll} aria-label="Selecionar todos os participantes da lista" /></th>
                <th className={th}>Participante</th><th className={th}>Telefone</th><th className={th}>Situação</th><th className={`${th} max-xl:hidden`}>Última atividade</th><th className={`${th} max-xl:hidden`}>Tags</th><th><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((m) => {
                const on = sel.has(m.id)
                return (
                  <tr key={m.id} onClick={() => setOpenId(m.id)} className={`group h-[46px] cursor-pointer border-t border-line transition-colors ${on ? 'bg-sel' : 'hover:bg-s1'}`}>
                    <td className="px-3" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="vg-checkbox align-middle" checked={on} onChange={() => toggle(m)} aria-label={`Selecionar ${nameOf(m) === 'Sem nome' ? phoneOf(m) : m.name}`} /></td>
                    <td className="px-3">
                      <button type="button" onClick={(e) => { e.stopPropagation(); setOpenId(m.id) }} className="flex max-w-full items-center gap-3 text-left">
                        <UserAvatar name={nameOf(m) === 'Sem nome' ? '' : m.name} src={m.avatar} size="sm" className="!h-7 !w-7 !text-xs" autoFetch={false} />
                        <span data-nome className="truncate font-semibold">{nameOf(m)}</span>
                        {isAdmin(m) ? <span className="shrink-0 text-xs text-ink3">Administrador</span> : null}
                      </button>
                    </td>
                    <td className="v-num truncate px-3">{phoneOf(m)}</td>
                    <td className={`truncate px-3 ${m.status === 'ativo' ? '' : 'text-ink3'}`}>{STATUS[m.status] || 'Ativo'}</td>
                    <td className="v-num truncate px-3 text-ink2 max-xl:hidden">{listTime(m.lastActivity)}</td>
                    <td className="px-3 max-xl:hidden"><span className="flex"><TagList tags={m.localTags} /></span></td>
                    <td className="px-1" onClick={(e) => e.stopPropagation()}><Menu items={menuFor(m)} label={`Opções de ${nameOf(m)}`} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100" /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown ? <Button variant="ghost" className="mt-2 w-full" onClick={() => setShown(shown + PAGE)}>Ver mais {Math.min(PAGE, rows.length - shown)}</Button> : null}

      <div className="flex-1" />
      <SelectionBar count={picked.length} onClear={clear}>
        {phone ? (
          <>
            <IconButton icon={UserCheck} label="Marcar como ativo" disabled={busy} onClick={() => change(picked, 'ativo')} />
            <IconButton icon={UserX} label="Marcar como inativo" disabled={busy} onClick={() => change(picked, 'inativo')} />
            <IconButton icon={Tag} label="Pôr tag" onClick={() => setTagging({ mode: 'add', list: picked })} />
            <IconButton icon={Minus} label="Tirar tag" onClick={() => setTagging({ mode: 'remove', list: picked })} />
          </>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => change(picked, 'ativo')}><UserCheck size={18} strokeWidth={1.6} aria-hidden />Ativo</Button>
            <Button variant="ghost" disabled={busy} onClick={() => change(picked, 'inativo')}><UserX size={18} strokeWidth={1.6} aria-hidden />Inativo</Button>
            <Button variant="ghost" onClick={() => setTagging({ mode: 'add', list: picked })}><Tag size={18} strokeWidth={1.6} aria-hidden />Pôr tag</Button>
            <Button variant="ghost" onClick={() => setTagging({ mode: 'remove', list: picked })}><Minus size={18} strokeWidth={1.6} aria-hidden />Tirar tag</Button>
          </>
        )}
      </SelectionBar>
      {tagging ? (
        <TagsModal
          mode={tagging.mode}
          count={tagging.list.length}
          catalog={tagging.mode === 'add' ? catalog : [...new Set(tagging.list.flatMap((m) => m.localTags))].sort()}
          onClose={() => setTagging(null)}
          onApply={(tags) => {
            const ids = tagging.list.map((m) => m.id)
            if (tagging.mode === 'add' ? onAddTags(ids, tags) : onRemoveTags(ids, tags)) {
              setTagging(null)
              clear()
            }
          }}
        />
      ) : null}
      {open ? <ParticipantHistory groupId={groupId} member={open} statusText={STATUS[open.status] || 'Ativo'} onClose={() => setOpenId(null)} /> : null}
    </div>
  )
}

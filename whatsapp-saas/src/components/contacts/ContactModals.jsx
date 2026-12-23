import { Check, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { fullDate } from '../../lib/relativeTime.js'
import { displayTag, normalizeTag } from '../../utils/memberTagsStorage.js'
import { Button, IconButton } from '../common/Button.jsx'
import { DateRangeCalendar } from '../common/DateRangeCalendar.jsx'
import { FiltersModal } from '../common/FiltersModal.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Select } from '../common/Select.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { nameOf, phoneText } from './ContactsList.jsx'
import { countFilters, groupsOf, NO_FILTERS, ORIGIN, originOf, PERIODS, periodDates } from './useContacts.js'

const LOCAL_NOTE = 'Estas tags organizam só esta lista, neste navegador. As tags das conversas ficam em Conversas.'

export function ContactFilters({ value, groups, crmTags, listTags, onApply, onClose }) {
  const [f, setF] = useState(value)
  const set = (patch) => setF((x) => ({ ...x, ...patch }))
  const names = new Set(crmTags.map((t) => normalizeTag(t.name)))
  return (
    <FiltersModal isOpen onClose={onClose} active={countFilters(f) > 0} onClear={() => setF({ ...NO_FILTERS, origin: value.origin })} onApply={() => onApply(f)} applyDisabled={f.period === 'custom' && !f.from} applyLabel="Ver contatos">
        <Select label="Tag" value={f.tag} onChange={(e) => set({ tag: e.target.value })}>
          <option value="">Qualquer tag</option>
          {crmTags.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
          {listTags.filter((t) => !names.has(t)).map((t) => <option key={t} value={t}>{`${displayTag(t)} (só desta lista)`}</option>)}
        </Select>
        <Select label="Grupo" value={f.groupId} onChange={(e) => set({ groupId: e.target.value })}>
          <option value="">Todos os grupos</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </Select>
        <Select label="Período" value={f.period} onChange={(e) => set({ period: e.target.value, from: '', to: '' })}>
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </Select>
        {f.period === 'custom' ? <DateRangeCalendar bare start={f.from} end={f.to} onChange={({ start, end }) => set({ from: start, to: end })} /> : null}
        {f.tag && periodDates(f).from ? <p className="text-ink2">O período conta a data em que a tag foi aplicada.</p> : null}
        <Toggle label="Só grupos ativos" checked={f.activeOnly} onChange={(activeOnly) => set({ activeOnly })} />
        <Toggle label="Ver arquivados" checked={f.archived} onChange={(archived) => set({ archived })} />
    </FiltersModal>
  )
}

/** Marca os contatos escolhidos com uma tag da lista. */
export function ApplyTagModal({ count, tags, onApply, onClose }) {
  const [name, setName] = useState('')
  const norm = normalizeTag(name)
  const go = (t) => {
    onApply(t)
    onClose()
  }
  return (
    <Modal isOpen onClose={onClose} title={count === 1 ? 'Pôr tag neste contato' : `Pôr tag em ${count} contatos`} size="sm">
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (norm && norm !== 'admin') go(norm) }}>
        <Input label="Nova tag" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
        <Button type="submit" variant="secondary" disabled={!norm || norm === 'admin'}><Plus size={18} strokeWidth={1.6} />Pôr</Button>
      </form>
      {tags.length ? (
        <ul className="mt-4">
          {tags.map((t) => <li key={t} className="border-t border-line first:border-t-0"><button type="button" onClick={() => go(t)} className="flex min-h-11 w-full items-center gap-2 text-left hover:text-go"><i className="h-2 w-2 rounded-full bg-ink3" aria-hidden />{displayTag(t)}</button></li>)}
        </ul>
      ) : null}
      <p className="mt-3 text-xs text-ink3">{LOCAL_NOTE}</p>
    </Modal>
  )
}

export function ManageTagsModal({ tags, onCreate, onRename, onDelete, onClose }) {
  const [name, setName] = useState('')
  const [edit, setEdit] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [error, setError] = useState('')
  const norm = normalizeTag(name)
  const check = (t, old) => (!t ? 'Digite um nome.' : t === 'admin' ? 'Admin é um nome do WhatsApp. Escolha outro.' : t !== old && tags.includes(t) ? 'Já existe uma tag com esse nome.' : '')
  const create = (e) => {
    e.preventDefault()
    const bad = check(norm)
    setError(bad)
    if (bad) return
    onCreate(norm)
    setName('')
  }
  const save = () => {
    const next = normalizeTag(edit.name)
    const bad = check(next, edit.tag)
    if (bad) return setEdit({ ...edit, error: bad })
    onRename(edit.tag, next)
    setEdit(null)
  }
  return (
    <>
      <Modal isOpen={!removing} onClose={onClose} title="Tags desta lista" size="sm">
        <p className="mb-4 text-ink2">{LOCAL_NOTE}</p>
        <form onSubmit={create} className="flex items-start gap-2">
          <Input value={name} onChange={(e) => { setName(e.target.value); setError('') }} placeholder="Nova tag" aria-label="Nova tag" maxLength={40} error={error} />
          <Button type="submit" variant="secondary">Criar</Button>
        </form>
        <ul className="mt-3">
          {tags.map((t) => (
            <li key={t} className="flex min-h-11 items-center gap-1 border-t border-line">
              {edit?.tag === t ? (
                <>
                  <span className="min-w-0 flex-1 py-1.5"><Input autoFocus value={edit.name} aria-label={`Novo nome de ${displayTag(t)}`} error={edit.error} onChange={(e) => setEdit({ ...edit, name: e.target.value, error: '' })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } if (e.key === 'Escape') { e.stopPropagation(); setEdit(null) } }} /></span>
                  <IconButton icon={Check} size={18} label="Salvar nome" onClick={save} /><IconButton icon={X} size={18} label="Cancelar" onClick={() => setEdit(null)} />
                </>
              ) : (
                <>
                  <i className="mr-1.5 h-2 w-2 rounded-full bg-ink3" aria-hidden /><span className="min-w-0 flex-1 truncate">{displayTag(t)}</span>
                  <IconButton icon={Pencil} size={18} label={`Renomear ${displayTag(t)}`} onClick={() => setEdit({ tag: t, name: displayTag(t) })} /><IconButton icon={Trash2} size={18} label={`Excluir ${displayTag(t)}`} onClick={() => setRemoving(t)} />
                </>
              )}
            </li>
          ))}
          {!tags.length ? <li className="py-3 text-ink2">Nenhuma tag nesta lista ainda.</li> : null}
        </ul>
      </Modal>
      <ConfirmModal isOpen={Boolean(removing)} onClose={() => setRemoving(null)} onConfirm={() => { onDelete(removing); setRemoving(null) }} title="Excluir tag?" confirmLabel="Excluir tag" message={<>A tag <b className="font-semibold text-ink">{displayTag(removing)}</b> sai de todos os contatos desta lista. As tags das conversas não mudam.</>} />
    </>
  )
}

const adText = (a) => (!a?.hasAttribution ? (a?.qualifiedSentToMeta ? 'Qualificação enviada aos anúncios' : '') : `${a.campaign || 'Campanha sem nome'}${a.source === 'lp' ? ', pelo site' : a.source === 'both' ? ', pelo anúncio e pelo site' : ', direto do anúncio'}`)
const adState = (a) => (a?.campaignComputed ? 'A campanha já contou este contato como qualificado.' : a?.hasAttribution ? 'Ainda não foi marcado como qualificado.' : '')

/** Tudo o que a lista sabe do contato, inclusive o que não cabe no celular. */
export function ContactDetails({ contact: m, actions, onRemoveTag, onClose }) {
  const groups = groupsOf(m)
  const rows = [
    ['Telefone', phoneText(m)],
    ['Origem', ORIGIN[originOf(m)]],
    groups.length ? ['Grupos', groups.join(', ')] : null,
    adText(m.metaAttribution) ? ['Anúncio', <>{adText(m.metaAttribution)}{adState(m.metaAttribution) ? <span className="block text-xs text-ink3">{adState(m.metaAttribution)}</span> : null}</>] : null,
    m.crmTags?.length ? ['Tags', m.crmTags.join(', ')] : null,
    m.lastActivity ? ['Última atividade', fullDate(m.lastActivity)] : null,
  ].filter(Boolean)
  return (
    <Modal isOpen onClose={onClose} title={nameOf(m)} size="sm" footer={actions}>
      <dl>
        {rows.map(([k, v]) => <div key={k} className="flex gap-4 border-t border-line py-2.5 first:border-t-0 max-lg:text-base"><dt className="w-[112px] shrink-0 text-ink2">{k}</dt><dd className="min-w-0 flex-1 break-words">{v}</dd></div>)}
        {m.tags?.length ? (
          <div className="flex gap-4 border-t border-line py-2.5"><dt className="w-[112px] shrink-0 text-ink2">Tags da lista</dt>
            <dd className="flex min-w-0 flex-1 flex-wrap gap-1.5">
              {m.tags.map((t) => normalizeTag(t) === 'admin' ? <span key={t}>Admin do grupo</span> : (
                <span key={t} className="flex h-8 items-center rounded-lg border border-line pl-2.5 text-xs max-lg:h-11 max-lg:text-sm">{displayTag(t)}<button type="button" aria-label={`Tirar a tag ${displayTag(t)}`} onClick={() => onRemoveTag(m, t)} className="grid h-full w-8 place-items-center text-ink3 hover:text-ink max-lg:w-11"><X size={14} /></button></span>
              ))}
            </dd>
          </div>
        ) : null}
      </dl>
    </Modal>
  )
}

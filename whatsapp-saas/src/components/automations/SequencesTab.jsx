import { useState } from 'react'
import { ChevronRight, ListOrdered, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Menu } from '../common/Menu.jsx'
import { Modal } from '../common/Modal.jsx'
import { EmptyState, ErrorState, NoResults } from '../common/States.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { SectionTitle } from '../layout/Page.jsx'
import { matches } from './GroupPicker.jsx'
import { RowsSkeleton, SendRow, sendState } from './SendRow.jsx'
import { errText, failedGroups, plural, sendSentence } from './sendForm.js'

const itemsOf = (sends, id) => (sends.data || []).filter((a) => a.cadenceId === id)
const firstTime = (a) => (a.frequency === 'once' ? a.scheduledAt || '' : `9${a.timeOfDay || ''}`)

/** Nome de uma sequência, nova ou renomeada. */
export function NameModal({ open, initial = '', title, action, onClose, onSave }) {
  return (
    <Modal isOpen={open} onClose={onClose} title={title} size="sm">
      <NameForm key={String(open)} initial={initial} action={action} onClose={onClose} onSave={onSave} />
    </Modal>
  )
}
function NameForm({ initial, action, onClose, onSave }) {
  const [name, setName] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (!name.trim()) return setError('Dê um nome para a sequência.')
    setSaving(true)
    try {
      await onSave(name.trim())
    } catch (err) {
      setError(errText(err, 'Não deu para salvar.'))
      setSaving(false)
    }
  }
  return (
    <form onSubmit={submit} noValidate>
      <Input label="Nome" data-autofocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Semana de lançamento" maxLength={80} error={error} />
      <div className="mt-5 flex justify-end gap-2 max-lg:[&>button]:flex-1">
        <Button variant="ghost" onClick={onClose} disabled={saving}>Cancelar</Button>
        <Button type="submit" loading={saving}>{action}</Button>
      </div>
    </form>
  )
}

export function SequencesTab({ cadences, sends, failures, busyId, onNew, onOpen, onToggleAll, onRename, onDelete, rowActions }) {
  if (cadences.error && !cadences.data) return <ErrorState title="Não deu para carregar as sequências" onRetry={cadences.reload} />
  if (!cadences.data) return <div className="pt-3"><RowsSkeleton /></div>
  const known = new Set(cadences.data.map((c) => c.id))
  const loose = (sends.data || []).filter((a) => a.status !== 'concluida' && !known.has(a.cadenceId))
  return (
    <div className="pt-3">
      {cadences.data.length ? (
        <ul className="lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-s1">
          {cadences.data.map((c, i) => {
            const items = itemsOf(sends, c.id)
            const on = c.status === 'ativa' && items.length > 0
            const next = items.filter((a) => a.status === 'ativa' && a.nextRunAt).sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))[0]
            const paused = items.filter((a) => a.status === 'pausada').length
            const order = [...items].sort((a, b) => firstTime(a).localeCompare(firstTime(b))).map((a) => a.name).join(', ')
            const text = !sends.data ? '' : !items.length ? 'Vazia' : !on ? 'Pausada' : next ? sendState(next).text : 'Tudo enviado'
            return (
              <li key={c.id} className={`flex items-center gap-3 pl-4 pr-1.5 transition-colors duration-[120ms] max-lg:gap-1 max-lg:px-0 lg:hover:bg-s2 ${i ? 'border-t border-line' : ''}`}>
                <button type="button" onClick={() => onOpen(c)} className="flex min-h-16 min-w-0 flex-1 items-center gap-4 py-2.5 text-left focus-visible:-outline-offset-2">
                  <ListOrdered size={20} strokeWidth={1.5} className="shrink-0 text-ink2 max-lg:hidden" aria-hidden />
                  <span className="min-w-0 flex-1 lg:max-w-[440px]">
                    <span className="block truncate text-sm font-semibold leading-5 max-lg:text-[15px]">{c.name}</span>
                    <span className="block text-sm leading-5 text-ink2">
                      {sends.data ? plural(items.length, 'envio', 'envios') : 'Envios não carregados'}{on && paused ? `, ${plural(paused, 'pausado', 'pausados')}` : ''}
                      <span className="lg:hidden">{text ? `, ${text.toLowerCase()}` : ''}</span>
                    </span>
                    {order ? <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-ink3 lg:hidden">{order}</span> : null}
                  </span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-[18px] text-ink3 max-lg:hidden">{order}</span>
                  <span className={`w-[190px] shrink-0 text-right text-sm max-lg:hidden ${on && next ? 'text-ink' : 'text-ink3'}`}>{text}</span>
                </button>
                {items.length ? (
                  <span className="grid h-11 shrink-0 place-items-center lg:pl-1">
                    <Toggle checked={on} disabled={busyId === c.id} onChange={(v) => onToggleAll(c, v)} ariaLabel={`Sequência ${c.name}: ${on ? 'ligada' : 'pausada'}`} />
                  </span>
                ) : null}
                <Menu
                  label={`Opções de ${c.name}`}
                  title={c.name}
                  className="max-lg:-mr-2.5"
                  items={[
                    { label: 'Abrir', icon: ChevronRight, onSelect: () => onOpen(c) },
                    { label: 'Renomear', icon: Pencil, onSelect: () => onRename(c) },
                    { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => onDelete(c) },
                  ]}
                />
              </li>
            )
          })}
        </ul>
      ) : (
        <EmptyState title="Nenhuma sequência" action={<Button onClick={onNew}>Nova sequência</Button>}>Junte vários envios em ordem, por dia ou campanha.</EmptyState>
      )}
      {sends.error && !sends.data ? <ErrorState title="Não deu para carregar os envios" onRetry={sends.reload} /> : null}
      {loose.length ? (
        <section aria-label="Sem sequência" className="mt-9">
          <SectionTitle>Sem sequência</SectionTitle>
          <ul className="lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-s1">
            {loose.map((a, i) => <SendRow key={a.id} item={a} first={!i} failed={failedGroups(a, failures.data || [])} busy={busyId === a.id} {...rowActions} />)}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

/** Envios de uma sequência, na ordem do horário. */
export function SequenceDetail({ cadence, cadences, sends, failures, busyId, rowActions, onToggleAll, onAddNew, onAddExisting, onDetach }) {
  const [picking, setPicking] = useState(false)
  if (cadences.error && !cadence) return <ErrorState title="Não deu para carregar a sequência" onRetry={cadences.reload} />
  if (sends.error && !sends.data) return <ErrorState title="Não deu para carregar os envios" onRetry={sends.reload} />
  if (!cadence || !sends.data) return <RowsSkeleton />
  const items = itemsOf(sends, cadence.id).sort((a, b) => firstTime(a).localeCompare(firstTime(b)))
  const on = cadence.status === 'ativa' && items.length > 0
  const others = sends.data.filter((a) => a.cadenceId !== cadence.id && a.status !== 'concluida')
  const add = (
    <div className="flex flex-wrap gap-2">
      <Button variant={items.length ? 'secondary' : 'primary'} onClick={onAddNew}><Plus size={18} strokeWidth={1.8} aria-hidden /> Novo envio</Button>
      {others.length ? <Button variant="secondary" onClick={() => setPicking(true)}>Usar um que já existe</Button> : null}
    </div>
  )
  return (
    <div className="pt-1">
      {items.length ? (
        <>
          <div className="mb-5"><Toggle checked={on} disabled={busyId === cadence.id} onChange={(v) => onToggleAll(cadence, v)} label={on ? 'Ligada: os envios saem no horário' : 'Pausada: nenhum envio sai'} /></div>
          <ol className="mb-4 lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-s1">
            {items.map((a, i) => <SendRow key={a.id} item={a} first={!i} held={cadence.status === 'pausada'} failed={failedGroups(a, failures.data || [])} busy={busyId === a.id} {...rowActions} onDetach={onDetach} />)}
          </ol>
          {add}
          <p className="mt-4 text-xs text-ink3">Horário de São Paulo.</p>
        </>
      ) : (
        <EmptyState title="Sequência vazia" action={add}>Adicione o primeiro envio desta sequência.</EmptyState>
      )}
      <Modal isOpen={picking} onClose={() => setPicking(false)} title="Usar envio que já existe">
        <ExistingPicker
          items={others}
          names={Object.fromEntries((cadences.data || []).map((c) => [c.id, c.name]))}
          onCancel={() => setPicking(false)}
          onAdd={async (ids) => {
            await onAddExisting(ids)
            setPicking(false)
          }}
        />
      </Modal>
    </div>
  )
}

function ExistingPicker({ items, names, onAdd, onCancel }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const shown = items.filter((a) => matches(a.name, q))
  async function add() {
    setSaving(true)
    setError('')
    try {
      await onAdd(sel)
    } catch (err) {
      setError(errText(err, 'Não deu para adicionar.'))
      setSaving(false)
    }
  }
  return (
    <div>
      {items.length > 6 ? <Input icon={Search} type="search" aria-label="Buscar envio" placeholder="Buscar envio" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
      <ul className="mt-2">
        {shown.map((a) => (
          <li key={a.id} className="border-b border-line last:border-0">
            <label className="flex min-h-14 cursor-pointer items-center gap-3 py-2">
              <input type="checkbox" className="vg-checkbox" checked={sel.includes(a.id)} onChange={() => setSel((s) => (s.includes(a.id) ? s.filter((x) => x !== a.id) : [...s, a.id]))} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{a.name}</span>
                <span className="block text-sm text-ink2">{sendSentence(a)}</span>
                {names[a.cadenceId] ? <span className="block text-xs text-ink3">Sai da sequência {names[a.cadenceId]}</span> : null}
              </span>
            </label>
          </li>
        ))}
      </ul>
      {shown.length ? null : <NoResults title={`Nenhum envio com "${q}".`} onClear={() => setQ('')} className="!py-8" />}
      {error ? <p role="alert" className="mt-2 text-sm text-err">{error}</p> : null}
      <div className="sticky bottom-0 -mx-5 -mb-5 mt-3 flex justify-end gap-2 border-t border-line bg-s3 px-5 py-3.5 max-lg:-mx-[18px] max-lg:px-[18px] max-lg:[&>button]:flex-1">
        <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancelar</Button>
        <Button onClick={add} disabled={!sel.length} loading={saving}>{sel.length ? `Adicionar ${plural(sel.length, 'envio', 'envios')}` : 'Adicionar'}</Button>
      </div>
    </div>
  )
}

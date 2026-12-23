import { useMemo, useState } from 'react'
import { ArrowLeft, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { FieldLabel } from '../common/Field.jsx'
import { Input } from '../common/Input.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { contactHasTag, tagNameKey } from '../../lib/crmTags.js'

const COLORS = [
  ['#22c55e', 'verde'],
  ['#3b82f6', 'azul'],
  ['#a855f7', 'roxo'],
  ['#ec4899', 'rosa'],
  ['#ef4444', 'vermelho'],
  ['#f97316', 'laranja'],
  ['#eab308', 'amarelo'],
  ['#94a3b8', 'cinza'],
]
export const TagDot = ({ color }) => <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: color || 'var(--v-ink3)' }} aria-hidden />

function ColorPicker({ value, onChange }) {
  const custom = !COLORS.some(([c]) => c === value)
  return (
    <div>
      <FieldLabel>Cor</FieldLabel>
      <div role="radiogroup" aria-label="Cor da tag" className="flex flex-wrap items-center gap-1">
        {[...COLORS, ...(custom ? [[value, 'cor atual']] : [])].map(([color, name]) => (
          <button key={color} type="button" role="radio" aria-checked={value === color} aria-label={name} title={name} onClick={() => onChange(color)} className={`grid h-9 w-9 place-items-center rounded-lg max-lg:h-11 max-lg:w-11 ${value === color ? 'bg-sel shadow-[inset_0_0_0_1px_var(--v-go)]' : 'hover:bg-s2'}`}>
            <i className="h-4 w-4 rounded-full" style={{ background: color }} />
          </button>
        ))}
      </div>
    </div>
  )
}

/** Tags do contato: marcar, criar na hora e, em outro passo, editar ou excluir da conta. */
export function TagDialog({ open, onClose, contact, tags, busyIds, onToggle, onCreate, onUpdate, onDelete }) {
  const phone = useMobileLayout()
  const [view, setView] = useState('pick') // pick | manage | edit
  const [query, setQuery] = useState('')
  const [form, setForm] = useState(null)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(null)
  const term = query.trim()
  const rows = useMemo(() => tags.filter((t) => t.name.toLowerCase().includes(term.toLowerCase())), [tags, term])
  const exact = tags.some((t) => tagNameKey(t.name) === tagNameKey(term))

  const close = () => {
    setView('pick')
    setQuery('')
    setForm(null)
    onClose()
  }
  const run = async (fn) => {
    setSaving(true)
    try {
      return await fn()
    } finally {
      setSaving(false)
    }
  }
  const saveForm = async () => {
    const name = form.name.trim()
    if (!name) return
    if (await run(() => (form.id ? onUpdate(form.id, { name, color: form.color }) : onCreate({ name, color: form.color })))) {
      setView(form.id ? 'manage' : 'pick')
      setQuery('')
      setForm(null)
    }
  }

  return (
    <>
      <Modal
        isOpen={open}
        onClose={close}
        size="sm"
        dismissible={!saving}
        title={view === 'edit' ? (form?.id ? 'Editar tag' : 'Nova tag') : view === 'manage' ? 'Gerenciar tags' : 'Tags do contato'}
        footer={
          view === 'edit' ? (
            <>
              <Button variant="ghost" disabled={saving} onClick={() => setView(form?.id ? 'manage' : 'pick')}>
                Voltar
              </Button>
              <Button loading={saving} disabled={!form?.name.trim()} onClick={saveForm}>
                {saving ? 'Salvando' : form?.id ? 'Salvar' : 'Criar e marcar'}
              </Button>
            </>
          ) : null
        }
      >
        {view === 'edit' ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              saveForm()
            }}
          >
            <Input label="Nome" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-autofocus />
            <ColorPicker value={form.color} onChange={(color) => setForm({ ...form, color })} />
            {form.id ? <p className="text-sm text-ink3">Muda em todos os contatos com esta tag.</p> : null}
          </form>
        ) : (
          <>
            <Input icon={Search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={view === 'pick' ? 'Buscar ou criar' : 'Buscar'} aria-label="Buscar tag" data-autofocus={phone ? undefined : ''} />
            <div className="vg-scrollbar -mx-2 mt-2 max-h-[min(46dvh,360px)] overflow-y-auto">
              {rows.map((t) => {
                const on = contactHasTag(contact?.tags, t)
                if (view === 'manage') {
                  return (
                    <div key={t.id} className="flex min-h-11 items-center gap-2.5 rounded-lg pl-2 hover:bg-s2">
                      <TagDot color={t.color} />
                      <span className="min-w-0 flex-1 truncate text-sm text-ink">{t.name}</span>
                      <IconButton
                        icon={Pencil}
                        label={`Editar ${t.name}`}
                        onClick={() => {
                          setForm({ id: t.id, name: t.name, color: t.color || COLORS[0][0] })
                          setView('edit')
                        }}
                      />
                      <IconButton icon={Trash2} label={`Excluir ${t.name}`} onClick={() => setRemoving(t)} />
                    </div>
                  )
                }
                return (
                  <button key={t.id} type="button" role="checkbox" aria-checked={on} disabled={busyIds.has(t.id)} onClick={() => onToggle(t)} className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 text-left hover:bg-s2 disabled:opacity-60 max-lg:min-h-12">
                    <input type="checkbox" className="vg-checkbox pointer-events-none" checked={on} readOnly tabIndex={-1} aria-hidden />
                    <TagDot color={t.color} />
                    <span className={`min-w-0 flex-1 truncate text-sm text-ink max-lg:text-base ${on ? 'font-semibold' : ''}`}>{t.name}</span>
                  </button>
                )
              })}
              {rows.length ? null : <p className="px-2 py-4 text-sm text-ink2">{term ? `Nenhuma tag com "${term}".` : 'Nenhuma tag ainda.'}</p>}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
              {view === 'pick' ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={Boolean(term) && exact}
                    onClick={() => {
                      setForm({ name: term, color: COLORS[0][0] })
                      setView('edit')
                    }}
                  >
                    <Plus size={16} strokeWidth={1.6} aria-hidden />
                    <span className="max-w-40 truncate">{term && !exact ? `Criar "${term}"` : 'Nova tag'}</span>
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setView('manage')}>
                    Gerenciar tags
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setView('pick')}>
                  <ArrowLeft size={16} strokeWidth={1.6} aria-hidden /> Voltar
                </Button>
              )}
            </div>
          </>
        )}
      </Modal>
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        loading={saving}
        loadingLabel="Excluindo"
        onConfirm={async () => {
          if (await run(() => onDelete(removing))) setRemoving(null)
        }}
        title="Excluir tag"
        message={`"${removing?.name}" sai de todos os contatos que têm esta tag. Isso não tem volta.`}
        confirmLabel="Excluir tag"
      />
    </>
  )
}

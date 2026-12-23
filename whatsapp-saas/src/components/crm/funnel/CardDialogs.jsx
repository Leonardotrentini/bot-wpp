import { useEffect, useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Input } from '../../common/Input.jsx'
import { Modal, Sheet } from '../../common/Modal.jsx'
import { Select } from '../../common/Select.jsx'
import { Textarea } from '../../common/Textarea.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { useMobileLayout } from '../../../hooks/useMediaQuery.js'
import { contactTitle } from '../../../lib/contactDisplay.js'
import { contactHasTag, mergeCrmTagCatalog } from '../../../lib/crmTags.js'
import { addCrmContactTag, patchCrmContact, removeCrmContactTag } from '../../../services/api.js'
import { stageBoardId } from '../Quadros.jsx'
import { Dot } from './pieces.jsx'
import { serverMessage } from './funnelHelpers.js'

/** Folha no celular, janela no computador. */
function Pick({ isOpen, onClose, title, children }) {
  const phone = useMobileLayout()
  return phone ? (
    <Sheet isOpen={isOpen} onClose={onClose} title={title}>
      {children}
    </Sheet>
  ) : (
    <Modal isOpen={isOpen} onClose={onClose} title={title} size="sm">
      {children}
    </Modal>
  )
}

function MoveBody({ conversation, stages, quadros, padraoId, boardId, onPick }) {
  const current = stages.find((s) => s.id === conversation.kanbanStageId)
  const [board, setBoard] = useState((current && stageBoardId(current, padraoId)) || boardId || '')
  const ativos = quadros.filter((q) => !q.arquivado)
  const list = ativos.length ? stages.filter((s) => stageBoardId(s, padraoId) === board) : stages
  const entry = !ativos.length || ativos.find((q) => q.id === board)?.entradaDeLeads
  const rows = entry ? [...list, { id: null, name: 'Sem etapa', color: null }] : list
  return (
    <>
      {ativos.length > 1 ? (
        <div className="pb-2">
          <Select label="Quadro" value={board} onChange={(e) => setBoard(e.target.value)}>
            {ativos.map((q) => (
              <option key={q.id} value={q.id}>
                {q.nome}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      <div className="divide-y divide-line border-t border-line">
        {rows.map((s) => {
          const here = (conversation.kanbanStageId || null) === s.id
          return (
            <button
              key={s.id || 'none'}
              type="button"
              disabled={here}
              onClick={() => onPick(s)}
              className="flex min-h-11 w-full items-center gap-4 px-2 text-left text-sm enabled:hover:bg-s2 max-lg:min-h-[52px] max-lg:text-base"
            >
              <Dot color={s.color} />
              <span className={`min-w-0 flex-1 truncate ${here ? 'font-semibold' : ''}`}>{s.name}</span>
              {here ? <span className="text-ink3">está aqui</span> : null}
            </button>
          )
        })}
        {rows.length ? null : <p className="py-4 text-sm text-ink2">Este quadro ainda não tem etapas.</p>}
      </div>
    </>
  )
}

/** Tocar na etapa já salva. */
export function MoveDialog({ conversation, onClose, ...rest }) {
  return (
    <Pick isOpen={Boolean(conversation)} onClose={onClose} title={conversation ? `Mover ${contactTitle(conversation.contact)}` : ''}>
      {conversation ? <MoveBody key={conversation.id} conversation={conversation} {...rest} /> : null}
    </Pick>
  )
}

export function TagsDialog({ conversation, tags, onClose, onSaved, onCreate }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const catalog = useMemo(() => mergeCrmTagCatalog(tags), [tags])
  const mine = conversation?.contact?.tags || []

  const toggle = async (tag) => {
    const has = contactHasTag(mine, tag)
    setBusy(tag.id)
    try {
      const { data } = has ? await removeCrmContactTag(conversation.contact.id, tag.id) : await addCrmContactTag(conversation.contact.id, tag.id)
      if (data?.contact) onSaved(conversation.id, data.contact)
    } catch (err) {
      toast.error(serverMessage(err, has ? 'Não deu para tirar a tag.' : 'Não deu para pôr a tag.'))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Pick isOpen={Boolean(conversation)} onClose={onClose} title={conversation ? `Tags de ${contactTitle(conversation.contact)}` : ''}>
      <div className="divide-y divide-line">
        {catalog.map((tag) => {
          const on = contactHasTag(mine, tag)
          return (
            <button
              key={tag.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              disabled={busy != null}
              onClick={() => toggle(tag)}
              className={`flex min-h-11 w-full items-center gap-3 px-2 text-left text-sm hover:bg-s2 max-lg:min-h-[52px] max-lg:text-base ${busy === tag.id ? 'opacity-45' : ''}`}
            >
              <Dot color={tag.color} />
              <span className={`min-w-0 flex-1 truncate ${on ? 'font-semibold' : ''}`}>{tag.name}</span>
              {on ? <Check size={18} strokeWidth={2} className="text-go" aria-hidden /> : null}
            </button>
          )
        })}
      </div>
      {catalog.length ? null : <p className="pb-3 text-sm text-ink2">Nenhuma tag criada.</p>}
      <Button variant="ghost" className="mt-2" onClick={onCreate}>
        Criar e editar tags
      </Button>
    </Pick>
  )
}

export function EditContactDialog({ conversation, onClose, onSaved }) {
  const toast = useToast()
  const [form, setForm] = useState({ name: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const contact = conversation?.contact
  const id = contact?.id
  useEffect(() => {
    if (!id) return
    // Sem nome salvo, o servidor devolve o telefone no lugar do nome: não vira nome por engano.
    const saved = contact.savedName ?? (/[a-zà-ú]/i.test(contact.name || '') ? contact.name : '')
    setForm({ name: saved || '', notes: contact.notes || '' })
    setError('')
    // Só ao abrir outro contato: a atualização automática não pode apagar o que está sendo digitado.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const save = async () => {
    setSaving(true)
    setError('')
    try {
      const next = { name: form.name.trim() || null, notes: form.notes.trim() || null }
      const { data } = await patchCrmContact(id, next)
      onSaved(conversation.id, data?.contact || { ...next, savedName: next.name })
      toast.success('Contato salvo.')
      onClose()
    } catch (err) {
      setError(serverMessage(err, 'Não deu para salvar.'))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Modal
      isOpen={Boolean(conversation)}
      onClose={onClose}
      title="Editar contato"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={save} loading={saving}>
            Salvar
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Input label="Nome" placeholder={contactTitle(contact)} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
        <Textarea label="Notas" value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} rows={4} placeholder="Só a equipe vê" />
        {error ? (
          <p role="alert" className="text-sm text-err">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  )
}

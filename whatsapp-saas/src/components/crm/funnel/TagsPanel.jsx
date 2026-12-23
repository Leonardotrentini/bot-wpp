import { useMemo, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { ConfirmModal, Modal } from '../../common/Modal.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { mergeCrmTagCatalog } from '../../../lib/crmTags.js'
import { createCrmTag, deleteCrmTag, updateCrmTag } from '../../../services/api.js'
import { NameColorForm } from './NameColorForm.jsx'
import { RowMenu } from './RowMenu.jsx'
import { Dot } from './pieces.jsx'
import { isQualifiedTag, nameKey, serverMessage, STAGE_COLORS } from './funnelHelpers.js'

const META_NOTE = 'É ela que avisa a Meta quando um contato é qualificado.'

export function TagsPanel({ open, onClose, tags, setTags, onChanged }) {
  const toast = useToast()
  const list = useMemo(() => mergeCrmTagCatalog(tags), [tags])
  const [editing, setEditing] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(false)
  const taken = (name, except) => list.some((t) => t.id !== except && nameKey(t.name) === nameKey(name))

  const create = async (form) => {
    if (taken(form.name)) return 'Já existe uma tag com esse nome.'
    try {
      const { data } = await createCrmTag(form)
      setTags((prev) => mergeCrmTagCatalog(prev, [data.tag]))
      toast.success('Tag criada.')
      return ''
    } catch (err) {
      return serverMessage(err, 'Não deu para criar a tag.')
    }
  }
  const update = async (tag, form) => {
    if (taken(form.name, tag.id)) return 'Já existe uma tag com esse nome.'
    try {
      const { data } = await updateCrmTag(tag.id, form)
      setTags((prev) => prev.map((t) => (t.id === tag.id ? { ...t, ...data.tag } : t)))
      setEditing(null)
      toast.success('Tag salva.')
      onChanged?.()
      return ''
    } catch (err) {
      return serverMessage(err, 'Não deu para salvar a tag.')
    }
  }
  const remove = async () => {
    setBusy(true)
    try {
      await deleteCrmTag(removing.id)
      setTags((prev) => prev.filter((t) => t.id !== removing.id))
      setRemoving(null)
      toast.success('Tag excluída.')
      onChanged?.()
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para excluir a tag.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Modal isOpen={open} onClose={onClose} title="Tags" size="md">
        <div className="grid gap-4">
          <NameColorForm placeholder="Nova tag" colorLabel="Cor da tag" submitLabel="Adicionar" nextColor={(c) => STAGE_COLORS[(STAGE_COLORS.indexOf(c) + 1) % STAGE_COLORS.length]} onSubmit={create} />
          {list.length ? (
            <ul className="divide-y divide-line rounded-xl border border-line">
              {list.map((t) => (
                <li key={t.id}>
                  {editing === t.id ? (
                    <div className="p-3">
                      <NameColorForm initial={t} placeholder="Nome da tag" colorLabel="Cor da tag" submitLabel="Salvar" onSubmit={(f) => update(t, f)} onCancel={() => setEditing(null)} />
                      {isQualifiedTag(t) ? <p className="mt-2 text-xs text-ink2">{META_NOTE} Se mudar o nome, o aviso pode parar.</p> : null}
                    </div>
                  ) : (
                    <div className="flex min-h-12 items-center gap-3 pl-4 pr-1.5">
                      <Dot color={t.color} className="h-2.5 w-2.5" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium max-lg:text-base">{t.name}</span>
                      <RowMenu
                        label={`Mais opções de ${t.name}`}
                        items={[
                          { label: 'Editar', icon: Pencil, onSelect: () => setEditing(t.id) },
                          { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setRemoving(t) },
                        ]}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink2">Nenhuma tag ainda. Tags ajudam a separar os contatos e a ligar fluxos.</p>
          )}
        </div>
      </Modal>
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => (busy ? undefined : setRemoving(null))}
        onConfirm={remove}
        loading={busy}
        title={`Excluir a tag ${removing?.name || ''}?`}
        confirmLabel="Excluir tag"
        loadingLabel="Excluindo…"
        message={
          <>
            A tag <b className="font-semibold text-ink">{removing?.name}</b> sai de todos os contatos desta conta. Fluxos e agentes que usam a tag podem parar de funcionar.
            {isQualifiedTag(removing) ? ` ${META_NOTE}` : ''}
          </>
        }
      />
    </>
  )
}

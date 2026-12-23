import { useCallback, useEffect, useState } from 'react'
import { Paperclip, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { ConfirmModal, Modal } from '../../common/Modal.jsx'
import { ListSkeleton } from '../../common/Skeleton.jsx'
import { EmptyState, ErrorState } from '../../common/States.jsx'
import { useAuth } from '../../../contexts/AuthContext.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { setCrmBootstrapCache } from '../../../lib/crmBootstrapCache.js'
import { buildQuickReplyPayload, QUICK_REPLY_MEDIA_LABELS } from '../../../lib/quickReplyMedia.js'
import { createCrmQuickReply, deleteCrmQuickReply, getCrmQuickReplies, updateCrmQuickReply } from '../../../services/api.js'
import { QuickReplyFormModal } from '../QuickReplyFormModal.jsx'
import { RowMenu } from './RowMenu.jsx'
import { serverMessage } from './funnelHelpers.js'

export function QuickRepliesPanel({ open, onClose }) {
  const toast = useToast()
  const { user } = useAuth()
  const [state, setState] = useState({ list: null, failed: false })
  const [form, setForm] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    setState((s) => ({ ...s, failed: false }))
    getCrmQuickReplies()
      .then(({ data }) => setState({ list: data?.quickReplies || [], failed: false }))
      .catch(() => setState((s) => ({ ...s, failed: true })))
  }, [])
  useEffect(() => {
    if (open) load()
  }, [open, load])

  const apply = (list) => {
    setState({ list, failed: false })
    setCrmBootstrapCache({ quickReplies: list }, user?.id)
  }
  const save = async (draft) => {
    const editing = form?.reply
    setBusy(true)
    try {
      const payload = buildQuickReplyPayload(draft)
      const { data } = editing ? await updateCrmQuickReply(editing.id, payload) : await createCrmQuickReply(payload)
      const next = editing ? state.list.map((q) => (q.id === editing.id ? data.quickReply : q)) : [...state.list, data.quickReply]
      apply(next.sort((a, b) => a.shortcut.localeCompare(b.shortcut)))
      setForm(null)
      toast.success('Mensagem pronta salva.')
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para salvar.'))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    setBusy(true)
    try {
      await deleteCrmQuickReply(removing.id)
      apply(state.list.filter((q) => q.id !== removing.id))
      setRemoving(null)
      toast.success('Mensagem pronta excluída.')
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para excluir.'))
    } finally {
      setBusy(false)
    }
  }

  const { list, failed } = state
  return (
    <>
      <Modal
        isOpen={open}
        onClose={onClose}
        title="Mensagens prontas do chat"
        size="md"
        footer={
          list ? (
            <Button variant="secondary" onClick={() => setForm({ reply: null })}>
              <Plus size={18} strokeWidth={1.8} aria-hidden /> Nova mensagem pronta
            </Button>
          ) : null
        }
      >
        <p className="mb-3 text-sm text-ink2">Na conversa, digite / e o atalho para usar.</p>
        {failed && !list ? (
          <ErrorState onRetry={load} className="!py-6" />
        ) : !list ? (
          <ListSkeleton rows={4} avatar={false} />
        ) : list.length ? (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.map((q) => (
              <li key={q.id} className="flex items-center gap-3 py-2 pl-4 pr-1.5">
                <div className="min-w-0 flex-1">
                  <p className="flex min-w-0 items-baseline gap-2 text-sm">
                    <b className="shrink-0 font-semibold">/{q.shortcut}</b>
                    {q.title ? <span className="truncate text-ink2">{q.title}</span> : null}
                  </p>
                  <p className="flex min-w-0 items-center gap-1.5 text-sm text-ink3">
                    {q.mediaType && q.mediaType !== 'none' ? <Paperclip size={14} strokeWidth={1.6} className="shrink-0" aria-label={QUICK_REPLY_MEDIA_LABELS[q.mediaType] || 'Anexo'} /> : null}
                    <span className="truncate">{q.body || QUICK_REPLY_MEDIA_LABELS[q.mediaType] || ''}</span>
                  </p>
                </div>
                <RowMenu
                  label={`Mais opções de /${q.shortcut}`}
                  items={[
                    { label: 'Editar', icon: Pencil, onSelect: () => setForm({ reply: q }) },
                    { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setRemoving(q) },
                  ]}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Nenhuma mensagem pronta" className="!py-8">
            Guarde aqui o que você repete todo dia.
          </EmptyState>
        )}
      </Modal>
      <QuickReplyFormModal isOpen={Boolean(form)} onClose={() => setForm(null)} initial={form?.reply || null} onSave={save} saving={busy && Boolean(form)} onError={(m) => toast.error(m)} />
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => (busy ? undefined : setRemoving(null))}
        onConfirm={remove}
        loading={busy}
        title={`Excluir /${removing?.shortcut || ''}?`}
        confirmLabel="Excluir"
        loadingLabel="Excluindo…"
        message="Ela some da lista de quem atende. As mensagens já enviadas não mudam."
      />
    </>
  )
}

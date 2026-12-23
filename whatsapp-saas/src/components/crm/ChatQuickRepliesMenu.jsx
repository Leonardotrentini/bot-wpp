import { useMemo, useState } from 'react'
import { Paperclip, Pencil, Plus, Search, Trash2, Zap } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Popover } from '../common/Menu.jsx'
import { ConfirmModal, Modal } from '../common/Modal.jsx'
import { Tip } from '../chat/Tip.jsx'
import { RowMenu } from './funnel/RowMenu.jsx'
import { QuickReplyFormModal } from './QuickReplyFormModal.jsx'
import { buildQuickReplyPayload, QUICK_REPLY_MEDIA_LABELS } from '../../lib/quickReplyMedia.js'
import { createCrmQuickReply, deleteCrmQuickReply, updateCrmQuickReply } from '../../services/api.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

const byShortcut = (a, b) => a.shortcut.localeCompare(b.shortcut)

/** Mensagens prontas: buscar, usar, criar, editar e excluir. No celular abre pelo "+". */
export function ChatQuickRepliesMenu({ quickReplies, onQuickRepliesChange, onApply, draft = '', open, onOpenChange }) {
  const toast = useToast()
  const phone = useMobileLayout()
  const [anchor, setAnchor] = useState(null)
  const [query, setQuery] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^\//, '')
    if (!q) return quickReplies
    return quickReplies.filter((i) => [i.shortcut, i.title, i.body].some((v) => String(v || '').toLowerCase().includes(q)))
  }, [quickReplies, query])

  const close = () => onOpenChange(false)
  // O menu "Editar / Excluir" abre fora do painel: tocar nele não é clicar fora.
  const closeFromOutside = () => {
    if (!document.querySelector('[role="menu"]')) close()
  }
  const openForm = (item) => {
    setEditing(item)
    close()
    setModalOpen(true)
  }

  async function handleSave(form) {
    const payload = buildQuickReplyPayload(form)
    setSaving(true)
    try {
      if (editing) {
        const { data } = await updateCrmQuickReply(editing.id, payload)
        onQuickRepliesChange?.((prev) => prev.map((q) => (q.id === editing.id ? data.quickReply : q)).sort(byShortcut))
      } else {
        const { data } = await createCrmQuickReply(payload)
        onQuickRepliesChange?.((prev) => [...prev, data.quickReply].sort(byShortcut))
      }
      toast.success('Mensagem pronta salva.')
      setModalOpen(false)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para salvar a mensagem pronta.')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (!confirmDelete) return
    setDeleting(true)
    try {
      await deleteCrmQuickReply(confirmDelete.id)
      onQuickRepliesChange?.((prev) => prev.filter((q) => q.id !== confirmDelete.id))
      toast.success('Mensagem pronta excluída.')
      setConfirmDelete(null)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para excluir.')
    } finally {
      setDeleting(false)
    }
  }

  const body = (
    <>
      <div className="flex items-center gap-2 lg:p-3 lg:pb-2">
        <div className="min-w-0 flex-1">
          <Input icon={Search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar" aria-label="Buscar mensagem pronta" data-autofocus />
        </div>
        <Button variant="secondary" onClick={() => openForm(null)}>
          <Plus size={18} strokeWidth={1.6} aria-hidden /> Nova
        </Button>
      </div>
      <Tip id="barra" className="lg:px-3">Digite / para usar uma mensagem pronta.</Tip>
      <ul className="vg-scrollbar max-h-[min(50dvh,320px)] overflow-y-auto max-lg:-mx-2 lg:px-1.5 lg:pb-1.5">
        {filtered.map((qr) => (
          <li key={qr.id} className="flex items-center rounded-lg hover:bg-s2">
            <button
              type="button"
              onClick={() => {
                close()
                onApply?.(qr)
              }}
              className="min-w-0 flex-1 rounded-lg px-2 py-2 text-left max-lg:min-h-12"
            >
              <span className="flex items-center gap-2 text-sm">
                <span className="truncate font-semibold text-ink">{qr.title || `/${qr.shortcut}`}</span>
                {qr.title ? <span className="shrink-0 text-xs text-ink3">/{qr.shortcut}</span> : null}
              </span>
              <span className="flex items-center gap-1.5 text-sm text-ink2">
                {qr.hasMedia ? <Paperclip size={14} strokeWidth={1.6} className="shrink-0" aria-hidden /> : null}
                <span className="truncate">{qr.body || QUICK_REPLY_MEDIA_LABELS[qr.mediaType] || 'Arquivo'}</span>
              </span>
            </button>
            <RowMenu
              label={`Opções de ${qr.title || qr.shortcut}`}
              items={[
                { label: 'Editar', icon: Pencil, onSelect: () => openForm(qr) },
                {
                  label: 'Excluir',
                  icon: Trash2,
                  danger: true,
                  onSelect: () => {
                    close()
                    setConfirmDelete(qr)
                  },
                },
              ]}
            />
          </li>
        ))}
        {filtered.length ? null : (
          <li className="px-3 py-8 text-center text-sm text-ink2">
            {quickReplies.length ? `Nenhuma mensagem com "${query.trim()}".` : 'Salve aqui o que você repete todo dia: tabela, frete, forma de pagamento.'}
          </li>
        )}
      </ul>
    </>
  )

  return (
    <>
      {phone ? (
        <Modal isOpen={open} onClose={close} title="Mensagens prontas" size="sm">
          {body}
        </Modal>
      ) : (
        <>
          <IconButton
            icon={Zap}
            label="Mensagens prontas"
            active={open}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={(e) => {
              setAnchor(e.currentTarget)
              setQuery('')
              onOpenChange(!open)
            }}
          />
          <Popover anchor={anchor} open={open} onClose={closeFromOutside} align="start" role="dialog" label="Mensagens prontas" className="w-[380px]">
            {body}
          </Popover>
        </>
      )}
      <QuickReplyFormModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        initial={editing}
        defaultBody={draft.replace(/(?:^|\s)\/[a-z0-9_-]*$/i, '').trim()}
        onSave={handleSave}
        saving={saving}
        onError={(msg) => toast.error(msg)}
      />
      <ConfirmModal
        isOpen={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        onConfirm={handleDelete}
        loading={deleting}
        loadingLabel="Excluindo"
        title="Excluir mensagem pronta"
        message={`"${confirmDelete?.title || `/${confirmDelete?.shortcut}`}" deixa de aparecer para você. As mensagens já enviadas não mudam.`}
        confirmLabel="Excluir"
      />
    </>
  )
}

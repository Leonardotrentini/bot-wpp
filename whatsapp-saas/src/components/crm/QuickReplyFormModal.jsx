import { useEffect, useState } from 'react'
import { Modal } from '../common/Modal.jsx'
import { Input } from '../common/Input.jsx'
import { Button } from '../common/Button.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { QuickReplyMediaBlock } from './QuickReplyMediaBlock.jsx'
import { emptyQuickReplyMedia, quickReplyHasContent } from '../../lib/quickReplyMedia.js'
import { getCrmQuickReplyContent } from '../../services/api.js'

const EMPTY_FORM = { shortcut: '', title: '', body: '', ...emptyQuickReplyMedia() }

export function QuickReplyFormModal({ isOpen, onClose, initial, defaultBody = '', onSave, saving, onError }) {
  const [form, setForm] = useState(EMPTY_FORM)
  const [loadingMedia, setLoadingMedia] = useState(false)

  useEffect(() => {
    if (!isOpen) return

    if (!initial) {
      setForm({ ...EMPTY_FORM, body: defaultBody || '' })
      return
    }

    setForm({
      shortcut: initial.shortcut || '',
      title: initial.title || '',
      body: initial.body || '',
      ...emptyQuickReplyMedia(),
    })

    if (!initial.id || !initial.hasMedia) return undefined

    let cancelled = false
    setLoadingMedia(true)
    getCrmQuickReplyContent(initial.id)
      .then(({ data }) => {
        if (cancelled) return
        const full = data.quickReply
        if (!full) return
        setForm({
          shortcut: full.shortcut || initial.shortcut || '',
          title: full.title || initial.title || '',
          body: full.body || initial.body || '',
          mediaType: full.mediaType || 'none',
          mediaBase64: full.mediaBase64 || null,
          mediaMime: full.mediaMime || null,
          mediaName: full.mediaName || null,
          mediaPreviewUrl: null,
          mediaSize: null,
        })
      })
      .finally(() => {
        if (!cancelled) setLoadingMedia(false)
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, initial, defaultBody])

  const valid = form.shortcut.trim() && quickReplyHasContent(form) && !loadingMedia

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={initial ? 'Editar mensagem pronta' : 'Nova mensagem pronta'}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={() => onSave?.(form)} disabled={!valid} loading={saving}>
            {saving ? 'Salvando' : 'Salvar'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input
          label="Atalho"
          value={form.shortcut}
          onChange={(e) =>
            setForm((f) => ({ ...f, shortcut: e.target.value.replace(/[^a-z0-9_-]/gi, '').toLowerCase() }))
          }
          placeholder="tabela"
        />
        <p className="!mt-1.5 text-xs text-ink3">Na conversa, digite /{form.shortcut || 'tabela'} para usar.</p>
        <Input
          label="Nome (opcional)"
          value={form.title}
          onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
          placeholder="Tabela de atacado"
        />
        <Textarea
          label={form.mediaType !== 'none' ? 'Legenda (opcional)' : 'Mensagem'}
          value={form.body}
          onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
          rows={4}
          placeholder={form.mediaType !== 'none' ? 'Texto que vai junto com o arquivo' : 'Oi! Segue a tabela atualizada.'}
        />
        {loadingMedia ? (
          <Skeleton className="h-16" />
        ) : (
          <QuickReplyMediaBlock form={form} onChange={setForm} onError={onError} />
        )}
      </div>
    </Modal>
  )
}

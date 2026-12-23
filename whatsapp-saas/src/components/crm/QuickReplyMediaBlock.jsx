import { useRef } from 'react'
import { FileText, Film, Image as ImageIcon, Mic, Paperclip, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { FieldLabel } from '../common/Field.jsx'
import { ImageMediaPreview, VideoMediaPreview } from '../common/MediaPreview.jsx'
import {
  QUICK_REPLY_FILE_ACCEPT,
  QUICK_REPLY_MEDIA_LABELS,
  attachQuickReplyMediaFromFile,
  clearQuickReplyMedia,
} from '../../lib/quickReplyMedia.js'
import { audioMaxLabel, documentMaxLabel, imageMaxLabel, videoMaxLabel } from '../../lib/mediaLimits.js'

export function QuickReplyMediaBlock({ form, onChange, onError }) {
  const inputRef = useRef(null)
  const mediaType = form.mediaType || 'none'
  const previewSrc = form.mediaPreviewUrl || form.mediaBase64 || null

  async function onPick(ev) {
    const file = ev.target.files?.[0]
    ev.target.value = ''
    if (!file) return
    const result = await attachQuickReplyMediaFromFile(file)
    if (result.error) {
      onError?.(result.error)
      return
    }
    onChange({ ...form, ...result.patch })
  }

  function clear() {
    onChange(clearQuickReplyMedia(form))
  }

  const Icon = { audio: Mic, video: Film, document: FileText }[mediaType] || ImageIcon
  return (
    <div>
      <FieldLabel hint="opcional">Arquivo</FieldLabel>
      {mediaType === 'none' ? (
        <>
          <Button variant="secondary" onClick={() => inputRef.current?.click()}>
            <Paperclip size={18} strokeWidth={1.6} aria-hidden /> Escolher arquivo
          </Button>
          <p className="mt-1.5 text-xs text-ink3">
            Foto até {imageMaxLabel}, vídeo até {videoMaxLabel}, áudio até {audioMaxLabel}, PDF até {documentMaxLabel}.
          </p>
        </>
      ) : (
        <div>
          <div className="flex items-center gap-3">
            <Icon size={22} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
            <p className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{form.mediaName || QUICK_REPLY_MEDIA_LABELS[mediaType] || 'Arquivo'}</p>
            <IconButton icon={X} label="Tirar arquivo" onClick={clear} />
          </div>
          {mediaType === 'audio' && previewSrc ? <audio src={previewSrc} controls className="mt-2 h-10 w-full max-w-sm" preload="metadata" /> : null}
          {mediaType === 'video' ? <VideoMediaPreview src={previewSrc} mediaName={form.mediaName} className="mt-2 max-h-40 w-full rounded-lg object-contain" compact /> : null}
          {mediaType === 'image' ? <ImageMediaPreview src={previewSrc} alt="Prévia do arquivo" className="mt-2 max-h-40 max-w-full rounded-lg object-contain" /> : null}
        </div>
      )}
      <input ref={inputRef} type="file" accept={QUICK_REPLY_FILE_ACCEPT} className="hidden" onChange={onPick} />
    </div>
  )
}

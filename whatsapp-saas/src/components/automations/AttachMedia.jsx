import { X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { DocumentMediaPreview, ImageMediaPreview, VideoMediaPreview, formatMediaSize, revokeMediaPreviewUrl } from '../common/MediaPreview.jsx'
import { attachQuickReplyMediaFromFile, emptyQuickReplyMedia, quickReplyMediaKind } from '../../lib/quickReplyMedia.js'
import { hasMedia } from './sendForm.js'
import { MediaChip } from './MessagePreview.jsx'

/** Lê o arquivo escolhido. Devolve { patch } ou { error }. */
export async function readAttachment(file, { audio = false } = {}) {
  if (!file) return {}
  if (!audio && quickReplyMediaKind(file) === 'audio') return { error: 'Envio para grupo aceita imagem, vídeo ou PDF. Áudio, não.' }
  if (!audio && quickReplyMediaKind(file) === 'unsupported') return { error: 'Use imagem, vídeo (MP4 ou MOV) ou PDF.' }
  try {
    return await attachQuickReplyMediaFromFile(file)
  } catch {
    return { error: 'Não deu para ler este arquivo. Tente outro.' }
  }
}

/** Arquivo anexado, com prévia e remover. */
export function Attachment({ value, onChange, disabled }) {
  if (!hasMedia(value)) return null
  const src = value.mediaPreviewUrl || value.mediaBase64
  return (
    <div className="flex items-start gap-3 rounded-lg border border-line p-2.5">
      <div className="min-w-0 flex-1">
        <div className="flex min-h-9 items-center gap-2">
          <MediaChip content={value} />
          {value.mediaSize ? <span className="shrink-0 text-xs text-ink3">{formatMediaSize(value.mediaSize)}</span> : null}
        </div>
        {!src ? null : value.mediaType === 'image' ? (
          <ImageMediaPreview src={src} alt="Imagem anexada" className="mt-1 h-28 rounded-lg object-cover" />
        ) : value.mediaType === 'video' ? (
          <VideoMediaPreview src={src} mediaName={value.mediaName} mediaSize={value.mediaSize} compact className="mt-1 h-28 max-w-full rounded-lg bg-[#000]" />
        ) : value.mediaType === 'audio' ? (
          <audio controls src={src} className="mt-1 w-full max-w-sm" />
        ) : (
          <DocumentMediaPreview src={src} mediaName={value.mediaName} mimetype={value.mediaMime} className="mt-1" />
        )}
      </div>
      <IconButton
        icon={X}
        size={18}
        label="Tirar arquivo"
        disabled={disabled}
        onClick={() => {
          revokeMediaPreviewUrl(value.mediaPreviewUrl)
          onChange(emptyQuickReplyMedia())
        }}
      />
    </div>
  )
}

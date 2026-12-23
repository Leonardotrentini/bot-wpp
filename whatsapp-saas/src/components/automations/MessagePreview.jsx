import { CheckCheck, FileText, Film, Image as ImageIcon, Mic } from 'lucide-react'
import { DocumentMediaPreview, ImageMediaPreview, VideoMediaPreview } from '../common/MediaPreview.jsx'
import { highlightMentionsInText } from '../../lib/messageMentions.js'
import { MEDIA_LABEL, clock, hasContent, hasMedia } from './sendForm.js'

const ICON = { image: ImageIcon, video: Film, document: FileText, audio: Mic }

export function MediaChip({ content, className = '' }) {
  if (!hasMedia(content)) return null
  const Icon = ICON[content.mediaType] || FileText
  return (
    <span className={`flex min-w-0 items-center gap-2 text-sm text-ink2 ${className}`}>
      <Icon size={18} strokeWidth={1.6} className="shrink-0" aria-hidden />
      <span className="truncate">{content.mediaName || MEDIA_LABEL[content.mediaType] || 'Arquivo'}</span>
    </span>
  )
}

export function MessageText({ text, mentionsJson }) {
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-5 max-lg:text-[15px] max-lg:leading-[22px]">
      {highlightMentionsInText(text, mentionsJson).map((p, i) => (
        <span key={i} className={p.type === 'mention-user' ? 'font-semibold text-go' : p.type === 'link' ? 'text-go underline underline-offset-2' : ''}>
          {p.value}
        </span>
      ))}
    </p>
  )
}

/** Balão como o grupo recebe. Sem conteúdo, diz o que vai aparecer. */
export function MessagePreview({ content, time, className = '' }) {
  if (!hasContent(content)) {
    return <div className={`rounded-xl border border-line bg-s1 px-4 py-6 text-center text-sm text-ink3 ${className}`}>A mensagem aparece aqui.</div>
  }
  const file = content.mediaPreviewUrl || content.mediaBase64
  const src = file && !/^(data|blob|https?):/.test(file) ? `data:${content.mediaMime || 'application/octet-stream'};base64,${file}` : file
  return (
    <div className={`rounded-xl border border-line bg-s1 p-4 ${className}`}>
      <div className="ml-auto w-fit max-w-[300px] rounded-xl bg-out px-3 py-2 text-ink">
        {hasMedia(content) ? (
          !src || content.mediaType === 'audio' ? (
            <MediaChip content={content} className="py-1 !text-ink" />
          ) : content.mediaType === 'image' ? (
            <ImageMediaPreview src={src} alt="Imagem da mensagem" className="mb-1.5 max-h-60 w-full rounded-lg object-cover" />
          ) : content.mediaType === 'video' ? (
            <VideoMediaPreview src={src} mediaName={content.mediaName} mediaSize={content.mediaSize} className="mb-1.5 max-h-60 w-full rounded-lg bg-[#000]" />
          ) : (
            <DocumentMediaPreview src={src} mediaName={content.mediaName} mimetype={content.mediaMime} className="mb-1.5" />
          )
        ) : null}
        {content.body?.trim() ? <MessageText text={content.body} mentionsJson={content.mentionsJson} /> : null}
        <p className="v-num mt-1 flex items-center justify-end gap-1 text-xs text-ink2">
          {time ? clock(time) : null}
          <CheckCheck size={14} strokeWidth={1.8} className="text-go" aria-hidden />
        </p>
      </div>
    </div>
  )
}

import { useCallback, useEffect, useRef, useState, memo } from 'react'
import { FileText, Film, ImageIcon, Mic, RotateCcw } from 'lucide-react'
import { getCrmMessageMedia, getGroupMessageMedia } from '../../services/api.js'
import { DocumentMediaPreview, ImageMediaPreview, VideoMediaPreview } from '../common/MediaPreview.jsx'
import { ChatAudioBubble } from './ChatAudioBubble.jsx'

const mediaCache = new Map()

function mediaDataUrlFromParts(mimetype, base64) {
  const idx = String(base64 || '').toLowerCase().indexOf('base64,')
  const raw = String(base64 || '')
  const clean =
    raw.trimStart().toLowerCase().startsWith('data:') && idx !== -1
      ? raw.slice(idx + 'base64,'.length).replace(/\s/g, '')
      : raw.replace(/\s/g, '')
  const mime = (mimetype || 'application/octet-stream').split(';')[0].trim()
  return `data:${mime};base64,${clean}`
}

/** Pré-carrega mídia recém-enviada para exibir miniatura sem esperar o download. */
export function primeCrmMessageMediaCache(messageId, mimetype, base64) {
  if (!messageId || !base64) return
  const src = mediaDataUrlFromParts(mimetype, base64)
  const mime = (mimetype || 'application/octet-stream').split(';')[0].trim()
  mediaCache.set(messageId, { loading: false, error: null, src, mimetype: mime })
}

function inferMediaKind(message) {
  if (message?.mediaKind) return message.mediaKind
  const t = String(message?.type || '').toLowerCase()
  if (t.includes('image') || t.includes('sticker')) return 'image'
  if (t.includes('video')) return 'video'
  if (t.includes('audio') || t.includes('ptt')) return 'audio'
  if (t.includes('document')) return 'document'
  return null
}

function documentFileNameFromRaw(message) {
  if (message?.mediaName) return message.mediaName
  const raw = message?.raw
  const local = raw?._localMedia
  if (local?.fileName) return local.fileName
  const doc =
    raw?.message?.documentMessage ||
    raw?.message?.documentWithCaptionMessage?.message?.documentMessage ||
    null
  return doc?.fileName || doc?.title || null
}

/** O histórico vem sem o nome do arquivo; às vezes ele está no texto, às vezes o texto é a mensagem. */
const bodyIsFileName = (message) => /^[^\n]{1,200}\.[a-z0-9]{2,5}$/i.test(String(message?.body || '').trim())

function documentDisplayName(message) {
  const name = documentFileNameFromRaw(message) || (bodyIsFileName(message) ? message.body.trim() : '')
  return name || (/pdf/i.test(message?.mediaMime || '') ? 'Documento.pdf' : 'Documento')
}

function documentCaption(message) {
  const fileName = documentFileNameFromRaw(message)
  const body = String(message?.body || '').trim()
  if (!body) return ''
  if (body === fileName || (!fileName && bodyIsFileName(message))) return ''
  return body
}

function mediaDataUrl(mimetype, base64) {
  return mediaDataUrlFromParts(mimetype, base64)
}

const KIND = {
  audio: [Mic, 'Áudio'],
  video: [Film, 'Vídeo'],
  image: [ImageIcon, 'Foto'],
  document: [FileText, 'Documento'],
}

function MediaPlaceholder({ kind, loading }) {
  const [Icon, text] = KIND[kind] || KIND.document
  const box = kind === 'image' || kind === 'video' ? 'h-40 w-56 max-w-full justify-center rounded-lg bg-s3' : 'min-w-[180px] py-1.5'
  return (
    <div className={`flex items-center gap-2 text-sm text-ink2 ${box} ${loading ? 'animate-pulse' : ''}`} role={loading ? 'status' : undefined} aria-label={loading ? `Carregando ${text.toLowerCase()}` : undefined}>
      <Icon size={20} strokeWidth={1.6} className="shrink-0" aria-hidden />
      <span>{text}</span>
    </div>
  )
}

function useInView(rootMargin = '240px') {
  const ref = useRef(null)
  const [inView, setInView] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el || inView) return undefined

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setInView(true)
          observer.disconnect()
        }
      },
      { rootMargin },
    )

    observer.observe(el)
    return () => observer.disconnect()
  }, [inView, rootMargin])

  return { ref, inView }
}

function fetchMessageMedia(messageId, source) {
  return source === 'group' ? getGroupMessageMedia(messageId) : getCrmMessageMedia(messageId)
}

function useCrmMessageMedia(message, loadEnabled) {
  const kind = inferMediaKind(message)
  const source = message?.source || null
  const hasCached = Boolean(mediaCache.get(message.id))
  const shouldLoad = loadEnabled || hasCached
  const [retryKey, setRetryKey] = useState(0)
  const [state, setState] = useState(() => {
    const cached = mediaCache.get(message.id)
    if (cached) return { ...cached, loading: false }
    return { loading: false, error: null, src: null, mimetype: message.mediaMime || null }
  })

  const retry = useCallback(() => {
    mediaCache.delete(message.id)
    setRetryKey((n) => n + 1)
  }, [message.id])

  useEffect(() => {
    if (!kind || !message?.id || !shouldLoad) return undefined

    const cached = mediaCache.get(message.id)
    if (cached && retryKey === 0) {
      setState({ ...cached, loading: false })
      return undefined
    }

    let cancelled = false
    setState((s) => ({ ...s, loading: true, error: null }))

    fetchMessageMedia(message.id, source)
      .then(({ data }) => {
        if (cancelled) return
        if (!data?.base64) {
          setState({ loading: false, error: 'O arquivo veio vazio.', src: null, mimetype: null })
          return
        }
        const src = mediaDataUrl(data.mimetype, data.base64)
        const next = { loading: false, error: null, src, mimetype: data.mimetype }
        mediaCache.set(message.id, next)
        setState(next)
      })
      .catch((err) => {
        if (cancelled) return
        const status = err?.response?.status
        const code = err?.response?.data?.error
        const msg =
          status === 404
            ? 'O WhatsApp não tem mais este arquivo.'
            : code === 'WHATSAPP_DISCONNECTED'
              ? 'Conecte o WhatsApp para baixar.'
              : 'Não deu para carregar o arquivo.'
        setState({ loading: false, error: msg, src: null, mimetype: null })
      })

    return () => {
      cancelled = true
    }
  }, [message.id, source, kind, retryKey, shouldLoad])

  return { kind, retry, shouldLoad, ...state }
}

export const ChatMessageContent = memo(function ChatMessageContent({ message }) {
  const { ref, inView } = useInView()
  const { kind, loading, error, src, retry, mimetype, shouldLoad } = useCrmMessageMedia(message, inView)
  const fileName = kind === 'document' ? documentDisplayName(message) : null
  const body = kind === 'document' ? documentCaption(message) : String(message?.body || '').trim()
  const fromMe = Boolean(message?.fromMe)
  const durationHint = Number(message?.mediaDuration || message?.durationSeconds || 0) || undefined

  if (!kind) {
    return body ? <p className="whitespace-pre-wrap break-words">{message.body}</p> : null
  }

  return (
    <div ref={ref}>
      {!shouldLoad || loading ? (
        <MediaPlaceholder kind={kind} loading={loading} />
      ) : error || !src ? (
        <div className="py-1">
          <p className="text-sm text-ink2">{error || 'Não deu para carregar o arquivo.'}</p>
          <button type="button" onClick={retry} className="mt-1 inline-flex min-h-9 items-center gap-1.5 text-sm font-semibold text-go underline underline-offset-2 max-lg:min-h-11">
            <RotateCcw size={16} strokeWidth={1.6} aria-hidden /> Tentar de novo
          </button>
        </div>
      ) : kind === 'audio' ? (
        <ChatAudioBubble src={src} fromMe={fromMe} durationHint={durationHint} />
      ) : kind === 'video' ? (
        <VideoMediaPreview src={src} className="max-h-72 w-full rounded-lg object-contain" compact />
      ) : kind === 'image' ? (
        <ImageMediaPreview src={src} alt="Foto da conversa" className="max-h-72 w-full rounded-lg object-contain" />
      ) : (
        <DocumentMediaPreview src={src} mediaName={fileName} mimetype={mimetype || message.mediaMime} compact />
      )}
      {body ? <p className={`whitespace-pre-wrap break-words ${kind === 'image' || kind === 'video' ? 'px-[7px] pt-1.5' : 'pt-1'}`}>{message.body}</p> : null}
    </div>
  )
})

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { FileText, Film, X } from 'lucide-react'
import { useOverlay } from '../../hooks/useOverlay.js'

export function formatMediaSize(bytes) {
  if (!bytes || bytes < 1) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`
  return `${Math.round(bytes / 1024)} KB`
}

/** Revoga blob URL criada no upload local. */
export function revokeMediaPreviewUrl(url) {
  if (url && String(url).startsWith('blob:')) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
  }
}

function VideoFallback({ mediaName, mediaSize, className, compact }) {
  return (
    <div className={`flex flex-col items-center justify-center gap-1.5 rounded-lg border border-line bg-s2 text-center ${compact ? 'p-3' : 'p-4'} ${className || ''}`}>
      <Film size={24} strokeWidth={1.6} className="text-ink2" aria-hidden />
      <p className="max-w-full truncate text-sm font-semibold text-ink">{mediaName || 'Vídeo'}</p>
      {mediaSize ? <p className="text-xs text-ink2">{formatMediaSize(mediaSize)}</p> : null}
      <p className="max-w-[220px] text-xs text-ink2">Não dá para mostrar este vídeo aqui.</p>
    </div>
  )
}

export function VideoMediaPreview({ src, mediaName, mediaSize, className, compact }) {
  const [failed, setFailed] = useState(!src)
  const playbackSrc = useMemo(() => (src ? mediaSrcForPlayback(src) : null), [src])

  useEffect(() => {
    setFailed(!src)
  }, [src])

  useEffect(() => {
    return () => {
      if (playbackSrc?.startsWith('blob:') && playbackSrc !== src) revokeMediaPreviewUrl(playbackSrc)
    }
  }, [playbackSrc, src])

  if (!src || failed) {
    return <VideoFallback mediaName={mediaName} mediaSize={mediaSize} className={className} compact={compact} />
  }

  return (
    <video
      key={playbackSrc}
      src={playbackSrc}
      controls
      preload="metadata"
      playsInline
      className={className}
      onError={() => setFailed(true)}
    />
  )
}

function dataUrlToBlobUrl(dataUrl) {
  if (!dataUrl || !String(dataUrl).startsWith('data:')) return dataUrl
  try {
    const [header, b64] = String(dataUrl).split(',')
    const mime = header.match(/data:([^;]+)/)?.[1] || 'application/octet-stream'
    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return URL.createObjectURL(new Blob([bytes], { type: mime }))
  } catch {
    return dataUrl
  }
}

export function mediaSrcForPlayback(dataUrl) {
  return dataUrlToBlobUrl(dataUrl)
}

function isPdfDocument(mimetype, fileName) {
  const mime = String(mimetype || '').toLowerCase()
  if (mime.includes('pdf')) return true
  return /\.pdf$/i.test(fileName || '')
}

export function openDocumentPreview(src, fileName) {
  if (!src) return
  const url = dataUrlToBlobUrl(src)
  const opened = window.open(url, '_blank', 'noopener,noreferrer')
  if (!opened && url.startsWith('blob:')) {
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    if (fileName) link.download = fileName
    link.click()
  }
  if (url.startsWith('blob:') && url !== src) {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url)
      } catch {
        /* ignore */
      }
    }, 120_000)
  }
}

/** `compact`: só a linha do arquivo, como nos balões da conversa. */
export function DocumentMediaPreview({ src, mediaName, mimetype, className, compact = false }) {
  const [failed, setFailed] = useState(!src)
  const label = mediaName || 'Documento'
  const pdf = isPdfDocument(mimetype, mediaName)
  const showPage = pdf && !compact
  const previewUrl = useMemo(() => (showPage && src ? dataUrlToBlobUrl(src) : null), [showPage, src])
  const size = useMemo(() => {
    const b64 = String(src || '').split('base64,')[1]
    return b64 ? formatMediaSize(Math.round((b64.length * 3) / 4)) : ''
  }, [src])

  useEffect(() => {
    setFailed(!src)
  }, [src])

  useEffect(() => {
    return () => {
      if (previewUrl?.startsWith('blob:')) revokeMediaPreviewUrl(previewUrl)
    }
  }, [previewUrl])

  const kind = pdf ? 'PDF' : (/\.([a-z0-9]{2,5})$/i.exec(label)?.[1] || 'Arquivo').toUpperCase()
  if (!src || failed) {
    return (
      <div className={`flex items-center gap-3 py-1 ${className || ''}`}>
        <FileText size={22} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink">{label}</p>
          <p className="text-xs text-ink2">Não dá para mostrar aqui</p>
        </div>
      </div>
    )
  }

  return (
    <div className={`space-y-2 ${className || ''}`}>
      <button type="button" onClick={() => openDocumentPreview(src, mediaName)} title="Abrir arquivo" className="flex min-h-11 w-full min-w-[180px] max-w-sm items-center gap-3 rounded-lg text-left">
        <FileText size={22} strokeWidth={1.6} className="shrink-0 text-ink" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-ink">{label}</span>
          <span className="block text-xs text-ink2">{size ? `${kind}, ${size}` : kind}</span>
        </span>
      </button>
      {previewUrl ? (
        <button type="button" onClick={() => openDocumentPreview(src, mediaName)} aria-label={`Abrir ${label}`} className="block w-full min-w-[220px] max-w-sm overflow-hidden rounded-lg border border-line text-left">
          <iframe src={previewUrl} title={label} className="pointer-events-none h-44 w-full bg-[#fff]" onError={() => setFailed(true)} />
        </button>
      ) : null}
    </div>
  )
}

function Lightbox({ src, alt, onClose }) {
  const ref = useOverlay(true, onClose)
  return createPortal(
    <div ref={ref} role="dialog" aria-modal="true" aria-label="Foto ampliada" tabIndex={-1} className="v-fade fixed inset-0 z-[210] flex items-center justify-center bg-[#000]/90 p-4 outline-none" onClick={onClose}>
      <button type="button" aria-label="Fechar" onClick={onClose} className="absolute right-4 top-[max(16px,env(safe-area-inset-top))] z-10 grid h-11 w-11 place-items-center rounded-lg bg-[#000]/60 text-[#fff]">
        <X size={22} strokeWidth={1.6} />
      </button>
      <img src={src} alt={alt || 'Foto ampliada'} className="max-h-[92dvh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
    </div>,
    document.body,
  )
}

export function ImageMediaPreview({ src, alt, className, expandable = true }) {
  const [failed, setFailed] = useState(!src)
  const [expanded, setExpanded] = useState(false)
  const close = useCallback(() => setExpanded(false), [])

  useEffect(() => {
    setFailed(!src)
  }, [src])

  if (!src || failed) {
    return <div className={`flex items-center justify-center rounded-lg border border-line bg-s2 p-4 text-xs text-ink2 ${className || ''}`}>Não dá para mostrar esta foto aqui.</div>
  }

  const thumbnail = <img src={src} alt={alt || ''} className={className} onError={() => setFailed(true)} />
  if (!expandable) return thumbnail
  return (
    <>
      <button type="button" onClick={() => setExpanded(true)} aria-label="Ampliar foto" className="block max-w-full cursor-zoom-in text-left">
        {thumbnail}
      </button>
      {expanded ? <Lightbox src={src} alt={alt} onClose={close} /> : null}
    </>
  )
}

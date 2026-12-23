import { useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { mediaSrcForPlayback, revokeMediaPreviewUrl } from '../common/MediaPreview.jsx'

function formatAudioTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  const s = Math.floor(sec)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
}

const BARS = [4, 10, 16, 8, 20, 12, 18, 6, 14, 22, 9, 17, 11, 19, 7, 15, 21, 10, 13, 8, 16, 12, 5, 18, 14, 9, 20, 11]

/** Barras fixas: o que já tocou acende da esquerda para a direita. */
function StaticWave({ progress }) {
  const filled = Math.round(progress * BARS.length)

  return (
    <div className="flex h-7 flex-1 items-center justify-between" aria-hidden>
      {BARS.map((h, i) => (
        <span
          key={i}
          className={`w-[2.5px] rounded-full ${i < filled ? 'bg-go' : 'bg-ink3/60'}`}
          style={{ height: `${h}px` }}
        />
      ))}
    </div>
  )
}

/**
 * Tocador de áudio do balão.
 * @param {{ src: string, durationHint?: number }} props
 */
export function ChatAudioBubble({ src, durationHint }) {
  const audioRef = useRef(null)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(durationHint > 0 ? durationHint : 0)
  const [failed, setFailed] = useState(false)
  const [useRawSrc, setUseRawSrc] = useState(false)
  const blobRef = useRef(null)

  const playbackSrc = useMemo(() => {
    if (!src) return null
    if (useRawSrc) return src
    if (String(src).startsWith('blob:')) return src
    try {
      const next = mediaSrcForPlayback(src)
      return next || src
    } catch {
      return src
    }
  }, [src, useRawSrc])

  useEffect(() => {
    const prev = blobRef.current
    if (prev && prev !== src && prev !== playbackSrc && String(prev).startsWith('blob:')) {
      revokeMediaPreviewUrl(prev)
    }
    blobRef.current = playbackSrc?.startsWith('blob:') && playbackSrc !== src ? playbackSrc : null
    return () => {
      if (blobRef.current) {
        revokeMediaPreviewUrl(blobRef.current)
        blobRef.current = null
      }
    }
  }, [playbackSrc, src])

  useEffect(() => {
    setPlaying(false)
    setCurrent(0)
    setFailed(false)
    setUseRawSrc(false)
    if (durationHint > 0) setDuration(durationHint)
  }, [src, durationHint])

  function handleAudioError() {
    // 1ª falha com blob: tenta data URL original (alguns iOS falham só no blob)
    if (!useRawSrc && src && playbackSrc !== src) {
      setUseRawSrc(true)
      setFailed(false)
      return
    }
    setFailed(true)
  }

  function togglePlay(e) {
    e.stopPropagation()
    const el = audioRef.current
    if (!el || failed) return
    if (el.paused) {
      void el.play().catch(() => handleAudioError())
    } else {
      el.pause()
    }
  }

  function onSeek(e) {
    e.stopPropagation()
    const el = audioRef.current
    if (!el || !duration) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    el.currentTime = ratio * duration
    setCurrent(el.currentTime)
  }

  if (!src || failed) {
    return (
      <div className="flex min-w-[200px] items-center gap-2.5 py-1 text-sm text-ink2">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-s3 text-ink3">
          <Play size={16} strokeWidth={1.8} aria-hidden />
        </span>
        <span>Não deu para tocar.</span>
        {src ? (
          <button
            type="button"
            className="min-h-9 font-semibold text-go underline underline-offset-2 max-lg:min-h-11"
            onClick={(e) => {
              e.stopPropagation()
              setFailed(false)
              setUseRawSrc((v) => !v)
            }}
          >
            Tentar de novo
          </button>
        ) : null}
      </div>
    )
  }

  const progress = duration > 0 ? Math.min(1, current / duration) : 0
  const timeLabel = playing || current > 0 ? formatAudioTime(current) : formatAudioTime(duration)

  return (
    <div className="flex w-[238px] max-w-full items-center gap-2.5 py-0.5">
      <audio
        key={playbackSrc || src}
        ref={audioRef}
        src={playbackSrc || src}
        preload="metadata"
        playsInline
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false)
          setCurrent(0)
        }}
        onTimeUpdate={() => setCurrent(audioRef.current?.currentTime || 0)}
        onLoadedMetadata={() => {
          const d = audioRef.current?.duration
          if (Number.isFinite(d) && d > 0) setDuration(d)
        }}
        onError={handleAudioError}
      />
      <button
        type="button"
        onClick={togglePlay}
        className="relative grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary text-on-primary transition-colors after:absolute after:-inset-1.5 hover:bg-primary-hover"
        aria-label={playing ? 'Pausar áudio' : 'Ouvir áudio'}
      >
        {playing ? <Pause size={16} strokeWidth={1.8} aria-hidden /> : <Play size={16} strokeWidth={1.8} className="ml-0.5" aria-hidden />}
      </button>
      <button type="button" className="flex min-w-0 flex-1 items-center" onClick={onSeek} aria-label="Ir para um ponto do áudio">
        <StaticWave progress={progress} />
      </button>
      <span className="v-num shrink-0 text-xs text-ink2">{timeLabel}</span>
    </div>
  )
}

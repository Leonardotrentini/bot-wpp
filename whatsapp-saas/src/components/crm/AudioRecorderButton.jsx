import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Mic, Square, Trash2 } from 'lucide-react'
import { ButtonProgress, IconButton } from '../common/Button.jsx'
import {
  blobToAudioAttachment,
  formatRecordSeconds,
  openRecordingStream,
  pickAudioMimeType,
  warmUpAudioRecording,
} from '../../lib/audioRecorder.js'
import { AudioWaveform } from './AudioWaveform.jsx'

function RecordingBar({ children, danger = false }) {
  return (
    <div className={`flex h-11 min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-xl border px-3.5 ${danger ? 'border-err bg-err-bg' : 'border-field bg-s1'}`}>
      {children}
    </div>
  )
}
const Dot = () => <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-err" aria-hidden />

/** Toque curto trava a gravação; segurar grava até soltar. */
const TAP_MS = 350

/**
 * @param {'click'|'hold'} [mode='click'] — 'click': clica para começar e parar. 'hold': segura para gravar, ou toca uma vez e grava com a mão livre.
 * @param {boolean} [autoSendOnStop=false] — se true, onRecorded e o pai pode enviar na hora (hold).
 */
export function AudioRecorderButton({
  disabled,
  onRecorded,
  onError,
  onRecordingChange,
  mode = 'click',
  autoSendOnStop = false,
}) {
  const holdMode = mode === 'hold'
  const [recording, setRecording] = useState(false)
  const [starting, setStarting] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [processing, setProcessing] = useState(false)
  const [slideHint, setSlideHint] = useState(false)
  const [slideDx, setSlideDx] = useState(0)
  const mediaRecorderRef = useRef(null)
  const streamRef = useRef(null)
  const chunksRef = useRef([])
  const timerRef = useRef(null)
  const mimeRef = useRef(null)
  const secondsRef = useRef(0)
  const cancelledRef = useRef(false)
  const startingUiTimerRef = useRef(null)
  const holdPointerIdRef = useRef(null)
  const holdStartXRef = useRef(0)
  const holdActiveRef = useRef(false)
  const holdStartedAtRef = useRef(0)
  const lockedRef = useRef(false)
  const [locked, setLocked] = useState(false)

  useEffect(() => {
    secondsRef.current = seconds
  }, [seconds])

  useEffect(() => {
    warmUpAudioRecording().catch(() => {})
  }, [])

  useEffect(() => {
    return () => {
      if (startingUiTimerRef.current) clearTimeout(startingUiTimerRef.current)
      if (timerRef.current) clearInterval(timerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      onRecordingChange?.(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cleanup only on unmount
  }, [])

  function clearStartingUiTimer() {
    if (startingUiTimerRef.current) {
      clearTimeout(startingUiTimerRef.current)
      startingUiTimerRef.current = null
    }
  }

  function beginStartingUi() {
    clearStartingUiTimer()
    // Hold WA: mostra UI de gravação na hora (sem delay de “preparando”).
    if (holdMode) setStarting(true)
    else startingUiTimerRef.current = setTimeout(() => setStarting(true), 280)
  }

  function setComposerRecording(active) {
    onRecordingChange?.(active)
  }

  function cleanupStream() {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    mediaRecorderRef.current = null
    chunksRef.current = []
    mimeRef.current = null
  }

  function exitRecordingMode() {
    setRecording(false)
    setStarting(false)
    setSeconds(0)
    setSlideHint(false)
    setSlideDx(0)
    setComposerRecording(false)
    holdActiveRef.current = false
    holdPointerIdRef.current = null
    lockedRef.current = false
    setLocked(false)
  }

  async function startRecording() {
    if (starting || recording || processing) return
    const mimeType = pickAudioMimeType()
    if (!mimeType) {
      onError?.('Este navegador não grava áudio.')
      setComposerRecording(false)
      return
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      onError?.('Microfone indisponível neste navegador.')
      setComposerRecording(false)
      return
    }

    setStarting(false)
    beginStartingUi()

    try {
      // Sem esperar o aquecimento: ao recarregar a página ele fica preso até um gesto, e a gravação nunca começava.
      const stream = await openRecordingStream()
      // Gesto já soltou / cancelou enquanto pedia permissão
      if (holdMode && !holdActiveRef.current && !lockedRef.current) {
        stream.getTracks().forEach((t) => t.stop())
        clearStartingUiTimer()
        exitRecordingMode()
        return
      }
      clearStartingUiTimer()
      setStarting(false)
      streamRef.current = stream
      mimeRef.current = mimeType

      const recorder = new MediaRecorder(stream, { mimeType })
      chunksRef.current = []

      recorder.ondataavailable = (e) => {
        if (e.data?.size > 0) chunksRef.current.push(e.data)
      }

      recorder.onstop = async () => {
        if (cancelledRef.current) {
          cancelledRef.current = false
          setProcessing(false)
          cleanupStream()
          exitRecordingMode()
          return
        }
        setProcessing(true)
        try {
          const mime = mimeRef.current || mimeType
          const baseMime = String(mime).split(';')[0].trim() || 'audio/webm'
          const blob = new Blob(chunksRef.current, { type: baseMime })
          const elapsed = secondsRef.current
          if (elapsed < 1 && blob.size < 400) {
            throw new Error(
              holdMode ? 'Segure o microfone para gravar.' : 'Grave pelo menos 1 segundo.',
            )
          }
          if (blob.size < 100) {
            throw new Error('Nenhum som foi gravado. Confira o microfone e tente de novo.')
          }
          const attachment = await blobToAudioAttachment(blob, { durationSeconds: Math.max(elapsed, 1) })
          onRecorded?.(attachment, { autoSend: autoSendOnStop || holdMode })
        } catch (err) {
          onError?.(err?.message || 'Não deu para preparar o áudio.')
        } finally {
          setProcessing(false)
          cleanupStream()
          exitRecordingMode()
        }
      }

      mediaRecorderRef.current = recorder
      recorder.start(200)
      setRecording(true)
      setComposerRecording(true)
      setSeconds(0)
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000)
    } catch {
      clearStartingUiTimer()
      cleanupStream()
      exitRecordingMode()
      onError?.('Libere o microfone no navegador para gravar áudio.')
    }
  }

  function handleMicPointerEnter() {
    warmUpAudioRecording().catch(() => {})
  }

  function stopRecording() {
    const recorder = mediaRecorderRef.current
    if (!recorder || recorder.state === 'inactive') return
    if (recorder.state === 'recording') {
      try {
        recorder.requestData()
      } catch {
        /* ignore */
      }
    }
    recorder.stop()
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }

  function cancelRecording() {
    cancelledRef.current = true
    const recorder = mediaRecorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop()
      } catch {
        /* ignore */
      }
    } else {
      cleanupStream()
      exitRecordingMode()
      cancelledRef.current = false
    }
  }

  function finishHoldGesture(clientX) {
    if (!holdActiveRef.current) return
    const dx = clientX - holdStartXRef.current
    holdActiveRef.current = false
    holdPointerIdRef.current = null
    if (dx < -56) {
      cancelRecording()
      return
    }
    if (Date.now() - holdStartedAtRef.current < TAP_MS) {
      lockedRef.current = true
      setLocked(true)
      return
    }
    const tryStop = () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        stopRecording()
        return true
      }
      return false
    }
    if (!tryStop()) {
      const startedAt = Date.now()
      const wait = setInterval(() => {
        if (tryStop() || Date.now() - startedAt > 4000) {
          clearInterval(wait)
          if (!mediaRecorderRef.current) {
            cleanupStream()
            exitRecordingMode()
          }
        }
      }, 50)
    }
  }

  useEffect(() => {
    if (!holdMode) return undefined
    const clearTextSelection = () => {
      try {
        window.getSelection()?.removeAllRanges()
      } catch {
        /* ignore */
      }
    }
    const onMove = (e) => {
      if (!holdActiveRef.current || e.pointerId !== holdPointerIdRef.current) return
      // Evita seleção de texto / scroll / callout no iOS enquanto desliza pra cancelar
      if (e.cancelable) e.preventDefault()
      clearTextSelection()
      const dx = e.clientX - holdStartXRef.current
      setSlideDx(Math.min(0, dx))
      setSlideHint(dx < -56)
    }
    const onTouchMove = (e) => {
      if (!holdActiveRef.current) return
      if (e.cancelable) e.preventDefault()
      clearTextSelection()
      const t = e.touches?.[0]
      if (!t) return
      const dx = t.clientX - holdStartXRef.current
      setSlideDx(Math.min(0, dx))
      setSlideHint(dx < -56)
    }
    const onUp = (e) => {
      if (!holdActiveRef.current) return
      if (holdPointerIdRef.current != null && e.pointerId !== holdPointerIdRef.current) return
      clearTextSelection()
      finishHoldGesture(e.clientX)
    }
    const onTouchEnd = (e) => {
      if (!holdActiveRef.current) return
      clearTextSelection()
      const t = e.changedTouches?.[0]
      finishHoldGesture(t?.clientX ?? holdStartXRef.current)
    }
    const onCancel = () => {
      if (!holdActiveRef.current) return
      holdActiveRef.current = false
      holdPointerIdRef.current = null
      clearTextSelection()
      cancelRecording()
    }
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    // iOS Safari: seleção de texto vem do touchmove, não só do pointer
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd)
    window.addEventListener('touchcancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onCancel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- listeners estáveis via refs
  }, [holdMode])

  // Trava user-select no documento enquanto o gesto de hold está ativo
  useEffect(() => {
    if (!holdMode) return undefined
    const active = recording || starting || processing
    if (!active) return undefined
    const prevUserSelect = document.body.style.userSelect
    const prevWebkitUserSelect = document.body.style.webkitUserSelect
    const prevTouchCallout = document.body.style.webkitTouchCallout
    document.body.style.userSelect = 'none'
    document.body.style.webkitUserSelect = 'none'
    document.body.style.webkitTouchCallout = 'none'
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      /* ignore */
    }
    return () => {
      document.body.style.userSelect = prevUserSelect
      document.body.style.webkitUserSelect = prevWebkitUserSelect
      document.body.style.webkitTouchCallout = prevTouchCallout
    }
  }, [holdMode, recording, starting, processing])

  function onHoldPointerDown(e) {
    if (disabled || processing) return
    if (e.button != null && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {
      /* ignore */
    }
    holdActiveRef.current = true
    holdStartedAtRef.current = Date.now()
    lockedRef.current = false
    holdPointerIdRef.current = e.pointerId
    holdStartXRef.current = e.clientX
    setSlideHint(false)
    setSlideDx(0)
    try {
      window.getSelection()?.removeAllRanges()
    } catch {
      /* ignore */
    }
    // Esconde textarea/+ IMEDIATAMENTE (antes do getUserMedia)
    setComposerRecording(true)
    void startRecording()
  }

  const timer = <span className="v-num pointer-events-none shrink-0 text-sm text-ink" role="timer">{formatRecordSeconds(seconds)}</span>

  if (processing) {
    return (
      <RecordingBar>
        <span className="flex flex-1 items-center gap-3 text-sm text-ink2" role="status">
          {holdMode ? 'Enviando áudio' : 'Preparando áudio'} <ButtonProgress />
        </span>
      </RecordingBar>
    )
  }

  // Segurando: a barra ocupa o lugar do campo e o gesto continua no botão.
  if (holdMode && !locked && (recording || starting)) {
    return (
      <div className="relative flex w-full min-w-0 flex-1 touch-none select-none items-center gap-2" style={{ WebkitUserSelect: 'none', WebkitTouchCallout: 'none' }} onContextMenu={(e) => e.preventDefault()}>
        <div className="absolute inset-0 z-10 touch-none select-none" aria-hidden />
        <RecordingBar danger={slideHint}>
          <Dot />
          {timer}
          <span className={`pointer-events-none min-w-0 flex-1 truncate text-center text-sm ${slideHint ? 'font-semibold text-err' : 'text-ink2'}`} style={{ transform: `translateX(${Math.max(slideDx, -80)}px)` }}>
            {slideHint ? 'Solte para cancelar' : 'Deslize para cancelar'}
          </span>
        </RecordingBar>
        <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl text-on-primary ${slideHint ? 'bg-danger' : 'bg-primary'}`} aria-hidden>
          <Mic size={22} strokeWidth={1.6} />
        </span>
      </div>
    )
  }

  if (starting || recording) {
    const cancel = () => {
      if (recording) return cancelRecording()
      lockedRef.current = false
      cleanupStream()
      exitRecordingMode()
    }
    return (
      <div className="flex w-full min-w-0 flex-1 items-center gap-2">
        <IconButton icon={Trash2} label="Cancelar gravação" onClick={cancel} />
        <RecordingBar>
          <Dot />
          {timer}
          {recording ? <AudioWaveform stream={streamRef.current} active={recording} /> : <span className="flex-1 text-sm text-ink2">Abrindo o microfone</span>}
        </RecordingBar>
        <button
          type="button"
          onClick={stopRecording}
          disabled={!recording}
          aria-label={holdMode ? 'Enviar áudio' : 'Parar gravação'}
          title={holdMode ? 'Enviar áudio' : 'Parar gravação'}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary text-on-primary hover:bg-primary-hover disabled:opacity-45"
        >
          {holdMode ? <ArrowUp size={22} strokeWidth={1.8} aria-hidden /> : <Square size={16} strokeWidth={1.8} fill="currentColor" aria-hidden />}
        </button>
      </div>
    )
  }

  if (holdMode) {
    return (
      <button
        type="button"
        disabled={disabled}
        onPointerEnter={handleMicPointerEnter}
        onPointerDown={onHoldPointerDown}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          lockedRef.current = true
          setLocked(true)
          setComposerRecording(true)
          void startRecording()
        }}
        onContextMenu={(e) => e.preventDefault()}
        className="grid h-11 w-11 shrink-0 touch-none select-none place-items-center rounded-xl border border-line bg-s1 text-ink disabled:opacity-45"
        title="Gravar áudio: toque, ou segure e solte para enviar"
        aria-label="Gravar áudio"
      >
        <Mic size={22} strokeWidth={1.6} aria-hidden />
      </button>
    )
  }

  return <IconButton icon={Mic} label="Gravar áudio" disabled={disabled} onClick={startRecording} onPointerEnter={handleMicPointerEnter} />
}

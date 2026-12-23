import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Camera, SwitchCamera, Video, X } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { useOverlay } from '../../hooks/useOverlay.js'
import { rememberCamPermission } from '../../lib/mediaPermissions.js'

function pickVideoRecorderMime() {
  if (typeof MediaRecorder === 'undefined') return null
  // Backend CRM exige MP4 — só gravamos se o browser gerar MP4.
  const candidates = ['video/mp4', 'video/mp4;codecs=avc1', 'video/mp4;codecs=h264']
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || null
}

function stopStream(stream) {
  stream?.getTracks?.().forEach((t) => {
    try {
      t.stop()
    } catch {
      /* ignore */
    }
  })
}

/**
 * Câmera em tela cheia no celular. A foto ou o vídeo volta para a conversa
 * como anexo, com prévia e legenda: nada sai direto daqui.
 * Vídeo só quando o aparelho grava MP4; senão abre o gravador dele.
 */
export function ChatCameraCapture({ open, onClose, onCapture, onError }) {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const recorderRef = useRef(null)
  const chunksRef = useRef([])
  const timerRef = useRef(null)
  const fileVideoRef = useRef(null)

  const [mode, setMode] = useState('photo') // photo | video
  const [facing, setFacing] = useState('environment')
  const [ready, setReady] = useState(false)
  const [starting, setStarting] = useState(false)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [preview, setPreview] = useState(null) // { url, file, type }
  const [mp4Ok, setMp4Ok] = useState(() => Boolean(pickVideoRecorderMime()))

  const cleanupPreview = useCallback(() => {
    if (preview?.url) URL.revokeObjectURL(preview.url)
    setPreview(null)
  }, [preview])

  const closeAll = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    try {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
    } catch {
      /* ignore */
    }
    recorderRef.current = null
    stopStream(streamRef.current)
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    cleanupPreview()
    setReady(false)
    setRecording(false)
    setStarting(false)
    setSeconds(0)
    onClose?.()
  }, [cleanupPreview, onClose])

  const startCamera = useCallback(
    async (nextFacing = facing) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        onError?.('Este navegador não abre a câmera.')
        return
      }
      setStarting(true)
      setReady(false)
      stopStream(streamRef.current)
      streamRef.current = null
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: mode === 'video',
          video: {
            facingMode: { ideal: nextFacing },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
        })
        streamRef.current = stream
        rememberCamPermission()
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        setReady(true)
      } catch {
        onError?.('Libere a câmera no navegador para tirar foto ou gravar vídeo.')
      } finally {
        setStarting(false)
      }
    },
    [facing, mode, onError],
  )

  useEffect(() => {
    if (!open) return undefined
    setMp4Ok(Boolean(pickVideoRecorderMime()))
    setMode('photo')
    setFacing('environment')
    startCamera('environment')
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
      } catch {
        /* ignore */
      }
      stopStream(streamRef.current)
      streamRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- abrir uma vez por `open`
  }, [open])

  useEffect(() => {
    if (!open || preview) return
    startCamera(facing)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  const shellRef = useOverlay(open, closeAll)

  if (!open) return null

  async function flipCamera() {
    const next = facing === 'environment' ? 'user' : 'environment'
    setFacing(next)
    await startCamera(next)
  }

  function takePhoto() {
    const video = videoRef.current
    if (!video || !ready) return
    const w = video.videoWidth || 1280
    const h = video.videoHeight || 720
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(video, 0, 0, w, h)
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          onError?.('Não deu para tirar a foto. Tente de novo.')
          return
        }
        const file = new File([blob], `foto-${Date.now()}.jpg`, { type: 'image/jpeg' })
        const url = URL.createObjectURL(blob)
        stopStream(streamRef.current)
        streamRef.current = null
        setReady(false)
        setPreview({ url, file, type: 'image' })
      },
      'image/jpeg',
      0.92,
    )
  }

  function startVideoRecording() {
    const mime = pickVideoRecorderMime()
    if (!mime || !streamRef.current) {
      fileVideoRef.current?.click()
      return
    }
    chunksRef.current = []
    try {
      const recorder = new MediaRecorder(streamRef.current, { mimeType: mime })
      recorder.ondataavailable = (e) => {
        if (e.data?.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: 'video/mp4' })
        if (blob.size < 500) {
          onError?.('Vídeo muito curto. Tente de novo.')
          setRecording(false)
          return
        }
        const file = new File([blob], `video-${Date.now()}.mp4`, { type: 'video/mp4' })
        const url = URL.createObjectURL(blob)
        stopStream(streamRef.current)
        streamRef.current = null
        setReady(false)
        setPreview({ url, file, type: 'video' })
        setRecording(false)
      }
      recorderRef.current = recorder
      recorder.start(250)
      setRecording(true)
      setSeconds(0)
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000)
    } catch {
      onError?.('Não deu para gravar vídeo neste aparelho.')
      fileVideoRef.current?.click()
    }
  }

  function stopVideoRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.requestData?.()
      } catch {
        /* ignore */
      }
      recorder.stop()
    }
  }

  function confirmUse() {
    if (!preview?.file) return
    onCapture?.(preview.file)
    if (preview.url) URL.revokeObjectURL(preview.url)
    setPreview(null)
    closeAll()
  }

  function retake() {
    cleanupPreview()
    startCamera(facing)
  }

  const mm = String(Math.floor(seconds / 60)).padStart(1, '0')
  const ss = String(seconds % 60).padStart(2, '0')

  const dark = 'grid h-11 w-11 place-items-center rounded-lg bg-[#000]/50 text-[#fff]'
  const shutter = 'grid h-[72px] w-[72px] place-items-center rounded-full border-4 border-[#fff] disabled:opacity-40'
  return createPortal(
    <div ref={shellRef} tabIndex={-1} className="fixed inset-0 z-[198] flex flex-col bg-[#000] text-[#fff] outline-none" role="dialog" aria-modal="true" aria-label="Câmera">
      <input
        ref={fileVideoRef}
        type="file"
        accept="video/*,video/mp4,video/quicktime,.mp4,.mov,.m4v"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) {
            onCapture?.(file)
            closeAll()
          }
        }}
      />

      <div className="flex items-center justify-between gap-2 px-3 pb-2 pt-[max(12px,env(safe-area-inset-top))]">
        <button type="button" onClick={closeAll} className={dark} aria-label="Fechar câmera">
          <X size={22} strokeWidth={1.6} />
        </button>
        {preview ? null : (
          <Segmented
            label="O que gravar"
            className="bg-bg"
            value={mode}
            onChange={(next) => {
              if (next === 'video' && !mp4Ok) fileVideoRef.current?.click()
              else setMode(next)
            }}
            options={[
              { value: 'photo', label: 'Foto', disabled: recording },
              { value: 'video', label: 'Vídeo', disabled: recording },
            ]}
          />
        )}
        {preview || recording ? (
          <span className="w-11" />
        ) : (
          <button type="button" onClick={flipCamera} className={dark} aria-label="Virar câmera">
            <SwitchCamera size={22} strokeWidth={1.6} />
          </button>
        )}
      </div>

      <div className="relative min-h-0 flex-1">
        {preview ? (
          preview.type === 'video' ? (
            <video src={preview.url} controls playsInline className="h-full w-full object-contain" />
          ) : (
            <img src={preview.url} alt="Foto tirada agora" className="h-full w-full object-contain" />
          )
        ) : (
          <>
            <video ref={videoRef} playsInline muted autoPlay className="h-full w-full object-cover" />
            {starting ? <p className="absolute inset-0 grid place-items-center text-sm" role="status">Abrindo a câmera</p> : null}
            {recording ? (
              <p className="v-num absolute left-1/2 top-4 flex -translate-x-1/2 items-center gap-2 rounded-lg bg-[#000]/70 px-3 py-1.5 text-sm font-semibold" role="timer">
                <span className="h-2 w-2 rounded-full bg-danger" aria-hidden /> {mm}:{ss}
              </p>
            ) : null}
          </>
        )}
      </div>

      <div className="flex items-center justify-center gap-3 px-4 pb-[max(20px,env(safe-area-inset-bottom))] pt-5">
        {preview ? (
          <>
            <Button variant="secondary" size="lg" className="flex-1" onClick={retake}>
              Refazer
            </Button>
            <Button size="lg" className="flex-1" onClick={confirmUse}>
              {preview.type === 'video' ? 'Usar vídeo' : 'Usar foto'}
            </Button>
          </>
        ) : mode === 'photo' ? (
          <button type="button" disabled={!ready || starting} onClick={takePhoto} className={shutter} aria-label="Tirar foto">
            <span className="grid h-14 w-14 place-items-center rounded-full bg-[#fff] text-[#111]">
              <Camera size={26} strokeWidth={1.6} />
            </span>
          </button>
        ) : recording ? (
          <button type="button" onClick={stopVideoRecording} className={shutter} aria-label="Parar vídeo">
            <span className="h-7 w-7 rounded-md bg-danger" />
          </button>
        ) : (
          <button type="button" disabled={!ready || starting} onClick={startVideoRecording} className={shutter} aria-label="Gravar vídeo">
            <Video size={26} strokeWidth={1.6} />
          </button>
        )}
      </div>
      {!mp4Ok && mode === 'photo' ? <p className="px-4 pb-3 text-center text-xs text-[#fff]/80">Neste aparelho, o vídeo abre a câmera do próprio celular.</p> : null}
    </div>,
    document.body,
  )
}

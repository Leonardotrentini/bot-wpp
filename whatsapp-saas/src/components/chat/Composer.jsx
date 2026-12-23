import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowUp, FileText, Film, Mic, Paperclip, Plus, Reply, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { formatMediaSize } from '../common/MediaPreview.jsx'
import { AudioRecorderButton } from '../crm/AudioRecorderButton.jsx'
import { ChatAttachSheet } from '../crm/ChatAttachSheet.jsx'
import { ChatCameraCapture } from '../crm/ChatCameraCapture.jsx'
import { ChatEmojiPicker } from '../crm/ChatEmojiPicker.jsx'
import { ChatQuickRepliesMenu } from '../crm/ChatQuickRepliesMenu.jsx'
import { getCrmQuickReplyContent } from '../../services/api.js'
import { revokeAudioPreview, warmUpAudioRecording } from '../../lib/audioRecorder.js'
import { AUDIO_MAX_BYTES, DOCUMENT_MAX_BYTES, IMAGE_MAX_BYTES, VIDEO_FILE_ACCEPT, VIDEO_MAX_BYTES, audioMaxLabel, documentMaxLabel, imageMaxLabel, isAcceptedChatVideo, stripBase64Payload, videoMaxLabel } from '../../lib/mediaLimits.js'
import { mediaTypeFromMime, previewParts, quotedName } from './chatHelpers.js'
import { getComposer, patchComposer, useComposer } from './conversationStore.js'

const SLASH = /(?:^|\s)\/([a-z0-9_-]*)$/i
const ANY_FILE = `image/*,${VIDEO_FILE_ACCEPT},audio/*,.mp3,.ogg,.m4a,.pdf,application/pdf`
const LIMITS = { image: [IMAGE_MAX_BYTES, 'A foto', imageMaxLabel], video: [VIDEO_MAX_BYTES, 'O vídeo', videoMaxLabel], audio: [AUDIO_MAX_BYTES, 'O áudio', audioMaxLabel], document: [DOCUMENT_MAX_BYTES, 'O documento', documentMaxLabel] }

function mimeOf(file, type) {
  if (file.type) return file.type
  if (type === 'image') return 'image/jpeg'
  if (type === 'document') return 'application/pdf'
  if (type !== 'video') return 'audio/mpeg'
  // O iPhone manda .MOV sem tipo: o servidor precisa saber para converter.
  if (/\.mov$/i.test(file.name || '')) return 'video/quicktime'
  return /\.m4v$/i.test(file.name || '') ? 'video/x-m4v' : 'video/mp4'
}

function AttachmentPreview({ attachment: a, onRemove }) {
  const src = useMemo(() => (a.type === 'image' || a.type === 'video' ? `data:${a.mime};base64,${a.base64}` : null), [a])
  const Icon = { video: Film, audio: Mic, document: FileText }[a.type] || Paperclip
  const label = { image: 'Foto', video: 'Vídeo', audio: 'Áudio', document: 'Documento' }[a.type] || 'Arquivo'
  return (
    <div data-attachment className="flex items-center gap-3 border-b border-line p-2.5">
      {a.type === 'image' ? (
        <img src={src} alt="Prévia da foto" className="h-20 w-20 shrink-0 rounded-lg object-cover" />
      ) : a.type === 'video' ? (
        <video src={src} muted playsInline aria-label="Prévia do vídeo" className="h-20 w-20 shrink-0 rounded-lg bg-s3 object-cover" />
      ) : (
        <Icon size={24} strokeWidth={1.6} className="mx-1 shrink-0 text-ink2" aria-hidden />
      )}
      <div className="min-w-0 flex-1 text-sm">
        <p className="truncate font-semibold text-ink">{a.name || label}</p>
        <p className="text-xs text-ink2">
          {label}, {formatMediaSize(Math.round((String(a.base64 || '').length * 3) / 4))}
        </p>
        {a.type === 'audio' ? <audio src={a.previewUrl || `data:${a.mime};base64,${a.base64}`} controls className="mt-1.5 h-9 w-full max-w-xs" /> : null}
      </div>
      <IconButton icon={X} label="Tirar anexo" onClick={onRemove} />
    </div>
  )
}

/** Campo de mensagem. Texto, anexo e resposta pertencem à conversa, não à tela. */
export function Composer({ conversationId: id, contact, group, phone, offline, keyboardOpen, quickReplies, onQuickRepliesChange, toast, onSend, onSale, onReminder, onTag, onNote }) {
  const { draft, attachment, replyTo } = useComposer(id)
  const inputRef = useRef(null)
  const fileRef = useRef(null)
  const galleryRef = useRef(null)
  const documentRef = useRef(null)
  const [recording, setRecording] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [camera, setCamera] = useState(false)
  const [quickOpen, setQuickOpen] = useState(false)
  const [slashOff, setSlashOff] = useState(null)
  const [cursor, setCursor] = useState(0)

  const slash = SLASH.exec(draft)?.[1]?.toLowerCase()
  const suggestions = useMemo(() => (slash == null ? [] : quickReplies.filter((q) => q.shortcut.toLowerCase().includes(slash) || (q.title || '').toLowerCase().includes(slash)).slice(0, 8)), [slash, quickReplies])
  const showSlash = suggestions.length > 0 && slashOff !== draft
  const at = Math.min(cursor, suggestions.length - 1)
  const canSend = Boolean(draft.trim() || attachment) && !offline

  const focus = useCallback(() => requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true })), [])

  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, phone ? 112 : 168)}px`
  }, [draft, phone, recording, attachment])
  useEffect(() => {
    if (!phone) focus()
    const t = setTimeout(() => warmUpAudioRecording().catch(() => {}), 600)
    return () => clearTimeout(t)
  }, [phone, focus])
  useEffect(() => {
    if (replyTo) focus()
  }, [replyTo, focus])

  const submit = () => {
    if (!canSend) return
    // Lê do armazenamento: vale o que está escrito agora nesta conversa.
    const { draft: body, attachment: file, replyTo: quoted } = getComposer(id)
    if (onSend(id, { body, attachment: file, replyTo: quoted })) patchComposer(id, { draft: '', attachment: null, replyTo: null })
    focus()
  }

  const addFile = (file) => {
    if (!file) return
    const type = mediaTypeFromMime(file.type, file.name)
    if (type === 'none') return toast.error('Dá para enviar foto, vídeo MP4 ou MOV, áudio e PDF.')
    if (type === 'video' && !isAcceptedChatVideo(file)) return toast.error('O vídeo precisa ser MP4 ou MOV.')
    const [max, name, label] = LIMITS[type]
    if (file.size > max) return toast.error(`${name} passa do limite de ${label.replace('MB', ' MB')}.`)
    const reader = new FileReader()
    reader.onerror = () => toast.error('Não deu para ler o arquivo.')
    reader.onload = () => {
      patchComposer(id, { attachment: { base64: stripBase64Payload(reader.result), mime: mimeOf(file, type), name: file.name, type } })
      focus()
    }
    reader.readAsDataURL(file)
  }
  const onFile = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    addFile(file)
  }
  const onPaste = (e) => {
    const file = [...(e.clipboardData?.items || [])].find((it) => it.type.startsWith('image/'))?.getAsFile()
    if (!file) return
    e.preventDefault()
    if (attachment) return toast.error('Tire o anexo atual para colar outra foto.')
    addFile(new File([file], `foto-${Date.now()}.${(file.type.split('/')[1] || 'png').split('+')[0]}`, { type: file.type }))
  }
  const removeAttachment = () => {
    revokeAudioPreview(attachment)
    patchComposer(id, { attachment: null })
  }

  const applyQuickReply = async (qr) => {
    patchComposer(id, (c) => {
      const base = c.draft.replace(/\/[a-z0-9_-]*$/i, '').trimEnd()
      return { draft: qr.body ? (base ? `${base} ${qr.body}` : qr.body) : base }
    })
    focus()
    if (!qr.hasMedia) return
    try {
      const { data } = await getCrmQuickReplyContent(qr.id)
      const full = data.quickReply
      if (full?.mediaBase64) patchComposer(id, { attachment: { base64: stripBase64Payload(full.mediaBase64), mime: full.mediaMime || 'image/jpeg', name: full.mediaName || 'arquivo', type: full.mediaType } })
    } catch {
      toast.error('O texto entrou, mas o arquivo da mensagem pronta não carregou.')
    }
  }

  const insertEmoji = (emoji) => {
    const el = inputRef.current
    const start = el?.selectionStart ?? draft.length
    const end = el?.selectionEnd ?? start
    patchComposer(id, (c) => ({ draft: `${c.draft.slice(0, start)}${emoji}${c.draft.slice(end)}` }))
    requestAnimationFrame(() => {
      inputRef.current?.setSelectionRange(start + emoji.length, start + emoji.length)
      if (!phone) inputRef.current?.focus()
    })
  }

  const onKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return
    if (showSlash) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
      if (step) {
        e.preventDefault()
        return setCursor((at + step + suggestions.length) % suggestions.length)
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        setCursor(0)
        return applyQuickReply(suggestions[at])
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        return setSlashOff(draft)
      }
    }
    if (e.key === 'Escape' && replyTo) {
      e.preventDefault()
      return patchComposer(id, { replyTo: null })
    }
    if (e.key === 'Enter' && !e.shiftKey && !phone) {
      e.preventDefault()
      submit()
    }
  }

  const recorder = (
    <AudioRecorderButton
      key="audio"
      mode={phone ? 'hold' : 'click'}
      disabled={offline}
      onRecordingChange={setRecording}
      onError={(msg) => toast.error(msg)}
      onRecorded={(file, { autoSend } = {}) => {
        if (!autoSend) {
          patchComposer(id, { attachment: file })
          return focus()
        }
        if (onSend(id, { attachment: file, replyTo: getComposer(id).replyTo })) patchComposer(id, { replyTo: null })
      }}
    />
  )
  const placeholder = offline ? 'Conecte o WhatsApp para enviar' : attachment && attachment.type !== 'audio' ? 'Escreva uma legenda' : phone ? 'Mensagem' : 'Escreva uma mensagem'
  const field = (
    <textarea
      ref={inputRef}
      rows={1}
      value={draft}
      onChange={(e) => patchComposer(id, { draft: e.target.value })}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      placeholder={placeholder}
      aria-label={group ? 'Mensagem para o grupo' : 'Mensagem'}
      aria-autocomplete="list"
      aria-expanded={showSlash}
      className="vg-scrollbar block w-full resize-none bg-transparent text-sm leading-[21px] text-ink outline-none placeholder:text-ink3 max-lg:text-base max-lg:leading-6"
    />
  )
  const extras = (
    <>
      {replyTo ? (
        <div data-reply className="flex items-center gap-2.5 border-b border-line py-1 pl-3.5 pr-1">
          <Reply size={18} strokeWidth={1.6} className="shrink-0 text-go" aria-hidden />
          <div className="min-w-0 flex-1 text-sm">
            <p className="truncate text-xs font-semibold text-go">{quotedName(replyTo, contact)}</p>
            <p className="truncate text-ink2">{previewParts(replyTo.body).text || { image: 'Foto', video: 'Vídeo', audio: 'Áudio', document: 'Documento' }[replyTo.mediaKind] || 'Mensagem'}</p>
          </div>
          <IconButton icon={X} label="Cancelar resposta" onClick={() => patchComposer(id, { replyTo: null })} />
        </div>
      ) : null}
      {attachment ? <AttachmentPreview attachment={attachment} onRemove={removeAttachment} /> : null}
    </>
  )
  const box = 'rounded-xl border border-field bg-s1 transition-[border-color,box-shadow] duration-[120ms] focus-within:border-go focus-within:shadow-[0_0_0_1px_var(--v-go)]'

  return (
    <div className="relative">
      {showSlash ? (
        <ul role="listbox" aria-label="Mensagens prontas" className="v-in vg-scrollbar absolute bottom-full left-0 z-20 mb-2 max-h-64 w-[380px] max-w-full overflow-y-auto rounded-xl border border-line bg-s3 p-1.5 shadow-xl">
          {suggestions.map((q, i) => (
            <li
              key={q.id}
              role="option"
              aria-selected={i === at}
              onMouseEnter={() => setCursor(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyQuickReply(q)}
              className={`cursor-pointer rounded-lg px-2.5 py-2 text-sm max-lg:min-h-11 ${i === at ? 'bg-s2' : ''}`}
            >
              <span className="font-semibold text-ink">/{q.shortcut}</span>
              <span className="block truncate text-ink2">{q.body || q.title || 'Arquivo'}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {offline ? (
        <p className="mb-2 text-sm text-ink2">
          O WhatsApp está desconectado. O que você escrever fica guardado.{' '}
          <Link to="/dashboard/connect" className="font-semibold text-go underline underline-offset-2">
            Conectar
          </Link>
        </p>
      ) : null}

      {phone ? (
        <div className={`flex items-end gap-1.5 ${keyboardOpen ? '' : 'pb-[env(safe-area-inset-bottom)]'}`}>
          {recording ? null : <IconButton icon={Plus} size={24} label="Anexar ou registrar" onClick={() => setSheet(true)} aria-haspopup="dialog" />}
          {recording ? null : (
            <div className={`min-w-0 flex-1 ${box}`}>
              {extras}
              <div className="flex items-end">
                <div className="min-w-0 flex-1 py-[9px] pl-3.5">{field}</div>
                <ChatEmojiPicker onPick={insertEmoji} className="!h-[42px]" />
              </div>
            </div>
          )}
          {recording || !(draft.trim() || attachment) ? (
            recorder
          ) : (
            <button type="button" onClick={submit} onPointerDown={(e) => e.preventDefault()} disabled={!canSend} aria-label="Enviar" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary text-on-primary active:bg-primary-press disabled:opacity-45">
              <ArrowUp size={22} strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </div>
      ) : (
        <div className={box}>
          {extras}
          <div className="px-3.5 pb-1 pt-3">{field}</div>
          <div className="flex items-center gap-0.5 p-1.5">
            {recording ? null : (
              <>
                <IconButton icon={Paperclip} label="Anexar arquivo" onClick={() => fileRef.current?.click()} />
                <ChatEmojiPicker onPick={insertEmoji} />
                <ChatQuickRepliesMenu quickReplies={quickReplies} onQuickRepliesChange={onQuickRepliesChange} onApply={applyQuickReply} draft={draft} open={quickOpen} onOpenChange={setQuickOpen} />
              </>
            )}
            {recorder}
            {recording ? null : (
              <>
                <span className="ml-auto mr-2.5 text-xs text-ink3">Enter envia</span>
                <Button size="sm" onClick={submit} disabled={!canSend}>
                  Enviar
                </Button>
              </>
            )}
          </div>
        </div>
      )}

      <input ref={fileRef} type="file" accept={ANY_FILE} className="hidden" data-file="any" onChange={onFile} />
      <input ref={galleryRef} type="file" accept={`image/*,${VIDEO_FILE_ACCEPT}`} className="hidden" data-file="gallery" onChange={onFile} />
      <input ref={documentRef} type="file" accept=".pdf,application/pdf" className="hidden" data-file="document" onChange={onFile} />
      {phone ? (
        <>
          <ChatAttachSheet
            open={sheet}
            onClose={() => setSheet(false)}
            onCamera={() => setCamera(true)}
            onGallery={() => galleryRef.current?.click()}
            onDocument={() => documentRef.current?.click()}
            onQuickReply={() => setQuickOpen(true)}
            onSale={onSale}
            onReminder={onReminder}
            onTag={onTag}
            onNote={onNote}
          />
          <ChatQuickRepliesMenu quickReplies={quickReplies} onQuickRepliesChange={onQuickRepliesChange} onApply={applyQuickReply} draft={draft} open={quickOpen} onOpenChange={setQuickOpen} />
          <ChatCameraCapture open={camera} onClose={() => setCamera(false)} onCapture={addFile} onError={(msg) => toast.error(msg)} />
        </>
      ) : null}
    </div>
  )
}

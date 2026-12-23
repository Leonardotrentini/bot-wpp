import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Braces, FileText, Film, Image as ImageIcon, Link2, Mic, Paperclip, Plus, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Menu } from '../common/Menu.jsx'
import { Modal } from '../common/Modal.jsx'
import { ImageMediaPreview, VideoMediaPreview, formatMediaSize, revokeMediaPreviewUrl } from '../common/MediaPreview.jsx'
import { AudioRecorderButton } from './AudioRecorderButton.jsx'
import { ChatEmojiPicker } from './ChatEmojiPicker.jsx'
import { FlowRecordingDelay } from './FlowRecordingDelay.jsx'
import { isUrl } from './flows/flowText.js'
import { FLOW_FILE_ACCEPT, FLOW_MEDIA_LABELS, attachFlowMediaFromFile, emptyFlowMessageMedia, normalizeFlowLink } from '../../lib/flowMedia.js'
import { audioMaxLabel, documentMaxLabel, imageMaxLabel, videoMaxLabel } from '../../lib/mediaLimits.js'

const MAX_TEXT = 4096
const ICON = { image: ImageIcon, video: Film, audio: Mic, document: FileText }
const textClass = 'whitespace-pre-wrap break-words text-sm leading-5 max-lg:text-base max-lg:leading-6'

/** Texto que cresce com o conteúdo e destaca {nome}. O destaque é uma camada atrás do campo. */
function MessageText({ inputRef, value, onChange, placeholder, label, invalid }) {
  const own = useRef(null)
  const ref = inputRef || own
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const fit = () => {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [value, ref])
  return (
    <div className="relative">
      <div aria-hidden className={`pointer-events-none absolute inset-0 text-transparent ${textClass}`}>
        {String(value || '').split(/(\{(?:primeiro_)?nome\})/gi).map((part, i) => (i % 2 ? <mark key={i} className="rounded bg-sel text-transparent shadow-[0_0_0_2px_var(--v-sel)]">{part}</mark> : part))}
      </div>
      <textarea
        ref={ref}
        rows={2}
        value={value || ''}
        maxLength={MAX_TEXT}
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`relative block min-h-11 w-full resize-none overflow-hidden bg-transparent p-0 text-ink outline-none placeholder:text-ink3 focus-visible:outline-none ${textClass}`}
      />
    </div>
  )
}

function LinkDialog({ open, onClose, onInsert }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    setText('')
    setError('')
  }, [open])
  const submit = (e) => {
    e.preventDefault()
    const url = normalizeFlowLink(text)
    if (!isUrl(url)) return setError('Cole um endereço completo, como loja.com.br/catalogo.')
    onInsert(url)
    return onClose()
  }
  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title="Colocar link"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form="fluxo-link" disabled={!text.trim()}>Colocar link</Button>
        </>
      }
    >
      <form id="fluxo-link" onSubmit={submit}>
        <Input
          label="Endereço"
          data-autofocus=""
          inputMode="url"
          autoCapitalize="none"
          placeholder="loja.com.br/catalogo"
          value={text}
          error={error}
          onChange={(e) => {
            setText(e.target.value)
            setError('')
          }}
        />
      </form>
    </Modal>
  )
}

function Attached({ action, onRemove }) {
  const src = action.mediaPreviewUrl || action.mediaBase64 || null
  const Icon = ICON[action.mediaType] || Paperclip
  return (
    <div className="flex items-start gap-3 border-t border-line pt-3">
      <Icon size={20} strokeWidth={1.6} className="mt-2 shrink-0 text-ink2 max-lg:mt-3" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="flex min-h-9 flex-wrap items-center gap-x-2 text-sm max-lg:min-h-11">
          <span className="min-w-0 truncate font-medium">{action.mediaName || FLOW_MEDIA_LABELS[action.mediaType] || 'Arquivo'}</span>
          {action.mediaSize ? <span className="v-num text-xs text-ink3">{formatMediaSize(action.mediaSize)}</span> : null}
        </p>
        {src && action.mediaType === 'audio' ? <audio src={src} controls preload="metadata" className="h-10 w-full max-w-sm" /> : null}
        {src && action.mediaType === 'video' ? <VideoMediaPreview src={src} mediaName={action.mediaName} mediaSize={action.mediaSize} compact className="max-h-36 rounded-lg" /> : null}
        {src && action.mediaType === 'image' ? <ImageMediaPreview src={src} alt="Foto da mensagem" className="max-h-36 rounded-lg object-cover" /> : null}
      </div>
      <IconButton icon={X} size={18} label="Tirar o arquivo" onClick={onRemove} />
    </div>
  )
}

/** Mensagem do fluxo: texto, nome do contato, emoji, link, arquivo, áudio gravado e variações. */
export function FlowMessageMedia({ action, onChange, onError, error }) {
  const fileRef = useRef(null)
  const textRef = useRef(null)
  const [reading, setReading] = useState(false)
  const [link, setLink] = useState(false)
  const [fileError, setFileError] = useState('')
  const media = action.mediaType || 'none'
  const variants = Array.isArray(action.bodyVariants) ? action.bodyVariants : []

  const fail = (msg) => {
    setFileError(msg)
    if (!msg) return
    onError?.(msg)
  }
  const setMedia = (patch) => {
    revokeMediaPreviewUrl(action.mediaPreviewUrl)
    setFileError('')
    onChange(patch)
  }
  const pick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setReading(true)
    try {
      const result = await attachFlowMediaFromFile(file)
      if (result.error) fail(result.error)
      else setMedia(result.patch)
    } catch {
      fail('Não deu para ler este arquivo. Tente outro.')
    } finally {
      setReading(false)
    }
  }
  const insert = (text, newLine) => {
    const el = textRef.current
    const body = action.body || ''
    const start = el?.selectionStart ?? body.length
    const end = el?.selectionEnd ?? body.length
    const piece = `${newLine && start > 0 && body[start - 1] !== '\n' ? '\n' : ''}${text}${newLine && end < body.length && !/\s/.test(body[end]) ? '\n' : ''}`
    const next = body.slice(0, start) + piece + body.slice(end)
    if (next.length > MAX_TEXT) return
    onChange({ body: next })
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + piece.length, start + piece.length)
    })
  }
  const setVariant = (i, text) => onChange({ bodyVariants: variants.map((v, k) => (k === i ? text : v)) })
  const quiet = 'inline-flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-ink2 hover:bg-s2 hover:text-ink disabled:opacity-45 max-lg:h-11 max-lg:text-[15px]'

  return (
    <div className="space-y-3">
      <MessageText
        inputRef={textRef}
        value={action.body}
        onChange={(body) => onChange({ body })}
        label="Texto da mensagem"
        invalid={error}
        placeholder={media === 'none' ? 'Escreva o que o cliente vai receber' : media === 'audio' ? 'Texto que vai depois do áudio, se quiser' : 'Legenda, se quiser'}
      />
      {/* Gravando, a barra do áudio fica sozinha na linha. */}
      <div className="-ml-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 has-[[role=timer]]:ml-0 has-[[role=timer]]:[&>button]:hidden">
        <ChatEmojiPicker onPick={(emoji) => insert(emoji)} />
        <IconButton icon={Paperclip} label={media === 'none' ? 'Anexar arquivo' : 'Trocar arquivo'} title={`PDF até ${documentMaxLabel}, foto até ${imageMaxLabel}, vídeo até ${videoMaxLabel}, áudio até ${audioMaxLabel}`} disabled={reading} onClick={() => fileRef.current?.click()} />
        <AudioRecorderButton
          onError={fail}
          onRecorded={(att) => setMedia({ mediaType: 'audio', mediaBase64: `data:${att.mime};base64,${att.base64}`, mediaMime: att.mime, mediaName: att.name, mediaPreviewUrl: att.previewUrl, mediaSize: null })}
        />
        <IconButton icon={Link2} label="Colocar link" onClick={() => setLink(true)} />
        <Menu
          label="Nome do contato"
          title="Nome do contato"
          align="start"
          items={[
            { label: 'Primeiro nome', hint: 'Ana', onSelect: () => insert('{primeiro_nome}') },
            { label: 'Nome completo', hint: 'Ana Souza', onSelect: () => insert('{nome}') },
          ]}
          trigger={(props) => (
            <button type="button" {...props} className={quiet}>
              <Braces size={18} strokeWidth={1.6} aria-hidden />
              Nome do contato
            </button>
          )}
        />
        {variants.length < 2 ? (
          <button type="button" className={quiet} onClick={() => onChange({ bodyVariants: [...variants, ''] })}>
            <Plus size={18} strokeWidth={1.6} aria-hidden />
            Variação de texto
          </button>
        ) : null}
        <input ref={fileRef} type="file" accept={FLOW_FILE_ACCEPT} hidden aria-label="Arquivo da mensagem" onChange={pick} />
      </div>
      {reading ? <p role="status" className="text-sm text-ink2">Lendo o arquivo…</p> : null}
      {fileError ? <p role="alert" className="text-sm text-err">{fileError}</p> : null}
      {media === 'none' ? null : <Attached action={action} onRemove={() => setMedia(emptyFlowMessageMedia())} />}
      {media === 'audio' ? (
        <>
          {action.body?.trim() ? <p className="text-xs text-ink3">O áudio vai primeiro. O texto vai depois, em outra mensagem.</p> : null}
          <FlowRecordingDelay action={action} onChange={onChange} />
        </>
      ) : null}
      {variants.map((text, i) => (
        <div key={i} className="flex items-start gap-2 border-t border-line pt-3">
          <div className="min-w-0 flex-1">
            <p className="mb-1 text-xs text-ink3">Variação {i + 2}</p>
            <MessageText value={text} onChange={(v) => setVariant(i, v)} label={`Variação ${i + 2}`} placeholder="O mesmo recado, com outras palavras" />
          </div>
          <IconButton icon={X} size={18} label={`Tirar a variação ${i + 2}`} onClick={() => onChange({ bodyVariants: variants.filter((_, k) => k !== i) })} />
        </div>
      ))}
      {variants.length ? <p className="text-xs text-ink3">Cada envio usa um dos textos, por sorteio.</p> : null}
      <LinkDialog open={link} onClose={() => setLink(false)} onInsert={(url) => insert(url, true)} />
    </div>
  )
}

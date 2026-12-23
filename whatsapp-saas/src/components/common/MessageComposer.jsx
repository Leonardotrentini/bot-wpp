import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AtSign, Link2, Users, X } from 'lucide-react'
import { Input } from './Input.jsx'
import { Button, IconButton } from './Button.jsx'
import { Toggle } from './Toggle.jsx'
import { Modal } from './Modal.jsx'
import { FieldError, FieldLabel } from './Field.jsx'
import { UserAvatar } from './UserAvatar.jsx'
import {
  filterMembersForMention,
  highlightMentionsInText,
  isMemberAdmin,
  MAX_MENTIONS,
  MENTION_ALL_LABEL,
  mentionLabel,
  normalizeMentionsJson,
} from '../../lib/messageMentions.js'

const mentionToken = (label) => `@${label}`
const TEXT = 'whitespace-pre-wrap break-words px-3.5 py-3 text-sm leading-[22px] max-lg:text-base max-lg:leading-6'

const MENTION_ALL_OPTION = { id: '__mention_all__', kind: 'all' }

export function MessageComposer({
  label,
  rows = 5,
  error,
  tools = null,
  disabled = false,
  body = '',
  onBodyChange,
  mentionsJson,
  onMentionsChange,
  linkPreview = true,
  onLinkPreviewChange,
  members = [],
  groupIds = [],
  placeholder = 'Escreva a mensagem',
  className = '',
}) {
  const textareaRef = useRef(null)
  const mirrorRef = useRef(null)
  const id = useId()
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const [mentionLimitHint, setMentionLimitHint] = useState(false)
  const [adminsOnly, setAdminsOnly] = useState(false)
  const [linkModal, setLinkModal] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [linkText, setLinkText] = useState('')

  const normalized = useMemo(() => normalizeMentionsJson(mentionsJson), [mentionsJson])
  const mentionCount = normalized.mentions.length
  const mentionAll = normalized.mentionAll === true
  const atMentionLimit = !mentionAll && mentionCount >= MAX_MENTIONS

  const memberOptions = useMemo(
    () => filterMembersForMention(members, groupIds, mentionQuery, { adminsOnly }).slice(0, 12),
    [members, groupIds, mentionQuery, adminsOnly],
  )

  const showMentionAllOption = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase()
    if (!q) return true
    return 'todos'.includes(q) || 'all'.includes(q) || '@todos'.includes(q) || '@all'.includes(q)
  }, [mentionQuery])

  const pickerRows = useMemo(() => {
    const rows = []
    if (showMentionAllOption) rows.push(MENTION_ALL_OPTION)
    if (!mentionAll) {
      for (const m of memberOptions) rows.push({ ...m, kind: 'user' })
    }
    return rows
  }, [showMentionAllOption, memberOptions, mentionAll])

  useEffect(() => {
    setMentionIndex(0)
  }, [mentionQuery, mentionOpen, adminsOnly])

  useEffect(() => {
    if (!mentionLimitHint) return undefined
    const t = setTimeout(() => setMentionLimitHint(false), 3000)
    return () => clearTimeout(t)
  }, [mentionLimitHint])

  function updateMentions(next) {
    onMentionsChange?.(normalizeMentionsJson(next))
  }

  function detectMentionTrigger(value, cursor) {
    const before = value.slice(0, cursor)
    const match = before.match(/@([\w\u00C0-\u024f.]*)$/)
    if (!match) {
      setMentionOpen(false)
      setMentionQuery('')
      return
    }
    setMentionOpen(true)
    setMentionQuery(match[1] || '')
  }

  function insertAtCursor(before, after, insertText) {
    const el = textareaRef.current
    const nextBody = `${before}${insertText}${after}`
    onBodyChange?.(nextBody)
    requestAnimationFrame(() => {
      if (!el) return
      const pos = before.length + insertText.length
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }

  function replaceAtTrigger(insertText) {
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? body.length
    const before = body.slice(0, cursor)
    const after = body.slice(cursor)
    const atMatch = before.match(/@([\w\u00C0-\u024f.]*)$/)
    const prefix = atMatch ? before.slice(0, before.length - atMatch[0].length) : before
    insertAtCursor(prefix, after, insertText)
  }

  function applyMentionAll() {
    replaceAtTrigger(`${mentionToken(MENTION_ALL_LABEL)} `)
    updateMentions({ mentionAll: true, mentions: [] })
    setMentionOpen(false)
    setMentionQuery('')
  }

  function clearMentionAll() {
    updateMentions({ mentionAll: false, mentions: [] })
    const token = mentionToken(MENTION_ALL_LABEL)
    const allToken = mentionToken('all')
    let next = body
    if (next.includes(token)) next = next.replace(new RegExp(`${token}\\s?`, 'gi'), '')
    if (next.includes(allToken)) next = next.replace(new RegExp(`${allToken}\\s?`, 'gi'), '')
    if (next !== body) onBodyChange?.(next)
  }

  function applyMention(option) {
    if (option?.kind === 'all' || option?.id === MENTION_ALL_OPTION.id) {
      applyMentionAll()
      return
    }

    const exists = normalized.mentions.some((m) => m.participantJid === option.id)
    if (!exists && atMentionLimit) {
      setMentionLimitHint(true)
      setMentionOpen(false)
      return
    }

    const el = textareaRef.current
    let workingBody = body
    if (mentionAll) {
      const todos = mentionToken(MENTION_ALL_LABEL)
      const allTok = mentionToken('all')
      workingBody = workingBody
        .replace(new RegExp(`${todos}\\s?`, 'gi'), '')
        .replace(new RegExp(`${allTok}\\s?`, 'gi'), '')
    }

    const cursor = Math.min(el?.selectionStart ?? workingBody.length, workingBody.length)
    const before = workingBody.slice(0, cursor)
    const after = workingBody.slice(cursor)
    const atMatch = before.match(/@([\w\u00C0-\u024f.]*)$/)
    const prefix = atMatch ? before.slice(0, before.length - atMatch[0].length) : before

    const lbl = mentionLabel(option)
    const token = `${mentionToken(lbl)} `
    const nextBody = `${prefix}${token}${after}`
    onBodyChange?.(nextBody)
    requestAnimationFrame(() => {
      if (!el) return
      const pos = prefix.length + token.length
      el.focus()
      el.setSelectionRange(pos, pos)
    })

    const entry = {
      type: 'user',
      label: lbl,
      participantJid: option.id,
      phone: String(option.phoneDigits || option.phone || '').replace(/\D/g, '') || undefined,
    }
    updateMentions({
      mentionAll: false,
      mentions: exists ? normalized.mentions : [...normalized.mentions, entry],
    })
    setMentionOpen(false)
    setMentionQuery('')
  }

  function removeMention(entry) {
    updateMentions({
      mentionAll: false,
      mentions: normalized.mentions.filter((m) => m.participantJid !== entry.participantJid),
    })
    const token = mentionToken(entry.label)
    if (body.includes(token)) onBodyChange?.(body.replace(new RegExp(`${token}\\s?`, 'g'), ''))
  }

  function onTextChange(e) {
    const value = e.target.value
    onBodyChange?.(value)
    detectMentionTrigger(value, e.target.selectionStart)
  }

  function onKeyDown(e) {
    if (!mentionOpen) return
    if (e.key === 'Escape') {
      e.preventDefault()
      setMentionOpen(false)
      return
    }
    if (!pickerRows.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setMentionIndex((i) => (i + 1) % pickerRows.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setMentionIndex((i) => (i - 1 + pickerRows.length) % pickerRows.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      const row = pickerRows[mentionIndex]
      if (row) applyMention(row)
    }
  }

  function openMentionPicker() {
    textareaRef.current?.focus()
    setMentionOpen(true)
    setMentionQuery('')
  }

  function openLinkModal() {
    setLinkUrl('')
    setLinkText('')
    setLinkModal(true)
  }

  function insertLink() {
    const url = linkUrl.trim()
    if (!url) return
    const normalizedUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`
    const insertText = linkText.trim() ? `${linkText.trim()} ${normalizedUrl}` : normalizedUrl
    const el = textareaRef.current
    const cursor = el?.selectionStart ?? body.length
    const before = body.slice(0, cursor)
    const after = body.slice(cursor)
    const spacer = before && !before.endsWith(' ') ? ' ' : ''
    insertAtCursor(before, after, `${spacer}${insertText}`)
    setLinkModal(false)
  }

  const emptyText = mentionQuery
    ? `Ninguém com "${mentionQuery}".`
    : adminsOnly
      ? 'Nenhum administrador nestes grupos.'
      : 'Nenhum participante carregado nestes grupos.'

  return (
    <div className={className}>
      {label ? <label htmlFor={id}><FieldLabel>{label}</FieldLabel></label> : null}
      <div className="relative">
        <div className={`rounded-lg border bg-s1 transition-[border-color,box-shadow] duration-[120ms] focus-within:border-go focus-within:shadow-[0_0_0_1px_var(--v-go)] ${error ? 'border-err' : 'border-field'}`}>
          <div className="relative overflow-hidden rounded-t-lg">
            {/* Espelho do texto: só pinta menções e links atrás do campo. */}
            <div ref={mirrorRef} aria-hidden className={`${TEXT} pointer-events-none absolute inset-0 overflow-hidden`}>
              {highlightMentionsInText(body, mentionsJson).map((part, i) => (
                <span key={i} className={part.type === 'text' ? '' : 'text-go'}>{part.value}</span>
              ))}
            </div>
            <textarea
              id={id}
              ref={textareaRef}
              rows={rows}
              value={body}
              disabled={disabled}
              placeholder={placeholder}
              aria-label={label ? undefined : 'Mensagem'}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-erro` : undefined}
              onChange={onTextChange}
              onKeyDown={onKeyDown}
              onClick={(e) => detectMentionTrigger(body, e.target.selectionStart)}
              onBlur={() => setMentionOpen(false)}
              onScroll={(e) => {
                mirrorRef.current.scrollTop = e.target.scrollTop
              }}
              className={`${TEXT} relative block w-full resize-y bg-transparent text-transparent caret-ink outline-none placeholder:text-ink3 selection:bg-go/30 vg-scrollbar`}
            />
          </div>
          <div className="flex flex-wrap items-center gap-0.5 px-1.5 pb-1.5">
            <IconButton icon={AtSign} label="Mencionar" onMouseDown={(e) => e.preventDefault()} onClick={openMentionPicker} active={mentionOpen} disabled={disabled} />
            <IconButton icon={Link2} label="Inserir link" onClick={openLinkModal} disabled={disabled} />
            {tools}
          </div>
        </div>

        {mentionOpen ? (
          <div className="absolute inset-x-0 top-full z-[120] mt-1.5 overflow-hidden rounded-xl border border-line bg-s3 shadow-xl" onMouseDown={(e) => e.preventDefault()}>
            <div className="flex items-center gap-2 border-b border-line py-1.5 pl-3.5 pr-1.5">
              <p className="min-w-0 flex-1 text-xs text-ink2">Até {MAX_MENTIONS} pessoas, ou o grupo inteiro</p>
              <Button size="sm" variant={adminsOnly ? 'secondary' : 'ghost'} aria-pressed={adminsOnly} onClick={() => setAdminsOnly((v) => !v)}>
                Só administradores
              </Button>
            </div>
            <ul role="listbox" aria-label="Quem mencionar" className="max-h-60 overflow-y-auto p-1.5 vg-scrollbar">
              {pickerRows.map((row, idx) => {
                const all = row.kind === 'all'
                const blocked = !all && atMentionLimit && !normalized.mentions.some((m) => m.participantJid === row.id)
                return (
                  <li
                    key={row.id}
                    role="option"
                    aria-selected={idx === mentionIndex}
                    aria-disabled={blocked || undefined}
                    onMouseEnter={() => setMentionIndex(idx)}
                    onClick={() => !blocked && applyMention(row)}
                    className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm ${idx === mentionIndex ? 'bg-s2' : ''} ${blocked ? 'opacity-45' : ''}`}
                  >
                    {all ? (
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-sel text-go"><Users size={18} strokeWidth={1.6} aria-hidden /></span>
                    ) : (
                      <UserAvatar name={row.name} src={row.avatarUrl} size="sm" autoFetch={false} />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{all ? '@todos' : row.name}</span>
                      <span className="block truncate text-xs text-ink3">
                        {all ? 'Avisa todo o grupo' : `${row.phone || row.phoneDigits || ''}${isMemberAdmin(row) ? ', administrador' : ''}`}
                      </span>
                    </span>
                  </li>
                )
              })}
              {!memberOptions.length && !mentionAll ? <li className="px-2.5 py-2 text-sm text-ink2">{emptyText}</li> : null}
            </ul>
          </div>
        ) : null}
      </div>
      <FieldError id={`${id}-erro`}>{error}</FieldError>

      {mentionLimitHint ? (
        <p role="status" className="mt-1.5 text-xs text-ink2">No máximo {MAX_MENTIONS} pessoas. Para avisar todos, use @todos.</p>
      ) : null}

      {mentionAll || mentionCount > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink2">Vai avisar</span>
          {(mentionAll ? [{ label: MENTION_ALL_LABEL, all: true }] : normalized.mentions).map((m) => (
            <span key={m.participantJid || m.label} className="flex items-center rounded-md bg-sel pl-2 text-[13px] font-medium text-go">
              @{m.label}
              <button
                type="button"
                className="relative grid h-7 w-7 place-items-center after:absolute after:-inset-2 lg:after:inset-0"
                onClick={() => (m.all ? clearMentionAll() : removeMention(m))}
                aria-label={`Tirar @${m.label}`}
              >
                <X size={14} strokeWidth={1.8} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {onLinkPreviewChange && /https?:\/\//i.test(body) ? (
        <div className="mt-3">
          <Toggle checked={linkPreview !== false} onChange={onLinkPreviewChange} label="Mostrar prévia do link" />
        </div>
      ) : null}

      <Modal
        isOpen={linkModal}
        onClose={() => setLinkModal(false)}
        title="Inserir link"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setLinkModal(false)}>Cancelar</Button>
            <Button onClick={insertLink} disabled={!linkUrl.trim()}>Inserir</Button>
          </>
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            insertLink()
          }}
        >
          <Input label="Endereço" inputMode="url" data-autofocus value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://sualoja.com.br" />
          <Input label="Texto antes do link" value={linkText} onChange={(e) => setLinkText(e.target.value)} placeholder="Opcional" />
          <button type="submit" hidden />
        </form>
      </Modal>
    </div>
  )
}

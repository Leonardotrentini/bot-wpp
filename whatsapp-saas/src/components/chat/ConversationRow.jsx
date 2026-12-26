import { memo, useRef } from 'react'
import { CircleAlert, FileText, Film, Image as ImageIcon, Mic, Users } from 'lucide-react'
import { Dot } from '../crm/funnel/pieces.jsx'
import { MessageDeliveryIcon } from '../crm/MessageDeliveryIcon.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { CountBadge } from '../layout/Bell.jsx'
import { contactTitle } from '../../lib/contactDisplay.js'
import { listTime } from '../../lib/relativeTime.js'
import { previewParts } from './chatHelpers.js'
import { useListHint } from './conversationStore.js'

const MAX_TAGS = 2
const KIND = { audio: Mic, image: ImageIcon, video: Film, document: FileText }

function Preview({ conversation: c, hint }) {
  if (hint === 'failed') {
    return (
      <span className="flex min-w-0 flex-1 items-center gap-1 text-err">
        <CircleAlert size={15} strokeWidth={1.6} className="shrink-0" aria-hidden /> Não enviada
      </span>
    )
  }
  if (hint) {
    return (
      <span className="min-w-0 flex-1 truncate">
        <span className="text-go">Rascunho:</span> {hint.slice(6)}
      </span>
    )
  }
  const { kind, text } = previewParts(c.lastMessagePreview)
  const Icon = KIND[kind]
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      {/* Situação da nossa última mensagem, mesmo quando o cliente já respondeu. */}
      {c.lastMessageFromMe || c.lastMessageId ? <MessageDeliveryIcon status={c.lastMessageStatus} /> : null}
      {Icon ? <Icon size={15} strokeWidth={1.6} className="shrink-0" aria-hidden /> : null}
      <span className="truncate">{text || 'Sem mensagens'}</span>
    </span>
  )
}

/** Tags do contato numa linha só. As que não cabem viram "+N", com os nomes ao passar o mouse. */
function Tags({ tags }) {
  const rest = tags.slice(MAX_TAGS)
  const more = rest.map((t) => t.name).join(', ')
  return (
    <span className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-ink2">
      <span className="sr-only">Tags:</span>
      {tags.slice(0, MAX_TAGS).map((t) => (
        <span key={t.id} title={t.name} className="flex min-w-0 items-center gap-1.5 rounded-md border border-line px-1.5 py-0.5">
          <Dot color={t.color} />
          <span className="truncate">{t.name}</span>
        </span>
      ))}
      {rest.length ? <span title={more} className="v-num shrink-0 text-ink3">+{rest.length}<span className="sr-only">: {more}</span></span> : null}
    </span>
  )
}

/** Linha da lista. Clique abre; toque longo começa a seleção. */
export const ConversationRow = memo(function ConversationRow({ conversation: c, active, selecting, selected, onOpen, onToggle, onHold, onPrefetch, onRefreshAvatar }) {
  const hint = useListHint(c.id)
  const hold = useRef(null)
  const held = useRef(false)
  const group = c.kind === 'group'
  const title = group ? c.contact?.name || 'Grupo' : contactTitle(c.contact)
  const unread = c.unreadCount || 0
  const tags = c.contact?.tags || []
  const stop = () => clearTimeout(hold.current)
  const selectable = !group && c.contact?.id

  return (
    <button
      type="button"
      data-conversation={c.id}
      aria-current={active ? 'true' : undefined}
      aria-pressed={selecting && selectable ? selected : undefined}
      disabled={selecting && !selectable}
      onClick={() => {
        if (held.current) {
          held.current = false
          return
        }
        if (selecting) onToggle(c)
        else onOpen(c.id)
      }}
      onPointerEnter={() => onPrefetch(c.id)}
      onPointerDown={(e) => {
        held.current = false
        if (e.pointerType === 'mouse' || !selectable || selecting) return
        hold.current = setTimeout(() => {
          held.current = true
          onHold(c)
        }, 480)
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onPointerLeave={stop}
      onContextMenu={(e) => e.nativeEvent.pointerType === 'touch' && e.preventDefault()}
      style={{ WebkitTouchCallout: 'none' }}
      className={`relative flex w-full items-center gap-3 px-4 py-[11px] text-left transition-colors duration-[120ms] focus-visible:-outline-offset-2 disabled:opacity-45 max-lg:select-none max-lg:py-3 ${active || selected ? 'v-cut-y bg-sel' : 'hover:bg-s1'}`}
    >
      {selecting ? <input type="checkbox" className="vg-checkbox pointer-events-none" checked={selected} readOnly tabIndex={-1} aria-hidden /> : null}
      <UserAvatar name={title} src={c.contact?.avatarUrl} size="list" contactId={group ? undefined : c.contact?.id} onRefreshAvatar={group ? undefined : onRefreshAvatar} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className={`min-w-0 flex-1 truncate text-sm text-ink max-lg:text-base ${unread ? 'font-semibold' : 'font-medium'}`}>{title}</span>
          {group ? <Users size={14} strokeWidth={1.6} className="shrink-0 self-center text-ink3" role="img" aria-label="Grupo" /> : null}
          <span className={`v-num shrink-0 text-xs ${unread ? 'font-semibold text-go' : 'text-ink3'}`}>{listTime(c.lastMessageAt)}</span>
        </span>
        <span className={`mt-0.5 flex items-center gap-2 text-sm ${unread ? 'text-ink' : 'text-ink2'}`}>
          <Preview conversation={c} hint={active && hint !== 'failed' ? '' : hint} />
          <CountBadge value={unread} />
        </span>
        {tags.length ? <Tags tags={tags} /> : null}
      </span>
    </button>
  )
})

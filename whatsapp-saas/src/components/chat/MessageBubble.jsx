import { memo, useRef } from 'react'
import { Bot, CircleAlert, Zap } from 'lucide-react'
import { ChatMessageContent } from '../crm/ChatMessageContent.jsx'
import { ChatMessageDesktopMenu } from '../crm/ChatMessageDesktopMenu.jsx'
import { MessageDeliveryIcon } from '../crm/MessageDeliveryIcon.jsx'
import { hhmm } from '../../lib/relativeTime.js'
import { previewParts, quotedName, swallowRelease } from './chatHelpers.js'

const isMedia = (m) => m.mediaKind === 'image' || m.mediaKind === 'video' || /image|video|sticker/i.test(String(m.type || ''))
const AI = ['ai', 'sdr', 'ai_sdr', 'agent_media']

function Quoted({ quoted, contact }) {
  return (
    <span className="mb-1.5 block border-l-[3px] border-go py-0.5 pl-2 text-sm">
      <span className="block truncate text-xs font-semibold text-go">{quotedName(quoted, contact)}</span>
      <span className="line-clamp-2 break-words text-ink2">{previewParts(quoted.body).text}</span>
    </span>
  )
}

function Failed({ message, onRetry, onDiscard }) {
  const link = 'relative font-semibold underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3'
  return (
    <div role="alert" className="mt-1 flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-right text-xs text-err max-lg:gap-x-4 max-lg:text-sm">
      <span className="inline-flex items-center gap-1">
        <CircleAlert size={15} strokeWidth={1.6} className="shrink-0" aria-hidden /> Não enviada. {message.reason}
      </span>
      {onRetry ? (
        <button type="button" className={link} onClick={() => onRetry(message)}>
          Tentar de novo
        </button>
      ) : null}
      {onDiscard ? (
        <button type="button" className={link} onClick={() => onDiscard(message)}>
          Apagar
        </button>
      ) : null}
    </div>
  )
}

/** Balão da conversa: recebida à esquerda, enviada à direita. */
export const MessageBubble = memo(function MessageBubble({ message: m, contact, group, phone, showReceipts, actions, onHold, onRetry, onDiscard }) {
  const hold = useRef(null)
  const stop = () => clearTimeout(hold.current)
  const failed = m.status === 'failed'
  const actionable = !group && !m.deleted && !m.local
  const media = isMedia(m) && !m.deleted

  return (
    <div data-message={m.id} className={`flex flex-col ${m.fromMe ? 'items-end' : 'items-start'}`}>
      <div className="group/msg relative max-w-[66%] max-lg:max-w-[84%]">
        <div
          onContextMenu={(e) => {
            if (!phone || !actionable) return
            // O menu do sistema não abre; quem abre as ações é o toque longo.
            e.preventDefault()
          }}
          onPointerDown={(e) => {
            if (!phone || !actionable || e.pointerType === 'mouse') return
            hold.current = setTimeout(() => {
              swallowRelease()
              onHold(m)
            }, 480)
          }}
          onPointerUp={stop}
          onPointerCancel={stop}
          onPointerMove={stop}
          onPointerLeave={stop}
          style={{ WebkitTouchCallout: 'none' }}
          className={`rounded-xl border text-sm leading-[21px] text-ink [overflow-wrap:anywhere] max-lg:text-[15px] max-lg:leading-[22px] ${media ? 'p-[5px]' : 'px-3 pb-1.5 pt-2'} ${failed ? 'border-err' : m.fromMe ? 'border-transparent' : 'border-transparent light:border-line'} ${m.fromMe ? 'bg-out' : 'bg-s2 light:bg-s1'}`}
        >
          {group && !m.fromMe && m.senderName ? <p className={`truncate text-xs font-semibold text-go ${media ? 'px-[7px] pt-0.5' : ''}`}>{m.senderName}</p> : null}
          {m.quoted && !m.deleted ? <Quoted quoted={m.quoted} contact={contact} /> : null}
          {m.deleted ? <p className="italic text-ink2">Mensagem apagada</p> : <ChatMessageContent message={m} />}
          <p className={`v-num mt-0.5 flex items-center justify-end gap-1 text-xs leading-4 text-ink2 ${media ? 'px-[7px] pb-0.5' : ''}`}>
            {!m.deleted && (m.edited || m.editedAt) ? <span>editada</span> : null}
            {AI.includes(m.source) ? <Bot size={14} strokeWidth={1.6} role="img" aria-label="Enviada pela IA" /> : m.source === 'flow' ? <Zap size={14} strokeWidth={1.6} role="img" aria-label="Enviada pela automação" /> : null}
            {hhmm(m.timestamp)}
            {m.fromMe && (showReceipts || m.local) && !m.deleted ? <MessageDeliveryIcon status={m.status} /> : null}
          </p>
        </div>
        {!phone && actionable ? <ChatMessageDesktopMenu message={m} align={m.fromMe ? 'end' : 'start'} {...actions} /> : null}
      </div>
      {failed && m.fromMe ? <Failed message={m} onRetry={m.local || (String(m.type || '') === 'text' && !m.resent) ? onRetry : null} onDiscard={m.local ? onDiscard : null} /> : null}
      {m.status === 'checking' ? (
        <p role="status" className="mt-1 text-xs text-ink2">
          Não sabemos se foi enviada. Verificando…
        </p>
      ) : null}
    </div>
  )
})

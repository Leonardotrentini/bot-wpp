import { memo, useRef } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Bot, Camera, Check, Clock, FileText, Mic, Video } from 'lucide-react'
import { Menu } from '../../common/Menu.jsx'
import { MessageDeliveryIcon } from '../MessageDeliveryIcon.jsx'
import { UserAvatar } from '../../common/UserAvatar.jsx'
import { contactTitle } from '../../../lib/contactDisplay.js'
import { fullDate, money, shortSince } from '../../../lib/relativeTime.js'
import { aiReallyOn, isWaiting, previewParts } from '../../chat/chatHelpers.js'
import { Dot } from './pieces.jsx'

const MEDIA = { audio: Mic, image: Camera, video: Video, document: FileText }

function Preview({ c }) {
  const { kind, text } = previewParts(c.lastMessagePreview)
  const Icon = MEDIA[kind]
  return (
    <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${c.unreadCount > 0 ? 'text-ink' : 'text-ink2'}`}>
      {c.lastMessageFromMe ? <MessageDeliveryIcon status={c.lastMessageStatus} /> : null}
      {Icon ? <Icon size={15} strokeWidth={1.6} className="shrink-0" aria-hidden /> : null}
      <span className="truncate">{text || 'Sem mensagens'}</span>
    </span>
  )
}

/**
 * Cartão do funil. No computador arrasta; no celular tem o botão Mover. O clique abre a conversa.
 * `minute` só existe para o tempo andar sozinho.
 */
export const FunnelCard = memo(function FunnelCard({ conversation: c, attendant, phone, selecting, selected, menu, onSelect, onMove, onDragStart, onDragEnd }) {
  const press = useRef(null)
  const name = contactTitle(c.contact)
  const waiting = isWaiting(c)
  const tags = c.contact?.tags || []
  const purchase = c.contact?.purchase
  const quote = c.contact?.quote
  const canSelect = Boolean(c.contact?.id)
  const cancelPress = () => clearTimeout(press.current?.timer)

  const amount = purchase ? (
    <span className="v-num flex items-center gap-1 text-xs font-semibold text-gold max-lg:text-[13px]">
      <Check size={14} strokeWidth={2} aria-label="Venda registrada" /> {money(purchase.amount)}
    </span>
  ) : quote ? (
    <span className="v-num text-xs font-semibold text-ink max-lg:text-[13px]">{money(quote.amount)}</span>
  ) : null
  const moving = phone && !selecting
  // O avatar fecha a última linha que existir, para não abrir uma linha só para ele.
  const last = amount || moving ? 'footer' : tags.length ? 'tags' : 'message'
  const avatar = attendant ? (
    <span title={`Atendente: ${attendant.name}`} className="ml-auto shrink-0">
      <UserAvatar name={attendant.name} src={attendant.avatarUrl} size="xs" autoFetch={false} />
      <span className="sr-only">Atendente: {attendant.name}</span>
    </span>
  ) : null
  // Em tela de toque larga o "…" fica sempre à vista: guarda o lugar dele antes do avatar.
  const corner = (
    <>
      {!phone && !selecting ? <span className={`hidden shrink-0 [@media(hover:none)]:block ${attendant ? 'ml-auto w-8' : 'w-7'}`} /> : null}
      {avatar}
    </>
  )

  return (
    <div
      data-card={c.id}
      draggable={!phone && !selecting}
      onDragStart={(e) => onDragStart?.(e, c)}
      onDragEnd={onDragEnd}
      onTouchStart={(e) => {
        if (!canSelect || selecting) return
        const t = e.touches[0]
        const { target } = e
        press.current = { x: t.clientX, y: t.clientY, fired: false }
        press.current.timer = setTimeout(() => {
          press.current.fired = true
          // O link sai da tela ao começar a seleção; sem isto, soltar o dedo tocaria no que entrou no lugar e desmarcaria.
          target.addEventListener('touchend', (end) => end.preventDefault(), { once: true })
          onSelect(c)
        }, 500)
      }}
      onTouchMove={(e) => {
        const t = e.touches[0]
        if (press.current && Math.hypot(t.clientX - press.current.x, t.clientY - press.current.y) > 10) cancelPress()
      }}
      onTouchEnd={cancelPress}
      onTouchCancel={cancelPress}
      onContextMenu={(e) => press.current?.fired && e.preventDefault()}
      className={`group relative grid min-w-0 gap-[7px] rounded-xl border p-3 text-sm transition-colors duration-[120ms] data-[dragging]:opacity-45 max-lg:select-none max-lg:p-3.5 ${moving ? 'max-lg:pb-1' : selecting ? '' : 'cursor-grab active:cursor-grabbing'} ${selected ? 'border-go bg-sel' : 'border-line bg-s1 hover:border-field'}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        {selecting ? (
          <input
            type="checkbox"
            className="vg-checkbox relative z-10 shrink-0"
            checked={selected}
            disabled={!canSelect}
            onChange={() => onSelect(c)}
            aria-label={`Selecionar ${name}`}
          />
        ) : null}
        {selecting ? (
          <button type="button" tabIndex={-1} disabled={!canSelect} onClick={() => onSelect(c)} className="min-w-0 flex-1 truncate text-left font-semibold after:absolute after:inset-0 max-lg:text-base">
            {name}
          </button>
        ) : (
          <Link
            to={`/dashboard/chat?c=${encodeURIComponent(c.id)}`}
            draggable={false}
            onClick={(e) => {
              if (press.current?.fired) e.preventDefault()
              press.current = null
            }}
            className="min-w-0 flex-1 truncate font-semibold outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:shadow-[0_0_0_2px_var(--v-go)] max-lg:text-base"
          >
            {name}
          </Link>
        )}
        {aiReallyOn(c) ? (
          <span title="IA atendendo" className="shrink-0 text-ink3">
            <Bot size={15} strokeWidth={1.6} aria-label="IA atendendo" />
          </span>
        ) : null}
        <span
          title={c.lastMessageAt ? `Última mensagem: ${fullDate(c.lastMessageAt)}` : undefined}
          className={`v-num flex shrink-0 items-center gap-1 text-xs max-lg:text-[13px] ${phone || selecting ? '' : '[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0'} ${waiting ? 'font-semibold text-warn' : 'text-ink3'}`}
        >
          {waiting ? <Clock size={14} strokeWidth={1.8} aria-label="O cliente falou por último, há" /> : null}
          {shortSince(c.lastMessageAt)}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-2 max-lg:text-[15px]">
        <Preview c={c} />
        {c.unreadCount > 0 ? (
          <span aria-label={`${c.unreadCount} não lidas`} className="v-num grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-xs font-semibold text-on-primary">
            {c.unreadCount > 99 ? '99+' : c.unreadCount}
          </span>
        ) : null}
        {last === 'message' ? corner : null}
      </div>
      {tags.length ? (
        <div className="flex min-w-0 items-center gap-3 text-xs text-ink2 max-lg:text-[13px]" title={tags.map((t) => t.name).join(', ')}>
          {tags.slice(0, 2).map((t) => (
            <span key={t.id} className="flex min-w-0 items-center gap-1.5">
              <Dot color={t.color} />
              <span className="truncate">{t.name}</span>
            </span>
          ))}
          {tags.length > 2 ? <span className="shrink-0 text-ink3">+{tags.length - 2}</span> : null}
          {last === 'tags' ? corner : null}
        </div>
      ) : null}
      {last === 'footer' ? (
        <div className={`flex min-w-0 items-center gap-2 ${moving ? 'min-h-11' : 'min-h-[22px]'}`}>
          {amount}
          {corner}
          {moving ? (
            <span className={`relative z-10 -mr-2 flex ${attendant ? '' : 'ml-auto'} items-center`}>
              <Menu items={menu(c)} title={name} label={`Mais opções de ${name}`} />
              <button type="button" onClick={() => onMove(c)} className="flex h-11 items-center gap-1 rounded-lg px-2 text-[15px] font-semibold text-go">
                Mover <ArrowRight size={16} strokeWidth={1.8} aria-hidden />
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
      {!phone && !selecting ? (
        <span className={`absolute right-1.5 top-1 z-10 rounded-lg bg-s1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:bottom-1 ${attendant ? '[@media(hover:none)]:right-9' : ''} [@media(hover:none)]:top-auto [@media(hover:none)]:opacity-100`}>
          <Menu items={menu(c)} label={`Mais opções de ${name}`} />
        </span>
      ) : null}
    </div>
  )
})

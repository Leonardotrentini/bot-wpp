import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { EmptyState, ErrorState } from '../common/States.jsx'
import { dayLabel } from './chatHelpers.js'
import { MessageBubble } from './MessageBubble.jsx'

const NEAR = 80
const ms = (m) => new Date(m.timestamp || 0).getTime()

function ThreadSkeleton() {
  return (
    <div role="status" aria-label="Carregando mensagens" className="flex flex-1 flex-col justify-end gap-2.5 px-5 py-3">
      {[52, 38, 60, 30, 46, 56].map((w, i) => (
        <div key={i} className={i % 2 ? 'self-end' : ''} style={{ width: `${w}%` }}>
          <Skeleton className={`!rounded-xl ${i % 3 ? 'h-10' : 'h-16'}`} />
        </div>
      ))}
    </div>
  )
}

/** Mensagens com separador de dia, "Mensagens novas" e posição de leitura preservada. Uma instância por conversa. */
export function MessageList({ thread, outbox, contact, group, phone, keyboardOpen, showReceipts, actions, onHold, onRetry, onDiscard, onBack }) {
  const { messages, status, hasMore, newFrom, loadingOlder, loadOlder } = thread
  const boxRef = useRef(null)
  const contentRef = useRef(null)
  const listEndRef = useRef(null)
  const stick = useRef(true)
  const prev = useRef({ first: null, last: null, count: 0, height: 0 })
  const [away, setAway] = useState(false)
  const [fresh, setFresh] = useState(0)

  // As que falharam ficam no lugar em que foram escritas; as que estão saindo ficam no fim.
  const items = useMemo(() => {
    if (!outbox.length) return messages
    const failed = outbox.filter((m) => m.status === 'failed')
    const rest = outbox.filter((m) => m.status !== 'failed')
    return [...(failed.length ? [...messages, ...failed].sort((a, b) => ms(a) - ms(b)) : messages), ...rest]
  }, [messages, outbox])

  const toEnd = useCallback((smooth = false) => {
    const box = boxRef.current
    if (!box) return
    stick.current = true
    box.scrollTo({ top: box.scrollHeight, behavior: smooth && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' })
  }, [])

  useLayoutEffect(() => {
    const box = boxRef.current
    if (!box || status !== 'ready' || !items.length) return
    const p = prev.current
    const first = items[0].id
    const last = items.at(-1)
    if (!p.count) {
      const mark = box.querySelector('[data-new]')
      if (mark && box.scrollHeight - box.clientHeight > mark.offsetTop) {
        stick.current = false
        box.scrollTop = mark.offsetTop - 12
      } else toEnd()
    } else if (first !== p.first && last.id === p.last) {
      box.scrollTop += box.scrollHeight - p.height
    } else if (last.id !== p.last) {
      if (stick.current || (last.fromMe && last.local)) toEnd()
      else setFresh((n) => n + Math.max(1, items.length - p.count))
    }
    prev.current = { first, last: last.id, count: items.length, height: box.scrollHeight }
  }, [items, status, toEnd])

  // Foto que carrega, teclado que abre, campo que cresce: se estava no fim, continua no fim.
  useEffect(() => {
    const box = boxRef.current
    if (!box || !contentRef.current) return undefined
    const ro = new ResizeObserver(() => {
      if (stick.current) box.scrollTop = box.scrollHeight
      prev.current.height = box.scrollHeight
    })
    ro.observe(box)
    ro.observe(contentRef.current)
    return () => ro.disconnect()
  }, [status])
  useEffect(() => {
    if (keyboardOpen && stick.current) toEnd()
  }, [keyboardOpen, toEnd])

  const onScroll = () => {
    const box = boxRef.current
    const dist = box.scrollHeight - box.scrollTop - box.clientHeight
    stick.current = dist < NEAR
    setAway(dist > 320)
    if (stick.current && fresh) setFresh(0)
  }

  if (status === 'loading' && !outbox.length) return <ThreadSkeleton />
  if (status === 'error') return <ErrorState className="flex-1" title="Não deu para abrir esta conversa." onRetry={thread.retry} />
  if (status === 'denied') {
    return (
      <EmptyState
        className="flex-1"
        title="Você não tem acesso a esta conversa."
        action={
          <Button variant="secondary" onClick={onBack}>
            Voltar à lista
          </Button>
        }
      >
        Ela pode ser de outro vendedor ou ter sido apagada.
      </EmptyState>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={boxRef} onScroll={onScroll} role="log" aria-label="Mensagens" tabIndex={0} data-thread className="vg-chat-wallpaper vg-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain outline-none [overflow-anchor:none] focus-visible:-outline-offset-2">
        <div ref={contentRef} className="flex min-h-full flex-col justify-end gap-1.5 px-5 py-3 max-lg:px-3">
          {hasMore ? (
            <Button variant="ghost" size="sm" className="mx-auto" loading={loadingOlder} onClick={loadOlder}>
              {loadingOlder ? 'Carregando' : 'Mostrar mensagens antigas'}
            </Button>
          ) : null}
          {items.length ? null : <p className="m-auto text-sm text-ink2">Nenhuma mensagem ainda.</p>}
          {items.map((m, i) => {
            const newDay = !i || new Date(m.timestamp).toDateString() !== new Date(items[i - 1].timestamp).toDateString()
            return (
              <Fragment key={m.id}>
                {newDay ? <p className="py-1.5 text-center text-xs text-ink3">{dayLabel(m.timestamp)}</p> : null}
                {m.id === newFrom ? (
                  <p data-new className="flex items-center gap-3 py-1.5 text-xs font-semibold text-go before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
                    Mensagens novas
                  </p>
                ) : null}
                <MessageBubble message={m} contact={contact} group={group} phone={phone} showReceipts={showReceipts} actions={actions} onHold={onHold} onRetry={onRetry} onDiscard={onDiscard} />
              </Fragment>
            )
          })}
          <div ref={listEndRef} />
        </div>
      </div>
      {away || fresh ? (
        <button
          type="button"
          onClick={() => {
            setFresh(0)
            toEnd(true)
          }}
          className="v-in absolute bottom-3 right-5 flex h-9 items-center gap-1.5 rounded-lg border border-line bg-s3 px-3 text-sm font-semibold text-ink shadow-xl hover:bg-s2 max-lg:right-3 max-lg:h-11"
        >
          <ArrowDown size={18} strokeWidth={1.6} aria-hidden />
          {fresh ? `${fresh} ${fresh === 1 ? 'nova' : 'novas'}` : 'Ir para o fim'}
        </button>
      ) : null}
    </div>
  )
}

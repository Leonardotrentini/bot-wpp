import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { IconButton } from '../../common/Button.jsx'
import { CutBar } from '../../common/Trilho.jsx'
import { Skeleton } from '../../common/Skeleton.jsx'
import { moneyShort, money } from '../../../lib/relativeTime.js'
import { FunnelCard } from './FunnelCard.jsx'
import { Dot } from './pieces.jsx'
import { columnMoney, NO_STAGE } from './funnelHelpers.js'

const FIRST = 10
const STEP = 50

/** "14" quando veio tudo; "18+" enquanto faltam conversas; "—" sem resposta. */
export function columnCount(column, { complete, unstagedTotal }) {
  if (complete) return String(column.cards.length)
  if (column.id === NO_STAGE && unstagedTotal != null) return String(Math.max(unstagedTotal, column.cards.length))
  return `${column.cards.length}+`
}

const SALE_STAGE = /fechad|ganh|vendid|venda|compr/i

export function ColumnMoney({ cards, stage = '', className = '' }) {
  const { sales, quotes, gold, value } = columnMoney(cards)
  if (!value) return null
  const parts = [sales ? `${money(sales)} em vendas` : '', quotes ? `${money(quotes)} em orçamentos` : ''].filter(Boolean)
  return (
    <span title={parts.join(', ')} className={`v-num shrink-0 text-xs ${gold && SALE_STAGE.test(stage) ? 'font-semibold text-gold' : 'text-ink2'} ${className}`}>
      {moneyShort(value)}
    </span>
  )
}

/** Cartões de uma coluna, com "Mostrar mais" só para o que já foi carregado. */
export function CardList({ cards, renderCard, className = '' }) {
  const [shown, setShown] = useState(FIRST)
  const rest = cards.length - shown
  return (
    <div className={className}>
      {cards.slice(0, shown).map(renderCard)}
      {rest > 0 ? (
        <button
          type="button"
          onClick={() => setShown((n) => n + STEP)}
          className="col-span-full h-9 rounded-lg px-3 text-left text-sm font-medium text-ink2 hover:bg-s2 hover:text-ink max-lg:h-11 max-lg:text-center max-lg:text-[15px]"
        >
          Mostrar mais {Math.min(rest, STEP)}
        </button>
      ) : null}
    </div>
  )
}

const boardHeight = 'h-[calc(100dvh-var(--top-h,0px)-140px)] min-h-[380px]'

export function BoardSkeleton({ phone }) {
  return (
    <div role="status" aria-label="Carregando" className={phone ? 'grid gap-2.5 md:grid-cols-2' : 'grid grid-cols-4 gap-3'}>
      {Array.from({ length: phone ? 1 : 4 }, (_, i) => (
        <div key={i} className="grid content-start gap-2 max-lg:contents">
          {phone ? null : (
            <>
              <Skeleton className="h-[3px]" />
              <div className="flex h-9 items-center">
                <Skeleton className="h-3.5 w-28" />
              </div>
            </>
          )}
          {[0, 1, 2].map((k) => (
            <div key={k} className="grid gap-3 rounded-xl border border-line bg-s1 p-3">
              <Skeleton className="h-3.5 w-1/2" />
              <Skeleton className="h-3 w-5/6" />
              <Skeleton className="h-3 w-1/3" />
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

const OPEN_NONE = 'vesto_funil_sem_etapa'
const readOpenNone = () => {
  try {
    return localStorage.getItem(OPEN_NONE) === '1'
  } catch {
    return false
  }
}

/** Quadro do computador: colunas de mesma largura, arrastar com o gesto nativo do navegador. */
export function Board({ columns, loadState, freeze, onDrop, cardProps, footer }) {
  const [over, setOver] = useState(null)
  const [ends, setEnds] = useState({ left: false, right: false })
  const scroller = useRef(null)
  const dragged = useRef(null)
  const node = useRef(null)
  const [openNone, setOpenNone] = useState(readOpenNone)
  const toggleNone = () => {
    setOpenNone(!openNone)
    try {
      localStorage.setItem(OPEN_NONE, openNone ? '0' : '1')
    } catch {
      /* sem localStorage: só não lembra */
    }
  }
  const biggest = Math.max(1, ...columns.map((c) => c.cards.length))

  const finish = useCallback(() => {
    node.current?.removeAttribute('data-dragging')
    node.current = null
    dragged.current = null
    setOver(null)
    freeze(false)
  }, [freeze])
  // Cartão que some no meio do gesto não avisa o fim: solta a trava ao sair da tela.
  useEffect(() => () => freeze(false), [freeze])

  const onDragStart = useCallback(
    (e, c) => {
      dragged.current = c
      node.current = e.currentTarget
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', c.id)
      freeze(true)
      // O navegador tira a foto do cartão agora; só depois ele clareia.
      setTimeout(() => node.current?.setAttribute('data-dragging', ''))
    },
    [freeze],
  )

  useEffect(() => {
    const el = scroller.current
    if (!el) return undefined
    const measure = () => {
      const max = el.scrollWidth - el.clientWidth
      const next = { left: el.scrollLeft > 4, right: max > 4 && el.scrollLeft < max - 4 }
      setEnds((p) => (p.left === next.left && p.right === next.right ? p : next))
    }
    measure()
    el.addEventListener('scroll', measure, { passive: true })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', measure)
      ro.disconnect()
    }
  }, [columns.length])

  const scroll = (dir) => scroller.current?.scrollBy({ left: dir * Math.min(480, scroller.current.clientWidth * 0.7), behavior: 'smooth' })

  return (
    <div className={`relative flex flex-col ${boardHeight}`}>
      <div ref={scroller} className="vg-scrollbar min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
        <div className="grid h-full gap-3" style={{ gridTemplateColumns: columns.map((c) => (c.id === NO_STAGE && !openNone ? '44px' : 'minmax(212px, 1fr)')).join(' ') }}>
          {columns.map((col) => (
            <section
              key={col.id}
              aria-label={col.name}
              data-column={col.id}
              className={`flex min-h-0 min-w-0 flex-col rounded-b-xl ${over === col.id ? 'bg-sel' : ''}`}
              onDragOver={(e) => {
                if (!dragged.current) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (over !== col.id) setOver(col.id)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setOver((s) => (s === col.id ? null : s))
              }}
              onDrop={(e) => {
                const c = dragged.current
                if (!c) return
                e.preventDefault()
                finish()
                onDrop(c, col.id)
              }}
            >
              {col.id === NO_STAGE && !openNone ? (
                <button type="button" aria-expanded="false" onClick={toggleNone} title="Mostrar conversas sem etapa" className="flex min-h-0 flex-1 flex-col items-center gap-2 rounded-xl border border-line py-3 text-sm font-semibold text-ink2 transition-colors duration-[120ms] hover:bg-s1 hover:text-ink">
                  <ChevronRight size={16} strokeWidth={1.8} aria-hidden />
                  <span className="v-num text-ink">{columnCount(col, loadState)}</span>
                  <span className="[writing-mode:vertical-rl]">Sem etapa</span>
                </button>
              ) : (
              <>
              <CutBar value={col.lost || !loadState.complete ? 0 : col.cards.length} max={biggest} />
              <div className="flex h-9 shrink-0 items-center gap-2 px-0.5">
                <Dot color={col.color} />
                <h2 title={col.name} className={`truncate text-sm font-semibold ${col.lost ? 'text-ink2' : 'text-ink'}`}>
                  {col.name}
                </h2>
                <span className="v-num shrink-0 text-sm text-ink3">{columnCount(col, loadState)}</span>
                <span className="flex-1" />
                {loadState.complete ? <ColumnMoney cards={col.cards} stage={col.name} /> : null}
                {col.id === NO_STAGE ? <IconButton icon={ChevronLeft} size={16} label="Recolher Sem etapa" aria-expanded="true" className="-mr-1 !h-7 !w-7" onClick={toggleNone} /> : null}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto pb-3 [scrollbar-width:none]">
                {col.cards.length ? (
                  <CardList
                    cards={col.cards}
                    className="grid grid-cols-[minmax(0,1fr)] content-start gap-2"
                    renderCard={(c) => <FunnelCard key={c.id} conversation={c} onDragStart={onDragStart} onDragEnd={finish} {...cardProps(c)} />}
                  />
                ) : (
                  <p className="px-3 py-6 text-center text-xs text-ink3">Nenhuma conversa nesta etapa</p>
                )}
              </div>
              </>
              )}
            </section>
          ))}
        </div>
      </div>
      {ends.left || ends.right || footer ? (
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-t border-line pt-2">
          <div className="flex min-w-0 flex-1 items-center gap-3">{footer}</div>
          {ends.left || ends.right ? (
            <>
              <IconButton icon={ChevronLeft} label="Ver etapas à esquerda" disabled={!ends.left} onClick={() => scroll(-1)} />
              <IconButton icon={ChevronRight} label="Ver etapas à direita" disabled={!ends.right} onClick={() => scroll(1)} />
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

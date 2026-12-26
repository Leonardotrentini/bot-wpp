import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Ellipsis } from 'lucide-react'
import { IconButton } from './Button.jsx'
import { Sheet } from './Modal.jsx'
import { useOverlay } from '../../hooks/useOverlay.js'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

/** Painel flutuante preso a um elemento. Vive no body, então nada o corta. */
export function Popover({ anchor, open, onClose, align = 'end', side = 'bottom', className = '', children, role, label, trap = false }) {
  const ref = useOverlay(open, onClose, { trap, lock: false, back: false })
  const [pos, setPos] = useState(null)
  useLayoutEffect(() => {
    if (!open || !anchor) return undefined
    const place = () => {
      const a = anchor.getBoundingClientRect()
      const box = ref.current?.getBoundingClientRect()
      const w = box?.width || 220
      const h = box?.height || 200
      let top = side === 'right' ? a.top : a.bottom + 6
      let left = side === 'right' ? a.right + 8 : align === 'end' ? a.right - w : a.left
      if (side !== 'right' && top + h > window.innerHeight - 8 && a.top - h - 6 > 8) top = a.top - h - 6
      top = Math.max(8, Math.min(top, window.innerHeight - h - 8))
      left = Math.max(8, Math.min(left, window.innerWidth - w - 8))
      setPos({ top, left })
    }
    place()
    // O conteúdo pode crescer com o painel aberto: reposiciona para não sair da tela.
    const grow = new ResizeObserver(place)
    if (ref.current) grow.observe(ref.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      grow.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, anchor, align, side, ref])
  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => {
      if (!ref.current?.contains(e.target) && !anchor?.contains(e.target)) onClose()
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open, anchor, onClose, ref])
  if (!open) return null
  return createPortal(
    <div
      ref={ref}
      role={role}
      aria-label={label}
      tabIndex={-1}
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      className={`v-in fixed z-[205] rounded-xl border border-line bg-s3 text-ink shadow-xl outline-none ${className}`}
    >
      {children}
    </div>,
    document.body,
  )
}

function Items({ items, onPick, phone }) {
  return items.map((it, i) =>
    it.divider ? (
      <hr key={`d${i}`} className="my-1.5 border-line" />
    ) : (
      <button
        key={it.label}
        type="button"
        role={it.checked == null ? 'menuitem' : 'menuitemradio'}
        aria-checked={it.checked == null ? undefined : it.checked}
        disabled={it.disabled}
        title={it.title}
        onClick={() => onPick(it)}
        className={`flex w-full items-center gap-3 rounded-lg text-left font-medium transition-colors duration-[120ms] hover:bg-s2 focus-visible:-outline-offset-2 disabled:opacity-45 ${phone ? 'min-h-12 px-2 text-base' : 'min-h-9 px-2.5 py-1.5 text-sm'} ${it.danger ? 'text-err' : 'text-ink'} ${it.checked ? 'bg-sel' : ''}`}
      >
        {it.icon ? <it.icon size={phone ? 20 : 18} strokeWidth={1.6} className={`shrink-0 ${it.danger ? '' : 'text-ink2'}`} aria-hidden /> : null}
        <span className="min-w-0 flex-1">
          {it.label}
          {it.hint ? <span className="block text-xs font-normal text-ink3">{it.hint}</span> : null}
        </span>
        {it.checked ? <Check size={16} strokeWidth={2} className="shrink-0 text-go" aria-hidden /> : null}
        {it.kbd ? <kbd className="font-sans text-xs text-ink3">{it.kbd}</kbd> : null}
      </button>
    ),
  )
}

/** Menu "…". No computador abre ao lado; no celular vira folha embaixo. */
export function Menu({ items, label = 'Mais opções', title, icon = Ellipsis, trigger, align = 'end', className = '', width = 'min-w-[208px]', disabled }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState(null)
  const listRef = useRef(null)
  const phone = useMobileLayout()
  const list = items.filter(Boolean)
  const close = () => setOpen(false)
  const pick = (it) => {
    close()
    it.onSelect?.()
  }
  const onKeyDown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const els = [...listRef.current.querySelectorAll('button:not([disabled])')]
    els[(els.indexOf(document.activeElement) + step + els.length) % els.length]?.focus()
  }
  const toggle = (e) => {
    e.stopPropagation()
    setAnchor(e.currentTarget)
    setOpen((v) => !v)
  }
  const body = (
    <div ref={listRef} role="menu" aria-label={label} onKeyDown={onKeyDown}>
      <Items items={list} onPick={pick} phone={phone} />
    </div>
  )
  if (!list.length) return null
  return (
    <>
      {trigger ? (
        trigger({ onClick: toggle, 'aria-haspopup': 'menu', 'aria-expanded': open })
      ) : (
        <IconButton icon={icon} label={label} onClick={toggle} aria-haspopup="menu" aria-expanded={open} className={className} disabled={disabled} />
      )}
      {phone ? (
        <Sheet isOpen={open} onClose={close} title={title}>
          {body}
        </Sheet>
      ) : (
        <Popover anchor={anchor} open={open} onClose={close} align={align} className={`p-1.5 ${width}`}>
          {body}
        </Popover>
      )}
    </>
  )
}

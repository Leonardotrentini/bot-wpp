import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

const MENU_MAX_HEIGHT = 224 // max-h-56

function computeMenuStyle(triggerEl, menuEl, placement, minMenuWidth = 0) {
  if (!triggerEl) return { style: {}, resolved: 'bottom' }

  const rect = triggerEl.getBoundingClientRect()
  const menuHeight = menuEl?.offsetHeight || MENU_MAX_HEIGHT
  // Menu nunca fica mais estreito que o trigger nem que o mínimo pedido (evita "Enviado" quebrado).
  const menuWidth = Math.max(rect.width, minMenuWidth, 1)
  const gap = 4

  let resolved = placement
  if (placement === 'auto') {
    const spaceBelow = window.innerHeight - rect.bottom - gap
    const spaceAbove = rect.top - gap
    const needed = Math.min(menuHeight, MENU_MAX_HEIGHT)
    resolved = spaceBelow >= needed || spaceBelow >= spaceAbove ? 'bottom' : 'top'
  }

  let top = resolved === 'top' ? rect.top - gap - menuHeight : rect.bottom + gap
  top = Math.max(8, Math.min(top, window.innerHeight - menuHeight - 8))

  // Prefer alinhamento à esquerda do trigger; se estourar a viewport, ancora à direita.
  let left = rect.left
  if (left + menuWidth > window.innerWidth - 8) {
    left = Math.max(8, rect.right - menuWidth)
  }
  left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8))

  return {
    resolved,
    style: {
      position: 'fixed',
      top: `${top}px`,
      left: `${left}px`,
      width: `${menuWidth}px`,
      zIndex: 10050,
    },
  }
}

/**
 * Lista de escolha com a cara do sistema, usável só pelo teclado (setas, Home, End, letra, Enter, Esc).
 * Menu renderizado em portal com posição fixa para não ser cortado por overflow em modais.
 */
export function DarkDropdown({
  value,
  onChange,
  options = [],
  placeholder = 'Selecionar…',
  disabled = false,
  className = '',
  triggerClassName = '',
  menuClassName = '',
  placement = 'auto',
  minMenuWidth = 0,
  leadingIcon = null,
  ariaLabel,
}) {
  const [open, setOpen] = useState(false)
  const [menuStyle, setMenuStyle] = useState({})
  const [resolvedPlacement, setResolvedPlacement] = useState('bottom')
  const [cursor, setCursor] = useState(-1)
  const listId = useId()
  const typedRef = useRef({ text: '', at: 0 })
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)

  const strValue = String(value ?? '')
  const selected = options.find((o) => String(o.value) === strValue)
  const display = selected?.label ?? placeholder

  const reposition = useCallback(() => {
    if (!open || !triggerRef.current) return
    const { style, resolved } = computeMenuStyle(
      triggerRef.current,
      menuRef.current,
      placement,
      minMenuWidth,
    )
    setMenuStyle(style)
    setResolvedPlacement(resolved)
  }, [open, placement, minMenuWidth])

  useLayoutEffect(() => {
    reposition()
  }, [open, options, reposition])

  useEffect(() => {
    if (!open) return
    const onDoc = (e) => {
      const t = e.target
      if (triggerRef.current?.contains(t)) return
      if (menuRef.current?.contains(t)) return
      setOpen(false)
    }
    const onReposition = () => reposition()
    document.addEventListener('mousedown', onDoc)
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
  }, [open, reposition])

  function pick(nextValue) {
    onChange?.({ target: { value: nextValue } })
    setOpen(false)
  }

  function step(from, dir) {
    for (let i = 1; i <= options.length; i++) {
      const at = (from + dir * i + options.length * 2) % options.length
      if (!options[at]?.disabled) return at
    }
    return from
  }

  function onTriggerKey(e) {
    if (disabled || !options.length) return
    const { key } = e
    if (key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      e.preventDefault()
      if (!open) toggleOpen()
      else setCursor((c) => step(c, key === 'ArrowDown' ? 1 : -1))
    } else if (open && (key === 'Home' || key === 'End')) {
      e.preventDefault()
      setCursor(key === 'Home' ? step(-1, 1) : step(options.length, -1))
    } else if (open && (key === 'Enter' || key === ' ')) {
      e.preventDefault()
      const opt = options[cursor]
      if (opt && !opt.disabled) pick(opt.value)
    } else if (open && key === 'Tab') {
      setOpen(false)
    } else if (key.length === 1 && key !== ' ' && !e.ctrlKey && !e.metaKey) {
      const now = Date.now()
      const t = typedRef.current
      t.text = now - t.at < 700 ? t.text + key.toLowerCase() : key.toLowerCase()
      t.at = now
      const at = options.findIndex((o) => !o.disabled && String(o.label).toLowerCase().startsWith(t.text))
      if (at >= 0) {
        if (!open) toggleOpen()
        setCursor(at)
      }
    }
  }

  useEffect(() => {
    if (open) menuRef.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [open, cursor])

  function toggleOpen() {
    if (disabled) return
    setCursor(options.findIndex((o) => String(o.value) === strValue))
    setOpen((wasOpen) => {
      if (wasOpen) return false
      const rect = triggerRef.current?.getBoundingClientRect()
      if (rect) {
        const menuWidth = Math.max(rect.width, minMenuWidth, 1)
        let left = rect.left
        if (left + menuWidth > window.innerWidth - 8) {
          left = Math.max(8, rect.right - menuWidth)
        }
        setMenuStyle({
          position: 'fixed',
          top: `${rect.bottom + 4}px`,
          left: `${left}px`,
          width: `${menuWidth}px`,
          zIndex: 10050,
        })
      }
      return true
    })
  }

  const menu =
    open &&
    createPortal(
      <ul
        ref={menuRef}
        id={listId}
        role="listbox"
        aria-label={ariaLabel}
        style={menuStyle}
        className={`max-h-56 w-full overflow-y-auto overflow-x-hidden rounded-xl border border-line bg-s3 p-1.5 shadow-2xl vg-scrollbar ${menuClassName}`}
      >
        {options.map((opt, i) => {
          const v = String(opt.value)
          const active = v === strValue
          return (
            <li
              key={v || '__empty'}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={active}
              aria-disabled={opt.disabled || undefined}
              data-cursor={i === cursor}
              onMouseEnter={() => setCursor(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => !opt.disabled && pick(opt.value)}
              className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm max-lg:min-h-11 max-lg:text-base ${
                opt.hint ? 'whitespace-normal' : 'whitespace-nowrap'
              } ${opt.disabled ? 'pointer-events-none opacity-45' : ''} ${i === cursor ? 'bg-s2' : ''} ${active ? 'font-semibold text-ink' : 'text-ink'}`}
            >
              <span className="min-w-0 flex-1 overflow-hidden text-ellipsis">
                {opt.label}
                {opt.hint ? <span className="mt-0.5 block text-xs font-normal text-ink2">{opt.hint}</span> : null}
              </span>
              {active ? <Check size={16} strokeWidth={2} className="shrink-0 text-go" aria-hidden /> : null}
            </li>
          )
        })}
      </ul>,
      document.body,
    )

  return (
    <div ref={rootRef} className={`relative ${open ? 'z-[100]' : ''} ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        disabled={disabled}
        aria-label={ariaLabel ? `${ariaLabel}: ${display}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && cursor >= 0 ? `${listId}-${cursor}` : undefined}
        onClick={toggleOpen}
        onKeyDown={onTriggerKey}
        className={`flex h-9 w-full items-center gap-2 rounded-lg border border-field bg-s1 px-3 text-left text-sm text-ink outline-none transition-[border-color,box-shadow] duration-[120ms] focus:border-go focus:shadow-[0_0_0_1px_var(--v-go)] disabled:cursor-not-allowed disabled:opacity-50 max-lg:h-11 max-lg:text-base ${triggerClassName}`}
      >
        {leadingIcon}
        <span className="min-w-0 flex-1 truncate">{display}</span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-ink3 transition-transform ${
            open && resolvedPlacement === 'bottom' ? 'rotate-180' : ''
          }`}
          aria-hidden
        />
      </button>
      {menu}
    </div>
  )
}

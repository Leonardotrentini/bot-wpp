import { useEffect, useRef } from 'react'

/** Abas com o corte de 35° na ativa. Rolam de lado quando não cabem. */
export function Tabs({ tabs, active, onChange, className = '', label = 'Seções' }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current?.querySelector('[aria-selected="true"]')
    const box = ref.current
    if (!el || !box || box.scrollWidth <= box.clientWidth) return
    box.scrollLeft = el.offsetLeft - box.clientWidth / 2 + el.clientWidth / 2
  }, [active])
  const onKeyDown = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const i = tabs.findIndex((t) => t.id === active)
    const next = tabs[(i + step + tabs.length) % tabs.length]
    onChange(next.id)
    ref.current?.querySelectorAll('[role="tab"]')[tabs.indexOf(next)]?.focus()
  }
  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`flex gap-5 overflow-x-auto [scrollbar-width:none] ${className}`}
    >
      {tabs.map((t) => {
        const on = active === t.id
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={`relative min-w-8 max-lg:min-w-11 shrink-0 whitespace-nowrap pb-2.5 pt-2 text-sm transition-colors duration-[120ms] focus-visible:-outline-offset-2 max-lg:pb-[13px] max-lg:pt-[11px] max-lg:text-[15px] ${on ? 'v-cut-x font-semibold text-ink' : 'font-medium text-ink2 hover:text-ink'}`}
          >
            {t.label}
            {t.count != null && t.count !== '' ? <span className="v-num ml-1 font-normal text-ink3">{t.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

/** Escolha entre poucas opções, todas visíveis. */
export function Segmented({ options, value, onChange, label, className = '' }) {
  return (
    <div role="radiogroup" aria-label={label} className={`inline-flex max-w-full gap-[3px] overflow-x-auto rounded-lg border border-line p-[3px] [scrollbar-width:none] ${className}`}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={`h-7 flex-1 whitespace-nowrap rounded-md px-3 text-sm transition-colors duration-[120ms] disabled:opacity-45 max-lg:h-11 ${on ? 'bg-sel font-semibold text-ink shadow-[inset_0_0_0_1px_var(--v-go)]' : 'font-medium text-ink2 hover:text-ink'}`}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

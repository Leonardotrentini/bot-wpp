// Peças de formulário do editor de agentes v2 (tema escuro do painel).
import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2, X, ChevronDown, ChevronRight } from 'lucide-react'
import { Toggle } from '../../common/Toggle.jsx'

export function getPath(obj, path) {
  return String(path)
    .split('.')
    .reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

export function setPath(obj, path, value) {
  const keys = String(path).split('.')
  const root = Array.isArray(obj) ? [...obj] : { ...(obj || {}) }
  let cur = root
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]
    const next = cur[k]
    cur[k] = Array.isArray(next) ? [...next] : { ...(next || {}) }
    cur = cur[k]
  }
  cur[keys[keys.length - 1]] = value
  return root
}

const inputCls =
  'w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-500 outline-none transition focus:border-accent-500/60 disabled:opacity-60'

export function Field({ label, hint, error, children, className = '' }) {
  return (
    <div className={`block ${className}`}>
      {label && <span className="mb-1 block text-xs font-medium text-stone-300">{label}</span>}
      {children}
      {hint && !error && <span className="mt-1 block text-[11px] text-stone-500">{hint}</span>}
      {error && <span className="mt-1 block text-[11px] text-red-400">{error}</span>}
    </div>
  )
}

export function TextInput({ value, onChange, placeholder, disabled, type = 'text', className = '' }) {
  return (
    <input
      type={type}
      value={value ?? ''}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={`${inputCls} ${className}`}
    />
  )
}

export function TextArea({ value, onChange, placeholder, rows = 4, disabled, mono = false }) {
  return (
    <textarea
      value={value ?? ''}
      placeholder={placeholder}
      rows={rows}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={`${inputCls} resize-y ${mono ? 'font-mono text-xs' : ''}`}
    />
  )
}

export function NumberInput({ value, onChange, min, max, step = 1, disabled, suffix }) {
  return (
    <div className="flex items-center gap-2">
      <input
        type="number"
        value={value ?? ''}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
        className={`${inputCls} max-w-[9rem]`}
      />
      {suffix && <span className="text-xs text-stone-500">{suffix}</span>}
    </div>
  )
}

export function SelectInput({ value, onChange, options, disabled, placeholder }) {
  return (
    <select value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)} className={inputCls}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={String(o.value)} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export function Switch({ checked, onChange, label, disabled }) {
  return <Toggle checked={Boolean(checked)} onChange={onChange} label={label} disabled={disabled} />
}

/** Lista de textos como chips (Enter ou vírgula adiciona). */
export function ChipsInput({ value = [], onChange, placeholder = 'Digite e Enter', suggestions = [], disabled }) {
  const [draft, setDraft] = useState('')
  const add = (raw) => {
    const parts = String(raw)
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!parts.length) return
    const next = [...value]
    for (const p of parts) if (!next.some((x) => x.toLowerCase() === p.toLowerCase())) next.push(p)
    onChange(next)
    setDraft('')
  }
  const free = suggestions.filter((s) => !value.some((v) => v.toLowerCase() === String(s).toLowerCase()))
  return (
    <div>
      <div className="flex min-h-[2.5rem] flex-wrap items-center gap-1.5 rounded-xl border border-brand-700 bg-brand-900/60 px-2 py-1.5">
        {value.map((v) => (
          <span key={v} className="inline-flex items-center gap-1 rounded-full bg-brand-800 px-2 py-0.5 text-xs text-stone-200">
            {v}
            {!disabled && (
              <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} className="text-stone-500 hover:text-red-400">
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        ))}
        {!disabled && (
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                add(draft)
              } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1))
            }}
            onBlur={() => draft && add(draft)}
            placeholder={placeholder}
            className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm text-stone-100 outline-none placeholder:text-stone-500"
          />
        )}
      </div>
      {!disabled && free.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {free.slice(0, 12).map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="rounded-full border border-brand-700 px-2 py-0.5 text-[11px] text-stone-400 hover:border-accent-500/50 hover:text-accent-300">
              + {s}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Multi-seleção por caixas (contas, fluxos, etapas). */
export function CheckList({ value = [], onChange, options, disabled, empty = 'Nada para escolher.' }) {
  if (!options.length) return <p className="text-xs text-stone-500">{empty}</p>
  return (
    <div className="grid gap-1.5 sm:grid-cols-2">
      {options.map((o) => {
        const on = value.includes(o.value)
        return (
          <label
            key={o.value}
            className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ${on ? 'border-accent-500/50 bg-accent-500/10 text-stone-100' : 'border-brand-700 text-stone-300'} ${o.disabled || disabled ? 'cursor-not-allowed opacity-50' : ''}`}
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={on}
              disabled={o.disabled || disabled}
              onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((x) => x !== o.value))}
            />
            <span className="min-w-0">
              <span className="block truncate">{o.label}</span>
              {o.hint && <span className="block text-[11px] text-stone-500">{o.hint}</span>}
            </span>
          </label>
        )
      })}
    </div>
  )
}

/** Editor genérico de lista de objetos. */
export function ListEditor({ items = [], onChange, renderItem, newItem, addLabel = 'Adicionar', max = 200, itemTitle, collapsible = false, sortable = false, disabled }) {
  const [open, setOpen] = useState(() => new Set())
  const swap = (i, j) => onChange(items.map((x, k) => (k === i ? items[j] : k === j ? items[i] : x)))
  return (
    <div className="space-y-2">
      {items.map((it, i) => {
        const isOpen = !collapsible || open.has(i)
        return (
          <div key={i} className="rounded-xl border border-brand-700 bg-brand-900/40 p-3">
            <div className="flex items-center gap-2">
              {collapsible && (
                <button
                  type="button"
                  onClick={() =>
                    setOpen((prev) => {
                      const n = new Set(prev)
                      if (n.has(i)) n.delete(i)
                      else n.add(i)
                      return n
                    })
                  }
                  className="text-stone-400"
                >
                  {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                </button>
              )}
              <div className="min-w-0 flex-1 truncate text-sm font-medium text-stone-200">{itemTitle ? itemTitle(it, i) : `Item ${i + 1}`}</div>
              {sortable && !disabled && items.length > 1 && (
                <>
                  <button type="button" disabled={i === 0} onClick={() => swap(i, i - 1)} className="rounded-lg p-1 text-stone-500 hover:bg-white/5 hover:text-stone-200 disabled:opacity-30" title="Subir">
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button type="button" disabled={i === items.length - 1} onClick={() => swap(i, i + 1)} className="rounded-lg p-1 text-stone-500 hover:bg-white/5 hover:text-stone-200 disabled:opacity-30" title="Descer">
                    <ArrowDown className="h-4 w-4" />
                  </button>
                </>
              )}
              {!disabled && (
                <button type="button" onClick={() => onChange(items.filter((_, j) => j !== i))} className="rounded-lg p-1 text-stone-500 hover:bg-white/5 hover:text-red-400" title="Remover">
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
            {isOpen && (
              <div className="mt-2 space-y-2">
                {renderItem(it, (patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x))), i)}
              </div>
            )}
          </div>
        )
      })}
      {!disabled && items.length < max && (
        <button
          type="button"
          onClick={() => {
            onChange([...items, typeof newItem === 'function' ? newItem(items) : newItem])
            if (collapsible) setOpen((prev) => new Set(prev).add(items.length))
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-brand-600 px-3 py-1.5 text-xs text-stone-300 hover:border-accent-500/50 hover:text-accent-300"
        >
          <Plus className="h-3.5 w-3.5" /> {addLabel}
        </button>
      )}
    </div>
  )
}

export function SectionCard({ title, description, children, right }) {
  return (
    <div className="space-y-3 rounded-2xl border border-brand-700 bg-brand-900/50 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-stone-100">{title}</h3>
          {description && <p className="mt-0.5 text-xs text-stone-500">{description}</p>}
        </div>
        {right}
      </div>
      {children}
    </div>
  )
}

export function Callout({ tone = 'info', children }) {
  const tones = {
    info: 'border-sky-500/30 bg-sky-500/10 text-sky-200',
    warn: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
    error: 'border-red-500/30 bg-red-500/10 text-red-200',
    ok: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
  }
  return <div className={`rounded-xl border px-3 py-2 text-xs ${tones[tone]}`}>{children}</div>
}

export function Grid({ children, cols = 2 }) {
  return <div className={`grid gap-3 ${cols === 3 ? 'sm:grid-cols-3' : cols === 4 ? 'sm:grid-cols-4' : 'sm:grid-cols-2'}`}>{children}</div>
}

export function usd(v) {
  const n = Number(v || 0)
  return `US$ ${n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)}`
}

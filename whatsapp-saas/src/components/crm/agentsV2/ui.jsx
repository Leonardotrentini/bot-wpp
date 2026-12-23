// Peças de formulário dos agentes (editor novo, regras, ofertas e atendimento do sistema).
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, ChevronDown, CircleCheck, CircleX, Info, Plus, Trash2, X } from 'lucide-react'
import { Toggle } from '../../common/Toggle.jsx'
import { Button, IconButton } from '../../common/Button.jsx'
import { DarkDropdown } from '../../common/DarkDropdown.jsx'
import { fieldClass } from '../../common/Field.jsx'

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

/** errors = o que o servidor recusa; jump = { path, n }: campo que a tela deve abrir e focar. */
export const FormContext = createContext({ errors: [], jump: null })
const LabelContext = createContext(null)
const DepthContext = createContext(0)

/** O caminho está dentro do prefixo (texto) ou casa com a expressão. */
export const under = (path, prefix) => (prefix instanceof RegExp ? prefix.test(path) : path === prefix || path.startsWith(`${prefix}.`))

const inputCls = `${fieldClass} border-field px-3 max-lg:text-base`
const oneLine = 'h-9 max-lg:h-11'

export function Field({ label, hint, error, path, children, className = '' }) {
  const id = useId()
  const ctx = useMemo(() => ({ id, label }), [id, label])
  return (
    <div data-path={path} className={`block min-w-0 ${className}`}>
      {label && (
        <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-ink">
          {label}
        </label>
      )}
      <LabelContext.Provider value={ctx}>{children}</LabelContext.Provider>
      {hint && !error && <span className="mt-1.5 block text-xs text-ink3">{hint}</span>}
      {error && (
        <span role="alert" className="mt-1.5 block text-xs text-err">
          {error}
        </span>
      )}
    </div>
  )
}

export function TextInput({ value, onChange, placeholder, disabled, type = 'text', className = '', ariaLabel, list, inputMode, maxLength, onKeyDown, onBlur, autoComplete }) {
  const field = useContext(LabelContext)
  return (
    <input
      id={ariaLabel ? undefined : field?.id}
      aria-label={ariaLabel || (field?.label ? undefined : placeholder)}
      type={type}
      list={list}
      autoComplete={autoComplete}
      inputMode={inputMode}
      maxLength={maxLength}
      value={value ?? ''}
      placeholder={placeholder}
      disabled={disabled}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onChange={(e) => onChange(e.target.value)}
      className={`${inputCls} ${oneLine} ${className}`}
    />
  )
}

export function TextArea({ value, onChange, placeholder, rows = 4, disabled, readOnly, mono = false, ariaLabel }) {
  const field = useContext(LabelContext)
  return (
    <textarea
      id={field?.id}
      aria-label={ariaLabel || (field?.label ? undefined : placeholder)}
      value={value ?? ''}
      placeholder={placeholder}
      rows={rows}
      disabled={disabled}
      readOnly={readOnly}
      onChange={(e) => onChange?.(e.target.value)}
      style={{ minHeight: `${rows * 21 + 22}px` }}
      className={`${inputCls} block max-h-[520px] resize-y py-2.5 leading-[21px] [field-sizing:content] ${mono ? 'font-mono !text-[13px]' : ''}`}
    />
  )
}

/** 69.9 vira "69,90"; valor com mais casas aparece inteiro. */
export const decimalText = (v) => (v == null || v === '' ? '' : (Number.isInteger(Number(v)) || Math.abs(Number(v) * 100 - Math.round(Number(v) * 100)) > 1e-6 ? String(v) : Number(v).toFixed(2)).replace('.', ','))

export function NumberInput({ value, onChange, min, max, step = 1, disabled, suffix, ariaLabel }) {
  const field = useContext(LabelContext)
  const [text, setText] = useState('')
  const decimal = step < 1
  const parse = (raw) => (raw.trim() === '' ? null : Number(raw.replace(',', '.')))
  // Com centavos o campo é de texto: o de número mostra ponto ou vírgula conforme o navegador.
  const shown = !decimal ? (value ?? '') : parse(text) === (value ?? null) ? text : decimalText(value)
  const change = (raw) => {
    if (!decimal) return onChange(raw === '' ? null : Number(raw))
    if (!/^\d*[.,]?\d*$/.test(raw) || /^[.,]$/.test(raw)) return undefined
    setText(raw)
    return onChange(parse(raw))
  }
  return (
    <div className="flex items-center gap-2">
      <input
        id={ariaLabel ? undefined : field?.id}
        aria-label={ariaLabel}
        type={decimal ? 'text' : 'number'}
        inputMode={decimal ? 'decimal' : 'numeric'}
        value={shown}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
        className={`${inputCls} ${oneLine} v-num max-w-[7.5rem]`}
      />
      {suffix && <span className="text-sm text-ink2">{suffix}</span>}
    </div>
  )
}

export function SelectInput({ value, onChange, options, disabled, placeholder, ariaLabel }) {
  const field = useContext(LabelContext)
  const list = useMemo(() => (placeholder !== undefined ? [{ value: '', label: placeholder }, ...options] : options), [placeholder, options])
  return (
    <DarkDropdown
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      options={list}
      placeholder={placeholder || 'Escolha'}
      ariaLabel={ariaLabel || field?.label}
    />
  )
}

export function Switch({ checked, onChange, label, disabled, ariaLabel }) {
  return <Toggle checked={Boolean(checked)} onChange={onChange} label={label} disabled={disabled} ariaLabel={ariaLabel} />
}

/** Uma escolha entre poucas, com a consequência de cada uma escrita embaixo. */
export function RadioRows({ value, onChange, options, label, disabled }) {
  return (
    <div role="radiogroup" aria-label={label} className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-s1">
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled || o.disabled}
            onClick={() => !on && onChange(o.value)}
            className="flex min-h-[60px] w-full items-center gap-4 px-3.5 py-2.5 text-left transition-colors duration-[120ms] hover:bg-s2 focus-visible:-outline-offset-2 disabled:pointer-events-none disabled:opacity-60"
          >
            <span className={`h-[18px] w-[18px] shrink-0 rounded-full ${on ? 'border-[5.5px] border-go' : 'border-[1.5px] border-field'}`} aria-hidden />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink max-lg:text-base">{o.label}</span>
              {o.hint ? <span className="block text-xs text-ink2 max-lg:text-sm">{o.hint}</span> : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** Lista de textos (Enter ou vírgula adiciona). */
export function ChipsInput({ value = [], onChange, placeholder = 'Digite e aperte Enter', suggestions = [], disabled }) {
  const field = useContext(LabelContext)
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
      <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-field bg-s1 px-1.5 py-1 focus-within:border-go focus-within:shadow-[0_0_0_1px_var(--v-go)] max-lg:min-h-11">
        {value.map((v) => (
          <span key={v} className="inline-flex min-h-6 max-w-full items-center gap-0.5 rounded-md bg-s3 pl-2 text-[13px] text-ink max-lg:min-h-8 max-lg:text-sm">
            <span className="truncate pr-1.5">{v}</span>
            {!disabled && (
              <button
                type="button"
                aria-label={`Tirar ${v}`}
                onClick={() => onChange(value.filter((x) => x !== v))}
                className="relative grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink3 after:absolute after:-inset-1.5 hover:text-ink max-lg:h-8 max-lg:w-8"
              >
                <X size={14} strokeWidth={1.8} aria-hidden />
              </button>
            )}
          </span>
        ))}
        {!disabled && (
          <input
            id={field?.id}
            aria-label={field?.label ? undefined : placeholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ',') {
                e.preventDefault()
                add(draft)
              } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1))
            }}
            onBlur={() => draft && add(draft)}
            placeholder={value.length ? 'Adicionar' : placeholder}
            className="h-6 min-w-[7rem] flex-1 bg-transparent px-1.5 text-sm text-ink !shadow-none !outline-none placeholder:text-ink3 max-lg:h-8 max-lg:text-base"
          />
        )}
      </div>
      {!disabled && free.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {free.slice(0, 12).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => add(s)}
              className="inline-flex min-h-7 max-w-full items-center gap-1 rounded-md border border-line px-2 text-xs text-ink2 hover:bg-s2 hover:text-ink max-lg:min-h-10 max-lg:px-3 max-lg:text-sm"
            >
              <Plus size={12} strokeWidth={1.8} aria-hidden />
              <span className="truncate">{s}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Várias escolhas por caixas (contas, fluxos, etapas). */
export function CheckList({ value = [], onChange, options, disabled, empty = 'Nada para escolher.' }) {
  const field = useContext(LabelContext)
  if (!options.length) return <p className="text-sm text-ink2">{empty}</p>
  return (
    <div role="group" aria-label={field?.label} className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-s1">
      {options.map((o) => (
        <CheckRow
          key={o.value}
          checked={value.includes(o.value)}
          disabled={o.disabled || disabled}
          label={o.label}
          hint={o.hint}
          onChange={(on) => onChange(on ? [...value, o.value] : value.filter((x) => x !== o.value))}
        />
      ))}
    </div>
  )
}

export function CheckRow({ checked, onChange, label, hint, disabled, className = 'px-3.5' }) {
  return (
    <label className={`flex min-h-11 items-center gap-3 py-2 text-sm text-ink ${className} ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-s2'}`}>
      <input type="checkbox" className="h-[18px] w-[18px] shrink-0 accent-[var(--v-primary)]" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0">
        <span className="block break-words">{label}</span>
        {hint && <span className="block text-xs text-ink3">{hint}</span>}
      </span>
    </label>
  )
}

/** Lista de itens editáveis. `path` liga os erros do servidor ao item certo. */
export function ListEditor({ items = [], onChange, renderItem, newItem, addLabel = 'Adicionar', max = 200, itemTitle, itemNote, collapsible = false, sortable = false, disabled, path }) {
  const { errors = [], jump } = useContext(FormContext)
  const depth = useContext(DepthContext)
  const [open, setOpen] = useState(() => new Set())
  const swap = (i, j) => {
    onChange(items.map((x, k) => (k === i ? items[j] : k === j ? items[i] : x)))
    setOpen((prev) => new Set([...prev].map((k) => (k === i ? j : k === j ? i : k))))
  }
  const remove = (i) => {
    onChange(items.filter((_, j) => j !== i))
    setOpen((prev) => new Set([...prev].filter((k) => k !== i).map((k) => (k > i ? k - 1 : k))))
  }
  useEffect(() => {
    if (!path || !jump || !under(jump.path, path)) return
    const i = Number(jump.path.slice(path.length + 1).split('.')[0])
    if (Number.isInteger(i)) setOpen((prev) => new Set(prev).add(i))
  }, [jump, path])

  return (
    <LabelContext.Provider value={null}>
      <DepthContext.Provider value={depth + 1}>
        <div className="min-w-0">
          {items.length > 0 && (
            <div className={`mb-2.5 divide-y divide-line ${depth ? 'border-y border-line' : 'rounded-xl border border-line bg-s1'}`}>
              {items.map((it, i) => {
                const isOpen = !collapsible || open.has(i)
                const title = itemTitle ? itemTitle(it, i) : `Item ${i + 1}`
                const wrong = path ? errors.filter((e) => under(e.path, `${path}.${i}`)).length : 0
                const head = (
                  <>
                    <span className="min-w-0 flex-1 break-words text-sm font-semibold text-ink">
                      {title}
                      {itemNote ? <span className="block text-xs font-normal text-ink3">{itemNote(it, i)}</span> : null}
                    </span>
                    {wrong > 0 && <span className="flex shrink-0 items-center gap-1 text-xs text-err"><CircleX size={14} aria-hidden /> Corrigir</span>}
                  </>
                )
                return (
                  <div key={i} className={depth ? '' : 'px-3.5'}>
                    <div className="flex min-h-12 items-center gap-1">
                      {collapsible ? (
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          onClick={() =>
                            setOpen((prev) => {
                              const n = new Set(prev)
                              if (n.has(i)) n.delete(i)
                              else n.add(i)
                              return n
                            })
                          }
                          className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:-outline-offset-2"
                        >
                          <ChevronDown size={18} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-[120ms] ${isOpen ? '' : '-rotate-90'}`} aria-hidden />
                          {head}
                        </button>
                      ) : (
                        head
                      )}
                      {sortable && !disabled && items.length > 1 && (
                        <>
                          <IconButton icon={ArrowUp} size={18} label={`Subir ${title}`} disabled={i === 0} onClick={() => swap(i, i - 1)} />
                          <IconButton icon={ArrowDown} size={18} label={`Descer ${title}`} disabled={i === items.length - 1} onClick={() => swap(i, i + 1)} />
                        </>
                      )}
                      {!disabled && <IconButton icon={Trash2} size={18} label={`Remover ${title}`} onClick={() => remove(i)} className="-mr-2" />}
                    </div>
                    {isOpen && <div className="space-y-5 pb-5 pt-1">{renderItem(it, (patch) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x))), i)}</div>}
                  </div>
                )
              })}
            </div>
          )}
          {!disabled && items.length < max && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onChange([...items, typeof newItem === 'function' ? newItem(items) : newItem])
                if (collapsible) setOpen((prev) => new Set(prev).add(items.length))
              }}
            >
              <Plus size={16} strokeWidth={1.6} aria-hidden /> {addLabel}
            </Button>
          )}
        </div>
      </DepthContext.Provider>
    </LabelContext.Provider>
  )
}

/** Bloco do formulário. Com `paths` vira uma linha que abre; abre sozinho quando um erro aponta para dentro. */
export function SectionCard({ title, description, summary, children, right, paths, startOpen = false }) {
  const { errors = [], jump } = useContext(FormContext)
  const [open, setOpen] = useState(startOpen)
  const pathsRef = useRef(paths)
  useEffect(() => {
    pathsRef.current = paths
  })
  useEffect(() => {
    if (jump && pathsRef.current?.some((p) => under(jump.path, p))) setOpen(true)
  }, [jump])

  if (!paths) {
    return (
      <section className="space-y-5">
        {(title || right) && (
          <div className="flex items-start gap-3 max-sm:flex-col">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold leading-[22px] text-ink">{title}</h2>
              {description && <p className="mt-1 text-sm text-ink2">{description}</p>}
            </div>
            {right}
          </div>
        )}
        {children}
      </section>
    )
  }
  const wrong = errors.filter((e) => paths.some((p) => under(e.path, p))).length
  return (
    <section className="border-t border-line last:border-b">
      <h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-[60px] w-full items-center gap-3 py-2.5 text-left focus-visible:-outline-offset-2">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink max-lg:text-base">{title}</span>
            {summary ? <span className="block truncate text-xs text-ink3 max-lg:text-sm">{summary}</span> : null}
          </span>
          {wrong > 0 && (
            <span className="flex shrink-0 items-center gap-1 text-xs text-err">
              <CircleX size={14} aria-hidden /> {wrong} para corrigir
            </span>
          )}
          <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-[120ms] ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </h2>
      {open && (
        <div className="space-y-6 pb-8 pt-1">
          {(description || right) && (
            <div className="flex items-start gap-3">
              <p className="min-w-0 max-w-[68ch] flex-1 text-sm text-ink2">{description}</p>
              {right}
            </div>
          )}
          {children}
        </div>
      )}
    </section>
  )
}

const TONES = {
  info: ['border-line bg-s1', 'text-ink2', Info],
  warn: ['border-warn/35 bg-warn-bg', 'text-warn', AlertTriangle],
  error: ['border-err/35 bg-err-bg', 'text-err', CircleX],
  ok: ['border-line bg-s1', 'text-go', CircleCheck],
}
export function Callout({ tone = 'info', children, className = '' }) {
  const [box, mark, Icon] = TONES[tone] || TONES.info
  return (
    <div role={tone === 'error' ? 'alert' : undefined} className={`flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm text-ink ${box} ${className}`}>
      <Icon size={18} strokeWidth={1.6} className={`mt-px shrink-0 ${mark}`} aria-hidden />
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  )
}

export function Grid({ children, cols = 2 }) {
  return <div className={`grid gap-x-4 gap-y-5 ${cols > 2 ? 'lg:grid-cols-3' : 'lg:grid-cols-2'}`}>{children}</div>
}

export function usd(v) {
  const n = Number(v || 0)
  return `US$ ${(n < 0.01 && n > 0 ? n.toFixed(4) : n.toFixed(2)).replace('.', ',')}`
}

export const plural = (n, one, many) => `${Number(n || 0).toLocaleString('pt-BR')} ${Number(n) === 1 ? one : many}`

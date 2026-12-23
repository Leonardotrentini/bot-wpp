import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

/** Quais blocos estão abertos. No celular, um por vez. */
export function useFolds(first) {
  const phone = useMobileLayout()
  const [open, setOpen] = useState(() => new Set(first ? [first] : []))
  return (id) => ({
    open: open.has(id),
    onToggle: () =>
      setOpen((s) => {
        const n = new Set(phone ? [] : s)
        if (s.has(id)) n.delete(id)
        else n.add(id)
        return n
      }),
  })
}

/** Bloco que abre e fecha, com o resumo do que está valendo na própria linha. */
export function Fold({ title, summary, error, open, onToggle, children }) {
  const id = useId()
  return (
    <section className="border-b border-line">
      <h2>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle} className="flex min-h-14 w-full items-center gap-3 py-2 text-left focus-visible:-outline-offset-2">
          <span className="min-w-0 flex-1 lg:flex lg:items-baseline lg:gap-6">
            <span className="block text-base font-semibold lg:w-64 lg:shrink-0">{title}</span>
            {error ? <span className="block text-sm text-err">Falta corrigir aqui</span> : summary ? <span className="block min-w-0 truncate text-sm text-ink2">{summary}</span> : null}
          </span>
          <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-[120ms] ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </h2>
      {open ? <div id={id} className="space-y-5 pb-6 pt-1 lg:max-w-2xl">{children}</div> : null}
    </section>
  )
}

/** Escolha ligada ou desligada, com o efeito escrito embaixo. */
export function Setting({ title, children, control }) {
  return (
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        {children ? <p className="mt-0.5 text-sm text-ink2">{children}</p> : null}
      </div>
      <span className="grid h-6 shrink-0 place-items-center">{control}</span>
    </div>
  )
}

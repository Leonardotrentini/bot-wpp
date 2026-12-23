import { X } from 'lucide-react'
import { IconButton } from './Button.jsx'

/** Barra que sobe quando há itens marcados. Fica acima da barra do celular. */
export function SelectionBar({ count, noun = ['selecionado', 'selecionados'], onClear, children }) {
  if (!count) return null
  return (
    <div data-selection-bar className="pointer-events-none sticky z-30 mt-4 flex justify-center" style={{ bottom: 'calc(var(--bar-h, 0px) + 16px)' }}>
      <div role="toolbar" aria-label="Ações dos selecionados" className="v-in pointer-events-auto flex w-full max-w-[640px] items-center gap-0.5 rounded-xl border border-line bg-s3 py-2 pl-[18px] pr-2 shadow-xl max-lg:pl-3.5">
        <b className="mr-auto whitespace-nowrap text-sm font-semibold" aria-live="polite">
          <span className="v-num">{count}</span> <span className="max-lg:sr-only">{count === 1 ? noun[0] : noun[1]}</span>
        </b>
        {children}
        <i className="mx-1 h-5 w-px shrink-0 bg-line" aria-hidden />
        <IconButton icon={X} label="Limpar seleção" onClick={onClear} />
      </div>
    </div>
  )
}

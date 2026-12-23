import { X } from 'lucide-react'
import { useId } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from '../common/Button.jsx'
import { useOverlay } from '../../hooks/useOverlay.js'

/** Painel que entra pela direita; no celular ocupa a tela. */
export function SidePanel({ onClose, title, children, footer, className = 'max-w-[440px]' }) {
  const ref = useOverlay(true, onClose)
  const id = useId()
  return createPortal(
    <div className="fixed inset-0 z-[195] flex justify-end">
      <div className="v-fade absolute inset-0 bg-[var(--v-scrim)]" onClick={onClose} aria-hidden />
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={id} className={`v-in relative z-10 flex h-full w-full flex-col border-l border-line bg-bg text-ink shadow-2xl outline-none max-lg:max-w-none max-lg:border-0 ${className}`}>
        <div className="flex shrink-0 items-center gap-2 border-b border-line py-3 pl-5 pr-3 max-lg:pl-4 max-lg:pt-[max(8px,env(safe-area-inset-top))]">
          <h2 id={id} className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</h2>
          <IconButton icon={X} label="Fechar" onClick={onClose} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 vg-scrollbar max-lg:px-4">{children}</div>
        {footer ? <div className="flex shrink-0 gap-2 border-t border-line px-5 py-3 max-lg:px-4 max-lg:pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  )
}

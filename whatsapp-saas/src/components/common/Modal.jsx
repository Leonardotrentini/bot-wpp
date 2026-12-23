import { X } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconButton } from './Button.jsx'
import { fieldClass } from './Field.jsx'
import { useOverlay } from '../../hooks/useOverlay.js'

const widths = { sm: 'lg:max-w-[420px]', md: 'lg:max-w-[520px]', lg: 'lg:max-w-[680px]', xl: 'lg:max-w-[920px]' }

/** Janela no computador, folha que sobe do rodapé no celular. */
export function Modal({ isOpen, onClose, title, children, footer, size = 'md', dismissible = true, bodyClassName = '' }) {
  const ref = useOverlay(isOpen, onClose, { dismissible })
  const titleId = useId()
  if (!isOpen || typeof document === 'undefined') return null

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-end justify-center lg:items-center lg:p-6">
      <div className="v-fade absolute inset-0 bg-[var(--v-scrim)]" onClick={dismissible ? onClose : undefined} aria-hidden />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        className={`relative z-10 flex max-h-[min(92dvh,860px)] w-full flex-col border border-line bg-s3 text-ink shadow-2xl outline-none max-lg:v-sheet max-lg:rounded-t-[18px] max-lg:border-x-0 max-lg:border-b-0 lg:v-in lg:rounded-xl ${widths[size] || widths.md}`}
      >
        <span className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-field lg:hidden" aria-hidden />
        <div className="flex shrink-0 items-center gap-3 pb-1 pl-5 pr-3 pt-4 max-lg:pl-[18px] max-lg:pt-1.5">
          <h2 id={titleId} className="min-w-0 flex-1 text-lg font-semibold leading-6 text-ink">{title}</h2>
          {dismissible ? <IconButton icon={X} label="Fechar" onClick={onClose} /> : <span className="h-9" />}
        </div>
        <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-2 vg-scrollbar max-lg:px-[18px] ${footer ? '' : 'max-lg:pb-[max(20px,env(safe-area-inset-bottom))]'} ${bodyClassName}`}>{children}</div>
        {footer && (
          <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line px-5 py-3.5 max-lg:px-[18px] max-lg:pb-[max(14px,env(safe-area-inset-bottom))] max-lg:[&>button]:flex-1">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

/** Folha simples: menus e escolhas no celular. */
export function Sheet({ isOpen, onClose, title, children, className = '' }) {
  const ref = useOverlay(isOpen, onClose)
  if (!isOpen) return null
  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-end justify-center">
      <div className="v-fade absolute inset-0 bg-[var(--v-scrim)]" onClick={onClose} aria-hidden />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Opções'}
        className={`v-sheet relative z-10 max-h-[88dvh] w-full max-w-[640px] overflow-y-auto overscroll-contain rounded-t-[18px] border-t border-line bg-s3 px-[18px] pb-[max(18px,env(safe-area-inset-bottom))] pt-2.5 text-ink shadow-2xl outline-none ${className}`}
      >
        <span className="mx-auto mb-3 block h-1 w-9 rounded-full bg-field" aria-hidden />
        {title ? <h2 className="mb-2 text-lg font-semibold">{title}</h2> : null}
        {children}
      </div>
    </div>,
    document.body,
  )
}

export function ConfirmModal({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  loading,
  /** Se definido, exige digitar exatamente esta palavra para liberar o botão (ex.: EXCLUIR). */
  requireTypedPhrase,
  confirmLabel,
  loadingLabel,
  variant = 'danger',
  extraAction = null,
  children,
  cancelLabel = 'Cancelar',
}) {
  const [typed, setTyped] = useState('')
  useEffect(() => {
    if (!isOpen) setTyped('')
  }, [isOpen])

  const needsPhrase = Boolean(requireTypedPhrase)
  const phraseOk = !needsPhrase || typed.trim().toUpperCase() === String(requireTypedPhrase).trim().toUpperCase()

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title || 'Confirmar'}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          {extraAction}
          <Button variant={variant} onClick={onConfirm} disabled={!phraseOk} loading={loading}>
            {loading ? loadingLabel || 'Aguarde…' : confirmLabel || 'Confirmar'}
          </Button>
        </>
      }
    >
      <div className="text-sm leading-[21px] text-ink2 max-lg:text-base max-lg:leading-6">{message}</div>
      {children}
      {needsPhrase ? (
        <label className="mt-4 block text-sm text-ink2">
          Digite <b className="font-semibold text-ink">{requireTypedPhrase}</b> para confirmar
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            className={`${fieldClass} mt-1.5 h-9 border-field px-3 max-lg:h-11`}
          />
        </label>
      ) : null}
    </Modal>
  )
}

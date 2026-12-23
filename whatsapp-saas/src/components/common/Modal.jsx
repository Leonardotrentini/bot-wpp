import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from './Button.jsx'

export function Modal({ isOpen, onClose, title, children, footer, size = 'md', dismissible = true }) {
  useEffect(() => {
    if (!isOpen || !dismissible) return
    const onKey = (e) => e.key === 'Escape' && onClose?.()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, onClose, dismissible])

  if (!isOpen) return null
  if (typeof document === 'undefined') return null

  const widths = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' }

  // Portal no body: evita ficar atrás do chat fixed (z-45) / drawers
  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4">
      {dismissible ? (
        <button
          type="button"
          aria-label="Fechar"
          className="absolute inset-0 bg-black/70 backdrop-blur-sm"
          onClick={onClose}
        />
      ) : (
        <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" aria-hidden />
      )}
      <div
        className={`relative z-10 w-full ${widths[size]} rounded-2xl border border-brand-700 bg-brand-900 shadow-2xl`}
        role="dialog"
        aria-modal="true"
      >
        <div className="flex items-center justify-between border-b border-brand-800 px-5 py-4">
          <h2 className="text-lg font-semibold text-stone-100 font-heading">{title}</h2>
          {dismissible && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-stone-400 hover:bg-white/5 hover:text-stone-100 transition"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-brand-800 px-5 py-4">{footer}</div>}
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
  /** Se definido, exige digitar exatamente esta frase para habilitar Confirmar (ex.: EXCLUIR). */
  requireTypedPhrase,
  confirmLabel,
  cancelLabel = 'Cancelar',
}) {
  const [typed, setTyped] = useState('')
  useEffect(() => {
    if (!isOpen) setTyped('')
  }, [isOpen])

  const needsPhrase = Boolean(requireTypedPhrase)
  const phraseOk =
    !needsPhrase || String(typed || '').trim().toUpperCase() === String(requireTypedPhrase).trim().toUpperCase()

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title || 'Confirmar'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={loading || !phraseOk}>
            {loading ? '...' : confirmLabel || 'Confirmar'}
          </Button>
        </>
      }
    >
      <p className="text-stone-300 text-sm leading-relaxed">{message}</p>
      {needsPhrase ? (
        <div className="mt-4 space-y-1.5">
          <label className="block text-xs text-stone-400">
            Digite <span className="font-semibold text-rose-300">{requireTypedPhrase}</span> para confirmar
          </label>
          <input
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            className="w-full rounded-lg border border-brand-700 bg-brand-950 px-3 py-2 text-sm text-stone-100 outline-none focus:border-rose-500/60"
            placeholder={String(requireTypedPhrase)}
          />
        </div>
      ) : null}
    </Modal>
  )
}

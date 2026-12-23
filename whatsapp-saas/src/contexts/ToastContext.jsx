import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, Info, X } from 'lucide-react'

const ToastContext = createContext(null)
const MARK = {
  success: [Check, 'text-go'],
  error: [AlertCircle, 'text-err'],
  info: [Info, 'text-info'],
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])
  const timers = useRef(new Map())

  const remove = useCallback((id) => {
    clearTimeout(timers.current.get(id))
    timers.current.delete(id)
    setToasts((t) => t.filter((x) => x.id !== id))
  }, [])

  /** Sucesso some em 4 s, com ação (Desfazer) em 8 s; erro fica até fechar. */
  const push = useCallback(
    (toast) => {
      const id = crypto.randomUUID()
      const type = toast.type || 'info'
      const duration = toast.duration ?? (type === 'error' ? 0 : toast.action ? 8000 : 4000)
      setToasts((t) => [...t.filter((x) => x.message !== toast.message || x.type !== type), { ...toast, id, type }].slice(-3))
      if (duration > 0) timers.current.set(id, setTimeout(() => remove(id), duration))
      return id
    },
    [remove],
  )

  const actions = useMemo(() => {
    const of = (type) => (message, extra) =>
      push({ type, message, ...(typeof extra === 'string' ? { title: extra } : extra) })
    return { push, remove, success: of('success'), error: of('error'), info: of('info') }
  }, [push, remove])

  return (
    <ToastContext.Provider value={actions}>
      {children}
      <div
        className="v-toasts pointer-events-none fixed inset-x-3 z-[10100] mx-auto flex max-w-[440px] flex-col items-center gap-2 lg:inset-x-0"
      >
        {toasts.map((t) => {
          const [Icon, color] = MARK[t.type] || MARK.info
          return (
            <div
              key={t.id}
              role={t.type === 'error' ? 'alert' : 'status'}
              className="vg-toast pointer-events-auto flex w-fit max-w-full items-center gap-2.5 rounded-[10px] border border-line bg-s3 py-2 pl-3.5 pr-2 text-ink shadow-2xl"
            >
              <Icon size={20} strokeWidth={1.8} className={`shrink-0 ${color}`} aria-hidden />
              <div className="min-w-0 flex-1 py-0.5 text-sm">
                {t.title ? <p className="font-semibold">{t.title}</p> : null}
                <p className="break-words">{t.message}</p>
              </div>
              {t.action ? (
                <button
                  type="button"
                  className="h-8 shrink-0 rounded-lg px-2.5 text-sm font-semibold text-go hover:bg-s2 max-lg:h-10"
                  onClick={() => {
                    remove(t.id)
                    t.action.onClick()
                  }}
                >
                  {t.action.label}
                </button>
              ) : null}
              {t.type === 'error' || !t.action ? (
                <button type="button" aria-label="Fechar aviso" onClick={() => remove(t.id)} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink3 max-lg:h-11 max-lg:w-11 hover:bg-s2 hover:text-ink">
                  <X size={16} strokeWidth={1.8} />
                </button>
              ) : null}
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast outside ToastProvider')
  return ctx
}

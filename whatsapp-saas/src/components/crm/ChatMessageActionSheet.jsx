import { Sheet } from '../common/Modal.jsx'
import { messageActions } from '../chat/messageActions.js'

/** Folha de ações da mensagem no celular (toque longo). */
export function ChatMessageActionSheet({ open, message, onClose, ...handlers }) {
  return (
    <Sheet isOpen={Boolean(open && message)} onClose={onClose} title="Mensagem">
      <div role="menu" aria-label="Ações da mensagem">
        {messageActions(message, handlers).map((a) => (
          <button
            key={a.label}
            type="button"
            role="menuitem"
            onClick={() => {
              onClose?.()
              a.onSelect()
            }}
            className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-2 text-left text-base font-medium active:bg-s2 ${a.danger ? 'text-err' : 'text-ink'}`}
          >
            <a.icon size={20} strokeWidth={1.6} className={a.danger ? '' : 'text-ink2'} aria-hidden />
            {a.label}
          </button>
        ))}
      </div>
    </Sheet>
  )
}

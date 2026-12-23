import { ChevronDown } from 'lucide-react'
import { Menu } from '../common/Menu.jsx'
import { messageActions } from '../chat/messageActions.js'

/** Menu da mensagem no computador: aparece ao passar o mouse ou com o Tab, sem atrapalhar a seleção de texto. */
export function ChatMessageDesktopMenu({ message, align = 'end', ...handlers }) {
  const items = messageActions(message, handlers)
  return (
    <Menu
      items={items}
      label="Ações da mensagem"
      align={align}
      width="min-w-[168px]"
      trigger={(props) => (
        <button
          type="button"
          {...props}
          aria-label="Ações da mensagem"
          title="Ações da mensagem"
          className={`absolute top-1 z-10 grid h-7 w-7 place-items-center rounded-md border border-line bg-s3 text-ink2 opacity-0 transition-opacity duration-[120ms] hover:text-ink focus-visible:opacity-100 group-hover/msg:opacity-100 aria-expanded:opacity-100 ${align === 'start' ? '-right-9' : '-left-9'}`}
        >
          <ChevronDown size={16} strokeWidth={1.8} aria-hidden />
        </button>
      )}
    />
  )
}

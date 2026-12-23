import { useCallback, useState } from 'react'
import { Smile } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { Popover } from '../common/Menu.jsx'

/** Poucos e bons: sem biblioteca extra. */
const EMOJI_GROUPS = [
  {
    label: 'Frequentes',
    emojis: ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '😉', '😍', '🥰', '😘', '😎', '🤩', '🥳', '😮', '😢', '😭', '😤', '😡', '🤔', '😴', '🙌', '👏', '👍', '👎', '🙏', '💪', '🔥', '✨', '💯', '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '💔', '👀', '👇', '☝️', '👋', '🤝', '✅', '❌', '⭐', '🎉'],
  },
  {
    label: 'Gestos',
    emojis: ['👋', '🤚', '✋', '🖖', '👌', '🤌', '🤏', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '👍', '👎', '✊', '👊', '🤛', '🤜', '👏', '🙌', '👐', '🤲', '🙏', '✍️', '💅', '🤳', '💪'],
  },
  {
    label: 'Objetos',
    emojis: ['📱', '💻', '⌨️', '🖥️', '🖨️', '📷', '📦', '📝', '📌', '📎', '🔗', '💰', '💳', '📈', '📉', '🛒', '🏪', '🚚', '⏰', '📅', '🔔', '💡', '🔒', '🔓', '🛠️', '⚙️', '🎯', '🏆', '🎁', '🧾'],
  },
]

/** Fica aberto para inserir vários; fecha com Esc ou clique fora. */
export function ChatEmojiPicker({ onPick, disabled = false, className }) {
  const [anchor, setAnchor] = useState(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <IconButton
        icon={Smile}
        label="Emojis"
        active={open}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={className}
        onClick={(e) => {
          setAnchor(e.currentTarget)
          setOpen((v) => !v)
        }}
      />
      <Popover anchor={anchor} open={open} onClose={close} align="start" role="dialog" label="Emojis" className="w-[336px] max-w-[calc(100vw-16px)]">
        <div className="vg-scrollbar max-h-72 overflow-y-auto p-2">
          {EMOJI_GROUPS.map((group) => (
            <div key={group.label} className="mb-2 last:mb-0">
              <p className="px-1.5 pb-1 pt-0.5 text-xs text-ink3">{group.label}</p>
              <div className="grid grid-cols-8">
                {group.emojis.map((emoji) => (
                  <button
                    key={`${group.label}-${emoji}`}
                    type="button"
                    onClick={() => onPick?.(emoji)}
                    className="grid h-9 w-full place-items-center rounded-lg text-xl hover:bg-s2 max-lg:h-10"
                    aria-label={`Inserir ${emoji}`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Popover>
    </>
  )
}

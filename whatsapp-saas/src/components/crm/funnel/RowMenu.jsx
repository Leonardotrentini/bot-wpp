import { useState } from 'react'
import { Ellipsis } from 'lucide-react'
import { IconButton } from '../../common/Button.jsx'
import { Popover } from '../../common/Menu.jsx'

/** "…" das linhas que ficam dentro de uma janela: abre por cima dela também no celular. */
export function RowMenu({ items, label }) {
  const [anchor, setAnchor] = useState(null)
  const list = items.filter(Boolean)
  const close = () => setAnchor(null)
  const onKeyDown = (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const els = [...e.currentTarget.querySelectorAll('button:not([disabled])')]
    els[(els.indexOf(document.activeElement) + step + els.length) % els.length]?.focus()
  }
  return (
    <>
      <IconButton icon={Ellipsis} label={label} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={(e) => setAnchor(anchor ? null : e.currentTarget)} />
      <Popover anchor={anchor} open={Boolean(anchor)} onClose={close} className="!z-[210] min-w-[208px] max-w-[280px] p-1.5">
        <div role="menu" aria-label={label} onKeyDown={onKeyDown}>
          {list.map((it, i) =>
            it.divider ? (
              <hr key={`d${i}`} className="my-1.5 border-line" />
            ) : (
              <button
                key={it.label}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                onClick={() => {
                  close()
                  it.onSelect?.()
                }}
                className={`flex min-h-9 w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm font-medium hover:bg-s2 focus-visible:-outline-offset-2 disabled:opacity-45 max-lg:min-h-12 max-lg:text-base ${it.danger ? 'text-err' : 'text-ink'}`}
              >
                <it.icon size={18} strokeWidth={1.6} className={`shrink-0 ${it.danger ? '' : 'text-ink2'}`} aria-hidden />
                <span className="min-w-0 flex-1">
                  {it.label}
                  {it.hint ? <span className="block text-xs font-normal text-ink3">{it.hint}</span> : null}
                </span>
              </button>
            ),
          )}
        </div>
      </Popover>
    </>
  )
}

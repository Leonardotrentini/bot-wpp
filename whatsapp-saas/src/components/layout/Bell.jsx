import { Bell as BellIcon } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { Popover } from '../common/Menu.jsx'
import { AttentionList } from './AttentionList.jsx'

export function CountBadge({ value, className = '' }) {
  if (!value) return null
  return (
    <span className={`v-num grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-[5px] text-xs font-semibold leading-none text-on-primary ${className}`}>
      {value > 99 ? '99+' : value}
    </span>
  )
}

/** Sino "Precisa de você": painel no computador, tela própria no celular. */
export function Bell({ className = '' }) {
  const { total } = useAttention()
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const [anchor, setAnchor] = useState(null)
  const [open, setOpen] = useState(false)
  const label = total ? `Precisa de você: ${total}` : 'Precisa de você: nada pendente'
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title="Precisa de você"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(e) => {
          if (isMobile) return navigate('/dashboard/precisa-de-voce')
          setAnchor(e.currentTarget)
          setOpen((v) => !v)
        }}
        className={`relative grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink2 transition-colors hover:bg-s2 hover:text-ink max-lg:h-11 max-lg:w-11 ${className}`}
      >
        <BellIcon size={isMobile ? 22 : 20} strokeWidth={1.6} aria-hidden />
        <CountBadge value={total} className="absolute left-[17px] top-0 shadow-[0_0_0_2px_var(--v-bg)] max-lg:left-[22px] max-lg:top-1" />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} align="start" role="dialog" label="Precisa de você" className="flex max-h-[min(640px,calc(100dvh-80px))] w-[392px] flex-col">
        <div className="flex shrink-0 items-center border-b border-line px-4 py-3">
          <h2 className="flex-1 text-base font-semibold">Precisa de você</h2>
          <span className="v-num text-ink3">{total || ''}</span>
        </div>
        <div className="vg-scrollbar min-h-0 overflow-y-auto overscroll-contain">
          <AttentionList onClose={() => setOpen(false)} />
        </div>
      </Popover>
    </>
  )
}

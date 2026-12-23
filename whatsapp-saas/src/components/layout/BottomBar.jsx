import { Menu as MenuIcon } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { CountBadge } from './Bell.jsx'
import { NAV, activeNavId } from './navItems.js'

const BY_ID = Object.fromEntries(NAV.map((n) => [n.id, n]))
const ITEMS = [...['conversas', 'funil', 'vendas', 'contatos'].map((id) => BY_ID[id]), { id: 'mais', to: '/dashboard/mais', label: 'Mais', icon: MenuIcon }]

export function BottomBar() {
  const { pathname, search } = useLocation()
  const { total, unread } = useAttention()
  const active = activeNavId(pathname, search)
  const current = ITEMS.some((i) => i.id === active) ? active : 'mais'
  return (
    <nav aria-label="Principal" className="fixed inset-x-0 bottom-0 z-40 flex border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] lg:hidden">
      {ITEMS.map(({ id, to, label, icon: Icon }) => {
        const on = id === current
        const count = id === 'mais' ? total : id === 'conversas' ? unread : 0
        return (
          <Link
            key={id}
            to={to}
            aria-current={on ? 'page' : undefined}
            aria-label={count ? `${label}, ${count} pendentes` : undefined}
            className={`relative flex h-[60px] flex-1 flex-col items-center justify-center gap-[3px] text-xs leading-[14px] ${on ? 'font-semibold text-ink' : 'font-medium text-ink3'}`}
          >
            {on ? <i className="absolute -top-px h-[3px] w-7 bg-go" style={{ transform: 'skewX(-35deg)' }} aria-hidden /> : null}
            <span className="relative">
              <Icon size={22} strokeWidth={1.6} className={on ? 'text-go' : ''} aria-hidden />
              <CountBadge value={count} className="absolute -top-1.5 left-3.5 shadow-[0_0_0_2px_var(--v-bg)]" />
            </span>
            {label}
          </Link>
        )
      })}
    </nav>
  )
}

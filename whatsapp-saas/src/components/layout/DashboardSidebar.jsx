import { Fragment } from 'react'
import { LogOut, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings2, Sun, SunMoon, Unplug, UserRound } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useTheme } from '../../hooks/useTheme.js'
import { BrandLogo } from '../common/BrandLogo.jsx'
import { Menu } from '../common/Menu.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { Bell } from './Bell.jsx'
import { activeNavId, homePathFor, visibleNav } from './navItems.js'

function Item({ to, icon, label, on, collapsed, end, ...props }) {
  return (
    <Link
      to={to}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      aria-current={on ? 'page' : undefined}
      className={`flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium transition-colors duration-[120ms] ${collapsed ? 'justify-center' : ''} ${on ? 'v-cut-y bg-sel text-ink [&>svg]:text-go' : 'text-ink2 hover:bg-s2 hover:text-ink'}`}
      {...props}
    >
      {icon}
      {collapsed ? null : <span className="min-w-0 flex-1 truncate">{label}</span>}
      {collapsed ? null : end}
    </Link>
  )
}

export const WA_LABEL = { ok: 'WhatsApp conectado', late: 'Mensagens com atraso', off: 'WhatsApp fora do ar', needs_qr: 'WhatsApp fora do ar', stopped: 'Mensagens paradas', unknown: 'WhatsApp' }

export function WhatsAppDot({ state }) {
  if (state === 'off' || state === 'needs_qr' || state === 'stopped') return <Unplug size={18} strokeWidth={1.6} className="shrink-0 !text-warn" aria-hidden />
  return (
    <span className="grid w-[18px] shrink-0 place-items-center" aria-hidden>
      <i className={`h-2 w-2 rounded-full ${state === 'ok' ? 'bg-go' : state === 'late' ? 'bg-warn' : 'bg-field'}`} />
    </span>
  )
}

export function useProfileMenu() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [theme, setTheme] = useTheme()
  return [
    { label: 'Meu perfil', icon: UserRound, onSelect: () => navigate('/dashboard/settings') },
    { divider: true },
    ...[['dark', 'Tema escuro', Moon], ['light', 'Tema claro', Sun], ['auto', 'Tema automático', SunMoon]].map(([value, label, icon]) => ({ label, icon, checked: theme === value, onSelect: () => setTheme(value) })),
    { divider: true },
    {
      label: 'Sair',
      icon: LogOut,
      hint: user?.email,
      onSelect: () => {
        logout()
        navigate('/login')
      },
    },
  ]
}

export function DashboardSidebar({ onSearch }) {
  const { collapsed, setCollapsed, width } = useSidebar()
  const auth = useAuth()
  const { user, isOrgSeller } = auth
  const { whatsapp, unread } = useAttention()
  const { pathname, search } = useLocation()
  const profile = useProfileMenu()
  const active = activeNavId(pathname, search)
  const items = visibleNav(auth)
  const waLabel = WA_LABEL[whatsapp.state]

  return (
    <aside className="fixed inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-bg px-3 pb-3 pt-4 transition-[width] duration-200 max-lg:hidden" style={{ width }}>
      <div className={`flex shrink-0 items-center pb-3.5 ${collapsed ? 'flex-col gap-2' : 'pl-2'}`}>
        <Link to={homePathFor(user)} className="flex-1 rounded-lg" aria-label="Vesto, ir para a tela inicial">
          <BrandLogo collapsed={collapsed} />
        </Link>
        <Bell />
      </div>
      <button
        type="button"
        onClick={onSearch}
        aria-label="Buscar"
        title={collapsed ? 'Buscar (Ctrl K)' : undefined}
        className={`mb-3 flex h-9 shrink-0 items-center gap-2.5 rounded-lg border border-line px-2.5 text-sm font-medium text-ink3 transition-colors hover:border-line-2 hover:text-ink2 ${collapsed ? 'justify-center' : ''}`}
      >
        <Search size={18} strokeWidth={1.6} aria-hidden />
        {collapsed ? null : (
          <>
            <span className="flex-1 text-left">Buscar</span>
            <kbd className="rounded-[5px] border border-line px-[5px] py-px font-sans text-xs font-medium">Ctrl K</kbd>
          </>
        )}
      </button>
      <nav aria-label="Principal" className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
        {items.map((item, i) => (
          <Fragment key={item.id}>
            {i > 0 && items[i - 1].group !== item.group ? <hr className="mx-2.5 my-[9px] shrink-0 border-line" /> : null}
            <Item
              to={item.to}
              icon={<item.icon size={18} strokeWidth={1.6} className="shrink-0" aria-hidden />}
              label={item.label}
              on={active === item.id}
              collapsed={collapsed}
              end={item.id === 'conversas' && unread ? <span className="v-num text-xs text-ink3" aria-label={`${unread} não lidas`}>{unread > 99 ? '99+' : unread}</span> : null}
            />
          </Fragment>
        ))}
      </nav>
      <div className="flex shrink-0 flex-col gap-px pt-2">
        <Item to="/dashboard/connect" icon={<WhatsAppDot state={whatsapp.state} />} label={waLabel} on={active === 'whatsapp'} collapsed={collapsed} />
        <Item to="/dashboard/settings" icon={<Settings2 size={18} strokeWidth={1.6} className="shrink-0" aria-hidden />} label="Ajustes" on={active === 'ajustes'} collapsed={collapsed} />
        <div className={`flex items-center ${collapsed ? 'flex-col' : ''}`}>
          <Menu
            items={profile}
            label="Perfil"
            align="start"
            width="w-[228px]"
            trigger={(props) => (
              <button type="button" aria-label={collapsed ? user?.name : undefined} className={`flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left text-sm font-medium text-ink2 transition-colors hover:bg-s2 hover:text-ink ${collapsed ? 'justify-center' : ''}`} {...props}>
                <UserAvatar name={user?.name} src={user?.avatar} size="xs" autoFetch={false} />
                {collapsed ? null : (
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{user?.name}</span>
                    {isOrgSeller ? <span className="block truncate text-xs font-normal text-ink3">Conta de vendedor</span> : null}
                  </span>
                )}
              </button>
            )}
          />
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
            title={collapsed ? 'Expandir menu' : 'Recolher menu'}
            className="grid h-9 w-8 shrink-0 place-items-center rounded-lg text-ink3 transition-colors hover:bg-s2 hover:text-ink"
          >
            {collapsed ? <PanelLeftOpen size={18} strokeWidth={1.6} /> : <PanelLeftClose size={18} strokeWidth={1.6} />}
          </button>
        </div>
      </div>
    </aside>
  )
}

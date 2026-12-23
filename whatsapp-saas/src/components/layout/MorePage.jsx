import { Bell, ChevronRight, LogOut, Settings2, Smartphone, SunMoon } from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useState } from 'react'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useTheme } from '../../hooks/useTheme.js'
import { Sheet } from '../common/Modal.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { AttentionList } from './AttentionList.jsx'
import { CountBadge } from './Bell.jsx'
import { Page } from './Page.jsx'
import { WhatsAppDot } from './DashboardSidebar.jsx'
import { visibleNav } from './navItems.js'

const THEMES = { dark: 'Escuro', light: 'Claro', auto: 'Automático' }
const WA = { ok: 'Conectado', late: 'Com atraso', off: 'Fora do ar', needs_qr: 'Fora do ar', stopped: 'Parado', unknown: '' }

function Row({ to, onClick, icon: Icon, label, end }) {
  const cls = 'flex min-h-12 w-full items-center gap-3.5 border-t border-line text-left text-base text-ink active:bg-s2'
  const inner = (
    <>
      <Icon size={22} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
      <span className="min-w-0 flex-1">{label}</span>
      {end}
    </>
  )
  return to ? <Link to={to} className={cls}>{inner}</Link> : <button type="button" onClick={onClick} className={cls}>{inner}</button>
}

export function MorePage() {
  const auth = useAuth()
  const { user, org, logout, isOrgSeller } = auth
  const { total, whatsapp } = useAttention()
  const { isMobile } = useSidebar()
  const [theme, setTheme] = useTheme()
  const [picking, setPicking] = useState(false)
  const navigate = useNavigate()
  if (!isMobile) return <Navigate to="/dashboard" replace />
  const role = isOrgSeller ? 'Conta de vendedor' : user?.role === 'ADMIN' ? 'Administrador' : 'Dono'
  return (
    <Page title="Mais">
      <Link to="/dashboard/settings" className="flex min-h-14 items-center gap-3 pb-2 active:bg-s2">
        <UserAvatar name={user?.name} src={user?.avatar} size="list" autoFetch={false} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">{user?.name}</span>
          <span className="block truncate text-sm text-ink2">{[role, org?.name].filter(Boolean).join(', ')}</span>
        </span>
        <ChevronRight size={20} strokeWidth={1.6} className="text-ink3" aria-hidden />
      </Link>
      <Row to="/dashboard/precisa-de-voce" icon={Bell} label="Precisa de você" end={<CountBadge value={total} />} />
      {visibleNav(auth).filter((n) => !n.bar).map((n) => (
        <Row key={n.id} to={n.to} icon={n.icon} label={n.label} />
      ))}
      <div className="h-3" />
      <Row to="/dashboard/connect" icon={Smartphone} label="WhatsApp" end={<span className="flex items-center gap-1 text-ink2"><WhatsAppDot state={whatsapp.state} />{WA[whatsapp.state]}</span>} />
      <Row onClick={() => setPicking(true)} icon={SunMoon} label="Tema" end={<span className="text-ink2">{THEMES[theme]}</span>} />
      <Row to="/dashboard/settings" icon={Settings2} label="Ajustes" />
      <Row
        icon={LogOut}
        label="Sair"
        onClick={() => {
          logout()
          navigate('/login')
        }}
      />
      <Sheet isOpen={picking} onClose={() => setPicking(false)} title="Tema">
        <div role="radiogroup" aria-label="Tema">
          {Object.entries(THEMES).map(([value, label]) => (
            <button key={value} type="button" role="radio" aria-checked={theme === value} onClick={() => setTheme(value)} className="flex min-h-12 w-full items-center gap-3 text-left text-base">
              <span className={`h-[18px] w-[18px] rounded-full ${theme === value ? 'border-[5.5px] border-go' : 'border-[1.5px] border-field'}`} aria-hidden />
              {label}
            </button>
          ))}
        </div>
      </Sheet>
    </Page>
  )
}

export function AttentionPage() {
  const { total } = useAttention()
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  if (!isMobile) return <Navigate to="/dashboard" replace />
  return (
    <Page title="Precisa de você" back={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate('/dashboard/mais'))} actions={<span className="v-num pr-3 text-base text-ink3">{total || ''}</span>} contentClassName="!px-0">
      <AttentionList />
    </Page>
  )
}

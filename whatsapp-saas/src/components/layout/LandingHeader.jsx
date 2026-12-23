import { Menu as MenuIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { BrandMark } from '../common/BrandLogo.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { homePathFor } from './navItems.js'
import { Menu } from '../common/Menu.jsx'

const LINKS = [
  { href: '#funcionalidades', label: 'O que faz' },
  { href: '#planos', label: 'Planos' },
  { href: '#perguntas', label: 'Perguntas' },
]
export const linkButton = (kind = 'primary', big = false) =>
  `inline-flex items-center justify-center rounded-lg font-semibold transition-colors duration-[120ms] ${big ? 'h-12 px-5 text-[15px]' : 'h-9 px-3.5 text-sm max-lg:h-11'} ${kind === 'primary' ? 'bg-primary text-on-primary hover:bg-primary-hover active:bg-primary-press' : 'border border-line bg-s1 text-ink hover:bg-s2'}`

export function LandingHeader({ simple = false }) {
  const { user } = useAuth()
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex h-16 max-w-[1160px] items-center gap-7 px-5 lg:px-8">
        <Link to="/" className="flex min-h-11 items-center gap-2" aria-label="Vesto, início do site"><BrandMark size={28} /><span className="v-title text-lg">Vesto</span></Link>
        <nav aria-label="Site" className="ml-auto flex items-center gap-7">
          {simple ? null : LINKS.map((l) => <a key={l.href} href={l.href} className="hidden py-2 text-[15px] font-medium text-ink2 hover:text-ink md:block">{l.label}</a>)}
          <Link to={user ? homePathFor(user) : '/login'} className={linkButton('secondary')}>{user ? 'Abrir painel' : 'Entrar'}</Link>
          {simple ? null : (
            <span className="-ml-4 -mr-2.5 md:hidden">
              <Menu icon={MenuIcon} label="Abrir menu do site" items={LINKS.map((l) => ({ label: l.label, onSelect: () => setTimeout(() => document.querySelector(l.href)?.scrollIntoView(), 60) }))} />
            </span>
          )}
        </nav>
      </div>
    </header>
  )
}

import { Link } from 'react-router-dom'
import { BrandMark } from '../common/BrandLogo.jsx'

const link = 'inline-flex items-center text-ink2 hover:text-ink max-lg:min-h-11'

export function LandingFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1160px] flex-wrap items-center gap-x-8 gap-y-3 px-5 py-8 text-[15px] lg:px-8">
        <span className="flex items-center gap-2"><BrandMark size={22} /><span className="v-title">Vesto</span></span>
        <nav aria-label="Rodapé" className="flex flex-wrap gap-x-6 lg:ml-auto">
          <a href="/#funcionalidades" className={link}>O que faz</a>
          <a href="/#planos" className={link}>Planos</a>
          <Link to="/login" className={link}>Entrar</Link>
          <Link to="/termos" className={link}>Termos de uso</Link>
          <Link to="/privacidade" className={link}>Privacidade</Link>
        </nav>
        <p className="w-full text-sm text-ink3">© {new Date().getFullYear()} Vesto Group. Todos os direitos reservados.</p>
      </div>
    </footer>
  )
}

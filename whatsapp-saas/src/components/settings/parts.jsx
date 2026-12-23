import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'

/** Lista com uma borda só e um traço entre as linhas. */
export function RowList({ children, className = '', ...props }) {
  return (
    <div className={`divide-y divide-line rounded-xl border border-line bg-s1 ${className}`} {...props}>
      {children}
    </div>
  )
}

/** Linha: marca à esquerda, nome e detalhe no meio, ação à direita. */
export function Row({ lead, title, detail, children, className = '' }) {
  return (
    <div className={`flex min-h-16 items-center gap-4 px-4 py-3 max-lg:gap-3 ${className}`}>
      {lead}
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-semibold text-ink max-lg:text-[15px]">{title}</p>
        {detail ? <div className="break-words text-sm text-ink2">{detail}</div> : null}
      </div>
      {children}
    </div>
  )
}

/** Linha que leva para outra tela. */
export function LinkRow({ to, icon: Icon, title, detail }) {
  return (
    <Link to={to} className="flex min-h-16 items-center gap-4 px-4 py-3 transition-colors duration-[120ms] first:rounded-t-xl last:rounded-b-xl hover:bg-s2 focus-visible:-outline-offset-2 max-lg:gap-3">
      {Icon ? <Icon size={20} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden /> : null}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink max-lg:text-[15px]">{title}</span>
        {detail ? <span className="block text-sm text-ink2">{detail}</span> : null}
      </span>
      <ChevronRight size={20} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
    </Link>
  )
}

export const Dot = ({ className = 'bg-go' }) => <i className={`inline-block h-2 w-2 shrink-0 rounded-full ${className}`} aria-hidden />

/** Título da seção. No celular o topo da tela já diz o nome, então só a ação aparece. */
export function SectionHead({ children, action }) {
  return (
    <div className={`mb-3 flex items-center gap-3 ${action ? '' : 'max-lg:hidden'}`}>
      <h2 className="flex-1 text-base font-semibold leading-[22px] max-lg:sr-only">{children}</h2>
      {action}
    </div>
  )
}

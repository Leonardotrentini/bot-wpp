import { ChevronLeft } from 'lucide-react'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell } from './Bell.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'

/** Moldura de cada tela: um título, uma ação principal, abas opcionais. O topo fica fixo. */
export function Page({ title, docTitle, back, actions, tabs, bell = false, children, className = '', contentClassName = '' }) {
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const name = docTitle || (typeof title === 'string' ? title : '')
  useEffect(() => {
    if (name) document.title = `${name} · Vesto`
  }, [name])
  return (
    <div className={`flex min-h-full flex-1 flex-col ${className}`}>
      <header className="sticky top-[var(--top-h,0px)] z-30 bg-bg max-lg:pt-[var(--safe-top,0px)]">
        <div className="flex min-h-[68px] items-center gap-2.5 px-8 pb-3 pt-5 max-lg:min-h-[60px] max-lg:gap-0 max-lg:pb-2 max-lg:pl-4 max-lg:pr-1.5 max-lg:pt-2">
          {back ? (
            <button
              type="button"
              aria-label="Voltar"
              title="Voltar"
              onClick={() => (typeof back === 'function' ? back() : navigate(back))}
              className="-ml-2 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink hover:bg-s2 max-lg:-ml-3 max-lg:h-11 max-lg:w-11"
            >
              <ChevronLeft size={22} strokeWidth={1.8} />
            </button>
          ) : null}
          <h1 className={`v-title min-w-0 flex-1 truncate text-2xl leading-8 text-ink ${back ? 'max-lg:text-lg max-lg:leading-6' : 'max-lg:text-[27px] max-lg:leading-[34px]'}`}>{title}</h1>
          <div className="flex shrink-0 items-center gap-2 max-lg:gap-0.5 max-lg:[&>button:not([aria-label])]:mr-2.5">{actions}</div>
          {bell && isMobile ? <Bell /> : null}
        </div>
        {tabs ? <div className="px-8 max-lg:px-4">{tabs}</div> : null}
      </header>
      <div className={`flex-1 px-8 pb-10 pt-2 max-lg:px-4 max-lg:pb-6 ${contentClassName}`}>{children}</div>
    </div>
  )
}

/** Título de bloco dentro da tela. */
export function SectionTitle({ children, action, className = '' }) {
  return (
    <div className={`mb-3 flex items-center gap-3 ${className}`}>
      <h2 className="flex-1 text-base font-semibold leading-[22px]">{children}</h2>
      {action}
    </div>
  )
}

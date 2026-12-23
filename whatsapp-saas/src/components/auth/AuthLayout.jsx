import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { BrandMark } from '../common/BrandLogo.jsx'

/** O V em escala de monumento: metal sobre esmalte, traçado no mesmo corte de 35° do Trilho. */
function BigV({ transform }) {
  return (
    <svg viewBox="0 0 720 900" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full" aria-hidden>
      <rect width="720" height="900" fill="#0F3A29" />
      <g fill="none" stroke="#1F6A4C" strokeWidth="16">
        <rect x="52" y="64" width="960" height="1000" rx="210" />
        <rect x="116" y="128" width="832" height="872" rx="150" />
        <path d="M52 520H116M532 64V128M114 126L158 172" />
      </g>
      <g transform={transform}>
        <path fill="#8E6D2C" d="M8 12l5 3 19 37v5z" />
        <path fill="#D9BC78" d="M8 12h11l13 29v11L13 15z" />
        <path fill="#B8954A" d="M56 12l-5 3-19 37v5z" />
        <path fill="#EBD69C" d="M56 12H45L32 41v11l19-37z" />
        <path fill="#C7A65C" opacity=".55" d="M18.4 25.5l8 3.2L32 41v11z" />
        <path fill="#D8BD7C" opacity=".6" d="M45.6 25.5l-8 3.2L32 41v11z" />
      </g>
    </svg>
  )
}

/** Entrada: formulário à esquerda, V à direita. No celular o V vai para o topo e some com o teclado aberto. */
export function AuthLayout({ title, subtitle, children, footer }) {
  useEffect(() => {
    document.title = `${title} · Vesto`
  }, [title])
  return (
    <main className="flex min-h-dvh bg-bg text-ink max-lg:flex-col lg:min-h-screen">
      <div className="relative h-[calc(180px+env(safe-area-inset-top))] shrink-0 overflow-hidden bg-[#0F3A29] sm:max-lg:h-[240px] lg:hidden [@media(max-height:560px)]:hidden">
        <BigV transform="translate(-86 30) scale(14.4)" />
        <div className="absolute inset-x-0 top-0 h-[env(safe-area-inset-top)] bg-[#0B2C1F]" />
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-center px-6 py-10 max-lg:items-start max-lg:pb-[max(32px,env(safe-area-inset-bottom))] max-lg:pt-7">
        <div className="w-full max-w-[360px] sm:max-lg:max-w-[400px]">
          <Link to="/" className="inline-flex min-h-11 items-center gap-2 lg:mb-14" aria-label="Vesto, ir para o site">
            <BrandMark size={32} />
            <span className="v-title text-xl">Vesto</span>
          </Link>
          <h1 className="v-title mt-5 text-[32px] leading-[38px] max-lg:mt-4 max-lg:text-[28px] max-lg:leading-[34px] lg:mt-0">{title}</h1>
          {subtitle ? <p className="mt-2 text-ink2 max-lg:text-[15px]">{subtitle}</p> : null}
          <div className="mt-6">{children}</div>
          {footer ? <p className="mt-6 text-center text-ink2 max-lg:text-[15px]">{footer}</p> : null}
        </div>
      </div>
      <div className="relative hidden w-[52.8%] shrink-0 overflow-hidden lg:block">
        <BigV transform="translate(112 118) scale(13)" />
      </div>
    </main>
  )
}

export const AuthLink = ({ to, children }) => (
  <Link to={to} className="inline-flex items-center font-semibold text-go hover:underline max-lg:min-h-11">{children}</Link>
)
export const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v).trim())
/** Erro do formulário inteiro, junto do botão. */
export const FormError = ({ children }) => (children ? <p role="alert" className="text-err">{children}</p> : null)
export const netError = (err) => (!err?.response ? 'Sem conexão com o servidor. Tente de novo.' : err.response.status === 429 ? 'Muitas tentativas. Espere alguns minutos e tente de novo.' : '')

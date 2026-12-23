import { ChartNoAxesColumn, Check, Columns3, MessageCircle, UsersRound, Workflow, Bot } from 'lucide-react'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { Accordion } from '../components/common/Accordion.jsx'
import { LandingFooter } from '../components/layout/LandingFooter.jsx'
import { LandingHeader, linkButton } from '../components/layout/LandingHeader.jsx'
import { homePathFor } from '../components/layout/navItems.js'
import { useAuth } from '../contexts/AuthContext.jsx'
import { useIsLight } from '../hooks/useTheme.js'
import { mockFaq, mockPlans } from '../utils/mockData.js'

const FEATURES = [
  { icon: MessageCircle, title: 'Conversas da equipe', text: 'O WhatsApp de cada vendedor em um lugar só. Quem está esperando aparece primeiro.' },
  { icon: Columns3, title: 'Funil', text: 'Cada contato na etapa certa, do primeiro oi à venda.' },
  { icon: Bot, title: 'Agentes de IA', text: 'Respondem, qualificam e chamam uma pessoa quando precisa. Você testa antes de ligar.' },
  { icon: Workflow, title: 'Fluxos', text: 'Mensagens que saem sozinhas quando alguém escreve, ganha uma tag ou muda de etapa.' },
  { icon: UsersRound, title: 'Grupos', text: 'Envios e agendamentos para vários grupos, com a lista de quem participa.' },
  { icon: ChartNoAxesColumn, title: 'Vendas e anúncios', text: 'Quanto vendeu, quem vendeu e qual anúncio trouxe o cliente.' },
]

export function Landing() {
  const { user } = useAuth()
  const light = useIsLight()
  useEffect(() => {
    document.title = 'Vesto · Do primeiro oi à venda'
  }, [])
  const cta = user ? { to: homePathFor(user), label: 'Abrir painel' } : { to: '/register', label: 'Criar conta' }
  const theme = light ? 'claro' : 'escuro'
  return (
    <div className="min-h-dvh bg-bg text-ink max-md:pb-[calc(76px+env(safe-area-inset-bottom))]">
      <LandingHeader />
      <main>
        <section className="mx-auto max-w-[1160px] px-5 pt-12 lg:px-8 lg:pt-20">
          <h1 className="v-title max-w-[14ch] text-[40px] leading-[44px] lg:text-[72px] lg:leading-[76px]">Do primeiro oi à venda.</h1>
          <p className="mt-5 max-w-[54ch] text-lg leading-7 text-ink2 lg:text-xl lg:leading-8">O WhatsApp da sua equipe em um só lugar. Você vê quem está esperando, responde com ajuda da IA e sabe quanto cada conversa vendeu.</p>
          <div className="mt-8 flex gap-3">
            <Link to={cta.to} className={`${linkButton('primary', true)} max-md:hidden`}>{cta.label}</Link>
            <a href="#funcionalidades" className={linkButton('secondary', true)}>Ver o que faz</a>
          </div>
          <picture>
            <source media="(max-width: 767px)" srcSet={`/site/celular-${theme}.webp`} width="780" height="1688" />
            <img src={`/site/painel-${theme}.webp`} width="2880" height="1800" alt="Tela de Conversas do Vesto: lista de contatos, a conversa aberta e a ficha com etapa e vendas" className="mt-12 h-auto w-full rounded-xl border border-line max-md:mx-auto max-md:max-w-[330px] lg:mt-16" />
          </picture>
        </section>

        <section id="funcionalidades" className="mx-auto max-w-[1160px] scroll-mt-16 px-5 pt-20 lg:px-8 lg:pt-28">
          <h2 className="v-title text-[28px] leading-9 lg:text-4xl lg:leading-[44px]">O que faz</h2>
          <ul className="mt-8 grid gap-x-10 md:grid-cols-2 lg:mt-10 lg:grid-cols-3">
            {FEATURES.map(({ icon: Icon, title, text }) => (
              <li key={title} className="border-t border-line py-6">
                <Icon size={24} strokeWidth={1.6} className="text-go" aria-hidden />
                <h3 className="mt-3.5 text-lg font-semibold">{title}</h3>
                <p className="mt-1.5 max-w-[42ch] text-[15px] leading-6 text-ink2">{text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="planos" className="mx-auto max-w-[1160px] scroll-mt-16 px-5 pt-16 lg:px-8 lg:pt-24">
          <h2 className="v-title text-[28px] leading-9 lg:text-4xl lg:leading-[44px]">Planos</h2>
          <div className="mt-8 grid rounded-xl border border-line lg:mt-10 lg:grid-cols-3">
            {mockPlans.map((p) => (
              <div key={p.name} className={`relative flex flex-col p-6 max-lg:border-t max-lg:border-line max-lg:first:border-t-0 lg:border-l lg:border-line lg:p-8 lg:first:border-l-0 ${p.highlighted ? 'bg-s1' : ''}`}>
                <h3 className="text-lg font-semibold">{p.name}</h3>
                <p className="text-[15px] text-ink2">{p.desc}</p>
                <p className="mt-5 flex items-baseline gap-1"><span className="v-title text-[32px] leading-10">{p.price}</span><span className="text-ink2">{p.period.replace('/', 'por ')}</span></p>
                <ul className="mb-8 mt-5 flex-1 space-y-2 text-[15px]">
                  {p.features.map((f) => <li key={f} className="flex gap-2.5"><Check size={18} strokeWidth={1.8} className="mt-[3px] shrink-0 text-go" aria-hidden />{f}</li>)}
                </ul>
                <Link to={cta.to} aria-label={`${cta.label}, plano ${p.name}`} className={linkButton(p.highlighted ? 'primary' : 'secondary', true)}>{cta.label}</Link>
              </div>
            ))}
          </div>
        </section>

        <section id="perguntas" className="mx-auto max-w-[1160px] scroll-mt-16 gap-16 px-5 py-20 lg:flex lg:px-8 lg:py-28">
          <h2 className="v-title mb-8 text-[28px] leading-9 lg:w-[320px] lg:shrink-0 lg:text-4xl lg:leading-[44px]">Perguntas</h2>
          <div className="min-w-0 flex-1"><Accordion items={mockFaq} /></div>
        </section>
      </main>
      <LandingFooter />
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-bg px-5 pb-[max(14px,env(safe-area-inset-bottom))] pt-3.5 md:hidden">
        <Link to={cta.to} className={`${linkButton('primary', true)} w-full`}>{cta.label}</Link>
      </div>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Button } from '../../components/common/Button.jsx'
import { Modal } from '../../components/common/Modal.jsx'
import { EmptyState } from '../../components/common/States.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { PushNotificationsCard } from '../../components/pwa/PushNotificationsCard.jsx'
import { AgendaSection } from '../../components/settings/AgendaSection.jsx'
import { AiSection } from '../../components/settings/AiSection.jsx'
import { AppearanceSection } from '../../components/settings/AppearanceSection.jsx'
import { ProfileSection } from '../../components/settings/ProfileSection.jsx'
import { AdsSection, ChatPrefsSection, FunnelSection, WhatsAppSection } from '../../components/settings/SimpleSections.jsx'
import { TeamSection } from '../../components/settings/TeamSection.jsx'
import { SECTIONS } from '../../components/settings/sections.js'
import { useApplyUser, useProfileForm } from '../../components/settings/useProfileForm.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'

const HOME = '/dashboard/settings'
const pathOf = (id) => `${HOME}?secao=${id}`

/** Segura a saída por link, menu ou fechar a aba enquanto houver mudança sem salvar. */
function useLeaveGuard(dirty, onAsk) {
  const askRef = useRef(onAsk)
  useEffect(() => {
    askRef.current = onAsk
  })
  useEffect(() => {
    if (!dirty) return undefined
    const onClick = (e) => {
      const a = e.target.closest?.('a[href]')
      if (!a || a.target === '_blank' || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || a.origin !== window.location.origin) return
      e.preventDefault()
      e.stopPropagation()
      askRef.current(`${a.pathname}${a.search}`)
    }
    const onUnload = (e) => e.preventDefault()
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [dirty])
}

export function Settings() {
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const { user, isOrgOwner } = useAuth()
  const { isMobile } = useSidebar()
  const profile = useProfileForm()
  const applyUser = useApplyUser()
  const [leaving, setLeaving] = useState(null)
  const googleRef = useRef('')

  const wanted = SECTIONS.find((s) => s.id === params.get('secao'))
  const current = wanted || (isMobile ? null : SECTIONS[0])
  const visible = SECTIONS.filter((s) => !s.owner || isOrgOwner)

  // Volta do Google: mostra o resultado e abre a seção certa.
  const flag = params.get('googleCalendar')
  useEffect(() => {
    if (!flag) {
      googleRef.current = ''
      return
    }
    if (googleRef.current === flag) return
    googleRef.current = flag
    if (flag === 'connected') toast.success('Google Agenda conectada.')
    else toast.error(params.get('msg') || 'Não deu para conectar a Google Agenda. Tente de novo.')
    const next = new URLSearchParams(params)
    next.delete('googleCalendar')
    next.delete('msg')
    next.set('secao', 'agenda')
    setParams(next, { replace: true })
  }, [flag, params, setParams, toast])

  // Conta trocada (entrar como): o rascunho era de outra pessoa.
  const { reset } = profile
  const ownerRef = useRef(user?.id)
  useEffect(() => {
    if (ownerRef.current === user?.id) return
    ownerRef.current = user?.id
    reset()
  }, [user?.id, reset])

  const onList = isMobile && !current
  useLeaveGuard(profile.dirty, (to) => (onList && to.startsWith(HOME) ? navigate(to) : setLeaving(to)))

  const goBack = () => {
    const target = location.state?.fromList ? -1 : HOME
    if (profile.dirty && current?.id === 'perfil') setLeaving(target)
    else if (target === -1) navigate(-1)
    else navigate(target, { replace: true })
  }
  const leave = () => {
    const to = leaving
    setLeaving(null)
    if (to === -1) navigate(-1)
    else navigate(to)
  }

  const body = !current ? null : current.owner && !isOrgOwner ? (
    <EmptyState title="Só o dono da empresa pode abrir esta tela.">Peça ao dono para mudar isto.</EmptyState>
  ) : (
    {
      perfil: <ProfileSection profile={profile} />,
      aparencia: <AppearanceSection />,
      notificacoes: <PushNotificationsCard />,
      conversas: <ChatPrefsSection />,
      whatsapp: <WhatsAppSection />,
      equipe: <TeamSection applyUser={applyUser} />,
      ia: <AiSection />,
      agenda: <AgendaSection />,
      funil: <FunnelSection />,
      anuncios: <AdsSection />,
    }[current.id]
  )

  return (
    <Page title={isMobile && current ? current.label : 'Ajustes'} docTitle={current ? `${current.label}, Ajustes` : 'Ajustes'} back={isMobile && current ? goBack : undefined}>
      {isMobile ? (
        current ? body : (
          <nav aria-label="Seções de Ajustes" className="divide-y divide-line">
            {visible.map((s) => (
              <Link key={s.id} to={pathOf(s.id)} state={{ fromList: true }} className="flex min-h-[52px] items-center gap-3.5 text-base text-ink active:bg-s2">
                <s.icon size={22} strokeWidth={1.6} className="shrink-0 text-ink2" aria-hidden />
                <span className="min-w-0 flex-1">
                  {s.label}
                  {s.id === 'perfil' && profile.dirty ? <span className="block text-sm text-ink2">Mudanças sem salvar</span> : null}
                </span>
                <ChevronRight size={20} strokeWidth={1.6} className="text-ink3" aria-hidden />
              </Link>
            ))}
          </nav>
        )
      ) : (
        <div className="grid grid-cols-[240px_minmax(0,1fr)] items-start gap-9">
          <nav aria-label="Seções de Ajustes" className="sticky top-[84px] -ml-3 flex flex-col gap-0.5">
            {visible.map((s) => {
              const on = s.id === current.id
              return (
                <Link
                  key={s.id}
                  to={pathOf(s.id)}
                  aria-current={on ? 'page' : undefined}
                  className={`flex min-h-10 items-center gap-2.5 rounded-lg px-3.5 text-sm transition-colors duration-[120ms] ${on ? 'v-cut-y bg-sel font-semibold text-ink' : 'font-medium text-ink2 hover:bg-s2 hover:text-ink'}`}
                >
                  <s.icon size={18} strokeWidth={1.6} className="shrink-0" aria-hidden />
                  {s.label}
                </Link>
              )
            })}
          </nav>
          <div className="min-w-0">{body}</div>
        </div>
      )}
      <Modal
        isOpen={leaving !== null}
        onClose={() => setLeaving(null)}
        title="Você tem mudanças sem salvar."
        size="sm"
        footer={<>
          <Button variant="ghost" disabled={profile.saving} onClick={() => { reset(); leave() }}>Sair sem salvar</Button>
          <Button loading={profile.saving} onClick={async () => { if (await profile.save()) leave(); else setLeaving(null) }}>Salvar</Button>
        </>}
      >
        <p className="text-sm text-ink2 max-lg:text-base">As mudanças do seu perfil somem se você sair agora.</p>
      </Modal>
    </Page>
  )
}

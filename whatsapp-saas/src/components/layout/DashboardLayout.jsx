import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { DashboardSidebar } from './DashboardSidebar.jsx'
import { DashboardHeader } from './DashboardHeader.jsx'
import { ReminderAlertsProvider } from '../../contexts/ReminderAlertsContext.jsx'
import { SdrDraftAlertsProvider } from '../../contexts/SdrDraftAlertsContext.jsx'
import { MetaPixelLoader } from '../integrations/MetaPixelLoader.jsx'
import { useEffect, useMemo } from 'react'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'
import { syncWebPushIfGranted } from '../../lib/webPushClient.js'
import { GamificacaoAvisos } from '../metas/GamificacaoAvisos.jsx'
import { PushEnablePrompt } from '../pwa/PushEnablePrompt.jsx'
import { Button } from '../common/Button.jsx'
import { Eye } from 'lucide-react'

const titles = {
  '/dashboard': 'Visão geral',
  '/dashboard/connect': 'Conectar WhatsApp',
  '/dashboard/groups': 'Grupos',
  '/dashboard/chat': 'Conversas',
  '/dashboard/disparos': 'Disparos',
  '/dashboard/crm': 'CRM',
  '/dashboard/metas': 'Metas',
  '/dashboard/sales': 'Vendas',
  '/dashboard/analysis': 'Análise IA',
  '/dashboard/messages': 'Mensagens',
  '/dashboard/automations': 'Automações',
  '/dashboard/members': 'Lista de Leads',
  '/dashboard/integrations': 'Integrações',
  '/dashboard/settings': 'Configurações',
  '/dashboard/admin': 'Administração',
}

export function DashboardLayout() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const { width, isMobile } = useSidebar()
  const { user, isImpersonating, impersonation, exitImpersonation, isReadOnly } = useAuth()
  const demoMode = !resolveUseRealApi()

  useEffect(() => {
    if (!user?.id || demoMode || isImpersonating) return
    void syncWebPushIfGranted()
  }, [user?.id, demoMode, isImpersonating])

  const title = useMemo(() => {
    if (pathname.startsWith('/dashboard/groups/') && pathname !== '/dashboard/groups') return 'Detalhes do grupo'
    if (pathname.startsWith('/dashboard/automations/library')) return 'Automações · Biblioteca'
    if (pathname.startsWith('/dashboard/automations/cadences')) return 'Automações · Cadências'
    if (pathname.startsWith('/dashboard/automations')) return 'Automações'
    return titles[pathname] || 'Painel'
  }, [pathname])

  const isChatRoute = pathname.startsWith('/dashboard/chat')
  const chatThreadOpen = isChatRoute && new URLSearchParams(search).has('c')
  // No mobile, esconde o header da página quando a thread está aberta (header do Chat assume).
  const hideHeaderForMobileThread = isMobile && isChatRoute && chatThreadOpen

  return (
    // Remonta lembretes + páginas ao trocar de conta (impersonação) — zero residual.
    <ReminderAlertsProvider key={user?.id || 'anon'}>
      <SdrDraftAlertsProvider>
      <MetaPixelLoader />
      <div className="min-h-dvh min-h-screen overflow-x-hidden bg-brand-950">
        <DashboardSidebar />
        <div className="min-w-0 transition-[margin] duration-300" style={{ marginLeft: width }}>
        {demoMode && !hideHeaderForMobileThread && (
          <div className="sticky top-0 z-40 border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 backdrop-blur-md lg:px-6 lg:py-2.5">
            <p className="text-xs leading-snug text-amber-100 sm:text-sm">
              Modo demonstração — dados simulados. Em produção o painel usa a API real automaticamente.
            </p>
          </div>
        )}
        {isImpersonating && (
          <div className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-3 border-b border-accent-500/30 bg-accent-500/10 px-3 py-2.5 backdrop-blur-md lg:px-6">
            <p className="inline-flex items-center gap-2 text-sm text-accent-200">
              <Eye className="h-4 w-4 shrink-0" />
              Visualizando conta de <strong className="font-semibold text-accent-100">{impersonation?.name}</strong>
              <span className="rounded-full border border-accent-500/40 px-2 py-0.5 text-xs">
                {isReadOnly ? 'Somente leitura' : 'Controle total'}
              </span>
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                exitImpersonation()
                navigate('/dashboard/admin')
              }}
            >
              Voltar ao admin
            </Button>
          </div>
        )}
        <DashboardHeader title={title} hideOnMobileChatThread={hideHeaderForMobileThread} />
        <main
          className={`w-full max-w-full min-w-0 p-3 sm:p-4 lg:p-6 ${
            isChatRoute ? 'max-lg:p-0' : 'max-lg:pb-[max(1rem,env(safe-area-inset-bottom))]'
          }`}
        >
          <Outlet key={user?.id || 'anon'} />
        </main>
        </div>
        <PushEnablePrompt />
        <GamificacaoAvisos />
      </div>
      </SdrDraftAlertsProvider>
    </ReminderAlertsProvider>
  )
}

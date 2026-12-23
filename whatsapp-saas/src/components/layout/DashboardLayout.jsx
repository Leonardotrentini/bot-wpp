import { Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { DashboardSidebar } from './DashboardSidebar.jsx'
import { BottomBar } from './BottomBar.jsx'
import { CommandMenu } from './CommandMenu.jsx'
import { StatusStrips } from './StatusStrips.jsx'
import { ReminderAlertsProvider } from '../../contexts/ReminderAlertsContext.jsx'
import { SdrDraftAlertsProvider } from '../../contexts/SdrDraftAlertsContext.jsx'
import { AttentionProvider } from '../../contexts/AttentionContext.jsx'
import { GamificacaoAvisos } from '../metas/GamificacaoAvisos.jsx'
import { MetaPixelLoader } from '../integrations/MetaPixelLoader.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { resolveUseRealApi } from '../../lib/runtimeEnv.js'
import { syncWebPushIfGranted } from '../../lib/webPushClient.js'
import { PushEnablePrompt } from '../pwa/PushEnablePrompt.jsx'
import { ErrorBoundary } from '../common/ErrorBoundary.jsx'
import { Spinner } from '../common/Spinner.jsx'
import { markNavigated } from '../../hooks/useOverlay.js'
import { useVisualViewportHeight } from '../../hooks/useVisualViewport.js'

export function DashboardLayout() {
  const { user, isImpersonating } = useAuth()
  useEffect(() => {
    if (!user?.id || !resolveUseRealApi() || isImpersonating) return
    void syncWebPushIfGranted()
  }, [user?.id, isImpersonating])

  return (
    // Remonta avisos e telas ao trocar de conta: nada de uma aparece na outra.
    <ReminderAlertsProvider key={user?.id || 'anon'}>
      <SdrDraftAlertsProvider>
        <AttentionProvider>
          <Shell userKey={user?.id || 'anon'} />
        </AttentionProvider>
      </SdrDraftAlertsProvider>
    </ReminderAlertsProvider>
  )
}

function Shell({ userKey }) {
  const { pathname, search } = useLocation()
  const { width, isMobile, barHidden } = useSidebar()
  const { keyboardOpen } = useVisualViewportHeight(isMobile)
  const [searchOpen, setSearchOpen] = useState(false)
  const stripsRef = useRef(null)
  const params = new URLSearchParams(search)
  const threadOpen = pathname.startsWith('/dashboard/chat') && params.has('c')
  const showBar = isMobile && !threadOpen && !barHidden && !keyboardOpen

  useEffect(() => {
    markNavigated()
    if (!pathname.startsWith('/dashboard/chat')) window.scrollTo(0, 0)
  }, [pathname])

  // Medidas que as telas usam para grudar coisas no topo e no rodapé.
  useLayoutEffect(() => {
    const root = document.documentElement
    const apply = () => {
      const strips = stripsRef.current?.offsetHeight || 0
      root.style.setProperty('--top-h', `${strips}px`)
      root.style.setProperty('--safe-top', strips ? '0px' : 'env(safe-area-inset-top, 0px)')
      root.style.setProperty('--bar-h', showBar ? 'calc(61px + env(safe-area-inset-bottom, 0px))' : '0px')
    }
    apply()
    const ro = new ResizeObserver(apply)
    if (stripsRef.current) ro.observe(stripsRef.current)
    return () => {
      ro.disconnect()
      for (const v of ['--top-h', '--safe-top', '--bar-h']) root.style.removeProperty(v)
    }
  }, [showBar])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      }
    }
    const onOpen = () => setSearchOpen(true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('vesto:search', onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('vesto:search', onOpen)
    }
  }, [])

  return (
    <div className="min-h-dvh bg-bg">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:fixed focus:h-auto focus:w-auto focus:left-4 focus:top-4 focus:z-[300] focus:rounded-lg focus:bg-s3 focus:px-4 focus:py-2">
        Ir para o conteúdo
      </a>
      <MetaPixelLoader />
      <GamificacaoAvisos />
      {isMobile ? null : <DashboardSidebar onSearch={() => setSearchOpen(true)} />}
      <div className="flex min-h-dvh min-w-0 flex-col transition-[margin] duration-200" style={{ marginLeft: width }}>
        <div ref={stripsRef} className="sticky top-0 z-[46] max-lg:[&:not(:empty)]:bg-bg max-lg:[&:not(:empty)]:pt-[env(safe-area-inset-top)]">
          <StatusStrips onlyImpersonation={isMobile && threadOpen} />
        </div>
        <main id="conteudo" tabIndex={-1} className="flex w-full min-w-0 max-w-full flex-1 flex-col outline-none" style={{ paddingBottom: 'var(--bar-h, 0px)' }}>
          <ErrorBoundary resetKey={`${userKey}${pathname}`}>
            <Suspense fallback={<div className="grid flex-1 place-items-center"><Spinner /></div>}>
              <Outlet key={userKey} />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      {showBar ? <BottomBar /> : null}
      <CommandMenu open={searchOpen} onClose={() => setSearchOpen(false)} />
      <PushEnablePrompt />
    </div>
  )
}

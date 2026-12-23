import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'

const KEY = 'vg_sidebar_collapsed'
const MOBILE_MQ = '(max-width: 1023px)'
const SidebarContext = createContext(null)

export function SidebarProvider({ children }) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(KEY) === '1')
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia(MOBILE_MQ).matches
      : false,
  )
  const [barHolds, setBarHolds] = useState(0)

  useEffect(() => {
    localStorage.setItem(KEY, collapsed ? '1' : '0')
  }, [collapsed])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined
    const mql = window.matchMedia(MOBILE_MQ)
    const onChange = () => {
      const next = mql.matches
      setIsMobile(next)
    }
    onChange()
    if (mql.addEventListener) mql.addEventListener('change', onChange)
    else mql.addListener(onChange)
    return () => {
      if (mql.removeEventListener) mql.removeEventListener('change', onChange)
      else mql.removeListener(onChange)
    }
  }, [])

  /** Telas cheias no celular (conversa aberta, editores) escondem a barra de baixo. */
  const holdBar = useCallback(() => {
    setBarHolds((n) => n + 1)
    return () => setBarHolds((n) => n - 1)
  }, [])

  /** Largura reservada no layout: no celular não há menu lateral, e sim a barra de baixo. */
  const width = isMobile ? 0 : collapsed ? 64 : 216

  const value = useMemo(
    () => ({
      collapsed,
      setCollapsed,
      width,
      isMobile,
      barHidden: barHolds > 0,
      holdBar,
    }),
    [collapsed, width, isMobile, barHolds, holdBar],
  )

  return <SidebarContext.Provider value={value}>{children}</SidebarContext.Provider>
}

/** Esconde a barra de baixo enquanto `active` for verdadeiro. */
export function useHideBottomBar(active = true) {
  const { holdBar } = useSidebar()
  useEffect(() => (active ? holdBar() : undefined), [active, holdBar])
}

export function useSidebar() {
  const ctx = useContext(SidebarContext)
  if (!ctx) throw new Error('useSidebar outside SidebarProvider')
  return ctx
}

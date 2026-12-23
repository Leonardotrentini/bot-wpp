import { useContext, useEffect, useRef, useState } from 'react'
import { UNSAFE_NavigationContext as NavigationContext } from 'react-router-dom'

const toUrl = (to) => new URL(typeof to === 'string' ? to : `${to.pathname || ''}${to.search || ''}${to.hash || ''}`, window.location.href)

/**
 * Segura a saída da tela enquanto houver mudança não salva: links, menu, Voltar e fechar a aba.
 * stays(url) diz se o destino ainda é a mesma tela. Devolve { asking, leave, stay }.
 */
export function useLeaveGuard(dirty, stays) {
  const { navigator } = useContext(NavigationContext)
  const [pending, setPending] = useState(null)
  const staysRef = useRef(stays)
  const off = useRef(null)
  useEffect(() => {
    staysRef.current = stays
  })

  useEffect(() => {
    if (!dirty) return undefined
    const real = { push: navigator.push, replace: navigator.replace }
    const wrap = (kind) => (to, state, opts) => {
      if (staysRef.current(toUrl(to))) real[kind](to, state, opts)
      else setPending({ go: () => real[kind](to, state, opts) })
    }
    // Trocar o método é o único gancho com BrowserRouter, que não tem bloqueio de navegação.
    Object.assign(navigator, { push: wrap('push'), replace: wrap('replace') })

    // O popstate chega primeiro ao roteador; só a Navigation API segura o Voltar a tempo.
    const nav = window.navigation
    const onNavigate = (e) => {
      if (e.navigationType !== 'traverse' || !e.cancelable || !e.destination.sameDocument || staysRef.current(new URL(e.destination.url))) return
      e.preventDefault()
      const { key } = e.destination
      setPending({ go: () => nav.traverseTo(key) })
    }
    const onUnload = (e) => e.preventDefault()
    nav?.addEventListener('navigate', onNavigate)
    window.addEventListener('beforeunload', onUnload)
    const release = () => {
      Object.assign(navigator, real)
      nav?.removeEventListener('navigate', onNavigate)
      window.removeEventListener('beforeunload', onUnload)
      off.current = null
    }
    off.current = release
    return release
  }, [dirty, navigator])

  return {
    asking: Boolean(pending),
    stay: () => setPending(null),
    leave: () => {
      const { go } = pending
      setPending(null)
      off.current?.()
      go()
    },
  }
}

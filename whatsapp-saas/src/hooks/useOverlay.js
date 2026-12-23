import { useEffect, useRef } from 'react'

/**
 * Comportamento comum de janelas, folhas e menus:
 * Esc fecha só a de cima, foco preso dentro, foco volta para quem abriu,
 * fundo parado e, no celular, o Voltar fecha a janela antes de sair da tela.
 */
const stack = []
let seq = 0
let currentIsStale = false
let skipping = false

const isPhone = () => window.matchMedia?.('(max-width: 1023px)').matches
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"]),[contenteditable="true"]'

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    // O Voltar que nós mesmos pedimos já saiu da sobra: não conta de novo.
    const leftStale = currentIsStale && !skipping
    skipping = false
    currentIsStale = false
    const top = stack.findLast((o) => o.pushed)
    if (top && event.state?.vOverlay !== top.id) {
      top.pushed = false
      top.close()
      return
    }
    // Entrada deixada por uma janela já fechada: pula sozinha.
    if (leftStale || event.state?.vStale) {
      skipping = true
      window.history.back()
    }
  })
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    const top = stack.at(-1)
    if (!top?.dismissible) return
    event.stopPropagation()
    top.close()
  })
}

/** Chamado quando a rota muda: a entrada atual deixa de ser sobra de janela. */
export function markNavigated() {
  currentIsStale = !!window.history.state?.vStale
}

export function useOverlay(open, onClose, { dismissible = true, trap = true, lock = true, back = true, initialFocus = true } = {}) {
  const ref = useRef(null)
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    if (!open) return undefined
    const opener = document.activeElement
    const entry = { id: ++seq, dismissible, back, close: () => closeRef.current?.(), pushed: false }
    stack.push(entry)

    if (back && dismissible && isPhone()) {
      const state = { ...window.history.state, vOverlay: entry.id }
      delete state.vStale
      if (currentIsStale) window.history.replaceState(state, '')
      else window.history.pushState(state, '')
      currentIsStale = false
      entry.pushed = true
    }

    const prevOverflow = document.body.style.overflow
    if (lock) document.body.style.overflow = 'hidden'

    const node = ref.current
    if (initialFocus && node && !node.contains(document.activeElement)) {
      const target = node.querySelector('[data-autofocus]') || (isPhone() ? node : node.querySelector(FOCUSABLE)) || node
      target.focus?.({ preventScroll: true })
    }

    const onTab = (event) => {
      if (!trap || event.key !== 'Tab' || stack.at(-1) !== entry || !ref.current) return
      const items = [...ref.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null)
      if (!items.length) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items.at(-1)
      const inside = ref.current.contains(document.activeElement)
      if (event.shiftKey && (!inside || document.activeElement === first || document.activeElement === ref.current)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onTab)

    return () => {
      document.removeEventListener('keydown', onTab)
      stack.splice(stack.indexOf(entry), 1)
      if (lock) document.body.style.overflow = prevOverflow
      if (entry.pushed && window.history.state?.vOverlay === entry.id) {
        const state = { ...window.history.state, vStale: true }
        delete state.vOverlay
        const below = stack.at(-1)
        if (below?.dismissible && below.back && !below.pushed) {
          // A de baixo gastou a entrada dela no Voltar e segue aberta: herda esta.
          delete state.vStale
          state.vOverlay = below.id
          below.pushed = true
        } else {
          currentIsStale = true
        }
        window.history.replaceState(state, '')
      }
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body)) {
        opener.focus?.({ preventScroll: true })
      }
    }
  }, [open, dismissible, trap, lock, back, initialFocus])

  return ref
}

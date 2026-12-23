import { useEffect, useRef } from 'react'

const PHONE = '(max-width: 1023px)'
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
/** Quem usa o próprio arrasto (barra do áudio, vídeo) fica fora do gesto. */
const OWN_DRAG = 'input[type="range"], audio, video, [data-no-sheet-drag]'

/** Algo entre o dedo e a folha ainda tem o que rolar para cima? */
function scrolledInside(target, sheet) {
  for (let el = target; el && el !== sheet; el = el.parentElement) if (el.scrollTop > 0) return true
  return sheet.scrollTop > 0
}

/**
 * Folha do celular: puxar para baixo fecha.
 * A folha acompanha o dedo; soltou longe ou rápido, fecha; soltou perto, volta para o lugar.
 * Com a lista rolada, o gesto rola a lista; pela alça, sempre arrasta a folha.
 */
export function useSheetDrag(ref, open, onClose, enabled = true) {
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  })
  useEffect(() => {
    const sheet = ref.current
    if (!open || !enabled || !sheet) return undefined
    const scrim = sheet.previousElementSibling
    let g = null
    let timer = 0
    const place = (y, ms) => {
      const height = sheet.offsetHeight || 1
      sheet.style.transition = ms ? `transform ${ms}ms ${EASE}` : 'none'
      sheet.style.transform = y > 0 ? `translate3d(0, ${y}px, 0)` : ''
      if (!scrim) return
      scrim.style.transition = ms ? `opacity ${ms}ms linear` : 'none'
      scrim.style.opacity = y > 0 ? String(Math.max(0, 1 - y / height)) : ''
    }
    const start = (e) => {
      if (g?.active) place(0, 200)
      g = null
      if (e.touches.length !== 1 || !window.matchMedia(PHONE).matches || e.target.closest?.(OWN_DRAG)) return
      const handle = Boolean(e.target.closest?.('[data-sheet-handle]'))
      if (!handle && scrolledInside(e.target, sheet)) return
      const t = e.touches[0]
      g = { x: t.clientX, y: t.clientY, active: false, at: e.timeStamp, last: t.clientY, speed: 0, dy: 0 }
    }
    const move = (e) => {
      if (!g) return
      const t = e.touches[0]
      const dy = t.clientY - g.y
      if (!g.active) {
        const dx = Math.abs(t.clientX - g.x)
        if (Math.max(dx, Math.abs(dy)) < 4) return
        // Para cima rola o conteúdo; de lado é outra coisa.
        if (dy <= 0 || dx > dy || !e.cancelable) {
          g = null
          return
        }
        clearTimeout(timer)
        g.active = true
        sheet.style.animation = 'none'
      }
      if (e.cancelable) e.preventDefault()
      const ms = e.timeStamp - g.at
      if (ms > 0) g.speed = g.speed * 0.4 + ((t.clientY - g.last) / ms) * 0.6
      g.at = e.timeStamp
      g.last = t.clientY
      g.dy = Math.max(0, dy)
      place(g.dy)
    }
    const end = (e) => {
      const done = g
      g = null
      if (!done?.active) return
      // Parou o dedo antes de soltar: não conta como puxão rápido.
      const speed = e.timeStamp - done.at > 90 ? 0 : done.speed
      const height = sheet.offsetHeight
      const far = done.dy > Math.min(150, height * 0.35)
      if (e.type === 'touchcancel' || speed < -0.2 || !(far || (speed > 0.4 && done.dy > 24))) {
        place(0, 220)
        return
      }
      if (sheet.contains(document.activeElement)) document.activeElement.blur()
      place(height + 40, 200)
      timer = setTimeout(() => {
        close.current?.()
        // Quem pergunta "sair sem salvar?" continua aberto: a folha volta.
        timer = setTimeout(() => sheet.isConnected && place(0, 220), 90)
      }, 190)
    }
    sheet.addEventListener('touchstart', start, { passive: true })
    sheet.addEventListener('touchmove', move, { passive: false })
    sheet.addEventListener('touchend', end)
    sheet.addEventListener('touchcancel', end)
    return () => {
      clearTimeout(timer)
      sheet.removeEventListener('touchstart', start)
      sheet.removeEventListener('touchmove', move)
      sheet.removeEventListener('touchend', end)
      sheet.removeEventListener('touchcancel', end)
    }
  }, [ref, open, enabled])
}

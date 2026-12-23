import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Campo que se salva sozinho. Mostra o valor do servidor até a pessoa mexer;
 * grava ao parar de digitar (delay) ou ao sair do campo, e nunca perde o que
 * estava escrito ao trocar de conversa: use com `key` por contato.
 */
export function useAutosave(serverValue, save, { delay = 0 } = {}) {
  const [text, setText] = useState(null)
  const [status, setStatus] = useState('idle') // idle | saving | saved | error
  const live = useRef({})
  const timer = useRef(null)
  useEffect(() => {
    live.current.save = save
    live.current.server = serverValue
  })

  const flush = useCallback(async () => {
    clearTimeout(timer.current)
    const value = live.current.dirty
    if (value == null) return
    if (value === live.current.server) {
      live.current.dirty = null
      return
    }
    live.current.dirty = null
    setStatus('saving')
    try {
      await live.current.save(value)
      if (live.current.dirty != null) return
      setText((t) => (t === value ? null : t))
      setStatus('saved')
    } catch {
      if (live.current.dirty == null) live.current.dirty = value
      setStatus('error')
    }
  }, [])

  const change = (value) => {
    setText(value)
    setStatus('idle')
    live.current.dirty = value
    clearTimeout(timer.current)
    if (delay) timer.current = setTimeout(flush, delay)
  }
  const reset = () => {
    clearTimeout(timer.current)
    live.current.dirty = null
    setText(null)
    setStatus('idle')
  }

  // Trocou de conversa ou fechou a ficha no meio: grava o que faltava.
  useEffect(() => () => void flush(), [flush])

  return { value: text ?? serverValue, change, flush, reset, status }
}

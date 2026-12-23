import { useEffect, useState } from 'react'

/** Busca que só consulta o servidor quando a pessoa para de digitar. */
export function useSearch(onChange) {
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const next = text.trim()
    if (next === q) return undefined
    const t = setTimeout(() => {
      setQ(next)
      onChange?.()
    }, 350)
    return () => clearTimeout(t)
  }, [text, q, onChange])
  return { text, setText, q }
}

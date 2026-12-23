import { useCallback, useEffect, useRef, useState } from 'react'

/** Uma leitura do servidor: dados, erro só dela e recarregar. Falha nunca vira lista vazia. */
export function useResource(load) {
  const [state, setState] = useState({ data: null, error: false, loading: true })
  const loadRef = useRef(load)
  const run = useRef(0)
  useEffect(() => {
    loadRef.current = load
  })
  const reload = useCallback(async () => {
    const id = ++run.current
    setState((s) => ({ ...s, loading: true }))
    try {
      const data = await loadRef.current()
      if (id === run.current) setState({ data, error: false, loading: false })
    } catch {
      if (id === run.current) setState((s) => ({ ...s, error: true, loading: false }))
    }
  }, [])
  const setData = useCallback((next) => {
    run.current += 1
    setState((s) => ({ data: typeof next === 'function' ? next(s.data) : next, error: false, loading: false }))
  }, [])
  useEffect(() => {
    reload()
    return () => {
      run.current += 1
    }
  }, [reload])
  return { ...state, reload, setData }
}

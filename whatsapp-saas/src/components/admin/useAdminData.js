import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage } from './adminFormat.js'

/**
 * Carrega dados do admin. `fetcher` deve ser estável (useCallback): quando muda, recarrega.
 * Só a resposta mais recente vale, e o dado anterior fica na tela enquanto o novo chega.
 */
export function useAdminData(fetcher) {
  const [state, setState] = useState({ data: null, error: null, loading: true })
  const seq = useRef(0)

  const run = useCallback(
    async (opts) => {
      const id = ++seq.current
      setState((s) => ({ ...s, loading: true, error: null }))
      try {
        const { data } = await fetcher(opts)
        if (id === seq.current) setState({ data, error: null, loading: false })
      } catch (e) {
        if (id === seq.current) setState((s) => ({ ...s, error: errorMessage(e, 'Não foi possível carregar.'), loading: false }))
      }
    },
    [fetcher],
  )

  useEffect(() => {
    run()
    return () => {
      seq.current += 1
    }
  }, [run])

  return { ...state, reload: run }
}

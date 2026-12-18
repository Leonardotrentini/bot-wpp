/**
 * Última lista de quadros conhecida por conta + novas tentativas.
 * Falha de rede/timeout não quer dizer "conta sem quadros": a barra só some se o servidor responder que está
 * desligada (bug de 18/12/2026: o servidor lento estourava os 15s e os quadros sumiam do CRM).
 */
const cacheKey = (userId) => `vesto.crm.quadros.cache.${userId || 'anon'}`

export const QUADROS_RETRY_MS = [5000, 15000, 30000, 60000, 60000]

export function normalizeQuadros(data) {
  return {
    habilitado: Boolean(data?.habilitado),
    quadros: Array.isArray(data?.quadros) ? data.quadros : [],
    podeGerenciar: Boolean(data?.podeGerenciar),
    vendedores: Array.isArray(data?.vendedores) ? data.vendedores : [],
  }
}

export function readQuadrosCache(userId, storage = globalThis.localStorage) {
  try {
    return normalizeQuadros(JSON.parse(storage.getItem(cacheKey(userId)) || 'null'))
  } catch {
    return normalizeQuadros(null)
  }
}

export function writeQuadrosCache(userId, data, storage = globalThis.localStorage) {
  try {
    storage.setItem(cacheKey(userId), JSON.stringify({ ...normalizeQuadros(data), vendedores: [] }))
  } catch {
    /* localStorage indisponível: só não lembra */
  }
}

/**
 * Busca os quadros; em falha chama de novo com espera. onData só recebe resposta de verdade do servidor.
 * Devolve { promise (1ª tentativa: dados ou null), cancel }.
 */
export function loadQuadrosWithRetry(fetcher, onData, { delays = QUADROS_RETRY_MS, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let cancelled = false
  let timer = null
  const attempt = async (n) => {
    try {
      const { data } = await fetcher()
      if (cancelled) return null
      onData(data)
      return data
    } catch {
      if (!cancelled && n < delays.length) timer = setTimer(() => void attempt(n + 1), delays[n])
      return null
    }
  }
  return {
    promise: attempt(0),
    cancel() {
      cancelled = true
      if (timer) clearTimer(timer)
    },
  }
}

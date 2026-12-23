/** Tema (escuro, claro, automático) e "Reduzir movimento". Guardados neste navegador. */
const THEME_KEY = 'vesto_theme'
const MOTION_KEY = 'vesto_motion'
const listeners = new Set()

const read = (key, fallback) => {
  try {
    return localStorage.getItem(key) || fallback
  } catch {
    return fallback
  }
}
const systemLight = () => window.matchMedia?.('(prefers-color-scheme: light)')

export const getTheme = () => read(THEME_KEY, 'dark')
export const getReduceMotion = () => read(MOTION_KEY, '') === 'reduce'
export const isLight = () => getTheme() === 'light' || (getTheme() === 'auto' && !!systemLight()?.matches)

export function applyTheme() {
  const light = isLight()
  const root = document.documentElement
  root.dataset.theme = light ? 'light' : 'dark'
  if (getReduceMotion()) root.dataset.motion = 'reduce'
  else delete root.dataset.motion
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#F4F6F4' : '#0B0D0C')
  listeners.forEach((fn) => fn())
}

function save(key, value) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* navegador sem armazenamento: vale só nesta visita */
  }
  applyTheme()
}
export const setTheme = (value) => save(THEME_KEY, value)
export const setReduceMotion = (on) => save(MOTION_KEY, on ? 'reduce' : 'full')

export function subscribeTheme(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function initTheme() {
  applyTheme()
  systemLight()?.addEventListener?.('change', () => getTheme() === 'auto' && applyTheme())
  window.addEventListener('storage', (e) => (e.key === THEME_KEY || e.key === MOTION_KEY) && applyTheme())
}

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'esta pessoa'

export const errorText = (err, fallback) => {
  const msg = err?.response?.data?.message
  return typeof msg === 'string' && msg ? msg : fallback
}

/** Copia e diz se conseguiu. Fora de https o navegador não oferece a área de transferência. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const el = document.createElement('textarea')
    el.value = text
    el.style.cssText = 'position:fixed;opacity:0'
    // Dentro da janela aberta, senão o foco preso devolve o cursor antes da cópia.
    const host = document.querySelector('[role="dialog"][aria-modal="true"]') || document.body
    host.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  }
}

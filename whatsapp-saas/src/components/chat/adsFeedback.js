/**
 * Retorno do aviso à Meta em linguagem de quem vende (CHAT-72).
 * O mesmo aviso chega pela resposta e em tempo real: mostra uma vez só.
 */
const recent = new Map()
function repeated(key) {
  const now = Date.now()
  for (const [k, at] of recent) if (now - at > 5000) recent.delete(k)
  if (recent.has(key)) return true
  recent.set(key, now)
  return false
}

const QUIET = ['already_sent', 'tag_already_present', 'test_phone_blocked', 'disabled', 'not_configured', 'no_ctwa_clid', 'no_attribution']
const REASON = {
  expirado: 'O contato chegou há mais de 7 dias, e a Meta não aceita mais este aviso.',
}
const EVENT = { LeadQualified: 'Contato qualificado', QualifiedLead: 'Contato qualificado', Lead: 'Contato novo', Purchase: 'Venda', Quote: 'Orçamento', Contact: 'Contato' }
export const eventName = (name) => EVENT[name] || String(name || 'Aviso').replace(/_/g, ' ')

/** O que dizer sobre os anúncios: null quando não há nada, `detail` quando não deu certo. */
export function adsText(tracking, { scope = '' } = {}) {
  if (!tracking) return null
  if (repeated([scope, tracking.eventName || '', tracking.sent ? 1 : 0, tracking.reason || ''].join('|'))) return null
  if (tracking.sent) return { ok: true }
  if (tracking.skipped && (QUIET.includes(tracking.reason) || (!tracking.message && !REASON[tracking.reason]))) return null
  return { ok: false, detail: REASON[tracking.reason] || tracking.message || tracking.error || 'A Meta não respondeu.' }
}

/** Aviso próprio, para quem não tem outro aviso na tela (tags). `onDetails(texto)` abre a explicação. */
export function adsFeedback(toast, tracking, { scope = '', what = 'A tag', onDetails } = {}) {
  const ads = adsText(tracking, { scope })
  if (!ads) return
  if (ads.ok) toast.success(`${what} também foi contada nos seus anúncios.`)
  else toast.info(`${what} foi salva aqui, mas não foi contada nos anúncios.`, onDetails ? { action: { label: 'Ver detalhes', onClick: () => onDetails(ads.detail) } } : undefined)
}

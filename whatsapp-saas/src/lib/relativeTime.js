const DAY = 86_400_000
const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
export const hhmm = (d) => new Date(d).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** "agora", "5 min", "2 h", "3 d" */
export function shortSince(value) {
  const min = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60_000))
  if (!Number.isFinite(min)) return ''
  if (min < 1) return 'agora'
  if (min < 60) return `${min} min`
  if (min < 1440) return `${Math.floor(min / 60)} h`
  return `${Math.floor(min / 1440)} d`
}
export const sinceMinutes = (min) => shortSince(Date.now() - Number(min || 0) * 60_000)
/** "há 5 min" / "agora" */
export const ago = (value) => {
  const s = shortSince(value)
  return !s || s === 'agora' ? s : `há ${s}`
}
/** 14:32 hoje, "ontem", "seg", "12 mar" */
export function listTime(value) {
  if (!value) return ''
  const d = new Date(value)
  const days = Math.round((startOf(new Date()) - startOf(d)) / DAY)
  if (days <= 0) return hhmm(d)
  if (days === 1) return 'ontem'
  if (days < 7) return d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')
  return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: '2-digit' }) }).replace(/ de /g, ' ').replace('.', '')
}
/** "hoje, 9:00", "amanhã, 8:30", "12 mar, 14:00" */
export function dayTime(value) {
  if (!value) return ''
  const d = new Date(value)
  const days = Math.round((startOf(d) - startOf(new Date())) / DAY)
  const day = { 0: 'hoje', 1: 'amanhã', [-1]: 'ontem' }[days] || d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }).replace(/ de /g, ' ').replace('.', '')
  return `${day}, ${hhmm(d)}`
}
export const fullDate = (value) => (value ? new Date(value).toLocaleString('pt-BR', { dateStyle: 'long', timeStyle: 'short' }) : '')
export const money = (n, digits = 2) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: digits, maximumFractionDigits: digits })
/** Sem centavos quando são zero, para números grandes. */
export const moneyShort = (n) => money(n, Number(n || 0) % 1 === 0 ? 0 : 2)

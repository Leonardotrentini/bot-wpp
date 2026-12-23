/** Períodos em dias inteiros, no calendário de São Paulo: "7 dias" = hoje e os 6 anteriores. */
const TZ = 'America/Sao_Paulo'
export const todayYmd = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ })
export function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000) + 1
export const dayStartIso = (ymd) => new Date(`${ymd}T00:00:00.000-03:00`).toISOString()
export const dayEndIso = (ymd) => new Date(`${ymd}T23:59:59.999-03:00`).toISOString()
export const shortDay = (ymd, year = false) =>
  ymd
    ? new Date(`${ymd}T12:00:00`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short', ...(year && { year: 'numeric' }) }).replace(/ de /g, ' ').replace('.', '')
    : ''

const BACK = { hoje: 1, '2d': 2, '7d': 7, '30d': 30, '90d': 90 }

/** { start, end, days } ou null quando é "todo o período" ou falta escolher a data. */
export function rangeOf({ period, start, end }) {
  if (period === 'custom') {
    if (!start) return null
    const e = end || start
    return { start, end: e, days: daysBetween(start, e) }
  }
  const days = BACK[period]
  if (!days) return null
  const today = todayYmd()
  return { start: addDays(today, 1 - days), end: today, days }
}
/** Mesma quantidade de dias, imediatamente antes. "Hoje" não compara: o dia não acabou. */
export function previousRange(range, period) {
  if (!range || period === 'hoje' || (range.days === 1 && range.end === todayYmd())) return null
  return { start: addDays(range.start, -range.days), end: addDays(range.start, -1), days: range.days }
}
export const includesToday = (range) => Boolean(range && range.end >= todayYmd())
/** "em 7 dias", "hoje", "de 1 a 5 dez" */
export function periodText({ period, start, end }) {
  if (period === 'hoje') return 'hoje'
  if (BACK[period]) return `em ${BACK[period]} dias`
  if (period === 'all') return 'em todo o período'
  if (!start) return ''
  return !end || end === start ? `em ${shortDay(start)}` : `de ${shortDay(start)} a ${shortDay(end)}`
}

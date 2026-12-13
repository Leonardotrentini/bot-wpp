/** Horários no fuso da empresa (padrão America/Sao_Paulo), janelas e textos "quando". */

const DIAS = ["dom", "seg", "ter", "qua", "qui", "sex", "sab"]

function parts(date, tz = "America/Sao_Paulo") {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  })
  const o = {}
  for (const p of f.formatToParts(date)) o[p.type] = p.value
  const wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday]
  const hour = Number(o.hour) % 24
  return { y: Number(o.year), mo: Number(o.month), d: Number(o.day), hour, minute: Number(o.minute), wd, dia: DIAS[wd] }
}

/** Offset (min) do fuso naquele instante. */
function tzOffsetMin(date, tz) {
  const p = parts(date, tz)
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.hour, p.minute)
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000)
}

/** Date para "dia local + hh:mm" no fuso. */
function localToDate(y, mo, d, hour, minute, tz) {
  const guess = new Date(Date.UTC(y, mo - 1, d, hour, minute))
  const off = tzOffsetMin(guess, tz)
  return new Date(guess.getTime() - off * 60000)
}

function addDaysLocal(date, n, tz) {
  const p = parts(date, tz)
  return localToDate(p.y, p.mo, p.d + n, p.hour, p.minute, tz)
}

function inHourWindow(date, { inicio, fim }, tz = "America/Sao_Paulo") {
  const h = parts(date, tz).hour + parts(date, tz).minute / 60
  if (inicio < fim) return h >= inicio && h < fim
  return h >= inicio || h < fim // janela que cruza a meia-noite
}

/** Próxima abertura da janela (início) a partir de date. Se já está dentro, devolve date. */
function nextWindowOpen(date, janela, tz = "America/Sao_Paulo") {
  if (inHourWindow(date, janela, tz)) return date
  const p = parts(date, tz)
  let open = localToDate(p.y, p.mo, p.d, janela.inicio, 0, tz)
  if (open <= date) open = localToDate(p.y, p.mo, p.d + 1, janela.inicio, 0, tz)
  return open
}

/**
 * Ajusta um horário para dentro da janela. Se cair fora, vai para a abertura seguinte
 * espalhado aleatoriamente em [abertura, abertura + spreadMin].
 */
function clampToWindow(date, janela, { spreadMin = 0, tz = "America/Sao_Paulo", rand = Math.random } = {}) {
  if (inHourWindow(date, janela, tz)) return date
  const open = nextWindowOpen(date, janela, tz)
  const spread = Math.max(0, Number(spreadMin) || 0) * 60000
  return new Date(open.getTime() + Math.floor(rand() * spread))
}

function hhmmToMin(v) {
  const [h, m] = String(v || "00:00").split(":").map(Number)
  return h * 60 + (m || 0)
}

/** Equipe humana: aberto agora? e quando volta. */
function teamStatus(date, equipe) {
  const tz = equipe?.timezone || "America/Sao_Paulo"
  const hor = equipe?.horarios || {}
  const p = parts(date, tz)
  const nowMin = p.hour * 60 + p.minute
  const today = hor[p.dia]
  const open = Boolean(today?.ativo && nowMin >= hhmmToMin(today.inicio) && nowMin < hhmmToMin(today.fim))
  if (open) return { open: true, quando: `até as ${String(today.fim).replace(/:00$/, "h").replace(/^0(\d)/, "$1")}`, nextOpenAt: date }
  for (let i = 0; i < 8; i++) {
    const dayDate = addDaysLocal(date, i, tz)
    const dp = parts(dayDate, tz)
    const h = hor[dp.dia]
    if (!h?.ativo) continue
    const startMin = hhmmToMin(h.inicio)
    if (i === 0 && nowMin >= startMin) continue
    const at = localToDate(dp.y, dp.mo, dp.d, Math.floor(startMin / 60), startMin % 60, tz)
    const hora = String(h.inicio).replace(/:00$/, "h").replace(/^0(\d)/, "$1")
    const nomes = { seg: "segunda", ter: "terça", qua: "quarta", qui: "quinta", sex: "sexta", sab: "sábado", dom: "domingo" }
    const quando = i === 0 ? `hoje às ${hora}` : i === 1 ? `amanhã às ${hora}` : `${nomes[dp.dia]} às ${hora}`
    return { open: false, quando, nextOpenAt: at }
  }
  return { open: false, quando: "no próximo horário de atendimento", nextOpenAt: null }
}

function unitMs(apos, unidade) {
  const n = Number(apos) || 0
  if (unidade === "min") return n * 60000
  if (unidade === "h") return n * 3600000
  return n * 86400000
}

function fmtLocal(date, tz = "America/Sao_Paulo") {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: tz, weekday: "long", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date)
}

function dayKey(date, tz = "America/Sao_Paulo") {
  const p = parts(date, tz)
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`
}

/** Interpreta "2026-12-20", "2026-12-20 15:00" ou ISO como horário local do fuso. */
function parseLocalDateTime(v, tz = "America/Sao_Paulo", defaultHour = 10) {
  const s = String(v || "").trim()
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/)
  if (m) return localToDate(Number(m[1]), Number(m[2]), Number(m[3]), m[4] != null ? Number(m[4]) : defaultHour, m[5] != null ? Number(m[5]) : 0, tz)
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

module.exports = { parts, localToDate, addDaysLocal, inHourWindow, nextWindowOpen, clampToWindow, teamStatus, unitMs, fmtLocal, dayKey, parseLocalDateTime, hhmmToMin }

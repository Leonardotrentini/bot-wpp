/**
 * Parse de "terça 10h30" / "amanhã 14:00" → Date em America/Sao_Paulo.
 */

const WD = {
  dom: 0,
  domingo: 0,
  seg: 1,
  segunda: 1,
  ter: 2,
  terca: 2,
  terça: 2,
  qua: 3,
  quarta: 3,
  qui: 4,
  quinta: 4,
  sex: 5,
  sexta: 5,
  sab: 6,
  sáb: 6,
  sabado: 6,
  sábado: 6,
}

function spParts(date) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
  return Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]))
}

function spLocalToDate(y, m, d, hour, minute = 0) {
  return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hour) + 3, Number(minute), 0))
}

function parseSpRelativeWhen(text, now = new Date()) {
  const raw = String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
  if (!raw.trim()) return null

  const timeMatch = raw.match(/(\d{1,2})\s*[h:]\s*(\d{2})?/) || raw.match(/\b(\d{1,2})\s*hrs?\b/)
  if (!timeMatch) return null
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2] || 0)
  if (hour > 23 || minute > 59) return null

  const parts = spParts(now)
  let y = Number(parts.year)
  let m = Number(parts.month)
  let d = Number(parts.day)

  if (/\bamanha\b/.test(raw)) {
    const next = new Date(Date.UTC(y, m - 1, d + 1))
    y = next.getUTCFullYear()
    m = next.getUTCMonth() + 1
    d = next.getUTCDate()
  } else if (/\bhoje\b/.test(raw)) {
    /* keep today */
  } else {
    let targetWd = null
    for (const [k, v] of Object.entries(WD)) {
      const key = k.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      if (raw.includes(key)) {
        targetWd = v
        break
      }
    }
    if (targetWd != null) {
      const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
      const cur = map[parts.weekday] ?? new Date().getDay()
      let add = (targetWd - cur + 7) % 7
      if (add === 0) {
        const candidate = spLocalToDate(y, m, d, hour, minute)
        if (candidate <= now) add = 7
      }
      const next = new Date(Date.UTC(y, m - 1, d + add))
      y = next.getUTCFullYear()
      m = next.getUTCMonth() + 1
      d = next.getUTCDate()
    }
  }

  const start = spLocalToDate(y, m, d, hour, minute)
  if (Number.isNaN(start.getTime())) return null
  const end = new Date(start.getTime() + 30 * 60 * 1000)
  return { startAt: start, endAt: end }
}

module.exports = { parseSpRelativeWhen, spLocalToDate, spParts }

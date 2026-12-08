/** Máscara padrão: (11) 9****-1234 */
function maskPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "")
  if (!digits) return null
  let local = digits
  if (local.startsWith("55") && local.length >= 12) local = local.slice(2)
  if (local.length < 8) return `${digits.slice(0, 2)}****`
  const ddd = local.length >= 10 ? local.slice(0, 2) : local.slice(0, 2)
  const rest = local.length >= 10 ? local.slice(2) : local.slice(2)
  const first = rest[0] || "9"
  const last4 = rest.slice(-4)
  return `(${ddd}) ${first}****-${last4}`
}

function slugify(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function formatSp(date) {
  if (!date) return null
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d)
}

function truncateText(text, max = 1500) {
  const s = String(text || "")
  if (s.length <= max) return s
  return `${s.slice(0, max)}[...cortado]`
}

function clampOutput(payload, maxChars = 25000) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2)
  if (text.length <= maxChars) {
    return { text, truncated: false }
  }
  const cut = text.slice(0, maxChars - 80)
  const aviso = `\n\n[...saída cortada em ${maxChars} caracteres; refine filtros ou use cursor]`
  return { text: cut + aviso, truncated: true }
}

module.exports = {
  maskPhone,
  slugify,
  formatSp,
  truncateText,
  clampOutput,
}

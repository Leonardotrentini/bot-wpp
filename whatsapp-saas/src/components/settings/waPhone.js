/** Mesma regra do servidor: Brasil com DDD; o 55 entra sozinho se faltar. */
export function normalizeWhatsappDigits(input) {
  let digits = String(input || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length >= 10 && digits.length <= 11 && !digits.startsWith('55')) digits = `55${digits}`
  return digits
}

export function isValidWhatsappPhone(input) {
  const digits = normalizeWhatsappDigits(input)
  // Celular: 55 + DDD + 9 + 8 dígitos = 13; fixo antigo 12
  if (digits.length < 12 || digits.length > 13) return false
  if (!digits.startsWith('55')) return false
  const local = digits.slice(2)
  if (local.length === 11 && local[2] !== '9') return false
  return true
}

export function formatWhatsapp(input) {
  const digits = normalizeWhatsappDigits(input)
  if (digits.length < 12) return ''
  const ddd = digits.slice(2, 4)
  const rest = digits.slice(4)
  if (rest.length === 9) return `(${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`
  if (rest.length === 8) return `(${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`
  return `+${digits}`
}

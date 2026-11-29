/**
 * Números internos (alerta ao dono) — isentos de cooldown/limite/hora,
 * não disparam fluxos CRM nem eventos Meta.
 */

const DEFAULT_INTERNAL_NOTIFY_NUMBERS = Object.freeze(["5545999049134"])

function normalizeNotifyDigits(phone) {
  const digits = String(phone || "").replace(/\D/g, "")
  if (!digits) return null
  if (digits.length >= 10 && digits.length <= 11 && !digits.startsWith("55")) return `55${digits}`
  return digits
}

function listInternalNotifyNumbers() {
  const fromEnv = String(process.env.INTERNAL_NOTIFY_NUMBERS || "")
    .split(/[,;\s]+/)
    .map(normalizeNotifyDigits)
    .filter(Boolean)
  return [...new Set([...DEFAULT_INTERNAL_NOTIFY_NUMBERS, ...fromEnv])]
}

function isInternalNotifyPhone(phone) {
  const digits = normalizeNotifyDigits(phone)
  if (!digits) return false
  return listInternalNotifyNumbers().some((n) => digits === n || digits.endsWith(n) || n.endsWith(digits))
}

function isInternalNotifyContact(contact) {
  return isInternalNotifyPhone(contact?.phone || contact?.remoteJid)
}

module.exports = {
  DEFAULT_INTERNAL_NOTIFY_NUMBERS,
  listInternalNotifyNumbers,
  normalizeNotifyDigits,
  isInternalNotifyPhone,
  isInternalNotifyContact,
}

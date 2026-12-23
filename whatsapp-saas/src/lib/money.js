import { formatPhoneBr } from './contactDisplay.js'

/** "1.250,90", "1250,9", "1250.90" ou "R$ 1.250" viram número. */
export function parseMoney(raw) {
  let s = String(raw || '').replace(/[^\d.,]/g, '')
  if (!s) return NaN
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.')
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '')
  return Number(s)
}
export const moneyInput = (n) => (n == null || !Number.isFinite(Number(n)) ? '' : Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))

const pad = (n) => String(n).padStart(2, '0')
export function toLocalInput(iso) {
  const d = iso ? new Date(iso) : new Date()
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export function fromLocalInput(value) {
  const d = value ? new Date(value) : null
  return !d || Number.isNaN(d.getTime()) ? null : d.toISOString()
}
/** Telefone do Brasil com DDD: devolve só dígitos com 55, ou vazio. */
export function brPhone(raw) {
  let d = String(raw || '').replace(/\D/g, '')
  if ((d.length === 10 || d.length === 11) && !d.startsWith('0')) d = `55${d}`
  return /^55\d{10,11}$/.test(d) ? d : ''
}
export function showPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '')
  return d.length >= 10 ? formatPhoneBr(d) : raw ? String(raw) : ''
}

import { contactNeedsIdentification, contactTitle } from '../../lib/contactDisplay.js'

/** Dia da conversa: "Hoje", "Ontem", "12 de março". */
export function dayLabel(iso) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return 'Hoje'
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Ontem'
  return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}

export function mediaTypeFromMime(mime, name = '') {
  const m = String(mime || '').toLowerCase()
  const n = String(name || '')
  if (/\.pdf$/i.test(n) || m === 'application/pdf') return 'document'
  if (m.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(n)) return 'image'
  if (m.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(n)) return 'video'
  if (m.startsWith('audio/') || /\.(mp3|ogg|m4a|aac|wav|opus|oga)$/i.test(n)) return 'audio'
  return 'none'
}

export function parseAmount(raw) {
  const cleaned = String(raw || '').trim().replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.')
  const n = Number(cleaned)
  return cleaned && Number.isFinite(n) ? n : NaN
}
export const amountToInput = (value) =>
  value == null || !Number.isFinite(Number(value)) ? '' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const pad = (n) => String(n).padStart(2, '0')
export const dateField = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const timeField = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
export function fieldsToIso(date, time) {
  if (!date || !time) return null
  const d = new Date(`${date}T${time}:00`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** ATENDIMENTO HUMANO bloqueia a IA: o interruptor não pode aparecer ligado com ela. */
export const hasHumanHoldTag = (c) => (c?.contact?.tags || []).some((t) => /atendimento\s*humano/i.test(String(t?.name || '')))
export const aiReallyOn = (c) => Boolean(c?.aiEnabled) && !hasHumanHoldTag(c)

const CLOSED = ['resolved', 'archived', 'closed']
/** O cliente falou por último e a conversa não está concluída. Mesma conta do Início. */
export const isWaiting = (c) =>
  c.kind !== 'group' && c.lastMessageFromMe === false && !CLOSED.includes(c.status) && !c.contact?.archived

/** Contato sem telefone à vista ou sem nome que sirva para achar depois. */
export function hasNoVisibleNumber(contact) {
  if (!contact) return true
  return contactNeedsIdentification(contact) || Boolean(contact.isLid) || !contact.phone
}

/** Posição da conversa no caminho do quadro dela. */
export function stagePosition(conversation, stages, quadros) {
  const padraoId = quadros?.find((q) => q.padrao)?.id || null
  const boardOf = (s) => s?.quadroId || padraoId
  const current = stages.find((s) => s.id === conversation?.kanbanStageId) || null
  const board = current ? boardOf(current) : padraoId
  const path = stages.filter((s) => boardOf(s) === board).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  return { path, current, index: current ? path.findIndex((s) => s.id === current.id) : -1, total: path.length, boardId: board }
}

const EMOJI_MEDIA = /^(?:🎤|🎵|📷|🖼️?|🎬|🎥|📄|📎)\s*/u
/** Tira o emoji da prévia: o tipo vira ícone de linha. */
export function previewParts(text) {
  const raw = String(text || '')
  const kind = /^(🎤|🎵)/u.test(raw) ? 'audio' : /^(📷|🖼)/u.test(raw) ? 'image' : /^(🎬|🎥)/u.test(raw) ? 'video' : /^(📄|📎)/u.test(raw) ? 'document' : null
  return { kind, text: raw.replace(EMOJI_MEDIA, '') }
}

/** Motivo da falha em linguagem de quem usa. Mensagem do servidor só quando é nossa e legível. */
export function failReason(err) {
  const status = err?.response?.status
  const code = err?.response?.data?.error
  const msg = String(err?.response?.data?.message || '')
  if (code === 'WHATSAPP_DISCONNECTED' || status === 409) return 'O WhatsApp está desconectado.'
  if (status === 403) return msg && !/lead|inbox/i.test(msg) ? msg : 'Só o vendedor desta conversa pode enviar.'
  if (status === 413) return 'O arquivo é grande demais.'
  if (status === 429) return 'Muitas mensagens seguidas. Espere um pouco.'
  if (status === 400 && msg) return msg
  return ''
}
export const apiMessage = (err, fallback) => (err?.response?.status === 500 ? fallback : err?.response?.data?.message || fallback)

export const newId = () => `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

export const quotedName = (quoted, contact) => (quoted?.fromMe ? 'Você' : contactTitle(contact))

/** Enquanto as etapas não chegam (ou se falharem), não afirma que a conversa está sem etapa. */
export const stageName = (conversation, pos) => pos?.current?.name || (!conversation ? '' : conversation.kanbanStageId ? 'Etapa' : 'Sem etapa')

/** Dica de uma linha: some ao fechar e não volta. */
const tipKey = (id) => `vesto_tip_${id}`
export function tipSeen(id) {
  try {
    return localStorage.getItem(tipKey(id)) === '1'
  } catch {
    return true
  }
}
export function markTipSeen(id) {
  try {
    localStorage.setItem(tipKey(id), '1')
  } catch {
    /* sem armazenamento: só não lembra */
  }
}

/** Depois de um toque longo, soltar o dedo não pode clicar no que acabou de abrir embaixo dele. */
export function swallowRelease() {
  const stop = (e) => {
    e.preventDefault()
    e.stopPropagation()
  }
  const end = () => setTimeout(() => window.removeEventListener('click', stop, true), 350)
  window.addEventListener('click', stop, true)
  window.addEventListener('pointerup', end, { once: true, capture: true })
  window.addEventListener('pointercancel', end, { once: true, capture: true })
}

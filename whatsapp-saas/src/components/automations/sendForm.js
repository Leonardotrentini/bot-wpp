import { emptyQuickReplyMedia } from '../../lib/quickReplyMedia.js'
import { VIDEO_FILE_ACCEPT, documentMaxLabel, imageMaxLabel, videoMaxLabel } from '../../lib/mediaLimits.js'
import { appendComposerFields, emptyMentionsJson } from '../../lib/messageMentions.js'

/** Regras e textos dos envios para grupos. Horários sempre no fuso de São Paulo. */
const TZ = 'America/Sao_Paulo'
export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']
export const GROUP_FILE_ACCEPT = `image/*,${VIDEO_FILE_ACCEPT},application/pdf,.pdf`
export const GROUP_FILE_HINT = `Imagem até ${imageMaxLabel}, vídeo MP4 ou MOV até ${videoMaxLabel}, PDF até ${documentMaxLabel}`

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
export const groupsText = (n) => plural(n, 'grupo', 'grupos')
/** Hora sempre com dois dígitos, como no resto do painel: "09:00". */
export const clock = (hhmm) => String(hhmm || '').replace(/^(\d):/, '0$1:')

const spParts = (value) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(value)
      .map((x) => [x.type, x.value]),
  )
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, year: p.year }
}
const parse = (iso) => {
  // Sem fuso escrito, o horário é de São Paulo.
  const d = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(iso)) ? `${iso}:00-03:00` : iso)
  return Number.isNaN(d.getTime()) ? null : d
}
const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000)

export function shortDate(iso) {
  const d = iso && parse(iso)
  if (!d) return ''
  const year = spParts(d).year !== spParts(new Date()).year
  return d.toLocaleDateString('pt-BR', { timeZone: TZ, day: 'numeric', month: 'short', ...(year && { year: '2-digit' }) }).replace(/ de /g, ' ').replace('.', '')
}
/** "hoje, 09:00", "amanhã, 09:00", "quinta, 10:00", "24 dez, 10:00" */
export function whenText(iso) {
  const d = iso && parse(iso)
  if (!d) return ''
  const { day, time } = spParts(d)
  const n = dayDiff(day, spParts(new Date()).day)
  const name = { 0: 'hoje', 1: 'amanhã', [-1]: 'ontem' }[n]
  const week = n > 1 && n < 7 ? WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()].toLowerCase() : null
  return `${name || week || shortDate(iso)}, ${clock(time)}`
}
export const isPast = (iso) => {
  const d = iso && parse(iso)
  return Boolean(d) && d.getTime() <= Date.now()
}
export function toLocalInput(iso) {
  const d = iso && parse(iso)
  if (!d) return ''
  const { day, time } = spParts(d)
  return `${day}T${time}`
}

/** "Todo dia às 09:00", "Toda sexta às 18:00", "Uma vez, 24 dez às 10:00" */
export function scheduleText(a) {
  if (a.frequency === 'now') return 'Enviado na hora'
  if (a.frequency === 'once') {
    const d = a.scheduledAt && parse(a.scheduledAt)
    return d ? `Uma vez, ${shortDate(a.scheduledAt)} às ${clock(spParts(d).time)}` : 'Uma vez'
  }
  if (a.frequency === 'daily') return `Todo dia às ${clock(a.timeOfDay)}`
  if (a.frequency === 'weekly') {
    const w = Number(a.weekday ?? 0)
    return `${w === 0 || w === 6 ? 'Todo' : 'Toda'} ${WEEKDAYS[w].toLowerCase()} às ${clock(a.timeOfDay)}`
  }
  return ''
}
export const sendSentence = (a) => `${scheduleText(a)}, ${groupsText(a.groupNames?.length || a.groupJids?.length || 0)}`

export const MEDIA_LABEL = { image: 'Imagem', video: 'Vídeo', document: 'PDF', audio: 'Áudio' }
export const hasMedia = (c) => Boolean(c?.mediaType && c.mediaType !== 'none')
export const messageLine = (c) => String(c?.body || '').trim().replace(/\s+/g, ' ') || (hasMedia(c) ? MEDIA_LABEL[c.mediaType] || 'Arquivo' : '')

export const emptyMessage = () => ({ body: '', ...emptyQuickReplyMedia(), mentionsJson: emptyMentionsJson(), linkPreview: true })
export const hasContent = (f) => Boolean(f.body?.trim()) || hasMedia(f)
export const messageOf = (t) => ({
  body: t.body || '',
  mediaType: t.mediaType || 'none',
  mediaBase64: t.mediaBase64 || null,
  mediaMime: t.mediaMime || null,
  mediaName: t.mediaName || null,
  mediaPreviewUrl: null,
  mediaSize: null,
  mentionsJson: t.mentionsJson || emptyMentionsJson(),
  linkPreview: t.linkPreview !== false,
})

export const emptySend = (over) => ({
  name: '',
  source: 'inline',
  templateId: '',
  ...emptyMessage(),
  groupIds: [],
  frequency: 'now',
  scheduledAt: '',
  timeOfDay: '09:00',
  weekday: 1,
  status: 'ativa',
  ...over,
})
export const sendFormOf = (a) => ({
  name: a.name || '',
  source: a.templateId ? 'template' : 'inline',
  templateId: a.templateId || '',
  ...messageOf(a),
  groupIds: a.groupJids || [],
  frequency: a.frequency === 'now' ? 'once' : a.frequency,
  scheduledAt: toLocalInput(a.scheduledAt),
  timeOfDay: a.timeOfDay || '09:00',
  weekday: a.weekday ?? 1,
  status: a.status === 'pausada' ? 'pausada' : 'ativa',
})

/** Nome sugerido quando a pessoa não escreve um: começo do texto, sem cortar palavra. */
export function suggestName(form, template) {
  const text = template?.name || messageLine(form)
  if (text.length <= 40) return text || 'Envio'
  return text.slice(0, 40).replace(/\s+\S*$/, '')
}

/** Erros por passo: { message, groups, when }. */
export function sendErrors(f, groups) {
  const e = {}
  if (f.source === 'template' ? !f.templateId : !hasContent(f)) e.message = 'Escreva o texto, anexe um arquivo ou use uma mensagem pronta.'
  if (!f.groupIds.some((id) => groups.some((g) => g.id === id))) e.groups = 'Escolha pelo menos um grupo.'
  if (f.frequency === 'once' && !f.scheduledAt) e.when = 'Escolha a data e a hora.'
  else if (f.frequency === 'once' && isPast(f.scheduledAt)) e.when = 'Essa hora já passou. Escolha outra.'
  else if ((f.frequency === 'daily' || f.frequency === 'weekly') && !f.timeOfDay) e.when = 'Escolha o horário.'
  return e
}

export function messagePayload(f) {
  const payload = { body: f.body || '', mediaType: f.mediaType || 'none', mediaBase64: f.mediaBase64, mediaMime: f.mediaMime, mediaName: f.mediaName }
  appendComposerFields(payload, f)
  return payload
}
export function sendPayload(f, { template, cadenceId } = {}) {
  const payload = { name: f.name.trim() || suggestName(f, template), groupIds: f.groupIds, frequency: f.frequency }
  if (cadenceId) payload.cadenceId = cadenceId
  if (f.source === 'template') payload.templateId = f.templateId
  else Object.assign(payload, messagePayload(f))
  if (f.frequency === 'once') payload.scheduledAt = f.scheduledAt
  if (f.frequency === 'daily' || f.frequency === 'weekly') payload.timeOfDay = f.timeOfDay
  if (f.frequency === 'weekly') payload.weekday = Number(f.weekday)
  if (f.frequency !== 'now') payload.status = f.status
  return payload
}

const RUN_WINDOW = 6 * 3_600_000
/**
 * Em quantos grupos a última saída deste envio falhou. O histórico não traz o código do envio,
 * então casa pelo que ele traz: grupo, texto e hora da última saída.
 */
export function failedGroups(a, failures) {
  if (!a.lastRunAt) return 0
  const from = Date.parse(a.lastRunAt) - 60_000
  const names = new Set(
    failures
      .filter((h) => (a.groupNames || []).includes(h.group) && (h.body || '') === (a.body || '') && Date.parse(h.sentAt) >= from && Date.parse(h.sentAt) <= from + RUN_WINDOW)
      .map((h) => h.group),
  )
  return names.size
}

const CODES = {
  WHATSAPP_NOT_CONNECTED: 'Conecte o WhatsApp e tente de novo.',
  GROUP_NOT_ACTIVE: 'Acompanhe este grupo para atualizar as mensagens dele.',
}
/** Motivo que o servidor deu, em português simples; sem resposta, o texto padrão. */
export const errText = (err, fallback) => {
  const data = err?.response?.data
  if (!err?.response) return `${fallback} Confira a internet e tente de novo.`
  return CODES[data?.error] || (typeof data?.message === 'string' && data.message) || fallback
}

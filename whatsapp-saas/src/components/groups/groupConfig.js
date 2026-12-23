import { emptyQuickReplyMedia } from '../../lib/quickReplyMedia.js'
import { normalizeTag } from '../../utils/memberTagsStorage.js'

/* ---------- regras ---------- */
/** Ponto de partida neutro: nada ligado que a pessoa não tenha escolhido. */
export const defaultGovernance = () => ({
  postingWindowEnabled: false,
  postingStart: '08:00',
  postingEnd: '22:00',
  adminsFullAccess: true,
  admins: [],
  mediaPolicies: { text: true, image: true, audio: true, video: true, document: true },
  antiFloodPerMinute: null,
  removeForeignNumbers: false,
  blockedDdis: [],
  whitelist: '',
  blacklist: '',
  keywordRules: [],
})
export const readGovernance = (raw) => {
  const base = defaultGovernance()
  if (!raw || typeof raw !== 'object') return base
  return { ...base, ...raw, mediaPolicies: { ...base.mediaPolicies, ...raw.mediaPolicies }, admins: raw.admins || [], blockedDdis: raw.blockedDdis || [], keywordRules: raw.keywordRules || [] }
}

const DEFAULT_HOURS = 72
const clampHours = (n) => Math.max(1, Math.min(8760, Number(n) || DEFAULT_HOURS))
export function readStatusRules(raw) {
  if (!raw || typeof raw !== 'object') return { enabled: false, inactiveAfterHours: DEFAULT_HOURS }
  if (Array.isArray(raw.rules)) {
    const first = raw.rules.find((r) => r && r.enabled !== false) || raw.rules[0]
    if (!first || typeof first !== 'object') return { enabled: false, inactiveAfterHours: DEFAULT_HOURS }
    const days = first.days != null && Number.isFinite(Number(first.days)) ? Math.round(Number(first.days) * 24) : null
    return { enabled: raw.rules.some((r) => r && r.enabled !== false), inactiveAfterHours: clampHours(first.inactiveAfterHours || days) }
  }
  return { enabled: raw.enabled === true, inactiveAfterHours: clampHours(raw.inactiveAfterHours) }
}
export const isAdmin = (m) => m?.role === 'admin' || m?.role === 'superadmin'
/** Quem passaria a inativo com esta regra. */
export function wouldGoInactive(m, rules, now) {
  if (!rules.enabled || isAdmin(m) || m.status === 'saiu' || m.status === 'inativo') return false
  const t = new Date(m.lastActivity || m.joinedAt || NaN).getTime()
  return Number.isNaN(t) || (now - t) / 3_600_000 >= rules.inactiveAfterHours
}

/* ---------- mensagem de entrada e saída ---------- */
export const MAX_VARIATIONS = 5
export const MIN_WAIT = 20
export const emptyVariation = (text = '') => ({ text, ...emptyQuickReplyMedia() })
export const SAMPLES = {
  join: [
    'Olá! Seja bem-vindo(a)! Me chama no privado para receber o guia rápido.',
    'Bem-vindo(a) ao grupo! Qualquer dúvida, me chama aqui no privado.',
    'Oi! Que bom ter você no grupo. Posso te enviar o material no privado?',
    'Seja bem-vindo(a)! Se quiser o passo a passo, me chama por aqui.',
    'Olá! Entrou no grupo agora? Me chama no privado que eu te ajudo.',
  ],
  leave: [
    'Percebi que você saiu do grupo. Posso te ajudar por aqui?',
    'Vi que saiu do grupo. Se quiser continuar por aqui no privado, me chama.',
    'Saiu do grupo? Sem problema, posso te atender no privado.',
    'Notei sua saída. Se precisar de algo, estou aqui.',
    'Se saiu por engano ou quiser falar à parte, me chama no privado.',
  ],
}
const stripName = (t) => String(t || '').replace(/\{\{\s*nome\s*\}\}/gi, '').replace(/[^\S\n]{2,}/g, ' ').replace(/ +([!?.,:;])/g, '$1').trim()
export const variationFilled = (v) => Boolean(v.text?.trim()) || (v.mediaType !== 'none' && Boolean(v.mediaBase64))

function readVariation(raw) {
  if (raw == null || typeof raw === 'string') return emptyVariation(stripName(raw))
  const kind = ['image', 'video', 'audio', 'document'].includes(raw.mediaType) && raw.mediaBase64 ? raw.mediaType : 'none'
  const has = kind !== 'none'
  return {
    text: stripName(raw.text ?? raw.template ?? raw.body),
    mediaType: kind,
    mediaBase64: has ? String(raw.mediaBase64) : null,
    mediaMime: has ? raw.mediaMime || null : null,
    mediaName: has ? raw.mediaName || null : null,
    mediaPreviewUrl: raw.mediaPreviewUrl || null,
    mediaSize: raw.mediaSize ?? null,
  }
}
function readKind(raw, kind) {
  const own = raw[kind] || {}
  const pick = (key, base) => own[key] ?? raw[key] ?? base
  const legacy = own.template ?? raw[`${kind}Template`]
  const list = Array.isArray(own.templates) && own.templates.length ? own.templates : [legacy ?? '']
  return {
    templates: list.slice(0, MAX_VARIATIONS).map(readVariation),
    minDelaySec: Number(pick('minDelaySec', MIN_WAIT)) || 0,
    maxDelaySec: Number(pick('maxDelaySec', 75)) || 0,
    maxX1PerUser24h: Number(pick('maxX1PerUser24h', 2)) || 1,
    quietHoursEnabled: pick('quietHoursEnabled', true) !== false,
    quietHoursStart: pick('quietHoursStart', '22:00'),
    quietHoursEnd: pick('quietHoursEnd', '08:00'),
  }
}
/** A chave geral e as duas de cada mensagem viram uma por mensagem: liga quem está de fato saindo. */
export function readDirect(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const on = src.enabled === true
  return { sendX1OnJoin: on && src.sendX1OnJoin === true, sendX1OnLeave: on && src.sendX1OnLeave === true, join: readKind(src, 'join'), leave: readKind(src, 'leave') }
}
function writeKind(b, kind) {
  const filled = b.templates.filter(variationFilled).map((t) => ({ text: stripName(t.text), mediaType: t.mediaType, mediaBase64: t.mediaBase64, mediaMime: t.mediaMime, mediaName: t.mediaName }))
  const templates = filled.length ? filled : [{ text: SAMPLES[kind][0], mediaType: 'none', mediaBase64: null, mediaMime: null, mediaName: null }]
  const min = Math.max(0, Number(b.minDelaySec) || 0)
  return { ...b, templates, template: templates[0].text, minDelaySec: min, maxDelaySec: Math.max(min, Number(b.maxDelaySec) || 0), maxX1PerUser24h: Math.max(1, Number(b.maxX1PerUser24h) || 1) }
}
export function writeDirect(d, following) {
  const join = following && d.sendX1OnJoin
  const leave = following && d.sendX1OnLeave
  return { enabled: join || leave, sendX1OnJoin: join, sendX1OnLeave: leave, join: writeKind(d.join, 'join'), leave: writeKind(d.leave, 'leave') }
}

/* ---------- tags guardadas neste navegador ---------- */
const tagsKey = (groupId) => `vg_group_members_${groupId}`
export function loadLocalTags(groupId) {
  try {
    const saved = JSON.parse(localStorage.getItem(tagsKey(groupId)) || 'null')
    const rows = Array.isArray(saved) ? saved : saved?.members || []
    return {
      byMember: Object.fromEntries(rows.filter((m) => m?.id && m.tags?.length).map((m) => [m.id, m.tags.map(normalizeTag).filter((t) => t && t !== 'admin')])),
      extras: (saved?.catalogExtras || []).map(normalizeTag).filter(Boolean),
    }
  } catch {
    return { byMember: {}, extras: [] }
  }
}
/** Devolve false se o navegador não deixou guardar. */
export function saveLocalTags(groupId, { byMember, extras }) {
  try {
    const members = Object.entries(byMember).filter(([, tags]) => tags.length).map(([id, tags]) => ({ id, tags }))
    localStorage.setItem(tagsKey(groupId), JSON.stringify({ v: 6, members, catalogExtras: extras }))
    return true
  } catch {
    return false
  }
}

/* ---------- histórico de ações ---------- */
export const auditEntry = (action, details = '') => ({ id: crypto.randomUUID(), at: new Date().toISOString(), action, details })
const ACTIONS = {
  'governance.save': 'Regras salvas',
  'statusRules.save': 'Regra de inatividade salva',
  'snapshot.create': 'Cópia de segurança criada',
  'snapshot.rollback': 'Regras voltaram a uma cópia',
  'x1.settings_save': 'Mensagem de entrada e saída salva',
  'x1.test_join': 'Teste da mensagem de entrada',
  'x1.test_leave': 'Teste da mensagem de saída',
  'member.status': 'Situação de um participante mudou',
  'member.status_bulk': 'Situação de vários participantes mudou',
  'admin.add': 'Administrador incluído',
  'admin.remove': 'Administrador retirado',
  'routine.add': 'Rotina criada',
  'routine.toggle': 'Rotina ligada ou pausada',
  'routine.delete': 'Rotina excluída',
  'tag.create': 'Tag criada',
  'tag.bulk_add': 'Tag posta em participantes',
  'tag.bulk_remove': 'Tag tirada de participantes',
  'tag.remove_single': 'Tag tirada de um participante',
}
export const actionText = (a) => ACTIONS[a] || 'Mudança no grupo'
/** Só mostra detalhe que uma pessoa entende: sem códigos internos. */
export const actionDetail = (e) => {
  const d = String(e.details || '')
  return !d || /@(s\.whatsapp\.net|lid|g\.us)|->|→|^[0-9a-f-]{20,}$/i.test(d) || d === actionText(e.action) || /governança|automação/i.test(d) ? '' : d
}

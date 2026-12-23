import { DEFAULT_FLOW_COOLDOWN_HOURS, buildFlowApiPayload, emptyFlowMessageMedia, flowMessageHasContent, normalizeFlowCooldown } from '../../../lib/flowMedia.js'
import { extraTriggersFromConditions, hydrateFlowForEditor } from '../../../lib/flowTriggers.js'
import { resolveNoReplyMinutes } from '../../../lib/flowNoReplyDelay.js'
import { isLostStage } from '../../common/Trilho.jsx'

/** Etapa que a pessoa ainda precisa escolher (só na tela; nunca é gravada). */
export const PICK_STAGE = '__pick__'
const NO_STAGE = '__none__'

export const TRIGGERS = [
  ['new_conversation', 'Chega conversa nova'],
  ['keyword', 'O cliente escreve a palavra'],
  ['no_reply', 'O cliente não responde'],
  ['stage_change', 'A conversa entra na etapa'],
  ['tag_added', 'O contato ganha a tag'],
  ['contact_reply', 'O cliente responde'],
]
export const EXTRAS = [
  ['has_tag', 'Tem a tag'],
  ['not_has_tag', 'Não tem a tag'],
  ['contact_reply', 'Tem uma destas tags'],
  ['stage_change', 'Está na etapa'],
  ['keyword', 'A última mensagem tem a palavra'],
  ['no_reply', 'Está sem responder há'],
]
export const STATUS = [
  ['open', 'Aberta', 'reabrir a conversa'],
  ['pending', 'Pendente', 'deixar a conversa pendente'],
  ['resolved', 'Concluída', 'concluir a conversa'],
  ['archived', 'Arquivada', 'arquivar a conversa'],
]
const MEDIA_WORD = { image: 'uma foto', video: 'um vídeo', audio: 'um áudio', document: 'um PDF' }

const byId = (list, id) => (list || []).find((x) => x.id === id)
const tagName = (tags, id) => byId(tags, id)?.name || (tags?.length ? 'excluída' : 'escolhida')
const stageName = (stages, id) => byId(stages, id)?.name || (stages?.length ? 'uma etapa excluída' : 'uma etapa')
export const joinAnd = (parts) => (parts.length < 2 ? parts[0] || '' : `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`)
const quoteList = (words, max = 3) => {
  const shown = words.slice(0, max).map((w) => `“${w}”`)
  const rest = words.length - shown.length
  return rest > 0 ? `${shown.join(', ')} ou mais ${rest}` : shown.length < 2 ? shown[0] || '' : `${shown.slice(0, -1).join(', ')} ou ${shown.at(-1)}`
}

export function delayText(trigger) {
  const m = resolveNoReplyMinutes(trigger)
  if (m >= 2880 && m % 1440 === 0) return `${m / 1440} dias`
  if (m % 60 === 0) return `${m / 60} h`
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}
export function hoursText(h) {
  if (h >= 48 && h % 24 === 0) return `${h} horas (${h / 24} dias)`
  return h === 1 ? '1 hora' : `${h} horas`
}

export function extraText(x, { tags, stages }) {
  if (x.type === 'has_tag' || x.type === 'tag_added') return `tem a tag ${tagName(tags, x.tagId)}`
  if (x.type === 'not_has_tag') return `não tem a tag ${tagName(tags, x.tagId)}`
  if (x.type === 'contact_reply') return `tem ${x.tagIds?.length > 1 ? 'uma das tags' : 'a tag'} ${(x.tagIds || []).map((id) => tagName(tags, id)).join(', ')}`
  if (x.type === 'stage_change') return x.stageId === NO_STAGE ? 'está sem etapa' : `está em ${stageName(stages, x.stageId)}`
  if (x.type === 'status_is') return `a conversa está ${(STATUS.find((s) => s[0] === x.status)?.[1] || '').toLowerCase()}`
  if (x.type === 'keyword') return `a última mensagem tem ${quoteList(x.keywords || [])}`
  if (x.type === 'no_reply') return `está há ${delayText(x)} sem responder`
  if (x.type === 'respostas_incompletas') return 'respondeu menos de 3 perguntas da qualificação'
  return ''
}
const isSet = (x) => Boolean(x.tagId || x.tagIds?.length || x.stageId || x.status || x.keywords?.length || x.type === 'no_reply')
/** Condições que o servidor aceita e o editor não monta: aparecem na tela e voltam intactas ao salvar. */
export const serverOnly = (flow) => (flow?.conditions || []).filter((c) => !extraTriggersFromConditions([c]).length)
export const serverOnlyText = (c) => extraText(c, {}) || 'uma regra extra, criada fora desta tela'
export const extrasOf = (flow) => (Array.isArray(flow?.extraTriggers) ? flow.extraTriggers : extraTriggersFromConditions(flow?.conditions))

/** "Quando o cliente com a tag Orçamento fica 2 dias sem responder" */
export function triggerSentence(flow, ctx) {
  const t = flow?.trigger || {}
  const { tags, stages } = ctx
  const extras = extrasOf(flow).filter(isSet)
  const tagged = extras.find((x) => x.type === 'has_tag')
  const withTag = tagged ? ` com a tag ${tagName(tags, tagged.tagId)}` : ''
  let main
  let used = false
  const who = () => {
    used = true
    return `o cliente${withTag}`
  }
  if (t.type === 'keyword') main = `${who()} escreve ${t.keywords?.length ? quoteList(t.keywords) : 'uma palavra'}`
  else if (t.type === 'no_reply') main = `${who()} fica ${delayText(t)} sem responder`
  else if (t.type === 'contact_reply') main = `${who()} responde${t.firstReplyOnly ? ' pela primeira vez' : ''}`
  else if (t.type === 'tag_added') main = t.tagId ? `ganha a tag ${tagName(tags, t.tagId)}` : 'ganha uma tag'
  else if (t.type === 'stage_change')
    main = !t.stageId ? 'muda de etapa' : t.stageId === PICK_STAGE ? 'entra na etapa que você escolher' : t.stageId === NO_STAGE ? 'fica sem etapa' : `entra em ${stageName(stages, t.stageId)}`
  else main = 'chega conversa nova'
  const rest = [...extras.filter((x) => !(used && x === tagged)).map((x) => extraText(x, ctx)), ...serverOnly(flow).map(serverOnlyText)]
  if (t.type === 'contact_reply' && t.tagIds?.length) rest.unshift(extraText({ type: 'contact_reply', tagIds: t.tagIds }, ctx))
  return `Quando ${main}${rest.length ? `, se ${joinAnd(rest)}` : ''}`
}

export function actionText(a, { tags, stages, agents }) {
  if (a.type === 'send_message') {
    const media = MEDIA_WORD[a.mediaType]
    const body = String(a.body || a.bodyVariants?.find((v) => String(v || '').trim()) || '').trim().replace(/\s+/g, ' ').replace(/\{(primeiro_)?nome\}/gi, 'nome')
    const text = body ? `“${body.length > 64 ? `${body.slice(0, 62).trimEnd()}…` : body}”` : ''
    return `enviar ${media && text ? `${media} e ${text}` : media || text || 'mensagem'}`
  }
  if (a.type === 'add_tag') return a.tagId ? `pôr a tag ${tagName(tags, a.tagId)}` : 'pôr uma tag'
  if (a.type === 'remove_tag') return a.tagId ? `tirar a tag ${tagName(tags, a.tagId)}` : 'tirar uma tag'
  if (a.type === 'move_stage') return a.stageId ? `mover para ${stageName(stages, a.stageId)}` : 'mover de etapa'
  if (a.type === 'assign_ai') return a.agentId ? `ligar o agente ${byId(agents, a.agentId)?.name || 'excluído'}` : 'ligar o atendimento por IA'
  if (a.type === 'set_status') return STATUS.find((s) => s[0] === a.value)?.[2] || 'mudar a situação da conversa'
  if (a.type === 'stop_flows') return 'parar todos os fluxos deste contato'
  return 'outro passo'
}
export const actionsSentence = (flow, ctx) => joinAnd((flow?.actions || []).map((a) => actionText(a, ctx)))

// ── lista ──
/** O gatilho em poucas palavras; a espera do "sem resposta" já aparece ao lado. */
export function whenShort(flow, { tags, stages }) {
  const t = flow?.trigger || {}
  if (t.type === 'keyword') return `Escreve ${quoteList(t.keywords || [], 2) || 'uma palavra'}`
  if (t.type === 'no_reply') {
    const at = extrasOf(flow).find((x) => x.type === 'stage_change' && x.stageId)
    return at ? `Sem resposta ${at.stageId === NO_STAGE ? 'e sem etapa' : `em ${stageName(stages, at.stageId)}`}` : 'Sem resposta'
  }
  if (t.type === 'contact_reply') return `Cliente responde${t.tagIds?.length ? ` com a tag ${t.tagIds.map((id) => tagName(tags, id)).join(' ou ')}` : ''}`
  if (t.type === 'tag_added') return t.tagId ? `Ganha a tag ${tagName(tags, t.tagId)}` : 'Ganha uma tag'
  if (t.type === 'stage_change') return !t.stageId ? 'Muda de etapa' : t.stageId === NO_STAGE ? 'Fica sem etapa' : `Entra em ${stageName(stages, t.stageId)}`
  return 'Conversa nova'
}
/** "envia 2 mensagens e move para Descarte". Uma mensagem só já aparece ao lado; tag de controle só conta quando é tudo o que o fluxo faz. */
export function effectsText(flow, ctx) {
  const list = flow?.actions || []
  const messages = list.filter((a) => a.type === 'send_message').length
  const parts = messages > 1 ? [`envia ${messages} mensagens`] : []
  for (const a of list) {
    if (a.type === 'move_stage') parts.push(`move para ${stageName(ctx.stages, a.stageId)}`)
    else if (a.type === 'assign_ai') parts.push('liga a IA')
    else if (a.type === 'set_status') parts.push('muda a situação')
    else if (a.type === 'stop_flows') parts.push('para os fluxos')
  }
  if (!parts.length && !messages) for (const a of list) parts.push(a.type === 'remove_tag' ? `tira a tag ${tagName(ctx.tags, a.tagId)}` : `põe a tag ${tagName(ctx.tags, a.tagId)}`)
  return joinAnd(parts) || (list.length ? '' : 'sem passos')
}
/** Primeira mensagem que o cliente recebe. */
export function firstMessage(flow) {
  const a = (flow?.actions || []).find((x) => x.type === 'send_message')
  if (!a) return null
  const media = a.mediaType && a.mediaType !== 'none' ? a.mediaType : ''
  const text = String(a.body || a.bodyVariants?.find((v) => String(v || '').trim()) || '').trim().replace(/\s+/g, ' ')
  const label = MEDIA_WORD[media]?.replace(/^uma? /, '')
  return { media, text: text || (label ? label.charAt(0).toUpperCase() + label.slice(1) : 'Mensagem') }
}
/** "FU RECEPÇÃO 2 (24h)" → grupo "FU RECEPÇÃO", posição 2. Sem número no nome, fica avulso. */
function seriesOf(name) {
  const m = String(name || '').trim().replace(/\s*[([].*$|\s+[-–—:].*$/, '').match(/^(.*\D)\s*(\d{1,2})$/)
  return m && m[1].trim().length > 1 ? { name: m[1].trim(), n: Number(m[2]) } : null
}
export function groupFlows(flows) {
  const ordered = [...flows].sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
  const series = new Map()
  for (const flow of ordered) {
    const s = seriesOf(flow.name)
    if (!s) continue
    const key = s.name.toLowerCase()
    if (!series.has(key)) series.set(key, { key, name: s.name, items: [] })
    series.get(key).items.push({ flow, n: s.n })
  }
  const groups = [...series.values()].filter((g) => g.items.length > 1).map((g) => ({ key: g.key, name: g.name, flows: g.items.sort((a, b) => a.n - b.n).map((i) => i.flow) }))
  const inGroup = new Set(groups.flatMap((g) => g.flows))
  const single = ordered.filter((f) => !inGroup.has(f))
  return [...(single.length ? [{ key: '', name: '', flows: single }] : []), ...groups]
}

/** "Silêncio das 20:00 às 8:00. Não repetir para a mesma pessoa por 168 horas (7 dias)." */
export function optionsSentence(flow, ctx) {
  const parts = []
  const rest = extrasOf(flow).filter((x) => isSet(x) && x !== inlineTag(flow))
  if (flow.trigger.type === 'contact_reply' && flow.trigger.tagIds?.length) rest.unshift({ type: 'contact_reply', tagIds: flow.trigger.tagIds })
  const rules = [...rest.map((x) => extraText(x, ctx)), ...serverOnly(flow).map(serverOnlyText)]
  if (rules.length) parts.push(`Só se ${joinAnd(rules)}.`)
  if (flow.trigger.type === 'no_reply') parts.push(flow.trigger.onlyAfterFlowCreated === false ? 'Vale também para conversas antigas.' : 'Só conversas que começarem depois de ligar.')
  if (flow.quietHours?.enabled) parts.push(`Silêncio das ${flow.quietHours.start} às ${flow.quietHours.end}.`)
  const h = normalizeFlowCooldown(flow.cooldownPerContactHours)
  parts.push(h ? `Não repetir para a mesma pessoa por ${hoursText(h)}.` : 'Pode repetir para a mesma pessoa.')
  parts.push(flow.cancelIfHumanReplies === false ? 'Continua mesmo se alguém da equipe responder.' : 'Para se alguém da equipe responder.')
  return parts.join(' ')
}
/** A primeira condição "tem a tag" aparece na própria frase do Quando. */
export const inlineTag = (flow) => extrasOf(flow).find((x) => x.type === 'has_tag') || null

// ── edição ──
let seq = 0
export const newKey = () => `p${++seq}`
export function newAction(type) {
  const base = { _key: newKey(), type, delayValue: 0, delayUnit: 'minutes' }
  if (type === 'send_message') return { ...base, body: '', bodyVariants: [], ...emptyFlowMessageMedia() }
  if (type === 'assign_ai') return { ...base, agentId: '' }
  return { ...base, tagId: '', stageId: '', value: '' }
}
export function blankFlow() {
  return {
    name: '',
    enabled: false,
    trigger: { type: 'new_conversation' },
    conditions: [],
    extraTriggers: [],
    actions: [newAction('send_message')],
    cooldownPerContactHours: DEFAULT_FLOW_COOLDOWN_HOURS,
    quietHours: null,
    cancelIfHumanReplies: true,
  }
}
export function flowToForm(flow) {
  const base = hydrateFlowForEditor(flow)
  return {
    ...base,
    trigger: base.trigger || { type: 'new_conversation' },
    actions: (base.actions || []).map((a) => ({ ...a, _key: newKey() })),
    cooldownPerContactHours: normalizeFlowCooldown(base.cooldownPerContactHours),
    quietHours: base.quietHours?.enabled ? { enabled: true, start: base.quietHours.start || '22:00', end: base.quietHours.end || '08:00' } : null,
    cancelIfHumanReplies: base.cancelIfHumanReplies !== false,
  }
}
const withoutKey = (action) => {
  const out = { ...action }
  delete out._key
  return out
}
/** Corpo para o servidor. Condições que a tela não conhece voltam como vieram. */
export function flowPayload(form, ctx, enabled = form.enabled) {
  const auto = triggerSentence(form, ctx).replace(/^Quando /, '')
  const name = String(form.name || '').trim() || auto.charAt(0).toUpperCase() + auto.slice(1)
  const clean = { ...form, enabled, name: name.slice(0, 80), actions: form.actions.map(withoutKey) }
  const payload = buildFlowApiPayload(clean)
  return { ...payload, conditions: [...payload.conditions, ...serverOnly(form)] }
}

const missingTag = (id, tags) => !id || (tags.length > 0 && !byId(tags, id))
const missingStage = (id, stages) => !id || id === PICK_STAGE || (id !== NO_STAGE && stages.length > 0 && !byId(stages, id))
const isUrl = (s) => /^https?:\/\/\S+\.\S+/i.test(s)
export { isUrl }

/** O que falta preencher: { trigger, extras: {i}, actions: {key} }. Nulo quando está tudo certo. */
export function flowProblems(form, { tags, stages, agents }) {
  const out = { trigger: '', extras: {}, actions: {}, count: 0 }
  const t = form.trigger
  if (t.type === 'keyword' && !t.keywords?.length) out.trigger = 'Escreva pelo menos uma palavra.'
  if (t.type === 'tag_added' && missingTag(t.tagId, tags)) out.trigger = 'Escolha a tag.'
  if (t.type === 'stage_change' && t.stageId && missingStage(t.stageId, stages)) out.trigger = 'Escolha a etapa.'
  extrasOf(form).forEach((x, i) => {
    let bad = ''
    if (['has_tag', 'not_has_tag', 'tag_added'].includes(x.type) && missingTag(x.tagId, tags)) bad = 'Escolha a tag ou tire esta condição.'
    else if (x.type === 'contact_reply' && !x.tagIds?.length) bad = 'Marque pelo menos uma tag.'
    else if (x.type === 'stage_change' && missingStage(x.stageId, stages)) bad = 'Escolha a etapa ou tire esta condição.'
    else if (x.type === 'keyword' && !x.keywords?.length) bad = 'Escreva pelo menos uma palavra.'
    if (bad) out.extras[i] = bad
  })
  form.actions.forEach((a, i) => {
    let bad = ''
    if (a.type === 'send_message' && !flowMessageHasContent(a)) bad = 'Escreva a mensagem ou anexe um arquivo.'
    else if ((a.type === 'add_tag' || a.type === 'remove_tag') && missingTag(a.tagId, tags)) bad = 'Escolha a tag.'
    else if (a.type === 'move_stage' && missingStage(a.stageId, stages)) bad = 'Escolha a etapa.'
    else if (a.type === 'set_status' && !a.value) bad = 'Escolha a situação.'
    else if (a.type === 'assign_ai' && a.agentId && agents.length > 0 && !byId(agents, a.agentId)) bad = 'Este agente foi excluído. Escolha outro.'
    if (bad) out.actions[a._key || i] = bad
  })
  const steps = !form.actions.length ? 'Adicione pelo menos um passo.' : ''
  return { ...out, steps, count: (out.trigger ? 1 : 0) + (steps ? 1 : 0) + Object.keys(out.extras).length + Object.keys(out.actions).length }
}

// ── modelos ──
export function flowModels(stages) {
  const won = stages.find((s) => /fechad|vend(a|ido) |vendid|ganh/i.test(`${s.name} `) && !isLostStage(s.name) && !/p[oó]s/i.test(s.name))
  const message = (body) => [{ ...newAction('send_message'), body }]
  return [
    {
      id: 'boas-vindas',
      name: 'Boas-vindas',
      hint: 'Quando chega conversa nova',
      build: () => ({ ...blankFlow(), name: 'Boas-vindas', actions: message('Oi, {primeiro_nome}! Que bom ter você aqui. Me conta: o que você está procurando?') }),
    },
    {
      id: 'cobrar',
      name: 'Cobrar quem não respondeu',
      hint: 'Depois de 2 dias sem resposta',
      build: () => ({
        ...blankFlow(),
        name: 'Cobrar quem não respondeu',
        trigger: { type: 'no_reply', minutes: 2880, hours: 48, delayUnit: 'hours', delayValue: 48 },
        actions: message('Oi, {primeiro_nome}! Conseguiu olhar o que eu te mandei? Se tiver dúvida, me chama aqui.'),
        cooldownPerContactHours: 168,
        quietHours: { enabled: true, start: '20:00', end: '08:00' },
      }),
    },
    {
      id: 'pos-venda',
      name: 'Pós-venda',
      hint: won ? `Quando entra em ${won.name}` : 'Quando entra na etapa de venda',
      build: () => ({
        ...blankFlow(),
        name: 'Pós-venda',
        trigger: { type: 'stage_change', stageId: won?.id || PICK_STAGE },
        actions: message('Oi, {primeiro_nome}! Obrigado pela compra. Qualquer dúvida, é só me chamar aqui.'),
      }),
    },
  ]
}

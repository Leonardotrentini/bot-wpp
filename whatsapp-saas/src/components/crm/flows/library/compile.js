/** Transforma um modelo da biblioteca em fluxo da API. Sem React, para o teste do servidor usar o mesmo código. */
import { nicheById } from './niches.js'

export const PICK_STAGE = '__pick__'
const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase()

const LOST = /perdid|desist|cancelad|sem interesse/
const STAGE = {
  negociando: { label: 'negociação', test: /negocia|em atendimento/ },
  orcamento: { label: 'orçamento', test: /orcamento|proposta/ },
  venda: { label: 'venda feita', test: /fechad|venda realizada|vendid|ganh|venda feita|^vendas?$/ },
}
export const stageLabel = (role) => STAGE[role]?.label || role
export function findStage(role, stages) {
  return (stages || []).find((s) => STAGE[role].test.test(plain(s.name)) && !LOST.test(plain(s.name)) && !/pos.?venda/.test(plain(s.name)))
}

/** Nomes comuns para a mesma coisa. */
const SAME = { 'Orçamento enviado': ['orcamento', 'orçamento passado'], Cliente: ['comprou'], Revenda: ['revendedor', 'revendedora', 'lojista'] }
export function findTag(name, tags) {
  const names = [name, ...(SAME[name] || [])].map(plain)
  for (const wanted of names) {
    const hit = (tags || []).find((t) => plain(t.name) === wanted)
    if (hit) return hit
  }
  return null
}

const stepsOf = (t) => t.actions || []
/** Tags que o modelo usa, na ordem em que aparecem. */
export function tagsOf(t) {
  const all = [t.trigger?.tag, ...(t.trigger?.tags || []), ...(t.conditions || []).flatMap((c) => [c.tem, c.naoTem]), ...stepsOf(t).flatMap((a) => [a.por, a.tirar])]
  return [...new Set(all.filter(Boolean))]
}
/** Tag que alguém da equipe precisa pôr para o fluxo andar. */
export const manualTag = (t) => (t.trigger?.type === 'tag_added' ? t.trigger.tag : t.poeTag || null)

export function fill(text, { niche, values = {} }) {
  const nc = nicheById(niche)
  return String(text || '')
    .replace(/<(peca|pecas|uso|mostra|medida)>/g, (_, k) => nc[k])
    .replace(/<([a-z_0-9]+)>/g, (_, k) => String(values[k] || '').trim() || `<${k}>`)
}
export const missingFields = (t, values = {}) => (t.fields || []).filter((f) => !String(values[f.id] || '').trim())

const splitWords = (s) => String(s || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)

/** ctx: { tags, stages, niche, values }. Etapa que a conta não tem: o gatilho pede para escolher e a ação sai. */
export function compile(t, ctx) {
  const tagId = (name) => findTag(name, ctx.tags)?.id || ''
  const words = (list) => list.flatMap((w) => (w.startsWith('<') ? splitWords(fill(w, ctx)) : [w]))
  const tr = t.trigger
  const trigger = { type: tr.type }
  if (tr.type === 'keyword') Object.assign(trigger, { keywords: words(tr.words), matchMode: tr.exact ? 'exact' : 'contains' })
  if (tr.type === 'no_reply') Object.assign(trigger, { minutes: tr.hours * 60, hours: tr.hours, delayUnit: 'hours', delayValue: tr.hours, onlyAfterFlowCreated: true })
  if (tr.type === 'stage_change') trigger.stageId = findStage(tr.stage, ctx.stages)?.id || PICK_STAGE
  if (tr.type === 'tag_added') trigger.tagId = tagId(tr.tag)
  if (tr.type === 'contact_reply') Object.assign(trigger, { tagIds: (tr.tags || []).map(tagId).filter(Boolean), firstReplyOnly: false })

  const conditions = (t.conditions || []).map((c) => {
    if (c.tem) return { type: 'has_tag', value: tagId(c.tem) }
    if (c.naoTem) return { type: 'not_has_tag', value: tagId(c.naoTem) }
    return { type: 'keyword_in_last', value: JSON.stringify({ keywords: words(c.words), matchMode: 'contains' }) }
  })
  const actions = stepsOf(t).flatMap((a) => {
    const wait = a.wait ? { delayValue: a.wait[0], delayUnit: a.wait[1] } : { delayValue: 0, delayUnit: 'minutes' }
    if (a.msg) return [{ type: 'send_message', body: fill(a.msg, ctx), ...wait }]
    if (a.por) return [{ type: 'add_tag', tagId: tagId(a.por), ...wait }]
    if (a.tirar) return [{ type: 'remove_tag', tagId: tagId(a.tirar), ...wait }]
    if (a.parar) return [{ type: 'stop_flows', ...wait }]
    const stage = findStage(a.mover, ctx.stages)
    return stage ? [{ type: 'move_stage', stageId: stage.id, ...wait }] : []
  })
  return {
    name: t.name,
    enabled: false,
    trigger,
    conditions,
    actions,
    cooldownPerContactHours: t.cooldown ?? 24,
    quietHours: t.quiet === false ? null : { enabled: true, start: '20:00', end: '08:00' },
    cancelIfHumanReplies: t.keepGoing !== true,
  }
}

/**
 * Identifica o autor de uma CrmMessage para o scanner.
 * Confiável quando sentBySource está preenchido (gravação a partir do deploy do scanner).
 * Histórico: infere a partir de source / flow match e marca inferido=true.
 */

const HUMAN_SOURCES = new Set(["manual", "crm_ui", "crm", "ui", "inbox"])
const FLOW_SOURCES = new Set(["flow", "flow_action"])
const AI_SOURCES = new Set(["ai", "ai_sdr", "sdr", "ai_agent"])
const API_SOURCES = new Set(["platform_outbound", "api", "mcp", "mcp_scheduled", "mcp-muse", "claude-mcp"])
const SHORTCUT_SOURCES = new Set(["atalho", "quick_reply", "shortcut"])

function normalizeSource(src) {
  return String(src || "")
    .trim()
    .toLowerCase()
}

function mapStoredAuthor(sentBySource) {
  const s = normalizeSource(sentBySource)
  if (!s) return null
  if (s === "lead") return "lead"
  if (s === "api" || API_SOURCES.has(s)) return "api"
  if (s === "humano" || s === "human" || HUMAN_SOURCES.has(s)) return "humano"
  if (s === "celular" || s === "phone" || s === "device") return "celular"
  if (s === "fluxo" || FLOW_SOURCES.has(s)) return "fluxo"
  if (s === "agente_ia" || AI_SOURCES.has(s)) return "agente_ia"
  if (s === "atalho" || SHORTCUT_SOURCES.has(s)) return "atalho"
  return s
}

/** Normaliza texto para casar mensagem enviada com texto de fluxo/atalho. */
function normalizeBody(text) {
  return String(text || "")
    .normalize("NFC")
    .replace(/\{\{[^}]*\}\}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
}

const PREFIX_LEN = 60

function lookupBody(index, body) {
  if (!index || !body) return null
  const key = normalizeBody(body)
  if (!key) return null
  if (index.exact?.has(key)) return index.exact.get(key)
  if (key.length >= PREFIX_LEN && index.prefix?.has(key.slice(0, PREFIX_LEN))) {
    return index.prefix.get(key.slice(0, PREFIX_LEN))
  }
  // Templates com variável no início ({{saudacao}} …): casa pelo maior trecho fixo
  for (const seg of index.segments || []) {
    if (key.includes(seg.text)) return seg.value
  }
  return null
}

function addToIndex(index, text, value) {
  const raw = String(text || "")
  // Texto antes da 1ª variável {{...}} é o que sai igual em todo envio
  const head = raw.split("{{")[0]
  const key = normalizeBody(raw)
  if (key && !raw.includes("{{")) index.exact.set(key, value)
  const headKey = normalizeBody(head)
  if (headKey.length >= PREFIX_LEN && !index.prefix.has(headKey.slice(0, PREFIX_LEN))) {
    index.prefix.set(headKey.slice(0, PREFIX_LEN), value)
  }
  // Fluxos que trocam só a 1ª linha (ex.: QUALIFICANDO com abertura contextual): casa pelo resto
  const rest = normalizeBody(raw.split("\n").slice(1).join("\n").split("{{")[0])
  if (rest.length >= 40) index.segments.push({ text: rest, value })
  if (raw.includes("{{")) {
    const longest = raw
      .split(/\{\{[^}]*\}\}/)
      .map((part) => normalizeBody(part))
      .sort((a, b) => b.length - a.length)[0]
    if (longest && longest.length >= 40) index.segments.push({ text: longest, value })
  }
}

/**
 * Identifica o autor de uma mensagem.
 * Ordem: sentBySource gravado (confiável) → source da mensagem → texto igual a fluxo/atalho.
 *
 * @param {object} msg CrmMessage
 * @param {{ flowBodies?: object, quickReplyBodies?: object, flowNames?: Map, usersById?: Map, accountName?: string }} [ctx]
 */
function resolveMessageAuthor(msg, ctx = {}) {
  if (!msg?.fromMe) {
    return { autor: "lead", inferido: false, membro: null, fluxo: null }
  }

  const memberName = (userId) => (userId ? ctx.usersById?.get(String(userId))?.name || null : null)

  const stored = mapStoredAuthor(msg.sentBySource)
  const autoPhone = isAutoPhoneBody(ctx, msg.body)
  if (stored === "celular" && autoPhone) {
    return { autor: "automacao_aparelho", inferido: false, membro: null, fluxo: null, base: "texto_repetido_resposta_instantanea" }
  }
  if (stored) {
    let fluxo = stored === "fluxo" && msg.flowId ? ctx.flowNames?.get(String(msg.flowId)) || null : null
    if (stored === "fluxo" && !fluxo) fluxo = lookupBody(ctx.flowBodies, msg.body)?.nome || null
    const membro =
      stored === "humano" || stored === "atalho" ? memberName(msg.sentByUserId) || ctx.accountName || null : null
    const atalho = stored === "humano" || stored === "atalho" ? lookupBody(ctx.quickReplyBodies, msg.body)?.nome || null : null
    return { autor: stored, inferido: false, membro, fluxo, atalho, flowId: msg.flowId || null }
  }

  const src = normalizeSource(msg.source)
  let autor
  let base = src ? `source:${src}` : "source:vazio"
  if (FLOW_SOURCES.has(src)) autor = "fluxo"
  else if (AI_SOURCES.has(src)) autor = "agente_ia"
  else if (SHORTCUT_SOURCES.has(src)) autor = "atalho"
  else if (API_SOURCES.has(src)) autor = "api"
  else if (HUMAN_SOURCES.has(src)) autor = "humano"
  else autor = "celular" // webhook/import/vazio: mensagem saiu do aparelho, fora do CRM

  let fluxo = null
  let flowId = msg.flowId || null
  if (autor === "fluxo" && flowId) fluxo = ctx.flowNames?.get(String(flowId)) || null

  // Texto idêntico ao de um fluxo: fluxo (vale para histórico sem flowId e eco de webhook)
  if (!fluxo && (autor === "fluxo" || autor === "celular" || autor === "humano")) {
    const hit = lookupBody(ctx.flowBodies, msg.body)
    if (hit) {
      autor = "fluxo"
      flowId = hit.flowId
      fluxo = hit.nome
      base = "texto_igual_fluxo"
    }
  }

  if (autor === "celular" && autoPhone) {
    return { autor: "automacao_aparelho", inferido: true, membro: null, fluxo: null, flowId: null, base: "texto_repetido_resposta_instantanea" }
  }

  let atalho = null
  if (autor === "humano" || autor === "celular" || autor === "atalho") {
    const hit = lookupBody(ctx.quickReplyBodies, msg.body)
    if (hit) {
      atalho = hit.nome
      if (autor === "celular") base = "texto_igual_atalho"
    }
  }

  const membro =
    autor === "humano" || autor === "atalho" ? memberName(msg.sentByUserId) || ctx.accountName || null : null

  return { autor, inferido: true, membro, fluxo, atalho, flowId, base }
}

/** Texto que o aparelho manda igual para muitos leads em segundos (saudação automática/bot externo). */
function isAutoPhoneBody(ctx, body) {
  if (!ctx?.autoPhoneBodies?.size || !body) return false
  return ctx.autoPhoneBodies.has(normalizeBody(body))
}

/** Mensagem enviada por pessoa (CRM, atalho ou aparelho). */
function isHumanOrPhoneAuthor(autor) {
  return autor === "humano" || autor === "celular" || autor === "atalho"
}

function isAutomationAuthor(autor) {
  return autor === "fluxo" || autor === "agente_ia" || autor === "api" || autor === "automacao_aparelho"
}

/** Índice de textos de fluxos (send_message) para inferência. */
function buildFlowBodyIndex(flows) {
  const index = { exact: new Map(), prefix: new Map(), segments: [] }
  for (const flow of flows || []) {
    const actions = Array.isArray(flow.actions) ? flow.actions : []
    for (const action of actions) {
      if (!action || action.type !== "send_message") continue
      const bodies = []
      if (action.body) bodies.push(String(action.body))
      if (Array.isArray(action.bodyVariants)) {
        for (const v of action.bodyVariants) if (v) bodies.push(String(v))
      }
      for (const b of bodies) addToIndex(index, b, { flowId: flow.id, nome: flow.name })
    }
  }
  return index
}

/** Índice de textos de atalhos "/" para marcar mensagem humana feita com atalho. */
function buildQuickReplyIndex(quickReplies) {
  const index = { exact: new Map(), prefix: new Map(), segments: [] }
  for (const q of quickReplies || []) {
    if (q?.body) addToIndex(index, q.body, { id: q.id, nome: q.title || q.shortcut })
  }
  return index
}

const AUTHOR_DEFINITIONS = {
  lead: "mensagem do lead",
  humano: "enviada por pessoa pelo CRM (membro = quem enviou; sem registro, a dona da conta)",
  celular: "enviada pelo aparelho/WhatsApp fora do CRM (pessoa)",
  automacao_aparelho:
    "saiu do aparelho mas é automática: mesmo texto para muitos leads, em segundos (saudação/ausência do WhatsApp Business ou bot externo). Não conta como resposta humana",
  atalho: "pessoa usando atalho / do CRM",
  fluxo: "fluxo automático (nome do fluxo quando identificado)",
  agente_ia: "SDR / agente de IA",
  api: "envio por integração/MCP (ex.: Claude operando o CRM)",
  inferido: "true = autoria deduzida (mensagem anterior à gravação de autoria); ver base_inferencia",
}

/** Valores a gravar nos pontos de envio daqui pra frente. */
function authorshipForOutbound({ kind, userId, flowId } = {}) {
  const k = normalizeSource(kind)
  if (FLOW_SOURCES.has(k) || k === "fluxo") {
    return { sentBySource: "fluxo", sentByUserId: null, flowId: flowId || null }
  }
  if (AI_SOURCES.has(k) || k === "agente_ia") {
    return { sentBySource: "agente_ia", sentByUserId: null, flowId: null }
  }
  if (SHORTCUT_SOURCES.has(k)) {
    return { sentBySource: "atalho", sentByUserId: userId || null, flowId: null }
  }
  if (API_SOURCES.has(k) || k === "mcp" || k === "mcp_scheduled" || k === "platform_outbound") {
    return { sentBySource: "api", sentByUserId: userId || null, flowId: null }
  }
  if (k === "celular" || k === "webhook") {
    return { sentBySource: "celular", sentByUserId: null, flowId: null }
  }
  return { sentBySource: "humano", sentByUserId: userId || null, flowId: null }
}

/** Data a partir da qual sentBySource é confiável (preenchido no deploy). */
const AUTHORSHIP_RELIABLE_SINCE_NOTE =
  "Campos sentBySource/sentByUserId/flowId passam a ser gravados no deploy do scanner; mensagens anteriores usam inferência (flag inferido=true)."

module.exports = {
  resolveMessageAuthor,
  isHumanOrPhoneAuthor,
  isAutomationAuthor,
  buildFlowBodyIndex,
  buildQuickReplyIndex,
  normalizeBody,
  AUTHOR_DEFINITIONS,
  authorshipForOutbound,
  AUTHORSHIP_RELIABLE_SINCE_NOTE,
  mapStoredAuthor,
}

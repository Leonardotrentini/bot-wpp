/**
 * Identifica o autor de uma CrmMessage para o scanner.
 * Confiável quando sentBySource está preenchido (gravação a partir do deploy do scanner).
 * Histórico: infere a partir de source / flow match e marca inferido=true.
 */

const HUMAN_SOURCES = new Set(["manual", "crm_ui", "mcp", "mcp_scheduled", "mcp-muse"])
const FLOW_SOURCES = new Set(["flow", "flow_action"])
const AI_SOURCES = new Set(["ai", "ai_sdr", "sdr", "ai_agent"])
const API_SOURCES = new Set(["platform_outbound", "api"])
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
  if (s === "humano" || s === "human" || HUMAN_SOURCES.has(s)) return "humano"
  if (s === "celular" || s === "phone" || s === "device") return "celular"
  if (s === "fluxo" || FLOW_SOURCES.has(s)) return "fluxo"
  if (s === "agente_ia" || AI_SOURCES.has(s)) return "agente_ia"
  if (s === "atalho" || SHORTCUT_SOURCES.has(s)) return "atalho"
  if (s === "api" || API_SOURCES.has(s) || s === "mcp") return "api"
  if (s === "sdr") return "agente_ia"
  return s
}

/**
 * @param {object} msg CrmMessage
 * @param {{ flowBodies?: Map<string, { flowId: string, nome: string }>, usersById?: Map<string, { name: string }> }} [ctx]
 */
function resolveMessageAuthor(msg, ctx = {}) {
  if (!msg?.fromMe) {
    return { autor: "lead", inferido: false, membro: null, fluxo: null }
  }

  const stored = mapStoredAuthor(msg.sentBySource)
  if (stored) {
    const membro =
      stored === "humano" && msg.sentByUserId
        ? ctx.usersById?.get(String(msg.sentByUserId))?.name || null
        : null
    const fluxo =
      stored === "fluxo" && msg.flowId
        ? ctx.flowNames?.get(String(msg.flowId)) || null
        : null
    return { autor: stored, inferido: false, membro, fluxo, flowId: msg.flowId || null }
  }

  const src = normalizeSource(msg.source)
  let autor = null
  if (FLOW_SOURCES.has(src)) autor = "fluxo"
  else if (AI_SOURCES.has(src)) autor = "agente_ia"
  else if (SHORTCUT_SOURCES.has(src)) autor = "atalho"
  else if (API_SOURCES.has(src) || src === "mcp" || src === "mcp_scheduled") autor = "api"
  else if (HUMAN_SOURCES.has(src)) autor = "humano"
  else if (src === "webhook" || src === "import" || !src) autor = "celular"
  else autor = "celular"

  let fluxo = null
  let flowId = msg.flowId || null
  if (autor === "fluxo" && flowId) {
    fluxo = ctx.flowNames?.get(String(flowId)) || null
  }

  // Inferência por texto idêntico a ação de fluxo
  if ((!flowId || autor === "celular" || autor === "humano") && msg.body && ctx.flowBodies) {
    const key = String(msg.body).trim()
    const hit = ctx.flowBodies.get(key)
    if (hit) {
      autor = "fluxo"
      flowId = hit.flowId
      fluxo = hit.nome
    }
  }

  const membro =
    autor === "humano" && msg.sentByUserId
      ? ctx.usersById?.get(String(msg.sentByUserId))?.name || null
      : null

  return { autor, inferido: true, membro, fluxo, flowId }
}

function isHumanOrPhoneAuthor(autor) {
  return autor === "humano" || autor === "celular"
}

function isAutomationAuthor(autor) {
  return autor === "fluxo" || autor === "agente_ia" || autor === "atalho" || autor === "api"
}

/**
 * Constrói índice de corpos de mensagem de fluxos (send_message) para inferência.
 */
function buildFlowBodyIndex(flows) {
  const map = new Map()
  for (const flow of flows || []) {
    const actions = Array.isArray(flow.actions) ? flow.actions : []
    for (const action of actions) {
      if (!action || action.type !== "send_message") continue
      const bodies = []
      if (action.body) bodies.push(String(action.body))
      if (Array.isArray(action.bodyVariants)) {
        for (const v of action.bodyVariants) if (v) bodies.push(String(v))
      }
      for (const b of bodies) {
        const key = b.trim()
        if (key) map.set(key, { flowId: flow.id, nome: flow.name })
      }
    }
  }
  return map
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
  authorshipForOutbound,
  AUTHORSHIP_RELIABLE_SINCE_NOTE,
  mapStoredAuthor,
}

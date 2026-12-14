/**
 * Tools MCP admin (VESTO OFICIAL): CRUD de fluxos, tags, etapas, atalhos, etiquetas WA,
 * contatos/campos, lembretes, vendas e métricas A/B.
 *
 * Regras:
 * - Todas passam pelo gate assertVestoOrgAllowed (withAdminGate).
 * - Escrita: confirmar=false → prévia; confirmar=true → aplica + AdminChangeLog.
 * - Nenhuma criação/edição envia WhatsApp: fluxos nascem pausados, operações em lote
 *   não disparam fluxos, vendas/orçamentos não disparam fluxos tag_added.
 */

const { z } = require("zod")
const { Prisma } = require("@prisma/client")
const { prisma } = require("./prisma")
const {
  adminError,
  withAdminGate,
  previewOrApply,
  recordChange,
  historicoAlteracoes,
  desfazerAlteracao,
  sanitizeSnapshot,
  parseDateArg,
  isPlainObject,
} = require("./mcpAdminCore")
const { findConversationByIdOrPhone } = require("../mcp/tools")
const {
  previewFlowOnConversation,
  getFlowBlockReason,
  conditionsPass,
  normalizeTrigger,
  noReplyCandidateWhere,
} = require("./crmFlows")
const { collectMessageBodies, interpolateFlowBody } = require("./flowMessageText")
const { resolveActionDelayMs } = require("./flowActionDelay")
const { bumpScheduledAtPastQuietHours } = require("./flowQuietHours")
const { validateMediaContentSize } = require("./mediaLimits")
const { AUTO_REPLY_SQL_RE, AUTO_REPLY_WINDOW_MS } = require("./leadAlertParse")
const {
  QUOTE_TAG_NAME,
  PURCHASE_TAG_NAME,
  normalizeCustomerType,
  saveContactQuote,
  confirmContactPurchase,
  updateContactActivity,
  deleteContactActivity,
} = require("./crmContactActivity")
const { isQualifiedTagName, QUALIFIED_TAG_NAME } = require("./crmDefaults")
const {
  getWhatsappLabelsStatus,
  syncWhatsappLabelsForUser,
  KIND_STAGE,
  KIND_QUALIFIED,
  QUALIFIED_REF,
} = require("./crmWhatsappLabels")
const { findLabels, bindInstanceHost } = require("./evolution")
const { resolveMetaIntegrationForTracking } = require("./metaConversions")
const { createContactReminder } = require("./crmContactReminders")
const quadrosLib = require("./crmQuadros")

const MAX_BATCH = 500
const MAX_FLOW_ACTIONS = 10
const MEDIA_KINDS = ["image", "video", "audio", "document"]
const ALLOWED_PLACEHOLDERS = ["nome", "primeiro_nome"]
const DEFAULT_CALL_MINUTES = 30
const MAX_CALL_MINUTES = 480
const SAMPLE_CONTACT = { name: "Maria Souza" }
const CUSTOM_FIELD_TYPES = ["text", "number", "date", "select", "boolean"]
const ACTOR_NAME = "Claude (MCP)"

// ------------------------------------------------------------------ helpers gerais

function yes(v) {
  return v === true || v === "true"
}

function str(v) {
  return v == null ? "" : String(v).trim()
}

function stripAccents(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
}

function contactLabel(contact) {
  return contact?.name || contact?.pushName || contact?.phone || contact?.remoteJid || "Sem nome"
}

function isHexColor(v) {
  return /^#[0-9a-f]{6}$/i.test(String(v || ""))
}

function isSystemTagName(name) {
  const n = String(name || "")
  return isQualifiedTagName(n) || n === QUOTE_TAG_NAME || n.startsWith(`${QUOTE_TAG_NAME} `) || n === PURCHASE_TAG_NAME
}

async function findTag(userId, { id, nome } = {}) {
  const tid = str(id) || str(nome)
  if (tid) {
    const byId = await prisma.crmTag.findFirst({ where: { id: tid, userId } })
    if (byId) return byId
  }
  const name = str(nome) || tid
  if (!name) return null
  return prisma.crmTag.findFirst({ where: { userId, name: { equals: name, mode: "insensitive" } } })
}

async function requireTag(userId, ref, label = "Tag") {
  const tag = await findTag(userId, ref)
  if (!tag) throw adminError(`${label} não encontrada: ${str(ref.id) || str(ref.nome) || "(vazio)"}`)
  return tag
}

/**
 * Etapa por id (qualquer quadro da conta) ou por nome. Quadros: nome resolve só no quadro informado
 * (board) ou, sem quadro, no quadro padrão — dois quadros podem ter uma etapa "Novo".
 */
async function findStage(userId, { id, nome } = {}, board = null) {
  const sid = str(id) || str(nome)
  if (sid) {
    const byId = await prisma.crmKanbanStage.findFirst({ where: { id: sid, userId } })
    if (byId) return byId
  }
  const name = str(nome) || sid
  if (!name) return null
  const extra = { name: { equals: name, mode: "insensitive" } }
  return prisma.crmKanbanStage.findFirst({
    where: board ? quadrosLib.boardStageWhere(board, extra) : quadrosLib.defaultBoardStageWhere(userId, extra),
  })
}

/** Argumento opcional `quadro` (nome ou id). Sem quadro → null (= quadro padrão, igual a antes). */
/** Quadros da empresa: depois de aplicar, repete a mudança de etapa nos espelhos dos vendedores. */
async function posQuadroEmpresa(userId, board, acao, stageAntes, out) {
  try {
    const alvo = board || (stageAntes ? await quadrosLib.boardOfStage(prisma, stageAntes) : null)
    if (!alvo || alvo.padrao) return out
    const empresa = require("./crmQuadrosEmpresa")
    if (acao === "ordem") await empresa.propagarOrdem(prisma, userId)
    else if (acao === "excluir") await empresa.propagarEtapa(prisma, stageAntes, { acao: "excluir" })
    else {
      const id = acao === "criar" ? out?.etapaId : stageAntes?.id
      const st = id ? await prisma.crmKanbanStage.findUnique({ where: { id } }) : null
      if (st) await empresa.propagarEtapa(prisma, st, { acao, nomeAntes: acao === "editar" ? stageAntes.name : null })
    }
  } catch (err) {
    console.error("[mcp-admin] quadro da empresa:", err?.message || err)
  }
  return out
}

async function resolveQuadroArg(userId, args = {}) {
  const ref = str(args.quadro || args.quadro_id)
  if (!ref) return null
  const r = await quadrosLib.resolveBoard(prisma, userId, ref)
  if (r.ok) return r.board
  const semQuadros = (await prisma.crmQuadro.count({ where: { userId } })) === 0
  if (semQuadros && /^(principal|padr[aã]o)$/i.test(ref)) return null
  throw adminError(r.message)
}

async function requireStage(userId, ref, label = "Etapa", board = null) {
  const stage = await findStage(userId, ref, board)
  if (!stage) throw adminError(`${label} não encontrada: ${str(ref.id) || str(ref.nome) || "(vazio)"}`)
  return stage
}

async function requireConversation(userId, args) {
  const conversationId = args.conversation_id || args.conversationId
  const telefone = args.telefone
  if (!conversationId && !telefone) throw adminError("Informe conversation_id ou telefone.")
  const convo = await findConversationByIdOrPhone(userId, { conversationId, telefone })
  if (!convo) throw adminError("Contato/conversa não encontrado para o id/telefone informado.")
  return convo
}

async function loadNameMaps(userId) {
  const [tags, allStages] = await Promise.all([
    prisma.crmTag.findMany({ where: { userId }, select: { id: true, name: true } }),
    prisma.crmKanbanStage.findMany({
      where: { userId },
      select: { id: true, name: true, sortOrder: true, quadroId: true, quadro: { select: { nome: true, padrao: true } } },
    }),
  ])
  // Quadros: nome → id só no quadro padrão; etapas de outros quadros aparecem como "Quadro › Etapa".
  const extra = (s) => s.quadro && !s.quadro.padrao
  const stages = allStages.filter((s) => !extra(s)).map(({ quadro, quadroId, ...s }) => s)
  return {
    tags,
    stages,
    tagById: new Map(tags.map((t) => [t.id, t.name])),
    stageById: new Map(allStages.map((s) => [s.id, extra(s) ? `${s.quadro.nome} › ${s.name}` : s.name])),
  }
}

// ------------------------------------------------------------------ fluxos: schema/validação

const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/
const quietHoursSchema = z
  .object({ enabled: z.boolean(), start: z.string().regex(HHMM), end: z.string().regex(HHMM) })
  .nullable()
  .optional()

/** Espelha flowSchema de routes/crm.js (sem `enabled`, controlado pelas tools). */
const flowSchema = z.object({
  name: z.string().min(1).max(80),
  trigger: z.object({
    type: z.enum(["new_conversation", "keyword", "no_reply", "stage_change", "tag_added", "contact_reply"]),
    keywords: z.array(z.string().min(1).max(60)).max(20).optional(),
    matchMode: z.enum(["contains", "exact"]).optional(),
    hours: z.number().int().min(1).max(720).optional(),
    minutes: z.number().int().min(1).max(43200).optional(),
    delayUnit: z.enum(["hours", "minutes"]).optional(),
    delayValue: z.number().int().min(1).max(43200).optional(),
    onlyAfterFlowCreated: z.boolean().optional(),
    stageId: z.string().nullable().optional(),
    tagId: z.string().nullable().optional(),
    tagIds: z.array(z.string().min(1)).max(20).optional(),
    firstReplyOnly: z.boolean().optional(),
  }),
  conditions: z
    .array(
      z.object({
        type: z.enum([
          "has_tag",
          "not_has_tag",
          "stage_is",
          "status_is",
          "keyword_in_last",
          "has_any_tag",
          "no_reply_minutes",
          "respostas_incompletas",
        ]),
        value: z.string().optional().default(""),
      }),
    )
    .max(10)
    .optional()
    .default([]),
  actions: z
    .array(
      z.object({
        type: z.enum(["send_message", "add_tag", "remove_tag", "move_stage", "assign_ai", "set_status", "stop_flows"]),
        body: z.string().max(4096).optional(),
        bodyVariants: z.array(z.string().max(4096)).max(2).optional(),
        mediaType: z.enum(["none", "image", "video", "audio", "document"]).optional(),
        mediaBase64: z.string().optional().nullable(),
        mediaMime: z.string().max(120).optional().nullable(),
        mediaName: z.string().max(255).optional().nullable(),
        tagId: z.string().optional(),
        stageId: z.string().optional(),
        agentId: z.string().optional(),
        value: z.string().optional(),
        delayUnit: z.enum(["seconds", "minutes", "hours"]).optional(),
        delayValue: z.number().min(0).max(86400).optional(),
        recordingDelayValue: z.number().min(0).max(120).optional(),
      }),
    )
    .min(1)
    .max(MAX_FLOW_ACTIONS),
  cooldownPerContactHours: z.number().int().min(0).max(720).optional().default(24),
  quietHours: quietHoursSchema,
  cancelIfHumanReplies: z.boolean().optional().default(true),
})

const FLOW_FIELD_ALIASES = {
  nome: "name",
  gatilho: "trigger",
  condicoes: "conditions",
  acoes: "actions",
  cooldown_horas: "cooldownPerContactHours",
  horario_silencioso: "quietHours",
  cancelar_se_humano_responder: "cancelIfHumanReplies",
}

function normalizeFlowInput(raw) {
  const src = isPlainObject(raw) ? raw : {}
  const out = {}
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined || k === "enabled" || k === "ativo") continue
    out[FLOW_FIELD_ALIASES[k] || k] = v
  }
  if (Array.isArray(out.actions)) {
    out.actions = out.actions.map((a) => {
      if (!isPlainObject(a)) return a
      const { temMidia: _t, mediaOmitida: _m, ...rest } = a
      return rest
    })
  }
  return out
}

/** Reaproveita mediaBase64 das ações atuais (MCP não trafega arquivos). */
function carryOverMedia(actions, currentActions) {
  const current = Array.isArray(currentActions) ? currentActions : []
  const erros = []
  const out = (Array.isArray(actions) ? actions : []).map((a, idx) => {
    if (!isPlainObject(a)) return a
    const mt = a.mediaType && a.mediaType !== "none" ? String(a.mediaType) : "none"
    if (!MEDIA_KINDS.includes(mt) || a.mediaBase64) return a
    let src = current[idx]?.mediaBase64 && current[idx].mediaType === mt ? current[idx] : null
    if (!src && a.mediaName) {
      src = current.find((c) => c?.mediaBase64 && c.mediaType === mt && c.mediaName === a.mediaName) || null
    }
    if (!src) {
      erros.push(
        `Ação ${idx + 1}: mídia "${mt}" sem arquivo. O MCP não envia arquivos — mantenha a ação de mídia na mesma posição ou use mediaType "none".`,
      )
      return a
    }
    return {
      ...a,
      mediaBase64: src.mediaBase64,
      mediaMime: a.mediaMime || src.mediaMime || null,
      mediaName: a.mediaName || src.mediaName || null,
    }
  })
  return { actions: out, erros }
}

/** Aplica fn em todo id de tag/etapa referenciado (gatilho, condições, ações). */
function mapFlowRefs(flow, { tag = (x) => x, stage = (x) => x } = {}) {
  const trigger = isPlainObject(flow.trigger) ? { ...flow.trigger } : flow.trigger
  if (isPlainObject(trigger)) {
    if (trigger.tagId) trigger.tagId = tag(String(trigger.tagId), "gatilho")
    if (Array.isArray(trigger.tagIds)) {
      trigger.tagIds = [...new Set(trigger.tagIds.map((id) => tag(String(id), "gatilho")))]
    }
    if (trigger.stageId && trigger.stageId !== "__none__") trigger.stageId = stage(String(trigger.stageId), "gatilho")
  }
  const conditions = (Array.isArray(flow.conditions) ? flow.conditions : []).map((c, i) => {
    if (!isPlainObject(c)) return c
    const where = `condição ${i + 1}`
    if ((c.type === "has_tag" || c.type === "not_has_tag") && c.value) return { ...c, value: tag(String(c.value), where) }
    if (c.type === "has_any_tag") {
      let ids = []
      try {
        ids = JSON.parse(String(c.value || "[]"))
      } catch {
        ids = []
      }
      if (!Array.isArray(ids)) ids = []
      return { ...c, value: JSON.stringify([...new Set(ids.map((id) => tag(String(id), where)))]) }
    }
    if (c.type === "stage_is" && c.value && c.value !== "__none__") return { ...c, value: stage(String(c.value), where) }
    return c
  })
  const actions = (Array.isArray(flow.actions) ? flow.actions : []).map((a, i) => {
    if (!isPlainObject(a)) return a
    const where = `ação ${i + 1}`
    if ((a.type === "add_tag" || a.type === "remove_tag") && a.tagId) return { ...a, tagId: tag(String(a.tagId), where) }
    if (a.type === "move_stage" && a.stageId) return { ...a, stageId: stage(String(a.stageId), where) }
    return a
  })
  return { ...flow, trigger, conditions, actions }
}

function collectFlowRefs(flow) {
  const refs = []
  mapFlowRefs(flow, {
    tag: (id, onde) => {
      refs.push({ kind: "tag", id, onde })
      return id
    },
    stage: (id, onde) => {
      refs.push({ kind: "stage", id, onde })
      return id
    },
  })
  return refs
}

function validatePlaceholders(actions) {
  const erros = []
  actions.forEach((a, idx) => {
    if (a.type !== "send_message") return
    const texts = [a.body || "", ...(Array.isArray(a.bodyVariants) ? a.bodyVariants : [])]
    for (const text of texts) {
      if (/\{\{|\}\}/.test(text)) erros.push(`Ação ${idx + 1}: use chaves simples, ex.: {nome} (não {{nome}}).`)
      for (const m of String(text).matchAll(/\{([^{}]*)\}/g)) {
        const key = String(m[1] || "").trim().toLowerCase()
        if (!ALLOWED_PLACEHOLDERS.includes(key)) {
          erros.push(`Ação ${idx + 1}: variável inválida {${m[1]}} — só {nome} e {primeiro_nome}.`)
        }
      }
    }
  })
  return [...new Set(erros)]
}

function validateFlowActionsContent(actions) {
  for (const [idx, action] of actions.entries()) {
    if (action.type !== "send_message") continue
    const hasBody =
      String(action.body || "").trim() ||
      (Array.isArray(action.bodyVariants) && action.bodyVariants.some((v) => String(v || "").trim()))
    const mediaType = action.mediaType || "none"
    if (!hasBody && mediaType === "none") return `Ação ${idx + 1}: Enviar mensagem precisa de texto ou mídia.`
    const err = validateMediaContentSize({
      body: action.body || "",
      mediaType,
      mediaBase64: action.mediaBase64,
      mediaMime: action.mediaMime,
      mediaName: action.mediaName,
    })
    if (err) return `Ação ${idx + 1}: ${err}`
  }
  return null
}

/** Valida rascunho completo de fluxo; aceita nomes de tag/etapa no lugar dos ids. */
async function validateFlowDraft(userId, raw, { currentActions = [] } = {}) {
  const input = normalizeFlowInput(raw)
  if (Array.isArray(input.actions) && input.actions.length > MAX_FLOW_ACTIONS) {
    throw adminError(`Máximo de ${MAX_FLOW_ACTIONS} ações por fluxo.`)
  }
  const media = carryOverMedia(input.actions, currentActions)
  if (media.erros.length) throw adminError("Fluxo inválido.", { detalhes: media.erros })
  input.actions = media.actions

  const names = await loadNameMaps(userId)
  const tagByName = new Map(names.tags.map((t) => [t.name.toLowerCase(), t.id]))
  const stageByName = new Map(names.stages.map((s) => [s.name.toLowerCase(), s.id]))
  const resolved = mapFlowRefs(input, {
    tag: (v) => (names.tagById.has(v) ? v : tagByName.get(v.toLowerCase()) || v),
    stage: (v) => (names.stageById.has(v) ? v : stageByName.get(v.toLowerCase()) || v),
  })

  const parsed = flowSchema.safeParse(resolved)
  if (!parsed.success) {
    throw adminError("Fluxo inválido.", {
      detalhes: parsed.error.issues.slice(0, 15).map((i) => `${(i.path || []).join(".") || "(raiz)"}: ${i.message}`),
    })
  }
  const data = parsed.data
  if (data.trigger.type === "keyword" && !data.trigger.keywords?.length) {
    throw adminError("Informe pelo menos uma palavra-chave (trigger.keywords).")
  }
  if (data.trigger.type === "tag_added" && !data.trigger.tagId) {
    throw adminError("Gatilho tag_added precisa de trigger.tagId.")
  }
  const contentErr = validateFlowActionsContent(data.actions)
  if (contentErr) throw adminError(contentErr)
  const phErr = validatePlaceholders(data.actions)
  if (phErr.length) throw adminError("Variáveis inválidas no texto.", { detalhes: phErr })

  const missing = collectFlowRefs(data).filter((r) =>
    r.kind === "tag" ? !names.tagById.has(r.id) : !names.stageById.has(r.id),
  )
  if (missing.length) {
    throw adminError("Fluxo referencia tag/etapa inexistente.", {
      detalhes: missing.map((r) => `${r.onde}: ${r.kind === "tag" ? "tag" : "etapa"} "${r.id}" não existe`),
    })
  }
  return data
}

function flowEditable(flow) {
  return {
    name: flow.name,
    trigger: flow.trigger,
    conditions: Array.isArray(flow.conditions) ? flow.conditions : [],
    actions: Array.isArray(flow.actions) ? flow.actions : [],
    cooldownPerContactHours: flow.cooldownPerContactHours,
    quietHours: flow.quietHours ?? null,
    cancelIfHumanReplies: flow.cancelIfHumanReplies !== false,
  }
}

/** Prisma não aceita null cru em coluna Json. */
function toFlowDbData(data) {
  return {
    ...data,
    conditions: Array.isArray(data.conditions) ? data.conditions : [],
    quietHours: data.quietHours == null ? Prisma.DbNull : data.quietHours,
  }
}

function flowSnapshot(flow) {
  if (!flow) return null
  return sanitizeSnapshot({
    id: flow.id,
    name: flow.name,
    enabled: Boolean(flow.enabled),
    enabledAt: flow.enabledAt || null,
    ...flowEditable(flow),
    deletedAt: flow.deletedAt || null,
  })
}

function describeTrigger(trigger, names) {
  const t = normalizeTrigger(trigger)
  if (!t) return "gatilho inválido"
  const tagName = (id) => names.tagById.get(id) || id
  switch (t.type) {
    case "new_conversation":
      return "Nova conversa (primeira mensagem de um lead novo)"
    case "keyword":
      return `Palavra-chave (${t.matchMode === "exact" ? "exata" : "contém"}): ${t.keywords.join(", ")}`
    case "no_reply":
      return `Sem resposta do lead há ${t.minutes} min (conta a partir da última mensagem humana)`
    case "stage_change":
      return t.stageId
        ? `Entrada na etapa "${t.stageId === "__none__" ? "Sem etapa" : names.stageById.get(t.stageId) || t.stageId}"`
        : "Entrada em qualquer etapa"
    case "tag_added":
      return `Tag "${tagName(t.tagId)}" adicionada ao contato`
    case "contact_reply":
      return `Lead respondeu em conversa existente${t.tagIds.length ? ` (com tag ${t.tagIds.map(tagName).join(" ou ")})` : ""}${t.firstReplyOnly ? " — só a 1ª resposta" : ""}`
    default:
      return t.type
  }
}

function describeConditions(conditions, names) {
  return (Array.isArray(conditions) ? conditions : []).map((c) => {
    const tagName = (id) => names.tagById.get(id) || id
    switch (c?.type) {
      case "has_tag":
        return `tem a tag "${tagName(c.value)}"`
      case "not_has_tag":
        return `NÃO tem a tag "${tagName(c.value)}"`
      case "has_any_tag": {
        let ids = []
        try {
          ids = JSON.parse(String(c.value || "[]"))
        } catch {
          ids = []
        }
        return `tem alguma das tags: ${(Array.isArray(ids) ? ids : []).map(tagName).join(", ")}`
      }
      case "stage_is":
        return `está na etapa "${c.value === "__none__" ? "Sem etapa" : names.stageById.get(c.value) || c.value}"`
      case "status_is":
        return `status da conversa = ${c.value}`
      case "keyword_in_last":
        return `última msg do lead contém palavra-chave (${c.value})`
      case "no_reply_minutes":
        return `sem resposta há ${c.value} min`
      default:
        return String(c?.type || "?")
    }
  })
}

function describeActions(actions, names) {
  let cumulative = 0
  return (Array.isArray(actions) ? actions : []).map((a, idx) => {
    const delay = resolveActionDelayMs(a)
    cumulative += delay
    const base = { indice: idx, tipo: a?.type, atraso_ms: delay, atraso_acumulado_ms: cumulative }
    if (a?.type === "send_message") {
      const mt = a.mediaType && a.mediaType !== "none" ? a.mediaType : null
      return {
        ...base,
        textos: collectMessageBodies(a),
        midia: mt,
        temMidia: Boolean(a.mediaBase64),
        mediaName: a.mediaName || null,
      }
    }
    if (a?.type === "add_tag" || a?.type === "remove_tag") return { ...base, tag: names.tagById.get(a.tagId) || a.tagId }
    if (a?.type === "move_stage") return { ...base, etapa: names.stageById.get(a.stageId) || a.stageId }
    if (a?.type === "set_status") return { ...base, valor: a.value }
    if (a?.type === "assign_ai") return { ...base, agentId: a.agentId || null }
    return base
  })
}

function firstMessageSummary(actions) {
  const list = Array.isArray(actions) ? actions : []
  const idx = list.findIndex((a) => a?.type === "send_message")
  if (idx < 0) return null
  const a = list[idx]
  const textos = collectMessageBodies(a)
  return {
    acao: idx,
    textos,
    exemplo_para_maria_souza: textos.map((t) => interpolateFlowBody(t, SAMPLE_CONTACT)),
    midia: a.mediaType && a.mediaType !== "none" ? a.mediaType : null,
    atraso_ms: resolveActionDelayMs(a),
  }
}

async function findFlow(userId, args, { includeDeleted = false } = {}) {
  const id = str(args.fluxo_id || args.flow_id || args.id)
  const nome = str(args.fluxo || args.nome_fluxo)
  const where = { userId, ...(includeDeleted ? {} : { deletedAt: null }) }
  if (id) {
    const flow = await prisma.crmFlow.findFirst({ where: { ...where, id } })
    if (flow) return flow
  }
  if (nome || id) {
    const matches = await prisma.crmFlow.findMany({
      where: { ...where, name: { equals: nome || id, mode: "insensitive" } },
      take: 2,
    })
    if (matches.length > 1) throw adminError(`Mais de um fluxo com o nome "${nome || id}" — use fluxo_id.`)
    if (matches[0]) return matches[0]
  }
  throw adminError("Fluxo não encontrado (informe fluxo_id).")
}

async function flowUsages(userId, kind, id) {
  const flows = await prisma.crmFlow.findMany({ where: { userId, deletedAt: null } })
  const out = []
  for (const flow of flows) {
    const hits = collectFlowRefs(flow).filter((r) => r.kind === kind && r.id === id)
    if (hits.length) out.push({ fluxoId: flow.id, nome: flow.name, ativo: Boolean(flow.enabled), onde: hits.map((h) => h.onde) })
  }
  return out
}

async function pendingFlowDeliveries(flowId) {
  return prisma.crmDelivery.count({ where: { sourceId: flowId, kind: "flow", status: "pending" } })
}

// ------------------------------------------------------------------ A: fluxos

async function obterFluxo(userId, args = {}) {
  return withAdminGate(userId, async () => {
    const flow = await findFlow(userId, args, { includeDeleted: yes(args.incluir_excluidos) })
    const names = await loadNameMaps(userId)
    const since = new Date(Date.now() - 7 * 86400000)
    const [runs, pendentes] = await Promise.all([
      prisma.crmFlowRun.groupBy({
        by: ["status"],
        where: { flowId: flow.id, createdAt: { gte: since } },
        _count: { _all: true },
      }),
      pendingFlowDeliveries(flow.id),
    ])
    return {
      id: flow.id,
      nome: flow.name,
      status: flow.deletedAt ? "excluido" : flow.enabled ? "ativo" : "pausado",
      ativo_desde: flow.enabledAt ? flow.enabledAt.toISOString() : null,
      excluido_em: flow.deletedAt ? flow.deletedAt.toISOString() : null,
      gatilho: { descricao: describeTrigger(flow.trigger, names), bruto: flow.trigger },
      condicoes: { descricao: describeConditions(flow.conditions, names), bruto: flow.conditions || [] },
      acoes: describeActions(flow.actions, names),
      acoes_brutas: sanitizeSnapshot(flow.actions),
      cooldownHorasPorContato: flow.cooldownPerContactHours,
      quietHours: flow.quietHours || null,
      cancelIfHumanReplies: flow.cancelIfHumanReplies !== false,
      execucoes_7d: Object.fromEntries(runs.map((r) => [r.status, r._count._all])),
      envios_pendentes_na_fila: pendentes,
      createdAt: flow.createdAt.toISOString(),
      updatedAt: flow.updatedAt.toISOString(),
    }
  })
}

async function criarFluxo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const raw = isPlainObject(args.fluxo) ? args.fluxo : args
    const data = await validateFlowDraft(userId, raw)
    const names = await loadNameMaps(userId)
    const proposto = { ...data, enabled: false }
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: null,
      estadoProposto: proposto,
      impacto: {
        status_inicial: "pausado",
        envia_mensagens_agora: false,
        gatilho: describeTrigger(data.trigger, names),
        primeira_mensagem: firstMessageSummary(data.actions),
        observacao: "O fluxo é sempre criado PAUSADO. Use ativar_fluxo para ligar.",
      },
      apply: async () => {
        const flow = await prisma.$transaction(async (tx) => {
          const created = await tx.crmFlow.create({ data: { userId, ...toFlowDbData(data), enabled: false, enabledAt: null } })
          created._changeId = await recordChange(tx, {
            orgId,
            entidade: "flow",
            entidadeId: created.id,
            acao: "criar",
            antes: null,
            depois: flowSnapshot(created),
          })
          return created
        })
        return { fluxoId: flow.id, nome: flow.name, status: "pausado", changeId: flow._changeId }
      },
    })
  })
}

async function editarFluxo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const flow = await findFlow(userId, args)
    const alt = normalizeFlowInput(args.alteracoes || args.fluxo || {})
    if (!Object.keys(alt).length) throw adminError("Informe alteracoes (ex.: { nome, gatilho, condicoes, acoes }).")
    const base = flowEditable(flow)
    const merged = { ...base }
    for (const [k, v] of Object.entries(alt)) {
      if (k === "trigger" && isPlainObject(v)) {
        merged.trigger = v.type && v.type !== base.trigger?.type ? v : { ...(base.trigger || {}), ...v }
      } else {
        merged[k] = v
      }
    }
    const data = await validateFlowDraft(userId, merged, { currentActions: flow.actions })
    const willPause = flow.enabled && args.manter_ativo !== true
    const nextEnabled = flow.enabled && !willPause
    const avisos = []
    if (willPause) avisos.push("O fluxo está ATIVO e será PAUSADO ao salvar (use manter_ativo=true para manter ligado).")
    if (flow.enabled && !willPause) avisos.push("manter_ativo=true: alterações valem imediatamente para próximos disparos.")
    const pendentes = await pendingFlowDeliveries(flow.id)
    if (pendentes) avisos.push(`${pendentes} envio(s) já enfileirado(s) deste fluxo usam o texto antigo.`)
    const names = await loadNameMaps(userId)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: flowSnapshot(flow),
      estadoProposto: flowSnapshot({ ...flow, ...data, enabled: nextEnabled }),
      impacto: {
        sera_pausado: willPause,
        status_final: nextEnabled ? "ativo" : "pausado",
        gatilho: describeTrigger(data.trigger, names),
        envia_mensagens_agora: false,
      },
      avisos,
      apply: async () => {
        const changeId = await prisma.$transaction(async (tx) => {
          const updated = await tx.crmFlow.update({
            where: { id: flow.id },
            data: { ...toFlowDbData(data), ...(willPause ? { enabled: false, enabledAt: null } : {}) },
          })
          return recordChange(tx, {
            orgId,
            entidade: "flow",
            entidadeId: flow.id,
            acao: "editar",
            antes: flowSnapshot(flow),
            depois: flowSnapshot(updated),
          })
        })
        return { fluxoId: flow.id, status: nextEnabled ? "ativo" : "pausado", changeId }
      },
    })
  })
}

async function duplicarFluxo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const flow = await findFlow(userId, args)
    const name = (str(args.novo_nome) || `${flow.name} (cópia)`).slice(0, 80)
    const data = { ...flowEditable(flow), name }
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: flowSnapshot(flow),
      estadoProposto: { ...flowSnapshot({ ...flow, ...data, enabled: false }), id: "(novo)" },
      impacto: { status_inicial: "pausado", envia_mensagens_agora: false },
      apply: async () => {
        const out = await prisma.$transaction(async (tx) => {
          const created = await tx.crmFlow.create({
            data: { userId, ...toFlowDbData(data), enabled: false, enabledAt: null },
          })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "flow",
            entidadeId: created.id,
            acao: "duplicar",
            antes: null,
            depois: flowSnapshot(created),
          })
          return { created, changeId }
        })
        return { fluxoId: out.created.id, nome: out.created.name, status: "pausado", changeId: out.changeId }
      },
    })
  })
}

async function activationReach(userId, flow, names) {
  const t = normalizeTrigger(flow.trigger)
  if (!t) return { descricao: "Gatilho inválido.", retroativo: false }
  const conds = describeConditions(flow.conditions, names)
  const condTxt = conds.length ? ` Condições adicionais: ${conds.join("; ")}.` : ""
  switch (t.type) {
    case "new_conversation":
      return { descricao: `Somente conversas NOVAS criadas depois da ativação.${condTxt}`, retroativo: false }
    case "keyword":
      return { descricao: `Mensagens recebidas depois da ativação com: ${t.keywords.join(", ")}.${condTxt}`, retroativo: false }
    case "stage_change":
      return {
        descricao: `Somente cards que ENTRAREM na etapa depois da ativação (quem já está lá não é atingido).${condTxt}`,
        retroativo: false,
      }
    case "tag_added":
      return { descricao: `Somente contatos que receberem a tag depois da ativação.${condTxt}`, retroativo: false }
    case "contact_reply":
      return { descricao: `Respostas de leads recebidas depois da ativação.${condTxt}`, retroativo: false }
    case "no_reply": {
      const onlyNew = flow.trigger?.onlyAfterFlowCreated !== false
      if (onlyNew) {
        return {
          descricao: `Somente conversas criadas DEPOIS da ativação que ficarem ${t.minutes} min sem resposta (onlyAfterFlowCreated=true).${condTxt}`,
          retroativo: false,
        }
      }
      const threshold = new Date(Date.now() - t.minutes * 60 * 1000)
      const candidatos = await prisma.crmConversation.count({
        where: { ...noReplyCandidateWhere(userId, threshold), NOT: { remoteJid: { endsWith: "@g.us" } } },
      })
      return {
        descricao: `RETROATIVO (onlyAfterFlowCreated=false): conversas antigas paradas há ${t.minutes}+ min também entram. ~${candidatos} conversa(s) elegíveis já no próximo ciclo (antes de condições/cooldown).${condTxt}`,
        retroativo: true,
        candidatos_imediatos: candidatos,
      }
    }
    default:
      return { descricao: t.type, retroativo: false }
  }
}

async function ativarFluxo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const flow = await findFlow(userId, args)
    if (flow.enabled) return { aviso: "Fluxo já está ativo.", fluxoId: flow.id }
    await validateFlowDraft(userId, flowEditable(flow), { currentActions: flow.actions })
    const names = await loadNameMaps(userId)
    const alcance = await activationReach(userId, flow, names)
    const avisos = []
    if (alcance.retroativo && alcance.candidatos_imediatos > 0 && !yes(args.permitir_retroativo)) {
      avisos.push(
        `Este fluxo atingiria ~${alcance.candidatos_imediatos} conversa(s) antigas. Para ativar assim, envie permitir_retroativo=true (ou edite gatilho.onlyAfterFlowCreated=true).`,
      )
      if (yes(args.confirmar)) {
        throw adminError("Ativação bloqueada: fluxo retroativo exige permitir_retroativo=true.", {
          alcance,
        })
      }
    }
    const sameType = await prisma.crmFlow.findMany({
      where: { userId, enabled: true, deletedAt: null, id: { not: flow.id } },
      select: { id: true, name: true, trigger: true },
    })
    const concorrentes = sameType
      .filter((f) => normalizeTrigger(f.trigger)?.type === normalizeTrigger(flow.trigger)?.type)
      .map((f) => f.name)
    if (concorrentes.length) avisos.push(`Outros fluxos ativos com o mesmo tipo de gatilho: ${concorrentes.join(", ")}.`)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { enabled: false },
      estadoProposto: { enabled: true, enabledAt: "(agora)" },
      impacto: {
        gatilho: describeTrigger(flow.trigger, names),
        quem_sera_atingido: alcance,
        primeira_mensagem: firstMessageSummary(flow.actions),
        cooldown_horas_por_contato: flow.cooldownPerContactHours,
        quiet_hours: flow.quietHours || null,
      },
      avisos,
      apply: async () => {
        const changeId = await prisma.$transaction(async (tx) => {
          const updated = await tx.crmFlow.update({
            where: { id: flow.id },
            data: { enabled: true, enabledAt: new Date() },
          })
          return recordChange(tx, {
            orgId,
            entidade: "flow",
            entidadeId: flow.id,
            acao: "ativar",
            antes: flowSnapshot(flow),
            depois: flowSnapshot(updated),
          })
        })
        return { fluxoId: flow.id, status: "ativo", changeId }
      },
    })
  })
}

async function pausarFluxo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const flow = await findFlow(userId, args)
    if (!flow.enabled) return { aviso: "Fluxo já está pausado.", fluxoId: flow.id }
    const pendentes = await pendingFlowDeliveries(flow.id)
    // Pausar sempre cancela os envios pendentes (inclusive os que esperam o delay).
    const cancelar = true
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { enabled: true },
      estadoProposto: { enabled: false },
      impacto: {
        envios_pendentes_na_fila: pendentes,
        pendentes_serao_cancelados: cancelar,
        observacao: cancelar
          ? "Envios pendentes deste fluxo serão cancelados."
          : "Envios já enfileirados continuam (use cancelar_pendentes=true para cancelar).",
      },
      apply: async () => {
        const out = await prisma.$transaction(async (tx) => {
          const updated = await tx.crmFlow.update({ where: { id: flow.id }, data: { enabled: false, enabledAt: null } })
          let cancelados = 0
          if (cancelar) {
            const res = await tx.crmDelivery.updateMany({
              where: { sourceId: flow.id, kind: { in: ["flow", "flow_action"] }, status: "pending" },
              data: { status: "cancelled", error: "Fluxo pausado (MCP admin)." },
            })
            cancelados = res.count
          }
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "flow",
            entidadeId: flow.id,
            acao: "pausar",
            antes: flowSnapshot(flow),
            depois: { ...flowSnapshot(updated), enviosCancelados: cancelados },
          })
          return { changeId, cancelados }
        })
        return { fluxoId: flow.id, status: "pausado", envios_cancelados: out.cancelados, changeId: out.changeId }
      },
    })
  })
}

async function excluirFluxo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const flow = await findFlow(userId, args)
    const pendentes = await pendingFlowDeliveries(flow.id)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: flowSnapshot(flow),
      estadoProposto: { ...flowSnapshot(flow), enabled: false, deletedAt: "(agora)" },
      impacto: {
        tipo: "soft-delete (recuperável com desfazer_alteracao)",
        estava_ativo: Boolean(flow.enabled),
        envios_pendentes_cancelados: pendentes,
      },
      apply: async () => {
        const changeId = await prisma.$transaction(async (tx) => {
          const updated = await tx.crmFlow.update({
            where: { id: flow.id },
            data: { deletedAt: new Date(), enabled: false, enabledAt: null },
          })
          await tx.crmDelivery.updateMany({
            where: { sourceId: flow.id, kind: "flow", status: "pending" },
            data: { status: "cancelled", error: "Fluxo excluído (MCP admin)." },
          })
          return recordChange(tx, {
            orgId,
            entidade: "flow",
            entidadeId: flow.id,
            acao: "excluir",
            antes: flowSnapshot(flow),
            depois: flowSnapshot(updated),
          })
        })
        return { fluxoId: flow.id, status: "excluido", changeId }
      },
    })
  })
}

/** Dry-run: simula timeline do fluxo em um contato real. NUNCA envia nem grava. */
async function testarFluxo(userId, args = {}) {
  return withAdminGate(userId, async () => {
    const convo = await requireConversation(userId, args)
    let flow
    if (isPlainObject(args.rascunho)) {
      const data = await validateFlowDraft(userId, args.rascunho)
      flow = { id: null, ...data, enabled: false, createdAt: new Date() }
    } else {
      flow = await findFlow(userId, args)
    }
    const preview = await previewFlowOnConversation(prisma, { flow, conversationId: convo.id, userId })
    const blockReason = flow.id
      ? await getFlowBlockReason(prisma, flow, convo)
      : (await conditionsPass(prisma, flow, convo))
        ? null
        : "conditions"
    const start = Date.now()
    let cumulative = 0
    const timeline = (Array.isArray(flow.actions) ? flow.actions : []).map((a, idx) => {
      cumulative += resolveActionDelayMs(a)
      let at = new Date(start + cumulative)
      const item = { indice: idx, tipo: a?.type, atraso_acumulado_ms: cumulative }
      if (a?.type === "send_message") {
        at = bumpScheduledAtPastQuietHours(flow.quietHours, at)
        item.textos_possiveis = collectMessageBodies(a).map((t) => interpolateFlowBody(t, convo.contact))
        item.sorteio = item.textos_possiveis.length > 1 ? "aleatório entre as variações" : null
        item.midia = a.mediaType && a.mediaType !== "none" ? a.mediaType : null
      }
      item.horario_previsto = at.toISOString()
      return item
    })
    const motivos = {
      flows_stopped: "Contato com STOP — nenhum fluxo dispara.",
      conditions: "Condições do fluxo NÃO batem para este contato.",
      cooldown_contact: "Contato em cooldown deste fluxo.",
      daily_cap: "Teto diário de execuções atingido.",
    }
    return {
      dry_run: true,
      nada_foi_enviado: true,
      fluxo: { id: flow.id, nome: flow.name, ativo: Boolean(flow.enabled) },
      contato: { conversationId: convo.id, nome: contactLabel(convo.contact), telefone: convo.contact?.phone || null },
      dispararia: !blockReason,
      bloqueio: blockReason ? { codigo: blockReason, motivo: motivos[blockReason] || blockReason } : null,
      timeline,
      tags_adicionar: preview.tags_adicionar,
      tags_remover: preview.tags_remover,
      etapa: preview.etapa,
      outros: preview.outros,
    }
  })
}

// ------------------------------------------------------------------ B: tags

function tagSnapshot(tag, extra = {}) {
  return sanitizeSnapshot({ id: tag.id, name: tag.name, color: tag.color, ...extra })
}

async function criarTag(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const nome = str(args.nome || args.tag).slice(0, 60)
    if (!nome) throw adminError("Informe nome.")
    const cor = args.cor ? str(args.cor) : "#22c55e"
    if (!isHexColor(cor)) throw adminError("cor inválida (use #RRGGBB).")
    const exists = await findTag(userId, { nome })
    if (exists) throw adminError(`Já existe a tag "${exists.name}".`, { tagId: exists.id })
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: null,
      estadoProposto: { name: nome, color: cor },
      impacto: { contatos_afetados: 0 },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const tag = await tx.crmTag.create({ data: { userId, name: nome, color: cor } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "tag",
            entidadeId: tag.id,
            acao: "criar",
            depois: tagSnapshot(tag),
          })
          return { tagId: tag.id, nome: tag.name, changeId }
        }),
    })
  })
}

async function renomearTag(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const tag = await requireTag(userId, { id: args.tag_id || args.id, nome: args.tag || args.nome })
    if (isSystemTagName(tag.name)) throw adminError(`"${tag.name}" é tag de sistema (Meta/vendas) e não pode ser renomeada.`)
    const novo = str(args.novo_nome).slice(0, 60)
    if (!novo && !args.cor) throw adminError("Informe novo_nome e/ou cor.")
    const cor = args.cor ? str(args.cor) : tag.color
    if (!isHexColor(cor)) throw adminError("cor inválida (use #RRGGBB).")
    if (novo && novo.toLowerCase() !== tag.name.toLowerCase()) {
      const clash = await findTag(userId, { nome: novo })
      if (clash) throw adminError(`Já existe a tag "${clash.name}" — use mesclar_tags.`)
    }
    if (novo && isSystemTagName(novo)) throw adminError(`"${novo}" é nome reservado de tag de sistema.`)
    const [contatos, usos] = await Promise.all([
      prisma.crmContactTag.count({ where: { tagId: tag.id } }),
      flowUsages(userId, "tag", tag.id),
    ])
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: tagSnapshot(tag),
      estadoProposto: tagSnapshot({ ...tag, name: novo || tag.name, color: cor }),
      impacto: { contatos_com_a_tag: contatos, fluxos_que_usam: usos, observacao: "Fluxos usam o id — continuam funcionando." },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.crmTag.update({ where: { id: tag.id }, data: { name: novo || tag.name, color: cor } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "tag",
            entidadeId: tag.id,
            acao: "renomear",
            antes: tagSnapshot(tag),
            depois: tagSnapshot(updated),
          })
          return { tagId: tag.id, nome: updated.name, changeId }
        }),
    })
  })
}

async function mesclarTags(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const origem = await requireTag(userId, { id: args.origem_id, nome: args.origem }, "Tag de origem")
    const destino = await requireTag(userId, { id: args.destino_id, nome: args.destino }, "Tag de destino")
    if (origem.id === destino.id) throw adminError("Origem e destino são a mesma tag.")
    if (isSystemTagName(origem.name) || isSystemTagName(destino.name)) {
      throw adminError("Tags de sistema (QUALIFICADO/Orçamento/Comprou) não podem ser mescladas.")
    }
    const origemLinks = await prisma.crmContactTag.findMany({ where: { tagId: origem.id }, select: { contactId: true } })
    const origemIds = origemLinks.map((l) => l.contactId)
    const jaNoDestino = origemIds.length
      ? await prisma.crmContactTag.count({ where: { tagId: destino.id, contactId: { in: origemIds } } })
      : 0
    const allFlows = await prisma.crmFlow.findMany({ where: { userId } })
    const rewrites = allFlows
      .map((flow) => {
        const next = mapFlowRefs(flowEditable(flow), {
          tag: (id) => (id === origem.id ? destino.id : id),
        })
        const changed =
          JSON.stringify([flow.trigger, flow.conditions || [], flow.actions]) !==
          JSON.stringify([next.trigger, next.conditions, next.actions])
        return changed ? { flow, next } : null
      })
      .filter(Boolean)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { origem: tagSnapshot(origem), destino: tagSnapshot(destino) },
      estadoProposto: { destino: tagSnapshot(destino), origem: "(excluída)" },
      impacto: {
        contatos_movidos: origemIds.length - jaNoDestino,
        contatos_ja_tinham_destino: jaNoDestino,
        fluxos_reescritos: rewrites.map((r) => ({ fluxoId: r.flow.id, nome: r.flow.name, ativo: r.flow.enabled })),
        fluxos_disparados: "nenhum (tag_added não dispara na mesclagem)",
        desfazer: "NÃO suportado para mesclagem — confira a prévia.",
      },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          if (origemIds.length) {
            await tx.crmContactTag.createMany({
              data: origemIds.map((contactId) => ({ contactId, tagId: destino.id })),
              skipDuplicates: true,
            })
          }
          for (const r of rewrites) {
            await tx.crmFlow.update({
              where: { id: r.flow.id },
              data: { trigger: r.next.trigger, conditions: r.next.conditions, actions: r.next.actions },
            })
          }
          await tx.crmTag.delete({ where: { id: origem.id } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "tagMerge",
            entidadeId: origem.id,
            acao: "mesclar",
            antes: { origem: tagSnapshot(origem), destino: tagSnapshot(destino), contactIds: origemIds.slice(0, 5000) },
            depois: { destinoId: destino.id, fluxosReescritos: rewrites.map((r) => r.flow.id) },
          })
          return { destinoId: destino.id, contatos_movidos: origemIds.length - jaNoDestino, changeId }
        }),
    })
  })
}

async function excluirTag(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const tag = await requireTag(userId, { id: args.tag_id || args.id, nome: args.tag || args.nome })
    if (isSystemTagName(tag.name)) throw adminError(`"${tag.name}" é tag de sistema e não pode ser excluída.`)
    const usos = await flowUsages(userId, "tag", tag.id)
    const ativos = usos.filter((u) => u.ativo)
    if (ativos.length) {
      throw adminError("Tag usada em fluxo ATIVO — pause/edite o fluxo antes.", { usos })
    }
    const links = await prisma.crmContactTag.findMany({ where: { tagId: tag.id }, select: { contactId: true } })
    const contactIds = links.map((l) => l.contactId)
    const avisos = []
    if (usos.length) avisos.push(`Fluxos pausados que referenciam a tag ficarão com referência órfã: ${usos.map((u) => u.nome).join(", ")}.`)
    const snapshot = tagSnapshot(tag, {
      contactIds: contactIds.slice(0, 5000),
      ...(contactIds.length > 5000 ? { contactIdsTruncado: true } : {}),
    })
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: tagSnapshot(tag),
      estadoProposto: null,
      impacto: { contatos_que_perdem_a_tag: contactIds.length, fluxos_pausados_que_usam: usos },
      avisos,
      apply: async () =>
        prisma.$transaction(async (tx) => {
          await tx.crmTag.delete({ where: { id: tag.id } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "tag",
            entidadeId: tag.id,
            acao: "excluir",
            antes: snapshot,
          })
          return { excluida: tag.name, changeId }
        }),
    })
  })
}

async function resolveBatchTargets(userId, args) {
  const telefones = Array.isArray(args.telefones) ? args.telefones.map(str).filter(Boolean) : null
  const filtro = isPlainObject(args.filtro) ? args.filtro : null
  if (!telefones?.length && !filtro) throw adminError("Informe filtro ou telefones[].")

  if (telefones?.length) {
    if (telefones.length > MAX_BATCH) throw adminError(`Máximo de ${MAX_BATCH} telefones por chamada.`)
    const byId = new Map()
    const naoEncontrados = []
    for (const telefone of telefones) {
      const convo = await findConversationByIdOrPhone(userId, { telefone })
      if (convo) byId.set(convo.id, convo)
      else naoEncontrados.push(telefone)
    }
    return { conversations: [...byId.values()], naoEncontrados }
  }

  const where = { userId, NOT: { remoteJid: { endsWith: "@g.us" } } }
  const contactWhere = {}
  if (!yes(filtro.incluir_arquivados)) contactWhere.archived = false
  let criterios = 0
  if (filtro.tag) {
    const t = await requireTag(userId, { nome: filtro.tag }, "Tag do filtro")
    contactWhere.tags = { some: { tagId: t.id } }
    criterios += 1
  }
  if (filtro.sem_tag) {
    const t = await requireTag(userId, { nome: filtro.sem_tag }, "Tag do filtro sem_tag")
    contactWhere.AND = [...(contactWhere.AND || []), { tags: { none: { tagId: t.id } } }]
    criterios += 1
  }
  if (filtro.etapa) {
    const raw = str(filtro.etapa)
    if (["__none__", "sem etapa"].includes(raw.toLowerCase())) where.kanbanStageId = null
    else where.kanbanStageId = (await requireStage(userId, { nome: raw }, "Etapa do filtro", await resolveQuadroArg(userId, filtro))).id
    criterios += 1
  }
  const depois = parseDateArg(filtro.criado_depois_de)
  const antes = parseDateArg(filtro.criado_antes_de)
  if (depois || antes) {
    where.createdAt = { ...(depois ? { gte: depois } : {}), ...(antes ? { lte: antes } : {}) }
    criterios += 1
  }
  if (!criterios) throw adminError("Filtro vazio — informe tag, sem_tag, etapa ou criado_depois_de/criado_antes_de.")
  if (Object.keys(contactWhere).length) where.contact = contactWhere

  const total = await prisma.crmConversation.count({ where })
  if (total > MAX_BATCH) {
    throw adminError(`Filtro atinge ${total} contatos; máximo ${MAX_BATCH} por chamada. Refine o filtro.`, { total })
  }
  const conversations = await prisma.crmConversation.findMany({
    where,
    include: { contact: { select: { id: true, name: true, pushName: true, phone: true, remoteJid: true } } },
    take: MAX_BATCH,
  })
  return { conversations, naoEncontrados: [] }
}

function sampleNames(conversations, n = 10) {
  return conversations.slice(0, n).map((c) => ({ nome: contactLabel(c.contact), telefone: c.contact?.phone || null }))
}

async function tagBatch(userId, args, mode) {
  return withAdminGate(userId, async ({ orgId }) => {
    const tag = await requireTag(userId, { id: args.tag_id, nome: args.tag })
    if (isSystemTagName(tag.name)) {
      throw adminError(`"${tag.name}" é tag de sistema (dispara Meta/vendas) — use a tool individual (adicionar_tag/registrar_venda).`)
    }
    const { conversations, naoEncontrados } = await resolveBatchTargets(userId, args)
    const contactIds = [...new Set(conversations.map((c) => c.contactId))]
    const existing = contactIds.length
      ? await prisma.crmContactTag.findMany({ where: { tagId: tag.id, contactId: { in: contactIds } }, select: { contactId: true } })
      : []
    const has = new Set(existing.map((e) => e.contactId))
    const alvo = mode === "aplicar" ? contactIds.filter((id) => !has.has(id)) : contactIds.filter((id) => has.has(id))
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { tag: tag.name, contatos_com_tag: has.size, contatos_no_alvo: contactIds.length },
      estadoProposto: { tag: tag.name, [mode === "aplicar" ? "adicionar_em" : "remover_de"]: alvo.length },
      impacto: {
        contatos_encontrados: contactIds.length,
        serao_alterados: alvo.length,
        ja_estavam_ok: contactIds.length - alvo.length,
        telefones_nao_encontrados: naoEncontrados,
        amostra: sampleNames(conversations),
        fluxos_disparados: "nenhum (operação em lote não dispara fluxos)",
      },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          if (mode === "aplicar" && alvo.length) {
            await tx.crmContactTag.createMany({ data: alvo.map((contactId) => ({ contactId, tagId: tag.id })), skipDuplicates: true })
          }
          if (mode === "remover" && alvo.length) {
            await tx.crmContactTag.deleteMany({ where: { tagId: tag.id, contactId: { in: alvo } } })
          }
          if (alvo.length) {
            await tx.crmContactActivity.createMany({
              data: alvo.map((contactId) => ({
                userId,
                contactId,
                type: mode === "aplicar" ? "tag_added" : "tag_removed",
                payload: { tagId: tag.id, tagName: tag.name, source: "claude-mcp", lote: true },
              })),
            })
          }
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "tagBatch",
            entidadeId: tag.id,
            acao: mode === "aplicar" ? "aplicar_lote" : "remover_lote",
            antes: mode === "remover" ? { tagId: tag.id, contactIds: alvo } : null,
            depois: mode === "aplicar" ? { tagId: tag.id, contactIds: alvo } : null,
          })
          return { tag: tag.name, alterados: alvo.length, changeId }
        }).then(async (r) => {
          if (mode === "aplicar") await cancelSdrFollowUpsAfterBatch(userId, alvo)
          return r
        }),
    })
  })
}

/** SDR Vesto: depois de tag/etapa em lote, cancela FU pendente só dos contatos alterados que ficaram bloqueados. */
async function cancelSdrFollowUpsAfterBatch(userId, contactIds = []) {
  const { VESTO_USER_ID } = require("./crmAiSdrConfig")
  if (String(userId) !== String(VESTO_USER_ID) || !contactIds.length) return
  const { cancelFollowUpsIfBlocked } = require("./crmAiSdrFollowUp")
  for (const contactId of contactIds) {
    await cancelFollowUpsIfBlocked(prisma, { contactId }).catch((err) =>
      console.warn("[ai-sdr] cancelar FU (lote):", err?.message || err),
    )
  }
}

const aplicarTagEmLote = (userId, args = {}) => tagBatch(userId, args, "aplicar")
const removerTagEmLote = (userId, args = {}) => tagBatch(userId, args, "remover")

// ------------------------------------------------------------------ C: etapas

function stageSnapshot(stage, extra = {}) {
  return sanitizeSnapshot({
    id: stage.id,
    name: stage.name,
    color: stage.color,
    sortOrder: stage.sortOrder,
    isDefault: stage.isDefault,
    // Quadros: só grava quando a etapa está num quadro (snapshot de conta sem quadros fica igual a antes).
    ...(stage.quadroId ? { quadroId: stage.quadroId } : {}),
    ...extra,
  })
}

async function criarEtapa(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const nome = str(args.nome || args.etapa).slice(0, 60)
    if (!nome) throw adminError("Informe nome.")
    const cor = args.cor ? str(args.cor) : "#64748b"
    if (!isHexColor(cor)) throw adminError("cor inválida (use #RRGGBB).")
    const board = await resolveQuadroArg(userId, args)
    if (quadrosLib.isMirrorBoard(board)) throw adminError("Quadro da empresa: as etapas são definidas na conta dona.")
    const exists = await prisma.crmKanbanStage.findFirst({
      where: board
        ? quadrosLib.boardStageWhere(board, { name: { equals: nome, mode: "insensitive" } })
        : quadrosLib.defaultBoardStageWhere(userId, { name: { equals: nome, mode: "insensitive" } }),
    })
    if (exists) throw adminError(`Já existe a etapa "${exists.name}".`, { etapaId: exists.id })
    const last = await prisma.crmKanbanStage.findFirst({
      where: board ? quadrosLib.boardStageWhere(board) : { userId },
      orderBy: { sortOrder: "desc" },
    })
    const sortOrder = (last?.sortOrder ?? -1) + 1
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: null,
      estadoProposto: { name: nome, color: cor, sortOrder, posicao: "última coluna", ...(board ? { quadro: board.nome } : {}) },
      impacto: { contatos_afetados: 0, observacao: "Para mudar a posição use reordenar_etapas." },
      apply: async () =>
        posQuadroEmpresa(userId, board, "criar", null, await prisma.$transaction(async (tx) => {
          const stage = await tx.crmKanbanStage.create({
            data: { userId, name: nome, color: cor, sortOrder, ...(board ? { quadroId: board.id } : await quadrosLib.principalQuadroData(tx, userId)) },
          })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "stage",
            entidadeId: stage.id,
            acao: "criar",
            depois: stageSnapshot(stage),
          })
          return { etapaId: stage.id, nome: stage.name, changeId }
        })),
    })
  })
}

async function renomearEtapa(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const board = await resolveQuadroArg(userId, args)
    if (quadrosLib.isMirrorBoard(board)) throw adminError("Quadro da empresa: as etapas são definidas na conta dona.")
    const stage = await requireStage(userId, { id: args.etapa_id || args.id, nome: args.etapa || args.nome }, "Etapa", board)
    if (quadrosLib.isMirrorBoard(await quadrosLib.boardOfStage(prisma, stage))) throw adminError("Quadro da empresa: as etapas são definidas na conta dona.")
    const novo = str(args.novo_nome).slice(0, 60)
    if (!novo && !args.cor) throw adminError("Informe novo_nome e/ou cor.")
    const cor = args.cor ? str(args.cor) : stage.color
    if (!isHexColor(cor)) throw adminError("cor inválida (use #RRGGBB).")
    if (novo && novo.toLowerCase() !== stage.name.toLowerCase()) {
      // Conflito de nome só dentro do mesmo quadro.
      const own = await quadrosLib.boardOfStage(prisma, stage)
      const extraName = { name: { equals: novo, mode: "insensitive" }, NOT: { id: stage.id } }
      const clash = await prisma.crmKanbanStage.findFirst({
        where: own ? quadrosLib.boardStageWhere(own, extraName) : { userId, ...extraName },
      })
      if (clash) throw adminError(`Já existe a etapa "${clash.name}".`)
    }
    const [contatos, link] = await Promise.all([
      prisma.crmConversation.count({ where: { kanbanStageId: stage.id } }),
      prisma.crmWhatsappLabelLink.findFirst({ where: { stageId: stage.id } }),
    ])
    const avisos = []
    if (link && novo) {
      avisos.push(
        `Etapa vinculada à etiqueta WA "${link.waLabelName}". sincronizar_etiquetas casa por NOME — renomeie a etiqueta no WhatsApp também, ou o vínculo some no próximo sync.`,
      )
    }
    if (novo) avisos.push("Relatórios que procuram etapas por nome (ex.: Agendando, Reunião realizada, Fechado) podem mudar.")
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: stageSnapshot(stage),
      estadoProposto: stageSnapshot({ ...stage, name: novo || stage.name, color: cor }),
      impacto: { contatos_na_etapa: contatos },
      avisos,
      apply: async () =>
        posQuadroEmpresa(userId, board, "editar", stage, await prisma.$transaction(async (tx) => {
          const updated = await tx.crmKanbanStage.update({ where: { id: stage.id }, data: { name: novo || stage.name, color: cor } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "stage",
            entidadeId: stage.id,
            acao: "renomear",
            antes: stageSnapshot(stage),
            depois: stageSnapshot(updated),
          })
          return { etapaId: stage.id, nome: updated.name, changeId }
        })),
    })
  })
}

async function reordenarEtapas(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const ordem = Array.isArray(args.ordem) ? args.ordem.map(str).filter(Boolean) : []
    if (!ordem.length) throw adminError("Informe ordem: lista com TODAS as etapas (ids ou nomes) na nova ordem.")
    // Quadros: reordena as etapas de UM quadro (sem quadro = quadro padrão; conta com 1 quadro = todas, igual a antes).
    const board = await resolveQuadroArg(userId, args)
    if (quadrosLib.isMirrorBoard(board)) throw adminError("Quadro da empresa: as etapas são definidas na conta dona.")
    const stages = await prisma.crmKanbanStage.findMany({
      where: board ? quadrosLib.boardStageWhere(board) : quadrosLib.defaultBoardStageWhere(userId),
      orderBy: { sortOrder: "asc" },
    })
    const resolved = []
    for (const ref of ordem) {
      const st = stages.find((s) => s.id === ref) || stages.find((s) => s.name.toLowerCase() === ref.toLowerCase())
      if (!st) throw adminError(`Etapa não encontrada: ${ref}`)
      if (resolved.includes(st)) throw adminError(`Etapa repetida: ${st.name}`)
      resolved.push(st)
    }
    const faltando = stages.filter((s) => !resolved.includes(s))
    if (faltando.length) throw adminError("A ordem precisa conter todas as etapas.", { faltando: faltando.map((s) => s.name) })
    const antes = stages.map((s) => ({ id: s.id, nome: s.name, sortOrder: s.sortOrder }))
    const depois = resolved.map((s, idx) => ({ id: s.id, nome: s.name, sortOrder: idx }))
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: antes.map((s) => s.nome),
      estadoProposto: depois.map((s) => s.nome),
      impacto: { contatos_afetados: 0 },
      apply: async () =>
        posQuadroEmpresa(userId, board, "ordem", null, await prisma.$transaction(async (tx) => {
          for (const row of depois) {
            await tx.crmKanbanStage.update({ where: { id: row.id }, data: { sortOrder: row.sortOrder } })
          }
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "stageOrder",
            entidadeId: null,
            acao: "reordenar",
            antes: { ordem: antes },
            depois: { ordem: depois },
          })
          return { ordem: depois.map((s) => s.nome), changeId }
        })),
    })
  })
}

async function excluirEtapa(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const board = await resolveQuadroArg(userId, args)
    if (quadrosLib.isMirrorBoard(board)) throw adminError("Quadro da empresa: as etapas são definidas na conta dona.")
    const stage = await requireStage(userId, { id: args.etapa_id || args.id, nome: args.etapa || args.nome }, "Etapa", board)
    if (quadrosLib.isMirrorBoard(await quadrosLib.boardOfStage(prisma, stage))) throw adminError("Quadro da empresa: as etapas são definidas na conta dona.")
    if (!str(args.mover_contatos_para)) throw adminError("mover_contatos_para é obrigatório (etapa destino dos contatos).")
    // Destino por nome: mesmo quadro da etapa excluída (por id: qualquer quadro da conta).
    const stageBoard = await quadrosLib.boardOfStage(prisma, stage)
    const destino = await requireStage(userId, { nome: args.mover_contatos_para }, "Etapa destino", stageBoard)
    const destinoBoard = await quadrosLib.boardOfStage(prisma, destino)
    const mesmoQuadro = (stageBoard?.id || null) === (destinoBoard?.id || null)
    if (destino.id === stage.id) throw adminError("Destino deve ser diferente da etapa excluída.")
    const usos = await flowUsages(userId, "stage", stage.id)
    if (usos.some((u) => u.ativo)) throw adminError("Etapa usada em fluxo ATIVO — pause/edite o fluxo antes.", { usos })
    const convs = await prisma.crmConversation.findMany({ where: { kanbanStageId: stage.id, userId }, select: { id: true } })
    const link = await prisma.crmWhatsappLabelLink.findFirst({ where: { stageId: stage.id } })
    const avisos = []
    if (usos.length) avisos.push(`Fluxos pausados ficarão com referência órfã: ${usos.map((u) => u.nome).join(", ")}.`)
    if (link) avisos.push(`Vínculo com etiqueta WA "${link.waLabelName}" será removido.`)
    if (stage.isDefault && mesmoQuadro) avisos.push(`Etapa padrão — "${destino.name}" passa a ser a padrão.`)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: stageSnapshot(stage),
      estadoProposto: null,
      impacto: {
        contatos_movidos: convs.length,
        para: destino.name,
        fluxos_disparados: "nenhum",
        fluxos_pausados_que_usam: usos,
      },
      avisos,
      apply: async () =>
        posQuadroEmpresa(userId, board, "excluir", stage, await prisma.$transaction(async (tx) => {
          if (convs.length) {
            await tx.crmConversation.updateMany({ where: { kanbanStageId: stage.id, userId }, data: { kanbanStageId: destino.id } })
          }
          if (stage.isDefault && mesmoQuadro) await tx.crmKanbanStage.update({ where: { id: destino.id }, data: { isDefault: true } })
          await tx.crmKanbanStage.delete({ where: { id: stage.id } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "stage",
            entidadeId: stage.id,
            acao: "excluir",
            antes: stageSnapshot(stage, { conversationIds: convs.map((c) => c.id), movidosPara: destino.id }),
          })
          return { excluida: stage.name, contatos_movidos: convs.length, para: destino.name, changeId }
        })),
    })
  })
}

async function moverEtapaEmLote(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const destino = await requireStage(userId, { id: args.etapa_id, nome: args.etapa }, "Etapa destino", await resolveQuadroArg(userId, args))
    const { conversations, naoEncontrados } = await resolveBatchTargets(userId, args)
    const alvo = conversations.filter((c) => (c.kanbanStageId || null) !== destino.id)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { contatos_no_alvo: conversations.length },
      estadoProposto: { etapa: destino.name, mover: alvo.length },
      impacto: {
        serao_movidos: alvo.length,
        ja_estavam_na_etapa: conversations.length - alvo.length,
        telefones_nao_encontrados: naoEncontrados,
        amostra: sampleNames(alvo),
        fluxos_disparados: "nenhum (lote não dispara stage_change)",
        etiquetas_whatsapp: "não espelhadas no lote",
      },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const moves = alvo.map((c) => ({ conversationId: c.id, stageId: c.kanbanStageId || null }))
          if (alvo.length) {
            await tx.crmConversation.updateMany({
              where: { id: { in: alvo.map((c) => c.id) }, userId },
              data: { kanbanStageId: destino.id },
            })
            await tx.crmContactActivity.createMany({
              data: alvo.map((c) => ({
                userId,
                contactId: c.contactId,
                type: "stage_changed",
                payload: {
                  stageId: destino.id,
                  stageName: destino.name,
                  previousStageId: c.kanbanStageId || null,
                  source: "claude-mcp",
                  lote: true,
                },
              })),
            })
          }
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "stageBatch",
            entidadeId: destino.id,
            acao: "mover_lote",
            antes: { moves },
            depois: { stageId: destino.id, total: alvo.length },
          })
          return { etapa: destino.name, movidos: alvo.length, changeId }
        }).then(async (r) => {
          await cancelSdrFollowUpsAfterBatch(userId, alvo.map((c) => c.contactId))
          return r
        }),
    })
  })
}

// ------------------------------------------------------------------ D: atalhos

const SHORTCUT_RE = /^[a-z0-9_-]+$/i

function quickReplySnapshot(qr) {
  return sanitizeSnapshot({
    id: qr.id,
    shortcut: qr.shortcut,
    title: qr.title,
    body: qr.body,
    mediaType: qr.mediaType,
    mediaMime: qr.mediaMime,
    mediaName: qr.mediaName,
    mediaBase64: qr.mediaBase64,
  })
}

async function findQuickReply(userId, args) {
  const id = str(args.id || args.atalho_id)
  const shortcut = str(args.atalho).replace(/^\//, "").toLowerCase()
  const qr = id
    ? await prisma.crmQuickReply.findFirst({ where: { id, userId } })
    : shortcut
      ? await prisma.crmQuickReply.findFirst({ where: { userId, shortcut } })
      : null
  if (!qr) throw adminError("Atalho não encontrado (informe id ou atalho).")
  return qr
}

async function listarAtalhos(userId) {
  return withAdminGate(userId, async () => {
    const rows = await prisma.crmQuickReply.findMany({ where: { userId }, orderBy: { shortcut: "asc" } })
    return {
      total: rows.length,
      atalhos: rows.map((r) => ({
        id: r.id,
        atalho: `/${r.shortcut}`,
        titulo: r.title || "",
        texto: String(r.body || "").slice(0, 300),
        midia: r.mediaType !== "none" ? r.mediaType : null,
      })),
    }
  })
}

function validateShortcutFields({ atalho, titulo, texto }) {
  if (atalho != null) {
    if (!atalho || atalho.length > 30 || !SHORTCUT_RE.test(atalho)) {
      throw adminError("Atalho inválido: use 1–30 letras/números/hífen/underline, sem espaço.")
    }
  }
  if (titulo != null && titulo.length > 80) throw adminError("Título máximo 80 caracteres.")
  if (texto != null && texto.length > 4096) throw adminError("Texto máximo 4096 caracteres.")
}

async function criarAtalho(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const atalho = str(args.atalho).replace(/^\//, "").toLowerCase()
    const titulo = str(args.titulo)
    const texto = String(args.texto || "").trim()
    validateShortcutFields({ atalho, titulo, texto })
    if (!texto) throw adminError("Informe texto (o MCP não envia mídia).")
    const exists = await prisma.crmQuickReply.findFirst({ where: { userId, shortcut: atalho } })
    if (exists) throw adminError(`Já existe o atalho /${atalho}.`)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: null,
      estadoProposto: { shortcut: atalho, title: titulo, body: texto },
      impacto: { envia_mensagem: false },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const qr = await tx.crmQuickReply.create({ data: { userId, shortcut: atalho, title: titulo, body: texto, mediaType: "none" } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "quickReply",
            entidadeId: qr.id,
            acao: "criar",
            depois: quickReplySnapshot(qr),
          })
          return { atalhoId: qr.id, atalho: `/${qr.shortcut}`, changeId }
        }),
    })
  })
}

async function editarAtalho(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const qr = await findQuickReply(userId, args)
    const data = {}
    if (args.novo_atalho != null) data.shortcut = str(args.novo_atalho).replace(/^\//, "").toLowerCase()
    if (args.titulo != null) data.title = str(args.titulo)
    if (args.texto != null) data.body = String(args.texto).trim()
    if (!Object.keys(data).length) throw adminError("Informe novo_atalho, titulo e/ou texto.")
    validateShortcutFields({ atalho: data.shortcut ?? null, titulo: data.title ?? null, texto: data.body ?? null })
    if (data.body === "" && qr.mediaType === "none") throw adminError("Texto não pode ficar vazio.")
    if (data.shortcut && data.shortcut !== qr.shortcut) {
      const clash = await prisma.crmQuickReply.findFirst({ where: { userId, shortcut: data.shortcut } })
      if (clash) throw adminError(`Já existe o atalho /${data.shortcut}.`)
    }
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: quickReplySnapshot(qr),
      estadoProposto: quickReplySnapshot({ ...qr, ...data }),
      impacto: { envia_mensagem: false },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.crmQuickReply.update({ where: { id: qr.id }, data })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "quickReply",
            entidadeId: qr.id,
            acao: "editar",
            antes: quickReplySnapshot(qr),
            depois: quickReplySnapshot(updated),
          })
          return { atalhoId: qr.id, atalho: `/${updated.shortcut}`, changeId }
        }),
    })
  })
}

async function excluirAtalho(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const qr = await findQuickReply(userId, args)
    const avisos = qr.mediaType !== "none" ? ["Atalho tem mídia — desfazer restaura só o texto."] : []
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: quickReplySnapshot(qr),
      estadoProposto: null,
      impacto: { envia_mensagem: false },
      avisos,
      apply: async () =>
        prisma.$transaction(async (tx) => {
          await tx.crmQuickReply.delete({ where: { id: qr.id } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "quickReply",
            entidadeId: qr.id,
            acao: "excluir",
            antes: quickReplySnapshot(qr),
          })
          return { excluido: `/${qr.shortcut}`, changeId }
        }),
    })
  })
}

// ------------------------------------------------------------------ E: etiquetas WhatsApp

function normalizeWaLabelList(list) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(list) ? list : []) {
    const id = raw?.id ?? raw?.labelId ?? raw?.predefinedId
    const name = String(raw?.name || raw?.labelName || "").trim().replace(/\s+/g, " ")
    if (id == null || id === "" || !name || seen.has(String(id))) continue
    seen.add(String(id))
    out.push({ id: String(id), name, color: raw?.color == null || raw.color === "" ? null : String(raw.color) })
  }
  return out
}

async function loadWaLabels(connection) {
  bindInstanceHost(connection.instanceName, connection.evolutionHost || "primary")
  return normalizeWaLabelList(await findLabels(connection.instanceName))
}

async function listarEtiquetasWhatsapp(userId) {
  return withAdminGate(userId, async () => {
    const status = await getWhatsappLabelsStatus(prisma, userId)
    let etiquetasWhatsapp = null
    let erroWhatsapp = null
    const connection = await prisma.whatsAppConnection.findUnique({ where: { userId } })
    if (connection?.instanceName && connection.connected) {
      try {
        etiquetasWhatsapp = await loadWaLabels(connection)
      } catch (err) {
        erroWhatsapp = String(err?.message || err).slice(0, 200)
      }
    } else {
      erroWhatsapp = "WhatsApp não conectado — mostrando só vínculos salvos."
    }
    return { vinculos: status, etiquetas_no_whatsapp: etiquetasWhatsapp, ...(erroWhatsapp ? { aviso: erroWhatsapp } : {}) }
  })
}

async function vincularEtiqueta(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const ref = str(args.etiqueta)
    if (!ref) throw adminError("Informe etiqueta (nome ou id da etiqueta no WhatsApp).")
    if (!args.etapa && !args.tag) throw adminError("Informe etapa OU tag (só QUALIFICADO).")
    const connection = await prisma.whatsAppConnection.findUnique({ where: { userId } })
    if (!connection?.instanceName || !connection.connected) throw adminError("WhatsApp desconectado — conecte antes de vincular etiquetas.")
    let labels
    try {
      labels = await loadWaLabels(connection)
    } catch (err) {
      throw adminError("Falha ao listar etiquetas no WhatsApp.", { detalhe: String(err?.message || err).slice(0, 200) })
    }
    const label = labels.find((l) => l.id === ref) || labels.find((l) => l.name.toLowerCase() === ref.toLowerCase())
    if (!label) throw adminError(`Etiqueta "${ref}" não existe no WhatsApp.`, { disponiveis: labels.map((l) => l.name) })

    let kind
    let crmRefKey
    let stageId = null
    let alvoNome
    if (args.etapa) {
      const stage = await requireStage(userId, { nome: args.etapa })
      kind = KIND_STAGE
      crmRefKey = stage.id
      stageId = stage.id
      alvoNome = `etapa "${stage.name}"`
    } else {
      const tag = await requireTag(userId, { nome: args.tag })
      if (!isQualifiedTagName(tag.name)) {
        throw adminError(`Só a tag ${QUALIFIED_TAG_NAME} pode ter etiqueta WhatsApp (as demais etiquetas mapeiam etapas).`)
      }
      kind = KIND_QUALIFIED
      crmRefKey = QUALIFIED_REF
      alvoNome = `tag ${QUALIFIED_TAG_NAME}`
    }
    const existingRef = await prisma.crmWhatsappLabelLink.findUnique({
      where: { connectionId_kind_crmRefKey: { connectionId: connection.id, kind, crmRefKey } },
    })
    const existingLabel = await prisma.crmWhatsappLabelLink.findUnique({
      where: { connectionId_waLabelId: { connectionId: connection.id, waLabelId: label.id } },
    })
    const realocados = existingLabel && existingLabel.id !== existingRef?.id ? [existingLabel] : []
    const avisos = [
      "sincronizar_etiquetas casa por NOME: se a etiqueta tiver nome diferente da etapa, o próximo sync pode desfazer este vínculo.",
    ]
    if (realocados.length) avisos.push(`A etiqueta "${label.name}" estava vinculada a outro item (${realocados[0].kind}:${realocados[0].crmRefKey}) — esse vínculo será removido.`)
    if (kind === KIND_QUALIFIED) avisos.push("Aplicar essa etiqueta no celular marca QUALIFICADO no CRM e dispara LeadQualified na Meta.")
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: existingRef ? { etiqueta: existingRef.waLabelName, waLabelId: existingRef.waLabelId } : null,
      estadoProposto: { alvo: alvoNome, etiqueta: label.name, waLabelId: label.id },
      impacto: { envia_mensagem: false, altera_contatos: false },
      avisos,
      apply: async () =>
        prisma.$transaction(async (tx) => {
          if (realocados.length) await tx.crmWhatsappLabelLink.delete({ where: { id: realocados[0].id } })
          const data = {
            waLabelId: label.id,
            waLabelName: label.name,
            waLabelColor: label.color,
            stageId,
            instanceName: connection.instanceName,
            lastSyncedAt: new Date(),
          }
          const row = existingRef
            ? await tx.crmWhatsappLabelLink.update({ where: { id: existingRef.id }, data })
            : await tx.crmWhatsappLabelLink.create({
                data: { ...data, userId, connectionId: connection.id, kind, crmRefKey },
              })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "labelLink",
            entidadeId: row.id,
            acao: existingRef ? "editar" : "criar",
            antes: existingRef ? { ...existingRef, realocados } : realocados.length ? { realocados } : null,
            depois: row,
          })
          return { vinculado: `${alvoNome} ↔ ${label.name}`, changeId }
        }),
    })
  })
}

async function sincronizarEtiquetas(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const status = await getWhatsappLabelsStatus(prisma, userId)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: status,
      estadoProposto: "re-casar etiquetas do WhatsApp com etapas + QUALIFICADO por nome",
      impacto: {
        observacao: "Vínculos sem etiqueta de mesmo nome no WhatsApp são REMOVIDOS. Não altera contatos nem envia mensagens.",
      },
      apply: async () => {
        const before = await prisma.crmWhatsappLabelLink.findMany({ where: { userId } })
        const result = await syncWhatsappLabelsForUser(prisma, userId, { forceResync: true })
        if (!result.ok) throw adminError(result.message || "Falha ao sincronizar etiquetas.", { codigo: result.error })
        const changeId = await recordChange(prisma, {
          orgId,
          entidade: "labelSync",
          acao: "sincronizar",
          antes: { links: before },
          depois: { linked: result.linked, missing: result.missing },
        })
        return { ...result, changeId }
      },
    })
  })
}

// ------------------------------------------------------------------ F: contatos e campos

function contactSnapshot(contact) {
  return sanitizeSnapshot({
    id: contact.id,
    name: contact.name ?? null,
    notes: contact.notes ?? null,
    customFields: isPlainObject(contact.customFields) ? contact.customFields : {},
  })
}

function normalizeInstagram(v) {
  const raw = str(v)
  if (!raw) return null
  const m = raw.match(/instagram\.com\/([^/?#]+)/i)
  return (m ? m[1] : raw).replace(/^@/, "").trim().slice(0, 60) || null
}

async function editarContato(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const convo = await requireConversation(userId, args)
    const contact = await prisma.crmContact.findFirst({ where: { id: convo.contactId, userId } })
    const data = {}
    if (args.nome != null) data.name = str(args.nome).slice(0, 120) || null
    if (args.notas != null) data.notes = String(args.notas).slice(0, 5000)
    const custom = isPlainObject(contact.customFields) ? { ...contact.customFields } : {}
    if (args.instagram !== undefined) {
      const ig = normalizeInstagram(args.instagram)
      if (ig) custom.instagram = ig
      else delete custom.instagram
      data.customFields = custom
    }
    if (!Object.keys(data).length) throw adminError("Informe nome, notas e/ou instagram.")
    const avisos = args.notas != null && contact.notes ? ["notas SUBSTITUI o texto atual (use anotar_no_contato para acrescentar)."] : []
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: contactSnapshot(contact),
      estadoProposto: contactSnapshot({ ...contact, ...data }),
      impacto: { contato: contactLabel(contact), telefone: contact.phone || null, envia_mensagem: false },
      avisos,
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.crmContact.update({ where: { id: contact.id }, data })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "contact",
            entidadeId: contact.id,
            acao: "editar",
            antes: contactSnapshot(contact),
            depois: contactSnapshot(updated),
          })
          return { contatoId: contact.id, changeId }
        }),
    })
  })
}

function fieldDefRow(d) {
  return { id: d.id, nome: d.name, chave: d.key, tipo: d.tipo, opcoes: d.options || null }
}

async function listarCamposPersonalizados(userId) {
  return withAdminGate(userId, async () => {
    const defs = await prisma.crmCustomFieldDef.findMany({ where: { userId }, orderBy: { name: "asc" } })
    return { total: defs.length, campos: defs.map(fieldDefRow), observacao: "Valores ficam em customFields.custom.<chave> do contato." }
  })
}

function slugKey(v) {
  return stripAccents(v)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
}

async function criarCampoPersonalizado(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const nome = str(args.nome).slice(0, 60)
    if (!nome) throw adminError("Informe nome.")
    const key = slugKey(args.chave || nome)
    if (!key) throw adminError("Chave inválida.")
    const tipo = str(args.tipo || "text").toLowerCase()
    if (!CUSTOM_FIELD_TYPES.includes(tipo)) throw adminError(`tipo inválido — use ${CUSTOM_FIELD_TYPES.join(", ")}.`)
    const opcoes = Array.isArray(args.opcoes) ? [...new Set(args.opcoes.map(str).filter(Boolean))].slice(0, 50) : null
    if (tipo === "select" && !opcoes?.length) throw adminError("Campo select precisa de opcoes[].")
    const exists = await prisma.crmCustomFieldDef.findFirst({ where: { userId, key } })
    if (exists) throw adminError(`Já existe o campo com chave "${key}".`)
    const def = { name: nome, key, tipo, options: tipo === "select" ? opcoes : null }
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: null,
      estadoProposto: def,
      impacto: { contatos_afetados: 0 },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const row = await tx.crmCustomFieldDef.create({
            data: { userId, orgId, name: nome, key, tipo, options: def.options ?? undefined },
          })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "customField",
            entidadeId: row.id,
            acao: "criar",
            depois: row,
          })
          return { campo: fieldDefRow(row), changeId }
        }),
    })
  })
}

function coerceFieldValue(def, valor) {
  if (valor === null || valor === undefined || valor === "") return null
  switch (def.tipo) {
    case "number": {
      const n = Number(String(valor).replace(",", "."))
      if (!Number.isFinite(n)) throw adminError(`"${def.name}" espera número.`)
      return n
    }
    case "date": {
      const d = parseDateArg(valor)
      if (!d) throw adminError(`"${def.name}" espera data (YYYY-MM-DD ou ISO).`)
      return d.toISOString()
    }
    case "boolean": {
      const s = String(valor).toLowerCase()
      if (["true", "sim", "1", "s"].includes(s) || valor === true) return true
      if (["false", "nao", "não", "0", "n"].includes(s) || valor === false) return false
      throw adminError(`"${def.name}" espera sim/não.`)
    }
    case "select": {
      const opts = Array.isArray(def.options) ? def.options : []
      const hit = opts.find((o) => String(o).toLowerCase() === String(valor).toLowerCase())
      if (!hit) throw adminError(`"${def.name}" aceita: ${opts.join(", ")}.`)
      return hit
    }
    default:
      return String(valor).slice(0, 1000)
  }
}

async function definirCampo(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const convo = await requireConversation(userId, args)
    const ref = str(args.campo)
    if (!ref) throw adminError("Informe campo (nome ou chave).")
    const def =
      (await prisma.crmCustomFieldDef.findFirst({ where: { userId, key: slugKey(ref) } })) ||
      (await prisma.crmCustomFieldDef.findFirst({ where: { userId, name: { equals: ref, mode: "insensitive" } } }))
    if (!def) throw adminError(`Campo "${ref}" não existe — crie com criar_campo_personalizado.`)
    const valor = coerceFieldValue(def, args.valor)
    const contact = await prisma.crmContact.findFirst({ where: { id: convo.contactId, userId } })
    const custom = isPlainObject(contact.customFields) ? { ...contact.customFields } : {}
    const bucket = isPlainObject(custom.custom) ? { ...custom.custom } : {}
    if (valor === null) delete bucket[def.key]
    else bucket[def.key] = valor
    custom.custom = bucket
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { campo: def.name, valor: contact.customFields?.custom?.[def.key] ?? null },
      estadoProposto: { campo: def.name, valor },
      impacto: { contato: contactLabel(contact), telefone: contact.phone || null },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.crmContact.update({ where: { id: contact.id }, data: { customFields: custom } })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "contact",
            entidadeId: contact.id,
            acao: "definir_campo",
            antes: contactSnapshot(contact),
            depois: contactSnapshot(updated),
          })
          return { contatoId: contact.id, campo: def.key, valor, changeId }
        }),
    })
  })
}

// ------------------------------------------------------------------ G: lembretes / ligações

function reminderSnapshot(r) {
  return sanitizeSnapshot({
    id: r.id,
    contactId: r.contactId,
    note: r.note,
    scheduledAt: r.scheduledAt,
    status: r.status,
    kind: r.kind || "reminder",
    durationMinutes: r.durationMinutes ?? null,
    triggeredAt: r.triggeredAt,
    dismissedAt: r.dismissedAt,
  })
}

function parseDuration(v) {
  if (v == null || v === "") return null
  const n = Math.round(Number(v))
  if (!Number.isFinite(n) || n < 5 || n > MAX_CALL_MINUTES) throw adminError(`duracao_minutos deve ficar entre 5 e ${MAX_CALL_MINUTES}.`)
  return n
}

async function findCallConflicts(userId, { start, durationMinutes, excludeId = null }) {
  const startMs = start.getTime()
  const endMs = startMs + (durationMinutes || DEFAULT_CALL_MINUTES) * 60000
  const rows = await prisma.crmContactReminder.findMany({
    where: {
      userId,
      kind: "call",
      status: "pending",
      ...(excludeId ? { id: { not: excludeId } } : {}),
      scheduledAt: { gte: new Date(startMs - MAX_CALL_MINUTES * 60000), lt: new Date(endMs) },
    },
    include: { contact: { select: { name: true, pushName: true, phone: true } } },
  })
  return rows
    .filter((r) => r.scheduledAt.getTime() + (r.durationMinutes || DEFAULT_CALL_MINUTES) * 60000 > startMs)
    .map((r) => ({
      lembreteId: r.id,
      contato: contactLabel(r.contact),
      inicio: r.scheduledAt.toISOString(),
      duracao_minutos: r.durationMinutes || DEFAULT_CALL_MINUTES,
    }))
}

async function requireReminder(userId, args) {
  const id = str(args.lembrete_id || args.id)
  if (!id) throw adminError("Informe lembrete_id (veja listar_lembretes).")
  const r = await prisma.crmContactReminder.findFirst({
    where: { id, userId },
    include: { contact: { select: { id: true, name: true, pushName: true, phone: true } } },
  })
  if (!r) throw adminError("Lembrete não encontrado.")
  return r
}

/** Usado por criar_lembrete quando tipo=call: checa conflito e grava kind/durationMinutes. */
async function criarLembreteLigacao(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const convo = await requireConversation(userId, args)
    const when = parseDateArg(args.quando)
    if (!when) throw adminError("quando inválido (use ISO).")
    const durationMinutes = parseDuration(args.duracao_minutos) || DEFAULT_CALL_MINUTES
    const conflito = await findCallConflicts(userId, { start: when, durationMinutes })
    if (conflito.length) return { erro: "Conflito com outra ligação agendada.", conflito }
    let io = null
    try {
      io = require("../mcp/deps").getMcpCrmDeps().io || null
    } catch {
      io = null
    }
    const result = await createContactReminder(prisma, io, {
      userId,
      contactId: convo.contactId,
      scheduledAt: when.toISOString(),
      note: args.nota || "Ligação",
    })
    if (result?.error) return { erro: result.message || result.error }
    const reminderId = result.reminder?.id
    if (!reminderId) return { erro: "Falha ao criar lembrete." }
    const updated = await prisma.crmContactReminder.update({
      where: { id: reminderId },
      data: { kind: "call", durationMinutes },
    })
    const changeId = await recordChange(prisma, {
      orgId,
      entidade: "reminder",
      entidadeId: updated.id,
      acao: "criar",
      depois: reminderSnapshot(updated),
    })
    return { ok: true, lembreteId: updated.id, tipo: "call", inicio: updated.scheduledAt.toISOString(), duracao_minutos: durationMinutes, changeId }
  })
}

async function editarLembrete(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const r = await requireReminder(userId, args)
    const data = {}
    if (args.quando != null) {
      const when = parseDateArg(args.quando)
      if (!when) throw adminError("quando inválido (use ISO).")
      if (when.getTime() < Date.now() - 60000) throw adminError("O lembrete precisa ser no futuro.")
      data.scheduledAt = when
      data.triggeredAt = null
      data.dismissedAt = null
    }
    if (args.nota != null) data.note = String(args.nota).trim().slice(0, 500) || null
    if (args.tipo != null) {
      const tipo = str(args.tipo).toLowerCase()
      if (!["reminder", "call"].includes(tipo)) throw adminError("tipo deve ser reminder ou call.")
      data.kind = tipo
    }
    if (args.duracao_minutos != null) data.durationMinutes = parseDuration(args.duracao_minutos)
    if (!Object.keys(data).length) throw adminError("Informe quando, nota, tipo e/ou duracao_minutos.")
    const next = { ...r, ...data }
    if (next.kind === "call" && next.status === "pending") {
      const conflito = await findCallConflicts(userId, {
        start: next.scheduledAt,
        durationMinutes: next.durationMinutes || DEFAULT_CALL_MINUTES,
        excludeId: r.id,
      })
      if (conflito.length) return { erro: "Conflito com outra ligação agendada.", conflito }
    }
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: reminderSnapshot(r),
      estadoProposto: reminderSnapshot(next),
      impacto: { contato: contactLabel(r.contact) },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.crmContactReminder.update({ where: { id: r.id }, data })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "reminder",
            entidadeId: r.id,
            acao: "editar",
            antes: reminderSnapshot(r),
            depois: reminderSnapshot(updated),
          })
          return { lembreteId: r.id, changeId }
        }),
    })
  })
}

async function setReminderStatus(userId, args, status, acao) {
  return withAdminGate(userId, async ({ orgId }) => {
    const r = await requireReminder(userId, args)
    if (r.status === status) return { aviso: `Lembrete já está ${status}.`, lembreteId: r.id }
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: reminderSnapshot(r),
      estadoProposto: reminderSnapshot({ ...r, status }),
      impacto: { contato: contactLabel(r.contact), quando: r.scheduledAt.toISOString() },
      apply: async () =>
        prisma.$transaction(async (tx) => {
          const updated = await tx.crmContactReminder.update({
            where: { id: r.id },
            data: { status, ...(status === "done" ? { dismissedAt: new Date() } : {}) },
          })
          const changeId = await recordChange(tx, {
            orgId,
            entidade: "reminder",
            entidadeId: r.id,
            acao,
            antes: reminderSnapshot(r),
            depois: reminderSnapshot(updated),
          })
          return { lembreteId: r.id, status, changeId }
        }),
    })
  })
}

const concluirLembrete = (userId, args = {}) => setReminderStatus(userId, args, "done", "concluir")
const excluirLembrete = (userId, args = {}) => setReminderStatus(userId, args, "cancelled", "excluir")

// ------------------------------------------------------------------ H: vendas / orçamentos

async function metaReadiness(userId, kind) {
  try {
    const { integration } = await resolveMetaIntegrationForTracking(prisma, userId)
    const flag = kind === "quote" ? integration?.sendQuotes : integration?.sendPurchases
    if (!integration?.enabled || !flag) return { ativo: false, motivo: "integração Meta desativada para este evento" }
    if (!integration.pixelId || !integration.accessToken) return { ativo: false, motivo: "pixel/token não configurados" }
    return { ativo: true }
  } catch (err) {
    return { ativo: false, motivo: `não foi possível verificar (${String(err?.message || err).slice(0, 80)})` }
  }
}

function parseAmount(v) {
  const n = Math.round(Number(String(v ?? "").replace(",", ".")) * 100) / 100
  if (!Number.isFinite(n) || n <= 0) throw adminError("valor inválido (número > 0).")
  return n
}

async function registrarOrcamento(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const convo = await requireConversation(userId, args)
    const valor = parseAmount(args.valor)
    const descricao = str(args.descricao || args.description).slice(0, 500) || null
    const contact = await prisma.crmContact.findFirst({ where: { id: convo.contactId, userId } })
    const meta = await metaReadiness(userId, "quote")
    const capi = contact.quoteEventSentAt
      ? `NÃO dispara: Quote já enviado para este contato em ${contact.quoteEventSentAt.toISOString()} (idempotente por contato).`
      : meta.ativo
        ? "SIM: dispara evento Quote na Meta (CAPI)."
        : `NÃO dispara: ${meta.motivo}.`
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { orcamento: contact.customFields?.quote || null },
      estadoProposto: {
        orcamento: { amount: valor, currency: "BRL", ...(descricao ? { description: descricao } : {}) },
        tag: QUOTE_TAG_NAME,
      },
      impacto: {
        contato: contactLabel(contact),
        telefone: contact.phone || null,
        capi_quote: capi,
        fluxos_tag_added: "não disparados via MCP",
      },
      apply: async () => {
        const result = await saveContactQuote(prisma, null, {
          userId,
          contactId: contact.id,
          amount: valor,
          actorUserId: userId,
          actorName: ACTOR_NAME,
        })
        if (result?.error) throw adminError(result.message || result.error)
        if (descricao) {
          const fresh = await prisma.crmContact.findUnique({ where: { id: contact.id }, select: { customFields: true } })
          const custom =
            fresh?.customFields && typeof fresh.customFields === "object" && !Array.isArray(fresh.customFields)
              ? { ...fresh.customFields }
              : {}
          custom.quote = { ...(custom.quote && typeof custom.quote === "object" ? custom.quote : {}), description: descricao }
          await prisma.crmContact.update({ where: { id: contact.id }, data: { customFields: custom } })
        }
        const changeId = await recordChange(prisma, {
          orgId,
          entidade: "quote",
          entidadeId: contact.id,
          acao: "registrar",
          antes: { quote: contact.customFields?.quote || null },
          depois: { quote: { amount: valor, description: descricao }, tracking: result.tracking || null },
        })
        return { contatoId: contact.id, valor, descricao, tracking: result.tracking || null, changeId }
      },
    })
  })
}

async function registrarVenda(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const convo = await requireConversation(userId, args)
    const valor = parseAmount(args.valor)
    const avisos = []
    let customerType = normalizeCustomerType(args.tipo_cliente)
    if (args.tipo_cliente && !customerType) throw adminError("tipo_cliente deve ser new (novo) ou returning (antigo).")
    if (!customerType) {
      customerType = "new"
      avisos.push('tipo_cliente não informado — usando "new" (cliente novo).')
    }
    const moveToClosed = args.mover_para_fechado !== false
    const contact = await prisma.crmContact.findFirst({ where: { id: convo.contactId, userId } })
    const meta = await metaReadiness(userId, "purchase")
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: { ultima_venda: contact.customFields?.purchase || null },
      estadoProposto: {
        venda: { amount: valor, ticket: str(args.ticket) || null, customerType },
        tag: PURCHASE_TAG_NAME,
        mover_para_etapa_de_compra: moveToClosed,
      },
      impacto: {
        contato: contactLabel(contact),
        telefone: contact.phone || null,
        capi_purchase: meta.ativo
          ? "SIM: cada venda dispara 1 evento Purchase na Meta (CAPI), event_time = agora."
          : `NÃO dispara: ${meta.motivo}.`,
        fluxos_tag_added: "não disparados via MCP",
      },
      avisos,
      apply: async () => {
        const result = await confirmContactPurchase(prisma, null, {
          userId,
          contactId: contact.id,
          amount: valor,
          ticket: str(args.ticket) || null,
          customerType,
          moveToClosed,
          actorUserId: userId,
          actorName: ACTOR_NAME,
        })
        if (result?.error) throw adminError(result.message || result.error)
        const activity = await prisma.crmContactActivity.findFirst({
          where: { contactId: contact.id, userId, type: "purchase_confirmed" },
          orderBy: { createdAt: "desc" },
        })
        const changeId = await recordChange(prisma, {
          orgId,
          entidade: "sale",
          entidadeId: activity?.id || contact.id,
          acao: "registrar",
          depois: { activity, tracking: result.tracking || null },
        })
        return { vendaId: activity?.id || null, valor, tracking: result.tracking || null, changeId }
      },
    })
  })
}

async function requireSaleActivity(userId, args) {
  const id = str(args.venda_id || args.id)
  if (!id) throw adminError("Informe venda_id (id da atividade; veja listar_vendas).")
  const row = await prisma.crmContactActivity.findFirst({
    where: { id, userId, type: { in: ["purchase_confirmed", "quote_saved"] } },
    include: { contact: { select: { id: true, name: true, pushName: true, phone: true, quoteEventSentAt: true } } },
  })
  if (!row) throw adminError("Venda/orçamento não encontrado.")
  return row
}

function saleMetaStatus(row) {
  const payload = isPlainObject(row.payload) ? row.payload : {}
  if (row.type === "purchase_confirmed") {
    return payload.metaPurchaseSentAt
      ? `Purchase JÁ enviado à Meta em ${payload.metaPurchaseSentAt} com o valor antigo — esta operação NÃO reenvia nem corrige o evento.`
      : "Purchase desta venda não consta como enviado — esta operação não dispara CAPI."
  }
  return row.contact?.quoteEventSentAt
    ? `Quote JÁ enviado à Meta em ${row.contact.quoteEventSentAt.toISOString()} — não é reenviado.`
    : "Esta operação não dispara Quote."
}

function activitySnapshot(row) {
  return sanitizeSnapshot({ id: row.id, contactId: row.contactId, type: row.type, payload: row.payload, createdAt: row.createdAt })
}

async function editarVenda(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const row = await requireSaleActivity(userId, args)
    const patch = {}
    if (args.valor != null) patch.amount = parseAmount(args.valor)
    if (args.ticket !== undefined) patch.ticket = args.ticket
    if (args.tipo_cliente !== undefined) {
      if (!normalizeCustomerType(args.tipo_cliente)) throw adminError("tipo_cliente deve ser new ou returning.")
      patch.customerType = args.tipo_cliente
    }
    if (args.data != null) {
      const d = parseDateArg(args.data)
      if (!d) throw adminError("data inválida.")
      patch.at = d.toISOString()
    }
    if (!Object.keys(patch).length) throw adminError("Informe valor, ticket, tipo_cliente e/ou data.")
    const payload = isPlainObject(row.payload) ? row.payload : {}
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: activitySnapshot(row),
      estadoProposto: activitySnapshot({
        ...row,
        payload: {
          ...payload,
          ...(patch.amount != null ? { amount: patch.amount } : {}),
          ...(patch.ticket !== undefined ? { ticket: patch.ticket || null } : {}),
          ...(patch.customerType ? { customerType: patch.customerType } : {}),
        },
        createdAt: patch.at || row.createdAt,
      }),
      impacto: { contato: contactLabel(row.contact), capi: saleMetaStatus(row) },
      apply: async () => {
        const result = await updateContactActivity(prisma, null, {
          userId,
          contactId: row.contactId,
          activityId: row.id,
          amount: patch.amount,
          ticket: patch.ticket,
          customerType: patch.customerType,
          at: patch.at,
          actorUserId: userId,
          actorName: ACTOR_NAME,
        })
        if (result?.error) throw adminError(result.message || result.error)
        const after = await prisma.crmContactActivity.findUnique({ where: { id: row.id } })
        const changeId = await recordChange(prisma, {
          orgId,
          entidade: "sale",
          entidadeId: row.id,
          acao: "editar",
          antes: activitySnapshot(row),
          depois: after ? activitySnapshot(after) : null,
        })
        return { vendaId: row.id, changeId }
      },
    })
  })
}

async function excluirVenda(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const row = await requireSaleActivity(userId, args)
    return previewOrApply({
      confirmar: yes(args.confirmar),
      estadoAtual: activitySnapshot(row),
      estadoProposto: null,
      impacto: {
        contato: contactLabel(row.contact),
        tipo: row.type === "purchase_confirmed" ? "venda" : "orçamento",
        capi: saleMetaStatus(row),
        desfazer: "NÃO suportado — exclusão definitiva da atividade.",
      },
      apply: async () => {
        const result = await deleteContactActivity(prisma, userId, row.contactId, row.id)
        if (result?.error) throw adminError(result.message || result.error)
        const changeId = await recordChange(prisma, {
          orgId,
          entidade: "sale",
          entidadeId: row.id,
          acao: "excluir",
          antes: activitySnapshot(row),
        })
        return { excluida: row.id, changeId }
      },
    })
  })
}

// ------------------------------------------------------------------ I: métricas

async function metricasFluxos(userId, args = {}) {
  return withAdminGate(userId, async () => {
    const ate = args.ate ? parseDateArg(String(args.ate).length === 10 ? `${args.ate}T23:59:59.999-03:00` : args.ate) : new Date()
    const desde = args.desde ? parseDateArg(args.desde) : new Date(Date.now() - 30 * 86400000)
    if (!desde || !ate) throw adminError("desde/ate inválidos (YYYY-MM-DD ou ISO).")
    if (ate < desde) throw adminError("ate deve ser >= desde.")
    const flowFilter = str(args.fluxo_id)

    const rows = await prisma.$queryRaw`
      SELECT
        m."flowId" AS "flowId",
        m."actionIndex" AS "actionIndex",
        m."variantIndex" AS "variantIndex",
        COUNT(*)::int AS enviados,
        COUNT(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM "CrmMessage" cm
          WHERE cm."conversationId" = m."conversationId"
            AND cm."fromMe" = false
            AND cm."source" NOT IN ('flow', 'ai', 'import')
            AND cm."timestamp" > m."sentAt"
            AND cm."timestamp" <= m."sentAt" + interval '24 hours'
            AND NOT (
              cm."timestamp" <= m."sentAt" + (${AUTO_REPLY_WINDOW_MS}::int * interval '1 millisecond')
              AND COALESCE(cm.body, '') ~* ${AUTO_REPLY_SQL_RE}
            )
        ))::int AS responderam_24h,
        ROUND(AVG(
          EXTRACT(EPOCH FROM (
            (SELECT MIN(cm."timestamp") FROM "CrmMessage" cm
             WHERE cm."conversationId" = m."conversationId"
               AND cm."fromMe" = false
               AND cm."source" NOT IN ('flow', 'ai', 'import')
               AND cm."timestamp" > m."sentAt"
               AND cm."timestamp" <= m."sentAt" + interval '24 hours'
               AND NOT (
                 cm."timestamp" <= m."sentAt" + (${AUTO_REPLY_WINDOW_MS}::int * interval '1 millisecond')
                 AND COALESCE(cm.body, '') ~* ${AUTO_REPLY_SQL_RE}
               ))
            - m."sentAt"
          ))
        ) FILTER (WHERE EXISTS (
          SELECT 1 FROM "CrmMessage" cm
          WHERE cm."conversationId" = m."conversationId"
            AND cm."fromMe" = false
            AND cm."source" NOT IN ('flow', 'ai', 'import')
            AND cm."timestamp" > m."sentAt"
            AND cm."timestamp" <= m."sentAt" + interval '24 hours'
            AND NOT (
              cm."timestamp" <= m."sentAt" + (${AUTO_REPLY_WINDOW_MS}::int * interval '1 millisecond')
              AND COALESCE(cm.body, '') ~* ${AUTO_REPLY_SQL_RE}
            )
        )))::int AS latencia_media_sec,
        COUNT(*) FILTER (WHERE m."contactId" IS NOT NULL AND EXISTS (
          SELECT 1 FROM "CrmContactActivity" a
          WHERE a."contactId" = m."contactId"
            AND a."type" = 'stage_changed'
            AND a."createdAt" > m."sentAt"
            AND a."createdAt" <= m."sentAt" + interval '7 days'
            AND COALESCE(a."payload"->>'source', '') <> 'flow'
        ))::int AS avancaram_etapa,
        COUNT(*) FILTER (WHERE m."stageBeforeId" IS DISTINCT FROM m."stageAfterId"
          AND m."stageAfterId" IS NOT NULL)::int AS mudaram_etapa_no_envio
      FROM "CrmFlowSendMetric" m
      WHERE m."userId" = ${userId}
        AND m."sentAt" >= ${desde}
        AND m."sentAt" <= ${ate}
        AND (${flowFilter || null}::text IS NULL OR m."flowId" = ${flowFilter || null})
      GROUP BY m."flowId", m."actionIndex", m."variantIndex"
      ORDER BY m."flowId", m."actionIndex", m."variantIndex"
    `
    const discarded = await prisma.crmDelivery.groupBy({
      by: ["sourceId"],
      where: {
        userId,
        kind: "flow",
        status: { in: ["cancelled", "failed"] },
        createdAt: { gte: desde, lte: ate },
        ...(flowFilter ? { sourceId: flowFilter } : {}),
      },
      _count: { _all: true },
    })
    const discardedBy = new Map(discarded.map((d) => [d.sourceId, d._count._all]))
    const flowIds = [...new Set([...rows.map((r) => r.flowId), ...discardedBy.keys()].filter(Boolean))]
    const flows = flowIds.length
      ? await prisma.crmFlow.findMany({ where: { id: { in: flowIds }, userId } })
      : []
    const flowById = new Map(flows.map((f) => [f.id, f]))
    const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null)

    const byFlow = new Map()
    for (const r of rows) {
      const flow = flowById.get(r.flowId)
      if (!byFlow.has(r.flowId)) {
        byFlow.set(r.flowId, {
          fluxoId: r.flowId,
          nome: flow?.name || "(fluxo removido)",
          status: flow ? (flow.deletedAt ? "excluido" : flow.enabled ? "ativo" : "pausado") : "removido",
          descartados: discardedBy.get(r.flowId) || 0,
          variantes: [],
        })
      }
      const action = Array.isArray(flow?.actions) ? flow.actions[r.actionIndex] : null
      const textos = action ? collectMessageBodies(action) : []
      const enviados = Number(r.enviados) || 0
      byFlow.get(r.flowId).variantes.push({
        acao: Number(r.actionIndex),
        variante: Number(r.variantIndex),
        texto: textos[Number(r.variantIndex)] ? textos[Number(r.variantIndex)].slice(0, 140) : null,
        enviados,
        responderam_24h: Number(r.responderam_24h) || 0,
        responderam_24h_pct: pct(Number(r.responderam_24h) || 0, enviados),
        latencia_media_sec: r.latencia_media_sec != null ? Number(r.latencia_media_sec) : null,
        avancaram_etapa_pct: pct(Number(r.avancaram_etapa) || 0, enviados),
        mudaram_etapa_no_envio: Number(r.mudaram_etapa_no_envio) || 0,
      })
    }
    for (const [flowId, n] of discardedBy) {
      if (byFlow.has(flowId)) continue
      const flow = flowById.get(flowId)
      byFlow.set(flowId, { fluxoId: flowId, nome: flow?.name || "(fluxo removido)", descartados: n, variantes: [] })
    }
    return {
      periodo: { desde: desde.toISOString(), ate: ate.toISOString() },
      definicoes: {
        enviados: "mensagens de fluxo enfileiradas (produção; testes não contam)",
        responderam_24h:
          "qtd com mensagem real do lead em até 24h após o envio (exclui auto-resposta/ausência WA <15s)",
        responderam_24h_pct: "% com mensagem real do lead em até 24h após o envio",
        latencia_media_sec: "tempo médio (s) até a 1ª resposta do lead (só quem respondeu em 24h)",
        avancaram_etapa_pct: "% que mudaram de etapa em até 7 dias (exceto movimentos do próprio fluxo)",
        mudaram_etapa_no_envio: "envios em que stageBefore ≠ stageAfter no momento do run",
        descartados: "envios do fluxo cancelados/falhos no período (nível fluxo)",
        variantIndex: "índice A/B persistido em CrmDelivery + CrmFlowRun + CrmFlowSendMetric",
      },
      fluxos: [...byFlow.values()],
      observacao: rows.length ? undefined : "Sem envios registrados no período (métricas começam a contar após este deploy).",
    }
  })
}

// ------------------------------------------------------------------ registro

const ADMIN_HANDLERS = {
  historico_alteracoes: historicoAlteracoes,
  desfazer_alteracao: desfazerAlteracao,
  obter_fluxo: obterFluxo,
  criar_fluxo: criarFluxo,
  editar_fluxo: editarFluxo,
  duplicar_fluxo: duplicarFluxo,
  ativar_fluxo: ativarFluxo,
  pausar_fluxo: pausarFluxo,
  excluir_fluxo: excluirFluxo,
  testar_fluxo: testarFluxo,
  criar_tag: criarTag,
  renomear_tag: renomearTag,
  mesclar_tags: mesclarTags,
  excluir_tag: excluirTag,
  aplicar_tag_em_lote: aplicarTagEmLote,
  remover_tag_em_lote: removerTagEmLote,
  criar_etapa: criarEtapa,
  renomear_etapa: renomearEtapa,
  reordenar_etapas: reordenarEtapas,
  excluir_etapa: excluirEtapa,
  mover_etapa_em_lote: moverEtapaEmLote,
  listar_atalhos: listarAtalhos,
  criar_atalho: criarAtalho,
  editar_atalho: editarAtalho,
  excluir_atalho: excluirAtalho,
  listar_etiquetas_whatsapp: listarEtiquetasWhatsapp,
  vincular_etiqueta: vincularEtiqueta,
  sincronizar_etiquetas: sincronizarEtiquetas,
  editar_contato: editarContato,
  listar_campos_personalizados: listarCamposPersonalizados,
  criar_campo_personalizado: criarCampoPersonalizado,
  definir_campo: definirCampo,
  editar_lembrete: editarLembrete,
  concluir_lembrete: concluirLembrete,
  excluir_lembrete: excluirLembrete,
  registrar_orcamento: registrarOrcamento,
  registrar_venda: registrarVenda,
  editar_venda: editarVenda,
  excluir_venda: excluirVenda,
  metricas_fluxos: metricasFluxos,
}

const ADMIN_TOOL_NAMES = Object.freeze(Object.keys(ADMIN_HANDLERS))

function getAdminToolHandlers() {
  return { ...ADMIN_HANDLERS }
}

module.exports = {
  ADMIN_TOOL_NAMES,
  getAdminToolHandlers,
  MAX_BATCH,
  ...ADMIN_HANDLERS,
  historicoAlteracoes,
  desfazerAlteracao,
  obterFluxo,
  criarFluxo,
  editarFluxo,
  duplicarFluxo,
  ativarFluxo,
  pausarFluxo,
  excluirFluxo,
  testarFluxo,
  criarTag,
  renomearTag,
  mesclarTags,
  excluirTag,
  aplicarTagEmLote,
  removerTagEmLote,
  criarEtapa,
  renomearEtapa,
  reordenarEtapas,
  excluirEtapa,
  moverEtapaEmLote,
  listarAtalhos,
  criarAtalho,
  editarAtalho,
  excluirAtalho,
  listarEtiquetasWhatsapp,
  vincularEtiqueta,
  sincronizarEtiquetas,
  editarContato,
  listarCamposPersonalizados,
  criarCampoPersonalizado,
  definirCampo,
  criarLembreteLigacao,
  editarLembrete,
  concluirLembrete,
  excluirLembrete,
  registrarOrcamento,
  registrarVenda,
  editarVenda,
  excluirVenda,
  metricasFluxos,
  validateFlowDraft,
  mapFlowRefs,
  findCallConflicts,
}

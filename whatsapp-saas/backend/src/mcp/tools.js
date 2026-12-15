const { Prisma } = require("@prisma/client")
const quadrosLib = require("../lib/crmQuadros")
const { prisma } = require("../lib/prisma")
const {
  CONVERSATION_INCLUDE,
  formatContactRow,
  formatConversationRow,
  formatMessageRow,
  normalizeMessageMediaKind,
} = require("../lib/crmCore")
const { noReplyCandidateWhere } = require("../lib/crmFlows")
const { buildConversationSearchClauses } = require("../lib/participantIdentity")
const {
  extractAudioDurationSec,
  findTranscriptsByMessageIds,
} = require("../lib/mcpAudioTranscript")

const MAX_LIMIT = 100
const DEFAULT_LIMIT = 30
const EXPORT_MAX_LIMIT = 500
const EXPORT_DEFAULT_LIMIT = 100

function clampLimit(value, fallback = DEFAULT_LIMIT) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)))
}

function clampExportLimit(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return EXPORT_DEFAULT_LIMIT
  return Math.min(EXPORT_MAX_LIMIT, Math.max(1, Math.floor(n)))
}

function parseOptionalDate(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

function previewLeadBody(body, type) {
  const text = String(body || "").trim()
  if (text) return text.slice(0, 150)
  const kind = normalizeMessageMediaKind(type)
  if (kind === "audio") return "[audio]"
  if (kind === "image") return "[imagem]"
  if (kind === "video") return "[video]"
  if (kind === "document") return "[documento]"
  return ""
}

function baseConversationWhere(userId) {
  return {
    userId,
    status: { not: "archived" },
    NOT: { remoteJid: { endsWith: "@g.us" } },
    contact: { archived: false },
  }
}

function conversationInclude() {
  return {
    contact: CONVERSATION_INCLUDE.contact,
    kanbanStage: true,
  }
}

function contactDisplayName(contact) {
  const row = formatContactRow(contact)
  return row?.name || contact?.phone || contact?.remoteJid || "Sem nome"
}

function messageTextForMcp(msg) {
  const row = formatMessageRow(msg)
  if (!row) return ""
  if (row.deleted) return "[apagada]"
  if (row.body && String(row.body).trim()) return String(row.body).trim()
  if (row.mediaKind === "audio") return "[audio]"
  if (row.mediaKind === "image") return "[imagem]"
  if (row.mediaKind === "video") return "[video]"
  if (row.mediaKind === "document") return "[documento]"
  return row.type ? `[${row.type}]` : ""
}

function summarizeConversation(row) {
  const contact = formatContactRow(row.contact)
  return {
    conversationId: row.id,
    nome: contact?.name || contactDisplayName(row.contact),
    telefone: contact?.phone || null,
    instagram: contact?.instagram || null,
    archived: Boolean(contact?.archived),
    etapa: row.kanbanStage?.name || null,
    etapaId: row.kanbanStageId || null,
    tags: (contact?.tags || []).map((t) => t.name),
    ultimaMensagem: {
      previa: row.lastMessagePreview || "",
      data: row.lastMessageAt ? new Date(row.lastMessageAt).toISOString() : null,
      de: row.lastMessageFromMe ? "eu" : "lead",
    },
    status: row.status,
    unreadCount: row.unreadCount || 0,
  }
}

async function resolveTagId(userId, tagName) {
  if (!tagName) return null
  const name = String(tagName).trim()
  if (!name) return null
  const tag = await prisma.crmTag.findFirst({
    where: { userId, name: { equals: name, mode: "insensitive" } },
    select: { id: true, name: true },
  })
  return tag
}

/**
 * Etapa por nome. Quadros: sem `quadro` resolve no quadro padrão (conta com 1 quadro = igual a antes);
 * com `quadro` (nome ou id) resolve só nele. Quadro inexistente → null.
 */
async function resolveStageId(userId, stageName, quadro = null) {
  if (!stageName) return null
  const name = String(stageName).trim()
  if (!name) return null
  const extra = { name: { equals: name, mode: "insensitive" } }
  let where = quadrosLib.defaultBoardStageWhere(userId, extra)
  if (quadro != null && String(quadro).trim()) {
    const rb = await quadrosLib.resolveBoard(prisma, userId, String(quadro))
    if (!rb.ok) return null
    if (rb.board) where = quadrosLib.boardStageWhere(rb.board, extra)
  }
  const stage = await prisma.crmKanbanStage.findFirst({
    where,
    select: { id: true, name: true },
  })
  return stage
}

/** Quadros da conta para o MCP (só leitura). Sem quadros cadastrados → um "Principal" implícito. */
async function listarQuadros(userId) {
  const habilitado = await quadrosLib.isQuadrosEnabled(prisma, userId)
  // Quadro da empresa em que a conta está fora da equipe não é dela: não aparece (igual ao Kanban).
  const boards = (await quadrosLib.listQuadros(prisma, userId, { incluirArquivados: true })).filter((b) => b.naEquipe !== false)
  if (!boards.length) {
    return { habilitado, quadros: [{ id: null, nome: quadrosLib.PRINCIPAL_NOME, padrao: true, entradaDeLeads: true, arquivado: false, implicito: true }] }
  }
  const quadros = []
  for (const b of boards) {
    const [etapas, contatos] = await Promise.all([
      prisma.crmKanbanStage.findMany({ where: quadrosLib.boardStageWhere(b), orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
      quadrosLib.countConversationsInBoard(prisma, b),
    ])
    quadros.push({
      id: b.id,
      nome: b.nome,
      ordem: b.ordem,
      padrao: b.padrao,
      entradaDeLeads: b.entradaDeLeads,
      arquivado: b.arquivado,
      contatos,
      etapas: etapas.map((e) => ({ id: e.id, nome: e.name })),
    })
  }
  return { habilitado, quadros }
}

async function buscarContatos(userId, args = {}) {
  const where = baseConversationWhere(userId)
  const limit = clampLimit(args.limite)

  if (args.tag) {
    const tag = await resolveTagId(userId, args.tag)
    if (!tag) return { total: 0, contatos: [], aviso: `Tag não encontrada: ${args.tag}` }
    where.contact = { ...(where.contact || {}), tags: { some: { tagId: tag.id } } }
  }

  if (args.etapa) {
    const stage = await resolveStageId(userId, args.etapa, args.quadro)
    if (!stage) return { total: 0, contatos: [], aviso: `Etapa não encontrada: ${args.etapa}` }
    where.kanbanStageId = stage.id
  }

  if (typeof args.respondeu === "boolean") {
    // respondeu=true → lead mandou a última mensagem
    where.lastMessageFromMe = !args.respondeu
  }

  if (args.ultima_mensagem_de === "eu") where.lastMessageFromMe = true
  if (args.ultima_mensagem_de === "lead") where.lastMessageFromMe = false

  if (args.parado_ha_horas != null && Number(args.parado_ha_horas) > 0) {
    const hours = Number(args.parado_ha_horas)
    const threshold = new Date(Date.now() - hours * 60 * 60 * 1000)
    Object.assign(where, noReplyCandidateWhere(userId, threshold))
    // noReplyCandidateWhere redefine userId/status/lastMessageFromMe — só reforça exclusão de grupo
    where.NOT = { remoteJid: { endsWith: "@g.us" } }
  }

  if (args.busca && String(args.busca).trim()) {
    const clauses = buildConversationSearchClauses(String(args.busca).trim())
    if (clauses?.length) where.OR = clauses
  }

  const [total, rows] = await prisma.$transaction([
    prisma.crmConversation.count({ where }),
    prisma.crmConversation.findMany({
      where,
      include: conversationInclude(),
      orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      take: limit,
    }),
  ])

  return {
    total,
    retornados: rows.length,
    contatos: rows.map(summarizeConversation),
  }
}

async function findConversationByIdOrPhone(userId, { conversationId, telefone }) {
  if (conversationId) {
    return prisma.crmConversation.findFirst({
      where: {
        id: String(conversationId),
        userId,
        NOT: { remoteJid: { endsWith: "@g.us" } },
      },
      include: conversationInclude(),
    })
  }

  const digits = String(telefone || "").replace(/\D/g, "")
  if (!digits || digits.length < 8) return null

  const contact = await prisma.crmContact.findFirst({
    where: {
      userId,
      OR: [
        { phone: { contains: digits } },
        { remoteJid: { contains: digits } },
      ],
      NOT: { remoteJid: { endsWith: "@g.us" } },
    },
    orderBy: { updatedAt: "desc" },
  })
  if (!contact) return null

  return prisma.crmConversation.findFirst({
    where: {
      userId,
      contactId: contact.id,
      NOT: { remoteJid: { endsWith: "@g.us" } },
    },
    include: conversationInclude(),
  })
}

async function verConversa(userId, args = {}) {
  const convo = await findConversationByIdOrPhone(userId, {
    conversationId: args.conversation_id || args.conversationId,
    telefone: args.telefone,
  })
  if (!convo) {
    return { erro: "Conversa não encontrada para o id/telefone informado." }
  }

  const limit = clampLimit(args.limite, 50)
  const ordem = String(args.ordem || "recentes").toLowerCase() === "inicio" ? "inicio" : "recentes"
  const messageWhere = { conversationId: convo.id, userId }
  if (args.desde) {
    const since = new Date(args.desde)
    if (!Number.isNaN(since.getTime())) messageWhere.timestamp = { gte: since }
  }

  let messages
  if (ordem === "inicio") {
    messages = await prisma.crmMessage.findMany({
      where: messageWhere,
      orderBy: { timestamp: "asc" },
      take: limit,
    })
  } else {
    // Padrão: últimas N, devolvidas em ordem cronológica
    const latest = await prisma.crmMessage.findMany({
      where: messageWhere,
      orderBy: { timestamp: "desc" },
      take: limit,
    })
    messages = latest.reverse()
  }

  const audioIds = messages
    .filter((m) => normalizeMessageMediaKind(m.type) === "audio")
    .map((m) => m.id)
  const transcripts = await findTranscriptsByMessageIds(userId, audioIds)

  const contact = formatContactRow(convo.contact)
  return {
    conversationId: convo.id,
    contato: {
      nome: contact?.name || contactDisplayName(convo.contact),
      telefone: contact?.phone || null,
      instagram: contact?.instagram || null,
      archived: Boolean(contact?.archived),
      etapa: convo.kanbanStage?.name || null,
      tags: (contact?.tags || []).map((t) => t.name),
      notes: contact?.notes || "",
    },
    conversa: {
      status: convo.status,
      ultimaMensagemEm: convo.lastMessageAt ? new Date(convo.lastMessageAt).toISOString() : null,
      ultimaDe: convo.lastMessageFromMe ? "eu" : "lead",
    },
    ordem,
    mensagens: messages.map((m) => {
      const mediaKind = normalizeMessageMediaKind(m.type)
      const base = {
        data: m.timestamp ? m.timestamp.toISOString() : null,
        de: m.fromMe ? "eu" : "lead",
        texto: messageTextForMcp(m),
        tipo: m.type || "text",
      }
      if (mediaKind !== "audio") return base
      const cached = transcripts.get(m.id)
      return {
        ...base,
        messageId: m.id,
        duracaoSeg: extractAudioDurationSec(m) ?? cached?.durationSec ?? null,
        ...(cached?.text ? { transcricao: cached.text } : {}),
      }
    }),
  }
}

async function listarFluxos(userId) {
  const flows = await prisma.crmFlow.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: "desc" },
  })

  return {
    total: flows.length,
    fluxos: flows.map((flow) => ({
      id: flow.id,
      nome: flow.name,
      ativo: Boolean(flow.enabled),
      status: flow.enabled ? "ativo" : "pausado",
      gatilho: flow.trigger,
      condicoes: flow.conditions || [],
      acoes: (Array.isArray(flow.actions) ? flow.actions : []).map((action) => {
        if (!action || typeof action !== "object") return action
        if (!action.mediaBase64) return action
        const { mediaBase64, ...rest } = action
        return { ...rest, temMidia: true }
      }),
      cooldownHorasPorContato: flow.cooldownPerContactHours,
      quietHours: flow.quietHours || null,
      cancelIfHumanReplies: flow.cancelIfHumanReplies !== false,
    })),
  }
}

async function resumoFunil(userId, args = {}) {
  const hours = Number(args.parado_ha_horas != null ? args.parado_ha_horas : 24)
  const threshold = new Date(Date.now() - (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60 * 1000)

  // Quadros: sem `quadro` → quadro padrão (conta com 1 quadro = todas as etapas, igual a antes).
  let board = null
  if (args.quadro != null && String(args.quadro).trim()) {
    const rb = await quadrosLib.resolveBoard(prisma, userId, String(args.quadro), { permitirArquivado: true })
    if (!rb.ok) return { erro: rb.message }
    board = rb.board
  } else {
    board = await quadrosLib.getDefaultBoard(prisma, userId)
  }
  const stages = await prisma.crmKanbanStage.findMany({
    where: board ? quadrosLib.boardStageWhere(board) : { userId },
    orderBy: { sortOrder: "asc" },
    select: { id: true, name: true },
  })

  const porEtapa = []
  for (const stage of stages) {
    const count = await prisma.crmConversation.count({
      where: {
        ...baseConversationWhere(userId),
        kanbanStageId: stage.id,
      },
    })
    porEtapa.push({ etapa: stage.name, etapaId: stage.id, quantidade: count })
  }

  // "Sem etapa" pertence ao quadro de entrada.
  const semEtapa = !board || board.entradaDeLeads
    ? await prisma.crmConversation.count({ where: { ...baseConversationWhere(userId), kanbanStageId: null } })
    : 0
  if (semEtapa > 0) porEtapa.push({ etapa: "(sem etapa)", etapaId: null, quantidade: semEtapa })

  const tags = await prisma.crmTag.findMany({
    where: { userId },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  })
  const porTag = []
  for (const tag of tags) {
    const count = await prisma.crmConversation.count({
      where: {
        ...baseConversationWhere(userId),
        contact: { tags: { some: { tagId: tag.id } } },
      },
    })
    porTag.push({ tag: tag.name, tagId: tag.id, quantidade: count })
  }

  const stalledWhere = {
    ...noReplyCandidateWhere(userId, threshold),
    NOT: { remoteJid: { endsWith: "@g.us" } },
    status: { not: "archived" },
  }
  // Quem espera uma pessoa nossa não "parou de responder".
  const esperandoIds = await require("../lib/humanPending").openConversationIds(prisma, userId)
  if (esperandoIds.length) stalledWhere.id = { notIn: esperandoIds }
  const semResposta = await prisma.crmConversation.count({ where: stalledWhere })

  const out = {
    porEtapa,
    porTag,
    semRespostaHaHoras: {
      horas: Number.isFinite(hours) && hours > 0 ? hours : 24,
      quantidade: semResposta,
    },
    esperandoAGente: esperandoIds.length,
    totalAbertas: await prisma.crmConversation.count({ where: baseConversationWhere(userId) }),
  }
  // Campos novos só para conta com quadros ligados (saída antiga fica igual).
  if (await quadrosLib.isQuadrosEnabled(prisma, userId)) {
    out.quadro = board ? { id: board.id, nome: board.nome } : null
    out.quadros = (await quadrosLib.listQuadros(prisma, userId)).map((q) => ({ id: q.id, nome: q.nome, padrao: q.padrao, entradaDeLeads: q.entradaDeLeads }))
  }
  return out
}

async function listarEtapasETags(userId, args = {}) {
  // Quadros: sem `quadro` → quadro padrão (conta com 1 quadro = todas, igual a antes).
  let stageWhere = quadrosLib.defaultBoardStageWhere(userId)
  let board = null
  if (args.quadro != null && String(args.quadro).trim()) {
    const rb = await quadrosLib.resolveBoard(prisma, userId, String(args.quadro), { permitirArquivado: true })
    if (!rb.ok) return { erro: rb.message }
    board = rb.board
    if (board) stageWhere = quadrosLib.boardStageWhere(board)
  }
  const habilitado = await quadrosLib.isQuadrosEnabled(prisma, userId)
  const [etapas, tags] = await Promise.all([
    prisma.crmKanbanStage.findMany({
      where: stageWhere,
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, color: true, sortOrder: true, isDefault: true },
    }),
    prisma.crmTag.findMany({
      where: { userId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, color: true },
    }),
  ])
  if (!habilitado) return { etapas, tags }
  const quadros = (await quadrosLib.listQuadros(prisma, userId)).map((q) => ({ id: q.id, nome: q.nome, padrao: q.padrao, entradaDeLeads: q.entradaDeLeads }))
  return { quadro: board ? { id: board.id, nome: board.nome } : quadros.find((q) => q.padrao) || null, quadros, etapas, tags }
}

/** SQL: mensagem inbound "real" (texto/áudio), excluindo icebreakers típicos de anúncio. */
function sqlRealLeadMessagePredicate(alias = "m") {
  const a = alias
  return Prisma.sql`(
    ${Prisma.raw(`"${a}"`)}."fromMe" = false
    AND (
      ${Prisma.raw(`"${a}"`)}."type" ILIKE '%audio%'
      OR ${Prisma.raw(`"${a}"`)}."type" ILIKE '%ptt%'
      OR (
        NULLIF(BTRIM(COALESCE(${Prisma.raw(`"${a}"`)}.body, '')), '') IS NOT NULL
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'quero aumentar as vendas%'
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'vi o anúncio%'
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'vi o anuncio%'
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'vim pelo anúncio%'
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'vim pelo anuncio%'
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'tenho interesse no anúncio%'
        AND LOWER(BTRIM(${Prisma.raw(`"${a}"`)}.body)) NOT LIKE 'tenho interesse no anuncio%'
      )
    )
  )`
}

function parseExportFilters(args = {}) {
  const depoisDe = parseOptionalDate(args.depois_de || args.depoisDe)
  const antesDe = parseOptionalDate(args.antes_de || args.antesDe)
  const primeiraDepois = parseOptionalDate(args.primeira_msg_depois_de || args.primeiraMsgDepoisDe)
  const primeiraAntes = parseOptionalDate(args.primeira_msg_antes_de || args.primeiraMsgAntesDe)

  if ((args.depois_de || args.depoisDe) && !depoisDe) return { erro: "depois_de inválido (use ISO)." }
  if ((args.antes_de || args.antesDe) && !antesDe) return { erro: "antes_de inválido (use ISO)." }
  if ((args.primeira_msg_depois_de || args.primeiraMsgDepoisDe) && !primeiraDepois) {
    return { erro: "primeira_msg_depois_de inválido (use ISO)." }
  }
  if ((args.primeira_msg_antes_de || args.primeiraMsgAntesDe) && !primeiraAntes) {
    return { erro: "primeira_msg_antes_de inválido (use ISO)." }
  }

  let leadRespondeu = null
  if (typeof args.lead_respondeu === "boolean") leadRespondeu = args.lead_respondeu
  else if (typeof args.leadRespondeu === "boolean") leadRespondeu = args.leadRespondeu

  let minMsgs = null
  if (args.min_msgs_do_lead != null || args.minMsgsDoLead != null) {
    const n = Number(args.min_msgs_do_lead ?? args.minMsgsDoLead)
    if (!Number.isFinite(n) || n < 0) return { erro: "min_msgs_do_lead inválido." }
    minMsgs = Math.floor(n)
  }

  const modo = String(args.modo || "lista").toLowerCase() === "contagem" ? "contagem" : "lista"
  const incluirArquivados = Boolean(args.incluir_arquivados || args.incluirArquivados)
  const tag = args.tag ? String(args.tag).trim() : null
  const etapa = args.etapa ? String(args.etapa).trim() : null

  return {
    depoisDe,
    antesDe,
    primeiraDepois,
    primeiraAntes,
    leadRespondeu,
    minMsgs,
    modo,
    incluirArquivados,
    tag,
    etapa,
    tagId: null,
    stageId: null,
  }
}

/**
 * IDs de conversas 1:1 filtradas (createdAt + primeira_msg + resposta real do lead).
 * Ordenadas por createdAt desc.
 */
function sqlExportConvoWhere(userId, filters) {
  const includeArchived = Boolean(filters.incluirArquivados)
  return Prisma.sql`
      c."userId" = ${userId}
      AND (${includeArchived}::boolean = true OR c.status <> 'archived')
      AND (${includeArchived}::boolean = true OR COALESCE(ct.archived, false) = false)
      AND c."remoteJid" NOT LIKE '%@g.us'
      AND (${filters.depoisDe}::timestamptz IS NULL OR c."createdAt" >= ${filters.depoisDe})
      AND (${filters.antesDe}::timestamptz IS NULL OR c."createdAt" <= ${filters.antesDe})
      AND (${filters.tagId}::text IS NULL OR EXISTS (
        SELECT 1 FROM "CrmContactTag" ctag WHERE ctag."contactId" = ct.id AND ctag."tagId" = ${filters.tagId}
      ))
      AND (${filters.stageId}::text IS NULL OR c."kanbanStageId" = ${filters.stageId})
  `
}

async function resolveExportFilterIds(userId, filters) {
  const out = { ...filters }
  if (filters.tag) {
    const tag = await resolveTagId(userId, filters.tag)
    if (!tag) return { erro: `Tag não encontrada: ${filters.tag}` }
    out.tagId = tag.id
  }
  if (filters.etapa) {
    const stage = await resolveStageId(userId, filters.etapa)
    if (!stage) return { erro: `Etapa não encontrada: ${filters.etapa}` }
    out.stageId = stage.id
  }
  return out
}

async function queryExportConversationIds(userId, filters, { offset = 0, limite = null } = {}) {
  const realPred = sqlRealLeadMessagePredicate("m")
  const limitSql = limite != null ? Prisma.sql`LIMIT ${limite} OFFSET ${offset}` : Prisma.empty
  const whereSql = sqlExportConvoWhere(userId, filters)

  const rows = await prisma.$queryRaw`
    WITH convos AS (
      SELECT c.id, c."createdAt"
      FROM "CrmConversation" c
      INNER JOIN "CrmContact" ct ON ct.id = c."contactId"
      WHERE ${whereSql}
    ),
    first_msg AS (
      SELECT m."conversationId", MIN(m."timestamp") AS first_ts
      FROM "CrmMessage" m
      INNER JOIN convos c ON c.id = m."conversationId"
      WHERE m."userId" = ${userId}
      GROUP BY m."conversationId"
    ),
    lead_real AS (
      SELECT m."conversationId", COUNT(*)::int AS real_lead_msgs
      FROM "CrmMessage" m
      INNER JOIN convos c ON c.id = m."conversationId"
      WHERE m."userId" = ${userId}
        AND ${realPred}
      GROUP BY m."conversationId"
    ),
    filtered AS (
      SELECT c.id, c."createdAt", COALESCE(lr.real_lead_msgs, 0)::int AS real_lead_msgs
      FROM convos c
      LEFT JOIN first_msg fm ON fm."conversationId" = c.id
      LEFT JOIN lead_real lr ON lr."conversationId" = c.id
      WHERE (${filters.primeiraDepois}::timestamptz IS NULL OR fm.first_ts >= ${filters.primeiraDepois})
        AND (${filters.primeiraAntes}::timestamptz IS NULL OR fm.first_ts <= ${filters.primeiraAntes})
        AND (
          ${filters.primeiraDepois}::timestamptz IS NULL
          AND ${filters.primeiraAntes}::timestamptz IS NULL
          OR fm.first_ts IS NOT NULL
        )
        AND (
          ${filters.leadRespondeu}::boolean IS NULL
          OR (
            ${filters.leadRespondeu}::boolean = true AND COALESCE(lr.real_lead_msgs, 0) >= 1
          )
          OR (
            ${filters.leadRespondeu}::boolean = false AND COALESCE(lr.real_lead_msgs, 0) = 0
          )
        )
        AND (
          ${filters.minMsgs}::int IS NULL
          OR COALESCE(lr.real_lead_msgs, 0) >= ${filters.minMsgs}
        )
    )
    SELECT id, real_lead_msgs
    FROM filtered
    ORDER BY "createdAt" DESC, id DESC
    ${limitSql}
  `
  return rows || []
}

async function countExportConversationIds(userId, filters) {
  const realPred = sqlRealLeadMessagePredicate("m")
  const whereSql = sqlExportConvoWhere(userId, filters)
  const rows = await prisma.$queryRaw`
    WITH convos AS (
      SELECT c.id
      FROM "CrmConversation" c
      INNER JOIN "CrmContact" ct ON ct.id = c."contactId"
      WHERE ${whereSql}
    ),
    first_msg AS (
      SELECT m."conversationId", MIN(m."timestamp") AS first_ts
      FROM "CrmMessage" m
      INNER JOIN convos c ON c.id = m."conversationId"
      WHERE m."userId" = ${userId}
      GROUP BY m."conversationId"
    ),
    lead_real AS (
      SELECT m."conversationId", COUNT(*)::int AS real_lead_msgs
      FROM "CrmMessage" m
      INNER JOIN convos c ON c.id = m."conversationId"
      WHERE m."userId" = ${userId}
        AND ${realPred}
      GROUP BY m."conversationId"
    )
    SELECT COUNT(*)::int AS total
    FROM convos c
    LEFT JOIN first_msg fm ON fm."conversationId" = c.id
    LEFT JOIN lead_real lr ON lr."conversationId" = c.id
    WHERE (${filters.primeiraDepois}::timestamptz IS NULL OR fm.first_ts >= ${filters.primeiraDepois})
      AND (${filters.primeiraAntes}::timestamptz IS NULL OR fm.first_ts <= ${filters.primeiraAntes})
      AND (
        ${filters.primeiraDepois}::timestamptz IS NULL
        AND ${filters.primeiraAntes}::timestamptz IS NULL
        OR fm.first_ts IS NOT NULL
      )
      AND (
        ${filters.leadRespondeu}::boolean IS NULL
        OR (
          ${filters.leadRespondeu}::boolean = true AND COALESCE(lr.real_lead_msgs, 0) >= 1
        )
        OR (
          ${filters.leadRespondeu}::boolean = false AND COALESCE(lr.real_lead_msgs, 0) = 0
        )
      )
      AND (
        ${filters.minMsgs}::int IS NULL
        OR COALESCE(lr.real_lead_msgs, 0) >= ${filters.minMsgs}
      )
  `
  return Number(rows?.[0]?.total || 0)
}

async function exportarContatosContagem(userId, filters) {
  const realPred = sqlRealLeadMessagePredicate("m")
  const [aggRows, etapaRows, tagRows] = await Promise.all([
    prisma.$queryRaw`
      WITH convos AS (
        SELECT c.id, c."kanbanStageId"
        FROM "CrmConversation" c
        INNER JOIN "CrmContact" ct ON ct.id = c."contactId"
        WHERE c."userId" = ${userId}
          AND c.status <> 'archived'
          AND COALESCE(ct.archived, false) = false
          AND c."remoteJid" NOT LIKE '%@g.us'
          AND (${filters.depoisDe}::timestamptz IS NULL OR c."createdAt" >= ${filters.depoisDe})
          AND (${filters.antesDe}::timestamptz IS NULL OR c."createdAt" <= ${filters.antesDe})
      ),
      first_msg AS (
        SELECT m."conversationId", MIN(m."timestamp") AS first_ts
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
        GROUP BY m."conversationId"
      ),
      lead_real AS (
        SELECT m."conversationId", COUNT(*)::int AS real_lead_msgs
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
          AND ${realPred}
        GROUP BY m."conversationId"
      ),
      audio AS (
        SELECT DISTINCT m."conversationId"
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
          AND (m."type" ILIKE '%audio%' OR m."type" ILIKE '%ptt%')
      ),
      filtered AS (
        SELECT
          c.id,
          c."kanbanStageId",
          COALESCE(lr.real_lead_msgs, 0)::int AS real_lead_msgs,
          (a."conversationId" IS NOT NULL) AS com_audio
        FROM convos c
        LEFT JOIN first_msg fm ON fm."conversationId" = c.id
        LEFT JOIN lead_real lr ON lr."conversationId" = c.id
        LEFT JOIN audio a ON a."conversationId" = c.id
        WHERE (${filters.primeiraDepois}::timestamptz IS NULL OR fm.first_ts >= ${filters.primeiraDepois})
          AND (${filters.primeiraAntes}::timestamptz IS NULL OR fm.first_ts <= ${filters.primeiraAntes})
          AND (
            ${filters.primeiraDepois}::timestamptz IS NULL
            AND ${filters.primeiraAntes}::timestamptz IS NULL
            OR fm.first_ts IS NOT NULL
          )
          AND (
            ${filters.leadRespondeu}::boolean IS NULL
            OR (
              ${filters.leadRespondeu}::boolean = true AND COALESCE(lr.real_lead_msgs, 0) >= 1
            )
            OR (
              ${filters.leadRespondeu}::boolean = false AND COALESCE(lr.real_lead_msgs, 0) = 0
            )
          )
          AND (
            ${filters.minMsgs}::int IS NULL
            OR COALESCE(lr.real_lead_msgs, 0) >= ${filters.minMsgs}
          )
      )
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE real_lead_msgs = 0)::int AS nunca_responderam,
        COUNT(*) FILTER (WHERE real_lead_msgs = 1)::int AS responderam_1_msg,
        COUNT(*) FILTER (WHERE real_lead_msgs BETWEEN 2 AND 5)::int AS responderam_2_a_5,
        COUNT(*) FILTER (WHERE real_lead_msgs >= 6)::int AS responderam_6_mais,
        COUNT(*) FILTER (WHERE com_audio)::int AS com_audio
      FROM filtered
    `,
    prisma.$queryRaw`
      WITH convos AS (
        SELECT c.id, c."kanbanStageId"
        FROM "CrmConversation" c
        INNER JOIN "CrmContact" ct ON ct.id = c."contactId"
        WHERE c."userId" = ${userId}
          AND c.status <> 'archived'
          AND COALESCE(ct.archived, false) = false
          AND c."remoteJid" NOT LIKE '%@g.us'
          AND (${filters.depoisDe}::timestamptz IS NULL OR c."createdAt" >= ${filters.depoisDe})
          AND (${filters.antesDe}::timestamptz IS NULL OR c."createdAt" <= ${filters.antesDe})
      ),
      first_msg AS (
        SELECT m."conversationId", MIN(m."timestamp") AS first_ts
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
        GROUP BY m."conversationId"
      ),
      lead_real AS (
        SELECT m."conversationId", COUNT(*)::int AS real_lead_msgs
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
          AND ${realPred}
        GROUP BY m."conversationId"
      ),
      filtered AS (
        SELECT c.id, c."kanbanStageId"
        FROM convos c
        LEFT JOIN first_msg fm ON fm."conversationId" = c.id
        LEFT JOIN lead_real lr ON lr."conversationId" = c.id
        WHERE (${filters.primeiraDepois}::timestamptz IS NULL OR fm.first_ts >= ${filters.primeiraDepois})
          AND (${filters.primeiraAntes}::timestamptz IS NULL OR fm.first_ts <= ${filters.primeiraAntes})
          AND (
            ${filters.primeiraDepois}::timestamptz IS NULL
            AND ${filters.primeiraAntes}::timestamptz IS NULL
            OR fm.first_ts IS NOT NULL
          )
          AND (
            ${filters.leadRespondeu}::boolean IS NULL
            OR (
              ${filters.leadRespondeu}::boolean = true AND COALESCE(lr.real_lead_msgs, 0) >= 1
            )
            OR (
              ${filters.leadRespondeu}::boolean = false AND COALESCE(lr.real_lead_msgs, 0) = 0
            )
          )
          AND (
            ${filters.minMsgs}::int IS NULL
            OR COALESCE(lr.real_lead_msgs, 0) >= ${filters.minMsgs}
          )
      )
      SELECT COALESCE(s.name, '(sem etapa)') AS etapa, COUNT(*)::int AS quantidade
      FROM filtered f
      LEFT JOIN "CrmKanbanStage" s ON s.id = f."kanbanStageId"
      GROUP BY COALESCE(s.name, '(sem etapa)')
      ORDER BY quantidade DESC, etapa ASC
    `,
    prisma.$queryRaw`
      WITH convos AS (
        SELECT c.id, c."contactId"
        FROM "CrmConversation" c
        INNER JOIN "CrmContact" ct ON ct.id = c."contactId"
        WHERE c."userId" = ${userId}
          AND c.status <> 'archived'
          AND COALESCE(ct.archived, false) = false
          AND c."remoteJid" NOT LIKE '%@g.us'
          AND (${filters.depoisDe}::timestamptz IS NULL OR c."createdAt" >= ${filters.depoisDe})
          AND (${filters.antesDe}::timestamptz IS NULL OR c."createdAt" <= ${filters.antesDe})
      ),
      first_msg AS (
        SELECT m."conversationId", MIN(m."timestamp") AS first_ts
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
        GROUP BY m."conversationId"
      ),
      lead_real AS (
        SELECT m."conversationId", COUNT(*)::int AS real_lead_msgs
        FROM "CrmMessage" m
        INNER JOIN convos c ON c.id = m."conversationId"
        WHERE m."userId" = ${userId}
          AND ${realPred}
        GROUP BY m."conversationId"
      ),
      filtered AS (
        SELECT c.id, c."contactId"
        FROM convos c
        LEFT JOIN first_msg fm ON fm."conversationId" = c.id
        LEFT JOIN lead_real lr ON lr."conversationId" = c.id
        WHERE (${filters.primeiraDepois}::timestamptz IS NULL OR fm.first_ts >= ${filters.primeiraDepois})
          AND (${filters.primeiraAntes}::timestamptz IS NULL OR fm.first_ts <= ${filters.primeiraAntes})
          AND (
            ${filters.primeiraDepois}::timestamptz IS NULL
            AND ${filters.primeiraAntes}::timestamptz IS NULL
            OR fm.first_ts IS NOT NULL
          )
          AND (
            ${filters.leadRespondeu}::boolean IS NULL
            OR (
              ${filters.leadRespondeu}::boolean = true AND COALESCE(lr.real_lead_msgs, 0) >= 1
            )
            OR (
              ${filters.leadRespondeu}::boolean = false AND COALESCE(lr.real_lead_msgs, 0) = 0
            )
          )
          AND (
            ${filters.minMsgs}::int IS NULL
            OR COALESCE(lr.real_lead_msgs, 0) >= ${filters.minMsgs}
          )
      )
      SELECT t.name AS tag, COUNT(DISTINCT f.id)::int AS quantidade
      FROM filtered f
      INNER JOIN "CrmContactTag" ct ON ct."contactId" = f."contactId"
      INNER JOIN "CrmTag" t ON t.id = ct."tagId"
      GROUP BY t.name
      ORDER BY quantidade DESC, tag ASC
    `,
  ])

  const agg = aggRows?.[0] || {}
  return {
    modo: "contagem",
    total: Number(agg.total || 0),
    nunca_responderam: Number(agg.nunca_responderam || 0),
    responderam_1_msg: Number(agg.responderam_1_msg || 0),
    responderam_2_a_5: Number(agg.responderam_2_a_5 || 0),
    responderam_6_mais: Number(agg.responderam_6_mais || 0),
    com_audio: Number(agg.com_audio || 0),
    por_etapa: (etapaRows || []).map((r) => ({
      etapa: r.etapa,
      quantidade: Number(r.quantidade || 0),
    })),
    por_tag: (tagRows || []).map((r) => ({
      tag: r.tag,
      quantidade: Number(r.quantidade || 0),
    })),
  }
}

/**
 * Exportação compacta paginada de contatos 1:1 (somente leitura).
 * ultima_msg_do_lead_em ignora source=import (sincronização).
 */
function contactOrigemMeta(contact) {
  const cf =
    contact?.customFields && typeof contact.customFields === "object" && !Array.isArray(contact.customFields)
      ? contact.customFields
      : {}
  const importMeta = cf.import && typeof cf.import === "object" ? cf.import : {}
  const meta = cf.meta && typeof cf.meta === "object" ? cf.meta : {}
  const utm = meta.utm && typeof meta.utm === "object" ? meta.utm : {}
  const origem = importMeta.origem || cf.origem || meta.source || null
  const campanha = utm.campaign || utm.utm_campaign || meta.campaignName || meta.utmCampaign || null
  return {
    origem: origem ? String(origem) : null,
    campanha: campanha ? String(campanha) : null,
    ctwa: Boolean(meta.ctwaClid),
    fbclid: meta.fbclid ? String(meta.fbclid).slice(0, 24) : null,
  }
}

async function exportarContatos(userId, args = {}) {
  const parsed0 = parseExportFilters(args)
  if (parsed0.erro) return { erro: parsed0.erro }
  const parsed = await resolveExportFilterIds(userId, parsed0)
  if (parsed.erro) return { erro: parsed.erro }

  if (parsed.modo === "contagem") {
    return exportarContatosContagem(userId, parsed)
  }

  const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
  const limite = clampExportLimit(args.limite)

  const [total, idRows] = await Promise.all([
    countExportConversationIds(userId, parsed),
    queryExportConversationIds(userId, parsed, { offset, limite }),
  ])

  if (!idRows.length) {
    return {
      modo: "lista",
      total,
      offset,
      limite,
      proximo_offset: null,
      retornados: 0,
      contatos: [],
    }
  }

  const ids = idRows.map((r) => r.id)
  const idList = Prisma.join(ids)

  const [rows, totals, leadTotals, lastLeadRows, firstLeadRows, firstAnyRows, audioRows] = await Promise.all([
    prisma.crmConversation.findMany({
      where: { id: { in: ids }, userId },
      include: conversationInclude(),
    }),
    prisma.crmMessage.groupBy({
      by: ["conversationId"],
      where: { userId, conversationId: { in: ids } },
      _count: { _all: true },
    }),
    prisma.crmMessage.groupBy({
      by: ["conversationId"],
      where: { userId, conversationId: { in: ids }, fromMe: false },
      _count: { _all: true },
    }),
    prisma.$queryRaw`
      SELECT DISTINCT ON ("conversationId")
        "conversationId",
        "timestamp"
      FROM "CrmMessage"
      WHERE "userId" = ${userId}
        AND "conversationId" IN (${idList})
        AND "fromMe" = false
        AND "source" <> 'import'
      ORDER BY "conversationId", "timestamp" DESC
    `,
    prisma.$queryRaw`
      SELECT DISTINCT ON ("conversationId")
        "conversationId",
        "body",
        "type",
        "timestamp"
      FROM "CrmMessage"
      WHERE "userId" = ${userId}
        AND "conversationId" IN (${idList})
        AND "fromMe" = false
      ORDER BY "conversationId", "timestamp" ASC
    `,
    prisma.$queryRaw`
      SELECT DISTINCT ON ("conversationId")
        "conversationId",
        "timestamp"
      FROM "CrmMessage"
      WHERE "userId" = ${userId}
        AND "conversationId" IN (${idList})
      ORDER BY "conversationId", "timestamp" ASC
    `,
    prisma.$queryRaw`
      SELECT DISTINCT "conversationId"
      FROM "CrmMessage"
      WHERE "userId" = ${userId}
        AND "conversationId" IN (${idList})
        AND (
          "type" ILIKE ${"%audio%"}
          OR "type" ILIKE ${"%ptt%"}
        )
    `,
  ])

  const byId = new Map(rows.map((r) => [r.id, r]))
  const totalById = new Map(totals.map((r) => [r.conversationId, r._count._all]))
  const leadById = new Map(leadTotals.map((r) => [r.conversationId, r._count._all]))
  const lastLeadById = new Map(
    (lastLeadRows || []).map((r) => [r.conversationId, r.timestamp ? new Date(r.timestamp).toISOString() : null]),
  )
  const firstLeadById = new Map(
    (firstLeadRows || []).map((r) => [r.conversationId, previewLeadBody(r.body, r.type)]),
  )
  const firstAnyById = new Map(
    (firstAnyRows || []).map((r) => [r.conversationId, r.timestamp ? new Date(r.timestamp).toISOString() : null]),
  )
  const audioSet = new Set((audioRows || []).map((r) => r.conversationId))

  // Preserva ordem do SQL (createdAt desc)
  const contatos = ids
    .map((id) => {
      const row = byId.get(id)
      if (!row) return null
      const contact = formatContactRow(row.contact)
      const meta = contactOrigemMeta(row.contact)
      return {
        nome: contact?.name || contactDisplayName(row.contact),
        telefone: contact?.phone || null,
        instagram: contact?.instagram || null,
        etapa: row.kanbanStage?.name || null,
        tags: (contact?.tags || []).map((t) => t.name),
        origem: meta.origem,
        campanha: meta.campanha,
        meta_ctwa: meta.ctwa,
        meta_fbclid: meta.fbclid,
        arquivado: Boolean(contact?.archived),
        createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
        primeira_msg_em: firstAnyById.get(row.id) || null,
        total_msgs: totalById.get(row.id) || 0,
        msgs_do_lead: leadById.get(row.id) || 0,
        ultima_msg_do_lead_em: lastLeadById.get(row.id) || null,
        primeira_resposta_do_lead: firstLeadById.get(row.id) || null,
        teve_audio: audioSet.has(row.id),
      }
    })
    .filter(Boolean)

  const next = offset + contatos.length
  return {
    modo: "lista",
    total,
    offset,
    limite,
    retornados: contatos.length,
    proximo_offset: next < total ? next : null,
    contatos,
  }
}

module.exports = {
  buscarContatos,
  verConversa,
  resumoFunil,
  listarEtapasETags,
  listarFluxos,
  exportarContatos,
  parseExportFilters,
  resolveExportFilterIds,
  queryExportConversationIds,
  countExportConversationIds,
  findConversationByIdOrPhone,
  resolveTagId,
  resolveStageId,
  listarQuadros,
  contactOrigemMeta,
  conversationInclude,
  messageTextForMcp,
}

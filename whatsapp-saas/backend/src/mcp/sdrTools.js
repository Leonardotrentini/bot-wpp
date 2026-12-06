/**
 * Ferramentas MCP do perfil SDR (Muse). Toda consulta é filtrada pelo userId
 * do cliente já validado contra a allowlist do token.
 */

const { prisma } = require("../lib/prisma")
const { CONVERSATION_INCLUDE, formatContactRow, formatConversationRow, emitCrmEvent } = require("../lib/crmCore")
const { logContactActivity } = require("../lib/crmContactActivity")
const { createContactReminder } = require("../lib/crmContactReminders")
const { buildConversationSearchClauses } = require("../lib/participantIdentity")
const {
  findConversationByIdOrPhone,
  resolveStageId,
  resolveTagId,
  contactOrigemMeta,
  conversationInclude,
  messageTextForMcp,
} = require("./tools")
const { moverEtapa } = require("./actions")
const { getMcpCrmDeps } = require("./deps")

const NOTES_MAX_CHARS = 8000
const FOLLOWUP_MAX_DAYS = 365

function iso(d) {
  return d ? new Date(d).toISOString() : null
}

/** Valida cliente_id contra a allowlist do token. */
function resolveClientUserId(principal, clienteId) {
  const allowed = principal?.clientIds || []
  if (clienteId) {
    return allowed.includes(clienteId)
      ? { userId: clienteId }
      : { erro: "cliente_id não autorizado para este token." }
  }
  if (allowed.length === 1) return { userId: allowed[0] }
  return { erro: "Informe cliente_id (veja listar_clientes)." }
}

async function teamForUser(userId) {
  const member = await prisma.organizationMember.findUnique({
    where: { userId },
    select: {
      organization: {
        select: {
          name: true,
          members: { select: { role: true, user: { select: { id: true, name: true, email: true } } } },
        },
      },
    },
  })
  if (!member?.organization) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } })
    return { empresa: null, membros: user ? [{ ...user, role: "OWNER" }] : [] }
  }
  return {
    empresa: member.organization.name,
    membros: member.organization.members.map((m) => ({ ...m.user, role: m.role })),
  }
}

async function listarClientes(principal) {
  const users = await prisma.user.findMany({
    where: { id: { in: principal.clientIds } },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  })
  const clientes = []
  for (const u of users) {
    const team = await teamForUser(u.id)
    clientes.push({
      cliente_id: u.id,
      nome: u.name,
      empresa: team.empresa,
      responsaveis: team.membros.map((m) => ({ nome: m.name, email: m.email, papel: m.role })),
    })
  }
  return { total: clientes.length, clientes }
}

function leadSummary(row) {
  const contact = formatContactRow(row.contact)
  return {
    conversation_id: row.id,
    contato_id: row.contactId,
    nome: contact?.name || contact?.phone || "Sem nome",
    telefone: contact?.phone || null,
    etapa: row.kanbanStage?.name || null,
    etapa_id: row.kanbanStageId || null,
    status: row.status,
    tags: (contact?.tags || []).map((t) => t.name),
    responsavel: row.assignedTo,
    criado_em: iso(row.createdAt),
    ultima_mensagem_em: iso(row.lastMessageAt),
    ultima_mensagem_de: row.lastMessageAt ? (row.lastMessageFromMe ? "empresa" : "lead") : null,
    proximo_followup: contact?.nextReminder
      ? { id: contact.nextReminder.id, quando: contact.nextReminder.scheduledAt, nota: contact.nextReminder.note }
      : null,
  }
}

function dateRange(from, to) {
  if (!from && !to) return null
  const range = {}
  if (from) range.gte = new Date(from)
  if (to) range.lte = new Date(to)
  return range
}

async function listarLeads(userId, args) {
  const where = { userId, NOT: { remoteJid: { endsWith: "@g.us" } } }
  where.status = args.status ? args.status : { not: "archived" }
  if (!args.incluir_arquivados) where.contact = { archived: false }

  if (args.sem_etapa) {
    where.kanbanStageId = null
  } else if (args.etapa_id) {
    const stage = await prisma.crmKanbanStage.findFirst({ where: { id: args.etapa_id, userId }, select: { id: true } })
    if (!stage) return { erro: `Etapa não encontrada: ${args.etapa_id}` }
    where.kanbanStageId = stage.id
  } else if (args.etapa) {
    const stage = await resolveStageId(userId, args.etapa)
    if (!stage) return { erro: `Etapa não encontrada: ${args.etapa}` }
    where.kanbanStageId = stage.id
  }

  if (args.tag) {
    const tag = await resolveTagId(userId, args.tag)
    if (!tag) return { erro: `Tag não encontrada: ${args.tag}` }
    where.contact = { ...(where.contact || {}), tags: { some: { tagId: tag.id } } }
  }

  const created = dateRange(args.criado_desde, args.criado_ate)
  if (created) where.createdAt = created
  const lastMsg = dateRange(args.ultima_mensagem_desde, args.ultima_mensagem_ate)
  if (lastMsg) where.lastMessageAt = lastMsg

  if (args.busca) {
    const clauses = buildConversationSearchClauses(args.busca)
    if (clauses?.length) where.OR = clauses
  }

  const limite = args.limite ?? 25
  const offset = args.offset ?? 0
  const orderBy =
    args.ordenar_por === "criado"
      ? [{ createdAt: "desc" }, { id: "desc" }]
      : [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { id: "desc" }]

  const [total, rows] = await prisma.$transaction([
    prisma.crmConversation.count({ where }),
    prisma.crmConversation.findMany({ where, include: conversationInclude(), orderBy, skip: offset, take: limite }),
  ])

  const next = offset + rows.length
  return {
    total,
    offset,
    limite,
    retornados: rows.length,
    proximo_offset: next < total ? next : null,
    leads: rows.map(leadSummary),
  }
}

function readEmail(customFields, attribution) {
  const cf = customFields && typeof customFields === "object" && !Array.isArray(customFields) ? customFields : {}
  const raw = cf.email ?? cf["e-mail"] ?? attribution?.email ?? null
  return raw ? String(raw) : null
}

async function buscarLead(userId, args) {
  const convo = await findConversationByIdOrPhone(userId, {
    conversationId: args.conversation_id,
    telefone: args.telefone,
  })
  if (!convo) return { erro: "Lead não encontrado para o conversation_id/telefone informado neste cliente." }

  const limiteMsgs = args.limite_mensagens ?? 20
  const limiteAtiv = args.limite_atividades ?? 30

  const [activities, latestMsgs, reminders, attribution, aiAgent] = await Promise.all([
    prisma.crmContactActivity.findMany({
      where: { userId, contactId: convo.contactId },
      orderBy: { createdAt: "desc" },
      take: limiteAtiv,
    }),
    prisma.crmMessage.findMany({
      where: { userId, conversationId: convo.id },
      orderBy: { timestamp: "desc" },
      take: limiteMsgs,
    }),
    prisma.crmContactReminder.findMany({
      where: { userId, contactId: convo.contactId },
      orderBy: { scheduledAt: "desc" },
      take: 20,
    }),
    prisma.metaAttributionLead.findFirst({
      where: { userId, contactId: convo.contactId },
      orderBy: { clickAt: { sort: "desc", nulls: "last" } },
      select: {
        email: true,
        clickAt: true,
        pageUrl: true,
        utmSource: true,
        utmMedium: true,
        utmCampaign: true,
        utmContent: true,
        utmTerm: true,
      },
    }),
    convo.aiAgentId
      ? prisma.crmAiAgent.findFirst({ where: { id: convo.aiAgentId, userId }, select: { name: true } })
      : null,
  ])

  const contact = formatContactRow(convo.contact)
  const origem = contactOrigemMeta(convo.contact)

  return {
    conversation_id: convo.id,
    contato_id: convo.contactId,
    nome: contact?.name || contact?.phone || "Sem nome",
    telefone: contact?.phone || null,
    email: readEmail(convo.contact?.customFields, attribution),
    instagram: contact?.instagram || null,
    etapa: convo.kanbanStage?.name || null,
    etapa_id: convo.kanbanStageId || null,
    status: convo.status,
    responsavel: {
      tipo: convo.assignedTo,
      agente_ia: aiAgent?.name || null,
      ia_ativa: Boolean(convo.aiEnabled),
    },
    origem: {
      origem: origem.origem,
      campanha: origem.campanha,
      anuncio_ctwa: origem.ctwa,
      clique_lp: attribution
        ? {
            em: iso(attribution.clickAt),
            pagina: attribution.pageUrl,
            utm_source: attribution.utmSource,
            utm_medium: attribution.utmMedium,
            utm_campaign: attribution.utmCampaign,
            utm_content: attribution.utmContent,
            utm_term: attribution.utmTerm,
          }
        : null,
    },
    tags: (contact?.tags || []).map((t) => t.name),
    notas: contact?.notes || "",
    arquivado: Boolean(contact?.archived),
    criado_em: iso(convo.createdAt),
    ultima_mensagem_em: iso(convo.lastMessageAt),
    followups: reminders.map((r) => ({
      id: r.id,
      quando: iso(r.scheduledAt),
      nota: r.note || "",
      status: r.status,
      tipo: r.kind,
    })),
    historico: {
      atividades: activities.map((a) => ({ tipo: a.type, em: iso(a.createdAt), dados: a.payload ?? null })),
      mensagens: latestMsgs.reverse().map((m) => ({
        em: iso(m.timestamp),
        de: m.fromMe ? "empresa" : "lead",
        texto: messageTextForMcp(m),
        tipo: m.type || "text",
      })),
    },
  }
}

async function atualizarEtapaLead(userId, args) {
  return moverEtapa(
    userId,
    { conversation_id: args.conversation_id, telefone: args.telefone, etapa: args.etapa, etapa_id: args.etapa_id },
    { source: "mcp-muse" },
  )
}

function stripNotePrefix(line) {
  return String(line || "").replace(/^\[[^\]]*\]\s*/, "").trim()
}

async function adicionarNotaLead(userId, args) {
  const nota = args.nota.trim()
  const convo = await findConversationByIdOrPhone(userId, {
    conversationId: args.conversation_id,
    telefone: args.telefone,
  })
  if (!convo) return { erro: "Lead não encontrado para o conversation_id/telefone informado neste cliente." }

  const contact = await prisma.crmContact.findFirst({ where: { id: convo.contactId, userId } })
  if (!contact) return { erro: "Contato não encontrado." }

  const prev = contact.notes ? String(contact.notes) : ""
  const lastLine = prev.split("\n").filter(Boolean).pop()
  if (lastLine && stripNotePrefix(lastLine) === nota) {
    return { ok: true, deduplicado: true, conversation_id: convo.id, contato_id: contact.id }
  }

  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ")
  const line = `[Muse ${stamp}] ${nota}`
  const next = prev ? `${prev}\n${line}` : line
  if (next.length > NOTES_MAX_CHARS) {
    return { erro: `As notas deste contato atingiram o limite de ${NOTES_MAX_CHARS} caracteres; nada foi gravado.` }
  }

  await prisma.crmContact.update({ where: { id: contact.id }, data: { notes: next } })

  logContactActivity(prisma, {
    userId,
    contactId: contact.id,
    type: "notes_updated",
    payload: { source: "mcp-muse", append: nota.slice(0, 200) },
  }).catch(() => {})

  const convoUpdated = await prisma.crmConversation.findFirst({ where: { id: convo.id }, include: CONVERSATION_INCLUDE })
  if (convoUpdated) {
    emitCrmEvent(getMcpCrmDeps().io, userId, "crm:conversation", {
      conversation: formatConversationRow(convoUpdated),
    })
  }

  return { ok: true, conversation_id: convo.id, contato_id: contact.id, nota_gravada: line }
}

async function criarTarefaFollowup(userId, args) {
  const when = new Date(args.quando)
  if (when.getTime() < Date.now() - 60_000) return { erro: "quando precisa ser uma data futura." }
  if (when.getTime() > Date.now() + FOLLOWUP_MAX_DAYS * 86_400_000) {
    return { erro: `quando precisa estar nos próximos ${FOLLOWUP_MAX_DAYS} dias.` }
  }

  let responsavel = null
  if (args.responsavel) {
    const wanted = args.responsavel.trim().toLowerCase()
    const team = await teamForUser(userId)
    responsavel = team.membros.find(
      (m) => String(m.email || "").toLowerCase() === wanted || String(m.name || "").trim().toLowerCase() === wanted,
    )
    if (!responsavel) {
      return { erro: "responsavel não pertence à equipe deste cliente (veja responsaveis em listar_clientes)." }
    }
  }

  const convo = await findConversationByIdOrPhone(userId, {
    conversationId: args.conversation_id,
    telefone: args.telefone,
  })
  if (!convo) return { erro: "Lead não encontrado para o conversation_id/telefone informado neste cliente." }

  const note = `[Muse]${responsavel ? ` Resp: ${responsavel.name} —` : ""} ${args.descricao.trim()}`.slice(0, 500)

  const existing = await prisma.crmContactReminder.findFirst({
    where: { userId, contactId: convo.contactId, status: "pending", scheduledAt: when, note },
    select: { id: true },
  })
  if (existing) {
    return { ok: true, deduplicado: true, followup_id: existing.id, conversation_id: convo.id }
  }

  const result = await createContactReminder(prisma, getMcpCrmDeps().io, {
    userId,
    contactId: convo.contactId,
    scheduledAt: when.toISOString(),
    note,
  })
  if (result.error) return { erro: result.message || result.error }

  return {
    ok: true,
    followup_id: result.reminder?.id || null,
    quando: when.toISOString(),
    nota: note,
    responsavel: responsavel ? { nome: responsavel.name, email: responsavel.email } : null,
    conversation_id: convo.id,
    contato_id: convo.contactId,
  }
}

async function listarEtapasETagsCliente(userId) {
  const [etapas, tags] = await Promise.all([
    prisma.crmKanbanStage.findMany({
      where: { userId },
      orderBy: { sortOrder: "asc" },
      select: { id: true, name: true, sortOrder: true, isDefault: true },
    }),
    prisma.crmTag.findMany({ where: { userId }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ])
  return {
    etapas: etapas.map((e) => ({ etapa_id: e.id, nome: e.name, ordem: e.sortOrder, padrao: e.isDefault })),
    tags: tags.map((t) => ({ tag_id: t.id, nome: t.name })),
  }
}

module.exports = {
  resolveClientUserId,
  listarClientes,
  listarLeads,
  buscarLead,
  atualizarEtapaLead,
  adicionarNotaLead,
  criarTarefaFollowup,
  listarEtapasETagsCliente,
}

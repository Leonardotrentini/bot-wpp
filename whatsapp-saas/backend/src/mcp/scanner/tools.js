const { Prisma } = require("@prisma/client")
const { getPrismaReadonly } = require("../../lib/prismaReadonly")
const { prisma } = require("../../lib/prisma")
const { noReplyCandidateWhere } = require("../../lib/crmFlows")
const { buildConversationSearchClauses } = require("../../lib/participantIdentity")
const { normalizeMessageMediaKind } = require("../../lib/crmCore")
const {
  extractAudioDurationSec,
  findTranscriptsByMessageIds,
} = require("../../lib/mcpAudioTranscript")
const { getMcpCrmDeps } = require("../deps")
const { scannerScope } = require("./scope")
const { maskPhone, slugify, formatSp, truncateText } = require("./mask")
const {
  resolveMessageAuthor,
  buildFlowBodyIndex,
  isHumanOrPhoneAuthor,
  AUTHORSHIP_RELIABLE_SINCE_NOTE,
} = require("./authorship")
const { scannerAudioDailyLimit } = require("./config")
const { logScannerAccess } = require("./accessLog")

const DEFAULT_LIMIT = 30
const MAX_LIMIT = 100

function db() {
  return getPrismaReadonly()
}

function clampLimit(value, fallback = DEFAULT_LIMIT, max = MAX_LIMIT) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(max, Math.max(1, Math.floor(n)))
}

function parseDate(value, endOfDay = false) {
  if (!value) return null
  const raw = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return new Date(`${raw}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}-03:00`)
  }
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

function baseConvoWhere(accountId) {
  return {
    userId: accountId,
    status: { not: "archived" },
    NOT: { remoteJid: { endsWith: "@g.us" } },
    contact: { archived: false },
  }
}

function decodeCursor(cursor) {
  if (!cursor) return 0
  const n = Number(cursor)
  if (Number.isFinite(n) && n >= 0) return Math.floor(n)
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"))
    const skip = Number(parsed?.skip)
    return Number.isFinite(skip) && skip >= 0 ? Math.floor(skip) : 0
  } catch {
    return 0
  }
}

function encodeCursor(skip) {
  return Buffer.from(JSON.stringify({ skip }), "utf8").toString("base64url")
}

async function withScope(actor, conta, tool, params, fn) {
  const scope = await scannerScope(db(), conta)
  if (!scope.ok) {
    await logScannerAccess({
      actorEmail: actor.email,
      actorUserId: actor.userId,
      tool,
      accountId: scope.accountId || null,
      params,
      resultCount: 0,
    })
    return scope
  }
  const result = await fn(scope)
  const count =
    result?.retornados ??
    result?.total ??
    result?.contatos?.length ??
    result?.mensagens?.length ??
    result?.amostra?.length ??
    result?.itens?.length ??
    (Array.isArray(result) ? result.length : result?.ok === false ? 0 : 1)
  await logScannerAccess({
    actorEmail: actor.email,
    actorUserId: actor.userId,
    tool,
    accountId: scope.accountId,
    params,
    resultCount: Number(count) || 0,
  })
  return result
}

async function listarContas(actor, args = {}) {
  const incluirDesativadas = Boolean(args.incluir_desativadas)
  const enabled = await db().user.findMany({
    where: { scannerEnabled: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      scannerEnabled: true,
      scannerEnabledAt: true,
      whatsappConnection: {
        select: { phone: true, phoneDigits: true, connected: true, status: true },
      },
      organizationMember: {
        select: {
          organizationId: true,
          organization: {
            select: {
              id: true,
              name: true,
              members: {
                select: {
                  role: true,
                  user: { select: { id: true, name: true, email: true } },
                },
              },
            },
          },
        },
      },
    },
  })

  const contas = []
  for (const u of enabled) {
    const [totalConv, lastInbound] = await Promise.all([
      db().crmConversation.count({ where: baseConvoWhere(u.id) }),
      db().crmMessage.findFirst({
        where: {
          userId: u.id,
          fromMe: false,
          conversation: { NOT: { remoteJid: { endsWith: "@g.us" } } },
        },
        orderBy: { timestamp: "desc" },
        select: { timestamp: true },
      }),
    ])
    const members = (u.organizationMember?.organization?.members || []).map((m) => ({
      nome: m.user?.name || null,
      papel: m.role,
      email: m.user?.email || null,
    }))
    contas.push({
      id: u.id,
      nome: u.name,
      slug: slugify(u.name),
      telefone_conectado: maskPhone(u.whatsappConnection?.phoneDigits || u.whatsappConnection?.phone),
      whatsapp: u.whatsappConnection?.connected ? "conectado" : "desconectado",
      status_conexao: u.whatsappConnection?.status || null,
      criada_em: formatSp(u.createdAt),
      scanner_ativado_em: formatSp(u.scannerEnabledAt),
      membros: members.length ? members : [{ nome: u.name, papel: "OWNER", email: u.email }],
      total_conversas_1a1: totalConv,
      ultima_mensagem_recebida: formatSp(lastInbound?.timestamp),
    })
  }

  let desativadas = undefined
  if (incluirDesativadas) {
    const rows = await db().user.findMany({
      where: { scannerEnabled: false },
      orderBy: { name: "asc" },
      take: 200,
      select: { id: true, name: true },
    })
    desativadas = rows.map((r) => ({ id: r.id, nome: r.name, scannerEnabled: false }))
  }

  await logScannerAccess({
    actorEmail: actor.email,
    actorUserId: actor.userId,
    tool: "listar_contas",
    accountId: null,
    params: { incluir_desativadas: incluirDesativadas },
    resultCount: contas.length,
  })

  return {
    total: contas.length,
    contas,
    ...(desativadas ? { contas_scanner_desligado: desativadas } : {}),
  }
}

async function resumoConta(actor, args = {}) {
  return withScope(actor, args.conta, "resumo_conta", args, async (scope) => {
    const accountId = scope.accountId
    const hours = Number(args.parado_ha_horas != null ? args.parado_ha_horas : 24)
    const threshold = new Date(
      Date.now() - (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60 * 1000,
    )

    const [stages, tags, flows, shortcuts, meta, agents] = await Promise.all([
      db().crmKanbanStage.findMany({
        where: { userId: accountId },
        orderBy: { sortOrder: "asc" },
        select: { id: true, name: true, color: true, sortOrder: true },
      }),
      db().crmTag.findMany({
        where: { userId: accountId },
        orderBy: { name: "asc" },
        select: { id: true, name: true, color: true },
      }),
      db().crmFlow.findMany({
        where: { userId: accountId, deletedAt: null },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, enabled: true, trigger: true },
      }),
      db().crmQuickReply.findMany({
        where: { userId: accountId },
        orderBy: { shortcut: "asc" },
        select: { id: true, shortcut: true, title: true, body: true },
      }),
      db().metaIntegration.findUnique({
        where: { userId: accountId },
        select: { enabled: true, pixelId: true, sendMode: true },
      }),
      db().crmAiAgent.findMany({
        where: { userId: accountId, enabled: true },
        select: { id: true, name: true, enabled: true, activationMode: true },
      }),
    ])

    const porEtapa = []
    for (const stage of stages) {
      const quantidade = await db().crmConversation.count({
        where: { ...baseConvoWhere(accountId), kanbanStageId: stage.id },
      })
      porEtapa.push({ etapa: stage.name, etapaId: stage.id, quantidade })
    }
    const semEtapa = await db().crmConversation.count({
      where: { ...baseConvoWhere(accountId), kanbanStageId: null },
    })
    if (semEtapa) porEtapa.push({ etapa: "(sem etapa)", etapaId: null, quantidade: semEtapa })

    const porTag = []
    for (const tag of tags) {
      const quantidade = await db().crmConversation.count({
        where: {
          ...baseConvoWhere(accountId),
          contact: { tags: { some: { tagId: tag.id } }, archived: false },
        },
      })
      porTag.push({ tag: tag.name, tagId: tag.id, quantidade })
    }

    const stalledWhere = {
      ...noReplyCandidateWhere(accountId, threshold),
      NOT: { remoteJid: { endsWith: "@g.us" } },
      status: { not: "archived" },
    }
    const semResposta = await db().crmConversation.count({ where: stalledWhere })
    const totalAbertas = await db().crmConversation.count({ where: baseConvoWhere(accountId) })

    return {
      conta: {
        id: scope.account.id,
        nome: scope.account.name,
        slug: slugify(scope.account.name),
      },
      porEtapa,
      porTag,
      conversas_abertas: totalAbertas,
      sem_resposta_ha_horas: {
        horas: Number.isFinite(hours) && hours > 0 ? hours : 24,
        quantidade: semResposta,
      },
      estrutura: {
        etapas: stages,
        tags,
        fluxos: flows.map((f) => ({
          id: f.id,
          nome: f.name,
          gatilho: f.trigger,
          status: f.enabled ? "ativo" : "pausado",
        })),
        atalhos: shortcuts.map((s) => ({
          id: s.id,
          nome: s.title || s.shortcut,
          preview: String(s.body || "").slice(0, 150),
        })),
        meta_conectada: Boolean(meta?.enabled && meta?.pixelId),
        agentes_ia_ativos: agents,
      },
    }
  })
}

async function resolveTag(accountId, name) {
  if (!name) return null
  return db().crmTag.findFirst({
    where: { userId: accountId, name: { equals: String(name).trim(), mode: "insensitive" } },
    select: { id: true, name: true },
  })
}

async function resolveStage(accountId, name) {
  if (!name) return null
  return db().crmKanbanStage.findFirst({
    where: { userId: accountId, name: { equals: String(name).trim(), mode: "insensitive" } },
    select: { id: true, name: true },
  })
}

async function buscarContatos(actor, args = {}) {
  return withScope(actor, args.conta, "buscar_contatos", args, async (scope) => {
    const accountId = scope.accountId
    const limit = clampLimit(args.limite)
    const skip = decodeCursor(args.cursor)
    const where = baseConvoWhere(accountId)

    if (args.tag) {
      const tag = await resolveTag(accountId, args.tag)
      if (!tag) return { total: 0, contatos: [], aviso: `Tag não encontrada: ${args.tag}` }
      where.contact = { ...(where.contact || {}), tags: { some: { tagId: tag.id } }, archived: false }
    }
    if (args.etapa) {
      const stage = await resolveStage(accountId, args.etapa)
      if (!stage) return { total: 0, contatos: [], aviso: `Etapa não encontrada: ${args.etapa}` }
      where.kanbanStageId = stage.id
    }
    if (typeof args.respondeu === "boolean") where.lastMessageFromMe = !args.respondeu
    if (args.ultima_mensagem_de === "eu") where.lastMessageFromMe = true
    if (args.ultima_mensagem_de === "lead") where.lastMessageFromMe = false

    if (args.parado_ha_horas != null && Number(args.parado_ha_horas) > 0) {
      const threshold = new Date(Date.now() - Number(args.parado_ha_horas) * 3600 * 1000)
      Object.assign(where, noReplyCandidateWhere(accountId, threshold))
      where.NOT = { remoteJid: { endsWith: "@g.us" } }
    }

    if (args.busca && String(args.busca).trim()) {
      const clauses = buildConversationSearchClauses(String(args.busca).trim())
      if (clauses?.length) where.OR = clauses
    }

    if (args.membro) {
      const orgId = scope.account.organizationMember?.organizationId
      if (orgId) {
        const member = await db().organizationMember.findFirst({
          where: {
            organizationId: orgId,
            user: { name: { equals: String(args.membro).trim(), mode: "insensitive" } },
          },
          select: { userId: true },
        })
        if (!member) return { total: 0, contatos: [], aviso: `Membro não encontrado: ${args.membro}` }
        // Conta do scanner já é um userId; se membro ≠ conta, sem dados nesta conta
        if (member.userId !== accountId) {
          return {
            total: 0,
            contatos: [],
            aviso: "Nesta conta os leads ficam no userId do vendedor; use a conta dele em `conta`.",
          }
        }
      }
    }

    const desde = parseDate(args.desde)
    const ate = parseDate(args.ate, true)

    const [totalAll, rows] = await Promise.all([
      db().crmConversation.count({ where }),
      db().crmConversation.findMany({
        where,
        include: {
          contact: {
            include: { tags: { include: { tag: true } } },
          },
          kanbanStage: true,
        },
        orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
        skip,
        take: limit,
      }),
    ])

    const contactIds = rows.map((r) => r.contactId).filter(Boolean)
    const activities = contactIds.length
      ? await db().crmContactActivity.findMany({
          where: {
            userId: accountId,
            contactId: { in: contactIds },
            type: { in: ["quote_saved", "purchase_confirmed"] },
          },
          orderBy: { createdAt: "desc" },
        })
      : []
    const byContact = new Map()
    for (const a of activities) {
      if (!byContact.has(a.contactId)) byContact.set(a.contactId, { quote: null, sale: null })
      const slot = byContact.get(a.contactId)
      const amount = Number(a.payload?.amount)
      if (a.type === "quote_saved" && !slot.quote) slot.quote = Number.isFinite(amount) ? amount : null
      if (a.type === "purchase_confirmed" && !slot.sale) slot.sale = Number.isFinite(amount) ? amount : null
    }

    const firstMsgs = rows.length
      ? await db().$queryRaw`
          SELECT DISTINCT ON ("conversationId") "conversationId", "timestamp"
          FROM "CrmMessage"
          WHERE "userId" = ${accountId}
            AND "fromMe" = false
            AND "conversationId" IN (${Prisma.join(rows.map((r) => r.id))})
          ORDER BY "conversationId", "timestamp" ASC
        `
      : []
    const firstByConvo = new Map(firstMsgs.map((r) => [r.conversationId, r.timestamp]))

    const msgCounts = rows.length
      ? await db().crmMessage.groupBy({
          by: ["conversationId"],
          where: { userId: accountId, conversationId: { in: rows.map((r) => r.id) } },
          _count: { _all: true },
        })
      : []
    const countByConvo = new Map(msgCounts.map((r) => [r.conversationId, r._count._all]))

    let filtered = rows
    if (desde || ate || args.com_venda != null || args.com_orcamento != null || args.origem) {
      filtered = rows.filter((row) => {
        const first = firstByConvo.get(row.id)
        if (desde && (!first || new Date(first) < desde)) return false
        if (ate && (!first || new Date(first) > ate)) return false
        const money = byContact.get(row.contactId) || {}
        if (args.com_venda === true && money.sale == null) return false
        if (args.com_venda === false && money.sale != null) return false
        if (args.com_orcamento === true && money.quote == null) return false
        if (args.com_orcamento === false && money.quote != null) return false
        if (args.origem) {
          const want = String(args.origem).toLowerCase()
          const cf = row.contact?.customFields && typeof row.contact.customFields === "object" ? row.contact.customFields : {}
          const isAds = Boolean(cf.ctwaClid || cf.ctwa_clid || row.contact?.conversationStartedEventSentAt)
          if (want.includes("ctwa") || want.includes("anuncio") || want.includes("anúncio")) {
            if (!isAds) return false
          } else if (want.includes("organ")) {
            if (isAds) return false
          }
        }
        return true
      })
    }

    const contatos = filtered.map((row) => {
      const money = byContact.get(row.contactId) || {}
      const first = firstByConvo.get(row.id)
      const cf = row.contact?.customFields && typeof row.contact.customFields === "object" ? row.contact.customFields : {}
      const isAds = Boolean(cf.ctwaClid || cf.ctwa_clid || row.contact?.conversationStartedEventSentAt)
      return {
        conversation_id: row.id,
        nome: row.contact?.name || row.contact?.phone || "Sem nome",
        telefone: maskPhone(row.contact?.phone),
        etapa: row.kanbanStage?.name || null,
        tags: (row.contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
        origem: isAds ? "anuncio_ctwa" : "organico",
        membro_responsavel: scope.account.name,
        primeira_mensagem_lead: formatSp(first),
        ultima_mensagem: {
          data: formatSp(row.lastMessageAt),
          autor: row.lastMessageFromMe ? "eu" : "lead",
        },
        total_mensagens: countByConvo.get(row.id) || 0,
        venda: money.sale != null ? { valor: money.sale } : null,
        orcamento: money.quote != null ? { valor: money.quote } : null,
      }
    })

    const nextSkip = skip + limit
    return {
      total: totalAll,
      retornados: contatos.length,
      contatos,
      cursor: nextSkip < totalAll ? encodeCursor(nextSkip) : null,
    }
  })
}

async function loadAuthorContext(accountId) {
  const [flows, users] = await Promise.all([
    db().crmFlow.findMany({
      where: { userId: accountId, deletedAt: null },
      select: { id: true, name: true, actions: true },
    }),
    db().user.findMany({
      where: {
        OR: [
          { id: accountId },
          {
            organizationMember: {
              organization: { members: { some: { userId: accountId } } },
            },
          },
        ],
      },
      select: { id: true, name: true },
      take: 100,
    }),
  ])
  const flowNames = new Map(flows.map((f) => [f.id, f.name]))
  const usersById = new Map(users.map((u) => [u.id, u]))
  return {
    flowBodies: buildFlowBodyIndex(flows),
    flowNames,
    usersById,
  }
}

async function verConversa(actor, args = {}) {
  return withScope(actor, args.conta, "ver_conversa", args, async (scope) => {
    const accountId = scope.accountId
    const conversationId = args.conversation_id || args.conversationId
    const telefone = args.telefone
    let convo = null
    if (conversationId) {
      convo = await db().crmConversation.findFirst({
        where: {
          id: String(conversationId),
          userId: accountId,
          NOT: { remoteJid: { endsWith: "@g.us" } },
        },
        include: {
          contact: { include: { tags: { include: { tag: true } } } },
          kanbanStage: true,
        },
      })
    } else if (telefone) {
      const digits = String(telefone).replace(/\D/g, "")
      const contact = await db().crmContact.findFirst({
        where: {
          userId: accountId,
          OR: [{ phone: { contains: digits } }, { remoteJid: { contains: digits } }],
          NOT: { remoteJid: { endsWith: "@g.us" } },
        },
        orderBy: { updatedAt: "desc" },
      })
      if (contact) {
        convo = await db().crmConversation.findFirst({
          where: { userId: accountId, contactId: contact.id },
          include: {
            contact: { include: { tags: { include: { tag: true } } } },
            kanbanStage: true,
          },
        })
      }
    }
    if (!convo) return { erro: "Conversa não encontrada para o id/telefone informado." }

    const limit = clampLimit(args.limite, 50)
    const ordem = String(args.ordem || "recentes").toLowerCase() === "inicio" ? "inicio" : "recentes"
    const messageWhere = { conversationId: convo.id, userId: accountId }
    if (args.desde) {
      const since = parseDate(args.desde)
      if (since) messageWhere.timestamp = { gte: since }
    }

    let messages
    if (ordem === "inicio") {
      messages = await db().crmMessage.findMany({
        where: messageWhere,
        orderBy: { timestamp: "asc" },
        take: limit,
      })
    } else {
      const latest = await db().crmMessage.findMany({
        where: messageWhere,
        orderBy: { timestamp: "desc" },
        take: limit,
      })
      messages = latest.reverse()
    }

    const authorCtx = await loadAuthorContext(accountId)
    const audioIds = messages
      .filter((m) => normalizeMessageMediaKind(m.type) === "audio")
      .map((m) => m.id)
    const transcripts = await findTranscriptsByMessageIds(accountId, audioIds)

    const activities = await db().crmContactActivity.findMany({
      where: {
        userId: accountId,
        contactId: convo.contactId,
        type: { in: ["stage_changed", "tag_added", "tag_removed", "quote_saved", "purchase_confirmed"] },
        ...(messageWhere.timestamp ? { createdAt: messageWhere.timestamp } : {}),
      },
      orderBy: { createdAt: "asc" },
      take: 200,
    })

    const timeline = []
    for (const m of messages) {
      const author = resolveMessageAuthor(m, authorCtx)
      const mediaKind = normalizeMessageMediaKind(m.type)
      const entry = {
        tipo_evento: "mensagem",
        data: formatSp(m.timestamp),
        autor: author.autor,
        inferido: author.inferido,
        ...(author.membro ? { membro: author.membro } : {}),
        ...(author.fluxo ? { fluxo: author.fluxo } : {}),
        tipo: mediaKind || m.type || "text",
        texto: truncateText(
          m.body && String(m.body).trim()
            ? String(m.body).trim()
            : mediaKind === "audio"
              ? "[audio]"
              : mediaKind === "image"
                ? "[imagem]"
                : mediaKind === "video"
                  ? "[video]"
                  : mediaKind === "document"
                    ? "[documento]"
                    : mediaKind === "sticker"
                      ? "[figurinha]"
                      : `[${m.type || "msg"}]`,
        ),
      }
      if (mediaKind === "audio") {
        entry.message_id = m.id
        entry.duracao_seg = extractAudioDurationSec(m) ?? transcripts.get(m.id)?.durationSec ?? null
        if (transcripts.get(m.id)?.text) entry.transcricao = transcripts.get(m.id).text
      }
      timeline.push({ ...entry, _ts: m.timestamp?.getTime?.() || 0 })
    }

    for (const a of activities) {
      const payload = a.payload && typeof a.payload === "object" ? a.payload : {}
      timeline.push({
        tipo_evento: "crm",
        data: formatSp(a.createdAt),
        evento: a.type,
        detalhe: payload,
        _ts: a.createdAt?.getTime?.() || 0,
      })
    }
    timeline.sort((a, b) => a._ts - b._ts)
    const eventos = timeline.map(({ _ts, ...rest }) => rest)

    return {
      conversation_id: convo.id,
      contato: {
        nome: convo.contact?.name || "Sem nome",
        telefone: maskPhone(convo.contact?.phone),
        etapa: convo.kanbanStage?.name || null,
        tags: (convo.contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
      },
      ordem,
      autoria_nota: AUTHORSHIP_RELIABLE_SINCE_NOTE,
      mensagens: eventos,
      retornados: eventos.length,
    }
  })
}

async function countScannerTranscriptsToday(actorEmail) {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  // Limite próprio do scanner: conta logs de transcrever_audio do dia
  return prisma.scannerAccessLog.count({
    where: {
      actorEmail: String(actorEmail || "").toLowerCase(),
      tool: "transcrever_audio",
      createdAt: { gte: start },
    },
  })
}

async function transcreverAudio(actor, args = {}) {
  return withScope(actor, args.conta, "transcrever_audio", args, async (scope) => {
    const accountId = scope.accountId
    const messageId = String(args.message_id || args.messageId || "").trim()
    if (!messageId) return { erro: "message_id obrigatório" }

    const used = await countScannerTranscriptsToday(actor.email)
    const limit = scannerAudioDailyLimit()
    if (used >= limit) {
      return { erro: `Limite diário do scanner atingido (${limit}/dia).` }
    }

    const msg = await db().crmMessage.findFirst({
      where: { id: messageId, userId: accountId },
    })
    if (!msg) return { erro: "Mensagem não encontrada nesta conta." }
    if (normalizeMessageMediaKind(msg.type) !== "audio") {
      return { erro: "Mensagem não é áudio." }
    }

    const cached = await findTranscriptsByMessageIds(accountId, [msg.id])
    if (cached.get(msg.id)?.text) {
      return {
        message_id: msg.id,
        transcricao: cached.get(msg.id).text,
        cache: true,
        duracao_seg: cached.get(msg.id).durationSec ?? extractAudioDurationSec(msg),
      }
    }

    const deps = getMcpCrmDeps()
    const { ensureWhatsAppConnected } = require("../../lib/whatsappConnection")
    const { getBase64FromMediaMessage } = require("../../lib/evolution")
    const {
      ensureMessageRaw,
      extractMediaBase64Payload,
      readStoredMessageMedia,
    } = require("../../lib/crmMedia")
    const { transcribeAudioBase64 } = require("../../lib/crmAiAudio")

    const conn = await ensureWhatsAppConnected(deps.prisma, accountId).catch(() => null)
    let base64 = null
    let mime = msg.mediaMime || "audio/ogg"
    const stored = await readStoredMessageMedia(msg).catch(() => null)
    if (stored?.base64) {
      base64 = stored.base64
      mime = stored.mime || mime
    } else {
      const raw = await ensureMessageRaw(deps, msg).catch(() => msg.raw)
      const extracted = extractMediaBase64Payload(raw)
      if (extracted?.base64) {
        base64 = extracted.base64
        mime = extracted.mime || mime
      } else if (conn?.instanceName && raw) {
        const media = await getBase64FromMediaMessage(conn.instanceName, raw).catch(() => null)
        base64 = media?.base64 || null
        mime = media?.mimeType || mime
      }
    }
    if (!base64) return { erro: "Não foi possível obter o áudio." }

    const { resolveOrgAiClient } = require("../../lib/crmAiCredentials")
    const member = await deps.prisma.organizationMember.findUnique({
      where: { userId: accountId },
      select: { organizationId: true },
    })
    let apiKey = String(process.env.OPENAI_API_KEY || "").trim()
    let baseUrl = String(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")
    if (member?.organizationId) {
      const org = await resolveOrgAiClient(deps.prisma, member.organizationId)
      if (org?.configured && org.apiKey) {
        apiKey = org.apiKey
        baseUrl = String(org.baseUrl || baseUrl).replace(/\/$/, "")
      }
    }
    if (!apiKey) return { erro: "OPENAI_API_KEY não configurada." }

    const text = await transcribeAudioBase64({
      apiKey,
      baseUrl,
      base64,
      mimeType: mime,
      model: process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-4o-mini-transcribe",
    })
    const durationSec = extractAudioDurationSec(msg)
    await deps.prisma.messageTranscript.upsert({
      where: { messageId: msg.id },
      create: {
        messageId: msg.id,
        userId: accountId,
        text: String(text || ""),
        durationSec: durationSec ?? null,
        provider: "openai",
      },
      update: { text: String(text || ""), durationSec: durationSec ?? null },
    })

    return {
      message_id: msg.id,
      transcricao: String(text || ""),
      cache: false,
      duracao_seg: durationSec,
      limite_diario: { usados: used + 1, max: limit },
    }
  })
}

function percentile(sorted, p) {
  if (!sorted.length) return null
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function mean(nums) {
  if (!nums.length) return null
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

function parseBusinessHours(raw) {
  // padrão: seg–sex 08–18, sáb 08–12
  if (raw && typeof raw === "object") return raw
  return {
    1: [[8, 18]],
    2: [[8, 18]],
    3: [[8, 18]],
    4: [[8, 18]],
    5: [[8, 18]],
    6: [[8, 12]],
    0: [],
  }
}

function inBusinessHours(date, hoursMap) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    hour: "numeric",
    hour12: false,
  }).formatToParts(date)
  const wd = parts.find((p) => p.type === "weekday")?.value
  const hour = Number(parts.find((p) => p.type === "hour")?.value)
  const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  const day = map[wd] ?? date.getDay()
  const windows = hoursMap[day] || []
  return windows.some(([start, end]) => hour >= start && hour < end)
}

function bucketLatency(sec) {
  if (sec == null) return "nunca_respondido"
  if (sec < 5 * 60) return "<5min"
  if (sec < 30 * 60) return "5-30min"
  if (sec < 2 * 3600) return "30min-2h"
  if (sec < 24 * 3600) return "2-24h"
  return ">24h"
}

async function metricasAtendimento(actor, args = {}) {
  return withScope(actor, args.conta, "metricas_atendimento", args, async (scope) => {
    const accountId = scope.accountId
    const desde = parseDate(args.desde)
    const ate = parseDate(args.ate, true)
    if (!desde || !ate) return { erro: "desde e ate são obrigatórios (YYYY-MM-DD ou ISO)." }
    if (ate < desde) return { erro: "ate deve ser >= desde." }
    let horarioArg = args.horario_comercial
    if (typeof horarioArg === "string" && horarioArg.trim()) {
      try {
        horarioArg = JSON.parse(horarioArg)
      } catch {
        return { erro: "horario_comercial inválido (use JSON string)." }
      }
    }
    const hoursMap = parseBusinessHours(horarioArg)

    const convos = await db().crmConversation.findMany({
      where: {
        userId: accountId,
        status: { not: "archived" },
        NOT: { remoteJid: { endsWith: "@g.us" } },
        contact: { archived: false },
      },
      select: {
        id: true,
        contactId: true,
        kanbanStageId: true,
        lastMessageAt: true,
        lastMessageFromMe: true,
        kanbanStage: { select: { name: true } },
      },
    })
    const convoIds = convos.map((c) => c.id)
    if (!convoIds.length) {
      return { leads_novos: 0, aviso: "Sem conversas 1:1." }
    }

    // Primeira msg do lead por conversa
    const firstLeads = await db().$queryRaw`
      SELECT DISTINCT ON ("conversationId")
        "conversationId", "timestamp" AS "firstLeadAt"
      FROM "CrmMessage"
      WHERE "userId" = ${accountId}
        AND "fromMe" = false
        AND "conversationId" IN (${Prisma.join(convoIds)})
      ORDER BY "conversationId", "timestamp" ASC
    `

    const newLeadIds = []
    const firstLeadMap = new Map()
    for (const row of firstLeads) {
      firstLeadMap.set(row.conversationId, row.firstLeadAt)
      const t = new Date(row.firstLeadAt)
      if (t >= desde && t <= ate) newLeadIds.push(row.conversationId)
    }

    const authorCtx = await loadAuthorContext(accountId)

    // Mensagens do período (volume + mapa)
    const periodMsgs = await db().crmMessage.findMany({
      where: {
        userId: accountId,
        conversationId: { in: convoIds },
        timestamp: { gte: desde, lte: ate },
      },
      select: {
        conversationId: true,
        fromMe: true,
        source: true,
        sentBySource: true,
        sentByUserId: true,
        flowId: true,
        body: true,
        timestamp: true,
      },
      orderBy: { timestamp: "asc" },
    })

    const volume = { recebidas: 0, enviadas_humano: 0, enviadas_celular: 0, enviadas_automacao: 0 }
    const heatmap = {}
    for (let d = 0; d < 7; d++) {
      heatmap[d] = Array.from({ length: 24 }, () => 0)
    }

    for (const m of periodMsgs) {
      const author = resolveMessageAuthor(m, authorCtx)
      if (!m.fromMe) {
        volume.recebidas += 1
        const parts = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Sao_Paulo",
          weekday: "short",
          hour: "numeric",
          hour12: false,
        }).formatToParts(m.timestamp)
        const wd = parts.find((p) => p.type === "weekday")?.value
        const hour = Number(parts.find((p) => p.type === "hour")?.value)
        const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
        const day = map[wd] ?? 0
        if (hour >= 0 && hour < 24) heatmap[day][hour] += 1
      } else if (author.autor === "humano") volume.enviadas_humano += 1
      else if (author.autor === "celular") volume.enviadas_celular += 1
      else volume.enviadas_automacao += 1
    }

    // 1ª resposta: carrega msgs das conversas novas (pode ser fora do período)
    const firstReplyHuman = []
    const firstReplyAny = []
    const distHuman = {
      "<5min": 0,
      "5-30min": 0,
      "30min-2h": 0,
      "2-24h": 0,
      ">24h": 0,
      nunca_respondido: 0,
    }
    const distHumanBiz = { ...distHuman }
    const distAny = { ...distHuman }

    const newSet = new Set(newLeadIds)
    if (newLeadIds.length) {
      const msgs = await db().crmMessage.findMany({
        where: { userId: accountId, conversationId: { in: newLeadIds } },
        orderBy: { timestamp: "asc" },
        select: {
          conversationId: true,
          fromMe: true,
          source: true,
          sentBySource: true,
          sentByUserId: true,
          flowId: true,
          body: true,
          timestamp: true,
        },
      })
      const byConvo = new Map()
      for (const m of msgs) {
        if (!byConvo.has(m.conversationId)) byConvo.set(m.conversationId, [])
        byConvo.get(m.conversationId).push(m)
      }

      for (const cid of newLeadIds) {
        const list = byConvo.get(cid) || []
        const firstLeadAt = firstLeadMap.get(cid)
        if (!firstLeadAt) continue
        let humanSec = null
        let anySec = null
        let humanAt = null
        for (const m of list) {
          if (!m.fromMe) continue
          if (m.timestamp < firstLeadAt) continue
          const author = resolveMessageAuthor(m, authorCtx)
          const sec = (m.timestamp.getTime() - new Date(firstLeadAt).getTime()) / 1000
          if (anySec == null) anySec = sec
          if (humanSec == null && isHumanOrPhoneAuthor(author.autor)) {
            humanSec = sec
            humanAt = m.timestamp
          }
          if (humanSec != null && anySec != null) break
        }
        const bH = bucketLatency(humanSec)
        const bA = bucketLatency(anySec)
        distHuman[bH] += 1
        distAny[bA] += 1
        if (anySec != null) firstReplyAny.push(anySec)
        if (humanSec != null) {
          firstReplyHuman.push(humanSec)
          const biz =
            inBusinessHours(new Date(firstLeadAt), hoursMap) && humanAt && inBusinessHours(humanAt, hoursMap)
          if (biz) distHumanBiz[bH] = (distHumanBiz[bH] || 0) + 1
        } else {
          distHumanBiz.nunca_respondido += 1
        }
      }
    }

    // Sem resposta / pararam
    const now = Date.now()
    const semResposta = { ">1h": 0, ">24h": 0, ">72h": 0 }
    const pararamPorEtapa = {}
    let pararamTotal = 0
    let followupComToque = 0
    let toquesSum = 0
    let diasUltimoToqueSum = 0
    let followupN = 0

    for (const c of convos) {
      if (!c.lastMessageAt) continue
      const ageH = (now - new Date(c.lastMessageAt).getTime()) / 3600000
      if (!c.lastMessageFromMe) {
        if (ageH > 1) semResposta[">1h"] += 1
        if (ageH > 24) semResposta[">24h"] += 1
        if (ageH > 72) semResposta[">72h"] += 1
      } else if (ageH > 24) {
        pararamTotal += 1
        const etapa = c.kanbanStage?.name || "(sem etapa)"
        pararamPorEtapa[etapa] = (pararamPorEtapa[etapa] || 0) + 1
      }
    }

    // Follow-up simples: conversas que pararam (>24h last fromMe) — conta outbound após última inbound
    const stalled = convos.filter(
      (c) => c.lastMessageFromMe && c.lastMessageAt && (now - new Date(c.lastMessageAt).getTime()) / 3600000 > 24,
    )
    if (stalled.length) {
      const stalledIds = stalled.map((c) => c.id)
      const recent = await db().crmMessage.findMany({
        where: { userId: accountId, conversationId: { in: stalledIds } },
        orderBy: { timestamp: "desc" },
        select: {
          conversationId: true,
          fromMe: true,
          source: true,
          sentBySource: true,
          timestamp: true,
          body: true,
          flowId: true,
          sentByUserId: true,
        },
      })
      const byC = new Map()
      for (const m of recent) {
        if (!byC.has(m.conversationId)) byC.set(m.conversationId, [])
        byC.get(m.conversationId).push(m)
      }
      for (const cid of stalledIds) {
        const list = byC.get(cid) || []
        let outbound = 0
        let lastOut = null
        let sawInbound = false
        for (const m of list) {
          if (!m.fromMe) {
            sawInbound = true
            break
          }
          const a = resolveMessageAuthor(m, authorCtx)
          if (isHumanOrPhoneAuthor(a.autor) || a.autor === "fluxo" || a.autor === "agente_ia") {
            outbound += 1
            if (!lastOut) lastOut = m.timestamp
          }
        }
        followupN += 1
        if (outbound >= 1) followupComToque += 1
        toquesSum += outbound
        if (lastOut) {
          diasUltimoToqueSum += (now - lastOut.getTime()) / 86400000
        }
        void sawInbound
      }
    }

    // Conversão
    const purchases = await db().crmContactActivity.findMany({
      where: {
        userId: accountId,
        type: "purchase_confirmed",
        createdAt: { gte: desde, lte: ate },
      },
      select: { contactId: true, payload: true, createdAt: true },
    })
    const quotes = await db().crmContactActivity.findMany({
      where: {
        userId: accountId,
        type: "quote_saved",
        createdAt: { gte: desde, lte: ate },
      },
      select: { contactId: true, payload: true, createdAt: true },
    })

    const saleAmounts = purchases
      .map((p) => Number(p.payload?.amount))
      .filter((n) => Number.isFinite(n))
    const valorTotal = saleAmounts.reduce((a, b) => a + b, 0)

    // tempo até venda: contact → conversation → first lead
    const contactToConvo = new Map(convos.map((c) => [c.contactId, c.id]))
    const saleLatencies = []
    for (const p of purchases) {
      const cid = contactToConvo.get(p.contactId)
      const first = cid ? firstLeadMap.get(cid) : null
      if (first) {
        saleLatencies.push((p.createdAt.getTime() - new Date(first).getTime()) / 1000)
      }
    }

    const sortedHuman = [...firstReplyHuman].sort((a, b) => a - b)
    const sortedAny = [...firstReplyAny].sort((a, b) => a - b)
    // preencher firstReplyAny
    // (já calculamos distAny; recoletar secs)
    // Recompute any secs quickly from dist — already have arrays partially; rebuild:
    // skip — use dist only; for mean we need arrays. Fix: push in loop above.
    // I forgot to push firstReplyAny — fix inline by recomputing from newLeadIds is heavy;
    // patch: during the loop I should have pushed. Let me fix the loop... already written.
    // I'll recompute lightly:

    const sortedSale = saleLatencies.sort((a, b) => a - b)

    const porAtendente = [
      {
        nome: scope.account.name,
        leads_atendidos: newLeadIds.length,
        mediana_1a_resposta_seg: percentile(sortedHuman, 50),
        mensagens_enviadas: volume.enviadas_humano + volume.enviadas_celular,
        orcamentos: quotes.length,
        vendas: purchases.length,
      },
    ]

    return {
      periodo: { desde: formatSp(desde), ate: formatSp(ate) },
      leads_novos: newLeadIds.length,
      tempo_1a_resposta: {
        sem_automacao: {
          media_seg: mean(sortedHuman),
          mediana_seg: percentile(sortedHuman, 50),
          p90_seg: percentile(sortedHuman, 90),
          distribuicao: distHuman,
        },
        com_automacao: {
          media_seg: mean(sortedAny),
          mediana_seg: percentile(sortedAny, 50),
          p90_seg: percentile(sortedAny, 90),
          distribuicao: distAny,
        },
        horario_comercial_distribuicao_humano: distHumanBiz,
      },
      sem_resposta: semResposta,
      leads_pararam_de_responder: {
        total: pararamTotal,
        por_etapa: pararamPorEtapa,
      },
      follow_up: {
        base: followupN,
        pct_com_pelo_menos_1_toque: followupN ? Math.round((1000 * followupComToque) / followupN) / 10 : null,
        media_toques: followupN ? Math.round((10 * toquesSum) / followupN) / 10 : null,
        media_dias_ate_ultimo_toque: followupN ? Math.round((10 * diasUltimoToqueSum) / followupN) / 10 : null,
      },
      conversao: {
        leads_novos: newLeadIds.length,
        orcamentos: quotes.length,
        vendas: purchases.length,
        pct_orcamento: newLeadIds.length ? Math.round((1000 * quotes.length) / newLeadIds.length) / 10 : null,
        pct_venda: newLeadIds.length ? Math.round((1000 * purchases.length) / newLeadIds.length) / 10 : null,
        valor_total_vendido: valorTotal,
        ticket_medio: saleAmounts.length ? valorTotal / saleAmounts.length : null,
        tempo_medio_ate_venda_seg: mean(sortedSale),
      },
      por_atendente: porAtendente,
      mapa_horario_leads: heatmap,
      volume_mensagens: volume,
    }
  })
}

async function amostraConversas(actor, args = {}) {
  return withScope(actor, args.conta, "amostra_conversas", args, async (scope) => {
    const accountId = scope.accountId
    const desde = parseDate(args.desde)
    const ate = parseDate(args.ate, true)
    if (!desde || !ate) return { erro: "desde e ate são obrigatórios." }
    const tamanho = clampLimit(args.tamanho, 20, 40)

    const convos = await db().crmConversation.findMany({
      where: {
        userId: accountId,
        NOT: { remoteJid: { endsWith: "@g.us" } },
        contact: { archived: false },
      },
      select: {
        id: true,
        contactId: true,
        lastMessageAt: true,
        lastMessageFromMe: true,
        createdAt: true,
      },
      orderBy: { lastMessageAt: "desc" },
      take: 2000,
    })

    const firstLeads = convos.length
      ? await db().$queryRaw`
          SELECT DISTINCT ON ("conversationId") "conversationId", "timestamp"
          FROM "CrmMessage"
          WHERE "userId" = ${accountId}
            AND "fromMe" = false
            AND "conversationId" IN (${Prisma.join(convos.map((c) => c.id))})
          ORDER BY "conversationId", "timestamp" ASC
        `
      : []
    const firstMap = new Map(firstLeads.map((r) => [r.conversationId, r.timestamp]))

    const purchases = await db().crmContactActivity.findMany({
      where: {
        userId: accountId,
        type: "purchase_confirmed",
        createdAt: { gte: desde, lte: ate },
      },
      select: { contactId: true },
    })
    const quotes = await db().crmContactActivity.findMany({
      where: {
        userId: accountId,
        type: "quote_saved",
        createdAt: { gte: desde, lte: ate },
      },
      select: { contactId: true },
    })
    const sold = new Set(purchases.map((p) => p.contactId))
    const quoted = new Set(quotes.map((q) => q.contactId))

    const cats = {
      convertidas: [],
      orcamento_sem_venda: [],
      pararam_no_meio: [],
      nunca_ou_lentas: [],
      recentes: [],
    }

    const authorCtx = await loadAuthorContext(accountId)

    for (const c of convos) {
      const first = firstMap.get(c.id)
      if (!first) continue
      const ft = new Date(first)
      if (ft < desde || ft > ate) continue

      if (sold.has(c.contactId)) cats.convertidas.push(c.id)
      else if (quoted.has(c.contactId)) cats.orcamento_sem_venda.push(c.id)

      if (c.lastMessageFromMe && c.lastMessageAt) {
        const ageH = (Date.now() - new Date(c.lastMessageAt).getTime()) / 3600000
        if (ageH > 24) cats.pararam_no_meio.push(c.id)
      }
    }

    // nunca / lentas: precisa 1ª resposta humana
    for (const c of convos.slice(0, 400)) {
      const first = firstMap.get(c.id)
      if (!first) continue
      const ft = new Date(first)
      if (ft < desde || ft > ate) continue
      const outs = await db().crmMessage.findMany({
        where: {
          conversationId: c.id,
          userId: accountId,
          fromMe: true,
          timestamp: { gte: ft },
        },
        orderBy: { timestamp: "asc" },
        take: 20,
        select: { source: true, sentBySource: true, timestamp: true, fromMe: true, body: true, flowId: true, sentByUserId: true },
      })
      let humanAt = null
      for (const m of outs) {
        const a = resolveMessageAuthor(m, authorCtx)
        if (isHumanOrPhoneAuthor(a.autor)) {
          humanAt = m.timestamp
          break
        }
      }
      if (!humanAt || (humanAt.getTime() - ft.getTime()) / 3600000 > 24) {
        cats.nunca_ou_lentas.push(c.id)
      }
    }

    cats.recentes = convos
      .filter((c) => {
        const first = firstMap.get(c.id)
        if (!first) return false
        const ft = new Date(first)
        return ft >= desde && ft <= ate
      })
      .slice(0, tamanho)
      .map((c) => c.id)

    const perCat = Math.max(1, Math.floor(tamanho / 5))
    const amostra = []
    const used = new Set()
    const pushCat = (motivo, ids, n) => {
      let added = 0
      for (const id of ids) {
        if (used.has(id)) continue
        used.add(id)
        amostra.push({ conversation_id: id, motivo })
        added += 1
        if (added >= n) break
      }
      return added
    }

    const got = {
      convertidas: pushCat("convertida_com_venda", cats.convertidas, perCat),
      orcamento_sem_venda: pushCat("orcamento_sem_venda", cats.orcamento_sem_venda, perCat),
      pararam_no_meio: pushCat("respondeu_e_parou", cats.pararam_no_meio, perCat),
      nunca_ou_lentas: pushCat("nunca_respondida_ou_mais_24h", cats.nunca_ou_lentas, perCat),
      recentes: pushCat("recente", cats.recentes, perCat),
    }

    if (amostra.length < tamanho) {
      const need = tamanho - amostra.length
      const pool = [...cats.recentes, ...cats.pararam_no_meio, ...cats.nunca_ou_lentas, ...cats.convertidas]
      pushCat("completado_de_outras_categorias", pool, need)
    }

    return {
      tamanho_pedido: tamanho,
      retornados: amostra.length,
      proporcao_por_categoria: got,
      amostra,
      notas: Object.entries(got)
        .filter(([, n]) => n < perCat)
        .map(([k, n]) => `Categoria ${k} só tinha ${n} casos; restante completado com outras.`),
    }
  })
}

async function vendasEOrcamentos(actor, args = {}) {
  return withScope(actor, args.conta, "vendas_e_orcamentos", args, async (scope) => {
    const accountId = scope.accountId
    const desde = parseDate(args.desde)
    const ate = parseDate(args.ate, true)
    if (!desde || !ate) return { erro: "desde e ate são obrigatórios." }

    const rows = await db().crmContactActivity.findMany({
      where: {
        userId: accountId,
        type: { in: ["quote_saved", "purchase_confirmed"] },
        createdAt: { gte: desde, lte: ate },
      },
      orderBy: { createdAt: "desc" },
      include: {
        contact: {
          select: {
            id: true,
            name: true,
            phone: true,
            conversation: {
              select: { id: true, kanbanStage: { select: { name: true } } },
            },
          },
        },
      },
      take: 500,
    })

    const itens = rows.map((r) => ({
      tipo: r.type === "purchase_confirmed" ? "venda" : "orcamento",
      conversation_id: r.contact?.conversation?.id || null,
      contato: {
        nome: r.contact?.name || null,
        telefone: maskPhone(r.contact?.phone),
      },
      valor: Number.isFinite(Number(r.payload?.amount)) ? Number(r.payload.amount) : null,
      data: formatSp(r.createdAt),
      vendedor: r.payload?.sellerName || r.payload?.vendedor || scope.account.name,
      etapa_atual: r.contact?.conversation?.kanbanStage?.name || null,
    }))

    const vendas = itens.filter((i) => i.tipo === "venda")
    const orcamentos = itens.filter((i) => i.tipo === "orcamento")
    const soma = (arr) => arr.reduce((a, b) => a + (b.valor || 0), 0)

    return {
      retornados: itens.length,
      itens,
      totais: {
        vendas: vendas.length,
        orcamentos: orcamentos.length,
        valor_vendas: soma(vendas),
        valor_orcamentos: soma(orcamentos),
      },
    }
  })
}

async function saudeEventosMetaScanner(actor, args = {}) {
  return withScope(actor, args.conta, "saude_eventos_meta", args, async (scope) => {
    const accountId = scope.accountId
    const desde = parseDate(args.desde) || new Date(Date.now() - 7 * 86400000)
    const ate = parseDate(args.ate, true) || new Date()

    const integration = await db().metaIntegration.findUnique({
      where: { userId: accountId },
      select: { enabled: true, pixelId: true, sendMode: true },
    })

    const deliveries = await db().metaEventDelivery.findMany({
      where: {
        userId: accountId,
        createdAt: { gte: desde, lte: ate },
      },
      select: {
        eventName: true,
        httpOk: true,
        eventsReceived: true,
        error: true,
        createdAt: true,
      },
    })

    const byEvent = {}
    let erros = 0
    for (const d of deliveries) {
      const name = d.eventName || "unknown"
      if (!byEvent[name]) byEvent[name] = { total: 0, ok: 0, falha: 0 }
      byEvent[name].total += 1
      if (d.httpOk && (d.eventsReceived == null || d.eventsReceived >= 1)) byEvent[name].ok += 1
      else {
        byEvent[name].falha += 1
        erros += 1
      }
    }

    return {
      meta_conectada: Boolean(integration?.enabled),
      pixelId: integration?.pixelId ? `${String(integration.pixelId).slice(0, 4)}…` : null,
      periodo: { desde: formatSp(desde), ate: formatSp(ate) },
      por_evento: byEvent,
      total_deliveries: deliveries.length,
      erros,
    }
  })
}

module.exports = {
  listarContas,
  resumoConta,
  buscarContatos,
  verConversa,
  transcreverAudio,
  metricasAtendimento,
  amostraConversas,
  vendasEOrcamentos,
  saudeEventosMetaScanner,
  scannerScope,
  withScope,
}

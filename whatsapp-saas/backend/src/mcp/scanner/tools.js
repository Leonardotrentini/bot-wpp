const { Prisma } = require("@prisma/client")
const quadrosLib = require("../../lib/crmQuadros")
const { getPrismaReadonly } = require("../../lib/prismaReadonly")
const { prisma } = require("../../lib/prisma")
const { noReplyCandidateWhere } = require("../../lib/crmFlows")
const { buildConversationSearchClauses } = require("../../lib/participantIdentity")
const { normalizeMessageMediaKind } = require("../../lib/crmCore")
const {
  extractAudioDurationSec,
  findTranscriptsByMessageIds,
  loadAudioPayloadForMessage,
  MAX_AUDIO_SEC,
} = require("../../lib/mcpAudioTranscript")
const { transcribeAudioBase64 } = require("../../lib/crmAiAudio")
const { getMcpCrmDeps } = require("../deps")
const { scannerScope } = require("./scope")
const {
  maskPhone,
  displayContactName,
  maskPhonesInText,
  slugify,
  formatSp,
  truncateText,
} = require("./mask")
const {
  resolveMessageAuthor,
  buildFlowBodyIndex,
  buildQuickReplyIndex,
  normalizeBody,
  isHumanOrPhoneAuthor,
  AUTHORSHIP_RELIABLE_SINCE_NOTE,
  AUTHOR_DEFINITIONS,
} = require("./authorship")
const { scannerAudioDailyLimit, isAccountBlocked, scannerContaConfig, checkScannerWriteAllowed } = require("./config")
const { resolveLeadOrigin, loadFirstLeadMessages } = require("./origin")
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

async function mapInBatches(items, size, fn) {
  const out = []
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))))
  }
  return out
}

/**
 * Lista TODAS as contas legíveis pelo admin (exceto blocklist).
 * Cada conta = um User (dono ou vendedor). Contas da mesma empresa aparecem em `empresas`.
 */
async function listarContas(actor, args = {}) {
  const busca = String(args.busca || "").trim()
  const soAtivas = Boolean(args.so_ativas)
  const ordenarPor = ["ultima_mensagem", "leads_30d", "nome"].includes(args.ordenar_por)
    ? args.ordenar_por
    : "ultima_mensagem"
  const since30 = new Date(Date.now() - 30 * 86400000)

  const users = await db().user.findMany({
    where: busca
      ? {
          OR: [
            { name: { contains: busca, mode: "insensitive" } },
            { id: busca },
            { organizationMember: { organization: { name: { contains: busca, mode: "insensitive" } } } },
          ],
        }
      : undefined,
    orderBy: { name: "asc" },
    take: 1000,
    select: {
      id: true,
      name: true,
      createdAt: true,
      whatsappConnection: {
        select: { phone: true, phoneDigits: true, connected: true, status: true },
      },
      organizationMember: {
        select: {
          role: true,
          organizationId: true,
          organization: { select: { id: true, name: true } },
        },
      },
    },
  })

  const blockedCount = users.filter((u) => isAccountBlocked(u.id)).length
  const visible = users.filter((u) => !isAccountBlocked(u.id))
  const ids = visible.map((u) => u.id)

  const totals = ids.length
    ? await db().crmConversation.groupBy({
        by: ["userId"],
        where: {
          userId: { in: ids },
          status: { not: "archived" },
          NOT: { remoteJid: { endsWith: "@g.us" } },
          contact: { archived: false },
        },
        _count: { _all: true },
      })
    : []
  const totalByUser = new Map(totals.map((r) => [r.userId, r._count._all]))

  const leads30 = ids.length
    ? await db().$queryRaw`
        SELECT c."userId" AS "userId", COUNT(*)::int AS n
        FROM "CrmConversation" c
        JOIN LATERAL (
          SELECT MIN(m."timestamp") AS first_at
          FROM "CrmMessage" m
          WHERE m."conversationId" = c."id" AND m."fromMe" = false
        ) f ON true
        WHERE c."userId" IN (${Prisma.join(ids)})
          AND c."remoteJid" NOT LIKE '%@g.us'
          AND f.first_at >= ${since30}
        GROUP BY c."userId"
      `
    : []
  const leadsByUser = new Map(leads30.map((r) => [r.userId, Number(r.n) || 0]))

  const lastInbound = await mapInBatches(visible, 8, async (u) => {
    const row = await db().crmMessage.findFirst({
      where: {
        userId: u.id,
        fromMe: false,
        conversation: { NOT: { remoteJid: { endsWith: "@g.us" } } },
      },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true },
    })
    return [u.id, row?.timestamp || null]
  })
  const lastByUser = new Map(lastInbound)

  let contas = visible.map((u) => {
    const last = lastByUser.get(u.id)
    return {
      id: u.id,
      nome: u.name,
      slug: slugify(u.name),
      empresa: u.organizationMember?.organization?.name || null,
      empresa_id: u.organizationMember?.organizationId || null,
      papel: u.organizationMember?.role || null,
      telefone_conectado: maskPhone(u.whatsappConnection?.phoneDigits || u.whatsappConnection?.phone),
      whatsapp: u.whatsappConnection?.connected ? "conectado" : "desconectado",
      total_conversas_1a1: totalByUser.get(u.id) || 0,
      leads_30d: leadsByUser.get(u.id) || 0,
      ultima_mensagem_recebida: formatSp(last),
      criada_em: formatSp(u.createdAt),
      _last: last ? new Date(last).getTime() : 0,
    }
  })

  if (soAtivas) {
    contas = contas.filter((c) => c.whatsapp === "conectado" && c._last >= since30.getTime())
  }
  if (ordenarPor === "leads_30d") contas.sort((a, b) => b.leads_30d - a.leads_30d || b._last - a._last)
  else if (ordenarPor === "nome") contas.sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"))
  else contas.sort((a, b) => b._last - a._last)

  const empresasMap = new Map()
  for (const c of contas) {
    if (!c.empresa_id) continue
    if (!empresasMap.has(c.empresa_id)) {
      empresasMap.set(c.empresa_id, { empresa: c.empresa, empresa_id: c.empresa_id, contas: [] })
    }
    empresasMap.get(c.empresa_id).contas.push({ id: c.id, nome: c.nome, papel: c.papel })
  }
  const empresas = [...empresasMap.values()].filter((e) => e.contas.length > 1)

  const result = contas.map(({ _last, ...rest }) => rest)

  await logScannerAccess({
    actorEmail: actor.email,
    actorUserId: actor.userId,
    tool: "listar_contas",
    accountId: null,
    params: { busca: busca || null, so_ativas: soAtivas, ordenar_por: ordenarPor },
    resultCount: result.length,
  })

  return {
    total: result.length,
    filtros: { busca: busca || null, so_ativas: soAtivas, ordenar_por: ordenarPor },
    nota:
      "Cada conta é um login do CRM (dono ou vendedor). Leads ficam na conta de quem atende; para auditar uma empresa com vários vendedores, rode o scanner em cada conta listada em `empresas`.",
    contas: result,
    ...(empresas.length ? { empresas_com_varias_contas: empresas } : {}),
    contas_bloqueadas: blockedCount,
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

    // Quadros (só conta com a flag ligada): cada etapa ganha o nome do quadro. Sem flag: saída igual a antes.
    const quadrosOn = await quadrosLib.isQuadrosEnabled(db(), accountId)
    const quadros = quadrosOn ? await quadrosLib.listQuadros(db(), accountId, { incluirArquivados: true }) : []
    const quadroNome = new Map(quadros.map((q) => [q.id, q.nome]))
    const defaultNome = quadros.find((q) => q.padrao)?.nome || null
    if (quadrosOn) {
      const ids = await db().crmKanbanStage.findMany({ where: { userId: accountId }, select: { id: true, quadroId: true } })
      const qOf = new Map(ids.map((r) => [r.id, r.quadroId]))
      for (const st of stages) st.quadro = quadroNome.get(qOf.get(st.id)) || defaultNome
    }
    const porEtapa = []
    for (const stage of stages) {
      const quantidade = await db().crmConversation.count({
        where: { ...baseConvoWhere(accountId), kanbanStageId: stage.id },
      })
      porEtapa.push({ etapa: stage.name, etapaId: stage.id, ...(quadrosOn ? { quadro: stage.quadro } : {}), quantidade })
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
    // Um agente prometeu retorno de uma pessoa: quem deve resposta somos nós, o lead não sumiu.
    const esperandoIds = await require("../../lib/humanPending").openConversationIds(prisma, accountId)
    if (esperandoIds.length) stalledWhere.id = { notIn: esperandoIds }
    // noReplyCandidateWhere = NÓS falamos por último e o lead não respondeu (lead sumiu)
    const semResposta = await db().crmConversation.count({ where: stalledWhere })
    const leadEsperando = await db().crmConversation.count({
      where: {
        ...baseConvoWhere(accountId),
        lastMessageFromMe: false,
        lastMessageAt: { lt: threshold },
      },
    })
    const totalConversas = await db().crmConversation.count({ where: baseConvoWhere(accountId) })
    const statusRows = await db().crmConversation.groupBy({
      by: ["status"],
      where: baseConvoWhere(accountId),
      _count: { _all: true },
    })
    const porStatus = Object.fromEntries(statusRows.map((r) => [r.status || "(vazio)", r._count._all]))

    // SDR de IA (crmAiSdrVesto) não usa CrmAiAgent: detecta pelo estado por conversa e envios recentes.
    const since30 = new Date(Date.now() - 30 * 86400000)
    const [sdrConversas, sdrMsgs30d] = await Promise.all([
      db().crmAiSdrState.count({ where: { userId: accountId, enabled: true } }).catch(() => null),
      db()
        .crmMessage.count({
          where: {
            userId: accountId,
            fromMe: true,
            timestamp: { gte: since30 },
            OR: [{ sentBySource: "agente_ia" }, { source: { in: ["sdr", "ai", "ai_sdr", "ai_agent"] } }],
          },
        })
        .catch(() => null),
    ])

    return {
      conta: {
        id: scope.account.id,
        nome: scope.account.name,
        slug: slugify(scope.account.name),
      },
      porEtapa,
      porTag,
      total_conversas: totalConversas,
      conversas_por_status: porStatus,
      conversas_nota:
        "total_conversas = todas as conversas 1:1 não arquivadas, em qualquer etapa (inclui Fechado/DESCARTE). Status open/pending/resolved vem do CRM.",
      parados_ha_horas: {
        horas: Number.isFinite(hours) && hours > 0 ? hours : 24,
        lead_sumiu: semResposta,
        lead_esperando_resposta: leadEsperando,
        esperando_a_gente: esperandoIds.length,
        nota: "lead_sumiu = nossa mensagem foi a última e o lead não respondeu há mais de X horas (conversas open). lead_esperando_resposta = o lead falou por último e ninguém respondeu há mais de X horas. esperando_a_gente = um agente prometeu retorno de uma pessoa e ninguém respondeu ainda (foto de agora, qualquer tempo; não entra em lead_sumiu).",
      },
      estrutura: {
        ...(quadrosOn
          ? { quadros: quadros.map((q) => ({ id: q.id, nome: q.nome, padrao: q.padrao, entradaDeLeads: q.entradaDeLeads, arquivado: q.arquivado })) }
          : {}),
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
        automacoes_no_aparelho: (await detectAutoPhoneTexts(accountId)).map((r) => ({
          texto: maskPhonesInText(r.body).slice(0, 160),
          conversas_30d: r.conversas,
          mediana_seg_apos_msg_anterior: r.mediana_seg,
        })),
        sdr_ia: {
          conversas_com_sdr_ligado: sdrConversas,
          mensagens_ia_ultimos_30d: sdrMsgs30d,
          ativo: Boolean(agents.length || (sdrMsgs30d && sdrMsgs30d > 0)),
        },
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

/** Etapa por nome: no quadro informado ou, sem quadro, no quadro padrão (nomes podem repetir entre quadros). */
async function resolveStage(accountId, name, quadro = null) {
  if (!name) return null
  const extra = { name: { equals: String(name).trim(), mode: "insensitive" } }
  let where = quadrosLib.defaultBoardStageWhere(accountId, extra)
  if (quadro != null && String(quadro).trim()) {
    const rb = await quadrosLib.resolveBoard(db(), accountId, String(quadro), { permitirArquivado: true })
    if (!rb.ok) return null
    if (rb.board) where = quadrosLib.boardStageWhere(rb.board, extra)
  }
  return db().crmKanbanStage.findFirst({ where, select: { id: true, name: true } })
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
      const stage = await resolveStage(accountId, args.etapa, args.quadro)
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
    const orderBy = [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }]
    const postFilter = Boolean(desde || ate || args.com_venda != null || args.com_orcamento != null || args.origem)

    const loadMoney = async (contactIds) => {
      const map = new Map()
      if (!contactIds.length) return map
      const activities = await db().crmContactActivity.findMany({
        where: {
          userId: accountId,
          contactId: { in: contactIds },
          type: { in: ["quote_saved", "purchase_confirmed"] },
        },
        orderBy: { createdAt: "desc" },
        select: { contactId: true, type: true, payload: true },
      })
      for (const a of activities) {
        if (!map.has(a.contactId)) map.set(a.contactId, { quote: null, sale: null })
        const slot = map.get(a.contactId)
        const amount = Number(a.payload?.amount)
        if (a.type === "quote_saved" && slot.quote == null) slot.quote = Number.isFinite(amount) ? amount : 0
        if (a.type === "purchase_confirmed" && slot.sale == null) slot.sale = Number.isFinite(amount) ? amount : 0
      }
      return map
    }

    const contaCfg = scannerContaConfig(accountId)
    // 1ª msg do lead (timestamp + texto) por conversa; origem = trafego/provavel_trafego/organico/desconhecido.
    let firstLeadMsgs = new Map()
    const loadFirstLead = async (convoIds) => {
      firstLeadMsgs = await loadFirstLeadMessages(db(), accountId, convoIds)
      return new Map([...firstLeadMsgs.entries()].map(([k, r]) => [k, r.timestamp]))
    }
    const originOf = (convoId, contact) => resolveLeadOrigin(contact, firstLeadMsgs.get(convoId) || null, contaCfg)
    const origemTarget = (() => {
      const want = String(args.origem || "").toLowerCase()
      if (!want) return null
      if (want.includes("provavel")) return "provavel_trafego"
      if (want.includes("ctwa") || want.includes("anuncio") || want.includes("anúncio") || want.includes("trafego")) return "trafego"
      if (want.includes("organ")) return "organico"
      if (want.includes("descon")) return "desconhecido"
      return null
    })()

    let totalAll
    let pageIds
    let firstByConvo
    let byContact
    if (postFilter) {
      // Filtros que dependem de mensagens/atividades: filtra o conjunto inteiro ANTES de paginar.
      const candidates = await db().crmConversation.findMany({
        where,
        orderBy,
        take: 20000,
        select: {
          id: true,
          contactId: true,
          contact: { select: { customFields: true } },
        },
      })
      firstByConvo = await loadFirstLead(candidates.map((c) => c.id))
      byContact = await loadMoney(candidates.map((c) => c.contactId).filter(Boolean))
      const matched = candidates.filter((row) => {
        const first = firstByConvo.get(row.id)
        if (desde && (!first || new Date(first) < desde)) return false
        if (ate && (!first || new Date(first) > ate)) return false
        const money = byContact.get(row.contactId) || {}
        if (args.com_venda === true && money.sale == null) return false
        if (args.com_venda === false && money.sale != null) return false
        if (args.com_orcamento === true && money.quote == null) return false
        if (args.com_orcamento === false && money.quote != null) return false
        if (origemTarget && originOf(row.id, row.contact).origem !== origemTarget) return false
        return true
      })
      totalAll = matched.length
      pageIds = matched.slice(skip, skip + limit).map((r) => r.id)
    } else {
      totalAll = await db().crmConversation.count({ where })
      const page = await db().crmConversation.findMany({ where, orderBy, skip, take: limit, select: { id: true } })
      pageIds = page.map((r) => r.id)
    }

    const rowsUnordered = pageIds.length
      ? await db().crmConversation.findMany({
          where: { id: { in: pageIds } },
          include: {
            contact: { include: { tags: { include: { tag: true } } } },
            kanbanStage: true,
          },
        })
      : []
    const rowById = new Map(rowsUnordered.map((r) => [r.id, r]))
    const rows = pageIds.map((id) => rowById.get(id)).filter(Boolean)

    if (!firstByConvo) firstByConvo = await loadFirstLead(rows.map((r) => r.id))
    if (!byContact) byContact = await loadMoney(rows.map((r) => r.contactId).filter(Boolean))

    const msgCounts = rows.length
      ? await db().crmMessage.groupBy({
          by: ["conversationId"],
          where: { userId: accountId, conversationId: { in: rows.map((r) => r.id) } },
          _count: { _all: true },
        })
      : []
    const countByConvo = new Map(msgCounts.map((r) => [r.conversationId, r._count._all]))

    const contatos = rows.map((row) => {
      const money = byContact.get(row.contactId) || {}
      const first = firstByConvo.get(row.id)
      const origin = originOf(row.id, row.contact)
      return {
        conversation_id: row.id,
        contato_id: row.contactId,
        nome: displayContactName(row.contact?.name, row.contact?.phone),
        telefone: maskPhone(row.contact?.phone),
        etapa: row.kanbanStage?.name || null,
        tags: (row.contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
        ...origin,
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
      ...(postFilter
        ? { nota: "desde/ate filtram pela 1ª mensagem do lead (mesmo critério de leads_novos em metricas_atendimento)." }
        : {}),
    }
  })
}

/**
 * Textos que o APARELHO manda iguais para muitos leads, poucos segundos depois da mensagem anterior:
 * saudação/ausência do WhatsApp Business ou bot externo. Sem isso, essas respostas contam como "humano no celular".
 * Critério: >= 8 conversas diferentes nos últimos 30 dias e mediana <= 20s desde a mensagem anterior.
 */
const autoPhoneCache = new Map()
async function detectAutoPhoneTexts(accountId) {
  const hit = autoPhoneCache.get(accountId)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.rows
  const since = new Date(Date.now() - 30 * 86400000)
  let rows = []
  try {
    rows = await db().$queryRaw`
      SELECT body,
             COUNT(DISTINCT cid)::int AS conversas,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY delta) AS mediana_seg
      FROM (
        SELECT m."body" AS body,
               m."conversationId" AS cid,
               m."fromMe" AS from_me,
               m."sentBySource" AS sbs,
               m."source" AS src,
               EXTRACT(EPOCH FROM (m."timestamp" - LAG(m."timestamp") OVER (PARTITION BY m."conversationId" ORDER BY m."timestamp"))) AS delta
        FROM "CrmMessage" m
        WHERE m."userId" = ${accountId}
          AND m."timestamp" >= ${since}
      ) t
      WHERE from_me = true
        AND (sbs = 'celular' OR (sbs IS NULL AND src IN ('webhook', 'import')))
        AND length(coalesce(body, '')) >= 12
        AND delta IS NOT NULL
      GROUP BY body
      HAVING COUNT(DISTINCT cid) >= 8
         AND percentile_cont(0.5) WITHIN GROUP (ORDER BY delta) <= 20
      ORDER BY conversas DESC
      LIMIT 30
    `
  } catch (err) {
    console.error("[mcp-scanner] auto-aparelho:", err?.message || err)
    rows = []
  }
  const out = rows.map((r) => ({
    body: String(r.body || ""),
    conversas: Number(r.conversas) || 0,
    mediana_seg: r.mediana_seg != null ? Math.round(Number(r.mediana_seg) * 10) / 10 : null,
  }))
  autoPhoneCache.set(accountId, { at: Date.now(), rows: out })
  return out
}

async function loadAuthorContext(accountId, accountName = null) {
  const [flows, users, quickReplies] = await Promise.all([
    // inclui fluxos apagados: mensagens antigas podem ter vindo deles
    db().crmFlow.findMany({
      where: { userId: accountId },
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
    db().crmQuickReply.findMany({
      where: { userId: accountId },
      select: { id: true, shortcut: true, title: true, body: true },
    }),
  ])
  const flowNames = new Map(flows.map((f) => [f.id, f.name]))
  const usersById = new Map(users.map((u) => [u.id, u]))
  const autoPhone = await detectAutoPhoneTexts(accountId)
  return {
    autoPhoneBodies: new Set(autoPhone.map((r) => normalizeBody(r.body))),
    flowBodies: buildFlowBodyIndex(flows),
    quickReplyBodies: buildQuickReplyIndex(quickReplies),
    flowNames,
    usersById,
    accountName: accountName || usersById.get(accountId)?.name || null,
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

    const authorCtx = await loadAuthorContext(accountId, scope.account.name)
    const mascararTexto = args.mascarar_texto !== false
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
        ...(author.atalho ? { atalho: author.atalho } : {}),
        ...(author.base ? { base_inferencia: author.base } : {}),
        tipo: mediaKind || m.type || "text",
        message_id: m.id,
        texto: truncateText(
          m.body && String(m.body).trim()
            ? mascararTexto
              ? maskPhonesInText(String(m.body).trim())
              : String(m.body).trim()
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
        entry.duracao_seg = extractAudioDurationSec(m) ?? transcripts.get(m.id)?.durationSec ?? null
        if (transcripts.get(m.id)?.text) {
          entry.transcricao = mascararTexto
            ? maskPhonesInText(transcripts.get(m.id).text)
            : transcripts.get(m.id).text
        }
      }
      timeline.push({ ...entry, _ts: m.timestamp?.getTime?.() || 0 })
    }

    // Nome atual das tags/etapas pelo id (o payload guarda o nome da época, às vezes truncado)
    const tagIds = [...new Set(activities.map((a) => a.payload?.tagId).filter(Boolean))]
    const stageIds = [...new Set(activities.map((a) => a.payload?.stageId).filter(Boolean))]
    const [tagRows, stageRows] = await Promise.all([
      tagIds.length
        ? db().crmTag.findMany({ where: { id: { in: tagIds } }, select: { id: true, name: true } })
        : [],
      stageIds.length
        ? db().crmKanbanStage.findMany({ where: { id: { in: stageIds } }, select: { id: true, name: true } })
        : [],
    ])
    const tagNameById = new Map(tagRows.map((t) => [t.id, t.name]))
    const stageNameById = new Map(stageRows.map((s) => [s.id, s.name]))

    for (const a of activities) {
      const payload = a.payload && typeof a.payload === "object" ? { ...a.payload } : {}
      if (payload.tagId && tagNameById.has(payload.tagId)) payload.tagName = tagNameById.get(payload.tagId)
      if (payload.stageId && stageNameById.has(payload.stageId)) {
        payload.stageName = stageNameById.get(payload.stageId)
      }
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

    const firstLead = (await loadFirstLeadMessages(db(), accountId, [convo.id])).get(convo.id) || null
    const origin = resolveLeadOrigin(convo.contact, firstLead, scannerContaConfig(accountId))
    return {
      conversation_id: convo.id,
      contato: {
        id: convo.contactId,
        ...origin,
        nome: displayContactName(convo.contact?.name, convo.contact?.phone),
        telefone: maskPhone(convo.contact?.phone),
        etapa: convo.kanbanStage?.name || null,
        tags: (convo.contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
      },
      ordem,
      autoria_nota: AUTHORSHIP_RELIABLE_SINCE_NOTE,
      autores: AUTHOR_DEFINITIONS,
      mensagens: eventos,
      retornados: eventos.length,
    }
  })
}

async function countScannerTranscriptsToday(actorEmail) {
  // início do dia em São Paulo (UTC-3)
  const spNow = new Date(Date.now() - 3 * 3600000)
  const start = new Date(Date.UTC(spNow.getUTCFullYear(), spNow.getUTCMonth(), spNow.getUTCDate(), 3, 0, 0))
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
        transcricao: maskPhonesInText(cached.get(msg.id).text),
        cache: true,
        duracao_seg: cached.get(msg.id).durationSec ?? extractAudioDurationSec(msg),
      }
    }

    const durationSec = extractAudioDurationSec(msg)
    if (durationSec != null && durationSec > MAX_AUDIO_SEC) {
      return { erro: `Áudio longo (${durationSec}s; máx ${MAX_AUDIO_SEC}s).`, duracao_seg: durationSec }
    }

    // Chave da Vesto (não a do cliente): auditoria não pode gerar custo na conta do cliente.
    const apiKey = String(process.env.SCANNER_OPENAI_API_KEY || process.env.OPENAI_API_KEY || "")
      .trim()
      .replace(/^["']+|["']+$/g, "")
    const creds = {
      apiKey,
      baseUrl: String(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    }
    if (!creds.apiKey) {
      return { erro: "SCANNER_OPENAI_API_KEY / OPENAI_API_KEY não configurada no backend." }
    }

    let media
    try {
      media = await loadAudioPayloadForMessage(getMcpCrmDeps(), msg)
    } catch (err) {
      console.error("[mcp-scanner] áudio download:", err?.message || err)
      return { erro: `Não foi possível baixar o áudio: ${String(err?.message || err).slice(0, 160)}` }
    }
    if (!media?.base64) {
      return { erro: "Mídia indisponível para esta mensagem (expirou no WhatsApp ou não foi salva)." }
    }

    let text
    try {
      text = await transcribeAudioBase64({
        apiKey: creds.apiKey,
        baseUrl: creds.baseUrl,
        base64: media.base64,
        mime: media.mimetype || msg.mediaMime || "audio/ogg",
        model: process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-4o-mini-transcribe",
      })
    } catch (err) {
      console.error("[mcp-scanner] transcrição:", err?.message || err)
      return { erro: `Falha na transcrição: ${String(err?.message || err).slice(0, 160)}` }
    }
    if (!text) return { erro: "Transcrição vazia (áudio sem fala ou arquivo inválido)." }

    // Cache de transcrição (mesma tabela do MCP Vesto). Não altera a mensagem nem a conversa.
    await prisma.messageTranscript.upsert({
      where: { messageId: msg.id },
      create: {
        messageId: msg.id,
        userId: accountId,
        text: String(text),
        durationSec: durationSec ?? null,
        provider: "openai",
      },
      update: { text: String(text), durationSec: durationSec ?? null },
    })

    return {
      message_id: msg.id,
      transcricao: maskPhonesInText(String(text || "")),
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
  const hour = Number(parts.find((p) => p.type === "hour")?.value) % 24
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
    const detalhar = Boolean(args.detalhar)

    const convos = await db().crmConversation.findMany({
      where: baseConvoWhere(accountId),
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
    const convoById = new Map(convos.map((c) => [c.id, c]))

    // 1ª mensagem do lead por conversa — define "lead novo do período"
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
      firstLeadMap.set(row.conversationId, new Date(row.firstLeadAt))
      const t = new Date(row.firstLeadAt)
      if (t >= desde && t <= ate) newLeadIds.push(row.conversationId)
    }

    const authorCtx = await loadAuthorContext(accountId, scope.account.name)

    // Volume e mapa de calor: mensagens dentro do período (todas as conversas)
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

    const volume = {
      recebidas: 0,
      enviadas_humano: 0,
      enviadas_celular: 0,
      enviadas_fluxo: 0,
      enviadas_agente_ia: 0,
      enviadas_automacao_aparelho: 0,
      enviadas_api: 0,
    }
    const porMembro = new Map()
    const heatmap = {}
    for (let d = 0; d < 7; d++) heatmap[d] = Array.from({ length: 24 }, () => 0)

    for (const m of periodMsgs) {
      if (!m.fromMe) {
        volume.recebidas += 1
        const { day, hour } = spDayHour(m.timestamp)
        if (hour >= 0 && hour < 24) heatmap[day][hour] += 1
        continue
      }
      const author = resolveMessageAuthor(m, authorCtx)
      if (author.autor === "humano" || author.autor === "atalho") volume.enviadas_humano += 1
      else if (author.autor === "celular") volume.enviadas_celular += 1
      else if (author.autor === "fluxo") volume.enviadas_fluxo += 1
      else if (author.autor === "agente_ia") volume.enviadas_agente_ia += 1
      else if (author.autor === "automacao_aparelho") volume.enviadas_automacao_aparelho += 1
      else volume.enviadas_api += 1
      if (isHumanOrPhoneAuthor(author.autor)) {
        const nome = author.autor === "celular" ? `${scope.account.name} (celular)` : author.membro || scope.account.name
        porMembro.set(nome, (porMembro.get(nome) || 0) + 1)
      }
    }

    // 1ª resposta dos leads novos (busca msgs mesmo após o período)
    const emptyDist = () => ({
      "<5min": 0,
      "5-30min": 0,
      "30min-2h": 0,
      "2-24h": 0,
      ">24h": 0,
      nunca_respondido: 0,
    })
    const distHuman = emptyDist()
    const distAny = emptyDist()
    const distHumanBiz = emptyDist()
    let leadsEmHorarioComercial = 0
    const firstReplyHuman = []
    const firstReplyAny = []
    const humanSecsByMember = new Map()
    const detalhes = []

    let newLeadMsgs = new Map()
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
      for (const m of msgs) {
        if (!newLeadMsgs.has(m.conversationId)) newLeadMsgs.set(m.conversationId, [])
        newLeadMsgs.get(m.conversationId).push(m)
      }
    }

    for (const cid of newLeadIds) {
      const list = newLeadMsgs.get(cid) || []
      const firstLeadAt = firstLeadMap.get(cid)
      if (!firstLeadAt) continue
      let humanSec = null
      let anySec = null
      let humanAuthor = null
      let anyAuthor = null
      for (const m of list) {
        if (!m.fromMe || m.timestamp < firstLeadAt) continue
        const author = resolveMessageAuthor(m, authorCtx)
        const sec = (m.timestamp.getTime() - firstLeadAt.getTime()) / 1000
        if (anySec == null) {
          anySec = sec
          anyAuthor = author
        }
        if (humanSec == null && isHumanOrPhoneAuthor(author.autor)) {
          humanSec = sec
          humanAuthor = author
          break
        }
      }
      distHuman[bucketLatency(humanSec)] += 1
      distAny[bucketLatency(anySec)] += 1
      if (anySec != null) firstReplyAny.push(anySec)
      if (humanSec != null) {
        firstReplyHuman.push(humanSec)
        const nome = humanAuthor.autor === "celular" ? `${scope.account.name} (celular)` : humanAuthor.membro || scope.account.name
        if (!humanSecsByMember.has(nome)) humanSecsByMember.set(nome, [])
        humanSecsByMember.get(nome).push(humanSec)
      }
      if (inBusinessHours(firstLeadAt, hoursMap)) {
        leadsEmHorarioComercial += 1
        distHumanBiz[bucketLatency(humanSec)] += 1
      }
      if (detalhar) {
        detalhes.push({
          conversation_id: cid,
          primeira_msg_lead: formatSp(firstLeadAt),
          chegou_em_horario_comercial: inBusinessHours(firstLeadAt, hoursMap),
          primeira_resposta: anySec != null ? { autor: anyAuthor.autor, fluxo: anyAuthor.fluxo || undefined, seg: Math.round(anySec) } : null,
          primeira_resposta_humana:
            humanSec != null ? { autor: humanAuthor.autor, membro: humanAuthor.membro || undefined, seg: Math.round(humanSec) } : null,
        })
      }
    }

    // Situação atual (agora) — dos leads do período e da conta inteira
    const now = Date.now()
    const esperando = new Set(await require("../../lib/humanPending").openConversationIds(prisma, accountId))
    const situacao = (ids) => {
      const out = {
        base: ids.length,
        lead_esperando_resposta: { ">1h": 0, ">24h": 0, ">72h": 0 },
        esperando_a_gente: ids.filter((id) => esperando.has(id)).length,
        pararam_de_responder: { total: 0, por_etapa: {} },
      }
      for (const id of ids) {
        const c = convoById.get(id)
        if (!c?.lastMessageAt) continue
        const ageH = (now - new Date(c.lastMessageAt).getTime()) / 3600000
        if (!c.lastMessageFromMe) {
          if (ageH > 1) out.lead_esperando_resposta[">1h"] += 1
          if (ageH > 24) out.lead_esperando_resposta[">24h"] += 1
          if (ageH > 72) out.lead_esperando_resposta[">72h"] += 1
        } else if (ageH > 24 && !esperando.has(id)) {
          out.pararam_de_responder.total += 1
          const etapa = c.kanbanStage?.name || "(sem etapa)"
          out.pararam_de_responder.por_etapa[etapa] = (out.pararam_de_responder.por_etapa[etapa] || 0) + 1
        }
      }
      return out
    }

    // Follow-up: conversas dos leads do período paradas (última msg nossa há >24h):
    // quantos toques demos depois da última fala do lead
    const stalledIds = newLeadIds.filter((id) => {
      const c = convoById.get(id)
      return !esperando.has(id) && c?.lastMessageFromMe && c.lastMessageAt && (now - new Date(c.lastMessageAt).getTime()) / 3600000 > 24
    })
    let followupComToque = 0
    let toquesSum = 0
    let horasAteUltimoToqueSum = 0
    let horasN = 0
    for (const cid of stalledIds) {
      const list = newLeadMsgs.get(cid) || []
      let lastInbound = null
      for (const m of list) if (!m.fromMe) lastInbound = m.timestamp
      const outsAfter = list.filter((m) => m.fromMe && lastInbound && m.timestamp > lastInbound)
      // conta "toques": blocos de envio separados por >= 1h (vários balões seguidos = 1 toque)
      let toques = 0
      let prev = null
      for (const m of outsAfter) {
        if (!prev || m.timestamp.getTime() - prev.getTime() >= 3600000) toques += 1
        prev = m.timestamp
      }
      const followups = Math.max(0, toques - 1) // 1º bloco é a própria resposta
      if (followups >= 1) followupComToque += 1
      toquesSum += followups
      if (outsAfter.length && lastInbound) {
        horasAteUltimoToqueSum += (outsAfter[outsAfter.length - 1].timestamp.getTime() - lastInbound.getTime()) / 3600000
        horasN += 1
      }
    }

    // Conversão: atividades de orçamento/venda registradas no período
    const [purchases, quotes] = await Promise.all([
      db().crmContactActivity.findMany({
        where: { userId: accountId, type: "purchase_confirmed", createdAt: { gte: desde, lte: ate } },
        select: { contactId: true, payload: true, createdAt: true },
      }),
      db().crmContactActivity.findMany({
        where: { userId: accountId, type: "quote_saved", createdAt: { gte: desde, lte: ate } },
        select: { contactId: true, payload: true, createdAt: true },
      }),
    ])
    const saleAmounts = purchases.map((p) => Number(p.payload?.amount)).filter((n) => Number.isFinite(n))
    const valorTotal = saleAmounts.reduce((a, b) => a + b, 0)
    const contactToConvo = new Map(convos.map((c) => [c.contactId, c.id]))
    const saleLatencies = []
    for (const p of purchases) {
      const cid = contactToConvo.get(p.contactId)
      const first = cid ? firstLeadMap.get(cid) : null
      if (first) saleLatencies.push((p.createdAt.getTime() - first.getTime()) / 1000)
    }

    const sortedHuman = [...firstReplyHuman].sort((a, b) => a - b)
    const sortedAny = [...firstReplyAny].sort((a, b) => a - b)
    const sortedSale = saleLatencies.sort((a, b) => a - b)

    const porAtendente = [...new Set([...porMembro.keys(), ...humanSecsByMember.keys()])].map((nome) => {
      const secs = [...(humanSecsByMember.get(nome) || [])].sort((a, b) => a - b)
      return {
        nome,
        leads_com_1a_resposta_dele: secs.length,
        mediana_1a_resposta_seg: percentile(secs, 50),
        mensagens_enviadas_no_periodo: porMembro.get(nome) || 0,
      }
    })

    return {
      periodo: { desde: formatSp(desde), ate: formatSp(ate) },
      definicoes: {
        leads_novos: "conversas 1:1 (não arquivadas) cuja 1ª mensagem do lead caiu no período. Mesmo critério de buscar_contatos com desde/ate.",
        resposta_humana:
          "1ª mensagem de pessoa: autor humano, atalho ou celular. Não contam fluxo, agente_ia (SDR), api nem automacao_aparelho (texto repetido enviado em segundos pelo aparelho).",
        resposta_qualquer: "1ª mensagem enviada por qualquer autor, inclusive automação.",
        horario_comercial: "recorte dos leads que CHEGARAM em horário comercial; distribuição do tempo até a 1ª resposta humana deles.",
        situacao_agora: "foto do momento da consulta (não do período). leads_do_periodo = só os leads novos do período; conta_inteira = todas as conversas. esperando_a_gente = um agente prometeu retorno de uma pessoa e ninguém respondeu ainda; não conta em pararam_de_responder nem em follow_up.",
        follow_up: "leads do período parados (última msg nossa há >24h). Toque = bloco de envios separado por >=1h, depois da 1ª resposta à última fala do lead.",
      },
      leads_novos: newLeadIds.length,
      tempo_1a_resposta: {
        humana: {
          media_seg: mean(sortedHuman),
          mediana_seg: percentile(sortedHuman, 50),
          p90_seg: percentile(sortedHuman, 90),
          distribuicao: distHuman,
        },
        qualquer_autor: {
          media_seg: mean(sortedAny),
          mediana_seg: percentile(sortedAny, 50),
          p90_seg: percentile(sortedAny, 90),
          distribuicao: distAny,
        },
        horario_comercial: {
          leads_que_chegaram_em_horario_comercial: leadsEmHorarioComercial,
          distribuicao_resposta_humana: distHumanBiz,
        },
      },
      situacao_agora: {
        leads_do_periodo: situacao(newLeadIds),
        conta_inteira: situacao(convoIds),
      },
      follow_up: {
        base_leads_parados: stalledIds.length,
        pct_com_pelo_menos_1_follow_up: stalledIds.length ? Math.round((1000 * followupComToque) / stalledIds.length) / 10 : null,
        media_follow_ups: stalledIds.length ? Math.round((10 * toquesSum) / stalledIds.length) / 10 : null,
        media_horas_ate_ultimo_toque: horasN ? Math.round((10 * horasAteUltimoToqueSum) / horasN) / 10 : null,
      },
      conversao: {
        leads_novos: newLeadIds.length,
        orcamentos_registrados_no_periodo: quotes.length,
        vendas_registradas_no_periodo: purchases.length,
        pct_orcamento: newLeadIds.length ? Math.round((1000 * quotes.length) / newLeadIds.length) / 10 : null,
        pct_venda: newLeadIds.length ? Math.round((1000 * purchases.length) / newLeadIds.length) / 10 : null,
        valor_total_vendido: valorTotal,
        ticket_medio: saleAmounts.length ? valorTotal / saleAmounts.length : null,
        tempo_medio_ate_venda_seg: mean(sortedSale),
        nota: "orçamentos/vendas podem ser de leads que chegaram antes do período.",
      },
      por_atendente: porAtendente,
      mapa_horario_leads: heatmap,
      volume_mensagens: volume,
      ...(detalhar ? { detalhe_por_conversa: detalhes } : {}),
    }
  })
}

function spDayHour(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    hour: "numeric",
    hour12: false,
  }).formatToParts(date)
  const wd = parts.find((p) => p.type === "weekday")?.value
  const hour = Number(parts.find((p) => p.type === "hour")?.value) % 24
  const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
  return { day: map[wd] ?? 0, hour }
}

async function amostraConversas(actor, args = {}) {
  return withScope(actor, args.conta, "amostra_conversas", args, async (scope) => {
    const accountId = scope.accountId
    const desde = parseDate(args.desde)
    const ate = parseDate(args.ate, true)
    if (!desde || !ate) return { erro: "desde e ate são obrigatórios." }
    const tamanho = clampLimit(args.tamanho, 20, 40)

    // Leads cuja 1ª mensagem caiu no período, direto no SQL (contas com milhares de conversas sem mensagem)
    const leads = await db().$queryRaw`
      SELECT c."id" AS id, c."contactId" AS "contactId", c."lastMessageAt" AS "lastMessageAt",
             c."lastMessageFromMe" AS "lastMessageFromMe", f.first_at AS "firstLeadAt"
      FROM "CrmConversation" c
      JOIN "CrmContact" k ON k."id" = c."contactId"
      JOIN LATERAL (
        SELECT MIN(m."timestamp") AS first_at
        FROM "CrmMessage" m
        WHERE m."conversationId" = c."id" AND m."fromMe" = false
      ) f ON true
      WHERE c."userId" = ${accountId}
        AND c."remoteJid" NOT LIKE '%@g.us'
        AND c."status" <> 'archived'
        AND k."archived" = false
        AND f.first_at >= ${desde}
        AND f.first_at <= ${ate}
      ORDER BY c."lastMessageAt" DESC NULLS LAST
      LIMIT 3000
    `
    const totalLeads = leads.length
    if (!totalLeads) {
      return { tamanho_pedido: tamanho, retornados: 0, leads_no_periodo: 0, amostra: [], notas: ["Nenhum lead novo no período."] }
    }

    const [purchases, quotes] = await Promise.all([
      db().crmContactActivity.findMany({
        where: { userId: accountId, type: "purchase_confirmed", createdAt: { gte: desde } },
        select: { contactId: true },
      }),
      db().crmContactActivity.findMany({
        where: { userId: accountId, type: "quote_saved", createdAt: { gte: desde } },
        select: { contactId: true },
      }),
    ])
    const sold = new Set(purchases.map((p) => p.contactId))
    const quoted = new Set(quotes.map((q) => q.contactId))

    const authorCtx = await loadAuthorContext(accountId, scope.account.name)

    // 1ª resposta humana: busca só as primeiras mensagens nossas de cada lead (em lotes)
    const humanDelay = new Map()
    const ids = leads.map((l) => l.id)
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500)
      const outs = await db().crmMessage.findMany({
        where: { userId: accountId, conversationId: { in: chunk }, fromMe: true },
        orderBy: { timestamp: "asc" },
        select: { conversationId: true, source: true, sentBySource: true, sentByUserId: true, flowId: true, body: true, timestamp: true, fromMe: true },
      })
      const firstByLead = new Map(leads.slice(i, i + 500).map((l) => [l.id, new Date(l.firstLeadAt)]))
      for (const m of outs) {
        if (humanDelay.has(m.conversationId)) continue
        const first = firstByLead.get(m.conversationId)
        if (!first || m.timestamp < first) continue
        const a = resolveMessageAuthor(m, authorCtx)
        if (isHumanOrPhoneAuthor(a.autor)) humanDelay.set(m.conversationId, (m.timestamp - first) / 1000)
      }
    }

    const now = Date.now()
    const esperando = new Set(await require("../../lib/humanPending").openConversationIds(prisma, accountId))
    const cats = { convertidas: [], orcamento_sem_venda: [], pararam_no_meio: [], nunca_ou_lentas: [], recentes: [] }
    for (const l of leads) {
      if (sold.has(l.contactId)) cats.convertidas.push(l.id)
      else if (quoted.has(l.contactId)) cats.orcamento_sem_venda.push(l.id)
      const delay = humanDelay.get(l.id)
      if (delay == null || delay > 24 * 3600) cats.nunca_ou_lentas.push(l.id)
      else if (!esperando.has(l.id) && l.lastMessageFromMe && l.lastMessageAt && (now - new Date(l.lastMessageAt).getTime()) / 3600000 > 24) {
        cats.pararam_no_meio.push(l.id)
      }
    }
    cats.recentes = [...leads]
      .sort((a, b) => new Date(b.firstLeadAt) - new Date(a.firstLeadAt))
      .map((l) => l.id)

    // embaralha dentro da categoria (exceto recentes) para não pegar sempre as mesmas
    const shuffle = (arr) => {
      const a = [...arr]
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[a[i], a[j]] = [a[j], a[i]]
      }
      return a
    }

    const perCat = Math.max(1, Math.floor(tamanho / 5))
    const amostra = []
    const used = new Set()
    const pushCat = (motivo, list, n) => {
      let added = 0
      for (const id of list) {
        if (added >= n || amostra.length >= tamanho) break
        if (used.has(id)) continue
        used.add(id)
        amostra.push({ conversation_id: id, motivo })
        added += 1
      }
      return added
    }
    const got = {
      convertidas: pushCat("convertida_com_venda", cats.convertidas, perCat),
      orcamento_sem_venda: pushCat("orcamento_sem_venda", cats.orcamento_sem_venda, perCat),
      pararam_no_meio: pushCat("respondeu_e_parou", shuffle(cats.pararam_no_meio), perCat),
      nunca_ou_lentas: pushCat("sem_resposta_humana_ou_mais_24h", shuffle(cats.nunca_ou_lentas), perCat),
      recentes: pushCat("recente", cats.recentes, perCat),
    }
    if (amostra.length < tamanho) {
      const pool = [
        ...shuffle(cats.pararam_no_meio),
        ...shuffle(cats.nunca_ou_lentas),
        ...cats.convertidas,
        ...cats.orcamento_sem_venda,
        ...cats.recentes,
      ]
      pushCat("completado_de_outras_categorias", pool, tamanho - amostra.length)
    }

    return {
      tamanho_pedido: tamanho,
      retornados: amostra.length,
      leads_no_periodo: totalLeads,
      disponiveis_por_categoria: Object.fromEntries(Object.entries(cats).map(([k, v]) => [k, v.length])),
      proporcao_por_categoria: got,
      amostra,
      notas: [
        ...Object.entries(got)
          .filter(([, n]) => n < perCat)
          .map(([k, n]) => `Categoria ${k} só tinha ${n} casos; restante completado com outras.`),
        ...(totalLeads >= 3000 ? ["Período com 3000+ leads: amostra feita sobre os 3000 com mensagem mais recente."] : []),
      ],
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
        nome: displayContactName(r.contact?.name, r.contact?.phone),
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

// ------------------------------------------------------------ marcações / mídia / candidatos

async function runWriteCore(core, payload) {
  const { ScannerWriteError } = require("./marcacoes")
  try {
    return await core(payload)
  } catch (err) {
    if (err instanceof ScannerWriteError) return { ok: false, erro: err.message }
    throw err
  }
}

function marcacoesModule() {
  return require("./marcacoes")
}

async function marcarQualificado(actor, args = {}) {
  return withScope(actor, args.conta, "marcar_qualificado", args, (scope) =>
    runWriteCore(marcacoesModule().marcarQualificadoCore, { actor, accountId: scope.accountId, args }),
  )
}

async function registrarOrcamentoScanner(actor, args = {}) {
  return withScope(actor, args.conta, "registrar_orcamento", args, (scope) =>
    runWriteCore(marcacoesModule().registrarOrcamentoCore, { actor, accountId: scope.accountId, args }),
  )
}

async function registrarVendaScanner(actor, args = {}) {
  return withScope(actor, args.conta, "registrar_venda", args, (scope) =>
    runWriteCore(marcacoesModule().registrarVendaCore, { actor, accountId: scope.accountId, args }),
  )
}

async function desfazerMarcacao(actor, args = {}) {
  const id = String(args.marcacao_id || "").trim()
  const row = id ? await prisma.scannerMarcacao.findFirst({ where: { id }, select: { contaId: true } }) : null
  if (!row) {
    await logScannerAccess({
      actorEmail: actor.email,
      actorUserId: actor.userId,
      tool: "desfazer_marcacao",
      params: args,
      resultCount: 0,
    })
    return { ok: false, erro: "Marcação não encontrada (informe marcacao_id de listar_marcacoes)." }
  }
  return withScope(actor, row.contaId, "desfazer_marcacao", args, () =>
    runWriteCore(marcacoesModule().desfazerMarcacaoCore, { actor, args }),
  )
}

async function listarMarcacoes(actor, args = {}) {
  return withScope(actor, args.conta, "listar_marcacoes", args, (scope) =>
    runWriteCore(marcacoesModule().listarMarcacoesCore, { accountId: scope.accountId, args }),
  )
}

async function verMidia(actor, args = {}) {
  const { verMidiaCore } = require("./media")
  return withScope(actor, args.conta, "ver_midia", args, (scope) => verMidiaCore({ accountId: scope.accountId, args }))
}

async function candidatosMarcacao(actor, args = {}) {
  const { candidatosMarcacaoCore } = require("./candidatos")
  return withScope(actor, args.conta, "candidatos_marcacao", args, (scope) =>
    candidatosMarcacaoCore({ db: db(), accountId: scope.accountId, args, cfg: scannerContaConfig(scope.accountId) }),
  )
}

// ---------------------------------------------------------------- Quadros

async function listarQuadrosScanner(actor, args = {}) {
  return withScope(actor, args.conta, "listar_quadros", args, async (scope) => {
    const { listarQuadros } = require("../tools")
    const out = await listarQuadros(scope.accountId)
    return { conta: scope.accountId, ...out, retornados: out.quadros.length }
  })
}

/** Trava comum das escritas de quadro: SCANNER_WRITE_* + flag de quadros ligada na conta. */
async function quadrosWriteGate(accountId) {
  const gate = checkScannerWriteAllowed(accountId)
  if (!gate.ok) return { ok: false, erro: gate.erro }
  if (!(await quadrosLib.isQuadrosEnabled(db(), accountId))) {
    return { ok: false, erro: "Quadros não estão habilitados nesta conta (flag quadrosHabilitado desligada). Nada foi feito." }
  }
  return { ok: true }
}

async function criarQuadroScanner(actor, args = {}) {
  return withScope(actor, args.conta, "criar_quadro", args, async (scope) => {
    const accountId = scope.accountId
    const g = await quadrosWriteGate(accountId)
    if (!g.ok) return { ok: false, erro: g.erro }
    const nome = String(args.nome || "").trim().slice(0, 60)
    if (!nome) return { ok: false, erro: "Informe o nome do quadro." }
    const dryRun = args.dry_run !== false
    const info = await require("../../lib/crmQuadrosEmpresa").orgInfo(prisma, accountId)
    if (!info.isOwner) return { ok: false, erro: `Quadros são da empresa: crie na conta dona (${info.ownerId}). Os vendedores recebem o quadro automaticamente.` }
    const dup = await prisma.crmQuadro.findFirst({ where: { userId: accountId, arquivado: false, nome: { equals: nome, mode: "insensitive" } } })
    if (dup) return { ok: false, erro: `Já existe o quadro "${dup.nome}".`, quadro: { id: dup.id, nome: dup.nome } }
    const plano = { criar_quadro: nome, etapas: "nenhuma (use criar_etapa)", entrada_de_leads: "não (continua no quadro atual)", contatos_afetados: 0 }
    if (dryRun) return { ok: true, dry_run: true, plano, mensagem: "Simulação: nada foi gravado. Rode com dry_run=false para criar." }
    // Quadros são da empresa: só a conta dona cria (os vendedores recebem o espelho).
    const empresa = require("../../lib/crmQuadrosEmpresa")
    const r = await empresa.criarQuadroEmpresa(prisma, accountId, { nome, etapas: [] })
    if (!r.ok) return { ok: false, erro: r.message }
    return { ok: true, dry_run: false, quadro: quadrosLib.formatQuadro(r.board), plano }
  })
}

async function criarEtapaScanner(actor, args = {}) {
  return withScope(actor, args.conta, "criar_etapa", args, async (scope) => {
    const accountId = scope.accountId
    const g = await quadrosWriteGate(accountId)
    if (!g.ok) return { ok: false, erro: g.erro }
    const nome = String(args.nome || "").trim().slice(0, 40)
    if (!nome) return { ok: false, erro: "Informe o nome da etapa." }
    const cor = /^#[0-9a-fA-F]{6}$/.test(String(args.cor || "")) ? String(args.cor) : "#64748b"
    if (args.dry_run === false) await quadrosLib.ensureQuadros(prisma, accountId) // escrita só fora do dry_run (cliente de escrita, nunca o readonly)
    const rb = await quadrosLib.resolveBoard(prisma, accountId, args.quadro)
    if (!rb.ok) return { ok: false, erro: rb.message }
    const board = rb.board
    if (quadrosLib.isMirrorBoard(board)) return { ok: false, erro: "Este quadro é da empresa: as etapas são definidas na conta dona." }
    const etapas = await quadrosLib.listBoardStages(prisma, accountId, board)
    const dup = etapas.find((e) => e.name.trim().toLowerCase() === nome.toLowerCase())
    if (dup) return { ok: false, erro: `O quadro "${board.nome}" já tem a etapa "${dup.name}".`, etapa: { id: dup.id, nome: dup.name } }
    // ordem: posição 1-based dentro do quadro (padrão: última).
    const n = etapas.length
    const pos = args.ordem != null && Number.isFinite(Number(args.ordem)) ? Math.min(Math.max(1, Math.trunc(Number(args.ordem))), n + 1) : n + 1
    const novaOrdem = [...etapas.map((e) => e.name)]
    novaOrdem.splice(pos - 1, 0, `${nome} (nova)`)
    const dryRun = args.dry_run !== false
    const plano = { quadro: board.nome, criar_etapa: nome, cor, posicao: pos, ordem_resultante: novaOrdem, contatos_afetados: 0 }
    if (dryRun) return { ok: true, dry_run: true, plano, mensagem: "Simulação: nada foi gravado. Rode com dry_run=false para criar." }
    const created = await prisma.$transaction(async (tx) => {
      // Renumera só as etapas deste quadro (outros quadros e ids intactos).
      let i = 0
      for (const e of etapas) {
        const want = i >= pos - 1 ? i + 1 : i
        if (e.sortOrder !== want) await tx.crmKanbanStage.update({ where: { id: e.id }, data: { sortOrder: want } })
        i++
      }
      return tx.crmKanbanStage.create({
        data: { userId: accountId, quadroId: board.id, name: nome, color: cor, sortOrder: pos - 1, isDefault: n === 0 },
      })
    })
    if (!board.padrao) {
      const empresa = require("../../lib/crmQuadrosEmpresa")
      await empresa.propagarEtapa(prisma, created, { acao: "criar" })
      await empresa.propagarOrdem(prisma, accountId)
    }
    return { ok: true, dry_run: false, etapa: { id: created.id, nome: created.name, quadro: board.nome, posicao: pos }, plano }
  })
}

module.exports = {
  listarQuadrosScanner,
  criarQuadroScanner,
  criarEtapaScanner,
  marcarQualificado,
  registrarOrcamentoScanner,
  registrarVendaScanner,
  desfazerMarcacao,
  listarMarcacoes,
  verMidia,
  candidatosMarcacao,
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

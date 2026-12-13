/**
 * Agregações CRM para relatórios (funil, atividades, conversões, vendas).
 */

const { Prisma } = require("@prisma/client")
const { prisma } = require("./prisma")
const { dayKeyInSp } = require("./messageMetrics")
const { readUserFilter } = require("./orgScope")

const FUNNEL_ACTIVITY_TYPES = ["lead_created", "quote_saved", "purchase_confirmed", "stage_changed"]

function uFilter(userIds) {
  const ids = Array.isArray(userIds) ? userIds : [userIds]
  return readUserFilter({ userIds: ids })
}

function parsePayloadAmount(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const amount = Number(payload.amount)
  return Number.isFinite(amount) ? amount : null
}

/**
 * O painel chama a mesma contagem em paralelo (overview + conversões) com os mesmos
 * argumentos; compartilha a promessa em voo por alguns segundos para rodar 1× só.
 */
const CONVERSATIONS_STARTED_DEDUP_MS = 5000
const conversationsStartedInFlight = new Map()

/**
 * Conta conversas cuja 1ª inbound cai no período.
 * "MIN(inbound) ∈ [start, end]" ⇔ "existe inbound em [start, end] E nenhuma inbound antes de start".
 * Assim só lê mensagens do período + uma sondagem por índice (conversationId, timestamp),
 * em vez de agrupar o histórico inteiro de mensagens da conta a cada carregamento.
 */
function buildCrmConversationsStarted(userIds, start, end) {
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean)
  if (!ids.length) return Promise.resolve(0)

  const key = `${[...ids].sort().join(",")}|${start.getTime()}|${end.getTime()}`
  const cached = conversationsStartedInFlight.get(key)
  if (cached && Date.now() - cached.at < CONVERSATIONS_STARTED_DEDUP_MS) return cached.promise

  const promise = computeCrmConversationsStarted(ids, userIds, start, end)
  conversationsStartedInFlight.set(key, { at: Date.now(), promise })
  const cleanup = () => {
    setTimeout(() => {
      if (conversationsStartedInFlight.get(key)?.promise === promise) conversationsStartedInFlight.delete(key)
    }, CONVERSATIONS_STARTED_DEDUP_MS).unref?.()
  }
  promise.then(cleanup, cleanup)
  return promise
}

async function computeCrmConversationsStarted(ids, userIds, start, end) {
  try {
    const rows = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS c
      FROM "CrmConversation" cv
      INNER JOIN "CrmContact" c ON c.id = cv."contactId" AND c.archived = false
      WHERE cv."userId" IN (${Prisma.join(ids)})
        AND EXISTS (
          SELECT 1 FROM "CrmMessage" m
          WHERE m."conversationId" = cv.id
            AND m."fromMe" = false
            AND m.timestamp >= ${start}
            AND m.timestamp <= ${end}
        )
        AND NOT EXISTS (
          SELECT 1 FROM "CrmMessage" p
          WHERE p."conversationId" = cv.id
            AND p."fromMe" = false
            AND p.timestamp < ${start}
        )
    `
    return Number(rows?.[0]?.c || 0)
  } catch (err) {
    // Fallback idêntico à lógica anterior (não muda resultado se raw falhar).
    console.warn("[crmFunnelMetrics] conversationsStarted SQL fallback:", err?.message || err)
    const activeConvos = await prisma.crmConversation.findMany({
      where: { ...uFilter(userIds), contact: { archived: false } },
      select: { id: true },
    })
    const activeIds = activeConvos.map((c) => c.id)
    if (!activeIds.length) return 0

    const grouped = await prisma.crmMessage.groupBy({
      by: ["conversationId"],
      where: {
        ...uFilter(userIds),
        fromMe: false,
        conversationId: { in: activeIds },
      },
      _min: { timestamp: true },
    })

    let count = 0
    for (const row of grouped) {
      const firstAt = row._min?.timestamp
      if (firstAt && firstAt >= start && firstAt <= end) count += 1
    }
    return count
  }
}

function notArchivedContact() {
  return { contact: { archived: false } }
}

async function buildCrmOverview(userIds, start, end) {
  const uf = uFilter(userIds)
  const activeConv = { ...uf, ...notArchivedContact() }
  const [open, pending, resolved, unread, contacts, conversationsStarted] = await Promise.all([
    prisma.crmConversation.count({ where: { ...activeConv, status: "open" } }),
    prisma.crmConversation.count({ where: { ...activeConv, status: "pending" } }),
    prisma.crmConversation.count({ where: { ...activeConv, status: "resolved" } }),
    prisma.crmConversation.count({ where: { ...activeConv, unreadCount: { gt: 0 } } }),
    prisma.crmContact.count({ where: { ...uf, archived: false } }),
    buildCrmConversationsStarted(userIds, start, end),
  ])
  return { open, pending, resolved, unread, contacts, conversationsStarted }
}

async function buildCrmFunnelByStage(userIds) {
  const ids = Array.isArray(userIds) ? userIds : [userIds]
  const rawStages = await prisma.crmKanbanStage.findMany({
    where: uFilter(userIds),
    orderBy: { sortOrder: "asc" },
    select: { id: true, name: true, color: true, sortOrder: true, quadro: { select: { nome: true, ordem: true, padrao: true } } },
  })
  if (!rawStages.length) return []
  // Quadros: etapas do quadro padrão saem como antes (nome puro, mesma ordem). Etapas de quadros extras
  // vêm depois, com o rótulo "Quadro › Etapa" (nunca somadas com a etapa homônima do quadro padrão).
  const extra = (s) => s.quadro && !s.quadro.padrao
  const stages = [
    ...rawStages.filter((s) => !extra(s)),
    ...rawStages
      .filter(extra)
      .map((s) => ({ ...s, name: `${s.quadro.nome} › ${s.name}` }))
      .sort((a, b) => a.quadro.ordem - b.quadro.ordem || a.sortOrder - b.sortOrder),
  ]
  const lastDefaultOrder = Math.max(0, ...stages.filter((s) => !extra(s)).map((s) => s.sortOrder))
  stages.forEach((s, i) => {
    if (extra(s)) s.sortOrder = lastDefaultOrder + 1 + i
  })

  // _count.id fica ambíguo no Postgres quando o where faz join com contact (ambos têm "id").
  const counts = await prisma.crmConversation.groupBy({
    by: ["kanbanStageId"],
    where: { ...uFilter(userIds), contact: { archived: false } },
    _count: { _all: true },
  })
  const countMap = new Map(counts.map((c) => [c.kanbanStageId, c._count._all]))

  if (ids.length === 1) {
    return stages.map((s) => ({
      stageId: s.id,
      stageName: s.name,
      color: s.color || "#22c55e",
      count: countMap.get(s.id) || 0,
    }))
  }

  const byName = new Map()
  for (const s of stages) {
    const key = s.name
    if (!byName.has(key)) {
      byName.set(key, {
        stageId: s.id,
        stageName: s.name,
        color: s.color || "#22c55e",
        sortOrder: s.sortOrder,
        count: 0,
      })
    }
    const bucket = byName.get(key)
    bucket.count += countMap.get(s.id) || 0
  }

  return [...byName.values()].sort((a, b) => a.sortOrder - b.sortOrder)
}

async function buildCrmActivitySeries(userIds, start, end) {
  const rows = await prisma.crmContactActivity.findMany({
    where: {
      ...uFilter(userIds),
      type: { in: FUNNEL_ACTIVITY_TYPES },
      createdAt: { gte: start, lte: end },
      contact: { archived: false },
    },
    select: { type: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  })

  const byDay = new Map()
  for (const row of rows) {
    const date = dayKeyInSp(row.createdAt)
    if (!byDay.has(date)) {
      byDay.set(date, {
        date,
        lead_created: 0,
        quote_saved: 0,
        purchase_confirmed: 0,
        stage_changed: 0,
      })
    }
    const bucket = byDay.get(date)
    if (Object.prototype.hasOwnProperty.call(bucket, row.type)) {
      bucket[row.type] += 1
    }
  }

  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date))
}

async function buildCrmConversionCounts(userIds, start, end) {
  const uf = uFilter(userIds)
  const range = { gte: start, lte: end }
  const [conversationStarted, leadQualified, quote, purchase, metaConversationStarted] = await Promise.all([
    buildCrmConversationsStarted(userIds, start, end),
    prisma.crmContact.count({
      where: { ...uf, archived: false, qualifiedEventSentAt: range },
    }),
    prisma.crmContact.count({
      where: { ...uf, archived: false, quoteEventSentAt: range },
    }),
    prisma.crmContactActivity.count({
      where: {
        ...uf,
        type: "purchase_confirmed",
        createdAt: range,
        contact: { archived: false },
      },
    }),
    prisma.crmContact.count({
      where: { ...uf, archived: false, conversationStartedEventSentAt: range },
    }),
  ])

  return { conversationStarted, leadQualified, quote, purchase, metaConversationStarted }
}

async function buildCrmQuotesSummary(userIds, start, end) {
  const rows = await prisma.crmContactActivity.findMany({
    where: {
      ...uFilter(userIds),
      type: "quote_saved",
      createdAt: { gte: start, lte: end },
      contact: { archived: false },
    },
    select: { payload: true },
  })

  let totalAmount = 0
  let withAmount = 0
  for (const row of rows) {
    const amount = parsePayloadAmount(row.payload)
    if (amount != null) {
      totalAmount += amount
      withAmount += 1
    }
  }

  return {
    count: rows.length,
    totalAmount: Math.round(totalAmount * 100) / 100,
    withAmount,
  }
}

async function buildCrmSalesByDay(userIds, start, end) {
  const rows = await prisma.crmContactActivity.findMany({
    where: {
      ...uFilter(userIds),
      type: "purchase_confirmed",
      createdAt: { gte: start, lte: end },
      contact: { archived: false },
    },
    select: { createdAt: true, payload: true },
    orderBy: { createdAt: "asc" },
  })

  const byDay = new Map()
  for (const row of rows) {
    const date = dayKeyInSp(row.createdAt)
    if (!byDay.has(date)) {
      byDay.set(date, { date, count: 0, amount: 0 })
    }
    const bucket = byDay.get(date)
    bucket.count += 1
    const amount = parsePayloadAmount(row.payload)
    if (amount != null) bucket.amount += amount
  }

  return [...byDay.values()]
    .map((d) => ({ ...d, amount: Math.round(d.amount * 100) / 100 }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Conta contatos distintos com qualquer uma das tags no período (tag aplicada no intervalo).
 * @param {string[]} userIds
 * @param {Date} start
 * @param {Date} end
 * @param {string[][]} tagGroups — cada grupo = tags de uma etapa (OR dentro do grupo)
 */
async function buildCrmTagFunnelCounts(userIds, start, end, tagGroups = []) {
  if (!Array.isArray(tagGroups) || !tagGroups.length) return []

  const uf = uFilter(userIds)
  const results = []

  for (const rawIds of tagGroups) {
    const tagIds = [...new Set((rawIds || []).map((id) => String(id).trim()).filter(Boolean))]
    if (!tagIds.length) {
      results.push(0)
      continue
    }

    const count = await prisma.crmContact.count({
      where: {
        ...uf,
        archived: false,
        tags: {
          some: {
            tagId: { in: tagIds },
            createdAt: { gte: start, lte: end },
          },
        },
      },
    })
    results.push(count)
  }

  return results
}

/** Lista de tags da conta (para o editor do funil). */
async function buildCrmTagsList(userIds) {
  const tags = await prisma.crmTag.findMany({
    where: uFilter(userIds),
    orderBy: { name: "asc" },
    select: { id: true, name: true, color: true },
  })

  const seen = new Set()
  const unique = []
  for (const tag of tags) {
    const key = String(tag.name || "").trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    unique.push({
      id: tag.id,
      name: tag.name,
      color: tag.color || "#a8a29e",
    })
  }
  return unique
}

module.exports = {
  buildCrmConversationsStarted,
  buildCrmOverview,
  buildCrmFunnelByStage,
  buildCrmActivitySeries,
  buildCrmConversionCounts,
  buildCrmQuotesSummary,
  buildCrmSalesByDay,
  buildCrmTagFunnelCounts,
  buildCrmTagsList,
}

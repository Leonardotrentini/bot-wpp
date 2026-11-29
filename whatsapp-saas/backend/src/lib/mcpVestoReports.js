/**
 * Tools MCP somente leitura (VESTO OFICIAL): relatorio_periodo, listar_lembretes, listar_vendas.
 */

const { prisma } = require("./prisma")
const { assertVestoOrgAllowed } = require("./mcpInstagramEval")
const { listCrmSales } = require("./crmSales")
const { formatContactRow } = require("./crmCore")

const SP_TZ = "America/Sao_Paulo"

function parseSpDayBound(value, endOfDay) {
  const raw = String(value || "").trim()
  if (!raw) return null
  // YYYY-MM-DD → interpreta no fuso de SP
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const suffix = endOfDay ? "T23:59:59.999" : "T00:00:00.000"
    // Offset fixo -03:00 cobre o horário oficial de Brasília (sem DST desde 2019)
    const d = new Date(`${raw}${suffix}-03:00`)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

function parsePeriodArgs(args = {}) {
  const desde = parseSpDayBound(args.desde || args.from, false)
  const ate = parseSpDayBound(args.ate || args.to, true)
  if (!desde || !ate) return { erro: "Informe desde e ate (YYYY-MM-DD ou ISO)." }
  if (ate.getTime() < desde.getTime()) return { erro: "ate deve ser >= desde." }
  return { desde, ate }
}

function stageNameMatch(name, targets) {
  const n = String(name || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
  return targets.some((t) => n === t || n.includes(t))
}

async function relatorioPeriodo(userId, args = {}) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }

  const period = parsePeriodArgs(args)
  if (period.erro) return { erro: period.erro }
  const { desde, ate } = period

  const [novosLeads, stageRows, tagRows, vendasRows, orcamentos, msgsRecebidas, msgsEnviadas] =
    await Promise.all([
      prisma.$queryRaw`
      SELECT COUNT(*)::int AS n
      FROM (
        SELECT m."conversationId", MIN(m."timestamp") AS first_ts
        FROM "CrmMessage" m
        INNER JOIN "CrmConversation" c ON c.id = m."conversationId"
        WHERE c."userId" = ${userId}
          AND c."remoteJid" NOT LIKE '%@g.us'
        GROUP BY m."conversationId"
      ) t
      WHERE t.first_ts >= ${desde} AND t.first_ts <= ${ate}
    `,
      prisma.crmContactActivity.findMany({
        where: {
          userId,
          type: "stage_changed",
          createdAt: { gte: desde, lte: ate },
        },
        select: { payload: true },
      }),
      prisma.crmContactActivity.findMany({
        where: {
          userId,
          type: "tag_added",
          createdAt: { gte: desde, lte: ate },
        },
        select: { contactId: true, payload: true },
      }),
      prisma.crmContactActivity.findMany({
        where: {
          userId,
          type: "purchase_confirmed",
          createdAt: { gte: desde, lte: ate },
          contact: { archived: false },
        },
        select: { payload: true },
      }),
      prisma.crmContactActivity.count({
        where: {
          userId,
          type: "quote_saved",
          createdAt: { gte: desde, lte: ate },
        },
      }),
      prisma.crmMessage.count({
        where: {
          userId,
          fromMe: false,
          timestamp: { gte: desde, lte: ate },
          conversation: { remoteJid: { not: { endsWith: "@g.us" } } },
        },
      }),
      prisma.crmMessage.count({
        where: {
          userId,
          fromMe: true,
          timestamp: { gte: desde, lte: ate },
          conversation: { remoteJid: { not: { endsWith: "@g.us" } } },
        },
      }),
    ])

  const agendandoTargets = ["agendando"]
  const reuniaoTargets = ["reuniao realizada"]

  let movidosAgendando = 0
  let movidosReuniao = 0
  for (const row of stageRows) {
    const name = row.payload?.stageName
    if (stageNameMatch(name, agendandoTargets)) movidosAgendando += 1
    if (stageNameMatch(name, reuniaoTargets)) movidosReuniao += 1
  }

  let vendasValor = 0
  let vendasComValor = 0
  for (const row of vendasRows) {
    const amount = Number(row.payload?.amount)
    if (Number.isFinite(amount)) {
      vendasValor += amount
      vendasComValor += 1
    }
  }

  // Só QUALIFICADO exato (não DESQUALIFICADO); 1 por contato no período (sem reaplicações).
  const qualContacts = new Set()
  for (const row of tagRows) {
    const name = String(row.payload?.tagName || "").trim()
    if (!/^qualificado$/i.test(name)) continue
    if (row.contactId) qualContacts.add(String(row.contactId))
  }
  const tagQualificado = qualContacts.size

  return {
    ok: true,
    fuso: SP_TZ,
    desde: desde.toISOString(),
    ate: ate.toISOString(),
    novos_leads: Number(novosLeads?.[0]?.n || 0),
    tag_qualificado: tagQualificado,
    movidos_agendando: movidosAgendando,
    movidos_reuniao_realizada: movidosReuniao,
    vendas_confirmadas: {
      quantidade: vendasRows.length,
      com_valor: vendasComValor,
      valor_total: Math.round(vendasValor * 100) / 100,
    },
    orcamentos_salvos: orcamentos,
    mensagens_recebidas: msgsRecebidas,
    mensagens_enviadas: msgsEnviadas,
  }
}

async function listarLembretes(userId, args = {}) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }

  const period = parsePeriodArgs(args)
  if (period.erro) return { erro: period.erro }
  const { desde, ate } = period

  const rows = await prisma.crmContactReminder.findMany({
    where: {
      userId,
      scheduledAt: { gte: desde, lte: ate },
    },
    include: {
      contact: {
        select: {
          id: true,
          name: true,
          pushName: true,
          phone: true,
          customFields: true,
        },
      },
    },
    orderBy: { scheduledAt: "asc" },
    take: 500,
  })

  return {
    ok: true,
    fuso: SP_TZ,
    desde: desde.toISOString(),
    ate: ate.toISOString(),
    total: rows.length,
    lembretes: rows.map((r) => {
      const contact = formatContactRow(r.contact)
      return {
        id: r.id,
        contato: contact?.name || r.contact?.phone || null,
        telefone: contact?.phone || r.contact?.phone || null,
        data_hora: r.scheduledAt.toISOString(),
        nota: r.note || "",
        status: r.status,
      }
    }),
  }
}

async function listarVendas(userId, args = {}) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }

  const period = parsePeriodArgs(args)
  if (period.erro) return { erro: period.erro }
  const { desde, ate } = period

  const result = await listCrmSales(prisma, [userId], {
    from: desde.toISOString(),
    to: ate.toISOString(),
    page: 1,
    limit: 200,
  })

  return {
    ok: true,
    fuso: SP_TZ,
    desde: desde.toISOString(),
    ate: ate.toISOString(),
    total: result.summary?.count || 0,
    valor_total: result.summary?.totalAmount || 0,
    vendas: (result.sales || []).map((s) => ({
      data: s.confirmedAt,
      contato: s.contact?.name || null,
      telefone: s.contact?.phone || null,
      valor: s.amount,
      vendedor: s.seller?.name || s.seller?.email || null,
    })),
  }
}

module.exports = {
  relatorioPeriodo,
  listarLembretes,
  listarVendas,
  parsePeriodArgs,
}

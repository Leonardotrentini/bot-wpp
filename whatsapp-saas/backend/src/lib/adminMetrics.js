/**
 * Indicadores do painel admin: um retrato por empresa, de onde sai também a visão geral.
 * Compara os últimos N dias (janela corrida) com os N dias anteriores.
 * As consultas pesadas usam os índices (userId, timestamp), têm tempo máximo e ficam em cache.
 * Se uma falhar, o indicador vem null ("indisponível"), nunca zero.
 */
const { prisma } = require("./prisma")
const { resolveSyncDisplayState } = require("./whatsappSyncHealth")
const { levelOf } = require("./adminPermissions")

const DAY = 24 * 60 * 60 * 1000
const PERIODS = [7, 14, 30]
const CACHE_MS = Math.max(10_000, Number(process.env.ADMIN_METRICS_CACHE_MS || 10 * 60 * 1000))
const QUERY_TIMEOUT_MS = Math.max(1000, Number(process.env.ADMIN_METRICS_TIMEOUT_MS || 20_000))
const TZ = "America/Sao_Paulo"
const QUIET_DAYS = 3
const DROP_MIN_MSGS = 50

/** days → { at, data, pending } — só guarda os números pesados; cadastro e conexões vêm sempre frescos. */
const cache = new Map()

function normalizeDays(raw) {
  const n = Number(raw)
  return PERIODS.includes(n) ? n : 7
}

async function timed(label, run) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${QUERY_TIMEOUT_MS}`)
        return run(tx)
      },
      { timeout: QUERY_TIMEOUT_MS + 5000, maxWait: 10_000 },
    )
  } catch (err) {
    console.warn(`[admin-metrics] ${label} indisponível:`, err?.message || err)
    return null
  }
}

async function queryActivity(days) {
  const now = Date.now()
  const from = new Date(now - 2 * days * DAY)
  const cut = new Date(now - days * DAY)
  const ids = (await prisma.user.findMany({ select: { id: true } })).map((u) => u.id)

  // Em sequência de propósito: não disputa conexões com o atendimento.
  const messages = await timed(
    "mensagens",
    (tx) => tx.$queryRaw`
      SELECT "userId",
             to_char(("timestamp" AT TIME ZONE 'UTC') AT TIME ZONE ${TZ}, 'YYYY-MM-DD') AS day,
             ("timestamp" >= ${cut}) AS cur,
             count(*) FILTER (WHERE "fromMe")::int AS sent,
             count(*) FILTER (WHERE NOT "fromMe")::int AS received,
             count(*) FILTER (WHERE "fromMe" AND ("source" = 'ai' OR "sentBySource" IN ('agente_ia', 'sdr')))::int AS ai,
             max("timestamp") AS last
      FROM "CrmMessage"
      WHERE "userId" = ANY(${ids}) AND "timestamp" >= ${from} AND "timestamp" <= ${new Date(now + DAY)}
      GROUP BY 1, 2, 3`,
  )
  const contacts = await timed(
    "contatos",
    (tx) => tx.$queryRaw`
      SELECT "userId",
             count(*) FILTER (WHERE "createdAt" >= ${cut})::int AS cur,
             count(*) FILTER (WHERE "createdAt" < ${cut})::int AS prev
      FROM "CrmContact"
      WHERE "userId" = ANY(${ids}) AND "createdAt" >= ${from} AND "importBatchId" IS NULL
      GROUP BY 1`,
  )
  const sales = await timed(
    "vendas",
    (tx) => tx.$queryRaw`
      SELECT "userId", ("createdAt" >= ${cut}) AS cur, count(*)::int AS count,
             coalesce(sum(CASE WHEN "payload"->>'amount' ~ '^[0-9]+([.][0-9]+)?$'
                               THEN ("payload"->>'amount')::numeric ELSE 0 END), 0)::float8 AS amount
      FROM "CrmContactActivity"
      WHERE "userId" = ANY(${ids}) AND "type" = 'purchase_confirmed' AND "createdAt" >= ${from}
      GROUP BY 1, 2`,
  )
  return { messages, contacts, sales, generatedAt: new Date(now).toISOString() }
}

function getActivity(days, { refresh = false } = {}) {
  const slot = cache.get(days) || {}
  if (slot.pending) return slot.pending
  if (!refresh && slot.data && Date.now() - slot.at < CACHE_MS) return Promise.resolve(slot.data)
  const pending = queryActivity(days)
    .then((data) => {
      // Resultado incompleto não fica 10 min em cache: tenta de novo em 1 min.
      const partial = !data.messages || !data.contacts || !data.sales
      cache.set(days, { at: partial ? Date.now() - CACHE_MS + 60_000 : Date.now(), data })
      return data
    })
    .catch((err) => {
      cache.delete(days)
      throw err
    })
  cache.set(days, { ...slot, pending })
  return pending
}

/** Dias do calendário de Brasília, do mais antigo até hoje. */
function dayKeys(days) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" })
  return Array.from({ length: days }, (_, i) => fmt.format(new Date(Date.now() - (days - 1 - i) * DAY)))
}

function groupBy(rows) {
  const map = new Map()
  for (const r of rows || []) {
    if (!map.has(r.userId)) map.set(r.userId, [])
    map.get(r.userId).push(r)
  }
  return map
}

/** Situação da empresa, da mais grave para a mais leve. A primeira que valer é a que aparece. */
function situationOf(c) {
  if (c.suspendedAt) return { key: "suspensa", level: "muted", label: "Suspensa", reason: "Acesso ao painel bloqueado." }
  if (!c.memberCount) return { key: "vazia", level: "muted", label: "Sem usuários", reason: "Ninguém tem acesso a esta empresa." }
  if (!c.whatsapp.total) {
    return { key: "nao_ativada", level: "warning", label: "Não ativada", reason: "Nunca conectou um WhatsApp." }
  }
  if (c.whatsapp.needsQr) {
    return { key: "precisa_qr", level: "critical", label: "Precisa de QR", reason: c.whatsapp.needsQr === 1 ? "1 número precisa ler o QR Code de novo." : `${c.whatsapp.needsQr} números precisam ler o QR Code de novo.` }
  }
  if (!c.whatsapp.connected) {
    return { key: "desconectada", level: "critical", label: "Desconectada", reason: "Nenhum WhatsApp conectado." }
  }
  if (c.whatsapp.dead) {
    return { key: "sync_parada", level: "critical", label: "Sem sincronizar", reason: c.whatsapp.dead === 1 ? "1 número conectado sem receber mensagens." : `${c.whatsapp.dead} números conectados sem receber mensagens.` }
  }
  if (c.messages) {
    const last = c.lastMessageAt ? Date.parse(c.lastMessageAt) : 0
    if (Date.now() - last > QUIET_DAYS * DAY) {
      return { key: "parada", level: "warning", label: "Parada", reason: `Sem mensagens há mais de ${QUIET_DAYS} dias.` }
    }
    if (c.messages.previous >= DROP_MIN_MSGS && c.messages.total < c.messages.previous / 2) {
      const pct = Math.round((1 - c.messages.total / c.messages.previous) * 100)
      return { key: "em_queda", level: "warning", label: "Em queda", reason: `Mensagens caíram ${pct}% contra o período anterior.` }
    }
  }
  return { key: "ok", level: "ok", label: "Saudável", reason: null }
}

const CONNECTION_SELECT = {
  phone: true,
  connected: true,
  status: true,
  syncHealth: true,
  needsReconnectQr: true,
  lastWebhookAt: true,
  lastInboundAt: true,
  lastFromMeAt: true,
  updatedAt: true,
  evolutionHost: true,
}

const ORG_INCLUDE = {
  members: {
    orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
    select: {
      userId: true,
      role: true,
      joinedAt: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          staffLevel: true,
          suspendedAt: true,
          lastSeenAt: true,
          whatsappConnection: { select: CONNECTION_SELECT },
          subscriptions: {
            where: { status: "ACTIVE" },
            take: 1,
            orderBy: { startedAt: "desc" },
            select: { plan: { select: { id: true, name: true } } },
          },
        },
      },
    },
  },
}

function buildCompany(org, activity, grouped, keys, { revenue }) {
  const ids = org.members.map((m) => m.userId)
  const rows = (map) => ids.flatMap((id) => map.get(id) || [])
  const conns = org.members.map((m) => m.user.whatsappConnection).filter(Boolean)
  const states = conns.map((c) => resolveSyncDisplayState(c))
  const owner = org.members.find((m) => m.role === "OWNER")

  let messages = null
  let lastMessageAt = null
  let daily = null
  if (activity.messages) {
    const byDay = new Map(keys.map((k) => [k, { day: k, sent: 0, received: 0 }]))
    messages = { sent: 0, received: 0, ai: 0, total: 0, previous: 0 }
    for (const r of rows(grouped.messages)) {
      if (r.cur) {
        messages.sent += r.sent
        messages.received += r.received
        messages.ai += r.ai
      } else {
        messages.previous += r.sent + r.received
      }
      const d = byDay.get(r.day)
      if (d) {
        d.sent += r.sent
        d.received += r.received
      }
      if (!lastMessageAt || r.last > lastMessageAt) lastMessageAt = r.last
    }
    messages.total = messages.sent + messages.received
    daily = [...byDay.values()]
  }

  const contacts = activity.contacts
    ? rows(grouped.contacts).reduce((a, r) => ({ current: a.current + r.cur, previous: a.previous + r.prev }), { current: 0, previous: 0 })
    : null

  let sales = null
  if (revenue && activity.sales) {
    sales = { count: 0, amount: 0, previousCount: 0, previousAmount: 0 }
    for (const r of rows(grouped.sales)) {
      sales[r.cur ? "count" : "previousCount"] += r.count
      sales[r.cur ? "amount" : "previousAmount"] += r.amount
    }
  }

  const seen = org.members.map((m) => m.user.lastSeenAt).filter(Boolean).sort((a, b) => b - a)[0]
  const company = {
    id: org.id,
    name: org.name,
    createdAt: org.createdAt.toISOString(),
    suspendedAt: org.suspendedAt?.toISOString() || null,
    suspendedReason: org.suspendedReason || null,
    memberCount: org.members.length,
    hasStaff: org.members.some((m) => m.user.role === "ADMIN"),
    owner: owner ? { id: owner.user.id, name: owner.user.name, email: owner.user.email, isStaff: owner.user.role === "ADMIN" } : null,
    plan: owner?.user.subscriptions[0]?.plan || null,
    whatsapp: {
      total: conns.length,
      connected: conns.filter((c) => c.connected).length,
      needsQr: states.filter((s) => s === "needs_qr").length,
      dead: states.filter((s) => s === "dead").length,
    },
    messages,
    contacts,
    sales,
    lastMessageAt: lastMessageAt ? new Date(lastMessageAt).toISOString() : null,
    lastSeenAt: seen ? seen.toISOString() : null,
  }
  company.situation = situationOf(company)
  return { company, daily, org }
}

async function loadCompanies({ days, refresh, revenue, organizationId }) {
  const [activity, orgs] = await Promise.all([
    getActivity(days, { refresh }),
    prisma.organization.findMany({
      where: organizationId ? { id: organizationId } : {},
      orderBy: { createdAt: "desc" },
      include: ORG_INCLUDE,
    }),
  ])
  const grouped = {
    messages: groupBy(activity.messages),
    contacts: groupBy(activity.contacts),
    sales: groupBy(activity.sales),
  }
  const keys = dayKeys(days)
  // Toda pessoa ganha uma empresa ao entrar; as da equipe, sem WhatsApp, não são clientes e só poluiriam os números.
  const isStaffShell = (o) =>
    o.members.length > 0 && o.members.every((m) => m.user.role === "ADMIN" && !m.user.whatsappConnection)
  const visible = organizationId ? orgs : orgs.filter((o) => !isStaffShell(o))
  return { activity, keys, built: visible.map((o) => buildCompany(o, activity, grouped, keys, { revenue })) }
}

async function getCompanies(opts) {
  const { activity, built } = await loadCompanies(opts)
  return { days: opts.days, generatedAt: activity.generatedAt, companies: built.map((b) => b.company) }
}

async function getCompanyDetail(organizationId, opts) {
  const { activity, built } = await loadCompanies({ ...opts, organizationId })
  if (!built.length) return null
  const { company, daily, org } = built[0]
  return {
    days: opts.days,
    generatedAt: activity.generatedAt,
    company,
    daily,
    members: org.members.map((m) => {
      const c = m.user.whatsappConnection
      return {
        userId: m.userId,
        name: m.user.name,
        email: m.user.email,
        role: m.role,
        isStaff: m.user.role === "ADMIN",
        suspendedAt: m.user.suspendedAt?.toISOString() || null,
        lastSeenAt: m.user.lastSeenAt?.toISOString() || null,
        whatsapp: c ? { phone: c.phone, connected: c.connected, state: resolveSyncDisplayState(c) } : null,
      }
    }),
  }
}

async function getOverview(opts) {
  const { activity, keys, built } = await loadCompanies(opts)
  const now = Date.now()
  const cut = now - opts.days * DAY
  const companies = built.map((b) => b.company)
  const sum = (pick) => companies.reduce((a, c) => a + (pick(c) || 0), 0)

  const daily = activity.messages
    ? keys.map((day, i) => built.reduce((a, b) => ({ day, sent: a.sent + b.daily[i].sent, received: a.received + b.daily[i].received }), { day, sent: 0, received: 0 }))
    : null

  const users = await prisma.user.findMany({ select: { role: true, staffLevel: true, lastSeenAt: true, suspendedAt: true, createdAt: true } })
  const situations = {}
  for (const c of companies) {
    const s = c.situation
    situations[s.key] = situations[s.key] || { key: s.key, label: s.label, level: s.level, count: 0 }
    situations[s.key].count += 1
  }
  const rank = { critical: 0, warning: 1 }
  const attention = companies
    .filter((c) => c.situation.level in rank)
    .sort((a, b) => rank[a.situation.level] - rank[b.situation.level] || (b.messages?.previous || 0) - (a.messages?.previous || 0))
    .map((c) => ({ id: c.id, name: c.name, owner: c.owner, situation: c.situation, lastMessageAt: c.lastMessageAt }))

  return {
    days: opts.days,
    generatedAt: activity.generatedAt,
    companies: {
      total: companies.length,
      new: companies.filter((c) => Date.parse(c.createdAt) >= cut).length,
      situations: Object.values(situations).sort((a, b) => b.count - a.count),
    },
    users: {
      total: users.length,
      staff: users.filter((u) => levelOf(u)).length,
      suspended: users.filter((u) => u.suspendedAt).length,
      active24h: users.filter((u) => u.lastSeenAt && now - u.lastSeenAt.getTime() <= DAY).length,
      active7d: users.filter((u) => u.lastSeenAt && now - u.lastSeenAt.getTime() <= 7 * DAY).length,
    },
    whatsapp: {
      total: sum((c) => c.whatsapp.total),
      connected: sum((c) => c.whatsapp.connected),
      needsQr: sum((c) => c.whatsapp.needsQr),
      dead: sum((c) => c.whatsapp.dead),
    },
    messages: activity.messages
      ? {
          total: sum((c) => c.messages.total),
          previous: sum((c) => c.messages.previous),
          sent: sum((c) => c.messages.sent),
          received: sum((c) => c.messages.received),
          ai: sum((c) => c.messages.ai),
        }
      : null,
    contacts: activity.contacts ? { current: sum((c) => c.contacts.current), previous: sum((c) => c.contacts.previous) } : null,
    sales:
      opts.revenue && activity.sales
        ? {
            count: sum((c) => c.sales.count),
            amount: sum((c) => c.sales.amount),
            previousCount: sum((c) => c.sales.previousCount),
            previousAmount: sum((c) => c.sales.previousAmount),
          }
        : null,
    daily,
    attentionTotal: attention.length,
    attention: attention.slice(0, 12),
  }
}

module.exports = { normalizeDays, getOverview, getCompanies, getCompanyDetail, situationOf }

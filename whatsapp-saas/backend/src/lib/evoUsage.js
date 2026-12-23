/**
 * Uso / Performance das Evolutions — visão admin por host e por conexão.
 */

const {
  HOST_PRIMARY,
  HOST_SECONDARY,
  isSecondaryConfigured,
  normalizeHostId,
  hostLabel,
  listConfiguredHosts,
} = require("./evolutionHosts")
const {
  needsManualReconnect,
  resolveSyncDisplayState,
  SYNC_HEALTH,
  SYNC_DISPLAY,
} = require("./whatsappSyncHealth")

const NUMBER_CONFLICT_STATUS = "NUMBER_CONFLICT"
const CACHE_TTL_MS = Math.max(5_000, Number(process.env.EVO_USAGE_CACHE_MS || 45_000))

/** @type {{ at: number, payload: object } | null} */
let cache = null

function envInt(name, fallback) {
  const n = Number(process.env[name])
  return Number.isFinite(n) ? n : fallback
}

function getThresholds() {
  return {
    heavyContactsMin: envInt("EVO_HEAVY_CONTACTS_MIN", 2000),
    heavyMsgs24hMin: envInt("EVO_HEAVY_MSGS_24H_MIN", 400),
    heavyCap: envInt("EVO_HEAVY_CAP", 12),
    yellowHeavy: envInt("EVO_YELLOW_HEAVY", 8),
    yellowOpen: envInt("EVO_YELLOW_OPEN", 40),
    redOpen: envInt("EVO_RED_OPEN", 55),
    yellowUnhealthy: envInt("EVO_YELLOW_UNHEALTHY", 2),
    redUnhealthy: envInt("EVO_RED_UNHEALTHY", 3),
    redEmptyStore7d: envInt("EVO_RED_EMPTY_STORE_7D", 5),
  }
}

function classifyWeight(contacts, msgs24h, thresholds) {
  if (contacts >= thresholds.heavyContactsMin || msgs24h >= thresholds.heavyMsgs24hMin) {
    return "heavy"
  }
  return "light"
}

function connectionSignal(conn) {
  const state = resolveSyncDisplayState(conn)
  if (state === SYNC_DISPLAY.NEEDS_QR) return "reconnect"
  if (state === SYNC_DISPLAY.RECOVERING) return "recovering"
  if (state === SYNC_DISPLAY.DEAD || state === SYNC_DISPLAY.DELAYED) return "watch"
  if (state === SYNC_DISPLAY.OK) return "ok"
  if (state === SYNC_DISPLAY.DISCONNECTED || state === SYNC_DISPLAY.CONFLICT) return "offline"
  return "watch"
}

/** Score 0–100 conforme plano. */
function computeHealthPct(stats, thresholds) {
  const cap = Math.max(1, Number(thresholds.heavyCap) || 12)
  const open = Math.max(0, Number(stats.open) || 0)
  const heavy = Math.max(0, Number(stats.heavy) || 0)
  const unhealthy = Math.max(0, Number(stats.stale || 0) + Number(stats.recovering || 0))
  const emptyStore = Math.max(0, Number(stats.emptyStorePartials7d) || 0)

  let score = 100
  score -= (heavy / cap) * 35
  score -= (unhealthy / Math.max(open, 1)) * 40
  score -= Math.min(emptyStore, 10) * 2.5
  if (open >= thresholds.redOpen) score -= 20
  else if (open >= thresholds.yellowOpen) score -= 10

  return Math.max(0, Math.min(100, Math.round(score)))
}

function levelFromHealthPct(pct) {
  if (pct < 50) return "red"
  if (pct < 80) return "yellow"
  return "green"
}

function hostLevel(stats, thresholds) {
  const pct = computeHealthPct(stats, thresholds)
  const fromPct = levelFromHealthPct(pct)
  const unhealthy = stats.stale + stats.recovering
  let fromRules = "green"
  if (
    stats.heavy >= thresholds.heavyCap ||
    stats.open >= thresholds.redOpen ||
    unhealthy >= thresholds.redUnhealthy ||
    stats.emptyStorePartials7d >= thresholds.redEmptyStore7d
  ) {
    fromRules = "red"
  } else if (
    stats.heavy >= thresholds.yellowHeavy ||
    stats.open >= thresholds.yellowOpen ||
    unhealthy >= thresholds.yellowUnhealthy
  ) {
    fromRules = "yellow"
  }
  const rank = { green: 0, yellow: 1, red: 2 }
  return rank[fromPct] >= rank[fromRules] ? fromPct : fromRules
}

function hostAdvice(level, stats, thresholds) {
  if (level === "red") {
    return `Sobrecarga — hora de subir outra Evolution (${stats.heavy}/${thresholds.heavyCap} pesadas, ${stats.open} OPEN)`
  }
  if (level === "yellow") {
    return `Atenção: ${stats.heavy}/${thresholds.heavyCap} pesadas — planejar próxima Evo`
  }
  return "Capacidade ok"
}

function finalizeHostStats(hs, thresholds) {
  if (!hs.configured) {
    hs.healthPct = 100
    hs.level = "green"
    hs.advice = "Host não configurado"
    return hs
  }
  hs.healthPct = computeHealthPct(hs, thresholds)
  hs.level = hostLevel(hs, thresholds)
  hs.advice = hostAdvice(hs.level, hs, thresholds)
  return hs
}

function emptyHostStats(id, configured, thresholds, label) {
  return finalizeHostStats(
    {
      id,
      label: label || hostLabel(id),
      configured,
      open: 0,
      total: 0,
      heavy: 0,
      heavyCap: thresholds.heavyCap,
      stale: 0,
      recovering: 0,
      unknown: 0,
      healthy: 0,
      emptyStorePartials7d: 0,
      healthPct: 100,
    },
    thresholds,
  )
}

async function loadContactCounts(prisma, userIds) {
  const map = new Map()
  if (!userIds.length) return map
  const rows = await prisma.crmContact.groupBy({
    by: ["userId"],
    where: { userId: { in: userIds } },
    _count: { _all: true },
  })
  for (const row of rows) map.set(row.userId, row._count._all)
  return map
}

async function loadMsgs24h(prisma, userIds, since) {
  const map = new Map()
  if (!userIds.length) return map
  const rows = await prisma.crmMessage.groupBy({
    by: ["userId"],
    where: { userId: { in: userIds }, timestamp: { gte: since } },
    _count: { _all: true },
  })
  for (const row of rows) map.set(row.userId, row._count._all)
  return map
}

async function loadEmptyStorePartialsByUser(prisma, since) {
  const rows = await prisma.crmSyncJob.findMany({
    where: {
      status: "partial",
      discoveryStatus: "empty_store",
      finishedAt: { gte: since },
    },
    select: { userId: true },
  })
  const map = new Map()
  for (const row of rows) {
    map.set(row.userId, (map.get(row.userId) || 0) + 1)
  }
  return map
}

function hasProblem(row) {
  return (
    row.signal === "reconnect" ||
    row.signal === "recovering" ||
    row.syncHealth === SYNC_HEALTH.STALE ||
    row.syncHealth === SYNC_HEALTH.RECOVERING
  )
}

function matchesFilters(row, { q, host, weight, unhealthy }) {
  if (host && normalizeHostId(row.evolutionHost) !== normalizeHostId(host)) return false
  if (weight && row.weight !== weight) return false
  if (unhealthy && !hasProblem(row)) return false
  if (q) {
    const hay = `${row.orgName || ""} ${row.name || ""} ${row.email || ""} ${row.instanceName || ""}`.toLowerCase()
    if (!hay.includes(q)) return false
  }
  return true
}

function sortConnections(a, b) {
  const rank = (row) => {
    if (row.signal === "reconnect") return 0
    if (row.signal === "recovering") return 1
    if (row.weight === "heavy") return 2
    if (row.connected) return 3
    return 4
  }
  const d = rank(a) - rank(b)
  if (d !== 0) return d
  return (b.msgs24h || 0) - (a.msgs24h || 0)
}

function getProvisionCapability() {
  // O roteamento de Evo3+ não existe nesta base: provisionar criaria um serviço pago no Railway que ninguém usa.
  const supported = typeof require("./evolutionHosts").refreshDynamicHostsFromDb === "function"
  const enabled = supported && String(process.env.EVO_PROVISION_ENABLED || "true").toLowerCase() !== "false"
  const missing = []
  if (!process.env.RAILWAY_TOKEN?.trim()) missing.push("RAILWAY_TOKEN")
  if (!process.env.RAILWAY_PROJECT_ID?.trim()) missing.push("RAILWAY_PROJECT_ID")
  if (!process.env.RAILWAY_ENVIRONMENT_ID?.trim()) missing.push("RAILWAY_ENVIRONMENT_ID")
  if (!process.env.EVO_PROVISION_SOURCE_SERVICE_ID?.trim() && !process.env.EVO_PROVISION_IMAGE?.trim()) {
    missing.push("EVO_PROVISION_SOURCE_SERVICE_ID ou EVO_PROVISION_IMAGE")
  }
  return {
    enabled,
    canProvision: enabled && missing.length === 0,
    missingEnv: missing,
  }
}

/**
 * @param {import("@prisma/client").PrismaClient} prisma
 * @param {{ q?: string, host?: string, weight?: string, unhealthy?: boolean, bypassCache?: boolean }} [filters]
 */
async function getEvoUsageReport(prisma, filters = {}) {
  const thresholds = getThresholds()
  const q = String(filters.q || "")
    .trim()
    .toLowerCase()
  const hostFilter = filters.host ? normalizeHostId(filters.host) : ""
  const weightFilter = ["heavy", "light"].includes(filters.weight) ? filters.weight : ""
  const unhealthyOnly = Boolean(filters.unhealthy)

  const cacheKeyOk =
    !filters.bypassCache &&
    !q &&
    !hostFilter &&
    !weightFilter &&
    !unhealthyOnly &&
    cache &&
    Date.now() - cache.at < CACHE_TTL_MS

  if (cacheKeyOk) return cache.payload

  const now = Date.now()
  const since24h = new Date(now - 24 * 60 * 60 * 1000)
  const since7d = new Date(now - 7 * 24 * 60 * 60 * 1000)

  const rows = await prisma.whatsAppConnection.findMany({
    select: {
      userId: true,
      instanceName: true,
      evolutionHost: true,
      connected: true,
      status: true,
      syncHealth: true,
      needsReconnectQr: true,
      lastInboundAt: true,
      lastWebhookAt: true,
      staleDetectedAt: true,
      staleRecoveryCount: true,
      staleLastRecoveryAt: true,
      phone: true,
      user: {
        select: {
          email: true,
          name: true,
          organizationMember: {
            select: {
              organizationId: true,
              organization: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
  })

  const userIds = rows.map((r) => r.userId)
  const [contactMap, msgsMap, emptyStoreByUser] = await Promise.all([
    loadContactCounts(prisma, userIds),
    loadMsgs24h(prisma, userIds, since24h),
    loadEmptyStorePartialsByUser(prisma, since7d),
  ])

  const configured = listConfiguredHosts()
  /** @type {Record<string, any>} */
  const hostStats = {}
  for (const h of configured) {
    hostStats[h.id] = emptyHostStats(h.id, h.configured, thresholds, h.label)
  }
  if (!hostStats[HOST_PRIMARY]) {
    hostStats[HOST_PRIMARY] = emptyHostStats(HOST_PRIMARY, true, thresholds)
  }
  if (!hostStats[HOST_SECONDARY]) {
    hostStats[HOST_SECONDARY] = emptyHostStats(HOST_SECONDARY, isSecondaryConfigured(), thresholds)
  }

  const connections = []
  for (const raw of rows) {
    const hostId = normalizeHostId(raw.evolutionHost || HOST_PRIMARY)
    const health = String(raw.syncHealth || SYNC_HEALTH.UNKNOWN).toUpperCase()
    const contacts = contactMap.get(raw.userId) || 0
    const msgs24h = msgsMap.get(raw.userId) || 0
    const weight = classifyWeight(contacts, msgs24h, thresholds)
    const org = raw.user?.organizationMember?.organization
    const connLike = { ...raw, syncHealth: health }
    const signal = connectionSignal(connLike)
    const isConflict = raw.status === NUMBER_CONFLICT_STATUS

    if (!hostStats[hostId]) {
      hostStats[hostId] = emptyHostStats(hostId, true, thresholds)
    }
    const hs = hostStats[hostId]
    hs.total += 1
    if (raw.connected && !isConflict) hs.open += 1
    if (weight === "heavy") hs.heavy += 1
    if (!isConflict) {
      if (health === SYNC_HEALTH.STALE) hs.stale += 1
      else if (health === SYNC_HEALTH.RECOVERING) hs.recovering += 1
      else if (health === SYNC_HEALTH.HEALTHY) hs.healthy += 1
      else hs.unknown += 1
    }
    hs.emptyStorePartials7d += emptyStoreByUser.get(raw.userId) || 0

    const row = {
      userId: raw.userId,
      email: raw.user?.email || null,
      name: raw.user?.name || null,
      orgId: org?.id || null,
      orgName: org?.name || null,
      instanceName: raw.instanceName,
      evolutionHost: hostId,
      hostLabel: hostLabel(hostId),
      connected: Boolean(raw.connected),
      status: raw.status,
      syncHealth: health,
      syncState: resolveSyncDisplayState(connLike),
      needsManualReconnect: needsManualReconnect(connLike),
      lastWebhookAt: raw.lastWebhookAt,
      phone: raw.phone || null,
      contacts,
      msgs24h,
      weight,
      signal,
    }

    if (
      matchesFilters(row, {
        q,
        host: hostFilter,
        weight: weightFilter,
        unhealthy: unhealthyOnly,
      })
    ) {
      connections.push(row)
    }
  }

  for (const hs of Object.values(hostStats)) {
    finalizeHostStats(hs, thresholds)
  }

  const hostsOrdered = Object.values(hostStats).sort((a, b) => {
    const order = (id) => {
      if (id === HOST_PRIMARY) return 0
      if (id === HOST_SECONDARY) return 1
      const m = /^evo(\d+)$/i.exec(id)
      return m ? 10 + Number(m[1]) : 100
    }
    return order(a.id) - order(b.id)
  })


  connections.sort(sortConnections)

  const allForSummary = rows.map((raw) => {
    const contacts = contactMap.get(raw.userId) || 0
    const msgs24h = msgsMap.get(raw.userId) || 0
    return {
      connected: raw.connected && raw.status !== NUMBER_CONFLICT_STATUS,
      weight: classifyWeight(contacts, msgs24h, thresholds),
      syncHealth: String(raw.syncHealth || "").toUpperCase(),
      signal: connectionSignal(raw),
    }
  })

  const configuredHosts = hostsOrdered.filter((h) => h.configured)
  const avgHealthPct =
    configuredHosts.length > 0
      ? Math.round(
          configuredHosts.reduce((s, h) => s + Number(h.healthPct || 0) * Math.max(h.open, 1), 0) /
            configuredHosts.reduce((s, h) => s + Math.max(h.open, 1), 0),
        )
      : 100

  const payload = {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    thresholds,
    hosts: hostsOrdered,
    connections,
    summary: {
      totalConnections: rows.length,
      open: allForSummary.filter((r) => r.connected).length,
      heavy: allForSummary.filter((r) => r.weight === "heavy").length,
      unhealthy: allForSummary.filter(hasProblem).length,
      avgHealthPct,
    },
    provision: getProvisionCapability(),
  }

  if (!q && !hostFilter && !weightFilter && !unhealthyOnly) {
    cache = { at: now, payload }
  }

  return payload
}

function clearEvoUsageCache() {
  cache = null
}

module.exports = {
  getEvoUsageReport,
  clearEvoUsageCache,
  getThresholds,
  classifyWeight,
  hostLevel,
  hostLabel,
  computeHealthPct,
  getProvisionCapability,
}

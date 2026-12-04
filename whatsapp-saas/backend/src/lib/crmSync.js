/**
 * Sincronização de conversas antigas (CRM).
 *
 * Estratégia anti-ban: 1 chat por vez, páginas de 50 mensagens com pausa entre
 * páginas e entre chats (mesmos valores usados na importação de grupos).
 * Rate-limit (429) pausa o job e grava retryAfter; o job pode ser retomado.
 */

const { normalizeEvolutionMessages, filterMessagesForGroup, toIsoFromEvolutionTimestamp } = require("./evolutionMessages")
const { isIndividualJid, ingestCrmMessage, emitCrmEvent, formatConversationRow, phoneFromChatItem } = require("./crmCore")
const { dispatchCrmMessageFlows } = require("./crmFlows")
const { syncContactProfiles, lookupDirectoryInfo, enqueueAvatarFetches } = require("./crmProfile")

const CRM_SYNC_PAGE_SIZE = Number(process.env.CRM_SYNC_PAGE_SIZE || 50)
const CRM_SYNC_MAX_PAGES_PER_CHAT = Number(process.env.CRM_SYNC_MAX_PAGES_PER_CHAT || 20)
const CRM_SYNC_PAGE_DELAY_MS = Number(process.env.CRM_SYNC_PAGE_DELAY_MS || 1500)
const CRM_SYNC_CHAT_DELAY_MS = Number(process.env.CRM_SYNC_CHAT_DELAY_MS || 4000)
/** Delay mínimo após pular chat já sincronizado (quase zero). */
const CRM_SYNC_SKIP_DELAY_MS = Number(process.env.CRM_SYNC_SKIP_DELAY_MS || 50)
/** Pula conversas já READY (já carregadas). false = forçar re-sync completo. */
const CRM_SYNC_SKIP_READY = !["0", "false", "off", "no"].includes(
  String(process.env.CRM_SYNC_SKIP_READY ?? "true").toLowerCase(),
)
/** Pula conversas já marcadas NO_HISTORY (store vazio / sem msgs). */
const CRM_SYNC_SKIP_NO_HISTORY = !["0", "false", "off", "no"].includes(
  String(process.env.CRM_SYNC_SKIP_NO_HISTORY ?? "true").toLowerCase(),
)
const CRM_SYNC_RATE_LIMIT_BACKOFF_MS = Number(process.env.CRM_SYNC_RATE_LIMIT_BACKOFF_MS || 10 * 60 * 1000)
/** Batch processado por job; contas maiores usam cursorOffset (status partial). */
const CRM_SYNC_MAX_CHATS = Number(process.env.CRM_SYNC_MAX_CHATS || 2500)
/** Teto de descoberta (paginação Evolution) antes de fatiar o batch. */
const CRM_SYNC_DISCOVERY_MAX = Number(process.env.CRM_SYNC_DISCOVERY_MAX || 10000)
/** Jobs running órfãos (ex.: store vazio girando) são cancelados após isto. */
const CRM_SYNC_STUCK_JOB_MS = Number(process.env.CRM_SYNC_STUCK_JOB_MS || 45 * 60 * 1000)
/** Cooldown entre wake/soft-restart disparados pelo SYNC. */
const CRM_SYNC_WAKE_COOLDOWN_MS = Number(process.env.CRM_SYNC_WAKE_COOLDOWN_MS || 20 * 60 * 1000)
/** Com store vazio pós-wake, no máximo estes chats CRM são reprocessados (evita job eterno). */
const CRM_SYNC_EMPTY_STORE_CHAT_CAP = Math.max(
  5,
  Math.min(80, Number(process.env.CRM_SYNC_EMPTY_STORE_CHAT_CAP || 20)),
)

const activeSyncs = new Set()
/** jobIds com cancelamento pedido — o loop interrompe entre chats. */
const cancelRequested = new Set()
/** userId → last wakeAt (ms) para não storm soft-restart via SYNC. */
const syncWakeLastAt = new Map()

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const EMPTY_STORE_RECONNECT_MSG =
  "Sessão WhatsApp sem histórico na API (store vazio). Use Reconectar e escaneie o QR — o SYNC sozinho não recupera nesse estado."

async function cancelStuckCrmSyncJobs(prisma, { userId = null, olderThanMs = CRM_SYNC_STUCK_JOB_MS } = {}) {
  const where = {
    status: "running",
    startedAt: { lt: new Date(Date.now() - olderThanMs) },
  }
  if (userId) where.userId = userId
  const result = await prisma.crmSyncJob.updateMany({
    where,
    data: {
      status: "cancelled",
      currentChat: null,
      error: "Sincronização cancelada automaticamente (job preso / store vazio).",
      finishedAt: new Date(),
      retryAfter: null,
    },
  })
  return { cancelled: result.count || 0 }
}

async function isCancelRequested(prisma, jobId) {
  if (!jobId) return false
  if (cancelRequested.has(jobId)) return true
  const row = await prisma.crmSyncJob
    .findUnique({ where: { id: jobId }, select: { status: true } })
    .catch(() => null)
  if (row?.status === "cancelled") {
    cancelRequested.add(jobId)
    return true
  }
  return false
}

function isRateLimitError(err) {
  if (err?.code === "EVOLUTION_RATE_LIMIT") return true
  const status = err?.status || err?.details?.status
  if (Number(status) === 429) return true
  const msg = String(err?.message || "").toLowerCase()
  return msg.includes("rate") && msg.includes("limit")
}

function normalizeChatList(payload) {
  if (Array.isArray(payload)) return payload
  return payload?.records || payload?.chats || payload?.data || payload?.response || []
}

/** Mapa remoteJid @lid → telefone (remoteJidAlt nas conversas da Evolution). */
function extractLidPhoneMap(payload) {
  const map = new Map()
  for (const chat of normalizeChatList(payload)) {
    const jid = String(chat?.remoteJid || chat?.id || chat?.jid || chat?.key?.remoteJid || "").trim()
    if (!/@lid$/i.test(jid)) continue
    const phone = phoneFromChatItem(chat)
    if (phone) map.set(jid, phone)
  }
  return map
}

/** Extrai JIDs individuais da resposta do findChats (formatos variados). */
function extractIndividualChats(payload, { limit = CRM_SYNC_MAX_CHATS } = {}) {
  const list = normalizeChatList(payload)
  const out = []
  const seen = new Set()
  for (const chat of Array.isArray(list) ? list : []) {
    const jid = chat?.remoteJid || chat?.id || chat?.jid || chat?.key?.remoteJid
    if (!jid || !isIndividualJid(jid)) continue
    const norm = String(jid).trim()
    if (seen.has(norm)) continue
    seen.add(norm)
    const altJid = chat?.remoteJidAlt || chat?.jidAlt || chat?.key?.remoteJidAlt || null
    const tsIso = toIsoFromEvolutionTimestamp(
      chat?.updatedAt || chat?.lastMsgTimestamp || chat?.lastMessageTimestamp || chat?.conversationTimestamp,
    )
    out.push({
      remoteJid: norm,
      remoteJidAlt: altJid ? String(altJid).trim() : null,
      phone: phoneFromChatItem(chat),
      pushName: chat?.pushName || chat?.name || null,
      avatarUrl: chat?.profilePicUrl || chat?.profilePictureUrl || null,
      lastActivityAt: tsIso ? new Date(tsIso) : null,
    })
  }
  // Mais recentes primeiro — se o job for interrompido, o mais importante já foi
  out.sort((a, b) => (b.lastActivityAt?.getTime() || 0) - (a.lastActivityAt?.getTime() || 0))
  const max = Number(limit)
  if (Number.isFinite(max) && max > 0) return out.slice(0, max)
  return out
}

/** Une chats de findChats + findContacts sem duplicar JID. Colapsa @lid ↔ telefone (remoteJidAlt). */
function mergeChatTargets(primary = [], secondary = [], { limit = CRM_SYNC_MAX_CHATS } = {}) {
  const byJid = new Map()
  for (const chat of [...primary, ...secondary]) {
    const jid = String(chat?.remoteJid || "").trim()
    if (!jid) continue
    const prev = byJid.get(jid)
    if (!prev) {
      byJid.set(jid, { ...chat, remoteJid: jid })
      continue
    }
    // Mantém o mais recente e preenche alt/phone/push/avatar faltantes.
    const newer =
      (chat.lastActivityAt?.getTime?.() || 0) >= (prev.lastActivityAt?.getTime?.() || 0) ? chat : prev
    const older = newer === chat ? prev : chat
    byJid.set(jid, {
      ...older,
      ...newer,
      remoteJid: jid,
      remoteJidAlt: newer.remoteJidAlt || older.remoteJidAlt || null,
      phone: newer.phone || older.phone || null,
      pushName: newer.pushName || older.pushName || null,
      avatarUrl: newer.avatarUrl || older.avatarUrl || null,
      lastActivityAt: newer.lastActivityAt || older.lastActivityAt || null,
    })
  }

  // 2ª passagem: se A é @lid e B é o phone do alt (ou vice-versa), fica um alvo só (prioriza phone).
  const collapsed = new Map()
  const consumed = new Set()
  const rows = [...byJid.values()]
  const phoneIndex = new Map()
  for (const chat of rows) {
    const phone =
      chat.phone ||
      (!/@lid$/i.test(chat.remoteJid) ? String(chat.remoteJid).split("@")[0].replace(/\D/g, "") : null)
    if (phone && phone.length >= 10) phoneIndex.set(phone, chat)
    const alt = String(chat.remoteJidAlt || "").trim()
    if (alt && !/@lid$/i.test(alt)) {
      const altPhone = alt.split("@")[0].replace(/\D/g, "")
      if (altPhone.length >= 10) phoneIndex.set(altPhone, chat)
    }
  }
  for (const chat of rows) {
    const jid = chat.remoteJid
    if (consumed.has(jid)) continue
    if (/@lid$/i.test(jid)) {
      const phone = chat.phone || (chat.remoteJidAlt && !/@lid$/i.test(chat.remoteJidAlt)
        ? String(chat.remoteJidAlt).split("@")[0].replace(/\D/g, "")
        : null)
      const twin = phone ? phoneIndex.get(phone) : null
      if (twin && twin.remoteJid !== jid && !/@lid$/i.test(twin.remoteJid)) {
        consumed.add(jid)
        consumed.add(twin.remoteJid)
        collapsed.set(twin.remoteJid, {
          ...twin,
          remoteJidAlt: jid,
          phone: twin.phone || phone,
          pushName: twin.pushName || chat.pushName,
          avatarUrl: twin.avatarUrl || chat.avatarUrl,
          lastActivityAt:
            (twin.lastActivityAt?.getTime?.() || 0) >= (chat.lastActivityAt?.getTime?.() || 0)
              ? twin.lastActivityAt
              : chat.lastActivityAt,
        })
        continue
      }
    }
    if (consumed.has(jid)) continue
    consumed.add(jid)
    collapsed.set(jid, chat)
  }

  const out = [...collapsed.values()]
  out.sort((a, b) => (b.lastActivityAt?.getTime() || 0) - (a.lastActivityAt?.getTime() || 0))
  const max = Number(limit)
  if (Number.isFinite(max) && max > 0) return out.slice(0, max)
  return out
}

function jobPayload(job) {
  if (!job) return null
  const elapsedMs = Date.now() - job.startedAt.getTime()
  const perChatMs = job.doneChats > 0 ? elapsedMs / job.doneChats : null
  const remaining = Math.max(0, job.totalChats - job.doneChats)
  const etaSeconds = perChatMs && remaining ? Math.round((perChatMs * remaining) / 1000) : null
  return {
    id: job.id,
    scope: job.scope,
    status: job.status,
    totalChats: job.totalChats,
    doneChats: job.doneChats,
    totalMessages: job.totalMessages,
    currentChat: job.currentChat || null,
    cutoffDate: job.cutoffDate ? job.cutoffDate.toISOString() : null,
    cursorOffset: job.cursorOffset || 0,
    discoveryStatus: job.discoveryStatus || null,
    error: job.error || null,
    retryAfter: job.retryAfter ? job.retryAfter.toISOString() : null,
    startedAt: job.startedAt.toISOString(),
    finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
    etaSeconds,
    elapsedSeconds: Math.round(elapsedMs / 1000),
  }
}

async function updateJob(deps, job, data) {
  const fresh = await deps.prisma.crmSyncJob.update({ where: { id: job.id }, data })
  emitCrmEvent(deps.io, fresh.userId, "crm:sync", { job: jobPayload(fresh) })
  return fresh
}

/**
 * Decide se o chat já está carregado e pode ser pulado (evita re-bater a Evolution).
 * READY com msgs no período / NO_HISTORY já provado vazio.
 */
async function shouldSkipSyncedChat(prisma, { userId, remoteJid, alternateJids = [], cutoffMs = null }) {
  if (!CRM_SYNC_SKIP_READY && !CRM_SYNC_SKIP_NO_HISTORY) return { skip: false }

  const jids = [remoteJid, ...(alternateJids || [])]
    .map((j) => String(j || "").trim())
    .filter(Boolean)
  if (!jids.length) return { skip: false }

  const contactIds = await prisma.crmContact
    .findMany({
      where: {
        userId,
        OR: [{ remoteJid: { in: jids } }, { lidJid: { in: jids } }],
      },
      select: { id: true },
      take: 10,
    })
    .then((rows) => rows.map((r) => r.id))
    .catch(() => [])

  const convos = await prisma.crmConversation
    .findMany({
      where: {
        userId,
        OR: [
          { remoteJid: { in: jids } },
          ...(contactIds.length ? [{ contactId: { in: contactIds } }] : []),
        ],
      },
      select: {
        id: true,
        remoteJid: true,
        syncStatus: true,
        syncedCount: true,
        lastMessageAt: true,
        oldestSyncedAt: true,
      },
      take: 5,
    })
    .catch(() => [])

  if (!convos.length) return { skip: false }

  for (const c of convos) {
    const status = String(c.syncStatus || "").toUpperCase()

    if (CRM_SYNC_SKIP_NO_HISTORY && status === "NO_HISTORY") {
      return { skip: true, reason: "no_history", conversationId: c.id }
    }

    if (CRM_SYNC_SKIP_READY && status === "READY") {
      // Sem cutoff: já sincronizou antes → pular.
      if (!cutoffMs) return { skip: true, reason: "ready", conversationId: c.id }

      // Com cutoff: pular se já tem atividade/msg cobrindo o período pedido.
      const lastMs = c.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0
      if (lastMs >= cutoffMs) return { skip: true, reason: "ready_in_window", conversationId: c.id }

      if (c.syncedCount > 0 && c.oldestSyncedAt && new Date(c.oldestSyncedAt).getTime() <= cutoffMs) {
        return { skip: true, reason: "ready_covered_cutoff", conversationId: c.id }
      }

      // READY mas janela pedida é mais antiga do que o que temos → re-sync.
      continue
    }
  }

  return { skip: false }
}

/** Importa o histórico de UM chat, paginado. Retorna { imported, rateLimited, syncStatus, skipped? }. */
async function syncSingleChat(deps, { userId, instanceName, remoteJid, cutoffMs, alternateJids = [] }) {
  const { fetchChatMessages, prisma } = deps
  let imported = 0

  const contact = await prisma.crmContact
    .findFirst({
      where: {
        userId,
        OR: [{ remoteJid }, { lidJid: remoteJid }],
      },
      select: { id: true, remoteJid: true, lidJid: true, phone: true },
    })
    .catch(() => null)

  const jidCandidates = [
    remoteJid,
    ...(alternateJids || []),
    contact?.remoteJid,
    contact?.lidJid,
    contact?.phone ? `${String(contact.phone).replace(/\D/g, "")}@s.whatsapp.net` : null,
  ]
    .map((j) => String(j || "").trim())
    .filter(Boolean)
  const uniqueJids = [...new Set(jidCandidates)]
  // Busca: preferir @lid (histórico CTWA na Evo). Contato canônico no CRM continua o telefone.
  const lidPrimary = uniqueJids.find((j) => /@lid$/i.test(j))
  const primaryJid = lidPrimary || contact?.remoteJid || remoteJid
  const alts = uniqueJids.filter((j) => j !== primaryJid)

  const convoWhere = contact?.id
    ? { userId, contactId: contact.id }
    : { userId, remoteJid: { in: uniqueJids } }

  await prisma.crmConversation.updateMany({ where: convoWhere, data: { syncStatus: "SYNCING" } }).catch(() => {})

  try {
    // Fast-path: 1 request leve no JID principal. Se vazio, tenta 1 alt (@lid/phone) e para.
    let probeRecords = []
    {
      const probe1 = await fetchChatMessages(instanceName, primaryJid, {
        page: 1,
        pageSize: CRM_SYNC_PAGE_SIZE,
        cutoffMs,
        alternateJids: [],
        probe: true,
      })
      probeRecords = probe1.records || []
      if (!probeRecords.length && alts.length) {
        const probe2 = await fetchChatMessages(instanceName, alts[0], {
          page: 1,
          pageSize: CRM_SYNC_PAGE_SIZE,
          cutoffMs,
          alternateJids: [],
          probe: true,
        })
        probeRecords = probe2.records || []
      }
      if (!probeRecords.length) {
        await prisma.crmConversation
          .updateMany({ where: convoWhere, data: { syncStatus: "NO_HISTORY" } })
          .catch(() => {})
        return { imported: 0, rateLimited: false, syncStatus: "NO_HISTORY", probedEmpty: true }
      }
    }

    for (let page = 1; page <= CRM_SYNC_MAX_PAGES_PER_CHAT; page += 1) {
      // Página 1: fetch completo (merge telefone+LID). Demais páginas: mesmo caminho.
      const { payload, records } = await fetchChatMessages(instanceName, primaryJid, {
        page,
        pageSize: CRM_SYNC_PAGE_SIZE,
        cutoffMs,
        alternateJids: alts,
      })
      const filtered = filterMessagesForGroup(normalizeEvolutionMessages(payload), primaryJid, uniqueJids)
      let batch = records?.length ? records : filtered
      // Se o full da página 1 falhar mas o probe achou algo, usa o probe.
      if (page === 1 && !batch.length && probeRecords.length) batch = probeRecords

      if (!batch.length) break

      let reachedCutoff = false
      for (const record of batch) {
        const result = await ingestCrmMessage(deps, { userId, record, source: "import", updateUnread: false })
        if (result?.created) imported += 1
        if (result?.shouldDispatchFlows) {
          await dispatchCrmMessageFlows(deps, result, { includeAi: false })
        }
        const tsIso = toIsoFromEvolutionTimestamp(
          record?.messageTimestamp || record?.key?.messageTimestamp || record?.timestamp,
        )
        if (cutoffMs && tsIso && new Date(tsIso).getTime() < cutoffMs) reachedCutoff = true
      }

      if (reachedCutoff || batch.length < CRM_SYNC_PAGE_SIZE) break
      await wait(CRM_SYNC_PAGE_DELAY_MS)
    }

    // Evolution sem histórico (store vazio / LID sem alt): não finja sync completo.
    const syncStatus = imported > 0 ? "READY" : "NO_HISTORY"
    await prisma.crmConversation.updateMany({ where: convoWhere, data: { syncStatus } }).catch(() => {})
    if (imported > 0) {
      await prisma.crmConversation
        .updateMany({ where: convoWhere, data: { syncedCount: { increment: imported } } })
        .catch(() => {})
    }
    return { imported, rateLimited: false, syncStatus }
  } catch (err) {
    const rateLimited = isRateLimitError(err)
    await prisma.crmConversation
      .updateMany({
        where: convoWhere,
        data: { syncStatus: rateLimited ? "RATE_LIMITED" : "ERROR" },
      })
      .catch(() => {})
    if (rateLimited) return { imported, rateLimited: true }
    console.error(`[crm-sync] chat ${remoteJid}:`, err?.message || err)
    return { imported, rateLimited: false }
  }
}

/**
 * Inicia um job de sincronização em background.
 * scope: "all" ou um remoteJid específico.
 */
async function startCrmSync(deps, userId, { scope = "all", cutoffDate = null } = {}) {
  const { prisma } = deps

  // Higiene: cancela jobs running órfãos desta conta antes de aceitar novo.
  await cancelStuckCrmSyncJobs(prisma, { userId }).catch(() => {})

  if (activeSyncs.has(userId)) {
    const running = await prisma.crmSyncJob.findFirst({
      where: { userId, status: "running" },
      orderBy: { startedAt: "desc" },
    })
    if (running) return { alreadyRunning: true, job: jobPayload(running) }
  }

  // Também bloqueia se ainda houver running no DB (outro processo / pós-restart).
  const dbRunning = await prisma.crmSyncJob.findFirst({
    where: { userId, status: "running" },
    orderBy: { startedAt: "desc" },
  })
  if (dbRunning) {
    const age = Date.now() - new Date(dbRunning.startedAt).getTime()
    if (age >= CRM_SYNC_STUCK_JOB_MS) {
      await prisma.crmSyncJob
        .update({
          where: { id: dbRunning.id },
          data: {
            status: "cancelled",
            currentChat: null,
            error: "Sincronização cancelada automaticamente (job preso / store vazio).",
            finishedAt: new Date(),
            retryAfter: null,
          },
        })
        .catch(() => {})
    } else {
      return { alreadyRunning: true, job: jobPayload(dbRunning) }
    }
  }

  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (!conn || !conn.connected) {
    const err = new Error("WhatsApp não conectado. Conecte antes de sincronizar.")
    err.code = "WHATSAPP_NOT_CONNECTED"
    throw err
  }

  const lastRateLimited = await prisma.crmSyncJob.findFirst({
    where: { userId, status: "rate_limited", retryAfter: { gt: new Date() } },
    orderBy: { startedAt: "desc" },
  })
  if (lastRateLimited) {
    return { rateLimited: true, job: jobPayload(lastRateLimited) }
  }

  // Continua sync parcial (checkpoint) se o último job all ficou incomplete.
  // empty_store parcial NÃO continua (precisa wake/reconnect, não offset).
  let cursorOffset = 0
  if (scope === "all") {
    const prevPartial = await prisma.crmSyncJob.findFirst({
      where: { userId, scope: "all", status: "partial" },
      orderBy: { startedAt: "desc" },
    })
    if (prevPartial?.cursorOffset > 0 && prevPartial.discoveryStatus !== "empty_store") {
      cursorOffset = prevPartial.cursorOffset
    }
  }

  const job = await prisma.crmSyncJob.create({
    data: {
      userId,
      scope,
      status: "running",
      cutoffDate: cutoffDate ? new Date(cutoffDate) : null,
      cursorOffset,
      discoveryStatus: null,
    },
  })

  activeSyncs.add(userId)
  runSyncJob(deps, { userId, instanceName: conn.instanceName, job }).finally(() => {
    activeSyncs.delete(userId)
  })

  return { started: true, job: jobPayload(job) }
}

async function discoverSyncChats(deps, { userId, instanceName }) {
  const { prisma, findChats, findContacts, findChatsPaginated } = deps
  let rawChats = []
  if (typeof findChatsPaginated === "function") {
    try {
      rawChats = await findChatsPaginated(instanceName, {
        pageSize: 500,
        maxTotal: CRM_SYNC_DISCOVERY_MAX,
      })
    } catch (err) {
      console.warn(`[crm-sync] findChatsPaginated ${instanceName}:`, err?.message || err)
    }
  }
  if (!rawChats.length && typeof findChats === "function") {
    rawChats = normalizeChatList(await findChats(instanceName, { limit: CRM_SYNC_DISCOVERY_MAX }))
  }

  const fromChats = extractIndividualChats(rawChats, { limit: CRM_SYNC_DISCOVERY_MAX })
  let fromContacts = []
  if (typeof findContacts === "function") {
    try {
      fromContacts = extractIndividualChats(await findContacts(instanceName), {
        limit: CRM_SYNC_DISCOVERY_MAX,
      })
    } catch (err) {
      console.warn(`[crm-sync] findContacts ${instanceName}:`, err?.message || err)
    }
  }
  const discovered = mergeChatTargets(fromChats, fromContacts, { limit: CRM_SYNC_DISCOVERY_MAX })
  const emptyStore = fromChats.length === 0
  return {
    fromChats,
    fromContacts,
    discovered,
    emptyStore,
    discoveredTotal: discovered.length,
  }
}

/**
 * Soft-restart + webhook reassert quando SYNC encontra store Evolution vazio.
 * Retorna { woke, skipped, reason }.
 */
async function wakeSessionForEmptyStore(deps, { userId, instanceName }) {
  const {
    prisma,
    restartInstance,
    reassertInstanceWebhook,
    bindInstanceHost,
    getConnectionStateForProbe,
    pickConnected,
    pickStatus,
  } = deps

  if (typeof restartInstance !== "function") {
    return { woke: false, skipped: true, reason: "restart_unavailable" }
  }

  const last = syncWakeLastAt.get(userId) || 0
  if (Date.now() - last < CRM_SYNC_WAKE_COOLDOWN_MS) {
    return { woke: false, skipped: true, reason: "wake_cooldown" }
  }

  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (conn?.evolutionHost && typeof bindInstanceHost === "function") {
    bindInstanceHost(instanceName, conn.evolutionHost || "primary")
  }

  syncWakeLastAt.set(userId, Date.now())
  await prisma.whatsAppConnection
    .update({
      where: { userId },
      data: {
        syncHealth: "RECOVERING",
        staleDetectedAt: conn?.staleDetectedAt || new Date(),
        staleLastRecoveryAt: new Date(),
        staleRecoveryCount: Number(conn?.staleRecoveryCount || 0) + 1,
      },
    })
    .catch(() => {})

  console.warn(
    JSON.stringify({
      tag: "crm-sync",
      action: "wake_empty_store",
      instance: instanceName,
      userId,
    }),
  )

  try {
    await restartInstance(instanceName, {
      source: "crm-sync.wake_empty_store",
      reason: "empty_store",
    })
  } catch (err) {
    console.warn(`[crm-sync] wake restart failed ${instanceName}:`, err?.message || err)
    return {
      woke: false,
      skipped: err?.code === "EVOLUTION_ACTION_BLOCKED",
      reason: err?.code === "EVOLUTION_ACTION_BLOCKED" ? "guard_blocked" : "restart_failed",
      error: err?.message,
    }
  }

  await wait(3000)

  if (typeof reassertInstanceWebhook === "function") {
    const hook = await reassertInstanceWebhook(instanceName).catch((err) => ({
      ok: false,
      error: err?.message,
    }))
    if (!hook?.ok && !hook?.skipped) {
      console.warn(`[crm-sync] webhook reassert failed ${instanceName}:`, hook?.error)
    }
  }

  let open = false
  if (typeof getConnectionStateForProbe === "function") {
    try {
      const state = await getConnectionStateForProbe(instanceName)
      open = typeof pickConnected === "function" ? Boolean(pickConnected(state)) : true
      const status = typeof pickStatus === "function" ? pickStatus(state) : null
      console.warn(
        JSON.stringify({
          tag: "crm-sync",
          action: "wake_post_state",
          instance: instanceName,
          open,
          status,
        }),
      )
    } catch (err) {
      console.warn(`[crm-sync] wake probe failed ${instanceName}:`, err?.message || err)
    }
  }

  return { woke: true, skipped: false, open }
}

async function runSyncJob(deps, { userId, instanceName, job }) {
  const { prisma } = deps
  const cutoffMs = job.cutoffDate ? job.cutoffDate.getTime() : null
  let current = job
  const startOffset = Number(job.cursorOffset || 0)

  try {
    let chats
    let emptyStore = false
    let discoveryStatus = "ok"
    let nextCursorOffset = 0
    let discoveredTotal = 0
    let wokeForEmptyStore = false

    if (job.scope !== "all") {
      chats = [{ remoteJid: job.scope, pushName: null }]
      discoveredTotal = 1
    } else {
      let discovery = await discoverSyncChats(deps, { userId, instanceName })
      emptyStore = discovery.emptyStore
      if (emptyStore) {
        // Sem soft-restart aqui: wake no sync matinal reiniciava sessão e gerava mais @lid.
        // Limpa fantasmas localmente e pede Reconectar / aguardar histórico.
        discoveryStatus = "empty_store"
        discoveredTotal = 0
        wokeForEmptyStore = false
        console.warn(
          `[crm-sync] store vazio ${instanceName} contacts=${discovery.fromContacts?.length || 0} — encerra sem wake/crawl/unify`,
        )
        // Camada 3: empty_store é terminal claro — NÃO dispara storm de unify/merge aqui.
        // Limpeza LID fica no backfill pós-reconnect (semáforo pesado).
        await updateJob(deps, current, {
          status: "partial",
          totalChats: 0,
          doneChats: 0,
          totalMessages: 0,
          currentChat: null,
          discoveryStatus: "empty_store",
          cursorOffset: 0,
          error: EMPTY_STORE_RECONNECT_MSG,
          finishedAt: new Date(),
        })
        return
      }

      let pool = discovery.discovered
      discoveredTotal = discovery.discoveredTotal

      const maxBatch = emptyStore ? CRM_SYNC_EMPTY_STORE_CHAT_CAP : CRM_SYNC_MAX_CHATS
      const slice = pool.slice(startOffset, startOffset + maxBatch)
      chats = slice
      if (!emptyStore && startOffset + slice.length < pool.length) {
        discoveryStatus = "capped"
        nextCursorOffset = startOffset + slice.length
      } else {
        // empty_store: nunca deixa cursor parcial eterno — fecha neste job.
        nextCursorOffset = 0
      }
    }

    current = await updateJob(deps, current, {
      totalChats: chats.length,
      discoveryStatus,
      cursorOffset: startOffset,
    })

    const profileResult = await syncContactProfiles(deps, { userId, instanceName, chats }).catch(() => ({
      enriched: 0,
      queued: 0,
      directorySize: 0,
      directory: new Map(),
    }))
    if (profileResult.enriched || profileResult.queued) {
      console.log(
        `[crm-sync] perfis: ${profileResult.enriched} atualizados, ${profileResult.queued} na fila (${profileResult.directorySize} no diretório)`,
      )
    }

    const { ensureContactAndConversation, phoneFromJid, sanitizePushName, isLidJid } = require("./crmCore")
    for (const chat of chats) {
      const phone = chat.phone || phoneFromJid(chat.remoteJid)
      const info = lookupDirectoryInfo(profileResult.directory, {
        remoteJid: chat.remoteJid,
        phone,
      })
      const alt = chat.remoteJidAlt || null
      const lidHint = alt && isLidJid(alt) ? alt : isLidJid(chat.remoteJid) ? chat.remoteJid : null
      await ensureContactAndConversation(prisma, userId, chat.remoteJid, {
        pushName: info?.pushName || sanitizePushName(chat.pushName, phone),
        avatarUrl: info?.avatarUrl || chat.avatarUrl,
        phone: phone || info?.phone || null,
        lidJid: lidHint,
      }).catch(() => {})
    }

    let totalMessages = current.totalMessages
    let skippedChats = 0
    for (let i = 0; i < chats.length; i += 1) {
      if (await isCancelRequested(prisma, current.id)) {
        cancelRequested.delete(current.id)
        await updateJob(deps, current, {
          status: "cancelled",
          currentChat: null,
          doneChats: i,
          totalMessages,
          error: "Sincronização cancelada.",
          finishedAt: new Date(),
        }).catch(() => {})
        console.log(`[crm-sync] cancelado: ${i}/${chats.length} chats (${instanceName})`)
        return
      }

      const chat = chats[i]
      const altJids = chat.remoteJidAlt ? [chat.remoteJidAlt] : []

      // Já carregado / já provado vazio → não sobrecarrega a Evolution.
      const skip = await shouldSkipSyncedChat(prisma, {
        userId,
        remoteJid: chat.remoteJid,
        alternateJids: altJids,
        cutoffMs,
      })
      if (skip.skip) {
        skippedChats += 1
        current = await updateJob(deps, current, {
          currentChat: `↷ ${chat.pushName || chat.remoteJid.split("@")[0]}`,
          doneChats: i + 1,
          totalMessages,
        })
        if (i < chats.length - 1) await wait(CRM_SYNC_SKIP_DELAY_MS)
        continue
      }

      current = await updateJob(deps, current, { currentChat: chat.pushName || chat.remoteJid.split("@")[0] })

      const { imported, rateLimited } = await syncSingleChat(deps, {
        userId,
        instanceName,
        remoteJid: chat.remoteJid,
        cutoffMs,
        alternateJids: altJids,
      })
      totalMessages += imported

      if (await isCancelRequested(prisma, current.id)) {
        cancelRequested.delete(current.id)
        await updateJob(deps, current, {
          status: "cancelled",
          currentChat: null,
          doneChats: i + 1,
          totalMessages,
          error: "Sincronização cancelada.",
          finishedAt: new Date(),
        }).catch(() => {})
        console.log(`[crm-sync] cancelado após chat: ${i + 1}/${chats.length} (${instanceName})`)
        return
      }

      if (rateLimited) {
        await updateJob(deps, current, {
          status: "rate_limited",
          doneChats: i,
          totalMessages,
          error: "WhatsApp limitou as consultas. A sincronização continua automaticamente mais tarde.",
          retryAfter: new Date(Date.now() + CRM_SYNC_RATE_LIMIT_BACKOFF_MS),
          finishedAt: new Date(),
        })
        return
      }

      current = await updateJob(deps, current, { doneChats: i + 1, totalMessages })
      // Chats vazios (probe) usam delay curto; chats com fetch completo mantêm anti-ban.
      if (i < chats.length - 1) {
        const delay = imported > 0 ? CRM_SYNC_CHAT_DELAY_MS : Math.min(CRM_SYNC_CHAT_DELAY_MS, 800)
        await wait(delay)
      }
    }
    if (skippedChats) {
      console.log(`[crm-sync] pulados (já sync): ${skippedChats}/${chats.length} (${instanceName})`)
    }

    if (await isCancelRequested(prisma, current.id)) {
      cancelRequested.delete(current.id)
      await updateJob(deps, current, {
        status: "cancelled",
        currentChat: null,
        finishedAt: new Date(),
        error: "Sincronização cancelada.",
      }).catch(() => {})
      return
    }

    const isPartial =
      job.scope === "all" && (nextCursorOffset > 0 || discoveryStatus === "empty_store")
    const emptyStoreError =
      discoveryStatus === "empty_store"
        ? totalMessages > 0
          ? "Store Evolution vazio — sync parcial (reprocessou o que era possível). Se o CRM continuar atrasado, use Reconectar."
          : EMPTY_STORE_RECONNECT_MSG
        : null
    await updateJob(deps, current, {
      status: isPartial ? "partial" : "done",
      currentChat: null,
      cursorOffset: nextCursorOffset,
      discoveryStatus,
      error: isPartial
        ? emptyStoreError ||
          `Sync parcial — continue para os próximos chats (offset ${nextCursorOffset}/${discoveredTotal}).`
        : null,
      finishedAt: new Date(),
    })
    const avatarQueue = await enqueueAvatarFetches(deps, { userId, instanceName, limit: 30 }).catch(() => ({
      queued: 0,
    }))
    if (avatarQueue.queued) {
      console.log(`[crm-sync] fotos enfileiradas: ${avatarQueue.queued}`)
    }
    console.log(
      `[crm-sync] ${isPartial ? "parcial" : "concluído"}: ${current.doneChats}/${current.totalChats} chats, ${current.totalMessages} msgs (${instanceName}) discovery=${discoveryStatus} nextOffset=${nextCursorOffset}`,
    )
  } catch (err) {
    console.error("[crm-sync] job falhou:", err?.message || err)
    await updateJob(deps, current, {
      status: isRateLimitError(err) ? "rate_limited" : "error",
      error: String(err?.message || "Erro inesperado na sincronização."),
      retryAfter: isRateLimitError(err) ? new Date(Date.now() + CRM_SYNC_RATE_LIMIT_BACKOFF_MS) : null,
      finishedAt: new Date(),
    }).catch(() => {})
  }
}

async function getCrmSyncStatus(prisma, userId) {
  const job = await prisma.crmSyncJob.findFirst({
    where: { userId },
    orderBy: { startedAt: "desc" },
  })
  return jobPayload(job)
}

/**
 * Cancela o job ativo (running | rate_limited). O loop em memória para no próximo checkpoint.
 */
async function cancelCrmSync(deps, userId) {
  const { prisma } = deps
  const job = await prisma.crmSyncJob.findFirst({
    where: { userId, status: { in: ["running", "rate_limited"] } },
    orderBy: { startedAt: "desc" },
  })
  if (!job) {
    const latest = await getCrmSyncStatus(prisma, userId)
    return { cancelled: false, alreadyIdle: true, job: latest }
  }

  cancelRequested.add(job.id)
  const fresh = await updateJob(deps, job, {
    status: "cancelled",
    currentChat: null,
    error: "Sincronização cancelada.",
    finishedAt: new Date(),
    retryAfter: null,
  })
  return { cancelled: true, job: jobPayload(fresh) }
}

function isSyncRunning(userId) {
  return activeSyncs.has(userId)
}

module.exports = {
  startCrmSync,
  cancelCrmSync,
  cancelStuckCrmSyncJobs,
  getCrmSyncStatus,
  isSyncRunning,
  syncSingleChat,
  shouldSkipSyncedChat,
  extractIndividualChats,
  mergeChatTargets,
  extractLidPhoneMap,
  normalizeChatList,
  jobPayload,
  EMPTY_STORE_RECONNECT_MSG,
  CRM_SYNC_STUCK_JOB_MS,
  CRM_SYNC_SKIP_READY,
  CRM_SYNC_SKIP_NO_HISTORY,
}

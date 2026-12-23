require("dotenv").config()

process.on("unhandledRejection", (err) => {
  console.error("[process] promessa sem tratamento:", err?.stack || err?.message || err)
})

const jwtSecret = process.env.JWT_SECRET
if (!jwtSecret || typeof jwtSecret !== "string" || jwtSecret.trim().length < 8) {
  console.error(
    "[fatal] JWT_SECRET em falta ou demasiado curto. No Railway, adicione JWT_SECRET (ex.: 32+ caracteres aleatórios). Sem isto, login/registo falham com 500 ao gerar o token.",
  )
  process.exit(1)
}

const express = require("express")
const cors = require("cors")
const bcrypt = require("bcryptjs")
const { z } = require("zod")
const { createServer } = require("http")
const { Server } = require("socket.io")
const { disparoLiberado } = require("./lib/disparoAcesso")
const { checklistLiberado } = require("./lib/checklistAcesso")
const { prisma } = require("./lib/prisma")
const { isPlausibleWhatsAppGroup, cleanupGhostGroups } = require("./lib/groupDiscovery")
const {
  getGroupLimitsPayload,
  resolveActivationBatch,
  resolveMonitoredGroupJidsForSend,
} = require("./lib/groupLimits")
const { enqueueUserSend } = require("./lib/sendQueue")
const { scheduleParticipantSync } = require("./lib/participantSyncQueue")
const { ensureDefaultPlans } = require("./lib/ensureBillingDefaults")
const { signToken, authMiddleware, isSuspended, isUserSuspended } = require("./lib/auth")
const { staffSessionFields } = require("./lib/adminPermissions")
const {
  ensureUserOrganization,
  readUserFilter,
  backfillAllUserOrganizations,
  resolveDataScope,
} = require("./lib/orgScope")
const {
  connectionPhoneData,
  clearConnectionPhoneData,
  backfillWhatsAppPhoneDigits,
} = require("./lib/whatsappPhoneClaim")
const { createOrgRouter, handleAcceptInvite } = require("./routes/org")
const {
  createInstance,
  setInstanceWebhook,
  getConnectionState,
  getConnectionStateForProbe,
  isEvolutionUnreachableError,
  recoverQrIfStuck,
  recoverPairingCode,
  normalizeWhatsappNumber,
  fetchAllGroups,
  fetchGroupParticipants,
  findContacts,
  fetchProfile,
  fetchProfilePictureUrl,
  fetchGroupMessages,
  findChats,
  findChatsPaginated,
  fetchChatMessages,
  findMessageById,
  sendText,
  sendMedia,
  sendWhatsAppAudio,
  sendPresence,
  getBase64FromMediaMessage,
  extractMediaBase64Payload,
  logoutInstance,
  restartInstance,
  reassertInstanceWebhook,
  resolveQrForStorage,
  pickConnected,
  pickStatus,
  pickPhone,
  fetchInstanceInfo,
  isInstanceAlreadyExistsError,
  bindInstanceHost,
  getDefaultHostForNewConnections,
  normalizeHostId,
} = require("./lib/evolution")
const {
  touchLastWebhookAt,
  appendSyncHealthPayload,
  runWhatsappSyncHealthWatchdog,
  backfillRecentCrmAfterRecovery,
  tryKeepAliveAfterClose,
  inBootGrace,
  BOOT_GRACE_MS,
  SYNC_HEALTH,
} = require("./lib/whatsappSyncHealth")
const { warmInstanceHostCache, isSecondaryConfigured } = require("./lib/evolutionHosts")
const { buildAnalytics, buildDashboard, buildOverview } = require("./lib/analytics.js")
const {
  loadUnifiedMessages,
  computeGroupOverview,
  retentionRange,
  buildMetricsMeta,
} = require("./lib/messageMetrics")
const {
  normalizeEvolutionMessages,
  collectWebhookMessageRecords,
  filterMessagesForGroup,
  mapEvolutionMessage,
  jidsMatch,
  isReactionRecord,
  extractReactionTargetMessageId,
} = require("./lib/evolutionMessages")
const {
  enqueueX1ForParticipant,
  processPendingX1Deliveries,
  handleGroupParticipantsX1Webhook,
  notifyX1FromParticipantSync,
  getX1Deliveries,
  formatDeliveryRow,
  resolveParticipantMeta,
  normalizeX1Config,
  migrateStoredX1Templates,
  cancelPendingX1DeliveriesForGroups,
  isGroupX1Eligible,
} = require("./lib/groupX1Automation")
const {
  normalizeStatusRules,
  reactivateParticipantOnActivity,
  applyInactiveStatusForGroup,
  tickGroupStatusRules,
} = require("./lib/groupStatusRules")
const adminRoutes = require("./routes/admin")
const {
  isPublicRegistrationAllowed,
  getCorsOrigin,
  isValidEvolutionWebhook,
  sanitizeClientError,
  logStartupSecurityChecks,
} = require("./lib/security")
const { authRateLimit } = require("./lib/authRateLimit")
const {
  normalizeMentionsInput,
  mergeMentionsFromBody,
  resolveMentionsForGroup,
  buildEvolutionSendOptions,
  isParticipantMentionable,
  resolveMentionPhoneDigits,
} = require("./lib/messageMentions")
const jwt = require("jsonwebtoken")
const { createCrmRouter } = require("./routes/crm")
const { createReportsRouter } = require("./routes/reports")
const { createIntegrationsRouter } = require("./routes/integrations")
const { createPublicMetaRouter } = require("./routes/publicMeta")
const { createPushRouter } = require("./routes/push")
const path = require("path")
const {
  isIndividualJid,
  ingestCrmMessage,
  emitCrmEvent,
  applyCrmMessageAck,
  normalizeMessageMediaKind,
  formatMessageRow: formatCrmMessageRow,
  formatConversationRow: formatCrmConversationRow,
} = require("./lib/crmCore")
const {
  readStoredMessageMedia,
  ensureGroupMessageRaw,
  buildOutboundMessageRaw,
} = require("./lib/crmMedia")
const {
  ensureWhatsAppConnected,
  clearProbeFailStreak,
  bumpProbeFailStreak,
  PROBE_FAIL_STREAK,
} = require("./lib/whatsappConnection")
const { scheduleProfileFetch, contactNeedsProfile, contactNeedsIdentification } = require("./lib/crmProfile")
const {
  onCrmMessage,
  processNoReplyFlows,
  dispatchCrmMessageFlows,
  onHumanOutboundMessage,
} = require("./lib/crmFlows")
const { processPendingCrmDeliveries } = require("./lib/crmDelivery")
const { processPendingScheduledMessages } = require("./lib/mcpScheduledSend")
const { setMcpCrmDeps } = require("./mcp/deps")
const { runCrmStorageMaintenance } = require("./lib/crmMaintenance")
const { processDueContactReminders } = require("./lib/crmContactReminders")
const { trackConversationStartedEvent } = require("./lib/metaConversions")
const { mergeCrmContactsIntoMembers, resolveTagAppliedAt } = require("./lib/membersDirectory")
const { onLeadInboundForAlert, processDueLeadAlerts } = require("./lib/leadAlert")
const { isInternalNotifyContact } = require("./lib/internalNotify")

const GROUP_SYNC_MIN_INTERVAL_MS = Number(process.env.GROUP_SYNC_MIN_INTERVAL_MS || 5 * 60 * 1000)
const GROUP_SYNC_RATE_LIMIT_BACKOFF_MS = Number(process.env.GROUP_SYNC_RATE_LIMIT_BACKOFF_MS || 10 * 60 * 1000)
const PARTICIPANTS_SYNC_MIN_INTERVAL_MS = Number(process.env.PARTICIPANTS_SYNC_MIN_INTERVAL_MS || 15 * 60 * 1000)
const GROUP_SYNC_ITEM_DELAY_MS = Number(process.env.GROUP_SYNC_ITEM_DELAY_MS || 350)
const activeGroupSyncs = new Set()

const {
  MESSAGE_RETENTION_DAYS,
  getRetentionCutoffMs,
  getRetentionCutoffDate,
  getGroupMessageFloorMs,
  isActivationRetention,
  pruneUserMessagesBeyondRetention,
} = require("./lib/messageRetention")

// Importação de mensagens: 1 grupo por vez, só os últimos N dias, com pausas para não estourar o WhatsApp.
const MESSAGE_BACKFILL_DAYS = MESSAGE_RETENTION_DAYS
const MESSAGE_SYNC_PAGE_SIZE = Number(process.env.MESSAGE_SYNC_PAGE_SIZE || 50)
const MESSAGE_SYNC_MAX_PAGES = Number(process.env.MESSAGE_SYNC_MAX_PAGES || 10)
const MESSAGE_SYNC_GRADUAL_PAGES = Number(process.env.MESSAGE_SYNC_GRADUAL_PAGES || 1)
const MESSAGE_SYNC_PAGE_DELAY_MS = Number(process.env.MESSAGE_SYNC_PAGE_DELAY_MS || 1500)
const MESSAGE_SYNC_GROUP_DELAY_MS = Number(process.env.MESSAGE_SYNC_GROUP_DELAY_MS || 4000)
const MESSAGE_SYNC_TICK_MS = Number(process.env.MESSAGE_SYNC_TICK_MS || 60000)
const STATUS_REFRESH_MIN_INTERVAL_MS = Number(process.env.STATUS_REFRESH_MIN_INTERVAL_MS || 15000)
/** Força probe mesmo com cache se lastSync está velho (Evo morta sem webhook). */
const STATUS_STALE_FORCE_PROBE_MS = Number(process.env.STATUS_STALE_FORCE_PROBE_MS || 60000)
const WHATSAPP_RECONCILE_INTERVAL_MS = Number(process.env.WHATSAPP_RECONCILE_INTERVAL_MS || 5 * 60 * 1000)
const WHATSAPP_SYNC_HEALTH_INTERVAL_MS = Number(process.env.WHATSAPP_SYNC_HEALTH_INTERVAL_MS || 2 * 60 * 1000)
const qrRecoverCooldown = new Map()
const QR_RECOVER_COOLDOWN_MS = 2 * 60 * 1000
const activeMessageImports = new Set()

const app = express()
app.set("trust proxy", 1)
const httpServer = createServer(app)
const corsOrigin = getCorsOrigin()
const io = new Server(httpServer, {
  cors: {
    origin: corsOrigin,
    credentials: true,
  },
})

// Autentica o socket via JWT, mas salas vêm do dataScope no DB
// (nunca confiar em orgRole/orgId stale do token).
// SELLER: só sala do próprio user (inbox do seu WhatsApp).
// OWNER: user + org (vê atualizações da equipe em tempo real).
io.on("connection", (socket) => {
  const token = socket.handshake?.auth?.token || null
  if (!token) return
  void (async () => {
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET)
      if (!payload?.sub) return
      const scope = await resolveDataScope(payload.sub)
      if (!payload.imp && isSuspended(scope)) return
      socket.join(`user:${payload.sub}`)
      if (scope?.isOwner && scope.orgId) {
        socket.join(`org:${scope.orgId}`)
      }
    } catch {
      /* socket sem sala privada */
    }
  })()
})

function emitWhatsAppToUser(userId, event, payload) {
  if (!userId) return
  io.to(`user:${userId}`).emit(event, payload)
}

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("X-Frame-Options", "DENY")
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin")
  next()
})

const { enqueueWebhookJob, webhookQueueStats } = require("./lib/webhookQueue")
const {
  initWebhookInbox,
  enqueueWebhookInbox,
  extractMessageKey,
  setWebhookInboxDraining,
  waitForWebhookInboxIdle,
  webhookInboxStats,
} = require("./lib/webhookInbox")
const { createSemaphore } = require("./lib/semaphore")
const mediaDownloadSemaphore = createSemaphore(Number(process.env.MEDIA_DOWNLOAD_CONCURRENCY || 2))
/** Backfill/unify/LID pós-reconnect: max 1 — não compete 1:1 com UPSERT crm. */
const heavyCrmJobSemaphore = createSemaphore(Number(process.env.CRM_HEAVY_JOB_CONCURRENCY || 1))

/** JSON pequeno por padrão (webhook/API). Rotas de upload de mídia usam limite maior. */
const JSON_LIMIT_DEFAULT = process.env.JSON_BODY_LIMIT || "5mb"
const JSON_LIMIT_LARGE = process.env.JSON_BODY_LIMIT_LARGE || "80mb"
const jsonParserDefault = express.json({ limit: JSON_LIMIT_DEFAULT })
const jsonParserLarge = express.json({ limit: JSON_LIMIT_LARGE })

function needsLargeJsonBody(req) {
  if (!["POST", "PUT", "PATCH"].includes(req.method)) return false
  const p = String(req.path || "")
  // Webhooks Evolution (MESSAGES_SET / mídia) frequentemente passam de 5mb; rejeitar
  // com PayloadTooLarge gera 500 → retry storm na Evo e satura o pool Prisma dela.
  if (p.includes("/evolution/webhook") || p.includes("/webhook")) return true
  return (
    /\/(send|quick-replies|flows|packs|templates|automations|agents|disparos)/.test(p) ||
    p.includes("/x1") ||
    p.endsWith("/sdr/campanhas/video") ||
    p.includes("/message-templates")
  )
}

app.use((req, res, next) => {
  const parser = needsLargeJsonBody(req) ? jsonParserLarge : jsonParserDefault
  return parser(req, res, next)
})

app.get("/vesto-attribution.js", (_req, res) => {
  res.type("application/javascript")
  res.sendFile(path.join(__dirname, "../public/vesto-attribution.js"))
})

// LP pública: CORS dinâmico por domínio (antes do cors do dashboard — evita sobrescrever ACAO)
app.use("/api/public", createPublicMetaRouter())

app.use((req, res, next) => {
  if (req.path.startsWith("/api/public")) return next()
  return cors({ origin: corsOrigin, credentials: true })(req, res, next)
})

app.use("/api/admin", adminRoutes)
app.use("/api/org", createOrgRouter())

// OAuth Google Calendar callback (público — Google redireciona sem JWT; state assinado)
app.get("/api/crm/sdr/google/callback", async (req, res) => {
  const frontend = String(process.env.FRONTEND_URL || "https://vestogroup.up.railway.app").replace(/\/+$/, "")
  const fail = (msg) => res.redirect(`${frontend}/dashboard/settings?googleCalendar=error&msg=${encodeURIComponent(msg)}`)
  try {
    const code = String(req.query.code || "")
    const state = String(req.query.state || "")
    const errQ = String(req.query.error || "")
    if (errQ) return fail(errQ)
    if (!code || !state) return fail("missing_code_or_state")
    const { verifyState, exchangeCode, fetchTokenEmail, saveRefreshToken } = require("./lib/crmAiGoogleOAuth")
    const st = verifyState(state)
    if (!st?.orgId) return fail("invalid_state")
    const tokens = await exchangeCode(code)
    if (!tokens.refresh_token) {
      return fail("no_refresh_token_reconsent")
    }
    const email = await fetchTokenEmail(tokens.access_token)
    await saveRefreshToken(prisma, {
      organizationId: st.orgId,
      userId: st.userId,
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token,
      email,
    })
    const { setCalendarPrisma } = require("./lib/crmAiGoogleCalendar")
    setCalendarPrisma(prisma)
    return res.redirect(`${frontend}/dashboard/settings?googleCalendar=connected`)
  } catch (err) {
    console.error("[sdr-google-oauth]", err?.message || err)
    return fail(err?.message || "oauth_failed")
  }
})

app.use("/api/crm", createCrmRouter({ io }))
app.use("/api/agents", require("./routes/crmAgentsV2").createAgentsV2Router({ io }))
app.use("/api/roteiros", require("./routes/roteiros").createRoteirosRouter())
  app.use("/api/reports", createReportsRouter())
  app.use("/api/integrations", createIntegrationsRouter())
  app.use("/api/push", createPushRouter())
  app.use("/api/metas", require("./routes/metas").createMetasRouter({ io }))
  app.use("/api/checklist", require("./routes/checklist").createChecklistRouter({ io }))

const { createMcpRouter, mountMcpOAuth } = require("./routes/mcp")
mountMcpOAuth(app)
app.use("/mcp", createMcpRouter())

const { tryCreateMcpScannerRouter, mountMcpScannerOAuth } = require("./routes/mcpScanner")
mountMcpScannerOAuth(app)
app.use("/mcp-scanner", tryCreateMcpScannerRouter())

app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`
    res.json({
      ok: true,
      service: "vesto-backend",
      db: "ok",
      webhookQueue: webhookQueueStats(),
      webhookInbox: webhookInboxStats(),
      ts: new Date().toISOString(),
    })
  } catch (err) {
    res.status(503).json({
      ok: false,
      service: "vesto-backend",
      db: "error",
      message: err?.message || "Database unavailable",
      ts: new Date().toISOString(),
    })
  }
})

app.post("/api/auth/register", authRateLimit, async (req, res) => {
  if (!isPublicRegistrationAllowed()) {
    return res.status(403).json({
      error: "REGISTRATION_DISABLED",
      message: "Cadastro público desativado. Peça acesso ao administrador.",
    })
  }
  const schema = z.object({
    name: z.string().min(2),
    email: z.string().email(),
    password: z.string().min(6),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

  const { name, email, password } = parsed.data
  const exists = await prisma.user.findUnique({ where: { email } })
  if (exists) return res.status(409).json({ error: "EMAIL_IN_USE", message: "E-mail já cadastrado." })

  await ensureDefaultPlans()
  const freePlan = await prisma.plan.findUnique({ where: { slug: "free" } })
  if (!freePlan) {
    return res.status(503).json({
      error: "NO_DEFAULT_PLAN",
      message: "Não foi possível criar o plano padrão. Verifique a base de dados.",
    })
  }

  const passwordHash = await bcrypt.hash(password, 10)
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { name, email, passwordHash },
    })
    await tx.subscription.create({
      data: { userId: u.id, planId: freePlan.id, status: "ACTIVE" },
    })
    return u
  })

  await ensureUserOrganization(user.id)

  const token = await signToken(user)
  const orgMember = await prisma.organizationMember.findUnique({
    where: { userId: user.id },
    include: { organization: { select: { id: true, name: true } } },
  })
  return res.status(201).json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone || "",
      avatar: user.avatarUrl || null,
      role: user.role,
      ...staffSessionFields(user),
      showReadReceipts: user.showReadReceipts !== false,
      orgId: orgMember?.organizationId || null,
      orgRole: orgMember?.role || null,
      orgName: orgMember?.organization?.name || null,
      disparos: disparoLiberado(orgMember?.organizationId),
      checklist: checklistLiberado(orgMember?.organizationId),
    },
    token,
  })
})

app.post("/api/auth/login", authRateLimit, async (req, res) => {
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Credenciais inválidas." })

  const { email, password } = parsed.data
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user) return res.status(401).json({ error: "INVALID_CREDENTIALS", message: "E-mail ou senha inválidos." })

  const ok = await bcrypt.compare(password, user.passwordHash)
  if (!ok) return res.status(401).json({ error: "INVALID_CREDENTIALS", message: "E-mail ou senha inválidos." })
  if (await isUserSuspended(user.id)) {
    return res.status(403).json({ error: "ACCOUNT_SUSPENDED", message: "Seu acesso está suspenso. Fale com o suporte." })
  }

  await ensureUserOrganization(user.id)
  const loginAt = new Date()
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: loginAt, lastSeenAt: loginAt } })
  const token = await signToken(user)
  const orgMember = await prisma.organizationMember.findUnique({
    where: { userId: user.id },
    include: { organization: { select: { id: true, name: true } } },
  })
  return res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone || "",
      avatar: user.avatarUrl || null,
      role: user.role,
      ...staffSessionFields(user),
      showReadReceipts: user.showReadReceipts !== false,
      orgId: orgMember?.organizationId || null,
      orgRole: orgMember?.role || null,
      orgName: orgMember?.organization?.name || null,
      disparos: disparoLiberado(orgMember?.organizationId),
      checklist: checklistLiberado(orgMember?.organizationId),
    },
    token,
  })
})

app.post("/api/auth/accept-invite", authRateLimit, handleAcceptInvite)

app.get("/api/auth/me", authMiddleware, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.sub },
    include: {
      subscriptions: {
        where: { status: "ACTIVE" },
        take: 1,
        orderBy: { startedAt: "desc" },
        include: { plan: { select: { id: true, name: true, slug: true, maxGroups: true } } },
      },
    },
  })
  if (!user) return res.status(404).json({ error: "NOT_FOUND", message: "Usuário não encontrado." })

  await ensureUserOrganization(user.id)
  const orgMember = await prisma.organizationMember.findUnique({
    where: { userId: user.id },
    include: { organization: { select: { id: true, name: true } } },
  })

  const sub = user.subscriptions[0]
  return res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone || "",
      avatar: user.avatarUrl || null,
      role: user.role,
      ...staffSessionFields(user),
      showReadReceipts: user.showReadReceipts !== false,
      orgId: orgMember?.organizationId || null,
      orgRole: orgMember?.role || null,
      orgName: orgMember?.organization?.name || null,
      disparos: disparoLiberado(orgMember?.organizationId),
      checklist: checklistLiberado(orgMember?.organizationId),
      plan: sub ? { id: sub.plan.id, name: sub.plan.name, slug: sub.plan.slug, maxGroups: sub.plan.maxGroups } : null,
    },
  })
})

app.put("/api/auth/profile", authMiddleware, async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).optional(),
    email: z.string().trim().email().optional(),
    phone: z.string().trim().max(32).optional().nullable(),
    avatar: z.string().max(1_000_000).optional().nullable(),
    showReadReceipts: z.boolean().optional(),
    currentPassword: z.string().min(1).max(128).optional(),
    newPassword: z.string().min(6).max(128).optional(),
  })
  const parsed = schema.safeParse(req.body || {})
  if (!parsed.success) {
    return res.status(400).json({
      error: "VALIDATION_ERROR",
      message: parsed.error.issues?.[0]?.message || "Dados inválidos.",
    })
  }

  const payload = parsed.data
  if (!Object.values(payload).some((v) => v !== undefined)) {
    return res.status(400).json({ error: "VALIDATION_ERROR", message: "Nenhum campo informado para atualizar." })
  }

  try {
    if (payload.email) {
      const emailInUse = await prisma.user.findFirst({
        where: { email: payload.email, id: { not: req.user.sub } },
        select: { id: true },
      })
      if (emailInUse) {
        return res.status(409).json({ error: "EMAIL_IN_USE", message: "Este e-mail já está em uso." })
      }
    }

    const data = {}
    if (payload.name !== undefined) data.name = payload.name
    if (payload.email !== undefined) data.email = payload.email
    if (payload.phone !== undefined) data.phone = payload.phone || null
    if (payload.avatar !== undefined) data.avatarUrl = payload.avatar || null
    if (payload.showReadReceipts !== undefined) data.showReadReceipts = payload.showReadReceipts
    if (payload.newPassword) {
      if (!payload.currentPassword) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Informe a senha atual para definir uma nova senha.",
        })
      }
      const current = await prisma.user.findUnique({
        where: { id: req.user.sub },
        select: { passwordHash: true },
      })
      const ok = current && (await bcrypt.compare(payload.currentPassword, current.passwordHash))
      if (!ok) {
        return res.status(401).json({ error: "INVALID_PASSWORD", message: "Senha atual incorreta." })
      }
      data.passwordHash = await bcrypt.hash(payload.newPassword, 10)
    }

    const updated = await prisma.user.update({
      where: { id: req.user.sub },
      data,
      select: { id: true, name: true, email: true, phone: true, avatarUrl: true, role: true, showReadReceipts: true },
    })

    return res.json({
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        phone: updated.phone || "",
        avatar: updated.avatarUrl || null,
        role: updated.role,
        showReadReceipts: updated.showReadReceipts !== false,
      },
    })
  } catch (err) {
    console.error("auth profile update:", err)
    return res.status(500).json({ error: "INTERNAL_ERROR", message: "Falha ao atualizar perfil." })
  }
})

function fallbackGroupImage(seed) {
  return `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(seed || "WhatsApp")}`
}

function toIsoFromEvolutionTimestamp(value) {
  if (!value) return null
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  return new Date(n < 10_000_000_000 ? n * 1000 : n).toISOString()
}

function normalizeEvolutionGroups(payload) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.groups)) return payload.groups
  if (Array.isArray(payload?.data)) return payload.data
  if (Array.isArray(payload?.response)) return payload.response
  if (payload?.data && typeof payload.data === "object") return normalizeEvolutionGroups(payload.data)
  if (payload?.id || payload?.jid || payload?.groupJid || payload?.remoteJid || payload?.subject) return [payload]
  return []
}

function serializeJson(value) {
  return value == null ? null : JSON.parse(JSON.stringify(value))
}

/** Resumo curto do que a Evolution devolveu, para diagnosticar 0 grupos sem precisar de logs. */
function previewPayloadShape(payload) {
  if (payload == null) return "vazio/null"
  if (Array.isArray(payload)) {
    const first = payload[0]
    const keys = first && typeof first === "object" ? Object.keys(first).slice(0, 6).join(",") : typeof first
    return `array(${payload.length})${payload.length ? ` item0={${keys}}` : ""}`
  }
  if (typeof payload === "object") return `object{${Object.keys(payload).slice(0, 8).join(",")}}`
  return `${typeof payload}: ${String(payload).slice(0, 60)}`
}

function isRateLimitError(err) {
  const message = `${err?.message || ""} ${JSON.stringify(err?.details || {})}`.toLowerCase()
  return err?.status === 429 || err?.details?.status === 429 || message.includes("429") || message.includes("rate-overlimit") || message.includes("rate limit")
}

function getGroupApiPayload(group) {
  return {
    id: group.groupJid,
    name: group.name,
    memberCount: group.memberCount,
    status: group.status,
    lastMessage: group.lastMessage || "Grupo sincronizado do WhatsApp.",
    lastMessageAt: group.lastMessageAt?.toISOString?.() || group.lastMessageAt || null,
    image: group.image || fallbackGroupImage(group.name),
    messagesPerDay: 0,
    activeMembers: group.memberCount,
    peakHour: "—",
    description: group.description || "",
    announce: Boolean(group.announce),
    restrict: Boolean(group.restrict),
    owner: group.owner || null,
    monitoringEnabled: Boolean(group.monitoringEnabled),
    activatedAt: group.activatedAt?.toISOString?.() || group.activatedAt || null,
    messageSyncStatus: group.messageSyncStatus || "IDLE",
    messageSyncProgress: group.messageSyncProgress || 0,
    messagesSyncedCount: group.messagesSyncedCount || 0,
    messagesLastSyncAt: group.messagesLastSyncAt?.toISOString?.() || group.messagesLastSyncAt || null,
  }
}

function getParticipantApiPayload(participant, groupName, extras = {}) {
  const lastSyncedIso = participant.lastSyncedAt?.toISOString?.() || participant.lastSyncedAt || null
  const joinedIso =
    extras.joinedAt ||
    participant.createdAt?.toISOString?.() ||
    participant.createdAt ||
    null
  const leftIso = extras.leftAt || participant.leftAt?.toISOString?.() || participant.leftAt || null
  return {
    id: participant.participantJid,
    name: participant.name || "Sem nome",
    phone: participant.phone || "—",
    role: participant.role,
    status: participant.status,
    tags: participant.role === "admin" || participant.role === "superadmin" ? ["admin"] : [],
    groups: groupName ? [groupName] : [],
    lastActivity:
      Object.prototype.hasOwnProperty.call(extras, "lastActivity") ? extras.lastActivity : lastSyncedIso,
    lastSyncedAt: lastSyncedIso,
    joinedAt: joinedIso,
    leftAt: leftIso,
    messageCount: extras.messageCount ?? null,
    avatar: fallbackGroupImage(participant.name || participant.phone || participant.participantJid),
  }
}

/** Última mensagem / contagem por senderJid no grupo (inbound). */
async function loadParticipantMessageStats(groupId) {
  const rows = await prisma.whatsAppMessage.groupBy({
    by: ["senderJid"],
    where: { groupId, fromMe: false, senderJid: { not: null } },
    _max: { timestamp: true },
    _count: { _all: true },
  })
  const byJid = new Map()
  const byPhone = new Map()
  for (const row of rows) {
    const jid = row.senderJid
    if (!jid) continue
    const lastActivity = row._max.timestamp?.toISOString?.() || null
    const messageCount = row._count._all || 0
    const entry = { lastActivity, messageCount }
    byJid.set(jid, entry)
    const pd = phoneDigitsFromJid(jid)
    if (pd) {
      const prev = byPhone.get(pd)
      if (!prev || (lastActivity && (!prev.lastActivity || lastActivity > prev.lastActivity))) {
        byPhone.set(pd, entry)
      }
    }
  }
  return { byJid, byPhone }
}

function resolveParticipantMessageStats(participantJid, stats) {
  if (!stats) return null
  const direct = stats.byJid.get(participantJid)
  if (direct) return direct
  const pd = phoneDigitsFromJid(participantJid)
  if (pd && stats.byPhone.has(pd)) return stats.byPhone.get(pd)
  return null
}

function senderJidMatchesParticipant(senderJid, participantJid) {
  if (!senderJid || !participantJid) return false
  if (senderJid === participantJid) return true
  const a = phoneDigitsFromJid(senderJid)
  const b = phoneDigitsFromJid(participantJid)
  return Boolean(a && b && a === b)
}

function participantTags(participant) {
  const tags = []
  if (participant.role === "admin" || participant.role === "superadmin") tags.push("admin")
  return tags
}

function mergeGlobalMember(map, participant, groupApi) {
  const key = participant.participantJid || participant.phone || participant.id
  if (!key) return
  const lastAt = participant.lastSyncedAt?.toISOString?.() || new Date().toISOString()
  const isLid = jidDomain(participant.participantJid) === "lid"
  const phoneDigits = resolveMentionPhoneDigits(participant)
  const mentionable = isParticipantMentionable(participant)
  const existing = map.get(key)
  if (!existing) {
    map.set(key, {
      id: key,
      name: participant.name || participant.phone || "Participante",
      phone: participant.phone || "—",
      phoneDigits: phoneDigits || undefined,
      mentionable,
      isLid,
      role: participant.role,
      status: participant.status || "ativo",
      tags: participantTags(participant),
      groups: [groupApi.name],
      groupIds: [groupApi.id],
      lastActivity: lastAt,
      avatar: fallbackGroupImage(participant.name || participant.phone || key),
    })
    return
  }
  if (!existing.groupIds.includes(groupApi.id)) {
    existing.groupIds.push(groupApi.id)
    existing.groups.push(groupApi.name)
  }
  const betterName = participant.name || existing.name
  if (betterName && betterName !== existing.name && !String(betterName).includes("número oculto")) {
    existing.name = betterName
  }
  if (participant.phone && participant.phone !== "—" && existing.phone === "—") {
    existing.phone = participant.phone
  }
  if (phoneDigits && !existing.phoneDigits) existing.phoneDigits = phoneDigits
  existing.isLid = isLid || existing.isLid
  existing.mentionable = isParticipantMentionable({
    ...participant,
    phone: existing.phone !== "—" ? existing.phone : participant.phone,
  })
  if (new Date(lastAt).getTime() > new Date(existing.lastActivity).getTime()) {
    existing.lastActivity = lastAt
  }
  if (participant.role === "admin" || participant.role === "superadmin") {
    if (!existing.tags.includes("admin")) existing.tags.push("admin")
  }
}

async function loadSenderNamesFromGroupMessages(groupId) {
  const rows = await prisma.whatsAppMessage.findMany({
    where: {
      groupId,
      fromMe: false,
      senderName: { not: null },
      NOT: { senderName: "" },
    },
    select: { senderJid: true, senderName: true },
    orderBy: { timestamp: "desc" },
    take: 8000,
  })
  const byJid = new Map()
  for (const row of rows) {
    const n = String(row.senderName || "").trim()
    if (!n || n === "Você") continue
    if (row.senderJid && !byJid.has(row.senderJid)) byJid.set(row.senderJid, n)
    const pd = phoneDigitsFromJid(row.senderJid)
    if (pd && !byJid.has(`digits:${pd}`)) byJid.set(`digits:${pd}`, n)
  }
  return byJid
}

function applyMessageDisplayName(participant, messageNames) {
  if (!messageNames?.size || hasRealDisplayName(participant)) return participant
  const fromMsg =
    messageNames.get(participant.participantJid) ||
    (participant.phoneDigits ? messageNames.get(`digits:${participant.phoneDigits}`) : null)
  if (!fromMsg || digitsOnly(fromMsg) === participant.phoneDigits) return participant
  return { ...participant, name: fromMsg }
}

async function enrichParticipantsWithNames(conn, groupRow, mapped) {
  let contactIndex = null
  try {
    const contactsPayload = await findContacts(conn.instanceName, {})
    contactIndex = buildContactIndex(normalizeContactList(contactsPayload))
  } catch (err) {
    console.warn("[members] findContacts:", err?.message || err)
  }

  const messageNames = await loadSenderNamesFromGroupMessages(groupRow.id)

  const enriched = []
  let profileLookups = 0
  const PROFILE_LOOKUP_MAX = 40

  for (let p of mapped) {
    const hit = lookupContact(contactIndex, p)
    if (hit) p = enrichParticipantFromContact(p, hit)

    p = applyMessageDisplayName(p, messageNames)

    if (!hasRealDisplayName(p) && p.phoneDigits && profileLookups < PROFILE_LOOKUP_MAX) {
      try {
        const profile = await fetchProfile(conn.instanceName, p.phoneDigits)
        const profileName = displayNameFromParticipant(profile?.profile || profile, p.phoneDigits)
        if (profileName) p = { ...p, name: profileName }
        profileLookups += 1
        await wait(250)
      } catch {
        /* ignore profile errors */
      }
    }

    p = { ...p, name: finalizeParticipantName(p) }
    enriched.push(p)
  }

  return enriched
}

async function syncParticipantsForGroupRow(conn, groupRow) {
  const participantsPayload = await fetchGroupParticipants(conn.instanceName, groupRow.groupJid)
  const mapped = normalizeEvolutionParticipants(participantsPayload, groupRow.raw).map(mapEvolutionParticipant)
  const enriched = await enrichParticipantsWithNames(conn, groupRow, mapped)

  const currentJids = new Set(enriched.map((p) => p.participantJid))
  const now = new Date()

  const existingRows = await prisma.whatsAppGroupParticipant.findMany({
    where: { groupId: groupRow.id },
    select: { participantJid: true, status: true, name: true, phone: true, raw: true },
  })
  const existingByJid = new Map(existingRows.map((r) => [r.participantJid, r]))

  const joinedForX1 = []
  const leftForX1 = []

  for (const participant of enriched) {
    const prev = existingByJid.get(participant.participantJid)
    const isNewJoin = !prev || prev.status === "saiu"
    const prevStatus = prev?.status
    const status = prevStatus === "inativo" ? "inativo" : "ativo"
    const data = {
      name: finalizeParticipantName(participant),
      phone: participant.phone,
      role: participant.role,
      status,
      leftAt: null,
      raw: serializeJson(participant.raw),
      lastSyncedAt: now,
    }
    await prisma.whatsAppGroupParticipant.upsert({
      where: { groupId_participantJid: { groupId: groupRow.id, participantJid: participant.participantJid } },
      create: { groupId: groupRow.id, participantJid: participant.participantJid, ...data },
      update: data,
    })
    if (isNewJoin && status === "ativo") {
      joinedForX1.push({
        participantJid: participant.participantJid,
        name: data.name,
        phoneDigits: participant.phoneDigits,
        isLid: participant.isLid,
      })
    }
  }

  if (currentJids.size > 0) {
    const stale = await prisma.whatsAppGroupParticipant.findMany({
      where: { groupId: groupRow.id, participantJid: { notIn: [...currentJids] }, status: { not: "saiu" } },
      select: { id: true, participantJid: true, name: true, phone: true, raw: true },
    })
    if (stale.length) {
      await prisma.whatsAppGroupParticipant.updateMany({
        where: { id: { in: stale.map((s) => s.id) } },
        data: { status: "saiu", leftAt: now, lastSyncedAt: now },
      })
      for (const s of stale) {
        const meta = resolveParticipantMeta(s.participantJid, s.raw, s)
        leftForX1.push({
          participantJid: s.participantJid,
          name: s.name || meta.participantName,
          phoneDigits: meta.phoneDigits,
          isLid: meta.isLid || participantIsLidSafe(s.participantJid),
        })
      }
    }
  }

  await prisma.whatsAppGroup.update({
    where: { id: groupRow.id },
    data: {
      memberCount: enriched.length || groupRow.memberCount,
      participantsSyncedAt: new Date(),
      lastSyncedAt: new Date(),
    },
  })

  const freshGroupRow = await prisma.whatsAppGroup.findUnique({ where: { id: groupRow.id } })
  if (freshGroupRow && isGroupX1Eligible(freshGroupRow) && (joinedForX1.length || leftForX1.length)) {
    void notifyX1FromParticipantSync(getX1Deps(), {
      conn,
      groupRow: freshGroupRow,
      joined: joinedForX1,
      left: leftForX1,
    }).catch((err) => console.error("[x1] sync notify:", err?.message || err))
  }

  return enriched.length
}

function participantIsLidSafe(jid) {
  const domain = String(jid || "").split("@")[1]?.toLowerCase()
  return domain === "lid"
}

function mapEvolutionGroup(group, instanceName) {
  const id = group?.id || group?.jid || group?.groupJid || group?.remoteJid
  const name = group?.subject || group?.name || id || "Grupo sem nome"
  const memberCount = Number(group?.size || group?.participants?.length || 0)
  const lastMessageAt = toIsoFromEvolutionTimestamp(group?.subjectTime || group?.creation)

  return {
    groupJid: id,
    instanceName,
    name,
    memberCount,
    lastMessage: group?.desc || "Grupo sincronizado do WhatsApp.",
    lastMessageAt: lastMessageAt ? new Date(lastMessageAt) : null,
    image: group?.pictureUrl || fallbackGroupImage(name),
    description: group?.desc || "",
    announce: Boolean(group?.announce),
    restrict: Boolean(group?.restrict),
    owner: group?.owner || null,
    raw: serializeJson(group),
  }
}

function normalizeEvolutionParticipants(payload, group) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.participants)) return payload.participants
  if (Array.isArray(payload?.data?.participants)) return payload.data.participants
  if (Array.isArray(group?.participants)) return group.participants
  return []
}

const {
  mapEvolutionParticipant,
  enrichParticipantFromContact,
  normalizeContactList,
  buildContactIndex,
  hasRealDisplayName,
  finalizeParticipantName,
  lookupContact,
  displayNameFromParticipant,
  phoneDigitsFromJid,
  phoneDigitsFromValue,
  formatPhoneBr,
  digitsOnly,
  jidDomain,
} = require("./lib/participantIdentity.js")

async function getUserWhatsAppConnection(userId) {
  const existing = await prisma.whatsAppConnection.findUnique({ where: { userId } })
  if (!existing?.instanceName) {
    const err = new Error("Conecte o WhatsApp antes de sincronizar grupos.")
    err.code = "WHATSAPP_NOT_CONNECTED"
    throw err
  }
  return existing
}

function getSyncPayload(conn, groupsCount = 0) {
  const retryAt = conn?.groupSyncRetryAfter?.toISOString?.() || null
  return {
    status: conn?.groupSyncStatus || "IDLE",
    progress: conn?.groupSyncProgress || 0,
    message: conn?.groupSyncMessage || null,
    error: conn?.groupSyncError || null,
    retryAfter: retryAt,
    groupsLastSync: conn?.groupsLastSync?.toISOString?.() || null,
    groupsCount,
  }
}

function getImportPayload(conn) {
  return {
    status: conn?.msgImportStatus || "IDLE",
    total: conn?.msgImportTotal || 0,
    done: conn?.msgImportDone || 0,
    message: conn?.msgImportMessage || null,
    error: conn?.msgImportError || null,
    retryAfter: conn?.msgImportRetryAfter?.toISOString?.() || null,
    backfillDays: MESSAGE_BACKFILL_DAYS,
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function readCachedGroups(userId) {
  const rows = await prisma.whatsAppGroup.findMany({
    where: { userId },
    orderBy: [{ status: "asc" }, { name: "asc" }],
  })
  return rows.filter((row) => row.monitoringEnabled || isPlausibleWhatsAppGroup(row)).map(getGroupApiPayload)
}

async function readCachedGroupsScoped(dataScope) {
  const rows = await prisma.whatsAppGroup.findMany({
    where: readUserFilter(dataScope),
    orderBy: [{ status: "asc" }, { name: "asc" }],
    include: dataScope.isOwner
      ? { user: { select: { id: true, name: true, email: true } } }
      : undefined,
  })
  const preferredUserId = dataScope?.actorId || null
  const byJid = new Map()
  for (const row of rows) {
    if (!(row.monitoringEnabled || isPlausibleWhatsAppGroup(row))) continue
    const jid = String(row.groupJid || "").trim()
    if (!jid) continue
    const payload = {
      ...getGroupApiPayload(row),
      ownerUserId: row.userId,
      ownerName: row.user?.name || null,
    }
    const current = byJid.get(jid)
    if (!current) {
      byJid.set(jid, payload)
      continue
    }
    if (preferredUserId && row.userId === preferredUserId && current.ownerUserId !== preferredUserId) {
      byJid.set(jid, payload)
      continue
    }
    if (preferredUserId && current.ownerUserId === preferredUserId && row.userId !== preferredUserId) {
      continue
    }
    const nextMs = row.lastMessageAt ? new Date(row.lastMessageAt).getTime() : 0
    const curMs = current.lastMessageAt ? new Date(current.lastMessageAt).getTime() : 0
    if (nextMs > curMs) byJid.set(jid, payload)
  }
  return [...byJid.values()]
}

async function updateConnectionSync(userId, data) {
  return prisma.whatsAppConnection.update({
    where: { userId },
    data,
  })
}

function getGroupCreateData(userId, group, status = "pendente") {
  return {
    userId,
    ...group,
    status,
  }
}

function getGroupUpdateData(group, extra = {}) {
  const { status: _status, ...data } = group
  return { ...data, ...extra }
}

/** Descoberta/webhook: grava metadados plausíveis; status só muda via /groups/status ou activateGroupsForMonitoring. */
async function upsertDiscoveredGroup(userId, group) {
  const existing = await prisma.whatsAppGroup.findUnique({
    where: { userId_groupJid: { userId, groupJid: group.groupJid } },
  })

  if (existing?.status === "inativo" && !existing.monitoringEnabled) {
    return existing
  }

  const plausible = isPlausibleWhatsAppGroup(group) || Boolean(existing?.monitoringEnabled)
  if (!plausible) return existing || null

  const now = new Date()
  return prisma.whatsAppGroup.upsert({
    where: { userId_groupJid: { userId, groupJid: group.groupJid } },
    create: {
      ...getGroupCreateData(userId, group, "pendente"),
      lastSyncedAt: now,
    },
    update: {
      ...getGroupUpdateData(group),
      lastSyncedAt: now,
    },
  })
}

async function discoverGroupsFromEvolution(conn, { force = false } = {}) {
  const now = new Date()
  const cachedCount = await prisma.whatsAppGroup.count({ where: { userId: conn.userId } })

  if (conn.groupSyncStatus === "RATE_LIMITED" && conn.groupSyncRetryAfter && conn.groupSyncRetryAfter > now) {
    return {
      skipped: true,
      reason: "backoff",
      conn,
      message: "A Evolution/WhatsApp limitou consultas. Vamos tentar novamente depois do cooldown.",
    }
  }

  if (!force && conn.groupsLastSync && now.getTime() - conn.groupsLastSync.getTime() < GROUP_SYNC_MIN_INTERVAL_MS) {
    const updatedConn = await updateConnectionSync(conn.userId, {
      groupSyncStatus: cachedCount ? "GROUPS_FOUND" : "IDLE",
      groupSyncProgress: cachedCount ? 100 : 0,
      groupSyncMessage: cachedCount
        ? `${cachedCount} grupos já foram encontrados recentemente. Clique em Sincronizar ${cachedCount} grupos.`
        : "Nenhum grupo encontrado no cache recente.",
      groupSyncError: null,
    })
    return {
      skipped: true,
      reason: "fresh-cache",
      conn: updatedConn,
      message: "Usando cache recente de grupos para evitar rate-limit.",
    }
  }

  let updatedConn = await updateConnectionSync(conn.userId, {
    groupSyncStatus: "DISCOVERING_GROUPS",
    groupSyncProgress: cachedCount ? 40 : 15,
    groupSyncStartedAt: now,
    groupSyncMessage: "Procurando a lista leve de grupos no WhatsApp, sem participantes e sem mensagens antigas.",
    groupSyncError: null,
  })

  try {
    const maxAttempts = Number(process.env.GROUP_DISCOVER_MAX_ATTEMPTS || 4)
    let payload
    for (let attempt = 1; ; attempt += 1) {
      try {
        payload = await fetchAllGroups(conn.instanceName, { getParticipants: false })
        break
      } catch (err) {
        const retryable = err?.code === "EVOLUTION_TIMEOUT" || err?.retryable
        if (!retryable || attempt >= maxAttempts) throw err
        await updateConnectionSync(conn.userId, {
          groupSyncStatus: "DISCOVERING_GROUPS",
          groupSyncMessage: `A Evolution está demorando (tentativa ${attempt}/${maxAttempts}). A primeira busca após conectar é mais lenta; aguardando para tentar de novo…`,
        })
        await wait(8000)
      }
    }
    const shape = previewPayloadShape(payload)
    const allMapped = normalizeEvolutionGroups(payload)
      .map((g) => mapEvolutionGroup(g, conn.instanceName))
      .filter((g) => g.groupJid)
    const realGroups = allMapped.filter((g) => isPlausibleWhatsAppGroup(g))
    const skippedGhosts = allMapped.length - realGroups.length

    updatedConn = await updateConnectionSync(conn.userId, {
      groupSyncStatus: "DISCOVERING_GROUPS",
      groupSyncProgress: realGroups.length ? 65 : 100,
      groupSyncMessage: realGroups.length
        ? `${realGroups.length} grupos encontrados${skippedGhosts ? ` (${skippedGhosts} entradas inválidas ignoradas)` : ""}. Preparando para sincronizar em etapas.`
        : skippedGhosts
          ? `${skippedGhosts} entradas inválidas ignoradas; nenhum grupo real encontrado.`
          : "Nenhum grupo foi retornado pelo WhatsApp.",
      groupSyncError: null,
    })

    for (const [index, group] of realGroups.entries()) {
      await upsertDiscoveredGroup(conn.userId, group)

      const done = index + 1
      const progress = Math.min(98, Math.round(65 + (done / Math.max(1, realGroups.length)) * 33))
      updatedConn = await updateConnectionSync(conn.userId, {
        groupSyncStatus: "DISCOVERING_GROUPS",
        groupSyncProgress: progress,
        groupSyncMessage: `${done} de ${realGroups.length} grupos identificados.`,
      })

      if (GROUP_SYNC_ITEM_DELAY_MS > 0 && done < realGroups.length) {
        await wait(GROUP_SYNC_ITEM_DELAY_MS)
      }
    }

    if (realGroups.length > 0) {
      await prisma.whatsAppGroup.updateMany({
        where: { userId: conn.userId, groupJid: { notIn: realGroups.map((g) => g.groupJid) }, monitoringEnabled: false },
        data: { status: "inativo", lastSyncedAt: now },
      })
    }

    const cleanedGhosts = await cleanupGhostGroups(prisma, conn.userId)

    updatedConn = await updateConnectionSync(conn.userId, {
      groupSyncStatus: realGroups.length ? "GROUPS_FOUND" : "READY",
      groupSyncProgress: 100,
      groupSyncMessage: realGroups.length
        ? `${realGroups.length} grupos encontrados${skippedGhosts ? ` · ${skippedGhosts} fantasma(s) ignorado(s)` : ""}${cleanedGhosts ? ` · ${cleanedGhosts} limpo(s)` : ""}. Selecione e marque como ativo para monitorar.`
        : "A Evolution respondeu, mas reconhecemos 0 grupos. Se você acabou de conectar, aguarde ~1 min (a sessão ainda sincroniza) e tente de novo.",
      groupSyncError: realGroups.length ? null : `Resposta da Evolution: ${shape}`,
      groupSyncRetryAfter: null,
      groupsLastSync: realGroups.length ? now : conn.groupsLastSync,
    })

    return { skipped: false, conn: updatedConn, count: realGroups.length }
  } catch (err) {
    if (isRateLimitError(err)) {
      const retryAfter = new Date(Date.now() + GROUP_SYNC_RATE_LIMIT_BACKOFF_MS)
      updatedConn = await updateConnectionSync(conn.userId, {
        groupSyncStatus: "RATE_LIMITED",
        groupSyncProgress: cachedCount ? 90 : 45,
        groupSyncMessage: "WhatsApp limitou a busca de grupos. O Vesto vai usar cache e tentar depois.",
        groupSyncError: err?.message || "rate-overlimit",
        groupSyncRetryAfter: retryAfter,
      })
      return { skipped: true, reason: "rate-limited", conn: updatedConn, error: err }
    }
    updatedConn = await updateConnectionSync(conn.userId, {
      groupSyncStatus: "ERROR",
      groupSyncProgress: cachedCount ? 90 : 45,
      groupSyncMessage: "Não foi possível procurar grupos agora.",
      groupSyncError: err?.message || "Erro ao procurar grupos",
      groupSyncRetryAfter: null,
    })
    throw err
  }
}

async function runDiscoverInBackground(userId) {
  if (activeGroupSyncs.has(userId)) return
  activeGroupSyncs.add(userId)
  try {
    const conn = await getUserWhatsAppConnection(userId)
    await discoverGroupsFromEvolution(conn)
  } catch (err) {
    console.error("[groups-discover] background:", err?.message || err)
  } finally {
    activeGroupSyncs.delete(userId)
  }
}

async function storeGroupMessages(group, records, { cutoffMs } = {}) {
  let saved = 0
  let inbound = 0
  let lastMessage = null
  let lastMessageAt = null

  const filtered = filterMessagesForGroup(records, group.groupJid)
  let inWindowCount = 0

  for (const record of filtered) {
    const mapped = mapEvolutionMessage(record)
    if (!mapped.messageId) continue
    if (!mapped.timestamp || Number.isNaN(mapped.timestamp.getTime())) continue

    const ts = mapped.timestamp.getTime()
    if (cutoffMs && ts < cutoffMs) continue

    inWindowCount += 1

    await prisma.whatsAppMessage.upsert({
      where: { groupId_messageId: { groupId: group.id, messageId: mapped.messageId } },
      create: { userId: group.userId, groupId: group.id, ...mapped },
      update: {
        body: mapped.body,
        type: mapped.type,
        fromMe: mapped.fromMe,
        senderJid: mapped.senderJid,
        senderName: mapped.senderName,
        raw: mapped.raw,
      },
    })
    saved += 1
    if (!mapped.fromMe) inbound += 1

    if (!lastMessageAt || ts > lastMessageAt.getTime()) {
      lastMessageAt = mapped.timestamp
      lastMessage = mapped.body || group.lastMessage
    }
  }

  const allBelowCutoff = filtered.length > 0 && inWindowCount === 0
  return { saved, inbound, allBelowCutoff, lastMessage, lastMessageAt }
}

async function importGroupMessages(conn, group, cutoffMs, { maxPages = MESSAGE_SYNC_MAX_PAGES, startPage = 1 } = {}) {
  await prisma.whatsAppGroup.update({
    where: { id: group.id },
    data: { messageSyncStatus: "SYNCING", messageSyncProgress: 5 },
  })

  let totalSaved = 0
  let inboundSaved = 0
  let evolutionRecords = 0
  let latestMessage = null
  let latestAt = null
  let lastPage = startPage - 1
  let hasMore = false

  for (let page = startPage; page < startPage + maxPages; page += 1) {
    lastPage = page
    const { records, source } = await fetchGroupMessages(conn.instanceName, group.groupJid, {
      page,
      pageSize: MESSAGE_SYNC_PAGE_SIZE,
      cutoffMs,
    })
    evolutionRecords += records.length
    if (!records.length) break

    const { saved, allBelowCutoff, lastMessage, lastMessageAt, inbound } = await storeGroupMessages(group, records, {
      cutoffMs,
    })
    totalSaved += saved
    inboundSaved += inbound
    if (lastMessageAt && (!latestAt || lastMessageAt.getTime() > latestAt.getTime())) {
      latestAt = lastMessageAt
      latestMessage = lastMessage
    }

    const pageSpan = Math.max(1, maxPages)
    const pageIndex = page - startPage + 1
    await prisma.whatsAppGroup.update({
      where: { id: group.id },
      data: {
        messageSyncStatus: "SYNCING",
        messageSyncProgress: Math.min(95, Math.round((pageIndex / pageSpan) * 95)),
        messagesSyncedCount: { increment: saved },
        messagesLastSyncAt: new Date(),
      },
    })

    if (allBelowCutoff || records.length < MESSAGE_SYNC_PAGE_SIZE) {
      hasMore = false
      break
    }
    hasMore = true
    if (page < startPage + maxPages - 1) await wait(MESSAGE_SYNC_PAGE_DELAY_MS)
  }

  const nextPage = hasMore ? lastPage + 1 : 1
  const extras = group.groupCatalogExtras && typeof group.groupCatalogExtras === "object" ? { ...group.groupCatalogExtras } : {}
  if (hasMore) extras.messageSyncNextPage = nextPage
  else delete extras.messageSyncNextPage

  await prisma.whatsAppGroup.update({
    where: { id: group.id },
    data: {
      messageSyncStatus: hasMore ? "SYNCING" : "READY",
      messageSyncProgress: hasMore ? Math.min(95, Math.round((lastPage / (startPage + maxPages - 1)) * 95)) : 100,
      messagesLastSyncAt: new Date(),
      groupCatalogExtras: Object.keys(extras).length ? extras : null,
      ...(latestMessage ? { lastMessage: latestMessage } : {}),
      ...(latestAt ? { lastMessageAt: latestAt } : {}),
    },
  })

  if (evolutionRecords === 0 && startPage === 1) {
    console.warn(`[msg-import] grupo ${group.groupJid}: Evolution retornou 0 mensagens no banco dela.`)
  } else if (totalSaved > 0 && inboundSaved === 0) {
    console.warn(
      `[msg-import] grupo ${group.groupJid}: ${totalSaved} salvas, 0 de membros (${evolutionRecords} na Evolution).`,
    )
  }

  return { totalSaved, inboundSaved, evolutionRecords, hasMore, nextPage }
}

/** Sincroniza participantes dos grupos ativos (entrada/saída). */
async function syncParticipantsForActiveGroups(userId, groupJids = null) {
  const conn = await getUserWhatsAppConnection(userId)
  if (!conn?.connected) return { synced: 0, failed: 0 }

  const where = { userId, status: "ativo", monitoringEnabled: true }
  if (groupJids?.length) where.groupJid = { in: groupJids }

  const rows = await prisma.whatsAppGroup.findMany({ where, orderBy: { name: "asc" } })
  let synced = 0
  let failed = 0
  for (const [index, row] of rows.entries()) {
    try {
      await syncParticipantsForGroupRow(conn, row)
      synced++
    } catch (err) {
      failed++
      if (isRateLimitError(err)) {
        console.warn("[participants-sync] rate limit em", row.groupJid)
        break
      }
      console.warn("[participants-sync]", row.groupJid, err?.message || err)
    }
    if (index < rows.length - 1 && GROUP_SYNC_ITEM_DELAY_MS > 0) {
      await wait(GROUP_SYNC_ITEM_DELAY_MS)
    }
  }
  return { synced, failed }
}

function buildActivationMessage({ activated, batch }) {
  if (!activated) {
    return batch?.partial
      ? `Limite de ${batch.limit} grupos atingido. Nenhum grupo novo foi ativado.`
      : "Nenhum grupo foi ativado."
  }
  if (batch?.partial && batch.skipped > 0) {
    return `${activated} grupo(s) ativo(s). ${batch.skipped} não ativado(s) — limite de ${batch.limit} grupos monitorados por número.`
  }
  if (batch?.unknown > 0) {
    return `${activated} grupo(s) ativo(s). ${batch.unknown} ID(s) ignorado(s) (não encontrados no cache).`
  }
  return `${activated} grupo(s) ativo(s). Mensagens e métricas a partir da ativação — sincronização gradual em andamento.`
}

/** Ativa monitoramento em tempo real (sem backup de mensagens antigas). */
async function activateGroupsForMonitoring(userId, groupJids) {
  const batch = await resolveActivationBatch(userId, groupJids)
  const unique = batch.jids
  if (!unique.length) return { activated: 0, batch }

  const monitoredBefore = await prisma.whatsAppGroup.findMany({
    where: { userId, groupJid: { in: unique }, monitoringEnabled: true, status: "ativo" },
    select: { groupJid: true },
  })
  const monitoredBeforeSet = new Set(monitoredBefore.map((g) => g.groupJid))

  const now = new Date()
  const newlyActivatedJids = new Set()
  const rows = await prisma.whatsAppGroup.findMany({
    where: { userId, groupJid: { in: unique } },
    select: { id: true, groupJid: true, activatedAt: true },
  })

  for (const row of rows) {
    const isNew = !monitoredBeforeSet.has(row.groupJid)
    if (isNew) newlyActivatedJids.add(row.groupJid)
    await prisma.whatsAppGroup.update({
      where: { id: row.id },
      data: {
        monitoringEnabled: true,
        status: "ativo",
        activatedAt: row.activatedAt || now,
        ...(isNew
          ? { messageSyncStatus: "SYNCING", messageSyncProgress: 0, messagesSyncedCount: 0 }
          : { messageSyncStatus: "READY", messageSyncProgress: 100 }),
      },
    })
  }

  const newlyActivated = unique.filter((jid) => newlyActivatedJids.has(jid))
  if (newlyActivated.length) {
    scheduleParticipantSync(userId, newlyActivated, async (groupJid) => {
      const conn = await getUserWhatsAppConnection(userId)
      if (!conn?.connected) return
      const groupRow = await prisma.whatsAppGroup.findUnique({
        where: { userId_groupJid: { userId, groupJid } },
      })
      if (groupRow) await syncParticipantsForGroupRow(conn, groupRow)
    })
    void runMessageImport(userId, { onlyGroupJids: newlyActivated, gradual: true }).catch((err) => {
      console.warn("[msg-import] activation kickoff:", err?.message || err)
    })
  }

  return { activated: rows.length, batch }
}

async function runMessageImport(userId, { onlyGroupJids, gradual = false } = {}) {
  if (activeMessageImports.has(userId)) return
  activeMessageImports.add(userId)
  try {
    const conn = await getUserWhatsAppConnection(userId)
    if (!conn?.connected) return

    const groupWhere = { userId, monitoringEnabled: true }
    if (onlyGroupJids?.length) groupWhere.groupJid = { in: onlyGroupJids }
    else if (gradual) groupWhere.messageSyncStatus = { in: ["SYNCING", "RATE_LIMITED"] }

    const monitoredGroups = await prisma.whatsAppGroup.findMany({
      where: groupWhere,
      orderBy: { messagesLastSyncAt: "asc" },
      take: gradual ? 3 : undefined,
    })
    const total = monitoredGroups.length

    await pruneUserMessagesBeyondRetention(userId).catch((err) => {
      console.warn("[msg-import] prune:", err?.message || err)
    })

    if (!total) {
      if (!gradual) {
        await updateConnectionSync(userId, {
          msgImportStatus: "IDLE",
          msgImportTotal: 0,
          msgImportDone: 0,
          msgImportMessage: "Nenhum grupo ativo para importar mensagens.",
          msgImportError: null,
        })
      }
      return
    }

    const importLabel = isActivationRetention()
      ? "desde a ativação do grupo"
      : `dos últimos ${MESSAGE_BACKFILL_DAYS} dias`

    if (!gradual) {
      await updateConnectionSync(userId, {
        msgImportStatus: "RUNNING",
        msgImportTotal: total,
        msgImportDone: 0,
        msgImportStartedAt: new Date(),
        msgImportMessage: `Importando mensagens ${importLabel}. 0 de ${total} grupos.`,
        msgImportError: null,
        msgImportRetryAfter: null,
      })
    }

    let importSavedTotal = 0
    let importInboundTotal = 0
    let importEvolutionTotal = 0
    let stillSyncing = 0
    const maxPages = gradual ? MESSAGE_SYNC_GRADUAL_PAGES : MESSAGE_SYNC_MAX_PAGES

    for (const [index, group] of monitoredGroups.entries()) {
      try {
        const cutoffMs = getGroupMessageFloorMs(group)
        const extras = group.groupCatalogExtras && typeof group.groupCatalogExtras === "object" ? group.groupCatalogExtras : {}
        const startPage = Number(extras.messageSyncNextPage) || 1
        const result = await importGroupMessages(conn, group, cutoffMs, { maxPages, startPage })
        importSavedTotal += result.totalSaved
        importInboundTotal += result.inboundSaved
        importEvolutionTotal += result.evolutionRecords
        if (result.hasMore) stillSyncing += 1
      } catch (err) {
        if (isRateLimitError(err)) {
          await prisma.whatsAppGroup.update({
            where: { id: group.id },
            data: { messageSyncStatus: "RATE_LIMITED" },
          })
          await updateConnectionSync(userId, {
            msgImportStatus: "RATE_LIMITED",
            msgImportMessage: "WhatsApp limitou as consultas. Importação pausada; retomaremos depois do cooldown.",
            msgImportError: err?.message || "rate-overlimit",
            msgImportRetryAfter: new Date(Date.now() + GROUP_SYNC_RATE_LIMIT_BACKOFF_MS),
          })
          return
        }
        console.error(`[msg-import] grupo ${group.groupJid}:`, err?.message || err)
        await prisma.whatsAppGroup.update({
          where: { id: group.id },
          data: { messageSyncStatus: "ERROR" },
        })
      }

      if (!gradual) {
        const done = index + 1
        await updateConnectionSync(userId, {
          msgImportStatus: "RUNNING",
          msgImportDone: done,
          msgImportMessage: `Importando mensagens ${importLabel}. ${done} de ${total} grupos.`,
        })
        if (done < total) await wait(MESSAGE_SYNC_GROUP_DELAY_MS)
      } else if (index < monitoredGroups.length - 1) {
        await wait(MESSAGE_SYNC_GROUP_DELAY_MS)
      }
    }

    await pruneUserMessagesBeyondRetention(userId).catch(() => {})

    if (gradual) {
      const pending = await prisma.whatsAppGroup.count({
        where: { userId, monitoringEnabled: true, messageSyncStatus: "SYNCING" },
      })
      if (pending > 0) {
        await updateConnectionSync(userId, {
          msgImportStatus: "RUNNING",
          msgImportMessage: `Sincronizando mensagens ${importLabel} aos poucos… ${pending} grupo(s) em andamento.`,
          msgImportError: null,
        })
      } else if (importSavedTotal > 0) {
        await updateConnectionSync(userId, {
          msgImportStatus: "READY",
          msgImportMessage: `Mensagens ${importLabel} sincronizadas. Novas entram em tempo real.`,
          msgImportError: null,
          msgImportRetryAfter: null,
        })
      }
      return
    }

    let finalMessage
    if (importEvolutionTotal === 0) {
      finalMessage =
        `Importação concluída, mas a Evolution não tinha mensagens salvas (0 no banco dela). ` +
        `Mensagens novas entram pelo webhook com o WhatsApp conectado.`
    } else if (importSavedTotal === 0) {
      finalMessage = isActivationRetention()
        ? `Evolution retornou ${importEvolutionTotal} mensagem(ns), mas nenhuma desde a ativação do grupo.`
        : `Evolution retornou ${importEvolutionTotal} mensagem(ns), mas nenhuma ficou nos últimos ${MESSAGE_BACKFILL_DAYS} dias.`
    } else if (importInboundTotal === 0) {
      finalMessage =
        `${importSavedTotal} mensagem(ns) importadas, porém nenhuma de outros membros (só suas). ` +
        `A Evolution pode não ter histórico de terceiros nesta instância.`
    } else {
      finalMessage =
        `${importSavedTotal} mensagens importadas (${importInboundTotal} de membros). ` +
        `Novas mensagens chegam por webhook.`
    }

    await updateConnectionSync(userId, {
      msgImportStatus: stillSyncing > 0 ? "RUNNING" : "READY",
      msgImportDone: total,
      msgImportMessage: stillSyncing > 0 ? `${finalMessage} Ainda sincronizando ${stillSyncing} grupo(s) aos poucos.` : finalMessage,
      msgImportError: null,
      msgImportRetryAfter: null,
    })
  } catch (err) {
    console.error("[msg-import] background:", err?.message || err)
    await updateConnectionSync(userId, {
      msgImportStatus: "ERROR",
      msgImportMessage: "Não foi possível importar as mensagens agora.",
      msgImportError: err?.message || "Erro ao importar mensagens",
    }).catch(() => {})
  } finally {
    activeMessageImports.delete(userId)
  }
}

async function tickGradualGroupMessageImports() {
  const syncing = await prisma.whatsAppGroup.findMany({
    where: { monitoringEnabled: true, messageSyncStatus: { in: ["SYNCING", "RATE_LIMITED"] } },
    select: { userId: true },
    distinct: ["userId"],
    take: 5,
  })
  for (const row of syncing) {
    void runMessageImport(row.userId, { gradual: true }).catch((err) => {
      console.warn("[msg-import] gradual tick:", err?.message || err)
    })
  }

  const rateLimited = await prisma.whatsAppConnection.findMany({
    where: {
      msgImportStatus: "RATE_LIMITED",
      msgImportRetryAfter: { lte: new Date() },
      connected: true,
    },
    select: { userId: true },
    take: 3,
  })
  for (const conn of rateLimited) {
    void runMessageImport(conn.userId, { gradual: true }).catch(() => {})
  }
}

app.get("/api/groups", authMiddleware, async (req, res) => {
  try {
    const scope = req.dataScope
    const cachedGroups = await readCachedGroupsScoped(scope)
    let conn = null
    try {
      conn = await getUserWhatsAppConnection(req.user.sub)
      await cleanupGhostGroups(prisma, req.user.sub)
    } catch (err) {
      if (!scope.isOwner || err?.code !== "WHATSAPP_NOT_CONNECTED") throw err
      conn = await prisma.whatsAppConnection.findUnique({ where: { userId: req.user.sub } })
    }
    const limits = await getGroupLimitsPayload(req.user.sub)
    res.json({
      groups: cachedGroups,
      sync: getSyncPayload(conn, cachedGroups.length),
      import: getImportPayload(conn),
      limits,
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: err.message,
        groups: [],
        sync: { status: "DISCONNECTED", progress: 0, message: err.message, groupsCount: 0 },
        import: { status: "IDLE", total: 0, done: 0 },
      })
    }
    return handleEvolutionError(res, err)
  }
})

app.post("/api/groups/select", authMiddleware, async (req, res) => {
  try {
    const schema = z.object({ groupIds: z.array(z.string()).min(1) })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Selecione ao menos um grupo." })
    }

    const conn = await getUserWhatsAppConnection(req.user.sub)
    if (!conn.connected) {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: "Conecte o WhatsApp antes de ativar grupos.",
      })
    }

    const { groupIds } = parsed.data
    const { activated, batch } = await activateGroupsForMonitoring(req.user.sub, groupIds)
    const cachedGroups = await readCachedGroups(req.user.sub)
    const limits = await getGroupLimitsPayload(req.user.sub)
    return res.json({
      groups: cachedGroups,
      import: getImportPayload(conn),
      limits,
      message: buildActivationMessage({ activated, batch }),
      meta: batch?.partial ? { skipped: batch.skipped, limit: batch.limit } : undefined,
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.post("/api/groups/status", authMiddleware, async (req, res) => {
  try {
    const schema = z.object({
      groupIds: z.array(z.string()).min(1),
      status: z.enum(["ativo", "inativo", "pendente"]),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Selecione grupos e um status válido." })
    }

    const conn = await getUserWhatsAppConnection(req.user.sub)
    const { groupIds, status } = parsed.data
    let activationResult = null
    if (status === "ativo") {
      if (!conn.connected) {
        return res.status(409).json({
          error: "WHATSAPP_NOT_CONNECTED",
          message: "Conecte o WhatsApp antes de ativar grupos.",
        })
      }
      activationResult = await activateGroupsForMonitoring(req.user.sub, groupIds)
    } else {
      const data =
        status === "inativo"
          ? { status: "inativo", monitoringEnabled: false }
          : { status: "pendente", monitoringEnabled: false }
      await prisma.whatsAppGroup.updateMany({
        where: { userId: req.user.sub, groupJid: { in: groupIds } },
        data,
      })
      await cancelPendingX1DeliveriesForGroups(prisma, req.user.sub, groupIds)
    }

    const cachedGroups = await readCachedGroups(req.user.sub)
    const limits = await getGroupLimitsPayload(req.user.sub)
    const message =
      status === "ativo"
        ? buildActivationMessage({
            activated: activationResult?.activated ?? groupIds.length,
            batch: activationResult?.batch,
          })
        : undefined
    return res.json({
      groups: cachedGroups,
      sync: getSyncPayload(conn, cachedGroups.length),
      import: getImportPayload(conn),
      limits,
      message,
      meta:
        activationResult?.batch?.partial
          ? { skipped: activationResult.batch.skipped, limit: activationResult.batch.limit }
          : undefined,
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.get("/api/groups/:id/messages", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const scope = req.dataScope
    let group = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      select: { id: true, name: true, activatedAt: true, userId: true },
    })
    // Dono da empresa: pode abrir grupo monitorado por um membro.
    if (!group && scope?.isOwner && Array.isArray(scope.userIds) && scope.userIds.length > 1) {
      const candidates = await prisma.whatsAppGroup.findMany({
        where: { userId: { in: scope.userIds }, groupJid },
        select: { id: true, name: true, activatedAt: true, userId: true, lastMessageAt: true },
        orderBy: [{ lastMessageAt: "desc" }, { activatedAt: "desc" }],
        take: 5,
      })
      group = candidates[0] || null
    }
    if (!group) return res.status(404).json({ error: "NOT_FOUND", message: "Grupo não encontrado no cache." })

    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100))
    const floor = group.activatedAt ? new Date(group.activatedAt) : getRetentionCutoffDate()
    const rows = await prisma.whatsAppMessage.findMany({
      where: { groupId: group.id, timestamp: { gte: floor } },
      orderBy: { timestamp: "desc" },
      take: limit,
      omit: { raw: true },
    })

    res.json({
      groupName: group.name,
      messages: rows.map((m) => ({
        id: m.id,
        messageId: m.messageId,
        fromMe: m.fromMe,
        sender: m.senderName || (m.senderJid ? m.senderJid.split("@")[0] : "—"),
        body: m.body,
        type: m.type,
        timestamp: m.timestamp.toISOString(),
      })),
    })
  } catch (err) {
    return handleEvolutionError(res, err)
  }
})

/** Mídia de mensagem de grupo — o chat usa o mesmo visual do 1:1. */
app.get("/api/groups/messages/:messageId/media", authMiddleware, async (req, res) => {
  try {
    const row = await prisma.whatsAppMessage.findFirst({
      where: { id: req.params.messageId, userId: req.user.sub },
      include: { group: { select: { groupJid: true } } },
    })
    if (!row) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })

    const mediaKind = normalizeMessageMediaKind(row.type)
    if (!mediaKind) {
      return res.status(400).json({ error: "NOT_MEDIA", message: "Esta mensagem não contém mídia." })
    }

    const stored = readStoredMessageMedia(row)
    if (stored?.base64) {
      return res.json({ kind: mediaKind, mimetype: stored.mimetype, base64: stored.base64 })
    }

    const conn = await ensureWhatsAppConnected(prisma, row.userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    const rawRecord = await ensureGroupMessageRaw({ prisma }, row, {
      instanceName: conn.instanceName,
      groupJid: row.group?.groupJid,
    })
    if (!rawRecord || typeof rawRecord !== "object") {
      return res.status(409).json({ error: "MEDIA_UNAVAILABLE", message: "Mídia indisponível para esta mensagem." })
    }

    const resp = await mediaDownloadSemaphore.run(() =>
      getBase64FromMediaMessage(conn.instanceName, rawRecord, {
        convertToMp4: mediaKind === "video",
      }),
    )
    const media = extractMediaBase64Payload(resp)
    if (!media) {
      return res.status(502).json({ error: "MEDIA_FETCH_FAILED", message: "Não foi possível baixar a mídia." })
    }
    return res.json({
      kind: mediaKind,
      mimetype: media.mimetype || null,
      base64: media.base64,
    })
  } catch (err) {
    console.error("[groups/message-media]", err?.message || err)
    return res.status(502).json({
      error: "MEDIA_FETCH_FAILED",
      message: "Não foi possível baixar a mídia desta mensagem.",
    })
  }
})

app.post("/api/groups/discover", authMiddleware, async (req, res) => {
  try {
    const conn = await getUserWhatsAppConnection(req.user.sub)
    const cachedGroups = await readCachedGroups(req.user.sub)
    const now = new Date()

    if (!conn.connected) {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: "Conecte o WhatsApp antes de procurar grupos.",
        groups: cachedGroups,
        sync: getSyncPayload(conn, cachedGroups.length),
      })
    }

    if (conn.groupSyncStatus === "RATE_LIMITED" && conn.groupSyncRetryAfter && conn.groupSyncRetryAfter > now) {
      return res.status(202).json({
        groups: cachedGroups,
        sync: getSyncPayload(conn, cachedGroups.length),
      })
    }

    if (activeGroupSyncs.has(req.user.sub)) {
      return res.status(202).json({
        groups: cachedGroups,
        sync: {
          ...getSyncPayload(conn, cachedGroups.length),
          status: conn.groupSyncStatus || "QUEUED",
          message: conn.groupSyncMessage || "Já existe uma operação de grupos em andamento.",
        },
      })
    }

    const queuedConn = await updateConnectionSync(req.user.sub, {
      groupSyncStatus: "QUEUED",
      groupSyncProgress: cachedGroups.length ? 35 : 5,
      groupSyncMessage: "Busca de grupos agendada. Vamos pedir só a lista leve para a Evolution.",
      groupSyncError: null,
    })

    void runDiscoverInBackground(req.user.sub)

    return res.status(202).json({
      groups: cachedGroups,
      sync: getSyncPayload(queuedConn, cachedGroups.length),
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message, groups: [] })
    }
    return handleEvolutionError(res, err)
  }
})

app.post("/api/groups/sync", authMiddleware, async (req, res) => {
  try {
    const schema = z.object({ groupIds: z.array(z.string()).optional() })
    const parsed = schema.safeParse(req.body || {})
    const requestedGroupIds = parsed.success && parsed.data.groupIds?.length ? parsed.data.groupIds : null

    const conn = await getUserWhatsAppConnection(req.user.sub)
    const cachedGroups = await readCachedGroups(req.user.sub)

    if (!conn.connected) {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: "Conecte o WhatsApp antes de sincronizar.",
        groups: cachedGroups,
      })
    }

    const { synced, failed } = await syncParticipantsForActiveGroups(req.user.sub, requestedGroupIds)

    return res.json({
      groups: await readCachedGroups(req.user.sub),
      message: `Participantes atualizados em ${synced} grupo(s).${failed ? ` ${failed} falha(s).` : ""}`,
      participants: { synced, failed },
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message, groups: [] })
    }
    return handleEvolutionError(res, err)
  }
})

app.get("/api/groups/:id", authMiddleware, async (req, res) => {
  try {
    const conn = await getUserWhatsAppConnection(req.user.sub)
    const groupJid = decodeURIComponent(req.params.id)
    let groupRow = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      include: { participants: { orderBy: { name: "asc" } } },
    })

    if (!groupRow) {
      return res.status(404).json({
        error: "NOT_FOUND",
        message: "Grupo não encontrado no cache. Sincronize a lista de grupos antes de abrir detalhes.",
      })
    }

    let participantRows = groupRow.participants
    const needsParticipantSync =
      !groupRow.participantsSyncedAt ||
      Date.now() - groupRow.participantsSyncedAt.getTime() > PARTICIPANTS_SYNC_MIN_INTERVAL_MS

    if (
      needsParticipantSync &&
      isGroupX1Eligible(groupRow) &&
      (!conn.groupSyncRetryAfter || conn.groupSyncRetryAfter <= new Date())
    ) {
      void syncParticipantsForGroupRow(conn, groupRow).catch((err) => {
        if (isRateLimitError(err)) {
          return updateConnectionSync(conn.userId, {
            groupSyncStatus: "RATE_LIMITED",
            groupSyncMessage: "WhatsApp limitou consultas de participantes. Mostrando cache salvo.",
            groupSyncError: err?.message || "rate-overlimit",
            groupSyncRetryAfter: new Date(Date.now() + GROUP_SYNC_RATE_LIMIT_BACKOFF_MS),
          })
        }
        console.error(`[groups/${groupJid}] sync participantes:`, err?.message || err)
      })
    }

    const groupBase = getGroupApiPayload(groupRow)

    let contactIndex = null
    try {
      const contactsPayload = await findContacts(conn.instanceName, {})
      contactIndex = buildContactIndex(normalizeContactList(contactsPayload))
    } catch (err) {
      console.warn("[groups] findContacts:", err?.message || err)
    }
    const messageNames = await loadSenderNamesFromGroupMessages(groupRow.id)
    const messageStats = await loadParticipantMessageStats(groupRow.id)

    const members = participantRows.map((p) => {
      let mapped = p.raw
        ? mapEvolutionParticipant(p.raw)
        : mapEvolutionParticipant({ id: p.participantJid, admin: p.role === "admin" ? "admin" : p.role === "superadmin" ? "superadmin" : null })
      mapped.role =
        p.role === "superadmin" ? "superadmin" : p.role === "admin" ? "admin" : mapped.role || "membro"
      mapped.status =
        p.status === "inativo" ? "inativo" : p.status === "saiu" ? "saiu" : p.status === "ativo" ? "ativo" : "ativo"

      const hit = lookupContact(contactIndex, mapped)
      if (hit) mapped = enrichParticipantFromContact(mapped, hit)
      mapped = applyMessageDisplayName(mapped, messageNames)
      mapped.name = finalizeParticipantName(mapped)

      if (hasRealDisplayName({ name: p.name, phoneDigits: mapped.phoneDigits }) && !hasRealDisplayName(mapped)) {
        mapped.name = p.name
        if (p.phone && p.phone !== "—") mapped.phone = p.phone
      }

      const msgStats = resolveParticipantMessageStats(p.participantJid, messageStats)
      return getParticipantApiPayload(
        {
          participantJid: p.participantJid,
          name: mapped.name,
          phone: mapped.phone,
          role: mapped.role,
          status: mapped.status,
          lastSyncedAt: p.lastSyncedAt,
          createdAt: p.createdAt,
          leftAt: p.leftAt,
        },
        groupBase.name,
        {
          lastActivity: msgStats?.lastActivity || null,
          messageCount: msgStats?.messageCount ?? 0,
        },
      )
    })

    const now = new Date()
    const { start, end, retentionDays } = retentionRange(now)
    const { messages } = await loadUnifiedMessages(req.user.sub, [groupRow], start, end)
    const overview = computeGroupOverview(messages, groupRow.id, start, end)
    const activeCount = groupRow.participants.filter((p) => p.status === "ativo").length
    const group = {
      ...groupBase,
      messagesPerDay: overview.messagesPerDay,
      peakHour: overview.peakHour,
      activeMembers: activeCount || groupRow.memberCount,
    }

    res.json({
      group,
      members,
      activity: overview.activity,
      settings: groupRow.groupSettings || null,
      config: {
        governance: groupRow.groupGovernance || null,
        statusRules: normalizeStatusRules(groupRow.groupStatusRules),
        routines: groupRow.groupRoutines || null,
        x1Automation: groupRow.groupX1Automation ? normalizeX1Config(groupRow.groupX1Automation) : null,
        auditLog: groupRow.groupAuditLog || null,
        snapshots: groupRow.groupSnapshots || null,
        catalogExtras: groupRow.groupCatalogExtras || null,
      },
      meta: { messageRetentionDays: retentionDays },
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.get("/api/groups/:id/members/:memberId/timeline", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const memberJid = decodeURIComponent(req.params.memberId)
    const group = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      select: {
        id: true,
        name: true,
        activatedAt: true,
        messageSyncStatus: true,
        messagesSyncedCount: true,
        messagesLastSyncAt: true,
      },
    })
    if (!group) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Grupo não encontrado." })
    }

    let participant = await prisma.whatsAppGroupParticipant.findFirst({
      where: { groupId: group.id, participantJid: memberJid },
    })
    if (!participant) {
      const all = await prisma.whatsAppGroupParticipant.findMany({
        where: { groupId: group.id },
      })
      participant = all.find((p) => senderJidMatchesParticipant(p.participantJid, memberJid)) || null
    }
    if (!participant) {
      return res.status(404).json({
        error: "NOT_FOUND",
        message: "Membro não encontrado neste grupo. Sincronize os participantes e tente de novo.",
      })
    }

    const floor = group.activatedAt ? new Date(group.activatedAt) : getRetentionCutoffDate()
    const retentionDays = MESSAGE_RETENTION_DAYS

    const phone = phoneDigitsFromJid(participant.participantJid)
    const senderOr = [{ senderJid: participant.participantJid }]
    if (phone) {
      senderOr.push({ senderJid: `${phone}@s.whatsapp.net` })
      senderOr.push({ senderJid: `${phone}@c.us` })
    }

    const memberMessages = await prisma.whatsAppMessage.findMany({
      where: {
        groupId: group.id,
        fromMe: false,
        timestamp: { gte: floor },
        OR: senderOr,
      },
      orderBy: { timestamp: "desc" },
      take: 25,
      select: {
        id: true,
        body: true,
        type: true,
        timestamp: true,
        senderJid: true,
        senderName: true,
      },
    })

    const totalInPeriod = await prisma.whatsAppMessage.count({
      where: {
        groupId: group.id,
        fromMe: false,
        timestamp: { gte: floor },
        OR: senderOr,
      },
    })

    const lastMessageAt = memberMessages[0]?.timestamp?.toISOString?.() || null

    const events = []
    if (participant.createdAt) {
      events.push({
        type: "joined",
        at: participant.createdAt.toISOString(),
        label: "Registrado no grupo (primeira sincronização)",
      })
    }
    if (participant.leftAt) {
      events.push({
        type: "left",
        at: participant.leftAt.toISOString(),
        label: "Saiu do grupo",
      })
    }
    if (participant.status === "inativo") {
      events.push({
        type: "status",
        at: participant.updatedAt?.toISOString?.() || participant.lastSyncedAt?.toISOString?.() || null,
        label: "Status marcado como inativo",
      })
    }

    for (const m of memberMessages) {
      const preview = String(m.body || "").trim()
      events.push({
        type: "message",
        at: m.timestamp.toISOString(),
        label: preview
          ? preview.length > 120
            ? `${preview.slice(0, 120)}…`
            : preview
          : m.type && m.type !== "text"
            ? `Enviou ${m.type}`
            : "Enviou mensagem",
        messageType: m.type || "text",
        messageId: m.id,
      })
    }

    events.sort((a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime())

    res.json({
      member: {
        id: participant.participantJid,
        name: participant.name || "Sem nome",
        phone: participant.phone || "—",
        status: participant.status,
        role: participant.role,
        joinedAt: participant.createdAt?.toISOString?.() || null,
        leftAt: participant.leftAt?.toISOString?.() || null,
        lastActivity: lastMessageAt || null,
        lastSyncedAt: participant.lastSyncedAt?.toISOString?.() || null,
        messageCount: totalInPeriod,
      },
      events,
      meta: {
        retentionFloor: floor.toISOString(),
        retentionDays,
        source: "whatsapp_messages",
        messageSyncStatus: group.messageSyncStatus || "IDLE",
        messagesSyncedCount: group.messagesSyncedCount || 0,
        messagesLastSyncAt: group.messagesLastSyncAt?.toISOString?.() || null,
      },
    })
  } catch (err) {
    console.error("[groups/member-timeline]", err)
    return res.status(500).json({
      error: "TIMELINE_FAILED",
      message: err?.message || "Falha ao carregar histórico do membro.",
    })
  }
})

app.post("/api/groups/:id/messages/sync", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const conn = await getUserWhatsAppConnection(req.user.sub)
    if (!conn.connected) {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: "Conecte o WhatsApp antes de sincronizar mensagens.",
      })
    }

    const group = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      select: { id: true, groupJid: true, monitoringEnabled: true, status: true },
    })
    if (!group) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Grupo não encontrado." })
    }
    if (!group.monitoringEnabled || group.status !== "ativo") {
      return res.status(400).json({
        error: "GROUP_NOT_ACTIVE",
        message: "Ative o monitoramento deste grupo em Grupos antes de sincronizar mensagens.",
      })
    }

    await prisma.whatsAppGroup.update({
      where: { id: group.id },
      data: {
        messageSyncStatus: "SYNCING",
        messageSyncProgress: 0,
      },
    })

    void runMessageImport(req.user.sub, { onlyGroupJids: [group.groupJid], gradual: false }).catch((err) => {
      console.warn("[msg-import] group sync button:", err?.message || err)
    })

    // Também atualiza participantes (nomes/JIDs) em background.
    void syncParticipantsForGroupRow(conn, await prisma.whatsAppGroup.findUnique({ where: { id: group.id } })).catch(
      (err) => console.warn("[groups] participant sync on messages/sync:", err?.message || err),
    )

    return res.status(202).json({
      ok: true,
      message: "Sincronização de mensagens iniciada para este grupo.",
      import: getImportPayload(await getUserWhatsAppConnection(req.user.sub)),
    })
  } catch (err) {
    console.error("[groups/messages-sync]", err)
    return res.status(500).json({
      error: "SYNC_FAILED",
      message: err?.message || "Falha ao iniciar sincronização.",
    })
  }
})

app.put("/api/groups/:id/config", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const jsonRecord = () => z.record(z.string(), z.unknown())
    const schema = z
      .object({
        settings: jsonRecord().optional(),
        governance: jsonRecord().optional(),
        statusRules: jsonRecord().optional(),
        routines: z.array(z.unknown()).optional(),
        x1Automation: jsonRecord().optional(),
        auditLog: z.array(z.unknown()).optional(),
        snapshots: z.array(z.unknown()).optional(),
        catalogExtras: z.array(z.unknown()).optional(),
      })
      .refine((val) => Object.values(val).some((x) => x !== undefined), {
        message: "Informe ao menos uma seção para salvar.",
      })

    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: parsed.error.issues?.[0]?.message || "Payload inválido.",
      })
    }

    const data = {}
    if (parsed.data.settings !== undefined) data.groupSettings = parsed.data.settings
    if (parsed.data.governance !== undefined) data.groupGovernance = parsed.data.governance
    if (parsed.data.statusRules !== undefined) data.groupStatusRules = normalizeStatusRules(parsed.data.statusRules)
    if (parsed.data.routines !== undefined) data.groupRoutines = parsed.data.routines
    if (parsed.data.x1Automation !== undefined) data.groupX1Automation = normalizeX1Config(parsed.data.x1Automation)
    if (parsed.data.auditLog !== undefined) data.groupAuditLog = parsed.data.auditLog
    if (parsed.data.snapshots !== undefined) data.groupSnapshots = parsed.data.snapshots
    if (parsed.data.catalogExtras !== undefined) data.groupCatalogExtras = parsed.data.catalogExtras

    const row = await prisma.whatsAppGroup.update({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      data,
      select: {
        id: true,
        groupSettings: true,
        groupGovernance: true,
        groupStatusRules: true,
        groupRoutines: true,
        groupX1Automation: true,
        groupAuditLog: true,
        groupSnapshots: true,
        groupCatalogExtras: true,
      },
    })

    let statusRulesApplied = null
    if (parsed.data.statusRules !== undefined) {
      const normalizedRules = normalizeStatusRules(row.groupStatusRules)
      if (normalizedRules.enabled) {
        statusRulesApplied = await applyInactiveStatusForGroup(prisma, {
          id: row.id,
          groupStatusRules: row.groupStatusRules,
        })
      }
    }

    return res.json({
      ok: true,
      settings: row.groupSettings || null,
      config: {
        governance: row.groupGovernance || null,
        statusRules: normalizeStatusRules(row.groupStatusRules),
        routines: row.groupRoutines || null,
        x1Automation: row.groupX1Automation ? normalizeX1Config(row.groupX1Automation) : null,
        auditLog: row.groupAuditLog || null,
        snapshots: row.groupSnapshots || null,
        catalogExtras: row.groupCatalogExtras || null,
      },
      statusRulesApplied,
    })
  } catch (err) {
    if (err?.code?.startsWith?.("P")) {
      console.error("group config save:", err)
      return res.status(500).json({
        error: "DATABASE_ERROR",
        message: "Não foi possível salvar as configurações do grupo. Verifique se a base de dados está atualizada.",
      })
    }
    console.error("group config save:", err)
    return res.status(500).json({
      error: "INTERNAL_ERROR",
      message: err?.message || "Falha ao salvar configurações do grupo.",
    })
  }
})

app.get("/api/groups/:id/x1/deliveries", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const groupRow = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      select: { id: true },
    })
    if (!groupRow) return res.status(404).json({ error: "NOT_FOUND", message: "Grupo não encontrado." })

    const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100)
    const rows = await getX1Deliveries(prisma, req.user.sub, groupRow.id, { limit })
    return res.json({ deliveries: rows.map(formatDeliveryRow) })
  } catch (err) {
    console.error("x1 deliveries:", err)
    return res.status(500).json({ error: "INTERNAL_ERROR", message: "Falha ao carregar histórico X1." })
  }
})

app.post("/api/groups/:id/x1/test", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const schema = z.object({
      kind: z.enum(["join", "leave"]),
      participantJid: z.string().min(3),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: parsed.error.issues?.[0]?.message || "Informe kind e participantJid.",
      })
    }

    const groupRow = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
    })
    if (!groupRow) return res.status(404).json({ error: "NOT_FOUND", message: "Grupo não encontrado." })

    const conn = await prisma.whatsAppConnection.findUnique({ where: { userId: req.user.sub } })
    if (!conn?.connected) {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: "Conecte o WhatsApp antes de testar o X1." })
    }

    const participant = await prisma.whatsAppGroupParticipant.findUnique({
      where: {
        groupId_participantJid: { groupId: groupRow.id, participantJid: parsed.data.participantJid },
      },
      select: { participantJid: true, name: true, phone: true, raw: true },
    })
    if (!participant) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Participante não encontrado neste grupo." })
    }

    const meta = resolveParticipantMeta(participant.participantJid, participant.raw, participant)
    const result = await enqueueX1ForParticipant(getX1Deps(), {
      userId: req.user.sub,
      groupRow,
      participantJid: participant.participantJid,
      participantName: meta.participantName,
      phoneDigits: meta.phoneDigits,
      isLid: meta.isLid,
      kind: parsed.data.kind,
      source: "test",
      skipDelay: true,
      force: true,
    })

    if (result.delivery?.status === "failed" || result.delivery?.status === "skipped") {
      return res.status(422).json({
        ok: false,
        reason: result.reason,
        delivery: formatDeliveryRow(result.delivery),
      })
    }

    if (result.ok && result.delivery) {
      await processPendingX1Deliveries(getX1Deps())
      const fresh = await prisma.groupX1Delivery.findUnique({ where: { id: result.delivery.id } })
      return res.json({ ok: true, delivery: formatDeliveryRow(fresh || result.delivery) })
    }

    return res.status(400).json({
      ok: false,
      reason: result.reason || "UNKNOWN",
      message: "Não foi possível enfileirar o teste X1.",
    })
  } catch (err) {
    console.error("x1 test:", err)
    return handleEvolutionError(res, err)
  }
})

app.get("/api/members", authMiddleware, async (req, res) => {
  try {
    const groupId = typeof req.query.groupId === "string" ? req.query.groupId.trim() : ""
    const tag = typeof req.query.tag === "string" ? req.query.tag.trim() : ""
    const origin = typeof req.query.origin === "string" ? req.query.origin.trim().toLowerCase() : ""
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : ""
    const activeGroupsOnly = req.query.activeGroupsOnly === "true" || req.query.activeGroupsOnly === "1"
    const dateFromRaw = typeof req.query.dateFrom === "string" ? req.query.dateFrom.trim() : ""
    const dateToRaw = typeof req.query.dateTo === "string" ? req.query.dateTo.trim() : ""
    const dateFrom = dateFromRaw ? new Date(`${dateFromRaw}T00:00:00`) : null
    const dateTo = dateToRaw ? new Date(`${dateToRaw}T23:59:59.999`) : null
    const dateFromOk = dateFrom && !Number.isNaN(dateFrom.getTime())
    const dateToOk = dateTo && !Number.isNaN(dateTo.getTime())
    const dateModeRaw = typeof req.query.dateMode === "string" ? req.query.dateMode.trim().toLowerCase() : ""
    // Com tag + período: padrão = data em que a tag foi adicionada (não última atividade).
    const dateMode =
      dateModeRaw === "activity" || dateModeRaw === "tag"
        ? dateModeRaw
        : tag && (dateFromOk || dateToOk)
          ? "tag"
          : "activity"

    const groupWhere = { ...readUserFilter(req.dataScope) }
    if (groupId) groupWhere.groupJid = groupId
    if (activeGroupsOnly) groupWhere.status = "ativo"

    const lightGroupSelect = {
      groupJid: true,
      name: true,
      status: true,
      memberCount: true,
      participantsSyncedAt: true,
      monitoringEnabled: true,
      activatedAt: true,
      image: true,
      lastMessage: true,
      lastMessageAt: true,
      description: true,
      announce: true,
      restrict: true,
      owner: true,
    }

    const membersGroupSelect = {
      ...lightGroupSelect,
      participants: {
        select: {
          participantJid: true,
          name: true,
          phone: true,
          role: true,
          status: true,
          lastSyncedAt: true,
          leftAt: true,
          createdAt: true,
        },
      },
    }

    const showArchived =
      req.query.showArchived === "true" ||
      req.query.showArchived === "1" ||
      req.query.archived === "true" ||
      req.query.archived === "1"

    const crmContactSelect = {
      id: true,
      remoteJid: true,
      phone: true,
      name: true,
      pushName: true,
      avatarUrl: true,
      isLid: true,
      customFields: true,
      lastSeenAt: true,
      createdAt: true,
      updatedAt: true,
      archived: true,
      archivedAt: true,
      qualifiedEventSentAt: true,
      quoteEventSentAt: true,
      purchaseEventSentAt: true,
      contactEventSentAt: true,
      conversation: { select: { id: true, lastMessageAt: true } },
      tags: {
        select: {
          createdAt: true,
          tag: { select: { name: true } },
        },
      },
    }

    // Dropdown de grupos: escopo completo (leve). Merge: só grupos do filtro (com participantes).
    const [groupRows, allGroupRows, crmContacts] = await Promise.all([
      prisma.whatsAppGroup.findMany({
        where: groupWhere,
        select: membersGroupSelect,
        orderBy: { name: "asc" },
      }),
      prisma.whatsAppGroup.findMany({
        where: readUserFilter(req.dataScope),
        select: lightGroupSelect,
        orderBy: [{ status: "asc" }, { name: "asc" }],
      }),
      prisma.crmContact.findMany({
        where: {
          ...readUserFilter(req.dataScope),
          // Padrão: esconde arquivados. showArchived=1 → só arquivados (para gerenciar).
          archived: showArchived,
        },
        select: crmContactSelect,
        orderBy: { updatedAt: "desc" },
      }),
    ])

    const map = new Map()
    for (const row of groupRows) {
      const groupApi = getGroupApiPayload(row)
      for (const p of row.participants || []) {
        mergeGlobalMember(map, p, groupApi)
      }
    }

    const crmMerge = mergeCrmContactsIntoMembers(map, crmContacts, {
      fallbackAvatar: (seed) => fallbackGroupImage(seed),
    })

    let members = [...map.values()].map((m) => {
      const hasGroup = Array.isArray(m.groupIds) && m.groupIds.length > 0
      const hasX1 = Boolean(m.hasX1 || m.isCrmLead)
      let memberOrigin = "group"
      if (hasX1 && hasGroup) memberOrigin = "both"
      else if (hasX1) memberOrigin = "x1"
      else if (hasGroup) memberOrigin = "group"
      return {
        ...m,
        hasX1,
        hasGroup,
        origin: memberOrigin,
        // Grupos reais só (sem o rótulo sintético "WhatsApp direto")
        groupNames: (m.groups || []).filter((g) => g && g !== "WhatsApp direto"),
      }
    })

    if (showArchived) {
      // Modo arquivados: só leads CRM arquivados (não misturar participantes de grupo).
      members = members.filter((m) => m.archived && m.crmContactId)
    }

    if (activeGroupsOnly) {
      members = members.filter((m) => m.hasGroup || m.hasX1 || m.isCrmLead)
    }

    if (groupId) {
      members = members.filter((m) => (m.groupIds || []).includes(groupId))
    }
    if (origin === "x1" || origin === "group" || origin === "both") {
      members = members.filter((m) => m.origin === origin)
    }
    if (tag) {
      const tagNorm = tag.toLowerCase()
      members = members.filter((m) => {
        const local = (m.tags || []).map((t) => String(t).toLowerCase())
        const crm = (m.crmTags || []).map((t) => String(t).toLowerCase())
        return local.includes(tagNorm) || crm.includes(tagNorm)
      })
    }

    // Anexa data em que a tag filtrada foi aplicada (CRM) para UI e filtro de período.
    if (tag) {
      members = members.map((m) => ({
        ...m,
        tagAppliedAt: resolveTagAppliedAt(m, tag),
      }))
    }

    if (dateFromOk || dateToOk) {
      const useTagDate = dateMode === "tag" && Boolean(tag)
      members = members.filter((m) => {
        const iso = useTagDate ? m.tagAppliedAt || resolveTagAppliedAt(m, tag) : m.lastActivity
        // Sem data da tag no CRM → não entra no filtro por data da tag.
        if (useTagDate && !iso) return false
        const ts = new Date(iso).getTime()
        if (Number.isNaN(ts)) return false
        if (dateFromOk && ts < dateFrom.getTime()) return false
        if (dateToOk && ts > dateTo.getTime()) return false
        return true
      })
    }
    if (q) {
      members = members.filter((m) => {
        const hay = [
          m.name,
          m.phone,
          ...(m.groupNames || m.groups || []),
          ...(m.crmTags || []),
          ...(m.tags || []),
          m.metaAttribution?.campaign,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
        return hay.includes(q)
      })
    }

    members.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"))

    // Dropdown + meta: lista leve de todos os grupos do escopo (sem participantes/JSON pesado).
    const groups = allGroupRows
      .filter((row) => row.monitoringEnabled || isPlausibleWhatsAppGroup(row))
      .map(getGroupApiPayload)
    const groupsWithParticipants = allGroupRows.filter((row) => row.participantsSyncedAt != null).length

    const x1Only = members.filter((m) => m.origin === "x1").length
    const groupOnly = members.filter((m) => m.origin === "group").length
    const both = members.filter((m) => m.origin === "both").length
    const withMetaAttribution = members.filter((m) => m.metaAttribution?.hasAttribution).length
    const qualifiedSentToMeta = members.filter((m) => m.metaAttribution?.qualifiedSentToMeta).length
    const campaignComputed = members.filter((m) => m.metaAttribution?.campaignComputed).length

    res.json({
      members,
      groups,
      total: members.length,
      meta: {
        groupsTotal: groups.length,
        groupsWithParticipants,
        crmLeadsTotal: crmContacts.length,
        crmLeadsMerged: crmMerge.merged,
        crmLeadsX1Only: crmMerge.added,
        // Contagens da lista já filtrada (o que a tela está mostrando)
        filteredTotal: members.length,
        filteredX1Only: x1Only,
        filteredGroupOnly: groupOnly,
        filteredBoth: both,
        withMetaAttribution,
        qualifiedSentToMeta,
        campaignComputed,
        dateMode,
        dateFrom: dateFromOk ? dateFromRaw : null,
        dateTo: dateToOk ? dateToRaw : null,
        tag: tag || null,
        origin: origin || null,
      },
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: err.message,
        members: [],
        groups: [],
      })
    }
    return handleEvolutionError(res, err)
  }
})

app.post("/api/members/sync-participants", authMiddleware, async (req, res) => {
  try {
    const conn = await getUserWhatsAppConnection(req.user.sub)
    if (!conn.connected) {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: "Conecte o WhatsApp antes de sincronizar." })
    }

    const maxGroups = Number(req.body?.maxGroups || 8)
    const rows = await prisma.whatsAppGroup.findMany({
      where: { userId: req.user.sub, status: "ativo" },
      orderBy: { participantsSyncedAt: "asc" },
      take: maxGroups,
    })

    let synced = 0
    let failed = 0
    for (const row of rows) {
      try {
        await syncParticipantsForGroupRow(conn, row)
        synced += 1
        await wait(400)
      } catch (err) {
        if (isRateLimitError(err)) {
          return res.status(429).json({
            error: "EVOLUTION_RATE_LIMITED",
            message: "WhatsApp limitou a consulta. Tente novamente em alguns minutos.",
            synced,
          })
        }
        failed += 1
      }
    }

    res.json({ synced, failed, attempted: rows.length })
  } catch (err) {
    return handleEvolutionError(res, err)
  }
})

app.post("/api/groups/:id/participants/status", authMiddleware, async (req, res) => {
  try {
    const groupJid = decodeURIComponent(req.params.id)
    const schema = z.object({
      participantIds: z.array(z.string()).min(1),
      status: z.enum(["ativo", "inativo"]),
    })

    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos para status do participante." })
    }

    const { participantIds, status } = parsed.data
    const group = await prisma.whatsAppGroup.findUnique({
      where: { userId_groupJid: { userId: req.user.sub, groupJid } },
      select: { id: true },
    })

    if (!group) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Grupo não encontrado no cache." })
    }

    const now = new Date()
    const { count } = await prisma.whatsAppGroupParticipant.updateMany({
      where: { groupId: group.id, participantJid: { in: participantIds } },
      data: {
        status,
        leftAt: null,
        lastSyncedAt: now,
      },
    })

    if (count === 0) {
      return res.status(404).json({
        error: "PARTICIPANT_NOT_FOUND",
        message: "Participante não encontrado neste grupo.",
        updated: 0,
      })
    }

    return res.json({ updated: count, status })
  } catch (err) {
    return handleEvolutionError(res, err)
  }
})

app.get("/api/analytics", authMiddleware, async (req, res) => {
  try {
    const period = typeof req.query.period === "string" ? req.query.period : "2d"
    const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined
    const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined
    const data = await buildAnalytics(req.dataScope.userIds, period, startDate, endDate)
    res.json(data)
  } catch (err) {
    console.error("[analytics]", err)
    res.status(500).json({ error: "ANALYTICS_FAILED", message: err?.message || "Falha ao carregar analytics." })
  }
})

function parseOverviewQuery(req) {
  const rawIds = req.query?.groupIds || req.query?.groupId || req.body?.groupIds
  const groupJids = rawIds
    ? (Array.isArray(rawIds) ? rawIds : String(rawIds).split(","))
        .map((s) => String(s).trim())
        .filter(Boolean)
    : null
  const period = typeof (req.query?.period || req.body?.period) === "string" ? req.query?.period || req.body?.period : "2d"
  return { groupJids, period }
}

async function handleOverview(req, res) {
  try {
    const { groupJids, period } = parseOverviewQuery(req)
    const data = await buildOverview(req.dataScope.userIds, { groupJids, period })
    res.json(data)
  } catch (err) {
    console.error("[overview]", err)
    res.status(500).json({ error: "OVERVIEW_FAILED", message: err?.message || "Falha ao carregar visão geral." })
  }
}

app.get("/api/overview", authMiddleware, handleOverview)
app.get("/api/dashboard", authMiddleware, handleOverview)

app.post("/api/overview/refresh", authMiddleware, async (req, res) => {
  try {
    const conn = await getUserWhatsAppConnection(req.user.sub)
    if (!conn.connected) {
      return res.status(409).json({
        error: "WHATSAPP_NOT_CONNECTED",
        message: "Conecte o WhatsApp antes de atualizar.",
      })
    }
    const { groupJids, period } = parseOverviewQuery(req)
    const { synced, failed } = await syncParticipantsForActiveGroups(req.user.sub, groupJids)
    const data = await buildOverview(req.user.sub, { groupJids, period })
    res.json({
      ...data,
      refresh: {
        synced,
        failed,
        at: new Date().toISOString(),
      },
    })
  } catch (err) {
    console.error("[overview/refresh]", err)
    res.status(500).json({ error: "OVERVIEW_REFRESH_FAILED", message: err?.message || "Falha ao atualizar." })
  }
})

// ===================== Mensagens reais + biblioteca + automações =====================

const MESSAGE_SEND_GROUP_DELAY_MS = Number(process.env.MESSAGE_SEND_GROUP_DELAY_MS || 3000)
const MESSAGE_SEND_JITTER_MS = Number(process.env.MESSAGE_SEND_JITTER_MS || 4000)
const MESSAGE_SEND_RETRIES = Number(process.env.MESSAGE_SEND_RETRIES || 1)
const MESSAGE_SEND_RETRY_DELAY_MS = Number(process.env.MESSAGE_SEND_RETRY_DELAY_MS || 4000)
const { validateMediaContentSize } = require("./lib/mediaLimits.js")
const ENABLE_SCHEDULER = process.env.ENABLE_SCHEDULER !== "false"
const CRM_MAINTENANCE_INTERVAL_MS = Math.max(
  300000,
  Number(process.env.CRM_MAINTENANCE_INTERVAL_MS || 3600000),
)

function getX1Deps() {
  return { prisma, sendText, sendMedia, sendWhatsAppAudio }
}
const SCHEDULER_CATCHUP_HOURS = Number(process.env.SCHEDULER_CATCHUP_HOURS || 6)
const SCHEDULER_MAX_AUTOMATIONS_PER_TICK = Number(process.env.SCHEDULER_MAX_AUTOMATIONS_PER_TICK || 5)
const SP_OFFSET = "-03:00" // America/Sao_Paulo (sem horário de verão)
const schedulerLock = new Set()
let schedulerTickBusy = false

function sendDelayWithJitter() {
  return MESSAGE_SEND_GROUP_DELAY_MS + Math.floor(Math.random() * Math.max(0, MESSAGE_SEND_JITTER_MS))
}

function extractProviderId(resp) {
  return resp?.key?.id || resp?.message?.key?.id || resp?.id || null
}

function stripDataUrlPrefix(b64) {
  if (!b64) return b64
  const idx = b64.indexOf("base64,")
  return idx >= 0 ? b64.slice(idx + 7) : b64
}

function getMessageContent(source) {
  const body = source?.body || ""
  const mergedMentions = mergeMentionsFromBody(body, source?.mentionsJson)
  const hasMentions = mergedMentions.mentionAll || mergedMentions.mentions.some((m) => m.type === "user")
  return {
    body,
    mediaType: source?.mediaType || "none",
    mediaBase64: source?.mediaBase64 || null,
    mediaMime: source?.mediaMime || null,
    mediaName: source?.mediaName || null,
    mentionsJson: hasMentions ? mergedMentions : null,
    linkPreview: source?.linkPreview !== false,
  }
}

function validateContent(content) {
  return validateMediaContentSize(content)
}

async function resolveContentFromBody(userId, body) {
  if (body.templateId) {
    const tpl = await prisma.messageTemplate.findFirst({ where: { id: body.templateId, userId } })
    if (!tpl) {
      const e = new Error("Mensagem não encontrada na biblioteca.")
      e.code = "TEMPLATE_NOT_FOUND"
      throw e
    }
    return getMessageContent(tpl)
  }
  return getMessageContent(body)
}

async function resolveGroupName(userId, groupJid) {
  const g = await prisma.whatsAppGroup.findUnique({
    where: { userId_groupJid: { userId, groupJid } },
    select: { name: true },
  })
  return g?.name || groupJid
}

async function deliverToGroup(instanceName, groupJid, content, userId) {
  const mentionOpts = await resolveMentionsForGroup(prisma, userId, groupJid, content)
  const sendOpts = buildEvolutionSendOptions(mentionOpts)
  const text = mentionOpts.whatsappBody ?? content.body
  if (mentionOpts.mentionDebug?.mentionStrategy === "everyone_blocked") {
    console.warn(
      "[mentions] @todos ignorado — a Evolution listaria cada participante",
      JSON.stringify({ groupJid, participantCount: mentionOpts.mentionDebug.participantCount }),
    )
  } else if (sendOpts.mentioned?.length) {
    console.log(
      "[mentions]",
      JSON.stringify({
        groupJid,
        bodyPreview: String(text || "").slice(0, 80),
        mentioned: sendOpts.mentioned,
        debug: mentionOpts.mentionDebug,
      }),
    )
  }
  if (content.mediaType === "audio") {
    return sendWhatsAppAudio(instanceName, groupJid, {
      audio: stripDataUrlPrefix(content.mediaBase64),
      mimetype: content.mediaMime || undefined,
    })
  }
  if (content.mediaType === "image" || content.mediaType === "video" || content.mediaType === "document") {
    return sendMedia(instanceName, groupJid, {
      mediatype: content.mediaType,
      media: stripDataUrlPrefix(content.mediaBase64),
      mimetype: content.mediaMime || undefined,
      caption: text || undefined,
      fileName: content.mediaName || undefined,
      ...sendOpts,
    })
  }
  return sendText(instanceName, groupJid, text, sendOpts)
}

async function deliverWithRetry(instanceName, groupJid, content, userId) {
  let attempt = 0
  for (;;) {
    try {
      return await deliverToGroup(instanceName, groupJid, content, userId)
    } catch (err) {
      if (attempt >= MESSAGE_SEND_RETRIES || !isRetryableSendError(err)) throw err
      attempt += 1
      await wait(MESSAGE_SEND_RETRY_DELAY_MS)
    }
  }
}

function isRetryableSendError(err) {
  if (err?.code === "EVOLUTION_RATE_LIMIT") return false // não insistir em rate-limit
  if (err?.code === "VALIDATION_ERROR") return false
  return true
}

async function recordOutboundAsGroupMessage(userId, groupJid, content, providerMessageId, evolutionResp = null) {
  const group = await prisma.whatsAppGroup.findUnique({
    where: { userId_groupJid: { userId, groupJid } },
    select: { id: true },
  })
  if (!group) return

  const messageId =
    providerMessageId || `outbound-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const mediaType = content.mediaType && content.mediaType !== "none" ? content.mediaType : "text"
  const hasMedia = mediaType !== "text"
  const raw = hasMedia
    ? buildOutboundMessageRaw({
        providerMessageId: messageId,
        remoteJid: groupJid,
        evolutionResp,
        mediaBase64: stripDataUrlPrefix(content.mediaBase64),
        mediaMime: content.mediaMime,
        mediaName: content.mediaName,
      })
    : null

  await prisma.whatsAppMessage.upsert({
    where: { groupId_messageId: { groupId: group.id, messageId } },
    create: {
      userId,
      groupId: group.id,
      messageId,
      fromMe: true,
      senderName: "Você",
      type: mediaType,
      body: content.body || null,
      timestamp: new Date(),
      raw,
    },
    update: {
      body: content.body || null,
      type: mediaType,
      timestamp: new Date(),
      ...(raw ? { raw } : {}),
    },
  })
}

async function dispatchMessage({ userId, instanceName, groupJids, content, automationId = null, onProgress = null }) {
  const results = []
  let sent = 0
  let failed = 0
  for (const [index, groupJid] of groupJids.entries()) {
    const groupName = await resolveGroupName(userId, groupJid)
    try {
      const resp = await deliverWithRetry(instanceName, groupJid, content, userId)
      const providerMessageId = extractProviderId(resp)
      await prisma.outboundMessage.create({
        data: {
          userId,
          automationId,
          groupJid,
          groupName,
          body: content.body || null,
          mediaType: content.mediaType,
          status: "enviado",
          providerMessageId,
        },
      })
      await recordOutboundAsGroupMessage(userId, groupJid, content, providerMessageId, resp)
      sent += 1
      results.push({ groupJid, groupName, status: "enviado" })
    } catch (err) {
      await prisma.outboundMessage.create({
        data: {
          userId,
          automationId,
          groupJid,
          groupName,
          body: content.body || null,
          mediaType: content.mediaType,
          status: "falhou",
          error: (err?.message || "erro").slice(0, 300),
        },
      })
      failed += 1
      results.push({ groupJid, groupName, status: "falhou", error: err?.message || "erro" })
    }
    if (onProgress) await onProgress({ done: index + 1, sent, failed })
    if (index < groupJids.length - 1) await wait(sendDelayWithJitter())
  }
  return results
}

async function runSendJob(jobId, { userId, instanceName, groupJids, content, automationId = null }) {
  return enqueueUserSend(userId, async () => {
    try {
      const { valid } = await resolveMonitoredGroupJidsForSend(userId, groupJids)
      await dispatchMessage({
        userId,
        instanceName,
        groupJids: valid,
        content,
        automationId,
        onProgress: async ({ done, sent, failed }) => {
          await prisma.sendJob.update({ where: { id: jobId }, data: { done, sent, failed, total: valid.length } }).catch(() => {})
        },
      })
      await prisma.sendJob.update({ where: { id: jobId }, data: { status: "done" } }).catch(() => {})
    } catch (err) {
      await prisma.sendJob
        .update({ where: { id: jobId }, data: { status: "error", error: (err?.message || "erro").slice(0, 300) } })
        .catch(() => {})
    }
  })
}

function spParts(date) {
  const sp = new Date(date.getTime() - 3 * 3600 * 1000)
  return { y: sp.getUTCFullYear(), m: sp.getUTCMonth(), d: sp.getUTCDate(), dow: sp.getUTCDay() }
}

function spDateAt(baseDate, hh, mm) {
  const { y, m, d } = spParts(baseDate)
  return new Date(Date.UTC(y, m, d, hh + 3, mm, 0, 0))
}

function parseScheduledAt(value) {
  if (!value) return null
  const s = String(value)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return new Date(`${s}:00${SP_OFFSET}`)
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

function computeNextRun(a, from = new Date()) {
  if (a.frequency === "once") return a.scheduledAt ? new Date(a.scheduledAt) : null
  if (a.frequency === "daily" || a.frequency === "weekly") {
    if (!a.timeOfDay || !/^\d{1,2}:\d{2}$/.test(a.timeOfDay)) return null
    const [hh, mm] = a.timeOfDay.split(":").map(Number)
    let cand = spDateAt(from, hh, mm)
    const dayMs = 24 * 3600 * 1000
    if (a.frequency === "daily") {
      if (cand <= from) cand = new Date(cand.getTime() + dayMs)
      return cand
    }
    const target = Number.isInteger(a.weekday) ? a.weekday : 0
    for (let i = 0; i < 9; i += 1) {
      if (spParts(cand).dow === target && cand > from) return cand
      cand = new Date(cand.getTime() + dayMs)
    }
    return cand
  }
  return null
}

const AUTOMATION_LIST_SELECT = {
  id: true,
  cadenceId: true,
  name: true,
  status: true,
  groupJids: true,
  groupNames: true,
  templateId: true,
  body: true,
  mediaType: true,
  mediaMime: true,
  mediaName: true,
  mentionsJson: true,
  linkPreview: true,
  frequency: true,
  scheduledAt: true,
  timeOfDay: true,
  weekday: true,
  nextRunAt: true,
  lastRunAt: true,
}

const TEMPLATE_LIST_SELECT = {
  id: true,
  name: true,
  body: true,
  mediaType: true,
  mediaMime: true,
  mediaName: true,
  mentionsJson: true,
  linkPreview: true,
  updatedAt: true,
}

function automationHasStoredMedia(a) {
  const mt = a?.mediaType
  if (!(mt === "image" || mt === "video" || mt === "document")) return false
  if (Object.prototype.hasOwnProperty.call(a, "mediaBase64")) return Boolean(a.mediaBase64)
  return true
}

function templateHasStoredMedia(t) {
  const mt = t?.mediaType
  if (!(mt === "image" || mt === "video" || mt === "document")) return false
  if (Object.prototype.hasOwnProperty.call(t, "mediaBase64")) return Boolean(t.mediaBase64)
  return true
}

/** Lista/respostas leves: nunca embute mediaBase64 (vídeos estouravam o timeout do front). */
function getAutomationPayload(a, { includeMedia = false } = {}) {
  return {
    id: a.id,
    cadenceId: a.cadenceId || null,
    name: a.name,
    status: a.status,
    groupJids: a.groupJids,
    groupNames: a.groupNames,
    templateId: a.templateId,
    body: a.body,
    mediaType: a.mediaType,
    mediaMime: a.mediaMime,
    mediaName: a.mediaName,
    hasMedia: automationHasStoredMedia(a),
    mediaBase64: includeMedia ? a.mediaBase64 || null : null,
    mentionsJson: a.mentionsJson || null,
    linkPreview: a.linkPreview !== false,
    frequency: a.frequency,
    scheduledAt: a.scheduledAt?.toISOString() || null,
    timeOfDay: a.timeOfDay,
    weekday: a.weekday,
    nextRunAt: a.nextRunAt?.toISOString() || null,
    lastRunAt: a.lastRunAt?.toISOString() || null,
  }
}

function getTemplatePayload(t, { includeMedia = false } = {}) {
  return {
    id: t.id,
    name: t.name,
    body: t.body,
    mediaType: t.mediaType,
    mediaMime: t.mediaMime,
    mediaName: t.mediaName,
    hasMedia: templateHasStoredMedia(t),
    mediaBase64: includeMedia ? t.mediaBase64 || null : null,
    mentionsJson: t.mentionsJson || null,
    linkPreview: t.linkPreview !== false,
    updatedAt: t.updatedAt?.toISOString?.() || null,
  }
}

function getJobPayload(j) {
  return {
    id: j.id,
    label: j.label,
    total: j.total,
    done: j.done,
    sent: j.sent,
    failed: j.failed,
    status: j.status,
    error: j.error,
  }
}

const mentionEntrySchema = z.object({
  type: z.literal("user"),
  label: z.string().min(1),
  participantJid: z.string().optional(),
  phone: z.string().optional(),
})

const mentionsJsonSchema = z
  .object({
    mentionAll: z.boolean().optional(),
    mentions: z.array(mentionEntrySchema).max(2).optional(),
  })
  .optional()
  .nullable()

const templateBodySchema = z.object({
  name: z.string().min(1),
  body: z.string().optional(),
  mediaType: z.enum(["none", "image", "video", "document"]).optional(),
  mediaBase64: z.string().optional().nullable(),
  mediaMime: z.string().optional().nullable(),
  mediaName: z.string().optional().nullable(),
  mentionsJson: mentionsJsonSchema,
  linkPreview: z.boolean().optional(),
})

app.get("/api/messages/templates", authMiddleware, async (req, res) => {
  const rows = await prisma.messageTemplate.findMany({
    where: { userId: req.user.sub },
    orderBy: { updatedAt: "desc" },
    select: TEMPLATE_LIST_SELECT,
  })
  res.json({ templates: rows.map((t) => getTemplatePayload(t)) })
})

app.get("/api/messages/templates/:id", authMiddleware, async (req, res) => {
  const tpl = await prisma.messageTemplate.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!tpl) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })
  res.json({ template: getTemplatePayload(tpl, { includeMedia: true }) })
})

app.post("/api/messages/templates", authMiddleware, async (req, res) => {
  try {
    const parsed = templateBodySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados da mensagem inválidos." })
    const content = getMessageContent(parsed.data)
    const invalid = validateContent(content)
    if (invalid) return res.status(400).json({ error: "VALIDATION_ERROR", message: invalid })
    const tpl = await prisma.messageTemplate.create({
      data: { userId: req.user.sub, name: parsed.data.name, ...content },
    })
    return res.status(201).json({ template: getTemplatePayload(tpl) })
  } catch (err) {
    console.error("[templates/create]", err?.message || err)
    return res.status(500).json({ error: "TEMPLATE_SAVE_FAILED", message: "Não foi possível salvar a mensagem." })
  }
})

app.put("/api/messages/templates/:id", authMiddleware, async (req, res) => {
  try {
    const parsed = templateBodySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados da mensagem inválidos." })
    const existing = await prisma.messageTemplate.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })

    const bodyForContent = { ...parsed.data }
    const wantsMedia =
      bodyForContent.mediaType === "image" ||
      bodyForContent.mediaType === "video" ||
      bodyForContent.mediaType === "document"
    // Edição sem reenviar o arquivo: mantém mídia já salva (não apaga o que o cliente criou).
    if (wantsMedia && !bodyForContent.mediaBase64 && existing.mediaBase64) {
      bodyForContent.mediaBase64 = existing.mediaBase64
      bodyForContent.mediaMime = existing.mediaMime
      bodyForContent.mediaName = existing.mediaName || bodyForContent.mediaName
    }

    const content = getMessageContent(bodyForContent)
    const invalid = validateContent(content)
    if (invalid) return res.status(400).json({ error: "VALIDATION_ERROR", message: invalid })
    const tpl = await prisma.messageTemplate.update({
      where: { id: existing.id },
      data: { name: parsed.data.name, ...content },
    })
    return res.json({ template: getTemplatePayload(tpl) })
  } catch (err) {
    console.error("[templates/update]", err?.message || err)
    return res.status(500).json({ error: "TEMPLATE_SAVE_FAILED", message: "Não foi possível salvar a mensagem." })
  }
})

app.delete("/api/messages/templates/:id", authMiddleware, async (req, res) => {
  const existing = await prisma.messageTemplate.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })
  await prisma.messageTemplate.delete({ where: { id: existing.id } })
  res.json({ ok: true })
})

app.post("/api/messages/send", authMiddleware, async (req, res) => {
  try {
    const schema = z.object({
      groupIds: z.array(z.string()).min(1),
      templateId: z.string().optional(),
      body: z.string().optional(),
      mediaType: z.enum(["none", "image", "video", "audio", "document"]).optional(),
      mediaBase64: z.string().optional().nullable(),
      mediaMime: z.string().optional().nullable(),
      mediaName: z.string().optional().nullable(),
      mentionsJson: mentionsJsonSchema,
      linkPreview: z.boolean().optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Payload inválido." })

    const conn = await getUserWhatsAppConnection(req.user.sub)
    if (!conn.connected) {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: "Conecte o WhatsApp antes de enviar." })
    }

    const content = await resolveContentFromBody(req.user.sub, parsed.data)
    const invalid = validateContent(content)
    if (invalid) return res.status(400).json({ error: "VALIDATION_ERROR", message: invalid })

    const { valid: monitoredGroupIds } = await resolveMonitoredGroupJidsForSend(req.user.sub, parsed.data.groupIds)

    const job = await prisma.sendJob.create({
      data: { userId: req.user.sub, label: "Envio imediato", total: monitoredGroupIds.length },
    })
    void runSendJob(job.id, {
      userId: req.user.sub,
      instanceName: conn.instanceName,
      groupJids: monitoredGroupIds,
      content,
    })
    return res.status(202).json({ job: getJobPayload(job) })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message })
    }
    if (err?.code === "TEMPLATE_NOT_FOUND") {
      return res.status(404).json({ error: "TEMPLATE_NOT_FOUND", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.get("/api/messages/jobs/:id", authMiddleware, async (req, res) => {
  const job = await prisma.sendJob.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!job) return res.status(404).json({ error: "NOT_FOUND", message: "Job não encontrado." })
  res.json({ job: getJobPayload(job) })
})

app.get("/api/messages/history", authMiddleware, async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50))
  const offset = Math.max(0, Number(req.query.offset) || 0)
  const where = { userId: req.user.sub }
  if (req.query.status && ["enviado", "entregue", "lido", "falhou"].includes(req.query.status)) {
    where.status = req.query.status
  }
  if (req.query.group) {
    where.groupName = { contains: String(req.query.group), mode: "insensitive" }
  }
  const [rows, total] = await Promise.all([
    prisma.outboundMessage.findMany({ where, orderBy: { sentAt: "desc" }, take: limit, skip: offset }),
    prisma.outboundMessage.count({ where }),
  ])
  res.json({
    total,
    limit,
    offset,
    source: "platform_outbound",
    items: rows.map((m) => ({
      id: m.id,
      group: m.groupName,
      body: m.body,
      mediaType: m.mediaType,
      status: m.status,
      error: m.error,
      sentAt: m.sentAt.toISOString(),
    })),
  })
})

app.get("/api/messages/activity", authMiddleware, async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40))
    const groups = await prisma.whatsAppGroup.findMany({
      where: { userId: req.user.sub, status: "ativo" },
      select: { id: true, groupJid: true, name: true },
    })
    const now = new Date()
    const { start, end, retentionDays } = retentionRange(now)
    const { messages, importedCount, outboundCount } = await loadUnifiedMessages(
      req.user.sub,
      groups,
      start,
      end,
    )
    const nameByGroupId = new Map(groups.map((g) => [g.id, g.name]))
    const items = [...messages]
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(0, limit)
      .map((m) => ({
        id: m.id,
        group: nameByGroupId.get(m.groupId) || "Grupo",
        body: m.body || "",
        fromMe: Boolean(m.fromMe),
        senderName: m.senderName || (m.fromMe ? "Você" : "Membro"),
        isPlatformOutbound: String(m.id).startsWith("outbound-"),
        sentAt: new Date(m.timestamp).toISOString(),
      }))
    res.json({
      items,
      meta: buildMetricsMeta({ messages, importedCount, outboundCount, start, end, retentionDays }),
    })
  } catch (err) {
    console.error("[messages/activity]", err)
    res.status(500).json({ error: "ACTIVITY_FAILED", message: err?.message || "Falha ao carregar atividade." })
  }
})

app.get("/api/automations", authMiddleware, async (req, res) => {
  const rows = await prisma.automation.findMany({
    where: { userId: req.user.sub },
    orderBy: { createdAt: "desc" },
    select: AUTOMATION_LIST_SELECT,
  })
  res.json({ automations: rows.map((a) => getAutomationPayload(a)) })
})

app.get("/api/automations/:id", authMiddleware, async (req, res) => {
  const existing = await prisma.automation.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Automação não encontrada." })
  res.json({ automation: getAutomationPayload(existing, { includeMedia: true }) })
})

app.post("/api/automations", authMiddleware, async (req, res) => {
  try {
    const schema = z.object({
      name: z.string().min(1),
      groupIds: z.array(z.string()).min(1),
      templateId: z.string().optional(),
      body: z.string().optional(),
      mediaType: z.enum(["none", "image", "video", "document"]).optional(),
      mediaBase64: z.string().optional().nullable(),
      mediaMime: z.string().optional().nullable(),
      mediaName: z.string().optional().nullable(),
      mentionsJson: mentionsJsonSchema,
      linkPreview: z.boolean().optional(),
      frequency: z.enum(["now", "once", "daily", "weekly"]),
      scheduledAt: z.string().optional().nullable(),
      timeOfDay: z.string().optional().nullable(),
      weekday: z.number().int().min(0).max(6).optional().nullable(),
      cadenceId: z.string().optional().nullable(),
      status: z.enum(["ativa", "pausada"]).optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados da automação inválidos." })

    const conn = await getUserWhatsAppConnection(req.user.sub)
    const content = await resolveContentFromBody(req.user.sub, parsed.data)
    const invalid = validateContent(content)
    if (invalid) return res.status(400).json({ error: "VALIDATION_ERROR", message: invalid })

    const { valid: monitoredGroupIds, invalid: invalidGroupIds } = await resolveMonitoredGroupJidsForSend(
      req.user.sub,
      parsed.data.groupIds,
    )
    if (!monitoredGroupIds.length) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Selecione ao menos um grupo monitorado e ativo.",
        invalidGroupIds,
      })
    }

    let cadenceId = null
    if (parsed.data.cadenceId) {
      const cad = await prisma.cadence.findFirst({ where: { id: parsed.data.cadenceId, userId: req.user.sub }, select: { id: true } })
      cadenceId = cad?.id || null
    }

    const groupNames = []
    for (const jid of monitoredGroupIds) groupNames.push(await resolveGroupName(req.user.sub, jid))

    const scheduledAt = parsed.data.frequency === "once" ? parseScheduledAt(parsed.data.scheduledAt) : null
    if (parsed.data.frequency === "once" && !scheduledAt) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe data e hora válidas para o agendamento único." })
    }
    if ((parsed.data.frequency === "daily" || parsed.data.frequency === "weekly") && !parsed.data.timeOfDay) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe o horário do disparo." })
    }

    if (parsed.data.frequency === "now") {
      if (!conn.connected) {
        return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: "Conecte o WhatsApp antes de enviar." })
      }
      const created = await prisma.automation.create({
        data: {
          userId: req.user.sub,
          cadenceId,
          name: parsed.data.name,
          status: "concluida",
          groupJids: monitoredGroupIds,
          groupNames,
          templateId: parsed.data.templateId || null,
          ...content,
          frequency: "now",
          lastRunAt: new Date(),
        },
      })
      const job = await prisma.sendJob.create({
        data: { userId: req.user.sub, label: parsed.data.name, total: monitoredGroupIds.length },
      })
      void runSendJob(job.id, {
        userId: req.user.sub,
        instanceName: conn.instanceName,
        groupJids: monitoredGroupIds,
        content,
        automationId: created.id,
      })
      return res.status(202).json({
        automation: getAutomationPayload(created),
        job: getJobPayload(job),
        meta: invalidGroupIds.length ? { skippedGroups: invalidGroupIds.length } : undefined,
      })
    }

    const draft = {
      frequency: parsed.data.frequency,
      scheduledAt,
      timeOfDay: parsed.data.timeOfDay || null,
      weekday: Number.isInteger(parsed.data.weekday) ? parsed.data.weekday : null,
    }
    const nextRunAt = computeNextRun(draft)

    const created = await prisma.automation.create({
      data: {
        userId: req.user.sub,
        cadenceId,
        name: parsed.data.name,
        status: parsed.data.status === "pausada" ? "pausada" : "ativa",
        groupJids: monitoredGroupIds,
        groupNames,
        templateId: parsed.data.templateId || null,
        ...content,
        frequency: parsed.data.frequency,
        scheduledAt,
        timeOfDay: draft.timeOfDay,
        weekday: draft.weekday,
        nextRunAt,
      },
    })
    return res.status(201).json({
      automation: getAutomationPayload(created),
      meta: invalidGroupIds.length ? { skippedGroups: invalidGroupIds.length } : undefined,
    })
  } catch (err) {
    if (err?.code === "WHATSAPP_NOT_CONNECTED") {
      return res.status(409).json({ error: "WHATSAPP_NOT_CONNECTED", message: err.message })
    }
    if (err?.code === "TEMPLATE_NOT_FOUND") {
      return res.status(404).json({ error: "TEMPLATE_NOT_FOUND", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.patch("/api/automations/:id", authMiddleware, async (req, res) => {
  const existing = await prisma.automation.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Automação não encontrada." })

  const schema = z.object({ status: z.enum(["ativa", "pausada"]).optional() })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

  const data = {}
  if (parsed.data.status) {
    data.status = parsed.data.status
    if (parsed.data.status === "ativa" && existing.frequency !== "once") {
      data.nextRunAt = computeNextRun(existing)
    }
  }
  const updated = await prisma.automation.update({ where: { id: existing.id }, data })
  res.json({ automation: getAutomationPayload(updated) })
})

app.put("/api/automations/:id", authMiddleware, async (req, res) => {
  try {
    const existing = await prisma.automation.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Automação não encontrada." })

    const schema = z.object({
      name: z.string().min(1),
      groupIds: z.array(z.string()).min(1),
      templateId: z.string().optional(),
      body: z.string().optional(),
      mediaType: z.enum(["none", "image", "video", "document"]).optional(),
      mediaBase64: z.string().optional().nullable(),
      mediaMime: z.string().optional().nullable(),
      mediaName: z.string().optional().nullable(),
      mentionsJson: mentionsJsonSchema,
      linkPreview: z.boolean().optional(),
      frequency: z.enum(["once", "daily", "weekly"]),
      scheduledAt: z.string().optional().nullable(),
      timeOfDay: z.string().optional().nullable(),
      weekday: z.number().int().min(0).max(6).optional().nullable(),
      status: z.enum(["ativa", "pausada"]).optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados da automação inválidos." })

    const bodyForContent = { ...parsed.data }
    const hasNewMedia =
      bodyForContent.mediaType === "image" ||
      bodyForContent.mediaType === "video" ||
      bodyForContent.mediaType === "document"
    if (!bodyForContent.templateId && hasNewMedia && !bodyForContent.mediaBase64 && existing.mediaBase64) {
      bodyForContent.mediaBase64 = existing.mediaBase64
      bodyForContent.mediaMime = existing.mediaMime
      bodyForContent.mediaName = existing.mediaName || bodyForContent.mediaName
    }

    const content = await resolveContentFromBody(req.user.sub, bodyForContent)
    const invalid = validateContent(content)
    if (invalid) return res.status(400).json({ error: "VALIDATION_ERROR", message: invalid })

    const groupNames = []
    const { valid: monitoredGroupIds, invalid: invalidGroupIds } = await resolveMonitoredGroupJidsForSend(
      req.user.sub,
      parsed.data.groupIds,
    )
    if (!monitoredGroupIds.length) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Selecione ao menos um grupo monitorado e ativo.",
        invalidGroupIds,
      })
    }
    for (const jid of monitoredGroupIds) groupNames.push(await resolveGroupName(req.user.sub, jid))

    const scheduledAt = parsed.data.frequency === "once" ? parseScheduledAt(parsed.data.scheduledAt) : null
    if (parsed.data.frequency === "once" && !scheduledAt) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe data e hora válidas para o agendamento único." })
    }
    if ((parsed.data.frequency === "daily" || parsed.data.frequency === "weekly") && !parsed.data.timeOfDay) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe o horário do disparo." })
    }

    const draft = {
      frequency: parsed.data.frequency,
      scheduledAt,
      timeOfDay: parsed.data.timeOfDay || null,
      weekday: Number.isInteger(parsed.data.weekday) ? parsed.data.weekday : null,
    }

    const updated = await prisma.automation.update({
      where: { id: existing.id },
      data: {
        name: parsed.data.name,
        status: parsed.data.status === "pausada" ? "pausada" : "ativa",
        groupJids: monitoredGroupIds,
        groupNames,
        templateId: parsed.data.templateId || null,
        ...content,
        frequency: parsed.data.frequency,
        scheduledAt,
        timeOfDay: draft.timeOfDay,
        weekday: draft.weekday,
        nextRunAt: computeNextRun(draft),
      },
    })
    return res.json({ automation: getAutomationPayload(updated) })
  } catch (err) {
    if (err?.code === "TEMPLATE_NOT_FOUND") {
      return res.status(404).json({ error: "TEMPLATE_NOT_FOUND", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.delete("/api/automations/:id", authMiddleware, async (req, res) => {
  const existing = await prisma.automation.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Automação não encontrada." })
  await prisma.automation.delete({ where: { id: existing.id } })
  res.json({ ok: true })
})

// ===================== Cadências (agrupam automações) =====================

function getCadencePayload(c) {
  return { id: c.id, name: c.name, status: c.status || "pausada" }
}

async function syncLegacyCadenceStatus() {
  const activeByCadence = await prisma.automation.groupBy({
    by: ["cadenceId"],
    where: { status: "ativa", cadenceId: { not: null } },
  })
  for (const row of activeByCadence) {
    if (!row.cadenceId) continue
    await prisma.cadence.updateMany({
      where: { id: row.cadenceId, status: "pausada" },
      data: { status: "ativa" },
    })
  }
}

app.get("/api/cadences", authMiddleware, async (req, res) => {
  const rows = await prisma.cadence.findMany({ where: { userId: req.user.sub }, orderBy: { createdAt: "asc" } })
  res.json({ cadences: rows.map(getCadencePayload) })
})

app.post("/api/cadences", authMiddleware, async (req, res) => {
  const schema = z.object({ name: z.string().min(1) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe um nome para a cadência." })
  const c = await prisma.cadence.create({ data: { userId: req.user.sub, name: parsed.data.name.trim() } })
  res.status(201).json({ cadence: getCadencePayload(c) })
})

app.patch("/api/cadences/:id", authMiddleware, async (req, res) => {
  const existing = await prisma.cadence.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Cadência não encontrada." })
  const schema = z.object({ name: z.string().min(1) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe um nome válido." })
  const c = await prisma.cadence.update({ where: { id: existing.id }, data: { name: parsed.data.name.trim() } })
  res.json({ cadence: getCadencePayload(c) })
})

app.delete("/api/cadences/:id", authMiddleware, async (req, res) => {
  const existing = await prisma.cadence.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Cadência não encontrada." })
  await prisma.automation.updateMany({ where: { userId: req.user.sub, cadenceId: existing.id }, data: { cadenceId: null } })
  await prisma.cadence.delete({ where: { id: existing.id } })
  res.json({ ok: true })
})

app.post("/api/cadences/:id/automations", authMiddleware, async (req, res) => {
  const existing = await prisma.cadence.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Cadência não encontrada." })
  const schema = z.object({ automationIds: z.array(z.string()) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Lista de automações inválida." })

  // Remove as que não estão mais na lista e adiciona as novas (somente do próprio usuário)
  await prisma.automation.updateMany({
    where: { userId: req.user.sub, cadenceId: existing.id, id: { notIn: parsed.data.automationIds } },
    data: { cadenceId: null },
  })
  if (parsed.data.automationIds.length) {
    await prisma.automation.updateMany({
      where: { userId: req.user.sub, id: { in: parsed.data.automationIds } },
      data: { cadenceId: existing.id },
    })
  }
  const automations = await prisma.automation.findMany({
    where: { userId: req.user.sub },
    orderBy: { createdAt: "desc" },
    select: AUTOMATION_LIST_SELECT,
  })
  res.json({ automations: automations.map((a) => getAutomationPayload(a)) })
})

app.post("/api/cadences/:id/status", authMiddleware, async (req, res) => {
  const existing = await prisma.cadence.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Cadência não encontrada." })
  const schema = z.object({ status: z.enum(["ativa", "pausada"]) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Status inválido." })

  const updatedCadence = await prisma.cadence.update({
    where: { id: existing.id },
    data: { status: parsed.data.status },
  })

  const members = await prisma.automation.findMany({
    where: { userId: req.user.sub, cadenceId: existing.id, frequency: { not: "now" }, status: { not: "concluida" } },
  })
  for (const a of members) {
    const data = { status: parsed.data.status }
    if (parsed.data.status === "ativa" && a.frequency !== "once") data.nextRunAt = computeNextRun(a)
    await prisma.automation.update({ where: { id: a.id }, data })
  }
  const automations = await prisma.automation.findMany({
    where: { userId: req.user.sub },
    orderBy: { createdAt: "desc" },
    select: AUTOMATION_LIST_SELECT,
  })
  res.json({ cadence: getCadencePayload(updatedCadence), automations: automations.map((a) => getAutomationPayload(a)) })
})

async function processDueAutomations() {
  const now = new Date()
  const due = await prisma.automation.findMany({
    where: { status: "ativa", nextRunAt: { lte: now } },
    take: SCHEDULER_MAX_AUTOMATIONS_PER_TICK,
    orderBy: { nextRunAt: "asc" },
  })

  const cadenceIds = [...new Set(due.map((a) => a.cadenceId).filter(Boolean))]
  const pausedCadenceIds = new Set(
    cadenceIds.length
      ? (await prisma.cadence.findMany({ where: { id: { in: cadenceIds }, status: "pausada" }, select: { id: true } })).map(
          (c) => c.id,
        )
      : [],
  )

  const catchupMs = SCHEDULER_CATCHUP_HOURS * 3600 * 1000

  for (const a of due) {
    if (a.cadenceId && pausedCadenceIds.has(a.cadenceId)) continue
    if (schedulerLock.has(a.id)) continue
    schedulerLock.add(a.id)
    try {
      if (a.nextRunAt && now.getTime() - new Date(a.nextRunAt).getTime() > catchupMs) {
        console.warn("[scheduler] pulando disparo atrasado:", a.id)
        if (a.frequency === "once") {
          await prisma.automation.updateMany({
            where: { id: a.id, status: "ativa" },
            data: { status: "concluida", lastRunAt: now },
          })
        }
        continue
      }

      const next = a.frequency === "once" ? null : computeNextRun(a, new Date(now.getTime() + 60000))
      const newStatus = a.frequency === "once" ? "concluida" : "ativa"
      const claim = await prisma.automation.updateMany({
        where: { id: a.id, status: "ativa", nextRunAt: { lte: now } },
        data: { nextRunAt: next, lastRunAt: now, status: newStatus },
      })
      if (claim.count === 0) continue

      const conn = await prisma.whatsAppConnection.findUnique({ where: { userId: a.userId } })
      if (!conn?.instanceName || !conn.connected) continue

      const { valid } = await resolveMonitoredGroupJidsForSend(a.userId, a.groupJids).catch((err) => {
        console.warn("[scheduler] grupos inválidos:", a.id, err?.message || err)
        return { valid: [] }
      })
      if (!valid.length) {
        console.warn("[scheduler] automação sem grupos monitorados:", a.id)
        continue
      }

      await enqueueUserSend(a.userId, () =>
        dispatchMessage({
          userId: a.userId,
          instanceName: conn.instanceName,
          groupJids: valid,
          content: getMessageContent(a),
          automationId: a.id,
        }),
      )
    } catch (err) {
      console.error("[scheduler]", a.id, err?.message || err)
    } finally {
      schedulerLock.delete(a.id)
    }
  }
}

function toInstanceName(userId) {
  const prefix = process.env.EVOLUTION_INSTANCE_PREFIX || "vesto"
  return `${prefix}-${userId}`.replace(/[^a-zA-Z0-9-_]/g, "")
}

const NUMBER_CONFLICT_STATUS = "NUMBER_CONFLICT"

/** Pairing code efêmero (não grava no banco; não afeta outras contas). */
const PAIRING_CODE_TTL_MS = 4 * 60 * 1000
const pairingCodeByUserId = new Map()

function setPairingCodeCache(userId, pairingCode, phone) {
  if (!userId || !pairingCode) {
    pairingCodeByUserId.delete(userId)
    return
  }
  pairingCodeByUserId.set(userId, {
    code: String(pairingCode).trim().toUpperCase(),
    phone: phone ? String(phone) : null,
    expiresAt: Date.now() + PAIRING_CODE_TTL_MS,
  })
}

function clearPairingCodeCache(userId) {
  if (userId) pairingCodeByUserId.delete(userId)
}

function getPairingCodeCache(userId) {
  if (!userId) return null
  const entry = pairingCodeByUserId.get(userId)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    pairingCodeByUserId.delete(userId)
    return null
  }
  return entry
}

function formatConnectionPayload(conn, groupsCount = 0) {
  const phoneDigits = phoneDigitsFromValue(conn?.phone)
  const pairing = conn?.connected ? null : getPairingCodeCache(conn?.userId)
  if (conn?.connected) clearPairingCodeCache(conn.userId)
  return appendSyncHealthPayload(conn, {
    connected: conn?.connected || false,
    qr: conn?.qrCode || null,
    pairingCode: pairing?.code || null,
    pairingPhone: pairing?.phone || null,
    lastSync: conn?.lastSync?.toISOString() || null,
    status: conn?.status || "DISCONNECTED",
    phone: conn?.phone || null,
    phoneFormatted: phoneDigits ? formatPhoneBr(phoneDigits) : null,
    numberConflict: conn?.status === NUMBER_CONFLICT_STATUS,
    instanceName: conn?.instanceName || null,
    sync: getSyncPayload(conn, groupsCount),
    import: getImportPayload(conn),
  })
}

function scheduleCrmBackfillAfterRecovery(userId, instanceName, reason = "recovery", opts = {}) {
  if (!userId || !instanceName) return
  console.log(`[sync-health] scheduling CRM backfill for ${instanceName} (${reason})`)
  setTimeout(() => {
    const crmSync = require("./lib/crmSync")
    const { syncSingleChat, extractIndividualChats } = crmSync
    if (typeof syncSingleChat !== "function") {
      console.error(
        `[sync-health] FATAL: crmSync.syncSingleChat missing — backfill morto. keys=${JSON.stringify(Object.keys(crmSync || {}))}`,
      )
      return
    }
    const deps = {
      ...getCrmDeps(),
      syncSingleChat,
      extractIndividualChats,
    }
    void heavyCrmJobSemaphore.run(async () => {
      const { resolveLidPhonesFromChats, reidentifyContactsFromMessages } = require("./lib/crmProfile")
      const { unifyLidPhoneDuplicates, archiveMassGreetingLidGhosts } = require("./lib/crmContactMerge")
      // 1) Limpeza local primeiro (barata, sem Evolution) — some "Buscando número" rápido.
      try {
        const ghosts = await archiveMassGreetingLidGhosts(prisma, { userId, minCopies: 5 }).catch(() => null)
        const unify = await unifyLidPhoneDuplicates(prisma, {
          userIds: [userId],
          limit: 200,
          archiveGhosts: true,
        }).catch(() => null)
        if ((ghosts?.archived || 0) + (unify?.merged || 0) + (unify?.archived || 0) > 0) {
          console.log(
            `[sync-health] cleanup pós-reconnect ${instanceName}: greetingArchived=${ghosts?.archived || 0} merged=${unify?.merged || 0} archived=${unify?.archived || 0}`,
          )
        }
      } catch (err) {
        console.warn("[sync-health] unify pós-reconnect:", err?.message || err)
      }
      // 2) Só resolve LID/phone na Evolution se o store já tiver chats.
      let storeReady = false
      try {
        const { findChats } = require("./lib/evolution")
        const probe = await findChats(instanceName, { limit: 5 })
        const list = Array.isArray(probe) ? probe : probe?.records || probe?.chats || probe?.data || []
        storeReady = Array.isArray(list) && list.length > 0
      } catch {
        storeReady = false
      }
      if (storeReady) {
        try {
          const lid = await resolveLidPhonesFromChats(deps, { userId, instanceName })
          if (lid?.resolved) {
            console.log(`[sync-health] lid phones resolved ${instanceName}: ${lid.resolved}`)
          }
          await reidentifyContactsFromMessages(deps, userId).catch(() => 0)
          await unifyLidPhoneDuplicates(prisma, {
            userIds: [userId],
            limit: 120,
            archiveGhosts: true,
          }).catch(() => null)
        } catch (err) {
          console.warn("[sync-health] resolveLidPhones:", err?.message || err)
        }
      } else {
        console.warn(`[sync-health] skip evo resolve ${instanceName}: store ainda vazio`)
      }
      // 3) Backfill leve (pula sozinho se empty_store).
      // extraTargets: sampleJid do chat_activity (lead novo sob @lid que ainda não existe no CRM).
      const recoveryRunStart = new Date()
      const backfill = await backfillRecentCrmAfterRecovery(deps, {
        userId,
        instanceName,
        mode: reason === "connection-update" ? "reconnect" : "default",
        extraTargets: opts.extraTargets || opts.priorityJids || [],
      })
      // NÃO dispara startCrmSync(all) em todo reconnect.
      if (backfill && (backfill.imported != null || backfill.skipped)) {
        console.log(
          `[sync-health] backfill pós-reconnect ${instanceName}: imported=${backfill.imported ?? 0} chats=${backfill.chatsTried || backfill.chats || 0} skipped=${backfill.skipped || false} reason=${backfill.reason || ""}`,
        )
      }
      // SDR Vesto: trata só o que ESTA rodada importou (conversa nova → SDR; existente → só registra + alerta).
      try {
        const { postProcessRecoveredMessages } = require("./lib/crmAiSdrRecovery")
        await postProcessRecoveredMessages(deps, { userId, runStart: recoveryRunStart, reason })
      } catch (err) {
        console.warn("[ai-sdr] recovery pós-reconnect:", err?.message || err)
      }
      // Replay Meta ConversationStarted só com 1ª inbound real no CRM (janela 7d). Não inventa.
      // Cobertura: max(48h, desde lastWebhookAt-2h) pra pegar o buraco do zombie no reconnect.
      try {
        const { replayConversationStartedGap } = require("./lib/metaConversions")
        const connRow = await prisma.whatsAppConnection
          .findUnique({
            where: { userId },
            select: { lastWebhookAt: true },
          })
          .catch(() => null)
        const fortyEightH = new Date(Date.now() - 48 * 60 * 60 * 1000)
        const fromWebhook = connRow?.lastWebhookAt
          ? new Date(new Date(connRow.lastWebhookAt).getTime() - 2 * 60 * 60 * 1000)
          : null
        const since =
          fromWebhook && fromWebhook.getTime() < fortyEightH.getTime() ? fromWebhook : fortyEightH
        const replay = await replayConversationStartedGap(prisma, {
          userId,
          since,
          dryRun: false,
          limit: 500,
        })
        console.warn(
          JSON.stringify({
            tag: "meta-replay",
            reason,
            instanceName,
            since: since.toISOString(),
            lastWebhookAt: connRow?.lastWebhookAt?.toISOString?.() || null,
            backfillImported: backfill?.importedTotal ?? null,
            candidates: replay?.candidates ?? 0,
            sent: replay?.sent ?? 0,
            skipped: replay?.skipped ?? 0,
            withAds: replay?.withAdsAttribution ?? 0,
            withoutAds: replay?.withoutAdsAttribution ?? 0,
          }),
        )
      } catch (err) {
        console.warn("[meta-replay] after backfill:", err?.message || err)
      }
    }).catch((err) => console.error("[sync-health] backfill:", err?.message || err))
  }, 2500)
}

/**
 * Mesmo número WhatsApp em 2+ instâncias Evolution → eventos/inbox se misturam
 * entre contas (mesmo de empresas diferentes). Exclusividade é GLOBAL.
 */
async function findPhoneConflicts(userId, phoneDigits) {
  if (!phoneDigits) return []

  const connections = await prisma.whatsAppConnection.findMany({
    where: {
      userId: { not: userId },
      OR: [{ phoneDigits }, { phone: { not: null } }],
    },
    select: {
      userId: true,
      phone: true,
      phoneDigits: true,
      instanceName: true,
      connected: true,
      evolutionHost: true,
      user: { select: { name: true, email: true } },
    },
  })

  return connections
    .filter((c) => (c.phoneDigits || phoneDigitsFromValue(c.phone)) === phoneDigits)
    .map((c) => ({
      userId: c.userId,
      phone: c.phone,
      phoneDigits: c.phoneDigits || phoneDigitsFromValue(c.phone),
      instanceName: c.instanceName,
      connected: c.connected,
      evolutionHost: c.evolutionHost,
      ownerName: c.user?.name || c.userId,
      ownerEmail: c.user?.email || null,
    }))
}

/** Encerra sessão Evolution + limpa phone de outra conta (sessão contaminada/stale). */
async function purgeConflictingConnection(other, { reason } = {}) {
  if (!other?.instanceName) return
  console.error(
    `[whatsapp] limpando ${other.instanceName} (${other.ownerName}): número compartilhado` +
      (reason ? ` — ${reason}` : ""),
  )
  // Sem logout Evolution automático (guarda): só limpa CRM. Admin pode logout manual depois.
  console.warn(
    `[whatsapp] skip evo logout em conflito ${other.instanceName} — política auto_logout_forbidden`,
  )
  const conn = await prisma.whatsAppConnection.update({
    where: { userId: other.userId },
    data: {
      connected: false,
      status: "DISCONNECTED",
      qrCode: null,
      ...clearConnectionPhoneData(),
      lastSync: new Date(),
    },
  })
  emitWhatsAppToUser(other.userId, "whatsapp:status", formatConnectionPayload(conn))
}

/**
 * Garante 1 número = 1 conta no CRM:
 * - outras contas desconectadas com o mesmo phone → logout + limpa phone (anti-revival)
 * - outra conta AINDA conectada → derruba ESTA conexão (NUMBER_CONFLICT)
 */
async function enforceOrgNumberConflict({ userId, instanceName, phone }) {
  const phoneDigits = phoneDigitsFromValue(phone)
  if (!phoneDigits) return null

  const conflicts = await findPhoneConflicts(userId, phoneDigits)
  if (!conflicts.length) return null

  const live = conflicts.filter((c) => c.connected)
  const stale = conflicts.filter((c) => !c.connected)

  for (const other of stale) {
    await purgeConflictingConnection(other, { reason: "sessão stale com mesmo número" })
  }

  if (!live.length) return null

  const conflict = live[0]
  console.error(
    `[whatsapp] número ${phoneDigits} já conectado em ${conflict.ownerName} (${conflict.instanceName}); ` +
      `derrubando ${instanceName} para não espelhar a inbox.`,
  )

  console.warn(
    `[whatsapp] skip evo logout NUMBER_CONFLICT ${instanceName} — política auto_logout_forbidden`,
  )

  const conn = await prisma.whatsAppConnection.update({
    where: { userId },
    data: {
      connected: false,
      status: NUMBER_CONFLICT_STATUS,
      qrCode: null,
      ...clearConnectionPhoneData(),
      lastSync: new Date(),
    },
  })

  emitWhatsAppToUser(userId, "whatsapp:status", formatConnectionPayload(conn))
  emitWhatsAppToUser(userId, "whatsapp:error", {
    code: NUMBER_CONFLICT_STATUS,
    message:
      `Este WhatsApp (${formatPhoneBr(phoneDigits)}) já está conectado na conta de ${conflict.ownerName}. ` +
      `Desconecte lá primeiro e use um número exclusivo — caso contrário as conversas se misturam.`,
  })

  return { conn, conflict }
}

function buildEvolutionWebhookUrl() {
  const explicit = process.env.EVOLUTION_WEBHOOK_URL?.trim()
  if (explicit) return explicit

  const publicUrl = process.env.BACKEND_PUBLIC_URL?.trim()?.replace(/\/+$/, "")
  if (!publicUrl) return undefined

  const base = `${publicUrl}/api/evolution/webhook`
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET?.trim()
  return secret ? `${base}?secret=${encodeURIComponent(secret)}` : base
}

function getWebhookEvent(body) {
  const raw = body?.event || body?.type || body?.data?.event || ""
  return String(raw)
    .trim()
    .toUpperCase()
    .replace(/[.\-]/g, "_")
}

function getWebhookInstanceName(body) {
  const candidate =
    body?.instance ||
    body?.data?.instanceName ||
    body?.data?.instance?.instanceName ||
    body?.data?.instance?.name ||
    body?.instanceName ||
    null
  if (typeof candidate === "string") return candidate
  if (candidate && typeof candidate === "object") {
    return candidate.instanceName || candidate.name || null
  }
  return null
}

function getWebhookPayload(body) {
  return body?.data || body
}

async function updateConnectionFromWebhook(instanceName, body) {
  const existing = await prisma.whatsAppConnection.findUnique({ where: { instanceName } })
  if (!existing) return null
  bindInstanceHost(instanceName, existing.evolutionHost || "primary")

  const payload = getWebhookPayload(body)
  let connected = pickConnected(payload) || pickConnected(body)
  const qr = (await resolveQrForStorage(payload)) || (await resolveQrForStorage(body)) || existing.qrCode
  const nextStatus = pickStatus(payload) || pickStatus(body)
  const status = nextStatus && nextStatus !== "unknown" ? nextStatus.toUpperCase() : existing.status
  let phone = pickPhone(payload) || pickPhone(body)

  // Histerese: 1º close/connecting após open NÃO derruba CRM nem dispara keep-alive restart.
  // Sem isso, webhook transitório (comum pós-deploy) reinicia a sessão do cliente.
  let deferredDisconnect = false
  if (!connected && existing.connected) {
    const streak = bumpProbeFailStreak(existing.userId, "notOpen")
    if (streak.notOpen < PROBE_FAIL_STREAK) {
      deferredDisconnect = true
      connected = true
      console.warn(
        `[whatsapp] webhook defer disconnect ${instanceName} (${streak.notOpen}/${PROBE_FAIL_STREAK}) status=${status}`,
      )
    } else {
      clearProbeFailStreak(existing.userId)
    }
  } else if (connected) {
    clearProbeFailStreak(existing.userId)
  }

  // O evento de conexão não traz o número. Sem isso a tela fica “conectada” sem telefone.
  if (connected && !phone && !existing.phone) {
    const info = await fetchInstanceInfo(instanceName).catch((err) => {
      console.warn("[whatsapp] fetchInstanceInfo:", err?.message || err)
      return null
    })
    phone = pickPhone(info)
  }

  // Em defer / connected sem número novo: não sobrescrever phone com null.
  let phoneData = {}
  if (connected) {
    if (phone) phoneData = connectionPhoneData(String(phone))
    else if (!existing.phone) phoneData = {}
    // senão mantém phone atual (não manda phone:null)
  } else if (!deferredDisconnect) {
    phoneData = clearConnectionPhoneData()
  }

  if (connected && phoneData.phone) {
    const enforcedEarly = await enforceOrgNumberConflict({
      userId: existing.userId,
      instanceName,
      phone: phoneData.phone,
    })
    if (enforcedEarly) return enforcedEarly.conn
  }

  let conn
  try {
    conn = await prisma.whatsAppConnection.update({
      where: { instanceName },
      data: {
        connected,
        // Mantém status reportado (CLOSE/CONNECTING) mesmo em defer — visibilidade sem derrubar.
        status: deferredDisconnect && status ? status : status,
        qrCode: connected && !deferredDisconnect ? null : qr,
        ...phoneData,
        lastSync: new Date(),
      },
    })
  } catch (err) {
    if (err?.code === "P2002" && connected) {
      const enforced = await enforceOrgNumberConflict({
        userId: existing.userId,
        instanceName,
        phone: phoneData.phone,
      })
      if (enforced) return enforced.conn
    }
    throw err
  }

  if (connected) {
    const enforced = await enforceOrgNumberConflict({
      userId: conn.userId,
      instanceName,
      phone: conn.phone,
    })
    if (enforced) conn = enforced.conn
  }

  if (conn.connected) clearReconcileFailStreak(instanceName)
  emitWhatsAppToUser(conn.userId, "whatsapp:status", formatConnectionPayload(conn))
  if (conn.qrCode) emitWhatsAppToUser(conn.userId, "whatsapp:qr", { qr: conn.qrCode })
  return conn
}

async function updateGroupsFromWebhook(instanceName, body) {
  const conn = await prisma.whatsAppConnection.findUnique({ where: { instanceName } })
  if (!conn) return 0

  const eventGroups = normalizeEvolutionGroups(getWebhookPayload(body))
    .map((g) => mapEvolutionGroup(g, instanceName))
    .filter((g) => g.groupJid)

  let saved = 0
  for (const group of eventGroups) {
    if (!isPlausibleWhatsAppGroup(group)) continue
    await upsertDiscoveredGroup(conn.userId, group)
    saved += 1
  }

  const cleanedGhosts = await cleanupGhostGroups(prisma, conn.userId)

  if (saved || cleanedGhosts) {
    const visibleCount = (await readCachedGroups(conn.userId)).length
    const updatedConn = await updateConnectionSync(conn.userId, {
      groupSyncStatus: "READY",
      groupSyncProgress: 100,
      groupSyncMessage: `${visibleCount} grupo(s) visíveis${saved ? ` · ${saved} evento(s) processado(s)` : ""}${cleanedGhosts ? ` · ${cleanedGhosts} fantasma(s) ocultado(s)` : ""}. Ative manualmente os que quiser monitorar.`,
      groupSyncError: null,
    })
    emitWhatsAppToUser(conn.userId, "whatsapp:status", formatConnectionPayload(updatedConn, visibleCount))
  }

  return saved
}

/** Deps compartilhadas dos motores do CRM (fluxos, IA, fila de envio). */
function getCrmDeps() {
  return {
    prisma,
    io,
    sendText,
    sendMedia,
    sendWhatsAppAudio,
    sendPresence,
    findChats,
    findChatsPaginated,
    findContacts,
    fetchChatMessages,
    findMessageById,
    fetchProfile,
    fetchProfilePictureUrl,
    bindInstanceHost,
    restartInstance,
    reassertInstanceWebhook,
    getConnectionStateForProbe,
    pickConnected,
    pickStatus,
  }
}

setMcpCrmDeps(getCrmDeps)

/** Grava mensagem 1:1 no CRM, emite tempo real e dispara fluxos/IA. */
async function handleCrmIncomingRecord(userId, record, instanceName = null, options = {}) {
  const allowFlowDispatch = options.webhookEvent !== "MESSAGES_SET"
  const result = await ingestCrmMessage(getCrmDeps(), {
    userId,
    record,
    source: "webhook",
    allowFlowDispatch,
  })
  if (!result) return

  const { conversation, message, created, shouldDispatchFlows } = result

  // Emitir ANTES do enriquecimento de perfil — falha de perfil não pode atrasar a inbox.
  if (created || message.fromMe || shouldDispatchFlows) {
    emitCrmEvent(io, userId, "crm:message", {
      conversationId: conversation.id,
      message: formatCrmMessageRow(message),
      conversation: formatCrmConversationRow(conversation),
    })
  } else {
    emitCrmEvent(io, userId, "crm:conversation", { conversation: formatCrmConversationRow(conversation) })
  }

  // Pediu para sair dos disparos: não aciona fluxo, IA, alerta nem Meta.
  if (result.saiuDoDisparo) return

  try {
    if (instanceName && contactNeedsProfile(conversation.contact)) {
      const profileDeps = { prisma, io, fetchProfile, fetchProfilePictureUrl }
      scheduleProfileFetch(profileDeps, {
        userId,
        instanceName,
        remoteJid: conversation.remoteJid,
        avatarRefresh: contactNeedsIdentification(conversation.contact)
          ? false
          : Boolean(conversation.contact?.avatarUrl),
      })
    }
  } catch (err) {
    console.warn("[crm] scheduleProfileFetch:", err?.message || err)
  }

  if (!message.fromMe) {
    // Meta + fluxos/IA fora do caminho crítico: a inbox já recebeu crm:message.
    const flowResult = result
    const contactId = conversation.contactId
    const eventTime = message.timestamp || new Date()
    const notifyExempt = isInternalNotifyContact(conversation.contact)
    enqueueWebhookJob(
      `crm-side:${userId}:${message.id || message.messageId || "msg"}`,
      async () => {
        if (!notifyExempt) {
          const contactForMeta = await prisma.crmContact.findUnique({ where: { id: contactId } })
          if (contactForMeta && !contactForMeta.conversationStartedEventSentAt) {
            await trackConversationStartedEvent(prisma, {
              userId,
              contact: contactForMeta,
              eventTime,
            }).catch((err) => console.error("[meta] ConversationStarted:", err?.message || err))
          }
          if (shouldDispatchFlows) {
            await dispatchCrmMessageFlows(getCrmDeps(), flowResult, { includeAi: true })
          }
        } else if (shouldDispatchFlows) {
          // Número interno (alerta do dono): sem fluxos, Meta, SDR nem IA antiga. Só o agente v2, e só se o
          // número estiver no piloto dele (o motor registra "ignorado/numero_interno" nos demais casos).
          await require("./lib/agents/engine")
            .onInbound(getCrmDeps(), { conversation: flowResult.conversation, message: flowResult.message, internalNumber: true })
            .catch((err) => console.error("[agents] dispatch interno:", err?.message || err))
        }
        await onLeadInboundForAlert(getCrmDeps(), {
          userId,
          conversation,
          message,
        }).catch((err) => console.warn("[lead-alert] inbound:", err?.message || err))
      },
      { priority: "normal" },
    )
  } else if (!["flow", "ai", "agent_media"].includes(message.source)) {
    // Humano no WhatsApp (ou espelho): cancela fila de fluxos com cancelIfHumanReplies.
    onHumanOutboundMessage(getCrmDeps(), { conversationId: conversation.id, userId }).catch((err) =>
      console.warn("[crm-flow] cancel on human webhook:", err?.message || err),
    )
  }
}

/** Mensagens novas (a partir da conexão). Só grava em grupos monitorados; sem histórico antigo. */
async function storeIncomingMessages(instanceName, body, options = {}) {
  const onlyCrm = options.onlyCrm === true
  const onlyGroups = options.onlyGroups === true
  const conn = await prisma.whatsAppConnection.findUnique({ where: { instanceName } })
  if (!conn) return 0

  // Instância logada num número que pertence a outro membro: ingerir aqui espelharia a inbox alheia.
  if (conn.status === NUMBER_CONFLICT_STATUS) {
    console.warn(`[webhook] ${instanceName} em conflito de número — mensagens ignoradas.`)
    return 0
  }

  const records = collectWebhookMessageRecords(body)
  if (!records.length) {
    const event = getWebhookEvent(body)
    if (event.includes("MESSAGE") && !onlyGroups && !onlyCrm) {
      console.warn(`[webhook] ${event} sem registros parseáveis (${instanceName})`)
    }
    return 0
  }

  let saved = 0
  const touchedGroups = new Map()

  for (const record of records) {
    const groupJid = record?.key?.remoteJid || record?.remoteJid
    if (!groupJid) continue
    if (!String(groupJid).endsWith("@g.us")) {
      if (onlyGroups) continue
      // Chats 1:1 (@s.whatsapp.net / @lid) alimentam o CRM em tempo real.
      if (isIndividualJid(groupJid) && !isReactionRecord(record)) {
        await handleCrmIncomingRecord(conn.userId, record, instanceName, {
          webhookEvent: options.webhookEvent,
        })
      }
      continue
    }
    if (onlyCrm) continue

    let group = touchedGroups.get(groupJid)
    if (!group) {
      group = await prisma.whatsAppGroup.findUnique({
        where: { userId_groupJid: { userId: conn.userId, groupJid } },
      })
      if (!group) {
        const monitored = await prisma.whatsAppGroup.findMany({
          where: { userId: conn.userId, monitoringEnabled: true },
        })
        group = monitored.find((g) => jidsMatch(g.groupJid, groupJid)) || null
      }
      if (!group || !group.monitoringEnabled) {
        touchedGroups.set(groupJid, null)
        continue
      }
      touchedGroups.set(groupJid, group)
    }
    if (!group) continue

    if (isReactionRecord(record)) {
      const targetId = extractReactionTargetMessageId(record)
      if (targetId) {
        await prisma.messageEngagement
          .upsert({
            where: { groupId_messageId: { groupId: group.id, messageId: targetId } },
            create: {
              userId: conn.userId,
              groupId: group.id,
              messageId: targetId,
              reactionsCount: 1,
            },
            update: { reactionsCount: { increment: 1 } },
          })
          .catch(() => {})
      }
      continue
    }

    const mapped = mapEvolutionMessage(record)
    if (!mapped.messageId) continue
    if (!mapped.timestamp || Number.isNaN(mapped.timestamp.getTime())) continue
    const floorMs = getGroupMessageFloorMs(group)
    if (mapped.timestamp.getTime() < floorMs) continue

    await prisma.whatsAppMessage.upsert({
      where: { groupId_messageId: { groupId: group.id, messageId: mapped.messageId } },
      create: { userId: conn.userId, groupId: group.id, ...mapped },
      update: {
        body: mapped.body,
        type: mapped.type,
        fromMe: mapped.fromMe,
        senderJid: mapped.senderJid,
        senderName: mapped.senderName,
        raw: mapped.raw,
      },
    })
    saved += 1

    if (!mapped.fromMe && mapped.senderJid) {
      reactivateParticipantOnActivity(prisma, { group, senderJid: mapped.senderJid }).catch((err) =>
        console.error("[status-rules] reactivate:", err?.message || err),
      )
    }

    await prisma.whatsAppGroup.update({
      where: { id: group.id },
      data: {
        lastMessage: mapped.body || group.lastMessage,
        lastMessageAt: mapped.timestamp,
        messagesSyncedCount: { increment: 1 },
        messagesLastSyncAt: new Date(),
      },
    })
  }

  if (saved > 0) {
    console.log(`[webhook] ${saved} mensagem(ns) de grupo gravadas (${instanceName})`)
  }

  return saved
}

async function upsertConnectionFromEvolution({ userId, instanceName, stateData, qrData, evolutionHost }) {
  const existingRow = await prisma.whatsAppConnection.findUnique({
    where: { userId },
    select: { qrCode: true, connected: true, syncHealth: true, phone: true },
  })
  let connected = pickConnected(stateData)
  let qr =
    (await resolveQrForStorage(qrData)) || (await resolveQrForStorage(stateData))
  const status = pickStatus(stateData).toUpperCase()
  let phone = pickPhone(stateData)

  // Histerese: 1º close/connecting após open não derruba CRM (restart/keep-alive).
  if (!connected && existingRow?.connected) {
    const streak = bumpProbeFailStreak(userId, "notOpen")
    if (streak.notOpen < PROBE_FAIL_STREAK) {
      console.warn(
        `[whatsapp] upsert defer disconnect ${instanceName} (${streak.notOpen}/${PROBE_FAIL_STREAK}) status=${status}`,
      )
      connected = true
      // Mantém phone anterior enquanto confirma queda.
      if (!phone && existingRow.phone) phone = existingRow.phone
    } else {
      clearProbeFailStreak(userId)
    }
  } else if (connected) {
    clearProbeFailStreak(userId)
  }

  // connectionState só devolve o estado; o número (ownerJid) vem do fetchInstances.
  if (connected && !phone) {
    const info = await fetchInstanceInfo(instanceName).catch((err) => {
      console.warn("[whatsapp] fetchInstanceInfo:", err?.message || err)
      return null
    })
    phone = pickPhone(info)
  }

  if (!connected && !qr) {
    qr = existingRow?.qrCode || null
  }

  const hostForCreate = normalizeHostId(evolutionHost || getDefaultHostForNewConnections())
  if (instanceName) bindInstanceHost(instanceName, hostForCreate)

  // Desconectado: não conservar ownerJid stale da Evolution (evita recontaminar outras contas).
  const phonePatch = connected
    ? phone
      ? connectionPhoneData(phone)
      : {} // mantém phone/phoneDigits atuais se Evolution não mandou número
    : clearConnectionPhoneData()
  const qrForDb = connected ? null : qr || existingRow?.qrCode || null
  // NÃO zerar STALE/RECOVERING só porque a Evo diz "open" (falso positivo zombie /
  // soft-restart). HEALTHY só via webhook de mensagem ou connect limpo fora de recovery.
  const prevHealth = String(existingRow?.syncHealth || "").toUpperCase()
  const inRecovery = prevHealth === SYNC_HEALTH.STALE || prevHealth === SYNC_HEALTH.RECOVERING
  const becameConnected = connected && !existingRow?.connected
  const healthPatch = connected
    ? becameConnected && !inRecovery
      ? {
          syncHealth: SYNC_HEALTH.HEALTHY,
          staleDetectedAt: null,
          staleRecoveryCount: 0,
          staleLastRecoveryAt: null,
        }
      : {}
    : inRecovery
      ? {} // mantém STALE/RECOVERING + contadores durante oscilação do soft-restart
      : {
          syncHealth: SYNC_HEALTH.UNKNOWN,
          staleRecoveryCount: 0,
          staleLastRecoveryAt: null,
        }

  const phoneForConflict = phonePatch.phone || (connected ? existingRow?.phone : null)
  if (connected && phoneForConflict) {
    const enforcedEarly = await enforceOrgNumberConflict({
      userId,
      instanceName,
      phone: phoneForConflict,
    })
    if (enforcedEarly) return enforcedEarly.conn
  }

  let conn
  try {
    conn = await prisma.whatsAppConnection.upsert({
      where: { userId },
      create: {
        userId,
        instanceName,
        evolutionHost: hostForCreate,
        connected,
        status,
        qrCode: connected ? null : qr,
        ...connectionPhoneData(connected && phone ? phone : null),
        lastSync: new Date(),
        syncHealth: connected ? SYNC_HEALTH.HEALTHY : SYNC_HEALTH.UNKNOWN,
      },
      update: {
        instanceName,
        // NÃO altera evolutionHost no update — evita “migrar” quem já está na Evo1.
        connected,
        status,
        qrCode: qrForDb,
        ...phonePatch,
        lastSync: new Date(),
        ...healthPatch,
      },
    })
  } catch (err) {
    if (err?.code === "P2002" && connected && phoneForConflict) {
      const enforced = await enforceOrgNumberConflict({ userId, instanceName, phone: phoneForConflict })
      if (enforced) return enforced.conn
    }
    throw err
  }

  if (conn.evolutionHost) bindInstanceHost(conn.instanceName, conn.evolutionHost)

  if (connected) {
    const enforced = await enforceOrgNumberConflict({ userId, instanceName, phone: conn.phone })
    if (enforced) conn = enforced.conn
    if (becameConnected && !inRecovery) {
      scheduleCrmBackfillAfterRecovery(userId, instanceName, "reconnect")
    }
  }

  return conn
}

function handleEvolutionError(res, err) {
  if (err?.code === "GROUP_LIMIT_EXCEEDED") {
    const { status, body } = sanitizeClientError(err, { error: "GROUP_LIMIT_EXCEEDED", status: 409 })
    body.meta = err.meta || null
    return res.status(status).json(body)
  }
  if (err?.code === "GROUPS_NOT_MONITORED") {
    const { status, body } = sanitizeClientError(err, { error: "GROUPS_NOT_MONITORED", status: 400 })
    body.meta = err.meta || null
    return res.status(status).json(body)
  }
  if (err?.code === "EVOLUTION_CONFIG_MISSING") {
    return res.status(503).json({
      error: "EVOLUTION_NOT_CONFIGURED",
      message: "Serviço WhatsApp temporariamente indisponível.",
    })
  }
  if (isRateLimitError(err)) {
    return res.status(429).json({
      error: "EVOLUTION_RATE_LIMITED",
      message: "WhatsApp limitou consultas temporariamente. Aguarde alguns minutos antes de tentar de novo.",
    })
  }
  console.error("Evolution error:", err?.message || err, err?.details || err?.rawPreview || "")
  const { status, body } = sanitizeClientError(err, {
    error: "EVOLUTION_ERROR",
    message: "Falha ao comunicar com o WhatsApp. Tente novamente.",
    status: 502,
  })
  return res.status(status).json(body)
}

/** Atualiza status de entrega (ack) das mensagens enviadas, por messageId. */
async function updateOutboundAckFromWebhook(instanceName, body) {
  const conn = await prisma.whatsAppConnection.findUnique({ where: { instanceName }, select: { userId: true } })
  if (!conn) return
  const raw = body?.data ?? body
  const updates = Array.isArray(raw) ? raw : [raw]
  for (const u of updates) {
    const messageId = u?.keyId || u?.key?.id || u?.id || u?.update?.key?.id
    const statusRaw = String(u?.status || u?.update?.status || "").toUpperCase()
    if (!messageId || !statusRaw) continue
    let status = null
    if (statusRaw.includes("READ") || statusRaw === "4") status = "lido"
    else if (statusRaw.includes("DELIVERY") || statusRaw === "3") status = "entregue"
    else if (statusRaw.includes("ERROR") || statusRaw.includes("FAIL")) status = "falhou"
    else if (statusRaw.includes("SERVER") || statusRaw === "2") status = "enviado"
    if (status) {
      // Não rebaixa um status já mais avançado (lido > entregue > enviado)
      const rank = { enviado: 1, entregue: 2, lido: 3, falhou: 1 }
      const current = await prisma.outboundMessage.findFirst({
        where: { userId: conn.userId, providerMessageId: messageId },
        select: { id: true, status: true },
      })
      if (current) {
        if ((rank[status] || 0) <= (rank[current.status] || 0) && status !== "falhou") {
          /* mantém outboundMessage */
        } else {
          await prisma.outboundMessage.update({ where: { id: current.id }, data: { status } }).catch(() => {})
        }
      }
    }
    await applyCrmMessageAck(prisma, io, {
      userId: conn.userId,
      providerMessageId: messageId,
      ackStatus: statusRaw,
    }).catch((err) => console.warn("[crm-ack]", err?.message || err))
  }
}

async function processEvolutionWebhookEvent(event, instanceName, body, options = {}) {
  if (event === "CONNECTION_UPDATE" || event === "QRCODE_UPDATED") {
    const before = await prisma.whatsAppConnection.findUnique({
      where: { instanceName },
      select: {
        connected: true,
        userId: true,
        syncHealth: true,
        evolutionHost: true,
        staleRecoveryCount: true,
      },
    })
    if (event === "CONNECTION_UPDATE") {
      try {
        const { extractDisconnectCode, recordZombieEvent } = require("./lib/zombieEvents")
        const code = extractDisconnectCode(body)
        const stateRaw =
          body?.data?.state || body?.data?.status || body?.state || body?.status || null
        if (code != null) {
          await recordZombieEvent(prisma, {
            instanceName,
            userId: before?.userId || null,
            host: before?.evolutionHost || "primary",
            eventType: "disconnect",
            proofReason: `statusCode_${code}`,
            outcome: "recorded",
            disconnectCode: code,
            meta: { state: stateRaw },
          })
        }
        // Banner QR só com loggedOut (401) ou close confirmado — nunca por prova de store.
        const stateClose = /^(close|closed)$/i.test(String(stateRaw || ""))
        const loggedOut = Number(code) === 401
        if ((loggedOut || (stateClose && code != null && Number(code) !== 200)) && before?.userId) {
          const bannered = await prisma.whatsAppConnection
            .update({
              where: { userId: before.userId },
              data: {
                syncHealth: SYNC_HEALTH.STALE,
                staleDetectedAt: new Date(),
                staleRecoveryCount: Math.max(2, Number(before?.staleRecoveryCount || 0)),
              },
            })
            .catch(() => null)
          if (bannered) {
            emitWhatsAppToUser(before.userId, "whatsapp:status", formatConnectionPayload(bannered))
            await recordZombieEvent(prisma, {
              instanceName,
              userId: before.userId,
              host: before?.evolutionHost || "primary",
              eventType: "banner_qr",
              proofReason: loggedOut ? "statusCode_401" : `evo_close_${code}`,
              outcome: "banner_qr",
              disconnectCode: code,
            }).catch(() => {})
          }
        }
      } catch (err) {
        console.warn("[zombie-event] disconnect capture:", err?.message || err)
      }
    }
    const conn = await updateConnectionFromWebhook(instanceName, body)
    // Soft-restart / QR open NÃO prova sync viva — só mensagem realtime marca HEALTHY
    // (anti falso-positivo: "conectado" com funil Meta parado).
    const prevHealth = String(before?.syncHealth || "").toUpperCase()
    const recovering = prevHealth === SYNC_HEALTH.STALE || prevHealth === SYNC_HEALTH.RECOVERING
    if (conn?.connected && before && !before.connected) {
      if (!recovering) {
        // Reconexão limpa: fica RECOVERING até 1ª msg realtime (não HEALTHY).
        await prisma.whatsAppConnection
          .update({
            where: { instanceName },
            data: {
              syncHealth: SYNC_HEALTH.RECOVERING,
              staleDetectedAt: null,
              staleRecoveryCount: 0,
              staleLastRecoveryAt: new Date(),
            },
          })
          .catch(() => {})
      }
      scheduleCrmBackfillAfterRecovery(conn.userId, instanceName, "connection-update")
    }
    // Queda real: tenta voltar sem logout/QR (keep-alive).
    // Nunca durante boot grace (deploy do CRM não pode reiniciar sessões).
    if (before?.connected && conn && !conn.connected && before.userId) {
      void tryKeepAliveAfterClose(
        { prisma, emitWhatsAppToUser, formatConnectionPayload },
        {
          userId: before.userId,
          instanceName,
          evolutionHost: before.evolutionHost || conn.evolutionHost,
          reason: conn.status || "",
        },
      ).catch((err) => console.warn("[sync-health] keep-alive:", err?.message || err))
    }
  } else if (event === "GROUP_PARTICIPANTS_UPDATE") {
    await updateGroupsFromWebhook(instanceName, body)
    await handleGroupParticipantsX1Webhook(getX1Deps(), instanceName, body)
  } else if (["GROUPS_UPSERT", "GROUP_UPDATE"].includes(event)) {
    await updateGroupsFromWebhook(instanceName, body)
  } else if (event === "MESSAGES_UPSERT" || event === "MESSAGES_SET") {
    await storeIncomingMessages(instanceName, body, {
      webhookEvent: event,
      onlyCrm: options.onlyCrm === true,
      onlyGroups: options.onlyGroups === true,
    })
  } else if (event === "MESSAGES_UPDATE") {
    await updateOutboundAckFromWebhook(instanceName, body)
  } else if (event === "LABELS_ASSOCIATION" || event === "LABELS_EDIT") {
    const { handleWhatsappLabelsWebhook } = require("./lib/crmWhatsappLabels")
    await handleWhatsappLabelsWebhook(prisma, io, sendText, instanceName, event, body)
  }
}

function classifyMessageWebhookRecords(body) {
  const records = collectWebhookMessageRecords(body)
  let hasCrm = false
  let hasGroup = false
  for (const record of records) {
    const jid = record?.key?.remoteJid || record?.remoteJid
    if (!jid) continue
    if (String(jid).endsWith("@g.us")) {
      hasGroup = true
      continue
    }
    if (isIndividualJid(jid) && !isReactionRecord(record)) hasCrm = true
  }
  return { hasCrm, hasGroup }
}

function webhookJobPriority(event) {
  // UPSERT/ACK ao vivo = high. SET (histórico) e labels = normal/baixo — não competem com 1:1.
  if (event === "MESSAGES_UPSERT" || event === "MESSAGES_UPDATE") return "high"
  return "normal"
}

/** Cache curto: instância tem algum vínculo etiqueta WA→CRM? */
const labelLinkPresenceCache = new Map() // instanceName -> { has: boolean, at: number }
const LABEL_LINK_CACHE_MS = 60_000

async function instanceHasCrmLabelLinks(instanceName) {
  const key = String(instanceName || "")
  if (!key) return false
  const hit = labelLinkPresenceCache.get(key)
  if (hit && Date.now() - hit.at < LABEL_LINK_CACHE_MS) return hit.has
  try {
    const conn = await prisma.whatsAppConnection.findFirst({
      where: { instanceName: key },
      select: { id: true },
    })
    if (!conn) {
      labelLinkPresenceCache.set(key, { has: false, at: Date.now() })
      return false
    }
    const link = await prisma.crmWhatsappLabelLink.findFirst({
      where: { connectionId: conn.id },
      select: { id: true },
    })
    const has = Boolean(link)
    labelLinkPresenceCache.set(key, { has, at: Date.now() })
    return has
  } catch (err) {
    console.warn("[wa-labels] link presence check:", err?.message || err)
    return true // fail-open: enfileira se não conseguir checar
  }
}

app.post("/api/evolution/webhook", async (req, res) => {
  try {
    if (!isValidEvolutionWebhook(req)) {
      return res.status(401).json({ error: "INVALID_WEBHOOK_SECRET" })
    }

    const event = getWebhookEvent(req.body)
    const instanceName = getWebhookInstanceName(req.body)
    if (!instanceName) return res.json({ ok: true, ignored: "missing-instance" })

    const body = req.body
    const label = `${event || "UNKNOWN"}:${instanceName}`

    // Conexão/QR: processa síncrono (rápido e o cliente espera o status).
    if (event === "CONNECTION_UPDATE" || event === "QRCODE_UPDATED") {
      return processEvolutionWebhookEvent(event, instanceName, body)
        .then(() => res.json({ ok: true }))
        .catch((err) => {
          console.error("[evolution-webhook]", err?.message || err)
          return res.status(500).json({ ok: false, error: "WEBHOOK_PROCESSING_FAILED" })
        })
    }

    // Inbox persistente: grava ANTES do 200 — deploy/crash não perde o payload.
    const messageKey = extractMessageKey(instanceName, body)
    const jobs = []

    // Ponte de etiquetas desligada: NUNCA enfileira LABELS_* (WA nativo → CRM).
    // Ver src/lib/whatsappLabelBridge.js — tags/estágios ficam só no CRM.
    {
      const { labelBridgeEnabled, isLabelsWebhookEvent } = require("./lib/whatsappLabelBridge")
      if (isLabelsWebhookEvent(event) && !labelBridgeEnabled()) {
        return res.json({ ok: true, queued: false, skipped: "label_bridge_disabled" })
      }
    }
    // Legado (bridge on): LABELS_EDIT fora; ASSOCIATION só com vínculo CRM.
    if (event === "LABELS_EDIT") {
      return res.json({ ok: true, queued: false, skipped: "labels_edit" })
    }
    if (event === "LABELS_ASSOCIATION") {
      const hasLinks = await instanceHasCrmLabelLinks(instanceName)
      if (!hasLinks) {
        return res.json({ ok: true, queued: false, skipped: "labels_no_crm_link" })
      }
    }

    if (event === "MESSAGES_UPSERT" || event === "MESSAGES_SET") {
      const { hasCrm, hasGroup } = classifyMessageWebhookRecords(body)
      const msgPriority = event === "MESSAGES_UPSERT" ? "high" : "normal"
      // Com CRM: NÃO enfileira sync-health separado (embutido no job crm) —
      // antes 2 jobs high competiam e o CRM esperava ~1h na fila.
      if (hasCrm) {
        jobs.push(
          enqueueWebhookInbox({
            instanceName,
            event,
            payload: body,
            priority: msgPriority,
            jobKind: "crm",
            messageKey,
          }),
        )
      } else {
        jobs.push(
          enqueueWebhookInbox({
            instanceName,
            event,
            payload: body,
            priority: msgPriority,
            jobKind: "sync-health",
            messageKey,
          }),
        )
      }
      if (hasGroup || !hasCrm) {
        jobs.push(
          enqueueWebhookInbox({
            instanceName,
            event,
            payload: body,
            priority: "normal",
            jobKind: hasGroup && hasCrm ? "groups" : "full",
            messageKey,
          }),
        )
      }
    } else {
      jobs.push(
        enqueueWebhookInbox({
          instanceName,
          event,
          payload: body,
          priority: webhookJobPriority(event),
          jobKind: "full",
          messageKey,
        }),
      )
    }

    await Promise.all(jobs)
    return res.json({ ok: true, queued: true, inbox: true, jobs: jobs.length, label })
  } catch (err) {
    console.error("[evolution-webhook]", err?.message || err)
    // Fallback inline se inbox/DB falhar — ACK 200 + processa em background (Evolution não re-tenta forever).
    try {
      if (!res.headersSent) {
        const event = getWebhookEvent(req.body)
        const instanceName = getWebhookInstanceName(req.body)
        if (instanceName && event !== "CONNECTION_UPDATE" && event !== "QRCODE_UPDATED") {
          void processEvolutionWebhookEvent(event, instanceName, req.body).catch((e) =>
            console.error("[evolution-webhook] fallback inline:", e?.message || e),
          )
          return res.json({ ok: true, queued: true, inbox: false, fallback: "inline" })
        }
      }
    } catch {
      /* ignore */
    }
    if (!res.headersSent) {
      return res.status(500).json({ ok: false, error: "WEBHOOK_PROCESSING_FAILED" })
    }
  }
})

async function processWebhookInboxRow(row) {
  const event = row.event
  const instanceName = row.instanceName
  const body = row.payload
  const kind = String(row.jobKind || "full")

  // UPDATE sem UPSERT = sinal clássico de zombie — grava prova de vida parcial.
  if (event === "MESSAGES_UPDATE") {
    try {
      const { markUpdateWebhook } = require("./lib/zombieUpsertSilence")
      await markUpdateWebhook(prisma, instanceName)
    } catch {
      /* ignore */
    }
  }
  if (event === "MESSAGES_UPSERT" || event === "MESSAGES_SET") {
    try {
      const { markUpsertWebhook } = require("./lib/zombieUpsertSilence")
      await markUpsertWebhook(prisma, instanceName)
    } catch {
      /* ignore */
    }
  }

  if (kind === "sync-health") {
    const touch = await touchLastWebhookAt(prisma, instanceName, { body })
    if (touch?.skippedReplay) return
    if (touch?.recoveredFromStale) {
      emitWhatsAppToUser(touch.conn.userId, "whatsapp:status", formatConnectionPayload(touch.conn))
      scheduleCrmBackfillAfterRecovery(touch.conn.userId, instanceName, "webhook-resume")
    }
    return
  }
  if (kind === "crm") {
    // sync-health embutido: prova de vida + backfill sem segundo job high na fila.
    try {
      const touch = await touchLastWebhookAt(prisma, instanceName, { body })
      if (touch?.recoveredFromStale) {
        emitWhatsAppToUser(touch.conn.userId, "whatsapp:status", formatConnectionPayload(touch.conn))
        scheduleCrmBackfillAfterRecovery(touch.conn.userId, instanceName, "webhook-resume")
      }
    } catch (err) {
      console.warn("[webhook-inbox] crm touchLastWebhookAt:", err?.message || err)
    }
    await processEvolutionWebhookEvent(event, instanceName, body, { onlyCrm: true })
    return
  }
  if (kind === "groups") {
    await processEvolutionWebhookEvent(event, instanceName, body, { onlyGroups: true })
    return
  }
  await processEvolutionWebhookEvent(event, instanceName, body)
}

async function markConnectionDisconnected(userId, existing, { clearQr = false } = {}) {
  if (existing?.status === "NUMBER_CONFLICT") {
    return prisma.whatsAppConnection.update({
      where: { userId },
      data: { lastSync: new Date() },
    })
  }
  return prisma.whatsAppConnection.update({
    where: { userId },
    data: {
      connected: false,
      status: "DISCONNECTED",
      qrCode: clearQr ? null : existing?.qrCode ?? null,
      ...clearConnectionPhoneData(),
      lastSync: new Date(),
      syncHealth: SYNC_HEALTH.UNKNOWN,
      staleRecoveryCount: 0,
      staleLastRecoveryAt: null,
      // Mantém staleDetectedAt / lastWebhookAt para diagnóstico.
    },
  })
}

app.get("/api/whatsapp/status", authMiddleware, async (req, res) => {
  try {
    const userId = req.user.sub
    const existing = await prisma.whatsAppConnection.findUnique({ where: { userId } })
    if (!existing) return res.json(formatConnectionPayload(null))
    const groupsCount = await prisma.whatsAppGroup.count({ where: { userId } })
    const forceFresh = String(req.query.fresh || "") === "1"
    const ageMs = existing.lastSync ? Date.now() - existing.lastSync.getTime() : Infinity

    // TTL curto; se lastSync está velho, força probe (detecta Evo morta sem webhook).
    const recentlySynced = ageMs < STATUS_REFRESH_MIN_INTERVAL_MS
    const staleConnected = existing.connected && ageMs >= STATUS_STALE_FORCE_PROBE_MS
    if (existing.connected && recentlySynced && !forceFresh && !staleConnected) {
      return res.json(formatConnectionPayload(existing, groupsCount))
    }

    if (existing.instanceName) {
      bindInstanceHost(existing.instanceName, existing.evolutionHost || "primary")
    }

    let stateData
    try {
      stateData = await getConnectionStateForProbe(existing.instanceName)
    } catch (err) {
      const status = Number(err?.status || 0)
      const msg = String(err?.message || "").toLowerCase()
      const gone =
        status === 404 || msg.includes("not found") || msg.includes("does not exist")
      if (gone) {
        clearProbeFailStreak(userId)
        const conn = await markConnectionDisconnected(userId, existing, { clearQr: true })
        emitWhatsAppToUser(userId, "whatsapp:status", formatConnectionPayload(conn, groupsCount))
        return res.json(formatConnectionPayload(conn, groupsCount))
      }
      if (isEvolutionUnreachableError(err) && existing.connected) {
        const streak = bumpProbeFailStreak(userId, "unreachable")
        if (streak.unreachable < PROBE_FAIL_STREAK) {
          console.warn(
            `[whatsapp] status unreachable ${existing.instanceName} (${streak.unreachable}/${PROBE_FAIL_STREAK}) — mantém connected`,
          )
          return res.json(formatConnectionPayload(existing, groupsCount))
        }
        clearProbeFailStreak(userId)
        const conn = await markConnectionDisconnected(userId, existing, { clearQr: false })
        emitWhatsAppToUser(userId, "whatsapp:status", formatConnectionPayload(conn, groupsCount))
        return res.json(formatConnectionPayload(conn, groupsCount))
      }
      throw err
    }

    let qrData = null
    const stateLabel = pickStatus(stateData).toUpperCase()
    const stuckConnecting =
      !pickConnected(stateData) &&
      !existing.qrCode &&
      (stateLabel === "CONNECTING" || existing.status === "CONNECTING")
    // Nunca restart via status durante boot grace (UI polling pós-deploy).
    if (stuckConnecting && !inBootGrace() && !existing.connected) {
      const last = qrRecoverCooldown.get(userId) || 0
      if (Date.now() - last > QR_RECOVER_COOLDOWN_MS) {
        qrRecoverCooldown.set(userId, Date.now())
        try {
          const recovered = await recoverQrIfStuck(existing.instanceName)
          if (recovered.qrReady) qrData = recovered.qrData
        } catch (err) {
          console.warn("[whatsapp] recover QR no status:", err?.message || err)
        }
      }
    }

    const conn = await upsertConnectionFromEvolution({
      userId,
      instanceName: existing.instanceName,
      stateData,
      qrData,
    })

    emitWhatsAppToUser(userId, "whatsapp:status", formatConnectionPayload(conn, groupsCount))
    if (conn.qrCode) emitWhatsAppToUser(userId, "whatsapp:qr", { qr: conn.qrCode })
    return res.json(formatConnectionPayload(conn, groupsCount))
  } catch (err) {
    return handleEvolutionError(res, err)
  }
})

app.post("/api/whatsapp/connect", authMiddleware, async (req, res) => {
  try {
    const userId = req.user.sub
    const instanceName = toInstanceName(userId)
    const webhook = buildEvolutionWebhookUrl()
    const phoneForPairing = normalizeWhatsappNumber(req.body?.phone || req.body?.number || "")

    const existing = await prisma.whatsAppConnection.findUnique({
      where: { userId },
      select: { evolutionHost: true, instanceName: true },
    })
    // Existentes ficam no host já gravado; só conexões novas vão para a Evo2 (secondary).
    const evolutionHost = existing?.evolutionHost
      ? normalizeHostId(existing.evolutionHost)
      : getDefaultHostForNewConnections()
    bindInstanceHost(instanceName, evolutionHost)

    try {
      await createInstance(instanceName, webhook, {
        hostId: evolutionHost,
        ...(phoneForPairing ? { number: phoneForPairing } : {}),
      })
    } catch (err) {
      if (!isInstanceAlreadyExistsError(err)) throw err
    }
    if (webhook) {
      await setInstanceWebhook(instanceName, webhook).catch((err) => {
        console.warn("[evolution] Não foi possível atualizar webhook da instância:", err?.message || err)
      })
    }

    let qrData = null
    if (phoneForPairing) {
      const recovered = await recoverPairingCode(instanceName, phoneForPairing)
      if (recovered.alreadyOpen) {
        clearPairingCodeCache(userId)
      } else if (recovered.pairingCode) {
        setPairingCodeCache(userId, recovered.pairingCode, phoneForPairing)
      } else {
        clearPairingCodeCache(userId)
      }
      qrData = recovered.qrData
    } else {
      clearPairingCodeCache(userId)
      const recovered = await recoverQrIfStuck(instanceName)
      qrData = recovered.qrData
    }

    const stateData = await getConnectionStateForProbe(instanceName).catch(() =>
      getConnectionState(instanceName),
    )

    const conn = await upsertConnectionFromEvolution({
      userId,
      instanceName,
      stateData,
      qrData,
      evolutionHost,
    })

    const payload = formatConnectionPayload(conn)
    emitWhatsAppToUser(userId, "whatsapp:qr", { qr: conn.qrCode, pairingCode: payload.pairingCode })
    emitWhatsAppToUser(userId, "whatsapp:status", payload)
    return res.status(201).json(payload)
  } catch (err) {
    if (err?.code === "INVALID_PHONE") {
      return res.status(400).json({ error: "INVALID_PHONE", message: err.message })
    }
    return handleEvolutionError(res, err)
  }
})

app.post("/api/whatsapp/disconnect", authMiddleware, async (req, res) => {
  try {
    const userId = req.user.sub
    const existing = await prisma.whatsAppConnection.findUnique({ where: { userId } })
    if (!existing) return res.json(formatConnectionPayload(null))

    if (existing.instanceName) {
      bindInstanceHost(existing.instanceName, existing.evolutionHost || "primary")
      await logoutInstance(existing.instanceName, {
        manual: true,
        source: "api.whatsapp.disconnect",
        reason: "user_disconnect",
        host: existing.evolutionHost || "primary",
      })
    }
    clearPairingCodeCache(userId)
    const conn = await prisma.whatsAppConnection.update({
      where: { userId },
      data: {
        connected: false,
        status: "DISCONNECTED",
        qrCode: null,
        ...clearConnectionPhoneData(),
        lastSync: new Date(),
        groupSyncStatus: "IDLE",
        groupSyncProgress: 0,
        groupSyncMessage: null,
        groupSyncError: null,
        groupSyncRetryAfter: null,
        msgImportStatus: "IDLE",
        msgImportTotal: 0,
        msgImportDone: 0,
        msgImportMessage: null,
        msgImportError: null,
        msgImportRetryAfter: null,
      },
    })

    emitWhatsAppToUser(userId, "whatsapp:status", formatConnectionPayload(conn))
    return res.json(formatConnectionPayload(conn))
  } catch (err) {
    return handleEvolutionError(res, err)
  }
})

app.use((err, _req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: "INTERNAL_ERROR", message: "Erro interno do servidor." })
})

const port = Number(process.env.PORT || 4000)

async function refreshConnectedInstanceWebhooks() {
  const webhook = buildEvolutionWebhookUrl()
  if (!webhook) return
  const connections = await prisma.whatsAppConnection.findMany({
    where: { connected: true },
    select: { instanceName: true, evolutionHost: true },
  })
  await warmInstanceHostCache(connections)
  for (const { instanceName, evolutionHost } of connections) {
    bindInstanceHost(instanceName, evolutionHost || "primary")
    await setInstanceWebhook(instanceName, webhook).catch((err) => {
      console.warn(`[evolution] webhook ${instanceName}:`, err?.message || err)
    })
  }
  if (connections.length) {
    console.log(`[evolution] Webhook atualizado em ${connections.length} instância(s) conectada(s).`)
  }
  if (isSecondaryConfigured()) {
    console.log("[evolution] Evo2 (secondary) configurada — novas conexões WhatsApp usam a Evo2.")
  }
  try {
    const { refreshDynamicHostsFromDb } = require("./lib/evolutionHosts")
    // Hosts dinâmicos (Evo3+) ainda não estão na main: sem a função, não há o que carregar.
    const dyn = typeof refreshDynamicHostsFromDb === "function" ? await refreshDynamicHostsFromDb(prisma) : []
    if (dyn?.length) {
      console.log(`[evolution] ${dyn.length} host(s) dinâmico(s) ready (Evo3+).`)
    }
  } catch (err) {
    console.warn("[evolution] hosts dinâmicos:", err?.message || err)
  }
}

/**
 * Histerese do reconcile: não derruba sessão no 1º timeout/502 da Evolution
 * (falso positivo comum → usuário acha que “desconectou sozinho”).
 * - unreachable: precisa de N falhas seguidas
 * - notConnected (probe OK mas state ≠ open): N-1 falhas (mais confiável)
 */
const RECONCILE_UNREACHABLE_STREAK = Math.max(
  2,
  Math.min(8, Number(process.env.WHATSAPP_RECONCILE_UNREACHABLE_STREAK || 3)),
)
const RECONCILE_NOT_CONNECTED_STREAK = Math.max(
  1,
  Math.min(6, Number(process.env.WHATSAPP_RECONCILE_NOT_CONNECTED_STREAK || 2)),
)
/** instanceName → { unreachable, notConnected } */
const reconcileFailStreak = new Map()

function clearReconcileFailStreak(instanceName) {
  if (instanceName) reconcileFailStreak.delete(instanceName)
}

function bumpReconcileFailStreak(instanceName, kind) {
  const prev = reconcileFailStreak.get(instanceName) || { unreachable: 0, notConnected: 0 }
  if (kind === "unreachable") {
    prev.unreachable += 1
  } else {
    prev.notConnected += 1
    prev.unreachable = 0
  }
  reconcileFailStreak.set(instanceName, prev)
  return prev
}

/** Marca como desconectado sessões que a Evolution não responde (OOM/timeout). */
async function reconcileConnectedWhatsAppInstances() {
  const connections = await prisma.whatsAppConnection.findMany({
    // instanceName é obrigatório no schema — evitar `{ not: null }` (Prisma 6 rejeita).
    where: { connected: true },
    select: {
      userId: true,
      instanceName: true,
      evolutionHost: true,
      status: true,
      qrCode: true,
    },
    take: 40,
  })
  if (!connections.length) return

  const concurrency = 3
  let downgraded = 0
  let deferred = 0
  for (let i = 0; i < connections.length; i += concurrency) {
    const batch = connections.slice(i, i + concurrency)
    await Promise.all(
      batch.map(async (row) => {
        bindInstanceHost(row.instanceName, row.evolutionHost || "primary")
        try {
          const state = await getConnectionStateForProbe(row.instanceName)
          if (pickConnected(state)) {
            clearReconcileFailStreak(row.instanceName)
            return
          }
          const streak = bumpReconcileFailStreak(row.instanceName, "notConnected")
          if (streak.notConnected < RECONCILE_NOT_CONNECTED_STREAK || inBootGrace()) {
            deferred += 1
            console.warn(
              `[whatsapp-reconcile] ${row.instanceName} not-connected (${streak.notConnected}/${RECONCILE_NOT_CONNECTED_STREAK})${inBootGrace() ? " boot-grace" : ""} — aguardando confirmação`,
            )
            // Tentativa precoce de keep-alive (sem esperar streak completo).
            // Bloqueada no boot grace — deploy do CRM não reinicia sessão.
            if (streak.notConnected === 1 && !inBootGrace()) {
              void tryKeepAliveAfterClose(
                { prisma, emitWhatsAppToUser, formatConnectionPayload },
                {
                  userId: row.userId,
                  instanceName: row.instanceName,
                  evolutionHost: row.evolutionHost,
                  reason: row.status || "not_connected",
                },
              ).catch(() => {})
            }
            return
          }
          const conn = await markConnectionDisconnected(row.userId, row, { clearQr: false })
          clearReconcileFailStreak(row.instanceName)
          downgraded += 1
          emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(conn))
        } catch (err) {
          if (isEvolutionUnreachableError(err)) {
            const streak = bumpReconcileFailStreak(row.instanceName, "unreachable")
            if (streak.unreachable < RECONCILE_UNREACHABLE_STREAK || inBootGrace()) {
              deferred += 1
              console.warn(
                `[whatsapp-reconcile] ${row.instanceName} unreachable (${streak.unreachable}/${RECONCILE_UNREACHABLE_STREAK})${inBootGrace() ? " boot-grace" : ""}: ${err?.message || err}`,
              )
              return
            }
            const conn = await markConnectionDisconnected(row.userId, row, { clearQr: false })
            clearReconcileFailStreak(row.instanceName)
            downgraded += 1
            emitWhatsAppToUser(row.userId, "whatsapp:status", formatConnectionPayload(conn))
          } else {
            console.warn("[whatsapp-reconcile]", row.instanceName, err?.message || err)
          }
        }
      }),
    )
  }
  if (downgraded || deferred) {
    console.warn(
      `[whatsapp-reconcile] downgraded=${downgraded} deferred=${deferred} (unreachable≥${RECONCILE_UNREACHABLE_STREAK}, notConnected≥${RECONCILE_NOT_CONNECTED_STREAK})`,
    )
  }
}

async function warmAllEvolutionHosts() {
  const rows = await prisma.whatsAppConnection.findMany({
    select: { instanceName: true, evolutionHost: true },
  })
  await warmInstanceHostCache(rows)
  if (rows.length) {
    console.log(`[evolution] Cache de hosts aquecido (${rows.length} conexão(ões)).`)
  }
}

httpServer.listen(port, () => {
  try {
    const { setCalendarPrisma } = require("./lib/crmAiGoogleCalendar")
    setCalendarPrisma(prisma)
  } catch (err) {
    console.warn("[sdr-calendar] init:", err?.message || err)
  }
  initWebhookInbox({
    prisma,
    processRow: processWebhookInboxRow,
  })

  let shuttingDown = false
  const gracefulShutdown = async (signal) => {
    if (shuttingDown) return
    shuttingDown = true
    // Railway envia SIGKILL após RAILWAY_DEPLOYMENT_DRAINING_SECONDS (default config=40).
    const drainBudgetMs = Math.max(
      5_000,
      Math.min(120_000, (Number(process.env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS) || 40) * 1000 - 5_000),
    )
    console.warn(`[shutdown] ${signal} — drenando webhook inbox até ${drainBudgetMs}ms…`)
    setWebhookInboxDraining(true)
    try {
      const drain = await waitForWebhookInboxIdle(drainBudgetMs)
      console.warn(JSON.stringify({ tag: "shutdown", signal, drainBudgetMs, ...drain }))
    } catch (err) {
      console.warn("[shutdown] drain error:", err?.message || err)
    }
    try {
      await new Promise((resolve) => httpServer.close(() => resolve()))
    } catch {
      /* ignore */
    }
    process.exit(0)
  }
  process.on("SIGTERM", () => {
    void gracefulShutdown("SIGTERM")
  })
  process.on("SIGINT", () => {
    void gracefulShutdown("SIGINT")
  })

  void ensureDefaultPlans().catch((err) => console.error("[bootstrap] ensureDefaultPlans:", err?.message || err))
  void backfillAllUserOrganizations()
    .then((r) => {
      if (r.created > 0) console.log(`[bootstrap] backfill orgs: ${r.created} empresa(s) criada(s).`)
    })
    .catch((err) => console.error("[bootstrap] backfillAllUserOrganizations:", err?.message || err))
  void backfillWhatsAppPhoneDigits(prisma)
    .then((r) => {
      if (r.filled || r.cleared) {
        console.log(
          `[bootstrap] phoneDigits claim: filled=${r.filled} cleared=${r.cleared} scanned=${r.scanned}`,
        )
      }
    })
    .catch((err) => console.error("[bootstrap] backfillWhatsAppPhoneDigits:", err?.message || err))
  void syncLegacyCadenceStatus().catch((err) => console.error("[bootstrap] syncLegacyCadenceStatus:", err?.message || err))
  void migrateStoredX1Templates(prisma).catch((err) => console.error("[bootstrap] migrateStoredX1Templates:", err?.message || err))
  void warmAllEvolutionHosts()
    .then(() => refreshConnectedInstanceWebhooks())
    .catch((err) =>
      console.error("[bootstrap] evolution hosts/webhooks:", err?.message || err),
    )
  try {
    const { setGuardPrisma } = require("./lib/evolutionActionGuard")
    setGuardPrisma(prisma)
  } catch (err) {
    console.warn("[evo-guard] setGuardPrisma:", err?.message || err)
  }
  console.log(`Backend online na porta ${port}`)
  if (BOOT_GRACE_MS > 0) {
    console.log(
      `[boot-grace] ${Math.round(BOOT_GRACE_MS / 1000)}s — sem restart/logout/keep-alive em instâncias (deploy-safe).`,
    )
  }
  logStartupSecurityChecks()
  if (ENABLE_SCHEDULER) {
    setInterval(() => {
      if (schedulerTickBusy) return
      schedulerTickBusy = true
      processDueAutomations()
        .catch((err) => console.error("[scheduler] tick:", err?.message || err))
        .then(() => processPendingX1Deliveries(getX1Deps()))
        .catch((err) => console.error("[x1] scheduler:", err?.message || err))
        .then(() => processPendingCrmDeliveries(getCrmDeps()))
        .catch((err) => console.error("[crm] delivery scheduler:", err?.message || err))
        .then(() => processNoReplyFlows(getCrmDeps()))
        .catch((err) => console.error("[crm] no-reply flows:", err?.message || err))
        .then(() => processDueContactReminders(prisma, io))
        .catch((err) => console.error("[crm] reminders:", err?.message || err))
        .then(() => processPendingScheduledMessages(getCrmDeps()))
        .catch((err) => console.error("[mcp] scheduled send:", err?.message || err))
        .then(() => processDueLeadAlerts(getCrmDeps()))
        .catch((err) => console.error("[lead-alert] scheduler:", err?.message || err))
        .then(() => tickGroupStatusRules(prisma))
        .catch((err) => console.error("[status-rules] tick:", err?.message || err))
        .finally(() => {
          schedulerTickBusy = false
        })
    }, 30000)
    setInterval(() => {
      void tickGradualGroupMessageImports().catch((err) =>
        console.error("[msg-import] scheduler:", err?.message || err),
      )
    }, MESSAGE_SYNC_TICK_MS)
    console.log(`Agendador de automações e X1 ativo (tick 30s, max ${SCHEDULER_MAX_AUTOMATIONS_PER_TICK}/tick).`)
    console.log(`Importação gradual de mensagens de grupos a cada ${MESSAGE_SYNC_TICK_MS / 1000}s.`)

    // Disparo em massa: tick próprio, fora da cadeia de 30 s (cada número tem a sua trava).
    setInterval(() => {
      void require("./lib/disparos")
        .processarDisparos(getCrmDeps())
        .catch((err) => console.error("[disparos] tick:", err?.message || err))
    }, 5000)

    // Checklist diário: monta as listas a partir das 7h e confere o que já foi respondido.
    setInterval(() => {
      void require("./lib/checklist")
        .processarChecklists(io)
        .catch((err) => console.error("[checklist] tick:", err?.message || err))
    }, 60_000)

    let crmMaintenanceTicks = 0
    setInterval(() => {
      crmMaintenanceTicks += 1
      const full = crmMaintenanceTicks % 24 === 0
      void runCrmStorageMaintenance(prisma, { full }).catch((err) =>
        console.error("[crm-maintenance]", err?.message || err),
      )
    }, CRM_MAINTENANCE_INTERVAL_MS)
    console.log(
      `Manutenção CRM ativa (a cada ${CRM_MAINTENANCE_INTERVAL_MS / 60000} min — compacta raw e limpa entregas).`,
    )

    let reconcileBusy = false
    setInterval(() => {
      if (reconcileBusy) return
      reconcileBusy = true
      void reconcileConnectedWhatsAppInstances()
        .catch((err) => console.error("[whatsapp-reconcile]", err?.message || err))
        .finally(() => {
          reconcileBusy = false
        })
    }, WHATSAPP_RECONCILE_INTERVAL_MS)
    console.log(
      `Reconciliação WhatsApp ativa (a cada ${WHATSAPP_RECONCILE_INTERVAL_MS / 60000} min — detecta Evo morta).`,
    )

    {
      const crmSyncBoot = require("./lib/crmSync")
      if (typeof crmSyncBoot.syncSingleChat !== "function") {
        console.error(
          `[sync-health] FATAL no boot: crmSync.syncSingleChat não exportado — recuperação pós-zombie morta. keys=${JSON.stringify(Object.keys(crmSyncBoot || {}))}`,
        )
      } else {
        console.log("[sync-health] crmSync.syncSingleChat OK no boot")
        // SDR Vesto: mensagens que chegaram enquanto o backend estava fora (deploy/restart).
        setTimeout(() => {
          const { runVestoBootRecovery } = require("./lib/crmAiSdrRecovery")
          void heavyCrmJobSemaphore
            .run(() =>
              runVestoBootRecovery({
                ...getCrmDeps(),
                syncSingleChat: crmSyncBoot.syncSingleChat,
                extractIndividualChats: crmSyncBoot.extractIndividualChats,
              }),
            )
            .catch((err) => console.warn("[ai-sdr] boot recovery:", err?.message || err))
        }, Number(process.env.AI_SDR_BOOT_RECOVERY_DELAY_MS || 60_000)).unref?.()
      }
    }

    let syncHealthBusy = false
    setInterval(() => {
      if (syncHealthBusy) return
      syncHealthBusy = true
      void (async () => {
        try {
          const crmSync = require("./lib/crmSync")
          if (typeof crmSync.cancelStuckCrmSyncJobs === "function") {
            const stuck = await crmSync.cancelStuckCrmSyncJobs(prisma).catch(() => null)
            if (stuck?.cancelled) {
              console.warn(`[crm-sync] cancelou ${stuck.cancelled} job(s) running órfão(s)`)
            }
          }
        } catch (err) {
          console.warn("[crm-sync] cancelStuck:", err?.message || err)
        }
        await runWhatsappSyncHealthWatchdog({
          prisma,
          emitWhatsAppToUser,
          formatConnectionPayload,
          markConnectionDisconnected,
          scheduleBackfill: scheduleCrmBackfillAfterRecovery,
        })
      })()
        .catch((err) => console.error("[sync-health]", err?.message || err))
        .finally(() => {
          syncHealthBusy = false
        })
    }, WHATSAPP_SYNC_HEALTH_INTERVAL_MS)
    console.log(
      `Watchdog sync WhatsApp ativo (a cada ${WHATSAPP_SYNC_HEALTH_INTERVAL_MS / 1000}s — detecta sessão zombie sem webhook).`,
    )

    const { runLidOrphanTick, LID_ORPHAN_INTERVAL_MS } = require("./lib/crmLidOrphanJob")
    let lidOrphanBusy = false
    setInterval(() => {
      if (lidOrphanBusy) return
      lidOrphanBusy = true
      void runLidOrphanTick(getCrmDeps())
        .catch((err) => console.error("[lid-orphan]", err?.message || err))
        .finally(() => {
          lidOrphanBusy = false
        })
    }, LID_ORPHAN_INTERVAL_MS)
    console.log(
      `Job órfãos LID ativo (a cada ${LID_ORPHAN_INTERVAL_MS / 1000}s — resolve telefone + arquiva LID legado inativo).`,
    )

    // Arquivo comprimido das mensagens antigas da Evolution 2 (desligado sem EVO_ARCHIVE_ENABLED=true).
    require("./lib/evoArchive").startEvoArchiveSchedule({
      shouldStop: () => require("./lib/webhookInbox").isWebhookInboxDraining(),
    })

    // Sonda ativa Evo1 vs Evo2 — só leitura (whatsappNumbers no próprio número). Sem envio.
    const {
      runWhatsappSocketProbeTick,
      PROBE_ENABLED,
      PROBE_INTERVAL_MS,
      PROBE_AS_HARD_PROOF,
    } = require("./lib/whatsappSocketProbe")
    if (PROBE_ENABLED) {
      let probeBusy = false
      const runProbe = () => {
        if (probeBusy) return
        probeBusy = true
        void runWhatsappSocketProbeTick(prisma)
          .catch((err) => console.error("[socket-probe]", err?.message || err))
          .finally(() => {
            probeBusy = false
          })
      }
      // Primeira rodada ~90s após boot (não competir com warm/webhooks).
      setTimeout(runProbe, 90_000)
      setInterval(runProbe, PROBE_INTERVAL_MS)
      console.log(
        `Sonda socket WhatsApp ativa (a cada ${PROBE_INTERVAL_MS / 1000}s — whatsappNumbers self, sem envio; hardProof=${PROBE_AS_HARD_PROOF}).`,
      )
    }

    // Zombie por silêncio de UPSERT (UPDATE chega, UPSERT não) + modo ponte.
    const {
      runZombieUpsertSilenceTick,
      TICK_MS: ZOMBIE_UPSERT_TICK_MS,
    } = require("./lib/zombieUpsertSilence")
    let zombieUpsertBusy = false
    const runZombieUpsert = () => {
      if (zombieUpsertBusy) return
      zombieUpsertBusy = true
      void runZombieUpsertSilenceTick({
        ...getCrmDeps(),
        emitWhatsAppToUser,
        formatConnectionPayload,
      })
        .then((r) => {
          if (r?.marked || (r?.bridge && r.bridge.length)) {
            console.warn(JSON.stringify({ tag: "zombie-upsert-silence", ...r }))
          }
        })
        .catch((err) => console.error("[zombie-upsert]", err?.message || err))
        .finally(() => {
          zombieUpsertBusy = false
        })
    }
    setTimeout(runZombieUpsert, 120_000)
    setInterval(runZombieUpsert, ZOMBIE_UPSERT_TICK_MS)
    console.log(
      `Detector upsert_silence ativo (a cada ${ZOMBIE_UPSERT_TICK_MS / 1000}s — UPDATE sem UPSERT → restart/ponte/QR).`,
    )

    // Após subir, limpa mídia legada em entregas já concluídas (recuperação pós disco cheio).
    setTimeout(() => {
      void runCrmStorageMaintenance(prisma, { full: true }).catch((err) =>
        console.error("[crm-maintenance] boot:", err?.message || err),
      )
    }, 120000)
  }
})

/**
 * Rotas do módulo CRM (conversas 1:1, kanban, tags, atalhos, fluxos, agentes IA, sync).
 * Fábrica: recebe `io` para eventos em tempo real.
 */

const express = require("express")
const { z } = require("zod")
const { prisma } = require("../lib/prisma")
const { authMiddleware } = require("../lib/auth")
const { readUserFilter, assertUserInScope, getOrgMemberIds } = require("../lib/orgScope")
const {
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
  numberExistsOnWhatsapp,
  bindInstanceHost,
  saveContact,
  getBase64FromMediaMessage,
  extractMediaBase64Payload,
  restartInstance,
  reassertInstanceWebhook,
  getConnectionStateForProbe,
  pickConnected,
  pickStatus,
  deleteMessageForEveryone,
  updateMessageText,
  markMessagesAsRead,
} = require("../lib/evolution")
const {
  buildEvolutionQuotedPayload,
  mergeVestoRaw,
} = require("../lib/crmMessageActions")
const { enqueueUserSend } = require("../lib/sendQueue")
const { validateMediaContentSize } = require("../lib/mediaLimits")
const { createSemaphore } = require("../lib/semaphore")
const mediaDownloadSemaphore = createSemaphore(Number(process.env.MEDIA_DOWNLOAD_CONCURRENCY || 2))
const {
  formatContactRow,
  formatConversationRow,
  withLastMessageStatus,
  formatMessageRow,
  previewFromBody,
  emitCrmEvent,
  CONVERSATION_INCLUDE,
  normalizeMessageMediaKind,
  resolveEvolutionRecipient,
  propagateSavedNameToPhoneSiblings,
  ensureContactAndConversation,
} = require("../lib/crmCore")
const { startCrmSync, cancelCrmSync, getCrmSyncStatus } = require("../lib/crmSync")
const { syncContactProfiles, enqueueAvatarFetches } = require("../lib/crmProfile")
const { ensureMessageRaw, readStoredMessageMedia, buildOutboundMessageRaw, stripMediaBase64 } = require("../lib/crmMedia")
const {
  onStageChange,
  onTagRemoved,
  notifyTagAddedForContact,
  testFlowOnConversation,
  dispatchCrmMessageFlows,
  onHumanOutboundMessage,
  cancelPendingDeliveriesForFlow,
} = require("../lib/crmFlows")
const { importCrmPack } = require("../lib/crmPackImport")
const { processPendingCrmDeliveries, flushCrmDeliveries } = require("../lib/crmDelivery")
const { ensureWhatsAppConnected } = require("../lib/whatsappConnection")
const { pickAvatarFromPicturePayload, pickProfileFields } = require("../lib/crmProfile")
const { testAgentReply, generateSystemPrompt } = require("../lib/crmAiAgent")
const { parseKnowledgeUpload, loadKnowledgeChunks } = require("../lib/crmAiKnowledge")
const { encryptApiKey, last4, publicAiStatus, resolveOrgAiClient } = require("../lib/crmAiCredentials")
const { normalizeAudience, audienceError, agentCoversMember, agentInOrganization } = require("../lib/crmAiAudience")
const { registerCrmAnalysisRoutes } = require("./crmAnalysis")
const {
  logContactActivity,
  getContactActivityTimeline,
  deleteContactActivity,
  updateContactActivity,
  saveContactQuote,
  confirmContactPurchase,
} = require("../lib/crmContactActivity")
const {
  listContactReminders,
  createContactReminder,
  cancelContactReminder,
  listReminderAlerts,
  dismissReminderAlert,
  processDueContactReminders,
} = require("../lib/crmContactReminders")
const { listCrmSales } = require("../lib/crmSales")
const { ensureDefaultTags, isQualifiedTagName, resolveTagForContactUser, tagNameKey } = require("../lib/crmDefaults")
const { trackMetaForContactTag } = require("../lib/metaConversions")
const { reassignContactToSeller } = require("../lib/crmReassign")
const {
  unifyLidPhoneDuplicates,
  emitUnificationEvents,
  findContactByPhone,
} = require("../lib/crmContactMerge")
const { buildConversationSearchClauses, phoneDigitsFromValue } = require("../lib/participantIdentity")
const { deleteScopedContact, deleteScopedContacts, emitContactDeleted } = require("../lib/crmContactDelete")
const {
  previewContactImport,
  commitContactImport,
  listImportBatches,
  undoImportBatch,
  reportToCsv,
  MAX_ROWS_UI,
} = require("../lib/crmContactImport")
const {
  archiveContacts,
  unarchiveContacts,
  MAX_ARCHIVE_BATCH,
} = require("../lib/crmContactArchive")
const {
  confirmEvolutionDelivery,
  assertOutboundRecipient,
  extractProviderMessageId,
} = require("../lib/crmOutboundSend")
const {
  syncWhatsappLabelsForUser,
  getWhatsappLabelsStatus,
  mirrorStageChangeToWhatsapp,
  mirrorQualifiedTagToWhatsapp,
} = require("../lib/crmWhatsappLabels")
const {
  resolveStageForConversationUser,
  buildViewerStageRemap,
  applyViewerStageRemap,
} = require("../lib/crmKanbanStages")
const quadrosLib = require("../lib/crmQuadros")
const quadrosEmpresa = require("../lib/crmQuadrosEmpresa")

function isQuoteTagName(name) {
  const n = String(name || "").trim()
  return n === "Orçamento" || n.startsWith("Orçamento ")
}

/** Normaliza telefone digitado no CRM (BR): 10/11 dígitos → prefixa 55. */
function normalizeManualCrmPhone(input) {
  let digits = String(input || "").replace(/\D/g, "")
  if (!digits) return null
  if (digits.length === 10 || digits.length === 11) digits = `55${digits}`
  if (!digits.startsWith("55")) return null
  if (digits.length < 12 || digits.length > 13) return null
  return digits
}

const DEFAULT_STAGES = [
  { name: "Novo", color: "#38bdf8", isDefault: true },
  { name: "Em atendimento", color: "#fbbf24" },
  { name: "Negociando", color: "#a78bfa" },
  { name: "Fechado", color: "#34d399" },
]

async function ensureDefaultStages(userId) {
  const count = await prisma.crmKanbanStage.count({ where: { userId } })
  if (count === 0) {
    await prisma.crmKanbanStage.createMany({
      data: DEFAULT_STAGES.map((s, i) => ({ userId, sortOrder: i, ...s })),
    })
  }
  await ensureDefaultTags(userId)
}

function formatStageRow(stage, { withBoard = false, boards = null } = {}) {
  const row = {
    id: stage.id,
    name: stage.name,
    color: stage.color,
    sortOrder: stage.sortOrder,
    isDefault: stage.isDefault,
  }
  // Campo novo só quando o cliente pede quadros (resposta antiga fica byte a byte igual).
  if (withBoard) row.quadroId = quadrosLib.effectiveBoardId(stage, boards)
  return row
}

const SO_DONO_ETAPAS = { error: "SO_DONO", message: "As etapas dos quadros da empresa são definidas pelo dono." }

/** Flag de quadros desligada → 403 nas rotas novas (a UI nem mostra). */
async function requireQuadros(req, res) {
  if (await quadrosLib.isQuadrosEnabled(prisma, req.user.sub)) return true
  res.status(403).json({ error: "QUADROS_DESABILITADO", message: "Quadros não estão habilitados nesta conta." })
  return false
}

function formatTagRow(tag) {
  return { id: tag.id, name: tag.name, color: tag.color }
}

function formatQuickReplyRow(qr) {
  return {
    id: qr.id,
    shortcut: qr.shortcut,
    title: qr.title || "",
    body: qr.body,
    mediaType: qr.mediaType,
    mediaMime: qr.mediaMime || null,
    mediaName: qr.mediaName || null,
    hasMedia: qr.mediaType !== "none",
  }
}

function formatFlowRow(flow) {
  return {
    id: flow.id,
    name: flow.name,
    enabled: flow.enabled,
    enabledAt: flow.enabledAt?.toISOString?.() || flow.enabledAt || null,
    trigger: flow.trigger,
    conditions: flow.conditions || [],
    actions: flow.actions,
    cooldownPerContactHours: flow.cooldownPerContactHours,
    quietHours: flow.quietHours || null,
    cancelIfHumanReplies: flow.cancelIfHumanReplies !== false,
    createdAt: flow.createdAt.toISOString(),
  }
}

/** Stamp de ativação: só dispara/varre eventos a partir deste instante. */
function flowEnabledAtData(nextEnabled, previousEnabled) {
  if (nextEnabled === true && !previousEnabled) return { enabledAt: new Date() }
  if (nextEnabled === false) return { enabledAt: null }
  return {}
}

function validateFlowActions(actions) {
  for (const action of actions) {
    if (action.type !== "send_message") continue
    const hasBody =
      String(action.body || "").trim() ||
      (Array.isArray(action.bodyVariants) && action.bodyVariants.some((v) => String(v || "").trim()))
    const mediaType = action.mediaType || "none"
    if (!hasBody && mediaType === "none") {
      return "Ação Enviar mensagem precisa de texto ou mídia."
    }
    const err = validateMediaContentSize({
      body: action.body || "",
      mediaType,
      mediaBase64: action.mediaBase64,
      mediaMime: action.mediaMime,
      mediaName: action.mediaName,
    })
    if (err) return err
  }
  return null
}

function formatAgentRow(agent) {
  return {
    id: agent.id,
    name: agent.name,
    enabled: agent.enabled,
    systemPrompt: agent.systemPrompt,
    model: agent.model,
    temperature: agent.temperature,
    maxTokens: agent.maxTokens,
    maxRepliesPerConversation: agent.maxRepliesPerConversation,
    handoffKeywords: agent.handoffKeywords || [],
    quietHours: agent.quietHours || null,
    replyDelayMinSec: agent.replyDelayMinSec,
    replyDelayMaxSec: agent.replyDelayMaxSec,
    activationMode: agent.activationMode || "manual",
    activationConfig: agent.activationConfig || null,
    allowedTools: agent.allowedTools || [],
    allowedTagIds: agent.allowedTagIds || [],
    knowledgeText: agent.knowledgeText || "",
    promptTemplateId: agent.promptTemplateId || null,
    locale: agent.locale || "pt-BR",
    numberScope: agent.numberScope || "all",
    numberUserId: agent.numberUserId || null,
    boardScope: agent.boardScope || "all",
    boardUserId: agent.boardUserId || null,
    organizationId: agent.organizationId || null,
    createdAt: agent.createdAt.toISOString(),
  }
}

const quietHoursSchema = z
  .object({
    enabled: z.boolean(),
    start: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
    end: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
  })
  .nullable()
  .optional()

function createCrmRouter({ io }) {
  const router = express.Router()
  router.use(authMiddleware)

  function scopeWhere(req, extra = {}) {
    return { ...readUserFilter(req.dataScope), ...extra }
  }

  async function findScopedConversation(req, conversationId) {
    return prisma.crmConversation.findFirst({
      where: { id: conversationId, ...readUserFilter(req.dataScope) },
      include: CONVERSATION_INCLUDE,
    })
  }

  /**
   * Inbox pode listar msgs de conversas-irmãs (mesmo telefone / LID↔phone).
   * Edit/delete/forward precisam achar a msg nessas irmãs — não só em convo.id.
   */
  async function siblingConversationIdsFor(convo) {
    const ids = new Set([convo.id])
    const phoneDigits = String(convo.contact?.phone || "")
      .replace(/\D/g, "")
      .trim()
    if (phoneDigits.length < 8) return [...ids]
    try {
      const { phoneLookupVariants } = require("../lib/participantIdentity")
      const variants = phoneLookupVariants(phoneDigits)
      const siblings = await prisma.crmContact.findMany({
        where: {
          userId: convo.userId,
          id: { not: convo.contactId },
          OR: [
            { phone: { in: variants.slice(0, 24) } },
            { remoteJid: { in: variants.slice(0, 24).map((v) => `${v}@s.whatsapp.net`) } },
          ],
        },
        select: { id: true },
        take: 40,
      })
      if (!siblings.length) return [...ids]
      const extra = await prisma.crmConversation.findMany({
        where: { contactId: { in: siblings.map((s) => s.id) } },
        select: { id: true },
      })
      for (const c of extra) ids.add(c.id)
    } catch (err) {
      console.warn("[crm] siblingConversationIds:", err?.message || err)
    }
    return [...ids]
  }

  async function findMessageInConversationThread(convo, messageId) {
    const mid = String(messageId || "").trim()
    if (!mid || !convo?.id) return null
    const conversationIds = await siblingConversationIdsFor(convo)
    return prisma.crmMessage.findFirst({
      where: {
        conversationId: { in: conversationIds },
        OR: [{ id: mid }, { messageId: mid }],
      },
      include: {
        conversation: { select: { id: true, remoteJid: true, userId: true } },
      },
    })
  }

  async function findScopedContact(req, contactId) {
    return prisma.crmContact.findFirst({
      where: { id: contactId, ...readUserFilter(req.dataScope) },
    })
  }

  function canMutateAsActor(req, resourceUserId) {
    if (resourceUserId === req.user.sub) return true
    // Dono da empresa pode corrigir vendas/histórico da equipe no escopo.
    if (req.dataScope?.isOwner && assertUserInScope(req.dataScope, resourceUserId)) return true
    return false
  }

  async function resolveActorProfile(req) {
    const user = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: { id: true, name: true },
    })
    return { actorUserId: req.user.sub, actorName: user?.name || null }
  }

  const syncDeps = {
    prisma,
    io,
    findChats,
    findChatsPaginated,
    findContacts,
    fetchChatMessages,
    fetchProfile,
    fetchProfilePictureUrl,
    restartInstance,
    reassertInstanceWebhook,
    bindInstanceHost,
    getConnectionStateForProbe,
    pickConnected,
    pickStatus,
  }

  // ------------------------- Conversas -------------------------

  router.get("/conversations", async (req, res) => {
    const userId = req.user.sub
    await ensureDefaultStages(userId)

    const { status, stageId, tagId, q, sellerUserId } = req.query

    const where = scopeWhere(req)
    // Arquivada some da inbox por padrão; para revê-las é preciso pedir status=archived.
    if (status && ["open", "pending", "resolved", "archived"].includes(status)) where.status = status
    else where.status = { not: "archived" }
    // Grupos (@g.us) têm inbox própria — não misturar com conversas 1:1.
    where.NOT = { ...(where.NOT || {}), remoteJid: { endsWith: "@g.us" } }
    if (stageId === "none") where.kanbanStageId = null
    else if (stageId) where.kanbanStageId = String(stageId)
    // Quadros: ?quadroId=<id> filtra os cards daquele quadro (sem o parâmetro = igual a antes).
    if (req.query.quadroId && String(req.query.quadroId) !== "all") {
      const rb = await quadrosLib.resolveBoard(prisma, userId, String(req.query.quadroId), { permitirArquivado: true })
      if (!rb.ok) return res.status(404).json({ error: rb.error, message: rb.message })
      const clause = quadrosLib.conversationBoardClause(rb.board)
      if (clause) where.AND = [...(where.AND || []), clause]
    }
    // Soft-archive do contato: some do Kanban/inbox (exceto se status=archived explícito).
    const contactWhere = { ...(where.contact || {}) }
    if (status !== "archived") contactWhere.archived = false
    if (tagId) contactWhere.tags = { some: { tagId: String(tagId) } }
    if (Object.keys(contactWhere).length) where.contact = contactWhere
    // Dono/admin: filtrar inbox por membro da empresa (vendedor ou dono).
    if (sellerUserId && String(sellerUserId).trim()) {
      const sid = String(sellerUserId).trim()
      if (!req.dataScope?.isOwner) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "Apenas o dono da empresa pode filtrar por membro.",
        })
      }
      if (!assertUserInScope(req.dataScope, sid)) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "Membro fora do escopo da empresa.",
        })
      }
      where.userId = sid
    }

    const unifyIds = typeof where.userId === "string"
      ? [where.userId]
      : Array.isArray(where.userId?.in)
        ? where.userId.in
        : [userId]
    // Unificação LID em background — await aqui estourava o timeout do poll da inbox
    // (dona com milhares de contatos + download de mídia em paralelo).
    // No máximo 1 varredura a cada 2 min por conta (o poll da inbox chama isto a cada poucos segundos).
    void unifyLidPhoneDuplicates(prisma, { userIds: unifyIds, limit: 20, minIntervalMs: 2 * 60 * 1000 })
      .then((lidCleanup) => {
        for (const row of lidCleanup?.results || []) {
          emitUnificationEvents(emitCrmEvent, io, row.contact?.userId || userId, row)
        }
      })
      .catch(() => {})

    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || "100", 10) || 100))
    const offset = Math.max(0, parseInt(req.query.offset || "0", 10) || 0)
    if (q && String(q).trim()) {
      const term = String(q).trim()
      let clauses = []
      try {
        if (typeof buildConversationSearchClauses === "function") {
          clauses = buildConversationSearchClauses(term)
        } else {
          // Fallback se deploy parcial: nunca 500 na busca.
          const digits = String(term).replace(/\D/g, "")
          clauses = [
            { contact: { name: { contains: term, mode: "insensitive" } } },
            { contact: { pushName: { contains: term, mode: "insensitive" } } },
            { lastMessagePreview: { contains: term, mode: "insensitive" } },
          ]
          if (digits.length >= 3) {
            clauses.push({ contact: { phone: { contains: digits } } })
            clauses.push({ remoteJid: { contains: digits } })
            clauses.push({ contact: { remoteJid: { contains: digits } } })
          }
        }
      } catch (err) {
        console.error("[crm] search clauses:", err?.message || err)
        clauses = [
          { contact: { name: { contains: term, mode: "insensitive" } } },
          { contact: { pushName: { contains: term, mode: "insensitive" } } },
        ]
      }
      if (clauses.length) where.OR = clauses
    }

    const [total, rows] =
      req.query.includeTotal === "0"
        ? [null, await prisma.crmConversation.findMany({
            where,
            include: CONVERSATION_INCLUDE,
            orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
            skip: offset,
            take: limit,
          })]
        : await prisma.$transaction([
            prisma.crmConversation.count({ where }),
            prisma.crmConversation.findMany({
              where,
              include: CONVERSATION_INCLUDE,
              orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
              skip: offset,
              take: limit,
            }),
          ])

    // Dono vê estágios do próprio board: remapeia ids da equipe pelo nome da coluna.
    const stageRemap =
      req.dataScope?.isOwner && (req.dataScope.userIds?.length || 0) > 1
        ? await buildViewerStageRemap(prisma, {
            viewerUserId: userId,
            stageIds: rows.map((r) => r.kanbanStageId),
          })
        : new Map()

    const comStatus = await withLastMessageStatus(prisma, rows)
    return res.json({
      conversations: comStatus.map((r) => applyViewerStageRemap(formatConversationRow(r), stageRemap)),
      total: total ?? rows.length,
      limit,
      offset,
    })
  })

  router.get("/conversations/:id", async (req, res) => {
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    const [comStatus] = await withLastMessageStatus(prisma, [convo])
    let row = formatConversationRow(comStatus)
    if (req.dataScope?.isOwner && convo.userId !== req.user.sub && convo.kanbanStageId) {
      const remap = await buildViewerStageRemap(prisma, {
        viewerUserId: req.user.sub,
        stageIds: [convo.kanbanStageId],
      })
      row = applyViewerStageRemap(row, remap)
    }
    return res.json({ conversation: row })
  })

  router.get("/conversations/:id/messages", async (req, res) => {
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })

    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || "50", 10) || 50))
    const before = req.query.before ? new Date(String(req.query.before)) : null

    const phoneDigits = String(convo.contact?.phone || "").replace(/\D/g, "")
    let conversationIds = [convo.id]
    if (phoneDigits.length >= 8) {
      const siblings = await prisma.crmContact.findMany({
        where: {
          userId: convo.userId,
          phone: phoneDigits,
          id: { not: convo.contactId },
        },
        select: { id: true },
      })
      if (siblings.length) {
        const extraConvos = await prisma.crmConversation.findMany({
          where: { contactId: { in: siblings.map((s) => s.id) } },
          select: { id: true },
        })
        conversationIds = [...new Set([convo.id, ...extraConvos.map((c) => c.id)])]
      }
    }

    const where = { conversationId: { in: conversationIds } }
    if (before && !Number.isNaN(before.getTime())) where.timestamp = { lt: before }

    const rows = await prisma.crmMessage.findMany({
      where,
      orderBy: { timestamp: "desc" },
      take: limit,
      omit: { raw: true },
    })
    rows.reverse()

    return res.json({
      messages: rows.map(formatMessageRow),
      hasMore: rows.length === limit,
    })
  })

  router.get("/messages/:messageId/media", async (req, res) => {
    const msg = await prisma.crmMessage.findFirst({
      where: { id: req.params.messageId, ...readUserFilter(req.dataScope) },
    })
    if (!msg) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })

    const mediaKind = normalizeMessageMediaKind(msg.type)
    if (!mediaKind) {
      return res.status(400).json({ error: "NOT_MEDIA", message: "Esta mensagem não contém mídia." })
    }

    const stored = readStoredMessageMedia(msg)
    if (stored?.base64) {
      return res.json({
        kind: mediaKind,
        mimetype: stored.mimetype || msg.mediaMime || null,
        base64: stored.base64,
      })
    }
    // Foto ou vídeo de disparo: o arquivo fica guardado uma vez só, no disparo.
    if (msg.sentBySource === "campanha") {
      const destino = await prisma.crmDisparoDestino.findFirst({ where: { userId: msg.userId, conversationId: msg.conversationId, providerMessageId: msg.messageId }, select: { disparoId: true } })
      const midia = destino && (await prisma.crmDisparoMidia.findUnique({ where: { disparoId: destino.disparoId } }))
      if (midia) return res.json({ kind: mediaKind, mimetype: midia.mime, base64: Buffer.from(midia.dados).toString("base64") })
    }

    // Vídeo de campanha do SDR: idem, guardado uma vez só no painel dele.
    if (msg.source === "agent_media" && mediaKind === "video") {
      const { SOURCE_VIDEO } = require("../lib/crmAiSdrCampanhas")
      const envio = await prisma.crmDelivery.findFirst({ where: { userId: msg.userId, conversationId: msg.conversationId, providerMessageId: msg.messageId, sourceId: { startsWith: SOURCE_VIDEO } }, select: { sourceId: true } })
      const midia = envio && (await prisma.crmAiSdrMidia.findFirst({ where: { id: envio.sourceId.slice(SOURCE_VIDEO.length), userId: msg.userId } }))
      if (midia) return res.json({ kind: mediaKind, mimetype: midia.mime, base64: Buffer.from(midia.dados).toString("base64") })
    }

    const conn = await ensureWhatsAppConnected(prisma, msg.userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    const rawRecord = await ensureMessageRaw({ prisma, fetchChatMessages }, msg)
    if (!rawRecord || typeof rawRecord !== "object") {
      return res.status(409).json({ error: "MEDIA_UNAVAILABLE", message: "Mídia indisponível para esta mensagem." })
    }

    try {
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
        mimetype: media.mimetype || msg.mediaMime || null,
        base64: media.base64,
      })
    } catch (err) {
      console.error("[crm] media download failed:", err?.message || err)
      return res.status(502).json({
        error: "MEDIA_FETCH_FAILED",
        message: err?.message || "Falha ao baixar mídia do WhatsApp.",
      })
    }
  })

  router.post("/conversations/:id/send", async (req, res) => {
    const schema = z.object({
      body: z.string().max(4096).optional().default(""),
      mediaType: z.enum(["none", "image", "video", "audio", "document"]).optional().default("none"),
      mediaBase64: z.string().optional().nullable(),
      mediaMime: z.string().max(120).optional().nullable(),
      mediaName: z.string().max(255).optional().nullable(),
      quotedMessageId: z.string().max(120).optional().nullable(),
      orcamentoId: z.string().max(60).optional().nullable(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const content = parsed.data

    const mediaError = validateMediaContentSize(content)
    if (mediaError) return res.status(400).json({ error: "MEDIA_INVALID", message: mediaError })

    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    if (!canMutateAsActor(req, convo.userId)) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "Somente o vendedor responsável pode responder nesta conversa.",
      })
    }

    const userId = convo.userId
    const conn = await ensureWhatsAppConnected(prisma, userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    // Orçamento só vai para o contato dele: confere antes de mandar qualquer coisa.
    let orcamento = null
    if (content.orcamentoId) {
      orcamento = await prisma.crmOrcamento.findFirst({
        where: { id: content.orcamentoId, userId, contactId: convo.contactId },
      })
      if (!orcamento) {
        return res.status(404).json({ error: "NOT_FOUND", message: "Este orçamento não é deste contato." })
      }
    }

    let quotedRow = null
    if (content.quotedMessageId) {
      quotedRow = await prisma.crmMessage.findFirst({
        where: {
          conversationId: convo.id,
          OR: [{ id: content.quotedMessageId }, { messageId: content.quotedMessageId }],
        },
      })
    }

    try {
      const resp = await enqueueUserSend(userId, async () => {
        const to = assertOutboundRecipient(convo)
        const quoted = quotedRow
          ? buildEvolutionQuotedPayload(
              {
                messageId: quotedRow.messageId,
                fromMe: quotedRow.fromMe,
                body: quotedRow.body || "",
                raw: quotedRow.raw,
              },
              convo.remoteJid,
            )
          : null
        let sendResp
        if (content.mediaType === "audio") {
          const media = stripMediaBase64(content.mediaBase64)
          const mimetype = content.mediaMime || "audio/ogg; codecs=opus"
          sendResp = await sendWhatsAppAudio(conn.instanceName, to, {
            audio: media,
            mimetype,
            encoding: true,
          })
        } else if (content.mediaType !== "none") {
          const media = stripMediaBase64(content.mediaBase64)
          sendResp = await sendMedia(conn.instanceName, to, {
            mediatype: content.mediaType,
            media,
            mimetype: content.mediaMime || undefined,
            caption: content.body || undefined,
            fileName: content.mediaName || undefined,
            ...(quoted ? { quoted } : {}),
          })
        } else {
          sendResp = await sendText(conn.instanceName, to, content.body, quoted ? { quoted } : {})
        }
        const { messageId, crmStatus, ackOk, detail } = await confirmEvolutionDelivery(
          { fetchChatMessages, findMessageById },
          {
            instanceName: conn.instanceName,
            conversation: convo,
            to,
            resp: sendResp,
            context: content.mediaType !== "none" ? `mídia (${content.mediaType})` : "texto",
            mediaType: content.mediaType,
          },
        )
        return {
          ...sendResp,
          key: { ...(sendResp?.key || {}), id: messageId },
          _crmStatus: crmStatus,
          _ackOk: ackOk,
          _ackDetail: detail,
        }
      })

      const providerMessageId = resp?.key?.id || extractProviderMessageId(resp)
      const now = new Date()
      const hasMedia = content.mediaType !== "none"
      const mediaB64 = hasMedia ? stripMediaBase64(content.mediaBase64) : null
      const storedMime =
        content.mediaType === "audio"
          ? resp?._vestoAudio?.mimetype || content.mediaMime || "audio/ogg; codecs=opus"
          : content.mediaMime || null
      let messageRaw = hasMedia
        ? buildOutboundMessageRaw({
            providerMessageId,
            remoteJid: convo.remoteJid,
            evolutionResp: resp,
            mediaBase64: mediaB64,
            mediaMime: storedMime,
            mediaName: content.mediaName,
          })
        : null
      if (quotedRow) {
        messageRaw = mergeVestoRaw(messageRaw, {
          quotedMessageId: quotedRow.messageId,
          quotedFromMe: Boolean(quotedRow.fromMe),
          quotedPreview: String(quotedRow.body || "").slice(0, 200) || previewFromBody(quotedRow.body, quotedRow.type),
        })
      }

      const message = await prisma.crmMessage.upsert({
        where: {
          conversationId_messageId: { conversationId: convo.id, messageId: providerMessageId },
        },
        create: {
          userId,
          conversationId: convo.id,
          messageId: providerMessageId,
          fromMe: true,
          type: content.mediaType === "none" ? "text" : content.mediaType,
          body: content.body || "",
          mediaMime: storedMime,
          status: resp?._crmStatus || "sent",
          source: "manual",
          sentBySource: "humano",
          sentByUserId: userId,
          timestamp: now,
          raw: messageRaw,
        },
        update: {
          body: content.body || "",
          type: content.mediaType === "none" ? "text" : content.mediaType,
          mediaMime: storedMime,
          status: resp?._crmStatus || "sent",
          source: "manual",
          sentBySource: "humano",
          sentByUserId: userId,
          raw: messageRaw ?? undefined,
        },
      })

      const updated = await prisma.crmConversation.update({
        where: { id: convo.id },
        data: {
          lastMessageAt: now,
          lastMessagePreview: previewFromBody(content.body, content.mediaType === "none" ? "text" : content.mediaType),
          lastMessageFromMe: true,
          noReplySinceAt: now,
          status: convo.status === "resolved" ? "open" : convo.status,
        },
        include: CONVERSATION_INCLUDE,
      })

      emitCrmEvent(io, userId, "crm:message", {
        conversationId: convo.id,
        message: formatMessageRow(message),
        conversation: formatConversationRow(updated),
      })

      emitCrmEvent(io, userId, "crm:message_status", {
        conversationId: convo.id,
        messageId: providerMessageId,
        status: message.status,
        message: formatMessageRow(message),
      })

      onHumanOutboundMessage({ prisma, io, sendText }, { conversationId: convo.id, userId }).catch((err) =>
        console.warn("[crm-flow] cancel on human send:", err?.message || err),
      )

      try {
        const { pauseSdrForManualReply } = require("../lib/crmAiSdrVesto")
        pauseSdrForManualReply({ prisma, io }, convo.id, userId).catch((err) =>
          console.warn("[ai-sdr] pause manual:", err?.message || err),
        )
      } catch {
        /* SDR opcional */
      }

      if (resp?._ackOk === false) {
        return res.status(502).json({
          error: "DELIVERY_NOT_CONFIRMED",
          message: resp?._ackDetail || "WhatsApp não confirmou a entrega.",
          crmMessage: formatMessageRow(message),
          conversation: formatConversationRow(updated),
        })
      }

      // A mensagem já saiu: falha aqui não pode virar erro de envio, senão a pessoa reenvia.
      let orcamentoEnviado = null
      if (orcamento) {
        try {
          const { registrarEnvio } = require("./crmOrcamentos")
          orcamentoEnviado = await registrarEnvio({ prisma, io, orcamento, actor: await resolveActorProfile(req) })
        } catch (err) {
          console.error("[orcamentos] registrar envio:", err?.message || err)
        }
      }

      return res.json({
        message: formatMessageRow(message),
        conversation: formatConversationRow(updated),
        ...(orcamento ? { orcamentoEnviado } : {}),
      })
    } catch (err) {
      console.error("[crm] envio manual falhou:", err?.message || err)
      return res.status(502).json({ error: "SEND_FAILED", message: "Falha ao enviar. Tente novamente." })
    }
  })

  router.post("/conversations/:id/read", async (req, res) => {
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    const updated = await prisma.crmConversation.update({
      where: { id: convo.id },
      data: { unreadCount: 0 },
      include: CONVERSATION_INCLUDE,
    })
    emitCrmEvent(io, convo.userId, "crm:conversation", { conversation: formatConversationRow(updated) })

    // Marca no WhatsApp as inbound recentes como lidas (ticks azuis para o contato)
    try {
      const conn = await ensureWhatsAppConnected(prisma, convo.userId)
      if (conn) {
        const recentInbound = await prisma.crmMessage.findMany({
          where: { conversationId: convo.id, fromMe: false },
          orderBy: { timestamp: "desc" },
          take: 20,
          select: { messageId: true },
        })
        if (recentInbound.length) {
          await markMessagesAsRead(
            conn.instanceName,
            recentInbound.map((m) => ({
              remoteJid: convo.remoteJid,
              id: m.messageId,
              fromMe: false,
            })),
          ).catch(() => {})
        }
      }
    } catch {
      /* best-effort */
    }

    return res.json({ conversation: formatConversationRow(updated) })
  })

  /** Editar mensagem própria (texto). */
  router.patch("/conversations/:id/messages/:messageId", async (req, res) => {
    const schema = z.object({ body: z.string().min(1).max(4096) })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Texto inválido." })

    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    if (!canMutateAsActor(req, convo.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão nesta conversa." })
    }

    const msg = await findMessageInConversationThread(convo, req.params.messageId)
    if (!msg) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })
    if (!msg.fromMe) {
      return res.status(400).json({ error: "NOT_OWN", message: "Só é possível editar suas mensagens." })
    }
    if (String(msg.type || "").toLowerCase() !== "text") {
      return res.status(400).json({ error: "NOT_TEXT", message: "Só é possível editar mensagens de texto." })
    }
    if (msg.raw?._vesto?.deleted) {
      return res.status(400).json({ error: "DELETED", message: "Mensagem já foi apagada." })
    }

    const conn = await ensureWhatsAppConnected(prisma, convo.userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    const msgRemoteJid = msg.conversation?.remoteJid || convo.remoteJid
    const emitConversationId = msg.conversationId || convo.id

    try {
      const to = assertOutboundRecipient({ ...convo, remoteJid: msgRemoteJid })
      await updateMessageText(conn.instanceName, {
        number: to,
        text: parsed.data.body,
        key: {
          remoteJid: msgRemoteJid,
          fromMe: true,
          id: msg.messageId,
        },
      })
      const updated = await prisma.crmMessage.update({
        where: { id: msg.id },
        data: {
          body: parsed.data.body,
          raw: mergeVestoRaw(msg.raw, { editedAt: new Date().toISOString() }),
        },
      })
      const formatted = formatMessageRow(updated)
      emitCrmEvent(io, convo.userId, "crm:message", {
        conversationId: emitConversationId,
        message: formatted,
      })
      // Também notifica a conversa aberta na UI (pode ser a irmã).
      if (emitConversationId !== convo.id) {
        emitCrmEvent(io, convo.userId, "crm:message", {
          conversationId: convo.id,
          message: formatted,
        })
      }
      return res.json({ message: formatted })
    } catch (err) {
      console.error("[crm] edit message:", err?.message || err)
      return res.status(502).json({ error: "EDIT_FAILED", message: "Não foi possível editar a mensagem." })
    }
  })

  /** Apagar mensagem para todos. */
  router.delete("/conversations/:id/messages/:messageId", async (req, res) => {
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    if (!canMutateAsActor(req, convo.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão nesta conversa." })
    }

    const msg = await findMessageInConversationThread(convo, req.params.messageId)
    if (!msg) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })
    if (!msg.fromMe) {
      return res.status(400).json({ error: "NOT_OWN", message: "Só é possível apagar suas mensagens." })
    }

    const conn = await ensureWhatsAppConnected(prisma, convo.userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    const msgRemoteJid = msg.conversation?.remoteJid || convo.remoteJid
    const emitConversationId = msg.conversationId || convo.id

    try {
      await deleteMessageForEveryone(conn.instanceName, {
        id: msg.messageId,
        remoteJid: msgRemoteJid,
        fromMe: true,
      })
      const updated = await prisma.crmMessage.update({
        where: { id: msg.id },
        data: {
          body: "",
          type: "deleted",
          mediaMime: null,
          raw: mergeVestoRaw(msg.raw, { deleted: true, deletedAt: new Date().toISOString() }),
        },
      })
      const formatted = formatMessageRow(updated)
      emitCrmEvent(io, convo.userId, "crm:message", {
        conversationId: emitConversationId,
        message: formatted,
      })
      if (emitConversationId !== convo.id) {
        emitCrmEvent(io, convo.userId, "crm:message", {
          conversationId: convo.id,
          message: formatted,
        })
      }
      return res.json({ message: formatted })
    } catch (err) {
      console.error("[crm] delete message:", err?.message || err)
      return res.status(502).json({ error: "DELETE_FAILED", message: "Não foi possível apagar a mensagem." })
    }
  })

  /** Encaminhar mensagem para outras conversas (reenvia conteúdo). */
  router.post("/conversations/:id/messages/:messageId/forward", async (req, res) => {
    const schema = z.object({
      targetConversationIds: z.array(z.string().min(1)).min(1).max(10),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Selecione ao menos um destino." })
    }

    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    if (!canMutateAsActor(req, convo.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão nesta conversa." })
    }

    const msg = await findMessageInConversationThread(convo, req.params.messageId)
    if (!msg) return res.status(404).json({ error: "NOT_FOUND", message: "Mensagem não encontrada." })
    if (msg.raw?._vesto?.deleted || msg.type === "deleted") {
      return res.status(400).json({ error: "DELETED", message: "Não é possível encaminhar mensagem apagada." })
    }

    const conn = await ensureWhatsAppConnected(prisma, convo.userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    const mediaKind = normalizeMessageMediaKind(msg.type)
    let mediaBase64 = null
    let mediaMime = msg.mediaMime || null
    if (mediaKind) {
      try {
        const stored = readStoredMessageMedia(msg)
        if (stored?.base64) {
          mediaBase64 = stored.base64
          mediaMime = stored.mimetype || mediaMime
        } else {
          const rawRecord = await ensureMessageRaw({ prisma, fetchChatMessages }, msg)
          if (rawRecord) {
            const resp = await getBase64FromMediaMessage(conn.instanceName, rawRecord, {
              convertToMp4: mediaKind === "video",
            })
            const media = extractMediaBase64Payload(resp)
            mediaBase64 = media?.base64 || null
            mediaMime = media?.mimetype || mediaMime
          }
        }
      } catch {
        mediaBase64 = null
      }
      if (!mediaBase64) {
        return res.status(400).json({
          error: "MEDIA_UNAVAILABLE",
          message: "Não foi possível carregar a mídia para encaminhar.",
        })
      }
    }

    const results = []
    for (const targetId of parsed.data.targetConversationIds) {
      const target = await findScopedConversation(req, targetId)
      if (!target) {
        results.push({ conversationId: targetId, ok: false, error: "NOT_FOUND" })
        continue
      }
      if (!canMutateAsActor(req, target.userId)) {
        results.push({ conversationId: targetId, ok: false, error: "FORBIDDEN" })
        continue
      }
      try {
        const to = assertOutboundRecipient(target)
        let sendResp
        if (mediaKind === "audio") {
          sendResp = await sendWhatsAppAudio(conn.instanceName, to, {
            audio: mediaBase64,
            mimetype: mediaMime || "audio/ogg; codecs=opus",
            encoding: true,
          })
        } else if (mediaKind) {
          sendResp = await sendMedia(conn.instanceName, to, {
            mediatype: mediaKind,
            media: mediaBase64,
            mimetype: mediaMime || undefined,
            caption: msg.body || undefined,
          })
        } else {
          sendResp = await sendText(conn.instanceName, to, msg.body || "")
        }
        const providerMessageId = sendResp?.key?.id || extractProviderMessageId(sendResp) || `fwd-${Date.now()}`
        const now = new Date()
        const created = await prisma.crmMessage.create({
          data: {
            userId: target.userId,
            conversationId: target.id,
            messageId: providerMessageId,
            fromMe: true,
            type: mediaKind || "text",
            body: msg.body || "",
            mediaMime: mediaMime,
            status: "sent",
            source: "manual",
            sentBySource: "humano",
            sentByUserId: target.userId,
            timestamp: now,
            raw: mergeVestoRaw(null, { forwardedFrom: msg.messageId }),
          },
        })
        await prisma.crmConversation.update({
          where: { id: target.id },
          data: {
            lastMessageAt: now,
            lastMessagePreview: previewFromBody(msg.body, mediaKind || "text"),
            lastMessageFromMe: true,
            noReplySinceAt: now,
          },
        })
        emitCrmEvent(io, target.userId, "crm:message", {
          conversationId: target.id,
          message: formatMessageRow(created),
        })
        onHumanOutboundMessage({ prisma, io, sendText }, { conversationId: target.id, userId: target.userId }).catch(
          (err) => console.warn("[crm-flow] cancel on forward:", err?.message || err),
        )
        results.push({ conversationId: targetId, ok: true, messageId: created.id })
      } catch (err) {
        console.error("[crm] forward:", err?.message || err)
        results.push({ conversationId: targetId, ok: false, error: "SEND_FAILED" })
      }
    }

    const okCount = results.filter((r) => r.ok).length
    return res.json({ forwarded: okCount, results })
  })

  /** Re-dispara fluxos automáticos (mesmo caminho do webhook) — não consome teto global. */
  router.post("/conversations/:id/redispatch-flows", async (req, res) => {
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })

    const lastInbound = await prisma.crmMessage.findFirst({
      where: {
        conversationId: convo.id,
        fromMe: false,
        source: { notIn: ["flow", "ai"] },
      },
      orderBy: { timestamp: "desc" },
    })
    if (!lastInbound) {
      return res.status(400).json({ error: "NO_INBOUND", message: "Conversa sem mensagem inbound do contato." })
    }

    const priorInbound = await prisma.crmMessage.count({
      where: {
        conversationId: convo.id,
        fromMe: false,
        id: { not: lastInbound.id },
        source: { notIn: ["flow", "ai"] },
        timestamp: { lt: lastInbound.timestamp },
      },
    })

    const flowDeps = { prisma, io, sendText, sendMedia, sendWhatsAppAudio, sendPresence, fetchChatMessages, findMessageById }
    try {
      await dispatchCrmMessageFlows(
        flowDeps,
        {
          message: lastInbound,
          conversation: convo,
          isNewConversation: priorInbound === 0,
          dispatchNewConversation: priorInbound === 0,
          shouldDispatchFlows: true,
        },
        { includeAi: false },
      )
      const flush = await flushCrmDeliveries(flowDeps, { conversationId: convo.id, maxMs: 90000 })
      const runs = await prisma.crmFlowRun.findMany({
        where: { conversationId: convo.id, createdAt: { gte: new Date(Date.now() - 120000) } },
        orderBy: { createdAt: "desc" },
        take: 10,
      })
      return res.json({
        ok: true,
        flushed: flush.flushed,
        runs: runs.map((r) => ({ status: r.status, detail: r.detail, createdAt: r.createdAt.toISOString() })),
      })
    } catch (err) {
      console.error("[crm] redispatch-flows:", err?.message || err)
      return res.status(500).json({ error: "REDISPATCH_FAILED", message: "Falha ao re-disparar fluxos." })
    }
  })

  router.patch("/conversations/:id", async (req, res) => {
    const schema = z.object({
      status: z.enum(["open", "pending", "resolved", "archived"]).optional(),
      kanbanStageId: z.string().nullable().optional(),
      kanbanOrder: z.number().int().min(0).optional(),
      aiEnabled: z.boolean().optional(),
      aiAgentId: z.string().nullable().optional(),
      assignedTo: z.enum(["human", "ai"]).optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND", message: "Conversa não encontrada." })
    if (!canMutateAsActor(req, convo.userId)) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "Somente o vendedor responsável pode alterar esta conversa.",
      })
    }

    const userId = convo.userId
    const data = { ...parsed.data }
    if (Object.prototype.hasOwnProperty.call(parsed.data, "kanbanStageId")) {
      const resolved = await resolveStageForConversationUser(prisma, {
        stageId: parsed.data.kanbanStageId,
        targetUserId: userId,
        dataScope: req.dataScope,
      })
      if (!resolved.ok) {
        return res.status(400).json({ error: resolved.error, message: resolved.message })
      }
      data.kanbanStageId = resolved.stageId
    }
    if (data.aiAgentId) {
      const agent = await prisma.crmAiAgent.findFirst({ where: { id: data.aiAgentId } })
      const visible =
        agent &&
        agentInOrganization(agent, req.dataScope) &&
        agentCoversMember(agent, userId)
      if (!visible) return res.status(400).json({ error: "AGENT_NOT_FOUND", message: "Agente inválido para este número." })
    }
    if (data.aiEnabled === true) data.assignedTo = "ai"
    if (data.aiEnabled === false && !data.assignedTo) data.assignedTo = "human"

    const updated = await prisma.crmConversation.update({
      where: { id: convo.id },
      data,
      include: CONVERSATION_INCLUDE,
    })

    // Emite com estágio remapeado para o board do ator (dono) quando o lead é da equipe.
    let emitted = formatConversationRow(updated)
    if (req.dataScope?.isOwner && updated.userId !== req.user.sub && updated.kanbanStageId) {
      const remap = await buildViewerStageRemap(prisma, {
        viewerUserId: req.user.sub,
        stageIds: [updated.kanbanStageId],
      })
      emitted = applyViewerStageRemap(emitted, remap)
    }
    emitCrmEvent(io, userId, "crm:conversation", { conversation: emitted })
    if (req.user.sub !== userId) {
      emitCrmEvent(io, req.user.sub, "crm:conversation", { conversation: emitted })
    }

    // "Esperando a gente": encerrar a conversa ou devolver de fato para a IA encerra a espera.
    const humanPending = require("../lib/humanPending")
    if (["resolved", "archived"].includes(data.status)) {
      await humanPending.closeForConversation(prisma, convo.id, "conversa_encerrada", { by: req.user.sub })
    } else if (data.aiEnabled === true) {
      await humanPending.closeIfAgentBack(prisma, convo.id, req.user.sub)
    }

    // Interruptor "Atendimento por IA" na conta de um agente v2: liga/desliga o agente nessa conversa.
    if (typeof parsed.data.aiEnabled === "boolean") {
      await require("../lib/agents/engine")
        .onConversationAiToggled({ prisma, io }, { conversation: updated, aiEnabled: parsed.data.aiEnabled, actor: req.user.sub })
        .catch((err) => console.warn("[agents] interruptor IA:", err?.message || err))
    }

    const stagePatched = Object.prototype.hasOwnProperty.call(parsed.data, "kanbanStageId")
    const nextStageId = stagePatched ? data.kanbanStageId || null : undefined
    const stageChanged =
      stagePatched && (nextStageId || null) !== (convo.kanbanStageId || null)
    if (stageChanged) {
      const stage = nextStageId
        ? await prisma.crmKanbanStage.findUnique({ where: { id: nextStageId } })
        : null
      logContactActivity(prisma, {
        userId,
        contactId: convo.contactId,
        type: "stage_changed",
        payload: {
          stageId: nextStageId,
          stageName: stage?.name || (nextStageId ? null : "Sem estágio"),
          source: "crm_ui",
        },
      }).catch((err) => console.error("[crm-activity] stage_changed:", err?.message || err))

      onStageChange(
        { prisma, io, sendText },
        {
          conversation: updated,
          stageId: nextStageId,
          previousStageId: convo.kanbanStageId || null,
          cancelBrokenConditions: true,
        },
      ).catch((err) => console.error("[crm-flow] stage_change:", err?.message || err))

      mirrorStageChangeToWhatsapp(prisma, {
        userId,
        conversation: updated,
        previousStageId: convo.kanbanStageId || null,
        nextStageId: nextStageId || null,
      }).catch((err) => console.warn("[wa-labels] mirror:", err?.message || err))
    }

    return res.json({ conversation: emitted })
  })

  // ------------------------- Contatos -------------------------

  router.post("/contacts/bulk-delete", async (req, res) => {
    const schema = z.object({
      contactIds: z.array(z.string().min(1)).min(1).max(500),
      /** Confirmação explícita da UI (dupla confirmação). */
      confirmPhrase: z.string().optional(),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe entre 1 e 500 leads por requisição." })
    }
    if (String(parsed.data.confirmPhrase || "").trim().toUpperCase() !== "EXCLUIR") {
      return res.status(400).json({
        error: "CONFIRMATION_REQUIRED",
        message: 'Digite EXCLUIR para confirmar a exclusão definitiva. Prefira arquivar quando possível.',
      })
    }

    const scoped = []
    const forbidden = []
    const notFound = []

    for (const contactId of parsed.data.contactIds) {
      const contact = await findScopedContact(req, contactId)
      if (!contact) {
        notFound.push(contactId)
        continue
      }
      if (!canMutateAsActor(req, contact.userId)) {
        forbidden.push(contactId)
        continue
      }
      scoped.push(contactId)
    }

    if (!scoped.length) {
      const status = forbidden.length ? 403 : 404
      return res.status(status).json({
        error: forbidden.length ? "FORBIDDEN" : "NOT_FOUND",
        message: forbidden.length
          ? "Sem permissão para excluir um ou mais leads selecionados."
          : "Nenhum lead encontrado para excluir.",
        notFound,
        forbidden,
      })
    }

    // Só apaga no nosso banco. Nunca chama Evolution/WhatsApp do celular.
    const result = await deleteScopedContacts(prisma, scoped)
    for (const row of result.deleted) {
      emitContactDeleted(io, emitCrmEvent, row)
    }

    return res.json({
      ok: true,
      deleted: result.deleted.length,
      deletedIds: result.deleted.map((r) => r.contactId),
      notFound: [...notFound, ...result.notFound],
      forbidden,
      whatsappUntouched: true,
    })
  })

  router.post("/contacts/bulk-archive", async (req, res) => {
    const schema = z.object({
      contactIds: z.array(z.string().min(1)).min(1).max(MAX_ARCHIVE_BATCH),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: `Informe entre 1 e ${MAX_ARCHIVE_BATCH} leads por requisição.`,
      })
    }

    const scoped = []
    const forbidden = []
    const notFound = []
    for (const contactId of parsed.data.contactIds) {
      const contact = await findScopedContact(req, contactId)
      if (!contact) {
        notFound.push(contactId)
        continue
      }
      if (!canMutateAsActor(req, contact.userId)) {
        forbidden.push(contactId)
        continue
      }
      scoped.push(contactId)
    }
    if (!scoped.length) {
      return res.status(forbidden.length ? 403 : 404).json({
        error: forbidden.length ? "FORBIDDEN" : "NOT_FOUND",
        message: forbidden.length
          ? "Sem permissão para arquivar um ou mais leads."
          : "Nenhum lead encontrado para arquivar.",
        notFound,
        forbidden,
      })
    }

    const result = await archiveContacts(req.user.sub, scoped, {
      createdBy: "ui",
      actorUserId: req.user.sub,
      applyBaseAntiga: true,
    })
    if (result.erro) return res.status(400).json({ error: "ARCHIVE_ERROR", message: result.erro })
    return res.json({ ...result, notFound, forbidden, whatsappUntouched: true })
  })

  router.post("/contacts/bulk-unarchive", async (req, res) => {
    const schema = z.object({
      contactIds: z.array(z.string().min(1)).min(1).max(MAX_ARCHIVE_BATCH),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: `Informe entre 1 e ${MAX_ARCHIVE_BATCH} leads por requisição.`,
      })
    }

    const scoped = []
    const forbidden = []
    const notFound = []
    for (const contactId of parsed.data.contactIds) {
      const contact = await findScopedContact(req, contactId)
      if (!contact) {
        notFound.push(contactId)
        continue
      }
      if (!canMutateAsActor(req, contact.userId)) {
        forbidden.push(contactId)
        continue
      }
      scoped.push(contactId)
    }
    if (!scoped.length) {
      return res.status(forbidden.length ? 403 : 404).json({
        error: forbidden.length ? "FORBIDDEN" : "NOT_FOUND",
        notFound,
        forbidden,
      })
    }

    const result = await unarchiveContacts(req.user.sub, scoped, {
      createdBy: "ui",
      actorUserId: req.user.sub,
    })
    if (result.erro) return res.status(400).json({ error: "UNARCHIVE_ERROR", message: result.erro })
    return res.json({ ...result, notFound, forbidden })
  })

  router.delete("/contacts/:id", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para excluir este lead." })
    }

    const result = await deleteScopedContact(prisma, contact.id)
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    }

    emitContactDeleted(io, emitCrmEvent, result)
    return res.json({ ok: true, contactId: result.contactId, conversationId: result.conversationId })
  })

  /** Cria contato/conversa manualmente (ou reabre se o telefone já existir). */
  router.post("/contacts", async (req, res) => {
    const schema = z.object({
      phone: z.string().min(8).max(32),
      name: z.string().max(120).optional().nullable(),
      notes: z.string().max(4000).optional().nullable(),
      sellerUserId: z.string().min(1).optional().nullable(),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe um telefone válido." })
    }

    const phone = normalizeManualCrmPhone(parsed.data.phone) || phoneDigitsFromValue(parsed.data.phone)
    if (!phone) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Telefone inválido. Use DDD + número (ex.: 11987654321).",
      })
    }

    let targetUserId = req.user.sub
    const sellerUserId = parsed.data.sellerUserId ? String(parsed.data.sellerUserId).trim() : ""
    if (sellerUserId) {
      if (!req.dataScope?.isOwner) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "Apenas o dono da empresa pode atribuir o contato a um vendedor.",
        })
      }
      if (!assertUserInScope(req.dataScope, sellerUserId)) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Vendedor fora da empresa." })
      }
      targetUserId = sellerUserId
    }

    let remoteJid = `${phone}@s.whatsapp.net`
    const existing = await findContactByPhone(prisma, { userId: targetUserId, phone })
    const created = !existing

    const name = parsed.data.name != null ? String(parsed.data.name).trim() || null : null
    const notes = parsed.data.notes != null ? String(parsed.data.notes).trim() : null

    // Valida se o número existe no WhatsApp antes de criar (contato novo).
    // Contato já existente: só reabre o chat, sem bloquear.
    if (created) {
      const conn = await ensureWhatsAppConnected(prisma, targetUserId)
      if (!conn?.connected || !conn.instanceName) {
        return res.status(400).json({
          error: "WHATSAPP_DISCONNECTED",
          message: "Conecte o WhatsApp para verificar se o número está correto.",
        })
      }
      bindInstanceHost(conn.instanceName, conn.evolutionHost || "primary")
      let check = await numberExistsOnWhatsapp(conn.instanceName, phone)
      // Retry curto: sessão Home Lisas às vezes flutua CONNECTING e a 1ª checagem falha.
      if (!check.ok) {
        await new Promise((r) => setTimeout(r, 700))
        check = await numberExistsOnWhatsapp(conn.instanceName, phone)
      }
      if (!check.ok) {
        // Sessão Evolution morta (Connection Closed) apesar de state=open — pede reconectar.
        if (check.reason === "session_closed" || /connection\s*closed/i.test(String(check.error || ""))) {
          try {
            await prisma.whatsAppConnection.update({
              where: { userId: targetUserId },
              data: {
                connected: false,
                status: "CLOSE",
                syncHealth: "STALE",
                lastSync: new Date(),
              },
            })
          } catch (_) {
            /* best-effort */
          }
          return res.status(400).json({
            error: "WHATSAPP_DISCONNECTED",
            message:
              "WhatsApp desconectado (sessão inválida). Reconecte o WhatsApp e tente adicionar o contato de novo.",
          })
        }
        // Não bloqueia criação: falha da API/sonda ≠ número inválido. Loga e segue.
        console.warn(
          JSON.stringify({
            tag: "crm",
            action: "create_contact_check_skipped",
            userId: targetUserId,
            instance: conn.instanceName,
            phoneSuffix: phone.slice(-4),
            error: check.error || check.reason || null,
          }),
        )
      } else if (!check.exists) {
        return res.status(400).json({
          error: "INVALID_WHATSAPP_NUMBER",
          message: "Contato errado: este número não tem WhatsApp (ou está incorreto).",
        })
      } else if (check.jid) {
        // JID canônico da Evolution (muitas vezes sem o 9º dígito) — evita remoteJid errado.
        remoteJid = String(check.jid).trim()
      }
    }

    try {
      let { contact, conversation } = await ensureContactAndConversation(prisma, targetUserId, remoteJid, {
        phone,
        pushName: created && name ? name : undefined,
      })

      if (created && (name || notes != null)) {
        contact = await prisma.crmContact.update({
          where: { id: contact.id },
          data: {
            ...(name ? { name } : {}),
            ...(notes != null ? { notes } : {}),
          },
          include: {
            tags: { include: { tag: true } },
            reminders: { where: { status: "pending" }, orderBy: { scheduledAt: "asc" } },
          },
        })
        conversation = await prisma.crmConversation.findFirst({
          where: { contactId: contact.id, userId: targetUserId },
          include: CONVERSATION_INCLUDE,
        })
      } else if (conversation?.contact) {
        contact = conversation.contact
      } else {
        contact = await prisma.crmContact.findUnique({
          where: { id: contact.id },
          include: {
            tags: { include: { tag: true } },
            reminders: { where: { status: "pending" }, orderBy: { scheduledAt: "asc" } },
          },
        })
        conversation = await prisma.crmConversation.findFirst({
          where: { contactId: contact.id, userId: targetUserId },
          include: CONVERSATION_INCLUDE,
        })
      }

      if (conversation) {
        emitCrmEvent(io, targetUserId, "crm:conversation", {
          conversation: formatConversationRow(conversation),
        })
      }

      return res.status(created ? 201 : 200).json({
        created,
        message: created
          ? "Contato criado. Você já pode enviar mensagem."
          : "Este contato já existe no CRM.",
        contact: formatContactRow(contact),
        conversation: conversation ? formatConversationRow(conversation) : null,
      })
    } catch (err) {
      console.error("[crm] create contact:", err)
      return res.status(500).json({
        error: "INTERNAL_ERROR",
        message: err?.message || "Falha ao criar contato.",
      })
    }
  })

  router.patch("/contacts/:id", async (req, res) => {
    const schema = z.object({
      name: z.string().max(120).nullable().optional(),
      notes: z.string().max(4000).nullable().optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Somente o vendedor responsável pode editar este contato." })
    }

    const userId = contact.userId

    const data = { ...parsed.data }
    if (data.name !== undefined) data.name = data.name ? String(data.name).trim() : null

    const nameChanged = data.name !== undefined && data.name !== contact.name
    const notesChanged = data.notes !== undefined && data.notes !== (contact.notes || "")

    const updated = await prisma.crmContact.update({
      where: { id: contact.id },
      data,
      include: { tags: { include: { tag: true } } },
    })

    if (nameChanged) {
      logContactActivity(prisma, {
        userId,
        contactId: contact.id,
        type: "contact_named",
        payload: { name: updated.name },
      }).catch((err) => console.error("[crm-activity] contact_named:", err?.message || err))
      const phone = updated.phone || contact.phone
      if (updated.name) {
        propagateSavedNameToPhoneSiblings(prisma, {
          userId,
          contactId: contact.id,
          phone,
          savedName: updated.name,
        }).catch((err) => console.error("[crm] propagateSavedName:", err?.message || err))
      }
    }
    if (notesChanged) {
      logContactActivity(prisma, {
        userId,
        contactId: contact.id,
        type: "notes_updated",
        payload: {},
      }).catch((err) => console.error("[crm-activity] notes_updated:", err?.message || err))
    }

    const conversation = await prisma.crmConversation.findFirst({
      where: { contactId: contact.id, userId },
      include: CONVERSATION_INCLUDE,
    })
    if (conversation) {
      emitCrmEvent(io, userId, "crm:conversation", { conversation: formatConversationRow(conversation) })
    }

    return res.json({ contact: formatContactRow(updated) })
  })

  router.post("/contacts/:id/refresh-avatar", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Somente o vendedor responsável pode atualizar este contato." })
    }

    const userId = contact.userId

    const conn = await ensureWhatsAppConnected(prisma, userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    let avatarUrl = null
    let pushName = null
    let phone = null

    try {
      avatarUrl = pickAvatarFromPicturePayload(await fetchProfilePictureUrl(conn.instanceName, contact.remoteJid))
    } catch {
      /* tenta fetchProfile */
    }

    if (!avatarUrl || !pushName) {
      try {
        const target = String(contact.remoteJid).includes("@") ? contact.remoteJid : contact.remoteJid.split("@")[0]
        const fields = pickProfileFields(await fetchProfile(conn.instanceName, target))
        avatarUrl = avatarUrl || fields.avatarUrl
        pushName = fields.pushName
        phone = fields.phone
      } catch {
        /* ignore */
      }
    }

    if (contact.phone && !avatarUrl) {
      try {
        avatarUrl = pickAvatarFromPicturePayload(await fetchProfilePictureUrl(conn.instanceName, contact.phone))
      } catch {
        /* ignore */
      }
    }

    const data = {}
    if (avatarUrl && avatarUrl !== contact.avatarUrl) data.avatarUrl = avatarUrl
    if (pushName && pushName !== contact.pushName) data.pushName = pushName
    if (phone && !contact.phone) data.phone = phone

    let updated = contact
    if (Object.keys(data).length) {
      updated = await prisma.crmContact.update({
        where: { id: contact.id },
        data,
        include: { tags: { include: { tag: true } } },
      })
    }

    const conversation = await prisma.crmConversation.findFirst({
      where: { contactId: contact.id, userId },
      include: CONVERSATION_INCLUDE,
    })
    if (conversation && Object.keys(data).length) {
      emitCrmEvent(io, userId, "crm:conversation", { conversation: formatConversationRow(conversation) })
    }

    return res.json({
      avatarUrl: updated.avatarUrl || null,
      contact: formatContactRow(updated),
    })
  })

  router.post("/contacts/:id/save", async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(120),
      saveOnWhatsapp: z.boolean().optional().default(false),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe um nome válido." })

    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Somente o vendedor responsável pode salvar este contato." })
    }

    const userId = contact.userId

    const savedName = parsed.data.name.trim()
    const lidJid = /@lid$/i.test(contact.remoteJid || "")
    const phone = contact.phone || (!lidJid ? contact.remoteJid.split("@")[0].replace(/\D/g, "") : "")
    const hasPhone = Boolean(phone && phone.length >= 8)

    let whatsappSaved = false
    let whatsappWarning = null
    if (parsed.data.saveOnWhatsapp) {
      if (!hasPhone) {
        return res.status(400).json({
          error: "NO_PHONE",
          message: "Este contato não tem número de telefone — não é possível salvar na agenda do WhatsApp.",
        })
      }
      const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
      if (!conn || !conn.connected) {
        whatsappWarning = "WhatsApp desconectado — nome salvo apenas no Vesto."
      } else {
        try {
          await saveContact(conn.instanceName, { number: phone, name: savedName, saveOnDevice: true })
          whatsappSaved = true
        } catch (err) {
          console.warn("[crm] saveContact WhatsApp:", err?.message || err)
          whatsappWarning = "Não foi possível salvar na agenda do WhatsApp — nome salvo apenas no Vesto."
        }
      }
    }

    const updated = await prisma.crmContact.update({
      where: { id: contact.id },
      data: { name: savedName },
      include: { tags: { include: { tag: true } } },
    })

    logContactActivity(prisma, {
      userId,
      contactId: contact.id,
      type: "contact_named",
      payload: { name: savedName },
    }).catch((err) => console.error("[crm-activity] contact_named:", err?.message || err))

    propagateSavedNameToPhoneSiblings(prisma, {
      userId,
      contactId: contact.id,
      phone: contact.phone || (hasPhone ? phone : null),
      savedName,
    }).catch((err) => console.error("[crm] propagateSavedName:", err?.message || err))

    const conversation = await prisma.crmConversation.findFirst({
      where: { contactId: contact.id, userId },
      include: CONVERSATION_INCLUDE,
    })
    if (conversation) {
      emitCrmEvent(io, userId, "crm:conversation", { conversation: formatConversationRow(conversation) })
    }

    let message = whatsappSaved
      ? "Contato salvo no Vesto e na agenda do WhatsApp."
      : "Contato salvo no Vesto."
    if (whatsappWarning) message = whatsappWarning

    return res.json({
      contact: formatContactRow(updated),
      whatsappSaved,
      message,
    })
  })

  /** Dono atribui o lead a outro vendedor da empresa (corrige inbox errada). */
  router.post("/contacts/:id/reassign", async (req, res) => {
    if (!req.dataScope?.isOwner) {
      return res.status(403).json({
        error: "FORBIDDEN",
        message: "Apenas o dono da empresa pode atribuir leads a vendedores.",
      })
    }

    const schema = z.object({
      sellerUserId: z.string().min(1),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe o vendedor." })
    }

    const toUserId = String(parsed.data.sellerUserId).trim()
    if (!assertUserInScope(req.dataScope, toUserId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Vendedor fora da empresa." })
    }

    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })

    const previousConversation = await prisma.crmConversation.findFirst({
      where: { contactId: contact.id },
      select: { id: true },
    })

    try {
      const result = await reassignContactToSeller(prisma, {
        contactId: contact.id,
        toUserId,
      })
      if (result.error === "NOT_FOUND") {
        return res.status(404).json({ error: result.error, message: result.message })
      }
      if (result.error === "SAME_SELLER") {
        return res.status(400).json({ error: result.error, message: result.message })
      }

      const [fromUser, toUser] = await Promise.all([
        prisma.user.findUnique({ where: { id: result.fromUserId }, select: { id: true, name: true } }),
        prisma.user.findUnique({ where: { id: result.toUserId }, select: { id: true, name: true } }),
      ])

      const finalContactId = result.contactId
      await logContactActivity(prisma, {
        userId: result.toUserId,
        contactId: finalContactId,
        type: "lead_reassigned",
        payload: {
          fromUserId: result.fromUserId,
          toUserId: result.toUserId,
          fromName: fromUser?.name || null,
          toName: toUser?.name || null,
          merged: Boolean(result.merged),
          actorUserId: req.user.sub,
        },
      }).catch((err) => console.error("[crm-activity] lead_reassigned:", err?.message || err))

      const conversation = result.conversationId
        ? await prisma.crmConversation.findUnique({
            where: { id: result.conversationId },
            include: CONVERSATION_INCLUDE,
          })
        : await prisma.crmConversation.findFirst({
            where: { contactId: finalContactId, userId: result.toUserId },
            include: CONVERSATION_INCLUDE,
          })

      if (conversation) {
        emitCrmEvent(io, result.toUserId, "crm:conversation", {
          conversation: formatConversationRow(conversation),
        })
      }
      // Só na inbox do vendedor de origem (não na sala org — o dono precisa manter o card).
      if (io) {
        io.to(`user:${result.fromUserId}`).emit("crm:conversation_removed", {
          conversationId: previousConversation?.id || null,
          contactId: contact.id,
          reason: "reassigned",
          toUserId: result.toUserId,
        })
      }

      return res.json({
        ok: true,
        merged: Boolean(result.merged),
        message: result.merged
          ? `Lead mesclado na inbox de ${toUser?.name || "vendedor"}.`
          : `Lead atribuído a ${toUser?.name || "vendedor"}.`,
        conversation: conversation ? formatConversationRow(conversation) : null,
        contact: conversation?.contact
          ? formatContactRow(conversation.contact)
          : formatContactRow(
              await prisma.crmContact.findUnique({
                where: { id: finalContactId },
                include: { tags: { include: { tag: true } }, reminders: true },
              }),
            ),
      })
    } catch (err) {
      console.error("[crm] reassign:", err)
      return res.status(500).json({
        error: "INTERNAL_ERROR",
        message: err?.message || "Falha ao atribuir o lead.",
      })
    }
  })

  router.post("/contacts/:id/tags", async (req, res) => {
    const tagId = String(req.body?.tagId || "")
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Somente o vendedor responsável pode alterar tags deste contato." })
    }
    const userId = contact.userId
    const tag = await resolveTagForContactUser(prisma, {
      tagId,
      contactUserId: userId,
      orgUserIds: req.dataScope?.userIds,
    })
    if (!tag) return res.status(404).json({ error: "NOT_FOUND", message: "Tag não encontrada." })

    const existingLink = await prisma.crmContactTag.findUnique({
      where: { contactId_tagId: { contactId: contact.id, tagId: tag.id } },
    })
    const tagWasCreated = !existingLink
    if (tagWasCreated) {
      try {
        await prisma.crmContactTag.create({
          data: { contactId: contact.id, tagId: tag.id },
        })
      } catch (err) {
        if (err?.code !== "P2002") throw err
      }
      logContactActivity(prisma, {
        userId,
        contactId: contact.id,
        type: "tag_added",
        payload: { tagId: tag.id, tagName: tag.name },
      }).catch((err) => console.error("[crm-activity] tag_added:", err?.message || err))
      try {
        const { onSdrTagAdded } = require("../lib/crmAiSdrVesto")
        const { tagTriggersAutoOff } = require("../lib/crmAiSdrConfig")
        if (tagTriggersAutoOff(tag.name)) {
          const convos = await prisma.crmConversation.findMany({
            where: { contactId: contact.id, userId },
            select: { id: true },
            take: 5,
          })
          for (const c of convos) {
            await onSdrTagAdded(
              { prisma, io },
              { conversationId: c.id, userId, tagName: tag.name },
            )
          }
        }
      } catch (err) {
        console.warn("[crm] sdr tag auto-off:", err?.message || err)
      }
    }

    let updated = await prisma.crmContact.findUnique({
      where: { id: contact.id },
      include: { tags: { include: { tag: true } } },
    })

    // Meta CAPI: aguarda e devolve no HTTP (toast confiável). Fluxos/WA labels seguem em background.
    let metaTracking = null
    const tracksMeta =
      isQualifiedTagName(tag.name) || isQuoteTagName(tag.name) || tag.name === "Comprou"
    if (tracksMeta) {
      if (tagWasCreated) {
        try {
          metaTracking = await trackMetaForContactTag(prisma, {
            userId,
            contact: updated,
            tagName: tag.name,
          })
        } catch (err) {
          console.error("[crm-tag] meta:", err?.message || err)
          metaTracking = {
            sent: false,
            error: err?.message || "Falha ao enviar evento à Meta.",
            eventName: isQualifiedTagName(tag.name) ? "LeadQualified" : tag.name,
          }
        }
        // Não emite crm:tag_meta aqui — o HTTP já devolve metaTracking e o toast
        // do clique. Emitir + toast HTTP gerava 2 notificações idênticas.
        // Refresh p/ metaFunnel + histórico no painel lateral
        updated =
          (await prisma.crmContact.findUnique({
            where: { id: contact.id },
            include: { tags: { include: { tag: true } } },
          })) || updated
      } else {
        const alreadySent = Boolean(updated.qualifiedEventSentAt) && isQualifiedTagName(tag.name)
        metaTracking = {
          sent: false,
          skipped: true,
          reason: alreadySent ? "already_sent" : "tag_already_present",
          eventName: isQualifiedTagName(tag.name)
            ? "LeadQualified"
            : isQuoteTagName(tag.name)
              ? "Quote"
              : tag.name,
          message: alreadySent
            ? "Evento já enviado antes à Meta para este contato"
            : "Tag já estava aplicada — nenhum evento novo",
        }
      }
    }

    if (tagWasCreated) {
      notifyTagAddedForContact({ prisma, io, sendText }, { userId, contactId: contact.id, tagId: tag.id }).catch(
        (err) => console.error("[crm-flow] tag_added:", err?.message || err),
      )
      if (isQualifiedTagName(tag.name)) {
        mirrorQualifiedTagToWhatsapp(prisma, { userId, contact: updated, action: "add" }).catch((err) =>
          console.warn("[wa-labels] QUALIFICADO→WA:", err?.message || err),
        )
      }
    }

    return res.json({
      contact: formatContactRow(updated),
      metaTracking,
    })
  })

  router.delete("/contacts/:id/tags/:tagId", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Somente o vendedor responsável pode alterar tags deste contato." })
    }
    const userId = contact.userId
    const tag = await resolveTagForContactUser(prisma, {
      tagId: req.params.tagId,
      contactUserId: userId,
      orgUserIds: req.dataScope?.userIds,
    })
    const idsToRemove = [...new Set([req.params.tagId, tag?.id].filter(Boolean))]
    for (const id of idsToRemove) {
      await prisma.crmContactTag
        .delete({ where: { contactId_tagId: { contactId: contact.id, tagId: id } } })
        .catch(() => {})
    }
    if (tag) {
      logContactActivity(prisma, {
        userId,
        contactId: contact.id,
        type: "tag_removed",
        payload: { tagId: tag.id, tagName: tag.name },
      }).catch((err) => console.error("[crm-activity] tag_removed:", err?.message || err))
    }
    const conversation = await prisma.crmConversation.findFirst({
      where: { contactId: contact.id, userId },
      include: CONVERSATION_INCLUDE,
    })
    if (conversation && tag?.id) {
      onTagRemoved({ prisma, io, sendText }, { conversation, tagId: tag.id }).catch((err) =>
        console.warn("[crm-flow] tag_removed cancel:", err?.message || err),
      )
    }
    // VESTO: tirar ATENDIMENTO HUMANO libera o SDR nesta conversa (e responde a última msg do lead, se pendente).
    if (conversation && tag?.name) {
      try {
        const sdr = require("../lib/crmAiSdrVesto")
        if (sdr.isHumanTagName(tag.name)) {
          await sdr.releaseSdrForConversation(
            { prisma, io, sendText, sendMedia, sendWhatsAppAudio, sendPresence },
            { conversationId: conversation.id, userId, source: "tag_removida" },
          )
        }
      } catch (err) {
        console.warn("[crm] sdr release on tag removal:", err?.message || err)
      }
    }
    const updated = await prisma.crmContact.findUnique({
      where: { id: contact.id },
      include: { tags: { include: { tag: true } } },
    })
    return res.json({ contact: formatContactRow(updated) })
  })

  router.get("/contacts/:id/activity", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    const activities = await getContactActivityTimeline(prisma, contact.userId, contact.id)
    const refreshed = await prisma.crmContact.findFirst({
      where: { id: contact.id },
      include: {
        tags: { include: { tag: true } },
        reminders: { where: { status: "pending" }, orderBy: { scheduledAt: "asc" } },
      },
    })
    return res.json({
      activities,
      contact: refreshed ? formatContactRow(refreshed) : null,
    })
  })

  router.get("/sales", async (req, res) => {
    const schema = z.object({
      from: z.string().optional().nullable(),
      to: z.string().optional().nullable(),
      q: z.string().max(120).optional().nullable(),
      sellerUserId: z.string().optional().nullable(),
      tagId: z.string().optional().nullable(),
      customerType: z.preprocess(
        (value) => (value === "" || value == null ? undefined : value),
        z.enum(["new", "returning"]).optional(),
      ),
      page: z.coerce.number().int().min(1).optional().default(1),
      limit: z.coerce.number().int().min(1).max(100).optional().default(50),
    })
    const parsed = schema.safeParse(req.query)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Parâmetros inválidos." })
    }
    const sellerUserId = parsed.data.sellerUserId || null
    if (sellerUserId && !assertUserInScope(req.dataScope, sellerUserId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Vendedor fora do escopo da empresa." })
    }
    const result = await listCrmSales(prisma, req.dataScope.userIds, parsed.data)
    return res.json(result)
  })

  /** Registra venda manual: contactId existente ou phone (+ cria contato se preciso). */
  router.post("/sales", async (req, res) => {
    const schema = z
      .object({
        contactId: z.string().min(1).optional().nullable(),
        phone: z.string().min(8).max(32).optional().nullable(),
        name: z.string().max(120).optional().nullable(),
        amount: z.coerce.number().positive(),
        ticket: z.string().max(120).optional().nullable(),
        customerType: z.enum(["new", "returning"]),
        moveToClosed: z.boolean().optional().default(true),
        sellerUserId: z.string().min(1).optional().nullable(),
        // Data da venda (ISO ou datetime-local). Dashboard/filtros usam activity.createdAt.
        at: z.union([z.string().min(4), z.coerce.date()]).optional().nullable(),
        soldAt: z.union([z.string().min(4), z.coerce.date()]).optional().nullable(),
        confirmedAt: z.union([z.string().min(4), z.coerce.date()]).optional().nullable(),
      })
      .refine((d) => Boolean(d.contactId) || Boolean(d.phone), {
        message: "Informe o contato ou o telefone.",
      })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      const missingType = parsed.error.issues?.some((i) => i.path?.includes("customerType"))
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: missingType
          ? "Selecione se é Cliente Novo ou Cliente Antigo."
          : parsed.error.issues?.[0]?.message || "Dados inválidos para registrar a venda.",
      })
    }

    let targetUserId = req.user.sub
    const sellerUserId = parsed.data.sellerUserId ? String(parsed.data.sellerUserId).trim() : ""
    if (sellerUserId) {
      if (!req.dataScope?.isOwner) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "Apenas o dono da empresa pode atribuir a venda a um vendedor.",
        })
      }
      if (!assertUserInScope(req.dataScope, sellerUserId)) {
        return res.status(403).json({ error: "FORBIDDEN", message: "Vendedor fora da empresa." })
      }
      targetUserId = sellerUserId
    }

    let contact = null
    let contactCreated = false
    let conversation = null

    if (parsed.data.contactId) {
      contact = await findScopedContact(req, parsed.data.contactId)
      if (!contact) {
        return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
      }
      if (!canMutateAsActor(req, contact.userId)) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "Sem permissão para registrar venda neste lead.",
        })
      }
      // Se owner escolheu outro vendedor e o contato não é dele, recusa (evita venda órfã).
      if (sellerUserId && contact.userId !== targetUserId) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Este contato não pertence ao vendedor selecionado. Use o telefone ou reatribua o lead antes.",
        })
      }
      targetUserId = contact.userId
    } else {
      const phone =
        normalizeManualCrmPhone(parsed.data.phone) || phoneDigitsFromValue(parsed.data.phone)
      if (!phone) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Telefone inválido. Use DDD + número (ex.: 11987654321).",
        })
      }
      const remoteJid = `${phone}@s.whatsapp.net`
      const existing = await findContactByPhone(prisma, { userId: targetUserId, phone })
      contactCreated = !existing
      const name = parsed.data.name != null ? String(parsed.data.name).trim() || null : null
      try {
        const ensured = await ensureContactAndConversation(prisma, targetUserId, remoteJid, {
          phone,
          pushName: contactCreated && name ? name : undefined,
        })
        contact = ensured.contact
        conversation = ensured.conversation
        if (contactCreated && name) {
          contact = await prisma.crmContact.update({
            where: { id: contact.id },
            data: { name },
          })
        }
      } catch (err) {
        console.error("[crm] create sale contact:", err)
        return res.status(500).json({
          error: "INTERNAL_ERROR",
          message: err?.message || "Falha ao preparar o contato da venda.",
        })
      }
    }

    const actor = await resolveActorProfile(req)
    const saleAt = parsed.data.at || parsed.data.soldAt || parsed.data.confirmedAt || null
    const result = await confirmContactPurchase(prisma, io, {
      userId: targetUserId,
      contactId: contact.id,
      amount: parsed.data.amount,
      ticket: parsed.data.ticket,
      customerType: parsed.data.customerType,
      moveToClosed: parsed.data.moveToClosed,
      actorUserId: actor.actorUserId,
      actorName: actor.actorName,
      at: saleAt,
    })
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    }
    if (result.error === "INVALID_AMOUNT") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Valor inválido." })
    }
    if (result.error === "INVALID_CUSTOMER_TYPE") {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Selecione se é Cliente Novo ou Cliente Antigo.",
      })
    }
    if (result.error === "INVALID_AT") {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Data da venda inválida. Use uma data nos últimos 5 anos (sem futuro distante).",
      })
    }

    return res.status(201).json({
      ok: true,
      contactCreated,
      contact: result.contact,
      conversation: result.conversation || (conversation ? formatConversationRow(conversation) : null),
      tracking: result.tracking || null,
      confirmedAt: result.confirmedAt || null,
      message: contactCreated
        ? "Contato criado e venda registrada."
        : "Venda registrada.",
    })
  })

  router.delete("/contacts/:id/activity/:activityId", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para editar este histórico." })
    }
    const result = await deleteContactActivity(prisma, contact.userId, req.params.id, req.params.activityId)
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({
        error: "NOT_FOUND",
        message: result.message || "Etapa não encontrada.",
      })
    }
    return res.json({ ok: true, contact: result.contact || null })
  })

  router.patch("/contacts/:id/activity/:activityId", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para editar este histórico." })
    }
    const schema = z.object({
      amount: z.coerce.number().positive().optional(),
      ticket: z.string().max(120).optional().nullable(),
      customerType: z.enum(["new", "returning"]).optional(),
      at: z.string().optional().nullable(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos para editar a etapa." })
    }
    if (
      parsed.data.amount == null &&
      parsed.data.ticket === undefined &&
      parsed.data.customerType === undefined &&
      !parsed.data.at
    ) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Informe valor, ticket, tipo de cliente ou data para editar.",
      })
    }
    const actor = await resolveActorProfile(req)
    const result = await updateContactActivity(prisma, io, {
      userId: contact.userId,
      contactId: req.params.id,
      activityId: req.params.activityId,
      amount: parsed.data.amount,
      ticket: parsed.data.ticket,
      customerType: parsed.data.customerType,
      at: parsed.data.at,
      actorUserId: actor.actorUserId,
      actorName: actor.actorName,
    })
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: result.message || "Etapa não encontrada." })
    }
    if (result.error === "INVALID_TYPE") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: result.message })
    }
    if (result.error === "INVALID_AMOUNT") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Valor inválido." })
    }
    if (result.error === "INVALID_CUSTOMER_TYPE") {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Selecione se é Cliente Novo ou Cliente Antigo.",
      })
    }
    if (result.error === "INVALID_DATE") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Data inválida." })
    }
    return res.json({ activity: result.activity, contact: result.contact })
  })

  router.post("/contacts/:id/quote", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para registrar orçamento neste lead." })
    }
    const schema = z.object({ amount: z.coerce.number().positive() })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe um valor de orçamento válido." })
    }
    const actor = await resolveActorProfile(req)
    const result = await saveContactQuote(prisma, io, {
      userId: contact.userId,
      contactId: req.params.id,
      amount: parsed.data.amount,
      actorUserId: actor.actorUserId,
      actorName: actor.actorName,
    })
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    }
    if (result.error === "INVALID_AMOUNT") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Valor inválido." })
    }
    return res.json({ contact: result.contact, tracking: result.tracking || null })
  })

  router.post("/contacts/:id/purchase/confirm", async (req, res) => {
    const contact = await findScopedContact(req, req.params.id)
    if (!contact) return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    if (!canMutateAsActor(req, contact.userId)) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para confirmar venda neste lead." })
    }
    const schema = z.object({
      amount: z.coerce.number().positive(),
      ticket: z.string().max(120).optional().nullable(),
      customerType: z.enum(["new", "returning"]),
      moveToClosed: z.boolean().optional().default(true),
      at: z.union([z.string().min(4), z.coerce.date()]).optional().nullable(),
      soldAt: z.union([z.string().min(4), z.coerce.date()]).optional().nullable(),
      confirmedAt: z.union([z.string().min(4), z.coerce.date()]).optional().nullable(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      const missingType = parsed.error.issues?.some((i) => i.path?.includes("customerType"))
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: missingType
          ? "Selecione se é Cliente Novo ou Cliente Antigo."
          : "Informe um valor de compra válido.",
      })
    }
    const actor = await resolveActorProfile(req)
    const result = await confirmContactPurchase(prisma, io, {
      userId: contact.userId,
      contactId: req.params.id,
      amount: parsed.data.amount,
      ticket: parsed.data.ticket,
      customerType: parsed.data.customerType,
      moveToClosed: parsed.data.moveToClosed,
      actorUserId: actor.actorUserId,
      actorName: actor.actorName,
      at: parsed.data.at || parsed.data.soldAt || parsed.data.confirmedAt || null,
    })
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    }
    if (result.error === "INVALID_AMOUNT") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Valor inválido." })
    }
    if (result.error === "INVALID_CUSTOMER_TYPE") {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Selecione se é Cliente Novo ou Cliente Antigo.",
      })
    }
    if (result.error === "INVALID_AT") {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Data da venda inválida. Use uma data nos últimos 5 anos (sem futuro distante).",
      })
    }
    return res.json({
      contact: result.contact,
      conversation: result.conversation,
      tracking: result.tracking || null,
      confirmedAt: result.confirmedAt || null,
    })
  })

  router.get("/contacts/:id/reminders", async (req, res) => {
    const userId = req.user.sub
    const result = await listContactReminders(prisma, userId, req.params.id)
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    }
    return res.json({ reminders: result.reminders })
  })

  router.post("/contacts/:id/reminders", async (req, res) => {
    const userId = req.user.sub
    const schema = z.object({
      scheduledAt: z.string().min(1),
      note: z.string().max(500).optional().nullable(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe data e hora válidas." })
    }
    const result = await createContactReminder(prisma, io, {
      userId,
      contactId: req.params.id,
      scheduledAt: parsed.data.scheduledAt,
      note: parsed.data.note,
    })
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
    }
    if (result.error === "INVALID_DATE") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Data ou hora inválida." })
    }
    if (result.error === "PAST_DATE") {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: result.message || "O lembrete precisa ser no futuro." })
    }
    return res.status(201).json({ reminder: result.reminder, contact: result.contact })
  })

  router.delete("/contacts/:id/reminders/:reminderId", async (req, res) => {
    const userId = req.user.sub
    const result = await cancelContactReminder(prisma, io, {
      userId,
      contactId: req.params.id,
      reminderId: req.params.reminderId,
    })
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Lembrete não encontrado." })
    }
    return res.json({ contact: result.contact })
  })

  router.get("/reminders/alerts", async (req, res) => {
    const alerts = await listReminderAlerts(prisma, req.user.sub)
    return res.json({ alerts })
  })

  router.post("/reminders/:id/dismiss", async (req, res) => {
    const result = await dismissReminderAlert(prisma, req.user.sub, req.params.id)
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ error: "NOT_FOUND", message: "Lembrete não encontrado." })
    }
    return res.json({ ok: true })
  })

  // ------------------------- Tags -------------------------

  router.get("/tags", async (req, res) => {
    const tags = await prisma.crmTag.findMany({
      where: { ...readUserFilter(req.dataScope) },
      orderBy: { name: "asc" },
    })
    const actorId = req.user.sub
    tags.sort((a, b) => {
      const own = Number(b.userId === actorId) - Number(a.userId === actorId)
      if (own) return own
      return String(a.name || "").localeCompare(String(b.name || ""), "pt")
    })
    // Deduplica por nome quando o dono vê tags de vários vendedores.
    const seen = new Set()
    const unique = []
    for (const tag of tags) {
      const key = tagNameKey(tag.name)
      if (!key || seen.has(key)) continue
      seen.add(key)
      unique.push(tag)
    }
    return res.json({ tags: unique.map(formatTagRow) })
  })

  router.post("/tags", async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(40),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Nome de tag inválido." })
    try {
      const tag = await prisma.crmTag.create({
        data: { userId: req.user.sub, name: parsed.data.name.trim(), color: parsed.data.color || "#22c55e" },
      })
      // Dono com quadros ligados: a tag passa a existir nas contas da empresa (regra em crmDefaults.propagarTagEmpresa).
      await require("../lib/crmDefaults")
        .propagarTagEmpresa(prisma, req.user.sub, tag)
        .catch((err) => console.warn("[crm-tags] propagar empresa:", err?.message || err))
      return res.status(201).json({ tag: formatTagRow(tag) })
    } catch {
      return res.status(409).json({ error: "TAG_EXISTS", message: "Já existe uma tag com esse nome." })
    }
  })

  router.patch("/tags/:id", async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(40).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const tag = await prisma.crmTag.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!tag) return res.status(404).json({ error: "NOT_FOUND", message: "Tag não encontrada." })
    const updated = await prisma.crmTag.update({ where: { id: tag.id }, data: parsed.data })
    return res.json({ tag: formatTagRow(updated) })
  })

  router.delete("/tags/:id", async (req, res) => {
    const tag = await prisma.crmTag.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!tag) return res.status(404).json({ error: "NOT_FOUND", message: "Tag não encontrada." })
    await prisma.crmTag.delete({ where: { id: tag.id } })
    return res.json({ ok: true })
  })

  // ------------------------- Estágios (Kanban) -------------------------

  router.get("/stages", async (req, res) => {
    const userId = req.user.sub
    await ensureDefaultStages(userId)
    const q = req.query.quadroId != null ? String(req.query.quadroId).trim() : ""
    if (!q) {
      // Sem quadro: quadro padrão (conta com um quadro só = todas as etapas, igual a antes).
      const stages = await prisma.crmKanbanStage.findMany({
        where: quadrosLib.defaultBoardStageWhere(userId),
        orderBy: { sortOrder: "asc" },
      })
      return res.json({ stages: stages.map((st) => formatStageRow(st)) })
    }
    const boards = await quadrosLib.listQuadros(prisma, userId, { incluirArquivados: true })
    if (q === "all") {
      // Etapas de quadro da empresa em que a conta está fora da equipe não entram (sem colunas fantasmas).
      const fora = boards.filter((b) => b.naEquipe === false).map((b) => b.id)
      const stages = await prisma.crmKanbanStage.findMany({
        where: fora.length ? { userId, OR: [{ quadroId: null }, { quadroId: { notIn: fora } }] } : { userId },
        orderBy: { sortOrder: "asc" },
      })
      return res.json({ stages: stages.map((st) => formatStageRow(st, { withBoard: true, boards })) })
    }
    const rb = await quadrosLib.resolveBoard(prisma, userId, q, { permitirArquivado: true })
    if (!rb.ok) return res.status(404).json({ error: rb.error, message: rb.message })
    const stages = await quadrosLib.listBoardStages(prisma, userId, rb.board)
    return res.json({ stages: stages.map((st) => formatStageRow(st, { withBoard: true, boards })) })
  })

  router.post("/stages", async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(40),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      quadroId: z.string().min(1).optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Nome inválido." })
    const userId = req.user.sub
    if (parsed.data.quadroId) {
      // Quadros: etapa nova num quadro específico (ordem dentro do quadro).
      if (!(await requireQuadros(req, res))) return
      await quadrosLib.ensureQuadros(prisma, userId)
      const rb = await quadrosLib.resolveBoard(prisma, userId, parsed.data.quadroId)
      if (!rb.ok) return res.status(404).json({ error: rb.error, message: rb.message })
      if (quadrosLib.isMirrorBoard(rb.board)) {
        // Vendedor com permissão de editar etapas: cria no quadro do dono e propaga para a equipe.
        if (!quadrosEmpresa.podeEditarEspelho(rb.board)) return res.status(403).json(SO_DONO_ETAPAS)
        const ob = await quadrosEmpresa.quadroDoDono(prisma, rb.board)
        if (!ob) return res.status(404).json({ error: "QUADRO_NOT_FOUND", message: "Quadro da empresa não encontrado." })
        const ownerStage = await prisma.crmKanbanStage.create({
          data: {
            userId: ob.userId,
            quadroId: ob.id,
            name: parsed.data.name.trim(),
            color: parsed.data.color || "#64748b",
            sortOrder: await quadrosLib.nextStageOrder(prisma, ob.userId, ob),
          },
        })
        await quadrosEmpresa.propagarEtapa(prisma, ownerStage, { acao: "criar" })
        const mine = await quadrosEmpresa.ensureStageByName(prisma, rb.board, ownerStage)
        return res.status(201).json({ stage: formatStageRow(mine, { withBoard: true }) })
      }
      const stage = await prisma.crmKanbanStage.create({
        data: {
          userId,
          quadroId: rb.board.id,
          name: parsed.data.name.trim(),
          color: parsed.data.color || "#64748b",
          sortOrder: await quadrosLib.nextStageOrder(prisma, userId, rb.board),
        },
      })
      if (rb.board.padrao) syncWhatsappLabelsForUser(prisma, userId, { forceResync: false }).catch(() => {})
      else await quadrosEmpresa.propagarEtapa(prisma, stage, { acao: "criar" })
      return res.status(201).json({ stage: formatStageRow(stage, { withBoard: true }) })
    }
    const max = await prisma.crmKanbanStage.aggregate({ where: { userId }, _max: { sortOrder: true } })
    const stage = await prisma.crmKanbanStage.create({
      data: {
        userId,
        ...(await quadrosLib.principalQuadroData(prisma, userId)),
        name: parsed.data.name.trim(),
        color: parsed.data.color || "#64748b",
        sortOrder: (max._max.sortOrder ?? -1) + 1,
      },
    })
    syncWhatsappLabelsForUser(prisma, userId, { forceResync: false }).catch(() => {})
    return res.status(201).json({ stage: formatStageRow(stage) })
  })

  router.patch("/stages/:id", async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).max(40).optional(),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      isDefault: z.boolean().optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const userId = req.user.sub
    const stage = await prisma.crmKanbanStage.findFirst({ where: { id: req.params.id, userId } })
    if (!stage) return res.status(404).json({ error: "NOT_FOUND", message: "Estágio não encontrado." })
    const stageBoard = stage.quadroId ? await quadrosLib.boardOfStage(prisma, stage) : null
    if (quadrosLib.isMirrorBoard(stageBoard)) {
      // Vendedor com permissão de editar etapas: a mudança vai para a etapa do dono e é propagada.
      if (!quadrosEmpresa.podeEditarEspelho(stageBoard)) return res.status(403).json(SO_DONO_ETAPAS)
      const eq = await quadrosEmpresa.etapaDoDonoEquivalente(prisma, stage)
      if (!eq?.stage) return res.status(409).json({ error: "ETAPA_DESSINCRONIZADA", message: "Etapa não encontrada no quadro da empresa. Recarregue a página." })
      if (parsed.data.isDefault === true) {
        await prisma.crmKanbanStage.updateMany({ where: quadrosLib.boardStageWhere(eq.ownerBoard), data: { isDefault: false } })
      }
      const ownerUpdated = await prisma.crmKanbanStage.update({ where: { id: eq.stage.id }, data: parsed.data })
      await quadrosEmpresa.propagarEtapa(prisma, ownerUpdated, { acao: "editar", nomeAntes: eq.stage.name })
      const mine = await prisma.crmKanbanStage.findUnique({ where: { id: stage.id } })
      return res.json({ stage: formatStageRow(mine || stage) })
    }
    if (parsed.data.isDefault === true) {
      // Quadros: "etapa padrão" (entrada) é por quadro. Conta com um quadro só = todas as etapas, igual a antes.
      const board = await quadrosLib.boardOfStage(prisma, stage)
      await prisma.crmKanbanStage.updateMany({
        where: board ? quadrosLib.boardStageWhere(board) : { userId },
        data: { isDefault: false },
      })
    }
    const updated = await prisma.crmKanbanStage.update({ where: { id: stage.id }, data: parsed.data })
    if (parsed.data.name != null) {
      syncWhatsappLabelsForUser(prisma, userId, { forceResync: false }).catch(() => {})
    }
    if (stageBoard && !stageBoard.padrao) await quadrosEmpresa.propagarEtapa(prisma, updated, { acao: "editar", nomeAntes: stage.name })
    return res.json({ stage: formatStageRow(updated) })
  })

  router.post("/stages/reorder", async (req, res) => {
    const schema = z.object({ order: z.array(z.string()).min(1) })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Ordem inválida." })
    const userId = req.user.sub
    const stages = await prisma.crmKanbanStage.findMany({ where: { userId } })
    // Quadros da empresa: etapas de espelho (vendedor) não são reordenadas por ele; o dono propaga a ordem.
    const mirrors = (await prisma.crmQuadro.findMany({ where: { userId, padrao: false, chave: { not: null } } })).filter((b) => b.chave !== b.id)
    const mirrorIds = new Set(mirrors.map((b) => b.id))
    // Espelho com permissão de editar etapas: aplica a nova ordem (por nome) no quadro do dono e propaga.
    for (const mb of mirrors.filter((b) => quadrosEmpresa.podeEditarEspelho(b))) {
      const byId = new Map(stages.filter((st) => st.quadroId === mb.id).map((st) => [st.id, st]))
      const nomes = parsed.data.order.filter((id) => byId.has(id)).map((id) => byId.get(id).name.trim().toLowerCase())
      if (!nomes.length) continue
      const ob = await quadrosEmpresa.quadroDoDono(prisma, mb)
      if (!ob) continue
      const ownerStages = await quadrosLib.listBoardStages(prisma, ob.userId, ob)
      const pos = (st) => {
        const i = nomes.indexOf(st.name.trim().toLowerCase())
        return i < 0 ? 1e6 + st.sortOrder : i
      }
      const sorted = [...ownerStages].sort((a, b) => pos(a) - pos(b))
      await prisma.$transaction(sorted.map((st, i) => prisma.crmKanbanStage.update({ where: { id: st.id }, data: { sortOrder: i } })))
      await quadrosEmpresa.propagarOrdem(prisma, ob.userId)
    }
    const owned = new Set(stages.filter((s) => !s.quadroId || !mirrorIds.has(s.quadroId)).map((s) => s.id))
    const updates = parsed.data.order
      .filter((id) => owned.has(id))
      .map((id, i) => prisma.crmKanbanStage.update({ where: { id }, data: { sortOrder: i } }))
    await prisma.$transaction(updates)
    if (stages.some((s) => s.quadroId && !String(s.quadroId).startsWith("qdp_"))) await quadrosEmpresa.propagarOrdem(prisma, userId)
    const fresh = await prisma.crmKanbanStage.findMany({ where: { userId }, orderBy: { sortOrder: "asc" } })
    return res.json({ stages: fresh.map(formatStageRow) })
  })

  router.delete("/stages/:id", async (req, res) => {
    const userId = req.user.sub
    const stage = await prisma.crmKanbanStage.findFirst({ where: { id: req.params.id, userId } })
    if (!stage) return res.status(404).json({ error: "NOT_FOUND", message: "Estágio não encontrado." })
    const board = await quadrosLib.boardOfStage(prisma, stage)
    if (quadrosLib.isMirrorBoard(board)) {
      if (!quadrosEmpresa.podeEditarEspelho(board)) return res.status(403).json(SO_DONO_ETAPAS)
      const eq = await quadrosEmpresa.etapaDoDonoEquivalente(prisma, stage)
      if (!eq?.stage) return res.status(409).json({ error: "ETAPA_DESSINCRONIZADA", message: "Etapa não encontrada no quadro da empresa. Recarregue a página." })
      if (eq.stages.length <= 1) return res.status(400).json({ error: "LAST_STAGE", message: "Mantenha pelo menos um estágio no Kanban." })
      await prisma.crmKanbanStage.delete({ where: { id: eq.stage.id } })
      await quadrosEmpresa.propagarEtapa(prisma, eq.stage, { acao: "excluir" })
      return res.json({ ok: true })
    }
    const total = await prisma.crmKanbanStage.count({ where: board ? quadrosLib.boardStageWhere(board) : { userId } })
    if (total <= 1) {
      return res.status(400).json({ error: "LAST_STAGE", message: "Mantenha pelo menos um estágio no Kanban." })
    }
    await prisma.crmKanbanStage.delete({ where: { id: stage.id } })
    if (board && !board.padrao) await quadrosEmpresa.propagarEtapa(prisma, stage, { acao: "excluir" })
    return res.json({ ok: true })
  })

  // ------------------------- Quadros (vários Kanbans) -------------------------
  // Atrás da flag quadrosHabilitado (da conta ou do dono da empresa). Desligada: GET devolve { habilitado:false } e o resto 403.
  // Quadros são da EMPRESA: o dono cria/gerencia; vendedores recebem espelhos (crmQuadrosEmpresa).

  async function quadrosPayload(userId) {
    const info = await quadrosEmpresa.orgInfo(prisma, userId)
    const todos = await quadrosLib.listQuadros(prisma, userId, { incluirArquivados: true })
    // Vendedor: quadro da empresa em que ele não atua não aparece.
    const boards = todos.filter((b) => !(quadrosLib.isMirrorBoard(b) && b.naEquipe === false))
    const out = []
    for (const b of boards) {
      const etapas = await prisma.crmKanbanStage.count({ where: quadrosLib.boardStageWhere(b) })
      // Dono: contatos da empresa inteira naquele quadro; vendedor: os dele.
      const contatos = info.isOwner && info.memberIds.length > 1
        ? await quadrosEmpresa.contarContatosEmpresa(prisma, info, b)
        : await quadrosLib.countConversationsInBoard(prisma, b)
      const extra = { etapas, contatos, daEmpresa: !b.padrao && info.memberIds.length > 1 }
      if (quadrosLib.isMirrorBoard(b)) extra.permissao = b.permissao || quadrosEmpresa.PERM_USAR
      if (info.isOwner && !b.padrao && info.memberIds.length > 1) extra.equipe = await quadrosEmpresa.equipeDoQuadro(prisma, info, b)
      out.push(quadrosLib.formatQuadro(b, extra))
    }
    const vendedores = info.isOwner ? await quadrosEmpresa.vendedoresDaEmpresa(prisma, info) : []
    return { quadros: out, podeGerenciar: info.isOwner, vendedores }
  }

  function sendQuadrosError(res, r) {
    return res.status(r.status || 400).json({ error: r.error, message: r.message, contatos: r.contatos, vendedores: r.vendedores })
  }

  router.get("/quadros", async (req, res) => {
    const userId = req.user.sub
    if (!(await quadrosLib.isQuadrosEnabled(prisma, userId))) return res.json({ habilitado: false, quadros: [] })
    await ensureDefaultStages(userId)
    await quadrosEmpresa.syncEmpresa(prisma, userId)
    return res.json({ habilitado: true, ...(await quadrosPayload(userId)) })
  })

  router.post("/quadros", async (req, res) => {
    if (!(await requireQuadros(req, res))) return
    const schema = z.object({
      nome: z.string().trim().min(1).max(60),
      etapas: z
        .array(z.union([z.string().trim().min(1).max(40), z.object({ nome: z.string().trim().min(1).max(40), cor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() })]))
        .max(30)
        .optional(),
      entradaDeLeads: z.boolean().optional(),
      // Vendedores que atuam no quadro. Omitido = todos (como antes).
      equipe: z
        .array(z.object({ userId: z.string().min(1), permissao: z.enum(["usar", "editar_etapas"]).optional(), recebeLeads: z.boolean().optional() }))
        .max(200)
        .optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const etapas = parsed.data.etapas?.length ? parsed.data.etapas : [{ nome: "Novo", cor: "#38bdf8" }]
    const r = await quadrosEmpresa.criarQuadroEmpresa(prisma, req.user.sub, {
      nome: parsed.data.nome,
      etapas,
      entradaDeLeads: Boolean(parsed.data.entradaDeLeads),
      equipe: parsed.data.equipe ?? null,
    })
    if (!r.ok) return sendQuadrosError(res, r)
    return res.status(201).json({ quadro: quadrosLib.formatQuadro(r.board), ...(await quadrosPayload(req.user.sub)) })
  })

  router.patch("/quadros/:id", async (req, res) => {
    if (!(await requireQuadros(req, res))) return
    const schema = z.object({ nome: z.string().trim().min(1).max(60).optional(), entradaDeLeads: z.literal(true).optional() })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const r = await quadrosEmpresa.atualizarQuadroEmpresa(prisma, req.user.sub, req.params.id, parsed.data)
    if (!r.ok) return sendQuadrosError(res, r)
    return res.json(await quadrosPayload(req.user.sub))
  })

  router.put("/quadros/:id/equipe", async (req, res) => {
    if (!(await requireQuadros(req, res))) return
    const schema = z.object({
      equipe: z
        .array(
          z.object({
            userId: z.string().min(1),
            naEquipe: z.boolean(),
            permissao: z.enum(["usar", "editar_etapas"]).optional(),
            recebeLeads: z.boolean().optional(),
          }),
        )
        .max(200),
      moverParaEtapaId: z.string().min(1).optional(),
      donoRecebeLeads: z.boolean().optional(),
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const r = await quadrosEmpresa.definirEquipeQuadro(prisma, req.user.sub, req.params.id, parsed.data)
    if (!r.ok) return sendQuadrosError(res, r)
    return res.json({ ok: true, movidos: r.moved, ...(await quadrosPayload(req.user.sub)) })
  })

  router.post("/quadros/reorder", async (req, res) => {
    if (!(await requireQuadros(req, res))) return
    const parsed = z.object({ order: z.array(z.string()).min(1).max(100) }).safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Ordem inválida." })
    const r = await quadrosEmpresa.reordenarQuadrosEmpresa(prisma, req.user.sub, parsed.data.order)
    if (!r.ok) return sendQuadrosError(res, r)
    return res.json(await quadrosPayload(req.user.sub))
  })

  router.post("/quadros/:id/arquivar", async (req, res) => {
    if (!(await requireQuadros(req, res))) return
    const moverParaEtapaId = req.body?.moverParaEtapaId ? String(req.body.moverParaEtapaId) : null
    const r = await quadrosEmpresa.arquivarQuadroEmpresa(prisma, req.user.sub, req.params.id, { moverParaEtapaId })
    if (!r.ok) return sendQuadrosError(res, r)
    return res.json({ ok: true, movidos: r.moved, ...(await quadrosPayload(req.user.sub)) })
  })

  router.post("/quadros/:id/desarquivar", async (req, res) => {
    if (!(await requireQuadros(req, res))) return
    const r = await quadrosEmpresa.desarquivarQuadroEmpresa(prisma, req.user.sub, req.params.id)
    if (!r.ok) return sendQuadrosError(res, r)
    return res.json(await quadrosPayload(req.user.sub))
  })

  // ------------------------- Etiquetas WhatsApp Business -------------------------

  router.get("/whatsapp-labels", async (req, res) => {
    try {
      const status = await getWhatsappLabelsStatus(prisma, req.user.sub)
      return res.json(status)
    } catch (err) {
      console.error("[wa-labels] status:", err)
      return res.status(500).json({
        error: "INTERNAL_ERROR",
        message: err?.message || "Falha ao carregar etiquetas do WhatsApp.",
      })
    }
  })

  router.post("/whatsapp-labels/sync", async (req, res) => {
    try {
      const result = await syncWhatsappLabelsForUser(prisma, req.user.sub, { forceResync: true })
      if (!result.ok) {
        const code = result.error === "NO_CONNECTION" || result.error === "DISCONNECTED" ? 400 : 502
        return res.status(code).json({ error: result.error, message: result.message })
      }
      return res.json(result)
    } catch (err) {
      console.error("[wa-labels] sync:", err)
      return res.status(500).json({
        error: "INTERNAL_ERROR",
        message: err?.message || "Falha ao sincronizar etiquetas.",
      })
    }
  })

  // ------------------------- Atalhos (quick replies) -------------------------

  /** Biblioteca compartilhada da empresa (todos os membros veem os atalhos uns dos outros). */
  async function quickReplyOrgUserIds(req) {
    if (req.dataScope?.orgId) {
      try {
        return await getOrgMemberIds(req.dataScope.orgId)
      } catch {
        /* fallback */
      }
    }
    return req.dataScope?.userIds?.length ? req.dataScope.userIds : [req.user.sub]
  }

  router.get("/quick-replies", async (req, res) => {
    const memberIds = await quickReplyOrgUserIds(req)
    const rows = await prisma.crmQuickReply.findMany({
      where: { userId: { in: memberIds } },
      orderBy: { shortcut: "asc" },
    })
    // Dedup por shortcut: prioriza o do usuário logado
    const actorId = req.user.sub
    const byShortcut = new Map()
    for (const row of rows) {
      const key = String(row.shortcut || "").toLowerCase()
      const prev = byShortcut.get(key)
      if (!prev || row.userId === actorId) byShortcut.set(key, row)
    }
    const list = [...byShortcut.values()].sort((a, b) =>
      String(a.shortcut || "").localeCompare(String(b.shortcut || "")),
    )
    return res.json({ quickReplies: list.map(formatQuickReplyRow) })
  })

  const quickReplySchema = z.object({
    shortcut: z
      .string()
      .min(1)
      .max(30)
      .regex(/^[a-z0-9_-]+$/i, "Use apenas letras, números, hífen e underline."),
    title: z.string().max(80).optional().default(""),
    body: z.string().max(4096).optional().default(""),
    mediaType: z.enum(["none", "image", "video", "audio", "document"]).optional().default("none"),
    mediaBase64: z.string().optional().nullable(),
    mediaMime: z.string().max(120).optional().nullable(),
    mediaName: z.string().max(255).optional().nullable(),
  })

  function validateQuickReplyPayload(data) {
    return validateMediaContentSize({
      body: data.body || "",
      mediaType: data.mediaType || "none",
      mediaBase64: data.mediaBase64,
      mediaMime: data.mediaMime,
      mediaName: data.mediaName,
    })
  }

  router.post("/quick-replies", async (req, res) => {
    const parsed = quickReplySchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Atalho inválido. Use letras/números sem espaços." })
    }
    const qrError = validateQuickReplyPayload(parsed.data)
    if (qrError) return res.status(400).json({ error: "VALIDATION_ERROR", message: qrError })
    try {
      const qr = await prisma.crmQuickReply.create({
        data: { userId: req.user.sub, ...parsed.data, shortcut: parsed.data.shortcut.toLowerCase() },
      })
      return res.status(201).json({ quickReply: formatQuickReplyRow(qr) })
    } catch {
      return res.status(409).json({ error: "SHORTCUT_EXISTS", message: "Já existe um atalho com esse nome." })
    }
  })

  async function findQuickReplyInOrg(req, id) {
    const memberIds = await quickReplyOrgUserIds(req)
    return prisma.crmQuickReply.findFirst({
      where: { id: String(id), userId: { in: memberIds } },
    })
  }

  function canMutateQuickReply(req, qr) {
    if (!qr) return false
    if (qr.userId === req.user.sub) return true
    return Boolean(req.dataScope?.isOwner && assertUserInScope(req.dataScope, qr.userId))
  }

  router.put("/quick-replies/:id", async (req, res) => {
    const parsed = quickReplySchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Atalho inválido." })
    const qrError = validateQuickReplyPayload(parsed.data)
    if (qrError) return res.status(400).json({ error: "VALIDATION_ERROR", message: qrError })
    const qr = await findQuickReplyInOrg(req, req.params.id)
    if (!qr || !canMutateQuickReply(req, qr)) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Atalho não encontrado." })
    }
    const updated = await prisma.crmQuickReply.update({
      where: { id: qr.id },
      data: { ...parsed.data, shortcut: parsed.data.shortcut.toLowerCase() },
    })
    return res.json({ quickReply: formatQuickReplyRow(updated) })
  })

  router.delete("/quick-replies/:id", async (req, res) => {
    const qr = await findQuickReplyInOrg(req, req.params.id)
    if (!qr || !canMutateQuickReply(req, qr)) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Atalho não encontrado." })
    }
    await prisma.crmQuickReply.delete({ where: { id: qr.id } })
    return res.json({ ok: true })
  })

  /** Conteúdo completo (com mídia) para aplicar o atalho no composer. */
  router.get("/quick-replies/:id/content", async (req, res) => {
    const qr = await findQuickReplyInOrg(req, req.params.id)
    if (!qr) return res.status(404).json({ error: "NOT_FOUND", message: "Atalho não encontrado." })
    return res.json({
      quickReply: {
        ...formatQuickReplyRow(qr),
        mediaBase64: qr.mediaBase64 || null,
      },
    })
  })

  // ------------------------- Fluxos -------------------------

  const flowSchema = z.object({
    name: z.string().min(1).max(80),
    enabled: z.boolean().optional().default(false),
    trigger: z.object({
      type: z.enum(["new_conversation", "keyword", "no_reply", "stage_change", "tag_added", "contact_reply"]),
      keywords: z.array(z.string().min(1).max(60)).max(20).optional(),
      matchMode: z.enum(["contains", "exact"]).optional(),
      hours: z.number().int().min(1).max(720).optional(),
      minutes: z.number().int().min(1).max(43200).optional(),
      delayUnit: z.enum(["hours", "minutes"]).optional(),
      delayValue: z.number().int().min(1).max(43200).optional(),
      onlyAfterFlowCreated: z.boolean().optional(),
      stageId: z.string().nullable().optional(),
      tagId: z.string().nullable().optional(),
      tagIds: z.array(z.string().min(1)).max(20).optional(),
      firstReplyOnly: z.boolean().optional(),
    }),
    conditions: z
      .array(
        z.object({
          type: z.enum([
            "has_tag",
            "not_has_tag",
            "stage_is",
            "status_is",
            "keyword_in_last",
            "has_any_tag",
            "no_reply_minutes",
            "respostas_incompletas",
          ]),
          value: z.string().optional().default(""),
        }),
      )
      .max(10)
      .optional()
      .default([]),
    actions: z
      .array(
        z.object({
          type: z.enum(["send_message", "add_tag", "remove_tag", "move_stage", "assign_ai", "set_status", "stop_flows"]),
          body: z.string().max(4096).optional(),
          bodyVariants: z.array(z.string().max(4096)).max(2).optional(),
          mediaType: z.enum(["none", "image", "video", "audio", "document"]).optional(),
          mediaBase64: z.string().optional().nullable(),
          mediaMime: z.string().max(120).optional().nullable(),
          mediaName: z.string().max(255).optional().nullable(),
          tagId: z.string().optional(),
          stageId: z.string().optional(),
          agentId: z.string().optional(),
          value: z.string().optional(),
          delayUnit: z.enum(["seconds", "minutes", "hours"]).optional(),
          delayValue: z.number().min(0).max(86400).optional(),
          recordingDelayValue: z.number().min(0).max(120).optional(),
        }),
      )
      .min(1)
      .max(10),
    cooldownPerContactHours: z.number().int().min(0).max(720).optional().default(24),
    quietHours: quietHoursSchema,
    cancelIfHumanReplies: z.boolean().optional().default(true),
  })

  router.get("/flows", async (req, res) => {
    const flows = await prisma.crmFlow.findMany({
      where: { userId: req.user.sub, deletedAt: null },
      orderBy: { createdAt: "desc" },
    })
    return res.json({ flows: flows.map(formatFlowRow) })
  })

  router.post("/flows", async (req, res) => {
    const parsed = flowSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Fluxo inválido." })
    if (parsed.data.trigger.type === "keyword" && !parsed.data.trigger.keywords?.length) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe pelo menos uma palavra-chave." })
    }
    if (parsed.data.trigger.type === "tag_added" && !parsed.data.trigger.tagId) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Selecione a tag do gatilho." })
    }
    const actionError = validateFlowActions(parsed.data.actions)
    if (actionError) return res.status(400).json({ error: "VALIDATION_ERROR", message: actionError })
    const flow = await prisma.crmFlow.create({
      data: {
        userId: req.user.sub,
        ...parsed.data,
        ...flowEnabledAtData(parsed.data.enabled === true, false),
      },
    })
    return res.status(201).json({ flow: formatFlowRow(flow) })
  })

  router.put("/flows/:id", async (req, res) => {
    const parsed = flowSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Fluxo inválido." })
    const flow = await prisma.crmFlow.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!flow) return res.status(404).json({ error: "NOT_FOUND", message: "Fluxo não encontrado." })
    if (parsed.data.trigger.type === "keyword" && !parsed.data.trigger.keywords?.length) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe pelo menos uma palavra-chave." })
    }
    if (parsed.data.trigger.type === "tag_added" && !parsed.data.trigger.tagId) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Selecione a tag do gatilho." })
    }
    const actionError = validateFlowActions(parsed.data.actions)
    if (actionError) return res.status(400).json({ error: "VALIDATION_ERROR", message: actionError })
    const updated = await prisma.crmFlow.update({
      where: { id: flow.id },
      data: {
        ...parsed.data,
        ...flowEnabledAtData(parsed.data.enabled === true, flow.enabled),
      },
    })
    if (!updated.enabled) await cancelPendingDeliveriesForFlow(prisma, flow.id, "fluxo_pausado")
    return res.json({ flow: formatFlowRow(updated) })
  })

  router.patch("/flows/:id", async (req, res) => {
    const schema = z.object({ enabled: z.boolean() })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
    const flow = await prisma.crmFlow.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!flow) return res.status(404).json({ error: "NOT_FOUND", message: "Fluxo não encontrado." })
    const updated = await prisma.crmFlow.update({
      where: { id: flow.id },
      data: {
        enabled: parsed.data.enabled,
        ...flowEnabledAtData(parsed.data.enabled, flow.enabled),
      },
    })
    if (!updated.enabled) await cancelPendingDeliveriesForFlow(prisma, flow.id, "fluxo_pausado")
    return res.json({ flow: formatFlowRow(updated) })
  })

  router.delete("/flows/:id", async (req, res) => {
    const flow = await prisma.crmFlow.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!flow) return res.status(404).json({ error: "NOT_FOUND", message: "Fluxo não encontrado." })
    await cancelPendingDeliveriesForFlow(prisma, flow.id, "fluxo_excluido")
    await prisma.crmFlow.delete({ where: { id: flow.id } })
    return res.json({ ok: true })
  })

  router.post("/packs/import", async (req, res) => {
    try {
      const result = await importCrmPack(prisma, req.user.sub, req.body)
      return res.status(201).json(result)
    } catch (err) {
      if (err?.code === "VALIDATION_ERROR") {
        return res.status(400).json({ error: "VALIDATION_ERROR", message: err.message || "Pack inválido." })
      }
      console.error("[crm] pack import:", err)
      return res.status(500).json({ error: "IMPORT_FAILED", message: "Falha ao importar o pack." })
    }
  })

  router.get("/flows/:id/runs", async (req, res) => {
    const flow = await prisma.crmFlow.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!flow) return res.status(404).json({ error: "NOT_FOUND", message: "Fluxo não encontrado." })
    const runs = await prisma.crmFlowRun.findMany({
      where: { flowId: flow.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    })
    return res.json({
      runs: runs.map((r) => ({
        id: r.id,
        conversationId: r.conversationId,
        status: r.status,
        detail: r.detail || "",
        createdAt: r.createdAt.toISOString(),
      })),
    })
  })

  const flowTestDeps = { prisma, io, sendText, sendMedia, sendWhatsAppAudio, sendPresence, fetchChatMessages, findMessageById }

  router.post("/flows/:id/test", async (req, res) => {
    const conversationId = String(req.body?.conversationId || "").trim()
    if (!conversationId) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Escolha uma conversa para testar." })
    }
    const flow = await prisma.crmFlow.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!flow) return res.status(404).json({ error: "NOT_FOUND", message: "Fluxo não encontrado." })
    try {
      const result = await testFlowOnConversation(flowTestDeps, {
        flow,
        conversationId,
        userId: req.user.sub,
      })
      const flush = await flushCrmDeliveries(flowTestDeps, { conversationId, maxMs: 90000 })
      if (!flush.flushed) {
        return res.status(502).json({
          error: "DELIVERY_PENDING",
          message: "Fluxo enfileirado mas o envio não concluiu a tempo. Tente de novo em instantes.",
          detail: result.detail,
          flush,
        })
      }
      return res.json({
        ok: true,
        detail: result.detail,
        conversationId: result.conversationId,
        contactName: result.contactName,
        message:
          result.detail.length > 0
            ? `Teste enviado para ${result.contactName || "o contato"}. Confira a conversa no chat.`
            : "Nenhuma ação executada. Verifique se há mensagem ou mídia configurada.",
      })
    } catch (err) {
      if (err?.code === "NOT_FOUND") return res.status(404).json({ error: err.code, message: err.message })
      if (err?.code === "WHATSAPP_NOT_CONNECTED") return res.status(409).json({ error: err.code, message: err.message })
      console.error("[crm] flow test:", err?.message || err)
      return res.status(500).json({ error: "FLOW_TEST_FAILED", message: "Falha ao testar o fluxo." })
    }
  })

  router.post("/flows/test", async (req, res) => {
    const schema = z.object({
      conversationId: z.string().min(1),
      flow: flowSchema,
    })
    const parsed = schema.safeParse(req.body)
    if (!parsed.success) {
      const first = parsed.error.issues[0]
      const hint = first?.path?.length ? `${first.path.join(".")}: ` : ""
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: `Fluxo inválido (${hint}${first?.message || "verifique os campos"}).`,
      })
    }
    if (parsed.data.flow.trigger.type === "keyword" && !parsed.data.flow.trigger.keywords?.length) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe pelo menos uma palavra-chave." })
    }
    const actionError = validateFlowActions(parsed.data.flow.actions)
    if (actionError) return res.status(400).json({ error: "VALIDATION_ERROR", message: actionError })
    try {
      const result = await testFlowOnConversation(flowTestDeps, {
        flow: { ...parsed.data.flow, id: null },
        conversationId: parsed.data.conversationId,
        userId: req.user.sub,
      })
      const flush = await flushCrmDeliveries(flowTestDeps, {
        conversationId: parsed.data.conversationId,
        maxMs: 90000,
      })
      if (!flush.flushed) {
        return res.status(502).json({
          error: "DELIVERY_PENDING",
          message: "Fluxo enfileirado mas o envio não concluiu a tempo.",
          detail: result.detail,
          flush,
        })
      }
      return res.json({
        ok: true,
        detail: result.detail,
        conversationId: result.conversationId,
        contactName: result.contactName,
        message:
          result.detail.length > 0
            ? `Teste enviado para ${result.contactName || "o contato"}. Confira a conversa no chat.`
            : "Nenhuma ação executada. Verifique se há mensagem ou mídia configurada.",
      })
    } catch (err) {
      if (err?.code === "NOT_FOUND") return res.status(404).json({ error: err.code, message: err.message })
      if (err?.code === "WHATSAPP_NOT_CONNECTED") return res.status(409).json({ error: err.code, message: err.message })
      console.error("[crm] flow test draft:", err?.message || err)
      return res.status(500).json({ error: "FLOW_TEST_FAILED", message: "Falha ao testar o fluxo." })
    }
  })

  // ------------------------- Agentes IA -------------------------

  const activationConfigSchema = z
    .object({
      keywords: z.array(z.string().max(60)).max(20).optional(),
      matchMode: z.enum(["contains", "exact"]).optional(),
      tagIds: z.array(z.string()).max(40).optional(),
      stageIds: z.array(z.string()).max(40).optional(),
      autoEnableOnMatch: z.boolean().optional(),
    })
    .nullable()
    .optional()

  const agentSchema = z.object({
    name: z.string().min(1).max(80),
    enabled: z.boolean().optional().default(false),
    systemPrompt: z.string().min(10).max(8000),
    model: z.string().min(1).max(80).optional().default("gpt-4o-mini"),
    temperature: z.number().min(0).max(2).optional().default(0.7),
    maxTokens: z.number().int().min(50).max(2000).optional().default(400),
    maxRepliesPerConversation: z.number().int().min(1).max(100).optional().default(10),
    handoffKeywords: z.array(z.string().min(1).max(40)).max(20).optional().default(["humano", "atendente"]),
    quietHours: quietHoursSchema,
    replyDelayMinSec: z.number().int().min(1).max(120).optional().default(5),
    replyDelayMaxSec: z.number().int().min(1).max(300).optional().default(20),
    activationMode: z.enum(["manual", "auto_new", "auto_keyword", "auto_tag", "auto_stage"]).optional().default("manual"),
    activationConfig: activationConfigSchema,
    allowedTools: z.array(z.enum(["add_tag", "remove_tag", "move_stage", "handoff"])).max(8).optional().default([]),
    allowedTagIds: z.array(z.string()).max(40).optional().default([]),
    knowledgeText: z.string().max(20000).optional().default(""),
    promptTemplateId: z.string().max(40).optional().nullable(),
    locale: z.string().max(16).optional().default("pt-BR"),
    numberScope: z.enum(["all", "member"]).optional().default("all"),
    numberUserId: z.string().optional().nullable(),
    boardScope: z.enum(["all", "member"]).optional().default("all"),
    boardUserId: z.string().optional().nullable(),
  })

  function agentWriteData(parsed, scope) {
    const audience = normalizeAudience(parsed)
    const err = audienceError(audience, scope.userIds || [])
    if (err) {
      const e = new Error(err)
      e.code = "VALIDATION_ERROR"
      throw e
    }
    return {
      ...parsed,
      ...audience,
      knowledgeText: parsed.knowledgeText || null,
      promptTemplateId: parsed.promptTemplateId || null,
      organizationId: scope.orgId || null,
    }
  }

  function visibleAgents(rows, scope) {
    return rows.filter((agent) => {
      if (!agentInOrganization(agent, scope)) return false
      if (scope.isOwner) return true
      return agentCoversMember(agent, scope.actorId || scope.userIds?.[0])
    })
  }

  async function findOrgAgent(req, id) {
    const agent = await prisma.crmAiAgent.findFirst({ where: { id, engine: "legacy" } })
    if (!agent || !agentInOrganization(agent, req.dataScope)) return null
    if (!req.dataScope.isOwner && !agentCoversMember(agent, req.user.sub)) return null
    return agent
  }

  router.get("/ai/settings", async (req, res) => {
    const row = req.dataScope.orgId
      ? await prisma.organizationAiConfig.findUnique({ where: { organizationId: req.dataScope.orgId } })
      : null
    return res.json(publicAiStatus(row))
  })

  router.put("/ai/settings", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode conectar a API de IA." })
    }
    if (!req.dataScope.orgId) {
      return res.status(400).json({ error: "NO_ORG", message: "Empresa não encontrada." })
    }
    const schema = z.object({
      apiKey: z.string().min(12).max(300),
      baseUrl: z.string().url().max(200).optional(),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Informe uma chave de API válida." })
    }
    const baseUrl = (parsed.data.baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "")
    const saved = await prisma.organizationAiConfig.upsert({
      where: { organizationId: req.dataScope.orgId },
      create: {
        organizationId: req.dataScope.orgId,
        apiKeyEnc: encryptApiKey(parsed.data.apiKey.trim()),
        apiKeyLast4: last4(parsed.data.apiKey.trim()),
        baseUrl,
      },
      update: {
        apiKeyEnc: encryptApiKey(parsed.data.apiKey.trim()),
        apiKeyLast4: last4(parsed.data.apiKey.trim()),
        baseUrl,
      },
    })
    return res.json(publicAiStatus(saved))
  })

  router.delete("/ai/settings", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode remover a API de IA." })
    }
    if (req.dataScope.orgId) {
      await prisma.organizationAiConfig.deleteMany({ where: { organizationId: req.dataScope.orgId } })
    }
    return res.json({ configured: false, last4: null, baseUrl: "https://api.openai.com/v1" })
  })

  // ——— Disparo em massa ———
  require("./crmDisparos").mountDisparoRoutes(router, { prisma, io, scopeWhere, canMutate: canMutateAsActor })

  // ——— Esperando a gente (todos os agentes) ———
  require("./crmWaiting").mountWaitingRoutes(router, { prisma, scopeWhere, canMutate: canMutateAsActor })

  // ——— Orçamentos em PDF ———
  require("./crmOrcamentos").mountOrcamentoRoutes(router, {
    prisma,
    io,
    scopeWhere,
    canMutate: canMutateAsActor,
    findScopedContact,
    resolveActorProfile,
  })

  // ——— Agente SDR Vesto (rascunhos / kill switch por conversa) ———
  router.get("/sdr/status", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const { anthropicConfigured } = require("../lib/crmAiAnthropic")
    const { calendarConfigured, setCalendarPrisma } = require("../lib/crmAiGoogleCalendar")
    const googleOAuth = require("../lib/crmAiGoogleOAuth")
    setCalendarPrisma(prisma)
    const orgId = req.dataScope?.orgId || googleOAuth.VESTO_ORG_ID
    const calStatus = await googleOAuth.publicCalendarStatus(prisma, orgId)
    return res.json({
      enabled: sdr.isSdrGloballyEnabled(),
      mode: sdr.getSdrMode(),
      paused: await require("../lib/crmAiSdrPause").isPaused(prisma),
      anthropic: anthropicConfigured(),
      calendar: await calendarConfigured(),
      google: calStatus,
      vestoOnly: true,
    })
  })

  router.get("/sdr/google/status", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas admin/dono." })
    }
    const googleOAuth = require("../lib/crmAiGoogleOAuth")
    const orgId = req.dataScope.orgId || googleOAuth.VESTO_ORG_ID
    return res.json(await googleOAuth.publicCalendarStatus(prisma, orgId))
  })

  router.get("/sdr/google/connect", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas admin/dono." })
    }
    const googleOAuth = require("../lib/crmAiGoogleOAuth")
    const orgId = req.dataScope.orgId || googleOAuth.VESTO_ORG_ID
    try {
      const url = googleOAuth.buildAuthUrl({
        organizationId: orgId,
        userId: req.user.sub,
      })
      return res.json({ url, redirectUri: googleOAuth.redirectUri() })
    } catch (err) {
      return res.status(400).json({
        error: err?.code || "OAUTH_ERROR",
        message: err?.message || "Falha ao iniciar OAuth",
        redirectUri: googleOAuth.redirectUri(),
      })
    }
  })

  router.delete("/sdr/google/connect", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas admin/dono." })
    }
    const googleOAuth = require("../lib/crmAiGoogleOAuth")
    const orgId = req.dataScope.orgId || googleOAuth.VESTO_ORG_ID
    await googleOAuth.disconnectCalendar(prisma, orgId)
    return res.json({ ok: true, connected: false })
  })

  router.post("/sdr/google/test", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas admin/dono." })
    }
    const {
      setCalendarPrisma,
      offerFreeSlots,
      createCallEvent,
      moveCallEvent,
      deleteCallEvent,
      TIME_ZONE,
    } = require("../lib/crmAiGoogleCalendar")
    setCalendarPrisma(prisma)
    try {
      const slots = await offerFreeSlots(prisma, { count: 1 })
      if (!slots?.ok || !slots.slots?.[0]) {
        return res.status(400).json({ error: "NO_SLOTS", message: slots?.error || "Sem horário", slots })
      }
      const slot = slots.slots[0]
      const created = await createCallEvent({
        title: "Call Teste SDR (Vesto)",
        startAt: slot.startAt,
        endAt: slot.endAt,
        description: `Teste OAuth SDR — apagar. TZ ${TIME_ZONE}`,
        prisma,
      })
      const movedStart = new Date(new Date(slot.startAt).getTime() + 30 * 60 * 1000)
      const moved = await moveCallEvent(created.eventId, {
        startAt: movedStart.toISOString(),
        endAt: new Date(movedStart.getTime() + 30 * 60 * 1000).toISOString(),
        prisma,
      })
      await deleteCallEvent(created.eventId, { prisma })
      return res.json({
        ok: true,
        freebusy: slots.slots,
        created,
        moved,
        deleted: true,
        timeZone: TIME_ZONE,
      })
    } catch (err) {
      return res.status(502).json({
        error: err?.code || "CALENDAR_TEST_FAILED",
        message: err?.message || "Falha no teste",
      })
    }
  })

  router.get("/sdr/drafts", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const conversationId = req.query.conversationId ? String(req.query.conversationId) : null
    let ownerUserId = req.user.sub
    if (conversationId) {
      const convo = await findScopedConversation(req, conversationId)
      if (!convo) return res.status(404).json({ error: "NOT_FOUND" })
      ownerUserId = convo.userId
    }
    const drafts = await sdr.listPendingDrafts(prisma, {
      userId: ownerUserId,
      conversationId,
    })
    const pendingCount = conversationId
      ? drafts.filter((d) => d.status === "pending").length
      : await sdr.countPendingDrafts(prisma, ownerUserId)
    return res.json({
      pendingCount,
      drafts: drafts.map((d) => ({
        id: d.id,
        conversationId: d.conversationId,
        text: d.editedText || d.originalText,
        originalText: d.originalText,
        editedText: d.editedText,
        status: d.status,
        blockReason: d.blockReason || null,
        model: d.model,
        costUsd: d.costUsd,
        createdAt: d.createdAt,
      })),
    })
  })

  router.get("/sdr/metrics", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 7))
    const metrics = await sdr.getSdrMetrics(prisma, { userId: req.user.sub, days })
    return res.json(metrics)
  })

  // Painel SOMENTE LEITURA do SDR (aba Agentes IA). Só dono/admin da conta VESTO OFICIAL.
  /** Painel do SDR: só o dono da conta VESTO OFICIAL. */
  function sdrPanelAllowed(req) {
    const { isVestoOfficialUser, VESTO_ORG_ID } = require("../lib/crmAiSdrConfig")
    const isVesto =
      isVestoOfficialUser(req.user?.sub) || (req.dataScope?.orgId && String(req.dataScope.orgId) === String(VESTO_ORG_ID))
    return Boolean(req.dataScope?.isOwner && isVesto)
  }
  const SDR_PANEL_FORBIDDEN = { error: "FORBIDDEN", message: "Disponível só para o admin da VESTO OFICIAL." }

  async function sdrActorName(req) {
    try {
      const u = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { name: true, email: true } })
      return u?.name || u?.email || req.user.sub
    } catch {
      return req.user?.sub || null
    }
  }

  function sdrConfigError(res, err) {
    const code = err?.code
    if (code === "VALIDATION" || code === "NO_CHANGE") {
      return res.status(400).json({ error: code, message: err.message, errors: err.errors || [err.message] })
    }
    if (code === "NOT_FOUND") return res.status(404).json({ error: code, message: err.message })
    if (code === "CONFLICT" || code === "STALE_DRAFT") return res.status(409).json({ error: code, message: err.message })
    if (code === "NO_TABLE") return res.status(503).json({ error: code, message: err.message })
    console.warn("[sdr-config]", err?.message || err)
    return res.status(500).json({ error: "CONFIG_ERROR", message: "Não foi possível salvar a configuração do SDR." })
  }

  router.get("/sdr/panel", async (req, res) => {
    const { VESTO_USER_ID, VESTO_ORG_ID } = require("../lib/crmAiSdrConfig")
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const { buildSdrPanel } = require("../lib/crmAiSdrPanel")
      const panel = await buildSdrPanel(prisma, { userId: VESTO_USER_ID, organizationId: VESTO_ORG_ID })
      return res.json(panel)
    } catch (err) {
      console.warn("[sdr-panel]", err?.message || err)
      return res.status(500).json({ error: "PANEL_ERROR", message: "Não foi possível montar o painel do SDR." })
    }
  })

  /** Configuração editável do SDR: lista de versões (quem, quando, o que mudou). */
  router.get("/sdr/config/versions", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const settings = require("../lib/crmAiSdrSettings")
      await settings.refresh(prisma)
      return res.json({ current: settings.currentVersion(), versions: await settings.listVersions(prisma) })
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  async function auditSdrPanel(req, action, detail) {
    const { VESTO_ORG_ID } = require("../lib/crmAiSdrConfig")
    await require("../lib/agents/store").audit(prisma, { organizationId: VESTO_ORG_ID, actor: await sdrActorName(req), action, detail })
  }

  /** Rascunho da configuração: comparação com a versão em vigor. O atendimento nunca lê o rascunho. */
  router.get("/sdr/config/draft", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      return res.json(await require("../lib/crmAiSdrConfigDraft").describeDraft(prisma))
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** Grava no rascunho. body.changes = campos alterados; body.remove = campos que saem do rascunho. */
  router.put("/sdr/config/draft", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    const changes = req.body?.changes || {}
    const remove = req.body?.remove || []
    if (typeof changes !== "object" || Array.isArray(changes) || !Array.isArray(remove)) {
      return res.status(400).json({ error: "VALIDATION", message: "Nada para salvar." })
    }
    try {
      const draft = await require("../lib/crmAiSdrConfigDraft").saveDraft(prisma, {
        changes,
        remove: remove.map(String),
        actorId: req.user.sub,
        actorName: await sdrActorName(req),
      })
      return res.json(draft)
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  router.delete("/sdr/config/draft", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const d = await require("../lib/crmAiSdrConfigDraft").discardDraft(prisma)
      await auditSdrPanel(req, "sdr_rascunho_descartado", { campos: d.changes.map((c) => c.key) })
      return res.json({ ok: true })
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** Publica o rascunho (versão nova). Exige motivo e o rev/versão que a pessoa viu na comparação. */
  router.post("/sdr/config/publish", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const out = await require("../lib/crmAiSdrConfigDraft").publishDraft(prisma, {
        rev: req.body?.rev,
        expectedVersion: req.body?.expectedVersion,
        acceptStale: req.body?.acceptStale === true,
        note: req.body?.note,
        actorId: req.user.sub,
        actorName: await sdrActorName(req),
      })
      return res.json({ ok: true, ...out })
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** Pausa de emergência: body.paused true/false. Vale na hora, sem deploy. */
  router.post("/sdr/pause", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    if (typeof req.body?.paused !== "boolean") return res.status(400).json({ error: "VALIDATION", message: "Informe se é para pausar ou retomar." })
    try {
      const out = await require("../lib/crmAiSdrPause").setPaused(prisma, {
        paused: req.body.paused,
        reason: req.body?.reason,
        actorId: req.user.sub,
        actorName: await sdrActorName(req),
      })
      if (out.changed) await auditSdrPanel(req, out.paused ? "sdr_pausado" : "sdr_retomado", { motivo: out.reason })
      return res.json({ ok: true, ...out })
    } catch (err) {
      console.warn("[sdr-pausa]", err?.message || err)
      return res.status(500).json({ error: "PAUSE_ERROR", message: "Não foi possível mudar a pausa. O SDR continua como estava." })
    }
  })

  /** Publica direto, sem rascunho (painel antigo, ainda aberto em alguma aba). body.changes = { campo: valor } só com o que mudou; o resto da versão atual é mantido. */
  router.put("/sdr/config", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    const changes = req.body?.changes
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      return res.status(400).json({ error: "VALIDATION", message: "Nada para salvar." })
    }
    try {
      const settings = require("../lib/crmAiSdrSettings")
      await settings.refresh(prisma)
      const out = await settings.saveVersion(prisma, {
        overrides: { ...settings.currentOverrides(), ...changes },
        note: req.body?.note,
        actorId: req.user.sub,
        actorName: await sdrActorName(req),
      })
      // Salvou um campo que a configuração atual não usa: avisa na hora.
      const inactiveFields = settings.inactiveFields().filter((f) => Object.prototype.hasOwnProperty.call(changes, f.key))
      return res.json({ ok: true, ...out, inactiveFields })
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** Restaura uma versão anterior (0 = padrão do código) criando uma versão nova. */
  router.post("/sdr/config/restore", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    const version = Number(req.body?.version)
    if (!Number.isInteger(version) || version < 0) return res.status(400).json({ error: "VALIDATION", message: "Versão inválida." })
    try {
      const settings = require("../lib/crmAiSdrSettings")
      await settings.refresh(prisma)
      const out = await settings.restoreVersion(prisma, { version, actorId: req.user.sub, actorName: await sdrActorName(req) })
      return res.json({ ok: true, ...out })
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** Vídeo "como funciona" de uma campanha: guarda o arquivo e devolve a referência que entra no rascunho. Não envia nada. */
  router.post("/sdr/campanhas/video", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const video = await require("../lib/crmAiSdrCampanhas").salvarVideo(prisma, req.body || {})
      await auditSdrPanel(req, "sdr_video_campanha_enviado", video)
      return res.status(201).json({ video })
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  router.get("/sdr/campanhas/video/:id", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const { VESTO_USER_ID } = require("../lib/crmAiSdrConfig")
      const m = await prisma.crmAiSdrMidia.findFirst({ where: { id: req.params.id, userId: VESTO_USER_ID } })
      if (!m) return res.status(404).json({ error: "NOT_FOUND", message: "Vídeo não encontrado." })
      res.set({ "Content-Type": m.mime, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" })
      return res.send(Buffer.from(m.dados))
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** Prévia de uma regra de passagem com um lead fictício. Não grava nem envia. */
  router.post("/sdr/config/rule-preview", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    try {
      const out = require("../lib/crmAiSdrRules").previewRule(req.body?.rule || {})
      return out.error ? res.status(400).json({ error: "VALIDATION", message: out.error }) : res.json(out)
    } catch (err) {
      return sdrConfigError(res, err)
    }
  })

  /** "Testar": simula a resposta do SDR com a configuração (salva ou rascunho). Não envia nada. */
  router.post("/sdr/config/test", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    const messages = Array.isArray(req.body?.messages) ? req.body.messages.slice(0, 40) : []
    const changes = req.body?.changes && typeof req.body.changes === "object" ? req.body.changes : null
    try {
      const settings = require("../lib/crmAiSdrSettings")
      await settings.ensureFresh(prisma)
      const { simulateSdrReply } = require("../lib/crmAiSdrSimulate")
      const out = await simulateSdrReply({
        messages,
        overrides: changes ? { ...settings.currentOverrides(), ...changes } : null,
        leadName: req.body?.leadName,
        stage: req.body?.stage,
        tags: Array.isArray(req.body?.tags) ? req.body.tags.slice(0, 10) : [],
      })
      return res.json(out)
    } catch (err) {
      if (err?.code === "VALIDATION") return res.status(400).json({ error: "VALIDATION", message: err.message })
      console.warn("[sdr-config-test]", err?.message || err)
      return res.status(500).json({ error: "TEST_ERROR", message: `Falha na simulação: ${String(err?.message || err).slice(0, 200)}` })
    }
  })

  /** Cenários salvos e métricas por versão do SDR. */
  const scenarios = require("../lib/agentScenarios")
  scenarios.montarRotas(router, "/sdr", {
    prisma,
    wrap: (fn) => async (req, res) => {
      try {
        await fn(req, res)
      } catch (err) {
        if (err?.status) return res.status(err.status).json({ error: err.code, message: err.message })
        if (err?.code === "VALIDATION") return res.status(400).json({ error: "VALIDATION", message: err.message })
        console.warn("[sdr-cenarios]", err?.message || err)
        return res.status(500).json({ error: "SCENARIO_ERROR", message: `Não deu certo: ${String(err?.message || err).slice(0, 200)}` })
      }
    },
    contexto: async (req) => {
      if (!sdrPanelAllowed(req)) throw scenarios.httpError(403, SDR_PANEL_FORBIDDEN.error, SDR_PANEL_FORBIDDEN.message)
      const { VESTO_ORG_ID, VESTO_USER_ID } = require("../lib/crmAiSdrConfig")
      return { organizationId: VESTO_ORG_ID, agentRef: scenarios.SDR, actor: req.user.sub, userIds: [VESTO_USER_ID] }
    },
    conversa: async (req, id) => {
      const convo = await findScopedConversation(req, id)
      if (!convo || convo.userId !== require("../lib/crmAiSdrConfig").VESTO_USER_ID) throw scenarios.httpError(404, "NOT_FOUND", "Conversa não encontrada.")
    },
  })

  /** Cancela os FU pendentes DESTA conversa se ela tem tag/etapa bloqueada (uma conversa por chamada). */
  router.post("/sdr/conversations/:id/followups/cancel-if-blocked", async (req, res) => {
    if (!sdrPanelAllowed(req)) return res.status(403).json(SDR_PANEL_FORBIDDEN)
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND" })
    try {
      const { cancelFollowUpsIfBlocked } = require("../lib/crmAiSdrFollowUp")
      const out = await cancelFollowUpsIfBlocked(prisma, { conversationId: convo.id })
      return res.json({ ok: true, cancelled: out.cancelled || 0, reason: out.reason || null })
    } catch (err) {
      return res.status(500).json({ error: "CANCEL_ERROR", message: String(err?.message || err).slice(0, 200) })
    }
  })

  router.get("/sdr/conversations/:id/state", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND" })
    const state = await sdr.getConversationSdrState(prisma, convo.id, convo.userId)
    // Bloqueio real (tag/etapa/telefone) para o selo "IA ativa" não mentir.
    let block = { off: null, fuBlocked: null }
    try {
      const full = await prisma.crmConversation.findUnique({
        where: { id: convo.id },
        select: {
          remoteJid: true,
          kanbanStage: { select: { name: true } },
          contact: { select: { phone: true, tags: { select: { tag: { select: { name: true } } } } } },
        },
      })
      block = require("../lib/crmAiSdrFollowUp").sdrBlockInfo({
        tagNames: (full?.contact?.tags || []).map((l) => l.tag?.name).filter(Boolean),
        stageName: full?.kanbanStage?.name || null,
        phones: [full?.remoteJid, full?.contact?.phone],
      })
    } catch {
      /* sem bloqueio conhecido */
    }
    const { isVestoOfficialUser } = require("../lib/crmAiSdrConfig")
    if (!block.off && isVestoOfficialUser(convo.userId) && (await require("../lib/crmAiSdrPause").isPaused(prisma))) {
      block = { ...block, off: "SDR pausado no painel" }
    }
    return res.json({ ...(state || { enabled: true, effectiveMode: "draft", autoContinueUntil: null }), block })
  })

  router.post("/sdr/drafts/:id/send", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const schema = z.object({
      text: z.string().max(4000).optional(),
      acceptAndContinue: z.boolean().optional(),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR" })
    const draft = await prisma.crmAiSdrDraft.findFirst({ where: { id: req.params.id } })
    if (!draft) return res.status(404).json({ error: "NOT_FOUND" })
    const convo = await findScopedConversation(req, draft.conversationId)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND" })
    try {
      const deps = {
        prisma,
        io,
        sendText,
        sendMedia,
        sendWhatsAppAudio,
        fetchChatMessages,
        findMessageById,
      }
      const out = await sdr.sendDraft(deps, {
        draftId: draft.id,
        userId: draft.userId,
        editedText: parsed.data.text,
        acceptAndContinue: Boolean(parsed.data.acceptAndContinue),
      })
      return res.json(out)
    } catch (err) {
      const status = err?.code === "NOT_FOUND" ? 404 : err?.code === "SEND_FAILED" ? 502 : 400
      return res.status(status).json({
        error: err?.code || "ERROR",
        message: err?.message || "Falha",
        blockReason: err?.blockReason || err?.message || null,
        partial: Boolean(err?.partial),
      })
    }
  })

  router.post("/sdr/drafts/:id/discard", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const draft = await prisma.crmAiSdrDraft.findFirst({ where: { id: req.params.id } })
    if (!draft) return res.status(404).json({ error: "NOT_FOUND" })
    const convo = await findScopedConversation(req, draft.conversationId)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND" })
    try {
      const out = await sdr.discardDraft({ prisma, io }, { draftId: draft.id, userId: draft.userId })
      return res.json(out)
    } catch (err) {
      return res.status(err?.code === "NOT_FOUND" ? 404 : 400).json({
        error: err?.code || "ERROR",
        message: err?.message || "Falha",
      })
    }
  })

  router.patch("/sdr/conversations/:id", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    const convo = await findScopedConversation(req, req.params.id)
    if (!convo) return res.status(404).json({ error: "NOT_FOUND" })
    const schema = z.object({
      enabled: z.boolean().optional(),
      mode: z.enum(["draft", "auto", "off_auto"]).nullable().optional(),
      stopAutoContinue: z.boolean().optional(),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR" })
    const out = {}
    if (typeof parsed.data.enabled === "boolean") {
      const sdrDeps = { prisma, io, sendText, sendMedia, sendWhatsAppAudio, sendPresence }
      // VESTO: ligar = libera (tira ATENDIMENTO HUMANO e responde a última msg do lead, só nesta conversa);
      // desligar = aplica ATENDIMENTO HUMANO. Demais contas: comportamento antigo.
      const fn = parsed.data.enabled ? sdr.releaseSdrForConversation : sdr.holdSdrForConversation
      const r = await fn(sdrDeps, { conversationId: convo.id, userId: convo.userId, source: "ia_ativa" })
      Object.assign(
        out,
        r && r.ok !== false
          ? r
          : await sdr.setConversationSdrEnabled(
              { prisma, io },
              { conversationId: convo.id, userId: convo.userId, enabled: parsed.data.enabled },
            ),
      )
    }
    if (parsed.data.stopAutoContinue) {
      Object.assign(
        out,
        await sdr.setConversationSdrMode(
          { prisma, io },
          { conversationId: convo.id, userId: convo.userId, mode: "off_auto" },
        ),
      )
    } else if (parsed.data.mode !== undefined) {
      Object.assign(
        out,
        await sdr.setConversationSdrMode(
          { prisma, io },
          { conversationId: convo.id, userId: convo.userId, mode: parsed.data.mode },
        ),
      )
    }
    return res.json(out)
  })

  router.get("/sdr/knowledge", async (req, res) => {
    const sdr = require("../lib/crmAiSdrVesto")
    return res.json({ content: sdr.loadKnowledgeText() })
  })

  /** Virada SDR auto + pausa dos 6 fluxos (só owner). */
  router.post("/sdr/cutover", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN" })
    }
    const flows = require("../lib/crmAiSdrFlows")
    const out = await flows.cutoverToSdrAuto(prisma, { userId: req.user.sub })
    return res.json(out)
  })

  /** Rollback: reativa os 6 fluxos (SDR deve voltar a draft no Railway). */
  router.post("/sdr/rollback", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN" })
    }
    const flows = require("../lib/crmAiSdrFlows")
    const out = await flows.rollbackSdrCutover(prisma, { userId: req.user.sub })
    return res.json(out)
  })

  router.get("/sdr/cutover/status", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN" })
    }
    const flows = require("../lib/crmAiSdrFlows")
    const status = await flows.listCutoverFlowStatus(prisma)
    return res.json({ flows: status })
  })

  /** Dry-run pipeline SDR (seção 11) — não envia nada. */
  router.get("/sdr/pipeline-dry-run", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN" })
    }
    const { runPipelineDryRun } = require("../lib/crmAiSdrPipelineDryRun")
    const out = await runPipelineDryRun(prisma)
    return res.json(out)
  })

  router.put("/sdr/knowledge", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono pode editar a base SDR." })
    }
    const schema = z.object({ content: z.string().min(20).max(200000), note: z.string().max(200).optional() })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR" })
    const fs = require("fs")
    const path = require("path")
    const file = path.join(__dirname, "../../config/sdr-vesto.md")
    if (prisma.crmAiSdrKbVersion) {
      const prev = require("../lib/crmAiSdrVesto").loadKnowledgeText()
      await prisma.crmAiSdrKbVersion.create({
        data: { userId: req.user.sub, content: prev, note: "auto-before-edit" },
      })
    }
    fs.writeFileSync(file, parsed.data.content, "utf8")
    if (prisma.crmAiSdrKbVersion) {
      await prisma.crmAiSdrKbVersion.create({
        data: {
          userId: req.user.sub,
          content: parsed.data.content,
          note: parsed.data.note || "edit",
        },
      })
    }
    return res.json({ ok: true })
  })

  router.post("/ai/generate-prompt", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode gerar o prompt." })
    }
    const brief = String(req.body?.brief || "").trim()
    if (brief.length < 20) {
      return res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Explique com um pouco mais de detalhe o que o agente deve fazer.",
      })
    }
    if (brief.length > 4000) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "O texto ficou longo demais. Resuma em até 4000 caracteres." })
    }
    const aiClient = await resolveOrgAiClient(prisma, req.dataScope.orgId)
    if (!aiClient.configured) {
      return res.status(503).json({
        error: "AI_NOT_CONFIGURED",
        message: "Conecte a chave de API da empresa antes de gerar o prompt.",
      })
    }
    try {
      const systemPrompt = await generateSystemPrompt({
        apiKey: aiClient.apiKey,
        baseUrl: aiClient.baseUrl,
        brief,
        name: req.body?.name,
      })
      if (!systemPrompt || systemPrompt.length < 10) {
        return res.status(502).json({ error: "AI_ERROR", message: "A IA não devolveu um prompt utilizável." })
      }
      return res.json({ systemPrompt })
    } catch (err) {
      return res.status(502).json({ error: "AI_ERROR", message: String(err?.message || "Falha ao gerar o prompt.") })
    }
  })

  router.get("/agents", async (req, res) => {
    const orgId = req.dataScope.orgId
    const agents = await prisma.crmAiAgent.findMany({
      where: orgId
        ? { engine: "legacy", OR: [{ organizationId: orgId }, { organizationId: null, userId: { in: req.dataScope.userIds } }] }
        : { engine: "legacy", userId: req.user.sub },
      orderBy: { createdAt: "asc" },
    })
    const row = orgId
      ? await prisma.organizationAiConfig.findUnique({ where: { organizationId: orgId } })
      : null
    const status = publicAiStatus(row)
    return res.json({
      agents: visibleAgents(agents, { ...req.dataScope, actorId: req.user.sub }).map(formatAgentRow),
      aiConfigured: Boolean(status.configured),
      aiKeyLast4: status.last4 || null,
    })
  })

  router.post("/agents", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode criar agentes." })
    }
    const parsed = agentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados do agente inválidos." })
    let data
    try {
      data = agentWriteData(parsed.data, req.dataScope)
    } catch (err) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: err.message })
    }
    const agent = await prisma.crmAiAgent.create({ data: { userId: req.user.sub, ...data } })
    return res.status(201).json({ agent: formatAgentRow(agent) })
  })

  router.put("/agents/:id", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode editar agentes." })
    }
    const parsed = agentSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados do agente inválidos." })
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    let data
    try {
      data = agentWriteData(parsed.data, req.dataScope)
    } catch (err) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: err.message })
    }
    const updated = await prisma.crmAiAgent.update({ where: { id: agent.id }, data })
    return res.json({ agent: formatAgentRow(updated) })
  })

  router.delete("/agents/:id", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode remover agentes." })
    }
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    await prisma.crmConversation.updateMany({
      where: { aiAgentId: agent.id },
      data: { aiAgentId: null, aiEnabled: false, assignedTo: "human" },
    })
    await prisma.crmAiAgent.delete({ where: { id: agent.id } })
    return res.json({ ok: true })
  })

  router.get("/agents/:id/knowledge", async (req, res) => {
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    const items = await loadKnowledgeChunks(prisma, agent.id)
    return res.json({
      items: items.map((item) => ({
        id: item.id,
        name: item.name,
        type: item.type,
        chars: (item.contentText || "").length,
        // O editor reabre tag/etapa a partir deste Markdown. O resto da lista fica sem o texto.
        ...(item.name === "Ferramentas deste agente.md" ? { contentText: item.contentText || "" } : {}),
      })),
    })
  })

  router.post("/agents/:id/knowledge", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode anexar conhecimento." })
    }
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    try {
      const parsed = await parseKnowledgeUpload(req.body || {})
      const last = await prisma.crmAiAgentKnowledge.aggregate({
        where: { agentId: agent.id },
        _max: { sortOrder: true },
      })
      const item = await prisma.crmAiAgentKnowledge.create({
        data: {
          userId: req.user.sub,
          agentId: agent.id,
          ...parsed,
          sortOrder: (last._max.sortOrder ?? -1) + 1,
        },
      })
      return res.status(201).json({
        item: { id: item.id, name: item.name, type: item.type, chars: item.contentText.length },
      })
    } catch (err) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: err.message || "Arquivo inválido." })
    }
  })

  router.put("/agents/:id/knowledge/order", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode organizar a base." })
    }
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((id) => String(id)) : []
    const existing = await prisma.crmAiAgentKnowledge.findMany({
      where: { agentId: agent.id },
      select: { id: true },
    })
    const known = new Set(existing.map((row) => row.id))
    if (!ids.length || ids.length !== known.size || ids.some((id) => !known.has(id))) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "A ordem dos documentos não confere." })
    }
    await prisma.$transaction(
      ids.map((id, index) => prisma.crmAiAgentKnowledge.update({ where: { id }, data: { sortOrder: index } })),
    )
    return res.json({ ok: true })
  })

  router.delete("/agents/:id/knowledge/:kid", async (req, res) => {
    if (!req.dataScope.isOwner) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Apenas o dono da empresa pode remover conhecimento." })
    }
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    await prisma.crmAiAgentKnowledge.deleteMany({ where: { id: req.params.kid, agentId: agent.id } })
    return res.json({ ok: true })
  })

  router.post("/agents/:id/test", async (req, res) => {
    const agent = await findOrgAgent(req, req.params.id)
    if (!agent) return res.status(404).json({ error: "NOT_FOUND", message: "Agente não encontrado." })
    const aiClient = await resolveOrgAiClient(prisma, req.dataScope.orgId)
    if (!aiClient.configured) {
      return res.status(503).json({
        error: "AI_NOT_CONFIGURED",
        message: "Conecte a chave de API da empresa antes de testar o agente.",
      })
    }
    const message = String(req.body?.message || "").trim()
    if (!message) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Escreva uma mensagem de teste." })
    try {
      const chunks = await loadKnowledgeChunks(prisma, agent.id)
      const scopeUsers = req.dataScope.userIds?.length ? req.dataScope.userIds : [req.user.sub]
      const tagUsers = agent.numberScope === "member" && agent.numberUserId ? [agent.numberUserId] : scopeUsers
      const stageUsers = agent.boardScope === "member" && agent.boardUserId ? [agent.boardUserId] : scopeUsers
      const [tags, stages] = await Promise.all([
        prisma.crmTag.findMany({ where: { userId: { in: tagUsers } }, select: { id: true, name: true } }),
        prisma.crmKanbanStage.findMany({
          where: { userId: { in: stageUsers } },
          select: { id: true, name: true },
          orderBy: { sortOrder: "asc" },
        }),
      ])
      const result = await testAgentReply(agent, message, req.body?.history || [], chunks, aiClient, { tags, stages })
      return res.json(result)
    } catch (err) {
      return res.status(502).json({ error: "AI_ERROR", message: String(err?.message || "Falha ao consultar a IA.") })
    }
  })

  // ------------------------- Sincronização -------------------------

  router.post("/sync", async (req, res) => {
    const schema = z.object({
      scope: z.string().optional().default("all"),
      days: z.number().int().min(1).max(365).optional(),
      cutoffDate: z.string().optional().nullable(),
    })
    const parsed = schema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

    let cutoffDate = null
    if (parsed.data.cutoffDate) {
      const d = new Date(parsed.data.cutoffDate)
      if (!Number.isNaN(d.getTime())) cutoffDate = d
    } else {
      const days = parsed.data.days || 30
      cutoffDate = new Date(Date.now() - days * 24 * 3600 * 1000)
    }

    try {
      const result = await startCrmSync(syncDeps, req.user.sub, {
        scope: parsed.data.scope || "all",
        cutoffDate,
      })
      if (result.rateLimited) {
        return res.status(429).json({
          error: "SYNC_RATE_LIMITED",
          message: "WhatsApp limitou consultas há pouco. Aguarde antes de sincronizar de novo.",
          job: result.job,
        })
      }
      return res.json(result)
    } catch (err) {
      if (err?.code === "WHATSAPP_NOT_CONNECTED") {
        return res.status(409).json({ error: err.code, message: err.message })
      }
      console.error("[crm] sync start:", err?.message || err)
      return res.status(500).json({ error: "SYNC_FAILED", message: "Falha ao iniciar a sincronização." })
    }
  })

  router.get("/sync/status", async (req, res) => {
    const job = await getCrmSyncStatus(prisma, req.user.sub)
    return res.json({ job })
  })

  router.post("/sync/cancel", async (req, res) => {
    try {
      const result = await cancelCrmSync(syncDeps, req.user.sub)
      if (!result.cancelled) {
        return res.json({
          ok: true,
          cancelled: false,
          alreadyIdle: true,
          job: result.job,
          message: "Nenhuma sincronização em andamento.",
        })
      }
      return res.json({
        ok: true,
        cancelled: true,
        job: result.job,
        message: "Sincronização cancelada.",
      })
    } catch (err) {
      console.error("[crm] sync cancel:", err?.message || err)
      return res.status(500).json({ error: "SYNC_CANCEL_FAILED", message: "Falha ao cancelar a sincronização." })
    }
  })

  router.post("/avatars/enqueue", async (req, res) => {
    try {
      const userId = req.user.sub
      const conn = await ensureWhatsAppConnected(prisma, userId)
      if (!conn) {
        return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
      }

      const schema = z.object({
        contactIds: z.array(z.string().min(1).max(64)).optional(),
        limit: z.number().int().min(1).max(30).optional(),
      })
      const parsed = schema.safeParse(req.body || {})
      if (!parsed.success) {
        return res.status(400).json({ error: "VALIDATION_ERROR", message: "Payload inválido." })
      }

      const result = await enqueueAvatarFetches(syncDeps, {
        userId,
        instanceName: conn.instanceName,
        contactIds: parsed.data.contactIds,
        limit: parsed.data.limit,
      })

      return res.json({ ok: true, ...result })
    } catch (err) {
      console.error("[crm] avatars/enqueue:", err?.message || err)
      return res.status(500).json({ error: "ENQUEUE_FAILED", message: "Falha ao enfileirar fotos de perfil." })
    }
  })

  router.post("/profiles/refresh", async (req, res) => {
    const userId = req.user.sub
    const conn = await ensureWhatsAppConnected(prisma, userId)
    if (!conn) {
      return res.status(409).json({ error: "WHATSAPP_DISCONNECTED", message: "WhatsApp não está conectado." })
    }

    const result = await syncContactProfiles(syncDeps, { userId, instanceName: conn.instanceName })
    const total = (result.queued || 0) + (result.avatarQueued || 0)
    return res.json({
      ok: true,
      enriched: result.enriched,
      queued: result.queued,
      avatarQueued: result.avatarQueued,
      lidPhonesResolved: result.lidPhonesResolved,
      phonesBackfilled: result.phonesBackfilled,
      directorySize: result.directorySize,
      message:
        result.enriched || total || result.namesFromMessages || result.phonesBackfilled || result.lidPhonesResolved
          ? `Perfis atualizados: ${result.lidPhonesResolved || 0} telefone(s) de conversas @lid, ${result.phonesBackfilled || 0} do JID, ${result.namesFromMessages || 0} das mensagens, ${result.enriched} imediato(s), ${total} na fila.`
          : "Nenhum perfil novo encontrado. Alguns contatos podem não expor foto no WhatsApp.",
    })
  })

  // ------------------------- Importação de lista -------------------------

  router.post("/contacts/import/preview", async (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : []
    const result = await previewContactImport(req.user.sub, rows, {
      maxRows: MAX_ROWS_UI,
      tagLote: req.body?.tagLote || null,
      etapaPadrao: req.body?.etapaPadrao || null,
    })
    if (result.erro) return res.status(400).json({ error: "VALIDATION_ERROR", message: result.erro })
    const { _classified, ...publicPreview } = result
    return res.json(publicPreview)
  })

  router.post("/contacts/import/confirm", async (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : []
    const result = await commitContactImport(req.user.sub, rows, {
      maxRows: MAX_ROWS_UI,
      tagLote: req.body?.tagLote || null,
      etapaPadrao: req.body?.etapaPadrao || null,
      fileName: req.body?.fileName || null,
      createdBy: "ui",
    })
    if (result.erro) return res.status(400).json({ error: "VALIDATION_ERROR", message: result.erro })
    return res.json(result)
  })

  router.get("/contacts/import/batches", async (req, res) => {
    const data = await listImportBatches(req.user.sub, { limit: req.query.limit })
    return res.json(data)
  })

  router.get("/contacts/import/batches/:id/report", async (req, res) => {
    const batch = await prisma.importBatch.findFirst({
      where: { id: String(req.params.id), userId: req.user.sub },
    })
    if (!batch) return res.status(404).json({ error: "NOT_FOUND", message: "Importação não encontrada." })
    const csv = reportToCsv(Array.isArray(batch.reportJson) ? batch.reportJson : [])
    res.setHeader("Content-Type", "text/csv; charset=utf-8")
    res.setHeader("Content-Disposition", `attachment; filename="import-${batch.id}.csv"`)
    return res.send(csv)
  })

  router.post("/contacts/import/batches/:id/undo", async (req, res) => {
    const result = await undoImportBatch(req.user.sub, req.params.id)
    if (result.erro) return res.status(404).json({ error: "NOT_FOUND", message: result.erro })
    return res.json(result)
  })

  // ------------------------- Agendados pelo Claude (MCP) -------------------------

  router.get("/scheduled-messages", async (req, res) => {
    const uf = readUserFilter(req.dataScope)
    const where = { ...uf }
    if (req.query.status) where.status = String(req.query.status)
    if (req.query.batchId) where.batchId = String(req.query.batchId)
    const take = Math.min(200, Math.max(1, Number(req.query.limit) || 100))

    const rows = await prisma.scheduledMessage.findMany({
      where,
      orderBy: [{ status: "asc" }, { sendAt: "asc" }, { createdAt: "desc" }],
      take,
    })

    const convoIds = [...new Set(rows.map((r) => r.conversationId))]
    const convos = convoIds.length
      ? await prisma.crmConversation.findMany({
          where: { id: { in: convoIds }, ...uf },
          include: { contact: true },
        })
      : []
    const byId = new Map(convos.map((c) => [c.id, c]))

    return res.json({
      items: rows.map((r) => {
        const c = byId.get(r.conversationId)
        const contact = c ? formatContactRow(c.contact) : null
        return {
          id: r.id,
          batchId: r.batchId,
          conversationId: r.conversationId,
          body: r.body,
          sendAt: r.sendAt,
          status: r.status,
          error: r.error,
          sentAt: r.sentAt,
          createdAt: r.createdAt,
          createdBy: r.createdBy,
          contactName: contact?.name || contact?.phone || null,
          contactPhone: contact?.phone || null,
        }
      }),
    })
  })

  router.post("/scheduled-messages/:id/cancel", async (req, res) => {
    const uf = readUserFilter(req.dataScope)
    const row = await prisma.scheduledMessage.findFirst({
      where: { id: String(req.params.id), ...uf, status: "pending" },
    })
    if (!row) return res.status(404).json({ error: "NOT_FOUND", message: "Agendamento não encontrado." })
    const updated = await prisma.scheduledMessage.update({
      where: { id: row.id },
      data: { status: "canceled", error: "Cancelado no CRM." },
    })
    return res.json({ item: updated })
  })

  router.post("/scheduled-messages/batch/:batchId/cancel", async (req, res) => {
    const uf = readUserFilter(req.dataScope)
    const result = await prisma.scheduledMessage.updateMany({
      where: { batchId: String(req.params.batchId), ...uf, status: "pending" },
      data: { status: "canceled", error: "Cancelado no CRM (lote)." },
    })
    return res.json({ cancelados: result.count })
  })

  // ------------------------- Visão geral (contadores) -------------------------

  registerCrmAnalysisRoutes(router)

  router.get("/overview", async (req, res) => {
    const uf = readUserFilter(req.dataScope)
    const active = { ...uf, contact: { archived: false } }
    const [open, pending, resolved, unread, contacts] = await prisma.$transaction([
      prisma.crmConversation.count({ where: { ...active, status: "open" } }),
      prisma.crmConversation.count({ where: { ...active, status: "pending" } }),
      prisma.crmConversation.count({ where: { ...active, status: "resolved" } }),
      prisma.crmConversation.count({ where: { ...active, unreadCount: { gt: 0 } } }),
      prisma.crmContact.count({ where: { ...uf, archived: false } }),
    ])
    const aiRow = req.dataScope?.orgId
      ? await prisma.organizationAiConfig.findUnique({ where: { organizationId: req.dataScope.orgId } })
      : null
    const ai = publicAiStatus(aiRow)
    return res.json({ open, pending, resolved, unread, contacts, aiConfigured: Boolean(ai.configured) })
  })

  return router
}

module.exports = { createCrmRouter }

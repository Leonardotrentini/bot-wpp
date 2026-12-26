/**
 * Núcleo do CRM — contatos, conversas e mensagens 1:1.
 *
 * Mensagens em tempo real chegam pelo webhook (MESSAGES_UPSERT) e são roteadas
 * para cá quando o remoteJid NÃO é grupo (@s.whatsapp.net / @lid).
 * Histórico antigo entra pelo crmSync.js (importação paginada).
 */

const { mapEvolutionMessage } = require("./evolutionMessages")
const { prisma } = require("./prisma")
const {
  displayNameFromParticipant,
  formatPhoneBr,
  looksLikeInternalIdName,
  phoneDigitsFromJid,
  phoneDigitsFromValue,
  phoneLookupVariants,
  isLikelyPhoneDigits,
  canonicalBrazilMobileDigits,
  preferCanonicalPhone,
} = require("./participantIdentity")

const INDIVIDUAL_JID_RE = /@(s\.whatsapp\.net|lid)$/i

function isIndividualJid(jid) {
  return INDIVIDUAL_JID_RE.test(String(jid || "").trim())
}

function isLidJid(jid) {
  return /@lid$/i.test(String(jid || "").trim())
}

const CRM_FLOW_DISPATCH_RECENT_MS = Number(process.env.CRM_FLOW_DISPATCH_RECENT_MS || 15 * 60 * 1000)

/** Pure helper — decide se webhook/sync deve disparar fluxos/IA nesta inbound. */
function computeShouldDispatchFlows({
  source,
  fromMe,
  wasNewInbound,
  isNewConversation,
  upgradedFromImport,
  allowFlowDispatch = true,
  messageTimestamp,
  now = Date.now(),
}) {
  if (fromMe) return false
  if (source !== "webhook" && source !== "import") return false

  const isRecentInbound =
    messageTimestamp instanceof Date &&
    !Number.isNaN(messageTimestamp.getTime()) &&
    now - messageTimestamp.getTime() < CRM_FLOW_DISPATCH_RECENT_MS

  // Sync/import paginado: NUNCA dispara fluxos (histórico em massa / backfill).
  if (source === "import") {
    return false
  }

  // MESSAGES_SET (reconexão Evolution): histórico em massa — nunca dispara.
  if (allowFlowDispatch === false) {
    return false
  }

  return Boolean(wasNewInbound || isNewConversation)
}

/** Destino para a Evolution: telefone E.164 quando existir; senão JID @lid completo (nunca tratar LID como telefone). */
function resolveEvolutionRecipient(conversation) {
  const jid = String(conversation?.remoteJid || "").trim()
  const contact = conversation?.contact
  const phone = resolvePhoneDigits(contact) || phoneDigitsFromValue(contact?.phone)
  const phoneDigits = phone ? String(phone).replace(/\D/g, "") : ""
  if (phoneDigits.length >= 8 && phoneDigits.length <= 15) {
    return phoneDigits
  }
  const lid = contact?.lidJid && isLidJid(contact.lidJid) ? String(contact.lidJid).trim() : null
  if (isLidJid(jid)) return jid
  if (lid) return lid
  return jid
}

function phoneFromJid(jid) {
  // Alinhado a isLikelyPhoneDigits — NÃO aceitar 8 dígitos (LID truncado virava “telefone”).
  if (isLidJid(jid)) return null
  return phoneDigitsFromJid(jid)
}

function previewFromBody(body, type) {
  const text = String(body || "").trim()
  if (text) return text.slice(0, 160)
  const t = String(type || "").toLowerCase()
  if (t.includes("image")) return "📷 Imagem"
  if (t.includes("video")) return "🎬 Vídeo"
  if (t.includes("audio") || t.includes("ptt")) return "🎤 Áudio"
  if (t.includes("document")) return "📄 Documento"
  if (t.includes("sticker")) return "💟 Figurinha"
  if (t.includes("contact")) return "👤 Contato"
  if (t.includes("location")) return "📍 Localização"
  return "Mensagem"
}

function isGenericSavedName(name) {
  const n = String(name || "").trim()
  return !n || n.toLowerCase() === "contato" || n.startsWith("Contato #")
}

function resolvePhoneDigits(contact) {
  if (!contact) return null
  return contact.phone || phoneDigitsFromJid(contact.remoteJid) || null
}

function lidFallbackLabel(_remoteJid) {
  return null
}

/** Telefone a partir de um item de chat/contato da Evolution (remoteJidAlt, senderPn, etc.). */
function phoneFromChatItem(chat) {
  if (!chat || typeof chat !== "object") return null
  const altJid =
    chat.remoteJidAlt ||
    chat.jidAlt ||
    chat.alternateJid ||
    chat.key?.remoteJidAlt ||
    chat.key?.participantAlt
  const candidates = [
    altJid,
    chat.senderPn,
    chat.phoneNumber,
    chat.phone,
    chat.pn,
    chat.remoteJid,
    chat.id,
    chat.jid,
    chat.key?.remoteJid,
  ]
  for (const c of candidates) {
    const phone = phoneFromJid(c) || phoneDigitsFromValue(c)
    if (phone) return phone
  }
  return null
}

function isSelfOrGenericPushName(name) {
  const n = String(name || "").trim().toLowerCase()
  if (!n) return true
  if (n === "você" || n === "voce" || n === "you" || n === "me") return true
  if (n === "contato") return true
  return false
}

function sanitizePushName(value, phoneDigits) {
  const raw = String(value || "").trim()
  if (!raw || isSelfOrGenericPushName(raw)) return null
  if (looksLikeInternalIdName(raw, phoneDigits)) return null
  return displayNameFromParticipant({ pushName: raw, name: raw }, phoneDigits) || raw
}

/** true quando não há nome salvo, pushName nem telefone utilizável. */
function contactNeedsIdentification(contact) {
  if (!contact) return false
  if (!isGenericSavedName(contact.name)) return false
  const phoneDigits = resolvePhoneDigits(contact)
  if (phoneDigits) return false
  const push = sanitizePushName(contact.pushName, phoneDigits)
  if (push) return false
  return true
}

function resolveContactDisplayName(contact) {
  if (!contact) return "Contato"
  const manual = String(contact.name || "").trim()
  if (!isGenericSavedName(manual)) return manual

  const phoneDigits = resolvePhoneDigits(contact)
  const fromWa = sanitizePushName(contact.pushName, phoneDigits)
  if (fromWa) return fromWa

  if (phoneDigits) return formatPhoneBr(phoneDigits)

  return "Contato"
}

function siblingPhoneWhere(userId, contactId, phone) {
  const variants = phoneLookupVariants(phone)
  if (!variants.length) return null
  return {
    userId,
    id: { not: contactId },
    OR: [
      { phone: { in: variants } },
      { remoteJid: { in: variants.map((v) => `${v}@s.whatsapp.net`) } },
    ],
  }
}

/** Copia o nome CRM para outros JIDs do mesmo telefone (@lid e @s.whatsapp.net). */
async function propagateSavedNameToPhoneSiblings(prisma, { userId, contactId, phone, savedName }) {
  const where = siblingPhoneWhere(userId, contactId, phone)
  if (!where || isGenericSavedName(savedName)) return 0
  const siblings = await prisma.crmContact.findMany({
    where,
    select: { id: true, name: true },
  })
  const ids = siblings.filter((row) => isGenericSavedName(row.name)).map((row) => row.id)
  if (!ids.length) return 0
  const result = await prisma.crmContact.updateMany({
    where: { id: { in: ids } },
    data: { name: savedName },
  })
  return result.count
}

/** Se este JID ainda não tem nome salvo, herda de outro contato do mesmo telefone. */
async function inheritSavedNameFromPhoneSiblings(prisma, { userId, contact }) {
  if (!contact?.id || !isGenericSavedName(contact.name)) return contact
  const phone = resolvePhoneDigits(contact)
  const where = siblingPhoneWhere(userId, contact.id, phone)
  if (!where) return contact
  const siblings = await prisma.crmContact.findMany({
    where,
    select: { name: true },
    take: 8,
  })
  const inherited = siblings.find((row) => !isGenericSavedName(row.name))?.name
  if (!inherited) return contact
  return prisma.crmContact.update({
    where: { id: contact.id },
    data: { name: inherited },
  })
}

function extractAltPhoneFromRecord(record, remoteJid) {
  const key = record?.key || {}
  const candidates = [
    key.remoteJidAlt,
    key.participantAlt,
    record?.remoteJidAlt,
    key.senderPn,
    key.participant,
    record?.senderPn,
    record?.participant,
    record?.participantAlt,
  ]
  for (const alt of candidates) {
    // Nunca tratar @lid como telefone.
    if (isLidJid(alt)) continue
    const phone = phoneFromJid(alt) || phoneDigitsFromValue(alt)
    if (phone) return phone
  }
  return phoneFromJid(remoteJid) || phoneDigitsFromJid(remoteJid)
}

/** LID associado ao registro (quando o remoteJid é telefone ou o alt é LID). */
function extractLidJidFromRecord(record, remoteJid) {
  if (isLidJid(remoteJid)) return String(remoteJid).trim()
  const key = record?.key || {}
  const candidates = [
    key.senderLid,
    key.remoteJidAlt,
    record?.senderLid,
    record?.remoteJidAlt,
    key.participant,
  ]
  for (const alt of candidates) {
    if (isLidJid(alt)) return String(alt).trim()
  }
  return null
}

function extractIdentityHintsFromRecord(record, remoteJid) {
  const phoneDigits = phoneFromJid(remoteJid) || phoneDigitsFromJid(remoteJid)
  const pushName = sanitizePushName(record?.pushName, phoneDigits)
  const phone = extractAltPhoneFromRecord(record, remoteJid)
  const lidJid = extractLidJidFromRecord(record, remoteJid)
  return { pushName, phone, lidJid }
}

function parseContactCommerceField(customFields, key) {
  if (!customFields || typeof customFields !== "object" || Array.isArray(customFields)) return null
  const row = customFields[key]
  if (!row || typeof row !== "object" || Array.isArray(row)) return null
  return row
}

const { contactHasLpAttribution } = require("./metaAttributionLead")

function formatContactMetaFunnel(contact) {
  if (!contact) return null
  return {
    conversationStarted: Boolean(contact.conversationStartedEventSentAt),
    leadQualified: Boolean(contact.qualifiedEventSentAt),
    quote: Boolean(contact.quoteEventSentAt),
    contact: Boolean(contact.contactEventSentAt),
    purchase: Boolean(contact.purchaseEventSentAt),
    hasAttribution: contactHasLpAttribution(contact),
  }
}

function readContactInstagram(customFields) {
  if (!customFields || typeof customFields !== "object" || Array.isArray(customFields)) return null
  const raw = customFields.instagram ?? customFields.ig ?? customFields.instagramUsername
  if (raw == null) return null
  const s = String(raw).trim().replace(/^@+/, "")
  return s || null
}

function formatContactRow(contact, { tags } = {}) {
  if (!contact) return null
  const phoneDigits = contact.phone || phoneDigitsFromJid(contact.remoteJid)
  const pushName = sanitizePushName(contact.pushName, phoneDigits)
  return {
    id: contact.id,
    remoteJid: contact.remoteJid,
    name: resolveContactDisplayName(contact),
    savedName: !isGenericSavedName(contact.name) ? contact.name : null,
    pushName,
    phone: phoneDigits || null,
    avatarUrl: contact.avatarUrl || null,
    isLid: Boolean(contact.isLid),
    needsIdentification: contactNeedsIdentification({ ...contact, phone: phoneDigits }),
    notes: contact.notes || "",
    instagram: readContactInstagram(contact.customFields),
    archived: Boolean(contact.archived),
    archivedAt: contact.archivedAt ? contact.archivedAt.toISOString() : null,
    createdAt: contact.createdAt ? contact.createdAt.toISOString() : null,
    quote: parseContactCommerceField(contact.customFields, "quote"),
    purchase: parseContactCommerceField(contact.customFields, "purchase"),
    reminders: (contact.reminders || [])
      .filter((r) => r.status === "pending")
      .map((r) => ({
        id: r.id,
        note: r.note || "",
        scheduledAt: r.scheduledAt ? r.scheduledAt.toISOString() : null,
        status: r.status,
      })),
    nextReminder: (() => {
      const pending = (contact.reminders || []).filter((r) => r.status === "pending")
      if (!pending.length) return null
      const next = pending.sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt))[0]
      return {
        id: next.id,
        note: next.note || "",
        scheduledAt: next.scheduledAt.toISOString(),
      }
    })(),
    lastSeenAt: contact.lastSeenAt ? contact.lastSeenAt.toISOString() : null,
    tags: (tags || contact.tags || []).map((ct) => ({
      id: ct.tag?.id ?? ct.id,
      name: ct.tag?.name ?? ct.name,
      color: ct.tag?.color ?? ct.color,
    })),
    metaFunnel: formatContactMetaFunnel(contact),
  }
}

function formatConversationRow(convo) {
  if (!convo) return null
  return {
    id: convo.id,
    userId: convo.userId || null,
    remoteJid: convo.remoteJid,
    status: convo.status,
    unreadCount: convo.unreadCount,
    lastMessageAt: convo.lastMessageAt ? convo.lastMessageAt.toISOString() : null,
    lastMessagePreview: convo.lastMessagePreview || "",
    lastMessageFromMe: Boolean(convo.lastMessageFromMe),
    ...(convo.lastMessageId ? { lastMessageId: convo.lastMessageId, lastMessageStatus: convo.lastMessageStatus } : {}),
    assignedTo: convo.assignedTo,
    aiEnabled: Boolean(convo.aiEnabled),
    aiAgentId: convo.aiAgentId || null,
    kanbanStageId: convo.kanbanStageId || null,
    kanbanOrder: convo.kanbanOrder,
    syncStatus: convo.syncStatus,
    syncedCount: convo.syncedCount,
    oldestSyncedAt: convo.oldestSyncedAt ? convo.oldestSyncedAt.toISOString() : null,
    createdAt: convo.createdAt ? convo.createdAt.toISOString() : null,
    contact: formatContactRow(convo.contact),
  }
}

/** Junta às conversas o status (enviada, entregue, lida) da última mensagem que saiu daqui, mesmo que o cliente já tenha respondido. */
async function withLastMessageStatus(prisma, rows) {
  const ids = rows.filter(Boolean).map((r) => r.id)
  if (!ids.length) return rows
  try {
    const last = await prisma.$queryRaw`
      SELECT c.id, m."messageId", m.status
      FROM unnest(${ids}::text[]) AS c(id)
      JOIN LATERAL (
        SELECT "messageId", status FROM "CrmMessage"
        WHERE "conversationId" = c.id AND "fromMe" = true
        ORDER BY timestamp DESC LIMIT 1
      ) m ON true`
    const byId = new Map(last.map((m) => [m.id, m]))
    return rows.map((r) => {
      const m = byId.get(r?.id)
      return m ? { ...r, lastMessageId: m.messageId, lastMessageStatus: m.status } : r
    })
  } catch (err) {
    // Sem o status a lista continua abrindo; o sinal aparece como "Enviada".
    console.warn("[crm] status da última mensagem:", err?.message || err)
    return rows
  }
}

function normalizeMessageMediaKind(type) {
  const t = String(type || "").toLowerCase()
  if (t.includes("image") || t.includes("sticker")) return "image"
  if (t.includes("video")) return "video"
  if (t.includes("audio") || t.includes("ptt")) return "audio"
  if (t.includes("document")) return "document"
  return null
}

function formatMessageRow(msg) {
  if (!msg) return null
  const mediaKind = normalizeMessageMediaKind(msg.type)
  const { extractQuoteMeta } = require("./crmMessageActions")
  const meta = extractQuoteMeta(msg)
  const deleted = Boolean(meta.deleted)
  return {
    id: msg.id,
    conversationId: msg.conversationId,
    messageId: msg.messageId,
    fromMe: Boolean(msg.fromMe),
    senderJid: msg.senderJid || null,
    type: deleted ? "deleted" : msg.type || "text",
    mediaKind: deleted ? null : mediaKind,
    hasMedia: deleted ? false : Boolean(mediaKind),
    body: deleted ? "" : msg.body || "",
    mediaMime: deleted ? null : msg.mediaMime || null,
    mediaName: deleted ? null : extractMediaFileName(msg),
    status: msg.status,
    source: msg.source,
    timestamp: msg.timestamp ? msg.timestamp.toISOString() : null,
    deleted,
    edited: Boolean(meta.edited),
    quoted: meta.quoted || null,
  }
}

const CONVERSATION_INCLUDE = {
  contact: {
    include: {
      tags: { include: { tag: true } },
      reminders: {
        where: { status: "pending" },
        orderBy: { scheduledAt: "asc" },
        take: 20,
      },
    },
  },
}

function cleanIncomingPushName(value, remoteJid) {
  const phoneDigits = phoneFromJid(remoteJid) || phoneDigitsFromJid(remoteJid)
  return sanitizePushName(value, phoneDigits)
}

async function lookupExistingContact(prisma, { userId, jid, phone }) {
  let contact = await prisma.crmContact.findUnique({
    where: { userId_remoteJid: { userId, remoteJid: jid } },
  })
  if (contact) return contact

  const { findContactByLidJid, findContactByPhone } = require("./crmContactMerge")

  if (isLidJid(jid)) {
    contact = await findContactByLidJid(prisma, { userId, lidJid: jid })
    if (contact) return contact
  }

  if (phone) {
    contact = await findContactByPhone(prisma, { userId, phone })
    if (contact) return contact
  }
  return null
}

async function promoteLidContactToPhoneJid(prisma, contact, { phoneJid, phone }) {
  if (!contact || !phoneJid || !isLidJid(contact.remoteJid)) return contact
  if (contact.remoteJid === phoneJid) return contact
  const taken = await prisma.crmContact.findUnique({
    where: { userId_remoteJid: { userId: contact.userId, remoteJid: phoneJid } },
    select: { id: true },
  })
  // Telefone canônico já existe → mescla o @lid nele (antes abortava e deixava duplicata).
  if (taken && taken.id !== contact.id) {
    try {
      const { mergeCrmContacts, MERGE_INCLUDE } = require("./crmContactMerge")
      const [source, target] = await Promise.all([
        prisma.crmContact.findUnique({ where: { id: contact.id }, include: MERGE_INCLUDE }),
        prisma.crmContact.findUnique({ where: { id: taken.id }, include: MERGE_INCLUDE }),
      ])
      if (source && target) {
        const result = await prisma.$transaction(
          async (tx) =>
            mergeCrmContacts(tx, {
              source,
              target,
              toUserId: contact.userId,
            }),
          { timeout: 60000, maxWait: 15000 },
        )
        await require("./humanPending").moveConversation(prisma, result.removedConversationId, result.conversationId)
        const kept = await prisma.crmContact.findUnique({ where: { id: result.contactId } })
        if (kept) return kept
      }
    } catch (err) {
      console.warn("[crm] promoteLid merge into phone:", err?.message || err)
      return contact
    }
  }

  try {
    const previousLid = contact.lidJid || contact.remoteJid
    contact = await prisma.crmContact.update({
      where: { id: contact.id },
      data: {
        remoteJid: phoneJid,
        phone: phone || contact.phone,
        isLid: false,
        lidJid: previousLid,
      },
    })
    await prisma.crmConversation.updateMany({
      where: { contactId: contact.id },
      data: { remoteJid: phoneJid },
    })
  } catch (err) {
    if (err?.code !== "P2002") throw err
  }
  return contact
}

/** Garante contato + conversa para um JID individual (reusa LID↔telefone da mesma inbox). */
async function ensureContactAndConversation(prisma, userId, remoteJid, { pushName, avatarUrl, phone: phoneHint, lidJid: lidHint } = {}) {
  const jid = String(remoteJid).trim()
  const rawPhone = phoneHint || phoneFromJid(jid) || phoneDigitsFromJid(jid)
  const phoneDigits = String(rawPhone || "").replace(/\D/g, "")
  // JID/envio: dígitos como a Evolution/WhatsApp entregou (pode omitir o 9).
  const phoneForJid = isLikelyPhoneDigits(phoneDigits) ? phoneDigits : null
  // Campo phone (busca/UI): canônico BR com 9º dígito quando for celular.
  const phone = phoneForJid ? canonicalBrazilMobileDigits(phoneForJid) || phoneForJid : null
  const incomingIsLid = isLidJid(jid)
  const lidJid = incomingIsLid ? jid : lidHint && isLidJid(lidHint) ? String(lidHint).trim() : null
  const { unifyContactSiblings } = require("./crmContactMerge")

  let contact = await lookupExistingContact(prisma, { userId, jid, phone: phoneForJid || phone })
  // Inbound @lid sem phone hint: ainda tenta achar pelo lidJid antes de criar órfão.
  if (!contact && incomingIsLid) {
    const { findContactByLidJid } = require("./crmContactMerge")
    contact = await findContactByLidJid(prisma, { userId, lidJid: jid })
  }
  // Outbound/webhook telefone com lidHint: amarra ao contato phone existente.
  if (!contact && !incomingIsLid && lidJid) {
    const { findContactByLidJid } = require("./crmContactMerge")
    contact = await findContactByLidJid(prisma, { userId, lidJid })
  }
  let shouldInheritName = false

  if (!contact) {
    // Inbound @lid com telefone no payload: cria já no JID da Evolution (evita órfão).
    const createAsPhone = Boolean(phoneForJid && incomingIsLid)
    const createJid = createAsPhone ? `${phoneForJid}@s.whatsapp.net` : jid
    try {
      contact = await prisma.crmContact.create({
        data: {
          userId,
          remoteJid: createJid,
          lidJid: incomingIsLid ? jid : lidJid || null,
          pushName: pushName || null,
          avatarUrl: avatarUrl || null,
          phone,
          isLid: createAsPhone ? false : incomingIsLid,
        },
      })
      shouldInheritName = true
    } catch (err) {
      if (err?.code !== "P2002") throw err
      contact = await prisma.crmContact.findUnique({
        where: { userId_remoteJid: { userId, remoteJid: createJid } },
      })
      if (!contact && createJid !== jid) {
        contact = await prisma.crmContact.findUnique({
          where: { userId_remoteJid: { userId, remoteJid: jid } },
        })
      }
      if (!contact) throw err
    }
  } else {
    const data = {}
    // Nunca sobrescrever um pushName bom com outro (ex.: sync gravando nome do dono da sessão).
    const incomingPush = sanitizePushName(pushName, phone)
    const existingPush = sanitizePushName(contact.pushName, phone || contact.phone)
    if (incomingPush && !existingPush) data.pushName = incomingPush
    if (avatarUrl && contact.avatarUrl !== avatarUrl) data.avatarUrl = avatarUrl
    const nextPhone = preferCanonicalPhone(contact.phone, phone, phoneForJid)
    if (nextPhone && nextPhone !== contact.phone) {
      data.phone = nextPhone
      if (!contact.phone) shouldInheritName = isGenericSavedName(contact.name)
    }
    if (lidJid && !contact.lidJid && !isLidJid(contact.remoteJid)) {
      data.lidJid = lidJid
    }
    if (incomingIsLid && !contact.lidJid && !isLidJid(contact.remoteJid)) {
      data.lidJid = jid
    }
    if (Object.keys(data).length) {
      contact = await prisma.crmContact.update({
        where: { id: contact.id },
        data,
      })
    }
  }

  // Qualquer phone conhecido em contato ainda @lid → promove na hora (webhook/sync).
  if (phoneForJid && isLidJid(contact.remoteJid)) {
    contact = await promoteLidContactToPhoneJid(prisma, contact, {
      phoneJid: `${phoneForJid}@s.whatsapp.net`,
      phone: phone || phoneForJid,
    })
  }

  if (shouldInheritName) {
    contact = await inheritSavedNameFromPhoneSiblings(prisma, { userId, contact })
  }

  const unification = await unifyContactSiblings(prisma, { userId, contactId: contact.id }).catch((err) => {
    console.warn("[crm] unifyContactSiblings:", err?.message || err)
    return null
  })
  if (unification?.contact) contact = unification.contact

  let conversation = await prisma.crmConversation.findUnique({
    where: { contactId: contact.id },
    include: CONVERSATION_INCLUDE,
  })
  if (!conversation) {
    conversation = await prisma.crmConversation.findUnique({
      where: { userId_remoteJid: { userId, remoteJid: contact.remoteJid } },
      include: CONVERSATION_INCLUDE,
    })
  }
  if (!conversation) {
    // Lead novo entra no quadro de entrada (etapa isDefault dele). Conta com um quadro só = regra de antes.
    const defaultStage = await require("./crmQuadros").resolveEntryStage(prisma, userId)
    try {
      conversation = await prisma.crmConversation.create({
        data: {
          userId,
          contactId: contact.id,
          remoteJid: contact.remoteJid,
          kanbanStageId: defaultStage?.id || null,
        },
        include: CONVERSATION_INCLUDE,
      })
      conversation.__isNew = true
    } catch (err) {
      if (err?.code !== "P2002") throw err
      conversation = await prisma.crmConversation.findUnique({
        where: { userId_remoteJid: { userId, remoteJid: contact.remoteJid } },
        include: CONVERSATION_INCLUDE,
      })
      if (!conversation) {
        conversation = await prisma.crmConversation.findUnique({
          where: { contactId: contact.id },
          include: CONVERSATION_INCLUDE,
        })
      }
      if (!conversation) throw err
    }
  }

  return { contact, conversation, unification }
}

const { unwrapBaileysMessage, mergeInboundMessageRaw } = require("./crmMedia")
const { extractCtwaReferralFromRecord, storeContactCtwaClid } = require("./metaMessaging")
const {
  resolveAndApplyAttributionFromMessage,
  resolveAndApplyAttributionFromPendingLead,
  extractVstRefFromText,
} = require("./metaAttributionLead")

function maybeTrackContactAfterAttribution(prisma, userId, contactBefore, contactAfter) {
  if (!contactAfter?.id) return
  if (!contactHasLpAttribution(contactAfter) || contactAfter.contactEventSentAt) return
  // Lazy require evita ciclo crmCore ↔ metaConversions
  const { trackContactEvent } = require("./metaConversions")
  trackContactEvent(prisma, { userId, contact: contactAfter }).catch((err) => {
    console.error("[trackContactEvent]", err?.message || err)
  })
}

function extractMediaMime(record) {
  const m = unwrapBaileysMessage(record?.message) || record?.message || {}
  return (
    m.imageMessage?.mimetype ||
    m.videoMessage?.mimetype ||
    m.audioMessage?.mimetype ||
    m.pttMessage?.mimetype ||
    m.documentMessage?.mimetype ||
    m.stickerMessage?.mimetype ||
    null
  )
}

function extractMediaFileName(msg) {
  const local = msg?.raw?._localMedia
  if (local?.fileName) return String(local.fileName)
  const m = unwrapBaileysMessage(msg?.raw?.message) || msg?.raw?.message || {}
  const name = m.documentMessage?.fileName || m.documentMessage?.title || null
  return name ? String(name) : null
}

/**
 * Grava uma mensagem 1:1 (webhook ou import) de forma idempotente.
 * Retorna { message, conversation, created, isNewConversation, shouldDispatchFlows, dispatchNewConversation }.
 */
async function ingestCrmMessage(deps, { userId, record, source = "webhook", updateUnread = true, allowFlowDispatch = true }) {
  const { prisma } = deps
  const remoteJid = record?.key?.remoteJid || record?.remoteJid
  if (!remoteJid || !isIndividualJid(remoteJid)) return null

  const mapped = mapEvolutionMessage(record)
  if (!mapped.messageId || !mapped.timestamp || Number.isNaN(mapped.timestamp.getTime())) return null

  // Eco de disparo em massa que chegou antes da gravação: é automático, não uma pessoa digitando.
  const ecoDeDisparo =
    mapped.fromMe && source === "webhook" && require("./disparoEco").ehEcoDeDisparo(userId, mapped.body)
  if (ecoDeDisparo) source = "flow"
  // Eco do vídeo de campanha do SDR que chegou antes da gravação: idem (senão viraria "atendimento humano").
  const ecoDoSdr = mapped.fromMe && source === "webhook" && mapped.type === "video" && require("./crmAiSdrCampanhas").videoSaindo(userId)
  if (ecoDoSdr) source = "agent_media"

  const pushName = !mapped.fromMe
    ? cleanIncomingPushName(record?.pushName, remoteJid)
    : source === "import"
      ? cleanIncomingPushName(record?.pushName, remoteJid)
      : null

  const hints = extractIdentityHintsFromRecord(record, remoteJid)

  // MESSAGES_SET (reconexão): não cria órfão @lid só com outbound/template —
  // era a onda de "Contato / Buscando número…" no Baseset toda manhã.
  if (
    allowFlowDispatch === false &&
    isLidJid(remoteJid) &&
    !hints.phone &&
    mapped.fromMe
  ) {
    const existingLid = await lookupExistingContact(prisma, {
      userId,
      jid: String(remoteJid).trim(),
      phone: null,
    })
    if (!existingLid) return null
  }

  const { conversation, unification } = await ensureContactAndConversation(prisma, userId, remoteJid, {
    pushName: pushName || (!mapped.fromMe ? hints.pushName : null),
    phone: hints.phone,
    lidJid: hints.lidJid,
  })
  const { emitUnificationEvents, unifyContactSiblings } = require("./crmContactMerge")
  emitUnificationEvents(emitCrmEvent, deps.io, userId, unification)
  const isNewConversation = Boolean(conversation.__isNew)

  const existing = await prisma.crmMessage.findUnique({
    where: { conversationId_messageId: { conversationId: conversation.id, messageId: mapped.messageId } },
  })

  if (!mapped.fromMe) {
    const ctwaReferral = extractCtwaReferralFromRecord(record)
    if (ctwaReferral?.ctwaClid) {
      const withCtwa = await storeContactCtwaClid(prisma, conversation.contact, ctwaReferral).catch(() => null)
      if (withCtwa) conversation.contact = withCtwa
    }
    if (mapped.body) {
      let contact = conversation.contact
      const contactBefore = contact
      contact =
        (await resolveAndApplyAttributionFromMessage(prisma, {
          userId,
          contact,
          messageBody: mapped.body,
        }).catch(() => contact)) || contact

      const eligibleForPendingLead =
        isNewConversation || !existing || existing?.source === "import"
      if (eligibleForPendingLead && !extractVstRefFromText(mapped.body)) {
        contact =
          (await resolveAndApplyAttributionFromPendingLead(prisma, {
            userId,
            contact,
            eventAt: mapped.timestamp,
          }).catch(() => contact)) || contact
      }

      if (contact?.id) {
        conversation.contact = contact
        maybeTrackContactAfterAttribution(prisma, userId, contactBefore, contact)
      }
    }
  }

  const rawForWrite = existing
    ? mergeInboundMessageRaw(existing.raw, mapped.raw)
    : mapped.raw

  // Autoria: inbound = lead; outbound webhook novo = celular (eco CRM já tem sentBySource).
  const authorshipCreate = !mapped.fromMe
    ? { sentBySource: "lead", sentByUserId: null, flowId: null }
    : ecoDeDisparo
      ? { sentBySource: "campanha", sentByUserId: null, flowId: null }
    : ecoDoSdr
      ? { sentBySource: "agente_ia", sentByUserId: null, flowId: null }
    : existing?.sentBySource
      ? {}
      : source === "webhook" || source === "import"
        ? { sentBySource: "celular", sentByUserId: null, flowId: null }
        : {}

  let message = await prisma.crmMessage.upsert({
    where: { conversationId_messageId: { conversationId: conversation.id, messageId: mapped.messageId } },
    create: {
      userId,
      conversationId: conversation.id,
      messageId: mapped.messageId,
      fromMe: mapped.fromMe,
      senderJid: mapped.senderJid,
      type: mapped.type,
      body: mapped.body,
      mediaMime: extractMediaMime(record),
      status: mapped.fromMe ? "sent" : "received",
      source,
      ...authorshipCreate,
      timestamp: mapped.timestamp,
      raw: mapped.raw,
    },
    update: {
      // Áudio do agente: o corpo é o texto falado, e o eco do WhatsApp chega sem ele.
      body: existing?.source === "agent_media" && existing.body && !mapped.body ? existing.body : mapped.body,
      type: mapped.type,
      raw: rawForWrite,
      mediaMime: extractMediaMime(record) || existing?.mediaMime || null,
      ...(source === "webhook" && existing?.source === "import" ? { source: "webhook" } : {}),
      // Não sobrescreve autoria já gravada por CRM/fluxo/MCP
      ...(!existing?.sentBySource && mapped.fromMe && (source === "webhook" || source === "import")
        ? { sentBySource: "celular" }
        : !existing?.sentBySource && !mapped.fromMe
          ? { sentBySource: "lead" }
          : {}),
    },
  })
  let created = !existing
  const wasNewInbound = created && !mapped.fromMe
  const upgradedFromImport =
    source === "webhook" && !mapped.fromMe && existing?.source === "import"
  let shouldDispatchFlows = computeShouldDispatchFlows({
    source,
    fromMe: mapped.fromMe,
    wasNewInbound,
    isNewConversation,
    upgradedFromImport,
    allowFlowDispatch,
    messageTimestamp: mapped.timestamp,
  })

  const convData = {}
  if (!conversation.lastMessageAt || mapped.timestamp >= conversation.lastMessageAt) {
    convData.lastMessageAt = mapped.timestamp
    convData.lastMessagePreview = previewFromBody(mapped.body, mapped.type)
    convData.lastMessageFromMe = mapped.fromMe
  }
  if (created && source !== "import") {
    if (!mapped.fromMe && updateUnread) convData.unreadCount = { increment: 1 }
    // resposta do contato reabre conversa resolvida ou arquivada
    if (!mapped.fromMe && ["resolved", "archived"].includes(conversation.status)) convData.status = "open"
    // Lead respondeu → zera âncora do no_reply (só volta a contar após envio humano).
    if (!mapped.fromMe) {
      convData.noReplySinceAt = null
      convData.disparoEm = null
    }
    // Outbound humano (WhatsApp/app): reinicia timer. flow/ai/import não passam aqui.
    if (mapped.fromMe && !["flow", "ai"].includes(String(source))) {
      convData.noReplySinceAt = mapped.timestamp
    }
  }
  // Soft-archive do contato: inbound desarquiva conversa + contato.
  if (!mapped.fromMe && conversation.contact?.archived) {
    convData.status = "open"
  }
  if (source === "import") {
    convData.syncedCount = { increment: created ? 1 : 0 }
    if (!conversation.oldestSyncedAt || mapped.timestamp < conversation.oldestSyncedAt) {
      convData.oldestSyncedAt = mapped.timestamp
    }
  }

  let updatedConversation = conversation
  if (Object.keys(convData).length) {
    updatedConversation = await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: convData,
      include: CONVERSATION_INCLUDE,
    })
  }

  if (!mapped.fromMe) {
    const contactPatch = { lastSeenAt: mapped.timestamp }
    if (conversation.contact?.archived) {
      contactPatch.archived = false
      contactPatch.archivedAt = null
    }
    await prisma.crmContact
      .update({ where: { id: conversation.contactId }, data: contactPatch })
      .catch(() => {})
  }

  updatedConversation = await prisma.crmConversation.findUnique({
    where: { id: conversation.id },
    include: CONVERSATION_INCLUDE,
  })

  // ensureContactAndConversation já unificou. Late unify só em corrida residual:
  // ainda @lid + phone hint e a 1ª passada não mergeou — evita 2× transaction 60s no hot path.
  let lateUnify = null
  const stillLid =
    updatedConversation?.contact && isLidJid(updatedConversation.remoteJid || remoteJid)
  if (stillLid && hints.phone && !unification?.merged) {
    lateUnify = await unifyContactSiblings(prisma, {
      userId,
      contactId: updatedConversation.contact.id,
    }).catch(() => null)
    emitUnificationEvents(emitCrmEvent, deps.io, userId, lateUnify)
    if (lateUnify?.merged && lateUnify.conversationId) {
      const kept = await prisma.crmConversation.findUnique({
        where: { id: lateUnify.conversationId },
        include: CONVERSATION_INCLUDE,
      })
      if (kept) updatedConversation = kept
      const keptMsg = await prisma.crmMessage.findUnique({
        where: {
          conversationId_messageId: {
            conversationId: lateUnify.conversationId,
            messageId: mapped.messageId,
          },
        },
      })
      if (keptMsg) {
        if (keptMsg.id !== message.id) {
          created = false
          // Mensagem nova no webhook mas deduplicada pelo merge LID → fluxos ainda devem rodar.
          if (wasNewInbound || isNewConversation) shouldDispatchFlows = true
        }
        message = keptMsg
        if (shouldDispatchFlows && message.source === "import" && source === "webhook") {
          message = await prisma.crmMessage.update({
            where: { id: message.id },
            data: { source: "webhook" },
          })
        }
      }
    }
  }

  if (isNewConversation && !lateUnify?.merged) {
    const { logContactActivity } = require("./crmContactActivity")
    await logContactActivity(prisma, {
      userId,
      contactId: conversation.contactId,
      type: "lead_created",
      at: mapped.timestamp,
    }).catch(() => {})
  }

  let dispatchNewConversation = false
  if (shouldDispatchFlows) {
    // Evita duplicar fluxo quando import/sync recente já disparou e webhook só confirma a mesma msg.
    if (upgradedFromImport) {
      const recentRun = await prisma.crmFlowRun.count({
        where: {
          conversationId: updatedConversation.id,
          status: "ok",
          createdAt: { gte: new Date(Date.now() - 3 * 60 * 1000) },
        },
      })
      if (recentRun > 0) shouldDispatchFlows = false
    }
  }

  if (shouldDispatchFlows) {
    const priorInbound = await prisma.crmMessage.count({
      where: {
        conversationId: updatedConversation.id,
        fromMe: false,
        id: { not: message.id },
        source: { notIn: ["flow", "ai"] },
      },
    })
    dispatchNewConversation = isNewConversation || priorInbound === 0
  }

  // Resposta a disparo em massa (também na sincronização, para não perder um "SAIR" recebido com o CRM fora do ar).
  let saiuDoDisparo = false
  if (wasNewInbound || upgradedFromImport) {
    saiuDoDisparo = await require("./disparos")
      .aoResponderDisparo(prisma, { conversation: updatedConversation, message })
      .catch((err) => {
        console.error("[disparos] resposta:", err?.message || err)
        return false
      })
    if (saiuDoDisparo) shouldDispatchFlows = false
  }

  return {
    message,
    conversation: updatedConversation,
    saiuDoDisparo,
    created,
    isNewConversation,
    shouldDispatchFlows,
    dispatchNewConversation,
  }
}

/**
 * Emite eventos CRM para o dono da inbox (`user:`) e, se houver org,
 * para a sala `org:` (somente OWNER entra nela — vendedores não recebem inbox alheia).
 *
 * IMPORTANTE: OWNER já está em `user:` + `org:`. Se a inbox for do próprio OWNER,
 * reemitir em `org:` duplica o evento no mesmo socket (ex.: toast LeadQualified 2x).
 * `org:` só é necessário quando a inbox é de um SELLER (OWNER acompanha a equipe).
 *
 * Mensagens inbound (webhook) também disparam Web Push (PWA / app fechado).
 */
function emitCrmEvent(io, userId, event, payload) {
  if (!io) return
  io.to(`user:${userId}`).emit(event, payload)
  void prisma.organizationMember
    .findUnique({ where: { userId }, select: { organizationId: true, role: true } })
    .then((member) => {
      if (!member?.organizationId) return
      // Inbox do OWNER: ele já recebeu via user: — org: seria entrega duplicada.
      if (member.role === "OWNER") return
      io.to(`org:${member.organizationId}`).emit(event, payload)
    })
    .catch(() => {})

  if (event === "crm:message" && payload?.message && !payload.message.fromMe) {
    try {
      const { notifyCrmInboundPush } = require("./webPush")
      void notifyCrmInboundPush(userId, {
        conversation: payload.conversation,
        message: payload.message,
      }).catch((err) => console.warn("[web-push] crm inbound:", err?.message || err))
    } catch (err) {
      console.warn("[web-push] load:", err?.message || err)
    }
  }
}

const CRM_MSG_STATUS_RANK = { failed: 0, sent: 1, delivered: 2, read: 3 }

/** Mapeia ACK do webhook Evolution → status do CrmMessage. */
function mapEvolutionAckToCrmStatus(statusRaw) {
  const s = String(statusRaw || "").toUpperCase()
  // PLAYED (5): áudio ouvido, também é lida.
  if (s.includes("READ") || s.includes("PLAYED") || s === "4" || s === "5") return "read"
  if (s.includes("DELIVERY") || s === "3") return "delivered"
  if (s.includes("ERROR") || s.includes("FAIL")) return "failed"
  if (s.includes("SERVER") || s === "2") return "sent"
  return null
}

/** Atualiza status de entrega de CrmMessage e emite evento em tempo real. */
async function applyCrmMessageAck(prisma, io, { userId, providerMessageId, ackStatus }) {
  const nextStatus = mapEvolutionAckToCrmStatus(ackStatus)
  if (!nextStatus || !providerMessageId) return null

  const row = await prisma.crmMessage.findFirst({
    where: { userId, messageId: providerMessageId, fromMe: true },
  })
  if (!row) return null

  const current = String(row.status || "sent")
  const curRank = CRM_MSG_STATUS_RANK[current] ?? 1
  const nextRank = CRM_MSG_STATUS_RANK[nextStatus] ?? 1
  if (nextStatus !== "failed" && nextRank <= curRank) return null

  const updated = await prisma.crmMessage.update({
    where: { id: row.id },
    data: { status: nextStatus },
  })

  emitCrmEvent(io, userId, "crm:message_status", {
    conversationId: updated.conversationId,
    messageId: updated.messageId,
    status: nextStatus,
    message: formatMessageRow(updated),
  })
  return updated
}

module.exports = {
  isIndividualJid,
  isLidJid,
  computeShouldDispatchFlows,
  CRM_FLOW_DISPATCH_RECENT_MS,
  resolveEvolutionRecipient,
  phoneFromJid,
  previewFromBody,
  isGenericSavedName,
  resolvePhoneDigits,
  contactNeedsIdentification,
  resolveContactDisplayName,
  isSelfOrGenericPushName,
  sanitizePushName,
  cleanIncomingPushName,
  extractAltPhoneFromRecord,
  extractIdentityHintsFromRecord,
  phoneFromChatItem,
  lidFallbackLabel,
  parseContactCommerceField,
  formatContactMetaFunnel,
  formatContactRow,
  formatConversationRow,
  withLastMessageStatus,
  formatMessageRow,
  normalizeMessageMediaKind,
  ensureContactAndConversation,
  ingestCrmMessage,
  emitCrmEvent,
  applyCrmMessageAck,
  mapEvolutionAckToCrmStatus,
  propagateSavedNameToPhoneSiblings,
  CONVERSATION_INCLUDE,
}

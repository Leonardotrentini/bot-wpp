/**
 * Arquivar / desarquivar contatos CRM (soft). Nunca toca Evolution/WhatsApp.
 * Inbound desarquiva automaticamente (ver crmCore ingest).
 */

const { defaultBoardStageWhere } = require("./crmQuadros")
const { prisma } = require("./prisma")
const { addContactTagLink } = require("./crmContactActivity")
const {
  phoneDigitsFromValue,
  phoneLookupVariants,
  canonicalBrazilMobileDigits,
} = require("./participantIdentity")

const MAX_ARCHIVE_BATCH = 2000
const SAMPLE_SIZE = 10
const BASE_ANTIGA_TAG = "BASE ANTIGA"

function parseOptionalDate(raw) {
  if (raw == null || raw === "") return null
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

async function ensureTagByName(userId, name) {
  const n = String(name || "").trim()
  if (!n) return null
  const existing = await prisma.crmTag.findFirst({
    where: { userId, name: { equals: n, mode: "insensitive" } },
  })
  if (existing) return existing
  try {
    return await prisma.crmTag.create({
      data: { userId, name: n.slice(0, 80), color: "#78716c" },
    })
  } catch {
    return prisma.crmTag.findFirst({
      where: { userId, name: { equals: n, mode: "insensitive" } },
    })
  }
}

async function applySilentTag(userId, contactId, tagName) {
  const tag = await ensureTagByName(userId, tagName)
  if (!tag) return null
  const { created } = await addContactTagLink(prisma, contactId, tag.id)
  return created ? tag.name : null
}

function sampleContacts(rows) {
  return (rows || []).slice(0, SAMPLE_SIZE).map((c) => ({
    contactId: c.id,
    nome: c.name || c.pushName || null,
    telefone: c.phone || null,
    remoteJid: c.remoteJid,
    etapa: c.conversation?.kanbanStage?.name || null,
    tags: (c.tags || []).map((t) => t.tag?.name).filter(Boolean),
    totalMsgs: c._msgCount != null ? c._msgCount : undefined,
    archived: Boolean(c.archived),
  }))
}

/**
 * Resolve IDs de contatos pelo filtro (arquivar: só não-arquivados; desarquivar: só arquivados).
 */
async function queryContactsByArchiveFilter(userId, filtro = {}, { archived = false } = {}) {
  const tagName = filtro.tag ? String(filtro.tag).trim() : null
  const etapaName = filtro.etapa || filtro.stage ? String(filtro.etapa || filtro.stage).trim() : null
  const semMensagens = Boolean(filtro.sem_mensagens || filtro.semMensagens)
  const primeiraAntes = parseOptionalDate(filtro.primeira_msg_antes_de || filtro.primeiraMsgAntesDe)

  if ((filtro.primeira_msg_antes_de || filtro.primeiraMsgAntesDe) && !primeiraAntes) {
    return { erro: "primeira_msg_antes_de inválido (use ISO)." }
  }

  let tagId = null
  if (tagName) {
    const tag = await prisma.crmTag.findFirst({
      where: { userId, name: { equals: tagName, mode: "insensitive" } },
    })
    if (!tag) return { ids: [], contacts: [], total: 0 }
    tagId = tag.id
  }

  let stageId = null
  if (etapaName) {
    const stage = await prisma.crmKanbanStage.findFirst({
      where: defaultBoardStageWhere(userId, { name: { equals: etapaName, mode: "insensitive" } }),
    })
    if (!stage) return { ids: [], contacts: [], total: 0 }
    stageId = stage.id
  }

  // Contatos sem conversa entram em sem_mensagens; com conversa filtra por count.
  const rows = await prisma.$queryRaw`
    SELECT c.id
    FROM "CrmContact" c
    LEFT JOIN "CrmConversation" cv ON cv."contactId" = c.id
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS cnt, MIN(m."timestamp") AS first_ts
      FROM "CrmMessage" m
      WHERE m."conversationId" = cv.id
    ) msg ON TRUE
    WHERE c."userId" = ${userId}
      AND c.archived = ${archived}
      AND c."remoteJid" NOT LIKE '%@g.us'
      AND (${tagId}::text IS NULL OR EXISTS (
        SELECT 1 FROM "CrmContactTag" ct WHERE ct."contactId" = c.id AND ct."tagId" = ${tagId}
      ))
      AND (${stageId}::text IS NULL OR cv."kanbanStageId" = ${stageId})
      AND (
        ${semMensagens}::boolean = false
        OR COALESCE(msg.cnt, 0) = 0
      )
      AND (
        ${primeiraAntes}::timestamptz IS NULL
        OR (msg.first_ts IS NOT NULL AND msg.first_ts <= ${primeiraAntes})
      )
    ORDER BY c."updatedAt" DESC
    LIMIT ${MAX_ARCHIVE_BATCH + 1}
  `

  const ids = (rows || []).map((r) => r.id)
  const truncated = ids.length > MAX_ARCHIVE_BATCH
  const capped = truncated ? ids.slice(0, MAX_ARCHIVE_BATCH) : ids

  if (!capped.length) return { ids: [], contacts: [], total: 0, truncated: false }

  const contacts = await prisma.crmContact.findMany({
    where: { id: { in: capped }, userId },
    include: {
      tags: { include: { tag: true } },
      conversation: { include: { kanbanStage: true } },
    },
  })

  // Preserva ordem do SQL
  const byId = new Map(contacts.map((c) => [c.id, c]))
  const ordered = capped.map((id) => byId.get(id)).filter(Boolean)

  return {
    ids: capped,
    contacts: ordered,
    total: capped.length,
    truncated,
    max: MAX_ARCHIVE_BATCH,
  }
}

async function resolveContactsByPhones(userId, telefones = [], { archived = true } = {}) {
  const phones = [...new Set(
    (telefones || [])
      .map((p) => phoneDigitsFromValue(p) || String(p || "").replace(/\D/g, ""))
      .filter((p) => p && p.length >= 8),
  )]
  if (!phones.length) return { ids: [], contacts: [], total: 0 }

  const variants = new Set()
  for (const p of phones) {
    for (const v of phoneLookupVariants(p) || [p]) variants.add(v)
    const canon = canonicalBrazilMobileDigits(p)
    if (canon) variants.add(canon)
  }

  const contacts = await prisma.crmContact.findMany({
    where: {
      userId,
      archived,
      OR: [
        { phone: { in: [...variants] } },
        { remoteJid: { in: [...variants].map((d) => `${d}@s.whatsapp.net`) } },
      ],
    },
    include: {
      tags: { include: { tag: true } },
      conversation: { include: { kanbanStage: true } },
    },
    take: MAX_ARCHIVE_BATCH,
  })

  return {
    ids: contacts.map((c) => c.id),
    contacts,
    total: contacts.length,
  }
}

async function archiveContacts(userId, contactIds, { createdBy = "ui", actorUserId = null, filterJson = null, applyBaseAntiga = true } = {}) {
  const unique = [...new Set((contactIds || []).map((id) => String(id || "").trim()).filter(Boolean))]
  if (!unique.length) return { ok: true, archived: 0, batchId: null }
  if (unique.length > MAX_ARCHIVE_BATCH) {
    return { erro: `Máximo de ${MAX_ARCHIVE_BATCH} contatos por chamada.` }
  }

  const now = new Date()
  const tagName = applyBaseAntiga ? BASE_ANTIGA_TAG : null
  const tagged = []

  for (const contactId of unique) {
    // eslint-disable-next-line no-await-in-loop
    const contact = await prisma.crmContact.findFirst({
      where: { id: contactId, userId, archived: false },
      select: { id: true, conversation: { select: { id: true } } },
    })
    if (!contact) continue

    // eslint-disable-next-line no-await-in-loop
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: { archived: true, archivedAt: now },
    })

    if (contact.conversation?.id) {
      // eslint-disable-next-line no-await-in-loop
      await prisma.crmConversation.update({
        where: { id: contact.conversation.id },
        data: { status: "archived" },
      }).catch(() => {})
    }

    if (tagName) {
      // eslint-disable-next-line no-await-in-loop
      const applied = await applySilentTag(userId, contact.id, tagName)
      if (applied) tagged.push(contact.id)
    }
  }

  const batch = await prisma.crmArchiveBatch.create({
    data: {
      userId,
      action: "archive",
      createdBy,
      actorUserId: actorUserId || userId,
      filterJson: filterJson || undefined,
      count: unique.length,
      tagApplied: tagName,
      contactIds: unique,
      sampleJson: unique.slice(0, SAMPLE_SIZE),
    },
  })

  return {
    ok: true,
    archived: unique.length,
    tagApplied: tagName,
    taggedCount: tagged.length,
    batchId: batch.id,
    at: batch.createdAt.toISOString(),
  }
}

async function unarchiveContacts(userId, contactIds, { createdBy = "ui", actorUserId = null, filterJson = null } = {}) {
  const unique = [...new Set((contactIds || []).map((id) => String(id || "").trim()).filter(Boolean))]
  if (!unique.length) return { ok: true, unarchived: 0, batchId: null }
  if (unique.length > MAX_ARCHIVE_BATCH) {
    return { erro: `Máximo de ${MAX_ARCHIVE_BATCH} contatos por chamada.` }
  }

  for (const contactId of unique) {
    // eslint-disable-next-line no-await-in-loop
    const contact = await prisma.crmContact.findFirst({
      where: { id: contactId, userId, archived: true },
      select: { id: true, conversation: { select: { id: true } } },
    })
    if (!contact) continue

    // eslint-disable-next-line no-await-in-loop
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: { archived: false, archivedAt: null },
    })

    if (contact.conversation?.id) {
      // eslint-disable-next-line no-await-in-loop
      await prisma.crmConversation.update({
        where: { id: contact.conversation.id },
        data: { status: "open" },
      }).catch(() => {})
    }
  }

  const batch = await prisma.crmArchiveBatch.create({
    data: {
      userId,
      action: "unarchive",
      createdBy,
      actorUserId: actorUserId || userId,
      filterJson: filterJson || undefined,
      count: unique.length,
      contactIds: unique,
      sampleJson: unique.slice(0, SAMPLE_SIZE),
    },
  })

  return {
    ok: true,
    unarchived: unique.length,
    batchId: batch.id,
    at: batch.createdAt.toISOString(),
  }
}

/** Desarquiva um contato se estiver archived (inbound). Idempotente. */
async function unarchiveContactIfNeeded(prismaClient, contactId) {
  if (!contactId) return false
  const db = prismaClient || prisma
  const contact = await db.crmContact.findUnique({
    where: { id: contactId },
    select: { id: true, archived: true },
  })
  if (!contact?.archived) return false
  await db.crmContact.update({
    where: { id: contact.id },
    data: { archived: false, archivedAt: null },
  })
  return true
}

async function previewArchive(userId, filtro = {}) {
  const result = await queryContactsByArchiveFilter(userId, filtro, { archived: false })
  if (result.erro) return result
  return {
    previa: true,
    total: result.total,
    truncated: Boolean(result.truncated),
    max: MAX_ARCHIVE_BATCH,
    tag_a_aplicar: BASE_ANTIGA_TAG,
    amostra: sampleContacts(result.contacts),
    aviso: result.truncated
      ? `Há mais de ${MAX_ARCHIVE_BATCH} contatos; só os primeiros ${MAX_ARCHIVE_BATCH} serão arquivados nesta chamada.`
      : undefined,
  }
}

async function commitArchive(userId, filtro = {}, opts = {}) {
  const result = await queryContactsByArchiveFilter(userId, filtro, { archived: false })
  if (result.erro) return result
  if (!result.ids.length) return { ok: true, archived: 0, aviso: "Nenhum contato casou com o filtro." }
  return archiveContacts(userId, result.ids, {
    createdBy: opts.createdBy || "claude",
    actorUserId: opts.actorUserId || userId,
    filterJson: filtro,
    applyBaseAntiga: true,
  })
}

async function previewUnarchive(userId, { filtro = null, telefones = null } = {}) {
  let result
  if (Array.isArray(telefones) && telefones.length) {
    result = await resolveContactsByPhones(userId, telefones, { archived: true })
  } else {
    result = await queryContactsByArchiveFilter(userId, filtro || {}, { archived: true })
  }
  if (result.erro) return result
  return {
    previa: true,
    total: result.total,
    amostra: sampleContacts(result.contacts),
  }
}

async function commitUnarchive(userId, { filtro = null, telefones = null } = {}, opts = {}) {
  let result
  if (Array.isArray(telefones) && telefones.length) {
    result = await resolveContactsByPhones(userId, telefones, { archived: true })
  } else {
    result = await queryContactsByArchiveFilter(userId, filtro || {}, { archived: true })
  }
  if (result.erro) return result
  if (!result.ids.length) return { ok: true, unarchived: 0, aviso: "Nenhum contato arquivado casou." }
  return unarchiveContacts(userId, result.ids, {
    createdBy: opts.createdBy || "claude",
    actorUserId: opts.actorUserId || userId,
    filterJson: { filtro, telefones },
  })
}

module.exports = {
  MAX_ARCHIVE_BATCH,
  BASE_ANTIGA_TAG,
  previewArchive,
  commitArchive,
  previewUnarchive,
  commitUnarchive,
  archiveContacts,
  unarchiveContacts,
  unarchiveContactIfNeeded,
  queryContactsByArchiveFilter,
}

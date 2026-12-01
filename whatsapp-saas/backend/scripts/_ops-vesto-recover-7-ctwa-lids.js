/**
 * Recupera 7 leads CTWA @lid da Vesto (autorizado Fase 1 P0).
 * - source=import
 * - NÃO dispara fluxos / boas-vindas / envio a leads
 * - Unifica gêmeo @lid se telefone já existir no CRM
 */
const { execSync } = require("child_process")
const path = require("path")

function loadVars(service) {
  try {
    return JSON.parse(execSync(`railway variables --service ${service} --json`, { encoding: "utf8" }))
  } catch {
    return {}
  }
}

const pg = loadVars("Postgres")
const be = loadVars("backend")
for (const k of Object.keys(be)) {
  if ((k.startsWith("EVOLUTION") || k.startsWith("DATABASE")) && be[k] != null) {
    process.env[k] = String(be[k])
  }
}
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL || pg.DATABASE_URL || process.env.DATABASE_URL

const { PrismaClient } = require("@prisma/client")
const { bindInstanceHost, fetchChatMessages } = require("../src/lib/evolution")
const { ingestCrmMessage } = require("../src/lib/crmCore")
const { unifyLidPhoneDuplicates } = require("../src/lib/crmContactMerge")

const USER_ID = "cmwehh3490rbpmt01rfyypirl"
const INSTANCE = "vesto-cmwehh3490rbpmt01rfyypirl"
const HOST = "secondary"

const TARGET_LIDS = [
  "249082467618868@lid",
  "230258297073757@lid",
  "246900657799209@lid",
  "129935729533182@lid",
  "266537634123812@lid", // 28/11
  "67220734525499@lid", // 27/11
  "117398736744520@lid", // 27/11
]

function phoneFromRecord(record) {
  const key = record?.key || {}
  const candidates = [
    key.remoteJidAlt,
    key.remoteJid,
    record?.remoteJidAlt,
    record?.participant,
    record?.senderPn,
    key.participant,
  ]
  for (const c of candidates) {
    const s = String(c || "")
    const m = s.match(/^(\d{10,15})@s\.whatsapp\.net$/i)
    if (m) return m[1]
  }
  // Alguns stores trazem sender_pn / remoteJidAlt em messageContextInfo
  const ctx = record?.message?.messageContextInfo || record?.contextInfo || {}
  for (const c of [ctx.remoteJidAlt, ctx.participant, ctx.expiration]) {
    const s = String(c || "")
    const m = s.match(/^(\d{10,15})@s\.whatsapp\.net$/i)
    if (m) return m[1]
  }
  return null
}

function pushNameFrom(record) {
  return (
    record?.pushName ||
    record?.verifiedBizName ||
    record?.message?.pushName ||
    null
  )
}

function firstInboundTs(records) {
  const inbound = (records || []).filter((r) => r?.key?.fromMe !== true)
  const sorted = inbound
    .map((r) => Number(r.messageTimestamp || r.timestamp || 0))
    .filter((n) => n > 0)
    .sort((a, b) => a - b)
  if (!sorted.length) return null
  const n = sorted[0]
  const ms = n < 1e12 ? n * 1000 : n
  return new Date(ms).toISOString()
}

async function findTwinByPhone(prisma, phone) {
  if (!phone) return null
  const digits = String(phone).replace(/\D/g, "")
  return prisma.crmContact.findFirst({
    where: {
      userId: USER_ID,
      archivedAt: null,
      OR: [
        { phone: digits },
        { phone: { endsWith: digits.slice(-11) } },
        { remoteJid: `${digits}@s.whatsapp.net` },
      ],
    },
    select: { id: true, name: true, phone: true, remoteJid: true, lidJid: true },
  })
}

async function recoverOne(prisma, lid) {
  const { records } = await fetchChatMessages(INSTANCE, lid, {
    page: 1,
    pageSize: 40,
    alternateJids: [],
  })
  const list = Array.isArray(records) ? records : []
  if (!list.length) {
    return { lid, ok: false, error: "no_messages_in_evo", imported: 0 }
  }

  let phone = null
  let pushName = null
  for (const r of list) {
    phone = phone || phoneFromRecord(r)
    pushName = pushName || pushNameFrom(r)
  }

  // Tenta achar remoteJidAlt no chat metadata via 2ª página / qualquer record
  const phoneJid = phone ? `${phone}@s.whatsapp.net` : null
  let twin = await findTwinByPhone(prisma, phone)
  let twinKind = twin ? "existing_phone" : "new"

  // Se já existe contato só no @lid
  const lidContact = await prisma.crmContact.findFirst({
    where: {
      userId: USER_ID,
      OR: [{ lidJid: lid }, { remoteJid: lid }],
    },
    select: { id: true, name: true, phone: true, remoteJid: true, lidJid: true },
  })

  if (lidContact && twin && lidContact.id !== twin.id) {
    // Unifica LID → telefone
    await prisma.crmContact
      .update({
        where: { id: twin.id },
        data: { lidJid: lid },
      })
      .catch(() => {})
    await unifyLidPhoneDuplicates(prisma, {
      userIds: [USER_ID],
      limit: 20,
      archiveGhosts: true,
    }).catch(() => null)
    twinKind = "unified_twin"
    twin = await findTwinByPhone(prisma, phone)
  } else if (lidContact && !twin) {
    twin = lidContact
    twinKind = lidContact.phone ? "existing_lid_with_phone" : "existing_lid_only"
    if (phone && !lidContact.phone) {
      await prisma.crmContact
        .update({
          where: { id: lidContact.id },
          data: {
            phone,
            remoteJid: phoneJid,
            lidJid: lid,
            ...(pushName && !lidContact.name ? { name: pushName } : {}),
          },
        })
        .catch(() => {})
    } else if (!lidContact.lidJid) {
      await prisma.crmContact.update({ where: { id: lidContact.id }, data: { lidJid: lid } }).catch(() => {})
    }
  } else if (twin && !twin.lidJid) {
    await prisma.crmContact.update({ where: { id: twin.id }, data: { lidJid: lid } }).catch(() => {})
    twinKind = "twin_linked_lid"
  }

  // Re-fetch com alternate phone se soubermos
  let batch = list
  if (phoneJid) {
    const again = await fetchChatMessages(INSTANCE, lid, {
      page: 1,
      pageSize: 50,
      alternateJids: [phoneJid],
    }).catch(() => null)
    if (again?.records?.length) batch = again.records
  }

  const deps = {
    prisma,
    io: null,
    sendText: async () => {
      throw new Error("BLOCKED: recover script must not send messages")
    },
  }

  let imported = 0
  let createdContact = false
  let conversationId = null
  let contactId = twin?.id || null
  let flowsBlocked = 0

  for (const inbound of batch) {
    const key = { ...(inbound.key || {}) }
    // Canonicaliza para telefone quando possível; mantém LID em remoteJidAlt
    if (phoneJid) {
      key.remoteJid = phoneJid
      key.remoteJidAlt = lid
    } else {
      key.remoteJid = lid
    }
    const record = { ...inbound, key, pushName: inbound.pushName || pushName || undefined }
    const result = await ingestCrmMessage(deps, {
      userId: USER_ID,
      record,
      source: "import",
      updateUnread: true,
    })
    if (result?.created) imported += 1
    if (result?.isNewConversation) createdContact = true
    if (result?.shouldDispatchFlows) {
      flowsBlocked += 1
      // NÃO chama dispatchCrmMessageFlows
    }
    conversationId = result?.conversation?.id || conversationId
    contactId = result?.conversation?.contactId || result?.contact?.id || contactId
  }

  const contact = contactId
    ? await prisma.crmContact.findUnique({
        where: { id: contactId },
        select: { id: true, name: true, phone: true, remoteJid: true, lidJid: true },
      })
    : null

  return {
    lid,
    ok: true,
    twinKind,
    name: contact?.name || pushName || null,
    phone: contact?.phone || phone || null,
    firstMsgAt: firstInboundTs(batch),
    imported,
    conversationId,
    contactId: contact?.id || null,
    flowsBlocked,
    messagesSeen: batch.length,
  }
}

async function main() {
  const prisma = new PrismaClient()
  bindInstanceHost(INSTANCE, HOST)
  const results = []
  console.log(JSON.stringify({ start: true, lids: TARGET_LIDS.length, instance: INSTANCE, host: HOST }))

  for (const lid of TARGET_LIDS) {
    try {
      const r = await recoverOne(prisma, lid)
      results.push(r)
      console.log(JSON.stringify(r))
    } catch (err) {
      const fail = { lid, ok: false, error: err?.message || String(err) }
      results.push(fail)
      console.error(JSON.stringify(fail))
    }
  }

  // Unificação final de gêmeos
  const unify = await unifyLidPhoneDuplicates(prisma, {
    userIds: [USER_ID],
    limit: 50,
    archiveGhosts: true,
  }).catch((e) => ({ error: e.message }))

  const summary = {
    ok: true,
    recovered: results.filter((r) => r.ok && r.imported > 0).length,
    totalImported: results.reduce((s, r) => s + (r.imported || 0), 0),
    flowsBlockedTotal: results.reduce((s, r) => s + (r.flowsBlocked || 0), 0),
    messagesSentToLeads: 0,
    unify,
    results,
  }
  console.log(JSON.stringify(summary, null, 2))
  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error(e)
  process.exit(1)
})

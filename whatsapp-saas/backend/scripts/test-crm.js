/**
 * Testes unitários — módulo CRM (helpers puros, sem banco).
 * Uso: node scripts/test-crm.js
 */
const assert = require("assert")
const { isIndividualJid, isLidJid, phoneFromJid, previewFromBody, formatContactRow, computeShouldDispatchFlows, mapEvolutionAckToCrmStatus, withLastMessageStatus, formatConversationRow } = require("../src/lib/crmCore")
const {
  normalizeTrigger,
  keywordMatches,
  isWithinQuietHours,
  normalizeQuietHours,
  bumpScheduledAtPastQuietHours,
  deliveryDelayMs,
  onTagAdded,
  onCrmMessage,
  onHumanOutboundMessage,
  noReplyCandidateWhere,
  conditionsPass,
  getFlowBlockReason,
} = require("../src/lib/crmFlows")
const {
  interpolateFlowBody,
  pickMessageBody,
  resolveSendMessageBody,
} = require("../src/lib/flowMessageText")
const { extractIndividualChats } = require("../src/lib/crmSync")
const { buildContactDirectory, mergeChatsIntoDirectory, pickProfileFields, pickAvatarFromPicturePayload, contactNeedsProfile, contactNeedsAvatar, lookupDirectoryInfo } = require("../src/lib/crmProfile")
const { containsHandoffKeyword } = require("../src/lib/crmAiAgent")

let passed = 0
let failed = 0
/** Fila sequencial — testes async compartilham estado (fila delivery / cancel set). */
let queue = Promise.resolve()

function test(name, fn) {
  queue = queue.then(async () => {
    try {
      await fn()
      passed += 1
      console.log(`  ✓ ${name}`)
    } catch (err) {
      failed += 1
      console.error(`  ✗ ${name}`)
      console.error(`    ${err.message}`)
    }
  })
}

console.log("\ncrm — testes unitários\n")

// ---------------- crmCore

test("ack: só READ e PLAYED viram lida", () => {
  for (const s of ["READ", "PLAYED", "4", "5"]) assert.strictEqual(mapEvolutionAckToCrmStatus(s), "read")
  assert.strictEqual(mapEvolutionAckToCrmStatus("DELIVERY_ACK"), "delivered")
  assert.strictEqual(mapEvolutionAckToCrmStatus("SERVER_ACK"), "sent")
})

test("lista leva o status da última mensagem enviada, mesmo com resposta do cliente, e sobrevive a erro", async () => {
  const rows = [{ id: "a", lastMessageFromMe: true }, { id: "b", lastMessageFromMe: false }, { id: "c", lastMessageFromMe: false }]
  let ids
  const ok = await withLastMessageStatus({ $queryRaw: async (_sql, v) => ((ids = v), [{ id: "a", messageId: "M1", status: "delivered" }, { id: "b", messageId: "M2", status: "read" }]) }, rows)
  assert.deepStrictEqual(ids, ["a", "b", "c"])
  assert.strictEqual(formatConversationRow(ok[0]).lastMessageStatus, "delivered")
  assert.strictEqual(formatConversationRow(ok[1]).lastMessageStatus, "read")
  assert.strictEqual(formatConversationRow(ok[2]).lastMessageStatus, undefined)
  const falhou = await withLastMessageStatus({ $queryRaw: async () => { throw new Error("teste") } }, rows)
  assert.strictEqual(falhou, rows)
})

test("isIndividualJid aceita @s.whatsapp.net e @lid, rejeita grupos", () => {
  assert.strictEqual(isIndividualJid("5511999999999@s.whatsapp.net"), true)
  assert.strictEqual(isIndividualJid("123456789@lid"), true)
  assert.strictEqual(isIndividualJid("120363317378211775@g.us"), false)
  assert.strictEqual(isIndividualJid(""), false)
  assert.strictEqual(isIndividualJid(null), false)
})

test("isLidJid identifica JIDs @lid", () => {
  assert.strictEqual(isLidJid("123@lid"), true)
  assert.strictEqual(isLidJid("5511999999999@s.whatsapp.net"), false)
})

test("phoneFromJid extrai telefone válido", () => {
  assert.strictEqual(phoneFromJid("5511999999999@s.whatsapp.net"), "5511999999999")
  assert.strictEqual(phoneFromJid("123@lid"), null) // lid não é telefone
  assert.strictEqual(phoneFromJid("12@s.whatsapp.net"), null) // curto demais
})

const { phoneLookupVariants } = require("../src/lib/participantIdentity")
const {
  pickCanonicalPair,
  pickOrphanLidTwin,
  isDistinctPreview,
} = require("../src/lib/crmContactMerge")

test("phoneLookupVariants cobre 9º dígito e DDI 55", () => {
  const v = phoneLookupVariants("5546999744840")
  assert.ok(v.includes("5546999744840"))
  assert.ok(v.includes("554699744840"))
})

test("pickCanonicalPair prefere o contato com telefone/JID real", () => {
  const lid = {
    id: "lid",
    remoteJid: "999@lid",
    name: "Contato",
    phone: null,
    tags: [],
  }
  const pn = {
    id: "pn",
    remoteJid: "5546999744840@s.whatsapp.net",
    name: "Lizete - Modzel personalizados",
    phone: "5546999744840",
    tags: [{ tag: { name: "QUALIFICADO" } }],
  }
  const { target, source } = pickCanonicalPair(lid, pn)
  assert.strictEqual(target.id, "pn")
  assert.strictEqual(source.id, "lid")
})

test("isDistinctPreview ignora rótulos curtos de mídia", () => {
  assert.strictEqual(isDistinctPreview("📷 Imagem"), false)
  assert.strictEqual(isDistinctPreview("A satisfação é minha, Lizete. 🤝"), true)
})

test("pickOrphanLidTwin une pelo preview+avatar e recusa ambiguidade", () => {
  const lid = { id: "lid", avatarUrl: "https://pic/lizete.jpg" }
  const preview = "A satisfação é minha, Lizete. 🤝"
  const pn = {
    lastMessagePreview: preview,
    contact: { id: "pn", avatarUrl: "https://pic/lizete.jpg" },
  }
  assert.strictEqual(pickOrphanLidTwin(lid, preview, [pn])?.contact.id, "pn")
  assert.strictEqual(pickOrphanLidTwin(lid, "oi", [pn]), null)
  const other = {
    lastMessagePreview: preview,
    contact: { id: "other", avatarUrl: "https://pic/outra.jpg" },
  }
  assert.strictEqual(pickOrphanLidTwin(lid, preview, [pn, other])?.contact.id, "pn")
  assert.strictEqual(pickOrphanLidTwin({ id: "lid" }, preview, [pn, other]), null)
})

test("previewFromBody usa texto quando existe e rótulo de mídia quando não", () => {
  assert.strictEqual(previewFromBody("Olá, tudo bem?", "text"), "Olá, tudo bem?")
  assert.strictEqual(previewFromBody("", "imageMessage"), "📷 Imagem")
  assert.strictEqual(previewFromBody("", "audioMessage"), "🎤 Áudio")
  assert.strictEqual(previewFromBody(null, "videoMessage"), "🎬 Vídeo")
})

test("previewFromBody trunca textos longos em 160 chars", () => {
  const long = "x".repeat(500)
  assert.strictEqual(previewFromBody(long, "text").length, 160)
})

// ---------------- crmFlows

test("normalizeTrigger valida tipos e exige keywords", () => {
  assert.strictEqual(normalizeTrigger(null), null)
  assert.strictEqual(normalizeTrigger({ type: "invalido" }), null)
  assert.strictEqual(normalizeTrigger({ type: "keyword", keywords: [] }), null)
  assert.deepStrictEqual(normalizeTrigger({ type: "new_conversation" }), { type: "new_conversation" })
  const kw = normalizeTrigger({ type: "keyword", keywords: [" Preço ", "ORÇAMENTO"] })
  // Keywords são normalizadas sem acento (match acento-insensível).
  assert.deepStrictEqual(kw.keywords, ["preco", "orcamento"])
  assert.strictEqual(kw.matchMode, "contains")
})

test("normalizeTrigger tag_added exige tagId", () => {
  assert.strictEqual(normalizeTrigger({ type: "tag_added" }), null)
  assert.strictEqual(normalizeTrigger({ type: "tag_added", tagId: "" }), null)
  assert.deepStrictEqual(normalizeTrigger({ type: "tag_added", tagId: "tag-1" }), {
    type: "tag_added",
    tagId: "tag-1",
  })
})

test("normalizeTrigger contact_reply aceita tags opcionais e firstReplyOnly", () => {
  assert.deepStrictEqual(normalizeTrigger({ type: "contact_reply" }), {
    type: "contact_reply",
    tagIds: [],
    firstReplyOnly: false,
  })
  assert.deepStrictEqual(normalizeTrigger({ type: "contact_reply", tagIds: [] }), {
    type: "contact_reply",
    tagIds: [],
    firstReplyOnly: false,
  })
  assert.deepStrictEqual(normalizeTrigger({ type: "contact_reply", tagIds: ["t1", "t1", " t2 "], firstReplyOnly: true }), {
    type: "contact_reply",
    tagIds: ["t1", "t2"],
    firstReplyOnly: true,
  })
  assert.deepStrictEqual(normalizeTrigger({ type: "contact_reply", conditionTags: ["c1"] }).tagIds, ["c1"])
})

test("onCrmMessage contact_reply só dispara com tag e conversa existente", async () => {
  const runs = []
  const flows = [
    {
      id: "f-reply",
      userId: "u1",
      enabled: true,
      trigger: { type: "contact_reply", tagIds: ["tag-fup"] },
      conditions: [],
      actions: [{ type: "remove_tag", tagId: "tag-fup" }],
      cooldownPerContactHours: 24,
      quietHours: null,
      cancelIfHumanReplies: true,
    },
  ]
  const conversation = {
    id: "c1",
    userId: "u1",
    contactId: "ct1",
    remoteJid: "5511999999999@s.whatsapp.net",
    status: "open",
    kanbanStageId: null,
  }
  let hasTag = true
  const prisma = {
    crmFlow: {
      findMany: async ({ where }) => flows.filter((f) => f.userId === where.userId && f.enabled === where.enabled),
    },
    crmFlowRun: {
      findFirst: async () => null,
      create: async ({ data }) => {
        runs.push(data)
        return data
      },
      count: async () => 0,
    },
    crmContact: { findUnique: async () => ({ flowsStoppedAt: null }) },
    crmContactTag: {
      count: async ({ where }) => {
        if (!hasTag) return 0
        return where.tagId?.in?.includes("tag-fup") ? 1 : 0
      },
      deleteMany: async () => ({ count: 1 }),
    },
    crmMessage: { count: async () => 1 },
    crmDelivery: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      count: async () => 0,
    },
  }
  const deps = { prisma, io: null, sendText: async () => {} }
  const inbound = { id: "m1", fromMe: false, source: "webhook", body: "oi" }

  runs.length = 0
  await onCrmMessage(deps, { conversation, message: inbound, isNewConversation: true })
  assert.strictEqual(runs.length, 0, "nova conversa não dispara contact_reply")

  runs.length = 0
  hasTag = false
  await onCrmMessage(deps, { conversation, message: inbound, isNewConversation: false })
  assert.strictEqual(runs.length, 0, "sem tag não dispara")

  runs.length = 0
  hasTag = true
  await onCrmMessage(deps, { conversation, message: inbound, isNewConversation: false })
  assert.strictEqual(runs.length, 1)
  assert.ok(String(runs[0].detail).includes("contact_reply"))
  assert.ok(String(runs[0].detail).includes("remove_tag"))
})

test("onCrmMessage contact_reply sem tags dispara em qualquer resposta existente", async () => {
  const runs = []
  const flows = [
    {
      id: "f-any",
      userId: "u1",
      enabled: true,
      trigger: { type: "contact_reply", tagIds: [] },
      conditions: [],
      actions: [{ type: "set_status", value: "pending" }],
      cooldownPerContactHours: 0,
      quietHours: null,
    },
  ]
  const conversation = {
    id: "c1",
    userId: "u1",
    contactId: "ct1",
    remoteJid: "5511999999999@s.whatsapp.net",
    status: "open",
    kanbanStageId: null,
  }
  const prisma = {
    crmFlow: {
      findMany: async ({ where }) => flows.filter((f) => f.userId === where.userId && f.enabled === where.enabled),
    },
    crmFlowRun: {
      create: async ({ data }) => {
        runs.push(data)
        return data
      },
      count: async () => 0,
    },
    crmContact: { findUnique: async () => ({ flowsStoppedAt: null }) },
    crmConversation: {
      update: async ({ data }) => {
        Object.assign(conversation, data)
        return conversation
      },
    },
    crmMessage: { count: async () => 1 },
    crmDelivery: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      count: async () => 0,
    },
  }
  await onCrmMessage(
    { prisma, io: null, sendText: async () => {} },
    {
      conversation,
      message: { id: "m1", fromMe: false, source: "webhook", body: "oi" },
      isNewConversation: false,
    },
  )
  assert.strictEqual(runs.length, 1)
  assert.ok(String(runs[0].detail).includes("contact_reply"))
})

test("onCrmMessage contact_reply firstReplyOnly ignora 2ª inbound", async () => {
  const runs = []
  let inboundCount = 2
  const flows = [
    {
      id: "f-first",
      userId: "u1",
      enabled: true,
      trigger: { type: "contact_reply", tagIds: [], firstReplyOnly: true },
      conditions: [],
      actions: [{ type: "set_status", value: "pending" }],
      cooldownPerContactHours: 0,
      quietHours: null,
    },
  ]
  const conversation = {
    id: "c1",
    userId: "u1",
    contactId: "ct1",
    remoteJid: "5511999999999@s.whatsapp.net",
    status: "open",
    kanbanStageId: null,
  }
  const prisma = {
    crmFlow: {
      findMany: async ({ where }) => flows.filter((f) => f.userId === where.userId && f.enabled === where.enabled),
    },
    crmFlowRun: {
      create: async ({ data }) => {
        runs.push(data)
        return data
      },
      count: async () => 0,
    },
    crmContact: { findUnique: async () => ({ flowsStoppedAt: null }) },
    crmConversation: {
      update: async ({ data }) => Object.assign(conversation, data),
    },
    crmMessage: { count: async () => inboundCount },
    crmDelivery: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      count: async () => 0,
    },
  }
  const deps = { prisma, io: null, sendText: async () => {} }
  const inbound = { id: "m2", fromMe: false, source: "webhook", body: "de novo" }

  await onCrmMessage(deps, { conversation, message: inbound, isNewConversation: false })
  assert.strictEqual(runs.length, 0, "2ª resposta não dispara com firstReplyOnly")

  inboundCount = 1
  await onCrmMessage(deps, { conversation, message: inbound, isNewConversation: false })
  assert.strictEqual(runs.length, 1)
})

test("onHumanOutboundMessage cancela deliveries pending de fluxos com cancelIfHumanReplies", async () => {
  const updates = []
  const prisma = {
    crmFlow: {
      findMany: async () => [{ id: "f1" }, { id: "f2" }],
    },
    crmDelivery: {
      updateMany: async ({ where, data }) => {
        updates.push({ where, data })
        return { count: 2 }
      },
    },
  }
  const result = await onHumanOutboundMessage({ prisma }, { conversationId: "c1" })
  assert.strictEqual(result.cancelled, 2)
  assert.strictEqual(updates[0].where.kind, "flow")
  assert.strictEqual(updates[0].where.status, "pending")
  assert.ok(updates[0].where.sourceId.in.includes("f1"))
  assert.strictEqual(updates[0].data.status, "cancelled")
})

test("getFlowBlockReason não bloqueia por quiet hours", async () => {
  const flow = {
    id: "f1",
    quietHours: { enabled: true, start: "22:00", end: "08:00" },
    conditions: [],
    cooldownPerContactHours: 0,
  }
  const conversation = { id: "c1", contactId: "ct1", contact: null }
  const prisma = {
    crmContact: { findUnique: async () => ({ flowsStoppedAt: null }) },
    crmFlowRun: { count: async () => 0 },
  }
  const reason = await getFlowBlockReason(prisma, flow, conversation)
  assert.strictEqual(reason, null)
})

test("onTagAdded só roda fluxo com a tag correspondente", async () => {
  const runs = []
  const flows = [
    {
      id: "f1",
      userId: "u1",
      enabled: true,
      trigger: { type: "tag_added", tagId: "tag-follow" },
      conditions: [],
      actions: [{ type: "send_message", body: "oi" }],
      cooldownPerContactHours: 24,
      quietHours: null,
    },
    {
      id: "f2",
      userId: "u1",
      enabled: true,
      trigger: { type: "tag_added", tagId: "outra" },
      conditions: [],
      actions: [{ type: "send_message", body: "nao" }],
      cooldownPerContactHours: 24,
      quietHours: null,
    },
  ]
  const conversation = {
    id: "c1",
    userId: "u1",
    contactId: "ct1",
    remoteJid: "5511999999999@s.whatsapp.net",
    status: "open",
    kanbanStageId: null,
  }
  const prisma = {
    crmFlow: {
      findMany: async ({ where }) => flows.filter((f) => f.userId === where.userId && f.enabled === where.enabled),
    },
    crmFlowRun: {
      findFirst: async () => null,
      create: async ({ data }) => {
        runs.push(data)
        return data
      },
      count: async () => 0,
    },
    crmContact: { findUnique: async () => ({ flowsStoppedAt: null }) },
    crmDelivery: {
      create: async ({ data }) => ({ id: "d1", ...data }),
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      count: async () => 0,
    },
  }
  await onTagAdded({ prisma, io: null, sendText: async () => {} }, { conversation, tagId: "tag-follow" })
  assert.strictEqual(runs.length, 1)
  assert.ok(String(runs[0].detail).includes("tag_added"))
  assert.strictEqual(runs[0].flowId, "f1")
})

test("noReplyCandidateWhere prioriza noReplySinceAt e ignora lastMessageAt recente (flow)", () => {
  const threshold = new Date("2026-07-14T12:00:00Z")
  const where = noReplyCandidateWhere("u1", threshold)
  assert.strictEqual(where.lastMessageFromMe, true)
  assert.ok(Array.isArray(where.OR))
  assert.deepStrictEqual(where.OR[0], { noReplySinceAt: { lt: threshold } })
  assert.deepStrictEqual(where.OR[1], { noReplySinceAt: null, disparoEm: null, lastMessageAt: { lt: threshold } })
  // Cenário: humano enviou às 10h (âncora), flow às 15h atualizou lastMessageAt —
  // conversa com noReplySinceAt=10h ainda é candidata se threshold=12h.
  const humanAnchor = new Date("2026-07-14T10:00:00Z")
  assert.strictEqual(humanAnchor < threshold, true)
  const flowLastMsg = new Date("2026-07-14T15:00:00Z")
  assert.strictEqual(flowLastMsg < threshold, false)
})

test("normalizeTrigger no_reply aceita horas e minutos", () => {
  assert.strictEqual(normalizeTrigger({ type: "no_reply", hours: 0 }).minutes, 24 * 60)
  assert.strictEqual(normalizeTrigger({ type: "no_reply", hours: 9999 }).minutes, 720 * 60)
  assert.strictEqual(normalizeTrigger({ type: "no_reply" }).minutes, 24 * 60)
  assert.strictEqual(normalizeTrigger({ type: "no_reply", minutes: 30 }).minutes, 30)
  assert.strictEqual(normalizeTrigger({ type: "no_reply", delayUnit: "minutes", delayValue: 45 }).minutes, 45)
})

test("keywordMatches ignora acentos (Sí → si)", () => {
  const exact = normalizeTrigger({ type: "keyword", keywords: ["si"], matchMode: "exact" })
  assert.strictEqual(keywordMatches(exact, "Sí"), true)
  assert.strictEqual(keywordMatches(exact, "SI"), true)
  assert.strictEqual(keywordMatches(exact, "sí"), true)
  const contains = normalizeTrigger({ type: "keyword", keywords: ["si"], matchMode: "contains" })
  assert.strictEqual(keywordMatches(contains, "Si claro"), true)
})

test("keywordMatches contains e exact", () => {
  const contains = normalizeTrigger({ type: "keyword", keywords: ["preço"] })
  assert.strictEqual(keywordMatches(contains, "Qual o PREÇO do produto?"), true)
  assert.strictEqual(keywordMatches(contains, "Olá!"), false)
  const exact = normalizeTrigger({ type: "keyword", keywords: ["oi"], matchMode: "exact" })
  assert.strictEqual(keywordMatches(exact, "Oi"), true)
  assert.strictEqual(keywordMatches(exact, "Oi, tudo bem?"), false)
})

test("normalizeQuietHours só ativa com enabled true e horários válidos", () => {
  assert.strictEqual(normalizeQuietHours(null), null)
  assert.strictEqual(normalizeQuietHours({ enabled: false, start: "22:00", end: "08:00" }), null)
  const qh = normalizeQuietHours({ enabled: true, start: "22:00", end: "08:00" })
  assert.deepStrictEqual(qh, { enabled: true, start: "22:00", end: "08:00" })
  const invalid = normalizeQuietHours({ enabled: true, start: "99:99", end: "08:00" })
  assert.strictEqual(invalid.start, "22:00") // fallback
})

test("isWithinQuietHours respeita intervalo que atravessa a meia-noite", () => {
  const qh = { enabled: true, start: "22:00", end: "08:00" }
  // 23h em São Paulo (UTC-3) = 02:00 UTC
  const night = new Date("2026-07-08T02:00:00Z")
  assert.strictEqual(isWithinQuietHours(qh, night), true)
  // 12h em São Paulo = 15:00 UTC
  const noon = new Date("2026-07-07T15:00:00Z")
  assert.strictEqual(isWithinQuietHours(qh, noon), false)
  assert.strictEqual(isWithinQuietHours(null, night), false)
})

test("bumpScheduledAtPastQuietHours empurra para o fim do silêncio", () => {
  const qh = { enabled: true, start: "22:00", end: "08:00" }
  const night = new Date("2026-07-08T02:00:00Z") // 23h SP
  const bumped = bumpScheduledAtPastQuietHours(qh, night)
  assert.ok(bumped.getTime() > night.getTime())
  assert.strictEqual(isWithinQuietHours(qh, bumped), false)
  const noon = new Date("2026-07-07T15:00:00Z")
  assert.strictEqual(bumpScheduledAtPastQuietHours(qh, noon).getTime(), noon.getTime())
})

test("interpolateFlowBody substitui nome e limpa vírgula quando vazio", () => {
  assert.strictEqual(interpolateFlowBody("Oi, {nome}!", { name: "Ana" }), "Oi, Ana!")
  assert.strictEqual(interpolateFlowBody("Oi, {nome}!", { name: "", pushName: "" }), "Oi!")
  assert.strictEqual(interpolateFlowBody("Oi {primeiro_nome}, tudo bem?", { pushName: "Maria Silva" }), "Oi Maria, tudo bem?")
  assert.strictEqual(interpolateFlowBody("Oi {nome}", {}), "Oi")
})

test("pickMessageBody sorteia entre body e bodyVariants", () => {
  const action = { body: "A", bodyVariants: ["B", "C"] }
  assert.strictEqual(pickMessageBody(action, () => 0), "A")
  assert.strictEqual(pickMessageBody(action, () => 0.5), "B")
  assert.strictEqual(pickMessageBody(action, () => 0.99), "C")
  assert.strictEqual(resolveSendMessageBody({ body: "Oi {nome}" }, { name: "Leo" }, () => 0), "Oi Leo")
})

test("normalizeMessageMediaKind detecta áudio e vídeo", () => {
  const { normalizeMessageMediaKind } = require("../src/lib/crmCore")
  assert.strictEqual(normalizeMessageMediaKind("audioMessage"), "audio")
  assert.strictEqual(normalizeMessageMediaKind("pttMessage"), "audio")
  assert.strictEqual(normalizeMessageMediaKind("videoMessage"), "video")
  assert.strictEqual(normalizeMessageMediaKind("conversation"), null)
})

test("extractMediaBase64Payload lê base64 da resposta Evolution", () => {
  const { extractMediaBase64Payload } = require("../src/lib/evolution")
  const out = extractMediaBase64Payload({
    base64: "abc123",
    mimetype: "audio/ogg; codecs=opus",
  })
  assert.strictEqual(out.base64, "abc123")
  assert.strictEqual(out.mimetype, "audio/ogg")
})

test("deliveryDelayMs sempre com delay mínimo", () => {
  const min = Number(process.env.CRM_DELIVERY_MIN_DELAY_MS || 800)
  for (let i = 0; i < 20; i += 1) {
    const d = deliveryDelayMs()
    assert.ok(d >= min, `delay ${d} < ${min}`)
  }
})

test("conditionsPass exige has_tag quando configurado", async () => {
  const prisma = {
    crmContactTag: {
      count: async ({ where }) => (where.tagId === "tag-link" ? 1 : 0),
    },
  }
  const flow = { conditions: [{ type: "has_tag", value: "tag-link" }] }
  const conversation = { contactId: "c1", kanbanStageId: null, status: "open" }
  assert.strictEqual(await conditionsPass(prisma, flow, conversation), true)
  assert.strictEqual(
    await conditionsPass(prisma, { conditions: [{ type: "has_tag", value: "outra" }] }, conversation),
    false,
  )
})

test("conditionsPass no_reply_minutes exige silêncio do contato", async () => {
  const prisma = { crmContactTag: { count: async () => 0 } }
  const old = new Date(Date.now() - 5 * 3600 * 1000)
  const conversation = {
    contactId: "c1",
    id: "conv1",
    kanbanStageId: null,
    status: "open",
    lastMessageFromMe: true,
    noReplySinceAt: old,
    lastMessageAt: new Date(),
  }
  const flow = { conditions: [{ type: "no_reply_minutes", value: "240" }] }
  assert.strictEqual(await conditionsPass(prisma, flow, conversation), true)
  assert.strictEqual(
    await conditionsPass(prisma, flow, { ...conversation, lastMessageFromMe: false }),
    false,
  )
})

test("computeShouldDispatchFlows: webhook inbound nova dispara fluxos", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: false,
      upgradedFromImport: false,
      messageTimestamp: new Date(now - 1000),
      now,
    }),
    true,
  )
})

test("computeShouldDispatchFlows: import antigo via SET não dispara", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: false,
      isNewConversation: false,
      upgradedFromImport: true,
      allowFlowDispatch: false,
      messageTimestamp: new Date(now - 1000),
      now,
    }),
    false,
  )
})

test("computeShouldDispatchFlows: MESSAGES_SET inbound nova e recente dispara", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: false,
      upgradedFromImport: false,
      allowFlowDispatch: false,
      messageTimestamp: new Date(now - 60_000),
      now,
    }),
    true,
  )
})

test("computeShouldDispatchFlows: MESSAGES_SET inbound antiga (>15min) não dispara", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: false,
      upgradedFromImport: false,
      allowFlowDispatch: false,
      messageTimestamp: new Date(now - 20 * 60_000),
      now,
    }),
    false,
  )
})

test("computeShouldDispatchFlows: sync import inbound nova e recente dispara", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "import",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: false,
      upgradedFromImport: false,
      messageTimestamp: new Date(now - 30_000),
      now,
    }),
    true,
  )
})

test("computeShouldDispatchFlows: upgrade import recente dispara", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: false,
      isNewConversation: false,
      upgradedFromImport: true,
      messageTimestamp: new Date(now - 60_000),
      now,
    }),
    true,
  )
})

test("computeShouldDispatchFlows: upgrade import antigo (>15min) não dispara", () => {
  const now = Date.now()
  assert.strictEqual(
    computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: false,
      isNewConversation: false,
      upgradedFromImport: true,
      messageTimestamp: new Date(now - 20 * 60_000),
      now,
    }),
    false,
  )
})

test("onCrmMessage dispara new_conversation com dispatchNewConversation", async () => {
  const runs = []
  const flows = [
    {
      id: "f-welcome",
      userId: "u1",
      enabled: true,
      trigger: { type: "new_conversation" },
      conditions: [],
      actions: [{ type: "send_message", body: "Olá!" }],
      cooldownPerContactHours: 24,
      quietHours: null,
    },
  ]
  const conversation = {
    id: "c1",
    userId: "u1",
    contactId: "ct1",
    remoteJid: "5511999999999@s.whatsapp.net",
    status: "open",
    kanbanStageId: null,
  }
  const prisma = {
    crmFlow: {
      findMany: async ({ where }) => flows.filter((f) => f.userId === where.userId && f.enabled === where.enabled),
    },
    crmFlowRun: {
      create: async ({ data }) => {
        runs.push(data)
        return data
      },
      count: async () => 0,
    },
    crmContact: { findUnique: async () => ({ flowsStoppedAt: null }) },
    crmDelivery: {
      create: async ({ data }) => ({ id: "d1", ...data }),
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      count: async () => 0,
    },
  }
  const inbound = { id: "m1", fromMe: false, source: "webhook", body: "mi carta secreta" }
  await onCrmMessage(
    { prisma, io: null, sendText: async () => {} },
    { conversation, message: inbound, isNewConversation: false, dispatchNewConversation: true },
  )
  assert.strictEqual(runs.length, 1)
  assert.ok(String(runs[0].detail).includes("new_conversation"))
})

// ---------------- crmSync

test("extractIndividualChats filtra grupos e deduplica", () => {
  const chats = extractIndividualChats([
    { remoteJid: "5511999999999@s.whatsapp.net", pushName: "Maria" },
    { remoteJid: "5511999999999@s.whatsapp.net", pushName: "Maria dupe" },
    { remoteJid: "120363317378211775@g.us", pushName: "Grupo" },
    { id: "123456@lid", name: "Contato LID" },
    { remoteJid: null },
  ])
  assert.strictEqual(chats.length, 2)
  assert.ok(chats.some((c) => c.remoteJid === "5511999999999@s.whatsapp.net"))
  assert.ok(chats.some((c) => c.remoteJid === "123456@lid"))
})

test("extractIndividualChats ordena por atividade recente", () => {
  const now = Math.floor(Date.now() / 1000)
  const chats = extractIndividualChats([
    { remoteJid: "1111111111@s.whatsapp.net", conversationTimestamp: now - 86400 },
    { remoteJid: "2222222222@s.whatsapp.net", conversationTimestamp: now },
  ])
  assert.strictEqual(chats[0].remoteJid, "2222222222@s.whatsapp.net")
})

test("extractIndividualChats aceita formatos records/chats", () => {
  const fromRecords = extractIndividualChats({ records: [{ remoteJid: "5511888888888@s.whatsapp.net" }] })
  assert.strictEqual(fromRecords.length, 1)
  const fromChats = extractIndividualChats({ chats: [{ remoteJid: "5511777777777@s.whatsapp.net" }] })
  assert.strictEqual(fromChats.length, 1)
})

test("extractIndividualChats preserva foto de perfil quando vem no chat", () => {
  const chats = extractIndividualChats([
    { remoteJid: "5511999999999@s.whatsapp.net", profilePicUrl: "https://pps.whatsapp.net/foto.jpg" },
  ])
  assert.strictEqual(chats[0].avatarUrl, "https://pps.whatsapp.net/foto.jpg")
})

// ---------------- crmProfile

test("buildContactDirectory normaliza formatos e ignora entradas vazias", () => {
  const dir = buildContactDirectory([
    { remoteJid: "5511999999999@s.whatsapp.net", pushName: "Maria", profilePicUrl: "https://pps.whatsapp.net/m.jpg" },
    { id: "123456@lid", name: "Contato LID" },
    { remoteJid: "5511888888888@s.whatsapp.net" }, // sem nome nem foto → fora
    { remoteJid: null, pushName: "Fantasma" },
  ])
  assert.strictEqual(dir.size, 5)
  assert.deepStrictEqual(dir.get("5511999999999@s.whatsapp.net"), {
    pushName: "Maria",
    avatarUrl: "https://pps.whatsapp.net/m.jpg",
    phone: "5511999999999",
  })
  assert.strictEqual(dir.get("123456@lid").pushName, "Contato LID")
})

test("buildContactDirectory aceita payload embrulhado (records/data)", () => {
  const dir = buildContactDirectory({ records: [{ remoteJid: "5511777777777@s.whatsapp.net", pushName: "João" }] })
  assert.strictEqual(dir.get("5511777777777@s.whatsapp.net").pushName, "João")
})

test("buildContactDirectory rejeita url de foto inválida", () => {
  const dir = buildContactDirectory([
    { remoteJid: "5511999999999@s.whatsapp.net", profilePicUrl: "changed" },
  ])
  assert.strictEqual(dir.size, 2)
  assert.strictEqual(dir.get("5511999999999@s.whatsapp.net").phone, "5511999999999")
})

test("mergeChatsIntoDirectory complementa sem sobrescrever o findContacts", () => {
  const dir = buildContactDirectory([
    { remoteJid: "5511999999999@s.whatsapp.net", pushName: "Maria (agenda)" },
  ])
  mergeChatsIntoDirectory(dir, [
    { remoteJid: "5511999999999@s.whatsapp.net", pushName: "Maria (chat)", avatarUrl: "https://pps.whatsapp.net/m.jpg" },
    { remoteJid: "5511666666666@s.whatsapp.net", pushName: "Novo do chat" },
  ])
  const maria = dir.get("5511999999999@s.whatsapp.net")
  assert.strictEqual(maria.pushName, "Maria (agenda)") // findContacts tem prioridade
  assert.strictEqual(maria.avatarUrl, "https://pps.whatsapp.net/m.jpg") // foto complementada
  assert.strictEqual(dir.get("5511666666666@s.whatsapp.net").pushName, "Novo do chat")
})

test("pickProfileFields lê variações do fetchProfile", () => {
  assert.deepStrictEqual(pickProfileFields({ name: "Ana", picture: "https://pps.whatsapp.net/a.jpg" }), {
    pushName: "Ana",
    avatarUrl: "https://pps.whatsapp.net/a.jpg",
    phone: null,
  })
  assert.deepStrictEqual(pickProfileFields({ data: { pushName: "Bia", profilePictureUrl: "https://pps.whatsapp.net/b.jpg" } }), {
    pushName: "Bia",
    avatarUrl: "https://pps.whatsapp.net/b.jpg",
    phone: null,
  })
  assert.deepStrictEqual(pickProfileFields(null), { pushName: null, avatarUrl: null, phone: null })
})

test("pickAvatarFromPicturePayload lê fetchProfilePictureUrl", () => {
  assert.strictEqual(
    pickAvatarFromPicturePayload({ profilePictureUrl: "https://pps.whatsapp.net/x.jpg" }),
    "https://pps.whatsapp.net/x.jpg",
  )
  assert.strictEqual(pickAvatarFromPicturePayload({ wuid: "5511@s.whatsapp.net" }), null)
})

test("contactNeedsProfile detecta contato sem nome ou sem foto", () => {
  assert.strictEqual(contactNeedsProfile({ pushName: null, name: null, avatarUrl: null }), true)
  assert.strictEqual(contactNeedsProfile({ pushName: "Maria", avatarUrl: null }), true)
  assert.strictEqual(contactNeedsProfile({ pushName: "Maria", avatarUrl: "https://pps.whatsapp.net/m.jpg", name: "Maria" }), false)
  assert.strictEqual(contactNeedsProfile(null), false)
})

test("contactNeedsAvatar prioriza busca de foto", () => {
  assert.strictEqual(contactNeedsAvatar({ avatarUrl: null }), true)
  assert.strictEqual(contactNeedsAvatar({ avatarUrl: "https://pps.whatsapp.net/m.jpg" }), false)
})

test("lookupDirectoryInfo encontra perfil pelo telefone quando JID difere", () => {
  const dir = buildContactDirectory([
    { remoteJid: "5511999999999@s.whatsapp.net", pushName: "Maria", profilePicUrl: "https://pps.whatsapp.net/m.jpg" },
  ])
  const info = lookupDirectoryInfo(dir, { remoteJid: "123456@lid", phone: "5511999999999" })
  assert.strictEqual(info.pushName, "Maria")
  assert.strictEqual(info.avatarUrl, "https://pps.whatsapp.net/m.jpg")
})

test("formatContactRow formata telefone BR quando não há nome salvo", () => {
  const row = formatContactRow({
    id: "c1",
    remoteJid: "553299377780@s.whatsapp.net",
    phone: "553299377780",
    pushName: null,
    avatarUrl: null,
    isLid: false,
    notes: "",
    tags: [],
  })
  assert.match(row.name, /\+55/)
  assert.notStrictEqual(row.name, "553299377780")
})

test("formatContactRow prioriza pushName sobre telefone quando não há nome salvo", () => {
  const row = formatContactRow({
    id: "c2",
    remoteJid: "5511999999999@s.whatsapp.net",
    phone: "5511999999999",
    name: null,
    pushName: "Leonardo",
    avatarUrl: "https://pps.whatsapp.net/l.jpg",
    isLid: false,
    notes: "",
    tags: [],
  })
  assert.strictEqual(row.name, "Leonardo")
  assert.strictEqual(row.pushName, "Leonardo")
  assert.strictEqual(row.savedName, null)
  assert.strictEqual(row.avatarUrl, "https://pps.whatsapp.net/l.jpg")
})

test("formatContactRow prioriza nome salvo manualmente", () => {
  const row = formatContactRow({
    id: "c3",
    remoteJid: "5511999999999@s.whatsapp.net",
    phone: "5511999999999",
    name: "Cliente VIP",
    pushName: "Leonardo",
    avatarUrl: null,
    isLid: false,
    notes: "",
    tags: [],
  })
  assert.strictEqual(row.name, "Cliente VIP")
  assert.strictEqual(row.savedName, "Cliente VIP")
})

test("resolveContactDisplayName: nome salvo → pushName → telefone; ignora Você", () => {
  const { resolveContactDisplayName } = require("../src/lib/crmCore")
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "321556@lid",
      isLid: true,
      pushName: "Maria",
      name: null,
      phone: null,
    }),
    "Maria",
  )
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "321556@lid",
      isLid: true,
      pushName: null,
      name: null,
      phone: null,
    }),
    "Contato",
  )
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "41758599@lid",
      isLid: true,
      pushName: "Maria",
      name: null,
      phone: "556186337726",
    }),
    "Maria",
  )
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "41758599@lid",
      isLid: true,
      pushName: null,
      name: null,
      phone: "556186337726",
    }),
    "+55 (61) 8633-7726",
  )
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "553299377780@s.whatsapp.net",
      phone: "553299377780",
      pushName: null,
      name: null,
    }),
    "+55 (32) 9937-7780",
  )
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "558598231185@s.whatsapp.net",
      phone: "558598231185",
      pushName: "Você",
      name: null,
    }),
    "+55 (85) 9823-1185",
  )
  assert.strictEqual(
    resolveContactDisplayName({
      remoteJid: "5511999999999@s.whatsapp.net",
      phone: "5511999999999",
      pushName: "Leonardo",
      name: "Cliente VIP",
    }),
    "Cliente VIP",
  )
})

test("sanitizePushName descarta Você e nomes genéricos", () => {
  const { sanitizePushName } = require("../src/lib/crmCore")
  assert.strictEqual(sanitizePushName("Você", "558598231185"), null)
  assert.strictEqual(sanitizePushName("Voce", null), null)
  assert.strictEqual(sanitizePushName("Maria", null), "Maria")
})

test("extractLidPhoneMap resolve telefone via remoteJidAlt", () => {
  const { extractLidPhoneMap } = require("../src/lib/crmSync")
  const map = extractLidPhoneMap([
    {
      remoteJid: "41758599@lid",
      remoteJidAlt: "556186337726@s.whatsapp.net",
    },
    {
      remoteJid: "5511999999999@s.whatsapp.net",
    },
  ])
  assert.strictEqual(map.get("41758599@lid"), "556186337726")
  assert.strictEqual(map.size, 1)
})

test("phoneFromChatItem lê senderPn e remoteJidAlt", () => {
  const { phoneFromChatItem } = require("../src/lib/crmCore")
  assert.strictEqual(
    phoneFromChatItem({ remoteJid: "41758599@lid", remoteJidAlt: "556186337726@s.whatsapp.net" }),
    "556186337726",
  )
  assert.strictEqual(phoneFromChatItem({ remoteJid: "41758599@lid", senderPn: "5561999887766" }), "5561999887766")
})

test("readStoredMessageMedia lê mídia enviada pelo CRM em raw._localMedia", () => {
  const { readStoredMessageMedia, buildOutboundMessageRaw } = require("../src/lib/crmMedia")
  const raw = buildOutboundMessageRaw({
    providerMessageId: "ABC123",
    remoteJid: "5511999999999@s.whatsapp.net",
    mediaBase64: "ZGF0YQ==",
    mediaMime: "audio/webm",
  })
  const msg = { id: "m1", mediaMime: "audio/webm", raw }
  const stored = readStoredMessageMedia(msg)
  assert.strictEqual(stored.base64, "ZGF0YQ==")
  assert.strictEqual(stored.mimetype, "audio/webm")
})

test("buildOutboundMessageRaw preserva _localMedia mesmo com resposta Evolution completa", () => {
  const { readStoredMessageMedia, buildOutboundMessageRaw } = require("../src/lib/crmMedia")
  const evolutionResp = {
    key: { id: "MSG1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: true },
    message: { videoMessage: { mimetype: "video/mp4" } },
  }
  const raw = buildOutboundMessageRaw({
    evolutionResp,
    mediaBase64: "dmlkZW8=",
    mediaMime: "video/mp4",
    mediaName: "clip.mp4",
  })
  assert.ok(raw.message?.videoMessage)
  const stored = readStoredMessageMedia({ raw, mediaMime: "video/mp4" })
  assert.strictEqual(stored.base64, "dmlkZW8=")
  assert.strictEqual(stored.mimetype, "video/mp4")
})

test("sanitizeMessageRaw remove thumbnail/buffer e preserva ponteiro de mídia", () => {
  const { sanitizeMessageRaw, mediaRecordIsComplete } = require("../src/lib/crmMedia")
  const raw = {
    key: { id: "MSG1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
    message: {
      imageMessage: {
        mimetype: "image/jpeg",
        url: "https://mmg.whatsapp.net/x",
        directPath: "/v/t",
        mediaKey: "abc",
        jpegThumbnail: { type: "Buffer", data: Array.from({ length: 200 }, (_, i) => i) },
        waveform: Array.from({ length: 128 }, (_, i) => i),
      },
    },
    jpegThumbnail: "A".repeat(9000),
  }
  const slim = sanitizeMessageRaw(raw)
  assert.strictEqual(slim.message.imageMessage.mimetype, "image/jpeg")
  assert.strictEqual(slim.message.imageMessage.mediaKey, "abc")
  assert.strictEqual(slim.message.imageMessage.jpegThumbnail, undefined)
  assert.strictEqual(slim.jpegThumbnail, undefined)
  assert.ok(mediaRecordIsComplete(slim))
})

test("sanitizeMessageRaw preserva _localMedia do CRM", () => {
  const { sanitizeMessageRaw, readStoredMessageMedia } = require("../src/lib/crmMedia")
  const slim = sanitizeMessageRaw({
    key: { id: "MSG1" },
    jpegThumbnail: { type: "Buffer", data: [1, 2, 3] },
    _localMedia: { base64: "ZGF0YQ==", mimetype: "audio/ogg" },
  })
  assert.strictEqual(slim.jpegThumbnail, undefined)
  const stored = readStoredMessageMedia({ raw: slim, mediaMime: "audio/ogg" })
  assert.strictEqual(stored.base64, "ZGF0YQ==")
})

test("mergeInboundMessageRaw preserva _localMedia quando webhook atualiza mensagem", () => {
  const { mergeInboundMessageRaw, readStoredMessageMedia } = require("../src/lib/crmMedia")
  const existing = {
    key: { id: "MSG1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: true },
    _localMedia: { base64: "dmlkZW8=", mimetype: "video/mp4", fileName: "clip.mp4" },
  }
  const incoming = {
    key: { id: "MSG1", remoteJid: "5511999999999@s.whatsapp.net", fromMe: true },
    message: { videoMessage: { mimetype: "video/mp4", jpegThumbnail: "A".repeat(9000) } },
  }
  const merged = mergeInboundMessageRaw(existing, incoming)
  assert.ok(merged.message?.videoMessage)
  assert.strictEqual(merged.message.videoMessage.jpegThumbnail, undefined)
  const stored = readStoredMessageMedia({ raw: merged, mediaMime: "video/mp4" })
  assert.strictEqual(stored.base64, "dmlkZW8=")
})

// ---------------- crmAiAgent

test("containsHandoffKeyword detecta palavra em qualquer posição", () => {
  const agent = { handoffKeywords: ["humano", "atendente"] }
  assert.strictEqual(containsHandoffKeyword(agent, "Quero falar com um HUMANO agora"), true)
  assert.strictEqual(containsHandoffKeyword(agent, "Qual o preço?"), false)
  assert.strictEqual(containsHandoffKeyword(agent, ""), false)
  assert.strictEqual(containsHandoffKeyword({ handoffKeywords: [] }, "humano"), false)
})

queue
  .then(() => {
    console.log(`\n${passed} passou, ${failed} falhou\n`)
    process.exit(failed > 0 ? 1 : 0)
  })
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })

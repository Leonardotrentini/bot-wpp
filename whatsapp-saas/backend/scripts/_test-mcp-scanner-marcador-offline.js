/**
 * Testes offline do marcador do MCP scanner (sem banco): Prisma fake em memória.
 *   node scripts/_test-mcp-scanner-marcador-offline.js
 * Usa as libs REAIS de orçamento/venda (crmContactActivity) para garantir datas retroativas,
 * io=null (sem fluxos) e skipTracking.
 */
const assert = require("node:assert/strict")
const Module = require("node:module")
const path = require("node:path")

process.env.SCANNER_WRITE_ENABLED = "true"
process.env.SCANNER_WRITE_CONTAS = "acc-1"

const SRC = path.join(__dirname, "..", "src")
let seq = 0
const cid = (p) => `${p}-${++seq}`

// ---------------- estado ----------------
const S = {
  users: [{ id: "acc-1", name: "Loja Teste", email: "loja@x.com" }, { id: "acc-2", name: "Outra", email: "o@x.com" }],
  convos: [],
  contacts: [],
  messages: [],
  tags: [],
  contactTags: [],
  activities: [],
  stages: [
    { id: "st-novo", userId: "acc-1", name: "Novo", sortOrder: 0 },
    { id: "st-fech", userId: "acc-1", name: "Fechado", sortOrder: 5 },
  ],
  marks: [],
  logs: [],
  flowsFired: 0,
  meta: { qualified: [], quote: [], purchase: [] },
  integration: { enabled: true, sendQuotes: true, sendPurchases: true, pixelId: "p", accessToken: "t" },
}

function reset() {
  S.convos = []
  S.contacts = []
  S.messages = []
  S.tags = []
  S.contactTags = []
  S.activities = []
  S.marks = []
  S.logs = []
  S.flowsFired = 0
  S.meta = { qualified: [], quote: [], purchase: [] }
}

const matches = (row, where = {}) =>
  Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true
    if (k === "OR") return v.some((w) => matches(row, w))
    if (k === "NOT") return !matches(row, v)
    if (k === "tag") return matches(S.tags.find((t) => t.id === row.tagId) || {}, v)
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(row[k])
      if ("equals" in v) return String(row[k] || "").toLowerCase() === String(v.equals).toLowerCase()
      if ("startsWith" in v) return String(row[k] || "").startsWith(v.startsWith)
      if ("endsWith" in v) return String(row[k] || "").endsWith(v.endsWith)
      if ("gte" in v || "lte" in v) return (!v.gte || row[k] >= v.gte) && (!v.lte || row[k] <= v.lte)
      return true
    }
    return row[k] === v
  })

const withTags = (c) =>
  c && { ...c, tags: S.contactTags.filter((l) => l.contactId === c.id).map((l) => ({ ...l, tag: S.tags.find((t) => t.id === l.tagId) })) }
const sortDesc = (rows, key = "createdAt") => [...rows].sort((a, b) => b[key] - a[key])

const fake = {
  user: {
    findUnique: async ({ where }) => S.users.find((u) => u.id === where.id) || null,
    findMany: async ({ where }) => S.users.filter((u) => matches(u, where.name ? { name: where.name } : {})),
  },
  whatsAppConnection: { findMany: async () => [] },
  crmConversation: {
    findFirst: async ({ where }) => S.convos.find((c) => matches(c, where)) || null,
    findMany: async ({ where }) => S.convos.filter((c) => matches(c, where)),
    update: async ({ where, data }) => Object.assign(S.convos.find((c) => c.id === where.id), data),
  },
  crmContact: {
    findFirst: async ({ where, include }) => {
      const c = S.contacts.find((x) => matches(x, where))
      if (!c) return null
      let out = include?.tags ? withTags(c) : c
      if (include?.conversation) out = { ...out, conversation: S.convos.find((v) => v.contactId === c.id) || null }
      return out
    },
    findUnique: async ({ where, include }) => {
      const c = S.contacts.find((x) => x.id === where.id)
      return include?.tags ? withTags(c) : c || null
    },
    findMany: async ({ where }) => S.contacts.filter((c) => matches(c, where)),
    update: async ({ where, data, include }) => {
      const c = Object.assign(S.contacts.find((x) => x.id === where.id), data)
      return include?.tags ? withTags(c) : c
    },
  },
  crmTag: {
    findFirst: async ({ where }) => S.tags.find((t) => matches(t, where)) || null,
    create: async ({ data }) => {
      const t = { id: cid("tag"), ...data }
      S.tags.push(t)
      return t
    },
  },
  crmContactTag: {
    findMany: async ({ where, include }) =>
      S.contactTags.filter((l) => matches(l, where)).map((l) => (include?.tag ? { ...l, tag: S.tags.find((t) => t.id === l.tagId) } : l)),
    findUnique: async ({ where }) =>
      S.contactTags.find((l) => l.contactId === where.contactId_tagId.contactId && l.tagId === where.contactId_tagId.tagId) || null,
    create: async ({ data }) => {
      if (S.contactTags.some((l) => l.contactId === data.contactId && l.tagId === data.tagId)) {
        const e = new Error("unique")
        e.code = "P2002"
        throw e
      }
      const l = { id: cid("ct"), createdAt: new Date(), ...data }
      S.contactTags.push(l)
      return l
    },
    deleteMany: async ({ where }) => {
      const before = S.contactTags.length
      S.contactTags = S.contactTags.filter((l) => !matches(l, where))
      return { count: before - S.contactTags.length }
    },
  },
  crmContactActivity: {
    create: async ({ data }) => {
      const a = { id: cid("act"), createdAt: new Date(), ...data }
      S.activities.push(a)
      return a
    },
    findFirst: async ({ where }) => sortDesc(S.activities.filter((a) => matches(a, where)))[0] || null,
    findMany: async ({ where }) => sortDesc(S.activities.filter((a) => matches(a, where))),
    update: async ({ where, data }) => Object.assign(S.activities.find((a) => a.id === where.id), data),
    count: async ({ where }) => S.activities.filter((a) => matches(a, where)).length,
    delete: async ({ where }) => {
      S.activities = S.activities.filter((a) => a.id !== where.id)
    },
    deleteMany: async ({ where }) => {
      const before = S.activities.length
      S.activities = S.activities.filter((a) => !matches(a, where))
      return { count: before - S.activities.length }
    },
  },
  crmKanbanStage: { findMany: async ({ where }) => S.stages.filter((s) => s.userId === where.userId) },
  crmMessage: {
    findFirst: async ({ where }) => S.messages.find((m) => matches(m, where)) || null,
    findMany: async ({ where }) => S.messages.filter((m) => matches(m, where)),
  },
  scannerMarcacao: {
    create: async ({ data }) => {
      const m = { id: cid("mk"), criadoEm: new Date(), desfeitoEm: null, parentId: null, ...data }
      S.marks.push(m)
      return m
    },
    findFirst: async ({ where }) => S.marks.find((m) => matches(m, where)) || null,
    findMany: async ({ where }) => S.marks.filter((m) => matches(m, where)),
    update: async ({ where, data }) => Object.assign(S.marks.find((m) => m.id === where.id), data),
  },
  scannerAccessLog: { create: async ({ data }) => S.logs.push(data) },
  $queryRaw: async () => [],
}

const stubs = {
  "@prisma/client": { Prisma: { join: (a) => a }, PrismaClient: class {} },
  [path.join(SRC, "lib/prismaReadonly")]: { getPrismaReadonly: () => fake },
  [path.join(SRC, "lib/prisma")]: { prisma: fake },
  [path.join(SRC, "lib/crmCore")]: {
    CONVERSATION_INCLUDE: {},
    emitCrmEvent: () => {},
    formatConversationRow: (c) => c,
    formatContactRow: (c) => c,
    normalizeMessageMediaKind: (t) => {
      const s = String(t || "").toLowerCase()
      if (s.includes("image")) return "image"
      if (s.includes("document")) return "document"
      if (s.includes("audio")) return "audio"
      return null
    },
  },
  [path.join(SRC, "lib/crmFlows")]: {
    notifyTagAddedForContact: async () => {
      S.flowsFired += 1
    },
  },
  [path.join(SRC, "lib/metaConversions")]: {
    META_EVENT_MAX_AGE_MS: 7 * 86400000,
    resolveMetaIntegrationForTracking: async () => ({ integration: S.integration }),
    trackLeadQualifiedEvent: async (_p, { eventTime }) => {
      S.meta.qualified.push(eventTime)
      return { sent: true }
    },
    trackCrmQuoteEvent: async (_p, { eventTime, amount }) => {
      S.meta.quote.push({ eventTime, amount })
      return { sent: true }
    },
    trackCrmPurchaseEvent: async (_p, { eventTime, amount }) => {
      S.meta.purchase.push({ eventTime, amount })
      return { sent: true }
    },
  },
  [path.join(SRC, "lib/mcpAudioTranscript")]: {
    loadAudioPayloadForMessage: async () => ({ base64: Buffer.from("fakejpeg").toString("base64"), mimetype: "image/jpeg" }),
  },
  [path.join(SRC, "mcp/tools")]: {
    findConversationByIdOrPhone: async (userId, { conversationId }) =>
      S.convos.find((c) => c.id === conversationId && c.userId === userId) || null,
  },
  [path.join(SRC, "mcp/deps")]: { getMcpCrmDeps: () => ({ prisma: fake, io: { to: () => ({ emit() {} }) } }) },
}

const origLoad = Module._load
Module._load = function (request, parent, isMain) {
  if (stubs[request]) return stubs[request]
  if (request.startsWith(".")) {
    const resolved = path.resolve(path.dirname(parent.filename), request).replace(/\.js$/, "")
    if (stubs[resolved]) return stubs[resolved]
  }
  return origLoad.apply(this, arguments)
}

const M = require("../src/mcp/scanner/marcador")
const actor = { email: "vestocooficial@gmail.com", userId: "u-admin" }

function seed({ account = "acc-1", stage = "st-novo", daysAgo = 2 } = {}) {
  const contact = { id: cid("c"), userId: account, name: "Maria Souza", phone: "5547999887766", customFields: {} }
  S.contacts.push(contact)
  const convo = { id: cid("cv"), userId: account, contactId: contact.id, kanbanStageId: stage, remoteJid: "x@s.whatsapp.net" }
  S.convos.push(convo)
  const ts = new Date(Date.now() - daysAgo * 86400000)
  const proof = { id: cid("msg"), userId: account, conversationId: convo.id, fromMe: false, timestamp: ts, type: "imageMessage", body: "segue o comprovante" }
  const price = { id: cid("msg"), userId: account, conversationId: convo.id, fromMe: true, timestamp: new Date(ts.getTime() - 3600000), type: "text", body: "total R$ 1.250,00" }
  S.messages.push(proof, price)
  return { contact, convo, proof, price }
}

let passed = 0
async function t(name, fn) {
  reset()
  try {
    await fn()
    passed += 1
    console.log("ok  -", name)
  } catch (err) {
    console.error("FAIL-", name)
    console.error(err)
    process.exitCode = 1
  }
}

;(async () => {
  await t("parse de valor e data", () => {
    assert.equal(M.parseAmount("1.250,90"), 1250.9)
    assert.equal(M.parseAmount("1250.90"), 1250.9)
    assert.equal(M.parseAmount(980), 980)
    assert.equal(M.parseAmount("0"), null)
    assert.equal(M.parseEventTime("2026-12-01 14:30").toISOString(), "2026-12-01T17:30:00.000Z")
    assert.equal(M.parseEventTime("lixo"), null)
    assert.equal(M.isDryRun({}), true)
    assert.equal(M.isDryRun({ dry_run: "false" }), false)
  })

  await t("dry_run (padrão) não grava nada", async () => {
    const { convo, proof } = seed()
    const r = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 1250, evidencia_message_id: proof.id })
    assert.equal(r.dry_run, true)
    assert.equal(S.activities.length, 0)
    assert.equal(S.marks.length, 0)
    assert.equal(S.contactTags.length, 0)
    assert.ok(r.passos.some((p) => p.passo.startsWith("orçamento automático")))
    assert.ok(S.logs.length >= 1, "dry_run também vai pro log")
  })

  await t("conta fora de SCANNER_WRITE_CONTAS é recusada", async () => {
    const { convo, proof } = seed({ account: "acc-2" })
    const r = await M.registrarVenda(actor, { conta: "acc-2", conversation_id: convo.id, valor: 10, evidencia_message_id: proof.id, dry_run: false })
    assert.equal(r.ok, false)
    assert.match(r.erro, /SCANNER_WRITE_CONTAS/)
    assert.equal(S.activities.length, 0)
  })

  await t("venda sem orçamento: cria orçamento 1 min antes + venda com data do comprovante, sem fluxo", async () => {
    const { convo, contact, proof } = seed({ daysAgo: 20 })
    const r = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: "1.250,00", evidencia_message_id: proof.id, dry_run: false })
    assert.equal(r.status, "aplicado", JSON.stringify(r))
    const quote = S.activities.find((a) => a.type === "quote_saved")
    const sale = S.activities.find((a) => a.type === "purchase_confirmed")
    assert.ok(quote && sale)
    assert.equal(sale.createdAt.getTime(), proof.timestamp.getTime())
    assert.equal(quote.createdAt.getTime(), proof.timestamp.getTime() - 60000)
    assert.equal(sale.payload.source, "scanner")
    assert.equal(sale.payload.amount, 1250)
    assert.equal(S.flowsFired, 0, "nenhum fluxo disparado")
    assert.equal(S.convos.find((c) => c.id === convo.id).kanbanStageId, "st-fech")
    assert.equal(contact.customFields.purchase.confirmedAt, proof.timestamp.toISOString())
    assert.equal(S.meta.purchase.length + S.meta.quote.length, 0, "enviar_meta=false não manda nada")
    const marks = S.marks.filter((m) => !m.desfeitoEm)
    assert.equal(marks.length, 2)
    assert.equal(marks.find((m) => m.tipo === "orcamento").parentId, r.marcacao_id)
  })

  await t("venda idempotente por evidência", async () => {
    const { convo, proof } = seed()
    const args = { conta: "acc-1", conversation_id: convo.id, valor: 500, evidencia_message_id: proof.id, dry_run: false }
    await M.registrarVenda(actor, args)
    const r2 = await M.registrarVenda(actor, args)
    assert.equal(r2.status, "ja_marcado")
    assert.equal(S.activities.filter((a) => a.type === "purchase_confirmed").length, 1)
  })

  await t("venda exige evidência", async () => {
    const { convo } = seed()
    const r = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 500 })
    assert.equal(r.ok, false)
  })

  await t("avisa possível comprovante repetido (mesmo valor ±3 dias)", async () => {
    const { convo, proof } = seed()
    const proof2 = { ...proof, id: cid("msg"), timestamp: new Date(proof.timestamp.getTime() + 3600000) }
    S.messages.push(proof2)
    await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 500, evidencia_message_id: proof.id, dry_run: false })
    const r = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 500, evidencia_message_id: proof2.id })
    assert.ok(r.avisos.some((a) => /repetido/.test(a)))
  })

  await t("enviar_meta: envia com hora real se < 7 dias; não envia se > 7 dias", async () => {
    const recent = seed({ daysAgo: 2 })
    const r1 = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: recent.convo.id, valor: 300, evidencia_message_id: recent.proof.id, enviar_meta: true, dry_run: false })
    assert.equal(r1.status, "aplicado")
    assert.equal(S.meta.purchase.length, 1)
    assert.equal(new Date(S.meta.purchase[0].eventTime).getTime(), recent.proof.timestamp.getTime())
    const old = seed({ daysAgo: 30 })
    const r2 = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: old.convo.id, valor: 300, evidencia_message_id: old.proof.id, enviar_meta: true, dry_run: false })
    assert.equal(r2.status, "aplicado")
    assert.equal(S.meta.purchase.length, 1, "evento velho não foi para a Meta")
    assert.match(r2.passos.find((p) => p.passo.startsWith("venda")).meta.motivo, /7 dias/)
  })

  await t("qualificado: tag nativa com data real, sem fluxo, idempotente", async () => {
    const { convo, contact, proof } = seed({ daysAgo: 10 })
    const r = await M.marcarQualificado(actor, { conta: "acc-1", conversation_id: convo.id, evidencia_message_id: proof.id, dry_run: false })
    assert.equal(r.status, "aplicado", JSON.stringify(r))
    const tag = S.tags.find((x) => x.name === "QUALIFICADO")
    const link = S.contactTags.find((l) => l.contactId === contact.id && l.tagId === tag.id)
    assert.equal(link.createdAt.getTime(), proof.timestamp.getTime())
    assert.equal(S.flowsFired, 0)
    assert.equal(S.meta.qualified.length, 0)
    const r2 = await M.marcarQualificado(actor, { conta: "acc-1", conversation_id: convo.id, evidencia_message_id: proof.id, dry_run: false })
    assert.equal(r2.status, "ja_marcado")
  })

  await t("orçamento: 1 por contato", async () => {
    const { convo, price } = seed()
    const r = await M.registrarOrcamento(actor, { conta: "acc-1", conversation_id: convo.id, valor: 1250, evidencia_message_id: price.id, dry_run: false })
    assert.equal(r.status, "aplicado")
    const r2 = await M.registrarOrcamento(actor, { conta: "acc-1", conversation_id: convo.id, valor: 999, event_time: "2026-12-01 10:00", dry_run: false })
    assert.equal(r2.status, "ja_tem_orcamento")
    assert.equal(S.activities.filter((a) => a.type === "quote_saved").length, 1)
  })

  await t("desfazer venda desfaz o orçamento automático e restaura a etapa", async () => {
    const { convo, contact, proof } = seed()
    const r = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 700, evidencia_message_id: proof.id, dry_run: false })
    const prev = await M.desfazerMarcacao(actor, { conta: "acc-1", marcacao_id: r.marcacao_id })
    assert.equal(prev.dry_run, true)
    assert.equal(prev.marcacoes.length, 2)
    const u = await M.desfazerMarcacao(actor, { conta: "acc-1", marcacao_id: r.marcacao_id, dry_run: false })
    assert.equal(u.status, "desfeito")
    assert.equal(S.activities.filter((a) => ["quote_saved", "purchase_confirmed", "stage_changed"].includes(a.type)).length, 0)
    assert.equal(S.contactTags.filter((l) => l.contactId === contact.id).length, 0)
    assert.equal(S.convos.find((c) => c.id === convo.id).kanbanStageId, "st-novo")
    assert.ok(S.marks.every((m) => m.desfeitoEm))
    assert.equal(contact.customFields.purchase, undefined)
    assert.equal(contact.customFields.quote, undefined)
  })

  await t("venda retroativa mais antiga não sobrescreve a última venda do contato", async () => {
    const { convo, contact, proof } = seed({ daysAgo: 1 })
    await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 900, evidencia_message_id: proof.id, dry_run: false })
    const older = { ...proof, id: cid("msg"), timestamp: new Date(Date.now() - 40 * 86400000) }
    S.messages.push(older)
    await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 200, evidencia_message_id: older.id, dry_run: false })
    assert.equal(contact.customFields.purchase.amount, 900)
    assert.equal(S.activities.filter((a) => a.type === "purchase_confirmed").length, 2)
  })

  await t("ver_midia devolve imagem do comprovante", async () => {
    const { proof } = seed()
    const r = await M.verMidia(actor, { conta: "acc-1", message_id: proof.id })
    assert.equal(r.ok, true)
    assert.equal(r.image.mime, "image/jpeg")
    assert.equal(r.info.autor, "lead")
  })

  await t("listar_marcacoes traz totais ativos", async () => {
    const { convo, proof } = seed()
    await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 450, evidencia_message_id: proof.id, dry_run: false })
    const r = await M.listarMarcacoes(actor, { conta: "acc-1" })
    assert.equal(r.totais_ativos.venda, 1)
    assert.equal(r.totais_ativos.orcamento, 1)
    assert.equal(r.totais_ativos.valor_vendas, 450)
    assert.ok(!JSON.stringify(r).includes("999887766"), "telefone mascarado")
  })

  await t("marcador desligado não executa", async () => {
    process.env.SCANNER_WRITE_ENABLED = "false"
    const { convo, proof } = seed()
    const r = await M.registrarVenda(actor, { conta: "acc-1", conversation_id: convo.id, valor: 1, evidencia_message_id: proof.id, dry_run: false })
    process.env.SCANNER_WRITE_ENABLED = "true"
    assert.equal(r.ok, false)
    assert.equal(S.activities.length, 0)
  })

  await t("servidor MCP: com SCANNER_WRITE_ENABLED registra 9 leitura + 7 marcador; desligado só 9", async () => {
    const { createScannerMcpServer, SCANNER_TOOL_NAMES, SCANNER_WRITE_TOOL_NAMES } = require("../src/mcp/scanner/createScannerServer")
    const on = Object.keys(createScannerMcpServer(actor)._registeredTools || {})
    assert.deepEqual(on.sort(), [...SCANNER_TOOL_NAMES, ...SCANNER_WRITE_TOOL_NAMES].sort())
    process.env.SCANNER_WRITE_ENABLED = "false"
    const off = Object.keys(createScannerMcpServer(actor)._registeredTools || {})
    process.env.SCANNER_WRITE_ENABLED = "true"
    assert.deepEqual(off.sort(), [...SCANNER_TOOL_NAMES].sort())
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
    const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js")
    const [a, b] = InMemoryTransport.createLinkedPair()
    const server = createScannerMcpServer(actor)
    await server.connect(a)
    const client = new Client({ name: "t", version: "1" })
    await client.connect(b)
    const { tools } = await client.listTools()
    const venda = tools.find((x) => x.name === "registrar_venda")
    assert.ok(venda.description.startsWith("ESCRITA"))
    assert.deepEqual(venda.inputSchema.required.sort(), ["conta", "evidencia_message_id", "valor"].sort())
    await client.close()
  })

  console.log(`\n${passed} testes ok${process.exitCode ? " — HÁ FALHAS" : ""}`)
})()

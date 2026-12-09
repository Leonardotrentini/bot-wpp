/**
 * Testes locais das correções a–d (caso José Rian), com banco EM MEMÓRIA e envio falso.
 * Nada vai para o WhatsApp nem para o banco real.
 *
 *  a) pausar fluxo cancela execuções pendentes (inclusive no delay) e a fila não envia
 *  b) ligar "IA ativa" tira ATENDIMENTO HUMANO; desligar aplica
 *  c) liberar o SDR com a última msg do lead pendente → SDR enfileira a resposta só nessa conversa
 *  d) BOAS VINDAS (new_conversation) só sem nenhuma mensagem anterior
 *
 * Uso: node scripts/test-sdr-fixes-abcd.js
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-local-nao-usada"
process.env.AI_SDR_DEBOUNCE_MIN_MS = "600000" // o timer do burst nunca dispara durante o teste
process.env.AI_SDR_DEBOUNCE_MAX_MS = "600000"

const VESTO = "cmwehh3490rbpmt01rfyypirl"
let pass = 0
let fail = 0
const ok = (cond, label) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`)
}

// ── banco em memória genérico ─────────────────────────────────────────────
function matchValue(v, cond) {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
    if ("in" in cond && !cond.in.includes(v)) return false
    if ("notIn" in cond && cond.notIn.includes(v)) return false
    if ("not" in cond && v === cond.not) return false
    if ("equals" in cond && v !== cond.equals) return false
    if ("lt" in cond && !(v != null && new Date(v) < new Date(cond.lt))) return false
    if ("lte" in cond && !(v != null && new Date(v) <= new Date(cond.lte))) return false
    if ("gt" in cond && !(v != null && new Date(v) > new Date(cond.gt))) return false
    if ("gte" in cond && !(v != null && new Date(v) >= new Date(cond.gte))) return false
    if ("startsWith" in cond && !String(v || "").startsWith(cond.startsWith)) return false
    return true
  }
  if (cond instanceof Date) return v && new Date(v).getTime() === cond.getTime()
  return v === cond
}
function matches(row, where = {}) {
  for (const [k, cond] of Object.entries(where || {})) {
    if (k === "AND") {
      if (!cond.every((w) => matches(row, w))) return false
      continue
    }
    if (k === "OR") {
      if (!cond.some((w) => matches(row, w))) return false
      continue
    }
    if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond) && row[k] && typeof row[k] === "object" && !(row[k] instanceof Date)) continue
    if (k === "tag" || k === "contact" || k === "conversation") continue // filtros de relação: ignorados
    if (!matchValue(row[k], cond)) return false
  }
  return true
}

function createDb() {
  const tables = {}
  const t = (m) => (tables[m] = tables[m] || [])
  let seq = 0
  const writes = []
  const joins = {
    crmContactTag: (r) => ({ ...r, tag: t("crmTag").find((x) => x.id === r.tagId) || null }),
    crmContact: (r) => ({ ...r, tags: t("crmContactTag").filter((l) => l.contactId === r.id).map(joins.crmContactTag) }),
    crmConversation: (r) => ({
      ...r,
      contact: r.contactId ? joins.crmContact(t("crmContact").find((c) => c.id === r.contactId) || { id: r.contactId }) : null,
      kanbanStage: null,
    }),
  }
  const shape = (m, r) => (r && joins[m] ? joins[m](r) : r ? { ...r } : r)
  const sort = (rows, orderBy) => {
    if (!orderBy) return rows
    const [[k, dir]] = Object.entries(Array.isArray(orderBy) ? orderBy[0] : orderBy)
    return [...rows].sort((a, b) => (new Date(a[k]) - new Date(b[k])) * (dir === "desc" ? -1 : 1))
  }
  const model = (m) => ({
    findUnique: async ({ where }) => shape(m, t(m).find((r) => matches(r, where)) || null),
    findFirst: async ({ where, orderBy } = {}) => shape(m, sort(t(m).filter((r) => matches(r, where)), orderBy)[0] || null),
    findMany: async ({ where, orderBy, take } = {}) => sort(t(m).filter((r) => matches(r, where)), orderBy).slice(0, take || 1e9).map((r) => shape(m, r)),
    count: async ({ where } = {}) => t(m).filter((r) => matches(r, where)).length,
    create: async ({ data }) => {
      if (m === "crmContactTag" && t(m).some((r) => r.contactId === data.contactId && r.tagId === data.tagId)) {
        const e = new Error("unique")
        e.code = "P2002"
        throw e
      }
      const defaults = m === "crmDelivery" ? { status: "pending", mediaType: "none" } : {}
      const row = { id: `${m}_${++seq}`, createdAt: new Date(), ...defaults, ...data }
      t(m).push(row)
      writes.push({ m, op: "create", data })
      return shape(m, row)
    },
    update: async ({ where, data }) => {
      const row = t(m).find((r) => matches(r, where))
      if (!row) throw new Error(`${m} not found`)
      Object.assign(row, data)
      writes.push({ m, op: "update", where, data })
      return shape(m, row)
    },
    updateMany: async ({ where, data }) => {
      const rows = t(m).filter((r) => matches(r, where))
      rows.forEach((r) => Object.assign(r, data))
      return { count: rows.length }
    },
    upsert: async ({ where, create, update }) => {
      const row = t(m).find((r) => matches(r, where))
      if (row) {
        Object.assign(row, update)
        return { ...row }
      }
      const n = { id: `${m}_${++seq}`, createdAt: new Date(), ...create }
      t(m).push(n)
      return { ...n }
    },
    delete: async ({ where }) => {
      const i = t(m).findIndex((r) => matches(r, where))
      if (i < 0) throw new Error("not found")
      return t(m).splice(i, 1)[0]
    },
    deleteMany: async ({ where }) => {
      const keep = t(m).filter((r) => !matches(r, where))
      const n = t(m).length - keep.length
      tables[m] = keep
      return { count: n }
    },
    groupBy: async () => [],
    aggregate: async () => ({ _sum: {}, _count: {} }),
  })
  const prisma = new Proxy(
    { $transaction: async (fn) => (typeof fn === "function" ? fn(prisma) : Promise.all(fn)), $queryRaw: async () => [] },
    { get: (target, k) => (k in target ? target[k] : typeof k === "string" ? model(k) : undefined) },
  )
  return { prisma, tables, t, writes }
}

const sent = []
const fakeSend = {
  sendText: async (...a) => {
    sent.push(a)
    return { key: { id: `fake_${sent.length}` } }
  },
  sendMedia: async (...a) => {
    sent.push(a)
    return { key: { id: `fake_${sent.length}` } }
  },
  sendWhatsAppAudio: async (...a) => {
    sent.push(a)
    return { key: { id: `fake_${sent.length}` } }
  },
  sendPresence: async () => null,
}

function seedConversation(db, { id = "conv1", phone = "554599061907", tags = [], messages = [] } = {}) {
  const contactId = `contact_${id}`
  db.t("crmContact").push({ id: contactId, userId: VESTO, phone, name: "Teste", archived: false })
  db.t("crmConversation").push({
    id,
    userId: VESTO,
    contactId,
    remoteJid: `${phone}@s.whatsapp.net`,
    aiEnabled: false,
    lastMessageFromMe: null,
  })
  for (const name of tags) {
    let tag = db.t("crmTag").find((x) => x.name === name)
    if (!tag) {
      tag = { id: `tag_${name.replace(/\W/g, "_")}`, userId: VESTO, name }
      db.t("crmTag").push(tag)
    }
    db.t("crmContactTag").push({ id: `ct_${id}_${tag.id}`, contactId, tagId: tag.id })
  }
  let ts = Date.now() - 3600_000
  for (const m of messages) {
    ts += 60_000
    db.t("crmMessage").push({ id: `msg_${id}_${ts}`, conversationId: id, userId: VESTO, timestamp: new Date(ts), source: m.fromMe ? "crm" : "whatsapp", ...m })
  }
  return { contactId }
}
const tagNames = (db, contactId) =>
  db.t("crmContactTag").filter((l) => l.contactId === contactId).map((l) => db.t("crmTag").find((x) => x.id === l.tagId)?.name)

async function testA() {
  console.log("\n── a) pausar fluxo cancela pendentes (inclusive no delay)")
  const { cancelPendingDeliveriesForFlow, isDeliveryFlowPaused } = require("../src/lib/crmFlows")
  const { processPendingCrmDeliveries } = require("../src/lib/crmDelivery")
  const db = createDb()
  seedConversation(db, { id: "convA" })
  db.t("crmFlow").push({ id: "flowQual", userId: VESTO, name: "QUALIFICANDO", enabled: true, deletedAt: null })
  const past = new Date(Date.now() - 1000)
  const mk = (id, extra) =>
    db.t("crmDelivery").push({ id, userId: VESTO, conversationId: "convA", remoteJid: "554599061907@s.whatsapp.net", sourceId: "flowQual", flowRunId: "run1", status: "pending", scheduledAt: past, createdAt: new Date(), mediaType: "none", body: "oi", ...extra })
  mk("d1", { kind: "flow" })
  mk("d2", { kind: "flow", scheduledAt: new Date(Date.now() + 86400000), delayAfterPreviousMs: 60000, requiresPreviousSent: true })
  mk("d3", { kind: "flow_action", actionType: "add_tag", body: null })
  mk("dTest", { kind: "flow", flowRunId: null }) // teste manual: continua como antes

  // pausa (o que as rotas PATCH/PUT/DELETE e o MCP fazem agora)
  db.t("crmFlow")[0].enabled = false
  const r = await cancelPendingDeliveriesForFlow(db.prisma, "flowQual")
  ok(r.cancelled === 4, `cancelou as 4 pendentes do fluxo pausado (cancelou ${r.cancelled})`)
  ok(db.t("crmDelivery").filter((d) => d.status === "cancelled" && d.error === "fluxo_pausado").length === 4, "motivo gravado = fluxo_pausado")

  // corrida: algo enfileirado depois da pausa (run que já estava rodando) — a fila não envia
  mk("d4", { kind: "flow", id: "d4" })
  ok(await isDeliveryFlowPaused(db.prisma, db.t("crmDelivery").find((d) => d.id === "d4")), "entrega de fluxo pausado é reconhecida na fila")
  ok(!(await isDeliveryFlowPaused(db.prisma, { kind: "flow", sourceId: "flowQual", flowRunId: null })), "teste manual (sem run) não é bloqueado")
  ok(!(await isDeliveryFlowPaused(db.prisma, { kind: "ai_sdr", sourceId: "x", flowRunId: "r" })), "entregas do SDR não são afetadas")
  sent.length = 0
  await processPendingCrmDeliveries({ prisma: db.prisma, io: null, ...fakeSend }).catch((e) => console.log("  (fila)", e.message))
  const d4 = db.t("crmDelivery").find((d) => d.id === "d4")
  ok(sent.length === 0, `fila não enviou nada (${sent.length} envios)`)
  ok(d4.status === "cancelled" && d4.error === "fluxo_pausado", `d4 cancelada pela fila (status ${d4.status})`)

  // fluxo ligado: a fila segue igual (guarda não bloqueia)
  db.t("crmFlow")[0].enabled = true
  ok(!(await isDeliveryFlowPaused(db.prisma, { kind: "flow", sourceId: "flowQual", flowRunId: "r" })), "fluxo ligado: entrega segue normal")
}

async function testBC() {
  console.log("\n── b/c) IA ativa ⇄ ATENDIMENTO HUMANO e resposta da mensagem pendente")
  const sdr = require("../src/lib/crmAiSdrVesto")
  const db = createDb()
  db.t("whatsAppConnection").push({ id: "wa", userId: VESTO, phone: "", phoneDigits: "" })
  const { contactId } = seedConversation(db, {
    id: "convB",
    phone: "5511900000001", // fictício, só em memória (os números de teste reais estão bloqueados no SDR)
    tags: ["ATENDIMENTO HUMANO", "RESPONDEU"],
    messages: [
      { fromMe: false, body: "Oi, vi o anúncio" },
      { fromMe: true, body: "Oi! Já te respondo" },
      { fromMe: false, body: "Faturamos uns 20 mil por mês" },
    ],
  })
  // outra conversa com msg pendente e tag: NÃO pode ser tocada
  const other = seedConversation(db, {
    id: "convOutro",
    phone: "5545999049134",
    tags: ["ATENDIMENTO HUMANO"],
    messages: [{ fromMe: false, body: "alguém aí?" }],
  })
  db.t("crmAiSdrState").push({ id: "st1", conversationId: "convB", userId: VESTO, enabled: false, modeOverride: "draft", pausedUntil: new Date(Date.now() + 3600e3) })

  const deps = { prisma: db.prisma, io: null, ...fakeSend }
  const rel = await sdr.releaseSdrForConversation(deps, { conversationId: "convB", userId: VESTO, source: "ia_ativa" })
  ok(rel.ok && rel.tagRemoved === 1, "ligar IA ativa: tirou ATENDIMENTO HUMANO")
  ok(!tagNames(db, contactId).includes("ATENDIMENTO HUMANO") && tagNames(db, contactId).includes("RESPONDEU"), "outras tags ficam")
  const st = db.t("crmAiSdrState").find((s) => s.conversationId === "convB")
  ok(st.enabled === true && st.pausedUntil == null && st.modeOverride == null, "SDR reativado (sem pausa 24h e sem rascunho forçado)")
  ok(db.t("crmConversation").find((c) => c.id === "convB").aiEnabled === true, "aiEnabled = true (tela mostra ligada)")
  const queued = db.t("crmDelivery").filter((d) => d.conversationId === "convB" && d.kind === "ai_sdr" && d.status === "pending")
  ok(rel.reply?.queued === true && queued.length === 1, `c) última msg do lead pendente → resposta do SDR enfileirada (${queued.length})`)
  ok(db.t("crmDelivery").filter((d) => d.conversationId === "convOutro").length === 0, "c) nenhuma outra conversa foi tocada")
  ok(tagNames(db, other.contactId).includes("ATENDIMENTO HUMANO"), "c) a outra conversa continua com ATENDIMENTO HUMANO")
  ok(sent.length === 0, "nada enviado durante o teste")
  // número de teste real (…1907) está em AI_SDR_BLOCKED_PHONES: liberar tira a tag, mas o SDR não responde
  const db3 = createDb()
  seedConversation(db3, { id: "convT", phone: "554599061907", tags: ["ATENDIMENTO HUMANO"], messages: [{ fromMe: false, body: "oi" }] })
  const rel3 = await sdr.releaseSdrForConversation({ prisma: db3.prisma, io: null, ...fakeSend }, { conversationId: "convT", userId: VESTO })
  ok(rel3.tagRemoved === 1 && rel3.reply?.reason === "blocked_phone", "número de teste bloqueado no SDR: tag sai, SDR não responde (blocked_phone)")

  // c) quando a última mensagem é nossa: não responde
  const db2 = createDb()
  seedConversation(db2, { id: "convC", tags: ["ATENDIMENTO HUMANO"], messages: [{ fromMe: false, body: "oi" }, { fromMe: true, body: "oi, tudo bem?" }] })
  const rel2 = await sdr.releaseSdrForConversation({ prisma: db2.prisma, io: null, ...fakeSend }, { conversationId: "convC", userId: VESTO })
  ok(rel2.reply?.skipped && rel2.reply.reason === "last_message_not_from_lead", "c) última msg é nossa → SDR não manda nada")
  ok(db2.t("crmDelivery").length === 0, "c) nenhuma entrega criada")

  // b) desligar aplica a tag
  const hold = await sdr.holdSdrForConversation(deps, { conversationId: "convB", userId: VESTO })
  ok(tagNames(db, contactId).includes("ATENDIMENTO HUMANO"), "desligar IA ativa: aplicou ATENDIMENTO HUMANO")
  ok(db.t("crmConversation").find((c) => c.id === "convB").aiEnabled === false, "aiEnabled = false (tela mostra desligada)")
  ok(db.t("crmAiSdrState").find((s) => s.conversationId === "convB").enabled === false, "SDR desligado na conversa")
  ok(db.t("crmDelivery").filter((d) => d.conversationId === "convB" && d.kind === "ai_sdr" && d.status === "pending").length === 0, "resposta pendente do SDR cancelada ao desligar")
  ok(hold.ok === true, "hold ok")

  // b) humano respondeu pelo celular/CRM → tag aplicada E interruptor desliga (estado real)
  const { onHumanOutboundMessage } = require("../src/lib/crmFlows")
  db.t("crmConversation").find((c) => c.id === "convB").aiEnabled = true
  await sdr.releaseSdrForConversation(deps, { conversationId: "convB", userId: VESTO, answerPending: false })
  await onHumanOutboundMessage(deps, { conversationId: "convB", userId: VESTO })
  ok(db.t("crmConversation").find((c) => c.id === "convB").aiEnabled === false, "humano respondeu → IA ativa aparece desligada")
}

async function testD() {
  console.log("\n── d) BOAS VINDAS só sem nenhuma mensagem anterior")
  const { countMessagesBefore } = require("../src/lib/crmFlows")
  const db = createDb()
  seedConversation(db, { id: "nova" })
  const first = { id: "m1", conversationId: "nova", fromMe: false, timestamp: new Date() }
  db.t("crmMessage").push(first)
  ok((await countMessagesBefore(db.prisma, "nova", first)) === 0, "conversa nova (1ª msg) → dispara")

  seedConversation(db, { id: "jose", messages: [{ fromMe: true, body: "mensagem nossa antes" }] })
  const inbound = { id: "m2", conversationId: "jose", fromMe: false, timestamp: new Date() }
  db.t("crmMessage").push(inbound)
  ok((await countMessagesBefore(db.prisma, "jose", inbound)) > 0, "já tinha mensagem ENVIADA antes → não dispara (caso José Rian)")

  seedConversation(db, { id: "antiga", messages: [{ fromMe: false, body: "oi de ontem", source: "import" }] })
  const again = { id: "m3", conversationId: "antiga", fromMe: false, timestamp: new Date() }
  db.t("crmMessage").push(again)
  ok((await countMessagesBefore(db.prisma, "antiga", again)) > 0, "já tinha mensagem RECEBIDA (mesmo importada) → não dispara")

  // rajada: 2ª mensagem do lead chegou antes de processar a 1ª — a 1ª ainda conta como primeira
  const burst2 = { id: "m4", conversationId: "nova", fromMe: false, timestamp: new Date(Date.now() + 5000) }
  db.t("crmMessage").push(burst2)
  ok((await countMessagesBefore(db.prisma, "nova", first)) === 0, "rajada: mensagem seguinte do lead não bloqueia a 1ª")
}

;(async () => {
  await testA()
  await testBC()
  await testD()
  console.log(`\n${pass} passaram, ${fail} falharam`)
  process.exit(fail ? 1 : 0)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})

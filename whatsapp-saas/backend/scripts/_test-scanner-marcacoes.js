/**
 * Testes das ferramentas de ESCRITA do Scanner (marcações retroativas).
 * Roda 100% em memória (Prisma falso) — não toca banco nem Meta nem WhatsApp.
 *
 *   node scripts/_test-scanner-marcacoes.js
 *
 * Cobre: trava de conta, dry_run não grava, idempotência, venda sem orçamento cria orçamento
 * antes, regra dos 7 dias, desfazer, nenhum fluxo disparado e nenhuma mensagem enviada,
 * datas = event_time, sinais de candidatos e origem do lead.
 */
const assert = require("assert")

// Nunca conectar em banco real: sem DATABASE_URL o Prisma só falharia se alguém consultasse.
delete process.env.DATABASE_URL
process.env.DATABASE_URL = "postgresql://nao-usar:nao-usar@127.0.0.1:1/nao_usar"

// ------------------------------------------------------------------ espiões de efeitos colaterais
const sideEffects = { flows: 0, messages: 0 }
const crmFlows = require("../src/lib/crmFlows")
for (const key of Object.keys(crmFlows)) {
  if (typeof crmFlows[key] === "function" && /^(on|notify|dispatch|run)/.test(key)) {
    crmFlows[key] = async () => {
      sideEffects.flows += 1
    }
  }
}
const evolution = require("../src/lib/evolution")
for (const key of Object.keys(evolution)) {
  if (typeof evolution[key] === "function" && /^send/i.test(key)) {
    evolution[key] = async () => {
      sideEffects.messages += 1
    }
  }
}

const activity = require("../src/lib/crmContactActivity")
const { isEventTimeExpired } = require("../src/lib/metaConversions")
const marc = require("../src/mcp/scanner/marcacoes")
const { detectSignals, extractMoney } = require("../src/mcp/scanner/candidatos")
const { resolveLeadOrigin } = require("../src/mcp/scanner/origin")
const { scannerContaConfig } = require("../src/mcp/scanner/config")

// ------------------------------------------------------------------ Prisma falso
let seq = 0
const newId = (p) => `${p}_${++seq}`

function matchValue(value, cond) {
  if (cond === undefined) return true
  if (cond === null) return value === null || value === undefined
  if (cond instanceof Date) return value instanceof Date && value.getTime() === cond.getTime()
  if (typeof cond !== "object" || Array.isArray(cond)) return value === cond
  if ("in" in cond) return cond.in.includes(value)
  if ("not" in cond) return !matchValue(value, cond.not)
  if ("equals" in cond) {
    return cond.mode === "insensitive"
      ? String(value || "").toLowerCase() === String(cond.equals).toLowerCase()
      : value === cond.equals
  }
  if ("startsWith" in cond) return String(value || "").startsWith(cond.startsWith)
  if ("endsWith" in cond) return String(value || "").endsWith(cond.endsWith)
  if ("contains" in cond) return String(value || "").includes(cond.contains)
  if ("gte" in cond || "lte" in cond || "gt" in cond || "lt" in cond) {
    const t = value instanceof Date ? value.getTime() : value
    if (t == null) return false
    const n = (x) => (x instanceof Date ? x.getTime() : x)
    if (cond.gte != null && !(t >= n(cond.gte))) return false
    if (cond.lte != null && !(t <= n(cond.lte))) return false
    if (cond.gt != null && !(t > n(cond.gt))) return false
    if (cond.lt != null && !(t < n(cond.lt))) return false
    return true
  }
  return true
}

function createFakePrisma() {
  const t = {
    crmContact: [],
    crmTag: [],
    crmContactTag: [],
    crmContactActivity: [],
    crmConversation: [],
    crmKanbanStage: [],
    crmMessage: [],
    scannerMarcacao: [],
  }
  const relations = {
    crmContact: {
      tags: (row) => t.crmContactTag.filter((l) => l.contactId === row.id),
      conversation: (row) => t.crmConversation.find((c) => c.contactId === row.id) || null,
    },
    crmContactTag: { tag: (row) => t.crmTag.find((x) => x.id === row.tagId) || null },
    crmConversation: {
      contact: (row) => t.crmContact.find((x) => x.id === row.contactId) || null,
      kanbanStage: (row) => t.crmKanbanStage.find((x) => x.id === row.kanbanStageId) || null,
    },
  }
  const modelOf = { tags: "crmContactTag", conversation: "crmConversation", tag: "crmTag", contact: "crmContact", kanbanStage: "crmKanbanStage" }

  function matches(model, row, where = {}) {
    for (const [k, cond] of Object.entries(where || {})) {
      if (k === "AND") {
        if (!cond.every((w) => matches(model, row, w))) return false
        continue
      }
      if (k === "OR") {
        if (!cond.some((w) => matches(model, row, w))) return false
        continue
      }
      if (k === "NOT") {
        if (matches(model, row, cond)) return false
        continue
      }
      if (k === "contactId_tagId") {
        if (row.contactId !== cond.contactId || row.tagId !== cond.tagId) return false
        continue
      }
      const rel = relations[model]?.[k]
      if (rel) {
        const related = rel(row)
        const relModel = modelOf[k]
        if (Array.isArray(related)) {
          if (cond.some && !related.some((r) => matches(relModel, r, cond.some))) return false
        } else if (!related || !matches(relModel, related, cond)) return false
        continue
      }
      if (!matchValue(row[k], cond)) return false
    }
    return true
  }

  function withInclude(model, row, include) {
    if (!row || !include) return row ? { ...row } : row
    const out = { ...row }
    for (const [k, spec] of Object.entries(include)) {
      const rel = relations[model]?.[k]
      if (!rel) {
        out[k] = []
        continue
      }
      const related = rel(row)
      const nested = spec && typeof spec === "object" ? spec.include : null
      out[k] = Array.isArray(related)
        ? related.map((r) => withInclude(modelOf[k], r, nested))
        : related
          ? withInclude(modelOf[k], related, nested)
          : null
    }
    return out
  }

  function sortRows(rows, orderBy) {
    if (!orderBy) return rows
    const [[key, dir]] = Object.entries(Array.isArray(orderBy) ? orderBy[0] : orderBy)
    const d = (typeof dir === "object" ? dir.sort : dir) === "desc" ? -1 : 1
    const v = (x) => (x[key] instanceof Date ? x[key].getTime() : x[key])
    return [...rows].sort((a, b) => (v(a) > v(b) ? d : v(a) < v(b) ? -d : 0))
  }

  function uniqueViolation(model, data, selfId) {
    const rows = t[model].filter((r) => r.id !== selfId)
    if (model === "scannerMarcacao" && data.chaveIdem) return rows.some((r) => r.chaveIdem === data.chaveIdem)
    if (model === "crmContactTag") return rows.some((r) => r.contactId === data.contactId && r.tagId === data.tagId)
    if (model === "crmTag") return rows.some((r) => r.userId === data.userId && r.name === data.name)
    return false
  }

  function api(model) {
    const tsKey = model === "scannerMarcacao" ? "criadoEm" : "createdAt"
    return {
      async findFirst({ where, include, orderBy } = {}) {
        const rows = sortRows(t[model].filter((r) => matches(model, r, where)), orderBy)
        return withInclude(model, rows[0] || null, include)
      },
      async findUnique({ where, include } = {}) {
        const row = t[model].find((r) => matches(model, r, where))
        return withInclude(model, row || null, include)
      },
      async findMany({ where, include, orderBy, take } = {}) {
        let rows = sortRows(t[model].filter((r) => matches(model, r, where)), orderBy)
        if (take) rows = rows.slice(0, take)
        return rows.map((r) => withInclude(model, r, include))
      },
      async count({ where } = {}) {
        return t[model].filter((r) => matches(model, r, where)).length
      },
      async create({ data, include }) {
        if (uniqueViolation(model, data)) throw Object.assign(new Error("unique"), { code: "P2002" })
        const row = { id: newId(model), [tsKey]: new Date(), ...data }
        if (model !== "scannerMarcacao" && !row.updatedAt) row.updatedAt = new Date()
        t[model].push(row)
        return withInclude(model, row, include)
      },
      async createMany({ data }) {
        for (const d of data) await this.create({ data: d })
        return { count: data.length }
      },
      async update({ where, data, include }) {
        const row = t[model].find((r) => matches(model, r, where))
        if (!row) throw Object.assign(new Error(`${model} not found`), { code: "P2025" })
        if (uniqueViolation(model, { ...row, ...data }, row.id)) throw Object.assign(new Error("unique"), { code: "P2002" })
        Object.assign(row, data)
        return withInclude(model, row, include)
      },
      async updateMany({ where, data }) {
        const rows = t[model].filter((r) => matches(model, r, where))
        rows.forEach((r) => Object.assign(r, data))
        return { count: rows.length }
      },
      async delete({ where }) {
        const idx = t[model].findIndex((r) => matches(model, r, where))
        if (idx === -1) throw Object.assign(new Error(`${model} not found`), { code: "P2025" })
        return t[model].splice(idx, 1)[0]
      },
      async deleteMany({ where }) {
        const keep = t[model].filter((r) => !matches(model, r, where))
        const count = t[model].length - keep.length
        t[model] = keep
        return { count }
      },
    }
  }

  const prisma = { _tables: t }
  for (const m of Object.keys(t)) prisma[m] = api(m)
  return prisma
}

// ------------------------------------------------------------------ cenário
const ACCOUNT = "conta_teste"
const OTHER = "conta_outra"
const NOW = new Date("2026-12-11T15:00:00-03:00")

function seed() {
  const prisma = createFakePrisma()
  const T = prisma._tables
  const stageNovo = { id: "stage_novo", userId: ACCOUNT, name: "Novo", sortOrder: 0 }
  const stageFechado = { id: "stage_fechado", userId: ACCOUNT, name: "Fechado", sortOrder: 5 }
  T.crmKanbanStage.push(stageNovo, stageFechado)
  const contact = {
    id: "contato_1",
    userId: ACCOUNT,
    remoteJid: "5511999990001@s.whatsapp.net",
    phone: "5511999990001",
    name: "Maria",
    customFields: { meta: { ctwaClid: "ARAkLkA8rmlFeiCktEJQ-QTwRiyYHAFDLMNDBH0CD3qpjd0HR4irJ6LEkR7JwFF4XvnO2E4Nx0-eM-GABDLOPaOdRMXP" } },
    archived: false,
    createdAt: new Date("2026-12-01T10:00:00-03:00"),
    qualifiedEventSentAt: null,
    quoteEventSentAt: null,
    purchaseEventSentAt: null,
  }
  T.crmContact.push(contact)
  T.crmConversation.push({
    id: "convo_1",
    userId: ACCOUNT,
    contactId: contact.id,
    remoteJid: contact.remoteJid,
    kanbanStageId: stageNovo.id,
    createdAt: contact.createdAt,
  })
  const msg = (id, fromMe, body, iso, type = "text") => ({
    id,
    userId: ACCOUNT,
    conversationId: "convo_1",
    messageId: `wa_${id}`,
    fromMe,
    type,
    body,
    timestamp: new Date(iso),
  })
  T.crmMessage.push(
    msg("m1", false, "Olá! Tenho interesse e queria mais informações", "2026-12-08T10:00:00-03:00"),
    msg("m2", true, "Oi Maria! O total do pedido fica R$ 189,90", "2026-12-08T10:05:00-03:00"),
    msg("m3", false, "Fechado, vou fazer o pix", "2026-12-08T10:10:00-03:00"),
    msg("m4", false, "segue o comprovante", "2026-12-09T09:00:00-03:00", "imageMessage"),
    msg("m5", false, "mandei de novo", "2026-12-09T09:30:00-03:00", "imageMessage"),
  )
  return prisma
}

function makeDeps(prisma, metaCalls) {
  const stub = (name) => async (_p, payload) => {
    metaCalls.push({ name, payload })
    return { sent: true, eventId: `${name}-evt`, eventName: name }
  }
  return {
    prisma,
    now: () => NOW,
    services: {
      saveContactQuote: activity.saveContactQuote,
      confirmContactPurchase: activity.confirmContactPurchase,
      addContactTagLink: activity.addContactTagLink,
      logContactActivity: activity.logContactActivity,
      deleteContactActivity: activity.deleteContactActivity,
    },
    meta: {
      trackLeadQualifiedEvent: stub("LeadQualified"),
      trackCrmQuoteEvent: stub("Quote"),
      trackCrmPurchaseEvent: stub("Purchase"),
      isEventTimeExpired,
      readiness: async () => ({ ativo: true }),
    },
  }
}

const actor = { email: "admin@teste.local", userId: "admin_1" }

function enableWrites(contas = ACCOUNT) {
  process.env.SCANNER_WRITE_ENABLED = "true"
  process.env.SCANNER_WRITE_CONTAS = contas
}

function crmSnapshot(prisma) {
  const T = prisma._tables
  return JSON.stringify({
    contacts: T.crmContact,
    tags: T.crmTag,
    links: T.crmContactTag,
    acts: T.crmContactActivity,
    convos: T.crmConversation,
  })
}

// ------------------------------------------------------------------ testes
const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS  ${name}`)
  } catch (err) {
    results.push({ name, ok: false, err })
    console.error(`FAIL  ${name}\n      ${err?.stack || err}`)
  }
}

async function main() {
  console.log("=== Scanner marcações (escrita) ===")

  await test("trava: SCANNER_WRITE_ENABLED desligado recusa (inclusive dry_run)", async () => {
    delete process.env.SCANNER_WRITE_ENABLED
    process.env.SCANNER_WRITE_CONTAS = ACCOUNT
    const prisma = seed()
    const before = crmSnapshot(prisma)
    const r = await marc.registrarVendaCore({
      actor,
      accountId: ACCOUNT,
      args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m4", dry_run: false },
      deps: makeDeps(prisma, []),
    })
    assert.strictEqual(r.ok, false)
    assert.ok(/SCANNER_WRITE_ENABLED/.test(r.erro))
    assert.strictEqual(crmSnapshot(prisma), before)
    assert.strictEqual(prisma._tables.scannerMarcacao.length, 0)
  })

  await test("trava: conta fora de SCANNER_WRITE_CONTAS recusa", async () => {
    enableWrites(OTHER)
    const prisma = seed()
    const before = crmSnapshot(prisma)
    for (const core of [marc.marcarQualificadoCore, marc.registrarOrcamentoCore, marc.registrarVendaCore]) {
      const r = await core({
        actor,
        accountId: ACCOUNT,
        args: { contato: "contato_1", valor: 10, evidencia_message_id: "m4", dry_run: false },
        deps: makeDeps(prisma, []),
      })
      assert.strictEqual(r.ok, false)
      assert.ok(/SCANNER_WRITE_CONTAS/.test(r.erro), r.erro)
    }
    assert.strictEqual(crmSnapshot(prisma), before)
  })

  await test("dry_run (padrão) não grava nada no CRM e devolve o plano", async () => {
    enableWrites()
    const prisma = seed()
    const metaCalls = []
    const before = crmSnapshot(prisma)
    const deps = makeDeps(prisma, metaCalls)
    const q = await marc.marcarQualificadoCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", evidencia_message_id: "m3", enviar_meta: true }, deps,
    })
    const o = await marc.registrarOrcamentoCore({
      actor, accountId: ACCOUNT, args: { contato: "convo_1", valor: "189,90", evidencia_message_id: "m2" }, deps,
    })
    const v = await marc.registrarVendaCore({
      actor, accountId: ACCOUNT, args: { contato: "5511999990001", valor: 189.9, evidencia_message_id: "m4", enviar_meta: true }, deps,
    })
    for (const r of [q, o, v]) {
      assert.strictEqual(r.status, "dry_run", JSON.stringify(r))
      assert.ok(r.plano)
    }
    assert.ok(v.plano.orcamento_antes, "dry_run da venda mostra orçamento que seria criado")
    assert.strictEqual(v.plano.meta.enviaria, true)
    assert.strictEqual(v.plano.meta.inclui_ctwa_clid, true)
    assert.strictEqual(crmSnapshot(prisma), before)
    assert.strictEqual(metaCalls.length, 0)
    const rows = prisma._tables.scannerMarcacao
    assert.strictEqual(rows.length, 3)
    assert.ok(rows.every((r) => r.dryRun === true && r.chaveIdem === null))
  })

  await test("marcar_qualificado: tag nativa com data real, funil preenchido, ja_marcado depois", async () => {
    enableWrites()
    const prisma = seed()
    const metaCalls = []
    const deps = makeDeps(prisma, metaCalls)
    const r = await marc.marcarQualificadoCore({
      actor,
      accountId: ACCOUNT,
      args: { contato: "contato_1", evidencia_message_id: "m3", event_time: "2026-12-08T10:10", dry_run: false },
      deps,
    })
    assert.strictEqual(r.status, "aplicado", JSON.stringify(r))
    const T = prisma._tables
    const tag = T.crmTag.find((x) => x.name === "QUALIFICADO")
    assert.ok(tag && T.crmContactTag.some((l) => l.tagId === tag.id && l.contactId === "contato_1"))
    const act = T.crmContactActivity.find((a) => a.type === "tag_added")
    assert.strictEqual(act.createdAt.toISOString(), new Date("2026-12-08T10:10:00-03:00").toISOString())
    assert.strictEqual(T.crmContact[0].qualifiedEventSentAt.toISOString(), act.createdAt.toISOString())
    assert.strictEqual(metaCalls.length, 0, "enviar_meta=false não chama Meta")
    const again = await marc.marcarQualificadoCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", evidencia_message_id: "m4", dry_run: false }, deps,
    })
    assert.strictEqual(again.status, "ja_marcado")
  })

  await test("registrar_orcamento: idempotente por evidência + data real", async () => {
    enableWrites()
    const prisma = seed()
    const deps = makeDeps(prisma, [])
    const args = { contato: "contato_1", valor: 189.9, evidencia_message_id: "m2", dry_run: false }
    const r1 = await marc.registrarOrcamentoCore({ actor, accountId: ACCOUNT, args, deps })
    assert.strictEqual(r1.status, "aplicado", JSON.stringify(r1))
    const r2 = await marc.registrarOrcamentoCore({ actor, accountId: ACCOUNT, args, deps })
    assert.strictEqual(r2.status, "ja_registrado")
    const T = prisma._tables
    const quotes = T.crmContactActivity.filter((a) => a.type === "quote_saved")
    assert.strictEqual(quotes.length, 1)
    assert.strictEqual(quotes[0].createdAt.toISOString(), new Date("2026-12-08T10:05:00-03:00").toISOString())
    assert.strictEqual(T.crmContact[0].customFields.quote.amount, 189.9)
    assert.strictEqual(T.crmContact[0].quoteEventSentAt.toISOString(), quotes[0].createdAt.toISOString())
    assert.strictEqual(T.crmConversation[0].kanbanStageId, "stage_novo", "orçamento não muda etapa")
  })

  await test("registrar_venda sem orçamento: cria orçamento 1 min antes, venda na data real, move etapa", async () => {
    enableWrites()
    const prisma = seed()
    const deps = makeDeps(prisma, [])
    const r = await marc.registrarVendaCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m4", dry_run: false }, deps,
    })
    assert.strictEqual(r.status, "aplicado", JSON.stringify(r))
    const T = prisma._tables
    const quote = T.crmContactActivity.find((a) => a.type === "quote_saved")
    const sale = T.crmContactActivity.find((a) => a.type === "purchase_confirmed")
    const evid = new Date("2026-12-09T09:00:00-03:00").getTime()
    assert.strictEqual(sale.createdAt.getTime(), evid)
    assert.strictEqual(quote.createdAt.getTime(), evid - 60000)
    assert.ok(quote.createdAt < sale.createdAt)
    assert.strictEqual(T.crmConversation[0].kanbanStageId, "stage_fechado")
    const stageAct = T.crmContactActivity.find((a) => a.type === "stage_changed")
    assert.strictEqual(stageAct.createdAt.getTime(), evid, "atividade de etapa com a data da venda")
    assert.ok(r.criado.orcamentoCriado && r.criado.purchaseActivityId)

    const dup = await marc.registrarVendaCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m5", dry_run: true }, deps,
    })
    assert.ok(dup.avisos.some((a) => /janela de 3 dias/.test(a)), "avisa comprovante reenviado")
    assert.ok(!dup.plano.orcamento_antes, "já tem orçamento: não cria outro")
  })

  await test("regra dos 7 dias: evento antigo não vai para a Meta (só CRM) e recente vai com event_time real", async () => {
    enableWrites()
    const prisma = seed()
    const metaCalls = []
    const deps = makeDeps(prisma, metaCalls)
    const old = await marc.registrarVendaCore({
      actor,
      accountId: ACCOUNT,
      args: {
        contato: "contato_1", valor: 50, evidencia_message_id: "m1", event_time: "2026-11-20T10:00:00-03:00",
        enviar_meta: true, criar_orcamento_se_faltar: false, dry_run: false,
      },
      deps,
    })
    assert.strictEqual(old.status, "aplicado")
    assert.strictEqual(metaCalls.length, 0)
    assert.ok(old.avisos.some((a) => /> 7/.test(a)))
    assert.strictEqual(old.meta.venda.enviado, false)

    const recent = await marc.registrarVendaCore({
      actor, accountId: ACCOUNT,
      args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m4", enviar_meta: true, criar_orcamento_se_faltar: false, dry_run: false },
      deps,
    })
    assert.strictEqual(recent.status, "aplicado")
    assert.strictEqual(metaCalls.length, 1)
    assert.strictEqual(metaCalls[0].name, "Purchase")
    assert.strictEqual(metaCalls[0].payload.eventTime.getTime(), new Date("2026-12-09T09:00:00-03:00").getTime())
    assert.strictEqual(metaCalls[0].payload.activityId, recent.criado.purchaseActivityId)
    const row = prisma._tables.scannerMarcacao.find((m) => m.id === recent.marcacao_id)
    assert.strictEqual(row.metaEnviado, true)
  })

  await test("desfazer venda: remove venda, orçamento criado junto, tags, volta etapa; pode refazer depois", async () => {
    enableWrites()
    const prisma = seed()
    const deps = makeDeps(prisma, [])
    const before = JSON.parse(crmSnapshot(prisma))
    const r = await marc.registrarVendaCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m4", dry_run: false }, deps,
    })
    const dry = await marc.desfazerMarcacaoCore({ actor, args: { marcacao_id: r.marcacao_id }, deps })
    assert.strictEqual(dry.status, "dry_run")
    assert.strictEqual(prisma._tables.crmContactActivity.filter((a) => a.type === "purchase_confirmed").length, 1)

    const u = await marc.desfazerMarcacaoCore({ actor, args: { marcacao_id: r.marcacao_id, dry_run: false }, deps })
    assert.strictEqual(u.status, "desfeita", JSON.stringify(u))
    const T = prisma._tables
    assert.strictEqual(T.crmContactActivity.filter((a) => ["purchase_confirmed", "quote_saved", "stage_changed"].includes(a.type)).length, 0)
    assert.strictEqual(T.crmContactTag.length, before.links.length, "tags Comprou/Orçamento removidas")
    assert.strictEqual(T.crmConversation[0].kanbanStageId, "stage_novo")
    assert.ok(!T.crmContact[0].customFields.quote && !T.crmContact[0].customFields.purchase)
    assert.strictEqual(T.crmContact[0].quoteEventSentAt, null)
    const row = T.scannerMarcacao.find((m) => m.id === r.marcacao_id)
    assert.ok(row.desfeitoEm && row.chaveIdem === null)

    const redo = await marc.registrarVendaCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m4", dry_run: false }, deps,
    })
    assert.strictEqual(redo.status, "aplicado", "após desfazer, a mesma evidência pode ser marcada de novo")
  })

  await test("desfazer qualificado + orçamento que substituiu outro (restaura o anterior); avisa Meta enviada", async () => {
    enableWrites()
    const prisma = seed()
    const metaCalls = []
    const deps = makeDeps(prisma, metaCalls)
    const T = prisma._tables
    // orçamento pré-existente feito pelo cliente na UI
    await activity.saveContactQuote(prisma, null, { userId: ACCOUNT, contactId: "contato_1", amount: 100, skipMeta: true, at: "2026-12-05T12:00:00-03:00" })
    const prevQuote = { ...T.crmContactActivity.find((a) => a.type === "quote_saved") }

    const q = await marc.marcarQualificadoCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", evidencia_message_id: "m3", enviar_meta: true, dry_run: false }, deps,
    })
    assert.strictEqual(metaCalls.length, 1)
    const o = await marc.registrarOrcamentoCore({
      actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 189.9, evidencia_message_id: "m2", dry_run: false }, deps,
    })
    assert.ok(o.avisos.some((a) => /SUBSTITUI/.test(a)))

    const uq = await marc.desfazerMarcacaoCore({ actor, args: { marcacao_id: q.marcacao_id, dry_run: false }, deps })
    assert.ok(uq.avisos.some((a) => /Meta/.test(a)), "avisa que na Meta não dá para desfazer")
    assert.ok(!T.crmContactTag.some((l) => T.crmTag.find((x) => x.id === l.tagId)?.name === "QUALIFICADO"))
    assert.strictEqual(T.crmContact[0].qualifiedEventSentAt, null)

    await marc.desfazerMarcacaoCore({ actor, args: { marcacao_id: o.marcacao_id, dry_run: false }, deps })
    const restored = T.crmContactActivity.find((a) => a.type === "quote_saved")
    assert.strictEqual(restored.payload.amount, 100)
    assert.strictEqual(restored.createdAt.getTime(), new Date(prevQuote.createdAt).getTime())
    assert.strictEqual(T.crmContact[0].customFields.quote.amount, 100)
  })

  await test("nenhum fluxo disparado e nenhuma mensagem enviada em todas as operações", async () => {
    assert.strictEqual(sideEffects.flows, 0, `fluxos disparados: ${sideEffects.flows}`)
    assert.strictEqual(sideEffects.messages, 0, `mensagens enviadas: ${sideEffects.messages}`)
  })

  await test("controle: a UI (sem suppressSideEffects, com io) ainda dispara fluxo tag_added", async () => {
    const prisma = seed()
    const fakeIo = { to: () => ({ emit: () => {} }) }
    const flowsBefore = sideEffects.flows
    await activity.saveContactQuote(prisma, fakeIo, { userId: ACCOUNT, contactId: "contato_1", amount: 10, skipMeta: true })
    await new Promise((r) => setTimeout(r, 20))
    assert.strictEqual(sideEffects.flows, flowsBefore + 1, "comportamento nativo preservado")
    sideEffects.flows = flowsBefore // volta o contador: este teste é só de controle
  })

  await test("evidência de outra conversa é recusada; event_time inválido/futuro recusado", async () => {
    enableWrites()
    const prisma = seed()
    const deps = makeDeps(prisma, [])
    await assert.rejects(
      marc.registrarVendaCore({ actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 1, evidencia_message_id: "nao_existe" }, deps }),
      /evidencia_message_id/,
    )
    await assert.rejects(
      marc.registrarVendaCore({ actor, accountId: ACCOUNT, args: { contato: "contato_1", valor: 1, evidencia_message_id: "m4", event_time: "2027-01-01T10:00" }, deps }),
      /futuro/,
    )
  })

  await test("candidatos: sinais de venda, orçamento e qualificado", async () => {
    const T = seed()._tables
    const sig = detectSignals(T.crmMessage, { minRespostasLead: 2 })
    assert.ok(sig.venda.length >= 2, "pix + imagens")
    assert.ok(sig.venda.some((s) => s.sinais.some((x) => /imagem/.test(x))))
    assert.strictEqual(sig.orcamento.length, 1)
    assert.deepStrictEqual(sig.orcamento[0].valores, [189.9])
    assert.ok(sig.qualificado && sig.qualificado.respostas_lead_apos_atendente === 3)
    assert.strictEqual(detectSignals(T.crmMessage, { minRespostasLead: 4 }).qualificado, null)
    assert.deepStrictEqual(extractMoney("total R$ 1.250,00 e R$89,9 e R$ 2500"), [1250, 89.9, 2500])
  })

  await test("origem do lead: trafego / provavel_trafego / organico / desconhecido", async () => {
    const cfg = scannerContaConfig(ACCOUNT)
    const first = { body: "Olá! Tenho interesse e queria mais informações, por favor.", raw: null }
    assert.strictEqual(resolveLeadOrigin({ customFields: { meta: { ctwaClid: "x".repeat(40), adId: "123" } } }, first, cfg).origem, "trafego")
    assert.strictEqual(resolveLeadOrigin({ customFields: {} }, first, cfg).origem, "provavel_trafego")
    assert.strictEqual(resolveLeadOrigin({ customFields: {} }, { body: "boa tarde, vocês entregam?" }, cfg).origem, "organico")
    assert.strictEqual(resolveLeadOrigin({ customFields: {} }, null, cfg).origem, "desconhecido")
    process.env.SCANNER_CONTA_CONFIG = JSON.stringify({ [ACCOUNT]: { qualificado_min_respostas_lead: 3, textos_anuncio: ["Vi seu anúncio do vestido"] } })
    const custom = scannerContaConfig(ACCOUNT)
    assert.strictEqual(custom.qualificado_min_respostas_lead, 3)
    assert.strictEqual(resolveLeadOrigin({ customFields: {} }, { body: "vi seu anuncio do vestido azul" }, custom).origem, "provavel_trafego")
    delete process.env.SCANNER_CONTA_CONFIG
  })

  await test("ver_midia: PDF vira imagem PNG + texto; imagem volta como imagem com autor/horário", async () => {
    const fs = require("fs")
    const path = require("path")
    const { verMidiaCore } = require("../src/mcp/scanner/media")
    const pdfPath = path.join(__dirname, "..", "node_modules", "pdf-parse", "test", "data", "01-valid.pdf")
    const pdf = fs.readFileSync(pdfPath).toString("base64")
    const mk = (type, mimetype, base64) => ({
      id: "mx", userId: ACCOUNT, conversationId: "convo_1", fromMe: false, type, body: "segue", timestamp: new Date("2026-12-09T09:00:00-03:00"),
      raw: { _localMedia: { base64, mimetype } },
    })
    let current = mk("documentMessage", "application/pdf", pdf)
    const db = { crmMessage: { findFirst: async () => current } }
    const r = await verMidiaCore({ accountId: ACCOUNT, args: { message_id: "mx" }, db })
    assert.strictEqual(r.image.mimeType, "image/png")
    assert.ok(r.image.data.length > 1000)
    assert.ok(/Trace-based/.test(r.meta.texto_extraido))
    assert.strictEqual(r.meta.enviado_por, "lead")
    const { createCanvas } = require("@napi-rs/canvas")
    const jpg = (await createCanvas(40, 30).encode("jpeg", 80)).toString("base64")
    current = mk("imageMessage", "image/jpeg", jpg)
    const r2 = await verMidiaCore({ accountId: ACCOUNT, args: { message_id: "mx" }, db })
    assert.strictEqual(r2.image.mimeType, "image/jpeg")
    assert.strictEqual(r2.meta.legenda, "segue")
  })

  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passaram`)
  process.exit(failed.length ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

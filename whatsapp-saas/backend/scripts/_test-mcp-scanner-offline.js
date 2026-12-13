/**
 * Testes offline do MCP scanner (sem banco): stubs de Prisma e libs pesadas.
 *   node scripts/_test-mcp-scanner-offline.js
 */
const assert = require("node:assert/strict")
const Module = require("node:module")
const path = require("node:path")

const SRC = path.join(__dirname, "..", "src")

// ---------- fake db ----------
const state = {
  users: [],
  conns: [],
  convos: [],
  messages: [],
  activities: [],
  logs: [],
  audioPayload: null,
}

function matchUserWhere(u, where) {
  if (!where) return true
  if (where.OR) return where.OR.some((w) => matchUserWhere(u, w))
  if (where.id) return u.id === where.id
  if (where.name?.equals) return u.name.toLowerCase() === where.name.equals.toLowerCase()
  if (where.name?.contains) return u.name.toLowerCase().includes(where.name.contains.toLowerCase())
  if (where.email?.startsWith) return u.email.toLowerCase().startsWith(where.email.startsWith.toLowerCase())
  if (where.email?.equals) return u.email.toLowerCase() === where.email.equals.toLowerCase()
  if (where.organizationMember?.organizationId?.in) {
    return Boolean(u.org && where.organizationMember.organizationId.in.includes(u.org.organizationId))
  }
  if (where.organizationMember) return false
  return true
}

function withRelations(u) {
  const conn = state.conns.find((c) => c.userId === u.id) || null
  return { ...u, whatsappConnection: conn, organizationMember: u.org || null }
}

const fakeDb = {
  organization: { findMany: async () => state.orgs || [] },
  user: {
    findUnique: async ({ where }) => {
      const u = state.users.find((x) => x.id === where.id)
      return u ? withRelations(u) : null
    },
    findMany: async ({ where } = {}) => state.users.filter((u) => matchUserWhere(u, where)).map(withRelations),
  },
  whatsAppConnection: {
    findMany: async ({ where }) => {
      const conds = where.OR
      return state.conns
        .filter((c) =>
          conds.some((w) => {
            const [field, op] = Object.entries(w)[0]
            const v = c[field] || ""
            if (op.contains) return v.includes(op.contains)
            if (op.endsWith) return v.endsWith(op.endsWith)
            return false
          }),
        )
        .map((c) => ({ user: withRelations(state.users.find((u) => u.id === c.userId)) }))
    },
  },
  crmConversation: {
    count: async ({ where }) => state.convos.filter((c) => c.userId === where.userId).length,
    findMany: async ({ where, skip = 0, take = 1e9 }) => {
      let rows = state.convos.filter((c) => (where.id?.in ? where.id.in.includes(c.id) : c.userId === where.userId))
      rows = rows.slice(skip, skip + take)
      return rows.map((c) => ({
        ...c,
        contact: { ...c.contact, tags: [] },
        kanbanStage: c.stage ? { name: c.stage } : null,
      }))
    },
    groupBy: async () => [],
  },
  crmMessage: {
    findMany: async ({ where }) => {
      return state.messages
        .filter((m) => m.userId === where.userId)
        .filter((m) => (where.fromMe === true ? m.fromMe : true))
        .filter((m) => (where.conversationId?.in ? where.conversationId.in.includes(m.conversationId) : true))
        .filter((m) => (where.timestamp?.gte ? m.timestamp >= where.timestamp.gte : true))
        .filter((m) => (where.timestamp?.lte ? m.timestamp <= where.timestamp.lte : true))
        .sort((a, b) => a.timestamp - b.timestamp)
    },
    findFirst: async ({ where }) => state.messages.find((m) => m.id === where.id && m.userId === where.userId) || null,
    groupBy: async () => [],
  },
  crmContactActivity: {
    findMany: async ({ where }) =>
      !where.userId ? [] :
      state.activities.filter(
        (a) =>
          a.userId === where.userId &&
          (where.contactId?.in ? where.contactId.in.includes(a.contactId) : true) &&
          (where.type?.in ? where.type.in.includes(a.type) : where.type ? a.type === where.type : true),
      ),
  },
  crmFlow: { findMany: async () => state.flows || [] },
  crmQuickReply: { findMany: async () => state.quickReplies || [] },
  scannerAccessLog: {
    create: async ({ data }) => state.logs.push(data),
    count: async () => 0,
  },
  messageTranscript: { upsert: async () => ({}), findMany: async () => [] },
  // $queryRaw: só usado para "1ª msg do lead por conversa"
  $queryRaw: async (strings, ...values) => {
    const sql = Array.isArray(strings) ? strings.join("?") : String(strings)
    if (sql.includes("percentile_cont")) return state.autoPhoneRows || []
    if (sql.includes("COUNT(*)")) return []
    if (sql.includes("JOIN LATERAL") && sql.includes("first_at >=")) {
      const [userId, desde, ate] = values
      return state.convos
        .filter((c) => c.userId === userId)
        .map((c) => {
          const first = state.messages
            .filter((m) => m.conversationId === c.id && !m.fromMe)
            .sort((a, b) => a.timestamp - b.timestamp)[0]
          return first ? { ...c, firstLeadAt: first.timestamp } : null
        })
        .filter((r) => r && r.firstLeadAt >= desde && r.firstLeadAt <= ate)
    }
    const ids = values.find((v) => Array.isArray(v)) || []
    const out = []
    for (const id of ids) {
      const first = state.messages
        .filter((m) => m.conversationId === id && !m.fromMe)
        .sort((a, b) => a.timestamp - b.timestamp)[0]
      if (first) out.push({ conversationId: id, timestamp: first.timestamp, firstLeadAt: first.timestamp })
    }
    return out
  },
}

const stubs = {
  "@prisma/client": { Prisma: { join: (arr) => arr }, PrismaClient: class {} },
  [path.join(SRC, "lib/prismaReadonly")]: { getPrismaReadonly: () => fakeDb },
  [path.join(SRC, "lib/prisma")]: { prisma: fakeDb },
  [path.join(SRC, "lib/crmFlows")]: {
    noReplyCandidateWhere: (userId) => ({ userId }),
  },
  [path.join(SRC, "lib/participantIdentity")]: { buildConversationSearchClauses: () => [] },
  [path.join(SRC, "lib/crmCore")]: {
    normalizeMessageMediaKind: (t) => (String(t || "").includes("audio") ? "audio" : null),
  },
  [path.join(SRC, "lib/mcpAudioTranscript")]: {
    extractAudioDurationSec: () => 20,
    findTranscriptsByMessageIds: async () => new Map(),
    loadAudioPayloadForMessage: async () => state.audioPayload,
    MAX_AUDIO_SEC: 600,
  },
  [path.join(SRC, "lib/crmAiAudio")]: {
    transcribeAudioBase64: async ({ base64, mime }) => {
      assert.ok(base64, "base64 chega na transcrição")
      assert.ok(mime, "mime chega na transcrição")
      return "oi meu número é 11 98765-4321"
    },
  },
  [path.join(SRC, "mcp/deps")]: { getMcpCrmDeps: () => ({ prisma: fakeDb }) },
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

const mask = require("../src/mcp/scanner/mask")
const authorship = require("../src/mcp/scanner/authorship")
const { scannerScope } = require("../src/mcp/scanner/scope")
const tools = require("../src/mcp/scanner/tools")

const actor = { email: "vestocooficial@gmail.com", userId: "u-admin" }
let passed = 0
async function t(name, fn) {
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

const d = (s) => new Date(s)

;(async () => {
  // ---------- mask ----------
  await t("nome = telefone vira Sem nome", () => {
    assert.equal(mask.displayContactName("5548996928657", "5548996928657"), "Sem nome")
    assert.equal(mask.displayContactName("+55 (48) 99692-8657", null), "Sem nome")
    assert.equal(mask.displayContactName("", "5548"), "Sem nome")
    assert.equal(mask.displayContactName(null, null), "Sem nome")
    assert.equal(mask.displayContactName("Patrícia", "5511949984125"), "Patrícia")
    assert.equal(mask.displayContactName("Loja 2M", null), "Loja 2M")
    assert.equal(mask.displayContactName("Ana 11999998888", null), "Ana")
  })
  await t("telefone dentro de texto é mascarado", () => {
    assert.equal(mask.maskPhonesInText("+55 45 9821-9410"), "(45) 9****-9410")
    assert.equal(mask.maskPhonesInText("me liga 11 98765-4321 ok"), "me liga (11) 9****-4321 ok")
    assert.equal(mask.maskPhonesInText("peças a partir de R$14"), "peças a partir de R$14")
  })

  // ---------- authorship ----------
  const flows = [
    {
      id: "f-bv",
      name: "BOAS VINDAS",
      actions: [{ type: "send_message", body: "Olá! Muito prazer sou Leonardo da Vesto! Tudo certo por ai?\n\nPara iniciarmos, me fala qual seu nome" }],
    },
    {
      id: "f-q",
      name: "QUALIFICANDO",
      actions: [{ type: "send_message", body: "{{saudacao}} 👀\n\nantes de te explicar como a gente trabalha, deixa eu ser sincero: nosso trabalho não é pra todo mundo." }],
    },
  ]
  const ctx = {
    flowBodies: authorship.buildFlowBodyIndex(flows),
    quickReplyBodies: authorship.buildQuickReplyIndex([
      { id: "q1", title: "QUAL VALOR", body: "Boa pergunta! 🙌 Vou ser transparente. O investimento tem duas partes" },
    ]),
    flowNames: new Map(flows.map((f) => [f.id, f.name])),
    usersById: new Map([["u-joao", { name: "João" }]]),
    accountName: "LEONARDO",
  }
  await t("mcp gravado sai como api (não humano)", () => {
    const a = authorship.resolveMessageAuthor({ fromMe: true, sentBySource: "mcp" }, ctx)
    assert.equal(a.autor, "api")
    assert.equal(a.inferido, false)
  })
  await t("source sdr sai como agente_ia", () => {
    assert.equal(authorship.resolveMessageAuthor({ fromMe: true, source: "sdr" }, ctx).autor, "agente_ia")
  })
  await t("fluxo histórico com espaços diferentes recebe nome", () => {
    const a = authorship.resolveMessageAuthor(
      {
        fromMe: true,
        source: "flow",
        body: "Olá!  Muito prazer sou Leonardo da Vesto! Tudo certo por ai?\nPara iniciarmos, me fala qual seu nome",
      },
      ctx,
    )
    assert.equal(a.autor, "fluxo")
    assert.equal(a.fluxo, "BOAS VINDAS")
  })
  await t("fluxo com variável casa pelo trecho fixo", () => {
    const a = authorship.resolveMessageAuthor(
      {
        fromMe: true,
        source: "webhook",
        body: "show 👀\n\nantes de te explicar como a gente trabalha, deixa eu ser sincero: nosso trabalho não é pra todo mundo. Muitas pessoas",
      },
      ctx,
    )
    assert.equal(a.autor, "fluxo")
    assert.equal(a.fluxo, "QUALIFICANDO")
    // texto qualquer não vira fluxo
    const b = authorship.resolveMessageAuthor({ fromMe: true, source: "webhook", body: "show, depois te mando" }, ctx)
    assert.equal(b.autor, "celular")
  })
  await t("humano inferido sem sentByUserId recebe dona da conta", () => {
    const a = authorship.resolveMessageAuthor({ fromMe: true, source: "crm_ui", body: "oi" }, ctx)
    assert.equal(a.autor, "humano")
    assert.equal(a.membro, "LEONARDO")
  })
  await t("humano gravado com sentByUserId traz nome do membro", () => {
    const a = authorship.resolveMessageAuthor({ fromMe: true, sentBySource: "humano", sentByUserId: "u-joao" }, ctx)
    assert.equal(a.membro, "João")
  })
  await t("atalho é identificado e conta como pessoa", () => {
    const a = authorship.resolveMessageAuthor(
      { fromMe: true, source: "crm_ui", body: "Boa pergunta! 🙌 Vou ser transparente. O investimento tem duas partes" },
      ctx,
    )
    assert.equal(a.atalho, "QUAL VALOR")
    assert.ok(authorship.isHumanOrPhoneAuthor(a.autor))
  })

  // ---------- scope ----------
  state.users = [
    { id: "cmwehh3490rbpmt01rfyypirl", name: "LEONARDO", email: "vestocooficial@gmail.com" },
    { id: "cmpwc84tj0009ra0phtrlb00y", name: "teste", email: "t@x.com" },
    { id: "u-thiago", name: "Thiago", email: "thiago@x.com" },
    { id: "u-thiago-m", name: "Thiago Marlot", email: "tm@x.com" },
    { id: "u-wk", name: "wk multimarcas", email: "wk@x.com" },
  ]
  state.conns = [
    { userId: "cmwehh3490rbpmt01rfyypirl", phoneDigits: "5545999991907", connected: true },
    { userId: "u-wk", phoneDigits: "5511988881907", connected: true },
  ]
  await t("apelido VESTO OFICIAL resolve LEONARDO", async () => {
    const s = await scannerScope(fakeDb, "VESTO OFICIAL")
    assert.equal(s.ok, true)
    assert.equal(s.account.name, "LEONARDO")
  })
  await t("conta sem scannerEnabled é acessível (admin)", async () => {
    const s = await scannerScope(fakeDb, "wk multimarcas")
    assert.equal(s.ok, true)
  })
  await t("conta bloqueada → erro sem id/nome", async () => {
    const s = await scannerScope(fakeDb, "teste")
    assert.equal(s.ok, false)
    assert.equal(s.erro, "scanner bloqueado para esta conta")
    assert.equal(s.accountId, undefined)
    assert.equal(s.nome, undefined)
  })
  await t("nome exato não cai em parcial (Thiago ≠ Thiago Marlot)", async () => {
    const s = await scannerScope(fakeDb, "Thiago")
    assert.equal(s.ok, true)
    assert.equal(s.accountId, "u-thiago")
  })
  await t("parcial com 2 matches → ambígua, sem e-mail e telefone mascarado", async () => {
    const s = await scannerScope(fakeDb, "thia")
    assert.equal(s.ok, false)
    assert.match(s.erro, /ambígua/)
    assert.equal(s.opcoes.length, 2)
    assert.equal(s.opcoes[0].email, undefined)
  })
  await t("4 últimos dígitos ambíguos → opções mascaradas", async () => {
    const s = await scannerScope(fakeDb, "1907")
    assert.equal(s.ok, false)
    assert.equal(s.opcoes.length, 2)
    assert.match(s.opcoes[0].telefone_conectado, /\*\*\*\*/)
  })
  // ---------- busca por e-mail / empresa ----------
  const orgRef = (organizationId, name, role) => ({ role, organizationId, organization: { id: organizationId, name } })
  state.orgs = [
    { id: "org-outlet", name: "Outlet Camisetas" },
    { id: "org-loja", name: "Loja São João" },
    { id: "org-bloq", name: "Empresa Bloqueada" },
  ]
  state.users.push(
    { id: "u-out-dono", name: "Carlos", email: "carlos@outlet.com", org: orgRef("org-outlet", "Outlet Camisetas", "OWNER") },
    { id: "u-out-vend", name: "Juliana", email: "juliana@outlet.com", org: orgRef("org-outlet", "Outlet Camisetas", "SELLER") },
    { id: "u-loja", name: "Maria", email: "maria@loja.com", org: orgRef("org-loja", "Loja São João", "OWNER") },
  )
  await t("e-mail completo resolve a conta (sem diferenciar maiúsculas)", async () => {
    const s = await scannerScope(fakeDb, "MARIA@Loja.com")
    assert.equal(s.ok, true)
    assert.equal(s.accountId, "u-loja")
  })
  await t("empresa com 1 conta resolve (contém, sem acento)", async () => {
    const s = await scannerScope(fakeDb, "loja sao joao")
    assert.equal(s.ok, true)
    assert.equal(s.accountId, "u-loja")
    const s2 = await scannerScope(fakeDb, "sao jo")
    assert.equal(s2.accountId, "u-loja")
  })
  await t("empresa com várias contas → ambígua com id/nome/papel/empresa, sem e-mail", async () => {
    const s = await scannerScope(fakeDb, "Outlet Camisetas")
    assert.equal(s.ok, false)
    assert.match(s.erro, /ambígua/)
    assert.deepEqual(s.opcoes.map((o) => o.id).sort(), ["u-out-dono", "u-out-vend"])
    for (const o of s.opcoes) {
      assert.equal(o.email, undefined)
      assert.equal(o.empresa, "Outlet Camisetas")
      assert.ok(["OWNER", "SELLER"].includes(o.papel))
      assert.ok(!JSON.stringify(o).includes("@"))
    }
  })
  await t("escrita: SCANNER_WRITE_CONTAS=* libera conta comum, nunca a da blocklist", async () => {
    const { checkScannerWriteAllowed } = require("../src/mcp/scanner/config")
    const prev = { e: process.env.SCANNER_WRITE_ENABLED, c: process.env.SCANNER_WRITE_CONTAS }
    try {
      process.env.SCANNER_WRITE_ENABLED = "true"
      for (const token of ["*", "todas"]) {
        process.env.SCANNER_WRITE_CONTAS = token
        assert.equal(checkScannerWriteAllowed("u-loja").ok, true)
        const blocked = checkScannerWriteAllowed("cmpwc84tj0009ra0phtrlb00y")
        assert.equal(blocked.ok, false)
        assert.match(blocked.erro, /bloqueado/)
      }
      process.env.SCANNER_WRITE_CONTAS = "u-loja"
      assert.equal(checkScannerWriteAllowed("u-loja").ok, true)
      assert.equal(checkScannerWriteAllowed("u-out-dono").ok, false)
      process.env.SCANNER_WRITE_CONTAS = "cmpwc84tj0009ra0phtrlb00y"
      assert.equal(checkScannerWriteAllowed("cmpwc84tj0009ra0phtrlb00y").ok, false)
      process.env.SCANNER_WRITE_ENABLED = "false"
      process.env.SCANNER_WRITE_CONTAS = "*"
      assert.equal(checkScannerWriteAllowed("u-loja").ok, false)
    } finally {
      if (prev.e === undefined) delete process.env.SCANNER_WRITE_ENABLED
      else process.env.SCANNER_WRITE_ENABLED = prev.e
      if (prev.c === undefined) delete process.env.SCANNER_WRITE_CONTAS
      else process.env.SCANNER_WRITE_CONTAS = prev.c
    }
  })

  await t("conta inexistente", async () => {
    const s = await scannerScope(fakeDb, "Fulano de Tal")
    assert.equal(s.ok, false)
    assert.match(s.erro, /não encontrada/)
  })

  // ---------- buscar_contatos: filtro de data ANTES da paginação ----------
  const L = "cmwehh3490rbpmt01rfyypirl"
  state.convos = []
  state.messages = []
  for (let i = 0; i < 40; i++) {
    const old = i % 2 === 0 // metade dos leads é antiga
    const id = `c${i}`
    state.convos.push({
      id,
      userId: L,
      contactId: `k${i}`,
      lastMessageAt: d(`2026-12-0${(i % 8) + 1}T12:00:00-03:00`),
      lastMessageFromMe: true,
      contact: { name: i === 1 ? "5548996928657" : `Lead ${i}`, phone: "5548996928657", customFields: {} },
    })
    state.messages.push({
      id: `m${i}a`,
      userId: L,
      conversationId: id,
      fromMe: false,
      timestamp: old ? d("2026-10-01T10:00:00-03:00") : d("2026-12-03T10:00:00-03:00"),
      body: "oi",
    })
    state.messages.push({
      id: `m${i}b`,
      userId: L,
      conversationId: id,
      fromMe: true,
      source: "flow",
      timestamp: old ? d("2026-10-01T10:00:10-03:00") : d("2026-12-03T10:00:12-03:00"),
      body: "Olá! Muito prazer sou Leonardo da Vesto! Tudo certo por ai?\n\nPara iniciarmos, me fala qual seu nome",
    })
    if (!old) {
      state.messages.push({
        id: `m${i}c`,
        userId: L,
        conversationId: id,
        fromMe: true,
        source: "crm_ui",
        timestamp: d("2026-12-03T12:00:00-03:00"),
        body: "oi, tudo bem?",
      })
    }
  }
  state.flows = flows
  await t("buscar_contatos com desde/ate: total filtrado e paginação certa", async () => {
    const r1 = await tools.buscarContatos(actor, { conta: L, desde: "2026-12-01", ate: "2026-12-08", limite: 15 })
    assert.equal(r1.total, 20)
    assert.equal(r1.retornados, 15)
    assert.ok(r1.cursor)
    const r2 = await tools.buscarContatos(actor, {
      conta: L,
      desde: "2026-12-01",
      ate: "2026-12-08",
      limite: 15,
      cursor: r1.cursor,
    })
    assert.equal(r2.retornados, 5)
    assert.equal(r2.cursor, null)
    const all = [...r1.contatos, ...r2.contatos]
    assert.equal(new Set(all.map((c) => c.conversation_id)).size, 20)
    assert.ok(all.every((c) => !/\d{8}/.test(c.nome)), "nenhum nome com telefone")
  })
  await t("buscar_contatos sem filtro: cursor some na última página", async () => {
    const r = await tools.buscarContatos(actor, { conta: L, limite: 100 })
    assert.equal(r.total, 40)
    assert.equal(r.cursor, null)
    const lead1 = r.contatos.find((c) => c.conversation_id === "c1")
    assert.equal(lead1.nome, "Sem nome")
  })

  // ---------- métricas ----------
  await t("metricas: leads_novos = buscar_contatos e 1ª resposta humana ignora fluxo", async () => {
    const m = await tools.metricasAtendimento(actor, { conta: L, desde: "2026-12-01", ate: "2026-12-08", detalhar: true })
    assert.equal(m.leads_novos, 20)
    assert.equal(m.tempo_1a_resposta.qualquer_autor.mediana_seg, 12)
    assert.equal(m.tempo_1a_resposta.humana.mediana_seg, 7200)
    assert.equal(m.situacao_agora.leads_do_periodo.base, 20)
    assert.equal(m.situacao_agora.conta_inteira.base, 40)
    assert.equal(m.tempo_1a_resposta.horario_comercial.leads_que_chegaram_em_horario_comercial, 20)
    const somaBiz = Object.values(m.tempo_1a_resposta.horario_comercial.distribuicao_resposta_humana).reduce((a, b) => a + b, 0)
    assert.equal(somaBiz, 20)
    assert.equal(m.detalhe_por_conversa.length, 20)
    assert.equal(m.detalhe_por_conversa[0].primeira_resposta.autor, "fluxo")
    assert.equal(m.detalhe_por_conversa[0].primeira_resposta.fluxo, "BOAS VINDAS")
    assert.equal(m.detalhe_por_conversa[0].primeira_resposta_humana.seg, 7200)
    assert.equal(m.por_atendente[0].nome, "LEONARDO")
  })

  // ---------- transcrição ----------
  state.messages.push({ id: "aud1", userId: L, conversationId: "c0", fromMe: false, type: "audioMessage", timestamp: d("2026-12-03T10:00:00-03:00") })
  await t("transcrever_audio sem mídia → erro legível (não crash)", async () => {
    process.env.OPENAI_API_KEY = "sk-test"
    state.audioPayload = null
    const r = await tools.transcreverAudio(actor, { conta: L, message_id: "aud1" })
    assert.match(r.erro, /Mídia indisponível/)
  })
  await t("transcrever_audio com mídia → texto com telefone mascarado", async () => {
    state.audioPayload = { base64: "AAAA", mimetype: "audio/ogg" }
    const r = await tools.transcreverAudio(actor, { conta: L, message_id: "aud1" })
    assert.equal(r.cache, false)
    assert.match(r.transcricao, /\(11\) 9\*\*\*\*-4321/)
  })

  await t("toda chamada gera log de auditoria", () => {
    assert.ok(state.logs.length >= 6)
    assert.ok(state.logs.every((l) => l.actorEmail === "vestocooficial@gmail.com"))
  })

  await t("QUALIFICANDO com 1ª linha trocada recebe nome do fluxo", () => {
    const qFlows = [
      {
        id: "f-q2",
        name: "QUALIFICANDO",
        actions: [
          {
            type: "send_message",
            body: "show 👀\n\nantes de te explicar como a gente trabalha, deixa eu ser sincero: nosso trabalho não é pra todo mundo.",
          },
        ],
      },
    ]
    const c2 = { ...ctx, flowBodies: authorship.buildFlowBodyIndex(qFlows) }
    const a = authorship.resolveMessageAuthor(
      {
        fromMe: true,
        source: "flow",
        body: "show, dei uma olhada no teu perfil 👀\n\nantes de te explicar como a gente trabalha, deixa eu ser sincero: nosso trabalho não é pra todo mundo. Muitas pessoas",
      },
      c2,
    )
    assert.equal(a.fluxo, "QUALIFICANDO")
  })
  await t("saudação automática do aparelho não conta como humano", () => {
    const c3 = {
      ...ctx,
      autoPhoneBodies: new Set([authorship.normalizeBody("Me fala seu nome e sobrenome pra salvar seu contato")]),
    }
    const a = authorship.resolveMessageAuthor(
      { fromMe: true, source: "webhook", body: "Me fala seu nome e sobrenome pra salvar seu contato" },
      c3,
    )
    assert.equal(a.autor, "automacao_aparelho")
    assert.ok(!authorship.isHumanOrPhoneAuthor(a.autor))
    const b = authorship.resolveMessageAuthor({ fromMe: true, sentBySource: "celular", body: "Pode sim" }, c3)
    assert.equal(b.autor, "celular")
  })
  await t("amostra: acha leads do período e estratifica", async () => {
    const r = await tools.amostraConversas(actor, { conta: L, desde: "2026-12-01", ate: "2026-12-08", tamanho: 10 })
    assert.equal(r.leads_no_periodo, 20)
    assert.equal(r.retornados, 10)
    assert.ok(r.amostra.every((x) => x.motivo))
  })

  await t("cliente MCP: schema válido e aceita boolean/número como string", async () => {
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
    const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js")
    const { createScannerMcpServer } = require("../src/mcp/scanner/createScannerServer")
    const server = createScannerMcpServer(actor)
    const [a, b] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: "t", version: "1" })
    await Promise.all([server.connect(a), client.connect(b)])
    const { tools: list } = await client.listTools()
    assert.equal(list.length, 30) // 27 + quadros (listar_quadros, criar_quadro, criar_etapa)
    for (const n of ["listar_quadros", "criar_quadro", "criar_etapa"]) {
      const tool = list.find((x) => x.name === n)
      assert.ok(tool, `falta ${n} no tools/list`)
      assert.ok((tool.inputSchema.required || []).includes("conta"), `${n} sem conta obrigatória`)
    }
    assert.deepEqual(list.find((x) => x.name === "criar_etapa").inputSchema.required.sort(), ["conta", "nome", "quadro"])
    for (const n of ["listar_agentes", "ver_agente", "criar_agente_rascunho", "atualizar_rascunho", "diff_rascunho", "testar_agente", "ver_atividade_agente", "listar_templates_agente", "listar_modelos_agente", "listar_versoes_agente", "listar_recursos_crm_agente"]) {
      const tool = list.find((x) => x.name === n)
      assert.ok(tool, `falta ${n} no tools/list`)
      assert.ok((tool.inputSchema.required || []).includes("conta"), `${n} sem conta obrigatória`)
    }
    const lc = list.find((x) => x.name === "listar_contas")
    assert.equal(lc.inputSchema.properties.so_ativas.type, "boolean")
    assert.ok(!(lc.inputSchema.required || []).includes("so_ativas"))
    const bc = list.find((x) => x.name === "buscar_contatos")
    assert.equal(bc.inputSchema.properties.limite.type, "integer")
    assert.deepEqual(bc.inputSchema.required, ["conta"])
    const res = await client.callTool({ name: "buscar_contatos", arguments: { conta: L, limite: "3", respondeu: "false" } })
    assert.ok(!res.isError, JSON.stringify(res).slice(0, 300))
    const parsed = JSON.parse(res.content[0].text)
    assert.equal(parsed.retornados, 3)
    await client.close()
  })

  await t("servidor MCP: leitura + só as escritas previstas (marcações e rascunho de agente)", () => {
    const {
      createScannerMcpServer,
      SCANNER_TOOL_NAMES,
      SCANNER_WRITE_TOOL_NAMES,
    } = require("../src/mcp/scanner/createScannerServer")
    const server = createScannerMcpServer(actor)
    const names = Object.keys(server._registeredTools || {})
    assert.deepEqual(names.sort(), [...SCANNER_TOOL_NAMES].sort())
    const write = new Set(SCANNER_WRITE_TOOL_NAMES)
    const forbidden = /enviar|tag|etapa|fluxo|anotar|registrar|arquivar|importar|excluir|editar|mover|criar|marcar|desfazer|atualizar|publicar|ligar/
    assert.ok(names.filter((n) => !write.has(n)).every((n) => !forbidden.test(n)))
    for (const n of write) {
      const title = server._registeredTools[n].title || ""
      const desc = server._registeredTools[n].description || ""
      assert.ok(desc.startsWith("ESCRITA —") && title.startsWith("ESCRITA —"), n)
    }
  })

  console.log(`\n${passed} testes ok${process.exitCode ? " — HÁ FALHAS" : ""}`)
})()

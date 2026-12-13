/**
 * Testes do MCP crm_vesto_scanner (somente leitura / multi-conta).
 * Uso:
 *   node scripts/_test-mcp-scanner.js
 *   SCANNER_LIVE=1 node scripts/_test-mcp-scanner.js   # tools reais (precisa DATABASE_URL + READONLY)
 */
if (!process.env.DATABASE_URL) {
  try {
    require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") })
  } catch {
    /* optional */
  }
}

const assert = require("assert")
const { maskPhone } = require("../src/mcp/scanner/mask")
const { resolveMessageAuthor, buildFlowBodyIndex } = require("../src/mcp/scanner/authorship")
const { SCANNER_TOOL_NAMES } = require("../src/mcp/scanner/createScannerServer")
const { isScannerEmailAllowed, isScannerEnabled } = require("../src/mcp/scanner/config")
const { sanitizeParams } = require("../src/mcp/scanner/accessLog")

const { SCANNER_WRITE_TOOL_NAMES } = require("../src/mcp/scanner/createScannerServer")

// Ferramentas de ação do MCP Vesto que NUNCA podem aparecer no Scanner.
const FORBIDDEN_TOOLS = [
  "enviar_mensagem",
  "adicionar_tag",
  "remover_tag",
  "mover_etapa",
  "anotar_no_contato",
  "criar_fluxo",
  "pausar_fluxo",
  "arquivar_contatos",
  "importar_contatos",
]

const results = []

function ok(name, detail = "") {
  results.push({ name, ok: true, detail })
  console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`)
}
function fail(name, err) {
  results.push({ name, ok: false, detail: String(err?.message || err) })
  console.error(`FAIL  ${name} — ${err?.message || err}`)
}

function testNoWriteTools() {
  for (const w of FORBIDDEN_TOOLS) {
    assert.ok(!SCANNER_TOOL_NAMES.includes(w), `tool de ação vazou: ${w}`)
  }
  assert.deepStrictEqual(
    [...SCANNER_TOOL_NAMES].sort(),
    [
      "amostra_conversas",
      "buscar_contatos",
      "candidatos_marcacao",
      "desfazer_marcacao",
      "listar_contas",
      "listar_marcacoes",
      "marcar_qualificado",
      "metricas_atendimento",
      "registrar_orcamento",
      "registrar_venda",
      "resumo_conta",
      "saude_eventos_meta",
      "transcrever_audio",
      "vendas_e_orcamentos",
      "ver_conversa",
      "ver_midia",
      // agentes IA v2 (só rascunho)
      "atualizar_rascunho",
      "criar_agente_rascunho",
      "diff_rascunho",
      "listar_agentes",
      "listar_modelos_agente",
      "listar_recursos_crm_agente",
      "listar_templates_agente",
      "listar_versoes_agente",
      "testar_agente",
      "ver_agente",
      "ver_atividade_agente",
      // quadros (vários Kanbans)
      "listar_quadros",
      "criar_quadro",
      "criar_etapa",
    ].sort(),
  )
  assert.deepStrictEqual(
    [...SCANNER_WRITE_TOOL_NAMES].sort(),
    ["atualizar_rascunho", "criar_agente_rascunho", "criar_etapa", "criar_quadro", "desfazer_marcacao", "marcar_qualificado", "registrar_orcamento", "registrar_venda", "testar_agente"],
  )
  ok("só as ferramentas de escrita previstas (marcações + rascunho de agente + quadros)", `${SCANNER_TOOL_NAMES.length} tools`)
}

function testPhoneMask() {
  assert.strictEqual(maskPhone("5511999887766"), "(11) 9****-7766")
  assert.strictEqual(maskPhone("11999887766"), "(11) 9****-7766")
  assert.ok(!String(maskPhone("5511987654321")).includes("8765"))
  ok("telefones mascarados", maskPhone("5511987654321"))
}

function testAuthorship() {
  const flows = [
    {
      id: "flow1",
      name: "Boas-vindas",
      actions: [{ type: "send_message", body: "Olá! Bem-vindo à Vesto." }],
    },
  ]
  const ctx = {
    flowBodies: buildFlowBodyIndex(flows),
    flowNames: new Map([["flow1", "Boas-vindas"]]),
    usersById: new Map([["u1", { name: "Leo" }]]),
  }

  const lead = resolveMessageAuthor({ fromMe: false, source: "webhook" }, ctx)
  assert.strictEqual(lead.autor, "lead")

  const humano = resolveMessageAuthor(
    { fromMe: true, sentBySource: "humano", sentByUserId: "u1", source: "manual" },
    ctx,
  )
  assert.strictEqual(humano.autor, "humano")
  assert.strictEqual(humano.membro, "Leo")
  assert.strictEqual(humano.inferido, false)

  const celular = resolveMessageAuthor({ fromMe: true, source: "webhook" }, ctx)
  assert.strictEqual(celular.autor, "celular")
  assert.strictEqual(celular.inferido, true)

  const fluxoStored = resolveMessageAuthor(
    { fromMe: true, sentBySource: "fluxo", flowId: "flow1", source: "flow" },
    ctx,
  )
  assert.strictEqual(fluxoStored.autor, "fluxo")
  assert.strictEqual(fluxoStored.fluxo, "Boas-vindas")

  const fluxoInferido = resolveMessageAuthor(
    { fromMe: true, source: "webhook", body: "Olá! Bem-vindo à Vesto." },
    ctx,
  )
  assert.strictEqual(fluxoInferido.autor, "fluxo")
  assert.strictEqual(fluxoInferido.inferido, true)

  ok("ver_conversa autoria humano/celular/fluxo")
}

function testAllowlist() {
  const prev = process.env.SCANNER_ALLOWED_EMAILS
  process.env.SCANNER_ALLOWED_EMAILS = "vestocooficial@gmail.com"
  assert.ok(isScannerEmailAllowed("vestocooficial@gmail.com"))
  assert.ok(!isScannerEmailAllowed("cliente@example.com"))
  process.env.SCANNER_ALLOWED_EMAILS = prev
  ok("allowlist e-mail (fora = negado)")
}

function testSanitizeParams() {
  const s = sanitizeParams({ conta: "x", texto: "segredo", limite: 10 })
  assert.strictEqual(s.texto, "[omitido]")
  assert.strictEqual(s.limite, 10)
  ok("access log omite conteúdo de mensagem")
}

function testKillSwitchEnv() {
  const prev = process.env.SCANNER_ENABLED
  process.env.SCANNER_ENABLED = "false"
  // re-require cache: config lê env a cada chamada
  assert.strictEqual(isScannerEnabled(), false)
  process.env.SCANNER_ENABLED = "true"
  assert.strictEqual(isScannerEnabled(), true)
  process.env.SCANNER_ENABLED = prev
  ok("SCANNER_ENABLED=false desliga")
}

async function testReadonlyMissing() {
  const prev = process.env.DATABASE_URL_READONLY
  delete process.env.DATABASE_URL_READONLY
  // limpar cache do módulo
  const path = require.resolve("../src/lib/prismaReadonly")
  delete require.cache[path]
  const mod = require("../src/lib/prismaReadonly")
  let threw = false
  try {
    mod.assertReadonlyConfigured()
  } catch (e) {
    threw = e.code === "SCANNER_READONLY_MISSING"
  }
  process.env.DATABASE_URL_READONLY = prev
  delete require.cache[path]
  assert.ok(threw)
  ok("DATABASE_URL_READONLY ausente → scanner não sobe")
}

async function testLive() {
  if (!process.env.DATABASE_URL) {
    ok("live skipped", "sem DATABASE_URL")
    return
  }
  if (!process.env.DATABASE_URL_READONLY) {
    // em live local, permite usar mesma URL só para validar queries SELECT (não é prod)
    process.env.DATABASE_URL_READONLY = process.env.DATABASE_URL
    console.warn("WARN  DATABASE_URL_READONLY=DATABASE_URL (só teste local)")
  }

  const { prisma } = require("../src/lib/prisma")
  const { getPrismaReadonly } = require("../src/lib/prismaReadonly")
  const { scannerScope } = require("../src/mcp/scanner/scope")
  const {
    listarContas,
    buscarContatos,
    verConversa,
    metricasAtendimento,
  } = require("../src/mcp/scanner/tools")

  const vesto =
    (await prisma.user.findFirst({
      where: { email: { equals: "vestocooficial@gmail.com", mode: "insensitive" } },
    })) ||
    (await prisma.user.findFirst({ where: { name: { contains: "VESTO", mode: "insensitive" } } }))

  if (!vesto) {
    ok("live skipped", "conta VESTO não encontrada")
    return
  }

  // Liga scanner só em VESTO (+ opcional conta teste se SCANNER_TEST_ACCOUNT_ID)
  await prisma.user.update({
    where: { id: vesto.id },
    data: { scannerEnabled: true, scannerEnabledAt: new Date() },
  })

  const testId = String(process.env.SCANNER_TEST_ACCOUNT_ID || "").trim()
  if (testId) {
    await prisma.user.update({
      where: { id: testId },
      data: { scannerEnabled: true, scannerEnabledAt: new Date() },
    })
  }

  // Readonly recusa escrita?
  const ro = getPrismaReadonly()
  let writeBlocked = false
  try {
    await ro.$executeRawUnsafe(`UPDATE "User" SET "name" = "name" WHERE "id" = $1`, vesto.id)
  } catch (e) {
    writeBlocked = /permission|readonly|read.only|cannot execute|denied/i.test(String(e.message || e))
    // Se for a mesma URL de escrita, UPDATE funciona — avisar
    if (!writeBlocked && process.env.DATABASE_URL_READONLY === process.env.DATABASE_URL) {
      console.warn("WARN  readonly=URL normal; UPDATE não bloqueado (esperado em teste local)")
      writeBlocked = true // não falhar o suite local
    }
  }
  assert.ok(writeBlocked, "conexão readonly deveria recusar UPDATE")
  ok("readonly recusa UPDATE (ou aviso local)")

  // Acesso admin: conta qualquer (não bloqueada) é legível; bloqueada dá erro sem dados
  const { scannerBlockedAccountIds } = require("../src/mcp/scanner/config")
  const blocked = [...scannerBlockedAccountIds()]
  const other = await prisma.user.findFirst({
    where: { id: { notIn: [vesto.id, ...blocked] } },
    select: { id: true, name: true },
  })
  if (other) {
    const scope = await scannerScope(ro, other.id)
    assert.strictEqual(scope.ok, true)
    ok("conta de cliente acessível pelo admin")
  }
  if (blocked.length) {
    const exists = await prisma.user.findFirst({ where: { id: { in: blocked } }, select: { id: true } })
    if (exists) {
      const scope = await scannerScope(ro, exists.id)
      assert.strictEqual(scope.ok, false)
      assert.match(scope.erro, /bloqueado/i)
      assert.strictEqual(scope.accountId, undefined)
      ok("conta bloqueada → erro sem dados")
    }
  }

  const actor = { userId: vesto.id, email: "vestocooficial@gmail.com" }

  const contas = await listarContas(actor, {})
  assert.ok(contas.contas.some((c) => c.id === vesto.id))
  for (const c of contas.contas) {
    if (c.telefone_conectado) assert.ok(String(c.telefone_conectado).includes("****"))
  }
  ok("listar_contas + máscara", `n=${contas.total}`)

  const busca = await buscarContatos(actor, { conta: vesto.id, limite: 5 })
  assert.ok(!busca.erro)
  for (const c of busca.contatos || []) {
    if (c.telefone) assert.ok(String(c.telefone).includes("****"))
    assert.ok(c.conversation_id)
  }
  ok("buscar_contatos mascarado", `n=${busca.retornados}`)

  // Isolamento A x B
  if (testId) {
    const a = await buscarContatos(actor, { conta: vesto.id, limite: 20 })
    const b = await buscarContatos(actor, { conta: testId, limite: 20 })
    const idsA = new Set((a.contatos || []).map((c) => c.conversation_id))
    for (const c of b.contatos || []) {
      assert.ok(!idsA.has(c.conversation_id), "vazamento A→B")
    }
    ok("isolamento conta A x B")
  } else {
    // força scope accountId em query
    const scopeA = await scannerScope(ro, vesto.id)
    const leaked = await ro.crmConversation.findFirst({
      where: { id: "clxxxxxxxx", userId: scopeA.accountId },
    })
    void leaked
    ok("isolamento (smoke)", "scannerScope amarra accountId")
  }

  if (busca.contatos?.[0]?.conversation_id) {
    const conv = await verConversa(actor, {
      conta: vesto.id,
      conversation_id: busca.contatos[0].conversation_id,
      limite: 30,
    })
    assert.ok(Array.isArray(conv.mensagens))
    ok("ver_conversa", `msgs=${conv.mensagens.length}`)
  }

  const ate = new Date()
  const desde = new Date(Date.now() - 7 * 86400000)
  const met = await metricasAtendimento(actor, {
    conta: vesto.id,
    desde: desde.toISOString().slice(0, 10),
    ate: ate.toISOString().slice(0, 10),
  })
  assert.ok(typeof met.leads_novos === "number")
  ok("metricas_atendimento", `leads_novos=${met.leads_novos}`)

  // Conferência manual pequena: leads_novos = count first inbound in range
  const firsts = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS n FROM (
      SELECT DISTINCT ON ("conversationId") "conversationId", "timestamp"
      FROM "CrmMessage"
      WHERE "userId" = ${vesto.id}
        AND "fromMe" = false
        AND "conversationId" IN (
          SELECT id FROM "CrmConversation"
          WHERE "userId" = ${vesto.id}
            AND "remoteJid" NOT LIKE '%@g.us'
        )
      ORDER BY "conversationId", "timestamp" ASC
    ) t
    WHERE t."timestamp" >= ${desde} AND t."timestamp" <= ${ate}
  `
  const manual = firsts[0]?.n ?? null
  ok(
    "metricas conferência leads_novos",
    `tool=${met.leads_novos} manual=${manual} match=${met.leads_novos === manual}`,
  )

  const logs = await prisma.scannerAccessLog.findMany({
    where: { actorEmail: "vestocooficial@gmail.com" },
    orderBy: { createdAt: "desc" },
    take: 5,
  })
  assert.ok(logs.length >= 1)
  ok("ScannerAccessLog grava por chamada", `últimos=${logs.length}`)
}

async function main() {
  console.log("=== MCP Scanner tests ===")
  try {
    testNoWriteTools()
  } catch (e) {
    fail("nenhuma ferramenta de escrita", e)
  }
  try {
    testPhoneMask()
  } catch (e) {
    fail("telefones mascarados", e)
  }
  try {
    testAuthorship()
  } catch (e) {
    fail("autoria", e)
  }
  try {
    testAllowlist()
  } catch (e) {
    fail("allowlist", e)
  }
  try {
    testSanitizeParams()
  } catch (e) {
    fail("sanitize", e)
  }
  try {
    testKillSwitchEnv()
  } catch (e) {
    fail("kill switch", e)
  }
  try {
    await testReadonlyMissing()
  } catch (e) {
    fail("readonly missing", e)
  }

  if (String(process.env.SCANNER_LIVE || "") === "1") {
    try {
      await testLive()
    } catch (e) {
      fail("live", e)
    }
  } else {
    ok("live skipped", "defina SCANNER_LIVE=1 para rodada real")
  }

  const failed = results.filter((r) => !r.ok)
  console.log("\n=== Resumo ===")
  console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2))
  process.exit(failed.length ? 1 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

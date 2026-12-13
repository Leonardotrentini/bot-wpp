/**
 * Teste de integração dos QUADROS (vários Kanbans por conta).
 *
 * Roda contra um Postgres LOCAL com o seed (scripts/_quadros-seed-sql.js) já migrado
 * (scripts/quadros-migrate.js --apply). Recusa qualquer DATABASE_URL que não seja localhost.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:55432/vesto_copy node scripts/_test-quadros.js
 *
 * Cobre: função nova com a flag ligada (quadro "Agente IA" com 8 etapas e "Novo" homônima,
 * mover entre quadros, quadro de entrada, fluxo por etapa, tag QUALIFICADO → LeadQualified,
 * agente v2 isolado por quadro, arquivar bloqueado), flag desligada e isolamento entre contas (API e MCP).
 */
const url = String(process.env.DATABASE_URL || "")
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Recusado: DATABASE_URL precisa ser um Postgres local (este teste grava dados).")
  process.exit(2)
}
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-quadros-local"
process.env.SCANNER_WRITE_ENABLED = "true"
process.env.DATABASE_URL_READONLY = process.env.DATABASE_URL_READONLY || url

// Nenhuma chamada sai da máquina: Graph API da Meta é interceptada e registrada.
const metaCalls = []
const realFetch = global.fetch
global.fetch = async (input, init) => {
  const u = String(input?.url || input)
  if (/graph\.facebook\.com/.test(u)) {
    let body = null
    try {
      body = JSON.parse(init?.body || "null")
    } catch {
      /* ok */
    }
    metaCalls.push({ url: u.replace(/access_token=[^&]+/, "access_token=***"), body })
    return new Response(JSON.stringify({ events_received: 1, fbtrace_id: "local" }), { status: 200, headers: { "content-type": "application/json" } })
  }
  if (!/^http:\/\/127\.0\.0\.1:/.test(u)) throw new Error(`fetch externo bloqueado no teste: ${u}`)
  return realFetch(input, init)
}

const A = process.env.QUADROS_TEST_A || "u_seed_05" // flag ligada (dona da org_b)
const B = process.env.QUADROS_TEST_B || "u_seed_07" // flag ligada, outra conta (isolamento)
const C = process.env.QUADROS_TEST_C || "u_seed_08" // flag desligada
process.env.SCANNER_WRITE_CONTAS = [A, B].join(",")
process.env.IG_TOOL_ALLOWED_ORG_ID = process.env.QUADROS_TEST_ORG || "org_b" // gate do MCP admin (crm vesto) = org da conta A

const express = require("express")
const jwt = require("jsonwebtoken")
const { prisma } = require("../src/lib/prisma")
const { createCrmRouter } = require("../src/routes/crm")
const quadrosLib = require("../src/lib/crmQuadros")
const { ensureContactAndConversation } = require("../src/lib/crmCore")
const engine = require("../src/lib/agents/engine")
const mcpTools = require("../src/mcp/tools")
const mcpAdmin = require("../src/lib/mcpAdmin")
const scanner = require("../src/mcp/scanner/tools")

let ok = 0
let fail = 0
function check(nome, cond, extra) {
  if (cond) {
    ok++
    console.log(`  ok   ${nome}`)
  } else {
    fail++
    console.log(`  FAIL ${nome}${extra !== undefined ? ` → ${JSON.stringify(extra).slice(0, 500)}` : ""}`)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function tokenFor(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId } })
  const m = await prisma.organizationMember.findFirst({ where: { userId } }).catch(() => null)
  return jwt.sign(
    { sub: u.id, email: u.email, name: u.name, role: u.role, orgId: m?.organizationId || null, orgRole: m?.role || null },
    process.env.JWT_SECRET,
    { expiresIn: "1h" },
  )
}

async function main() {
  const io = { to: () => ({ emit: () => {} }), emit: () => {} }
  const app = express()
  app.use(express.json())
  app.use("/api/crm", createCrmRouter({ io }))
  const server = await new Promise((r) => {
    const s = app.listen(0, () => r(s))
  })
  const base = `http://127.0.0.1:${server.address().port}/api/crm`
  const tok = { [A]: await tokenFor(A), [B]: await tokenFor(B), [C]: await tokenFor(C) }
  async function api(user, method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${tok[user]}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try {
      json = await res.json()
    } catch {
      /* vazio */
    }
    return { status: res.status, body: json }
  }

  // Estado inicial: liga a flag em A e B (como o PATCH do admin faz), C fica desligada.
  await prisma.user.updateMany({ where: { id: { in: [A, B] } }, data: { quadrosHabilitado: true } })
  await prisma.user.update({ where: { id: C }, data: { quadrosHabilitado: false } })
  await prisma.user.updateMany({ where: { id: { in: [A, B, C] } }, data: { scannerEnabled: true } }).catch(() => {})
  await quadrosLib.ensureQuadros(prisma, A)
  await quadrosLib.ensureQuadros(prisma, B)

  const stagesAntes = await api(A, "GET", "/stages")
  const principal = await quadrosLib.getDefaultBoard(prisma, A)
  let novoPrincipal = (stagesAntes.body.stages || []).find((s) => s.name === "Novo")
  if (!novoPrincipal) {
    novoPrincipal = (await api(A, "POST", "/stages", { name: "Novo", color: "#38bdf8" })).body.stage
  }

  console.log("\n[5] Função nova (flag ligada na conta A)")
  // 5.1 criar quadro "Agente IA" com 8 etapas (inclui "Novo", homônima do Principal)
  const etapasIA = ["Novo", "Qualificação", "Negociação", "Orçamento", "Venda realizada", "Descarte", "Não agora", "Personalizado"]
  const cq = await api(A, "POST", "/quadros", { nome: "Agente IA", etapas: etapasIA })
  check("POST /quadros cria 'Agente IA' (201)", cq.status === 201, cq.body)
  const ia = cq.body?.quadro
  const iaStages = (await api(A, "GET", `/stages?quadroId=${ia?.id}`)).body?.stages || []
  check("quadro IA tem as 8 etapas na ordem pedida", JSON.stringify(iaStages.map((s) => s.name)) === JSON.stringify(etapasIA), iaStages.map((s) => s.name))
  const iaNovo = iaStages.find((s) => s.name === "Novo")
  const iaQualif = iaStages.find((s) => s.name === "Qualificação")
  check("'Novo' do IA tem id diferente do 'Novo' do Principal", iaNovo && iaNovo.id !== novoPrincipal.id)
  const stagesDepois = await api(A, "GET", "/stages")
  check(
    "GET /stages sem quadro continua devolvendo só o Principal (mesmos ids/ordem)",
    JSON.stringify((stagesDepois.body.stages || []).map((s) => s.id)) ===
      JSON.stringify((await api(A, "GET", "/stages")).body.stages.map((s) => s.id)) &&
      (stagesDepois.body.stages || []).every((s) => !iaStages.some((x) => x.id === s.id)),
  )
  const dupNome = await api(A, "POST", "/quadros", { nome: "agente ia" })
  check("nome de quadro duplicado é recusado", dupNome.status === 400)

  // Resolução por nome: sem quadro → Principal; com quadro → IA
  const rPadrao = await mcpTools.resolveStageId?.(A, "Novo")
  if (mcpTools.resolveStageId) {
    check("MCP resolveStageId('Novo') sem quadro = Novo do Principal", rPadrao?.id === novoPrincipal.id, rPadrao)
    const rIa = await mcpTools.resolveStageId(A, "Novo", "Agente IA")
    check("MCP resolveStageId('Novo', 'Agente IA') = Novo do IA", rIa?.id === iaNovo.id, rIa)
  }

  // 5.2 mover contato entre quadros
  const conv = await prisma.crmConversation.findFirst({ where: { userId: A, kanbanStageId: novoPrincipal.id } })
    || (await prisma.crmConversation.findFirst({ where: { userId: A, kanbanStageId: { not: null }, kanbanStage: { quadroId: principal.id } } }))
  const mv = await api(A, "PATCH", `/conversations/${conv.id}`, { kanbanStageId: iaQualif.id })
  check("PATCH /conversations move o contato para 'Agente IA › Qualificação'", mv.status === 200 && mv.body?.conversation?.kanbanStageId === iaQualif.id, mv.body)
  await sleep(300)
  const act = await prisma.crmContactActivity.findFirst({ where: { contactId: conv.contactId, type: "stage_changed" }, orderBy: { createdAt: "desc" } })
  check("histórico stage_changed gravado na troca de quadro", act?.payload?.stageId === iaQualif.id, act?.payload)
  const listaIa = await api(A, "GET", `/conversations?quadroId=${ia.id}&limit=200`)
  const listaPr = await api(A, "GET", `/conversations?quadroId=${principal.id}&limit=500`)
  const idsIa = (listaIa.body?.conversations || []).map((c) => c.id)
  const idsPr = (listaPr.body?.conversations || []).map((c) => c.id)
  check("contato aparece no Kanban do IA", idsIa.includes(conv.id), { status: listaIa.status, n: idsIa.length })
  check("contato some do Kanban do Principal", !idsPr.includes(conv.id))

  // 5.3 trocar quadro de entrada e ver lead novo cair nele
  const pe = await api(A, "PATCH", `/quadros/${ia.id}`, { entradaDeLeads: true })
  check("PATCH /quadros/:id {entradaDeLeads:true}", pe.status === 200, pe.body)
  const jid1 = `55119${String(Date.now()).slice(-8)}@s.whatsapp.net`
  const lead1 = await ensureContactAndConversation(prisma, A, jid1, { pushName: "Lead Teste IA" })
  check("lead novo cai em 'Agente IA › Novo'", lead1.conversation?.kanbanStageId === iaNovo.id, lead1.conversation?.kanbanStageId)
  const entradaUnica = await prisma.crmQuadro.count({ where: { userId: A, entradaDeLeads: true } })
  check("exatamente um quadro de entrada", entradaUnica === 1, entradaUnica)
  await api(A, "PATCH", `/quadros/${principal.id}`, { entradaDeLeads: true })
  const jid2 = `55118${String(Date.now()).slice(-8)}@s.whatsapp.net`
  const lead2 = await ensureContactAndConversation(prisma, A, jid2, { pushName: "Lead Teste Principal" })
  const defaultOld = await prisma.crmKanbanStage.findFirst({ where: { userId: A, isDefault: true, quadroId: principal.id }, orderBy: { sortOrder: "asc" } })
  check("entrada de volta no Principal → etapa padrão de antes", lead2.conversation?.kanbanStageId === (defaultOld?.id || null), {
    got: lead2.conversation?.kanbanStageId,
    want: defaultOld?.id,
  })

  // 5.4 fluxo por etapa disparando no quadro novo
  const tagFluxo = await prisma.crmTag.upsert({
    where: { userId_name: { userId: A, name: "FLUXO_QUADRO_IA" } },
    update: {},
    create: { userId: A, name: "FLUXO_QUADRO_IA", color: "#22c55e" },
  }).catch(async () => (await prisma.crmTag.findFirst({ where: { userId: A, name: "FLUXO_QUADRO_IA" } })) || prisma.crmTag.create({ data: { userId: A, name: "FLUXO_QUADRO_IA", color: "#22c55e" } }))
  const flow = await prisma.crmFlow.create({
    data: {
      userId: A,
      name: "Teste quadros: entrou em IA › Negociação",
      enabled: true,
      enabledAt: new Date(Date.now() - 60_000),
      trigger: { type: "stage_change", stageId: iaStages.find((s) => s.name === "Negociação").id },
      actions: [{ type: "add_tag", tagId: tagFluxo.id }],
      cooldownPerContactHours: 0,
    },
  })
  const mv2 = await api(A, "PATCH", `/conversations/${conv.id}`, { kanbanStageId: iaStages.find((s) => s.name === "Negociação").id })
  let run = null
  for (let i = 0; i < 30 && !run; i++) {
    await sleep(200)
    run = await prisma.crmFlowRun.findFirst({ where: { flowId: flow.id, conversationId: conv.id } })
  }
  check("fluxo 'entrou em Agente IA › Negociação' disparou (CrmFlowRun)", mv2.status === 200 && Boolean(run), run)
  const temTag = await prisma.crmContactTag.findFirst({ where: { contactId: conv.contactId, tagId: tagFluxo.id } })
  check("ação do fluxo aplicou a tag", Boolean(temTag))
  // fluxo do Principal com mesmo nome de etapa NÃO dispara (gatilho é por id)
  const flowPr = await prisma.crmFlow.create({
    data: {
      userId: A,
      name: "Teste quadros: entrou em Principal › Novo",
      enabled: true,
      enabledAt: new Date(Date.now() - 60_000),
      trigger: { type: "stage_change", stageId: novoPrincipal.id },
      actions: [{ type: "add_tag", tagId: tagFluxo.id }],
      cooldownPerContactHours: 0,
    },
  })
  await api(A, "PATCH", `/conversations/${conv.id}`, { kanbanStageId: iaNovo.id })
  await sleep(1500)
  const runPr = await prisma.crmFlowRun.findFirst({ where: { flowId: flowPr.id, conversationId: conv.id } })
  check("entrar em 'IA › Novo' não dispara fluxo de 'Principal › Novo'", !runPr, runPr)

  // 5.5 tag QUALIFICADO → LeadQualified (igual a hoje, independe do quadro)
  let qual = await prisma.crmTag.findFirst({ where: { userId: A, name: "QUALIFICADO" } })
  if (!qual) qual = await prisma.crmTag.create({ data: { userId: A, name: "QUALIFICADO", color: "#f59e0b" } })
  await prisma.crmContactTag.deleteMany({ where: { contactId: conv.contactId, tagId: qual.id } })
  await prisma.crmContact.update({ where: { id: conv.contactId }, data: { qualifiedEventSentAt: null } })
  await prisma.metaIntegration.upsert({
    where: { userId: A },
    update: { enabled: true, pixelId: "PIXEL_TESTE_LOCAL", accessToken: "TOKEN_TESTE_LOCAL" },
    create: { userId: A, enabled: true, pixelId: "PIXEL_TESTE_LOCAL", accessToken: "TOKEN_TESTE_LOCAL" },
  })
  const metaAntes = metaCalls.length
  const tq = await api(A, "POST", `/contacts/${conv.contactId}/tags`, { tagId: qual.id })
  check("tag QUALIFICADO em contato do quadro IA → metaTracking LeadQualified", tq.status === 200 && tq.body?.metaTracking?.eventName === "LeadQualified", {
    status: tq.status,
    meta: tq.body?.metaTracking,
  })
  const evs = metaCalls.slice(metaAntes).flatMap((c) => c.body?.data || []).map((e) => e.event_name)
  check("evento enviado à Graph API (interceptada) = LeadQualified", evs.includes("LeadQualified"), evs)

  // 5.6 agente v2 ligado ao quadro novo ignora contatos do Principal
  const convPr = await prisma.crmConversation.findFirst({
    where: { userId: A, kanbanStageId: { not: null }, kanbanStage: { quadroId: principal.id } },
    include: { contact: { include: { tags: { include: { tag: true } } } } },
  })
  const convIa = await prisma.crmConversation.findFirst({
    where: { id: conv.id },
    include: { contact: { include: { tags: { include: { tag: true } } } } },
  })
  const cfgIa = { escopo: { contas: [A] }, funil: { quadroId: ia.id } }
  check("agentBoardAllows: contato do IA → permitido", await quadrosLib.agentBoardAllows(prisma, cfgIa, convIa))
  check("agentBoardAllows: contato do Principal → bloqueado", !(await quadrosLib.agentBoardAllows(prisma, cfgIa, convPr)))
  const g = await engine.gate({ prisma }, { agent: { id: "x", organizationId: null }, config: cfgIa, conversation: convPr, state: {} })
  check("engine.gate devolve fora_quadro para contato do Principal", g?.reason === "fora_quadro", g)
  const cfgSemQuadro = { escopo: { contas: [A] }, funil: {} }
  check("agente sem quadroId (existente) → quadro Principal, como hoje", await quadrosLib.agentBoardAllows(prisma, cfgSemQuadro, convPr))
  check("agente sem quadroId não atua no IA", !(await quadrosLib.agentBoardAllows(prisma, cfgSemQuadro, convIa)))
  const semEtapa = { userId: A, kanbanStageId: null }
  check("Sem estágio só conta no quadro de entrada (Principal)", await quadrosLib.agentBoardAllows(prisma, cfgSemQuadro, semEtapa))
  check("Sem estágio não conta para agente do IA (não é entrada)", !(await quadrosLib.agentBoardAllows(prisma, cfgIa, semEtapa)))
  const before = await prisma.crmAiAgentConvState.count({ where: { conversationId: convPr.id } }).catch(() => null)
  // onInbound com agente publicado não existe no seed → retorna false sem efeito; o isolamento é coberto pelo gate acima.

  // 5.7 arquivar quadro com contatos é bloqueado
  const arq1 = await api(A, "POST", `/quadros/${principal.id}/arquivar`, {})
  check("arquivar o Principal (padrão) é bloqueado (409)", arq1.status === 409 && arq1.body?.error === "QUADRO_PADRAO", arq1.body)
  await api(A, "PATCH", `/quadros/${ia.id}`, { entradaDeLeads: true })
  const arq2 = await api(A, "POST", `/quadros/${ia.id}/arquivar`, {})
  check("arquivar quadro de entrada é bloqueado (409)", arq2.status === 409 && arq2.body?.error === "QUADRO_ENTRADA", arq2.body)
  await api(A, "PATCH", `/quadros/${principal.id}`, { entradaDeLeads: true })
  const arq3 = await api(A, "POST", `/quadros/${ia.id}/arquivar`, {})
  check("arquivar quadro com contatos sem destino é bloqueado (409)", arq3.status === 409 && arq3.body?.error === "QUADRO_COM_CONTATOS" && arq3.body?.contatos > 0, arq3.body)
  const nIa = await prisma.crmConversation.count({ where: { userId: A, kanbanStage: { quadroId: ia.id } } })
  check("nada foi movido nem apagado na tentativa bloqueada", nIa > 0 && (await prisma.crmQuadro.findUnique({ where: { id: ia.id } })).arquivado === false)
  const arq4 = await api(A, "POST", `/quadros/${ia.id}/arquivar`, { moverParaEtapaId: novoPrincipal.id })
  check("arquivar movendo contatos para 'Principal › Novo' funciona", arq4.status === 200 && arq4.body?.movidos === nIa, arq4.body)
  check("etapas do quadro arquivado continuam existindo (nada apagado)", (await prisma.crmKanbanStage.count({ where: { quadroId: ia.id } })) === 8)
  const desarq = await api(A, "POST", `/quadros/${ia.id}/desarquivar`, {})
  check("desarquivar volta o quadro", desarq.status === 200)

  console.log("\n[flag desligada] conta C")
  const qC = await api(C, "GET", "/quadros")
  check("GET /quadros com flag off → habilitado:false, sem quadros", qC.status === 200 && qC.body?.habilitado === false && qC.body?.quadros?.length === 0, qC.body)
  const pC = await api(C, "POST", "/quadros", { nome: "X" })
  check("POST /quadros com flag off → 403 QUADROS_DESABILITADO", pC.status === 403 && pC.body?.error === "QUADROS_DESABILITADO", pC.body)
  const sC = await api(C, "GET", "/stages")
  check("GET /stages da conta C sem quadroId no payload", (sC.body?.stages || []).every((s) => !("quadroId" in s)), sC.body?.stages?.[0])
  const lqC = await mcpTools.listarQuadros(C)
  check("MCP listar_quadros conta C → habilitado false", lqC?.habilitado === false, lqC)
  const scC = await scanner.criarQuadroScanner({ email: "teste@local", userId: A }, { conta: C, nome: "Y", dry_run: false })
  check("Scanner criar_quadro na conta C (flag off) recusado", scC?.ok === false, scC)

  console.log("\n[6] Isolamento A x B")
  const iaB = await api(B, "GET", `/stages?quadroId=${ia.id}`)
  check("B não lê etapas do quadro de A (404/vazio)", iaB.status === 404 || (iaB.body?.stages || []).length === 0, { s: iaB.status, b: iaB.body })
  const renB = await api(B, "PATCH", `/quadros/${ia.id}`, { nome: "hack" })
  check("B não renomeia quadro de A (404)", renB.status === 404, renB.body)
  const arqB = await api(B, "POST", `/quadros/${ia.id}/arquivar`, {})
  check("B não arquiva quadro de A (404)", arqB.status === 404, arqB.body)
  const entB = await api(B, "PATCH", `/quadros/${principal.id}`, { entradaDeLeads: true })
  check("B não define entrada no quadro de A (404)", entB.status === 404, entB.body)
  const stB = await api(B, "POST", "/stages", { name: "Invasão", quadroId: ia.id })
  check("B não cria etapa no quadro de A", stB.status >= 400 && stB.status < 500, { s: stB.status, b: stB.body })
  const convA = await prisma.crmConversation.findFirst({ where: { userId: A } })
  const mvB = await api(B, "PATCH", `/conversations/${convA.id}`, { kanbanStageId: iaNovo.id })
  check("B não move contato de A", mvB.status === 404 || mvB.status === 403, mvB.status)
  const lqB = await mcpTools.listarQuadros(B)
  check("MCP listar_quadros(B) não mostra quadros de A", !(lqB?.quadros || []).some((q) => q.id === ia.id || q.id === principal.id), lqB)
  if (mcpTools.resolveStageId) {
    const rx = await mcpTools.resolveStageId(B, "Novo", ia.id).catch((e) => ({ erro: e.message }))
    check("MCP resolveStageId(B, 'Novo', <quadro de A>) não devolve etapa de A", !rx || rx.erro || (rx.id && !iaStages.some((s) => s.id === rx.id)), rx)
  }
  const ceB = await scanner.criarEtapaScanner({ email: "teste@local", userId: A }, { conta: B, quadro: ia.id, nome: "Invasão", dry_run: false })
  check("Scanner criar_etapa(conta B, quadro de A) recusado", ceB?.ok === false, ceB)
  const lqsB = await scanner.listarQuadrosScanner({ email: "teste@local", userId: A }, { conta: B })
  check("Scanner listar_quadros(B) só com quadros de B", (lqsB?.quadros || []).every((q) => q.id !== ia.id && q.id !== principal.id), lqsB)

  console.log("\n[MCP escrita Scanner] conta A")
  const cqDry = await scanner.criarQuadroScanner({ email: "teste@local", userId: A }, { conta: A, nome: "Pós-venda" })
  check("criar_quadro dry_run padrão não grava", cqDry?.ok && cqDry?.dry_run === true && !(await prisma.crmQuadro.findFirst({ where: { userId: A, nome: "Pós-venda" } })), cqDry)
  const cqReal = await scanner.criarQuadroScanner({ email: "teste@local", userId: A }, { conta: A, nome: "Pós-venda", dry_run: false })
  check("criar_quadro dry_run=false cria", cqReal?.ok === true && Boolean(await prisma.crmQuadro.findFirst({ where: { userId: A, nome: "Pós-venda" } })), cqReal)
  const ceA = await scanner.criarEtapaScanner({ email: "teste@local", userId: A }, { conta: A, quadro: "Pós-venda", nome: "Novo", dry_run: false })
  check("criar_etapa 'Novo' no quadro Pós-venda (homônima permitida)", ceA?.ok === true, ceA)
  const ceA2 = await scanner.criarEtapaScanner({ email: "teste@local", userId: A }, { conta: A, quadro: "Pós-venda", nome: "Recompra", ordem: 1, dry_run: false })
  const pv = await prisma.crmQuadro.findFirst({ where: { userId: A, nome: "Pós-venda" } })
  const pvSt = await prisma.crmKanbanStage.findMany({ where: { quadroId: pv.id }, orderBy: { sortOrder: "asc" } })
  check("criar_etapa com ordem=1 renumera só o quadro", ceA2?.ok && pvSt.map((s) => s.name).join(",") === "Recompra,Novo", pvSt.map((s) => [s.name, s.sortOrder]))
  const audit = await prisma.scannerAccessLog?.count?.({ where: { tool: { in: ["criar_quadro", "criar_etapa"] } } }).catch(() => null)
  if (audit != null) check("escritas registradas no log de auditoria do Scanner", audit >= 3, audit)
  // mcpAdmin (crm vesto) com quadro
  const prevCriar = await mcpAdmin.criarEtapa(A, { nome: "Teste MCP", quadro: "Pós-venda" })
  check("crm vesto criar_etapa com quadro devolve prévia/execução sem erro", prevCriar && !prevCriar.erro && prevCriar.ok !== false, prevCriar)
  const rf = await mcpTools.resumoFunil?.(A, { quadro: "Pós-venda" })
  if (rf) check("resumo_funil com quadro Pós-venda devolve etapas do quadro", JSON.stringify(rf).includes("Recompra"), rf)

  // limpeza dos fluxos de teste (evita ruído em outros testes)
  await prisma.crmFlow.updateMany({ where: { id: { in: [flow.id, flowPr.id] } }, data: { enabled: false } })
  void before
  server.close()
  console.log(`\nResultado: ${ok} ok, ${fail} falha(s)`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect().catch(() => {})
  process.exit(1)
})

/**
 * Auditoria dos QUADROS (Fase A do prompt de auditoria de 13/12/2026): 11 cenários, cada um com várias checagens.
 * Empresa estilo Baseset no seed: org_a = dono u_seed_01 + vendedora u_seed_02 (marcada no quadro novo)
 * + vendedores u_seed_03 e u_seed_04 (desmarcados; u_seed_03 nunca teve quadro). org_b = outra empresa (isolamento).
 * Postgres LOCAL com o seed (scripts/_quadros-seed-sql.js) migrado. Recusa banco que não seja localhost.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:55432/vesto_qa node scripts/_test-quadros-auditoria.js
 *
 * Saída: uma linha por checagem e, no fim, a tabela A1..A11 (passou/falhou).
 */
const url = String(process.env.DATABASE_URL || "")
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Recusado: DATABASE_URL precisa ser um Postgres local (este teste grava dados).")
  process.exit(2)
}
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-quadros-local"
process.env.DATABASE_URL_READONLY = process.env.DATABASE_URL_READONLY || url
process.env.IG_TOOL_ALLOWED_ORG_ID = "org_a"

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
    metaCalls.push({ body })
    return new Response(JSON.stringify({ events_received: 1 }), { status: 200, headers: { "content-type": "application/json" } })
  }
  if (!/^http:\/\/127\.0\.0\.1:/.test(u)) throw new Error(`fetch externo bloqueado no teste: ${u}`)
  return realFetch(input, init)
}

const DONO = "u_seed_01"
const VA = "u_seed_02" // marcada, recebe leads
const VB = "u_seed_03" // desmarcado, nunca teve quadro
const VC = "u_seed_04" // desmarcado
const OUTRA = "u_seed_05" // dona da org_b
const ORG_A = [DONO, VA, VB, VC]

const express = require("express")
const jwt = require("jsonwebtoken")
const { prisma } = require("../src/lib/prisma")
const { createCrmRouter } = require("../src/routes/crm")
const quadrosLib = require("../src/lib/crmQuadros")
const { ensureContactAndConversation } = require("../src/lib/crmCore")
const mcpTools = require("../src/mcp/tools")

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const res = {}
let cur = null
function secao(id, titulo) {
  cur = id
  res[id] = { titulo, ok: 0, falhas: [] }
  console.log(`\n[${id}] ${titulo}`)
}
function check(nome, cond, extra) {
  if (cond) {
    res[cur].ok++
    console.log(`  ok   ${nome}`)
  } else {
    res[cur].falhas.push(nome)
    console.log(`  FAIL ${nome}${extra !== undefined ? ` → ${JSON.stringify(extra).slice(0, 400)}` : ""}`)
  }
}

async function snapshot(userIds) {
  const out = {}
  for (const uid of userIds) {
    const stages = await prisma.crmKanbanStage.findMany({ where: { userId: uid }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }] })
    const counts = await prisma.crmConversation.groupBy({ by: ["kanbanStageId"], where: { userId: uid }, _count: true })
    const m = Object.fromEntries(counts.map((c) => [c.kanbanStageId || "sem", c._count]))
    out[uid] = {
      etapas: stages.map((s) => `${s.id}|${s.name}|${s.sortOrder}|${s.isDefault}|${m[s.id] || 0}`),
      sem: m.sem || 0,
      semQuadro: stages.filter((s) => !s.quadroId).length,
    }
  }
  return out
}

async function tokenFor(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId } })
  const m = await prisma.organizationMember.findFirst({ where: { userId } })
  return jwt.sign({ sub: u.id, email: u.email, name: u.name, role: u.role, orgId: m?.organizationId || null, orgRole: m?.role || null }, process.env.JWT_SECRET, {
    expiresIn: "1h",
  })
}

async function main() {
  const app = express()
  app.use(express.json())
  app.use("/api/crm", createCrmRouter({ io: { to: () => ({ emit() {} }), emit() {} } }))
  const server = await new Promise((r) => {
    const s = app.listen(0, () => r(s))
  })
  const base = `http://127.0.0.1:${server.address().port}/api/crm`
  const tok = {}
  for (const u of [...ORG_A, OUTRA]) tok[u] = await tokenFor(u)
  async function api(user, method, path, body) {
    const r = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${tok[user]}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try {
      json = await r.json()
    } catch {
      /* vazio */
    }
    return { status: r.status, body: json }
  }
  const names = (a) => (a || []).map((s) => s.name)
  const allUsers = (await prisma.user.findMany({ select: { id: true }, orderBy: { id: "asc" } })).map((u) => u.id)

  await prisma.user.updateMany({ where: { id: { in: [...ORG_A, OUTRA] } }, data: { quadrosHabilitado: false } })
  const antes = await snapshot(allUsers)
  await prisma.user.update({ where: { id: DONO }, data: { quadrosHabilitado: true } })

  // ---------------------------------------------------------------- A1
  secao("A1", "Migração/ligar quadros: ids, ordem e contagens iguais em todas as contas (inclusive vendedor sem quadro)")
  const g0 = await api(DONO, "GET", "/quadros")
  check("GET /quadros do dono (sync da empresa) responde 200", g0.status === 200, g0.body)
  const depoisA1 = await snapshot(allUsers)
  const difs = allUsers.filter((u) => JSON.stringify(antes[u].etapas) !== JSON.stringify(depoisA1[u].etapas) || antes[u].sem !== depoisA1[u].sem)
  check("todas as 40 contas: mesmas etapas (id, nome, ordem, padrão, contatos) e mesmos 'sem etapa'", difs.length === 0, difs)
  for (const u of ORG_A) {
    check(`${u}: tem Principal e nenhuma etapa sem quadro`, depoisA1[u].semQuadro === 0 && Boolean(await quadrosLib.getDefaultBoard(prisma, u)), depoisA1[u].semQuadro)
  }

  // ---------------------------------------------------------------- A2
  secao("A2", "Criar quadro com membro desmarcado: nenhuma etapa criada na conta dele")
  const etapasIA = ["Lead novo", "Qualificação", "Negociação", "Orçamento", "Venda realizada", "Descarte", "Não agora", "Personalizado"]
  const antesA2 = await snapshot([VB, VC])
  const quadrosAntesVB = await prisma.crmQuadro.count({ where: { userId: { in: [VB, VC] } } })
  const cIA = await api(DONO, "POST", "/quadros", {
    nome: "Agente IA",
    etapas: etapasIA,
    entradaDeLeads: false,
    equipe: [{ userId: VA, permissao: "usar", recebeLeads: true }],
  })
  check("dono cria 'Agente IA' com equipe = só a vendedora A (201)", cIA.status === 201, cIA.body)
  const ia = cIA.body?.quadro
  const depoisA2 = await snapshot([VB, VC])
  check("vendedor B (desmarcado): nenhuma etapa nova", JSON.stringify(antesA2[VB].etapas) === JSON.stringify(depoisA2[VB].etapas), depoisA2[VB].etapas.length - antesA2[VB].etapas.length)
  check("vendedor C (desmarcado): nenhuma etapa nova", JSON.stringify(antesA2[VC].etapas) === JSON.stringify(depoisA2[VC].etapas), depoisA2[VC].etapas.length - antesA2[VC].etapas.length)
  const novosVB = await prisma.crmQuadro.findMany({ where: { userId: { in: [VB, VC] }, padrao: false } })
  check(
    "desmarcados: só a linha de controle (arquivada, fora da equipe), nada visível",
    novosVB.length - quadrosAntesVB <= 2 && novosVB.every((q) => q.arquivado && q.naEquipe === false),
    novosVB.map((q) => [q.nome, q.arquivado, q.naEquipe]),
  )
  const qVA = (await api(VA, "GET", "/quadros")).body?.quadros || []
  const iaVA = qVA.find((q) => q.nome === "Agente IA")
  check("vendedora A (marcada) recebe o quadro com as 8 etapas", Boolean(iaVA) && JSON.stringify(names((await api(VA, "GET", `/stages?quadroId=${iaVA?.id}`)).body?.stages)) === JSON.stringify(etapasIA))
  const eqIA = ((await api(DONO, "GET", "/quadros")).body?.quadros || []).find((q) => q.id === ia?.id)?.equipe || []
  check("tela de equipe mostra B e C fora da equipe", [VB, VC].every((u) => eqIA.some((e) => e.userId === u && e.naEquipe === false)), eqIA)

  // Regressões do mesmo bug: dono cria etapa no quadro (propagação) e quem está fora continua sem nada.
  const cEt = await api(DONO, "POST", "/stages", { name: "Etapa extra", quadroId: ia?.id })
  check("dono cria etapa no quadro: vendedora A ganha, B e C não", cEt.status === 201 &&
    Boolean(await prisma.crmKanbanStage.findFirst({ where: { userId: VA, name: "Etapa extra" } })) &&
    !(await prisma.crmKanbanStage.findFirst({ where: { userId: { in: [VB, VC] }, name: "Etapa extra" } })), cEt.body)
  await api(DONO, "DELETE", `/stages/${cEt.body?.stage?.id}`)
  // Entrar na equipe depois: as etapas nascem nessa hora (mesma ordem do dono).
  const eqC = await api(DONO, "PUT", `/quadros/${ia?.id}/equipe`, { equipe: [{ userId: VC, naEquipe: true, permissao: "usar" }] })
  const mbC = await prisma.crmQuadro.findFirst({ where: { userId: VC, chave: ia?.id } })
  const stC = mbC ? await quadrosLib.listBoardStages(prisma, VC, mbC) : []
  check("vendedor C entra na equipe depois: ganha as 8 etapas na ordem", eqC.status === 200 && !mbC.arquivado && JSON.stringify(names(stC)) === JSON.stringify(etapasIA), names(stC))
  const saiC = await api(DONO, "PUT", `/quadros/${ia?.id}/equipe`, { equipe: [{ userId: VC, naEquipe: false }] })
  check("…e sai de novo (sem contatos): quadro volta a ficar arquivado", saiC.status === 200 && (await prisma.crmQuadro.findUnique({ where: { id: mbC.id } })).arquivado)
  // Chamada antiga sem equipe (API/MCP): todos os vendedores, como antes.
  const cOld = await api(DONO, "POST", "/quadros", { nome: "Antigo", etapas: ["X1"] })
  const espOld = await prisma.crmQuadro.findMany({ where: { chave: cOld.body?.quadro?.id, userId: { in: [VA, VB, VC] } } })
  check("chamada antiga sem equipe: todos os vendedores no quadro (compat)", cOld.status === 201 && espOld.length === 3 && espOld.every((q) => q.naEquipe !== false && !q.arquivado), espOld.length)
  // Vendedor que entra na empresa depois não entra sozinho em quadro nenhum.
  await prisma.user.upsert({ where: { id: "u_aud_novo" }, update: {}, create: { id: "u_aud_novo", name: "Novo vendedor", email: "u_aud_novo@seed.test", passwordHash: "x" } })
  await prisma.organizationMember.upsert({ where: { userId: "u_aud_novo" }, update: {}, create: { organizationId: "org_a", userId: "u_aud_novo", role: "SELLER" } })
  await api(DONO, "GET", "/quadros")
  check("vendedor novo na empresa: nenhuma etapa criada em quadros da empresa", (await prisma.crmKanbanStage.count({ where: { userId: "u_aud_novo", quadro: { padrao: false } } })) === 0)
  await prisma.crmKanbanStage.deleteMany({ where: { userId: "u_aud_novo" } })
  await prisma.crmQuadro.deleteMany({ where: { userId: "u_aud_novo" } })
  await prisma.organizationMember.delete({ where: { userId: "u_aud_novo" } })
  await prisma.user.delete({ where: { id: "u_aud_novo" } }).catch(() => {})

  // ---------------------------------------------------------------- A3
  secao("A3", "Criar quadro digitando nome de etapa que já existe: Principal intacto (copia, nunca move)")
  const principalD = await quadrosLib.getDefaultBoard(prisma, DONO)
  const prAntes = await quadrosLib.listBoardStages(prisma, DONO, principalD)
  const nomeExistente = prAntes[0].name
  const cntAntes = await prisma.crmConversation.count({ where: { kanbanStageId: prAntes[0].id } })
  const cCp = await api(DONO, "POST", "/quadros", { nome: "Cópia", etapas: [nomeExistente, "Extra"], equipe: [] })
  check(`cria quadro com a etapa "${nomeExistente}" (201)`, cCp.status === 201, cCp.body)
  const prDepois = await quadrosLib.listBoardStages(prisma, DONO, principalD)
  check("Principal: mesmas etapas, mesmos ids e ordem", JSON.stringify(prAntes.map((s) => s.id + s.sortOrder)) === JSON.stringify(prDepois.map((s) => s.id + s.sortOrder)))
  const stOrig = await prisma.crmKanbanStage.findUnique({ where: { id: prAntes[0].id } })
  check("a etapa original continua no Principal (não foi movida)", stOrig?.quadroId === principalD.id, stOrig?.quadroId)
  check("…com os mesmos contatos", (await prisma.crmConversation.count({ where: { kanbanStageId: prAntes[0].id } })) === cntAntes)
  const stCp = (await api(DONO, "GET", `/stages?quadroId=${cCp.body?.quadro?.id}`)).body?.stages || []
  check("o quadro novo ganhou uma etapa NOVA com o mesmo nome (id diferente)", stCp.some((s) => s.name === nomeExistente && s.id !== prAntes[0].id), stCp)

  // ---------------------------------------------------------------- A4
  secao("A4", "Recebe leads novos: só a vendedora marcada vai para o quadro novo")
  const iaMirror = await prisma.crmQuadro.findFirst({ where: { userId: VA, chave: ia?.id } })
  const lead = async (uid, tag) => {
    const r = await ensureContactAndConversation(prisma, uid, `55${tag}${String(Date.now()).slice(-8)}@s.whatsapp.net`, { pushName: `Lead ${tag}` })
    const st = r.conversation?.kanbanStageId ? await prisma.crmKanbanStage.findUnique({ where: { id: r.conversation.kanbanStageId } }) : null
    return { conv: r.conversation, st }
  }
  const lA = await lead(VA, "21")
  check("lead novo da vendedora A cai em 'Agente IA › Lead novo'", lA.st?.quadroId === iaMirror?.id && lA.st?.name === "Lead novo", lA.st)
  const lD = await lead(DONO, "22")
  check("lead novo do dono continua no Principal", !lD.st || lD.st.quadroId === principalD.id, lD.st)
  const lB = await lead(VB, "23")
  const prB = await quadrosLib.getDefaultBoard(prisma, VB)
  check("lead novo do vendedor B continua no Principal", !lB.st || lB.st.quadroId === prB?.id, lB.st)

  // ---------------------------------------------------------------- A5
  secao("A5", "Tag criada pelo dono disponível nas contas da empresa; QUALIFICADO segue disparando LeadQualified por conta")
  const qualA0 = await prisma.crmTag.findMany({ where: { userId: VA, name: { equals: "QUALIFICADO", mode: "insensitive" } } })
  const tg = await api(DONO, "POST", "/tags", { name: "ATENDIMENTO HUMANO", color: "#ef4444" })
  check("dono cria a tag ATENDIMENTO HUMANO (201)", tg.status === 201, tg.body)
  const tagVA = await prisma.crmTag.findFirst({ where: { userId: VA, name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } } })
  check("a tag passa a existir na conta da vendedora A (onde o agente roda)", Boolean(tagVA))
  check("…e na do vendedor B", Boolean(await prisma.crmTag.findFirst({ where: { userId: VB, name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } } })))
  check("nenhuma conta de outra empresa ganhou a tag", !(await prisma.crmTag.findFirst({ where: { userId: OUTRA, name: "ATENDIMENTO HUMANO" } })))
  const tgV = await api(VA, "POST", "/tags", { name: "TAG DA VENDEDORA" })
  check("tag criada por vendedora fica só na conta dela", tgV.status === 201 && !(await prisma.crmTag.findFirst({ where: { userId: { not: VA }, name: "TAG DA VENDEDORA" } })))
  await prisma.user.update({ where: { id: DONO }, data: { quadrosHabilitado: false } })
  await api(DONO, "POST", "/tags", { name: "TAG SEM FLAG" })
  check("dono com quadros desligados: tag fica só na conta dele (igual a antes)", !(await prisma.crmTag.findFirst({ where: { userId: { not: DONO }, name: "TAG SEM FLAG" } })))
  await prisma.user.update({ where: { id: DONO }, data: { quadrosHabilitado: true } })
  const qualD = await prisma.crmTag.findMany({ where: { userId: { in: ORG_A }, name: { equals: "QUALIFICADO", mode: "insensitive" } } })
  check("QUALIFICADO: no máximo 1 por conta (nada duplicado)", new Set(qualD.map((t) => t.userId)).size === qualD.length)
  const qualA1 = await prisma.crmTag.findMany({ where: { userId: VA, name: { equals: "QUALIFICADO", mode: "insensitive" } } })
  check("QUALIFICADO da vendedora A: mesma tag (mesmo id, sem duplicar)", JSON.stringify(qualA0.map((t) => t.id)) === JSON.stringify(qualA1.map((t) => t.id)) && qualA1.length === 1, qualA1.length)
  await prisma.metaIntegration.upsert({
    where: { userId: VA },
    update: { enabled: true, pixelId: "PIXEL_LOCAL", accessToken: "TOKEN_LOCAL" },
    create: { userId: VA, enabled: true, pixelId: "PIXEL_LOCAL", accessToken: "TOKEN_LOCAL" },
  })
  const m0 = metaCalls.length
  const tq = await api(VA, "POST", `/contacts/${lA.conv.contactId}/tags`, { tagId: qualA1[0].id })
  check("QUALIFICADO num contato do quadro novo → metaTracking LeadQualified", tq.body?.metaTracking?.eventName === "LeadQualified", tq.body?.metaTracking)
  check("…evento enviado à Graph (interceptada)", metaCalls.slice(m0).flatMap((c) => c.body?.data || []).some((e) => e.event_name === "LeadQualified"))

  // ---------------------------------------------------------------- A6
  secao("A6", "Fluxos por etapa: continuam no Principal e funcionam no quadro novo")
  const tagF = await prisma.crmTag.create({ data: { userId: DONO, name: "FLUXO_AUD_PR", color: "#22c55e" } })
  const convD = await prisma.crmConversation.findFirst({ where: { userId: DONO, kanbanStage: { quadroId: principalD.id } } })
  const alvoPr = prDepois.find((s) => s.id !== convD.kanbanStageId)
  const fPr = await prisma.crmFlow.create({
    data: { userId: DONO, name: "aud pr", enabled: true, enabledAt: new Date(Date.now() - 60000), trigger: { type: "stage_change", stageId: alvoPr.id }, actions: [{ type: "add_tag", tagId: tagF.id }], cooldownPerContactHours: 0 },
  })
  await api(DONO, "PATCH", `/conversations/${convD.id}`, { kanbanStageId: alvoPr.id })
  let run = null
  for (let i = 0; i < 30 && !run; i++) {
    await sleep(200)
    run = await prisma.crmFlowRun.findFirst({ where: { flowId: fPr.id, conversationId: convD.id } })
  }
  check("fluxo do Principal (dono) disparou", Boolean(run))
  const stIA_A = await quadrosLib.listBoardStages(prisma, VA, iaMirror)
  const tagFA = await prisma.crmTag.create({ data: { userId: VA, name: "FLUXO_AUD_IA", color: "#22c55e" } })
  const fIA = await prisma.crmFlow.create({
    data: {
      userId: VA,
      name: "aud ia",
      enabled: true,
      enabledAt: new Date(Date.now() - 60000),
      trigger: { type: "stage_change", stageId: stIA_A.find((s) => s.name === "Qualificação").id },
      actions: [{ type: "add_tag", tagId: tagFA.id }],
      cooldownPerContactHours: 0,
    },
  })
  await api(VA, "PATCH", `/conversations/${lA.conv.id}`, { kanbanStageId: stIA_A.find((s) => s.name === "Qualificação").id })
  run = null
  for (let i = 0; i < 30 && !run; i++) {
    await sleep(200)
    run = await prisma.crmFlowRun.findFirst({ where: { flowId: fIA.id, conversationId: lA.conv.id } })
  }
  check("fluxo da vendedora na etapa do quadro novo disparou", Boolean(run))
  check("…e aplicou a tag", Boolean(await prisma.crmContactTag.findFirst({ where: { contactId: lA.conv.contactId, tagId: tagFA.id } })))

  // ---------------------------------------------------------------- A7
  secao("A7", "Mover entre quadros, arquivar (bloqueado com contatos), trocar quadro de entrada")
  const prA = await quadrosLib.getDefaultBoard(prisma, VA)
  const convPrA = await prisma.crmConversation.findFirst({ where: { userId: VA, kanbanStage: { quadroId: prA.id } } })
  const mv = await api(VA, "PATCH", `/conversations/${convPrA.id}`, { kanbanStageId: stIA_A[0].id })
  check("vendedora move contato do Principal para o quadro novo", mv.status === 200 && mv.body?.conversation?.kanbanStageId === stIA_A[0].id, mv.body)
  const mvBack = await api(VA, "PATCH", `/conversations/${convPrA.id}`, { kanbanStageId: (await quadrosLib.listBoardStages(prisma, VA, prA))[0].id })
  check("…e de volta", mvBack.status === 200)
  const arq = await api(DONO, "POST", `/quadros/${ia.id}/arquivar`, {})
  check("arquivar quadro com contatos → 409", arq.status === 409 && arq.body?.error === "QUADRO_COM_CONTATOS", arq.body)
  const ent = await api(DONO, "PATCH", `/quadros/${ia.id}`, { entradaDeLeads: true })
  check("dono troca o quadro de entrada (200)", ent.status === 200, ent.body)
  check("…entrada do dono = Agente IA", (await prisma.crmQuadro.findFirst({ where: { userId: DONO, entradaDeLeads: true } }))?.id === ia.id)
  const entB = await prisma.crmQuadro.findFirst({ where: { userId: VB, entradaDeLeads: true } })
  check("…vendedor B (fora da equipe) continua no Principal", entB?.id === prB?.id, entB)
  await api(DONO, "PATCH", `/quadros/${principalD.id}`, { entradaDeLeads: true })

  // ---------------------------------------------------------------- A8
  secao("A8", "Isolamento: a outra empresa não vê nem mexe em quadros, etapas e tags (API e MCP)")
  await prisma.user.update({ where: { id: OUTRA }, data: { quadrosHabilitado: true } })
  check("outra empresa: GET /stages do quadro → 404", (await api(OUTRA, "GET", `/stages?quadroId=${ia.id}`)).status === 404)
  const xp = await api(OUTRA, "PATCH", `/quadros/${ia.id}`, { nome: "x" })
  check("outra empresa: renomear → 404", xp.status === 404, xp.status)
  const xe = await api(OUTRA, "PUT", `/quadros/${ia.id}/equipe`, { equipe: [{ userId: VA, naEquipe: false }] })
  check("outra empresa: mexer na equipe → 404", xe.status === 404, xe.status)
  const tagsOutra = (await api(OUTRA, "GET", "/tags")).body?.tags || []
  check("outra empresa: GET /tags não lista tags da org_a", !tagsOutra.some((t) => t.name === "ATENDIMENTO HUMANO"))
  const mq = await mcpTools.listarQuadros(OUTRA)
  check("MCP listar_quadros da outra empresa não mostra o 'Agente IA'", !(mq?.quadros || []).some((q) => q.nome === "Agente IA"), mq)
  const ot = await api(OUTRA, "POST", "/tags", { name: "TAG DA B" })
  check("tag da outra empresa não vaza para a org_a", ot.status === 201 && !(await prisma.crmTag.findFirst({ where: { userId: { in: ORG_A }, name: "TAG DA B" } })))

  // ---------------------------------------------------------------- A9
  secao("A9", "MCP: ferramentas novas registradas no Scanner e no crm vesto; chamada sem quadro = igual a antes")
  const { createScannerMcpServer } = require("../src/mcp/scanner/createScannerServer")
  const { createCrmMcpServer } = require("../src/mcp/createServer")
  const sc = createScannerMcpServer({ email: "aud@local", userId: DONO })
  const scTools = Object.keys(sc._registeredTools || {})
  for (const t of ["listar_quadros", "criar_quadro", "criar_etapa", "listar_recursos_crm_agente"]) check(`Scanner tem ${t}`, scTools.includes(t), scTools.length)
  const crm = createCrmMcpServer(DONO)
  const crmTools = crm._registeredTools || {}
  check("crm vesto tem listar_quadros", Boolean(crmTools.listar_quadros))
  const rfShape = JSON.stringify(Object.keys(crmTools.resumo_funil?.inputSchema?.shape || crmTools.resumo_funil?.inputSchema || {}))
  check("crm vesto resumo_funil aceita quadro (opcional)", rfShape.includes("quadro"), rfShape)
  const rf0 = await mcpTools.resumoFunil(VB, {})
  const rfP = await mcpTools.resumoFunil(VB, { quadro: "Principal" })
  delete rf0.geradoEm
  delete rfP.geradoEm
  check("resumo_funil sem quadro = com quadro Principal (vendedor B)", JSON.stringify(rf0.porEtapa) === JSON.stringify(rfP.porEtapa))
  const mqB = await mcpTools.listarQuadros(VB)
  check("listar_quadros do vendedor B não mostra quadro em que ele não atua", !(mqB?.quadros || []).some((q) => q.nome === "Agente IA"), (mqB?.quadros || []).map((q) => q.nome))

  // ---------------------------------------------------------------- A10
  secao("A10", "Agente v2 preso ao quadro")
  const cfg = { escopo: { contas: ORG_A }, funil: { quadroId: ia.id } }
  const convIA = await prisma.crmConversation.findUnique({ where: { id: lA.conv.id } })
  const convPr = await prisma.crmConversation.findFirst({ where: { userId: VA, kanbanStage: { quadroId: prA.id } } })
  check("agente do 'Agente IA' atua no contato da vendedora que está no quadro", await quadrosLib.agentBoardAllows(prisma, cfg, convIA))
  check("…e ignora contato dela no Principal", !(await quadrosLib.agentBoardAllows(prisma, cfg, convPr)))
  const convB = await prisma.crmConversation.findFirst({ where: { userId: VB } })
  check("…e ignora contato do vendedor fora da equipe", !(await quadrosLib.agentBoardAllows(prisma, cfg, convB)))
  check("agente sem quadro: comportamento de antes (atua em tudo)", await quadrosLib.agentBoardAllows(prisma, { escopo: { contas: ORG_A }, funil: {} }, convB))

  // ---------------------------------------------------------------- A11
  secao("A11", "Kanban sem colunas fantasmas (vendedor e dono com 'Vendedor: todos')")
  for (const u of [VB, VC]) {
    const qs = ((await api(u, "GET", "/quadros")).body?.quadros || []).map((q) => q.id)
    const all = (await api(u, "GET", "/stages?quadroId=all")).body?.stages || []
    const fantasmas = all.filter((s) => !s.quadroId || !qs.includes(s.quadroId))
    check(`${u}: todas as etapas (quadroId=all) pertencem a quadros visíveis`, fantasmas.length === 0, fantasmas.map((s) => s.name))
    const def = (await api(u, "GET", "/stages")).body?.stages || []
    check(`${u}: Kanban padrão = as mesmas etapas de antes`, JSON.stringify(def.map((s) => s.id)) === JSON.stringify(antes[u].etapas.map((e) => e.split("|")[0])))
  }
  const qsA = ((await api(VA, "GET", "/quadros")).body?.quadros || []).map((q) => q.id)
  const allA = (await api(VA, "GET", "/stages?quadroId=all")).body?.stages || []
  check("vendedora A: nenhuma etapa fora dos quadros dela", allA.every((s) => s.quadroId && qsA.includes(s.quadroId)))
  const stD = (await api(DONO, "GET", `/stages?quadroId=${ia.id}`)).body?.stages || []
  const lista = (await api(DONO, "GET", `/conversations?quadroId=${ia.id}&limit=200`)).body?.conversations || []
  check("dono (Vendedor: todos) no 'Agente IA': todo card numa coluna do quadro", lista.length > 0 && lista.every((c) => stD.some((s) => s.id === c.kanbanStageId)), lista.map((c) => c.kanbanStageId))
  check("…inclui o card da vendedora", lista.some((c) => c.id === lA.conv.id))

  // Etapa sem quadroId: criar etapa "no quadro padrão" numa conta com quadros liga ao Principal; sem quadros, igual a antes.
  const semQ = await api(DONO, "POST", "/stages", { name: "Sem quadro aud" })
  const stSemQ = await prisma.crmKanbanStage.findUnique({ where: { id: semQ.body?.stage?.id || "x" } })
  check("POST /stages sem quadroId (conta com quadros) → etapa ligada ao Principal", stSemQ?.quadroId === principalD.id, stSemQ?.quadroId)
  const C0 = "u_aud_semquadro"
  await prisma.user.upsert({ where: { id: C0 }, update: {}, create: { id: C0, name: "Sem quadros", email: `${C0}@seed.test`, passwordHash: "x" } })
  await prisma.crmKanbanStage.create({ data: { userId: C0, name: "Novo", sortOrder: 0, isDefault: true } })
  tok[C0] = await tokenFor(C0)
  const semQ0 = await api(C0, "POST", "/stages", { name: "Sem quadro aud" })
  const st0 = await prisma.crmKanbanStage.findUnique({ where: { id: semQ0.body?.stage?.id || "x" } })
  check("conta sem quadros: POST /stages igual a antes (sem quadroId, nenhum quadro criado)", st0 && st0.quadroId === null && (await prisma.crmQuadro.count({ where: { userId: C0 } })) === 0, st0)

  // permissões
  secao("A12", "Permissões: 'Apenas mover e adicionar tags' não cria, renomeia nem exclui etapa")
  const stM = await quadrosLib.listBoardStages(prisma, VA, iaMirror)
  check("criar → 403", (await api(VA, "POST", "/stages", { name: "Hack", quadroId: iaMirror.id })).status === 403)
  check("renomear → 403", (await api(VA, "PATCH", `/stages/${stM[1].id}`, { name: "Hack" })).status === 403)
  check("excluir → 403", (await api(VA, "DELETE", `/stages/${stM[1].id}`)).status === 403)
  check("criar quadro → 403", (await api(VA, "POST", "/quadros", { nome: "Hack" })).status === 403)

  server.close()
  console.log("\n=========== RESUMO ===========")
  let total = 0
  for (const [id, r] of Object.entries(res)) {
    const st = r.falhas.length ? "FALHOU" : "PASSOU"
    if (r.falhas.length) total++
    console.log(`${id} | ${st} | ${r.ok} ok, ${r.falhas.length} falha(s) | ${r.titulo}${r.falhas.length ? ` | falhas: ${r.falhas.join("; ")}` : ""}`)
  }
  await prisma.$disconnect()
  process.exit(total ? 1 : 0)
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect().catch(() => {})
  process.exit(1)
})

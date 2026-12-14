/**
 * Teste de integração dos QUADROS DA EMPRESA (dono cria/gerencia; vendedores recebem espelhos).
 * Postgres LOCAL com o seed (scripts/_quadros-seed-sql.js) migrado. Recusa banco que não seja localhost.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:55432/vesto_q node scripts/_test-quadros-empresa.js
 */
const url = String(process.env.DATABASE_URL || "")
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Recusado: DATABASE_URL precisa ser um Postgres local (este teste grava dados).")
  process.exit(2)
}
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-quadros-local"
const realFetch = global.fetch
global.fetch = async (input, init) => {
  const u = String(input?.url || input)
  if (!/^http:\/\/127\.0\.0\.1:/.test(u)) throw new Error(`fetch externo bloqueado no teste: ${u}`)
  return realFetch(input, init)
}

const DONO = process.env.QE_DONO || "u_seed_05" // OWNER org_b
const VEND = process.env.QE_VEND || "u_seed_06" // SELLER org_b
const OUTRO_DONO = process.env.QE_OUTRO || "u_seed_01" // OWNER org_a (flag desligada)
const OUTRO_VEND = process.env.QE_OUTRO_VEND || "u_seed_02" // SELLER org_a

const express = require("express")
const jwt = require("jsonwebtoken")
const { prisma } = require("../src/lib/prisma")
const { createCrmRouter } = require("../src/routes/crm")
const quadrosLib = require("../src/lib/crmQuadros")
const { ensureContactAndConversation } = require("../src/lib/crmCore")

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

async function tokenFor(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId } })
  const m = await prisma.organizationMember.findFirst({ where: { userId } })
  return jwt.sign(
    { sub: u.id, email: u.email, name: u.name, role: u.role, orgId: m?.organizationId || null, orgRole: m?.role || null },
    process.env.JWT_SECRET,
    { expiresIn: "1h" },
  )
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
  for (const u of [DONO, VEND, OUTRO_DONO, OUTRO_VEND]) tok[u] = await tokenFor(u)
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
  const names = (arr) => (arr || []).map((s) => s.name)

  // Só o DONO tem a flag; vendedor herda.
  await prisma.user.updateMany({ where: { id: { in: [DONO, VEND, OUTRO_DONO, OUTRO_VEND] } }, data: { quadrosHabilitado: false } })
  await prisma.user.update({ where: { id: DONO }, data: { quadrosHabilitado: true } })
  const outroStagesAntes = (await api(OUTRO_DONO, "GET", "/stages")).body
  const outroConvsAntes = (await api(OUTRO_DONO, "GET", "/conversations?limit=200&includeTotal=0")).body

  console.log("\n[flag por empresa]")
  const gv = await api(VEND, "GET", "/quadros")
  check("vendedor herda a flag do dono (habilitado:true)", gv.body?.habilitado === true, gv.body)
  check("vendedor não gerencia (podeGerenciar:false)", gv.body?.podeGerenciar === false)
  const gd = await api(DONO, "GET", "/quadros")
  check("dono gerencia (podeGerenciar:true)", gd.body?.podeGerenciar === true, gd.body)
  const go = await api(OUTRO_VEND, "GET", "/quadros")
  check("vendedor de outra empresa continua sem quadros", go.body?.habilitado === false, go.body)

  console.log("\n[só o dono gerencia]")
  const pv = await api(VEND, "POST", "/quadros", { nome: "Do vendedor" })
  check("vendedor não cria quadro (403 SO_DONO)", pv.status === 403 && pv.body?.error === "SO_DONO", pv.body)

  console.log("\n[dono cria quadro da empresa]")
  const etapasIA = ["Novo", "Qualificação", "Negociação", "Orçamento", "Venda realizada", "Descarte", "Não agora", "Personalizado"]
  const cq = await api(DONO, "POST", "/quadros", { nome: "Agente IA", etapas: etapasIA })
  check("dono cria 'Agente IA' (201)", cq.status === 201, cq.body)
  const ia = cq.body?.quadro
  const qv = (await api(VEND, "GET", "/quadros")).body
  const iaV = (qv?.quadros || []).find((q) => q.nome === "Agente IA")
  check("vendedor recebe o quadro 'Agente IA' (espelho)", Boolean(iaV) && iaV.id !== ia.id, qv)
  const stV = (await api(VEND, "GET", `/stages?quadroId=${iaV?.id}`)).body?.stages
  check("espelho tem as mesmas 8 etapas na mesma ordem", JSON.stringify(names(stV)) === JSON.stringify(etapasIA), names(stV))
  const stD = (await api(DONO, "GET", `/stages?quadroId=${ia.id}`)).body?.stages
  check("GET /stages sem quadro do vendedor continua só o Principal dele", !(await api(VEND, "GET", "/stages")).body.stages.some((s) => stV.some((x) => x.id === s.id)))

  console.log("\n[Kanban do dono soma a equipe]")
  const principalV = await quadrosLib.getDefaultBoard(prisma, VEND)
  const convV = await prisma.crmConversation.findFirst({ where: { userId: VEND, kanbanStage: { quadroId: principalV.id } } })
  const convD = await prisma.crmConversation.findFirst({ where: { userId: DONO, kanbanStageId: { not: null } } })
  const qualV = stV.find((s) => s.name === "Qualificação")
  const qualD = stD.find((s) => s.name === "Qualificação")
  const m1 = await api(VEND, "PATCH", `/conversations/${convV.id}`, { kanbanStageId: qualV.id })
  check("vendedor move o próprio contato para 'Agente IA › Qualificação'", m1.status === 200 && m1.body?.conversation?.kanbanStageId === qualV.id, m1.body)
  await api(DONO, "PATCH", `/conversations/${convD.id}`, { kanbanStageId: qualD.id })
  const lIa = (await api(DONO, "GET", `/conversations?quadroId=${ia.id}&limit=200`)).body?.conversations || []
  const rowV = lIa.find((c) => c.id === convV.id)
  check("Kanban do dono no 'Agente IA' mostra o contato do vendedor", Boolean(rowV), lIa.length)
  check("…na coluna do dono (etapa remapeada por nome dentro do quadro)", rowV?.kanbanStageId === qualD.id, rowV?.kanbanStageId)
  check("…e também o contato do próprio dono", lIa.some((c) => c.id === convD.id))
  const principalD = await quadrosLib.getDefaultBoard(prisma, DONO)
  const lPr = (await api(DONO, "GET", `/conversations?quadroId=${principalD.id}&limit=200`)).body?.conversations || []
  check("esses contatos saem do Kanban 'Principal' do dono", !lPr.some((c) => c.id === convV.id || c.id === convD.id))
  const qd = (await api(DONO, "GET", "/quadros")).body?.quadros.find((q) => q.id === ia.id)
  check("contagem do quadro no dono soma a empresa (2)", qd?.contatos === 2, qd)

  console.log("\n[dono move card do vendedor]")
  const negD = stD.find((s) => s.name === "Negociação")
  const negV = stV.find((s) => s.name === "Negociação")
  const m2 = await api(DONO, "PATCH", `/conversations/${convV.id}`, { kanbanStageId: negD.id })
  const cv = await prisma.crmConversation.findUnique({ where: { id: convV.id } })
  check("card do vendedor vai para a 'Negociação' do espelho dele", m2.status === 200 && cv.kanbanStageId === negV.id, { s: m2.status, got: cv.kanbanStageId })
  const novoPrD = await prisma.crmKanbanStage.findFirst({ where: { userId: DONO, quadroId: principalD.id, name: "Novo" } })
  if (novoPrD) {
    await api(DONO, "PATCH", `/conversations/${convV.id}`, { kanbanStageId: novoPrD.id })
    const cv2 = await prisma.crmConversation.findUnique({ where: { id: convV.id }, include: { kanbanStage: true } })
    check("'Novo' do Principal do dono → 'Novo' do Principal do vendedor (não o homônimo do IA)", cv2.kanbanStage?.quadroId === principalV.id && cv2.kanbanStage?.name === "Novo", cv2.kanbanStage)
    await api(DONO, "PATCH", `/conversations/${convV.id}`, { kanbanStageId: qualD.id })
  }

  console.log("\n[etapas: dono edita, espelho acompanha; vendedor não edita]")
  const pers = stD.find((s) => s.name === "Personalizado")
  await api(DONO, "PATCH", `/stages/${pers.id}`, { name: "Outros", color: "#123456" })
  await api(DONO, "POST", "/stages", { name: "Extra", quadroId: ia.id })
  let sv = (await api(VEND, "GET", `/stages?quadroId=${iaV.id}`)).body.stages
  check("renomear no dono renomeia no espelho", names(sv).includes("Outros") && !names(sv).includes("Personalizado") && sv.find((s) => s.name === "Outros")?.color === "#123456", names(sv))
  check("etapa nova do dono aparece no espelho", names(sv).includes("Extra"), names(sv))
  const sd = (await api(DONO, "GET", `/stages?quadroId=${ia.id}`)).body.stages
  const novaOrdem = [...sd].reverse().map((s) => s.id)
  const todasD = (await api(DONO, "GET", "/stages?quadroId=all")).body.stages.filter((s) => s.quadroId !== ia.id).map((s) => s.id)
  await api(DONO, "POST", "/stages/reorder", { order: [...todasD, ...novaOrdem] })
  const sdR = (await api(DONO, "GET", `/stages?quadroId=${ia.id}`)).body.stages
  sv = (await api(VEND, "GET", `/stages?quadroId=${iaV.id}`)).body.stages
  check("reordenar no dono reordena o espelho", JSON.stringify(names(sv)) === JSON.stringify(names(sdR)), { d: names(sdR), v: names(sv) })
  const extraD = sdR.find((s) => s.name === "Extra")
  await api(DONO, "DELETE", `/stages/${extraD.id}`)
  sv = (await api(VEND, "GET", `/stages?quadroId=${iaV.id}`)).body.stages
  check("excluir no dono exclui no espelho", !names(sv).includes("Extra"), names(sv))
  const pvE = await api(VEND, "PATCH", `/stages/${sv[0].id}`, { name: "Hack" })
  check("vendedor não edita etapa do espelho (403)", pvE.status === 403, pvE.body)
  const pvC = await api(VEND, "POST", "/stages", { name: "Hack", quadroId: iaV.id })
  check("vendedor não cria etapa no espelho (403)", pvC.status === 403, pvC.body)
  const pvD = await api(VEND, "DELETE", `/stages/${sv[0].id}`)
  check("vendedor não exclui etapa do espelho (403)", pvD.status === 403, pvD.body)
  const pvQ = await api(VEND, "PATCH", `/quadros/${iaV.id}`, { nome: "Hack" })
  check("vendedor não renomeia quadro (403)", pvQ.status === 403, pvQ.body)

  console.log("\n[entrada de leads da empresa]")
  const pe = await api(DONO, "PATCH", `/quadros/${ia.id}`, { entradaDeLeads: true })
  check("dono marca 'Agente IA' como entrada", pe.status === 200, pe.body)
  const mbV = await prisma.crmQuadro.findUnique({ where: { id: iaV.id } })
  check("espelho do vendedor vira o quadro de entrada dele", mbV.entradaDeLeads === true)
  const lead = await ensureContactAndConversation(prisma, VEND, `55117${String(Date.now()).slice(-8)}@s.whatsapp.net`, { pushName: "Lead Empresa" })
  const leadSt = lead.conversation?.kanbanStageId ? await prisma.crmKanbanStage.findUnique({ where: { id: lead.conversation.kanbanStageId } }) : null
  check("lead novo do vendedor cai em 'Agente IA › Novo' (espelho)", leadSt?.quadroId === iaV.id && leadSt?.name === "Novo", leadSt)
  await api(DONO, "PATCH", `/quadros/${principalD.id}`, { entradaDeLeads: true })
  const prV = await prisma.crmQuadro.findUnique({ where: { id: principalV.id } })
  check("entrada de volta no Principal vale para o vendedor também", prV.entradaDeLeads === true && (await prisma.crmQuadro.findUnique({ where: { id: iaV.id } })).entradaDeLeads === false)

  console.log("\n[agente v2 ligado ao quadro da empresa]")
  const cfg = { escopo: { contas: [DONO, VEND] }, funil: { quadroId: ia.id } }
  const convVfull = await prisma.crmConversation.findUnique({ where: { id: convV.id } })
  const convPrV = await prisma.crmConversation.findFirst({ where: { userId: VEND, kanbanStage: { quadroId: principalV.id } } })
  check("agente do 'Agente IA' atua no contato do vendedor no espelho", await quadrosLib.agentBoardAllows(prisma, cfg, convVfull))
  check("agente do 'Agente IA' ignora contato do vendedor no Principal", !(await quadrosLib.agentBoardAllows(prisma, cfg, convPrV)))

  console.log("\n[arquivar quadro da empresa]")
  const a1 = await api(DONO, "POST", `/quadros/${ia.id}/arquivar`, {})
  check("arquivar com contatos (dono+vendedor) é bloqueado (409)", a1.status === 409 && a1.body?.error === "QUADRO_COM_CONTATOS" && a1.body?.contatos >= 3, a1.body)
  const av = await api(VEND, "POST", `/quadros/${iaV.id}/arquivar`, {})
  check("vendedor não arquiva (403)", av.status === 403, av.body)
  const destino = novoPrD || (await prisma.crmKanbanStage.findFirst({ where: { userId: DONO, quadroId: principalD.id } }))
  const a2 = await api(DONO, "POST", `/quadros/${ia.id}/arquivar`, { moverParaEtapaId: destino.id })
  check("arquivar movendo os contatos funciona", a2.status === 200 && a2.body?.movidos >= 3, a2.body)
  const cvA = await prisma.crmConversation.findUnique({ where: { id: convV.id }, include: { kanbanStage: true } })
  check("contato do vendedor foi para a etapa de mesmo nome no Principal dele", cvA.kanbanStage?.quadroId === principalV.id && cvA.kanbanStage?.name === destino.name, cvA.kanbanStage)
  check("espelho também arquivado e etapas preservadas", (await prisma.crmQuadro.findUnique({ where: { id: iaV.id } })).arquivado && (await prisma.crmKanbanStage.count({ where: { quadroId: iaV.id } })) === 8)
  const da = await api(DONO, "POST", `/quadros/${ia.id}/desarquivar`, {})
  check("desarquivar volta para a empresa", da.status === 200 && (await prisma.crmQuadro.findUnique({ where: { id: iaV.id } })).arquivado === false)

  console.log("\n[isolamento entre empresas]")
  const xo = await api(OUTRO_DONO, "GET", `/stages?quadroId=${ia.id}`)
  check("dono de outra empresa não lê o quadro (404)", xo.status === 404, xo.status)
  const xp = await api(OUTRO_DONO, "PATCH", `/quadros/${ia.id}`, { nome: "x" })
  check("dono de outra empresa não altera (403 flag off / 404)", xp.status === 403 || xp.status === 404, xp.status)
  check("nenhum espelho criado em outra empresa", (await prisma.crmQuadro.count({ where: { chave: ia.id, userId: { in: [OUTRO_DONO, OUTRO_VEND] } } })) === 0)
  const outroStagesDepois = (await api(OUTRO_DONO, "GET", "/stages")).body
  const outroConvsDepois = (await api(OUTRO_DONO, "GET", "/conversations?limit=200&includeTotal=0")).body
  check("outra empresa: GET /stages idêntico", JSON.stringify(outroStagesAntes) === JSON.stringify(outroStagesDepois))
  check(
    "outra empresa: Kanban (ids e etapas) idêntico",
    JSON.stringify(outroConvsAntes.conversations.map((c) => c.id + c.kanbanStageId)) === JSON.stringify(outroConvsDepois.conversations.map((c) => c.id + c.kanbanStageId)),
  )

  console.log("\n[equipe e permissões por quadro]")
  const pay0 = (await api(DONO, "GET", "/quadros")).body
  check("payload do dono lista os vendedores", (pay0?.vendedores || []).some((v) => v.userId === VEND), pay0?.vendedores)
  const cE = await api(DONO, "POST", "/quadros", { nome: "Só equipe", etapas: ["Fila", "Em contato", "Ganho"], equipe: [] })
  check("dono cria quadro sem vendedores na equipe (201)", cE.status === 201, cE.body)
  const qE = cE.body?.quadro
  const eqDono = (cE.body?.quadros || []).find((q) => q.id === qE.id)?.equipe || []
  check("equipe do quadro mostra o vendedor fora", eqDono.some((e) => e.userId === VEND && e.naEquipe === false), eqDono)
  let qvE = (await api(VEND, "GET", "/quadros")).body?.quadros || []
  check("vendedor fora da equipe não vê o quadro", !qvE.some((q) => q.nome === "Só equipe"), qvE.map((q) => q.nome))
  const ePv = await api(VEND, "PUT", `/quadros/${qE.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: true }] })
  check("vendedor não mexe na equipe (403)", ePv.status === 403, ePv.body)
  const eIn = await api(DONO, "PUT", `/quadros/${qE.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: true, permissao: "editar_etapas" }] })
  check("dono coloca o vendedor com 'Usa e edita etapas'", eIn.status === 200, eIn.body)
  qvE = (await api(VEND, "GET", "/quadros")).body?.quadros || []
  const mE = qvE.find((q) => q.nome === "Só equipe")
  check("vendedor passa a ver o quadro com a permissão", mE && mE.permissao === "editar_etapas" && !mE.arquivado, mE)

  const nsV = await api(VEND, "POST", "/stages", { name: "Follow-up", quadroId: mE.id })
  const stOwnerE = () => api(DONO, "GET", `/stages?quadroId=${qE.id}`).then((r) => r.body.stages)
  check("vendedor com permissão cria etapa (vai para o quadro do dono)", nsV.status === 201 && names(await stOwnerE()).includes("Follow-up"), nsV.body)
  let svE = (await api(VEND, "GET", `/stages?quadroId=${mE.id}`)).body.stages
  const fuV = svE.find((x) => x.name === "Follow-up")
  const rnV = await api(VEND, "PATCH", `/stages/${fuV.id}`, { name: "Retorno" })
  check("vendedor com permissão renomeia (dono acompanha)", rnV.status === 200 && names(await stOwnerE()).includes("Retorno"), rnV.body)
  svE = (await api(VEND, "GET", `/stages?quadroId=${mE.id}`)).body.stages
  const todasV = (await api(VEND, "GET", "/stages?quadroId=all")).body.stages
  const outrasV = todasV.filter((x) => x.quadroId !== mE.id).map((x) => x.id)
  const rv = await api(VEND, "POST", "/stages/reorder", { order: [...outrasV, ...[...svE].reverse().map((x) => x.id)] })
  check("vendedor com permissão reordena (ordem vale no dono)", rv.status === 200 && JSON.stringify(names(await stOwnerE())) === JSON.stringify([...svE].reverse().map((x) => x.name)), names(await stOwnerE()))
  svE = (await api(VEND, "GET", `/stages?quadroId=${mE.id}`)).body.stages
  const delV = await api(VEND, "DELETE", `/stages/${svE.find((x) => x.name === "Retorno").id}`)
  check("vendedor com permissão exclui (some no dono)", delV.status === 200 && !names(await stOwnerE()).includes("Retorno"), delV.body)

  await api(DONO, "PUT", `/quadros/${qE.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: true, permissao: "usar" }] })
  svE = (await api(VEND, "GET", `/stages?quadroId=${mE.id}`)).body.stages
  const rn2 = await api(VEND, "PATCH", `/stages/${svE[0].id}`, { name: "Hack" })
  check("com 'Usa o quadro' o vendedor volta a não editar (403)", rn2.status === 403, rn2.body)

  const convV2 = await prisma.crmConversation.findFirst({ where: { userId: VEND, kanbanStage: { quadroId: principalV.id } } })
  const filaV = svE.find((x) => x.name === "Fila")
  await api(VEND, "PATCH", `/conversations/${convV2.id}`, { kanbanStageId: filaV.id })
  const out1 = await api(DONO, "PUT", `/quadros/${qE.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: false }] })
  check("tirar vendedor com contatos no quadro é bloqueado (409)", out1.status === 409 && out1.body?.error === "QUADRO_COM_CONTATOS", out1.body)
  check("…nada mudou (vendedor ainda vê o quadro)", ((await api(VEND, "GET", "/quadros")).body?.quadros || []).some((q) => q.nome === "Só equipe"))
  const destE = await prisma.crmKanbanStage.findFirst({ where: { userId: DONO, quadroId: principalD.id }, orderBy: { sortOrder: "asc" } })
  const out2 = await api(DONO, "PUT", `/quadros/${qE.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: false }], moverParaEtapaId: destE.id })
  check("tirar movendo os contatos funciona", out2.status === 200 && out2.body?.movidos >= 1, out2.body)
  const cv3 = await prisma.crmConversation.findUnique({ where: { id: convV2.id }, include: { kanbanStage: true } })
  check("contato do vendedor foi para a etapa de mesmo nome no Principal dele", cv3.kanbanStage?.quadroId === principalV.id && cv3.kanbanStage?.name === destE.name, cv3.kanbanStage)
  check("vendedor fora deixa de ver o quadro", !((await api(VEND, "GET", "/quadros")).body?.quadros || []).some((q) => q.nome === "Só equipe"))
  check("espelho e etapas preservados (nada apagado)", (await prisma.crmKanbanStage.count({ where: { quadroId: mE.id } })) === 3)
  const stE = await stOwnerE()
  const mvFora = await api(DONO, "PATCH", `/conversations/${convV2.id}`, { kanbanStageId: stE[0].id })
  check("dono não põe card de vendedor fora da equipe no quadro (400)", mvFora.status === 400 && mvFora.body?.error === "FORA_DA_EQUIPE", mvFora.body)

  await api(DONO, "PATCH", `/quadros/${qE.id}`, { entradaDeLeads: true })
  const entV = await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } })
  check("quadro de entrada sem o vendedor: leads dele seguem no Principal", entV?.id === principalV.id, entV)
  const lead2 = await ensureContactAndConversation(prisma, VEND, `55118${String(Date.now()).slice(-8)}@s.whatsapp.net`, { pushName: "Lead Fora" })
  const lst = lead2.conversation?.kanbanStageId ? await prisma.crmKanbanStage.findUnique({ where: { id: lead2.conversation.kanbanStageId } }) : null
  check("lead novo do vendedor fora cai no Principal dele", !lst || lst.quadroId === principalV.id, lst)
  const back = await api(DONO, "PUT", `/quadros/${qE.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: true, recebeLeads: true }] })
  const entV2 = await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } })
  check("vendedor volta para a equipe: recebe o espelho de volta e a entrada", back.status === 200 && entV2?.id === mE.id, entV2)
  await api(DONO, "PATCH", `/quadros/${principalD.id}`, { entradaDeLeads: true })

  console.log("\n[entrada de leads por pessoa]")
  const cP = await api(DONO, "POST", "/quadros", {
    nome: "Só da vendedora",
    etapas: ["Entrada", "Atendendo"],
    entradaDeLeads: false,
    equipe: [{ userId: VEND, permissao: "usar", recebeLeads: true }],
  })
  check("cria quadro com só o vendedor recebendo leads (201)", cP.status === 201, cP.body)
  const qP = cP.body?.quadro
  const mP = await prisma.crmQuadro.findFirst({ where: { userId: VEND, chave: qP.id } })
  const entVend = await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } })
  const entDono = await prisma.crmQuadro.findFirst({ where: { userId: DONO, entradaDeLeads: true } })
  check("entrada do vendedor = o quadro novo", entVend?.id === mP?.id, entVend)
  check("entrada do dono continua no Principal", entDono?.id === principalD.id, entDono)
  const lv = await ensureContactAndConversation(prisma, VEND, `55119${String(Date.now()).slice(-8)}@s.whatsapp.net`, { pushName: "Lead Vend" })
  const lvSt = lv.conversation?.kanbanStageId ? await prisma.crmKanbanStage.findUnique({ where: { id: lv.conversation.kanbanStageId } }) : null
  check("lead novo do vendedor cai em 'Só da vendedora › Entrada'", lvSt?.quadroId === mP.id && lvSt?.name === "Entrada", lvSt)
  const ld = await ensureContactAndConversation(prisma, DONO, `55120${String(Date.now()).slice(-8)}@s.whatsapp.net`, { pushName: "Lead Dono" })
  const ldSt = ld.conversation?.kanbanStageId ? await prisma.crmKanbanStage.findUnique({ where: { id: ld.conversation.kanbanStageId } }) : null
  check("lead novo do dono NÃO vai para o quadro novo", !ldSt || ldSt.quadroId !== qP.id, ldSt)
  await api(DONO, "GET", "/quadros")
  check("sync não sobrescreve a escolha por pessoa", (await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } }))?.id === mP.id)
  const eqP = ((await api(DONO, "GET", "/quadros")).body?.quadros || []).find((q) => q.id === qP.id)?.equipe || []
  check("payload da equipe mostra quem recebe leads", eqP.some((e) => e.userId === VEND && e.recebeLeads === true), eqP)
  const pDono = await api(DONO, "PUT", `/quadros/${qP.id}/equipe`, { equipe: [{ userId: VEND, naEquipe: true, recebeLeads: false }], donoRecebeLeads: true })
  check("troca: dono passa a receber, vendedor deixa", pDono.status === 200, pDono.body)
  check("…vendedor volta para o Principal", (await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } }))?.id === principalV.id)
  check("…dono recebe no quadro", (await prisma.crmQuadro.findFirst({ where: { userId: DONO, entradaDeLeads: true } }))?.id === qP.id)
  await api(DONO, "PUT", `/quadros/${qP.id}/equipe`, { equipe: [], donoRecebeLeads: false })
  check("dono desmarca: volta para o Principal", (await prisma.crmQuadro.findFirst({ where: { userId: DONO, entradaDeLeads: true } }))?.id === principalD.id)
  const oldApi = await api(DONO, "POST", "/quadros", { nome: "Chamada antiga", etapas: ["A"], entradaDeLeads: true })
  const mOld = await prisma.crmQuadro.findFirst({ where: { userId: VEND, chave: oldApi.body?.quadro?.id } })
  check("chamada antiga (sem equipe) com entrada: vale para a empresa toda como antes", (await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } }))?.id === mOld?.id)
  await api(DONO, "PATCH", `/quadros/${principalD.id}`, { entradaDeLeads: true })
  check("'Receber leads' no Principal volta todo mundo", (await prisma.crmQuadro.findFirst({ where: { userId: VEND, entradaDeLeads: true } }))?.id === principalV.id)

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

/**
 * "Duplicar para outro número" e interruptor de ligar/desligar (caso Baseset: Alessandra → Luis).
 * Passa pelas rotas reais, com banco EM MEMÓRIA. Nada é enviado.
 *
 * Uso: node scripts/test-agents-duplicar.js
 */
const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const { check, done } = makeChecker("Duplicar para outro número")
const usar = (m, exports) => (require.cache[require.resolve(m)] = { id: m, filename: m, loaded: true, exports })
const db = createDb()
const prisma = db.prisma
const t = db.t
usar("../src/lib/prisma", { prisma })
let quem = null
usar("../src/lib/auth", { authMiddleware: (req, _res, next) => (Object.assign(req, quem), next()) })
const cfgLib = require("../src/lib/agents/config")
const store = require("../src/lib/agents/store")
const creds = require("../src/lib/agents/credentials")
creds.resolveOrgKeys = async () => ({ anthropic: "x", openai: "x" })
creds.missingKeyReasons = () => []
const { agentBoardAllows } = require("../src/lib/crmQuadros")

const [LUIS, ALE, GEO, FORA] = ["luis", "ale", "geo", "fora"]
const ORG = "org"
const dono = { user: { sub: LUIS }, dataScope: { orgId: ORG, isOwner: true, userIds: [LUIS, ALE, GEO] } }
const vendedora = { user: { sub: ALE }, dataScope: { orgId: ORG, isOwner: false, userIds: [ALE] } }
const NOMES = ["Lead novo", "Negociação", "Descarte"]

function seed() {
  for (const [id, name, org, role] of [[LUIS, "Luis", ORG, "OWNER"], [ALE, "Alessandra", ORG, "SELLER"], [GEO, "George", ORG, "SELLER"], [FORA, "Fora", "org2", "OWNER"]]) {
    t("user").push({ id, name, email: `${id}@x` })
    t("organizationMember").push({ id: `m_${id}`, userId: id, organizationId: org, role })
    t("whatsAppConnection").push({ id: `w_${id}`, userId: id, connected: id !== GEO, phoneDigits: `55479900000${id.length}${id.charCodeAt(0)}` })
  }
  // Como na Baseset: quadro "Agente IA" do dono, espelho na Alessandra, "Principal" é a entrada do Luis. George sem quadros.
  t("crmQuadro").push(
    { id: "pL", userId: LUIS, nome: "Principal", padrao: true, entradaDeLeads: true, chave: null, arquivado: false },
    { id: "qL", userId: LUIS, nome: "Agente IA", padrao: false, entradaDeLeads: false, chave: "qL", arquivado: false },
    { id: "pA", userId: ALE, nome: "Principal", padrao: true, entradaDeLeads: false, chave: null, arquivado: false },
    { id: "qA", userId: ALE, nome: "Agente IA", padrao: false, entradaDeLeads: true, chave: "qL", arquivado: false },
  )
  NOMES.forEach((name, i) => {
    t("crmKanbanStage").push({ id: `L${i}`, userId: LUIS, name, sortOrder: i, quadroId: "qL" }, { id: `A${i}`, userId: ALE, name, sortOrder: i, quadroId: "qA" })
  })
  t("crmKanbanStage").push({ id: "Lp", userId: LUIS, name: "Lead novo", sortOrder: 0, quadroId: "pL" }, { id: "G0", userId: GEO, name: "lead novo ", sortOrder: 0, quadroId: null })
  t("crmQuickReply").push({ id: "qr", userId: ALE, shortcut: "foto" })
  t("crmFlow").push({ id: "fA", userId: ALE, name: "Boas-vindas" }, { id: "fL", userId: LUIS, name: "boas-vindas" }, { id: "fA2", userId: ALE, name: "Só dela" })
  t("crmCustomFieldDef").push({ id: "cd", userId: ALE, name: "CEP", key: "cep_ale" })
}

function configOrigem() {
  const c = cfgLib.normalizeConfig(cfgLib.BUILTIN_TEMPLATES.atacado_moda.config())
  const modelo = c.funil.estagios[0]
  c.funil.estagios = NOMES.map((nome, i) => ({ ...JSON.parse(JSON.stringify(modelo)), key: `e${i}`, nome, etapaNome: nome, etapaId: `A${i}`, proximo: null }))
  for (const s of c.funil.estagios) s.followUp.ultimo = { estagio: "e2", addTags: [], etapaId: "A2" }
  c.funil.estagioInicial = "e0"
  for (const g of c.humano.gatilhos) g.acao.estagio = null
  c.humano.gatilhos[0].acao.etapaId = "A1"
  c.escopo = { contas: [ALE], piloto: { ativo: false, telefones: ["5545999990000"] }, cutoverAfter: "2026-12-14T00:00:00.000Z", telefonesBloqueados: ["5511911112222"] }
  c.identidade.instrucoes = "Venda as lisas."
  c.alertas.destinatarios = [{ nome: "Luis", telefone: "5547988887777", tipos: ["*"] }]
  c.ferramentas.enviar_atalho = { ativo: true, permitidas: ["polovideo", "qr"] }
  c.ferramentas.move_stage.permitidas = ["A1", "A2"]
  c.convivencia.fluxosSuprimidos = ["fA", "fA2"]
  c.conhecimento.documentos = [{ nome: "Tabela", texto: "Peruana R$ 30" }]
  if (c.ficha.campos[0]) c.ficha.campos[0].campoKey = "cep_ale"
  return c
}

async function main() {
  seed()
  const express = require("express")
  const app = express().use(express.json()).use("/a", require("../src/routes/crmAgentsV2").createAgentsV2Router({ io: null }))
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)) })
  const post = async (rota, body, eu = dono) => {
    quem = eu
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/a/${rota}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    return { http: r.status, ...(await r.json()) }
  }
  const criado = await store.createAgent(prisma, { organizationId: ORG, ownerUserId: LUIS, name: "Robô", config: configOrigem(), manterVinculos: true, actor: "x" })
  await store.publish(prisma, { agentId: criado.id, organizationId: ORG, actor: "x" })
  await store.setStatus(prisma, { agentId: criado.id, organizationId: ORG, status: "auto", actor: "x" })
  const linha = (id) => t("crmAiAgent").find((a) => a.id === id)
  // Rascunho em aberto na origem não pode ir para a cópia.
  linha(criado.id).draftConfig = { ...linha(criado.id).draftConfig, identidade: { ...linha(criado.id).draftConfig.identidade, instrucoes: "RASCUNHO" } }
  const antes = JSON.stringify([linha(criado.id), t("crmAiAgentConfigVersion").filter((v) => v.agentId === criado.id)])

  // ── duplicar ──
  const r = await post(`${criado.id}/duplicate-to`, { userId: LUIS, name: "Robô (Luis)" })
  const c = r.agent?.published
  check("cria a cópia já publicada e desligada", r.http === 201 && r.publicada && r.agent.status === "desligado" && r.agent.publishedVersion === 1 && r.agent.name === "Robô (Luis)", r)
  check("atende só o Luis, e só conversas novas", c.escopo.contas.join() === LUIS && linha(r.agent.id).scopeUserIds.join() === LUIS && Date.now() - new Date(c.escopo.cutoverAfter) < 60000, c.escopo)
  check("etapas trocadas pelas do quadro certo do Luis", c.funil.estagios.map((s) => s.etapaId).join() === "L0,L1,L2" && c.funil.quadroId === "qL", c.funil)
  check("etapas também no follow-up, nas regras e nas ferramentas", c.funil.estagios[0].followUp.ultimo.etapaId === "L2" && c.humano.gatilhos[0].acao.etapaId === "L1" && c.ferramentas.move_stage.permitidas.join() === "L1,L2")
  check("nenhum id da conta de origem sobra", !/"(A\d|qA|qr|fA2?|ale|cep_ale)"/.test(JSON.stringify(c)), JSON.stringify(c).match(/"(A\d|qA|qr|fA2?|ale|cep_ale)"/))
  check("textos, avisos, atalhos, documentos e bloqueios mantidos", c.identidade.instrucoes === "Venda as lisas." && c.alertas.destinatarios[0].telefone === "5547988887777" && c.ferramentas.enviar_atalho.permitidas.join() === "polovideo,foto" && c.conhecimento.documentos.length === 1 && c.escopo.telefonesBloqueados.length === 1)
  check("fluxo com o mesmo nome é trocado; sem par, sai", c.convivencia.fluxosSuprimidos.join() === "fL")
  check("avisa que o quadro do agente não é a entrada de leads", r.avisos.length === 1 && /não entram no quadro "Agente IA"/.test(r.avisos[0]), r.avisos)
  check("agente de origem intocado e ainda ligado", JSON.stringify([linha(criado.id), t("crmAiAgentConfigVersion").filter((v) => v.agentId === criado.id)]) === antes && linha(criado.id).status === "auto")

  // ── interruptor ──
  check("desligada: ninguém atende o Luis; Alessandra segue com o original", (await store.findActiveAgentForUser(prisma, LUIS)) === null && (await store.findActiveAgentForUser(prisma, ALE)).agent.id === criado.id)
  const on = await post(`${r.agent.id}/status`, { status: "auto" })
  check("ligar: a cópia atende o Luis e só ele", on.http === 200 && (await store.findActiveAgentForUser(prisma, LUIS)).agent.id === r.agent.id && (await store.findActiveAgentForUser(prisma, ALE)).agent.id === criado.id && (await store.findActiveAgentForUser(prisma, GEO)) === null, on)
  const conv = (kanbanStageId) => ({ userId: LUIS, kanbanStageId })
  check("isolamento por quadro: atende o Agente IA, não o Principal nem sem etapa", (await agentBoardAllows(prisma, c, conv("L0"))) && !(await agentBoardAllows(prisma, c, conv("Lp"))) && !(await agentBoardAllows(prisma, c, conv(null))))
  await post(`${r.agent.id}/status`, { status: "desligado" })
  check("desligar: para na hora, sem mexer no original", (await store.findActiveAgentForUser(prisma, LUIS)) === null && linha(criado.id).status === "auto")
  const outra = await post(`${criado.id}/duplicate-to`, { userId: LUIS })
  await post(`${r.agent.id}/status`, { status: "auto" })
  const dois = await post(`${outra.agent.id}/status`, { status: "auto" })
  check("dois agentes ligados no mesmo número: recusa", dois.http === 400 && /já está ligado/.test(dois.message), dois)

  // ── faltando etapas / recusas ──
  const g = await post(`${criado.id}/duplicate-to`, { userId: GEO })
  check("conta sem as etapas: fica em rascunho e diz o que falta", g.http === 201 && !g.publicada && g.agent.publishedVersion == null && /Negociação, Descarte/.test(g.avisos[0]) && g.avisos.some((a) => /não está conectado/.test(a)) && g.agent.draft.funil.estagios[0].etapaId === "G0", g.avisos)
  check("rascunho não liga", (await post(`${g.agent.id}/status`, { status: "auto" })).http === 400)
  const n = t("crmAiAgent").length
  check("conta de outra empresa, conta já atendida e vendedor: recusa", (await post(`${criado.id}/duplicate-to`, { userId: FORA })).http === 400 && (await post(`${criado.id}/duplicate-to`, { userId: ALE })).http === 400 && (await post(`${criado.id}/duplicate-to`, { userId: LUIS }, vendedora)).http === 403 && (await post(`${criado.id}/status`, { status: "desligado" }, vendedora)).http === 403 && t("crmAiAgent").length === n)
  const base = await post(`${criado.id}/duplicate`, {})
  check("duplicar só a base continua como era", base.http === 201 && base.agent === undefined && base.draft.escopo.contas.length === 0 && base.draft.funil.estagios.every((s) => !s.etapaId) && base.draft.alertas.destinatarios.length === 0)
  srv.close()
  done()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

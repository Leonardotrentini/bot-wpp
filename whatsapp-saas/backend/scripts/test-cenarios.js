/**
 * Fase 6 — cenários salvos e métricas por versão (SDR e construtor).
 * Banco EM MEMÓRIA e modelo falso: nada é gravado nem enviado de verdade.
 *
 * Uso: node scripts/test-cenarios.js
 */
const W = require("./test-regras-passagem")
const fake = require("./lib/fakePrismaAgents")
const { check, done } = fake.makeChecker("Cenários e métricas por versão")
const S = require("../src/lib/agentScenarios")
const settings = require("../src/lib/crmAiSdrSettings")
const store = require("../src/lib/agents/store")
const { VESTO_USER_ID: VESTO, VESTO_ORG_ID } = require("../src/lib/crmAiSdrConfig")

const erro = (p) => p.then(() => null, (e) => e)
const ctxSdr = { organizationId: VESTO_ORG_ID, agentRef: "sdr", actor: "a", userIds: [VESTO] }
const CONVERSA = [
  { from: "lead", text: "oi" },
  { from: "agente", text: "Fica R$ 497" },
  { from: "lead", text: "pode mandar o link" },
]

async function testSdr() {
  const { prisma, t } = fake.createDb()
  await settings.saveVersion(prisma, { overrides: { "regras.passagem": [W.ACEITOU] }, note: "t", actorId: "a", actorName: "a" })
  const c = await S.salvar(prisma, ctxSdr, { name: "Pediu o link", messages: CONVERSA, expected: { avisou: true, tag: "consultoria", etapa: W.ACEITOU.acao.etapaNome, proibidos: ["garantido"] } })
  check("cenário novo: não rodado", (await S.listar(prisma, ctxSdr)).itens[0].resultado === "nao_rodado")
  W.filaSdr([W.aciona(), W.aciona(), W.aciona()])
  let r = await S.rodar(prisma, ctxSdr, c.id)
  check("SDR: aviso, tag, etapa e proibidos conferidos", r.resultado === "passou" && r.lastRun.avisou, r)
  check("resultado fica salvo", (await S.listar(prisma, ctxSdr)).itens[0].resultado === "passou")
  check("rodar não envia nem cria acionamento", !W.sentSdr.length && !W.leo.length && !t("crmHandoffRun").length && !t("crmHumanPending").length)
  W.filaSdr([{ text: "Resultado GARANTIDO pra você" }, { text: "Resultado GARANTIDO pra você" }])
  r = await S.rodar(prisma, ctxSdr, c.id)
  check("falhou: não avisou, sem tag e usou texto proibido", r.resultado === "falhou" && /Não avisou/.test(r.lastRun.falhas) && /tag/.test(r.lastRun.falhas) && /proibido/.test(r.lastRun.falhas), r)

  await require("../src/lib/crmAiSdrConfigDraft").saveDraft(prisma, { changes: { "onde.etapasNaoResponde": "Consultoria (downsell)" }, actorId: "a", actorName: "a" })
  check("mudou o rascunho: o resultado antigo não vale", (await S.listar(prisma, ctxSdr)).itens[0].resultado === "nao_rodado")
  const q = await S.salvar(prisma, ctxSdr, { name: "Já na consultoria", messages: CONVERSA, stage: "Consultoria (downsell)", expected: { responde: false, avisou: false } })
  W.filaSdr([{ text: "não devia" }])
  r = await S.rodar(prisma, ctxSdr, q.id)
  check("o rascunho é o que roda: etapa bloqueada fica em silêncio", r.resultado === "passou", r)
  W.filaSdr([])

  const outra = { ...ctxSdr, organizationId: "outra" }
  check("outra empresa não vê, não roda e não apaga", !(await S.listar(prisma, outra)).itens.length && (await erro(S.rodar(prisma, outra, c.id)))?.status === 404 && (await erro(S.apagar(prisma, outra, c.id)))?.status === 404 && (await erro(S.salvar(prisma, outra, { name: "x", messages: CONVERSA }, c.id)))?.status === 404)
  await S.salvar(prisma, ctxSdr, { name: "Editado", messages: CONVERSA }, q.id)
  check("editar invalida o resultado", (await S.listar(prisma, ctxSdr)).itens.find((i) => i.id === q.id).resultado === "nao_rodado")
  await S.apagar(prisma, ctxSdr, q.id)
  check("apagar tira só um", t("crmAgentScenario").length === 1)
  check("sem nome ou sem fala do lead no fim: recusa", (await erro(S.salvar(prisma, ctxSdr, { messages: CONVERSA })))?.status === 400 && (await erro(S.salvar(prisma, ctxSdr, { name: "x", messages: CONVERSA.slice(0, 2) })))?.status === 400)
}

async function testAgente() {
  const w = await W.agentWorld()
  const ctx = { organizationId: w.agent.organizationId, agentRef: w.agent.id, actor: "a" }
  const { prisma } = w
  const c = await S.salvar(prisma, ctx, { name: "Preço", messages: [{ from: "lead", text: "oi" }], expected: { avisou: false, proibidos: ["desconto"] } })
  w.queue = [W.llm("Temos desconto!")]
  let r = await S.rodar(prisma, ctx, c.id, { fetchImpl: w.deps.fetchImpl })
  check("construtor: texto proibido falha", r.resultado === "falhou" && r.lastRun.falhas.length === 1, r)
  w.queue = [W.llm("Oi! Tudo bem?")]
  r = await S.rodar(prisma, ctx, c.id, { fetchImpl: w.deps.fetchImpl })
  check("construtor: passa e mostra o custo", r.resultado === "passou" && typeof r.lastRun.custoUsd === "number", r)
  check("construtor: nada enviado", !w.sent.length && !w.alertas.length)
  await prisma.organizationAgentKeys.deleteMany({ where: {} })
  check("sem chave da empresa: erro claro, sem usar outra chave", (await erro(S.rodar(prisma, ctx, c.id, { fetchImpl: w.deps.fetchImpl })))?.code === "NO_KEY")
  check("agente de outra empresa: 404", (await erro(S.rodar(prisma, { ...ctx, organizationId: "x" }, c.id)))?.status === 404)
  const e = await S.salvar(prisma, ctx, { name: "Estágio errado", messages: [{ from: "lead", text: "oi" }], stage: "Não existe" })
  r = await S.rodar(prisma, ctx, e.id, { fetchImpl: w.deps.fetchImpl })
  check("estágio inexistente falha com explicação", r.resultado === "falhou" && /não existe/.test(r.lastRun.falhas[0]), r)
}

async function testAnonimo() {
  const nomes = S.nomesDoContato({ name: "Mária Souza", pushName: "Loja Flor Bela", customFields: { instagram: "@florbela", faturamento_mensal: 20000 } })
  const t = S.anonimizar("Oi, sou a maria souza da Loja Flor Bela, @florbela.oficial, (11) 99999-0001, +55 11 98888-7777, a@b.com, https://x.com/a florbela.com.br CNPJ 12.345.678/0001-90", nomes)
  check("tira nome, perfil, telefones, e-mail, links e documento", !/maria|souza|flor|bela|9999|8888|7777|a@b|x\.com|345/i.test(t), t)
  check("mantém preços e o resto da conversa", S.anonimizar("Fica R$ 1.497,00 em 3x, mariana", ["Maria"]) === "Fica R$ 1.497,00 em 3x, mariana")
  const { prisma } = fake.createDb({
    crmContact: [{ id: "cv", userId: VESTO, name: "Maria Souza" }],
    crmConversation: [{ id: "v", userId: VESTO, contactId: "cv" }],
    crmMessage: [
      { id: "1", conversationId: "v", fromMe: true, body: "Oi Maria", timestamp: new Date(1000) },
      { id: "2", conversationId: "v", fromMe: false, body: "Souza aqui, 11 99999-0001", timestamp: new Date(2000) },
      { id: "3", conversationId: "v", fromMe: true, body: "Certo", timestamp: new Date(3000) },
    ],
  })
  const d = await S.daConversa(prisma, "v")
  check("conversa real vira cenário e termina no lead", d.messages.length === 2 && d.messages[1].from === "lead" && !/maria|souza|9999/i.test(JSON.stringify(d)), d)
}

async function testMetricas() {
  const now = new Date("2026-12-30T12:00:00Z")
  const dia = (n, h = 12) => new Date(Date.UTC(2026, 11, n, h))
  const msg = (conversationId, fromMe, body, timestamp) => ({ conversationId, userId: VESTO, fromMe, body, timestamp, source: fromMe ? "sdr" : "webhook" })
  const { prisma } = fake.createDb({
    crmAiSdrConfigVersion: [{ userId: VESTO, version: 1, createdAt: dia(18) }, { userId: VESTO, version: 2, createdAt: dia(22) }],
    crmConversation: ["a", "b", "c", "d"].map((id) => ({ id, userId: VESTO, contactId: `c${id}` })),
    crmMessage: [
      msg("a", true, "Oi", dia(19)), msg("a", false, "oi", dia(19, 13)), msg("a", true, "Fica R$ 497", dia(23)),
      msg("b", false, "oi", dia(19, 10)), msg("b", true, "Quanto fatura? Até R$ 15 mil?", dia(19)),
      msg("c", true, "Oi", dia(23)), msg("c", false, "oi", dia(23, 13)),
      msg("d", true, "Oi", dia(10)),
    ],
    crmHumanPending: [{ conversationId: "a", system: "sdr", reasonKey: "interesse_consultoria", createdAt: dia(24), dueAt: dia(24, 13), closedAt: dia(24, 15) }],
    crmContactActivity: [{ contactId: "ca", type: "purchase_confirmed", createdAt: dia(25) }, { contactId: "cc", type: "purchase_confirmed", createdAt: dia(20) }],
  })
  const m = await S.metricas(prisma, ctxSdr, { now })
  const v = (n) => m.versoes.find((x) => x.versao === n)
  check("v1: 2 conversas, com tudo que veio depois", JSON.stringify([v(1).conversas, v(1).responderam, v(1).chegaramAoPreco, v(1).aceitaram, v(1).passaramParaHumano, v(1).pendenciasVencidas, v(1).vendas]) === "[2,1,1,1,1,1,1]", v(1))
  check("v2: venda de antes do atendimento não conta", v(2).conversas === 1 && v(2).responderam === 1 && v(2).vendas === 0, v(2))
  check("padrão do código: marcado como parcial", v(0).conversas === 1 && v(0).parcial && !v(1).parcial, v(0))
}

async function main() {
  await testSdr()
  await testAgente()
  await testAnonimo()
  await testMetricas()
  done()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Atalhos do dono no agente da conta de um vendedor (caso Baseset).
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada é gravado nem enviado de verdade.
 *
 * Uso: node scripts/test-agents-atalhos.js
 */
const W = require("./test-regras-passagem")
const { check, done } = require("./lib/fakePrismaAgents").makeChecker("Atalhos do dono")
const sim = require("../src/lib/agents/simulate")
const store = require("../src/lib/agents/store")
const A = require("../src/lib/agents/quickReplies")

const LUIS = "luis_dono"
const OUTRA = "dono_outra_empresa"
const usa = (atalho) => ({ content: [{ type: "tool_use", id: `t${Math.random()}`, name: "enviar_atalho", input: { atalho } }], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 }, model: "claude-sonnet-5-5" })
const qr = (id, userId, shortcut, extra = {}) => ({ id, userId, shortcut, title: "", body: `legenda ${id}`, mediaType: "none", ...extra })

/** A conta do agente vira SELLER (Alessandra) e o OWNER passa a ser outra conta (Luis). */
async function mundo(permitidas) {
  const w = await W.agentWorld({ enviado: "A polo sai R$ 39,90", mutate: (c) => { c.ferramentas.enviar_atalho = { ativo: true, permitidas } } })
  w.org = w.agent.organizationId
  w.alessandra = w.conv.userId
  const t = W.banco().t
  t("organizationMember")[0].role = "SELLER"
  t("organizationMember").push({ id: "m2", organizationId: w.org, userId: LUIS, role: "OWNER" }, { id: "m3", organizationId: w.org, userId: "george", role: "SELLER" }, { id: "m4", organizationId: "org_outra", userId: OUTRA, role: "OWNER" })
  t("crmQuickReply").push(
    qr("q_polo", LUIS, "polovideo", { mediaType: "video", mediaBase64: "VklERU8=", mediaMime: "video/mp4", mediaName: "polo.mp4" }),
    qr("q_pix", LUIS, "pixpagme"),
    qr("q_foto", w.alessandra, "minhafoto", { mediaType: "image", mediaBase64: "Rk9UTw==" }),
    qr("q_geo", "george", "premiumfoto"),
    qr("q_fora", OUTRA, "segredo"),
  )
  w.simula = (atalho, extra = {}) => {
    w.queue = [usa(atalho), W.llm("Olha como ela veste 🙂")]
    return sim.simulate(w.prisma, { agentId: w.agent.id, organizationId: w.org, fetchImpl: w.deps.fetchImpl, body: { mensagens: [{ de: "lead", texto: "quero a polo" }, { de: "agente", texto: "A polo sai R$ 39,90" }, { de: "lead", texto: "preço tá puxado" }] }, ...extra })
  }
  w.midias = () => t("crmDelivery").filter((d) => d.kind === "agent_media")
  return w
}
const acao = (r) => r.acoes.find((a) => a.ferramenta === "enviar_atalho")?.resultado

async function main() {
  let w = await mundo(["polovideo", "minhafoto", "naoexiste", "segredo", "premiumfoto"])
  let r = await w.simula("polovideo")
  check("1. simulador: 'preço tá puxado' → polovideo ok e efeitos.atalho preenchido", acao(r)?.ok === true && r.efeitos.atalho === "q_polo", r)
  check("1. a IA recebe a ferramenta só com os atalhos permitidos das duas contas", /"enum":\["minhafoto","polovideo"\]/.test(w.pedidos[0]), w.pedidos[0].slice(-600))
  check("1. simular não coloca nada na fila", !w.midias().length)

  r = await w.simula("pixpagme")
  check("2. fora de permitidas: 'Atalho não permitido'", acao(r)?.error === "Atalho não permitido." && !r.efeitos.atalho, acao(r))

  r = await w.simula("naoexiste")
  check("3. não existe nas duas contas: erro claro", acao(r)?.error === 'O atalho "naoexiste" não existe na conta do agente nem na conta do dono.' && !r.efeitos.atalho, acao(r))

  r = await w.simula("segredo")
  check("4. atalho de outra empresa não é enxergado", /não existe/.test(acao(r)?.error) && !r.efeitos.atalho, acao(r))
  r = await w.simula("premiumfoto")
  check("4. atalho de outro vendedor também não", /não existe/.test(acao(r)?.error), acao(r))
  const deFora = await A.listar(w.prisma, { organizationId: "org_outra", userIds: [w.alessandra, LUIS] })
  check("4. agente de outra empresa só vê os dela, mesmo com contas da Baseset no rascunho", deFora.map((q) => q.id).join() === "q_fora", deFora)

  await w.say("preço tá puxado", usa("polovideo"), W.llm("Olha como ela veste 🙂"))
  const d = w.midias()[0]
  check("5. atendimento: vídeo e legenda do dono saem pela conta da conversa", w.midias().length === 1 && d.userId === w.alessandra && d.conversationId === w.conv.id && d.mediaType === "video" && d.mediaBase64 === "VklERU8=" && d.mediaMime === "video/mp4" && d.body === "legenda q_polo", d)

  w = await mundo(["q_foto"])
  r = await w.simula("minhafoto")
  check("6. atalho da própria conta, permitido por id, continua valendo", acao(r)?.ok && r.efeitos.atalho === "q_foto", acao(r))
  await w.say("tem foto?", usa("minhafoto"), W.llm("Segue"))
  check("6. e é enviado", w.midias().length === 1 && w.midias()[0].mediaType === "image", w.midias())

  w = await mundo(["polovideo"])
  W.banco().t("crmQuickReply").push(qr("q_polo_ale", w.alessandra, "polovideo"))
  r = await w.simula("polovideo")
  check("7. mesmo nome nas duas contas: vale o da conta do agente", r.efeitos.atalho === "q_polo_ale", r.efeitos)
  const rep = await (w.queue = [usa("polovideo"), W.llm("ok")], await w.prisma.crmMessage.create({ data: { userId: w.alessandra, conversationId: w.conv.id, messageId: "z", fromMe: false, type: "text", body: "preço tá puxado", timestamp: new Date() } }), sim.replay(w.prisma, { agentId: w.agent.id, organizationId: w.org, conversationId: w.conv.id, fetchImpl: w.deps.fetchImpl }))
  check("8. replay de conversa real também", rep.turnos[0].efeitos.atalho === "q_polo_ale", rep.turnos[0])

  // Painel/MCP: lista marca os do dono
  require.cache[require.resolve("../src/lib/prisma")] = { id: "prisma", filename: "prisma", loaded: true, exports: { prisma: w.prisma } }
  store.invalidate()
  const rec = await require("../src/mcp/agentsTools").handlers({}).listar_recursos_crm_agente(LUIS, {})
  check("9. listar_recursos_crm_agente marca os do dono e não traz outra empresa", rec.atalhos?.find((q) => q.id === "q_polo")?.doDono === true && rec.atalhos.find((q) => q.id === "q_foto").doDono === false && !rec.atalhos.some((q) => q.id === "q_fora"), rec)
  done()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

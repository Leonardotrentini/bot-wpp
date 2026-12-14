/**
 * Bug de 14/12/2026 (Baseset): agente v2 em auto não respondia nenhuma mensagem real.
 * Reproduz: conta SELLER de empresa com quadros, agente v2 em auto com piloto, funil mapeado (etapaId) nas etapas
 * do quadro "Agente IA" SEM funil.quadroId (como o MCP grava), número do piloto salvo sem o 9 e contato com o 9.
 * Esperado: o agente arma a resposta e responde; todo descarte vira evento "ignorado" com motivo.
 *
 * Postgres LOCAL com o seed (scripts/_quadros-seed-sql.js); recusa outro host. Sem rede (modelo e envio simulados).
 *   DATABASE_URL=postgresql://postgres@localhost:55432/vesto_qa node scripts/test-agents-quadro-piloto.js
 */
const url = String(process.env.DATABASE_URL || "")
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("Recusado: DATABASE_URL precisa ser um Postgres local (este teste grava dados).")
  process.exit(2)
}
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-agente-quadro"
process.env.ANTHROPIC_API_KEY = "sk-ant-ENV-NAO-USAR"
process.env.OPENAI_API_KEY = "sk-ENV-NAO-USAR"

const { prisma } = require("../src/lib/prisma")
const store = require("../src/lib/agents/store")
const engine = require("../src/lib/agents/engine")
const cfgLib = require("../src/lib/agents/config")
const quadrosLib = require("../src/lib/crmQuadros")
const empresa = require("../src/lib/crmQuadrosEmpresa")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")
const { ensureContactAndConversation } = require("../src/lib/crmCore")

const ORG = "org_a"
const DONO = "u_seed_01"
const ALE = "u_seed_02" // SELLER
const PILOTO_SALVO = "554599061907" // como foi salvo no piloto (sem o 9)
const JID_LEAD = "554599061907@s.whatsapp.net" // como o WhatsApp manda
const FONE_CONTATO = "5545999061907" // como o contato ficou salvo (com o 9)

let ok = 0
let fail = 0
function check(nome, cond, extra) {
  if (cond) {
    ok++
    console.log(`  ok   ${nome}`)
  } else {
    fail++
    console.log(`  FAIL ${nome}${extra !== undefined ? ` → ${JSON.stringify(extra).slice(0, 300)}` : ""}`)
  }
}

const sent = []
const deps = {
  prisma,
  io: null,
  noTyping: true,
  fetchImpl: async () => ({
    ok: true,
    status: 200,
    json: async () => ({ content: [{ type: "text", text: "Oi! Você procura camisetas lisas ou com a sua marca?" }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 }, model: "claude-sonnet-5-5" }),
  }),
  sendCrmTextMessage: async (_d, { userId, conversationId, body, source }) => {
    sent.push({ userId, conversationId, body })
    await prisma.crmMessage.create({ data: { userId, conversationId, messageId: `out_${Date.now()}_${sent.length}`, fromMe: true, type: "text", body, source, timestamp: new Date() } })
    return { ok: true }
  },
  sendText: async () => ({ key: { id: "x" } }),
}

async function eventos(agentId, convId) {
  return prisma.crmAiAgentEvent.findMany({ where: { agentId, conversationId: convId }, orderBy: { createdAt: "asc" } })
}

async function novaConversa(jid, phone) {
  const r = await ensureContactAndConversation(prisma, ALE, jid, { pushName: "Lead teste" })
  if (phone) await prisma.crmContact.update({ where: { id: r.conversation.contactId }, data: { phone } })
  return r.conversation
}

async function inbound(conv, body) {
  return prisma.crmMessage.create({ data: { userId: conv.userId, conversationId: conv.id, messageId: `in_${Date.now()}_${Math.random()}`, fromMe: false, type: "text", body, source: "webhook", timestamp: new Date() } })
}

async function main() {
  // Empresa com quadros: "Agente IA" com a vendedora na equipe e recebendo leads novos.
  await prisma.user.updateMany({ where: { id: { in: [DONO, ALE] } }, data: { quadrosHabilitado: true } })
  const cq = await empresa.criarQuadroEmpresa(prisma, DONO, {
    nome: `Agente IA ${Date.now()}`,
    etapas: ["Lead novo", "Qualificação", "Negociação", "Orçamento", "Venda realizada", "Descarte", "Não agora", "Personalizado"],
    equipe: [{ userId: ALE, permissao: "usar", recebeLeads: true }],
  })
  const espelho = await prisma.crmQuadro.findFirst({ where: { userId: ALE, chave: cq.board.id } })
  const etapas = await quadrosLib.listBoardStages(prisma, ALE, espelho)
  const porNome = new Map(etapas.map((s) => [s.name, s.id]))

  await prisma.organizationAgentKeys.upsert({
    where: { organizationId: ORG },
    update: { anthropicKeyEnc: encryptApiKey("sk-ant-api03-TESTE-abcd"), anthropicLast4: "abcd" },
    create: { organizationId: ORG, anthropicKeyEnc: encryptApiKey("sk-ant-api03-TESTE-abcd"), anthropicLast4: "abcd", openaiKeyEnc: encryptApiKey("sk-proj-TESTE-wxyz"), openaiLast4: "wxyz", budgetAction: "pausar" },
  })
  // Outro agente v2 ativo da org_a (de execuções anteriores) não pode atrapalhar.
  await prisma.crmAiAgent.updateMany({ where: { organizationId: ORG, engine: "v2" }, data: { status: "desligado" } })

  const agent = await store.createAgent(prisma, { organizationId: ORG, ownerUserId: DONO, name: "Robô teste", templateKey: "atacado_moda", actor: DONO })
  const cfg = cfgLib.normalizeConfig(agent.draftConfig)
  cfg.identidade.empresa = "Baseset"
  cfg.escopo.contas = [ALE]
  cfg.escopo.piloto = { ativo: true, telefones: ["5545999049134", PILOTO_SALVO] }
  const mapa = { novo: "Lead novo", qualificacao: "Qualificação", negociacao: "Negociação", orcamento: "Orçamento", fechado: "Venda realizada", nao_agora: "Não agora", personalizado: "Personalizado" }
  for (const s of cfg.funil.estagios) s.etapaId = porNome.get(mapa[s.key]) || porNome.get("Qualificação")
  cfg.funil.quadroId = null // como o MCP gravou na Baseset
  cfg.mensagens.abertura.ativo = false
  cfg.midia.audio.ativo = false
  cfg.midia.imagem.ativo = false
  cfg.followUp.responderForaJanela = true
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG, config: cfg, actor: DONO })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG, actor: DONO })
  await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG, status: "auto", actor: DONO })
  store.invalidate()

  console.log("\n[1] Lead do piloto (formato diferente) no quadro do agente → responde")
  const c1 = await novaConversa(JID_LEAD, FONE_CONTATO)
  const st1 = c1.kanbanStageId ? await prisma.crmKanbanStage.findUnique({ where: { id: c1.kanbanStageId } }) : null
  check("lead novo caiu em 'Lead novo' do quadro do agente", st1?.quadroId === espelho.id && st1?.name === "Lead novo", st1)
  const m1 = await inbound(c1, "Olá gostaria de comprar no atacado")
  check("onInbound trata a conta (agente v2)", (await engine.onInbound(deps, { conversation: c1, message: m1, rand: () => 0.5 })) === true)
  const pend = await prisma.crmDelivery.findMany({ where: { conversationId: c1.id, status: "pending", kind: "agent" } })
  check("arma a resposta com debounce", pend.length === 1, (await eventos(agent.id, c1.id)).map((e) => [e.type, e.payload]))
  if (pend[0]) {
    await engine.materializeDelivery(deps, { ...pend[0], status: "processing" }, { now: new Date(new Date(pend[0].scheduledAt).getTime() + 1000), rand: () => 0.5 })
  }
  check("agente respondeu o lead", sent.some((s) => s.conversationId === c1.id), sent)

  console.log("\n[2] Descartes ficam registrados em 'ignorados' com o motivo")
  const c2 = await novaConversa("5545988887777@s.whatsapp.net", "5545988887777")
  await engine.onInbound(deps, { conversation: c2, message: await inbound(c2, "oi") })
  const e2 = await eventos(agent.id, c2.id)
  check("fora do piloto → ignorado/fora_piloto", e2.some((e) => e.type === "ignorado" && e.payload?.motivo === "fora_piloto"), e2.map((e) => e.payload))
  check("…e não arma resposta", (await prisma.crmDelivery.count({ where: { conversationId: c2.id, status: "pending" } })) === 0)

  const principal = await quadrosLib.getDefaultBoard(prisma, ALE)
  const stPr = (await quadrosLib.listBoardStages(prisma, ALE, principal))[0]
  const c3 = await novaConversa("5545911112222@s.whatsapp.net", "5545911112222")
  await prisma.crmConversation.update({ where: { id: c3.id }, data: { kanbanStageId: stPr.id } })
  const c3b = await prisma.crmConversation.findUnique({ where: { id: c3.id } })
  await engine.onInbound(deps, { conversation: c3b, message: await inbound(c3b, "oi") })
  const e3 = await eventos(agent.id, c3.id)
  check("contato do Principal (outro quadro) → ignorado/fora_quadro", e3.some((e) => e.type === "ignorado" && e.payload?.motivo === "fora_quadro"), e3.map((e) => e.payload))
  check("…e não arma resposta", (await prisma.crmDelivery.count({ where: { conversationId: c3.id, status: "pending" } })) === 0)

  console.log("\n[3] Comparação de telefone (piloto/bloqueio)")
  const pm = engine._test?.phoneMatch
  if (pm) {
    check("piloto sem o 9 × contato com o 9", pm([PILOTO_SALVO], ["5545999061907"]))
    check("piloto com o 9 × WhatsApp sem o 9", pm(["5545999049134"], ["554599049134"]))
    check("sem 55 × com 55", pm(["45999049134"], ["554599049134"]))
    check("número diferente não casa", !pm([PILOTO_SALVO], ["5545999061908", "554599061908"]))
    check("fixo (8 dígitos) não ganha 9", !pm(["554533331234"], ["5545933331234"]))
  } else check("engine expõe _test.phoneMatch", false)

  console.log("\n[4] Compatibilidade: agente sem quadroId com funil no Principal = igual a antes")
  const allowPr = await quadrosLib.agentBoardAllows(prisma, { funil: { quadroId: null, estagios: [{ etapaId: stPr.id }] } }, c3b)
  const allowIa = await quadrosLib.agentBoardAllows(prisma, { funil: { quadroId: null, estagios: [{ etapaId: stPr.id }] } }, c1)
  check("funil no Principal: contato do Principal passa", allowPr === true)
  check("funil no Principal: contato do Agente IA não passa (como antes)", allowIa === false)
  check("sem nenhuma etapa mapeada: Principal (como antes)", (await quadrosLib.agentBoardAllows(prisma, { funil: {} }, c3b)) === true)

  console.log("\n[5] Lead novo no número interno de alerta (5545999049134) que está no piloto → responde a 1ª mensagem")
  const { isInternalNotifyPhone } = require("../src/lib/internalNotify")
  check("5545999049134 é número interno (fluxos/IA antiga não rodam pra ele)", isInternalNotifyPhone("5545999049134"))
  const c5 = await novaConversa("554599049134@s.whatsapp.net", "5545999049134")
  const st5 = await prisma.crmKanbanStage.findUnique({ where: { id: c5.kanbanStageId } })
  check("contato novo entra em 'Lead novo' do quadro do agente", st5?.quadroId === espelho.id && st5?.name === "Lead novo", st5)
  const m5 = await inbound(c5, "Olá, vim pelo site queria conhecer a baseset")
  check("onInbound (interno) trata a conta", (await engine.onInbound(deps, { conversation: c5, message: m5, internalNumber: true, rand: () => 0.5 })) === true)
  const p5 = await prisma.crmDelivery.findMany({ where: { conversationId: c5.id, status: "pending", kind: "agent" } })
  check("arma a resposta da 1ª mensagem", p5.length === 1, (await eventos(agent.id, c5.id)).map((e) => [e.type, e.payload]))
  if (p5[0]) await engine.materializeDelivery(deps, { ...p5[0], status: "processing" }, { now: new Date(new Date(p5[0].scheduledAt).getTime() + 1000), rand: () => 0.5 })
  check("agente respondeu a 1ª mensagem", sent.some((s) => s.conversationId === c5.id))

  // Mesmo número interno, mas fora do piloto → não responde e registra o motivo.
  const cfgSem = cfgLib.normalizeConfig((await store.loadPublished(prisma, agent.id)).config)
  cfgSem.escopo.piloto.telefones = [PILOTO_SALVO]
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG, config: cfgSem, actor: DONO })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG, actor: DONO })
  store.invalidate()
  const c6 = await novaConversa("554599049134@s.whatsapp.net", "5545999049134")
  await prisma.crmDelivery.updateMany({ where: { conversationId: c6.id, status: "pending" }, data: { status: "cancelled" } })
  await engine.onInbound(deps, { conversation: c6, message: await inbound(c6, "oi de novo"), internalNumber: true })
  const e6 = await eventos(agent.id, c6.id)
  check("número interno fora do piloto → ignorado/numero_interno", e6.some((e) => e.type === "ignorado" && e.payload?.motivo === "numero_interno"), e6.map((e) => e.payload))
  check("…e não arma resposta", (await prisma.crmDelivery.count({ where: { conversationId: c6.id, status: "pending", kind: "agent" } })) === 0)

  // O webhook chama o agente (e só ele) para número interno.
  const srv = require("fs").readFileSync(require("path").join(__dirname, "../src/server.js"), "utf8")
  check("webhook: número interno chama o agente v2 com internalNumber", /else if \(shouldDispatchFlows\) \{[\s\S]{0,400}onInbound\([\s\S]{0,200}internalNumber: true/.test(srv))

  console.log("\n[6] Interruptor 'Atendimento por IA' do contato")
  // Volta o piloto com os dois números.
  const cfgT = cfgLib.normalizeConfig((await store.loadPublished(prisma, agent.id)).config)
  cfgT.escopo.piloto.telefones = ["5545999049134", PILOTO_SALVO]
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG, config: cfgT, actor: DONO })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG, actor: DONO })
  store.invalidate()
  const c7 = await novaConversa("5545977776666@s.whatsapp.net", "5545977776666")
  check("lead novo nasce com o interruptor desligado (padrão do CRM)", c7.aiEnabled === false)
  // lead novo de número do piloto (formato salvo no piloto) → para isso usa o 2º número do piloto numa conta limpa
  await prisma.crmAiAgentConvState.deleteMany({ where: { conversationId: c1.id } })
  await prisma.crmConversation.update({ where: { id: c1.id }, data: { aiEnabled: false } })
  await prisma.crmMessage.deleteMany({ where: { conversationId: c1.id } })
  const c1b = await prisma.crmConversation.findUnique({ where: { id: c1.id } })
  const m7 = await inbound(c1b, "oi, quero conhecer")
  await engine.onInbound(deps, { conversation: c1b, message: m7, rand: () => 0.5 })
  check("agente atende → interruptor do contato fica LIGADO", (await prisma.crmConversation.findUnique({ where: { id: c1.id } })).aiEnabled === true)
  check("…e arma a resposta da 1ª mensagem", (await prisma.crmDelivery.count({ where: { conversationId: c1.id, status: "pending", kind: "agent" } })) === 1)

  // Vendedor desliga no Chat → o agente para nessa conversa e registra o motivo certo.
  await engine.onConversationAiToggled(deps, { conversation: c1b, aiEnabled: false, actor: ALE })
  check("desligar no contato: estado do agente enabled=false", (await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c1.id } })).enabled === false)
  check("…cancela a resposta pendente", (await prisma.crmDelivery.count({ where: { conversationId: c1.id, status: "pending", kind: "agent" } })) === 0)
  await prisma.crmConversation.update({ where: { id: c1.id }, data: { aiEnabled: false } })
  await engine.onInbound(deps, { conversation: await prisma.crmConversation.findUnique({ where: { id: c1.id } }), message: await inbound(c1b, "alô?") })
  const e7 = await eventos(agent.id, c1.id)
  check("mensagem com IA desligada → ignorado/ia_desligada_no_contato (não fora_quadro)", e7.at(-1)?.type === "ignorado" && e7.at(-1)?.payload?.motivo === "ia_desligada_no_contato", e7.at(-1)?.payload)
  check("…e o interruptor continua desligado", (await prisma.crmConversation.findUnique({ where: { id: c1.id } })).aiEnabled === false)
  const act = require("../src/lib/agents/activity")
  const a7 = await act.activity(prisma, { agentId: agent.id, organizationId: ORG })
  check("painel: contador 'IA desligada no contato' = 1", a7.iaDesligada === 1, a7.iaDesligada)
  check("painel: ignorados contam ia_desligada_no_contato", (a7.ignorados?.ia_desligada_no_contato || 0) >= 1, a7.ignorados)

  // Liga de novo → volta a responder.
  await engine.onConversationAiToggled(deps, { conversation: c1b, aiEnabled: true, actor: ALE })
  await prisma.crmConversation.update({ where: { id: c1.id }, data: { aiEnabled: true } })
  await engine.onInbound(deps, { conversation: await prisma.crmConversation.findUnique({ where: { id: c1.id } }), message: await inbound(c1b, "e aí?"), rand: () => 0.5 })
  check("religar no contato → agente volta a armar resposta", (await prisma.crmDelivery.count({ where: { conversationId: c1.id, status: "pending", kind: "agent" } })) === 1)

  // Desligar antes de o agente conhecer a conversa também vale.
  await engine.onConversationAiToggled(deps, { conversation: c7, aiEnabled: false, actor: ALE })
  check("desligar contato novo (sem estado) já cria o estado desligado", (await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c7.id } }))?.enabled === false)

  // Conta sem agente v2: interruptor não mexe em nada do agente.
  const semAgente = await prisma.crmConversation.findFirst({ where: { userId: "u_seed_05" } })
  if (semAgente) {
    const r = await engine.onConversationAiToggled(deps, { conversation: semAgente, aiEnabled: false })
    check("conta sem agente v2: interruptor segue como antes (sem estado do agente)", r === null && !(await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: semAgente.id } })))
  }

  await prisma.crmAiAgent.update({ where: { id: agent.id }, data: { status: "desligado" } })
  store.invalidate()
  console.log(`\nResultado: ${ok} ok, ${fail} falha(s)`)
  await prisma.$disconnect()
  process.exit(fail ? 1 : 0)
}

main().catch(async (err) => {
  console.error(err)
  await prisma.$disconnect().catch(() => {})
  process.exit(1)
})

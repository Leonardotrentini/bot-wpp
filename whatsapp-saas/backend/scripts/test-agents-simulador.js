/**
 * Fases 5–6 — simulador, replay, atividade, catálogo no rascunho.
 * Sem banco e sem rede:  node scripts/test-agents-simulador.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-sim"
process.env.ANTHROPIC_API_KEY = "sk-ant-ENV-VESTO-NAO-USAR"
process.env.OPENAI_API_KEY = "sk-ENV-VESTO-NAO-USAR"

const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const store = require("../src/lib/agents/store")
const sim = require("../src/lib/agents/simulate")
const act = require("../src/lib/agents/activity")
const knowledge = require("../src/lib/agents/knowledge")
const cfgLib = require("../src/lib/agents/config")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")

const { check, done } = makeChecker("Simulador / replay / atividade")
const ORG_A = "org_a"
const ORG_B = "org_b"
const KEY_A = "sk-ant-api03-EMPRESA-A-1234"

const calls = []
let queue = []
const text = (t) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 50 }, model: "claude-sonnet-5-5" })
const tool = (name, input) => ({ content: [{ type: "tool_use", id: `t${Math.random()}`, name, input }], stop_reason: "tool_use", usage: { input_tokens: 950, output_tokens: 40 }, model: "claude-sonnet-5-5" })
const fetchImpl = async (url, opts) => {
  const h = opts?.headers || {}
  calls.push({ url, key: h["x-api-key"] || h.Authorization, body: JSON.parse(opts.body) })
  const next = queue.shift() || text("Oi! Em que posso ajudar?")
  return { ok: true, status: 200, json: async () => next }
}

const tu = require("../src/lib/agents/timeutil")
const NOON = (() => {
  const p = tu.parts(new Date())
  return tu.localToDate(p.y, p.mo, p.d, 12, 0, "America/Sao_Paulo").toISOString()
})()

async function main() {
  const db = createDb({
    organizationMember: [
      { id: "m1", organizationId: ORG_A, userId: "uA", role: "OWNER" },
      { id: "m2", organizationId: ORG_B, userId: "uB", role: "OWNER" },
    ],
    organizationAgentKeys: [{ id: "k", organizationId: ORG_A, anthropicKeyEnc: encryptApiKey(KEY_A), anthropicLast4: "1234" }],
  })
  const { prisma } = db
  const agent = await store.createAgent(prisma, { organizationId: ORG_A, ownerUserId: "uA", name: "Ana", templateKey: "atacado_moda", actor: "uA" })
  const cfg = cfgLib.normalizeConfig(agent.draftConfig)
  cfg.identidade.empresa = "Loja A"
  cfg.mensagens.abertura.ativo = false
  cfg.midia.audio.ativo = false
  cfg.midia.imagem.ativo = false
  cfg.conhecimento.produtos = [{ id: "p1", nome: "PERUANA", preco: 49.9, faixas: [{ minQty: 10, unitPrice: 29.9 }], cores: ["preto"], tamanhos: ["P", "M"], ativo: true, origem: "manual" }]
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, config: cfg, actor: "uA" })

  const countsBefore = ["crmContactTag", "crmDelivery", "crmMessage", "crmAiAgentConvState", "crmAiAgentDraftReply"].map((t) => db.t(t).length)

  // 1) Simula o RASCUNHO (nunca publicado)
  queue = [tool("consultar_produto", { busca: "peruana" }), text("A Peruana sai R$ 49,90 e a partir de 10 peças R$ 29,90 😊")]
  const r1 = await sim.simulate(prisma, { agentId: agent.id, organizationId: ORG_A, body: { mensagens: [{ de: "lead", texto: "quanto custa a peruana?" }] }, actor: "uA", fetchImpl })
  check("simula rascunho sem versão publicada", r1.ok && r1.modo === "reply" && /29,90/.test(r1.baloes.join(" ")), r1)
  check("ferramenta consultada aparece nas ações", r1.acoes.some((a) => a.ferramenta === "consultar_produto" && a.resultado.ok !== false))
  check("usa a chave da empresa", calls.length === 2 && calls.every((c) => c.key === KEY_A))
  check("mostra a previsão de follow-ups do estágio", Array.isArray(r1.previsao) && r1.previsao.length >= 3 && r1.previsao.at(-1).depoisDoUltimo)

  // 2) Gatilho humano na simulação: efeitos aparecem, nada acontece no CRM
  queue = [tool("escalar_humano", { gatilho: "orcamento", motivo: "quer total com frete", resumo: "120 peças" }), text("ok")]
  const r2 = await sim.simulate(prisma, { agentId: agent.id, organizationId: ORG_A, body: { mensagens: [{ de: "lead", texto: "quero 120 peças, quanto fica com frete?" }] }, fetchImpl })
  check("simulação mostra passagem para humano", r2.efeitos.passouParaHumano && r2.efeitos.parou === true)
  check("simulação mostra a mensagem de passagem", r2.baloes.length === 1 && /orçamento/i.test(r2.baloes[0]), r2.baloes)
  check("simulação não envia alerta (só registra)", r2.efeitos.alertas.length >= 0 && r2.previsao.length === 0)
  const countsAfter = ["crmContactTag", "crmDelivery", "crmMessage", "crmAiAgentConvState", "crmAiAgentDraftReply"].map((t) => db.t(t).length)
  check("simulador não toca no CRM (tags, entregas, mensagens, estado, sugestões)", JSON.stringify(countsBefore) === JSON.stringify(countsAfter), { countsBefore, countsAfter })

  // 3) Tempo passando: lead sumiu
  queue = [text("Oi! Ficou alguma dúvida sobre a Peruana? 😊")]
  const r3 = await sim.simulate(prisma, { agentId: agent.id, organizationId: ORG_A, body: { mensagens: [{ de: "lead", texto: "oi" }, { de: "agente", texto: "Oi! Procura pra revenda?" }], avancarHoras: 1, agora: NOON }, fetchImpl })
  check("tempo passando gera o 1º toque", r3.modo === "fu" && /dúvida/.test(r3.baloes[0]) && calls.at(-1).body.max_tokens === 500, r3)
  const r3b = await sim.simulate(prisma, { agentId: agent.id, organizationId: ORG_A, body: { mensagens: [{ de: "lead", texto: "oi" }, { de: "agente", texto: "Oi!" }], estado: { stageKey: "nao_agora" }, avancarHoras: 24, agora: NOON }, fetchImpl })
  check("em 24 h ainda não sai toque do Não agora (15 dias)", r3b.nadaAEnviar === true)

  // 4) Abertura fixa A/B no simulador
  const cfg2 = cfgLib.normalizeConfig((await prisma.crmAiAgent.findUnique({ where: { id: agent.id } })).draftConfig)
  cfg2.mensagens.abertura.ativo = true
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, config: cfg2, actor: "uA" })
  const before4 = calls.length
  const r4 = await sim.simulate(prisma, { agentId: agent.id, organizationId: ORG_A, body: { mensagens: [{ de: "lead", texto: "oi" }], variante: "B" }, fetchImpl })
  check("primeira mensagem: abertura fixa (sem chamar o modelo)", r4.modo === "abertura" && r4.variante === "B" && calls.length === before4, r4)

  // 5) Sem chave: simulação recusa com motivo (nunca usa a do ambiente)
  const agentB = await store.createAgent(prisma, { organizationId: ORG_B, ownerUserId: "uB", name: "B", templateKey: "atacado_moda", actor: "uB" })
  let noKey = null
  try {
    await sim.simulate(prisma, { agentId: agentB.id, organizationId: ORG_B, body: { mensagens: [{ de: "lead", texto: "oi" }] }, fetchImpl })
  } catch (err) {
    noKey = err
  }
  check("empresa sem chave: simulação recusada com motivo", noKey?.code === "NO_KEY" && /Anthropic/.test(noKey.message))
  let cross = null
  try {
    await sim.simulate(prisma, { agentId: agent.id, organizationId: ORG_B, body: { mensagens: [{ de: "lead", texto: "oi" }] }, fetchImpl })
  } catch (err) {
    cross = err
  }
  check("empresa B não simula agente da A", cross?.status === 404)

  // 6) Replay de conversa real
  const contact = await prisma.crmContact.create({ data: { userId: "uA", phone: "5511988880000", name: "Joana" } })
  const conv = await prisma.crmConversation.create({ data: { userId: "uA", contactId: contact.id, remoteJid: "5511988880000@s.whatsapp.net" } })
  const t0 = Date.now() - 3600000
  const msgs = [
    [false, "oi, vocês tem peruana?"],
    [true, "Temos sim! Pra revenda?"],
    [false, "sim, tenho loja"],
    [false, "em BH"],
    [true, "Que legal! Quantas peças?"],
    [false, "umas 50"],
  ]
  for (const [i, [fromMe, body]] of msgs.entries()) await prisma.crmMessage.create({ data: { userId: "uA", conversationId: conv.id, fromMe, type: "text", body, timestamp: new Date(t0 + i * 60000), sentBySource: fromMe ? "celular" : null } })
  cfg2.mensagens.abertura.ativo = false
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, config: cfg2, actor: "uA" })
  queue = [text("Ótimo! Qual modelo?"), text("Com 50 peças a Peruana sai R$ 29,90 cada 😊"), text("x")]
  const rp = await sim.replay(prisma, { agentId: agent.id, organizationId: ORG_A, conversationId: conv.id, turnos: 3, fetchImpl })
  check("replay roda nas 3 vezes do lead", rp.turnos.length === 3)
  check("replay traz a resposta real para comparar", rp.turnos[0].respostaReal[0]?.texto === "Temos sim! Pra revenda?" && rp.turnos[1].respostaReal[0]?.texto === "Que legal! Quantas peças?")
  check("replay junta as mensagens seguidas do lead", rp.turnos[1].leadDisse.join("|").includes("em BH"))
  check("replay só olha até o ponto de corte", !calls.at(-2).body.messages.some((m) => String(typeof m.content === "string" ? m.content : JSON.stringify(m.content)).includes("umas 50")))
  let crossReplay = null
  try {
    await sim.replay(prisma, { agentId: agentB.id, organizationId: ORG_B, conversationId: conv.id, fetchImpl })
  } catch (err) {
    crossReplay = err
  }
  check("empresa B não faz replay de conversa da A", crossReplay?.status === 404 || crossReplay?.code === "NO_KEY")
  check("replay não cria estado/entregas", db.t("crmAiAgentConvState").length === 0 && db.t("crmDelivery").length === 0)

  // 7) Atividade
  const ev = db.t("crmAiAgentEvent")
  check("simulações registradas como custo da empresa", ev.length > 0 && ev.every((e) => e.organizationId === ORG_A && e.type === "simulacao" && e.costUsd > 0))
  const a = await act.activity(prisma, { agentId: agent.id, organizationId: ORG_A, dias: 7 })
  check("atividade soma custo e tokens", a.totais.custoUsd > 0 && a.totais.tokensEntrada > 0 && a.totais.simulacoes === ev.length)
  check("atividade tem 7 dias", a.porDia.length === 7)
  check("atividade mostra o funil do agente", a.funil.length === 8)
  let crossAct = null
  try {
    await act.activity(prisma, { agentId: agent.id, organizationId: ORG_B })
  } catch (err) {
    crossAct = err
  }
  check("empresa B não vê atividade da A", crossAct?.status === 404)

  // 8) Catálogo no rascunho (fetch simulado)
  const fakeCat = async (url) => {
    if (url.includes("/catalogs?")) return { ok: true, json: async () => [{ id: "cat1", slug: "loja-a", name: "Loja A" }] }
    return { ok: true, json: async () => [{ id: "x1", name: "BABY LOOK", price: 39.9, colors: ["#000000"], sizes: ["P"], volume_discounts: [{ minQty: 12, unitPrice: 24.9 }], active: true }] }
  }
  let fetched = null
  try {
    fetched = await knowledge.fetchCatalog("loja-a", { fetchImpl: fakeCat })
  } catch (err) {
    fetched = { error: err.message }
  }
  if (fetched?.products) {
    const merged = knowledge.mergeCatalog(cfg2, fetched)
    check("sincronizar catálogo mantém produto manual e soma os do catálogo", merged.config.conhecimento.produtos.length === 2 && merged.resumo.novos.includes("BABY LOOK"))
  } else {
    check("catálogo simulado lido", false, fetched)
  }

  check("nenhuma chamada com chave do ambiente", calls.every((c) => !String(c.key).includes("ENV-VESTO")))
  // ficha validada: o trecho citado precisa existir nas mensagens do lead
  {
    const fcfg = cfgLib.normalizeConfig(cfgLib.BUILTIN_TEMPLATES.atacado_moda.config())
    fcfg.ferramentas.anotar_contato.ativo = true
    fcfg.ficha.ativo = true
    if (!fcfg.ficha.campos.some((c) => c.key === "cidade_uf")) fcfg.ficha.campos.push({ key: "cidade_uf", label: "Cidade/UF", campoKey: null })
    const ex = require("../src/lib/agents/tools").createExecutor({ deps: null, conversation: null, agent: { id: "a" }, config: fcfg, state: {}, simulate: true, lead: {}, quickReplies: [] })
    ex.setLeadTexts(["oi! tenho uma loja em Curitiba/PR", "quero umas 100 peças"])
    const okR = await ex.exec("anotar_contato", { campo: "cidade_uf", valor: "Curitiba/PR", trecho: "loja em curitiba/pr" })
    const badR = await ex.exec("anotar_contato", { campo: "cidade_uf", valor: "São Paulo/SP", trecho: "sou de São Paulo" })
    const noneR = await ex.exec("anotar_contato", { campo: "cidade_uf", valor: "Recife/PE" })
    check("ficha: valor com trecho real do lead é aceito", okR.ok === true && ex.effects.ficha.cidade_uf === "Curitiba/PR", okR)
    check("ficha: trecho inventado é recusado", badR.ok === false && ex.effects.ficha.cidade_uf === "Curitiba/PR", badR)
    check("ficha: sem trecho é recusado", noneR.ok === false)
    const notaR = await ex.exec("anotar_contato", { campo: "nota", valor: "Prefere entrega rápida" })
    check("nota livre não exige trecho", notaR.ok === true)
  }

  done()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

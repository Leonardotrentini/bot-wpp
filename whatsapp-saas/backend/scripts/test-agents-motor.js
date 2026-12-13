/**
 * Fases 2–4 — motor do agente v2: debounce, balões, trava, pausa humana, rascunho, gatilhos, alertas,
 * funil, follow-up por estágio, janela com distribuição, marcos, isolamento e "nunca usa chave do ambiente".
 * Sem banco e sem rede:  node scripts/test-agents-motor.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-motor"
process.env.ANTHROPIC_API_KEY = "sk-ant-ENV-VESTO-NAO-USAR"
process.env.OPENAI_API_KEY = "sk-ENV-VESTO-NAO-USAR"

const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const store = require("../src/lib/agents/store")
const engine = require("../src/lib/agents/engine")
const cfgLib = require("../src/lib/agents/config")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")
const { parts } = require("../src/lib/agents/timeutil")

const { check, done } = makeChecker("Motor (fases 2–4)")

const ORG_A = "org_baseset"
const ORG_B = "org_outra"
const OWNER = "u_dono"
const ALE = "u_alessandra"
const B_USER = "u_outra"
const PILOT = "5511999990001"
const OWNER_PHONE = "5511988887777"
const KEY_A = "sk-ant-api03-BASESET-abcd"

// ── modelo simulado (Anthropic) ──
const fetchCalls = []
let llmQueue = []
function llmText(text, usage = { input_tokens: 1200, output_tokens: 80 }) {
  return { content: [{ type: "text", text }], stop_reason: "end_turn", usage, model: "claude-sonnet-5-5" }
}
function llmTool(name, input, text = "") {
  return {
    content: [...(text ? [{ type: "text", text }] : []), { type: "tool_use", id: `tu_${Math.random().toString(36).slice(2)}`, name, input }],
    stop_reason: "tool_use",
    usage: { input_tokens: 1300, output_tokens: 60 },
    model: "claude-sonnet-5-5",
  }
}
const fetchImpl = async (url, opts) => {
  const headers = opts?.headers || {}
  fetchCalls.push({ url, key: headers["x-api-key"] || headers.Authorization || null, body: opts?.body ? JSON.parse(opts.body) : null })
  const next = llmQueue.shift() || llmText("Oi! Como posso ajudar?")
  return { ok: true, status: 200, json: async () => next }
}

// ── envio simulado ──
const sent = []
const alertsSent = []
function makeDeps(prisma) {
  return {
    prisma,
    io: null,
    noTyping: true,
    fetchImpl,
    sendCrmTextMessage: async (_deps, { userId, conversationId, body, source, options }) => {
      sent.push({ userId, conversationId, body, source, options })
      await prisma.crmMessage.create({ data: { userId, conversationId, messageId: `out_${sent.length}`, fromMe: true, type: "text", body, source, sentBySource: "agente_ia", timestamp: new Date() } })
      return { ok: true }
    },
    sendText: async (instanceName, number, text) => {
      alertsSent.push({ instanceName, number, text })
      return { key: { id: `alert_${alertsSent.length}` } }
    },
    ensureWhatsAppConnected: async (_p, userId) => ({ connected: true, instanceName: `inst_${userId}` }),
  }
}

function minutesAgo(n) {
  return new Date(Date.now() - n * 60000)
}

async function seed() {
  const db = createDb({
    organizationMember: [
      { id: "m1", organizationId: ORG_A, userId: OWNER, role: "OWNER" },
      { id: "m2", organizationId: ORG_A, userId: ALE, role: "SELLER" },
      { id: "m3", organizationId: ORG_B, userId: B_USER, role: "OWNER" },
    ],
    whatsAppConnection: [{ id: "c1", userId: ALE, phone: "5511911112222", phoneDigits: "5511911112222", status: "CONNECTED" }],
    crmKanbanStage: [
      { id: "st_novo", userId: ALE, name: "Novo", sortOrder: 0 },
      { id: "st_qual", userId: ALE, name: "Qualificação", sortOrder: 1 },
      { id: "st_neg", userId: ALE, name: "Negociação", sortOrder: 2 },
      { id: "st_orc", userId: ALE, name: "Orçamento", sortOrder: 3 },
      { id: "st_nao", userId: ALE, name: "Não agora", sortOrder: 4 },
      { id: "st_b", userId: B_USER, name: "Orçamento", sortOrder: 0 },
    ],
    organizationAgentKeys: [{ id: "k1", organizationId: ORG_A, anthropicKeyEnc: encryptApiKey(KEY_A), anthropicLast4: "abcd", openaiKeyEnc: encryptApiKey("sk-proj-BASESET-wxyz"), openaiLast4: "wxyz", budgetAction: "pausar" }],
  })
  const { prisma } = db
  const agent = await store.createAgent(prisma, { organizationId: ORG_A, ownerUserId: OWNER, name: "Ana", templateKey: "atacado_moda", actor: OWNER })
  const cfg = cfgLib.normalizeConfig(agent.draftConfig)
  cfg.identidade.empresa = "Baseset"
  cfg.escopo.contas = [ALE]
  cfg.escopo.piloto = { ativo: true, telefones: [PILOT, "5511999990002"] }
  const map = { novo: "st_novo", qualificacao: "st_qual", negociacao: "st_neg", orcamento: "st_orc", nao_agora: "st_nao" }
  for (const s of cfg.funil.estagios) s.etapaId = map[s.key] || null
  cfg.alertas.destinatarios = [{ nome: "Dono", telefone: OWNER_PHONE, tipos: ["*"] }]
  cfg.alertas.instanciaUserId = ALE
  cfg.mensagens.abertura.ativo = false
  cfg.convivencia.fluxosSuprimidos = ["flow_boas_vindas"]
  cfg.midia.audio.ativo = false
  cfg.midia.imagem.ativo = false
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, config: cfg, actor: OWNER })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG_A, actor: OWNER })
  await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG_A, status: "auto", actor: OWNER })
  store.invalidate()
  return { db, prisma, agent }
}

let convSeq = 0
async function newConversation(prisma, { userId = ALE, phone = PILOT, jid = null, createdAt = new Date() } = {}) {
  convSeq += 1
  const contact = await prisma.crmContact.create({ data: { userId, remoteJid: jid || `${phone}@s.whatsapp.net`, phone, pushName: "Maria", name: "Maria" } })
  return prisma.crmConversation.create({ data: { userId, contactId: contact.id, remoteJid: jid || `${phone}@s.whatsapp.net`, kanbanStageId: null, createdAt } })
}

async function inbound(prisma, conv, body, at = new Date()) {
  return prisma.crmMessage.create({ data: { userId: conv.userId, conversationId: conv.id, messageId: `in_${Math.random()}`, fromMe: false, type: "text", body, source: "webhook", timestamp: at } })
}

async function pendingOf(prisma, convId, kind) {
  return prisma.crmDelivery.findMany({ where: { conversationId: convId, status: "pending", ...(kind ? { kind } : {}) } })
}

async function run(deps, d, now = new Date()) {
  return engine.materializeDelivery(deps, d, { now, rand: () => 0.5 })
}

async function main() {
  const { prisma, agent, db } = await seed()
  const deps = makeDeps(prisma)

  // ═════════ Fase 2: entrada, debounce, porteiro ═════════
  const c1 = await newConversation(prisma)
  const m1 = await inbound(prisma, c1, "oi, vocês vendem no atacado?", minutesAgo(1))
  check("conta no escopo é tratada pelo agente v2", (await engine.onInbound(deps, { conversation: c1, message: m1, rand: () => 0.5 })) === true)
  let pend = await pendingOf(prisma, c1.id, "agent")
  check("arma 1 entrega com debounce", pend.length === 1 && pend[0].sourceId === `agent:${agent.id}`)
  const delay1 = new Date(pend[0].scheduledAt) - Date.now()
  check("debounce entre 12 e 20 s", delay1 > 11000 && delay1 <= 20500, delay1)
  const m1b = await inbound(prisma, c1, "preciso de camisetas", new Date())
  await engine.onInbound(deps, { conversation: c1, message: m1b, rand: () => 0.9 })
  pend = await pendingOf(prisma, c1.id, "agent")
  check("segunda mensagem re-arma a mesma entrega", pend.length === 1 && new Date(pend[0].scheduledAt) - Date.now() > 17000)

  // fora do piloto, grupo, outra empresa
  const cOut = await newConversation(prisma, { phone: "5511900000000" })
  const mOut = await inbound(prisma, cOut, "oi")
  check("fora do piloto: conta é do agente (antigo não roda)", (await engine.onInbound(deps, { conversation: cOut, message: mOut })) === true)
  check("fora do piloto: não arma resposta", (await pendingOf(prisma, cOut.id)).length === 0)
  const cGrp = await newConversation(prisma, { phone: PILOT, jid: "1203630@g.us" })
  await engine.onInbound(deps, { conversation: cGrp, message: await inbound(prisma, cGrp, "oi grupo") })
  check("grupo nunca recebe resposta", (await pendingOf(prisma, cGrp.id)).length === 0)
  const cB = await newConversation(prisma, { userId: B_USER })
  check("conta de outra empresa não é do agente", (await engine.onInbound(deps, { conversation: cB, message: await inbound(prisma, cB, "oi") })) === false)

  // debounce na hora de enviar: lead mandou mensagem há 2 s → reagenda
  const d1 = pend[0]
  await run(deps, d1)
  const d1after = await prisma.crmDelivery.findFirst({ where: { id: d1.id } })
  check("lead ainda digitando: reagenda em vez de responder", d1after.status === "pending" && new Date(d1after.scheduledAt) > new Date() && sent.length === 0)

  // resposta em balões
  db.t("crmMessage").filter((m) => m.conversationId === c1.id).forEach((m) => (m.timestamp = minutesAgo(1)))
  llmQueue = [llmText("Oi, Maria! Vendemos sim 😊\n\nVocê procura peças pra revenda ou pra uso próprio?")]
  fetchCalls.length = 0
  await run(deps, d1after)
  const d1done = await prisma.crmDelivery.findFirst({ where: { id: d1.id } })
  check("entrega marcada como enviada", d1done.status === "sent", d1done)
  check("2 balões enviados em ordem", sent.length === 2 && /Vendemos/.test(sent[0].body) && /revenda/.test(sent[1].body), sent.map((s) => s.body))
  check("envio com source ai e sem disparar gancho humano", sent.every((s) => s.source === "ai" && s.options.skipHumanHook === true && s.options.applyGapAfter === false))
  check("modelo chamado com a chave da EMPRESA", fetchCalls.length === 1 && fetchCalls[0].key === KEY_A)
  check("nunca com a chave do ambiente", fetchCalls.every((c) => !String(c.key).includes("ENV-VESTO")))
  check("modelo principal Sonnet 5.5 com esforço da config", fetchCalls[0].body.model === "claude-sonnet-5-5" && fetchCalls[0].body.output_config?.effort === "low")
  check("base de conhecimento em bloco com cache", fetchCalls[0].body.system.some((b) => b.cache_control?.type === "ephemeral"))
  const ev = db.t("crmAiAgentEvent").filter((e) => e.type === "resposta")
  check("evento de resposta com tokens e custo da empresa", ev.length === 1 && ev[0].organizationId === ORG_A && ev[0].inputTokens === 1200 && ev[0].costUsd > 0)
  const fu1 = await pendingOf(prisma, c1.id, "agent_fu")
  check("após responder no estágio Novo agenda 1º toque", fu1.length === 1 && fu1[0].actionPayload.stageKey === "novo" && fu1[0].actionPayload.touchIndex === 0)

  // já respondido → cancela
  const c2 = await newConversation(prisma)
  await inbound(prisma, c2, "oi", minutesAgo(2))
  await prisma.crmMessage.create({ data: { userId: ALE, conversationId: c2.id, messageId: "h1", fromMe: true, type: "text", body: "oi! sou a Alessandra", source: "webhook", sentBySource: "celular", timestamp: minutesAgo(1) } })
  const dAns = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c2.id, remoteJid: c2.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  await run(deps, dAns)
  check("humano já respondeu: entrega cancelada", (await prisma.crmDelivery.findFirst({ where: { id: dAns.id } })).status === "cancelled")

  // pausa humana: humano respondeu pelo celular
  await engine.onHumanOutbound(deps, { conversationId: c2.id, delayMs: 0 })
  let st2 = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c2.id } })
  check("humano respondeu pelo celular: agente pausa 24 h", st2 && st2.pausedUntil && new Date(st2.pausedUntil) - Date.now() > 23 * 3600000, st2)
  // eco do próprio agente não pausa
  engine._recentSends.set(c1.id, Date.now())
  await engine.onHumanOutbound(deps, { conversationId: c1.id, delayMs: 0 })
  check("eco do envio do agente não pausa", !(await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c1.id } })).pausedUntil)
  engine._recentSends.delete(c1.id)
  await engine.onHumanOutbound(deps, { conversationId: c1.id, delayMs: 0 }) // última fromMe é source ai
  check("última mensagem nossa (source ai) não pausa", !(await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c1.id } })).pausedUntil)
  const m2 = await inbound(prisma, c2, "e o preço?")
  await engine.onInbound(deps, { conversation: c2, message: m2 })
  check("em pausa humana o lead não recebe resposta", (await pendingOf(prisma, c2.id, "agent")).length === 0)

  // sem chave → não roda
  const keysRow = db.t("organizationAgentKeys")[0]
  const savedEnc = keysRow.anthropicKeyEnc
  keysRow.anthropicKeyEnc = null
  const c3 = await newConversation(prisma)
  await inbound(prisma, c3, "oi", minutesAgo(1))
  const dNoKey = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c3.id, remoteJid: c3.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  const before = fetchCalls.length
  await run(deps, dNoKey)
  const dNoKeyAfter = await prisma.crmDelivery.findFirst({ where: { id: dNoKey.id } })
  check("sem chave da empresa: cancela com motivo", dNoKeyAfter.status === "cancelled" && /Anthropic/.test(dNoKeyAfter.error))
  check("sem chave da empresa: nenhuma chamada ao modelo (nem com a do ambiente)", fetchCalls.length === before)
  keysRow.anthropicKeyEnc = savedEnc

  // isolamento: entrega com agente A em conversa da empresa B
  const dIso = await prisma.crmDelivery.create({ data: { userId: B_USER, conversationId: cB.id, remoteJid: cB.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  const sentBefore = sent.length
  await run(deps, dIso)
  check("agente da A não age em conversa da B", (await prisma.crmDelivery.findFirst({ where: { id: dIso.id } })).status === "cancelled" && sent.length === sentBefore)
  check("nenhum estado criado na conversa da B com dados da A", !db.t("crmAiAgentConvState").some((s) => s.conversationId === cB.id && s.organizationId === ORG_A))

  // ═════════ Fase 3: funil, ferramentas, gatilho humano, alerta ═════════
  const c4 = await newConversation(prisma)
  await inbound(prisma, c4, "Sou lojista em Curitiba, quero 120 peruanas pretas e off-white, P ao GG. Quanto fica com frete?", minutesAgo(1))
  await engine.onInbound(deps, { conversation: c4, message: { fromMe: false } })
  db.t("crmDelivery").filter((d) => d.conversationId === c4.id).forEach((d) => (d.scheduledAt = new Date()))
  llmQueue = [
    llmTool("move_stage", { estagio: "negociacao", motivo: "lojista com produto e quantidade" }),
    llmTool("add_tag", { tag: "QUALIFICADO", motivo: "lojista, 120 peças" }),
    llmTool("escalar_humano", { gatilho: "orcamento", motivo: "quer total com frete", resumo: "Lojista de Curitiba, 120 Peruanas preta/off-white P-GG", pedido: "120 Peruanas", cep: "80000-000" }),
    llmText("ok"),
  ]
  const sentBeforeEsc = sent.length
  alertsSent.length = 0
  await run(deps, (await pendingOf(prisma, c4.id, "agent"))[0])
  const st4 = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c4.id } })
  const tags4 = db.t("crmContactTag").filter((l) => l.contactId === c4.contactId).map((l) => db.t("crmTag").find((t) => t.id === l.tagId)?.name)
  check("tag QUALIFICADO aplicada", tags4.includes("QUALIFICADO"), tags4)
  check("gatilho orçamento põe ATENDIMENTO HUMANO", tags4.includes("ATENDIMENTO HUMANO"))
  check("estágio do agente vira Orçamento", st4.stageKey === "orcamento")
  check("Kanban vai para a etapa Orçamento da própria conta", db.t("crmConversation").find((c) => c.id === c4.id).kanbanStageId === "st_orc")
  check("agente para (humano assumiu)", Boolean(st4.humanSince) && st4.humanReason === "orcamento")
  check("SLA armado", st4.slaDueAt && new Date(st4.slaDueAt) > new Date())
  const handoff = sent.slice(sentBeforeEsc)
  check("só a mensagem de passagem vai para o lead", handoff.length === 1 && /orçamento/.test(handoff[0].body), handoff.map((s) => s.body))
  check("alerta enviado ao dono pela instância da Alessandra", alertsSent.length === 1 && alertsSent[0].number === OWNER_PHONE && alertsSent[0].instanceName === `inst_${ALE}`)
  check("alerta com variáveis preenchidas", /Pronto para orçamento/.test(alertsSent[0].text) && /120 Peruanas/.test(alertsSent[0].text) && /80000-000/.test(alertsSent[0].text) && /dashboard\/chat\?c=/.test(alertsSent[0].text), alertsSent[0].text)
  check("sem follow-up depois de passar para humano", (await pendingOf(prisma, c4.id, "agent_fu")).length === 0)
  await engine.onInbound(deps, { conversation: c4, message: await inbound(prisma, c4, "e aí?") })
  check("lead escreve de novo: agente segue parado", (await pendingOf(prisma, c4.id, "agent")).length === 0)

  // tag não permitida
  const c5 = await newConversation(prisma)
  await inbound(prisma, c5, "oi", minutesAgo(1))
  llmQueue = [llmTool("add_tag", { tag: "VIP" }), llmText("Oi!")]
  const d5 = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c5.id, remoteJid: c5.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  await run(deps, d5)
  const tags5 = db.t("crmContactTag").filter((l) => l.contactId === c5.contactId)
  check("tag fora da lista permitida é recusada", tags5.length === 0)
  const ev5 = db.t("crmAiAgentEvent").filter((e) => e.conversationId === c5.id && e.type === "resposta").pop()
  check("ação recusada registrada no log", ev5.payload.acoes.some((a) => a.tool === "add_tag" && a.ok === false))

  // SLA: humano não respondeu em 30 min → re-alerta
  const st4row = db.t("crmAiAgentConvState").find((s) => s.conversationId === c4.id)
  st4row.humanSince = minutesAgo(40)
  st4row.slaDueAt = minutesAgo(10)
  alertsSent.length = 0
  engine._resetSweep()
  await engine.sweep(deps, { force: true })
  check("re-alerta de SLA enviado", alertsSent.length === 1 && /esperando humano/.test(alertsSent[0].text), alertsSent.map((a) => a.text))
  check("contador de SLA sobe", db.t("crmAiAgentConvState").find((s) => s.conversationId === c4.id).slaAlerts === 1)

  // fluxos suprimidos
  check("fluxo marcado é silenciado na conversa do agente", (await engine.shouldSuppressFlow(prisma, { id: "flow_boas_vindas" }, { ...c5, contact: { phone: PILOT } })) === true)
  check("outros fluxos seguem", (await engine.shouldSuppressFlow(prisma, { id: "flow_outro" }, { ...c5, contact: { phone: PILOT } })) === false)
  check("conversa com o dono (destinatário de alerta) não roda fluxo", (await engine.shouldSuppressFlow(prisma, { id: "flow_outro" }, { userId: ALE, id: "x", remoteJid: `${OWNER_PHONE}@s.whatsapp.net`, contact: { phone: OWNER_PHONE } })) === true)

  // ═════════ Modo rascunho ═════════
  const rowAgent = db.t("crmAiAgent").find((a) => a.id === agent.id)
  rowAgent.status = "rascunho"
  store.invalidate()
  const c6 = await newConversation(prisma)
  await inbound(prisma, c6, "Quero revender, sou de BH", minutesAgo(1))
  llmQueue = [llmTool("add_tag", { tag: "QUALIFICADO" }), llmText("Que bom! Qual produto te interessa?")]
  const d6 = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c6.id, remoteJid: c6.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  const sentBeforeDraft = sent.length
  await run(deps, d6)
  const draft = db.t("crmAiAgentDraftReply").find((d) => d.conversationId === c6.id)
  check("modo rascunho: gera sugestão", draft && draft.status === "pending" && /Qual produto/.test(draft.text))
  check("modo rascunho: nada enviado", sent.length === sentBeforeDraft)
  check("modo rascunho: tag ainda não aplicada", db.t("crmContactTag").filter((l) => l.contactId === c6.contactId).length === 0)
  const ap = await engine.approveDraft(deps, { draftId: draft.id, organizationId: ORG_A, actor: OWNER, editedText: "Que bom! Qual modelo te interessa? 😊" })
  check("aprovar envia o texto editado", ap.ok && sent[sent.length - 1].body === "Que bom! Qual modelo te interessa? 😊")
  check("aprovar executa a ação registrada", db.t("crmContactTag").filter((l) => l.contactId === c6.contactId).length === 1)
  let isoDraft = null
  try {
    await engine.approveDraft(deps, { draftId: draft.id, organizationId: ORG_B, actor: B_USER })
  } catch (err) {
    isoDraft = err
  }
  check("outra empresa não aprova sugestão da A", isoDraft?.status === 404)
  rowAgent.status = "auto"
  store.invalidate()

  // ═════════ Fase 4: follow-up ═════════
  // toque 1 do Novo (20 min) — materializa e envia
  const fuRow = (await pendingOf(prisma, c1.id, "agent_fu"))[0]
  const dueIn = new Date(fuRow.scheduledAt) - Date.now()
  check("1º toque ~20 min depois (ou na abertura da janela)", (dueIn > 19 * 60000 && dueIn < 21 * 60000) || !require("../src/lib/agents/timeutil").inHourWindow(new Date(Date.now() + 20 * 60000), { inicio: 8, fim: 22 }), dueIn)
  const noonSP = (() => {
    const d = new Date()
    const p = parts(d)
    return require("../src/lib/agents/timeutil").localToDate(p.y, p.mo, p.d, 12, 0, "America/Sao_Paulo")
  })()
  llmQueue = [llmText("Oi Maria! Ficou alguma dúvida sobre as peças? 😊")]
  const fuCalls = fetchCalls.length
  await run(deps, fuRow, noonSP)
  const fuDone = await prisma.crmDelivery.findFirst({ where: { id: fuRow.id } })
  check("toque de follow-up enviado", fuDone.status === "sent", fuDone)
  check("follow-up sem ferramentas e com tokens de FU", fetchCalls.length === fuCalls + 1 && !fetchCalls[fetchCalls.length - 1].body.tools && fetchCalls[fetchCalls.length - 1].body.max_tokens === 500)
  let st1 = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c1.id } })
  check("contador de toques sobe", st1.fuTouches === 1)
  const fu2 = await pendingOf(prisma, c1.id, "agent_fu")
  check("2º toque agendado", fu2.length === 1 && fu2[0].actionPayload.touchIndex === 1)

  // lead responde: toques cancelados, marco fica
  const { scheduleMilestone } = require("../src/lib/agents/followup")
  const conv1 = await prisma.crmConversation.findUnique({ where: { id: c1.id } })
  await scheduleMilestone(deps, { conv: conv1, agent, config: (await store.loadPublished(prisma, agent.id)).config, marco: { data: "2027-01-08", at: new Date(Date.now() + 5 * 86400000).toISOString(), motivo: "lead pediu para chamar depois das festas" } })
  await engine.onInbound(deps, { conversation: c1, message: await inbound(prisma, c1, "oi, voltei") })
  const after = await pendingOf(prisma, c1.id, "agent_fu")
  check("lead respondeu: toque cancelado, marco combinado mantido", after.length === 1 && after[0].actionPayload.marco === true)
  check("contador de toques zera", (await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c1.id } })).fuTouches === 0)

  // último toque → ação (vai para Não agora) e agenda o 1º toque de Não agora (15 d)
  const c7 = await newConversation(prisma)
  await inbound(prisma, c7, "oi", minutesAgo(3 * 24 * 60))
  const pub = await store.loadPublished(prisma, agent.id)
  const conv7 = await prisma.crmConversation.findUnique({ where: { id: c7.id } })
  await require("../src/lib/agents/crmOps").loadState(prisma, conv7, agent, pub.config)
  const r7 = db.t("crmAiAgentConvState").find((s) => s.conversationId === c7.id)
  r7.fuTouches = 2 // Novo tem 3 toques: este é o último
  const dLast = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c7.id, remoteJid: c7.remoteJid, kind: "agent_fu", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date(), actionPayload: { stageKey: "novo", touchIndex: 2, total: 3, angulo: "perguntar se ainda tem interesse" } } })
  llmQueue = [llmText("Ainda tem interesse nas peças? Se quiser, te mando o catálogo 😊")]
  await run(deps, dLast, noonSP)
  const st7 = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c7.id } })
  check("último toque sem resposta move para Não agora", st7.stageKey === "nao_agora", st7.stageKey)
  check("Kanban acompanha (Não agora)", db.t("crmConversation").find((c) => c.id === c7.id).kanbanStageId === "st_nao")
  const fu7 = await pendingOf(prisma, c7.id, "agent_fu")
  const in15 = fu7[0] ? (new Date(fu7[0].scheduledAt) - Date.now()) / 86400000 : 0
  check("Não agora agenda o próprio 1º toque (~15 dias)", fu7.length === 1 && fu7[0].actionPayload.stageKey === "nao_agora" && in15 > 14.5 && in15 < 15.6, in15)

  // janela: toque que cairia às 22h10 vai para a abertura (8h–8h40)
  const { clampToWindow, localToDate } = require("../src/lib/agents/timeutil")
  const p = parts(new Date())
  const at2210 = localToDate(p.y, p.mo, p.d, 22, 10, "America/Sao_Paulo")
  const clamped = clampToWindow(at2210, { inicio: 8, fim: 22 }, { spreadMin: 40, rand: () => 0.75 })
  const cp = parts(clamped)
  check("fora da janela vai para a abertura com espalhamento", cp.hour === 8 && cp.minute === 30 && clamped > at2210, cp)

  // toque materializado fora da janela é reagendado (não envia de madrugada)
  const c8 = await newConversation(prisma)
  await inbound(prisma, c8, "oi", minutesAgo(60))
  const conv8 = await prisma.crmConversation.findUnique({ where: { id: c8.id } })
  await require("../src/lib/agents/crmOps").loadState(prisma, conv8, agent, pub.config)
  const dNight = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c8.id, remoteJid: c8.remoteJid, kind: "agent_fu", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date(), actionPayload: { stageKey: "novo", touchIndex: 0, total: 3, angulo: "x" } } })
  const sentNight = sent.length
  await run(deps, dNight, localToDate(p.y, p.mo, p.d, 23, 30, "America/Sao_Paulo"))
  const dNightAfter = await prisma.crmDelivery.findFirst({ where: { id: dNight.id } })
  check("toque às 23h30 não sai: reagendado para a manhã", dNightAfter.status === "pending" && parts(new Date(dNightAfter.scheduledAt)).hour === 8 && sent.length === sentNight)

  // agendar_follow_up: data no passado é recusada; data válida vira marco
  const c9 = await newConversation(prisma)
  await inbound(prisma, c9, "me chama dia 20 que eu vejo com meu sócio", minutesAgo(1))
  const d20 = new Date(Date.now() + 6 * 86400000)
  const dp = parts(d20)
  const dStr = `${dp.y}-${String(dp.mo).padStart(2, "0")}-${String(dp.d).padStart(2, "0")}`
  llmQueue = [llmTool("agendar_follow_up", { data: "2020-01-01", motivo: "teste" }), llmTool("agendar_follow_up", { data: dStr, motivo: "ver com o sócio" }), llmText("Combinado! Te chamo dia 20 😊")]
  const d9 = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c9.id, remoteJid: c9.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  await run(deps, d9)
  const marcos = (await pendingOf(prisma, c9.id, "agent_fu")).filter((x) => x.actionPayload.marco)
  check("marco combinado agendado na data pedida", marcos.length === 1 && parts(new Date(marcos[0].scheduledAt)).d === dp.d)
  const ev9 = db.t("crmAiAgentEvent").filter((e) => e.conversationId === c9.id && e.type === "resposta").pop()
  check("data no passado recusada", ev9.payload.acoes.some((a) => a.tool === "agendar_follow_up" && a.ok === false))
  check("marco salvo no estado da conversa", ((await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c9.id } })).marcos || []).length === 1)

  // máximo de follow-ups sem resposta
  const c10 = await newConversation(prisma)
  await inbound(prisma, c10, "oi", minutesAgo(5 * 60))
  const conv10 = await prisma.crmConversation.findUnique({ where: { id: c10.id } })
  await require("../src/lib/agents/crmOps").loadState(prisma, conv10, agent, pub.config)
  for (let i = 0; i < 3; i++) await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c10.id, remoteJid: c10.remoteJid, kind: "agent_fu", sourceId: `agent:${agent.id}`, status: "sent", sentAt: minutesAgo(60 - i), scheduledAt: minutesAgo(60 - i) } })
  db.t("crmAiAgentConvState").find((s) => s.conversationId === c10.id).fuTouches = 0
  const dMax = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c10.id, remoteJid: c10.remoteJid, kind: "agent_fu", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date(), actionPayload: { stageKey: "novo", touchIndex: 0, total: 3, angulo: "x" } } })
  await run(deps, dMax, noonSP)
  check("3 follow-ups sem resposta: para", /sem resposta/.test((await prisma.crmDelivery.findFirst({ where: { id: dMax.id } })).error || ""))

  // etapa mudada por humano sincroniza estágio
  const c11 = await newConversation(prisma)
  const conv11 = await prisma.crmConversation.findUnique({ where: { id: c11.id } })
  await require("../src/lib/agents/crmOps").loadState(prisma, conv11, agent, pub.config)
  await engine.onKanbanStageChanged(deps, { conversation: conv11, stageId: "st_neg" })
  check("humano move no Kanban → estágio do agente acompanha", (await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c11.id } })).stageKey === "negociacao")

  // controles do Chat
  await engine.controlConversation(deps, { conversationId: c11.id, organizationId: ORG_A, action: "assumir", actor: OWNER })
  check("assumir no Chat para o agente", Boolean((await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c11.id } })).humanSince))
  await engine.controlConversation(deps, { conversationId: c11.id, organizationId: ORG_A, action: "devolver", actor: OWNER })
  const st11 = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: c11.id } })
  check("devolver ao agente libera e agenda toque do estágio", !st11.humanSince && (await pendingOf(prisma, c11.id, "agent_fu")).length === 1)
  let ctlIso = null
  try {
    await engine.controlConversation(deps, { conversationId: c11.id, organizationId: ORG_B, action: "assumir", actor: B_USER })
  } catch (err) {
    ctlIso = err
  }
  check("outra empresa não controla a conversa", ctlIso?.status === 404)

  // teto de gasto: 100% → pausa
  keysRow.monthlyBudgetUsd = 0.000001
  engine._resetSweep()
  const c12 = await newConversation(prisma)
  await engine.onInbound(deps, { conversation: c12, message: await inbound(prisma, c12, "oi") })
  check("teto de gasto atingido: agente pausa", (await pendingOf(prisma, c12.id, "agent")).length === 0 && db.t("crmAiAgentEvent").some((e) => e.conversationId === c12.id && e.payload?.motivo === "teto_gasto"))
  alertsSent.length = 0
  await engine.sweep(deps, { force: true })
  check("alerta de teto enviado uma vez", alertsSent.filter((a) => /Limite de gasto/.test(a.text)).length === 1)
  engine._resetSweep()
  await engine.sweep(deps, { force: true })
  check("não repete o alerta no mesmo mês", alertsSent.filter((a) => /Limite de gasto/.test(a.text)).length === 1)
  keysRow.monthlyBudgetUsd = null

  // contato arquivado / automações paradas: sem follow-up
  const c13 = await newConversation(prisma)
  db.t("crmContact").find((x) => x.id === c13.contactId).archived = true
  await require("../src/lib/agents/crmOps").loadState(prisma, await prisma.crmConversation.findUnique({ where: { id: c13.id } }), agent, pub.config)
  const dArch = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c13.id, remoteJid: c13.remoteJid, kind: "agent_fu", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date(), actionPayload: { stageKey: "novo", touchIndex: 0, total: 3, angulo: "x" } } })
  await run(deps, dArch)
  check("contato arquivado: follow-up cancelado", /contato_arquivado/.test((await prisma.crmDelivery.findFirst({ where: { id: dArch.id } })).error || ""))

  // resposta velha (mais de 30 min na fila): cancela em vez de responder atrasado
  const c14 = await newConversation(prisma)
  await inbound(prisma, c14, "oi, tem pronta entrega?", minutesAgo(50))
  const dOld = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c14.id, remoteJid: c14.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: minutesAgo(45) } })
  const sentBeforeOld = sent.length
  await run(deps, dOld)
  check("resposta com 45 min de atraso é cancelada", (await prisma.crmDelivery.findFirst({ where: { id: dOld.id } })).status === "cancelled" && sent.length === sentBeforeOld)

  // tag na 1ª resposta do lead (ex.: RESPONDEU)
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, patch: { funil: { tagPrimeiraResposta: "RESPONDEU" } }, actor: OWNER })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG_A, actor: OWNER })
  store.invalidate()
  const c15 = await newConversation(prisma)
  await engine.onInbound(deps, { conversation: c15, message: await inbound(prisma, c15, "oi") })
  const tagsOf = (cid) => db.t("crmContactTag").filter((l) => l.contactId === cid).map((l) => db.t("crmTag").find((t) => t.id === l.tagId)?.name)
  check("1ª mensagem do lead sem nada nosso antes: sem tag RESPONDEU", !tagsOf(c15.contactId).includes("RESPONDEU"))
  await prisma.crmMessage.create({ data: { userId: ALE, conversationId: c15.id, messageId: `out_${Math.random()}`, fromMe: true, type: "text", body: "Oi! Tudo bem?", source: "ai", timestamp: new Date() } })
  await engine.onInbound(deps, { conversation: c15, message: await inbound(prisma, c15, "tudo, e vc?") })
  check("lead respondeu a nós: tag RESPONDEU aplicada", tagsOf(c15.contactId).includes("RESPONDEU"), tagsOf(c15.contactId))

  // mensagem que chega ENQUANTO os balões saem ganha resposta própria (não é tida como respondida)
  const c16 = await newConversation(prisma)
  await inbound(prisma, c16, "oi, vocês têm calça?", minutesAgo(3))
  const d16 = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c16.id, remoteJid: c16.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  llmQueue = [llmText("Temos sim!\n\nQual modelo você procura?")]
  await run(deps, d16)
  check("resposta enviada e cobertura registrada", (await prisma.crmDelivery.findFirst({ where: { id: d16.id } })).status === "sent" && Boolean(db.t("crmAiAgentConvState").find((x) => x.conversationId === c16.id).answeredUntil))
  // o lead escreveu entre o 1º e o 2º balão: o último balão nosso fica DEPOIS da mensagem dele
  const outs16 = db.t("crmMessage").filter((m) => m.conversationId === c16.id && m.fromMe)
  const midTs = new Date(new Date(outs16[0].timestamp).getTime() - 1)
  outs16[outs16.length - 1].timestamp = new Date(Date.now() + 1000)
  await inbound(prisma, c16, "e short jeans?", midTs)
  const d16b = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c16.id, remoteJid: c16.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  llmQueue = [llmText("Temos short jeans também!")]
  const sent16 = sent.length
  await run(deps, d16b, new Date(Date.now() + 60000))
  check("mensagem no meio do envio é respondida", (await prisma.crmDelivery.findFirst({ where: { id: d16b.id } })).status === "sent" && sent.length === sent16 + 1, (await prisma.crmDelivery.findFirst({ where: { id: d16b.id } })))
  // e uma entrega repetida para a MESMA mensagem não responde de novo
  const d16c = await prisma.crmDelivery.create({ data: { userId: ALE, conversationId: c16.id, remoteJid: c16.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  await run(deps, d16c, new Date(Date.now() + 120000))
  check("mesma mensagem não é respondida duas vezes", (await prisma.crmDelivery.findFirst({ where: { id: d16c.id } })).status === "cancelled")

  // varredura final: nenhuma chamada usou chave do ambiente
  check("NENHUMA chamada ao modelo usou chave do ambiente", fetchCalls.length > 5 && fetchCalls.every((c) => c.key === KEY_A), fetchCalls.map((c) => c.key))

  done()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

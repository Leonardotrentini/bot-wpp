/**
 * Fase 5 — proteção contra vácuo ("Esperando a gente"), no SDR, no construtor e nos agentes antigos.
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada é gravado nem enviado de verdade.
 *
 * Uso: node scripts/test-vacuo.js
 */
const W = require("./test-regras-passagem")
const { check, done } = require("./lib/fakePrismaAgents").makeChecker("Esperando a gente (vácuo)")
const fakeSdr = require("./lib/fakePrismaSdr")
const P = require("../src/lib/humanPending")
const settings = require("../src/lib/crmAiSdrSettings")
const tools = require("../src/lib/crmAiSdrTools")
const sdrRules = require("../src/lib/crmAiSdrRules")
const cfgLib = require("../src/lib/agents/config")
const engine = require("../src/lib/agents/engine")
const agTools = require("../src/lib/agents/tools")
const retry = require("../src/lib/alertRetry")
const { VESTO_USER_ID: VESTO } = require("../src/lib/crmAiSdrConfig")

const MIN = 60000
const pend = () => W.banco().t("crmHumanPending")
const abertas = () => pend().filter((p) => p.status === "open")
const deps = () => ({ prisma: W.banco().prisma, io: null })
const daqui = (min) => new Date(Date.now() + min * MIN)
/** Janela o dia todo: o teste não depende da hora em que roda. */
const LIGADO = { "pendencia.lembrar": true, "pendencia.prazoMin": 30, "pendencia.maxLembretes": 2, "pendencia.janelaInicio": 0, "pendencia.janelaFim": 24 }
const SIMPLES = { key: "quer_humano", nome: "Quer falar com gente", descricao: "pediu uma pessoa", acao: { mensagem: "Já te chamo 🙂" } }
const usa = (toolName, args = {}) => tools.executeSdrTool(deps(), { conversation: conv(), toolName, args, state: {} })
const conv = () => ({ ...W.banco().t("crmConversation")[0], contact: W.banco().t("crmContact")[0] })
const nossa = (body, extra, min = 1) =>
  W.banco().prisma.crmMessage.create({ data: { conversationId: "v1", userId: VESTO, fromMe: true, type: "text", body, source: "webhook", sentBySource: null, timestamp: daqui(min), ...extra } })

async function testAbreFecha() {
  let w = await W.sdrWorld(undefined, [])
  await w.say("quero sim", { tools: [["interesse_consultoria", { summary: "quer" }]] })
  check("SDR prometeu retorno: 1 pendência", abertas().length === 1 && abertas()[0].reasonKey === "interesse_consultoria" && abertas()[0].system === "sdr", pend())
  check("lembrete desligado por padrão", !abertas()[0].nextReminderAt && !abertas()[0].reminders)
  check("abrir não muda o que sai para o lead nem os avisos", W.sentSdr.length === 1 && W.leo.length === 1, { s: W.sentSdr, l: W.leo })
  const id = abertas()[0].id
  await P.runDue(deps(), { now: daqui(60 * 24 * 10), force: true })
  check("10 dias depois: continua aberta e ninguém recebeu lembrete", abertas()[0]?.id === id && W.leo.length === 1, W.leo)

  await nossa(settings.get()["mensagens.downsellLead"], {}, 1)
  await nossa("segue o link do fluxo", { source: "flow", sentBySource: "fluxo" }, 2)
  await nossa("toque automático", { source: "sdr", sentBySource: "sdr" }, 3)
  await P.runDue(deps(), { now: daqui(60), force: true })
  check("eco, fluxo e SDR não fecham", abertas().length === 1)
  await nossa("Oi Maria, aqui é o Leo", {}, 10)
  await P.runDue(deps(), { now: daqui(10.5), force: true })
  check("mensagem do celular sem autor: espera o eco se resolver", abertas().length === 1)
  await P.runDue(deps(), { now: daqui(13), force: true })
  check("pessoa respondeu pelo celular: fecha", abertas().length === 0 && pend()[0].closedReason === "pessoa_respondeu" && pend()[0].openKey === null, pend())

  await W.sdrWorld(undefined, [])
  await usa("escalar_humano", { reason: "pediu desconto" })
  await nossa("Oi!", { source: "crm_ui", sentBySource: "humano" }, 1)
  await P.onHumanOutbound(W.banco().prisma, "v1")
  check("pessoa respondeu pelo CRM: fecha na hora", pend().length === 1 && abertas().length === 0, pend())

  await W.sdrWorld(undefined, [])
  await usa("escalar_humano", { reason: "pediu desconto" })
  await W.banco().prisma.crmMessage.create({ data: { conversationId: "v1", userId: VESTO, fromMe: false, body: "oi?", timestamp: daqui(5) } })
  await nossa("Olá! No momento não podemos atender, retornaremos em breve.", {}, 5.02)
  await P.runDue(deps(), { now: daqui(30), force: true })
  check("ausência automática do WhatsApp Business não conta como pessoa", abertas().length === 1)
  await Promise.all([usa("escalar_humano", { reason: "a" }), usa("escalar_humano", { reason: "b" })])
  check("várias passagens: uma só aberta por conversa", pend().length === 1)

  await W.sdrWorld(undefined, [])
  await Promise.all([1, 2, 3].map(() => P.open(W.banco().prisma, { system: "sdr", conversation: conv(), reasonKey: "x", reason: "x" })))
  check("aberturas ao mesmo tempo: uma só", pend().length === 1, pend())
  W.banco().t("crmConversation")[0].status = "resolved"
  await P.runDue(deps(), { now: daqui(1), force: true })
  check("conversa encerrada fecha a pendência", abertas().length === 0 && pend()[0].closedReason === "conversa_encerrada")

  await W.sdrWorld(undefined, [])
  await usa("escalar_humano", { reason: "x" })
  await require("../src/lib/crmAiSdrVesto").releaseSdrForConversation(deps(), { conversationId: "v1", userId: VESTO }).catch(() => {})
  check("devolver ao SDR fecha", abertas().length === 0, pend())

  w = await W.sdrWorld(undefined, [{ ...SIMPLES, acao: { ...SIMPLES.acao, parar: false } }])
  await usa("acionar_regra", { regra: "quer_humano" })
  check("regra que continua atendendo não abre pendência", pend().length === 0, pend())
}

async function testAgenda() {
  const P2 = (toolName, out, args = {}) => P.afterSdrTool(W.banco().prisma, { conversation: conv(), toolName, args, out })
  await W.sdrWorld(undefined, [])
  await usa("avisar_leo", { text: "lead quer domingo 10h, fora da agenda" })
  check("pedido fora da agenda abre", abertas()[0]?.reasonKey === "fora_da_agenda", pend())
  await P2("criar_evento_call", { ok: false })
  check("agendamento que falhou não fecha", abertas().length === 1)
  await P2("criar_evento_call", { ok: true })
  check("horário confirmado fecha", abertas().length === 0 && pend()[0].closedReason === "call_agendada")
  await usa("escalar_humano", { reason: "quer desconto" })
  await P2("criar_evento_call", { ok: true })
  check("agendar não fecha outra promessa", abertas().length === 1)
  await usa("avisar_leo", { text: "só para saber" })
  check("aviso comum não muda nada", pend().length === 2 && abertas()[0].reasonKey === "escalar_humano")

  await W.sdrWorld(undefined, [])
  await P2("enviar_pacote_raul", { ok: false, error: "lead não confirmou" })
  check("Raul sem confirmação do lead não abre", pend().length === 0)
  await P2("enviar_pacote_raul", { ok: false, withinRaulHours: true })
  check("Raul: pacote que não saiu aparece", abertas()[0]?.reasonKey === "raul" && abertas()[0].alertIssue === "raul_nao_recebeu", pend())
  await P2("remarcar_evento_call", { ok: true })
  check("remarcar não cumpre a ligação do Raul", abertas().length === 1)

  // Caminho real: o WhatsApp recusa o envio ao Raul.
  const conexao = require("../src/lib/whatsappConnection")
  const antes = conexao.ensureWhatsAppConnected
  conexao.ensureWhatsAppConnected = async () => ({ connected: true, instanceName: "inst" })
  try {
    const w = await W.sdrWorld(undefined, [])
    await w.add(false, "sim, pode me ligar agora", new Date())
    const envia = () =>
      tools.executeSdrTool({ ...deps(), sendText: async () => { throw new Error("evolution 500") } }, { conversation: conv(), toolName: "enviar_pacote_raul", args: { confirmado: true, leadConfirmed: true, quoteConfirm: "sim, pode me ligar agora" }, state: {} })
    const erro = await envia().catch((e) => e)
    check("Raul fora do ar: o erro segue como antes", erro instanceof Error && /evolution 500/.test(erro.message), String(erro?.message || JSON.stringify(erro)))
    await envia().catch(() => {})
    const fila = W.banco().t("crmDelivery").filter((x) => x.kind === retry.KIND_ALERT)
    check("Raul fora do ar: pendência e 1 aviso ao Leo na fila", abertas()[0]?.alertIssue === "raul_nao_recebeu" && fila.length === 1 && /não chegou ao Raul/.test(fila[0].body), { p: pend(), fila })

    // Leo responde OK / NÃO ao pedido fora da agenda.
    const leo = require("../src/lib/crmAiSdrLeo")
    const cal = require("../src/lib/crmAiGoogleCalendar")
    const guarda = { ...cal }
    const { LEO_ALERT_PHONE } = leo
    const responde = async (texto, { link, falha, motivoAntes } = {}) => {
      await W.sdrWorld(undefined, [])
      cal.calendarConfigured = async () => Boolean(link)
      cal.createCallEvent = async () => ({ eventId: "e", meetLink: link })
      cal.offerFreeSlots = async () => ({ slots: [] })
      await usa("avisar_leo", { text: "lead quer domingo 10h, fora da agenda" })
      if (motivoAntes) await usa("escalar_humano", { reason: motivoAntes })
      const saiu = []
      const d = { ...deps(), sendText: async (_i, _n, t) => { if (falha) throw new Error("x"); saiu.push(t) } }
      const r = await leo.handleLeoInbound(d, { conversation: { id: "leo", userId: VESTO, remoteJid: `${LEO_ALERT_PHONE}@s.whatsapp.net`, contact: { phone: LEO_ALERT_PHONE } }, message: { body: texto, fromMe: false } })
      return { r, saiu }
    }
    let x = await responde("OK", { link: "https://meet/x" })
    check("Leo OK com link entregue: fecha", x.r.action === "OK" && x.saiu.length === 1 && abertas().length === 0, { x, p: pend() })
    x = await responde("OK")
    check("Leo OK sem link: continua, pedindo o link", x.saiu.length === 1 && /link do Meet/.test(abertas()[0]?.reason || ""), { x, p: pend() })
    x = await responde("OK", { link: "https://meet/x", falha: true })
    check("Leo OK mas o lead não recebeu: continua", /não chegou ao lead/.test(abertas()[0]?.reason || ""), pend())
    x = await responde("NÃO", { motivoAntes: "quer desconto" })
    await nossa(x.saiu[0], { sentBySource: "celular" }, 1)
    await P.runDue(deps(), { now: daqui(10), force: true })
    check("eco da resposta automática do Leo não passa por pessoa", x.saiu.length === 1 && abertas()[0]?.reasonKey === "escalar_humano", { x, p: pend() })
    Object.assign(cal, guarda)
  } finally {
    conexao.ensureWhatsAppConnected = antes
  }
}

async function testVolta() {
  const tabela = (t) => W.banco().t(t)
  await W.sdrWorld(undefined, [])
  await usa("escalar_humano", { reason: "x" })
  await P.closeIfAgentBack(W.banco().prisma, "v1")
  check("ligar a IA com ATENDIMENTO HUMANO aplicado não some com o lead", abertas().length === 1)

  const regra = W.clone(W.PLANO)
  regra.acao.lembretes.ativo = regra.acao.coletar.ativo = false
  regra.acao.aviso = "Aviso {{nome}}"
  let w = await W.agentWorld({ regra })
  await w.say("bora fechar", W.escala(), W.llm("x"))
  await P.closeIfAgentBack(w.prisma, w.conv.id)
  check("construtor ainda parado: ligar o interruptor não fecha", abertas().length === 1)
  const n = w.alertas.length
  await P.closeManually(w.prisma, { id: abertas()[0].id }, "u1")
  await engine.sweep(w.deps, { now: daqui(6), force: true })
  check("construtor: encerrar no painel para o re-alerta de SLA", w.alertas.length === n && !w.state().slaDueAt, w.alertas)

  await W.sdrWorld(undefined, [])
  await require("../src/lib/crmAiAgent").handoffToHuman(deps(), conv(), "limit_reached")
  tabela("crmConversation")[0].aiEnabled = false
  await require("../src/lib/crmAiScope").maybeAutoEnableAi(W.banco().prisma, { id: "ag", activationMode: "auto_all", activationConfig: { autoEnableOnMatch: true } }, conv())
  check("agente antigo voltou sozinho a atender: fecha", abertas().length === 0 && tabela("crmConversation")[0].aiEnabled === true, pend())

  await W.sdrWorld(undefined, [])
  await usa("escalar_humano", { reason: "x" })
  await nossa("Oi Maria, sou o Leo, vamos fechar?", { source: "import", sentBySource: "celular" }, 5)
  await P.runDue(deps(), { now: daqui(20), force: true })
  check("resposta do celular que chegou pela importação fecha", abertas().length === 0, pend())

  // Mais de 500 abertas: as mais novas também são conferidas.
  await W.sdrWorld(undefined, [])
  const { prisma } = W.banco()
  for (let i = 0; i < 505; i++) {
    tabela("crmConversation").push({ id: `m${i}`, userId: VESTO, status: "open", contactId: null })
    tabela("crmHumanPending").push({ id: `p${i}`, userId: VESTO, conversationId: `m${i}`, openKey: `m${i}`, status: "open", system: "sdr", reasonKey: "x", reason: "x", createdAt: new Date(Date.now() - MIN), updatedAt: new Date(Date.now() - (600 - i) * 1000) })
  }
  await prisma.crmMessage.create({ data: { conversationId: "m504", userId: VESTO, fromMe: true, body: "oi", source: "webhook", sentBySource: "humano", timestamp: new Date() } })
  await P.runDue(deps(), { force: true })
  await P.runDue(deps(), { now: daqui(1), force: true })
  check("mais de 500 abertas: a varredura chega nas mais novas", tabela("crmHumanPending").find((p) => p.id === "p504").status === "closed")
}

async function testLembretes() {
  await W.sdrWorld(undefined, [SIMPLES], LIGADO)
  await usa("acionar_regra", { regra: "quer_humano" })
  const p = abertas()[0]
  check("ligado: 1º lembrete no prazo", p && Math.abs(new Date(p.nextReminderAt) - daqui(30)) < 5000 && p.reason === "Quer falar com gente", p)
  const n0 = W.leo.length
  await P.runDue(deps(), { now: daqui(29) })
  check("antes do prazo não lembra", W.leo.length === n0)
  await Promise.all([P.runDue(deps(), { now: daqui(31) }), P.runDue(deps(), { now: daqui(31) })])
  check("dois laços juntos: 1 lembrete só", W.leo.length === n0 + 1 && /Lembrete 1 de 2/.test(W.leo.at(-1)) && W.leo.at(-1).includes("há 31 min") && W.leo.at(-1).includes("Maria"), W.leo)
  await P.runDue(deps(), { now: daqui(62) })
  await P.runDue(deps(), { now: daqui(600) })
  check("para no máximo configurado e segue aberta", W.leo.length === n0 + 2 && abertas().length === 1, W.leo)
  check("nenhum lembrete vai ao lead", W.sentSdr.length === 0, W.sentSdr)

  await W.sdrWorld(undefined, [SIMPLES], LIGADO)
  await usa("acionar_regra", { regra: "quer_humano" })
  const n1 = W.leo.length
  await nossa("já estou aqui", { sentBySource: "celular" }, 5)
  await P.runDue(deps(), { now: daqui(31) })
  check("pessoa respondeu antes: não lembra", W.leo.length === n1 && abertas().length === 0)

  await W.sdrWorld(undefined, [SIMPLES], LIGADO)
  await usa("acionar_regra", { regra: "quer_humano" })
  const n2 = W.leo.length
  await settings.saveVersion(W.banco().prisma, { overrides: { ...settings.currentOverrides(), "pendencia.lembrar": false }, note: "desliga", actorId: "a", actorName: "a" })
  await P.runDue(deps(), { now: daqui(31) })
  check("desligou no painel: os já marcados param", W.leo.length === n2 && abertas().length === 1)

  await W.sdrWorld(undefined, [W.ACEITOU], LIGADO)
  await usa("acionar_regra", { regra: "aceitou_comprar" })
  check("regra com lembretes próprios não ganha os gerais", abertas().length === 1 && !abertas()[0].nextReminderAt && W.banco().t("crmHandoffRun").length === 1, pend())
  await P.closeManually(W.banco().prisma, { id: abertas()[0].id, userId: VESTO }, "u")
  check("encerrar no painel para também os lembretes da regra", abertas().length === 0 && W.banco().t("crmHandoffRun")[0].status === "closed")

  await W.sdrWorld(undefined, [SIMPLES], { ...LIGADO, "pendencia.janelaInicio": 8, "pendencia.janelaFim": 23 })
  const noite = new Date("2026-12-16T02:00:00-03:00")
  const row = await P.open(W.banco().prisma, { system: "sdr", conversation: conv(), reasonKey: "x", reason: "x", now: noite })
  check("de madrugada: prazo e lembrete ficam para as 8h", new Date(row.nextReminderAt).toISOString() === "2026-12-16T11:00:00.000Z" && new Date(row.dueAt).toISOString() === "2026-12-16T11:00:00.000Z", row)
}

async function testConstrutor() {
  const regra = W.clone(W.PLANO)
  regra.acao.lembretes.ativo = false
  regra.acao.coletar.ativo = false
  regra.acao.aviso = "Aviso {{nome}}"
  let w = await W.agentWorld({ regra })
  await w.say("bora fechar", W.escala(), W.llm("x"))
  check("construtor: abre com o agente e o nome da regra", abertas().length === 1 && abertas()[0].system === "agente" && abertas()[0].agentId === w.agent.id && abertas()[0].reason === "Fechou o plano" && !abertas()[0].alertIssue, pend())
  check("construtor: prazo = re-alerta de SLA", Math.abs(new Date(abertas()[0].dueAt) - daqui(5)) < 5000, abertas())
  const antes = w.alertas.length
  await engine.sweep(w.deps, { now: daqui(6), force: true })
  check("construtor: SLA lembra e conta no painel", w.alertas.length === antes + 1 && abertas()[0].remindersSent === 1, { a: w.alertas, p: pend() })
  await engine.controlConversation(w.deps, { conversationId: w.conv.id, organizationId: "org_a", action: "assumir", actor: "u1" })
  check("construtor: só assumir não fecha", abertas().length === 1)
  await engine.controlConversation(w.deps, { conversationId: w.conv.id, organizationId: "org_a", action: "devolver", actor: "u1" })
  check("construtor: devolver ao agente fecha", abertas().length === 0)

  w = await W.agentWorld({ regra, mutate: (c) => (c.alertas.destinatarios = [{ nome: "Outro", telefone: "5511988880000", tipos: ["sla"] }]) })
  await w.say("bora fechar", W.escala(), W.llm("x"))
  check("construtor: ninguém cadastrado para o aviso aparece no painel", w.alertas.length === 0 && abertas()[0]?.alertIssue === "sem_destinatario", { p: pend(), a: w.alertas })

  w = await W.agentWorld({ status: "rascunho", regra })
  await w.say("bora fechar", W.escala(), W.llm("x"))
  check("agente só em rascunho não abre pendência", pend().length === 0, pend())
  const avisos = (sla, mut) => {
    const c = cfgLib.normalizeDraft({ humano: { gatilhos: [W.clone(regra)] }, alertas: { sla: { ativo: sla, minutos: 30, maxRealertas: 2 } } })
    mut?.(c.humano.gatilhos[0])
    return cfgLib.validateConfig(c, {}).warnings.map((x) => x.msg).filter((m) => /vácuo|ninguém é lembrado/.test(m))
  }
  check("construtor: combinação perigosa avisa", avisos(false).length === 1, avisos(false))
  check("construtor: com SLA ou lembrete o aviso some", !avisos(true).length && !avisos(false, (g) => (g.acao.lembretes = { ativo: true, minutos: [15], inicio: 8, fim: 23 })).length)
  check("construtor: promete retorno e continua, avisa", avisos(false, (g) => Object.assign(g.acao, { parar: false, mensagem: "Já te chamo!", mensagemForaHorario: "" })).length === 1)
}

async function testLegado() {
  await W.sdrWorld(undefined, [])
  const { handoffToHuman } = require("../src/lib/crmAiAgent")
  await handoffToHuman(deps(), conv(), "limit_reached")
  check("agente antigo: aparece, dizendo que ninguém foi avisado", abertas()[0]?.system === "legado" && abertas()[0].alertIssue === "sem_aviso" && /limite/.test(abertas()[0].reason), pend())
}

function testAvisosSdr() {
  const avisos = (regras, extra = {}) =>
    settings.warnings(settings.effectiveFrom({ "regras.passagem": sdrRules.normalizeRules(regras).value, ...extra })).filter((m) => /vácuo|ninguém é lembrado/.test(m))
  check("SDR: regra que para e não lembra avisa", avisos([SIMPLES]).length === 1 && avisos([SIMPLES])[0].includes("Quer falar com gente"), avisos([SIMPLES]))
  check("SDR: lembrete geral ou da regra tira o aviso", !avisos([SIMPLES], { "pendencia.lembrar": true }).length && !avisos([W.ACEITOU]).length)
  check("SDR: promete e continua avisa", avisos([{ ...SIMPLES, acao: { ...SIMPLES.acao, parar: false } }]).length === 1)
  check("SDR: sem regras, nenhum aviso novo", !avisos([]).length)
  check("janela invertida é recusada", !settings.validateOverrides({ "pendencia.janelaInicio": 20, "pendencia.janelaFim": 8 }).ok && settings.validateOverrides({ "pendencia.janelaInicio": 9, "pendencia.janelaFim": 18 }).ok)
}

async function testPainel() {
  await W.sdrWorld(undefined, [])
  const db = W.banco()
  await usa("escalar_humano", { reason: "pediu desconto" })
  await db.prisma.crmContact.create({ data: { id: "c2", userId: "outra", name: "Cliente de outra empresa" } })
  await db.prisma.crmConversation.create({ data: { id: "v2", userId: "outra", contactId: "c2" } })
  await P.open(db.prisma, { system: "agente", conversation: { id: "v2", userId: "outra", contactId: "c2" }, reasonKey: "x", reason: "x" })
  await retry.queueFailedAlert(db.prisma, { system: "sdr", conversation: conv(), text: "aviso com dados", error: "WhatsApp desconectado" })
  await retry.queueFailedAlert(db.prisma, { system: "sdr", conversation: { id: "v2", userId: "outra" }, text: "de outra", error: "x" })

  const rotas = {}
  const router = { get: (p, h) => (rotas[`GET ${p}`] = h), post: (p, h) => (rotas[`POST ${p}`] = h) }
  const users = (req) => ({ userId: { in: req.dataScope.userIds } })
  require("../src/routes/crmWaiting").mountWaitingRoutes(router, { prisma: db.prisma, scopeWhere: users, canMutate: (req, uid) => uid === req.user.sub || req.dataScope.isOwner })
  const chama = async (rota, { params = {}, sub = VESTO, ids = [VESTO], isOwner = true } = {}) => {
    const out = { status: 200 }
    const res = { status: (s) => ((out.status = s), res), json: (b) => ((out.body = b), res) }
    await rotas[rota]({ params, user: { sub }, dataScope: { userIds: ids, isOwner } }, res)
    return out
  }
  const lista = await chama("GET /waiting")
  check("painel: só a própria empresa", lista.body.total === 1 && lista.body.itens[0].nome === "Maria Souza" && lista.body.avisos.length === 1 && !JSON.stringify(lista.body).includes("outra"), lista.body)
  check("painel: aviso com falha mostra o motivo, sem o texto nem telefone", lista.body.avisos[0].erro === "WhatsApp desconectado" && !/aviso com dados|5511/.test(JSON.stringify(lista.body)), lista.body.avisos)
  const minha = abertas().find((p) => p.userId === VESTO)
  const alheia = abertas().find((p) => p.userId === "outra")
  check("não encerra a de outra empresa", (await chama("POST /waiting/:id/close", { params: { id: alheia.id } })).status === 404 && alheia.status === "open")
  check("colega sem permissão não encerra", (await chama("POST /waiting/:id/close", { params: { id: minha.id }, sub: "colega", isOwner: false })).status === 403)
  check("encerra e registra quem", (await chama("POST /waiting/:id/close", { params: { id: minha.id } })).body.ok && minha.status === "closed" && minha.closedBy === VESTO, minha)

  const d = db.t("crmDelivery").filter((x) => x.kind === retry.KIND_ALERT)
  const meu = d.find((x) => x.userId === VESTO)
  const rota = "POST /waiting/alerts/:id/:acao"
  check("aviso de outra empresa: 404; vendedor: 403", (await chama(rota, { params: { id: d.find((x) => x.userId === "outra").id, acao: "dismiss" } })).status === 404 && (await chama(rota, { params: { id: meu.id, acao: "retry" }, isOwner: false })).status === 403)
  meu.status = retry.STATUS.failed
  const n = W.leo.length
  await chama(rota, { params: { id: meu.id, acao: "retry" } })
  await retry.runDueAlertRetries(deps(), { now: daqui(0.1) })
  check("reenviar: vai ao responsável e sai da lista", W.leo.length === n + 1 && W.leo.at(-1).includes("aviso com dados") && !(await chama("GET /waiting")).body.avisos.length, W.leo)
  check("ação inventada: 404", (await chama(rota, { params: { id: meu.id, acao: "apagar" } })).status === 404)
}

async function testJuncaoEMetricas() {
  await W.sdrWorld(undefined, [])
  const { prisma } = W.banco()
  await usa("escalar_humano", { reason: "x" })
  check("métricas: devolve só a conta pedida", (await P.openConversationIds(prisma, VESTO)).join() === "v1" && !(await P.openConversationIds(prisma, "outra")).length)
  await P.moveConversation(prisma, "v1", "v9")
  check("contatos unificados: a pendência vai junto", abertas()[0].conversationId === "v9" && abertas()[0].openKey === "v9")
  check("banco sem a tabela: nada quebra", (await P.open({}, { system: "sdr", conversation: { id: "x" } })) === null && (await P.openConversationIds({}, "x")).length === 0)
  const falha = fakeSdr.createDb()
  const quebrado = new Proxy(falha.prisma, { get: (t, k) => (k === "crmHumanPending" ? { findMany: async () => { throw new Error("banco fora") } } : t[k]) })
  check("erro ao gravar não derruba o atendimento", (await P.open(quebrado, { system: "agente", conversation: { id: "x" }, reasonKey: "x", reason: "x" })) === null)
}

async function testTestar() {
  await W.sdrWorld(undefined, [SIMPLES])
  const { simulateSdrReply } = require("../src/lib/crmAiSdrSimulate")
  W.filaSdr([{ tools: [["acionar_regra", { regra: "quer_humano" }]] }])
  const out = await simulateSdrReply({ messages: [{ from: "lead", text: "oi" }, { from: "sdr", text: "Tudo bem? Me conta da loja" }, { from: "lead", text: "quero falar com alguém" }], overrides: { "regras.passagem": sdrRules.normalizeRules([SIMPLES]).value } })
  check("Testar aciona a regra e não abre pendência", out.toolsCalled.includes("acionar_regra") && pend().length === 0, out)
  check("ferramentas do construtor carregam", typeof agTools.handoffText === "function")
}

;(async () => {
  for (const f of [testAbreFecha, testAgenda, testVolta, testLembretes, testConstrutor, testLegado, testAvisosSdr, testPainel, testJuncaoEMetricas, testTestar]) {
    try {
      await f()
    } catch (err) {
      check(`${f.name} rodou até o fim`, false, err.stack)
    }
  }
  done()
})()

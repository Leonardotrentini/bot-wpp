/**
 * Fase 3 — regras de passagem editáveis, no SDR Vesto v2 e no construtor de agentes.
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada é gravado nem enviado de verdade.
 *
 * Uso: node scripts/test-regras-passagem.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-regras"
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000"

const fakeSdr = require("./lib/fakePrismaSdr")
const fakeAg = require("./lib/fakePrismaAgents")
const { check, done } = fakeAg.makeChecker("Regras de passagem (SDR e construtor)")

// ── modelo falso do SDR (trocado antes de carregar o módulo) ──
let sdrQueue = []
const sdrCalls = []
const anthropic = require("../src/lib/crmAiAnthropic")
for (const k of Object.keys(anthropic)) {
  if (/^call/.test(k)) {
    anthropic[k] = async (opts) => {
      sdrCalls.push(opts)
      const next = sdrQueue.shift() || { text: "Certo!" }
      if (next.during) await next.during()
      return {
        content: next.text || "",
        text: next.text || "",
        toolCalls: (next.tools || []).map(([name, args], i) => ({ id: `t${i}`, function: { name, arguments: JSON.stringify(args) } })),
        rawContent: [],
        stopReason: "end_turn",
        costUsd: 0,
        model: "falso",
      }
    }
  }
}
const sentSdr = []
const leo = []
let leoOk = true
require("../src/lib/leadAlert").sendAlertToLeo = async (_d, { text }) => {
  if (!leoOk) return { ok: false, error: "fora do ar" }
  leo.push(text)
  return { ok: true }
}
let db
require("../src/lib/mcpScheduledSend").sendCrmTextBurst = async (_d, { conversationId, userId, parts }) => {
  for (const body of parts) {
    sentSdr.push(body)
    await db.prisma.crmMessage.create({ data: { conversationId, userId, fromMe: true, type: "text", body, source: "sdr", sentBySource: "sdr", timestamp: new Date() } })
  }
  return { ok: true, sentParts: parts.length, isActive: true }
}

const R = require("../src/lib/handoffRules")
const runs = require("../src/lib/handoffRuns")
const settings = require("../src/lib/crmAiSdrSettings")
const sdrRules = require("../src/lib/crmAiSdrRules")
const tools = require("../src/lib/crmAiSdrTools")
const sdr = require("../src/lib/crmAiSdrVesto")
const cfg = require("../src/lib/crmAiSdrConfig")
const { simulateSdrReply } = require("../src/lib/crmAiSdrSimulate")

const sp = (s) => new Date(`2026-12-${s}:00-03:00`)

/** A regra da prova final, como ela seria escrita no painel. */
const ACEITOU = {
  key: "aceitou_comprar",
  nome: "Aceitou comprar",
  descricao: "O lead aceitou a consultoria depois de saber o preço: pede o link, diz que fecha ou escolhe quando começar.",
  naoDispara: ["Sim, me explica", "Sim, e quanto custa", "como paga?", "vou analisar"],
  condicao: { tipo: "texto_enviado", valores: ["497"] },
  dados: [{ chave: "inicio", nome: "Quando quer começar" }],
  substitui: ["interesse_consultoria"],
  acao: {
    tags: ["CONSULTORIA"],
    etapaNome: "Consultoria (downsell)",
    mensagem: "Perfeito! Vou gerar teu link e já te mando por aqui 🙂 Fica melhor Pix ou cartão?",
    aviso:
      "💰 GERAR LINK: consultoria R$497\n👤 {{nome}}\n🏬 {{loja}}\n📱 {{whatsapp}}\n💳 Pagamento: {{pagamento}}\n📅 Início: {{inicio}}\n💬 \"{{frase_lead}}\"\n🔗 {{link}}",
    coletar: { ativo: true, chave: "pagamento", nome: "Pagamento", opcoes: ["Pix", "Cartão|crédito|débito|parcelado"] },
    lembretes: { ativo: true, minutos: [15, 60], inicio: 8, fim: 23 },
  },
}
const clone = (x) => JSON.parse(JSON.stringify(x))
const overridesCom = (regras) => ({ ...settings.currentOverrides(), "regras.passagem": sdrRules.normalizeRules(regras).value })

function testContas() {
  for (const [body, alvo, quer] of [
    ["São R$ 497 em 3x", "497", true],
    ["fica R$497,00", "R$ 497", true],
    ["custa 1497", "497", false],
    ["custa R$ 1.497", "497", false],
    ["são 4970", "497", false],
    ["497.000 seguidores", "497", false],
    ["497.", "497", true],
    ["Falo da Consultoria já", "consultoria", true],
  ])
    check(`texto enviado: "${body}" x "${alvo}" = ${quer}`, R.contemTexto(body, alvo) === quer)
  const c = ACEITOU.acao.coletar
  for (const [fala, quer] of [
    ["pix", "Pix"],
    ["No crédito msm", "Cartão"],
    ["Cartao", "Cartão"],
    ["pix ou cartão tanto faz", "pix ou cartão tanto faz"],
    ["não tenho pix", "não tenho pix"],
    ["quanto tempo demora?", null],
    ["pixel é pago?", null],
    ["", null],
  ])
    check(`coleta: "${fala}" → ${quer}`, R.valorColetado(c, fala) === quer, R.valorColetado(c, fala))
  check("sem opções, vale a frase do lead", R.valorColetado({ opcoes: [] }, "rua das flores 10") === "rua das flores 10")
  const prev = (d) => R.previsaoLembretes({ acao: ACEITOU.acao }, d).join(" | ")
  check("de dia: 15 min e 1 h", prev(sp("15T14:00")) === "15/12 14:15 | 15/12 15:00", prev(sp("15T14:00")))
  check("aviso às 2h: lembretes começam às 8h", prev(sp("15T02:00")) === "15/12 08:00 | 15/12 08:45", prev(sp("15T02:00")))
  check("aviso às 22h50: lembretes ficam para as 8h", prev(sp("15T22:50")) === "16/12 08:00 | 16/12 08:45", prev(sp("15T22:50")))
  check("aviso às 22h30: o 1º sai, o 2º espera as 8h", prev(sp("15T22:30")) === "15/12 22:45 | 16/12 08:00", prev(sp("15T22:30")))
  check("'não informado' não vira dado", R.lerDados({ dados: [{ chave: "inicio" }], acao: {} }, { inicio: "Não informado" }).inicio === "")
}

function testValidacao() {
  const erro = (mut) => {
    const r = clone(ACEITOU)
    mut(r)
    return sdrRules.normalizeRules([r]).error || ""
  }
  check("regra da prova final é válida", !sdrRules.normalizeRules([ACEITOU]).error, sdrRules.normalizeRules([ACEITOU]).error)
  check("variável que não existe no aviso é recusada", /\{\{pagameto\}\}/.test(erro((r) => (r.acao.aviso = "{{pagameto}}"))))
  check("condição sem valor é recusada", /precisa ter sido enviado/.test(erro((r) => (r.condicao.valores = [""]))))
  check("coletar e continuar atendendo não combinam", /parar/.test(erro((r) => (r.acao.parar = false))))
  check("coletar sem pergunta ao lead é recusado", /pergunta/.test(erro((r) => (r.acao.mensagem = ""))))
  check("lembrete acima de 48 h é recusado", /48 horas/.test(erro((r) => (r.acao.lembretes.minutos = [9999]))))
  check("nome de dado do sistema é recusado", /já é preenchido/.test(erro((r) => (r.dados[0].chave = "telefone"))))
  check("campo inventado é recusado (telefone de aviso não entra aqui)", /desconhecido: acao.telefone/.test(erro((r) => (r.acao.telefone = "5511999990000"))))
  check("chave repetida é recusada", /repetida/.test(sdrRules.normalizeRules([ACEITOU, ACEITOU]).error || ""))
  const n = sdrRules.normalizeRules([ACEITOU]).value
  check("salvar de novo não acusa mudança", JSON.stringify(sdrRules.normalizeRules(n).value) === JSON.stringify(n))
}

async function testNeutro() {
  const codigo = Object.keys(tools.TOOL_DEFS).length
  check("sem regra: mesma quantidade de ferramentas do código", tools.buildSdrTools().length === codigo)
  check("sem regra: nenhum texto a mais no prompt", sdrRules.rulesPrompt() === "")
  await settings.runWith(overridesCom([{ ...ACEITOU, ativo: false }]), async () => {
    check("regra desligada: nada muda", tools.buildSdrTools().length === codigo && sdrRules.rulesPrompt() === "")
  })
  await settings.runWith(overridesCom([ACEITOU]), async () => {
    const list = tools.buildSdrTools()
    const names = list.map((t) => t.function.name)
    const p = sdrRules.rulesPrompt()
    check("regra ligada: entra acionar_regra e sai a que ela substitui", names.includes("acionar_regra") && !names.includes("interesse_consultoria") && names.includes("escalar_humano"), names)
    check("prompt leva o que não dispara e a condição", p.includes("vou analisar") && p.includes('"497"') && p.includes("interesse_consultoria não existe mais"), p)
    const props = list.find((t) => t.function.name === "acionar_regra").function.parameters.properties
    check("ferramenta pede os dados da regra", props.inicio && props.pagamento && props.loja && props.regra.enum.join() === "aceitou_comprar", props)
  })
}

/** Faz passar 1 minuto (o agente espera o lead parar de digitar antes de responder). */
function passaUmMinuto() {
  const volta = (o, k) => o[k] && (o[k] = new Date(new Date(o[k]).getTime() - 60000))
  for (const m of db.t("crmMessage")) ["timestamp", "createdAt"].forEach((k) => volta(m, k))
  for (const r of db.t("crmHandoffRun")) volta(r, "createdAt")
}

// ───────────────────────── SDR ponta a ponta ─────────────────────────
const VESTO = cfg.VESTO_USER_ID
let deps
async function sdrWorld(historico = ["São 3 calls, fica R$ 497 em até 3x. Faz sentido?"], regras = [ACEITOU], extras = {}) {
  db = fakeSdr.createDb()
  deps = { prisma: db.prisma, io: null }
  await settings.refresh(db.prisma)
  sentSdr.length = leo.length = sdrCalls.length = 0
  sdrQueue = []
  leoOk = true
  if (regras.length) await settings.saveVersion(db.prisma, { overrides: { ...overridesCom(regras), ...extras }, note: "teste", actorId: "a", actorName: "a" })
  await db.prisma.crmKanbanStage.create({ data: { id: "st_cons", userId: VESTO, name: "Consultoria (downsell)", sortOrder: 1 } })
  await db.prisma.crmContact.create({ data: { id: "c1", userId: VESTO, name: "Maria Souza", phone: "5511999990001", remoteJid: "5511999990001@s.whatsapp.net", customFields: { loja: "Loja da Maria" } } })
  await db.prisma.crmConversation.create({ data: { id: "v1", userId: VESTO, contactId: "c1", remoteJid: "5511999990001@s.whatsapp.net", aiEnabled: true } })
  let t = Date.now() - 3600000
  const add = (fromMe, body, at) =>
    db.prisma.crmMessage.create({ data: { conversationId: "v1", userId: VESTO, fromMe, type: "text", body, source: fromMe ? "sdr" : "webhook", sentBySource: fromMe ? "sdr" : null, timestamp: at, createdAt: at } })
  await add(false, "Oi, tenho loja de roupa", new Date(t))
  for (const h of historico) await add(true, h, new Date((t += 60000)))
  const say = async (body, ...replies) => {
    sdrQueue = replies
    const message = await add(false, body, new Date())
    const conversation = await db.prisma.crmConversation.findUnique({ where: { id: "v1" } })
    const out = await sdr.maybeReplyWithSdr(deps, { conversation, message })
    const d = db.t("crmDelivery").find((x) => x.status === "pending" && x.kind !== "alert_retry")
    if (d) {
      passaUmMinuto()
      await sdr.materializeSdrDelivery(deps, { ...d })
    }
    return out
  }
  return { say, add, run: () => db.t("crmHandoffRun")[0] }
}
const aciona = (args = {}) => ({ tools: [["acionar_regra", { regra: "aceitou_comprar", motivo: "aceitou", resumo: "quer a consultoria", ...args }]] })
const MSG = ACEITOU.acao.mensagem

async function testSdr() {
  let w = await sdrWorld()
  const out = await w.say("pode mandar o link", aciona())
  check("SDR 'pode mandar o link': mensagem nova ao lead", sentSdr.length === 1 && sentSdr[0] === MSG, { sentSdr, out })
  check(
    "SDR: 1 aviso, com o modelo da regra",
    leo.length === 1 && leo[0].startsWith("💰 GERAR LINK: consultoria R$497") && ["Maria Souza", "Loja da Maria", "5511999990001", "pode mandar o link", "v1"].every((x) => leo[0].includes(x)),
    leo,
  )
  check("SDR: linha sem dado some do aviso", !!leo[0] && !leo[0].includes("Pagamento:") && !leo[0].includes("Início:"), leo[0])
  const tags = db.t("crmContactTag").map((x) => db.t("crmTag").find((t) => t.id === x.tagId)?.name)
  check("SDR: tags, etapa e parada", tags.includes("CONSULTORIA") && tags.includes("ATENDIMENTO HUMANO") && db.t("crmConversation")[0].kanbanStageId === "st_cons" && db.t("crmAiSdrState")[0]?.enabled === false, tags)
  if (!w.run()) return
  await w.say("quanto tempo demora?", { text: "NÃO PODE SAIR" })
  check("SDR parado: outra pergunta não é respondida nem repassada", sentSdr.length === 1 && leo.length === 1, { sentSdr, leo })
  await w.say("vai no cartão", { text: "NÃO PODE SAIR" })
  check("SDR: coleta o cartão e repassa, sem responder o lead", sentSdr.length === 1 && leo.length === 2 && leo[1].includes("Pagamento = Cartão") && leo[1].includes("vai no cartão"), leo)
  await w.say("pix", { text: "NÃO PODE SAIR" })
  check("SDR: dado repassado uma vez só", leo.length === 2, leo)

  const l1 = new Date(w.run().nextReminderAt)
  await runs.runDueReminders(deps, { now: new Date(l1.getTime() - 1000) })
  check("lembrete não sai antes da hora", leo.length === 2)
  await Promise.all([runs.runDueReminders(deps, { now: l1 }), runs.runDueReminders(deps, { now: l1 })])
  check("1º lembrete sai uma vez, já com o pagamento", leo.length === 3 && /Lembrete 1 de 2/.test(leo[2]) && leo[2].includes("Pagamento: Cartão"), leo.slice(2))
  const l2 = new Date(w.run().nextReminderAt)
  await runs.runDueReminders(deps, { now: l2 })
  await runs.runDueReminders(deps, { now: new Date(l2.getTime() + 86400000) })
  check("2º lembrete sai e depois acaba", leo.length === 4 && /Lembrete 2 de 2/.test(leo[3]) && !w.run().nextReminderAt, leo.slice(3))

  w = await sdrWorld()
  await w.say("pode mandar o link", aciona())
  const nossa = (body, sentBySource, ms) =>
    db.prisma.crmMessage.create({ data: { conversationId: "v1", userId: VESTO, fromMe: true, type: "text", body, source: "webhook", sentBySource, timestamp: new Date(Date.now() + ms) } })
  await nossa(MSG, null, 1000)
  check("eco da própria mensagem não conta como pessoa", !(await runs.personAnswered(db.prisma, w.run())))
  await nossa("Oi Maria, segue o link", "celular", 2000)
  await runs.runDueReminders(deps, { now: new Date(w.run().nextReminderAt) })
  check("pessoa respondeu: lembretes param", leo.length === 1 && w.run().status === "closed" && w.run().openKey === null, w.run())

  w = await sdrWorld()
  await w.say("janeiro dá certo", aciona({ inicio: "janeiro", pagamento: "não informado" }))
  check("SDR 'janeiro dá certo': aviso com início em janeiro", leo.length === 1 && leo[0].includes("Início: janeiro") && !leo[0].includes("Pagamento:") && sentSdr[0] === MSG, leo)

  w = await sdrWorld()
  await w.say("fechado, faço no pix", aciona())
  check("pagamento dito na mesma fala já sai no aviso", leo.length === 1 && leo[0].includes("Pagamento: Pix") && w.run().collectStatus === "done", leo)

  w = await sdrWorld(["Existe um caminho de consultoria. Quer que eu explique?"])
  await w.say("sim, quero", aciona(), { text: "São 3 calls" })
  check("antes do preço a regra é recusada no código", leo.length === 0 && sentSdr.join().includes("São 3 calls") && !w.run() && !db.t("crmAiSdrState").some((s) => s.enabled === false), { leo, sentSdr })
  check("recusa fica registrada", db.t("crmAiSdrEvent").some((e) => e.type === "rule_refused"))

  w = await sdrWorld()
  await w.say("pode mandar o link", { tools: [["escalar_humano", { reason: "aceitou" }], ["avisar_leo", { message: "aceitou" }], aciona().tools[0], aciona().tools[0]] })
  check("várias ferramentas para o mesmo evento: 1 aviso e 1 mensagem", leo.length === 1 && sentSdr.length === 1 && leo[0].startsWith("💰"), { leo, sentSdr })
  await tools.executeSdrTool(deps, { conversation: db.t("crmConversation")[0], toolName: "acionar_regra", args: { regra: "aceitou_comprar" } })
  check("mesma regra de novo com o evento aberto: sem aviso", leo.length === 1, leo)

  w = await sdrWorld()
  const r = aciona()
  r.during = async () => {
    await new Promise((res) => setTimeout(res, 15))
    await w.add(false, "pix", new Date())
  }
  await w.say("pode mandar o link", r)
  check("lead mandou 'pix' durante a geração: a mensagem sai e o dado chega à pessoa", sentSdr.join() === MSG && leo.some((t) => /Pagamento(:| =) Pix/.test(t)), { sentSdr, leo })

  w = await sdrWorld()
  leoOk = false
  await w.say("pode mandar o link", aciona())
  check("aviso que falha entra na fila de reenvio", db.t("crmDelivery").some((d) => JSON.stringify(d).includes("GERAR LINK") && d.kind === "alert_retry"), db.t("crmDelivery"))

  const continua = { key: "desconto", nome: "Pediu desconto", descricao: "pediu desconto", acao: { parar: false, mensagem: "Vou ver com o Leo 🙂" } }
  const pede = { tools: [["acionar_regra", { regra: "desconto", motivo: "x", resumo: "y" }]] }
  w = await sdrWorld(undefined, [continua])
  await w.say("faz desconto?", pede)
  check("regra que continua: avisa e não para", leo.length === 1 && sentSdr.join() === "Vou ver com o Leo 🙂" && !db.t("crmAiSdrState").some((s) => s.enabled === false), { leo, sentSdr })
  await w.say("e aí, tem desconto?", pede, { text: "Já pedi, te aviso!" })
  check("regra que continua: não avisa duas vezes e responde o lead", leo.length === 1 && (sentSdr[1] || "").startsWith("Já pedi, te aviso!"), { leo, sentSdr })

  w = await sdrWorld(undefined, [{ ...clone(ACEITOU), acao: { ...clone(ACEITOU.acao), etapaNome: "Etapa Errada" } }])
  await w.say("pode mandar o link", aciona())
  check("etapa inexistente: avisa quem recebe e não cria etapa", !!leo[0]?.includes('"Etapa Errada"') && !db.t("crmKanbanStage").some((s) => s.name === "Etapa Errada"), leo)

  w = await sdrWorld(undefined, [])
  await w.say("quero sim", { tools: [["interesse_consultoria", { summary: "quer" }]] })
  check("sem regra: passagem da consultoria igual à de hoje", sentSdr[0] === settings.get()["mensagens.downsellLead"] && leo.length === 1 && !db.t("crmHandoffRun").length, { sentSdr, leo })
  check("sem regra: o modelo não recebe nada das regras", !JSON.stringify(sdrCalls).includes("acionar_regra") && !JSON.stringify(sdrCalls).includes("REGRAS DE PASSAGEM"))
}

/** O lead já disse Pix ou cartão ao aceitar: a pergunta não se repete. */
async function testJaInformado() {
  const JA = "Perfeito! Vou gerar teu link no {{pagamento}} e já te mando por aqui 🙂"
  const regra = clone(ACEITOU)
  regra.acao.coletar.mensagemJaInformado = JA
  const n = sdrRules.normalizeRules([regra]).value
  const plano = (r, args, fraseLead, now = sp("15T14:00")) =>
    settings.runWith({ "regras.passagem": r }, () => sdrRules.planRule({ args: { regra: "aceitou_comprar", ...args }, fraseLead, enviados: ["Fica R$497"], now }))
  const dito = plano(n, { pagamento: "pix" }, "janeiro dá certo, pode ser no pix")
  check("já disse Pix: mensagem sem a pergunta, aviso com Pix", dito.mensagem === JA.replace("{{pagamento}}", "Pix") && dito.aviso.includes("Pagamento: Pix"), dito)
  check("o modelo esqueceu o dado, mas a frase tem: mesma coisa", plano(n, {}, "fechado, no crédito").mensagem.includes("no Cartão"))
  check("não disse: pergunta como antes", plano(n, {}, "pode mandar o link").mensagem === MSG)
  check("citou as duas formas: ainda pergunta", plano(n, {}, "pix ou cartão, tanto faz").mensagem === MSG)
  check("campo vazio: igual a antes", plano(sdrRules.normalizeRules([ACEITOU]).value, { pagamento: "Pix" }, "no pix").mensagem === MSG)
  const antiga = clone(n)
  delete antiga[0].acao.coletar.mensagemJaInformado
  check("regra salva antes deste campo continua funcionando", plano(antiga, { pagamento: "Pix" }, "no pix").mensagem === MSG)
  const fora = clone(n)
  fora[0].acao.mensagemForaHorario = "Amanhã {{quando}}. Pix ou cartão?"
  check("de madrugada também não repete a pergunta", plano(fora, { pagamento: "Pix" }, "no pix", sp("15T02:00")).mensagem.includes("no Pix"))
  const ruim = clone(regra)
  ruim.acao.coletar.mensagemJaInformado = "{{xx}}"
  check("variável que não existe é recusada", /\{\{xx\}\}/.test(sdrRules.normalizeRules([ruim]).error || ""))
  check("prévia mostra a mensagem com o exemplo", sdrRules.previewRule(regra).mensagemJaInformado === JA.replace("{{pagamento}}", "Pix"), sdrRules.previewRule(regra))

  const w = await sdrWorld(undefined, [regra])
  await w.say("janeiro dá certo, pode ser no pix", aciona({ pagamento: "Pix", inicio: "janeiro" }))
  check("no atendimento: 1 mensagem sem pergunta e 1 aviso", sentSdr.length === 1 && sentSdr[0].includes("no Pix") && !sentSdr[0].includes("?") && leo.length === 1 && leo[0].includes("Pix"), { sentSdr, leo })

  const p = clone(PLANO)
  p.acao.coletar.mensagemJaInformado = "Fechado! Já gero no {{forma}}."
  const a = await agentWorld({ regra: p })
  await a.say("bora fechar no boleto", escala({ forma: "Boleto" }), llm("ignorado"))
  check("construtor: já disse a forma, não pergunta de novo", a.sent.length === 1 && a.sent[0] === "Fechado! Já gero no Boleto." && a.alertas[0]?.text.includes("Forma: Boleto"), { s: a.sent, a: a.alertas })
}

async function testSdrTestar() {
  db = fakeSdr.createDb()
  await settings.refresh(db.prisma)
  sdrQueue = [aciona(), aciona(), aciona()]
  const out = await simulateSdrReply({
    messages: [
      { from: "lead", text: "oi" },
      { from: "sdr", text: "Fica R$ 497" },
      { from: "lead", text: "pode mandar o link" },
    ],
    overrides: overridesCom([ACEITOU]),
  })
  const dump = JSON.stringify(out)
  check("Testar: mostra a mensagem, o aviso e os lembretes", dump.includes(MSG) && dump.includes("GERAR LINK") && dump.includes("lembretes em"), out)
  check("Testar não abre acionamento de verdade", !db.t("crmHandoffRun").length)
  const p = sdrRules.previewRule(ACEITOU)
  check("prévia da regra", p.aviso?.startsWith("💰 GERAR LINK") && p.mensagem === MSG && p.lembretes.length === 2 && p.avisoColeta.includes("Pix"), p)
  check("prévia de regra inválida diz o erro", /variável/i.test(sdrRules.previewRule({ ...ACEITOU, acao: { ...ACEITOU.acao, aviso: "{{xx}}" } }).error || ""))
}

// ───────────────────────── construtor de agentes ─────────────────────────
const { encryptApiKey } = require("../src/lib/crmAiCredentials")
const cfgLib = require("../src/lib/agents/config")
const store = require("../src/lib/agents/store")
const engine = require("../src/lib/agents/engine")
const { handoffText } = require("../src/lib/agents/tools")
const ORG = "org_a"
const USER = "u1"
const PHONE = "5511999990001"
const DONO = "5511988887777"

/** Outra oferta, inventada: prova que nada está preso à consultoria. */
const PLANO = {
  key: "fechou_plano",
  ativo: true,
  nome: "Fechou o plano",
  descricao: "O lead aceitou o Plano Vitrine.",
  palavras: [],
  naoDispara: ["quanto custa?"],
  condicao: { tipo: "texto_enviado", valores: ["R$ 89"] },
  dados: [{ chave: "cidade", nome: "Cidade" }],
  acao: {
    tags: ["PLANO"],
    etapaId: null,
    estagio: null,
    alertaTipo: "humano",
    parar: true,
    mensagem: "Fechado! Prefere boleto ou Pix?",
    mensagemForaHorario: "Fechado! O time volta {{quando}}. Prefere boleto ou Pix?",
    aviso: "🛍️ PLANO VITRINE\n{{nome}} {{telefone}}\nCidade: {{cidade}}\nForma: {{forma}}\n\"{{frase_lead}}\"\n{{link}}",
    coletar: { ativo: true, chave: "forma", nome: "Forma", opcoes: ["Boleto", "Pix"], aviso: "Forma de {{nome}}: {{valor}}" },
    lembretes: { ativo: true, minutos: [15, 60], inicio: 0, fim: 24 },
  },
}
const base = { usage: { input_tokens: 1, output_tokens: 1 }, model: "claude-sonnet-5-5" }
const llm = (t) => ({ ...base, content: [{ type: "text", text: t }], stop_reason: "end_turn" })
const escala = (extra = {}) => ({
  ...base,
  content: [{ type: "tool_use", id: `t${Math.random()}`, name: "escalar_humano", input: { gatilho: "fechou_plano", motivo: "aceitou", resumo: "quer o plano", ...extra } }],
  stop_reason: "tool_use",
})

async function agentWorld({ status = "auto", regra = PLANO, enviado = "O Plano Vitrine sai por R$89 por mês", mutate = null } = {}) {
  db = fakeAg.createDb({
    organizationMember: [{ id: "m1", organizationId: ORG, userId: USER, role: "OWNER" }],
    organizationAgentKeys: [{ id: "k1", organizationId: ORG, anthropicKeyEnc: encryptApiKey("sk-ant-api03-TESTE-abcd"), anthropicLast4: "abcd", budgetAction: "pausar" }],
  })
  const { prisma } = db
  const agent = await store.createAgent(prisma, { organizationId: ORG, ownerUserId: USER, name: "Ana", templateKey: "atacado_moda", actor: USER })
  const c = cfgLib.normalizeDraft(agent.draftConfig)
  c.identidade.empresa = "Loja X"
  c.escopo.contas = [USER]
  c.escopo.piloto = { ativo: true, telefones: [PHONE] }
  c.alertas.destinatarios = [{ nome: "Dono", telefone: DONO, tipos: ["*"] }]
  c.alertas.instanciaUserId = USER
  c.alertas.sla = { ativo: true, minutos: 5, maxRealertas: 3 }
  c.mensagens.abertura.ativo = false
  c.midia.audio.ativo = c.midia.imagem.ativo = false
  for (const d of Object.keys(c.equipe.horarios)) c.equipe.horarios[d] = { ativo: true, inicio: "00:00", fim: "23:59" }
  c.humano.gatilhos = [clone(regra)]
  mutate?.(c)
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG, config: c, actor: USER })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG, actor: USER })
  await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG, status, actor: USER })
  store.invalidate()
  const w = { prisma, agent, sent: [], alertas: [], queue: [], pedidos: [] }
  w.deps = {
    prisma,
    io: null,
    noTyping: true,
    fetchImpl: async (_url, init) => {
      w.pedidos.push(String(init?.body || ""))
      return { ok: true, status: 200, json: async () => w.queue.shift() || llm("Certo!") }
    },
    sendCrmTextMessage: async (_d, { userId, conversationId, body, source }) => {
      w.sent.push(body)
      await prisma.crmMessage.create({ data: { userId, conversationId, messageId: `o${w.sent.length}`, fromMe: true, type: "text", body, source, sentBySource: "agente_ia", timestamp: new Date() } })
      return { ok: true }
    },
    sendText: async (_i, number, text) => {
      w.alertas.push({ number, text })
      return { key: { id: "x" } }
    },
    ensureWhatsAppConnected: async () => ({ connected: true, instanceName: "inst" }),
  }
  const contact = await prisma.crmContact.create({ data: { userId: USER, remoteJid: `${PHONE}@s.whatsapp.net`, phone: PHONE, name: "Joana" } })
  w.conv = await prisma.crmConversation.create({ data: { userId: USER, contactId: contact.id, remoteJid: `${PHONE}@s.whatsapp.net`, kanbanStageId: null, createdAt: new Date() } })
  await prisma.crmMessage.create({ data: { userId: USER, conversationId: w.conv.id, messageId: "o0", fromMe: true, type: "text", body: enviado, source: "ai", sentBySource: "agente_ia", timestamp: new Date(Date.now() - 600000) } })
  w.say = async (body, ...replies) => {
    const message = await prisma.crmMessage.create({ data: { userId: USER, conversationId: w.conv.id, messageId: `i${Math.random()}`, fromMe: false, type: "text", body, source: "webhook", timestamp: new Date() } })
    await engine.onInbound(w.deps, { conversation: w.conv, message, rand: () => 0.5 })
    const d = db.t("crmDelivery").find((x) => x.kind === "agent" && x.status === "pending")
    if (!d) return
    w.queue.push(...replies)
    passaUmMinuto()
    await engine.materializeDelivery(w.deps, d, { now: new Date(), rand: () => 0.5 })
  }
  w.run = () => db.t("crmHandoffRun")[0]
  w.state = () => db.t("crmAiAgentConvState").find((x) => x.conversationId === w.conv.id)
  return w
}

async function testConstrutor() {
  let w = await agentWorld()
  await w.say("bora fechar", escala({ cidade: "Curitiba" }), llm("ignorado"))
  const a0 = w.alertas[0]
  check(
    "construtor: mensagem da regra e 1 aviso com o modelo dela",
    w.sent.join() === "Fechado! Prefere boleto ou Pix?" && w.alertas.length === 1 && a0.number === DONO && a0.text.startsWith("🛍️ PLANO VITRINE") && a0.text.includes("Cidade: Curitiba") && a0.text.includes("bora fechar") && !a0.text.includes("Forma:"),
    { s: w.sent, a: w.alertas },
  )
  check("construtor: com lembretes próprios, o SLA geral não duplica", Boolean(w.state()?.humanSince) && !w.state().slaDueAt, w.state())
  await w.say("boleto")
  check("construtor: coleta a forma e repassa com o texto próprio", w.alertas.length === 2 && w.alertas[1].text === "Forma de Joana: Boleto" && w.sent.length === 1, w.alertas)
  await runs.runDueReminders(w.deps, { now: new Date(w.run().nextReminderAt) })
  check("construtor: lembrete com o dado coletado", w.alertas.length === 3 && /Lembrete 1 de 2/.test(w.alertas[2].text) && w.alertas[2].text.includes("Forma: Boleto"), w.alertas.slice(2))
  await engine.controlConversation(w.deps, { conversationId: w.conv.id, organizationId: ORG, action: "devolver", actor: USER })
  check("construtor: devolver ao agente encerra os lembretes", w.run().status === "closed" && !w.run().nextReminderAt, w.run())

  w = await agentWorld({ enviado: "Temos o Plano Vitrine" })
  await w.say("quero", escala(), llm("Ele custa R$ 89."))
  check("construtor: antes do preço a regra é recusada", w.alertas.length === 0 && w.sent.join() === "Ele custa R$ 89." && !w.state().humanSince, w.sent)

  w = await agentWorld({ status: "rascunho" })
  await w.say("bora fechar", escala(), llm("x"))
  const d = db.t("crmAiAgentDraftReply")[0]
  check("construtor em modo sugestão: nada é avisado antes de aprovar", w.alertas.length === 0 && d?.text === "Fechado! Prefere boleto ou Pix?" && !w.run(), d)
  if (d) await engine.approveDraft(w.deps, { draftId: d.id, organizationId: ORG, actor: USER })
  check("construtor em modo sugestão: aprovou, avisa uma vez", w.alertas.length === 1 && w.sent.length === 1 && w.run()?.status === "open", w.alertas)

  const c = cfgLib.normalizeDraft(cfgLib.BUILTIN_TEMPLATES.atacado_moda.config())
  c.humano.gatilhos = [clone(PLANO)]
  const full = cfgLib.normalizeDraft(c)
  const fora = handoffText(full, "fechou_plano", { now: new Date("2026-12-14T23:30:00-03:00") })
  const dentro = handoffText(full, "fechou_plano", { now: new Date("2026-12-15T14:00:00-03:00") })
  check("construtor: versão para fora do horário", /^Fechado! O time volta .+\. Prefere/.test(fora) && dentro === "Fechado! Prefere boleto ou Pix?", { fora, dentro })
  const ruim = clone(full)
  ruim.humano.gatilhos[0].acao.aviso = "{{nao_existe}}"
  check("construtor: variável inexistente bloqueia a publicação", cfgLib.validateConfig(ruim, {}).errors.some((e) => e.path === "humano.gatilhos.0.acao.aviso"), cfgLib.validateConfig(ruim, {}).errors)

  const antiga = { key: "g", ativo: true, nome: "G", descricao: "d", palavras: [], acao: { tags: [], etapaId: null, estagio: null, mensagem: "", alertaTipo: "humano", parar: true } }
  const v1 = { ...clone(full), humano: { ...clone(full.humano), gatilhos: [antiga] } }
  check("regra antiga: campos novos não aparecem como mudança", cfgLib.diffConfigs(v1, cfgLib.normalizeConfig(v1)).length === 0, cfgLib.diffConfigs(v1, cfgLib.normalizeConfig(v1)))
  check("regra antiga: sem erro de validação novo", !cfgLib.validateConfig(cfgLib.normalizeConfig(v1), {}).errors.some((e) => e.path.startsWith("humano.")))
  w = await agentWorld({ regra: { ...antiga, key: "fechou_plano" } })
  await w.say("bora fechar", escala(), llm("x"))
  check("regra antiga: não cria acionamento e usa o SLA geral", w.alertas.length === 1 && !db.t("crmHandoffRun").length && Boolean(w.state().slaDueAt), w.alertas)
}

async function main() {
  testContas()
  testValidacao()
  await settings.refresh(fakeSdr.createDb().prisma)
  await testNeutro()
  await testSdr()
  await testSdrTestar()
  await testJaInformado()
  await testConstrutor()
  done()
}
// Os mundos falsos também servem ao test-ofertas.js.
if (require.main === module) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
module.exports = { ACEITOU, PLANO, MSG, clone, sdrWorld, agentWorld, aciona, escala, llm, sdrCalls, sentSdr, leo, filaSdr: (q) => (sdrQueue = q), banco: () => db }

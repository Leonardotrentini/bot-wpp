/**
 * SDR Vesto v2 — "o que está no painel tem que valer".
 * Falha se algum campo do painel não mudar nada no agente e não estiver avisado como "sem efeito agora".
 * Também confere que o "Testar" usa os mesmos textos e regras do atendimento, e o reenvio de avisos ao Leo.
 * Sem banco e sem rede:  node scripts/test-sdr-campos.js
 */
const fs = require("fs")
const path = require("path")
const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const S = require("../src/lib/crmAiSdrSettings")
const T = require("../src/lib/crmAiSdrTools")
const { createToolSimulator } = require("../src/lib/crmAiSdrSimulate")
const retry = require("../src/lib/alertRetry")

const { check, done } = makeChecker("SDR: campos do painel valem")

// ── quem lê cada campo fora do painel ──
const LIB = path.join(__dirname, "../src/lib")
const NOT_CONSUMERS = new Set(["crmAiSdrSettings.js", "crmAiSdrPanel.js", "crmAiSdrMcp.js", "crmAiSdrSimulate.js"])
const sources = fs
  .readdirSync(LIB)
  .filter((f) => f.endsWith(".js") && !NOT_CONSUMERS.has(f))
  .map((f) => fs.readFileSync(path.join(LIB, f), "utf8").replace(/^\s*(\/\/|\*).*$/gm, ""))
  .join("\n")
const readByCode = (key) => sources.includes(`"${key}"`) || sources.includes(`'${key}'`)

/** Tudo que o modelo recebe + regras calculadas a partir da configuração. */
function fingerprint() {
  const rnd = Math.random
  Math.random = () => 0.37
  try {
    return JSON.stringify([
      S.renderInstructions({ etapa: "Novo", tags: "-", horarios: "", ficha: "", followup: "", variante: "A", varianteTexto: "-" }),
      S.knowledgeText(),
      S.revenueBlock(null),
      ...[5000, 20000, 60000, 500000].map((v) => S.revenueBlock({ valor_mensal: v, faixa: "", fonte_texto: "x" })),
      T.buildSdrTools(),
      S.offersPrompt(),
      ["interesse_consultoria", "pedir_agendamento_manual"].map(T.toolLeadMessage),
      S.fuSchedule(),
      S.fuScheduleNew(),
      S.fuAngles(),
      S.hotCadence(),
      S.randomFu1DelayMs(),
      S.reinforceAt("Ana"),
      S.reinforceAt(""),
      ["Mon", "Sat"].map((d) => S.agendaWindow(d, false)),
      S.isAdPhrase("frase mutada 123"),
    ])
  } finally {
    Math.random = rnd
  }
}

function mutate(def, v) {
  if (def.type === "bool") return !v
  if (def.type === "enum") return def.key === "downsell.modo" ? (v === "sdr" ? "manual" : "sdr") : "valor-mutado"
  if (def.type === "touches") return [{ horas: 99, angulo: "angulo mutado", ativo: true }]
  if (def.type === "list" || def.type === "phones") return ["frase mutada 123"]
  if (def.type === "phone") return "5511900001111"
  if (def.type === "rules") return require("../src/lib/crmAiSdrRules").normalizeRules([{ key: "mutada", nome: "Mutada", descricao: "regra mutada" }]).value
  if (def.type === "offers") return [require("../src/lib/offers").completar({ key: "mutada", nome: "Mutada", estado: "ligada" })]
  if (["money", "moneyOrEmpty", "int", "number", "hour"].includes(def.type)) return Number(v || 0) + 1
  return `${v} [MUTADO]`
}

const runFp = (overrides) => S.runWith(overrides, async () => fingerprint())

/** Campos que, com esta configuração, não mudam nada e ninguém lê. */
async function deadFields(base) {
  const ref = await runFp(base)
  const eff = S.effectiveFrom(base)
  const dead = []
  for (const def of S.FIELD_DEFS) {
    if (readByCode(def.key)) continue
    if ((await runFp({ ...base, [def.key]: mutate(def, eff[def.key]) })) === ref) dead.push(def.key)
  }
  return dead.sort()
}
const inactive = (base) => S.inactiveFields(S.effectiveFrom(base)).map((f) => f.key).sort()
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

async function main() {
  const D = S.buildDefaults()

  // ── 1. cada campo vale, ou o painel avisa que não vale ──
  const deadManual = await deadFields({})
  check("modo Manual: sem efeito = exatamente os avisados no painel", same(deadManual, inactive({})), { deadManual, avisados: inactive({}) })
  const deadSdr = await deadFields({ "downsell.modo": "sdr" })
  check("modo SDR: nenhum campo sem efeito", deadSdr.length === 0 && inactive({ "downsell.modo": "sdr" }).length === 0, deadSdr)

  // Alguém apagou um {{campo}} do texto: o campo que dependia dele tem que ser avisado.
  const tpl = `${D["prompt.conhecimento"]}\n${D["prompt.instrucoes"]}\n${D["ig.criterios"]}`
  for (const ph of [...new Set([...tpl.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))]) {
    const base = { "downsell.modo": "sdr" }
    for (const k of ["prompt.conhecimento", "prompt.instrucoes", "ig.criterios"]) base[k] = String(D[k]).split(`{{${ph}}}`).join("")
    const dead = await deadFields(base)
    const told = inactive(base)
    check(`sem {{${ph}}} no texto: painel avisa o que parou de valer`, same(dead, told), { dead, told })
  }

  // ── 2. comportamento de hoje não muda ──
  const tools = T.buildSdrTools()
  check("sem mudança no painel, as ferramentas ficam como no código", tools.every((t, i) => t === Object.values(T.TOOL_DEFS)[i]) || JSON.stringify(tools.map((t) => t.function.name)) === JSON.stringify(Object.values(T.TOOL_DEFS).map((t) => t.function.name)))
  check("descrição de interesse_consultoria intacta no padrão", tools.find((t) => t.function.name === "interesse_consultoria") === T.TOOL_DEFS.interesse_consultoria)
  check("tabela de preço no modo Manual continua dizendo (manual)", S.pricing(S.effectiveFrom({})).tabelaPreco.includes("Downsell consultoria (manual)"))
  check("no modo SDR a tabela não diz mais (manual)", !S.pricing(S.effectiveFrom({ "downsell.modo": "sdr" })).tabelaPreco.includes("(manual)"))

  // ── 3. "Testar" = atendimento ──
  const msg = "Perfeito! Vou gerar teu link 🙂 custa $& R$ 497"
  await S.runWith({ "mensagens.downsellLead": msg, "mensagens.agendamentoManual": "Já confirmo contigo" }, async () => {
    const sim = createToolSimulator({ messages: [] })
    check("Testar usa a mensagem do downsell do painel", (await sim.executeTool("interesse_consultoria", { resumo: "x" })).leadMessage === msg)
    check("Testar usa a mensagem de agendamento manual do painel", (await sim.executeTool("pedir_agendamento_manual", {})).leadMessage === "Já confirmo contigo")
    const desc = T.buildSdrTools().find((t) => t.function.name === "interesse_consultoria").function.description
    check("a ferramenta que o modelo lê acompanha o painel", desc.includes(msg) && !desc.includes("já te chamo"), desc)
  })
  const simR = createToolSimulator({ messages: [{ id: "1", fromMe: false, type: "text", body: "quanto custa?", timestamp: new Date() }] })
  check("Testar recusa pacote ao Raul sem aceite, com o mesmo erro", (await simR.executeTool("enviar_pacote_raul", {})).error === T.RAUL_NOT_CONFIRMED.error)
  check("Testar aceita o mesmo aceite indireto do atendimento", (await simR.executeTool("enviar_pacote_raul", { operationSummary: "lead confirmou a ligação" })).ok !== false)
  check("Testar devolve a conversa em ver_conversa", (await simR.executeTool("ver_conversa", {})).messages?.length === 1)

  // ── 4. aviso ao Leo que falha não some ──
  const db = createDb({})
  const { prisma } = db
  const conversation = { id: "conv1", contactId: "ct1", userId: "u1", remoteJid: "5511999990001@s.whatsapp.net" }
  const leadAlert = require("../src/lib/leadAlert")
  const original = leadAlert.sendAlertToLeo
  const enviados = []
  let online = false
  leadAlert.sendAlertToLeo = async (_d, { text }) => {
    if (!online) return { ok: false, error: "WhatsApp desconectado" }
    enviados.push(text)
    return { ok: true, messageId: "m" }
  }
  try {
    const r = await retry.alertLeo({ prisma }, { conversation, kind: "consultoria", text: "💼 Interesse" })
    const rows = () => db.t("crmDelivery")
    check("falhou: fica guardado para reenvio", !r.ok && r.queued && rows().length === 1 && rows()[0].status === "alert_wait")
    check("não entra na fila de mensagens ao lead", rows()[0].status !== "pending" && rows()[0].kind === "alert_retry")
    check("falha fica registrada nos eventos", db.t("crmAiSdrEvent").some((e) => e.type === "leo_alert_failed" && e.payload.kind === "consultoria"))
    await retry.runDueAlertRetries({ prisma })
    check("antes da hora não reenvia", JSON.parse(rows()[0].body).tentativas === 0)
    let t = Date.now() + 61_000
    await retry.runDueAlertRetries({ prisma }, { now: new Date(t) })
    check("1ª tentativa falhou: espera a próxima", rows()[0].status === "alert_wait" && JSON.parse(rows()[0].body).tentativas === 1)
    online = true
    t += 5 * 60_000 + 1000
    await retry.runDueAlertRetries({ prisma }, { now: new Date(t) })
    await retry.runDueAlertRetries({ prisma }, { now: new Date(t + 3600_000) })
    check("voltou o WhatsApp: chega uma vez só, marcado como reenvio", enviados.length === 1 && /reenvio/.test(enviados[0]) && rows()[0].status === "alert_sent", enviados)
    online = false
    await retry.alertLeo({ prisma }, { conversation, kind: "escalou", text: "⚠️" })
    for (let i = 0; i < 8; i += 1) await retry.runDueAlertRetries({ prisma }, { now: new Date(t + (i + 1) * 2 * 3600_000) })
    check("desiste depois de 5 tentativas e fica como falha", rows()[1].status === "alert_failed" && JSON.parse(rows()[1].body).tentativas === 5, rows()[1])
    online = true
    const ok = await retry.alertLeo({ prisma }, { conversation, kind: "escalou", text: "ok" })
    check("aviso que chega não vai para a fila", ok.ok && !ok.queued && rows().length === 2)
  } finally {
    leadAlert.sendAlertToLeo = original
  }
  done()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

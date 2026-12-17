/**
 * Follow-up do SDR não pode mandar nota interna ao lead (casos Joyce e Nay, dez/2026).
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada sai pelo WhatsApp.
 * Usa o composeSdrReply REAL (só a chamada ao modelo é falsa).
 *
 * Uso: node scripts/test-sdr-followup-vazamento.js
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000"

const { createDb } = require("./lib/fakePrismaSdr")
const settings = require("../src/lib/crmAiSdrSettings")

const VESTO = "cmwehh3490rbpmt01rfyypirl"
let pass = 0
let fail = 0
const ok = (cond, label) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`)
}

// ── modelo falso: devolve as respostas da fila, na ordem ──
let replies = []
const modelCalls = []
const anthropic = require("../src/lib/crmAiAnthropic")
anthropic.callSdrModel = async (opts) => {
  modelCalls.push(opts)
  const r = replies.length > 1 ? replies.shift() : replies[0]
  const v = typeof r === "string" ? { content: r } : r
  return { model: "fake", toolCalls: [], rawContent: [{ type: "text", text: v.content || "" }], stopReason: "end_turn", usage: {}, costUsd: 0, ...v }
}
const sent = []
require("../src/lib/mcpScheduledSend").sendCrmTextBurst = async (deps, { conversationId, parts }) => {
  for (const text of parts) sent.push({ conv: conversationId, text })
  return { ok: true, sentParts: parts.length, isActive: true }
}
const alerts = []
require("../src/lib/leadAlert").sendAlertToLeo = async (deps, { text }) => {
  alerts.push(text)
  return { ok: true }
}
require("../src/lib/crmAiSdrRevenue").syncRevenueFromLead = async () => null

const guard = require("../src/lib/crmAiSdrFollowUpGuard")
const tools = require("../src/lib/crmAiSdrTools")
const fu = require("../src/lib/crmAiSdrFollowUp")
const sdr = require("../src/lib/crmAiSdrVesto")

const ymd = (days) => new Date(Date.now() + days * 86400e3).toISOString().slice(0, 10)

function setup(id, history, { pending = 3, kind = "ai_sdr_fu" } = {}) {
  const db = createDb()
  db.t("crmContact").push({ id: `ct_${id}`, userId: VESTO, phone: "5545999049134", name: "Lead Teste", archived: false, customFields: { instagram: "joycemodas" }, notes: "" })
  db.t("crmConversation").push({ id, userId: VESTO, contactId: `ct_${id}`, remoteJid: "5545999049134@s.whatsapp.net", aiEnabled: true, createdAt: new Date(), lastMessageAt: new Date() })
  const t0 = Date.now() - 48 * 3600e3
  history.forEach(([fromMe, body], i) => {
    const at = new Date(t0 + i * 60e3)
    db.t("crmMessage").push({ id: `h${i}`, conversationId: id, userId: VESTO, fromMe, source: fromMe ? "sdr" : null, type: "text", body, timestamp: at, createdAt: at })
  })
  for (let i = 1; i <= pending; i++) {
    db.t("crmDelivery").push({ id: `d${i}`, conversationId: id, userId: VESTO, kind, sourceId: `sdr:fu${i}`, status: "pending", scheduledAt: new Date(Date.now() + (i - 1) * 86400e3), createdAt: new Date(), actionPayload: { touch: i } })
  }
  sent.length = 0
  alerts.length = 0
  modelCalls.length = 0
  const deps = { prisma: db.prisma, io: null }
  return {
    db,
    deps,
    run: () => sdr.materializeSdrDelivery(deps, { ...db.t("crmDelivery")[0] }),
    cf: () => db.t("crmContact")[0].customFields,
    pendentes: () => db.t("crmDelivery").filter((d) => d.status === "pending").length,
    erro: () => db.t("crmDelivery")[0].error,
    eventos: (type) => db.t("crmAiSdrEvent").filter((e) => e.type === type).length,
    conversa: () => db.prisma.crmConversation.findUnique({ where: { id } }),
  }
}

const HIST = [
  [true, "Oi! Aqui é o Leonardo, fundador da VESTO. Me fala seu nome e me envia o @"],
  [false, "Oi, sou a Joyce, vendo moda feminina no atacado. @joycemodas"],
  [true, "Olhei o @joycemodas, curti! Nosso ecossistema vai muito além do tráfego. Hoje vocês vendem mais no atacado ou no varejo?"],
  [false, "Atacado"],
  [true, "Show, Joyce! Quer ver numa call como ficaria?"],
  [false, "Agora não, só em janeiro"],
  [true, "Combinado, Joyce!"],
]
const JOYCE = `**NOTA INTERNA — NÃO ENVIAR**\n\nA lead disse que agora não e pediu para falar em janeiro. O follow-up toque 2 não deve ser enviado porque`
const NAY = `[Não enviar mensagem: a lead pediu para parar. Só para a equipe.]`

async function main() {
  await settings.runWith({ "horarios.proativoInicio": 0, "horarios.proativoFim": 24 }, async () => {
    console.log("\n1) Casos reais: o modelo escreve a nota no lugar da mensagem")
    for (const [nome, texto] of [["Joyce", { content: JOYCE, stopReason: "max_tokens" }], ["Nay", NAY]]) {
      replies = [texto]
      const t = setup(`c${nome}`, HIST)
      await t.run()
      ok(sent.length === 0, `${nome}: nada foi ao lead`)
      ok(modelCalls.length === 2, `${nome}: 1 nova tentativa antes de desistir (${modelCalls.length} chamadas)`)
      ok(/fu_cortado|fu_formato_invalido/.test(t.erro()) && t.eventos("fu_invalid_output") === 1, `${nome}: motivo registrado (${t.erro()})`)
    }

    console.log("\n2) O modelo decide não enviar e indica a data")
    const jan = ymd(30)
    replies = [JSON.stringify({ enviar: false, mensagem: "", motivo: "pediu para falar em janeiro", ate: jan })]
    let t = setup("c2", HIST)
    await t.run()
    ok(sent.length === 0 && alerts.length === 0, "nada foi ao lead, sem alarme")
    ok(t.pendentes() === 0, "os próximos toques foram cancelados")
    ok(t.cf()[guard.PAUSE_KEY] === jan, "pausa gravada no contato")
    ok(/Follow-up pausado até/.test(t.db.t("crmContact")[0].notes), "nota no contato")
    // o lead volta a escrever e o SDR tenta agendar a cadência de novo
    const again = await fu.scheduleFollowUpCadence(t.deps.prisma, { conversationId: "c2", userId: VESTO, remoteJid: "x", conversation: await t.conversa() })
    ok(again.scheduled === 0 && again.reason === "fu_pausado", `lead voltou a escrever: cadência não recomeça (${again.reason})`)
    const reativo = await sdr.shouldSkipSdr(t.deps, await t.conversa(), { mode: "reactive" })
    ok(!reativo.skip, "mas o SDR continua respondendo o lead")
    t.cf()[guard.PAUSE_KEY] = ymd(-2)
    ok(!(await sdr.shouldSkipSdr(t.deps, await t.conversa(), { mode: "proactive" })).skip, "passou a data: follow-up liberado")

    console.log("\n3) Não enviar sem data")
    replies = [JSON.stringify({ enviar: false, mensagem: "", motivo: "recusou", ate: null })]
    t = setup("c3", HIST)
    await t.run()
    ok(sent.length === 0 && t.pendentes() === 0 && !t.cf()[guard.PAUSE_KEY], "cadência encerrada, sem pausa por data")

    console.log("\n4) Follow-up normal continua saindo")
    replies = ['```json\n{"enviar": true, "mensagem": "Joyce, vi que tua marca é de moda feminina.\nHoje vende mais no WhatsApp ou na loja?", "motivo": "", "ate": null}\n```']
    t = setup("c4", HIST)
    await t.run()
    ok(sent.length === 1 && sent[0].text === "Joyce, vi que tua marca é de moda feminina.\nHoje vende mais no WhatsApp ou na loja?", "saiu só o campo mensagem")
    ok(t.db.t("crmDelivery")[0].status === "sent" && t.pendentes() === 2, "toque marcado como enviado, próximos mantidos")
    ok(modelCalls[0].systemBlocks.some((b) => b.text.includes("FORMATO DE SAÍDA DO FOLLOW-UP")), "o formato vai no prompt do follow-up")

    console.log("\n5) Cortado na 1ª e certo na 2ª")
    replies = [{ content: '{"enviar": true, "mensagem": "Joyce, vi que', stopReason: "max_tokens" }, '{"enviar":true,"mensagem":"Joyce, conseguiu ver?","motivo":"","ate":null}']
    t = setup("c5", HIST)
    await t.run()
    ok(sent.length === 1 && sent[0].text === "Joyce, conseguiu ver?", "saiu só a versão completa")

    console.log("\n6) Nota interna dentro do campo mensagem")
    replies = [JSON.stringify({ enviar: true, mensagem: "Nota interna: a lead pediu para parar.", motivo: "", ate: null })]
    t = setup("c6", HIST)
    await t.run()
    ok(sent.length === 0 && t.erro() === "nota_interna_bloqueada", "segurada antes do envio")
    ok(alerts.length === 1 && t.eventos("internal_note_blocked") === 1, "Leo avisado e evento registrado")

    console.log("\n7) Resposta normal (não follow-up)")
    const reactiveHist = [...HIST, [false, "Como funciona a call?"]]
    replies = [{ content: "Nota interna: lead em dúvida" }]
    t = setup("c7", reactiveHist, { pending: 1, kind: "ai_sdr" })
    await t.run()
    ok(sent.length === 0 && alerts.length === 1 && /esperando resposta/.test(alerts[0]), `nota interna segurada e Leo avisado (${t.erro()})`)
    replies = [{ content: "São 30 min online. Eu te mostro como", stopReason: "max_tokens" }, "São 30 min online. Te mostro como ficaria na tua marca."]
    t = setup("c7b", reactiveHist, { pending: 1, kind: "ai_sdr" })
    await t.run()
    ok(sent.length === 1 && /tua marca\.$/.test(sent[0].text), "cortada: refeita e enviada inteira")
    replies = [{ content: "São 30 min online. Eu te mostro como", stopReason: "max_tokens" }]
    t = setup("c7c", reactiveHist, { pending: 1, kind: "ai_sdr" })
    await t.run()
    ok(sent.length === 1 && sent[0].text === "São 30 min online.", "cortada duas vezes: vai até a última frase completa")

    console.log("\n8) Ferramenta pausar_followup")
    t = setup("c8", HIST)
    const call = async (args) => tools.executeSdrTool(t.deps, { conversation: await t.conversa(), toolName: "pausar_followup", args })
    ok(!(await call({ ate: ymd(-3) })).ok && !(await call({ ate: "janeiro" })).ok && !(await call({ ate: "2027-02-31" })).ok, "data passada ou inválida é recusada")
    ok((await call({ ate: jan, motivo: "só em janeiro" })).ok && t.pendentes() === 0 && t.cf()[guard.PAUSE_KEY] === jan, "pausa e cancela os pendentes")
    ok((await call({ retomar: true })).ok && !t.cf()[guard.PAUSE_KEY], "retomar tira a pausa")
  })

  console.log("\n9) A trava não segura texto de venda nem os textos fixos do painel")
  for (const txt of [
    "O lead chega direto no teu WhatsApp, e o follow-up automático cuida de quem sumiu.",
    "*R$ 997/mês* + R$ 35 por dia de anúncio. Faz sentido pra tua marca?",
    "Pode não enviar o catálogo agora, sem problema!",
    "O treinamento é só para a tua equipe, 1x por semana.",
  ]) ok(!guard.internalLeakReason(txt, { followUp: true }), txt.slice(0, 60))
  const defaults = settings.buildDefaults()
  const presos = Object.entries(defaults).filter(([k, v]) => k.startsWith("mensagens.") && typeof v === "string" && guard.internalLeakReason(v, { followUp: true }))
  ok(!presos.length, `textos fixos passam (${presos.map(([k]) => k).join(", ") || "todos"})`)

  console.log(`\n${pass} passaram, ${fail} falharam`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

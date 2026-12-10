/**
 * Testes locais T1–T4 do bug de concorrência do SDR Vesto v2 (caso Carol, 10/12).
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada sai pelo WhatsApp, nenhum lead real.
 * O "lead" é o número interno de teste 5545999049134.
 *
 *  T1: 4 mensagens picadas em 10 s às "06h" (fora da janela de FU) → 1 resposta só, na hora,
 *      sem repetir abertura nem pergunta já respondida (2 workers tentando ao mesmo tempo).
 *  T2: lead responde "Atacado" durante a geração → resposta descartada e gerada de novo sem repetir a pergunta.
 *  T3: só a mensagem do anúncio → abertura (01+02) + 1º toque em 2h, 1 balão.
 *  T4: conversa com histórico nunca recebe msg 01/02 de novo (nem pelo modelo, nem pelo fallback,
 *      nem pela conversa-irmã @lid); reforço do @ no máximo 1 vez.
 *  +   fila: follow-up agendado não segura resposta; resposta velha (deploy) não sai.
 *
 * Uso: node scripts/test-sdr-concorrencia.js
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000" // no teste, o número interno é o "lead"

const { createDb } = require("./lib/fakePrismaSdr")
const settings = require("../src/lib/crmAiSdrSettings")

const VESTO = "cmwehh3490rbpmt01rfyypirl"
const TEST_PHONE = "5545999049134"
let pass = 0
let fail = 0
const ok = (cond, label) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`)
}
const mask = (p) => String(p).replace(/^(\d{4})\d+(\d{4})$/, "$1****$2")

// ── envio falso: registra os "envios" e grava a mensagem nossa no banco ──
const sendLog = []
let currentDb = null
const sendMod = require("../src/lib/mcpScheduledSend")
sendMod.sendCrmTextBurst = async (deps, { conversationId, parts }) => {
  const conv = currentDb.t("crmConversation").find((c) => c.id === conversationId)
  for (const p of parts) {
    const at = new Date()
    sendLog.push({ at: at.toISOString(), to: mask(String(conv?.remoteJid || "").split("@")[0]), conv: conversationId, text: p })
    currentDb.t("crmMessage").push({ id: `out_${sendLog.length}`, conversationId, userId: VESTO, fromMe: true, source: "sdr", body: p, timestamp: at, createdAt: at })
  }
  return { ok: true, sentParts: parts.length, isActive: true }
}
const alerts = []
require("../src/lib/leadAlert").sendAlertToLeo = async (deps, { text }) => {
  alerts.push(text)
  return { ok: true }
}

const sdr = require("../src/lib/crmAiSdrVesto")
const { buildOpeningReply } = require("../src/lib/crmAiSdrOpening")

// ── modelo falso: responde a partir do histórico real do banco ──
const Q_ATACADO = "Hoje o que vende mais, atacado ou varejo?"
function makeCompose(db, { onGenerate } = {}) {
  const calls = []
  const fn = async (deps, conversation, { followUpTouch } = {}) => {
    calls.push({ conv: conversation.id, fu: followUpTouch || null })
    const msgs = db.t("crmMessage").filter((m) => m.conversationId === conversation.id).sort((a, b) => a.timestamp - b.timestamp)
    const lastIn = [...msgs].reverse().find((m) => !m.fromMe)
    if (onGenerate) await onGenerate(calls.length)
    if (followUpTouch) {
      const text = "Passando aqui de novo 🙂\nConseguiu ver?\nFico no aguardo!\n\nQualquer coisa me chama"
      return { text, balloons: sdr.splitBalloons(text, { followUp: true }), model: "fake", costUsd: 0 }
    }
    // 1) roteiro fixo da abertura (código real)
    const opening = await buildOpeningReply(deps.prisma, conversation, { latestInboundText: lastIn?.body })
    if (opening?.balloons?.length) return { text: opening.balloons.join("\n\n"), balloons: opening.balloons, model: "fixed", costUsd: 0 }
    // 2) "modelo": só usa o que o lead já respondeu (histórico visto NESTA geração)
    const leadText = msgs.filter((m) => !m.fromMe).map((m) => m.body.toLowerCase()).join(" | ")
    const text = /atacado|varejo/.test(leadText) ? "Show! E hoje a marca fatura quanto por mês, mais ou menos?" : Q_ATACADO
    return { text, balloons: [text], model: "fake", costUsd: 0 }
  }
  return { fn, calls }
}

function seed(db, { id, remoteJid, name = "Carol Teste", history = [] }) {
  const contactId = `ct_${id}`
  db.t("crmContact").push({ id: contactId, userId: VESTO, phone: TEST_PHONE, name, archived: false, customFields: {} })
  db.t("crmConversation").push({ id, userId: VESTO, contactId, remoteJid: remoteJid || `${TEST_PHONE}@s.whatsapp.net`, aiEnabled: true, createdAt: new Date(), lastMessageAt: new Date() })
  const t0 = Date.now() - 3600e3
  history.forEach(([fromMe, body], i) => {
    const at = new Date(t0 + i * 60e3)
    db.t("crmMessage").push({ id: `h_${id}_${i}`, conversationId: id, userId: VESTO, fromMe, source: fromMe ? "sdr" : null, body, timestamp: at, createdAt: at })
  })
  return db.t("crmConversation").find((c) => c.id === id)
}
async function inbound(db, deps, conv, body) {
  const at = new Date()
  const m = { id: `in_${db.t("crmMessage").length}`, conversationId: conv.id, userId: VESTO, fromMe: false, body, timestamp: at, createdAt: at }
  db.t("crmMessage").push(m)
  const full = await deps.prisma.crmConversation.findUnique({ where: { id: conv.id } })
  return sdr.maybeReplyWithSdr(deps, { conversation: full, message: { ...m } })
}
/** Simula o relógio andando: tudo que já existe fica `ms` mais antigo. */
function advance(db, ms) {
  for (const m of db.t("crmMessage")) {
    m.timestamp = new Date(new Date(m.timestamp).getTime() - ms)
    m.createdAt = new Date(new Date(m.createdAt).getTime() - ms)
  }
  for (const d of db.t("crmDelivery")) {
    if (d.scheduledAt) d.scheduledAt = new Date(new Date(d.scheduledAt).getTime() - ms)
    d.createdAt = new Date(new Date(d.createdAt).getTime() - ms)
  }
}
const rows = (db, conv, kind = "ai_sdr", status) =>
  db.t("crmDelivery").filter((d) => d.conversationId === conv && d.kind === kind && (!status || d.status === status))
const events = (db, conv, type) => db.t("crmAiSdrEvent").filter((e) => e.conversationId === conv && (!type || e.type === type))
async function runDue(deps, db, conv) {
  const due = db.t("crmDelivery").filter((d) => d.conversationId === conv && d.status === "pending" && new Date(d.scheduledAt) <= new Date())
  for (const d of due) await sdr.materializeSdrDelivery(deps, { ...d })
}
const isOpening = (t) => /fundador da VESTO|me fala seu nome e me envia o @/i.test(t)
const spHour = () => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }).format(new Date()))

// Painel em vigor: debounce 30–45 s (mitigação v1) e janela de FU que EXCLUI a hora atual (simula 06h).
const h = spHour()
const OUT_OF_WINDOW = {
  "formato.debounceMinSeg": 30,
  "formato.debounceMaxSeg": 45,
  "horarios.proativoInicio": (h + 2) % 24,
  "horarios.proativoFim": Math.max((h + 2) % 24 + 1, 1),
}

async function T1() {
  console.log("\nT1) 4 mensagens picadas em 10 s, fora da janela de FU → 1 resposta só, na hora")
  const db = createDb()
  currentDb = db
  const compose = makeCompose(db)
  const deps = { prisma: db.prisma, io: null, composeSdrReply: compose.fn }
  const conv = seed(db, {
    id: "t1",
    history: [
      [false, "Quero aumentar as vendas da minha empresa!"],
      [true, settings.get()["mensagens.msg01"]],
      [true, settings.get()["mensagens.msg02"]],
      [false, "oi"],
      [true, Q_ATACADO],
    ],
  })
  console.log(`hora SP agora ${h}h; janela de FU simulada ${OUT_OF_WINDOW["horarios.proativoInicio"]}–${OUT_OF_WINDOW["horarios.proativoFim"]} (fora)`)
  // 4 mensagens em ~10 s, as 4 entradas rodando em paralelo
  const parts = ["Carol", "@exclusivabasic", "atacado", "faturo uns 30 mil"]
  await Promise.all(parts.map((p, i) => new Promise((r) => setTimeout(r, i * 5)).then(() => inbound(db, deps, conv, p))))
  advance(db, 8000) // as 4 chegaram espalhadas em ~10 s
  ok(rows(db, "t1", "ai_sdr", "pending").length === 1, "fila: só 1 resposta pendente para as 4 mensagens")
  advance(db, 46000) // passa o debounce (30 s)
  const pending = rows(db, "t1", "ai_sdr", "pending")[0]
  // dois "workers" ao mesmo tempo na mesma linha (pior caso)
  await Promise.all([sdr.materializeSdrDelivery(deps, { ...pending }), sdr.materializeSdrDelivery(deps, { ...pending })])
  await runDue(deps, db, "t1")
  const sent = sendLog.filter((s) => s.conv === "t1")
  if (process.env.DBG) console.log(sent, db.t("crmDelivery").map((d) => [d.kind, d.status, d.error]), db.t("crmAiSdrEvent").map((e) => e.type))
  ok(compose.calls.length === 1, `1 geração só (gerou ${compose.calls.length})`)
  ok(rows(db, "t1", "ai_sdr", "sent").length === 1, `1 resposta enviada (${sent.length} balão/balões na mesma resposta)`)
  ok(sent.every((s) => !isOpening(s.text)), "não repetiu a abertura")
  ok(sent.every((s) => !/atacado ou (no )?varejo/i.test(s.text)), "não perguntou de novo atacado ou varejo")
  ok(rows(db, "t1", "ai_sdr", "sent").length === 1 && !rows(db, "t1", "ai_sdr", "pending").length, "linha marcada como enviada, nada pendente")
  ok(!db.t("crmDelivery").some((d) => d.conversationId === "t1" && d.error === "outside_window"), "resposta reativa não esperou janela 08–23")
  ok(rows(db, "t1", "ai_sdr_fu", "pending").length > 0, "follow-up reagendado depois da resposta (esse sim respeita a janela)")
  return sent
}

async function T2() {
  console.log('\nT2) lead responde "Atacado" durante a geração → descarta e gera de novo')
  const db = createDb()
  currentDb = db
  let injected = false
  const compose = makeCompose(db, {
    onGenerate: async (n) => {
      if (n === 1 && !injected) {
        injected = true
        await new Promise((r) => setTimeout(r, 20))
        await inbound(db, deps, conv, "Atacado")
      }
    },
  })
  const deps = { prisma: db.prisma, io: null, composeSdrReply: compose.fn }
  const conv = seed(db, {
    id: "t2",
    history: [
      [false, "Quero aumentar as vendas da minha empresa!"],
      [true, settings.get()["mensagens.msg01"]],
      [true, settings.get()["mensagens.msg02"]],
    ],
  })
  await inbound(db, deps, conv, "Me chamo Carol, @exclusivabasic")
  advance(db, 46000)
  await runDue(deps, db, "t2")
  if (process.env.DBG) console.log(sendLog.filter((s) => s.conv === "t2"), db.t("crmDelivery").map((d) => [d.kind, d.status, d.error, d.scheduledAt]), db.t("crmAiSdrEvent").map((e) => e.type), compose.calls)
  ok(events(db, "t2", "reply_discarded_stale").length === 1, "1ª resposta (gerada sem ver o 'Atacado') descartada")
  ok(sendLog.filter((s) => s.conv === "t2").length === 0, "nada enviado da resposta desatualizada")
  ok(rows(db, "t2", "ai_sdr", "pending").length === 1, "nova resposta pendente com o histórico atualizado")
  advance(db, 46000)
  await runDue(deps, db, "t2")
  const sent = sendLog.filter((s) => s.conv === "t2")
  ok(compose.calls.length === 2, `gerou de novo (gerações: ${compose.calls.length})`)
  ok(sent.length === 1 && !/atacado ou (no )?varejo/i.test(sent[0].text), "resposta final não repete a pergunta já respondida")
  return sent
}

async function T3() {
  console.log("\nT3) só a mensagem do anúncio → abertura + 1º toque em 2h, 1 balão")
  const db = createDb()
  currentDb = db
  const compose = makeCompose(db)
  const deps = { prisma: db.prisma, io: null, composeSdrReply: compose.fn }
  const conv = seed(db, { id: "t3" })
  const ad = settings.get()["cadencia.frasesAnuncio"][0]
  const t0 = Date.now()
  await inbound(db, deps, conv, ad)
  advance(db, 46000)
  await runDue(deps, db, "t3")
  const sent = sendLog.filter((s) => s.conv === "t3")
  ok(sent.length === 2 && /fundador da VESTO/i.test(sent[0].text) && /seu nome/i.test(sent[1].text), "abertura msg 01 + msg 02")
  const fus = rows(db, "t3", "ai_sdr_fu", "pending").sort((a, b) => a.scheduledAt - b.scheduledAt)
  const first = fus[0]
  const gapH = first ? (new Date(first.scheduledAt).getTime() + 46000 - t0) / 3600e3 : null
  ok(first && gapH >= 1.95, `1º toque agendado ≥ 2h depois (${gapH?.toFixed(2)}h; se cair fora de 08–23, vai para a janela)`)
  ok(first?.actionPayload?.cadence === "nova", `cadência "nunca respondeu" (${first?.actionPayload?.cadence})`)
  // roda o 1º toque (dentro da janela real)
  first.scheduledAt = new Date(Date.now() - 1000)
  await settings.runWith({ "formato.debounceMinSeg": 30, "formato.debounceMaxSeg": 45, "horarios.proativoInicio": 0, "horarios.proativoFim": 24 }, () =>
    sdr.materializeSdrDelivery(deps, { ...first }),
  )
  const fuSent = sendLog.filter((s) => s.conv === "t3").slice(2)
  ok(fuSent.length === 1, `toque saiu em 1 balão (${fuSent.length})`)
  ok(fuSent[0] && fuSent[0].text.split("\n").length <= 2, "toque com no máx. 2 linhas")
  ok(fuSent.every((s) => !isOpening(s.text)), "toque não repete abertura")
  return sendLog.filter((s) => s.conv === "t3")
}

async function T4() {
  console.log("\nT4) conversa com histórico nunca recebe msg 01/02 de novo")
  const db = createDb()
  currentDb = db
  // modelo "teimoso": tenta mandar a abertura + reforço de novo
  const S = settings.get()
  const bad = { calls: [] }
  const deps = {
    prisma: db.prisma,
    io: null,
    composeSdrReply: async () => {
      bad.calls.push(1)
      const b = [S["mensagens.msg01"], S["mensagens.msg02"], S["mensagens.reforcoSemNome"], "Hoje a marca fatura quanto por mês?"]
      return { text: b.join("\n\n"), balloons: b, model: "fake", costUsd: 0 }
    },
  }
  const conv = seed(db, {
    id: "t4",
    history: [
      [false, "Quero aumentar as vendas da minha empresa!"],
      [true, S["mensagens.msg01"]],
      [true, S["mensagens.msg02"]],
      [false, "Carol"],
      [true, S["mensagens.reforcoSemNome"]],
    ],
  })
  await inbound(db, deps, conv, "atacado")
  advance(db, 46000)
  await runDue(deps, db, "t4")
  const sent = sendLog.filter((s) => s.conv === "t4")
  ok(sent.length === 1 && /fatura/.test(sent[0].text), "só a parte nova saiu")
  ok(sent.every((s) => !isOpening(s.text)), "msg 01/02 bloqueadas no código antes do envio")
  ok(sent.every((s) => !/Me manda o @/i.test(s.text)), "reforço do @ não saiu 2x")
  ok(events(db, "t4", "opening_blocked").length === 1, "evento opening_blocked registrado")

  // Conversa-irmã @lid (caso Carol): mesma pessoa, sem histórico próprio
  console.log("   T4b) mensagem chega pelo @lid (conversa-irmã sem histórico)")
  const lid = seed(db, { id: "t4lid", remoteJid: "999999990005963@lid" })
  db.t("crmContact").find((c) => c.id === "ct_t4lid").phone = null
  db.t("crmConversation").find((c) => c.id === "t4").lastMessageAt = new Date()
  const fb = require("../src/lib/crmAiSdrFallback")
  const m = { id: "lid1", conversationId: "t4lid", userId: VESTO, fromMe: false, body: "Atacado", timestamp: new Date(), createdAt: new Date() }
  db.t("crmMessage").push(m)
  const fbRes = await fb.maybeScheduleOpeningFallback({ prisma: db.prisma }, { conversation: await db.prisma.crmConversation.findUnique({ where: { id: "t4lid" } }), message: m }).catch((e) => ({ error: e.message }))
  ok(fbRes?.scheduled === false, `fallback da abertura não agenda no @lid gêmeo (${fbRes?.reason || fbRes?.error})`)
  await sdr.maybeReplyWithSdr(deps, { conversation: await db.prisma.crmConversation.findUnique({ where: { id: "t4lid" } }), message: { ...m } })
  advance(db, 100000)
  await runDue(deps, db, "t4lid")
  ok(sendLog.filter((s) => s.conv === "t4lid").length === 0, "nada enviado na conversa @lid (não trata como lead novo)")
  ok(alerts.some((a) => /@lid/.test(a)), "Leo avisado para responder pela conversa do número")
  return sendLog.filter((s) => s.conv === "t4" || s.conv === "t4lid")
}

async function TQueue() {
  console.log("\nFila) follow-up agendado não segura resposta; resposta velha não sai no deploy")
  const db = createDb()
  currentDb = db
  const compose = makeCompose(db)
  const deps = { prisma: db.prisma, io: null, composeSdrReply: compose.fn }
  seed(db, { id: "tq", history: [[false, "Quero aumentar as vendas da minha empresa!"], [true, "msg"], [false, "Me chamo Carol"]] })
  // linha reativa presa há 12 h (caso Carol) + FU antigos pendentes na frente
  const old = new Date(Date.now() - 12 * 3600e3)
  db.t("crmDelivery").push({ id: "fu_old", conversationId: "tq", userId: VESTO, kind: "ai_sdr_fu", status: "pending", scheduledAt: new Date(Date.now() + 86400e3), createdAt: new Date(old - 60e3) })
  db.t("crmDelivery").push({ id: "stuck", conversationId: "tq", userId: VESTO, kind: "ai_sdr", status: "pending", scheduledAt: old, createdAt: old })
  const crmDelivery = require("../src/lib/crmDelivery")
  void crmDelivery
  await sdr.materializeSdrDelivery(deps, { ...db.t("crmDelivery").find((d) => d.id === "stuck") })
  const stuck = db.t("crmDelivery").find((d) => d.id === "stuck")
  ok(stuck.status === "cancelled" && stuck.error === "vencida", `resposta presa há 12 h cancelada, não enviada (${stuck.status}/${stuck.error})`)
  ok(sendLog.filter((s) => s.conv === "tq").length === 0, "0 envios")
}

async function TPick() {
  console.log("\nFila) pickEligible: FU futuro criado antes não bloqueia a resposta")
  const db = createDb()
  // pickEligibleDeliveries não é exportado: reproduz a consulta do olderPending com o filtro novo.
  const { matches } = require("./lib/fakePrismaSdr")
  const fu = { id: "fu", conversationId: "c", kind: "ai_sdr_fu", status: "pending", createdAt: new Date(1), scheduledAt: new Date(Date.now() + 86400e3) }
  const re = { id: "re", conversationId: "c", kind: "ai_sdr", status: "pending", createdAt: new Date(2), scheduledAt: new Date() }
  const where = { conversationId: "c", status: "pending", createdAt: { lt: re.createdAt }, kind: { not: "ai_sdr_fu" } }
  ok(![fu].some((r) => matches(r, where)), "FU pendente mais antigo não conta como 'anterior pendente'")
  const src = require("fs").readFileSync(require.resolve("../src/lib/crmDelivery.js"), "utf8")
  ok(/row\.kind === "ai_sdr" \? \{ kind: \{ not: "ai_sdr_fu" \} \}/.test(src), "filtro presente em pickEligibleDeliveries")
  void db
}

async function main() {
  const logs = {}
  await settings.runWith(OUT_OF_WINDOW, async () => {
    logs.T1 = await T1()
    logs.T2 = await T2()
  })
  logs.T3 = await settings.runWith({ "formato.debounceMinSeg": 30, "formato.debounceMaxSeg": 45 }, T3)
  logs.T4 = await settings.runWith({ "formato.debounceMinSeg": 30, "formato.debounceMaxSeg": 45 }, T4)
  await settings.runWith({ "formato.debounceMinSeg": 30, "formato.debounceMaxSeg": 45 }, TQueue)
  await TPick()
  console.log("\n── Log de envios (simulado; nada saiu pelo WhatsApp) ──")
  for (const [k, list] of Object.entries(logs)) {
    console.log(`${k}:`)
    for (const s of list || []) console.log(`  ${s.at} → ${s.to}  ${JSON.stringify(s.text.slice(0, 90))}`)
  }
  console.log(`\n${pass} passaram, ${fail} falharam`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

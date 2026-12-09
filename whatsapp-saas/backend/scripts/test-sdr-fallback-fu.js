/**
 * Testes locais (banco EM MEMÓRIA, nada enviado):
 *  3) tag/etapa bloqueada → follow-ups pendentes daquela conversa cancelados na hora
 *  4) fallback da abertura: conversa nova sem resposta em 3 min → msg 01 + 02 + alerta ao Leo
 *
 * Uso: node scripts/test-sdr-fallback-fu.js
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-local-nao-usada"
delete process.env.AI_SDR_BLOCKED_PHONES // padrão do código: Lania + números internos

const { createDb } = require("./lib/fakePrismaSdr")

const VESTO = "cmwehh3490rbpmt01rfyypirl"
let pass = 0
let fail = 0
const ok = (cond, label) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Alerta ao Leo falso (não toca no WhatsApp)
const alerts = []
const leadAlert = require("../src/lib/leadAlert")
leadAlert.sendAlertToLeo = async (deps, { text }) => {
  alerts.push(text)
  return { ok: true }
}

const fu = require("../src/lib/crmAiSdrFollowUp")
const fb = require("../src/lib/crmAiSdrFallback")
const { logContactActivity } = require("../src/lib/crmContactActivity")
const settings = require("../src/lib/crmAiSdrSettings")

function seedConversation(db, { id, phone, userId = VESTO, tags = [], stage = null, remoteJid = null }) {
  const contactId = `ct_${id}`
  db.t("crmContact").push({ id: contactId, userId, phone, name: `Lead ${id}`, archived: false, customFields: {} })
  let kanbanStageId = null
  if (stage) {
    kanbanStageId = `st_${stage}`
    if (!db.t("crmKanbanStage").some((s) => s.id === kanbanStageId)) db.t("crmKanbanStage").push({ id: kanbanStageId, userId, name: stage })
  }
  db.t("crmConversation").push({ id, userId, contactId, remoteJid: remoteJid || `${phone}@s.whatsapp.net`, kanbanStageId, aiEnabled: true, createdAt: new Date() })
  for (const name of tags) addTag(db, contactId, name, userId)
  return { id, contactId }
}
function addTag(db, contactId, name, userId = VESTO) {
  let tag = db.t("crmTag").find((t) => t.name === name && t.userId === userId)
  if (!tag) {
    tag = { id: `tag_${name.replace(/\W+/g, "_")}`, userId, name }
    db.t("crmTag").push(tag)
  }
  db.t("crmContactTag").push({ id: `lnk_${contactId}_${tag.id}`, contactId, tagId: tag.id, createdAt: new Date() })
  return tag
}
function addFu(db, conversationId, n = 2) {
  for (let i = 0; i < n; i += 1) {
    db.t("crmDelivery").push({ id: `fu_${conversationId}_${i}`, conversationId, userId: VESTO, kind: "ai_sdr_fu", status: "pending", scheduledAt: new Date(Date.now() + 3600e3 * (i + 1)), createdAt: new Date() })
  }
}
const pendingFu = (db, conversationId) => db.t("crmDelivery").filter((d) => d.conversationId === conversationId && d.kind === "ai_sdr_fu" && d.status === "pending").length
function addMessage(db, conversationId, { fromMe = false, at = new Date(), body = "oi" } = {}) {
  const m = { id: `msg_${conversationId}_${db.t("crmMessage").length}`, conversationId, userId: VESTO, fromMe, body, timestamp: at, createdAt: at }
  db.t("crmMessage").push(m)
  return m
}

async function run() {
  // ───────────────────────── 3) cancelar FU ao bloquear ─────────────────────────
  console.log("\n3) Tag/etapa bloqueada cancela follow-ups da conversa")
  for (const tagName of ["ATENDIMENTO HUMANO", "BASE ANTIGA", "DESQUALIFICADO", "PASSADO PRO RAUL", "ENVIAR PRO RAUL"]) {
    const db = createDb()
    const a = seedConversation(db, { id: "a", phone: "5511911110001" })
    const b = seedConversation(db, { id: "b", phone: "5511911110002" })
    addFu(db, a.id)
    addFu(db, b.id)
    const tag = addTag(db, a.contactId, tagName)
    await logContactActivity(db.prisma, { userId: VESTO, contactId: a.contactId, type: "tag_added", payload: { tagId: tag.id, tagName } })
    await sleep(450)
    ok(pendingFu(db, a.id) === 0, `tag ${tagName}: FU da conversa cancelados`)
    ok(pendingFu(db, b.id) === 2, `tag ${tagName}: outra conversa intacta`)
    const reasonRow = db.t("crmDelivery").find((d) => d.conversationId === a.id)
    ok(String(reasonRow.error || "").includes(tagName), `tag ${tagName}: motivo gravado (${reasonRow.error})`)
  }
  for (const stage of ["DESCARTE", "Agendado", "Fechado", "Consultoria (downsell)", "Reunião realizada"]) {
    const db = createDb()
    const a = seedConversation(db, { id: "a", phone: "5511911110001", stage })
    addFu(db, a.id)
    await logContactActivity(db.prisma, { userId: VESTO, contactId: a.contactId, type: "stage_changed", payload: { stageName: stage } })
    await sleep(450)
    ok(pendingFu(db, a.id) === 0, `etapa ${stage}: FU cancelados`)
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "a", phone: "5511911110001", stage: "Qualificando" })
    addFu(db, a.id)
    const tag = addTag(db, a.contactId, "RESPONDEU")
    await logContactActivity(db.prisma, { userId: VESTO, contactId: a.contactId, type: "tag_added", payload: { tagId: tag.id, tagName: "RESPONDEU" } })
    await logContactActivity(db.prisma, { userId: VESTO, contactId: a.contactId, type: "stage_changed", payload: { stageName: "Qualificando" } })
    await sleep(450)
    ok(pendingFu(db, a.id) === 2, "tag RESPONDEU / etapa Qualificando: FU mantidos")
  }
  {
    const db = createDb()
    const other = "outra_conta"
    const a = seedConversation(db, { id: "a", phone: "5511911110001", userId: other })
    addFu(db, a.id)
    db.t("crmDelivery").forEach((d) => (d.userId = other))
    const tag = addTag(db, a.contactId, "ATENDIMENTO HUMANO", other)
    await logContactActivity(db.prisma, { userId: other, contactId: a.contactId, type: "tag_added", payload: { tagId: tag.id } })
    await sleep(450)
    ok(pendingFu(db, a.id) === 2, "conta fora da Vesto: nada muda")
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "a", phone: "5511911110001", tags: ["ATENDIMENTO HUMANO"] })
    addFu(db, a.id)
    const out = await fu.cancelFollowUpsIfBlocked(db.prisma, { conversationId: a.id })
    ok(out.cancelled === 2 && out.reason === "tag:ATENDIMENTO HUMANO", "rota manual (…9097/…1332): cancela os 2 pendentes já na fila")
    const out2 = await fu.cancelFollowUpsIfBlocked(db.prisma, { conversationId: a.id })
    ok(out2.cancelled === 0, "rodar de novo não faz nada")
  }

  // ───────────────────────── 4) fallback da abertura ─────────────────────────
  console.log("\n4) Fallback da abertura (3 min)")
  const msgs = settings.get()
  const deps = (db) => ({ prisma: db.prisma, io: null, sendText: async () => ({ key: { id: "x" } }) })
  const makeDue = (db) => db.t("crmDelivery").filter((d) => d.kind === "ai_sdr_fallback").forEach((d) => (d.scheduledAt = new Date(Date.now() - 1000)))
  const fbRow = (db) => db.t("crmDelivery").find((d) => d.kind === "ai_sdr_fallback")
  const sdrOut = (db) => db.t("crmDelivery").filter((d) => d.kind === "sdr" && d.sourceId === "sdr:fallback")

  {
    const db = createDb()
    const a = seedConversation(db, { id: "nova", phone: "5511922220001" })
    const m = addMessage(db, a.id, { body: "oi, vi o anúncio" })
    const out = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: m })
    const row = fbRow(db)
    ok(out.scheduled && row?.status === "fallback_wait", "conversa nova: fallback agendado com status próprio (fora da fila normal)")
    const dt = new Date(row.scheduledAt).getTime() - Date.now()
    ok(dt > 170_000 && dt <= 180_000, `agendado para ~3 min (${Math.round(dt / 1000)}s)`)
    ok((await fb.runDueOpeningFallbacks(deps(db))) === 0, "antes de 3 min: nada acontece")
    const out2 = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: addMessage(db, a.id) })
    ok(!out2.scheduled, "segunda mensagem do lead não agenda outro")
    // SDR respondeu antes dos 3 min
    addMessage(db, a.id, { fromMe: true, body: "Prazer, aqui é o Leonardo" })
    makeDue(db)
    await fb.runDueOpeningFallbacks(deps(db))
    ok(fbRow(db).status === "cancelled" && fbRow(db).error === "respondida", "SDR respondeu: fallback cancelado, nada enviado")
    ok(sdrOut(db).length === 0 && alerts.length === 0, "sem abertura e sem alerta")
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "falhou", phone: "5511922220002" })
    const m = addMessage(db, a.id, { body: "oi" })
    await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: m })
    db.t("crmDelivery").push({ id: "sdr1", conversationId: a.id, userId: VESTO, kind: "ai_sdr", status: "failed", error: "compose_error", createdAt: new Date() })
    makeDue(db)
    alerts.length = 0
    await fb.runDueOpeningFallbacks(deps(db))
    const out = sdrOut(db)
    ok(fbRow(db).status === "sent", "sem resposta: fallback executado")
    ok(out.length === 2 && out[0].body === msgs["mensagens.msg01"] && out[1].body === msgs["mensagens.msg02"], "enfileirou msg 01 e msg 02 (texto em vigor)")
    ok(new Date(out[1].scheduledAt) > new Date(out[0].scheduledAt), "msg 02 depois da 01")
    ok(alerts.length === 1 && alerts[0].includes("Lead falhou") && alerts[0].includes("+5511922220002") && alerts[0].includes("erro do SDR: compose_error"), "alerta ao Leo com nome, telefone e motivo (erro)")
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "timeout", phone: "5511922220003" })
    const m = addMessage(db, a.id)
    await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: m })
    db.t("crmDelivery").push({ id: "sdr2", conversationId: a.id, userId: VESTO, kind: "ai_sdr", status: "pending", scheduledAt: new Date(Date.now() + 600e3), createdAt: new Date() })
    makeDue(db)
    alerts.length = 0
    await fb.runDueOpeningFallbacks(deps(db))
    ok(db.t("crmDelivery").find((d) => d.id === "sdr2").status === "cancelled", "timeout: resposta pendente do SDR cancelada (sem mensagem dobrada)")
    ok(alerts[0]?.includes("timeout"), "alerta com motivo timeout")
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "compondo", phone: "5511922220004" })
    const m = addMessage(db, a.id)
    await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: m })
    db.t("crmDelivery").push({ id: "sdr3", conversationId: a.id, userId: VESTO, kind: "ai_sdr", status: "sending", createdAt: new Date() })
    makeDue(db)
    await fb.runDueOpeningFallbacks(deps(db))
    ok(fbRow(db).status === "fallback_wait" && sdrOut(db).length === 0, "SDR compondo agora: espera mais 1 min antes de agir")
  }
  {
    process.env.AI_SDR_ENABLED = "false"
    const db = createDb()
    const a = seedConversation(db, { id: "off", phone: "5511922220005" })
    const m = addMessage(db, a.id)
    await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: m })
    makeDue(db)
    alerts.length = 0
    await fb.runDueOpeningFallbacks(deps(db))
    ok(sdrOut(db).length === 2 && alerts[0]?.includes("SDR desligado"), "SDR desligado: abertura fixa + alerta com motivo")
    process.env.AI_SDR_ENABLED = "true"
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "hist", phone: "5511922220006" })
    addMessage(db, a.id, { fromMe: true, at: new Date(Date.now() - 3600e3) })
    const m = addMessage(db, a.id)
    const out = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: m })
    ok(!out.scheduled && out.reason === "conversa_com_historico", "conversa com histórico: não agenda")
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "hum", phone: "5511922220007", tags: ["ATENDIMENTO HUMANO"] })
    const out = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: addMessage(db, a.id) })
    ok(!out.scheduled && out.reason === "atendimento_humano", "ATENDIMENTO HUMANO: não agenda")
    const b = seedConversation(db, { id: "lan", phone: "5585987530915" })
    const out2 = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: b.id, userId: VESTO }, message: addMessage(db, b.id) })
    ok(!out2.scheduled && out2.reason === "numero_bloqueado", "número bloqueado: não agenda")
    const c = seedConversation(db, { id: "grp", phone: "120363000000000000", remoteJid: "120363000000000000@g.us" })
    const out3 = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: c.id, userId: VESTO }, message: addMessage(db, c.id) })
    ok(!out3.scheduled, "grupo: não agenda")
    const d = seedConversation(db, { id: "outra", phone: "5511922220008", userId: "outra_conta" })
    const out4 = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: d.id, userId: "outra_conta" }, message: addMessage(db, d.id) })
    ok(!out4.scheduled, "outra conta: não agenda")
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "virou", phone: "5511922220009" })
    await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: addMessage(db, a.id) })
    addTag(db, a.contactId, "ATENDIMENTO HUMANO")
    makeDue(db)
    await fb.runDueOpeningFallbacks(deps(db))
    ok(fbRow(db).status === "cancelled" && fbRow(db).error === "atendimento_humano" && sdrOut(db).length === 0, "ATENDIMENTO HUMANO aplicado antes dos 3 min: cancela")
  }
  {
    process.env.AI_SDR_FALLBACK_ENABLED = "false"
    const db = createDb()
    const a = seedConversation(db, { id: "desl", phone: "5511922220010" })
    const out = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: addMessage(db, a.id) })
    ok(!out.scheduled, "AI_SDR_FALLBACK_ENABLED=false: nada agendado")
    delete process.env.AI_SDR_FALLBACK_ENABLED
  }
  {
    // número interno de teste: SDR forçado a falhar, mesmo com histórico e número bloqueado
    process.env.AI_SDR_FALLBACK_TEST_PHONES = "5545999049134,5548996928657"
    const db = createDb()
    const a = seedConversation(db, { id: "teste", phone: "5545999049134" })
    addMessage(db, a.id, { fromMe: true, at: new Date(Date.now() - 86400e3) })
    const out = await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: addMessage(db, a.id) })
    ok(out.scheduled && out.test, "número de teste: agenda mesmo com histórico/bloqueio")
    makeDue(db)
    alerts.length = 0
    await fb.runDueOpeningFallbacks(deps(db))
    ok(sdrOut(db).length === 2 && alerts[0]?.includes("teste: SDR forçado a falhar"), "número de teste: abertura + alerta (motivo teste)")
    ok(!fb.isTestPhone("5548996928657"), "número fora da lista interna (Raul) nunca vira número de teste")
    delete process.env.AI_SDR_FALLBACK_TEST_PHONES
  }
  {
    const db = createDb()
    const a = seedConversation(db, { id: "fila", phone: "5511922220011" })
    await fb.maybeScheduleOpeningFallback(deps(db), { conversation: { id: a.id, userId: VESTO }, message: addMessage(db, a.id) })
    db.t("crmDelivery").push({ id: "sdr9", conversationId: a.id, userId: VESTO, kind: "ai_sdr", status: "pending", scheduledAt: new Date(Date.now() - 1), createdAt: new Date() })
    const pending = db.t("crmDelivery").filter((d) => d.status === "pending")
    ok(pending.length === 1 && pending[0].id === "sdr9", "a linha do fallback não entra na fila normal (resposta do SDR não espera por ela)")
  }

  // ───────────────────────── 5) mensagens perdidas ─────────────────────────
  console.log("\n5) Mensagens recuperadas na reconexão")
  const rec = require("../src/lib/crmAiSdrRecovery")
  const sdr = require("../src/lib/crmAiSdrVesto")
  const sdrCalls = []
  const realReply = sdr.maybeReplyWithSdr
  sdr.maybeReplyWithSdr = async (d, { conversation, message }) => {
    sdrCalls.push({ conversationId: conversation.id, source: message.source })
    return { queued: true }
  }
  {
    const db = createDb()
    const runStart = new Date(Date.now() - 1000)
    const before = new Date(Date.now() - 3600e3)
    // existente: já tinha mensagens; recebeu uma importada nesta rodada
    const ex = seedConversation(db, { id: "exist", phone: "5581998132223" })
    db.t("crmConversation").find((c) => c.id === ex.id).createdAt = before
    addMessage(db, ex.id, { fromMe: true, at: before })
    const imp = addMessage(db, ex.id, { at: new Date(Date.now() - 600e3), body: "Bom dia, quero saber mais" })
    Object.assign(imp, { source: "import", createdAt: new Date() })
    // mensagem importada ANTES da rodada: nunca entra
    const oldImp = addMessage(db, ex.id, { at: before, body: "antiga" })
    Object.assign(oldImp, { source: "import", createdAt: before })
    // nova: criada pela importação
    const nv = seedConversation(db, { id: "nova", phone: "5511933330001" })
    const m1 = addMessage(db, nv.id, { at: new Date(Date.now() - 300e3), body: "oi, vi o anúncio" })
    Object.assign(m1, { source: "import", createdAt: new Date() })
    // nova, mas mensagem de 8h atrás
    const velha = seedConversation(db, { id: "velha", phone: "5511933330002" })
    const m2 = addMessage(db, velha.id, { at: new Date(Date.now() - 8 * 3600e3), body: "olá" })
    Object.assign(m2, { source: "import", createdAt: new Date() })
    // mensagem via webhook (não importada) não entra
    const wh = seedConversation(db, { id: "webhook", phone: "5511933330003" })
    const m3 = addMessage(db, wh.id, { body: "chegou normal" })
    Object.assign(m3, { source: "webhook", createdAt: new Date() })

    alerts.length = 0
    sdrCalls.length = 0
    const out = await rec.postProcessRecoveredMessages(deps(db), { userId: VESTO, runStart, reason: "teste" })
    ok(out.recovered === 3, `3 mensagens recuperadas nesta rodada (${out.recovered})`)
    ok(sdrCalls.length === 1 && sdrCalls[0].conversationId === "nova", "conversa NOVA importada: SDR responde (só ela)")
    ok(sdrCalls[0]?.source === "recovery", "SDR recebe a mensagem marcada como recuperada (não 'import')")
    ok(out.existing.includes("exist") && !sdrCalls.some((c) => c.conversationId === "exist"), "conversa existente: só registra, sem resposta automática")
    ok(out.newNotAnswered.includes("velha"), "conversa nova com mensagem de 8h: sem resposta automática")
    ok(alerts.length === 1 && alerts[0].includes("+5581998132223") && alerts[0].includes("só registrada") && alerts[0].includes("Bom dia, quero saber mais"), "alerta ao Leo com a lista (nome, telefone, horário, trecho)")
    ok(!alerts[0].includes("\"antiga\"") && !alerts[0].includes("chegou normal"), "nada que já estava no CRM entra na lista")
    ok(db.t("crmDelivery").some((d) => d.kind === "ai_sdr_fallback" && d.conversationId === "nova"), "conversa nova recuperada também ganha o fallback de 3 min")
  }
  {
    const db = createDb()
    const runStart = new Date(Date.now() - 1000)
    sdrCalls.length = 0
    for (let i = 0; i < rec.MAX_AUTO + 2; i += 1) {
      const c = seedConversation(db, { id: `n${i}`, phone: `55119444400${10 + i}` })
      const m = addMessage(db, c.id, { at: new Date(Date.now() - 60e3) })
      Object.assign(m, { source: "import", createdAt: new Date() })
    }
    const out = await rec.postProcessRecoveredMessages(deps(db), { userId: VESTO, runStart, reason: "teste" })
    ok(sdrCalls.length === rec.MAX_AUTO && out.newNotAnswered.length === 2, `limite de ${rec.MAX_AUTO} respostas automáticas por rodada`)
  }
  {
    const db = createDb()
    alerts.length = 0
    sdrCalls.length = 0
    const out = await rec.postProcessRecoveredMessages(deps(db), { userId: VESTO, runStart: new Date(), reason: "teste" })
    ok(out.recovered === 0 && alerts.length === 0 && sdrCalls.length === 0, "nada recuperado: nenhum envio, nenhum alerta")
    const out2 = await rec.postProcessRecoveredMessages(deps(db), { userId: "outra_conta", runStart: new Date(0), reason: "teste" })
    ok(out2.recovered === 0, "outra conta: ignorada")
  }
  {
    const db = createDb()
    db.t("crmMessage").push({ id: "x", userId: VESTO, conversationId: "c", fromMe: false, timestamp: new Date(Date.now() - 2 * 3600e3) })
    const ms = await rec.lookbackSinceLastMessage(db.prisma, VESTO)
    ok(Math.abs(ms - (2 * 3600e3 + 600e3)) < 5000, `janela = desde a última mensagem registrada + 10 min (${Math.round(ms / 60000)} min)`)
  }
  sdr.maybeReplyWithSdr = realReply

  console.log(`\n${pass} passaram, ${fail} falharam`)
  process.exit(fail ? 1 : 0)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})

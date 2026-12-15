/**
 * Rascunho da configuração, ferramentas MCP e pausa de emergência do SDR Vesto v2 (Fase 2).
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada é gravado nem enviado de verdade.
 *
 * Uso: node scripts/test-sdr-rascunho.js
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000"

const { createDb } = require("./lib/fakePrismaSdr")
let db = createDb()
// O MCP usa o prisma compartilhado: aponta para o banco em memória do teste atual.
const prismaPath = require.resolve("../src/lib/prisma")
const proxy = new Proxy({}, { get: (_, k) => db.prisma[k] })
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { prisma: proxy } }

const settings = require("../src/lib/crmAiSdrSettings")
const draftLib = require("../src/lib/crmAiSdrConfigDraft")
const pause = require("../src/lib/crmAiSdrPause")
const mcp = require("../src/lib/crmAiSdrMcp")
const cfg = require("../src/lib/crmAiSdrConfig")
const sent = []
require("../src/lib/mcpScheduledSend").sendCrmTextBurst = async (_d, { conversationId, parts }) => {
  sent.push({ conversationId, parts })
  return { ok: true, sentParts: parts.length, isActive: true }
}
require("../src/lib/leadAlert").sendAlertToLeo = async () => ({ ok: true })
const sdr = require("../src/lib/crmAiSdrVesto")
const fallback = require("../src/lib/crmAiSdrFallback")

const VESTO = cfg.VESTO_USER_ID
const MSG = "mensagens.agendamentoManual"
let pass = 0
let fail = 0
const ok = (cond, label, detail) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${!cond && detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`)
}
const code = (p) => p.then(() => "ok", (e) => e.code || e.message)
async function fresh() {
  db = createDb()
  await settings.refresh(db.prisma)
  await pause.getPause(db.prisma)
  sent.length = 0
}
const live = () => settings.get()[MSG]

async function testDraft() {
  console.log("\nRascunho, publicar, descartar")
  await fresh()
  const original = live()
  let d = await draftLib.saveDraft(db.prisma, { changes: { [MSG]: "texto novo" }, actorName: "Ana" })
  await settings.refresh(db.prisma)
  ok(d.exists && d.changes.length === 1 && d.changes[0].before === original && d.changes[0].after === "texto novo", "comparação mostra antes e depois")
  ok(live() === original && settings.currentVersion() === 0, "salvar rascunho não muda o que está no ar")
  ok((await draftLib.draftOverrides(db.prisma))[MSG] === "texto novo", "testar rascunho usa o texto do rascunho")
  ok((await code(draftLib.saveDraft(db.prisma, { changes: { "preco.plano1Preco": "abc" } }))) === "VALIDATION", "valor inválido é recusado")
  ok((await code(draftLib.saveDraft(db.prisma, { changes: { naoExiste: 1 } }))) === "VALIDATION", "campo desconhecido é recusado")
  const seen = d
  d = await draftLib.saveDraft(db.prisma, { changes: { "formato.debounceMinSeg": 20 }, channel: "mcp" })
  ok(d.changes.length === 2 && d.channel === "mcp", "segunda gravação mantém os outros campos do rascunho")
  const pub = (o) => draftLib.publishDraft(db.prisma, { rev: d.rev, expectedVersion: d.currentVersion, note: "teste de publicação", ...o })
  ok((await code(pub({ note: " " }))) === "VALIDATION", "publicar exige motivo")
  ok((await code(pub({ rev: seen.rev }))) === "CONFLICT", "não publica se o rascunho mudou depois da comparação")
  ok((await code(pub({ expectedVersion: 9 }))) === "CONFLICT", "não publica se a versão em vigor é outra")
  ok(settings.currentVersion() === 0, "nenhuma tentativa recusada publicou")
  const out = await pub()
  ok(out.version === 1 && live() === "texto novo", "publicar cria a v1 e passa a valer")
  ok(!(await draftLib.describeDraft(db.prisma)).exists, "rascunho some depois de publicado")
  ok(db.t("crmAiSdrConfigVersion")[0].note === "teste de publicação", "motivo fica no histórico")
  ok((await code(draftLib.saveDraft(db.prisma, { changes: { [MSG]: "texto novo" } }))) === "NO_CHANGE", "rascunho igual ao que está no ar não é criado")

  await draftLib.saveDraft(db.prisma, { changes: { [MSG]: original } })
  d = await draftLib.describeDraft(db.prisma)
  ok(d.changes.length === 1 && d.changes[0].after === original, "rascunho pode voltar um campo ao padrão")
  await draftLib.saveDraft(db.prisma, { remove: [MSG] })
  ok(!(await draftLib.describeDraft(db.prisma)).exists, "tirar o último campo apaga o rascunho")
  await draftLib.saveDraft(db.prisma, { changes: { [MSG]: "outro" } })
  await draftLib.discardDraft(db.prisma)
  ok(live() === "texto novo" && settings.currentVersion() === 1, "descartar não muda o que está no ar")
  ok((await code(draftLib.discardDraft(db.prisma))) === "NOT_FOUND", "descartar sem rascunho avisa")
}

async function testStale() {
  console.log("\nBase antiga")
  await fresh()
  await draftLib.saveDraft(db.prisma, { changes: { [MSG]: "do rascunho", "formato.debounceMinSeg": 20 } })
  await settings.saveVersion(db.prisma, { overrides: { [MSG]: "publicado por outra pessoa", "preco.plano1Preco": 1097 }, note: "x" })
  const d = await draftLib.describeDraft(db.prisma)
  ok(d.stale && d.baseVersion === 0 && d.currentVersion === 1, "avisa que o rascunho partiu de uma versão antiga")
  ok(d.conflicts.length === 1 && d.conflicts[0].key === MSG && d.conflicts[0].current === "publicado por outra pessoa", "aponta o campo que os dois mudaram", d.conflicts)
  const args = { rev: d.rev, expectedVersion: 1, note: "junta os dois" }
  ok((await code(draftLib.publishDraft(db.prisma, args))) === "STALE_DRAFT", "sem confirmação, não publica")
  await draftLib.publishDraft(db.prisma, { ...args, acceptStale: true })
  ok(live() === "do rascunho" && settings.get()["preco.plano1Preco"] === 1097, "publica por cima sem desfazer o que a outra pessoa publicou")
  ok((await code(settings.saveVersion(db.prisma, { overrides: { [MSG]: "z" }, expectedVersion: 1 }))) === "CONFLICT", "versão publicada no meio do caminho é barrada ao gravar")
  await settings.restoreVersion(db.prisma, { version: 1 })
  ok(live() === "publicado por outra pessoa" && settings.currentVersion() === 3, "restaurar cria versão nova")
}

async function testMcp() {
  console.log("\nMCP")
  await fresh()
  const phone = "5511987654321"
  await draftLib.saveDraft(db.prisma, { changes: { "raul.telefone": phone } })
  const out = await mcp.atualizarRascunhoSdr(VESTO, { alteracoes: { [MSG]: "via mcp" } })
  ok(out.existe && out.mudancas.length === 2, "atualizar_rascunho_sdr grava junto com o que já havia", out)
  ok(settings.currentVersion() === 0 && live() !== "via mcp", "atualizar_rascunho_sdr não publica")
  ok(!JSON.stringify(out).includes(phone) && JSON.stringify(out).includes("4321"), "telefone do rascunho sai mascarado")
  const p = await mcp.atualizarRascunhoSdr(VESTO, { alteracoes: { "raul.telefone": "5511999990000", [MSG]: "não pode gravar" } })
  ok(p.erro && (await mcp.diffRascunhoSdr(VESTO)).mudancas.find((m) => m.campo === MSG).depois === "via mcp", "telefone é recusado e nada do pedido é gravado")
  ok((await mcp.atualizarRascunhoSdr(VESTO, { remover: ["raul.telefone"] })).erro, "MCP também não tira telefone do rascunho")
  ok((await mcp.atualizarRascunhoSdr(VESTO, { alteracoes: { xyz: 1 } })).erro, "campo desconhecido é recusado")
  ok((await mcp.atualizarRascunhoSdr(VESTO, { alteracoes: { "preco.plano1Preco": -5 } })).detalhes?.length, "mesma validação do painel")
  const view = await mcp.verConfigSdr(VESTO)
  ok(view.rascunho.existe && view.pausado === false, "ver_config_sdr mostra rascunho e pausa")

  const sim = require("../src/lib/crmAiSdrSimulate")
  const real = sim.simulateSdrReply
  let got
  sim.simulateSdrReply = async (o) => ((got = o), { ok: true })
  const talk = { mensagens: [{ de: "lead", texto: "oi" }] }
  await mcp.testarSdr(VESTO, { ...talk, usar_rascunho: true })
  ok(got.overrides?.[MSG] === "via mcp", "testar_sdr com usar_rascunho usa o rascunho")
  await mcp.testarSdr(VESTO, talk)
  ok(got.overrides === null, "testar_sdr sem usar_rascunho continua na configuração em vigor")
  await mcp.testarSdr(VESTO, { ...talk, usar_rascunho: true, alteracoes: { [MSG]: "por cima" } })
  ok(got.overrides[MSG] === "por cima" && got.overrides["raul.telefone"] === phone, "alteracoes valem por cima do rascunho")

  const gone = await mcp.descartarRascunhoSdr(VESTO)
  ok(gone.descartado && !JSON.stringify(gone).includes(phone), "descartar devolve o que saiu, com telefone mascarado")
  got = null
  ok((await mcp.testarSdr(VESTO, { ...talk, usar_rascunho: true })).erro && !got, "testar rascunho inexistente avisa em vez de testar outra coisa")
  sim.simulateSdrReply = real

  await settings.saveVersion(db.prisma, { overrides: { "raul.telefone": phone }, note: "troca" })
  const versions = await mcp.listarVersoesSdr(VESTO, {})
  ok(versions.versoes.length === 1 && !JSON.stringify(versions).includes(phone), "listar_versoes_sdr mascara telefone")
  const calls = [mcp.diffRascunhoSdr, mcp.atualizarRascunhoSdr, mcp.descartarRascunhoSdr, mcp.listarVersoesSdr, mcp.testarSdr, mcp.verConfigSdr]
  const codes = await Promise.all(calls.map((f) => code(f("outra-conta", { alteracoes: { [MSG]: "x" }, mensagens: [] }))))
  ok(codes.every((c) => c === "FORBIDDEN"), "outra conta não acessa nenhuma ferramenta", codes)
  ok(db.t("crmAiAgentAudit").some((a) => a.channel === "mcp" && a.action === "sdr_rascunho_atualizado"), "gravações do MCP ficam na auditoria")

  const { createCrmMcpServer } = require("../src/mcp/createServer")
  const names = (id) => Object.keys(createCrmMcpServer(id)._registeredTools).filter((n) => /sdr/.test(n)).sort()
  ok(
    names(VESTO).join() === "atualizar_rascunho_sdr,descartar_rascunho_sdr,diff_rascunho_sdr,listar_versoes_sdr,testar_sdr,ver_config_sdr",
    "conector da Vesto lista as 6 ferramentas, nenhuma publica nem pausa",
    names(VESTO),
  )
  ok(names("outra-conta").length === 0, "conector de outra conta não lista nenhuma")
}

function seed(id, { history = [] } = {}) {
  db.t("crmContact").push({ id: `ct_${id}`, userId: VESTO, phone: "5545999049134", name: "Teste", archived: false, customFields: {} })
  db.t("crmConversation").push({ id, userId: VESTO, contactId: `ct_${id}`, remoteJid: "5545999049134@s.whatsapp.net", aiEnabled: true, createdAt: new Date() })
  history.forEach(([fromMe, body], i) => {
    const at = new Date(Date.now() - 3600e3 + i * 60e3)
    db.t("crmMessage").push({ id: `${id}_${i}`, conversationId: id, userId: VESTO, fromMe, source: fromMe ? "sdr" : null, body, timestamp: at, createdAt: at })
  })
}
const convo = (id) => db.prisma.crmConversation.findUnique({ where: { id } })
const delivery = (o) => {
  const row = { userId: VESTO, kind: "ai_sdr", status: "pending", scheduledAt: new Date(), createdAt: new Date(), ...o }
  db.t("crmDelivery").push(row)
  return row
}

async function testPause() {
  console.log("\nPausa de emergência")
  await fresh()
  const compose = async () => ({ text: "resposta", balloons: ["resposta"], model: "fake", costUsd: 0 })
  const deps = { prisma: db.prisma, io: null, composeSdrReply: compose }
  seed("a", { history: [[false, "oi"], [true, "olá"], [false, "quanto custa?"]] })
  const msg = { ...db.t("crmMessage")[2] }
  ok(!(await pause.isPaused(db.prisma)), "sem registro no banco = sem pausa")

  const p = await pause.setPaused(db.prisma, { paused: true, reason: "teste", actorName: "Ana" })
  ok(p.changed && p.paused && !(await pause.setPaused(db.prisma, { paused: true })).changed, "pausar duas vezes não muda nada")
  let r = await sdr.maybeReplyWithSdr(deps, { conversation: await convo("a"), message: msg })
  ok(r.skipped && r.reason === "sdr_pausado" && !db.t("crmDelivery").length, "mensagem do lead durante a pausa não gera resposta", r)
  ok(await sdr.isSdrCandidate(deps, await convo("a")), "conversa continua sendo do SDR (agente antigo não assume)")
  const flow = { ...(await convo("a")), sdrState: null }
  ok(cfg.shouldSuppressFlowForSdr("BOAS VINDAS", flow, { effectiveMode: "auto" }), "fluxos antigos continuam silenciados")

  const queued = delivery({ id: "d1", conversationId: "a" })
  await sdr.materializeSdrDelivery(deps, { ...queued })
  ok(queued.status === "cancelled" && queued.error === "sdr_pausado" && !sent.length, "resposta que já estava na fila não sai", queued)

  const at = Date.now() - 60e3
  const f1 = delivery({ id: "f1", conversationId: "a", kind: "ai_sdr_fu", scheduledAt: new Date(at), actionPayload: { touch: 2 } })
  const f2 = delivery({ id: "f2", conversationId: "a", kind: "ai_sdr_fu", scheduledAt: new Date(at + 3600e3), actionPayload: { touch: 3 } })
  await sdr.materializeSdrDelivery(deps, { ...f1 })
  ok(f1.status === "pending" && f1.scheduledAt > new Date() && !sent.length, "follow-up fica segurado, não é cancelado", f1)
  ok(Math.abs(f2.scheduledAt - f1.scheduledAt - 3600e3) < 2000, "espaçamento entre os toques é preservado")

  db.t("crmMessage").length = 0
  db.t("crmDelivery").length = 0
  const first = { id: "n1", conversationId: "a", userId: VESTO, fromMe: false, body: "oi", timestamp: new Date(), createdAt: new Date() }
  db.t("crmMessage").push(first)
  r = await fallback.maybeScheduleOpeningFallback(deps, { conversation: await convo("a"), message: first })
  ok(r.scheduled === false && r.reason === "sdr_pausado", "abertura fixa não é agendada na pausa", r)
  const fb = delivery({ id: "fb", conversationId: "a", kind: "ai_sdr_fallback", status: "fallback_wait", body: JSON.stringify({ at: first.timestamp }) })
  r = await fallback.runOpeningFallback(deps, fb)
  ok(r.reason === "sdr_pausado" && fb.status === "cancelled" && db.t("crmDelivery").length === 1, "abertura fixa já agendada não sai", r)

  db.t("crmConversation")[0].messages = [{ fromMe: false, timestamp: new Date() }]
  ok((await pause.waitingConversations(db.prisma, await pause.getPause(db.prisma))).length === 1, "painel lista quem escreveu na pausa e está sem resposta")
  db.t("crmConversation")[0].messages = [{ fromMe: true, timestamp: new Date() }]
  ok((await pause.waitingConversations(db.prisma, await pause.getPause(db.prisma))).length === 0, "sai da lista quando alguém responde")

  const broken = { crmAiSdrControl: { findUnique: async () => Promise.reject(new Error("banco fora")) } }
  ok(await pause.isPaused(broken), "banco falhou durante a pausa: continua pausado")
  ok(!(await settings.runWith({}, () => pause.isPaused(db.prisma))), "pausado, o Testar continua funcionando")

  await pause.setPaused(db.prisma, { paused: false, actorName: "Ana" })
  ok(!(await pause.isPaused(broken)), "retomar vale na hora")
  ok(!db.t("crmDelivery").some((d) => d.kind === "ai_sdr" && d.status === "pending"), "retomar não dispara resposta atrasada")
  const old = new Date(Date.now() - 3600e3)
  Object.assign(first, { timestamp: old, createdAt: old })
  const go = delivery({ id: "d2", conversationId: "a" })
  const slow = { ...deps, composeSdrReply: async () => (await pause.setPaused(db.prisma, { paused: true }), compose()) }
  await sdr.materializeSdrDelivery(slow, { ...go })
  ok(go.status === "cancelled" && go.error === "sdr_pausado" && !sent.length, "pausa durante a geração impede o envio", go)
  await pause.setPaused(db.prisma, { paused: false })
  const go2 = delivery({ id: "d3", conversationId: "a" })
  await sdr.materializeSdrDelivery(deps, { ...go2 })
  ok(go2.status === "sent" && sent.length === 1, "depois de retomar, responde normalmente", go2)
}

;(async () => {
  await testDraft()
  await testStale()
  await testMcp()
  await testPause()
  console.log(`\nRascunho, MCP e pausa do SDR: ${pass} ok / ${fail} falha(s)`)
  process.exit(fail ? 1 : 0)
})().catch((err) => {
  console.error(err)
  process.exit(1)
})

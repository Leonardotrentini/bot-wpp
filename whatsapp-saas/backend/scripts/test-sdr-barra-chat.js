/**
 * Barra do agente no Chat para as conversas do SDR Vesto v2 (e sem mudar a dos agentes do construtor).
 * Passa pelas rotas reais (/api/agents/conv/...), com banco EM MEMÓRIA e modelo/envio falsos: nada sai de verdade.
 *
 * Uso: node scripts/test-sdr-barra-chat.js
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000"

const { createDb } = require("./lib/fakePrismaSdr")
const { check, done } = require("./lib/fakePrismaAgents").makeChecker("Barra do Chat no SDR")
const db = createDb()
const usar = (m, exports) => (require.cache[require.resolve(m)] = { id: m, filename: m, loaded: true, exports })
usar("../src/lib/prisma", { prisma: db.prisma })
let escopo = null
usar("../src/lib/auth", { authMiddleware: (req, _res, next) => (Object.assign(req, escopo), next()) })

const cfg = require("../src/lib/crmAiSdrConfig")
const sdr = require("../src/lib/crmAiSdrVesto")
const VESTO = cfg.VESTO_USER_ID
const H = 3600_000
const emitidos = []
const io = { to: (sala) => ({ emit: (ev, p) => emitidos.push({ sala, ev, p }) }) }
const daVesto = { user: { sub: VESTO }, dataScope: { orgId: "org_vesto", isOwner: true, userIds: [VESTO] } }
const deFora = { user: { sub: "outro" }, dataScope: { orgId: "org_outra", isOwner: true, userIds: ["outro"] } }

const t = db.t
t("crmKanbanStage").push(
  { id: "e1", userId: VESTO, name: "Novo", sortOrder: 0 },
  { id: "e2", userId: VESTO, name: "Qualificado", sortOrder: 1 },
  { id: "e3", userId: VESTO, name: "Descarte", sortOrder: 2 },
  { id: "x1", userId: "outro", name: "Etapa alheia", sortOrder: 0 },
)
let n = 0
function conversa({ userId = VESTO, etapa = "e1", contato = {}, jid = null } = {}) {
  const id = `c${++n}`
  const phone = `55119${String(10000000 + n)}`
  t("crmContact").push({ id: `p_${id}`, userId, name: "Lead", phone, notes: "", customFields: {}, ...contato })
  t("crmConversation").push({ id, userId, contactId: `p_${id}`, remoteJid: jid || `${phone}@s.whatsapp.net`, kanbanStageId: etapa, aiEnabled: true, createdAt: new Date() })
  return id
}
const tag = (conv, name) => {
  if (!t("crmTag").some((x) => x.id === name)) t("crmTag").push({ id: name, userId: VESTO, name })
  t("crmContactTag").push({ id: `l${++n}`, contactId: `p_${conv}`, tagId: name })
}
const fila = (conv, kind, horas, extra = {}) => {
  const row = { id: `d${++n}`, userId: VESTO, conversationId: conv, kind, status: "pending", scheduledAt: new Date(Date.now() + horas * H), createdAt: new Date(), ...extra }
  t("crmDelivery").push(row)
  return row
}
const linha = (id) => t("crmDelivery").find((d) => d.id === id)
const estado = (conv) => t("crmAiSdrState").find((s) => s.conversationId === conv)

async function main() {
  const express = require("express")
  const app = express()
  app.use(express.json())
  app.use("/a", require("../src/routes/crmAgentsV2").createAgentsV2Router({ io }))
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)) })
  const base = `http://127.0.0.1:${srv.address().port}/a/conv/`
  const pede = async (conv, rota, body, quem = daVesto) => {
    escopo = quem
    const r = await fetch(base + `${conv}/${rota}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})
    return { status: r.status, ...(await r.json()) }
  }
  const painel = (conv, quem) => pede(conv, "panel", null, quem)

  // ── ver ──
  let c = conversa()
  let p = await painel(c)
  check("aparece mesmo sem o SDR ter agido", p.hasAgent && p.sistema === "sdr" && p.agent.status === "auto" && p.situacao.key === "ativo" && p.events.length === 0, p)
  check("etapas só da própria conta", p.stages.map((s) => s.key).join() === "e1,e2,e3" && p.state.stageKey === "e1", p.stages)
  check("abrir a barra não grava nada", !estado(c) && !t("crmAiSdrEvent").length)
  check("outra empresa não enxerga (404)", (await painel(c, deFora)).status === 404)
  check("outra empresa não controla (404)", (await pede(c, "control", { action: "assumir" }, deFora)).status === 404 && !estado(c))
  check("grupo não tem barra", (await painel(conversa({ jid: "123@g.us" }))).hasAgent === false)

  c = conversa({ contato: { customFields: { instagram: "loja.x", faturamento_mensal: 20000 }, notes: "nota minha\n[SDR] Instagram salvo: @loja.x\n[SDR] Vende moda fitness\n[SDR] FU1 às 10:00 — ângulo: x" } })
  const agora = Date.now()
  const ev = (type, payload, min) => t("crmAiSdrEvent").push({ id: `ev${++n}`, conversationId: c, userId: VESTO, type, payload, createdAt: new Date(agora - min * 60000) })
  ev("auto_sent", { parts: 2, fuTouch: null }, 5)
  ev("auto_sent", { parts: 1, fuTouch: 2 }, 3)
  ev("lid_unified", { from: "x" }, 2)
  t("crmContactActivity").push({ id: "at1", contactId: `p_${c}`, userId: VESTO, type: "ai_tool", payload: { action: "add_tag", tagName: "QUALIFICADO", source: "sdr" }, createdAt: new Date(agora - 4 * 60000) })
  p = await painel(c)
  check("ficha e anotações", p.state.ficha.instagram === "@loja.x" && /20\.000/.test(p.state.ficha.faturamento) && p.state.notas.join() === "Vende moda fitness", p.state)
  check("histórico em português, em ordem, sem evento interno", p.events.map((e) => `${e.rotulo}|${e.payload.motivo}`).join(";") === "follow-up 2|;aplicou tag|QUALIFICADO;respondeu|2 balões", p.events)

  c = conversa({ etapa: "e3" })
  check("etapa que bloqueia follow-up aparece", /sem follow-up \(etapa Descarte\)/.test((await painel(c)).situacao.texto))
  c = conversa({ contato: { phone: "5500000000000" } })
  check("telefone bloqueado aparece", (await painel(c)).situacao.key === "bloqueado")

  // ── pausar ──
  c = conversa()
  t("crmAiSdrState").push({ id: "s1", conversationId: c, userId: VESTO, enabled: true, modeOverride: "auto", pausedUntil: null })
  const resp = fila(c, cfg.KIND, 0.01)
  const fuDentro = fila(c, cfg.KIND_FU, 5, { actionPayload: { touch: 1, angle: "a" } })
  const fuFora = fila(c, cfg.KIND_FU, 50, { actionPayload: { touch: 2, angle: "b" } })
  let r = await pede(c, "control", { action: "pausar", hours: 24 })
  check("pausar: resposta e follow-up de dentro da pausa não saem; o de depois fica", r.ok && linha(resp.id).status === "cancelled" && linha(fuDentro.id).status === "cancelled" && linha(fuFora.id).status === "pending")
  check("pausar: o SDR não responde e o modo não muda", (await sdr.shouldSkipSdr({ prisma: db.prisma }, { id: c })).reason === "paused_24h" && estado(c).modeOverride === "auto", estado(c))
  p = await painel(c)
  check("pausar: a barra mostra até quando", p.situacao.key === "pausado" && p.situacao.ate && p.events[0].payload.motivo === "pausar", p)
  check("pausar: avisa a tela", emitidos.some((e) => e.ev === "crm:sdr_state" && e.p.conversationId === c))
  estado(c).pausedUntil = new Date(Date.now() - 1000)
  check("fim da pausa: volta sozinho ao automático", (await sdr.shouldSkipSdr({ prisma: db.prisma }, { id: c })).skip === false && (await painel(c)).situacao.key === "ativo")

  // ── assumir / devolver ──
  c = conversa()
  const fuAss = fila(c, cfg.KIND_FU, 5, { actionPayload: { touch: 1 } })
  r = await pede(c, "control", { action: "assumir" })
  p = await painel(c)
  check("assumir: tag ATENDIMENTO HUMANO, IA desligada e fila parada", r.ok && p.situacao.key === "humano" && p.state.enabled === false && linha(fuAss.id).status === "cancelled" && t("crmConversation").find((x) => x.id === c).aiEnabled === false, p)
  check("assumir: o SDR não responde", (await sdr.shouldSkipSdr({ prisma: db.prisma }, { id: c })).skip === true)
  check("assumir: um item só no histórico", p.events.length === 1 && p.events[0].payload.motivo === "assumir", p.events)
  r = await pede(c, "control", { action: "devolver" })
  p = await painel(c)
  check("devolver: tira a tag e o SDR volta", r.ok && p.situacao.key === "ativo" && p.state.enabled && (await sdr.shouldSkipSdr({ prisma: db.prisma }, { id: c })).skip === false, p)
  check("devolver: sem mensagem do lead, nada entra na fila", !t("crmDelivery").some((d) => d.conversationId === c && d.status === "pending"))
  c = conversa()
  await pede(c, "control", { action: "assumir" })
  t("crmMessage").push({ id: "m1", conversationId: c, userId: VESTO, fromMe: false, body: "oi, ainda tem?", timestamp: new Date(), createdAt: new Date() })
  await pede(c, "control", { action: "devolver" })
  check("devolver: se a última mensagem é do lead, o SDR responde", t("crmDelivery").filter((d) => d.conversationId === c && d.kind === cfg.KIND && d.status === "pending").length === 1)
  c = conversa()
  tag(c, "ATENDIMENTO HUMANO")
  t("crmAiSdrEvent").push({ id: "esc", conversationId: c, userId: VESTO, type: "escalated", payload: { reason: "quer falar com o Leo" }, createdAt: new Date() })
  check("passou para humano: mostra o motivo", (await painel(c)).situacao.texto === "humano atendendo (quer falar com o Leo)")

  // ── modo ──
  c = conversa()
  await pede(c, "control", { action: "modo", mode: "rascunho" })
  p = await painel(c)
  check("modo: só sugerir", p.agent.status === "rascunho" && p.state.modeOverride === "rascunho" && estado(c).modeOverride === "draft")
  await pede(c, "control", { action: "modo", mode: null })
  check("modo: volta ao padrão", (await painel(c)).agent.status === "auto" && estado(c).modeOverride === null)
  check("modo ou ação inválida: recusa", (await pede(c, "control", { action: "modo", mode: "x" })).status === 400 && (await pede(c, "control", { action: "apagar" })).status === 400)

  // ── follow-ups ──
  c = conversa()
  const f = [30, 54, 78].map((h, i) => fila(c, cfg.KIND_FU, h, { actionPayload: { touch: i + 1, angle: `ang${i + 1}` } }))
  const antes = f.map((x) => new Date(x.scheduledAt).getTime())
  p = await painel(c)
  check("follow-ups aparecem na ordem", p.pending.map((x) => `${x.kind}${x.actionPayload.touchIndex}${x.actionPayload.angulo}`).join() === "agent_fu0ang1,agent_fu1ang2,agent_fu2ang3", p.pending)
  r = await pede(c, `followups/${f[1].id}/postpone`, { ate: new Date().toISOString() })
  const depois = f.map((x) => new Date(linha(x.id).scheduledAt).getTime())
  check("adiar: move este e os próximos, mantendo a ordem", r.adiados === 2 && depois[0] === antes[0] && depois[1] > antes[1] && depois[2] > depois[1] && depois.slice(1).every((d) => cfg.isWithinSendWindow(new Date(d))), { antes, depois, r })
  r = await pede(c, `followups/${f[0].id}/cancel`, {})
  check("cancelar: só este", r.ok && linha(f[0].id).status === "cancelled" && linha(f[1].id).status === "pending")
  check("follow-up de outra conversa: 404", (await pede(conversa(), `followups/${f[1].id}/cancel`, {})).status === 404 && linha(f[1].id).status === "pending")
  linha(f[2].id).status = "sending"
  check("follow-up já saindo: recusa em vez de fingir", (await pede(c, `followups/${f[2].id}/cancel`, {})).status === 404 && linha(f[2].id).status === "sending")

  // ── agentes do construtor: nada muda ──
  const o = conversa({ userId: "outro", etapa: "x1" })
  check("outra conta sem agente: resposta igual à de antes", JSON.stringify(await painel(o, deFora)) === '{"status":200,"hasAgent":false}')
  t("crmAiAgentConvState").push({ id: "av2", conversationId: o, organizationId: "org_outra", userId: "outro", agentId: "ag", enabled: true, ficha: {}, marcos: [] })
  p = await painel(o, deFora)
  const direto = await require("../src/lib/agents/engine").conversationPanel(db.prisma, { conversationId: o, organizationId: "org_outra" })
  delete p.status
  check("agente do construtor: painel idêntico ao do motor", p.hasAgent && !("sistema" in p) && JSON.stringify(p) === JSON.stringify(direto), p)
  await pede(o, "control", { action: "pausar", hours: 24 }, deFora)
  check("agente do construtor: controle vai para ele, não para o SDR", t("crmAiAgentConvState").find((s) => s.conversationId === o).pausedUntil && !estado(o))

  // ── SDR desligado no servidor: volta a tela de antes ──
  process.env.AI_SDR_ENABLED = "false"
  check("SDR desligado no servidor: sem barra", (await painel(conversa())).hasAgent === false)
  srv.close()
  done()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

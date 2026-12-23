/**
 * Barra do agente no Chat para as conversas atendidas pelo SDR Vesto v2.
 * Mesmo formato de engine.conversationPanel (agentes do construtor), para a tela ser uma só.
 *
 * Só lê e controla UMA conversa. Assumir/devolver/modo usam as funções que já existem no SDR
 * (as mesmas do interruptor "Atendimento por IA"); aqui não se mexe em como o SDR responde.
 */

const cfg = require("./crmAiSdrConfig")

const DIA_MS = 86400_000
const NOME = "SDR Vesto"

const erro = (status, code, message) => Object.assign(new Error(message), { status, code })

function parseCf(v) {
  if (v && typeof v === "object") return v
  try {
    return JSON.parse(v || "{}") || {}
  } catch {
    return {}
  }
}

/** Esta conversa é do SDR? (conta da Vesto, SDR ligado no servidor, fora de grupo) */
function atende(conv) {
  return Boolean(conv) && cfg.isSdrGloballyEnabled() && cfg.isVestoOfficialUser(conv.userId) && !cfg.isGroupOrBroadcast(conv.remoteJid)
}

const carregar = (prisma, conversationId) =>
  prisma.crmConversation.findUnique({
    where: { id: conversationId },
    include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
  })

function fichaDe(contact) {
  const cf = parseCf(contact?.customFields)
  const ficha = {}
  if (cf.instagram) ficha.instagram = `@${String(cf.instagram).replace(/^@/, "")}`
  if (cf.faturamento_faixa) ficha.faturamento = String(cf.faturamento_faixa)
  else if (Number(cf.faturamento_mensal) > 0) ficha.faturamento = `R$ ${Number(cf.faturamento_mensal).toLocaleString("pt-BR")}/mês`
  return ficha
}

/** Últimas anotações do SDR, sem as que só registram follow-up ou repetem a ficha. */
function notasDe(contact) {
  return String(contact?.notes || "")
    .split(/\n+/)
    .filter((l) => /^\[SDR\]/i.test(l))
    .map((l) => l.replace(/^\[SDR\]\s*/i, "").trim())
    .filter((l) => l && !/^(FU\d+ às|Instagram salvo:|Faturamento:)/i.test(l))
    .slice(-3)
}

const MOTIVO = {
  vencida: "a resposta passou da hora",
  ja_respondida: "já estava respondida",
  human_outbound: "uma pessoa respondeu",
  new_inbound: "o lead escreveu de novo",
  manual_stop: "desligado no Chat",
  idle_expired: "tempo esgotado",
  cleared: "",
  lid_gemeo_sem_unificacao: "possível contato duplicado",
}
const motivo = (r) => (r == null ? "" : MOTIVO[r] ?? String(r).replace(/^tag:/, "tag ").replace(/^regra:/, "regra ").slice(0, 160))
const ACAO = { pausar: "pausar", assumir: "assumir", desligar: "desligar", devolver: "devolver ao SDR", ligar: "ligar", modo: "mudar modo", cancelar_fu: "cancelar follow-up", adiar_fu: "adiar follow-ups 1 dia" }
const MODO = { rascunho: "só sugerir", auto: "automático" }

/** Evento gravado → [rótulo, detalhe]. O que não está aqui é controle interno e não aparece na barra. */
const EVENTO = {
  auto_sent: (p) => [p.fuTouch ? `follow-up ${p.fuTouch}` : "respondeu", Number(p.parts) > 1 ? `${p.parts} balões` : ""],
  audio_enviado: (p) => ["respondeu em áudio", Number(p.duracaoSeg) > 0 ? `${p.duracaoSeg}s` : ""],
  audio_em_texto: (p) => ["áudio virou texto", motivo(p.motivo)],
  opening_fixed: () => ["abertura fixa", ""],
  campanha_iniciada: (p) => ["entrou na campanha", [p.nome, p.etapaInexistente ? `etapa "${p.etapaInexistente}" não existe` : ""].filter(Boolean).join(" · ")],
  video_enviado: () => ["enviou o vídeo da campanha", ""],
  video_em_texto: (p) => ["vídeo virou texto", motivo(p.motivo)],
  draft_created: () => ["sugeriu uma resposta", ""],
  draft_approved: () => ["sugestão enviada", ""],
  draft_discarded: (p) => ["sugestão descartada", motivo(p.reason)],
  escalated: (p) => ["passou para humano", motivo(p.reason)],
  rule_fired: (p) => ["acionou uma regra", motivo(p.reason)],
  qualified: (p) => ["qualificou", p.tag || p.stage || ""],
  scheduled: (p) => ["agendou", p.stage || ""],
  manual_schedule_request: (p) => ["pediu horário", [p.dayPref, p.period].filter(Boolean).join(" · ")],
  downsell_interest: (p) => ["interesse na consultoria", String(p.summary || "").slice(0, 160)],
  fu_scheduled: (p) => ["agendou follow-ups", p.scheduled ? `${p.scheduled} toque(s)` : ""],
  paused_manual: () => ["pausou (humano respondeu)", ""],
  paused_inbound: () => ["não respondeu", "SDR pausado no painel"],
  reply_skipped: (p) => ["não respondeu", motivo(p.reason)],
  send_blocked: (p) => ["erro no envio", motivo(p.reason || p.code)],
  sdr_fallback_text: () => ["resposta de reserva", ""],
  auto_continue_on: () => ["automático ligado", ""],
  auto_continue_off: (p) => ["automático desligado", motivo(p.reason)],
  raul_package_sent: () => ["enviou para o Raul", ""],
  raul_manual_send: () => ["enviou para o Raul", "manual"],
  hot_lead_stalled_alert: () => ["alerta", "lead quente parado"],
  // A barra já grava o próprio clique (controle_chat): estes só aparecem quando vieram de outro lugar.
  sdr_released: (p) => (p.source === "barra_chat" ? null : ["devolvido ao SDR", ""]),
  sdr_held: (p) => (p.source === "barra_chat" ? null : ["desligado na conversa", ""]),
  controle_chat: (p) => ["controle", `${ACAO[p.action] || p.action || ""}${p.action === "modo" ? `: ${MODO[p.mode] || "padrão do SDR"}` : ""}`],
}
const FERRAMENTA = { add_tag: (p) => ["aplicou tag", p.tagName || ""], move_stage: (p) => ["mudou etapa", p.stageName || ""] }

function eventosDe(events, atividades) {
  const itens = []
  for (const e of events) {
    const r = EVENTO[e.type]?.(e.payload && typeof e.payload === "object" ? e.payload : {})
    if (r) itens.push({ id: e.id, type: e.type === "send_blocked" ? "erro" : e.type, rotulo: r[0], payload: { motivo: r[1] }, createdAt: e.createdAt })
  }
  for (const a of atividades) {
    const r = a.payload?.source === "sdr" ? FERRAMENTA[a.payload.action]?.(a.payload) : null
    if (r) itens.push({ id: a.id, type: a.type, rotulo: r[0], payload: { motivo: r[1] }, createdAt: a.createdAt })
  }
  return itens.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 20)
}

/** Quem está atendendo agora, na mesma ordem em que o SDR decide se responde (shouldSkipSdr). */
async function situacaoDe(prisma, { conv, state, events, now }) {
  const tagNames = (conv.contact?.tags || []).map((l) => l.tag?.name).filter(Boolean)
  const etapa = conv.kanbanStage?.name || null
  const block = require("./crmAiSdrFollowUp").sdrBlockInfo({ tagNames, stageName: etapa, phones: [conv.remoteJid, conv.contact?.phone] })
  if (block.off === "telefone bloqueado") return { key: "bloqueado", texto: "SDR desligado (telefone bloqueado)" }
  const humano = tagNames.some((t) => /atendimento\s*humano/i.test(t))
  if (humano || state?.enabled === false) {
    // Motivo só se a última troca de mão foi o SDR passando para uma pessoa (lastEscalateReason pode ser antigo).
    const troca = events.find((e) => ["escalated", "sdr_held", "sdr_released"].includes(e.type))
    const porque = troca?.type === "escalated" ? motivo(troca.payload?.reason) : ""
    if (humano) return { key: "humano", texto: `humano atendendo${porque ? ` (${porque.slice(0, 80)})` : ""}` }
    return { key: "humano", texto: `SDR desligado na conversa${block.off ? ` (${block.off})` : ""}` }
  }
  if (state?.pausedUntil && new Date(state.pausedUntil) > now) return { key: "pausado", texto: "pausado", ate: state.pausedUntil }
  if (etapa && require("./crmAiSdrSettings").tagMatches("onde.etapasNaoResponde", etapa)) return { key: "etapa", texto: `SDR não responde na etapa ${etapa}` }
  if (await require("./crmAiSdrPause").isPaused(prisma)) return { key: "pausa_geral", texto: "SDR pausado no painel" }
  return { key: "ativo", texto: `SDR atendendo${block.fuBlocked ? ` · sem follow-up (${block.fuBlocked})` : ""}` }
}

/** Etapas do quadro em que a conversa está (sem etapa = quadro padrão). */
async function etapasDe(prisma, conv) {
  const { defaultBoardStageWhere, defaultBoardId } = require("./crmQuadros")
  const quadro = conv.kanbanStage?.quadroId
  const where = quadro && quadro !== defaultBoardId(conv.userId) ? { userId: conv.userId, quadroId: quadro } : defaultBoardStageWhere(conv.userId)
  const rows = await prisma.crmKanbanStage.findMany({ where, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } })
  return rows.map((s) => ({ key: s.id, nome: s.name }))
}

async function conversationPanel(prisma, { conversationId, now = new Date() }) {
  const conv = await carregar(prisma, conversationId)
  if (!atende(conv)) return { hasAgent: false }
  await require("./crmAiSdrSettings").ensureFresh(prisma)
  const [state, stages, pending, events, atividades] = await Promise.all([
    prisma.crmAiSdrState.findUnique({ where: { conversationId } }),
    etapasDe(prisma, conv),
    prisma.crmDelivery.findMany({
      where: { conversationId, status: "pending", kind: { in: [cfg.KIND, cfg.KIND_FU] } },
      orderBy: { scheduledAt: "asc" },
      select: { id: true, kind: true, scheduledAt: true, actionPayload: true },
    }),
    prisma.crmAiSdrEvent.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: 40 }),
    conv.contactId ? prisma.crmContactActivity.findMany({ where: { contactId: conv.contactId, type: "ai_tool" }, orderBy: { createdAt: "desc" }, take: 20 }) : [],
  ])
  const situacao = await situacaoDe(prisma, { conv, state, events, now })
  return {
    hasAgent: true,
    sistema: "sdr",
    agent: { id: "sdr", name: NOME, status: cfg.resolveEffectiveSdrMode(state) === "auto" ? "auto" : "rascunho" },
    state: {
      enabled: state?.enabled !== false,
      modeOverride: state?.modeOverride === "draft" ? "rascunho" : state?.modeOverride === "auto" ? "auto" : null,
      pausedUntil: state?.pausedUntil || null,
      stageKey: conv.kanbanStageId || null,
      ficha: fichaDe(conv.contact),
      notas: notasDe(conv.contact),
    },
    situacao,
    stage: conv.kanbanStage ? { key: conv.kanbanStage.id, nome: conv.kanbanStage.name } : null,
    stages,
    pending: pending.map((p) => ({
      id: p.id,
      kind: p.kind === cfg.KIND_FU ? "agent_fu" : "agent",
      scheduledAt: p.scheduledAt,
      actionPayload: p.kind === cfg.KIND_FU ? { touchIndex: Math.max(0, Number(p.actionPayload?.touch || 1) - 1), angulo: p.actionPayload?.angle || "" } : {},
    })),
    draft: null, // a sugestão do SDR já tem cartão próprio no Chat (SdrDraftPanel)
    events: eventosDe(events, atividades),
  }
}

async function exigir(prisma, conversationId) {
  const conv = await carregar(prisma, conversationId)
  if (!atende(conv)) throw erro(404, "NOT_FOUND", "Esta conversa não é atendida pelo SDR.")
  return conv
}

const registrar = (prisma, conv, payload) =>
  require("./crmAiSdrLearning").trackEvent(prisma, { conversationId: conv.id, contactId: conv.contactId, userId: conv.userId, type: "controle_chat", payload })

function avisarTela(deps, conv) {
  if (deps.io) deps.io.to(`user:${conv.userId}`).emit("crm:sdr_state", { conversationId: conv.id, reason: "controle_chat" })
}

/** Pausa só esta conversa. O modo (automático/sugerir) fica como está: ao fim da pausa ela volta ao que era. */
async function pausar(deps, conv, horas, now = new Date()) {
  const { prisma } = deps
  const until = new Date(now.getTime() + Math.min(720, Math.max(1, Number(horas) || 24)) * 3600_000)
  await prisma.crmAiSdrState.upsert({
    where: { conversationId: conv.id },
    create: { conversationId: conv.id, userId: conv.userId, enabled: true, pausedUntil: until },
    update: { pausedUntil: until },
  })
  // Resposta na fila não sai. Follow-ups que cairiam dentro da pausa também não (o SDR já os descartaria na hora).
  await prisma.crmDelivery.updateMany({
    where: { conversationId: conv.id, kind: cfg.KIND, status: { in: ["pending", "sending"] } },
    data: { status: "cancelled", error: "paused_chat" },
  })
  await prisma.crmDelivery.updateMany({
    where: { conversationId: conv.id, kind: cfg.KIND_FU, status: "pending", scheduledAt: { lte: until } },
    data: { status: "cancelled", error: "paused_chat" },
  })
  return until
}

async function control(deps, { conversationId, action, hours = null, mode = null, actor = null }) {
  const { prisma } = deps
  const conv = await exigir(prisma, conversationId)
  const sdr = require("./crmAiSdrVesto")
  const alvo = { conversationId: conv.id, userId: conv.userId }
  if (action === "pausar") {
    await pausar(deps, conv, hours)
  } else if (action === "assumir" || action === "desligar") {
    await sdr.holdSdrForConversation(deps, { ...alvo, source: "barra_chat" })
  } else if (action === "devolver" || action === "ligar") {
    const out = await sdr.releaseSdrForConversation(deps, { ...alvo, source: "barra_chat" })
    if (out?.ok === false) throw erro(400, "RELEASE_FAILED", "Não consegui devolver a conversa ao SDR.")
  } else if (action === "modo") {
    if (![null, "rascunho", "auto"].includes(mode)) throw erro(400, "VALIDATION", "Modo inválido.")
    await sdr.setConversationSdrMode(deps, { ...alvo, mode: mode === "rascunho" ? "draft" : mode })
  } else throw erro(400, "VALIDATION", "Ação inválida.")
  await registrar(prisma, conv, { action, ...(action === "modo" ? { mode } : {}), actor })
  avisarTela(deps, conv)
  return { ok: true }
}

async function acharFollowUp(prisma, conv, deliveryId) {
  const row = await prisma.crmDelivery.findFirst({ where: { id: deliveryId, conversationId: conv.id, kind: cfg.KIND_FU, status: "pending" } })
  if (!row) throw erro(404, "NOT_FOUND", "Follow-up não encontrado ou já enviado.")
  return row
}

async function cancelFollowUp(deps, { conversationId, deliveryId, actor = null }) {
  const { prisma } = deps
  const conv = await exigir(prisma, conversationId)
  const row = await acharFollowUp(prisma, conv, deliveryId)
  // status no where: se o envio começou neste instante, não finge que cancelou.
  const out = await prisma.crmDelivery.updateMany({ where: { id: row.id, status: "pending" }, data: { status: "cancelled", error: "cancelado_no_chat" } })
  if (!out.count) throw erro(409, "CONFLICT", "Este follow-up já está sendo enviado.")
  await registrar(prisma, conv, { action: "cancelar_fu", touch: row.actionPayload?.touch || null, actor })
  return { ok: true }
}

/** Adia 1 dia este toque e os seguintes, para a ordem e o espaço entre eles não mudarem. */
async function postponeFollowUp(deps, { conversationId, deliveryId, actor = null }) {
  const { prisma } = deps
  const conv = await exigir(prisma, conversationId)
  const row = await acharFollowUp(prisma, conv, deliveryId)
  const rows = await prisma.crmDelivery.findMany({
    where: { conversationId: conv.id, kind: cfg.KIND_FU, status: "pending", scheduledAt: { gte: new Date(row.scheduledAt) } },
    orderBy: { scheduledAt: "desc" },
  })
  let adiados = 0
  for (const r of rows) {
    const at = cfg.clampProactiveAt(new Date(new Date(r.scheduledAt).getTime() + DIA_MS))
    adiados += (await prisma.crmDelivery.updateMany({ where: { id: r.id, status: "pending" }, data: { scheduledAt: at } })).count
  }
  if (!adiados) throw erro(409, "CONFLICT", "Este follow-up já está sendo enviado.")
  await registrar(prisma, conv, { action: "adiar_fu", touch: row.actionPayload?.touch || null, adiados, actor })
  return { ok: true, adiados }
}

module.exports = { atende, conversationPanel, control, cancelFollowUp, postponeFollowUp }

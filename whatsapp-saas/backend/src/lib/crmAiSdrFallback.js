/**
 * Fallback da abertura (SDR Vesto v2).
 *
 * Conversa NOVA (a mensagem do lead é a primeira da conversa) que não recebe nenhuma resposta
 * nossa em 3 min — erro, timeout ou SDR desligado — recebe a abertura fixa (msg 01 + msg 02)
 * e o Leo recebe um alerta com nome, telefone e motivo.
 *
 * Segurança:
 *  - só é agendado no momento em que a mensagem do lead chega (nunca por varredura, deploy ou boot);
 *  - não dispara com ATENDIMENTO HUMANO, número bloqueado, grupo, nem se já houve qualquer resposta;
 *  - a linha fica com status próprio ("fallback_wait"), fora da fila normal, para não atrasar o SDR;
 *  - AI_SDR_FALLBACK_ENABLED=false desliga tudo.
 *
 * Teste: AI_SDR_FALLBACK_TEST_PHONES (só números internos) — nesses números o SDR é tratado como
 * "forçado a falhar", a regra de conversa nova e o bloqueio de número são ignorados.
 */

const KIND_FALLBACK = "ai_sdr_fallback"
const STATUS_WAIT = "fallback_wait"
const FALLBACK_SOURCE_ID = "sdr:fallback"
const FALLBACK_DELAY_MS = Math.max(30_000, Number(process.env.AI_SDR_FALLBACK_DELAY_MS || 3 * 60 * 1000))
const RECHECK_MS = 60_000
const MAX_RECHECKS = 3

const cfg = () => require("./crmAiSdrConfig")
const digits = (v) => String(v || "").replace(/\D/g, "")

function fallbackEnabled() {
  const raw = String(process.env.AI_SDR_FALLBACK_ENABLED ?? "true").trim().toLowerCase()
  return !["0", "false", "off", "no", "nao", "não"].includes(raw)
}

/** Números internos de teste: SDR forçado a falhar. Só aceita os números internos permitidos. */
const INTERNAL_TEST_PHONES = ["5545999061907", "554599061907", "5545999049134", "554599049134"]
function testPhones() {
  return String(process.env.AI_SDR_FALLBACK_TEST_PHONES || "")
    .split(/[,;\s]+/)
    .map(digits)
    .filter((p) => INTERNAL_TEST_PHONES.includes(p))
}
function isTestPhone(phoneOrJid) {
  const d = digits(phoneOrJid)
  if (!d) return false
  return testPhones().some((t) => d === t || d.endsWith(t.slice(-8)))
}

const isHumanTag = (name) => /atendimento\s*humano/i.test(String(name || ""))

/** Por que o fallback NÃO pode agir nesta conversa (ou null). */
function exclusionReason(conversation) {
  const c = cfg()
  if (!conversation) return "sem_conversa"
  if (String(conversation.userId) !== String(c.VESTO_USER_ID)) return "fora_vesto"
  if (c.isGroupOrBroadcast(conversation.remoteJid)) return "grupo"
  const tags = (conversation.contact?.tags || []).map((l) => l.tag?.name).filter(Boolean)
  if (tags.some(isHumanTag)) return "atendimento_humano"
  const test = isTestPhone(conversation.remoteJid) || isTestPhone(conversation.contact?.phone)
  if (!test && (c.phoneMatchesBlocked(conversation.remoteJid) || c.phoneMatchesBlocked(conversation.contact?.phone))) {
    return "numero_bloqueado"
  }
  return null
}

/**
 * Chamado quando uma mensagem do lead chega. Agenda a checagem de 3 min se a conversa é nova.
 * Idempotente por conversa (no máximo um fallback por conversa).
 */
async function maybeScheduleOpeningFallback(deps, { conversation, message }) {
  const { prisma } = deps
  if (!fallbackEnabled() || !prisma?.crmDelivery || !conversation || !message || message.fromMe) return { scheduled: false }
  if (String(conversation.userId) !== String(cfg().VESTO_USER_ID)) return { scheduled: false, reason: "fora_vesto" }

  const full = await prisma.crmConversation.findUnique({
    where: { id: conversation.id },
    include: { contact: { include: { tags: { include: { tag: true } } } } },
  })
  const excl = exclusionReason(full)
  if (excl) return { scheduled: false, reason: excl }
  const pause = require("./crmAiSdrPause")
  if (await pause.isPaused(prisma)) return { scheduled: false, reason: pause.REASON }

  const test = isTestPhone(full.remoteJid) || isTestPhone(full.contact?.phone)
  if (!test) {
    const { countMessagesBefore } = require("./crmFlows")
    const prior = await countMessagesBefore(prisma, full.id, message)
    if (prior > 0) return { scheduled: false, reason: "conversa_com_historico" }
    // @lid que parece ser a mesma pessoa de uma conversa por número: não é conversa nova.
    const { findProbableTwin } = require("./crmAiSdrIdentity")
    const twin = await findProbableTwin(prisma, full).catch(() => null)
    if (twin) return { scheduled: false, reason: "lid_gemeo" }
  }

  const existing = await prisma.crmDelivery.findFirst({
    where: { conversationId: full.id, kind: KIND_FALLBACK },
    select: { id: true, status: true },
  })
  if (existing && !test) return { scheduled: false, reason: "ja_agendado" }
  if (existing && existing.status === STATUS_WAIT) return { scheduled: false, reason: "ja_agendado" }

  const anchor = message.timestamp ? new Date(message.timestamp) : new Date()
  const row = await prisma.crmDelivery.create({
    data: {
      userId: full.userId,
      conversationId: full.id,
      remoteJid: full.remoteJid,
      kind: KIND_FALLBACK,
      sourceId: FALLBACK_SOURCE_ID,
      status: STATUS_WAIT,
      body: JSON.stringify({ messageId: message.id || null, at: anchor.toISOString(), test, rechecks: 0 }),
      scheduledAt: new Date(Date.now() + FALLBACK_DELAY_MS),
    },
  })
  return { scheduled: true, id: row.id, test }
}

function parseMeta(row) {
  try {
    return JSON.parse(row.body || "{}") || {}
  } catch {
    return {}
  }
}

/** Motivo de o SDR não ter respondido (para o alerta). */
async function explainNoReply(deps, conversation, meta) {
  const { prisma } = deps
  const c = cfg()
  if (meta.test) return "teste: SDR forçado a falhar neste número interno"
  if (!c.isSdrGloballyEnabled()) return "SDR desligado (AI_SDR_ENABLED)"
  try {
    const { shouldSkipSdr } = require("./crmAiSdrVesto")
    const gate = await shouldSkipSdr(deps, conversation)
    if (gate?.skip) return `SDR não atuou nesta conversa (${gate.reason})`
  } catch {
    /* segue */
  }
  const last = await prisma.crmDelivery.findFirst({
    where: { conversationId: conversation.id, kind: c.KIND },
    orderBy: { createdAt: "desc" },
    select: { status: true, error: true },
  })
  if (!last) return "SDR não agendou resposta (nenhuma resposta na fila)"
  if (last.status === "failed" || last.status === "cancelled") return `erro do SDR: ${String(last.error || last.status).slice(0, 120)}`
  if (last.status === "pending" || last.status === "sending") return "timeout: resposta do SDR ainda na fila após 3 min"
  return "sem resposta em 3 min"
}

async function finish(prisma, row, status, error) {
  await prisma.crmDelivery.update({
    where: { id: row.id },
    data: { status, error: error ? String(error).slice(0, 300) : null, ...(status === "sent" ? { sentAt: new Date() } : {}) },
  })
}

/** Processa UM fallback vencido. Retorna o que fez (para log/teste). */
async function runOpeningFallback(deps, row) {
  const { prisma } = deps
  const meta = parseMeta(row)
  const conversation = await prisma.crmConversation.findUnique({
    where: { id: row.conversationId },
    include: { contact: { include: { tags: { include: { tag: true } } } } },
  })
  if (!fallbackEnabled()) {
    await finish(prisma, row, "cancelled", "fallback_desligado")
    return { action: "cancelled", reason: "fallback_desligado" }
  }
  const excl = exclusionReason(conversation)
  if (excl) {
    await finish(prisma, row, "cancelled", excl)
    return { action: "cancelled", reason: excl }
  }
  const pause = require("./crmAiSdrPause")
  if (await pause.isPaused(prisma)) {
    await finish(prisma, row, "cancelled", pause.REASON)
    return { action: "cancelled", reason: pause.REASON }
  }

  const anchor = meta.at ? new Date(meta.at) : row.createdAt
  const replied = await prisma.crmMessage.count({
    where: { conversationId: conversation.id, fromMe: true, timestamp: { gte: anchor } },
  })
  if (replied > 0) {
    await finish(prisma, row, "cancelled", "respondida")
    return { action: "cancelled", reason: "respondida" }
  }
  // Abertura nunca repetida: qualquer mensagem nossa na conversa (em qualquer data) cancela.
  if (!meta.test) {
    const ours = await prisma.crmMessage.count({ where: { conversationId: conversation.id, fromMe: true } })
    if (ours > 0) {
      await finish(prisma, row, "cancelled", "conversa_com_historico")
      return { action: "cancelled", reason: "conversa_com_historico" }
    }
    const { findProbableTwin } = require("./crmAiSdrIdentity")
    const twin = await findProbableTwin(prisma, conversation).catch(() => null)
    if (twin) {
      await finish(prisma, row, "cancelled", "lid_gemeo")
      return { action: "cancelled", reason: "lid_gemeo" }
    }
  }

  const c = cfg()
  // SDR compondo agora: espera mais um pouco (até 3 rechecagens) antes de usar a abertura fixa.
  const composing = await prisma.crmDelivery.findFirst({
    where: { conversationId: conversation.id, kind: c.KIND, status: "sending" },
    select: { id: true },
  })
  if (composing && !meta.test && (meta.rechecks || 0) < MAX_RECHECKS) {
    await prisma.crmDelivery.update({
      where: { id: row.id },
      data: {
        scheduledAt: new Date(Date.now() + RECHECK_MS),
        body: JSON.stringify({ ...meta, rechecks: (meta.rechecks || 0) + 1 }),
      },
    })
    return { action: "rechecking" }
  }

  const reason = await explainNoReply(deps, conversation, meta)

  // Resposta do SDR ainda pendente não sai depois da abertura fixa (evita mensagem dobrada).
  await prisma.crmDelivery.updateMany({
    where: { conversationId: conversation.id, kind: c.KIND, status: "pending" },
    data: { status: "cancelled", error: "substituida_pela_abertura_fixa" },
  })

  // Lead do anúncio de uma campanha: a reserva é a abertura dela, com a mesma tag, etapa e roteiro.
  const campanhas = require("./crmAiSdrCampanhas")
  const daCampanha = await campanhas.daConversa(prisma, conversation)
  if (daCampanha?.abrir) await campanhas.iniciar(deps, conversation, daCampanha)
  const s = require("./crmAiSdrSettings").get()
  const abertura = daCampanha?.abrir ? daCampanha.campanha.abertura : [s["mensagens.msg01"], s["mensagens.msg02"]]
  const now = Date.now()
  const base = {
    userId: conversation.userId,
    conversationId: conversation.id,
    remoteJid: conversation.remoteJid,
    kind: "sdr",
    sourceId: FALLBACK_SOURCE_ID,
  }
  for (const [i, body] of abertura.entries()) {
    await prisma.crmDelivery.create({ data: { ...base, body, scheduledAt: new Date(now + i * 2500) } })
  }

  const name = conversation.contact?.name || "Lead"
  const phone = digits(conversation.contact?.phone || conversation.remoteJid)
  const alertText = [
    "⚠️ SDR não respondeu em 3 min — mandei a abertura fixa " + (daCampanha?.abrir ? `(campanha ${daCampanha.campanha.nome})` : "(msg 01 + 02)"),
    `👤 ${name}`,
    `📱 ${phone ? `+${phone}` : "—"}`,
    `Motivo: ${reason}`,
    c.conversationCrmUrl(conversation.id),
  ].join("\n")
  let alert = { ok: false, error: "não enviado" }
  try {
    const { sendAlertToLeo } = require("./leadAlert")
    alert = await sendAlertToLeo(deps, { userId: conversation.userId, text: alertText })
  } catch (err) {
    alert = { ok: false, error: err?.message || String(err) }
  }
  if (!alert.ok) console.warn(`[ai-sdr] fallback alerta Leo falhou conv=${conversation.id}: ${alert.error}`)

  try {
    const { trackEvent } = require("./crmAiSdrLearning")
    await trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "opening_fallback",
      payload: { reason, alertOk: Boolean(alert.ok), test: Boolean(meta.test) },
    })
  } catch {
    /* ignore */
  }
  console.log(`[ai-sdr] FALLBACK abertura fixa conv=${conversation.id} motivo=${reason}`)
  await finish(prisma, row, "sent", `abertura_fixa · ${reason}`)
  return { action: "sent", reason, alertOk: Boolean(alert.ok) }
}

/** Fallbacks vencidos (chamado pelo laço de envios). Só olha linhas já agendadas por mensagens reais. */
async function runDueOpeningFallbacks(deps) {
  const { prisma } = deps
  if (!prisma?.crmDelivery) return 0
  const due = await prisma.crmDelivery.findMany({
    where: { kind: KIND_FALLBACK, status: STATUS_WAIT, scheduledAt: { lte: new Date() } },
    orderBy: { scheduledAt: "asc" },
    take: 10,
  })
  for (const row of due) {
    try {
      await runOpeningFallback(deps, row)
    } catch (err) {
      console.warn(`[ai-sdr] fallback ${row.id}:`, err?.message || err)
      await finish(prisma, row, "failed", err?.message || err).catch(() => {})
    }
  }
  return due.length
}

module.exports = {
  KIND_FALLBACK,
  STATUS_WAIT,
  FALLBACK_DELAY_MS,
  fallbackEnabled,
  isTestPhone,
  exclusionReason,
  maybeScheduleOpeningFallback,
  runOpeningFallback,
  runDueOpeningFallbacks,
  explainNoReply,
}

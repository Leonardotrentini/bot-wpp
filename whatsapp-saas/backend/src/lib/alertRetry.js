/**
 * Avisos internos (Leo / responsáveis dos agentes) que falharam no envio.
 *
 * Antes a falha sumia: o envio devolvia "não foi" e ninguém ficava sabendo. Agora o aviso fica guardado
 * e é reenviado algumas vezes. Vale para o SDR Vesto v2 e para os agentes do construtor.
 *
 * Usa a tabela CrmDelivery com kind e status PRÓPRIOS (mesma técnica do fallback da abertura), então
 * nunca entra na fila normal de mensagens ao lead nem nas contagens dela.
 */

const KIND_ALERT = "alert_retry"
const STATUS = { wait: "alert_wait", sending: "alert_sending", sent: "alert_sent", failed: "alert_failed", cancelled: "alert_cancelled" }
/** Espera antes de cada reenvio. Acabou a lista = desiste e fica registrado como falha. */
const RETRY_MINUTES = [1, 5, 15, 30, 60]
const RESEND_PREFIX = "🔁 (reenvio de aviso)\n"

function parse(row) {
  try {
    return JSON.parse(row.body || "{}") || {}
  } catch {
    return {}
  }
}

/**
 * Guarda um aviso que falhou. system: "sdr" (vai para o Leo) | "agente" (vai para `to`).
 * Nunca lança: perder o registro não pode derrubar o atendimento.
 */
async function queueFailedAlert(prisma, { system, conversation, text, error, agentId = null, instanceUserId = null, to = null, tipo = null, now = new Date() }) {
  if (!prisma?.crmDelivery?.create || !conversation?.id || !text) return null
  try {
    return await prisma.crmDelivery.create({
      data: {
        userId: conversation.userId,
        conversationId: conversation.id,
        remoteJid: conversation.remoteJid || "",
        kind: KIND_ALERT,
        sourceId: system === "agente" ? `agente:${agentId}` : "sdr:aviso",
        status: STATUS.wait,
        error: String(error || "falha no envio").slice(0, 300),
        body: JSON.stringify({ system, text, agentId, instanceUserId, to, tipo, tentativas: 0 }),
        scheduledAt: new Date(now.getTime() + RETRY_MINUTES[0] * 60_000),
      },
    })
  } catch (err) {
    console.warn("[avisos] não foi possível guardar o aviso para reenvio:", err?.message || err)
    return null
  }
}

/**
 * Aviso do SDR ao Leo ligado a uma conversa: envia, registra se chegou e, se falhou, agenda o reenvio.
 * Nunca lança. Devolve { ok, error?, queued }.
 */
async function alertLeo(deps, { conversation, text, kind }) {
  let out
  try {
    out = await require("./leadAlert").sendAlertToLeo(deps, { userId: conversation.userId, text })
  } catch (err) {
    out = { ok: false, error: err?.message || String(err) }
  }
  const ok = Boolean(out?.ok)
  let queued = false
  if (!ok) {
    console.warn(`[ai-sdr] aviso ao Leo falhou (${kind}) conv=${conversation.id}: ${out?.error || "?"}`)
    queued = Boolean(await queueFailedAlert(deps.prisma, { system: "sdr", conversation, text, error: out?.error, tipo: kind }))
  }
  const { trackEvent } = require("./crmAiSdrLearning")
  await trackEvent(deps.prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: ok ? "leo_alert_sent" : "leo_alert_failed",
    payload: { kind, queued, ...(ok ? {} : { error: String(out?.error || "").slice(0, 200) }) },
  })
  return { ...out, ok, queued }
}

async function resend(deps, row, meta) {
  const text = `${RESEND_PREFIX}${meta.text}`
  if (meta.system !== "agente") {
    return require("./leadAlert").sendAlertToLeo(deps, { userId: row.userId, text })
  }
  const hit = await require("./agents/store").loadPublished(deps.prisma, meta.agentId)
  const alerts = require("./agents/alerts")
  // Responsável removido do painel enquanto o aviso esperava: não manda mais dados de lead para ele.
  if (!hit || !alerts.isAlertRecipient(hit.config, meta.to)) return { cancelled: true, error: "Destinatário não recebe mais avisos." }
  const ensure = deps.ensureWhatsAppConnected || require("./whatsappConnection").ensureWhatsAppConnected
  const conn = await ensure(deps.prisma, meta.instanceUserId)
  if (!conn) return { ok: false, error: "WhatsApp desconectado" }
  await deps.sendText(conn.instanceName, meta.to, text)
  return { ok: true }
}

/** Reenvia os avisos vencidos (chamado pelo laço de envios). */
async function runDueAlertRetries(deps, { now = new Date() } = {}) {
  const { prisma } = deps
  if (!prisma?.crmDelivery) return 0
  // Reinício no meio de um envio: o aviso volta para a fila (melhor repetir um aviso do que perder).
  await prisma.crmDelivery.updateMany({
    where: { kind: KIND_ALERT, status: STATUS.sending, updatedAt: { lt: new Date(now.getTime() - 10 * 60_000) } },
    data: { status: STATUS.wait },
  })
  const due = await prisma.crmDelivery.findMany({
    where: { kind: KIND_ALERT, status: STATUS.wait, scheduledAt: { lte: now } },
    orderBy: { scheduledAt: "asc" },
    take: 10,
  })
  for (const row of due) {
    // Reserva a linha antes de enviar: dois laços nunca mandam o mesmo aviso.
    const claim = await prisma.crmDelivery.updateMany({ where: { id: row.id, status: STATUS.wait }, data: { status: STATUS.sending } })
    if (!claim?.count) continue
    const meta = parse(row)
    const tentativas = Number(meta.tentativas || 0) + 1
    let out
    try {
      out = await resend(deps, row, meta)
    } catch (err) {
      out = { ok: false, error: err?.message || String(err) }
    }
    const error = out?.ok ? null : String(out?.error || "falha no envio").slice(0, 300)
    const body = JSON.stringify({ ...meta, tentativas })
    let data
    if (out?.ok) data = { status: STATUS.sent, sentAt: new Date(), error: null, body }
    else if (out?.cancelled) data = { status: STATUS.cancelled, error, body }
    else if (tentativas >= RETRY_MINUTES.length) data = { status: STATUS.failed, error, body }
    else data = { status: STATUS.wait, error, body, scheduledAt: new Date(now.getTime() + RETRY_MINUTES[tentativas] * 60_000) }
    await prisma.crmDelivery.update({ where: { id: row.id }, data })
    if (data.status === STATUS.failed) console.warn(`[avisos] desisti após ${tentativas} reenvios conv=${row.conversationId}: ${error}`)
  }
  return due.length
}

module.exports = { KIND_ALERT, STATUS, RETRY_MINUTES, queueFailedAlert, alertLeo, runDueAlertRetries }

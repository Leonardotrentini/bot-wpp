/**
 * Alerta interno quando backfill confirma perda de webhook (mensagens recuperadas > 0).
 * Destino: 5545999049134 (INTERNAL_NOTIFY). Máx. 1 alerta / conta / 30 min.
 * NÃO envia mensagem a leads — só ao número interno.
 */

const { isInternalNotifyPhone, normalizeNotifyDigits } = require("./internalNotify")
const { recordZombieEvent, mapHostLabel } = require("./zombieEvents")

const LEO_PHONE = normalizeNotifyDigits(process.env.WEBHOOK_LOSS_ALERT_TO || "5545999049134")
const COOLDOWN_MS = Number(process.env.WEBHOOK_LOSS_ALERT_COOLDOWN_MS || 30 * 60 * 1000)
const FALLBACK_INSTANCE =
  process.env.WEBHOOK_LOSS_ALERT_INSTANCE || "vesto-cmwehh3490rbpmt01rfyypirl"

async function recentlyAlerted(prisma, userId, instanceName) {
  if (!prisma?.whatsAppZombieEvent) return false
  const since = new Date(Date.now() - COOLDOWN_MS)
  const row = await prisma.whatsAppZombieEvent
    .findFirst({
      where: {
        eventType: "webhook_loss_confirmed",
        createdAt: { gte: since },
        OR: [{ userId: userId || undefined }, { instanceName }],
      },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    })
    .catch(() => null)
  return Boolean(row)
}

/**
 * @param {object} deps
 * @param {{ userId?: string, instanceName: string, host?: string, messagesRecovered: number, meta?: object }} payload
 */
async function notifyWebhookLossConfirmed(deps, payload = {}) {
  const prisma = deps?.prisma
  const instanceName = String(payload.instanceName || "").trim()
  const recovered = Math.max(0, Number(payload.messagesRecovered) || 0)
  if (!prisma || !instanceName || recovered <= 0) {
    return { skipped: true, reason: "missing_or_zero" }
  }
  if (!isInternalNotifyPhone(LEO_PHONE)) {
    return { skipped: true, reason: "phone_not_internal" }
  }

  if (await recentlyAlerted(prisma, payload.userId, instanceName)) {
    // Ainda registra o evento de perda, sem reenviar WA.
    await recordZombieEvent(prisma, {
      instanceName,
      userId: payload.userId || null,
      host: payload.host || "primary",
      eventType: "webhook_loss_confirmed",
      proofReason: "backfill_recovered",
      outcome: "alert_cooldown",
      messagesRecovered: recovered,
      meta: { ...(payload.meta || {}), alertSkipped: "cooldown" },
    }).catch(() => {})
    return { skipped: true, reason: "cooldown" }
  }

  const user = payload.userId
    ? await prisma.user
        .findUnique({ where: { id: payload.userId }, select: { name: true, email: true } })
        .catch(() => null)
    : null
  const accountLabel = user?.name || user?.email || payload.userId || instanceName
  const evoLabel = mapHostLabel(payload.host || "primary")
  const text = `⚠️ CRM recuperou ${recovered} mensagens perdidas — conta ${accountLabel} (${evoLabel})`

  await recordZombieEvent(prisma, {
    instanceName,
    userId: payload.userId || null,
    host: payload.host || "primary",
    eventType: "webhook_loss_confirmed",
    proofReason: "backfill_recovered",
    outcome: "alerted",
    messagesRecovered: recovered,
    meta: { ...(payload.meta || {}), alertTo: LEO_PHONE, text },
  }).catch(() => {})

  const sendText = deps?.sendText
  if (typeof sendText !== "function") {
    return { ok: false, error: "sendText_unavailable", recorded: true }
  }

  const trySend = async (inst) => {
    try {
      await sendText(inst, LEO_PHONE, text)
      return { ok: true, via: inst }
    } catch (err) {
      return { ok: false, error: err?.message || String(err), via: inst }
    }
  }

  let result = await trySend(instanceName)
  if (!result.ok && FALLBACK_INSTANCE && FALLBACK_INSTANCE !== instanceName) {
    result = await trySend(FALLBACK_INSTANCE)
  }

  console.warn(
    JSON.stringify({
      tag: "webhook-loss-alert",
      instance: instanceName,
      recovered,
      account: accountLabel,
      evo: evoLabel,
      ok: Boolean(result.ok),
      via: result.via || null,
      error: result.error || null,
    }),
  )
  return { ...result, recorded: true, text }
}

module.exports = {
  notifyWebhookLossConfirmed,
  LEO_PHONE,
  COOLDOWN_MS,
}

/**
 * Alerta quando backfill confirma perda de webhook (mensagens recuperadas > 0).
 * KILL SWITCH: NUNCA envia WhatsApp. Só registra no banco/log/relatório.
 */

const { normalizeNotifyDigits } = require("./internalNotify")
const { recordZombieEvent, mapHostLabel } = require("./zombieEvents")
const { recordSystemAlert, waAlertsDisabled } = require("./systemAlertReport")

const LEO_PHONE = normalizeNotifyDigits(process.env.WEBHOOK_LOSS_ALERT_TO || "5545999049134")
const COOLDOWN_MS = Number(process.env.WEBHOOK_LOSS_ALERT_COOLDOWN_MS || 30 * 60 * 1000)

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

  if (await recentlyAlerted(prisma, payload.userId, instanceName)) {
    await recordZombieEvent(prisma, {
      instanceName,
      userId: payload.userId || null,
      host: payload.host || "primary",
      eventType: "webhook_loss_confirmed",
      proofReason: "backfill_recovered",
      outcome: "alert_cooldown",
      messagesRecovered: recovered,
      meta: { ...(payload.meta || {}), alertSkipped: "cooldown", waBlocked: true },
    }).catch(() => {})
    return { skipped: true, reason: "cooldown", waSent: false }
  }

  const user = payload.userId
    ? await prisma.user
        .findUnique({ where: { id: payload.userId }, select: { name: true, email: true } })
        .catch(() => null)
    : null
  const accountLabel = user?.name || user?.email || payload.userId || instanceName
  const evoLabel = mapHostLabel(payload.host || "primary")
  const text = `⚠️ CRM recuperou ${recovered} mensagens perdidas — conta ${accountLabel} (${evoLabel})`

  await recordSystemAlert(prisma, {
    kind: "webhook_loss_confirmed",
    eventType: "webhook_loss_confirmed",
    proofReason: "backfill_recovered",
    text,
    instanceName,
    userId: payload.userId || null,
    host: payload.host || "primary",
    messagesRecovered: recovered,
    meta: { ...(payload.meta || {}), accountLabel, evoLabel, wouldHaveSentTo: LEO_PHONE },
  })

  // HARD: nunca WhatsApp (kill switch permanente para este canal).
  if (!waAlertsDisabled()) {
    console.error(
      JSON.stringify({
        tag: "webhook-loss-alert",
        blocked: true,
        reason: "wa_channel_removed",
        instance: instanceName,
        recovered,
      }),
    )
  }

  return { ok: true, recorded: true, waSent: false, text }
}

module.exports = {
  notifyWebhookLossConfirmed,
  LEO_PHONE,
  COOLDOWN_MS,
}

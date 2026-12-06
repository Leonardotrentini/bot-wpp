/**
 * Cadência de follow-up SDR v2 (7 toques) — só lead sem resposta.
 */

const {
  KIND_FU,
  SOURCE_ID,
  clampProactiveAt,
  randomFu1DelayMs,
  VESTO_USER_ID,
} = require("./crmAiSdrConfig")
const { trackEvent } = require("./crmAiSdrLearning")

/** Delays relativos após última outbound sem reply (ms). */
const FU_SCHEDULE = [
  { touch: 1, delayMs: null }, // FU1: random 10–15 min
  { touch: 2, delayMs: 3.5 * 3600_000 },
  { touch: 3, delayMs: 24 * 3600_000 },
  { touch: 4, delayMs: 2 * 24 * 3600_000 },
  { touch: 5, delayMs: 4 * 24 * 3600_000 },
  { touch: 6, delayMs: 7 * 24 * 3600_000 },
  { touch: 7, delayMs: 12 * 24 * 3600_000 },
]

const FU_ANGLES = {
  1: "reforço leve: nome + @",
  2: "curiosidade/valor",
  3: "seguidores que não viram cliente",
  4: "agência que só trazia curioso",
  5: "prova / insight do mercado de moda",
  6: "pergunta direta (ainda faz sentido?)",
  7: "encerramento educado",
}

async function cancelPendingFollowUps(prisma, conversationId) {
  if (!prisma?.crmDelivery) return { cancelled: 0 }
  const result = await prisma.crmDelivery.updateMany({
    where: {
      conversationId,
      kind: KIND_FU,
      status: { in: ["pending", "sending"] },
    },
    data: { status: "cancelled", error: "lead_replied" },
  })
  return { cancelled: result.count || 0 }
}

async function scheduleFollowUpCadence(prisma, { conversationId, userId, remoteJid, fromTouch = 1 }) {
  if (String(userId) !== String(VESTO_USER_ID)) return { scheduled: 0 }
  await cancelPendingFollowUps(prisma, conversationId)

  const now = Date.now()
  let scheduled = 0
  for (const row of FU_SCHEDULE) {
    if (row.touch < fromTouch) continue
    const delay = row.touch === 1 ? randomFu1DelayMs() : row.delayMs
    const at = clampProactiveAt(new Date(now + delay))
    await prisma.crmDelivery.create({
      data: {
        userId,
        conversationId,
        remoteJid: remoteJid || "",
        kind: KIND_FU,
        sourceId: `${SOURCE_ID}:fu${row.touch}`,
        body: null,
        scheduledAt: at,
        status: "pending",
        // NÃO usar actionType — crmDelivery trata actionType como flow_action.
      },
    })
    scheduled += 1
  }
  await trackEvent(prisma, {
    conversationId,
    userId,
    type: "fu_scheduled",
    payload: { fromTouch, scheduled },
  })
  return { scheduled }
}

module.exports = {
  FU_SCHEDULE,
  FU_ANGLES,
  cancelPendingFollowUps,
  scheduleFollowUpCadence,
}

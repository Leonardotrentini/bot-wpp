/**
 * Pausa / rollback dos 6 fluxos na virada SDR auto.
 */

const { FLOWS_TO_PAUSE_ON_AUTO, VESTO_USER_ID } = require("./crmAiSdrConfig")
const { trackEvent } = require("./crmAiSdrLearning")

function flowNameMatches(name, target) {
  const n = String(name || "").toLowerCase()
  const t = String(target || "").toLowerCase()
  return n.includes(t.toLowerCase()) || n.startsWith(t.toLowerCase().slice(0, 12))
}

async function findVestoFlowsToToggle(prisma) {
  const flows = await prisma.crmFlow.findMany({
    where: { userId: VESTO_USER_ID },
    select: { id: true, name: true, enabled: true, deletedAt: true },
  })
  return flows.filter(
    (f) => !f.deletedAt && FLOWS_TO_PAUSE_ON_AUTO.some((t) => flowNameMatches(f.name, t)),
  )
}

async function ensureSdrV2Tags(prisma, userId = VESTO_USER_ID) {
  const { ensureTag } = require("./crmAiSdrTools")
  const names = ["REVISAR", "PASSADO PRO RAUL", "SEM RESPOSTA SDR", "ABERTURA A", "ABERTURA B", "ABERTURA C"]
  const created = []
  for (const name of names) {
    const tag = await ensureTag(prisma, userId, name)
    created.push(tag.name)
  }
  return created
}

/** Virada: AI_SDR_MODE=auto + pausa dos 6 fluxos. */
async function cutoverToSdrAuto(prisma, { userId = VESTO_USER_ID } = {}) {
  const tags = await ensureSdrV2Tags(prisma, userId)
  const matched = await findVestoFlowsToToggle(prisma)
  const paused = []
  for (const f of matched) {
    if (f.enabled) {
      await prisma.crmFlow.update({ where: { id: f.id }, data: { enabled: false } })
      paused.push({ id: f.id, name: f.name })
    }
  }
  await trackEvent(prisma, {
    conversationId: "system",
    userId,
    type: "sdr_cutover_auto",
    payload: { paused },
  }).catch(() => {})
  return { ok: true, paused, tagsEnsured: tags, modeHint: "set AI_SDR_MODE=auto in Railway" }
}

/** Rollback: reativa os 6 fluxos (SDR deve voltar a draft no Railway). */
async function rollbackSdrCutover(prisma, { userId = VESTO_USER_ID } = {}) {
  const matched = await findVestoFlowsToToggle(prisma)
  const enabled = []
  for (const f of matched) {
    if (!f.enabled) {
      await prisma.crmFlow.update({ where: { id: f.id }, data: { enabled: true } })
      enabled.push({ id: f.id, name: f.name })
    }
  }
  await trackEvent(prisma, {
    conversationId: "system",
    userId,
    type: "sdr_rollback_flows",
    payload: { enabled },
  }).catch(() => {})
  return { ok: true, enabled, modeHint: "set AI_SDR_MODE=draft in Railway" }
}

async function listCutoverFlowStatus(prisma) {
  const matched = await findVestoFlowsToToggle(prisma)
  return matched.map((f) => ({ id: f.id, name: f.name, enabled: f.enabled }))
}

module.exports = {
  FLOWS_TO_PAUSE_ON_AUTO,
  findVestoFlowsToToggle,
  ensureSdrV2Tags,
  cutoverToSdrAuto,
  rollbackSdrCutover,
  listCutoverFlowStatus,
}

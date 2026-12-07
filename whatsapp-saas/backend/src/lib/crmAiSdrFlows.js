/**
 * Pausa / rollback dos 6 fluxos na virada SDR auto.
 */

const { FLOWS_TO_PAUSE_ON_AUTO, VESTO_USER_ID } = require("./crmAiSdrConfig")
const { trackEvent } = require("./crmAiSdrLearning")

function flowNameMatches(name, target) {
  const n = String(name || "").toLowerCase()
  const t = String(target || "").toLowerCase()
  // Match estrito (o prefixo de 12 letras casava "FU QUALIFICANDO 2–4" com o alvo "FU QUALIFICANDO 1").
  return n.includes(t)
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

/**
 * Virada parcial (preferida): NÃO pausa fluxos globalmente.
 * Retorna os envs a setar no Railway. Pipeline antigo segue; conversas novas
 * usam SDR auto e BOAS VINDAS/QUALIFICANDO são suprimidos via AI_SDR_CUTOVER_AFTER.
 *
 * partial=false → comportamento antigo (pausa os 6 fluxos).
 */
async function cutoverToSdrAuto(prisma, { userId = VESTO_USER_ID, partial = true, pauseFlows = false } = {}) {
  const tags = await ensureSdrV2Tags(prisma, userId)
  const cutoverAfter = new Date().toISOString()
  const paused = []

  if (!partial || pauseFlows) {
    const matched = await findVestoFlowsToToggle(prisma)
    for (const f of matched) {
      if (f.enabled) {
        await prisma.crmFlow.update({ where: { id: f.id }, data: { enabled: false } })
        paused.push({ id: f.id, name: f.name })
      }
    }
  }

  await trackEvent(prisma, {
    conversationId: "system",
    userId,
    type: "sdr_cutover_auto",
    payload: { paused, partial, cutoverAfter },
  }).catch(() => {})

  return {
    ok: true,
    partial: Boolean(partial),
    paused,
    tagsEnsured: tags,
    cutoverAfter,
    railwaySet: {
      AI_SDR_MODE: "auto",
      AI_SDR_CUTOVER_AFTER: cutoverAfter,
      AI_SDR_RAUL_PHONE: "5548996928657",
    },
    modeHint: partial
      ? "Partial cutover: set AI_SDR_MODE=auto + AI_SDR_CUTOVER_AFTER + AI_SDR_RAUL_PHONE=5548996928657. Old pipeline keeps flows."
      : "set AI_SDR_MODE=auto in Railway (flows paused)",
  }
}

/** Rollback: reativa fluxos pausados + limpa cutover parcial (envs no Railway). */
async function rollbackSdrCutover(prisma, { userId = VESTO_USER_ID, dryRun = false } = {}) {
  // Só reativa o que o PRÓPRIO cutover pausou (último evento sdr_cutover_auto).
  // Nunca reativa fluxos que já estavam desligados por outro motivo (ex.: FU QUALIFICANDO 2–4).
  const lastCutover = await prisma.crmAiSdrEvent
    .findFirst({ where: { userId, type: "sdr_cutover_auto" }, orderBy: { createdAt: "desc" } })
    .catch(() => null)
  const pausedIds = new Set(
    (Array.isArray(lastCutover?.payload?.paused) ? lastCutover.payload.paused : []).map((p) => p?.id).filter(Boolean),
  )
  const matched = (await findVestoFlowsToToggle(prisma)).filter((f) => pausedIds.has(f.id))
  const enabled = []
  for (const f of matched) {
    if (!f.enabled && dryRun) {
      enabled.push({ id: f.id, name: f.name, dryRun: true })
      continue
    }
    if (!f.enabled) {
      await prisma.crmFlow.update({ where: { id: f.id }, data: { enabled: true } })
      enabled.push({ id: f.id, name: f.name })
    }
  }
  if (!dryRun) {
    await trackEvent(prisma, {
      conversationId: "system",
      userId,
      type: "sdr_rollback_flows",
      payload: { enabled },
    }).catch(() => {})
  }
  return {
    ok: true,
    dryRun,
    enabled,
    railwaySet: {
      AI_SDR_MODE: "draft",
      AI_SDR_CUTOVER_AFTER: "",
      AI_SDR_RAUL_PHONE: "554599061907",
    },
    modeHint:
      "Rollback: AI_SDR_MODE=draft + unset AI_SDR_CUTOVER_AFTER (+ RAUL de teste se quiser). Fluxos reativados se estavam pausados.",
  }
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

/**
 * Ajusta condições dos FU RECEPÇÃO / QUALIFICANDO da VESTO (sem ativar fluxos).
 * - FU REC 1/2/3: stage_is = Novo (+ tags existentes)
 * - FU QUAL*: stage_is = Qualificando (+ tags existentes)
 * - QUALIFICANDO: garante remove_tag RECEPÇÃO + move_stage Qualificando nas actions
 *
 * Uso: node scripts/_fix-vesto-fu-stage-conditions.js
 */
const { execSync } = require("child_process")

function loadEnv() {
  if (process.env.DATABASE_URL && !String(process.env.DATABASE_URL).includes("railway.internal")) return
  const pg = JSON.parse(
    execSync("railway variables --service Postgres --json", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
  )
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_PUBLIC_URL missing")
}
loadEnv()

const VESTO_USER_ID = "cmwehh3490rbpmt01rfyypirl"

function upsertCondition(conditions, type, value) {
  const list = Array.isArray(conditions) ? [...conditions] : []
  const idx = list.findIndex((c) => String(c?.type || "") === type)
  const row = { type, value }
  if (idx >= 0) list[idx] = { ...list[idx], ...row }
  else list.push(row)
  return list
}

function ensureAction(actions, type, payload) {
  const list = Array.isArray(actions) ? [...actions] : []
  const key = type === "remove_tag" ? "tagId" : type === "move_stage" ? "stageId" : null
  if (key) {
    const exists = list.some((a) => a?.type === type && String(a[key]) === String(payload[key]))
    if (!exists) list.push({ type, ...payload })
  }
  return list
}

async function main() {
  const { prisma } = require("../src/lib/prisma")
  const stages = await prisma.crmKanbanStage.findMany({
    where: { userId: VESTO_USER_ID },
    select: { id: true, name: true },
  })
  const tags = await prisma.crmTag.findMany({
    where: { userId: VESTO_USER_ID },
    select: { id: true, name: true },
  })
  const stageByName = Object.fromEntries(stages.map((s) => [s.name.toLowerCase(), s]))
  const tagByName = Object.fromEntries(tags.map((t) => [t.name.toLowerCase(), t]))
  const stNovo = stageByName.novo
  const stQual = stageByName.qualificando || stageByName["qualificando"]
  const tagRec = tagByName["recepção"] || tagByName.recepcao
  if (!stNovo) throw new Error('Etapa "Novo" não encontrada')
  if (!stQual) throw new Error('Etapa "Qualificando" não encontrada')
  if (!tagRec) throw new Error('Tag "RECEPÇÃO" não encontrada')

  const flows = await prisma.crmFlow.findMany({
    where: { userId: VESTO_USER_ID, deletedAt: null },
  })

  const report = []
  for (const flow of flows) {
    const name = String(flow.name || "")
    const enabledBefore = flow.enabled
    let conditions = Array.isArray(flow.conditions) ? flow.conditions : []
    let actions = Array.isArray(flow.actions) ? flow.actions : []
    let changed = false

    if (/^FU REC\s*[123]/i.test(name) || /^FU RECEP/i.test(name)) {
      conditions = upsertCondition(conditions, "stage_is", stNovo.id)
      changed = true
    }
    if (/^FU QUAL/i.test(name)) {
      conditions = upsertCondition(conditions, "stage_is", stQual.id)
      changed = true
    }
    if (/^QUALIFICANDO$/i.test(name)) {
      const before = JSON.stringify(actions)
      actions = ensureAction(actions, "remove_tag", { tagId: tagRec.id })
      actions = ensureAction(actions, "move_stage", { stageId: stQual.id })
      if (JSON.stringify(actions) !== before) changed = true
    }

    if (!changed) continue

    await prisma.crmFlow.update({
      where: { id: flow.id },
      data: {
        conditions,
        actions,
        // NÃO ativar / NÃO mexer em enabled/enabledAt
        enabled: enabledBefore,
      },
    })
    report.push({
      id: flow.id,
      name,
      enabled: enabledBefore,
      conditions,
      actionTypes: actions.map((a) => a.type),
    })
  }

  console.log(JSON.stringify({ updated: report.length, stNovo, stQual: stQual.id, tagRec: tagRec.id, report }, null, 2))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

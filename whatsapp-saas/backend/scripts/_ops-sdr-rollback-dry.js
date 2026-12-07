/**
 * Rollback SDR 24h em 1 comando (DRY por padrão).
 * APPLY_ROLLBACK=apply para aplicar.
 *
 * Volta: AI_SDR_MODE=draft, AI_SDR_RAUL_PHONE=554599061907 (teste),
 * limpa AI_SDR_CUTOVER_AFTER. NÃO reativa FUs que já estavam off.
 */
const { PrismaClient } = require("@prisma/client")
const { rollbackSdrCutover, listCutoverFlowStatus } = require("../src/lib/crmAiSdrFlows")
const { getSdrMode } = require("../src/lib/crmAiSdrConfig")

async function main() {
  const prisma = new PrismaClient()
  const dry = !/^(apply|1|true|yes)$/i.test(String(process.env.APPLY_ROLLBACK || ""))
  const flows = await listCutoverFlowStatus(prisma)
  const rb = await rollbackSdrCutover(prisma, { dryRun: true })
  const report = {
    dryRun: dry,
    currentMode: getSdrMode(),
    currentRaul: process.env.AI_SDR_RAUL_PHONE || null,
    flows,
    rollbackWouldReEnable: rb.enabled,
    railwayCommands: {
      oneLiner:
        'railway variables --service backend --environment production --set "AI_SDR_MODE=draft" --set "AI_SDR_RAUL_PHONE=554599061907" --set "AI_SDR_CUTOVER_AFTER="',
      steps: [
        'railway variables --service backend --environment production --skip-deploys --set "AI_SDR_RAUL_PHONE=554599061907" --set "AI_SDR_CUTOVER_AFTER="',
        'railway variables --service backend --environment production --set "AI_SDR_MODE=draft"',
      ],
    },
  }
  if (!dry) {
    report.applied = await rollbackSdrCutover(prisma, { dryRun: false })
  }
  console.log(JSON.stringify(report, null, 2))
  await prisma.$disconnect()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

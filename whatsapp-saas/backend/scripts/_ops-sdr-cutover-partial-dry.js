/**
 * Dry-run do cutover parcial SDR v2 (NÃO aplica nada).
 *
 * Cutover parcial:
 *   - AI_SDR_MODE=auto
 *   - AI_SDR_CUTOVER_AFTER=<ISO agora>
 *   - AI_SDR_RAUL_PHONE=5548996928657
 *   - SDR só age em conversas criadas DEPOIS do cutover
 *   - BOAS VINDAS / QUALIFICANDO não disparam nessas conversas novas
 *   - Pipeline antigo (conversas pré-cutover) segue com fluxos atuais
 *
 * Rollback:
 *   - AI_SDR_MODE=draft
 *   - unset AI_SDR_CUTOVER_AFTER
 *   - AI_SDR_RAUL_PHONE=554599061907 (teste) ou o valor anterior
 *
 * Uso: node scripts/_ops-sdr-cutover-partial-dry.js
 */
const {
  FLOWS_TO_PAUSE_ON_AUTO,
  CUTOVER_SUPPRESS_FLOWS,
  getSdrMode,
  getSdrCutoverAfter,
  RAUL_PHONE,
  conversationIsPostCutover,
  shouldSuppressFlowForCutover,
} = require("../src/lib/crmAiSdrConfig")
const { listCutoverFlowStatus, cutoverToSdrAuto, rollbackSdrCutover } = require("../src/lib/crmAiSdrFlows")
const { PrismaClient } = require("@prisma/client")

const RAUL_PROD = "5548996928657"
const RAUL_TEST = "554599061907"

async function main() {
  const prisma = new PrismaClient()
  // Só aplica se APPLY_CUTOVER=apply (default = dry-run)
  const dry = !/^(apply|1|true|yes)$/i.test(String(process.env.APPLY_CUTOVER || ""))
  const nowIso = new Date().toISOString()

  const flows = await listCutoverFlowStatus(prisma)
  const sampleOld = await prisma.crmConversation.findFirst({
    where: { userId: process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl" },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true, remoteJid: true },
  })
  const fakeNew = { createdAt: new Date(Date.now() + 60_000), id: "fake-new" }

  // Simula env do cutover sem aplicar
  const prev = {
    AI_SDR_MODE: process.env.AI_SDR_MODE,
    AI_SDR_CUTOVER_AFTER: process.env.AI_SDR_CUTOVER_AFTER,
    AI_SDR_RAUL_PHONE: process.env.AI_SDR_RAUL_PHONE,
  }

  process.env.AI_SDR_MODE = "auto"
  process.env.AI_SDR_CUTOVER_AFTER = nowIso
  process.env.AI_SDR_RAUL_PHONE = RAUL_PROD

  // Re-require não pega env em consts já avaliados — testar helpers que leem process.env
  const { getSdrCutoverAfter: getAfter, conversationIsPostCutover: isPost, shouldSuppressFlowForCutover: suppress } =
    require("../src/lib/crmAiSdrConfig")

  const report = {
    dryRun: dry,
    proposedEnv: {
      AI_SDR_MODE: "auto",
      AI_SDR_CUTOVER_AFTER: nowIso,
      AI_SDR_RAUL_PHONE: RAUL_PROD,
    },
    rollbackEnv: {
      AI_SDR_MODE: "draft",
      AI_SDR_CUTOVER_AFTER: "",
      AI_SDR_RAUL_PHONE: RAUL_TEST,
    },
    railwayCommands: {
      cutover: [
        `railway variables --service backend --environment production --set "AI_SDR_MODE=auto"`,
        `railway variables --service backend --environment production --set "AI_SDR_CUTOVER_AFTER=${nowIso}"`,
        `railway variables --service backend --environment production --set "AI_SDR_RAUL_PHONE=${RAUL_PROD}"`,
      ],
      rollback: [
        `railway variables --service backend --environment production --set "AI_SDR_MODE=draft"`,
        `railway variables --service backend --environment production --set "AI_SDR_CUTOVER_AFTER="`,
        `railway variables --service backend --environment production --set "AI_SDR_RAUL_PHONE=${RAUL_TEST}"`,
      ],
    },
    current: {
      mode: prev.AI_SDR_MODE || getSdrMode(),
      cutoverAfter: prev.AI_SDR_CUTOVER_AFTER || null,
      raulPhone: prev.AI_SDR_RAUL_PHONE || RAUL_PHONE,
      flows,
    },
    simulations: {
      cutoverAfterParsed: getAfter()?.toISOString() || null,
      oldConversationWouldGetSdr: sampleOld ? isPost(sampleOld) : null,
      newConversationWouldGetSdr: isPost(fakeNew),
      suppressBoasVindasOnNew: suppress("BOAS VINDAS", fakeNew),
      suppressQualificandoOnNew: suppress("QUALIFICANDO", fakeNew),
      suppressBoasVindasOnOld: sampleOld ? suppress("BOAS VINDAS", sampleOld) : null,
      flowsThatWouldPauseOnFullCutover: FLOWS_TO_PAUSE_ON_AUTO,
      flowsSuppressedOnNewOnly: CUTOVER_SUPPRESS_FLOWS,
    },
    note:
      "Cutover parcial NÃO pausa fluxos globalmente: pipeline antigo continua. Só conversas novas ficam sem BOAS VINDAS/QUALIFICANDO e com SDR auto.",
  }

  // Simulação do ROLLBACK (só em memória, nada é gravado)
  process.env.AI_SDR_MODE = "draft"
  process.env.AI_SDR_CUTOVER_AFTER = ""
  process.env.AI_SDR_RAUL_PHONE = RAUL_TEST
  report.rollbackSimulation = {
    modeAfter: getSdrMode(),
    cutoverAfterParsed: getAfter()?.toISOString() || null,
    suppressBoasVindasOnNew: suppress("BOAS VINDAS", fakeNew),
    suppressQualificandoOnNew: suppress("QUALIFICANDO", fakeNew),
    suppressBoasVindasOnOld: sampleOld ? suppress("BOAS VINDAS", sampleOld) : null,
    // rollback real (dryRun=true: não grava nada) — só reativa o que o PRÓPRIO cutover pausou
    flowsThatRollbackWouldReEnable: (await rollbackSdrCutover(prisma, { dryRun: true })).enabled.map((f) => f.name),
    flowsDisabledTodayAndUntouchedByRollback: flows.filter((f) => !f.enabled).map((f) => f.name),
    flowsPausedByPartialCutover: [],
  }

  // Restaura env do processo
  if (prev.AI_SDR_MODE == null) delete process.env.AI_SDR_MODE
  else process.env.AI_SDR_MODE = prev.AI_SDR_MODE
  if (prev.AI_SDR_CUTOVER_AFTER == null) delete process.env.AI_SDR_CUTOVER_AFTER
  else process.env.AI_SDR_CUTOVER_AFTER = prev.AI_SDR_CUTOVER_AFTER
  if (prev.AI_SDR_RAUL_PHONE == null) delete process.env.AI_SDR_RAUL_PHONE
  else process.env.AI_SDR_RAUL_PHONE = prev.AI_SDR_RAUL_PHONE

  if (!dry) {
    report.applied = {
      cutover: await cutoverToSdrAuto(prisma),
    }
  }

  console.log(JSON.stringify(report, null, 2))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

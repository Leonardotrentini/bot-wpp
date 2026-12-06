/**
 * Gera dry-run do pipeline SDR v2 (seção 11).
 * node scripts/_sdr-pipeline-dry-run.js
 */
const fs = require("fs")
const path = require("path")
const { PrismaClient } = require("@prisma/client")
const { runPipelineDryRun } = require("../src/lib/crmAiSdrPipelineDryRun")

async function main() {
  const prisma = new PrismaClient()
  try {
    const out = await runPipelineDryRun(prisma)
    const dest = path.join(__dirname, "../../../tmp-sdr-pipeline-dryrun.json")
    fs.writeFileSync(dest, JSON.stringify(out, null, 2), "utf8")
    const by = {}
    for (const r of out.candidatesList || []) by[r.action] = (by[r.action] || 0) + 1
    console.log(
      JSON.stringify(
        {
          saved: dest,
          total: out.total,
          candidates: out.candidates,
          excluded: out.excluded,
          byAction: by,
          humanAmongCandidates: (out.candidatesList || []).filter((r) => r.hasHumanTag).length,
          sample: (out.candidatesList || []).slice(0, 30).map((r) => ({
            name: r.name,
            stage: r.stage,
            action: r.action,
            reason: r.reason,
            human: r.hasHumanTag,
            phone: r.phone,
          })),
        },
        null,
        2,
      ),
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

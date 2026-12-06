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
    const { toMarkdownTable } = require("../src/lib/crmAiSdrPipelineDryRun")
    const out = await runPipelineDryRun(prisma)
    const dest = path.join(__dirname, "../../../tmp-sdr-pipeline-dryrun.json")
    const mdDest = path.join(__dirname, "../../../tmp-sdr-pipeline-dryrun.md")
    fs.writeFileSync(dest, JSON.stringify(out, null, 2), "utf8")
    const md = [
      `# Dry-run pipeline SDR v2`,
      ``,
      `Gerado: ${out.generatedAt}`,
      `Candidatos: **${out.candidates}** · Excluídos: ${out.excluded}`,
      `Regras lote: máx ${out.pipelineRules.maxPerDay}/dia · ${out.pipelineRules.window} · gap ${out.pipelineRules.gapMs}ms`,
      `👤 = tem ATENDIMENTO HUMANO (não remover sem OK)`,
      ``,
      toMarkdownTable(out.candidatesList || [], { limit: 100 }),
      ``,
    ].join("\n")
    fs.writeFileSync(mdDest, md, "utf8")
    const by = {}
    for (const r of out.candidatesList || []) by[r.action] = (by[r.action] || 0) + 1
    console.log(
      JSON.stringify(
        {
          saved: dest,
          markdown: mdDest,
          total: out.total,
          candidates: out.candidates,
          excluded: out.excluded,
          byAction: by,
          humanAmongCandidates: (out.candidatesList || []).filter((r) => r.hasHumanTag).length,
          openingCount: (out.candidatesList || []).filter((r) => /abertura/i.test(r.action)).length,
        },
        null,
        2,
      ),
    )
    console.log("\n" + md)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

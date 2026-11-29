const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
for (const [k, v] of Object.entries(be)) {
  if (v != null && k !== "RAILWAY_TOKEN" && k !== "DATABASE_URL") process.env[k] = String(v)
}
const { PrismaClient } = require("@prisma/client")
const { recordChange } = require("../src/lib/mcpAdminCore")
const { avaliarInstagram } = require("../src/lib/mcpInstagramEval")
const { scoreLead } = require("../src/lib/leadAlert")
const APPLY = process.env.APPLY === "1"
const VESTO = "cmwehh3490rbpmt01rfyypirl"
const ORG = "cmwehh30r0rbomt01nbgz19zm"

async function main() {
  const prisma = new PrismaClient()
  const c = await prisma.crmContact.findFirst({
    where: { userId: VESTO, phone: { contains: "83999878355" } },
  })
  const igRes = await avaliarInstagram(VESTO, { usernames: ["taximastore"], tentar_variacoes: false })
  const ig = igRes.perfis[0]
  const custom = c.customFields?.custom || {}
  const scored = scoreLead({
    answers: {
      faturamento_mensal: custom.faturamento_mensal || 30000,
      answeredCount: 4,
      perguntas_do_lead: [],
    },
    ig,
    transcript: "",
    repliedFast: false,
  })
  console.log(JSON.stringify({ scored, bio: ig.bio }, null, 2))
  if (APPLY) {
    const cf = { ...c.customFields }
    cf.custom = { ...(cf.custom || {}), lead_score: scored.score, classe_lead: scored.classe, lead_score_evidence: scored.evidence }
    await prisma.crmContact.update({ where: { id: c.id }, data: { customFields: cf } })
    for (const name of ["LEAD A", "LEAD B", "LEAD C"]) {
      const tag = await prisma.crmTag.findFirst({ where: { userId: VESTO, name } })
      if (!tag) continue
      if (name === `LEAD ${scored.classe}`) {
        await prisma.crmContactTag.upsert({
          where: { contactId_tagId: { contactId: c.id, tagId: tag.id } },
          create: { contactId: c.id, tagId: tag.id },
          update: {},
        })
      } else {
        await prisma.crmContactTag.deleteMany({ where: { contactId: c.id, tagId: tag.id } })
      }
    }
    const id = await recordChange(prisma, {
      orgId: ORG,
      entidade: "contact",
      entidadeId: c.id,
      acao: "taxima_score_fix_bras_false_positive",
      antes: { classe: "A", score: 75 },
      depois: { classe: scored.classe, score: scored.score, evidence: scored.evidence },
    })
    console.log("changeId", id)
  }
  await prisma.$disconnect()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

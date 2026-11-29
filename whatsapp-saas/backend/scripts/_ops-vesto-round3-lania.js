/**
 * Round 3: tag AUTO-RESPOSTA na Lania + replay do caso (sem enviar WA).
 * APPLY=1 para gravar tag + AdminChangeLog.
 */
const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
for (const [k, v] of Object.entries(be)) {
  if (v != null && k !== "RAILWAY_TOKEN" && k !== "DATABASE_URL") process.env[k] = String(v)
}

const { PrismaClient } = require("@prisma/client")
const { recordChange } = require("../src/lib/mcpAdminCore")
const { isAutoReplyMessage, AUTO_REPLY_WINDOW_MS } = require("../src/lib/leadAlertParse")
const { onCrmMessage } = require("../src/lib/crmFlows")
const { relatorioPeriodo } = require("../src/lib/mcpVestoReports")

const APPLY = process.env.APPLY === "1"
const VESTO = "cmwehh3490rbpmt01rfyypirl"
const ORG = "cmwehh30r0rbomt01nbgz19zm"
const LANIA_BODY =
  "Agradecemos sua mensagem. Não estamos disponíveis no momento, mas entraremos em contato assim que possível."

async function main() {
  const prisma = new PrismaClient()
  const report = { apply: APPLY, changeIds: [], replay: null, metricWouldCount: null, relatorio: null }

  const detect = isAutoReplyMessage(LANIA_BODY, 8000, {})
  report.detector = { detect, windowMs: AUTO_REPLY_WINDOW_MS }

  const contact = await prisma.crmContact.findFirst({
    where: { userId: VESTO, phone: { contains: "85987530915" } },
  })
  if (!contact) throw new Error("Lania não encontrada")
  report.contactId = contact.id

  const conv = await prisma.crmConversation.findFirst({
    where: { contactId: contact.id },
    orderBy: { updatedAt: "desc" },
    include: { contact: true },
  })

  // Replay: simula onCrmMessage com a auto-resposta (não envia nada — só decide skip).
  const fakeMsg = {
    id: "replay-lania-auto",
    fromMe: false,
    body: LANIA_BODY,
    source: "webhook",
    timestamp: new Date("2026-11-29T23:08:28.000Z"),
    raw: { messageType: "conversation", message: { conversation: LANIA_BODY } },
  }
  // Garante outbound FU REC 1 “antes” no banco (já existe). Só chama o handler.
  const result = await onCrmMessage(
    { prisma },
    { conversation: { ...conv, contact }, message: fakeMsg, isNewConversation: false },
  )
  report.replay = result

  // Métrica: a msg de ausência NÃO deve contar como resposta do FU REC 1
  const fuMetric = await prisma.$queryRaw`
    SELECT m.id, m."sentAt",
      EXISTS (
        SELECT 1 FROM "CrmMessage" cm
        WHERE cm."conversationId" = m."conversationId"
          AND cm."fromMe" = false
          AND cm."source" NOT IN ('flow', 'ai', 'import')
          AND cm."timestamp" > m."sentAt"
          AND cm."timestamp" <= m."sentAt" + interval '24 hours'
          AND NOT (
            cm."timestamp" <= m."sentAt" + (${AUTO_REPLY_WINDOW_MS}::int * interval '1 millisecond')
            AND COALESCE(cm.body, '') ~* ${require("../src/lib/leadAlertParse").AUTO_REPLY_SQL_RE}
          )
      ) AS counts_as_reply
    FROM "CrmFlowSendMetric" m
    JOIN "CrmFlow" f ON f.id = m."flowId"
    WHERE m."userId" = ${VESTO}
      AND m."conversationId" = ${conv.id}
      AND f.name ILIKE '%FU REC 1%'
    ORDER BY m."sentAt" DESC
    LIMIT 3
  `
  report.metricWouldCount = fuMetric

  report.relatorio = await relatorioPeriodo(VESTO, { desde: "2026-11-29", ate: "2026-11-29" })

  if (APPLY) {
    let tag = await prisma.crmTag.findFirst({ where: { userId: VESTO, name: "AUTO-RESPOSTA" } })
    if (!tag) tag = await prisma.crmTag.create({ data: { userId: VESTO, name: "AUTO-RESPOSTA", color: "#a78bfa" } })
    await prisma.crmContactTag.upsert({
      where: { contactId_tagId: { contactId: contact.id, tagId: tag.id } },
      create: { contactId: contact.id, tagId: tag.id },
      update: {},
    })
    const id = await recordChange(prisma, {
      orgId: ORG,
      entidade: "contact",
      entidadeId: contact.id,
      acao: "lania_tag_auto_resposta_round3",
      antes: { tags: ["FU REC 1"] },
      depois: { tags: ["FU REC 1", "AUTO-RESPOSTA"], note: "deixar etapa Qualificando; sem msg" },
    })
    report.changeIds.push(id)
  }

  console.log(JSON.stringify(report, null, 2))
  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Fase 1.3: reenvia Meta ConversationStarted do gap 22:44→hotfix (7922ea7),
 * sem duplicar (usa replayConversationStartedGap / event_id).
 * Lista ações de fluxo NÃO reenviadas (só inventário).
 */
process.stdout.write("boot\n")
const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
for (const k of Object.keys(be)) if (be[k] != null) process.env[k] = String(be[k])
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL

const { PrismaClient } = require("@prisma/client")
const { replayConversationStartedGap } = require("../src/lib/metaConversions")

// Gap: inbox persistente liga ~22:44Z até hotfix 7922ea7 (~22:50-23:00)
const GAP_START = new Date("2026-12-01T22:44:00.000Z")
const GAP_END = new Date("2026-12-01T23:05:00.000Z")

async function main() {
  const prisma = new PrismaClient()
  const dry = process.argv.includes("--dry")

  // Contas que tiveram UPSERT no gap (possíveis crm-side dropados)
  const inboxUsers = await prisma.$queryRaw`
    SELECT DISTINCT c."userId", u.name, u.email, w."instanceName"
    FROM "WebhookInbox" w
    JOIN "WhatsAppConnection" c ON c."instanceName" = w."instanceName"
    JOIN "User" u ON u.id = c."userId"
    WHERE w.event = 'MESSAGES_UPSERT'
      AND w."receivedAt" >= ${GAP_START}
      AND w."receivedAt" <= ${GAP_END}
  `

  const metaResults = []
  for (const row of inboxUsers || []) {
    process.stdout.write(`meta replay ${row.name || row.email}\n`)
    try {
      const r = await replayConversationStartedGap(prisma, {
        userId: row.userId,
        since: GAP_START,
        dryRun: dry,
        limit: 300,
      })
      metaResults.push({
        userId: row.userId,
        name: row.name,
        email: row.email,
        candidates: r?.candidates ?? 0,
        sent: r?.sent ?? 0,
        skipped: r?.skipped ?? 0,
        dry,
      })
    } catch (err) {
      metaResults.push({ userId: row.userId, name: row.name, error: err.message })
    }
  }

  // Fluxos: listar runs criados no gap com status que indiquem não-disparo
  // + mensagens inbound webhook no gap sem flow run associado (inventário)
  const inboundGap = await prisma.crmMessage.findMany({
    where: {
      fromMe: false,
      source: "webhook",
      createdAt: { gte: GAP_START, lte: GAP_END },
    },
    take: 500,
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      createdAt: true,
      body: true,
      conversation: {
        select: {
          userId: true,
          contact: { select: { name: true, phone: true } },
          user: { select: { name: true, email: true } },
        },
      },
    },
  })

  const flowSkippedList = []
  for (const m of inboundGap) {
    const runs = await prisma.crmFlowRun
      .count({
        where: {
          conversationId: undefined,
          // schema may use contact/conversation relation differently
        },
      })
      .catch(() => null)
    // Fallback: procura por createdAt próximo
    let nearby = 0
    try {
      nearby = await prisma.crmFlowRun.count({
        where: {
          createdAt: {
            gte: new Date(new Date(m.createdAt).getTime() - 60_000),
            lte: new Date(new Date(m.createdAt).getTime() + 5 * 60_000),
          },
          conversation: { userId: m.conversation.userId },
        },
      })
    } catch {
      nearby = -1
    }
    if (nearby === 0) {
      flowSkippedList.push({
        account: m.conversation.user?.name || m.conversation.user?.email,
        contact: m.conversation.contact?.name || m.conversation.contact?.phone,
        phone: m.conversation.contact?.phone,
        at: m.createdAt,
        preview: String(m.body || "").slice(0, 80),
        note: "inbound_webhook_sem_flow_run_proximo — NAO reenviar",
      })
    }
  }

  console.log(
    JSON.stringify(
      {
        gap: { start: GAP_START, end: GAP_END },
        metaResults,
        metaSentTotal: metaResults.reduce((s, r) => s + (Number(r.sent) || 0), 0),
        flowSkippedCount: flowSkippedList.length,
        flowSkippedList: flowSkippedList.slice(0, 100),
        policy: "fluxos_nao_reenviados",
      },
      null,
      2,
    ),
  )
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

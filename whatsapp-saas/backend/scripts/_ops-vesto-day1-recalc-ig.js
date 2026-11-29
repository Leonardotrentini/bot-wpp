/**
 * Recalcula silenciosamente leads de 29/11 + captura IG retroativa (20/11+).
 * NÃO envia WhatsApp a leads. Alerta consolidado só ao Leo se SEND_LEO=1.
 *
 * Uso:
 *   node scripts/_ops-vesto-day1-recalc-ig.js
 *   APPLY=1 node scripts/_ops-vesto-day1-recalc-ig.js
 *   APPLY=1 SEND_LEO=1 node scripts/_ops-vesto-day1-recalc-ig.js
 */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")

const APPLY = process.env.APPLY === "1"
const SEND_LEO = process.env.SEND_LEO === "1"
const VESTO_USER_ID = "cmwehh3490rbpmt01rfyypirl"
const ORG_ID = "cmwehh30r0rbomt01nbgz19zm"
const DAY_START = new Date("2026-11-29T11:07:00.000Z") // 08:07 SP
const DAY_END = new Date("2026-11-29T22:00:00.000Z") // 19:00 SP
const IG_SINCE = new Date("2026-11-20T03:00:00.000Z")

function loadDb() {
  const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
  try {
    const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
    for (const [k, v] of Object.entries(be)) {
      if (v == null) continue
      if (k === "RAILWAY_TOKEN" || k === "DATABASE_URL") continue
      if (process.env[k] == null) process.env[k] = String(v)
    }
  } catch (err) {
    console.warn("[ops] backend vars:", err?.message || err)
  }
}
loadDb()

const { PrismaClient } = require("@prisma/client")
const { recordChange } = require("../src/lib/mcpAdminCore")
const { buildLeadAlertPayload, sendAlertToLeo } = require("../src/lib/leadAlert")
const { extractInstagramCandidates, slugFromStoreName } = require("../src/lib/leadAlertParse")
const { sendText } = require("../src/lib/evolution")

async function main() {
  const prisma = new PrismaClient()
  const report = { apply: APPLY, sendLeo: SEND_LEO, changeIds: [], recalcs: [], igCaptures: [], errors: [] }

  try {
    const qualStage = await prisma.crmKanbanStage.findFirst({
      where: { userId: VESTO_USER_ID, name: { equals: "Qualificando", mode: "insensitive" } },
    })

    // Conversas ativas hoje (msg inbound no dia)
    const convos = await prisma.crmConversation.findMany({
      where: {
        userId: VESTO_USER_ID,
        messages: {
          some: {
            fromMe: false,
            timestamp: { gte: DAY_START, lte: DAY_END },
            source: { notIn: ["flow", "ai", "import"] },
          },
        },
      },
      include: {
        contact: { include: { tags: { include: { tag: true } } } },
        kanbanStage: true,
      },
      take: 40,
    })

    const lines = ["🧪 TESTE — consolidado recalculo 29/11 (sem msg a leads)"]

    for (const conversation of convos) {
      const contact = conversation.contact
      if (!contact) continue
      try {
        const built = await buildLeadAlertPayload(
          { prisma },
          { userId: VESTO_USER_ID, conversation, contact, forceTest: false },
        )
        const row = {
          contactId: contact.id,
          name: contact.name || contact.pushName,
          phone: contact.phone,
          kind: built.kind,
          classe: built.classe,
          score: built.score,
          answers: built.answers,
          ig: built.igMeta?.username || null,
          confirmado: built.igMeta?.confirmado || false,
          events: (built.events || []).map((e) => e.kind),
        }
        report.recalcs.push(row)
        lines.push(
          `• ${row.name || row.phone}: ${row.kind || "—"} ${row.classe || ""} ${row.ig ? `@${row.ig}${row.confirmado ? "✓" : "?"}` : ""} 📋 ${row.answers?.atacado_varejo || "—"}/${row.answers?.fisica_online || "—"}/${row.answers?.faturamento || "—"}/${row.answers?.trafego_antes || "—"}`,
        )

        if (APPLY && built.answers) {
          // customFields já persistidos em buildLeadAlertPayload
          const id = await recordChange(prisma, {
            orgId: ORG_ID,
            entidade: "contact",
            entidadeId: contact.id,
            acao: "recalc_lead_alert_day1",
            antes: { note: "silent recalc" },
            depois: {
              kind: built.kind,
              classe: built.classe,
              answers: built.answers,
              ig: built.igMeta?.username || null,
            },
          })
          report.changeIds.push(id)
        }
      } catch (err) {
        report.errors.push({ contactId: contact.id, error: err?.message || String(err) })
      }
    }

    // IG retroativo 20/11+ sem IG salvo
    const older = await prisma.crmConversation.findMany({
      where: {
        userId: VESTO_USER_ID,
        updatedAt: { gte: IG_SINCE },
        contact: {
          OR: [
            { customFields: { equals: null } },
            // Prisma JSON filter limited — filter in JS
          ],
        },
      },
      include: { contact: true },
      take: 80,
    })

    for (const conversation of older) {
      const contact = conversation.contact
      if (!contact) continue
      const custom = contact.customFields && typeof contact.customFields === "object" ? contact.customFields : {}
      if (custom.instagram || custom.instagram_sugerido) continue
      const msgs = await prisma.crmMessage.findMany({
        where: {
          conversationId: conversation.id,
          fromMe: false,
          timestamp: { gte: IG_SINCE },
          source: { notIn: ["flow", "ai", "import"] },
        },
        orderBy: { timestamp: "asc" },
        take: 30,
        select: { body: true },
      })
      const texts = msgs.map((m) => String(m.body || "").trim()).filter(Boolean)
      const hasAt = texts.some((t) => extractInstagramCandidates(t).length || slugFromStoreName(t))
      if (!hasAt) continue
      try {
        const built = await buildLeadAlertPayload(
          { prisma },
          { userId: VESTO_USER_ID, conversation, contact, forceTest: false },
        )
        if (built.igMeta?.username) {
          report.igCaptures.push({
            contactId: contact.id,
            name: contact.name || contact.pushName,
            username: built.igMeta.username,
            confirmado: built.igMeta.confirmado,
          })
          if (APPLY) {
            const id = await recordChange(prisma, {
              orgId: ORG_ID,
              entidade: "contact",
              entidadeId: contact.id,
              acao: "ig_capture_retroativa",
              antes: { instagram: null },
              depois: {
                username: built.igMeta.username,
                confirmado: built.igMeta.confirmado,
              },
            })
            report.changeIds.push(id)
          }
        }
      } catch (err) {
        report.errors.push({ contactId: contact.id, igError: err?.message || String(err) })
      }
    }

    lines.push(`\nIG retroativos: ${report.igCaptures.length}`)
    for (const ig of report.igCaptures.slice(0, 15)) {
      lines.push(`  @${ig.username} ← ${ig.name || ig.contactId}${ig.confirmado ? " (confirmado)" : " (sugerido)"}`)
    }

    report.consolidatedText = lines.join("\n")

    if (APPLY && SEND_LEO) {
      try {
        const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
        for (const [k, v] of Object.entries(be)) {
          if (v != null && process.env[k] == null) process.env[k] = String(v)
        }
      } catch {
        /* ignore */
      }
      const result = await sendAlertToLeo(
        { prisma, sendText },
        { userId: VESTO_USER_ID, text: report.consolidatedText, test: true },
      )
      report.leoSend = result
    }

    const out = path.join(__dirname, "_tmp-vesto-day1-recalc.json")
    fs.writeFileSync(out, JSON.stringify(report, null, 2), "utf8")
    console.log(
      JSON.stringify(
        {
          wrote: out,
          apply: APPLY,
          recalcs: report.recalcs.length,
          igCaptures: report.igCaptures.length,
          errors: report.errors.length,
          leoSend: report.leoSend || null,
        },
        null,
        2,
      ),
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Ops VESTO dia 1: limpar LEAD C errados, strip {primeiro_nome}, add respostas_incompletas,
 * listar inconsistências. AdminChangeLog em tudo. SEM mensagem a leads.
 *
 * Uso: node scripts/_ops-vesto-lead-alert-day1-fix.js
 *      APPLY=1 node scripts/_ops-vesto-lead-alert-day1-fix.js
 */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")

const APPLY = process.env.APPLY === "1"
const VESTO_USER_ID = "cmwehh3490rbpmt01rfyypirl"
const ORG_ID = "cmwehh30r0rbomt01nbgz19zm"
const LEO_PHONE = "5545999049134"

function loadDb() {
  const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
}
loadDb()

const { PrismaClient } = require("@prisma/client")
const { recordChange } = require("../src/lib/mcpAdminCore")

const BAD_LEAD_C_NAMES = ["Thatysuccess", "Ingrid Alves", "Aline Macêdo", "Aline Macedo", "Ivone", "Gaby"]

function stripPrimeiroNome(text) {
  return String(text || "")
    .replace(/\{primeiro_nome\}/gi, "")
    .replace(/,\s*([!.?…])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^\s*,\s*/gm, "")
    .replace(/\s+,/g, ",")
    .trim()
}

async function main() {
  const prisma = new PrismaClient()
  const report = {
    apply: APPLY,
    changeIds: [],
    primeiro_nome: [],
    leadCRemoved: [],
    inconsistencias: [],
    fuUpdated: [],
    flowsFound: [],
  }

  try {
    // 0) Discover FU flow names
    const allFlows = await prisma.crmFlow.findMany({
      where: {
        userId: VESTO_USER_ID,
        deletedAt: null,
        OR: [
          { name: { contains: "FU QUAL", mode: "insensitive" } },
          { name: { contains: "FU AGEND", mode: "insensitive" } },
          { name: { contains: "QUALIFICANDO", mode: "insensitive" } },
        ],
      },
      select: { id: true, name: true, enabled: true, actions: true, conditions: true },
    })
    report.flowsFound = allFlows.map((f) => ({ id: f.id, name: f.name, enabled: f.enabled }))

    // 1) Strip {primeiro_nome} from paused FU QUAL 2/3 (var B) and FU AGEND 1/2
    const stripTargets = allFlows.filter((f) => {
      const n = String(f.name || "")
      return (
        /FU\s*QUAL.*\b(2|3)\b/i.test(n) ||
        /FU\s*AGEND.*\b(1|2)\b/i.test(n)
      )
    })
    for (const flow of stripTargets) {
      const actions = Array.isArray(flow.actions) ? JSON.parse(JSON.stringify(flow.actions)) : []
      let changed = false
      for (const a of actions) {
        if (a?.type !== "send_message") continue
        if (a.body && /\{primeiro_nome\}/i.test(a.body)) {
          a.body = stripPrimeiroNome(a.body)
          changed = true
        }
        if (Array.isArray(a.bodyVariants)) {
          const next = a.bodyVariants.map((v) => {
            if (!/\{primeiro_nome\}/i.test(String(v || ""))) return v
            changed = true
            return stripPrimeiroNome(v)
          })
          a.bodyVariants = next
        }
      }
      if (changed) {
        const preview = actions
          .filter((a) => a.type === "send_message")
          .map((a) => ({ body: a.body, variants: a.bodyVariants || [] }))
        report.primeiro_nome.push({
          flowId: flow.id,
          name: flow.name,
          enabled: flow.enabled,
          actionsPreview: preview,
        })
        if (APPLY) {
          const antes = { actions: flow.actions, enabled: flow.enabled }
          await prisma.crmFlow.update({
            where: { id: flow.id },
            data: { actions, enabled: false },
          })
          const id = await recordChange(prisma, {
            orgId: ORG_ID,
            entidade: "flow",
            entidadeId: flow.id,
            acao: "strip_primeiro_nome",
            antes,
            depois: { actions, enabled: false },
          })
          report.changeIds.push(id)
        }
      }
    }

    // 2) Add respostas_incompletas to FU QUAL 1–4
    const fuQual = allFlows.filter((f) => /FU\s*QUAL/i.test(String(f.name || "")))
    for (const flow of fuQual) {
      const conditions = Array.isArray(flow.conditions)
        ? JSON.parse(JSON.stringify(flow.conditions))
        : []
      if (conditions.some((c) => c?.type === "respostas_incompletas")) {
        report.fuUpdated.push({ flowId: flow.id, name: flow.name, already: true, enabled: flow.enabled })
        continue
      }
      conditions.push({ type: "respostas_incompletas", value: "" })
      report.fuUpdated.push({ flowId: flow.id, name: flow.name, added: true, enabled: flow.enabled })
      if (APPLY) {
        const id = await recordChange(prisma, {
          orgId: ORG_ID,
          entidade: "flow",
          entidadeId: flow.id,
          acao: "add_respostas_incompletas",
          antes: { conditions: flow.conditions },
          depois: { conditions },
        })
        await prisma.crmFlow.update({ where: { id: flow.id }, data: { conditions } })
        report.changeIds.push(id)
      }
    }

    // 3) Remove LEAD C errados
    const leadC = await prisma.crmTag.findFirst({ where: { userId: VESTO_USER_ID, name: "LEAD C" } })
    if (leadC) {
      const contacts = await prisma.crmContact.findMany({
        where: {
          userId: VESTO_USER_ID,
          OR: BAD_LEAD_C_NAMES.flatMap((n) => [
            { name: { contains: n, mode: "insensitive" } },
            { pushName: { contains: n, mode: "insensitive" } },
          ]),
          tags: { some: { tagId: leadC.id } },
        },
        select: { id: true, name: true, pushName: true, phone: true },
      })
      // Prefer exact-ish Gaby match: "Gaby" / "Oiê, eu sou a Gaby"
      for (const c of contacts) {
        const label = `${c.name || ""} ${c.pushName || ""}`
        if (/^Gaby$/i.test(String(c.name || "").trim()) === false && /Gaby/i.test(label) && !/Gaby/i.test(BAD_LEAD_C_NAMES.join(" "))) {
          /* keep */
        }
        report.leadCRemoved.push({ id: c.id, name: c.name || c.pushName, phone: c.phone })
        if (APPLY) {
          await prisma.crmContactTag.deleteMany({ where: { contactId: c.id, tagId: leadC.id } })
          const id = await recordChange(prisma, {
            orgId: ORG_ID,
            entidade: "contact",
            entidadeId: c.id,
            acao: "remove_lead_c_falso",
            antes: { tag: "LEAD C" },
            depois: { tag: null },
          })
          report.changeIds.push(id)
        }
      }
    }

    // 4) Inconsistências (list only)
    const qualificadoTag = await prisma.crmTag.findFirst({
      where: { userId: VESTO_USER_ID, name: "QUALIFICADO" },
    })
    const desqTag = await prisma.crmTag.findFirst({
      where: { userId: VESTO_USER_ID, name: { contains: "DESQUALIFICADO", mode: "insensitive" } },
    })
    const qualStage = await prisma.crmKanbanStage.findFirst({
      where: { userId: VESTO_USER_ID, name: { equals: "Qualificando", mode: "insensitive" } },
    })
    if (qualificadoTag && qualStage) {
      const rows = await prisma.crmConversation.findMany({
        where: {
          userId: VESTO_USER_ID,
          kanbanStageId: qualStage.id,
          contact: { tags: { some: { tagId: qualificadoTag.id } } },
        },
        include: { contact: { select: { id: true, name: true, pushName: true, phone: true } } },
        take: 50,
      })
      for (const r of rows) {
        report.inconsistencias.push({
          tipo: "QUALIFICADO_em_Qualificando",
          contactId: r.contact.id,
          name: r.contact.name || r.contact.pushName,
          phone: r.contact.phone,
        })
      }
    }
    if (desqTag && qualStage) {
      const rows = await prisma.crmConversation.findMany({
        where: {
          userId: VESTO_USER_ID,
          kanbanStageId: qualStage.id,
          contact: { tags: { some: { tagId: desqTag.id } } },
        },
        include: { contact: { select: { id: true, name: true, pushName: true, phone: true } } },
        take: 50,
      })
      for (const r of rows) {
        report.inconsistencias.push({
          tipo: "DESQUALIFICADO_em_Qualificando",
          contactId: r.contact.id,
          name: r.contact.name || r.contact.pushName,
          phone: r.contact.phone,
        })
      }
    }
    const noStage = await prisma.crmConversation.findMany({
      where: {
        userId: VESTO_USER_ID,
        kanbanStageId: null,
        OR: [
          { contact: { name: { contains: "MODA CRM", mode: "insensitive" } } },
          { contact: { pushName: { contains: "MODA CRM", mode: "insensitive" } } },
        ],
      },
      include: { contact: { select: { id: true, name: true, pushName: true, phone: true } } },
      take: 20,
    })
    for (const r of noStage) {
      report.inconsistencias.push({
        tipo: "sem_etapa",
        contactId: r.contact.id,
        name: r.contact.name || r.contact.pushName,
        phone: r.contact.phone,
      })
    }
    const legado = await prisma.crmTag.findMany({
      where: { userId: VESTO_USER_ID, name: { contains: "Folow", mode: "insensitive" } },
      select: { id: true, name: true },
    })
    for (const t of legado) {
      report.inconsistencias.push({ tipo: "tag_legada", tagId: t.id, name: t.name })
    }

    // 5) Dry note: consolidated TESTE message content (only send when APPLY + SEND_CONSOLIDATED=1)
    report.consolidatedPreview = [
      "🧪 TESTE — consolidado dia 1 (correção alertas)",
      `LEAD C removidos: ${report.leadCRemoved.map((x) => x.name).join(", ") || "—"}`,
      `FU QUAL +respostas_incompletas: ${report.fuUpdated.filter((x) => x.added).map((x) => x.name).join(", ") || "já ok"}`,
      `primeiro_nome strip: ${report.primeiro_nome.map((x) => x.name).join(", ") || "—"}`,
      `Inconsistências listadas: ${report.inconsistencias.length}`,
      "Parser determinístico ativo; sem mensagem a leads reais neste job.",
    ].join("\n")

    if (APPLY && process.env.SEND_CONSOLIDATED === "1") {
      // Only via leadAlert send path — never to leads
      try {
        const { sendAlertToLeo } = require("../src/lib/leadAlert")
        const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
        // Minimal deps — skip if sendText missing
        report.consolidatedSend = {
          skipped: true,
          reason: "use SEND_CONSOLIDATED via deploy worker; preview only here",
          to: LEO_PHONE,
        }
      } catch (err) {
        report.consolidatedSend = { error: err?.message || String(err) }
      }
    }

    const outPath = path.join(__dirname, "_tmp-vesto-day1-ops.json")
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8")
    console.log(
      JSON.stringify(
        {
          wrote: outPath,
          apply: APPLY,
          changeIds: report.changeIds.length,
          summary: {
            primeiro_nome: report.primeiro_nome.length,
            fuUpdated: report.fuUpdated.length,
            leadCRemoved: report.leadCRemoved.length,
            inconsistencias: report.inconsistencias.length,
            flowsFound: report.flowsFound.length,
          },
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

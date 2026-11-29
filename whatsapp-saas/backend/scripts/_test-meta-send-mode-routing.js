/**
 * Simulação de roteamento por sendMode (sem envio real).
 * + lista dos erros Baseset (timestamp >7d).
 */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")

function loadDb() {
  const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
}
loadDb()

const { PrismaClient } = require("@prisma/client")
const { simulateRoutingDecision, resolveSendMode } = require("../src/lib/metaSendMode")

const PRE_93 = {
  lp: { destino: "PIXEL", action_source: "website", event_name: "ConversationStarted" },
  ctwa: { destino: "PIXEL", action_source: "system_generated", event_name: "ConversationStarted" },
  organic: { destino: "PIXEL", action_source: "system_generated", event_name: "ConversationStarted" },
}

const COMPANIES = [
  { key: "VESTO", email: "vestocooficial@gmail.com", expectMode: "automatico_por_origem" },
  { key: "Outlet", email: "camisetasoutlet22@gmail.com", expectMode: "pixel_site" },
  { key: "Useleve", email: "grupouseleveatacado@gmail.com", expectMode: "pixel_site" },
  { key: "Matter", email: "contato.matterwear@gmail.com", expectMode: "pixel_site" },
  { key: "King", email: "kingatacadobv@outlook.com", expectMode: "pixel_site" },
]

function sameRouting(a, b) {
  return a.destino === b.destino && a.action_source === b.action_source && a.event_name === b.event_name
}

async function main() {
  const prisma = new PrismaClient()
  const report = { generatedAt: new Date().toISOString(), modes: {}, companies: [], baseset: null }

  // A) Matriz por modo (genérica)
  for (const mode of ["pixel_site", "dataset_whatsapp", "automatico_por_origem"]) {
    report.modes[mode] = ["lp", "ctwa", "organic"].map((leadKind) =>
      simulateRoutingDecision({
        sendMode: mode,
        leadKind,
        pixelId: "PIXEL",
        wabaDatasetId: "WABA_DATASET",
      }),
    )
  }

  // B) Empresas reais
  for (const c of COMPANIES) {
    const user = await prisma.user.findFirst({ where: { email: c.email } })
    const integ = user
      ? await prisma.metaIntegration.findUnique({ where: { userId: user.id } })
      : null
    const sendMode = resolveSendMode(integ)
    const sim = ["lp", "ctwa", "organic"].map((leadKind) => {
      const after = simulateRoutingDecision({
        sendMode,
        leadKind,
        pixelId: "PIXEL",
        wabaDatasetId: "WABA_DATASET",
      })
      const before = PRE_93[leadKind]
      const equal =
        c.expectMode === "automatico_por_origem" && leadKind === "ctwa"
          ? after.destino === "WABA_DATASET" &&
            after.action_source === "business_messaging" &&
            after.event_name === "LeadSubmitted"
          : sameRouting(
              { destino: after.destino === "WABA_DATASET" ? "WABA_DATASET" : "PIXEL", ...after },
              before,
            ) ||
            (after.destino === "PIXEL" &&
              after.action_source === before.action_source &&
              after.event_name === before.event_name)
      return {
        leadKind,
        antes: before,
        depois: {
          destino: after.destino,
          action_source: after.action_source,
          event_name: after.event_name,
        },
        igual_ao_pre_93: equal,
      }
    })

    report.companies.push({
      key: c.key,
      email: c.email,
      sendMode_db: integ?.sendMode || null,
      sendMode_resolvido: sendMode,
      expectMode: c.expectMode,
      mode_ok: sendMode === c.expectMode,
      leads: sim,
      all_equal_except_vesto_ctwa: sim.every((s) => s.igual_ao_pre_93),
    })
  }

  // C) Baseset 54 erros
  const baseset = await prisma.user.findFirst({ where: { email: "basesetatacado@gmail.com" } })
  if (baseset) {
    const since = new Date(Date.now() - 48 * 3600 * 1000)
    const deploy = new Date("2026-11-29T10:28:14.000Z")
    const errs = await prisma.metaEventDelivery.findMany({
      where: {
        userId: baseset.id,
        createdAt: { gte: since, lt: deploy },
        OR: [{ httpOk: false }, { error: { not: null } }],
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: {
        eventName: true,
        actionSource: true,
        eventTime: true,
        createdAt: true,
        error: true,
        httpOk: true,
        eventsReceived: true,
      },
    })
    const timestampErrs = errs.filter((e) => /muito no passado|too far in the past|expirado/i.test(String(e.error || "")))
    report.baseset = {
      total_erros_48h_pre_deploy: errs.length,
      timestamp_erros: timestampErrs.length,
      causa:
        "event_time antigo (>7 dias) — Meta rejeita 'O registro de data e hora deste evento é muito no passado'. Provável replay/backfill usando data da 1ª msg/criação do lead, não o momento do envio/tag.",
      amostra: timestampErrs.slice(0, 20).map((e) => ({
        eventName: e.eventName,
        actionSource: e.actionSource,
        eventTime: e.eventTime,
        eventTimeISO: e.eventTime ? new Date(e.eventTime * 1000).toISOString() : null,
        createdAt: e.createdAt,
        error: String(e.error || "").slice(0, 180),
      })),
    }
  }

  const outPath = path.join(__dirname, "_tmp-meta-send-mode-test.json")
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8")
  console.log(JSON.stringify({ wrote: outPath, companies: report.companies.map((c) => ({
    key: c.key,
    mode: c.sendMode_resolvido,
    mode_ok: c.mode_ok,
    equal: c.all_equal_except_vesto_ctwa,
  })), baseset: report.baseset && {
    n: report.baseset.timestamp_erros,
    causa: report.baseset.causa,
  } }, null, 2))

  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Valida extração de faturamento em 10 conversas reais do pipeline + casos sintéticos.
 */
const { PrismaClient } = require("@prisma/client")
const { extractRevenueHint } = (() => {
  // reexport interno — espelha a função do dry-run
  const mod = require("../src/lib/crmAiSdrPipelineDryRun")
  return mod
})()
const { parseAnswerFields } = require("../src/lib/leadAlertParse")

// extractRevenueHint não é exportada — duplicar lógica via dry-run interno
// Preferir testar via parseAnswerFields + carregar dry-run e chamar helper se exportado.

async function main() {
  // Exportar helper se ainda não exportado
  let extract
  try {
    const dry = require("../src/lib/crmAiSdrPipelineDryRun")
    extract = dry.extractRevenueHint
  } catch {
    extract = null
  }
  if (!extract) {
    // fallback: require source and eval — add export below in dry-run
    const fs = require("fs")
    const path = require("path")
    const src = fs.readFileSync(path.join(__dirname, "../src/lib/crmAiSdrPipelineDryRun.js"), "utf8")
    if (!/exports\.extractRevenueHint/.test(src) && !/extractRevenueHint,/.test(src)) {
      console.warn("extractRevenueHint not exported yet — using parseAnswerFields only for synthetic")
    }
  }

  const synthetic = [
    {
      name: "Luciana tráfego 2 mil",
      text: "já investi uns 2 mil em tráfego\nfaturamento uns 40 mil por mês",
      expectMin: 30000,
      expectMax: 50000,
    },
    {
      name: "só tráfego 2 mil",
      text: "já investi uns 2 mil em anúncio no facebook",
      expectNull: true,
    },
    {
      name: "peças x preço",
      text: "vendo umas 800 peças a R$40",
      expectMin: 30000,
      expectMax: 35000,
    },
    {
      name: "faixa acima 20",
      text: "faturamento acima de 20 mil",
      expectMin: 15000,
    },
    {
      name: "preço peça não é fat",
      text: "a peça sai a R$80\natacado",
      expectNull: true,
    },
  ]

  const results = []
  for (const s of synthetic) {
    const parsed = parseAnswerFields(s.text)
    const fromParse = parsed?.faturamento_mensal ?? null
    let fromHint = null
    if (extract) fromHint = extract("", [], s.text)
    const value = fromHint ?? fromParse
    let ok = true
    if (s.expectNull) ok = value == null || value === 0
    else {
      if (s.expectMin != null && !(value >= s.expectMin)) ok = false
      if (s.expectMax != null && !(value <= s.expectMax)) ok = false
    }
    results.push({ case: s.name, value, fromParse, fromHint, ok, text: s.text })
  }

  const prisma = new PrismaClient()
  const VESTO = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
  const convos = await prisma.crmConversation.findMany({
    where: {
      userId: VESTO,
      contact: { archived: false },
      kanbanStage: { name: { in: ["Qualificando", "Qualificado", "Agendando"] } },
    },
    include: { contact: true, kanbanStage: true },
    orderBy: { lastMessageAt: "desc" },
    take: 40,
  })

  const real = []
  for (const c of convos) {
    if (real.length >= 10) break
    const msgs = await prisma.crmMessage.findMany({
      where: { conversationId: c.id },
      orderBy: { timestamp: "desc" },
      take: 40,
      select: { body: true, fromMe: true },
    })
    const blob = msgs
      .slice()
      .reverse()
      .map((m) => m.body || "")
      .join("\n")
    if (!/mil|fatur|pe[cç]as|r\$/i.test(blob)) continue
    const notes = c.contact?.notes || ""
    const value = extract ? extract(notes, [], blob) : parseAnswerFields(blob)?.faturamento_mensal
    // evidência textual
    const fatLines = blob
      .split(/\n+/)
      .filter((l) => /fatur|mil|pe[cç]as|r\$/i.test(l))
      .slice(0, 4)
    real.push({
      name: c.contact?.name || "—",
      phone: c.contact?.phone,
      stage: c.kanbanStage?.name,
      extracted: value,
      evidence: fatLines,
    })
  }

  console.log(
    JSON.stringify(
      {
        synthetic,
        syntheticResults: results,
        syntheticPass: results.filter((r) => r.ok).length,
        syntheticTotal: results.length,
        real10: real,
      },
      null,
      2,
    ),
  )
  await prisma.$disconnect()
  const synOk = results.every((r) => r.ok)
  if (!synOk) process.exit(2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

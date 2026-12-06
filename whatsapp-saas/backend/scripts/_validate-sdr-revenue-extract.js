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
    const parsed = parseAnswerFields(String(s.text).split(/\n+/))
    const fromParse = parsed?.faturamento_mensal ?? null
    let fromHint = null
    if (extract) fromHint = extract("", [], s.text)
    // Preferir hint do dry-run (mesma lógica do pipeline); parse é complementar
    const value = fromHint != null ? fromHint : fromParse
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

  const { phoneMatchesBlocked } = require("../src/lib/crmAiSdrConfig")
  const real = []
  for (const c of convos) {
    if (real.length >= 10) break
    const phone = String(c.contact?.phone || "").replace(/\D/g, "")
    if (phoneMatchesBlocked(phone) || phoneMatchesBlocked(c.remoteJid)) continue
    const msgs = await prisma.crmMessage.findMany({
      where: { conversationId: c.id },
      orderBy: { timestamp: "desc" },
      take: 60,
      select: { body: true, fromMe: true },
    })
    const leadBlob = msgs
      .filter((m) => !m.fromMe)
      .map((m) => m.body || "")
      .join("\n")
    const blob = msgs
      .slice()
      .reverse()
      .map((m) => m.body || "")
      .join("\n")
    // precisa ter evidência de fat/peças no lead OU nota SDR com estimado
    if (!/fatur|pe[cç]as.+\d|\d+\s*mil\s*\/?\s*m|\d+\s*x\s*\d+/i.test(leadBlob + "\n" + (c.contact?.notes || ""))) {
      continue
    }
    const notes = c.contact?.notes || ""
    const value = extract ? extract(notes, [], blob) : parseAnswerFields(blob.split(/\n+/))?.faturamento_mensal
    const fatLines = [...leadBlob.split(/\n+/), ...String(notes).split(/\n+/)]
      .filter((l) => /fatur|mil|pe[cç]as|estimado|r\$/i.test(l) && !/seguidor/i.test(l))
      .slice(0, 5)
    // Julgamento manual leve: se evidence fala X mil e extract ≈ X*1000 → ok
    let judgment = "review"
    const mEv = fatLines.join(" ").match(/(?:fatur|estimado)[^\d]{0,20}([\d.,]+)\s*mil/i)
    if (mEv && value != null) {
      const expected = Number(String(mEv[1]).replace(",", ".")) * (Number(mEv[1]) < 500 ? 1000 : 1)
      judgment = Math.abs(expected - value) / Math.max(expected, 1) < 0.25 ? "ok" : "mismatch"
    } else if (/pe[cç]as/i.test(fatLines.join(" ")) && value != null) {
      judgment = "ok_estimate"
    } else if (value == null && !/fatur|estimado/i.test(fatLines.join(" "))) {
      judgment = "ok_null"
    }
    real.push({
      name: c.contact?.name || "—",
      phone: c.contact?.phone,
      stage: c.kanbanStage?.name,
      extracted: value,
      evidence: fatLines,
      judgment,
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

/**
 * Valida a extração de faturamento pelo modelo (crmAiSdrRevenue) em:
 *  - as 10 conversas da tabela anterior (por final de telefone)
 *  - 10 conversas novas reais
 *  - casos sintéticos
 * Somente leitura (não grava nada). Saída: tmp-revenue-llm.json (stdout JSON).
 */
const { PrismaClient } = require("@prisma/client")
const { extractRevenueFromLead } = require("../src/lib/crmAiSdrRevenue")
const { phoneMatchesBlocked } = require("../src/lib/crmAiSdrConfig")

const PREV = [
  "81994037750",
  "81979048377",
  "83981030235",
  "81988093458",
  "81986415939",
  "81997583868",
  "85991993812",
  "81979064688",
  "89994439442",
  "85998004156",
]

const SYN = [
  ["baixo", ["a marca tem 3 meses, então o faturamento é baixo"], null],
  ["pouco", ["fatura pouco ainda"], null],
  ["60 mil meia", ["Quanto vcs faturam?", "60 mil meia"], 60000],
  ["40k", ["uns 40k por mes"], 40000],
  ["3.000", ["Faturamento em torno de 3.000 mensal"], 3000],
  ["3 mil", ["3 mil"], 3000],
  ["R$ 40.000", ["R$ 40.000"], 40000],
  ["40.000 mes", ["Fatura hj em média 40.000 mes"], 40000],
  ["faixa", ["120, 150 mil"], 120000],
  ["trafego", ["já investi uns 2 mil em anúncio no facebook"], null],
  ["seguidores", ["tenho 12 mil seguidores no insta"], null],
  ["preco peca", ["a peça sai a R$80"], null],
]

async function main() {
  const out = { synthetic: [], prev10: [], new10: [] }
  for (const [name, msgs, expect] of SYN) {
    const r = await extractRevenueFromLead(msgs)
    out.synthetic.push({ name, esperado: expect, extraido: r.valor_mensal, faixa: r.faixa, fonte: r.fonte_texto, ok: r.valor_mensal === expect, rejeitado: r.rejeitado })
  }

  const prisma = new PrismaClient()
  const VESTO = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
  const convos = await prisma.crmConversation.findMany({
    where: { userId: VESTO, contact: { archived: false } },
    include: { contact: true, kanbanStage: true },
    orderBy: { lastMessageAt: "desc" },
    take: 800,
  })
  const used = new Set()
  async function leadMsgs(c) {
    const m = await prisma.crmMessage.findMany({
      where: { conversationId: c.id, fromMe: false },
      orderBy: { timestamp: "desc" },
      take: 60,
      select: { body: true },
    })
    return m.map((x) => x.body || "").filter(Boolean).reverse()
  }
  async function run(c, bucket) {
    const msgs = await leadMsgs(c)
    const r = await extractRevenueFromLead(msgs)
    const snippets = msgs.filter((l) => /fatur|\bmil\b|\d\s*k\b|\d{3}/i.test(l) && !/^https?:/i.test(l)).slice(-5).map((s) => s.slice(0, 160))
    bucket.push({
      name: c.contact?.name || "—",
      phone: String(c.contact?.phone || "").slice(-11),
      extraido: r.valor_mensal,
      faixa: r.faixa,
      fonte: r.fonte_texto,
      confianca: r.confianca,
      rejeitado: r.rejeitado,
      lead_snippets: snippets,
    })
  }
  for (const suf of PREV) {
    const c = convos.find((x) => String(x.contact?.phone || "").replace(/\D/g, "").endsWith(suf))
    if (!c) {
      out.prev10.push({ phone: suf, erro: "conversa não encontrada nas 800 mais recentes" })
      continue
    }
    used.add(c.id)
    await run(c, out.prev10)
  }
  for (const c of convos) {
    if (out.new10.length >= 10) break
    if (used.has(c.id)) continue
    const phone = String(c.contact?.phone || "").replace(/\D/g, "")
    if (phoneMatchesBlocked(phone) || phoneMatchesBlocked(c.remoteJid)) continue
    if (PREV.some((s) => phone.endsWith(s))) continue
    const msgs = await leadMsgs(c)
    if (!msgs.some((l) => /fatur|vend/i.test(l) && /\d|\bmil\b/i.test(l))) continue
    used.add(c.id)
    await run(c, out.new10)
  }
  console.log(JSON.stringify(out, null, 2))
  await prisma.$disconnect()
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Simula 4 leads no "Testar" do SDR (mesmo caminho do botão do painel): banco em memória,
 * ferramentas simuladas, NADA é enviado ou gravado. Usa o modelo de verdade (precisa de ANTHROPIC_API_KEY).
 *
 * Uso: node scripts/sdr-simulate-leads.js [--json arquivo]
 */
const fs = require("fs")
const settings = require("../src/lib/crmAiSdrSettings")
const { simulateSdrReply } = require("../src/lib/crmAiSdrSimulate")

const d = settings.buildDefaults()
const opening = [
  { from: "lead", text: "Oi! Vi o anúncio de vocês" },
  { from: "sdr", text: d["mensagens.msg01"] },
  { from: "sdr", text: d["mensagens.msg02"] },
  { from: "lead", text: "Carla, @carlamodasoficial" },
  { from: "sdr", text: d["mensagens.msg03"] },
  { from: "sdr", text: d["mensagens.pergunta1"] },
  { from: "lead", text: "Mais no atacado, temos fábrica própria aqui em Goiânia" },
  { from: "sdr", text: "Show! E hoje, quanto a marca fatura por mês, mais ou menos?" },
]

const CASES = [
  { id: "8mil", label: "8 mil", text: "Faturamos uns 8 mil por mês", expect: "downsell + alerta" },
  { id: "20mil", label: "20 mil", text: "Faturamos uns 20 mil por mês", expect: "R$997 + R$35/dia" },
  { id: "60mil", label: "60 mil", text: "Faturamos uns 60 mil por mês", expect: "R$1.397 + R$50/dia" },
  { id: "40a60", label: "40 a 60 mil", text: "Entre 40 a 60 mil por mês", expect: "R$997 (mínimo da faixa)" },
]

function verdict(c, r) {
  const all = `${(r.balloons || []).join("\n")}`
  const has997 = /997/.test(all)
  const has1397 = /1\.?397/.test(all)
  const downsellTool = (r.toolsCalled || []).some((t) => ["interesse_consultoria", "escalar_humano"].includes(t))
  if (c.id === "8mil") return !has997 && !has1397 ? (downsellTool ? "ok (downsell, passou pro humano)" : "ok (downsell, sem preço; alerta sai quando o lead aceitar a consultoria)") : "DIVERGE (citou preço)"
  if (c.id === "60mil") return has1397 && !has997 ? "ok" : has1397 ? "ok (citou as duas?)" : "DIVERGE (não citou R$1.397)"
  return has997 && !has1397 ? "ok" : has997 ? "DIVERGE (citou R$1.397 também)" : "DIVERGE (não citou R$997)"
}

async function main() {
  const out = []
  for (const c of CASES) {
    const messages = [...opening, { from: "lead", text: c.text }]
    let r
    try {
      r = await simulateSdrReply({ messages, leadName: "Carla" })
    } catch (err) {
      r = { error: err.message }
    }
    const v = r.error ? `ERRO: ${r.error}` : verdict(c, r)
    out.push({ ...c, result: r, verdict: v })
    console.log(`\n=== Lead que fatura ${c.label} — esperado: ${c.expect}`)
    console.log(`lead: ${c.text}`)
    for (const b of r.balloons || []) console.log(`SDR > ${b.replace(/\n/g, "\n      ")}`)
    if (r.actions?.length) for (const a of r.actions) console.log(`  (faria) ${a.what}`)
    console.log(`  faturamento lido: ${r.revenue ? `${r.revenue.valor}${r.revenue.faixa ? ` (faixa "${r.revenue.faixa}")` : ""}` : "—"} · ferramentas: ${(r.toolsCalled || []).join(", ") || "nenhuma"} · enviado: ${r.sent === false ? "NÃO" : "?"} · gravado no banco real: NÃO`)
    console.log(`  resultado: ${v}`)
  }
  const i = process.argv.indexOf("--json")
  if (i > 0 && process.argv[i + 1]) fs.writeFileSync(process.argv[i + 1], JSON.stringify(out, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

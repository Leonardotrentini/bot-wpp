/**
 * Diagnóstico SÓ LEITURA: mede o tempo do painel do SDR (buildSdrPanel) e lista as consultas lentas.
 *   node scripts/_diag-painel-tempo.js
 * Não imprime dados de leads, só a forma da consulta e o tempo.
 */
const { PrismaClient } = require("@prisma/client")

const prisma = new PrismaClient({ log: [{ emit: "event", level: "query" }] })
const slow = []
prisma.$on("query", (e) => {
  if (e.duration >= 300) slow.push({ ms: e.duration, q: String(e.query).replace(/\s+/g, " ").slice(0, 220) })
})

async function main() {
  const panel = require("../src/lib/crmAiSdrPanel")
  const t0 = Date.now()
  const out = await panel.buildSdrPanel(prisma)
  console.log(`buildSdrPanel: ${Date.now() - t0} ms · seções ${out.sections.length} · erros ${JSON.stringify(out.activity?.loadErrors || [])}`)
  slow.sort((a, b) => b.ms - a.ms)
  for (const s of slow.slice(0, 12)) console.log(`${s.ms} ms · ${s.q}`)
}

main()
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())

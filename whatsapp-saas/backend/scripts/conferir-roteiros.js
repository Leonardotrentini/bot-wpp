/** Confere as regras dos roteiros prontos. Uso: node scripts/conferir-roteiros.js [arquivo.json ...] (sem argumento: a biblioteca inteira) */
const fs = require("fs")
const path = require("path")
const { conferirRoteiro, duracaoDe } = require("../src/lib/roteiros/regras")
const { TIPOS, DESTINOS } = require("../src/lib/roteiros/tipos")
const pasta = path.join(__dirname, "../src/lib/roteiros/biblioteca")
const completa = process.argv.length < 3
const arquivos = completa ? fs.readdirSync(pasta).filter((f) => f.endsWith(".json")).map((f) => path.join(pasta, f)) : process.argv.slice(2)
let erros = 0
for (const f of arquivos) {
  const xs = JSON.parse(fs.readFileSync(f, "utf8"))
  for (const t of TIPOS) if (!xs.some((r) => r.tipo === t.id)) { erros++; console.log(`${path.basename(f)}: falta ${t.id}`) }
  for (const r of xs) {
    const e = conferirRoteiro(r)
    if (!DESTINOS[r.destino]) e.push("Destino inválido.")
    if (completa && !(r.nota >= 9)) e.push(`Nota ${r.nota}: abaixo de 9.`)
    if (e.length) { erros += e.length; console.log(`${path.basename(f)} ${r.tipo} (${duracaoDe(r)} s):\n  - ${e.join("\n  - ")}`) }
  }
}
console.log(`${arquivos.length} arquivos, ${erros} erros.`)
process.exit(erros ? 1 : 0)

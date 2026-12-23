/** Confere as regras dos roteiros prontos. Uso: node scripts/conferir-roteiros.js [arquivo.json ...] (sem argumento: a biblioteca inteira) */
const fs = require("fs")
const path = require("path")
const { conferirRoteiro, duracaoDe } = require("../src/lib/roteiros/regras")
const { roteiroComFecho } = require("../src/lib/roteiros/fecho")
const { pathToFileURL } = require("url")
const { NICHOS } = require("../src/lib/roteiros/nichos")
const { conferirMensagem } = require("../src/lib/roteiros/mensagens")
const { TIPOS, DESTINOS } = require("../src/lib/roteiros/tipos")
const pasta = path.join(__dirname, "../src/lib/roteiros/biblioteca")
const completa = process.argv.length < 3
const arquivos = completa ? fs.readdirSync(pasta).filter((f) => f.endsWith(".json")).map((f) => path.join(pasta, f)) : process.argv.slice(2)
let erros = 0
for (const f of arquivos) {
  // Confere como a pessoa vê: já com o fecho padrão.
  const xs = JSON.parse(fs.readFileSync(f, "utf8")).map(roteiroComFecho)
  for (const t of TIPOS) if (!xs.some((r) => r.tipo === t.id)) { erros++; console.log(`${path.basename(f)}: falta ${t.id}`) }
  const titulos = xs.map((r) => `${r.tipo} ${r.titulo.trim().toLowerCase()}`)
  for (const t of titulos.filter((t, i) => titulos.indexOf(t) !== i)) { erros++; console.log(`${path.basename(f)}: título repetido, ${t}`) }
  for (const r of xs) {
    const e = conferirRoteiro(r)
    if (!DESTINOS[r.destino]) e.push("Destino inválido.")
    if (e.length) { erros += e.length; console.log(`${path.basename(f)} ${r.tipo} (${duracaoDe(r)} s):\n  - ${e.join("\n  - ")}`) }
  }
}
/** As mensagens prontas moram no painel, porque usam o mesmo segmento das automações. */
async function mensagens() {
  const { MOMENTOS, mensagensDe } = await import(pathToFileURL(path.join(__dirname, "../../src/components/roteiros/mensagensProntas.js")))
  let total = 0
  for (const n of NICHOS) {
    if (!fs.existsSync(path.join(pasta, `${n.id}.json`))) { erros++; console.log(`${n.id}: sem roteiro pronto`) }
    const xs = mensagensDe(n.id)
    total += xs.length
    for (const m of MOMENTOS) if (!xs.some((x) => x.momento === m.id)) { erros++; console.log(`${n.id}: sem mensagem de ${m.nome}`) }
    for (const x of xs) {
      const e = conferirMensagem(x, { destino: x.momento === "anuncio" ? "anuncio" : "conversa" })
      if (x.lacunas.length > 3) e.push(`${x.lacunas.length} espaços para preencher.`)
      if (/<\w+>|undefined/.test(x.mensagens.join(" "))) e.push("Sobrou campo do segmento.")
      if (e.length) { erros += e.length; console.log(`${n.id} ${x.titulo}:\n  - ${e.join("\n  - ")}`) }
    }
  }
  console.log(`${total} mensagens em ${NICHOS.length} segmentos.`)
}
;(completa ? mensagens() : Promise.resolve()).then(() => {
  console.log(`${arquivos.length} arquivos, ${erros} erros.`)
  process.exit(erros ? 1 : 0)
})

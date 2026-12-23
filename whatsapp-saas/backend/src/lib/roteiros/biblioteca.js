/**
 * Roteiros prontos, um arquivo por nicho em ./biblioteca, com várias versões de cada ângulo. A `nota` guardada veio da revisão feita na criação, com outra régua; não compare com a do gerador.
 * Servem para gravar na hora e como referência de qualidade para o gerador.
 */
const fs = require("fs")
const path = require("path")
const { TIPOS } = require("./tipos")
const { duracaoDe, lacunasDe } = require("./regras")
const { roteiroComFecho } = require("./fecho")

const PASTA = path.join(__dirname, "biblioteca")
const ORDEM = TIPOS.map((t) => t.id)
const BIBLIOTECA = fs
  .readdirSync(PASTA)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .flatMap((f) => {
    const nicho = f.replace(/\.json$/, "")
    return JSON.parse(fs.readFileSync(path.join(PASTA, f), "utf8"))
      .map(roteiroComFecho)
      .sort((a, b) => ORDEM.indexOf(a.tipo) - ORDEM.indexOf(b.tipo))
      .map((r, i) => ({ id: `${nicho}-${r.tipo}-${i}`, nicho, nome: TIPOS.find((t) => t.id === r.tipo)?.nome, ...r, duracao: duracaoDe(r), lacunas: lacunasDe(r) }))
  })

/** Referências do mesmo ângulo: primeiro os nichos pedidos, depois os outros, para o estudo crescer a cada rodada. */
function exemplosDe({ nichos = [], tipo, destino, quantos = 1 }) {
  const peso = (r) => (nichos.includes(r.nicho) ? 2 : 0) + (r.destino === destino ? 1 : 0)
  return BIBLIOTECA.filter((r) => r.tipo === tipo).sort((a, b) => peso(b) - peso(a) || (b.nota || 0) - (a.nota || 0)).slice(0, quantos)
}

module.exports = { BIBLIOTECA, exemplosDe }

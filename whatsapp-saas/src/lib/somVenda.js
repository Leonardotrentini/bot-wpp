/** "Cha-ching" original, sintetizado aqui: gaveta da registradora, sino duplo e moedas caindo. */

const DURACAO = 1.5
const PICO = 0.85

// Parciais fora da série harmônica: é o que faz soar metal, e não flauta.
const PARCIAIS_SINO = [[1, 1, 1], [2.01, 0.55, 0.7], [2.74, 0.4, 0.5], [4.07, 0.25, 0.3], [5.43, 0.14, 0.2]]

/** Ruído com semente fixa: o som sai sempre igual. */
function criarRuido(semente) {
  let s = semente
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2147483648 - 1
  }
}

/** Gera as amostras (mono, -1 a 1) na taxa pedida. */
export function amostrasSomVenda(taxa) {
  const saida = new Float32Array(Math.ceil(DURACAO * taxa))
  const ruido = criarRuido(7)

  const somar = (inicio, duracao, amostra) => {
    const de = Math.round(inicio * taxa)
    const ate = Math.min(saida.length, de + Math.round(duracao * taxa))
    for (let i = de; i < ate; i++) saida[i] += amostra((i - de) / taxa)
  }
  const clique = (inicio, volume, queda) => {
    let anterior = 0
    somar(inicio, queda * 6, (t) => {
      const r = ruido()
      const agudo = r - anterior
      anterior = r
      return agudo * volume * Math.exp(-t / queda)
    })
  }
  const sino = (inicio, freq, volume, queda) => {
    for (const [razao, forca, sustenta] of PARCIAIS_SINO) {
      if (freq * razao > taxa * 0.45) continue
      somar(inicio, queda * 6, (t) => Math.min(1, t / 0.002) * volume * forca * Math.exp(-t / (queda * sustenta)) * Math.sin(2 * Math.PI * freq * razao * t))
    }
  }

  // "Cha": tecla e gaveta.
  clique(0, 0.35, 0.012)
  clique(0.055, 0.5, 0.022)
  somar(0.05, 0.12, (t) => 0.45 * Math.exp(-t / 0.03) * Math.sin(2 * Math.PI * 170 * t))
  // "Ching": sino duplo.
  sino(0.13, 1568, 0.45, 0.16)
  sino(0.21, 2093, 0.6, 0.32)
  // Moedas.
  for (const [inicio, freq, volume] of [[0.42, 3520, 0.16], [0.5, 4186, 0.14], [0.57, 3136, 0.13], [0.66, 3951, 0.1], [0.77, 4699, 0.07]]) {
    sino(inicio, freq, volume, 0.07)
  }

  const fim = Math.round(0.08 * taxa)
  for (let i = 0; i < fim; i++) saida[saida.length - 1 - i] *= i / fim
  let pico = 0
  for (const v of saida) pico = Math.max(pico, Math.abs(v))
  for (let i = 0; i < saida.length; i++) saida[i] *= PICO / pico
  return saida
}

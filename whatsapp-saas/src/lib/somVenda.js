/** Som de venda original, sintetizado aqui: gaveta da registradora em três batidas e sino agudo com rastro longo. */

/** Gera as amostras (mono, -1 a 1) na taxa pedida. */
export function amostrasSomVenda(taxa) {
  const saida = new Float32Array(Math.ceil(1.8 * taxa))
  let s = 11
  const ruido = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2147483648 - 1
  }
  const somar = (ini, d, f) => {
    const de = Math.round(ini * taxa),
      ate = Math.min(saida.length, de + Math.round(d * taxa))
    for (let i = de; i < ate; i++) saida[i] += f((i - de) / taxa)
  }
  const metal = (ini, d, freq, q, vol, env) => {
    const w = (2 * Math.PI * freq) / taxa,
      r = Math.exp(-w / (2 * q)),
      a = 2 * r * Math.cos(w),
      b = -r * r
    const g = Math.sqrt(1 - r * r)
    let y1 = 0,
      y2 = 0
    somar(ini, d, (t) => {
      const y = ruido() * g + a * y1 + b * y2
      y2 = y1
      y1 = y
      return y * Math.sin(w) * vol * env(t)
    })
  }
  const cai = (q) => (t) => Math.min(1, t / 0.0008) * Math.exp(-t / q)
  const batida = (ini, grave, medio, agudo, q) => {
    metal(ini, q * 7, 620, 2, grave, cai(q * 1.3))
    metal(ini, q * 7, 2100, 1.6, medio, cai(q))
    metal(ini, q * 7, 6400, 1.4, agudo, cai(q))
    metal(ini, q * 7, 10500, 1.6, agudo, cai(q * 0.8))
  }
  const sino = (ini, parciais) => {
    for (const [f, v, q] of parciais) {
      if (f > taxa * 0.45) continue
      somar(ini, q * 5, (t) => Math.min(1, t / 0.001) * v * Math.exp(-t / q) * Math.sin(2 * Math.PI * f * t))
    }
  }
  batida(0.035, 0.45, 0.35, 0.15, 0.03)
  batida(0.065, 0.7, 0.55, 0.4, 0.03)
  batida(0.15, 0.8, 0.7, 1.2, 0.02)
  sino(0.15, [
    [8750, 0.14, 0.05],
    [7100, 0.08, 0.04],
  ])
  for (const [t, v] of [
    [0.19, 0.4],
    [0.205, 0.55],
    [0.222, 0.7],
    [0.24, 0.65],
    [0.256, 0.6],
  ])
    batida(t, v * 0.6, v * 0.8, v * 0.8, 0.015)
  batida(0.285, 0.6, 0.7, 0.7, 0.018)
  metal(0.285, 0.9, 900, 1, 0.012, cai(0.2))
  sino(0.285, [
    [1335, 0.045, 0.75],
    [3240, 0.1, 0.6],
    [5655, 0.21, 0.7],
    [5668, 0.05, 0.6],
    [8590, 0.13, 0.5],
    [8890, 0.04, 0.3],
    [11900, 0.045, 0.2],
  ])
  const fim = Math.round(0.25 * taxa)
  for (let i = 0; i < fim; i++) saida[saida.length - 1 - i] *= i / fim
  let pico = 0
  for (const v of saida) pico = Math.max(pico, Math.abs(v))
  const forca = 1.3 / pico,
    teto = 0.88 / Math.tanh(1.3)
  for (let i = 0; i < saida.length; i++) saida[i] = Math.tanh(saida[i] * forca) * teto
  return saida
}

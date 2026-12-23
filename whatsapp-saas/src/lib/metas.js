const REAIS = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const REAIS_SEM_CENTAVOS = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 })
const NUMERO = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 })

export function reais(centavos) {
  if (centavos == null) return '—'
  return (Math.abs(centavos) >= 100_000 ? REAIS_SEM_CENTAVOS : REAIS).format(centavos / 100)
}

export function numero(n) {
  return n == null ? '—' : NUMERO.format(n)
}

export function porcento(n) {
  return n == null ? '—' : `${NUMERO.format(n)}%`
}

/** "1.250,90" → 1250.9. Vazio = null; inválido = NaN. */
export function lerNumero(texto) {
  const limpo = String(texto ?? '').replace(/[R$%\s]/g, '')
  if (!limpo) return null
  const normal = limpo.includes(',')
    ? limpo.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(limpo)
      ? limpo.replace(/\./g, '')
      : limpo
  return /^\d+(\.\d+)?$/.test(normal) ? Number(normal) : NaN
}

export function lerCentavos(texto) {
  const n = lerNumero(texto)
  return n == null ? null : Math.round(n * 100)
}

export function centavosParaCampo(centavos) {
  if (centavos == null) return ''
  return (centavos / 100).toLocaleString('pt-BR', { minimumFractionDigits: centavos % 100 ? 2 : 0, maximumFractionDigits: 2 })
}

export function numeroParaCampo(n) {
  return n == null ? '' : String(n).replace('.', ',')
}

export function mesAtual() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7)
}

export function mudarMes(mes, delta) {
  const [a, m] = mes.split('-').map(Number)
  return new Date(Date.UTC(a, m - 1 + delta, 1)).toISOString().slice(0, 7)
}

export function nomeDoMes(mes) {
  const [a, m] = mes.split('-').map(Number)
  const nome = new Date(a, m - 1, 15).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  return nome.charAt(0).toUpperCase() + nome.slice(1)
}

export function diaCurto(ymd) {
  return `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}`
}

const CHAVE_SOM = 'vg_som_vendas'

export function somLigado() {
  return localStorage.getItem(CHAVE_SOM) !== 'off'
}

export function definirSom(ligado) {
  localStorage.setItem(CHAVE_SOM, ligado ? 'on' : 'off')
}

let contexto = null

/** Som de caixa registradora, gerado na hora (sem arquivo). O navegador só toca depois de um clique na página. */
export function tocarSomVenda() {
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return
  contexto ??= new Ctx()
  if (contexto.state === 'suspended') void contexto.resume().catch(() => {})
  const agora = contexto.currentTime
  for (const [freq, inicio, duracao] of [[1318, 0, 0.12], [1760, 0.1, 0.5], [2637, 0.1, 0.35]]) {
    const osc = contexto.createOscillator()
    const vol = contexto.createGain()
    osc.type = 'triangle'
    osc.frequency.value = freq
    vol.gain.setValueAtTime(0.0001, agora + inicio)
    vol.gain.exponentialRampToValueAtTime(0.18, agora + inicio + 0.01)
    vol.gain.exponentialRampToValueAtTime(0.0001, agora + inicio + duracao)
    osc.connect(vol).connect(contexto.destination)
    osc.start(agora + inicio)
    osc.stop(agora + inicio + duracao)
  }
}

import { amostrasSomVenda } from './somVenda.js'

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
let gravacao = null

/** O navegador só libera áudio num toque da pessoa. Chamar em um clique deixa o som pronto para a próxima venda. */
export function prepararSom() {
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) return null
  contexto ??= new Ctx()
  if (contexto.state !== 'running') void contexto.resume().catch(() => {})
  return contexto
}

export function tocarSomVenda() {
  const ctx = prepararSom()
  if (!ctx) return
  if (!gravacao) {
    const amostras = amostrasSomVenda(ctx.sampleRate)
    gravacao = ctx.createBuffer(1, amostras.length, ctx.sampleRate)
    gravacao.getChannelData(0).set(amostras)
  }
  const fonte = ctx.createBufferSource()
  fonte.buffer = gravacao
  fonte.connect(ctx.destination)
  fonte.start()
}

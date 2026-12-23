/**
 * Regras que não dependem de opinião: tempo, estrutura e fatos.
 * O juiz de copy dá a nota; isto aqui decide se o roteiro pode ser gravado como está.
 */

const { trechoCopiado } = require("./referencia")

const MAX_SEGUNDOS = 50
/** Fala de vídeo rápido em português: até 2,8 palavras por segundo ainda dá para entender. */
const PALAVRAS_POR_SEGUNDO = 2.8
const MAX_CENA = 6
const MAX_GANCHO = 4
const BLOCOS = ["HOOK", "BODY", "CTA"]

const semAcento = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
const palavras = (s) => String(s || "").replace(/\[[^\]]*\]/g, "lacuna").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length

/** Números que mudam o que está sendo prometido. "2 em 1" e contagem de cenas também precisam vir do pedido. */
function numerosDe(texto) {
  return (String(texto || "").match(/\d+(?:[.,]\d+)*/g) || []).map((n) => n.replace(/[.,]00$/, "").replace(/\.(?=\d{3}\b)/g, ""))
}

const PROIBIDOS = [
  [/\b(ultimas? (pecas|unidades)|so hoje|acaba hoje|por tempo limitado|ultimas? horas)\b/, "urgência", /ultim|hoje|limitad|acaba|ate |dia|hora/],
  [/\b(melhor do brasil|numero 1|n[ºo°] ?1|o mais barato|menor preco|imbativel)\b/, "superlativo que precisa de prova", null],
  [/\b(garantid[oa]|100%|nunca (desbota|encolhe|deforma)|nao (desbota|encolhe|deforma|da bolinha))\b/, "garantia", /garant|100|desbot|encolh|deform|bolinha/],
  [/\b(lucro (certo|garantido)|dinheiro facil|fique rico|ganhe ate)\b/, "promessa de ganho", null],
  [/\b(emagrec|afina a cintura|some com a celulite|reduz medidas)\w*/, "promessa sobre o corpo", null],
  [/\b(frete gratis|parcel\w+|sem juros)\b/, "condição comercial", /frete|parcel|juros/],
  [/\b(milhares de|centenas de) (clientes|lojistas|revendedor\w+|pedidos)\b/, "prova social", /milhares|centenas|\d{3}/],
]

/** Tudo que a pessoa informou, em um texto só. É a única fonte de fatos permitida. */
function fatosDoPedido(pedido = {}) {
  const p = pedido.produto || {}
  return [pedido.oferta, pedido.prova, pedido.diferenciais, pedido.observacoes, pedido.loja, ...Object.values(p)].filter(Boolean).join(" \n ")
}

function textoDoRoteiro(r) {
  return [r?.titulo, r?.legenda, ...(r?.mensagens || []), ...(r?.cenas || []).flatMap((c) => [c.fala, c.textoNaTela])].filter(Boolean).join(" \n ")
}

/** Devolve a lista do que está errado. Vazia = pode gravar. */
function conferirRoteiro(roteiro, pedido = {}) {
  const erros = []
  const cenas = Array.isArray(roteiro?.cenas) ? roteiro.cenas : []
  if (cenas.length < 4) erros.push("Precisa de pelo menos 4 cenas para ter ritmo.")
  const ordem = cenas.map((c) => BLOCOS.indexOf(c.bloco))
  if (BLOCOS.some((b, i) => !ordem.includes(i)) || ordem.some((o, i) => o < 0 || (i && o < ordem[i - 1]))) {
    erros.push("As cenas têm de seguir HOOK, BODY e CTA, nessa ordem.")
  }
  const total = cenas.reduce((s, c) => s + (Number(c.segundos) || 0), 0)
  if (total > MAX_SEGUNDOS) erros.push(`Dura ${total} s. O limite é ${MAX_SEGUNDOS} s.`)
  cenas.forEach((c, i) => {
    const seg = Number(c.segundos) || 0
    if (seg <= 0) erros.push(`Cena ${i + 1} está sem duração.`)
    if (seg > MAX_CENA) erros.push(`Cena ${i + 1} dura ${seg} s. Corte em cenas de até ${MAX_CENA} s.`)
    const n = palavras(c.fala)
    if (seg > 0 && n > Math.ceil(seg * PALAVRAS_POR_SEGUNDO) + 1) erros.push(`Cena ${i + 1} tem ${n} palavras para ${seg} s. Não dá tempo de falar.`)
    if (!String(c.imagem || "").trim()) erros.push(`Cena ${i + 1} não diz o que filmar.`)
  })
  const gancho = cenas.filter((c) => c.bloco === "HOOK").reduce((s, c) => s + (Number(c.segundos) || 0), 0)
  if (gancho > MAX_GANCHO) erros.push(`O gancho dura ${gancho} s. Tem de prender em até ${MAX_GANCHO} s.`)

  const copia = trechoCopiado(textoDoRoteiro(roteiro), pedido.referencia?.fala)
  if (copia) erros.push(`Copiou a fala do vídeo de referência: "${copia}". Diga com outras palavras.`)

  return [...erros, ...errosDeFato(textoDoRoteiro(roteiro), pedido)]
}

/** Número, promessa e urgência que não vieram do pedido. Vale para vídeo e para mensagem. */
function errosDeFato(texto, pedido = {}) {
  const erros = []
  const fatos = fatosDoPedido(pedido)
  const conhecidos = new Set(numerosDe(fatos))
  const inventados = [...new Set(numerosDe(texto))].filter((n) => !conhecidos.has(n))
  if (inventados.length) erros.push(`Número que ninguém informou: ${inventados.join(", ")}. Use uma lacuna entre colchetes.`)
  const alvo = semAcento(texto)
  const base = semAcento(fatos)
  for (const [padrao, nome, liberaSe] of PROIBIDOS) {
    const achou = alvo.match(padrao)
    if (achou && !(liberaSe && liberaSe.test(base))) erros.push(`"${achou[0]}" é ${nome} sem base no que foi informado.`)
  }
  if (/[—–]/.test(texto)) erros.push("Não use travessão; quase ninguém escreve ou fala assim.")
  return erros
}

/** Lacunas que a pessoa precisa preencher antes de gravar. */
const lacunasDe = (r) => [...new Set((textoDoRoteiro(r).match(/\[[^\]]+\]/g) || []))]
const duracaoDe = (r) => (r?.cenas || []).reduce((s, c) => s + (Number(c.segundos) || 0), 0)

module.exports = { MAX_SEGUNDOS, MAX_CENA, MAX_GANCHO, PALAVRAS_POR_SEGUNDO, BLOCOS, palavras, numerosDe, fatosDoPedido, textoDoRoteiro, conferirRoteiro, errosDeFato, lacunasDe, duracaoDe }

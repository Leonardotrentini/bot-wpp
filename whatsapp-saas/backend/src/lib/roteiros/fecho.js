/** Todo vídeo e todo texto de anúncio terminam do mesmo jeito: mandando clicar em Saiba mais. */
const FECHO = "Clique em Saiba mais."
const NA_TELA = "Saiba mais"
const PEDE_CLIQUE = /saiba\s+mais/i
/** Outra ação junto do clique divide a pessoa. */
const OUTRA_ACAO = /whats|zap\b|\bchama(r)?\b|\bme (chama|manda|fala|conta|diz)|\bmand[ae]\b|\brespond[ae]\b|\bcoment[ae]\b|\bescrev[ae]\b|\bdirect\b|\bprivado\b|link na bio|arrasta/i

const soClique = (s) => PEDE_CLIQUE.test(s) && !OUTRA_ACAO.test(s)
/** Tira do fim as frases que pedem outra coisa e termina com o clique. */
function textoComFecho(texto) {
  const s = String(texto || "").trim()
  if (!s || soClique(s)) return s
  // O que está entre colchetes é uma lacuna: ponto dentro dela não separa frase.
  const frases = s.match(/(?:\[[^\]]*\]|[^.!?\n[])+(?:[.!?]+\s*|\n+|$)/g) || [s]
  while (frases.length && (OUTRA_ACAO.test(frases.at(-1)) || PEDE_CLIQUE.test(frases.at(-1)) || (frases.length > 1 && /\?\s*$/.test(frases.at(-1))))) frases.pop()
  const corpo = frases.join("").trim()
  // Texto em parágrafos continua em parágrafos.
  const espaco = corpo.includes("\n") ? "\n\n" : " "
  return corpo ? `${corpo}${/[.!?]$/.test(corpo) ? "" : "."}${espaco}${FECHO}` : FECHO
}

function roteiroComFecho(r) {
  if (!Array.isArray(r?.cenas)) return r
  const ultima = r.cenas.map((c) => c.bloco).lastIndexOf("CTA")
  const cenas = r.cenas
    .filter((c, i) => c.bloco !== "CTA" || i === ultima || !OUTRA_ACAO.test(`${c.fala} ${c.textoNaTela}`))
    .map((c) => (c.bloco === "CTA" && c === r.cenas[ultima] ? { ...c, ...(soClique(c.fala) ? {} : { fala: FECHO, segundos: Math.min(Number(c.segundos) || 3, 3) }), textoNaTela: NA_TELA } : c))
  return { ...r, cenas, ...(r.legenda ? { legenda: textoComFecho(r.legenda) } : {}) }
}

/** Só o texto do anúncio tem o botão; conversa e grupo seguem pedindo uma resposta. */
function mensagemComFecho(m, pedido) {
  if (pedido?.destino !== "anuncio" || !m?.mensagens?.length) return m
  return { ...m, mensagens: m.mensagens.map((t, i, todas) => (i === todas.length - 1 ? textoComFecho(t) : t)) }
}

module.exports = { FECHO, textoComFecho, roteiroComFecho, mensagemComFecho }

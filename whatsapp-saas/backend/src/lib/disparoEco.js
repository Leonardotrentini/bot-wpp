/**
 * Textos de disparo enviados há pouco, por conta. O WhatsApp devolve o eco do próprio envio pelo webhook,
 * às vezes antes de a mensagem estar gravada; sem isto ela pareceria digitada por uma pessoa.
 */
const VALIDADE_MS = 3 * 60 * 1000
const recentes = new Map() // userId -> [{ texto, ate }]

const normalizar = (t) => String(t || "").replace(/\s+/g, " ").trim()

function registrarEnvio(userId, texto) {
  const agora = Date.now()
  const lista = (recentes.get(userId) || []).filter((e) => e.ate > agora)
  lista.push({ texto: normalizar(texto), ate: agora + VALIDADE_MS })
  recentes.set(userId, lista)
}

function ehEcoDeDisparo(userId, texto) {
  const lista = recentes.get(userId)
  if (!lista) return false
  const t = normalizar(texto)
  return Boolean(t) && lista.some((e) => e.texto === t && e.ate > Date.now())
}

module.exports = { registrarEnvio, ehEcoDeDisparo }

/** Fala do vídeo de referência em texto, no modelo mais barato. Sem chave para esta conta, devolve vazio. */
const { transcribeAudioBase64 } = require("../crmAiAudio")
const { assertTranscriptAccountAllowed, resolveTranscriptApiCredentials } = require("../mcpAudioTranscript")

const MODELO = process.env.ROTEIRO_TRANSCRIBE_MODEL || "gpt-4o-mini-transcribe"

async function transcreverReferencia({ userId, base64 }) {
  const { apiKey, baseUrl, source } = await resolveTranscriptApiCredentials(userId)
  if (!apiKey) return ""
  // A chave do servidor é da Vesto; as outras empresas usam a delas.
  if (source === "OPENAI_API_KEY" && !(await assertTranscriptAccountAllowed(userId)).ok) return ""
  return transcribeAudioBase64({ apiKey, baseUrl, base64, mime: "audio/wav", model: MODELO })
}

module.exports = { transcreverReferencia }

/**
 * Modelos disponíveis no construtor de agentes e preço por 1M tokens (US$).
 * Anthropic: tabela oficial (cache write ≈ 1,25× a entrada; cache read conforme tabela).
 * OpenAI: preços públicos de lista.
 */

const MODELS = [
  { id: "claude-opus-5-5", provider: "anthropic", label: "Claude Opus 5.5", in: 4, out: 20, cacheWrite: 5, cacheRead: 0.2, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
  { id: "claude-sonnet-5-5", provider: "anthropic", label: "Claude Sonnet 5.5", in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.1, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
  { id: "claude-haiku-5-5", provider: "anthropic", label: "Claude Haiku 5.5", in: 0.1, out: 0.5, cacheWrite: 0.125, cacheRead: 0.01, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium" },
  { id: "claude-fable-5-2", provider: "anthropic", label: "Claude Fable 5.2", in: 8, out: 40, cacheWrite: 10, cacheRead: 0.2, efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high" },
  { id: "gpt-4o-mini", provider: "openai", label: "GPT-4o mini", in: 0.15, out: 0.6, cacheWrite: 0.15, cacheRead: 0.075, efforts: [], defaultEffort: null },
  { id: "gpt-4o", provider: "openai", label: "GPT-4o", in: 2.5, out: 10, cacheWrite: 2.5, cacheRead: 1.25, efforts: [], defaultEffort: null },
  { id: "gpt-4.1-mini", provider: "openai", label: "GPT-4.1 mini", in: 0.4, out: 1.6, cacheWrite: 0.4, cacheRead: 0.1, efforts: [], defaultEffort: null },
  { id: "gpt-4.1", provider: "openai", label: "GPT-4.1", in: 2, out: 8, cacheWrite: 2, cacheRead: 0.5, efforts: [], defaultEffort: null },
]

/** Transcrição (US$ por minuto de áudio). */
const TRANSCRIBE_MODELS = [
  { id: "gpt-4o-mini-transcribe", label: "GPT-4o mini transcribe", perMinute: 0.003 },
  { id: "gpt-4o-transcribe", label: "GPT-4o transcribe", perMinute: 0.006 },
  { id: "whisper-1", label: "Whisper", perMinute: 0.006 },
]

/** Voz (texto → áudio) da MiniMax: US$ por 1M de caracteres, preço avulso (pacote mensal costuma sair mais barato). */
const VOICE_MODELS = [
  { id: "speech-2.8-turbo", label: "Turbo (mais barata)", perMillionChars: 60 },
  { id: "speech-2.8-hd", label: "HD (mais qualidade)", perMillionChars: 100 },
]

const byId = new Map(MODELS.map((m) => [m.id, m]))

function modelInfo(id) {
  return byId.get(String(id || "")) || null
}

function providerOf(id) {
  return modelInfo(id)?.provider || (String(id || "").startsWith("claude") ? "anthropic" : "openai")
}

/**
 * Custo de uma chamada. usage normalizado: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }.
 * Modelo desconhecido → preço do modelo mais caro do mesmo provedor (nunca subestimar).
 */
function costUsd(model, usage = {}) {
  let p = modelInfo(model)
  if (!p) {
    const prov = providerOf(model)
    p = MODELS.filter((m) => m.provider === prov).sort((a, b) => b.out - a.out)[0]
  }
  const inT = Number(usage.inputTokens || 0)
  const outT = Number(usage.outputTokens || 0)
  const cr = Number(usage.cacheReadTokens || 0)
  const cw = Number(usage.cacheWriteTokens || 0)
  const total = (inT * p.in + outT * p.out + cr * p.cacheRead + cw * p.cacheWrite) / 1_000_000
  return Math.round(total * 1e6) / 1e6
}

function transcribeCost(model, seconds) {
  const m = TRANSCRIBE_MODELS.find((x) => x.id === model) || TRANSCRIBE_MODELS[0]
  return Math.round(((Number(seconds || 0) / 60) * m.perMinute) * 1e6) / 1e6
}

function voiceCost(model, chars) {
  const m = VOICE_MODELS.find((x) => x.id === model) || VOICE_MODELS[VOICE_MODELS.length - 1]
  return Math.round(Number(chars || 0) * m.perMillionChars) / 1e6
}

/** Lista para o painel (sem campos internos). */
function publicModelList() {
  return {
    models: MODELS.map((m) => ({
      id: m.id,
      provider: m.provider,
      label: m.label,
      priceIn: m.in,
      priceOut: m.out,
      efforts: m.efforts,
      defaultEffort: m.defaultEffort,
    })),
    transcribe: TRANSCRIBE_MODELS,
    voiceModels: VOICE_MODELS,
  }
}

module.exports = { MODELS, TRANSCRIBE_MODELS, VOICE_MODELS, voiceCost, modelInfo, providerOf, costUsd, transcribeCost, publicModelList }

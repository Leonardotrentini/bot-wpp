/**
 * Voz da MiniMax (texto → áudio) com a chave da empresa.
 *
 * A MiniMax responde HTTP 200 mesmo em erro: o resultado de verdade vem em base_resp.status_code.
 * Docs: https://platform.minimax.io/docs/api-reference/speech-t2a-http
 */

const { VOICE_MODELS, voiceCost } = require("./pricing")

const BASE_URL = "https://api.minimax.io/v1"
const PREVIEW_MAX_CHARS = 300
const AUTH_CODES = new Set([1004, 2049])

function fail(code, message) {
  return Object.assign(new Error(message), { code })
}

function errorFrom(httpStatus, base) {
  const status = Number(base?.status_code || 0)
  if (httpStatus === 401 || httpStatus === 403 || AUTH_CODES.has(status)) return fail("INVALID_KEY", "A MiniMax recusou a chave. Confira se ela está ativa.")
  if (httpStatus === 429 || status === 1002 || status === 1039) return fail("RATE_LIMIT", "Limite por minuto da MiniMax atingido. Espere um pouco e tente de novo.")
  if (status === 1008) return fail("NO_BALANCE", "A conta MiniMax está sem saldo ou sem pontos.")
  return fail("PROVIDER_ERROR", `A MiniMax não conseguiu atender (código ${status || httpStatus}).`)
}

async function call(path, apiKey, body, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  let res
  let json
  try {
    res = await fetchImpl(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    json = await res.json().catch(() => null)
  } catch {
    throw fail("NO_CONNECTION", "Não deu para falar com a MiniMax agora.")
  }
  if (!res.ok || !json || Number(json.base_resp?.status_code || 0) !== 0) throw errorFrom(res.status, json?.base_resp)
  return json
}

/** Valida a chave listando as vozes (não gera áudio, não gasta caracteres). */
async function probe(apiKey, { fetchImpl = fetch } = {}) {
  try {
    await call("/get_voice", apiKey, { voice_type: "system" }, { fetchImpl, timeoutMs: 15000 })
    return { ok: true, status: "ok" }
  } catch (err) {
    if (err.code === "INVALID_KEY") return { ok: false, status: "invalida" }
    if (err.code === "NO_CONNECTION") return { ok: false, status: "sem_conexao" }
    return { ok: false, status: "erro_provedor" }
  }
}

/** Vozes em português do catálogo + as clonadas/criadas na conta da empresa. */
async function listVoices(apiKey, { fetchImpl = fetch } = {}) {
  const json = await call("/get_voice", apiKey, { voice_type: "all" }, { fetchImpl })
  const map = (list, own) =>
    (Array.isArray(list) ? list : [])
      .filter((v) => v?.voice_id)
      .map((v) => ({ id: v.voice_id, name: v.voice_name || v.voice_id, description: [].concat(v.description || []).join(" "), own }))
  const system = map(json.system_voice, false)
    .filter((v) => /^portuguese/i.test(v.id))
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...map(json.voice_cloning, true), ...map(json.voice_generation, true), ...system]
}

/** Gera um MP3. Devolve { base64, mime, model, chars, costUsd, durationMs }. */
async function synthesize(apiKey, { voiceId, model, text, speed = 1 }, { fetchImpl = fetch } = {}) {
  const json = await call(
    "/t2a_v2",
    apiKey,
    {
      model,
      text,
      stream: false,
      output_format: "hex",
      language_boost: "Portuguese",
      voice_setting: { voice_id: voiceId, speed },
      audio_setting: { format: "mp3", sample_rate: 32000, bitrate: 128000, channel: 1 },
    },
    { fetchImpl, timeoutMs: 60000 },
  )
  const audio = Buffer.from(String(json.data?.audio || ""), "hex")
  if (!audio.length) throw fail("EMPTY_AUDIO", "A MiniMax não devolveu áudio.")
  const chars = Number(json.extra_info?.usage_characters) || text.length
  return { base64: audio.toString("base64"), mime: "audio/mpeg", model, chars, costUsd: voiceCost(model, chars), durationMs: Number(json.extra_info?.audio_length) || null }
}

async function preview(apiKey, { voiceId, model, text } = {}, opts = {}) {
  const id = typeof voiceId === "string" ? voiceId : ""
  const body = typeof text === "string" ? text.trim() : ""
  if (!id.trim() || id.length > 256) throw fail("VALIDATION", "Escolha uma voz.")
  if (!VOICE_MODELS.some((m) => m.id === model)) throw fail("VALIDATION", "Qualidade de voz desconhecida.")
  if (!body) throw fail("VALIDATION", "Escreva a frase da prévia.")
  if (body.length > PREVIEW_MAX_CHARS) throw fail("VALIDATION", `A prévia aceita até ${PREVIEW_MAX_CHARS} caracteres.`)
  return synthesize(apiKey, { voiceId: id, model, text: body }, opts)
}

module.exports = { PREVIEW_MAX_CHARS, probe, listVoices, synthesize, preview }

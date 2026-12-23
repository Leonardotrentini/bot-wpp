/**
 * Voz da MiniMax (texto → áudio) com a chave da empresa.
 *
 * A MiniMax responde HTTP 200 mesmo em erro: o resultado de verdade vem em base_resp.status_code.
 * Docs: https://platform.minimax.io/docs/api-reference/speech-t2a-http
 */

const crypto = require("crypto")
const fs = require("fs")
const os = require("os")
const path = require("path")
const { VOICE_MODELS, voiceCost } = require("./pricing")
const { runFfmpeg, probeMediaDurationSeconds, stripDataUrl } = require("../whatsappAudio")

const BASE_URL = "https://api.minimax.io/v1"
const PREVIEW_MAX_CHARS = 300
const CLONE_MIN_SECONDS = 10
const CLONE_MAX_SECONDS = 300
const CLONE_MAX_BYTES = 15 * 1024 * 1024
/** Taxa da MiniMax por voz clonada, cobrada no 1º uso. */
const CLONE_FEE_USD = 1.5
const UNUSED_VOICE_TTL_MS = 7 * 24 * 3600 * 1000
const AUTH_CODES = new Set([1004, 2049])
/** Respostas da MiniMax para voz que ela não reconhece. */
const UNKNOWN_VOICE_CODES = new Set([2013, 2042, 2054, 20132])

function fail(code, message) {
  return Object.assign(new Error(message), { code })
}

function errorFrom(httpStatus, base) {
  const status = Number(base?.status_code || 0)
  if (httpStatus === 401 || httpStatus === 403 || AUTH_CODES.has(status)) return fail("INVALID_KEY", "A MiniMax recusou a chave. Confira se ela está ativa.")
  if (httpStatus === 429 || status === 1002 || status === 1039) return fail("RATE_LIMIT", "Limite por minuto da MiniMax atingido. Espere um pouco e tente de novo.")
  if (status === 2038) return fail("CLONE_NOT_ALLOWED", "A MiniMax ainda não liberou clonagem nesta conta. Conclua a verificação da conta no site deles.")
  if (status === 1026) return fail("AUDIO_REJECTED", "A MiniMax recusou o conteúdo deste áudio. Grave outro.")
  if (status === 1008) return fail("NO_BALANCE", "A conta MiniMax está sem saldo ou sem pontos.")
  return Object.assign(fail("PROVIDER_ERROR", `A MiniMax não conseguiu atender (código ${status || httpStatus}).`), { providerStatus: status })
}

/** body: objeto/string (JSON) ou FormData. Com raw: true devolve o texto da resposta (ids maiores que o Number do JS aguenta). */
async function call(path, apiKey, body, { fetchImpl = fetch, timeoutMs = 20000, raw = false } = {}) {
  const isForm = body instanceof FormData
  let res
  let text
  try {
    res = await fetchImpl(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, ...(isForm ? {} : { "Content-Type": "application/json" }) },
      body: isForm || typeof body === "string" ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    text = await res.text()
  } catch {
    throw fail("NO_CONNECTION", "Não deu para falar com a MiniMax agora.")
  }
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    /* resposta que não é JSON cai no erro abaixo */
  }
  if (!res.ok || !json || Number(json.base_resp?.status_code || 0) !== 0) throw errorFrom(res.status, json?.base_resp)
  return raw ? text : json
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
async function synthesize(apiKey, { voiceId, model, text, speed = 1 }, { fetchImpl = fetch, timeoutMs = 60000 } = {}) {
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
    { fetchImpl, timeoutMs },
  )
  const audio = Buffer.from(String(json.data?.audio || ""), "hex")
  if (!audio.length) throw fail("EMPTY_AUDIO", "A MiniMax não devolveu áudio.")
  const chars = Number(json.extra_info?.usage_characters) || text.length
  return { base64: audio.toString("base64"), mime: "audio/mpeg", model, chars, costUsd: voiceCost(model, chars), durationMs: Number(json.extra_info?.audio_length) || null }
}

async function preview(apiKey, { voiceId, model, text, speed = 1 } = {}, opts = {}) {
  const id = typeof voiceId === "string" ? voiceId : ""
  const body = typeof text === "string" ? text.trim() : ""
  if (!id.trim() || id.length > 256) throw fail("VALIDATION", "Escolha uma voz.")
  if (!VOICE_MODELS.some((m) => m.id === model)) throw fail("VALIDATION", "Qualidade de voz desconhecida.")
  if (!body) throw fail("VALIDATION", "Escreva a frase da prévia.")
  if (body.length > PREVIEW_MAX_CHARS) throw fail("VALIDATION", `A prévia aceita até ${PREVIEW_MAX_CHARS} caracteres.`)
  if (!(typeof speed === "number" && speed >= 0.5 && speed <= 2)) throw fail("VALIDATION", "Velocidade entre 0,5 e 2.")
  return synthesize(apiKey, { voiceId: id, model, text: body, speed }, opts)
}

/** Qualquer gravação → MP3 mono (a MiniMax só aceita mp3, m4a e wav; o navegador grava webm). */
async function toMp3(input) {
  const id = crypto.randomUUID()
  const tmpIn = path.join(os.tmpdir(), `vesto-voz-in-${id}`)
  const tmpOut = path.join(os.tmpdir(), `vesto-voz-out-${id}.mp3`)
  try {
    await fs.promises.writeFile(tmpIn, input)
    await runFfmpeg(["-y", "-protocol_whitelist", "file", "-i", tmpIn, "-vn", "-t", String(CLONE_MAX_SECONDS + 1), "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", "-map_metadata", "-1", tmpOut])
    return await fs.promises.readFile(tmpOut)
  } catch {
    throw fail("VALIDATION", "Não deu para ler este áudio. Grave de novo ou envie um mp3, m4a ou wav.")
  } finally {
    await Promise.all([tmpIn, tmpOut].map((f) => fs.promises.unlink(f).catch(() => {})))
  }
}

/**
 * Clona a voz a partir de uma gravação. O CRM não guarda a gravação.
 * Cobrança da MiniMax: aqui só os caracteres da prévia; a taxa por voz vem no 1º uso da voz.
 */
async function cloneVoice(apiKey, { audioBase64, text, model, reduceNoise = false } = {}, { fetchImpl = fetch } = {}) {
  const input = Buffer.from(stripDataUrl(typeof audioBase64 === "string" ? audioBase64 : ""), "base64")
  if (!input.length) throw fail("VALIDATION", "Grave ou envie um áudio.")
  if (input.length > CLONE_MAX_BYTES) throw fail("VALIDATION", "Áudio grande demais. Limite: 15 MB.")
  const demoText = typeof text === "string" ? text.trim() : ""
  if (!demoText || demoText.length > PREVIEW_MAX_CHARS) throw fail("VALIDATION", `A frase da prévia precisa ter de 1 a ${PREVIEW_MAX_CHARS} caracteres.`)
  if (!VOICE_MODELS.some((m) => m.id === model)) throw fail("VALIDATION", "Qualidade de voz desconhecida.")
  const mp3 = await toMp3(input)
  const seconds = await probeMediaDurationSeconds({ media: mp3.toString("base64"), mimetype: "audio/mpeg" })
  if (!seconds || seconds < CLONE_MIN_SECONDS) throw fail("VALIDATION", `Grave pelo menos ${CLONE_MIN_SECONDS} segundos.`)
  if (seconds > CLONE_MAX_SECONDS) throw fail("VALIDATION", "O áudio pode ter no máximo 5 minutos.")

  const form = new FormData()
  form.append("purpose", "voice_clone")
  form.append("file", new Blob([mp3], { type: "audio/mpeg" }), "voz.mp3")
  const uploaded = await call("/files/upload", apiKey, form, { fetchImpl, timeoutMs: 60000, raw: true })
  // file_id é int64: JSON.parse arredondaria os últimos dígitos. Lê e reenvia o número como veio.
  const fileId = uploaded.match(/"file_id"\s*:\s*"?(\d+)/)?.[1]
  if (!fileId) throw fail("PROVIDER_ERROR", "A MiniMax não confirmou o envio do áudio.")

  const voiceId = `Vesto_${crypto.randomBytes(8).toString("hex")}`
  const body = JSON.stringify({ voice_id: voiceId, text: demoText, model, language_boost: "Portuguese", need_noise_reduction: Boolean(reduceNoise), need_volume_normalization: true })
  const json = await call("/voice_clone", apiKey, `{"file_id":${fileId},${body.slice(1)}`, { fetchImpl, timeoutMs: 90000 })
  const chars = Number(json.extra_info?.usage_characters) || demoText.length
  const demoUrl = /^https:\/\//i.test(json.demo_audio || "") ? json.demo_audio : null
  return { voiceId, demoUrl, model, chars, costUsd: voiceCost(model, chars), seconds: Math.round(seconds) }
}

// ── Vozes próprias da empresa (nome e situação ficam no CRM) ──

function cleanName(name) {
  const n = typeof name === "string" ? name.replace(/\s+/g, " ").trim() : ""
  if (!n || n.length > 40) throw fail("VALIDATION", "Dê um nome de até 40 letras para a voz.")
  return n
}

const storedVoices = (row) => (Array.isArray(row?.minimaxVoices) ? row.minimaxVoices : [])

/** Cria ou atualiza uma voz no cadastro da empresa. */
async function rememberVoice(prisma, organizationId, voiceId, patch) {
  const row = await prisma.organizationAgentKeys.findUnique({ where: { organizationId } })
  const list = storedVoices(row)
  const old = list.find((v) => v.id === voiceId)
  const next = { id: voiceId, name: voiceId, used: true, createdAt: new Date().toISOString(), ...old, key4: row?.minimaxLast4 || null, ...patch }
  await prisma.organizationAgentKeys.update({ where: { organizationId }, data: { minimaxVoices: [next, ...list.filter((v) => v.id !== voiceId)].slice(0, 500) } })
  return next
}

/**
 * Apaga a voz na conta MiniMax. Devolve false quando a MiniMax não a reconhece como voz clonada nem criada por texto
 * (voz nunca usada: ela mesma descarta em 7 dias, sem cobrar).
 */
async function deleteVoice(apiKey, voiceId, { fetchImpl = fetch } = {}) {
  for (const voice_type of ["voice_cloning", "voice_generation"]) {
    try {
      await call("/delete_voice", apiKey, { voice_type, voice_id: voiceId }, { fetchImpl })
      return true
    } catch (err) {
      if (!UNKNOWN_VOICE_CODES.has(err.providerStatus)) throw err
    }
  }
  return false
}

async function forgetVoice(prisma, organizationId, voiceId) {
  const row = await prisma.organizationAgentKeys.findUnique({ where: { organizationId } })
  await prisma.organizationAgentKeys.update({ where: { organizationId }, data: { minimaxVoices: storedVoices(row).filter((v) => v.id !== voiceId) } })
}

/** Voz clonada aqui que ainda não foi usada: o 1º uso cobra a taxa por voz. */
function isPending(row, voiceId) {
  return storedVoices(row).some((v) => v.id === voiceId && v.used === false)
}

/** Junta a lista da MiniMax com os nomes dados no CRM e as vozes novas, que ela pode demorar a listar (e apaga em 7 dias sem uso). */
function mergeVoices(voices, row, now = Date.now()) {
  const stored = storedVoices(row)
  const byId = new Map(stored.map((v) => [v.id, v]))
  const listed = new Set(voices.map((v) => v.id))
  const fresh = stored
    .filter((v) => !listed.has(v.id) && v.key4 === row?.minimaxLast4 && now - new Date(v.createdAt).getTime() < UNUSED_VOICE_TTL_MS)
    .map((v) => ({ id: v.id, name: v.name, description: "", own: true, pending: v.used === false }))
  return [...fresh, ...voices.map((v) => (v.own && byId.has(v.id) ? { ...v, name: byId.get(v.id).name, pending: byId.get(v.id).used === false } : v))]
}

module.exports = { PREVIEW_MAX_CHARS, CLONE_FEE_USD, probe, listVoices, synthesize, preview, cloneVoice, cleanName, rememberVoice, deleteVoice, forgetVoice, isPending, mergeVoices }

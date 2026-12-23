/**
 * Transcreve áudio recebido no CRM com a chave de IA da empresa (API compatível com OpenAI).
 */

const { getBase64FromMediaMessage } = require("./evolution")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const {
  ensureMessageRaw,
  extractMediaBase64Payload,
  readStoredMessageMedia,
} = require("./crmMedia")

const TRANSCRIBE_MODEL = process.env.OPENAI_TRANSCRIBE_MODEL || "whisper-1"
const MAX_AUDIO_BYTES = Number(process.env.CRM_AI_AUDIO_MAX_BYTES || 20 * 1024 * 1024)

function isAudioMessage(msg) {
  const type = String(msg?.type || "").toLowerCase()
  return type.includes("audio") || type.includes("ptt")
}

function hasTranscript(body) {
  return String(body || "").trim().startsWith("[Áudio]")
}

function isAudioPlaceholder(body) {
  const text = String(body || "").trim()
  if (!text) return true
  if (hasTranscript(text)) return false
  if (text === "🎤 Áudio" || text === "🎤") return true
  return /^(áudio|audio|mensagem de voz|ptt)$/i.test(text)
}

function needsTranscript(msg) {
  return isAudioMessage(msg) && !msg?.fromMe && !hasTranscript(msg?.body) && isAudioPlaceholder(msg?.body)
}

async function loadAudioPayload(prisma, msg) {
  const stored = readStoredMessageMedia(msg)
  if (stored?.base64) return stored

  const rawRecord = await ensureMessageRaw({ prisma }, msg)
  if (!rawRecord || typeof rawRecord !== "object") return null

  const conn = await ensureWhatsAppConnected(prisma, msg.userId)
  if (!conn?.instanceName) return null

  const resp = await getBase64FromMediaMessage(conn.instanceName, rawRecord, {})
  return extractMediaBase64Payload(resp)
}

async function transcribeAudioBase64({ apiKey, baseUrl, base64, mime, model }) {
  const clean = String(base64 || "").replace(/^data:[^;]+;base64,/i, "").trim()
  const key = String(apiKey || "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[\r\n\t]+/g, "")
    .trim()
  if (!clean || !key) return ""
  const buffer = Buffer.from(clean, "base64")
  if (!buffer.length || buffer.length > MAX_AUDIO_BYTES) return ""

  const type = mime || "audio/ogg"
  const ext = type.includes("mpeg") ? "mp3" : type.includes("mp4") || type.includes("m4a") ? "m4a" : type.includes("wav") ? "wav" : "ogg"
  const form = new FormData()
  form.append("file", new Blob([buffer], { type }), `audio.${ext}`)
  form.append("model", String(model || TRANSCRIBE_MODEL))
  form.append("language", "pt")

  const root = String(baseUrl || "https://api.openai.com/v1").replace(/\/$/, "")
  const res = await fetch(`${root}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => "")
    throw new Error(`transcrição ${res.status} ${detail.slice(0, 180)}`)
  }
  const data = await res.json()
  return String(data?.text || "").trim()
}

/**
 * Devolve o texto que o agente deve ler. Grava a transcrição no corpo da mensagem
 * para não baixar o áudio de novo na próxima resposta.
 */
async function textForAgentMessage(prisma, msg, aiClient) {
  const body = String(msg?.body || "").trim()
  if (!needsTranscript(msg)) return body
  if (!aiClient?.apiKey) return body || "[Áudio]"

  try {
    const media = await loadAudioPayload(prisma, msg)
    if (!media?.base64) return body || "[Áudio]"
    const transcript = await transcribeAudioBase64({
      apiKey: aiClient.apiKey,
      baseUrl: aiClient.baseUrl,
      base64: media.base64,
      mime: media.mimetype || msg.mediaMime,
    })
    if (!transcript) return body || "[Áudio]"
    const stored = `[Áudio] ${transcript}`.slice(0, 4000)
    if (msg.id) {
      await prisma.crmMessage.update({ where: { id: msg.id }, data: { body: stored } }).catch(() => {})
    }
    return stored
  } catch (err) {
    console.error("[crm-ai] áudio:", err?.message || err)
    return body || "[Áudio]"
  }
}

module.exports = {
  isAudioMessage,
  isAudioPlaceholder,
  needsTranscript,
  textForAgentMessage,
  transcribeAudioBase64,
}

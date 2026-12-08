/**
 * Transcrição de áudio sob demanda (MCP).
 * Cache em MessageTranscript; mídia só em memória (sem gravar em disco).
 */

const { prisma } = require("./prisma")
const { getBase64FromMediaMessage } = require("./evolution")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const { normalizeMessageMediaKind } = require("./crmCore")
const {
  ensureMessageRaw,
  extractMediaBase64Payload,
  readStoredMessageMedia,
} = require("./crmMedia")
const { isAudioMessage, transcribeAudioBase64 } = require("./crmAiAudio")
const { resolveOrgAiClient } = require("./crmAiCredentials")

const MAX_AUDIO_SEC = Math.max(1, Number(process.env.MAX_AUDIO_SEC || 300) || 300)
const MAX_TRANSCRIPTS_PER_DAY = Math.max(
  1,
  Number(process.env.MAX_TRANSCRIPTS_PER_DAY || 150) || 150,
)
const TRANSCRIBE_MODEL =
  process.env.OPENAI_TRANSCRIBE_MODEL || "gpt-4o-mini-transcribe"
const OPENAI_BASE_DEFAULT = String(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(
  /\/$/,
  "",
)

/** Remove espaços, quebras e aspas envolventes da chave. */
function sanitizeApiKey(raw) {
  return String(raw || "")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/[\r\n\t]+/g, "")
    .trim()
}

/**
 * Prefere chave da empresa (OrganizationAiConfig); senão OPENAI_API_KEY do env.
 * Nunca loga a chave — só last4/source.
 */
async function resolveTranscriptApiCredentials(userId) {
  const member = await prisma.organizationMember.findUnique({
    where: { userId: String(userId) },
    select: { organizationId: true },
  })
  if (member?.organizationId) {
    const org = await resolveOrgAiClient(prisma, member.organizationId)
    const key = sanitizeApiKey(org?.apiKey)
    if (org?.configured && key) {
      return {
        apiKey: key,
        baseUrl: String(org.baseUrl || OPENAI_BASE_DEFAULT).replace(/\/$/, ""),
        source: "organizationAiConfig",
        last4: org.last4 || key.slice(-4),
      }
    }
  }
  const envKey = sanitizeApiKey(process.env.OPENAI_API_KEY)
  if (envKey) {
    return {
      apiKey: envKey,
      baseUrl: OPENAI_BASE_DEFAULT,
      source: "OPENAI_API_KEY",
      last4: envKey.slice(-4),
    }
  }
  return { apiKey: null, baseUrl: OPENAI_BASE_DEFAULT, source: null, last4: null }
}

/**
 * OPENAI_API_KEY de transcrição MCP: somente contas allowlist.
 * Default = VESTO OFICIAL (vestocooficial@gmail.com) + MCP_USER_ID.
 */
function parseCsvEnv(name) {
  return String(process.env[name] || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

function allowedTranscriptEmails() {
  const fromEnv = parseCsvEnv("MCP_TRANSCRIPT_ALLOWED_EMAILS")
  if (fromEnv.length) return fromEnv
  return ["vestocooficial@gmail.com"]
}

function allowedTranscriptUserIds() {
  const fromEnv = parseCsvEnv("MCP_TRANSCRIPT_ALLOWED_USER_IDS")
  const mcpUser = String(process.env.MCP_USER_ID || "").trim().toLowerCase()
  const ids = new Set(fromEnv)
  if (mcpUser) ids.add(mcpUser)
  return ids
}

async function assertTranscriptAccountAllowed(userId) {
  const uid = String(userId || "").trim()
  if (!uid) {
    return { ok: false, erro: "Transcrição indisponível: conta não autorizada." }
  }
  if (allowedTranscriptUserIds().has(uid.toLowerCase())) {
    return { ok: true }
  }
  const user = await prisma.user.findFirst({
    where: { id: uid },
    select: { email: true },
  })
  const email = String(user?.email || "")
    .trim()
    .toLowerCase()
  if (email && allowedTranscriptEmails().includes(email)) {
    return { ok: true }
  }
  return {
    ok: false,
    erro:
      "Transcrição de áudio liberada somente para a conta VESTO OFICIAL (vestocooficial@gmail.com). OPENAI_API_KEY não é usada em outras contas.",
  }
}

/** USD estimado por minuto (aprox.) para log. */
function costPerMinuteUsd(model) {
  const m = String(model || "").toLowerCase()
  if (m.includes("gpt-4o-mini-transcribe")) return 0.003
  if (m.includes("gpt-4o-transcribe")) return 0.006
  if (m.includes("whisper")) return 0.006
  return 0.006
}

function startOfSaoPauloDay(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
  const day = fmt.format(date) // YYYY-MM-DD
  // 00:00 America/Sao_Paulo → UTC aproximado via offset do próprio dia
  const guess = new Date(`${day}T03:00:00.000Z`) // SP é UTC-3 (sem DST desde 2019)
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(guess)
  const hour = Number(parts.find((p) => p.type === "hour")?.value || 0)
  const minute = Number(parts.find((p) => p.type === "minute")?.value || 0)
  return new Date(guess.getTime() - (hour * 60 + minute) * 60_000)
}

function extractAudioDurationSec(msg) {
  const raw = msg?.raw
  if (!raw || typeof raw !== "object") return null
  const paths = [
    raw?.message?.audioMessage?.seconds,
    raw?.message?.pttMessage?.seconds,
    raw?.message?.message?.audioMessage?.seconds,
    raw?.message?.message?.pttMessage?.seconds,
    raw?.audioMessage?.seconds,
    raw?.pttMessage?.seconds,
    raw?.data?.message?.audioMessage?.seconds,
    raw?.Message?.audioMessage?.seconds,
  ]
  for (const v of paths) {
    const n = Number(v)
    if (Number.isFinite(n) && n > 0) return Math.round(n)
  }
  return null
}

async function countTranscriptsToday(userId) {
  const since = startOfSaoPauloDay()
  return prisma.messageTranscript.count({
    where: { userId, createdAt: { gte: since } },
  })
}

async function remainingTranscriptsToday(userId) {
  const used = await countTranscriptsToday(userId)
  return Math.max(0, MAX_TRANSCRIPTS_PER_DAY - used)
}

async function findTranscriptsByMessageIds(userId, messageIds) {
  if (!messageIds?.length) return new Map()
  const rows = await prisma.messageTranscript.findMany({
    where: { userId, messageId: { in: messageIds } },
  })
  return new Map(rows.map((r) => [r.messageId, r]))
}

/**
 * Baixa áudio em memória (mesmo caminho do GET /crm/messages/:id/media).
 */
async function loadAudioPayloadForMessage(deps, msg) {
  const stored = readStoredMessageMedia(msg)
  if (stored?.base64) return stored

  const { prisma: db, fetchChatMessages } = deps
  const rawRecord = await ensureMessageRaw({ prisma: db, fetchChatMessages }, msg)
  if (!rawRecord || typeof rawRecord !== "object") return null

  const conn = await ensureWhatsAppConnected(db, msg.userId)
  if (!conn?.instanceName) return null

  const resp = await getBase64FromMediaMessage(conn.instanceName, rawRecord, {})
  return extractMediaBase64Payload(resp)
}

async function transcribeOne(deps, { userId, messageId, remainingRef }) {
  const id = String(messageId || "").trim()
  if (!id) return { messageId: id, ok: false, erro: "messageId vazio." }

  const cached = await prisma.messageTranscript.findFirst({
    where: { messageId: id, userId },
  })
  if (cached) {
    return {
      messageId: id,
      ok: true,
      cache: true,
      texto: cached.text,
      duracaoSeg: cached.durationSec,
      provider: cached.provider,
    }
  }

  if (remainingRef.value <= 0) {
    return {
      messageId: id,
      ok: false,
      erro: "Limite diário de transcrições atingido.",
      restantesHoje: 0,
    }
  }

  const msg = await prisma.crmMessage.findFirst({
    where: { id, userId },
  })
  if (!msg) return { messageId: id, ok: false, erro: "Mensagem não encontrada." }

  const kind = normalizeMessageMediaKind(msg.type)
  if (kind !== "audio" && !isAudioMessage(msg)) {
    return { messageId: id, ok: false, erro: "Mensagem não é áudio." }
  }

  const durationSec = extractAudioDurationSec(msg)
  if (durationSec != null && durationSec > MAX_AUDIO_SEC) {
    return {
      messageId: id,
      ok: false,
      erro: "áudio longo",
      duracaoSeg: durationSec,
      maxAudioSec: MAX_AUDIO_SEC,
    }
  }

  const creds = await resolveTranscriptApiCredentials(userId)
  if (!creds.apiKey) {
    return {
      messageId: id,
      ok: false,
      erro: "Nenhuma chave OpenAI: configure a API da empresa no CRM ou OPENAI_API_KEY.",
    }
  }

  let media
  try {
    media = await loadAudioPayloadForMessage(deps, msg)
  } catch (err) {
    console.error("[mcp-transcript] download:", err?.message || err)
    return { messageId: id, ok: false, erro: err?.message || "Falha ao baixar áudio." }
  }
  if (!media?.base64) {
    return { messageId: id, ok: false, erro: "Mídia indisponível para esta mensagem." }
  }

  // Estimativa por tamanho se não houver seconds no raw (~16kb/s opus grosso)
  let effectiveSec = durationSec
  if (effectiveSec == null) {
    const clean = String(media.base64).replace(/^data:[^;]+;base64,/i, "")
    const bytes = Buffer.byteLength(clean, "base64")
    effectiveSec = Math.max(1, Math.round(bytes / 16000))
  }
  if (effectiveSec > MAX_AUDIO_SEC) {
    return {
      messageId: id,
      ok: false,
      erro: "áudio longo",
      duracaoSeg: effectiveSec,
      maxAudioSec: MAX_AUDIO_SEC,
    }
  }

  let text
  try {
    text = await transcribeAudioBase64({
      apiKey: creds.apiKey,
      baseUrl: creds.baseUrl,
      base64: media.base64,
      mime: media.mimetype || msg.mediaMime || "audio/ogg",
      model: TRANSCRIBE_MODEL,
    })
  } catch (err) {
    console.error(
      "[mcp-transcript] openai:",
      err?.message || err,
      `source=${creds.source} last4=${creds.last4}`,
    )
    return { messageId: id, ok: false, erro: err?.message || "Falha na transcrição." }
  }

  if (!text) {
    return { messageId: id, ok: false, erro: "Transcrição vazia." }
  }

  let row
  try {
    row = await prisma.messageTranscript.create({
      data: {
        messageId: id,
        userId,
        text: text.slice(0, 8000),
        durationSec: durationSec ?? effectiveSec,
        provider: TRANSCRIBE_MODEL,
      },
    })
  } catch (err) {
    if (err?.code === "P2002") {
      const again = await prisma.messageTranscript.findFirst({ where: { messageId: id, userId } })
      if (again) {
        return {
          messageId: id,
          ok: true,
          cache: true,
          texto: again.text,
          duracaoSeg: again.durationSec,
          provider: again.provider,
        }
      }
    }
    throw err
  }

  remainingRef.value = Math.max(0, remainingRef.value - 1)
  const costUsd = (effectiveSec / 60) * costPerMinuteUsd(TRANSCRIBE_MODEL)
  console.log(
    JSON.stringify({
      scope: "mcp",
      event: "transcript",
      messageId: id,
      userId,
      durationSec: row.durationSec,
      provider: TRANSCRIBE_MODEL,
      keySource: creds.source,
      keyLast4: creds.last4,
      costUsdEstimated: Number(costUsd.toFixed(5)),
      at: new Date().toISOString(),
    }),
  )

  return {
    messageId: id,
    ok: true,
    cache: false,
    texto: row.text,
    duracaoSeg: row.durationSec,
    provider: row.provider,
  }
}

async function transcreverAudios(deps, userId, messageIds = []) {
  const gate = await assertTranscriptAccountAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }

  const ids = [...new Set((messageIds || []).map((x) => String(x || "").trim()).filter(Boolean))]
  if (!ids.length) return { erro: "Informe message_ids (máx. 10)." }
  if (ids.length > 10) return { erro: "Máximo de 10 message_ids por chamada." }

  const remaining = await remainingTranscriptsToday(userId)
  const remainingRef = { value: remaining }
  const resultados = []
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    resultados.push(await transcribeOne(deps, { userId, messageId: id, remainingRef }))
  }

  return {
    resultados,
    restantesHoje: remainingRef.value,
    limiteDiario: MAX_TRANSCRIPTS_PER_DAY,
    maxAudioSec: MAX_AUDIO_SEC,
  }
}

module.exports = {
  extractAudioDurationSec,
  findTranscriptsByMessageIds,
  loadAudioPayloadForMessage,
  transcreverAudios,
  remainingTranscriptsToday,
  assertTranscriptAccountAllowed,
  resolveTranscriptApiCredentials,
  sanitizeApiKey,
  MAX_AUDIO_SEC,
  MAX_TRANSCRIPTS_PER_DAY,
  isAudioMessage,
}

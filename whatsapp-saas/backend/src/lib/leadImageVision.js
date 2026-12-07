/**
 * Visão OpenAI em imagens de leads (Recepção/Qualificando) — só VESTO.
 * Usa a mesma credencial AI da org (crmAiCredentials) / OPENAI_API_KEY.
 */

const { prisma } = require("./prisma")
const { assertVestoOrgAllowed, normalizeUsername, avaliarInstagram } = require("./mcpInstagramEval")
const { resolveOrgAiClient } = require("./crmAiCredentials")

const MAX_PER_DAY = 50
const MAX_BYTES = 5 * 1024 * 1024
const SP_TZ = "America/Sao_Paulo"
const DEFAULT_MODEL = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini"

function dayKeySp(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: SP_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date)
}

async function countToday(userId) {
  const start = new Date(`${dayKeySp()}T00:00:00.000-03:00`)
  return prisma.crmContactActivity.count({
    where: { userId, type: "image_vision", createdAt: { gte: start } },
  })
}

function parseVisionJson(text) {
  const raw = String(text || "").trim()
  const m = raw.match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    return JSON.parse(m[0])
  } catch {
    return null
  }
}

async function callVision({ apiKey, baseUrl, b64, mimeType }) {
  const root = String(baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "")
  const prompt = `Analise esta imagem de WhatsApp. Se for print/screenshot de perfil Instagram, extraia JSON:
{"print_ig":true,"username":"sem @","seguidores":number|null,"nome_loja":string|null,"bio":string|null,"resumo":"frase curta"}
Se NÃO for print de IG: {"print_ig":false,"resumo":"o que aparece na imagem em 1 frase"}
Responda SÓ JSON.`
  const res = await fetch(`${root}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: DEFAULT_MODEL,
      max_tokens: 400,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${mimeType};base64,${b64}` } },
          ],
        },
      ],
    }),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(json?.error?.message || `openai_http_${res.status}`)
    err.status = res.status
    throw err
  }
  return json?.choices?.[0]?.message?.content || ""
}

async function analyzeLeadImage(deps, { userId, contact, conversation, message, imageBuffer, mime, forSdr = false }) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { skipped: true, reason: "not_vesto" }
  if (!message?.id) return { skipped: true, reason: "no_message" }
  if (String(conversation?.remoteJid || "").endsWith("@g.us")) return { skipped: true, reason: "group" }

  // Alertas do pipeline antigo: só Recepção/Qualificando. SDR (forSdr) analisa em qualquer etapa.
  if (!forSdr) {
    let stageName = conversation?.kanbanStage?.name || ""
    if (!/recep|qualific/i.test(stageName) && conversation?.kanbanStageId) {
      const st = await prisma.crmKanbanStage.findUnique({
        where: { id: conversation.kanbanStageId },
        select: { name: true },
      })
      stageName = st?.name || ""
    }
    if (!/recep|qualific/i.test(stageName)) return { skipped: true, reason: "wrong_stage", stageName }
  }

  const cached = contact?.customFields?.vision_by_message?.[message.id]
  if (cached) return { ok: true, cached: true, ...cached }

  if (!imageBuffer || imageBuffer.length > MAX_BYTES) {
    return { skipped: true, reason: imageBuffer ? "too_large" : "no_buffer" }
  }

  const used = await countToday(userId)
  if (used >= MAX_PER_DAY) return { skipped: true, reason: "daily_cap" }

  const member = await prisma.organizationMember.findUnique({
    where: { userId },
    select: { organizationId: true },
  })
  const aiClient = await resolveOrgAiClient(prisma, member?.organizationId || null)
  const apiKey = aiClient?.apiKey || process.env.OPENAI_API_KEY
  if (!apiKey) return { skipped: true, reason: "no_openai_key" }

  const b64 = Buffer.from(imageBuffer).toString("base64")
  const mimeType = mime || "image/jpeg"
  const content = await callVision({
    apiKey,
    baseUrl: aiClient?.baseUrl,
    b64,
    mimeType,
  })
  const parsed = parseVisionJson(content)
  const username = normalizeUsername(parsed?.username || "")
  const result = {
    print_ig: Boolean(parsed?.print_ig && username),
    username: username || null,
    seguidores: parsed?.seguidores != null ? Number(parsed.seguidores) : null,
    nome_loja: parsed?.nome_loja || null,
    bio: parsed?.bio || null,
    summary: parsed?.resumo || parsed?.summary || (username ? `print do IG @${username}` : "imagem"),
    confirmado: Boolean(parsed?.print_ig && username),
  }

  const custom = contact.customFields && typeof contact.customFields === "object" ? { ...contact.customFields } : {}
  custom.vision_by_message = { ...(custom.vision_by_message || {}), [message.id]: result }
  if (result.print_ig && result.username) {
    if (result.confirmado) custom.instagram = result.username
    else custom.instagram_sugerido = result.username
  }
  await prisma.crmContact.update({ where: { id: contact.id }, data: { customFields: custom } })
  await prisma.crmContactActivity
    .create({
      data: {
        userId,
        contactId: contact.id,
        type: "image_vision",
        payload: { messageId: message.id, ...result },
      },
    })
    .catch(() => {})

  if (result.print_ig && result.username) {
    try {
      await avaliarInstagram(userId, {
        usernames: [result.username],
        tentar_variacoes: false,
        salvar_no_contato: result.confirmado ? contact.id : false,
      })
    } catch (err) {
      console.warn("[vision] ig eval:", err?.message || err)
    }
  }

  return { ok: true, ...result }
}

function formatVisionAlertBit(vision) {
  if (!vision) return "imagem"
  if (vision.print_ig && vision.username) {
    const seg =
      vision.seguidores != null ? `, ${Number(vision.seguidores).toLocaleString("pt-BR")} seguidores` : ""
    return `print do IG @${vision.username}${seg}`
  }
  return vision.summary || "imagem"
}

module.exports = {
  analyzeLeadImage,
  formatVisionAlertBit,
  MAX_PER_DAY,
  MAX_BYTES,
}

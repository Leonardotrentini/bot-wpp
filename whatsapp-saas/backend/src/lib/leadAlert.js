/**
 * Alerta de lead em tempo real — exclusivo VESTO OFICIAL → WhatsApp do Leo.
 *
 * Gatilho: lead em Qualificando envia msg → debounce 3min → score → alerta.
 * Nunca envia nada ao lead por causa deste módulo.
 */

const crypto = require("crypto")
const { prisma } = require("./prisma")
const { assertVestoOrgAllowed } = require("./mcpInstagramEval")
const { avaliarInstagram, normalizeUsername } = require("./mcpInstagramEval")
const { transcreverAudios, isAudioMessage, extractAudioDurationSec } = require("./mcpAudioTranscript")
const { callChatCompletion } = require("./crmAiAgent")
const { resolveOrgAiClient } = require("./crmAiCredentials")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const { formatPhoneBr } = require("./participantIdentity")
const {
  isInternalNotifyPhone,
  listInternalNotifyNumbers,
  normalizeNotifyDigits,
} = require("./internalNotify")
const VESTO_USER_ID = process.env.LEAD_ALERT_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const LEO_PHONE = normalizeNotifyDigits(process.env.LEAD_ALERT_TO || "5545999049134")
const DEBOUNCE_MS = Math.max(30_000, Number(process.env.LEAD_ALERT_DEBOUNCE_MS || 3 * 60 * 1000))
const ALERT_WINDOW_START = Number(process.env.LEAD_ALERT_WINDOW_START || 7)
const ALERT_WINDOW_END = Number(process.env.LEAD_ALERT_WINDOW_END || 23)
const MAX_AUDIOS = 3
const MAX_AUDIO_ALERT_SEC = 60
const SP_TZ = "America/Sao_Paulo"

const POLO_RE =
  /moda\s*center|buraco\s*da\s*gia|br[aá]s|toritama|santa\s*cruz|parque\s*das\s*feiras|setor\s*\d+|box\s*\d+/i
const FABRICA_RE = /f[aá]brica|fabrica[cç][aã]o\s*pr[oó]pria|atacado\s+(para\s+)?lojistas|sou\s+atacadista/i

function getSaoPauloParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: SP_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
  const parts = {}
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value
  }
  let hour = Number(parts.hour)
  if (hour === 24) hour = 0
  return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour }
}

function isWithinAlertWindow(date = new Date()) {
  const h = getSaoPauloParts(date).hour
  return h >= ALERT_WINDOW_START && h < ALERT_WINDOW_END
}

function isMorningDigestHour(date = new Date()) {
  return getSaoPauloParts(date).hour === ALERT_WINDOW_START
}

async function isVestoOfficialUser(userId) {
  if (String(userId) !== String(VESTO_USER_ID)) return false
  const gate = await assertVestoOrgAllowed(userId)
  return Boolean(gate?.ok)
}

async function resolveQualificandoStageId(userId) {
  const stage = await prisma.crmKanbanStage.findFirst({
    where: { userId, name: { equals: "Qualificando", mode: "insensitive" } },
    select: { id: true, name: true },
  })
  return stage?.id || null
}

/**
 * Agenda debounce de 3min após inbound do lead em Qualificando.
 */
async function onLeadInboundForAlert(deps, { userId, conversation, message }) {
  if (!conversation?.id || !message || message.fromMe) return null
  if (["flow", "ai", "import"].includes(message.source)) return null
  if (!(await isVestoOfficialUser(userId))) return null

  const stageId = await resolveQualificandoStageId(userId)
  if (!stageId || conversation.kanbanStageId !== stageId) return null

  // Não alertar sobre o próprio número do Leo
  if (isInternalNotifyContactSafe(conversation.contact)) return null

  const debounceUntil = new Date(Date.now() + DEBOUNCE_MS)
  const existing = await prisma.leadAlert.findFirst({
    where: {
      userId,
      conversationId: conversation.id,
      status: { in: ["pending", "held_overnight"] },
    },
    orderBy: { createdAt: "desc" },
  })

  if (existing) {
    return prisma.leadAlert.update({
      where: { id: existing.id },
      data: {
        status: "pending",
        debounceUntil,
        triggerMessageId: message.id,
      },
    })
  }

  return prisma.leadAlert.create({
    data: {
      userId,
      contactId: conversation.contactId,
      conversationId: conversation.id,
      status: "pending",
      debounceUntil,
      triggerMessageId: message.id,
      anchorAt: new Date(),
    },
  })
}

function isInternalNotifyContactSafe(contact) {
  try {
    return isInternalNotifyPhone(contact?.phone)
  } catch {
    return false
  }
}

async function processDueLeadAlerts(deps, { now = new Date(), send = true } = {}) {
  if (!(await isVestoOfficialUser(VESTO_USER_ID))) return { processed: 0 }

  const due = await prisma.leadAlert.findMany({
    where: {
      userId: VESTO_USER_ID,
      status: "pending",
      debounceUntil: { lte: now },
    },
    orderBy: { debounceUntil: "asc" },
    take: 20,
  })

  let processed = 0
  for (const row of due) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await processOneLeadAlert(deps, row, { now, send })
      processed += 1
    } catch (err) {
      console.error("[lead-alert] process:", row.id, err?.message || err)
      await prisma.leadAlert
        .update({
          where: { id: row.id },
          data: { status: "error", error: String(err?.message || err).slice(0, 500) },
        })
        .catch(() => {})
    }
  }

  if (isMorningDigestHour(now)) {
    await flushOvernightDigest(deps, { now, send }).catch((err) =>
      console.error("[lead-alert] digest:", err?.message || err),
    )
  }

  return { processed }
}

async function processOneLeadAlert(deps, alertRow, { now = new Date(), send = true, forceTest = false } = {}) {
  const conversation = await prisma.crmConversation.findUnique({
    where: { id: alertRow.conversationId },
    include: {
      contact: { include: { tags: { include: { tag: true } } } },
      kanbanStage: true,
    },
  })
  if (!conversation?.contact) {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: { status: "skipped", error: "conversa/contato ausente" },
    })
    return { skipped: true }
  }

  const stageId = await resolveQualificandoStageId(alertRow.userId)
  if (!forceTest && stageId && conversation.kanbanStageId !== stageId) {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: { status: "skipped", error: "saiu de Qualificando" },
    })
    return { skipped: true }
  }

  const built = await buildLeadAlertPayload(deps, {
    userId: alertRow.userId,
    conversation,
    contact: conversation.contact,
    since: alertRow.anchorAt || alertRow.createdAt,
    forceTest,
  })

  const fingerprint = fingerprintFromExtraction(built.extraction)
  const lastSent = await prisma.leadAlert.findFirst({
    where: {
      userId: alertRow.userId,
      contactId: alertRow.contactId,
      status: "sent",
    },
    orderBy: { sentAt: "desc" },
  })
  if (lastSent?.fingerprint && lastSent.fingerprint === fingerprint && !forceTest) {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: {
        status: "skipped",
        error: "sem informação nova relevante",
        fingerprint,
        score: built.score,
        classe: built.classe,
        payload: built.payload,
        messageText: built.messageText,
      },
    })
    return { skipped: true, reason: "duplicate_fingerprint" }
  }

  // Persistir score/tags no contato
  await applyLeadScoreToContact(alertRow.userId, conversation.contact, built).catch((err) =>
    console.warn("[lead-alert] score persist:", err?.message || err),
  )

  const within = isWithinAlertWindow(now)
  if (!within && !forceTest) {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: {
        status: "held_overnight",
        fingerprint,
        score: built.score,
        classe: built.classe,
        payload: built.payload,
        messageText: built.messageText,
        extraction: built.extraction,
        igSnapshot: built.ig || null,
      },
    })
    return { held: true }
  }

  let sendResult = { ok: true, mocked: !send }
  if (send) {
    sendResult = await sendAlertToLeo(deps, {
      userId: alertRow.userId,
      text: built.messageText,
      test: forceTest,
    })
  }

  await prisma.leadAlert.update({
    where: { id: alertRow.id },
    data: {
      status: sendResult.ok ? "sent" : "error",
      error: sendResult.ok ? null : String(sendResult.error || "send_failed").slice(0, 500),
      fingerprint,
      score: built.score,
      classe: built.classe,
      payload: built.payload,
      messageText: built.messageText,
      extraction: built.extraction,
      igSnapshot: built.ig || null,
      sentAt: sendResult.ok ? new Date() : null,
      providerMessageId: sendResult.messageId || null,
    },
  })

  return { ok: sendResult.ok, built, sendResult }
}

async function flushOvernightDigest(deps, { now = new Date(), send = true } = {}) {
  const dayKey = `${getSaoPauloParts(now).year}-${getSaoPauloParts(now).month}-${getSaoPauloParts(now).day}`
  const held = await prisma.leadAlert.findMany({
    where: { userId: VESTO_USER_ID, status: "held_overnight" },
    orderBy: { createdAt: "asc" },
    take: 40,
  })
  if (!held.length) return { sent: 0 }

  // Evita digests duplicados no mesmo dia (tick 30s)
  const already = await prisma.leadAlert.findFirst({
    where: {
      userId: VESTO_USER_ID,
      status: "digest_sent",
      fingerprint: `digest:${dayKey}`,
    },
  })
  if (already) return { sent: 0, skipped: true }

  const lines = held.map((h, i) => {
    const p = h.payload || {}
    return `${i + 1}. ${h.classe || "?"} ${h.score ?? "?"}pts — ${p.nome || h.contactId} · ${p.telefone || ""}`
  })
  const text = `☀️ Resumo noturno — ${held.length} lead(s) Qualificando\n\n${lines.join("\n")}\n\n(Detalhes nos alertas individuais a seguir)`

  if (send) {
    await sendAlertToLeo(deps, { userId: VESTO_USER_ID, text, test: false })
  }

  for (const h of held) {
    if (send) {
      // eslint-disable-next-line no-await-in-loop
      await sendAlertToLeo(deps, { userId: VESTO_USER_ID, text: h.messageText || "(sem texto)", test: false })
    }
    // eslint-disable-next-line no-await-in-loop
    await prisma.leadAlert.update({
      where: { id: h.id },
      data: { status: "sent", sentAt: new Date() },
    })
  }

  await prisma.leadAlert.create({
    data: {
      userId: VESTO_USER_ID,
      contactId: held[0].contactId,
      conversationId: held[0].conversationId,
      status: "digest_sent",
      fingerprint: `digest:${dayKey}`,
      messageText: text,
      sentAt: new Date(),
      score: null,
      classe: null,
    },
  })

  return { sent: held.length }
}

function fingerprintFromExtraction(ex) {
  const key = [
    ex?.atacado_ou_varejo || "",
    ex?.fisica_ou_online || "",
    ex?.faturamento_mensal ?? "",
    ex?.faturamento_ambiguo ? "amb" : "",
    ex?.ja_investiu_trafego || "",
    ex?.instagram || "",
    (ex?.perguntas_do_lead || []).slice().sort().join(","),
  ].join("|")
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 32)
}

function mockIgForTest(kind, extraction) {
  const user = normalizeUsername(extraction?.instagram) || null
  if (!user) return null
  if (kind === "A" || kind === "TESTE" || kind === true) {
    return {
      username: user,
      encontrado_como: user,
      seguidores: 31000,
      ultimo_post_em: new Date(Date.now() - 3 * 86400000).toISOString(),
      sinais: ["fábrica", "Moda Center", "baixo engajamento"],
      biography: "Atacado Moda Center · fabricação própria",
      precisa_confirmar: false,
    }
  }
  if (kind === "B") {
    return {
      username: user,
      encontrado_como: user,
      seguidores: 12000,
      ultimo_post_em: new Date(Date.now() - 10 * 86400000).toISOString(),
      sinais: ["loja online"],
      biography: "Moda feminina",
      precisa_confirmar: true,
    }
  }
  return {
    username: user,
    encontrado_como: user,
    seguidores: 400,
    ultimo_post_em: new Date(Date.now() - 90 * 86400000).toISOString(),
    sinais: [],
    biography: "",
    precisa_confirmar: false,
  }
}

async function buildLeadAlertPayload(deps, { userId, conversation, contact, since, forceTest = false }) {
  const isSim = Boolean(forceTest)
  let msgs = []
  let transcript = ""

  if (!isSim) {
    msgs = await prisma.crmMessage.findMany({
      where: {
        conversationId: conversation.id,
        fromMe: false,
        timestamp: { gte: since },
        source: { notIn: ["flow", "ai"] },
      },
      orderBy: { timestamp: "asc" },
      take: 80,
    })

    const textParts = []
    const audioIds = []
    for (const m of msgs) {
      if (isAudioMessage(m) || /audio|ptt/i.test(String(m.type || ""))) {
        const sec = extractAudioDurationSec?.(m) || Number(m?.raw?.duration) || 0
        if (audioIds.length < MAX_AUDIOS && (!sec || sec <= MAX_AUDIO_ALERT_SEC)) {
          audioIds.push(m.id)
        }
        continue
      }
      const body = String(m.body || "").trim()
      if (body) textParts.push(body)
    }

    if (audioIds.length && deps) {
      try {
        const tr = await transcreverAudios(deps, userId, audioIds)
        for (const r of tr?.resultados || []) {
          if (r?.ok && r.texto) textParts.push(`[áudio] ${r.texto}`)
        }
      } catch (err) {
        console.warn("[lead-alert] transcribe:", err?.message || err)
      }
    }
    transcript = textParts.join("\n").slice(0, 8000)
  }

  const extraction = isSim
    ? forceTestExtraction(forceTest)
    : await extractLeadFieldsWithAi(userId, transcript, contact)

  let ig = null
  if (isSim) {
    ig = mockIgForTest(forceTest, extraction)
  } else {
    const igUser = normalizeUsername(extraction.instagram || contact?.customFields?.instagram || "")
    if (igUser) {
      try {
        const igRes = await avaliarInstagram(userId, {
          usernames: [igUser],
          tentar_variacoes: true,
          salvar_no_contato: false,
        })
        ig = igRes?.perfis?.[0] || null
        if (ig?.encontrado_como) extraction.instagram = ig.encontrado_como
      } catch (err) {
        console.warn("[lead-alert] ig:", err?.message || err)
      }
    }
  }

  const scoreBundle = scoreLead({ extraction, ig, transcript, msgs, since })
  const messageText = formatAlertMessage({
    contact,
    extraction,
    ig,
    score: scoreBundle.score,
    classe: scoreBundle.classe,
    breakdown: scoreBundle.breakdown,
    forceTest: forceTest === "TESTE" || forceTest === true ? "TESTE" : forceTest,
  })

  return {
    extraction,
    ig,
    score: scoreBundle.score,
    classe: scoreBundle.classe,
    breakdown: scoreBundle.breakdown,
    messageText,
    payload: {
      nome: contact.name || contact.pushName || "Lead",
      telefone: formatPhoneBr(contact.phone) || contact.phone,
      teste: Boolean(forceTest),
    },
    transcript,
  }
}

function forceTestExtraction(kind) {
  if (kind === "A" || kind === true || kind === "TESTE") {
    return {
      atacado_ou_varejo: "atacado",
      fisica_ou_online: "física + online",
      faturamento_mensal: 120000,
      faturamento_ambiguo: false,
      ja_investiu_trafego: "sim",
      perguntas_do_lead: ["preço", "como funciona"],
      instagram: "modacenteroficial",
      polo: "Moda Center",
      fabrica: true,
    }
  }
  if (kind === "B") {
    return {
      atacado_ou_varejo: "varejo",
      fisica_ou_online: "online",
      faturamento_mensal: 35000,
      faturamento_ambiguo: false,
      ja_investiu_trafego: "não",
      perguntas_do_lead: ["preço"],
      instagram: "lojaexemplo",
      polo: null,
      fabrica: false,
    }
  }
  return {
    atacado_ou_varejo: "varejo",
    fisica_ou_online: "física",
    faturamento_mensal: null,
    faturamento_ambiguo: true,
    ja_investiu_trafego: "não sei",
    perguntas_do_lead: [],
    instagram: null,
    polo: null,
    fabrica: false,
  }
}

async function extractLeadFieldsWithAi(userId, transcript, contact) {
  const fallback = {
    atacado_ou_varejo: null,
    fisica_ou_online: null,
    faturamento_mensal: null,
    faturamento_ambiguo: false,
    ja_investiu_trafego: null,
    perguntas_do_lead: [],
    instagram: null,
    polo: null,
    fabrica: false,
  }
  if (!transcript.trim()) return fallback

  let apiKey = process.env.OPENAI_API_KEY
  let baseUrl = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"
  try {
    const member = await prisma.organizationMember.findUnique({
      where: { userId },
      select: { organizationId: true },
    })
    if (member?.organizationId) {
      const org = await resolveOrgAiClient(prisma, member.organizationId)
      if (org?.apiKey) {
        apiKey = org.apiKey
        baseUrl = org.baseUrl || baseUrl
      }
    }
  } catch {
    /* env fallback */
  }
  if (!apiKey) return heuristicExtract(transcript, fallback)

  try {
    const res = await callChatCompletion({
      apiKey,
      baseUrl,
      model: process.env.LEAD_ALERT_MODEL || "gpt-4o-mini",
      temperature: 0.1,
      maxTokens: 500,
      responseFormat: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "Extraia dados de qualificação de um lead atacadista/moda BR. Responda só JSON com: atacado_ou_varejo, fisica_ou_online, faturamento_mensal (número R$ ou null), faturamento_ambiguo (bool se 'peças' ou ambíguo), ja_investiu_trafego, perguntas_do_lead (array: preço|como funciona), instagram (@ ou null), polo (string ou null), fabrica (bool).",
        },
        {
          role: "user",
          content: `Contato: ${contact?.name || ""} / ${contact?.phone || ""}\n\nMensagens:\n${transcript}`,
        },
      ],
    })
    const parsed = JSON.parse(res.content || "{}")
    return {
      ...fallback,
      ...parsed,
      faturamento_mensal:
        parsed.faturamento_mensal == null || parsed.faturamento_ambiguo
          ? parsed.faturamento_ambiguo
            ? null
            : Number(parsed.faturamento_mensal) || null
          : Number(parsed.faturamento_mensal) || null,
      perguntas_do_lead: Array.isArray(parsed.perguntas_do_lead) ? parsed.perguntas_do_lead : [],
    }
  } catch (err) {
    console.warn("[lead-alert] ai extract:", err?.message || err)
    return heuristicExtract(transcript, fallback)
  }
}

function heuristicExtract(transcript, fallback) {
  const t = String(transcript || "")
  const ig = t.match(/@([a-zA-Z0-9._]{2,30})/)
  const fat = t.match(/(\d[\d.\s]{0,12})\s*(mil|k|reais|r\$)?/i)
  let faturamento = null
  if (fat) {
    let n = Number(String(fat[1]).replace(/[^\d]/g, ""))
    if (/mil|\bk\b/i.test(fat[2] || "") && n < 10000) n *= 1000
    faturamento = n || null
  }
  return {
    ...fallback,
    atacado_ou_varejo: /atacado/i.test(t) ? "atacado" : /varejo/i.test(t) ? "varejo" : null,
    fisica_ou_online: /online|e-?commerce|instagram/i.test(t)
      ? "online"
      : /loja\s*f[ií]sica|presencial/i.test(t)
        ? "física"
        : null,
    faturamento_mensal: /pe[cç]as/i.test(t) ? null : faturamento,
    faturamento_ambiguo: /pe[cç]as/i.test(t),
    ja_investiu_trafego: /tr[aá]fego|an[uú]ncio|meta ads|facebook ads/i.test(t) ? "mencionado" : null,
    perguntas_do_lead: [
      ...(/pre[cç]o|valor|quanto custa/i.test(t) ? ["preço"] : []),
      ...(/como funciona|como [eé] o servi[cç]o/i.test(t) ? ["como funciona"] : []),
    ],
    instagram: ig ? ig[1] : null,
    polo: POLO_RE.test(t) ? t.match(POLO_RE)?.[0] : null,
    fabrica: FABRICA_RE.test(t),
  }
}

function scoreLead({ extraction, ig, transcript, msgs, since }) {
  const breakdown = {}
  let score = 0
  const fat = Number(extraction?.faturamento_mensal) || 0
  if (fat >= 100000) breakdown.faturamento = 40
  else if (fat >= 50000) breakdown.faturamento = 30
  else if (fat >= 20000) breakdown.faturamento = 20
  else if (fat >= 10000) breakdown.faturamento = 10
  else breakdown.faturamento = 0
  score += breakdown.faturamento

  const blob = `${transcript || ""} ${extraction?.polo || ""} ${ig?.biography || ""} ${(ig?.sinais || []).join(" ")}`
  if (extraction?.fabrica || FABRICA_RE.test(blob) || /atacado/i.test(extraction?.atacado_ou_varejo || "")) {
    breakdown.fabrica_atacado = 20
  } else breakdown.fabrica_atacado = 0
  score += breakdown.fabrica_atacado

  if (extraction?.polo || POLO_RE.test(blob)) breakdown.polo = 15
  else breakdown.polo = 0
  score += breakdown.polo

  const lastPost = ig?.ultimo_post_em ? new Date(ig.ultimo_post_em) : null
  const days = lastPost ? (Date.now() - lastPost.getTime()) / 86400000 : null
  breakdown.ig_recente = days != null && days <= 30 ? 7 : 0
  breakdown.ig_seguidores = Number(ig?.seguidores) >= 10000 ? 8 : 0
  score += breakdown.ig_recente + breakdown.ig_seguidores

  const asked = (extraction?.perguntas_do_lead || []).length > 0
  const firstMsg = msgs?.[0]?.timestamp ? new Date(msgs[0].timestamp) : null
  const repliedFast =
    firstMsg && since ? (firstMsg.getTime() - new Date(since).getTime()) / 60000 < 10 : false
  breakdown.interesse = asked || repliedFast ? 10 : 0
  score += breakdown.interesse

  score = Math.max(0, Math.min(100, score))
  const classe = score >= 70 ? "A" : score >= 40 ? "B" : "C"
  return { score, classe, breakdown }
}

function formatAlertMessage({ contact, extraction, ig, score, classe, forceTest }) {
  const nome = contact?.name || contact?.pushName || "Lead"
  const tel = formatPhoneBr(contact?.phone) || contact?.phone || ""
  const ex = extraction || {}
  const fatLabel = ex.faturamento_ambiguo
    ? "faturamento ambíguo"
    : ex.faturamento_mensal
      ? `R$ ${Number(ex.faturamento_mensal).toLocaleString("pt-BR")}`
      : "faturamento n/d"
  const respostas = [ex.atacado_ou_varejo || "?", ex.fisica_ou_online || "?", fatLabel, ex.ja_investiu_trafego || "tráfego n/d"]
    .join(" · ")

  const igUser = ig?.username || ig?.encontrado_como || ex.instagram
  const confirmar = ig?.precisa_confirmar ? " (⚠️ confirmar @)" : ""
  const lastPost = ig?.ultimo_post_em
    ? new Date(ig.ultimo_post_em).toLocaleDateString("pt-BR", { timeZone: SP_TZ })
    : "n/d"
  const sinais = Array.isArray(ig?.sinais) ? ig.sinais.slice(0, 3).join(", ") : ""
  const igLine = igUser
    ? `📸 IG: @${igUser} · ${ig?.seguidores ?? "?"} seg. · último post ${lastPost}${sinais ? ` · ${sinais}` : ""}${confirmar}`
    : "📸 IG: não informado"

  const perguntou = (ex.perguntas_do_lead || []).length
    ? `💬 Perguntou: ${(ex.perguntas_do_lead || []).join(" / ")}`
    : ""

  const testPrefix = forceTest === true || forceTest === "TESTE" ? "🧪 TESTE — " : ""
  const header = `${testPrefix}🔥 LEAD ${classe} — ${score} pts\n${nome} · ${tel}\n📋 Respostas: ${respostas}\n${igLine}${perguntou ? `\n${perguntou}` : ""}`

  if (classe === "C") {
    return `${header}\n👉 Ação: oferta de entrada (nurturing)`
  }

  const missing = []
  if (!ex.faturamento_mensal) missing.push('quanto vocês faturam por mês?')
  if (!ex.ja_investiu_trafego) missing.push("já investiram em tráfego pago?")
  if (!ex.fisica_ou_online) missing.push("vendem mais na loja física ou online?")
  if (!missing.length) missing.push("quem responde o WhatsApp comercial hoje?")

  const followers = Number(ig?.seguidores) || 0
  const gancho =
    followers >= 10000
      ? `${followers.toLocaleString("pt-BR")} seguidores no IG: o alcance orgânico raramente vende sozinho — o que escala é tráfego direto pro WhatsApp.`
      : ex.faturamento_mensal
        ? `Com ~R$ ${Number(ex.faturamento_mensal).toLocaleString("pt-BR")}/mês, dá pra montar um funil de aquisição previsível no WhatsApp.`
        : "Pelo que você descreveu, o próximo passo é transformar o WhatsApp num canal de venda previsível."

  const acao = classe === "A" ? "ligar agora" : "seguir por mensagem e convidar pra call"

  return `${header}
📞 Script:
1) Abertura: "Oi, aqui é o Leo da Vesto, vi teu Instagram — tens 5 minutinhos?"
2) Diagnóstico: ${missing.slice(0, 2).map((q) => `"${q}"`).join(" / ")}
3) Gancho: "${gancho}"
4) Fechamento: "Faço um diagnóstico de 30 min com você. Amanhã 10h ou 15h?"
👉 Ação: ${acao}`
}

async function applyLeadScoreToContact(userId, contact, built) {
  const custom = contact.customFields && typeof contact.customFields === "object" ? { ...contact.customFields } : {}
  custom.custom = { ...(custom.custom || {}) }
  custom.custom.lead_score = built.score
  custom.custom.classe_lead = built.classe
  await prisma.crmContact.update({
    where: { id: contact.id },
    data: { customFields: custom },
  })

  // Tags LEAD A/B/C
  const wanted = `LEAD ${built.classe}`
  const tags = await prisma.crmTag.findMany({
    where: { userId, name: { in: ["LEAD A", "LEAD B", "LEAD C", wanted] } },
  })
  const byName = Object.fromEntries(tags.map((t) => [t.name, t]))
  for (const name of ["LEAD A", "LEAD B", "LEAD C"]) {
    if (!byName[name]) {
      // eslint-disable-next-line no-await-in-loop
      byName[name] = await prisma.crmTag.create({
        data: { userId, name, color: name === "LEAD A" ? "#22c55e" : name === "LEAD B" ? "#eab308" : "#94a3b8" },
      })
    }
  }
  for (const name of ["LEAD A", "LEAD B", "LEAD C"]) {
    if (name === wanted) continue
    // eslint-disable-next-line no-await-in-loop
    await prisma.crmContactTag.deleteMany({
      where: { contactId: contact.id, tagId: byName[name].id },
    })
  }
  await prisma.crmContactTag.upsert({
    where: { contactId_tagId: { contactId: contact.id, tagId: byName[wanted].id } },
    create: { contactId: contact.id, tagId: byName[wanted].id },
    update: {},
  })
}

/**
 * Envio direto ao Leo — isento de cooldown/limite; source lead_alert.
 */
async function sendAlertToLeo(deps, { userId, text, test = false }) {
  const body = String(text || "").trim()
  if (!body) return { ok: false, error: "texto vazio" }
  if (!isInternalNotifyPhone(LEO_PHONE)) {
    return { ok: false, error: "LEAD_ALERT_TO não está em INTERNAL_NOTIFY_NUMBERS" }
  }

  const conn = await ensureWhatsAppConnected(deps.prisma || prisma, userId)
  if (!conn) return { ok: false, error: "WhatsApp desconectado" }

  const sendText = deps.sendText
  if (typeof sendText !== "function") return { ok: false, error: "sendText indisponível" }

  try {
    const resp = await sendText(conn.instanceName, LEO_PHONE, body)
    const messageId =
      resp?.key?.id || resp?.messageId || resp?.data?.key?.id || resp?.id || null

    // Persistir no CRM da conversa do Leo (best-effort) sem Meta/fluxos
    await persistNotifyOutbound(deps, {
      userId,
      phone: LEO_PHONE,
      body,
      messageId,
      source: test ? "lead_alert_test" : "lead_alert",
    }).catch((err) => console.warn("[lead-alert] persist:", err?.message || err))

    return { ok: true, messageId }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
}

async function persistNotifyOutbound(deps, { userId, phone, body, messageId, source }) {
  const { ensureContactAndConversation } = require("./crmCore")
  const db = deps.prisma || prisma
  const jid = `${phone}@s.whatsapp.net`
  const { conversation } = await ensureContactAndConversation(db, userId, jid, { phone })
  if (!conversation) return
  const mid = messageId || `lead-alert-${Date.now()}`
  await db.crmMessage.upsert({
    where: { conversationId_messageId: { conversationId: conversation.id, messageId: mid } },
    create: {
      userId,
      conversationId: conversation.id,
      messageId: mid,
      fromMe: true,
      type: "text",
      body,
      source,
      timestamp: new Date(),
      status: "sent",
    },
    update: { body, source },
  })
  await db.crmConversation.update({
    where: { id: conversation.id },
    data: {
      lastMessageAt: new Date(),
      lastMessageFromMe: true,
      lastMessagePreview: body.slice(0, 160),
    },
  })
}

async function listarAlertas(userId, args = {}) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { erro: gate.erro || "recurso não habilitado para esta conta" }

  const desde = args.desde ? new Date(args.desde) : new Date(Date.now() - 7 * 86400000)
  if (Number.isNaN(desde.getTime())) return { erro: "desde inválido" }

  const rows = await prisma.leadAlert.findMany({
    where: {
      userId,
      createdAt: { gte: desde },
      status: { in: ["sent", "held_overnight", "skipped", "error", "digest_sent"] },
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  })

  return {
    desde: desde.toISOString(),
    total: rows.length,
    alertas: rows.map((r) => ({
      id: r.id,
      status: r.status,
      classe: r.classe,
      score: r.score,
      contactId: r.contactId,
      sentAt: r.sentAt,
      createdAt: r.createdAt,
      erro: r.error,
      preview: String(r.messageText || "").slice(0, 280),
    })),
  }
}

/** Simulação A/B/C sem WhatsApp real. */
async function simulateLeadAlerts(deps, { kinds = ["A", "B", "C"] } = {}) {
  const out = []
  for (const kind of kinds) {
    const fakeContact = {
      id: `sim-${kind}`,
      name: kind === "A" ? "Loja Top Atacado" : kind === "B" ? "Boutique Média" : "Brechó Local",
      phone: kind === "A" ? "5511999990001" : kind === "B" ? "5511999990002" : "5511999990003",
      pushName: null,
      customFields: {},
    }
    const built = await buildLeadAlertPayload(deps, {
      userId: VESTO_USER_ID,
      conversation: { id: `sim-cv-${kind}`, contactId: fakeContact.id },
      contact: fakeContact,
      since: new Date(Date.now() - 3600000),
      forceTest: kind,
    })
    out.push({
      kind,
      classe: built.classe,
      score: built.score,
      message: built.messageText,
    })
  }
  return out
}

module.exports = {
  VESTO_USER_ID,
  LEO_PHONE,
  DEBOUNCE_MS,
  onLeadInboundForAlert,
  processDueLeadAlerts,
  processOneLeadAlert,
  buildLeadAlertPayload,
  scoreLead,
  formatAlertMessage,
  listarAlertas,
  simulateLeadAlerts,
  sendAlertToLeo,
  isWithinAlertWindow,
  listInternalNotifyNumbers,
}

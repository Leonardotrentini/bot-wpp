/**
 * Alerta de lead Qualificando → WhatsApp do Leo (VESTO OFICIAL).
 * Nunca envia nada ao lead. Parser determinístico pós-4Q (sem alucinação LLM).
 */

const { defaultBoardStageWhere } = require("./crmQuadros")
const crypto = require("crypto")
const { prisma } = require("./prisma")
const { assertVestoOrgAllowed, avaliarInstagram, normalizeUsername } = require("./mcpInstagramEval")
const { transcreverAudios, isAudioMessage, extractAudioDurationSec } = require("./mcpAudioTranscript")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const { formatPhoneBr } = require("./participantIdentity")
const { isInternalNotifyPhone, listInternalNotifyNumbers, normalizeNotifyDigits } = require("./internalNotify")
const {
  isFourQuestionsMessage,
  slugFromStoreName,
  extractInstagramCandidates,
  parseAnswerFields,
  isAdEcho,
  isAutoReplyMessage,
  detectOutOfNiche,
  detectBuyer,
  canClassifyLead,
  normalizeText,
} = require("./leadAlertParse")

const VESTO_USER_ID = process.env.LEAD_ALERT_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const LEO_PHONE = normalizeNotifyDigits(process.env.LEAD_ALERT_TO || "5545999049134")
const DEBOUNCE_MS = Math.max(30_000, Number(process.env.LEAD_ALERT_DEBOUNCE_MS || 90_000))
const WAITING_15_MS = 15 * 60 * 1000
const WAITING_60_MS = 60 * 60 * 1000
const ALERT_WINDOW_START = Number(process.env.LEAD_ALERT_WINDOW_START || 7)
const ALERT_WINDOW_END = Number(process.env.LEAD_ALERT_WINDOW_END || 23)
const MAX_AUDIOS = 3
const MAX_AUDIO_ALERT_SEC = 60
const SP_TZ = "America/Sao_Paulo"
// Limite de palavra: evita "Bras" em "Brasil".
const POLO_RE =
  /(?:^|[^a-z0-9áéíóúâêôãõç])(?:moda\s*center|buraco\s*da\s*gia|br[aá]s(?![a-z])|toritama|santa\s*cruz|parque\s*das\s*feiras|setor\s*\d+|box\s*\d+)(?=[^a-z0-9áéíóúâêôãõç]|$)/i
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
    where: defaultBoardStageWhere(userId, { name: { equals: "Qualificando", mode: "insensitive" } }),
    select: { id: true },
  })
  return stage?.id || null
}

function isInternalNotifyContactSafe(contact) {
  try {
    return isInternalNotifyPhone(contact?.phone)
  } catch {
    return false
  }
}

async function ensureTag(userId, name, color = "#94a3b8") {
  let tag = await prisma.crmTag.findFirst({ where: { userId, name } })
  if (!tag) tag = await prisma.crmTag.create({ data: { userId, name, color } })
  return tag
}

async function applyExclusiveLeadClassTags(userId, contactId, classe) {
  if (!classe || !["A", "B", "C"].includes(classe)) return
  const wanted = `LEAD ${classe}`
  for (const name of ["LEAD A", "LEAD B", "LEAD C"]) {
    const tag = await ensureTag(userId, name, name === "LEAD A" ? "#22c55e" : name === "LEAD B" ? "#eab308" : "#94a3b8")
    if (name === wanted) {
      await prisma.crmContactTag.upsert({
        where: { contactId_tagId: { contactId, tagId: tag.id } },
        create: { contactId, tagId: tag.id },
        update: {},
      })
    } else {
      await prisma.crmContactTag.deleteMany({ where: { contactId, tagId: tag.id } })
    }
  }
}

async function addTagByName(userId, contactId, name, color) {
  const tag = await ensureTag(userId, name, color)
  const existing = await prisma.crmContactTag.findUnique({
    where: { contactId_tagId: { contactId, tagId: tag.id } },
  })
  await prisma.crmContactTag.upsert({
    where: { contactId_tagId: { contactId, tagId: tag.id } },
    create: { contactId, tagId: tag.id },
    update: {},
  })
  // Só dispara Meta na 1ª aplicação (idempotente se já enviado).
  if (!existing) {
    const { fireMetaForNewContactTag } = require("./metaConversions")
    fireMetaForNewContactTag(prisma, { userId, contactId, tagName: tag.name }).catch(() => {})
  }
  return tag
}

async function pauseFollowUps(contactId) {
  const contact = await prisma.crmContact.findUnique({ where: { id: contactId }, select: { customFields: true } })
  const custom = contact?.customFields && typeof contact.customFields === "object" ? { ...contact.customFields } : {}
  custom.flowsStopped = true
  custom.flowsStoppedReason = "lead_alert"
  await prisma.crmContact.update({
    where: { id: contactId },
    data: { customFields: custom, flowsStoppedAt: new Date() },
  })
}

/**
 * Agenda debounce 90s após inbound em Qualificando (VESTO only).
 */
async function onLeadInboundForAlert(deps, { userId, conversation, message }) {
  if (!conversation?.id || !message || message.fromMe) return null
  if (["flow", "ai", "import"].includes(message.source)) return null
  if (!(await isVestoOfficialUser(userId))) return null

  const stageId = await resolveQualificandoStageId(userId)
  if (!stageId || conversation.kanbanStageId !== stageId) return null
  if (isInternalNotifyContactSafe(conversation.contact)) return null

  const body = String(message.body || "").trim()
  // Eco de anúncio: agenda mesmo assim (debounce), mas processOne filtrará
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
      data: { status: "pending", debounceUntil, triggerMessageId: message.id },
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
      anchorAt: message.timestamp || new Date(),
      payload: { triggerPreview: body.slice(0, 120) },
    },
  })
}

async function findFourQuestionsMessage(conversationId) {
  const outs = await prisma.crmMessage.findMany({
    where: { conversationId, fromMe: true },
    orderBy: { timestamp: "asc" },
    take: 80,
    select: { id: true, body: true, timestamp: true, source: true },
  })
  for (let i = outs.length - 1; i >= 0; i -= 1) {
    if (isFourQuestionsMessage(outs[i].body)) return outs[i]
  }
  return null
}

async function collectLeadTextsAfter(conversationId, afterAt, { excludeEchoes = true } = {}) {
  const msgs = await prisma.crmMessage.findMany({
    where: {
      conversationId,
      fromMe: false,
      timestamp: { gt: afterAt },
      source: { notIn: ["flow", "ai", "import"] },
    },
    orderBy: { timestamp: "asc" },
    take: 80,
  })

  // Msgs do lead antes das 4Q (pra detectar eco de anúncio)
  const before = await prisma.crmMessage.findMany({
    where: {
      conversationId,
      fromMe: false,
      timestamp: { lte: afterAt },
      source: { notIn: ["flow", "ai", "import"] },
    },
    orderBy: { timestamp: "asc" },
    take: 20,
    select: { body: true },
  })
  const prevBodies = before.map((m) => m.body)

  const textParts = []
  const audioIds = []
  const mediaEvents = []
  const keptMsgs = []

  for (const m of msgs) {
    const body = String(m.body || "").trim()
    if (excludeEchoes && body && isAdEcho(body, prevBodies)) continue

    if (isAudioMessage(m) || /audio|ptt/i.test(String(m.type || ""))) {
      const sec = extractAudioDurationSec?.(m) || 0
      if (audioIds.length < MAX_AUDIOS && (!sec || sec <= MAX_AUDIO_ALERT_SEC)) {
        audioIds.push(m.id)
        mediaEvents.push({ kind: "audio", messageId: m.id, durationSec: sec || null })
      }
      keptMsgs.push(m)
      continue
    }
    if (/image|img|sticker/i.test(String(m.type || ""))) {
      mediaEvents.push({ kind: "image", messageId: m.id })
      keptMsgs.push(m)
      continue
    }
    if (body) {
      textParts.push(body)
      prevBodies.push(body)
      keptMsgs.push(m)
    }
  }

  return { textParts, audioIds, mediaEvents, msgs: keptMsgs, prevBodies }
}

async function findLastOutboundBefore(conversationId, beforeAt) {
  return prisma.crmMessage.findFirst({
    where: {
      conversationId,
      fromMe: true,
      timestamp: { lte: beforeAt },
      source: { notIn: ["import"] },
    },
    orderBy: { timestamp: "desc" },
    select: { id: true, timestamp: true, body: true },
  })
}

async function resolveIgForContact(userId, contact, textParts) {
  const custom = contact.customFields && typeof contact.customFields === "object" ? contact.customFields : {}
  const saved = normalizeUsername(custom.instagram || custom.custom?.instagram || "")
  const candidates = []
  for (const t of textParts) {
    for (const c of extractInstagramCandidates(t)) candidates.push(c)
  }
  // Nome da loja (linha curta sem ?)
  for (const t of textParts) {
    if (/[?]/.test(t)) continue
    if (extractInstagramCandidates(t).length) continue
    if (t.length > 40) continue
    const slug = slugFromStoreName(t)
    if (slug) candidates.push({ username: slug, strength: "slug" })
  }

  if (saved) {
    return { username: saved, confirmado: true, precisa_confirmar: false, source: "saved", ig: null }
  }

  if (!candidates.length) return null

  // Prefer @ / link
  candidates.sort((a, b) => {
    const rank = { at: 0, link: 1, slug: 2 }
    return (rank[a.strength] ?? 9) - (rank[b.strength] ?? 9)
  })

  const phoneDigits = String(contact.phone || "").replace(/\D/g, "")
  for (const c of candidates.slice(0, 3)) {
    const user = normalizeUsername(c.username)
    if (!user) continue
    try {
      const igRes = await avaliarInstagram(userId, {
        usernames: [user],
        tentar_variacoes: c.strength === "slug",
        max_variacoes: c.strength === "slug" ? 3 : 6,
        salvar_no_contato: false,
      })
      const ig = igRes?.perfis?.[0] || null
      if (!ig || ig.status === "nao_existe" || ig.erro) continue

      const bio = [
        ig.biography || ig.bio || "",
        ig.website || ig.site || "",
        (ig.sinais || []).join(" "),
      ].join(" ")
      const phoneVariants = phoneDigits
        ? [...new Set([phoneDigits, phoneDigits.slice(-11), phoneDigits.slice(-10)].filter((p) => p && p.length >= 10))]
        : []
      const waMatch =
        phoneVariants.length > 0 &&
        phoneVariants.some((p) => {
          const local = p.replace(/^55/, "")
          return new RegExp(`wa\\.me\\/${p}|wa\\.me\\/55${local}|wa\\.me\\/${local}|${p}`).test(bio)
        })
      const confirmado =
        (c.strength === "at" || c.strength === "link") && !ig.precisa_confirmar && !ig.via_variacao
          ? true
          : Boolean(waMatch)

      return {
        username: ig.encontrado_como || ig.username || user,
        confirmado,
        precisa_confirmar: !confirmado,
        source: c.strength,
        ig,
        waMatch,
      }
    } catch (err) {
      console.warn("[lead-alert] ig candidate:", user, err?.message || err)
    }
  }
  return { username: null, confirmado: false, precisa_confirmar: false, source: "none", ig: null, notFound: true }
}

/**
 * Score com evidências. Polo SÓ da bio/site/endereço do próprio perfil IG
 * (nunca do transcript do chat nem de sinais cacheados de outros contatos).
 */
function scoreLead({ answers, ig, transcript, repliedFast }) {
  const breakdown = {}
  const evidence = {}
  let score = 0
  const fat = Number(answers?.faturamento_mensal) || 0
  if (fat >= 100000) breakdown.faturamento = 40
  else if (fat >= 50000) breakdown.faturamento = 30
  else if (fat >= 20000) breakdown.faturamento = 20
  else if (fat >= 10000) breakdown.faturamento = 10
  else breakdown.faturamento = 0
  score += breakdown.faturamento
  if (breakdown.faturamento) {
    evidence.faturamento = `resposta do lead: R$ ${fat.toLocaleString("pt-BR")}/mês`
  }

  // Bio/site do próprio perfil — fonte canônica para polo
  const bioText = String(ig?.biography || ig?.bio || "")
  const siteText = String(ig?.website || ig?.site || "")
  const addressText = String(ig?.endereco || ig?.address || "")
  const profileOnly = `${bioText}\n${siteText}\n${addressText}`.trim()

  // Fábrica: bio do perfil OU legendas/sinais DESTE perfil (não do chat)
  const legendas = Array.isArray(ig?.ultimas_legendas) ? ig.ultimas_legendas.join("\n") : ""
  const profileContent = `${profileOnly}\n${legendas}\n${(ig?.sinais || []).join(" ")}`
  const fabricaHit =
    FABRICA_RE.test(profileContent) || /f[aá]brica|fabrica[cç][aã]o/.test(profileOnly + "\n" + legendas)
  if (fabricaHit) {
    breakdown.fabrica_atacado = 20
    const src = FABRICA_RE.test(profileOnly)
      ? `bio: "${bioText.slice(0, 120)}"`
      : /f[aá]brica/i.test(legendas)
        ? `legenda: "${(legendas.match(/[^\n]*f[aá]brica[^\n]*/i) || [legendas.slice(0, 120)])[0].slice(0, 120)}"`
        : `sinais do perfil @${ig?.username || "?"}`
    evidence.fabrica_atacado = src
  } else {
    breakdown.fabrica_atacado = 0
  }
  score += breakdown.fabrica_atacado

  // Polo: APENAS bio/site/endereço — nunca legendas, transcript ou sinais genéricos
  const poloMatch = profileOnly.match(POLO_RE)
  if (poloMatch) {
    breakdown.polo = 15
    evidence.polo = `bio/endereço do @${ig?.username || "?"}: "${poloMatch[0]}" em "${profileOnly.replace(/\s+/g, " ").slice(0, 160)}"`
  } else {
    breakdown.polo = 0
  }
  score += breakdown.polo

  const lastPost = ig?.ultimo_post_em ? new Date(ig.ultimo_post_em) : null
  const days = lastPost ? (Date.now() - lastPost.getTime()) / 86400000 : null
  breakdown.ig_recente = days != null && days <= 30 ? 7 : 0
  breakdown.ig_seguidores = Number(ig?.seguidores) >= 10000 ? 8 : 0
  score += breakdown.ig_recente + breakdown.ig_seguidores
  if (breakdown.ig_recente) evidence.ig_recente = `último post há ${Math.round(days)}d`
  if (breakdown.ig_seguidores) evidence.ig_seguidores = `${ig.seguidores} seguidores`

  const asked = (answers?.perguntas_do_lead || []).length > 0
  breakdown.interesse = asked || repliedFast ? 10 : 0
  score += breakdown.interesse
  if (breakdown.interesse) {
    evidence.interesse = asked
      ? `perguntou: ${(answers.perguntas_do_lead || []).join("/")}`
      : "respondeu rápido (<10 min após 4Q)"
  }

  breakdown.respostas = Number(answers?.answeredCount) >= 3 ? 20 : 0
  score += breakdown.respostas
  if (breakdown.respostas) evidence.respostas = `${answers.answeredCount}/4 respostas preenchidas`

  score = Math.max(0, Math.min(100, score))
  const classe = score >= 70 ? "A" : score >= 40 ? "B" : "C"
  return { score, classe, breakdown, evidence }
}

function dash(v) {
  return v == null || v === "" ? "—" : String(v)
}

function formatAlertMessage({ kind, contact, answers, ig, igMeta, score, classe, media, questionText, forceTest }) {
  const nome = contact?.name || contact?.pushName || "Lead"
  const tel = formatPhoneBr(contact?.phone) || contact?.phone || ""
  const prefix = forceTest === true || forceTest === "TESTE" ? "🧪 TESTE — " : ""

  if (kind === "profile") {
    const user = igMeta?.username || ig?.username
    const lastPost = ig?.ultimo_post_em
      ? new Date(ig.ultimo_post_em).toLocaleDateString("pt-BR", { timeZone: SP_TZ })
      : "n/d"
    const sinais = Array.isArray(ig?.sinais) ? ig.sinais.slice(0, 4).join(", ") : ""
    const conf = igMeta?.precisa_confirmar ? " (⚠️ confirmar @)" : ""
    return `${prefix}📸 Perfil avaliado
${nome} · ${tel}
IG: @${user}${conf} · ${ig?.seguidores ?? "?"} seg. · último post ${lastPost}${sinais ? ` · ${sinais}` : ""}`
  }

  if (kind === "question") {
    return `${prefix}💬 Lead perguntou: ${questionText || (answers?.perguntas_do_lead || []).join(" / ")}
${nome} · ${tel}`
  }

  if (kind === "media") {
    const bits = (media || []).map((m) => {
      if (m.kind === "audio") return `áudio${m.durationSec ? ` ${m.durationSec}s` : ""}`
      if (m.visionSummary) return m.visionSummary
      return "imagem"
    })
    return `${prefix}📎 Lead mandou ${bits.join(" + ")}
${nome} · ${tel}
👉 Abrir conversa no CRM`
  }

  if (kind === "waiting") {
    return `${prefix}⏰ Lead ${classe || "?"} esperando há ${media?.minutes || 15} min
${nome} · ${tel} · ${score ?? "?"} pts`
  }

  if (kind === "robot") {
    return `${prefix}🤖 Lead respondeu com robô (auto-resposta)
${nome} · ${tel}`
  }

  if (kind === "nicho") {
    return `${prefix}⚠️ FORA DO NICHO? — confirme antes de seguir
${nome} · ${tel}
Follow-ups pausados.`
  }

  if (kind === "comprador") {
    return `${prefix}🛒 COMPRADOR? — parece procurar fornecedor
${nome} · ${tel}
Follow-ups pausados.`
  }

  if (kind === "ask_ig") {
    return `${prefix}📸 Pedir @ do Instagram
${nome} · ${tel}
Não encontrei perfil a partir do que o lead mandou.`
  }

  if (kind === "broadcast") {
    return `${prefix}📢 lead mandou divulgação (possível atacadista)
${nome} · ${tel}
Tag LISTA/BROADCAST — não conta como resposta / sem fluxo automático.`
  }

  if (kind === "update") {
    return `${prefix}🔄 Atualização — LEAD ${classe} — ${score} pts
${nome} · ${tel}
📋 ${dash(answers?.atacado_varejo)} · ${dash(answers?.fisica_online)} · ${dash(answers?.faturamento)} · ${dash(answers?.trafego_antes)}`
  }

  // classified
  const respostas = [
    dash(answers?.atacado_varejo),
    dash(answers?.fisica_online),
    dash(answers?.faturamento || (answers?.faturamento_ambiguo ? "ambíguo" : null)),
    dash(answers?.trafego_antes),
  ].join(" · ")
  const igUser = igMeta?.username || ig?.username
  const igLine = igUser
    ? `📸 IG: @${igUser} · ${ig?.seguidores ?? "?"} seg.${igMeta?.precisa_confirmar ? " (⚠️ confirmar @)" : ""}`
    : "📸 IG: —"
  const perguntou = (answers?.perguntas_do_lead || []).length
    ? `💬 Perguntou: ${(answers.perguntas_do_lead || []).join(" / ")}`
    : ""

  const header = `${prefix}🔥 LEAD ${classe} — ${score} pts
${nome} · ${tel}
📋 Respostas: ${respostas}
${igLine}${perguntou ? `\n${perguntou}` : ""}`

  if (classe === "C") {
    return `${header}\n👉 Ação: oferta de entrada (nurturing)`
  }

  const missing = []
  if (!answers?.faturamento_mensal) missing.push("quanto vocês faturam por mês?")
  if (!answers?.trafego_antes) missing.push("já investiram em tráfego pago?")
  if (!answers?.fisica_online) missing.push("vendem mais na loja física ou online?")
  if (!missing.length) missing.push("quem responde o WhatsApp comercial hoje?")

  const followers = Number(ig?.seguidores) || 0
  const gancho =
    followers >= 10000
      ? `${followers.toLocaleString("pt-BR")} seguidores no IG: o orgânico raramente vende sozinho — escala com tráfego pro WhatsApp.`
      : answers?.faturamento_mensal
        ? `Com ~R$ ${Number(answers.faturamento_mensal).toLocaleString("pt-BR")}/mês dá pra montar aquisição previsível no WhatsApp.`
        : "O próximo passo é transformar o WhatsApp num canal de venda previsível."

  return `${header}
📞 Script:
1) Abertura: "Oi, aqui é o Leo da Vesto, vi teu Instagram — tens 5 minutinhos?"
2) Diagnóstico: ${missing.slice(0, 2).map((q) => `"${q}"`).join(" / ")}
3) Gancho: "${gancho}"
4) Fechamento: "Faço um diagnóstico de 30 min com você. Amanhã 10h ou 15h?"
👉 Ação: ${classe === "A" ? "ligar agora" : "seguir por mensagem e convidar pra call"}`
}

function fingerprintOf(kind, answers, igUser) {
  const key = [
    kind || "",
    answers?.atacado_varejo || "",
    answers?.fisica_online || "",
    answers?.faturamento_mensal ?? "",
    answers?.trafego_antes || "",
    (answers?.perguntas_do_lead || []).join(","),
    igUser || "",
  ].join("|")
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 32)
}

async function buildLeadAlertPayload(deps, { userId, conversation, contact, forceTest = false }) {
  if (forceTest) {
    const answers =
      forceTest === "A" || forceTest === "TESTE" || forceTest === true
        ? {
            atacado_varejo: "atacado",
            fisica_online: "os dois",
            faturamento: "R$ 120.000",
            faturamento_mensal: 120000,
            trafego_antes: "sim",
            answeredCount: 4,
            perguntas_do_lead: ["preço"],
          }
        : forceTest === "B"
          ? {
              atacado_varejo: "varejo",
              fisica_online: "online",
              faturamento: "R$ 35.000",
              faturamento_mensal: 35000,
              trafego_antes: "não",
              answeredCount: 4,
              perguntas_do_lead: ["preço"],
            }
          : {
              atacado_varejo: "varejo",
              fisica_online: "física",
              faturamento: null,
              faturamento_mensal: null,
              faturamento_ambiguo: true,
              trafego_antes: null,
              answeredCount: 2,
              perguntas_do_lead: [],
            }
    const ig =
      forceTest === "C"
        ? null
        : {
            username: forceTest === "B" ? "lojaexemplo" : "modacenteroficial",
            seguidores: forceTest === "B" ? 12000 : 31000,
            ultimo_post_em: new Date(Date.now() - 3 * 86400000).toISOString(),
            sinais: forceTest === "A" || forceTest === "TESTE" ? ["fábrica", "Moda Center"] : ["loja online"],
            biography: forceTest === "A" || forceTest === "TESTE" ? "fabricação própria Moda Center" : "",
          }
    const scoreBundle = canClassifyLead(answers)
      ? scoreLead({ answers, ig, transcript: "", repliedFast: true })
      : { score: 0, classe: "C", breakdown: {} }
    const kind = canClassifyLead(answers) ? "classified" : "ask_ig"
    return {
      kind,
      answers,
      ig,
      igMeta: ig ? { username: ig.username, precisa_confirmar: forceTest === "B", confirmado: forceTest !== "B" } : null,
      score: scoreBundle.score,
      classe: scoreBundle.classe,
      messageText: formatAlertMessage({
        kind: canClassifyLead(answers) ? "classified" : "ask_ig",
        contact,
        answers,
        ig,
        igMeta: ig ? { username: ig.username, precisa_confirmar: forceTest === "B" } : null,
        score: scoreBundle.score,
        classe: scoreBundle.classe,
        forceTest,
      }),
      payload: { nome: contact.name, telefone: contact.phone, kind, teste: true },
      events: [],
    }
  }

  const fourQ = await findFourQuestionsMessage(conversation.id)
  const events = []

  // Sem 4Q ainda: só alertas leves (pergunta / @ / mídia / robô) a partir do inbound recente
  const since = fourQ?.timestamp || new Date(0)
  const collected = await collectLeadTextsAfter(conversation.id, since, { excludeEchoes: true })

  // Também olhar msgs imediatamente antes das 4Q para @ / pergunta / robô (nome da loja)
  let preTexts = []
  if (fourQ) {
    const pre = await prisma.crmMessage.findMany({
      where: {
        conversationId: conversation.id,
        fromMe: false,
        timestamp: { lte: fourQ.timestamp },
        source: { notIn: ["flow", "ai", "import"] },
      },
      orderBy: { timestamp: "desc" },
      take: 5,
    })
    preTexts = pre.map((m) => String(m.body || "").trim()).filter(Boolean).reverse()
  }

  const allCandidateTexts = [...preTexts, ...collected.textParts]

  // Auto-resposta
  if (collected.msgs.length) {
    const first = collected.msgs[0]
    const lastOut = await findLastOutboundBefore(conversation.id, first.timestamp)
    const delta = lastOut ? new Date(first.timestamp) - new Date(lastOut.timestamp) : null
    if (
      isAutoReplyMessage(first.body, delta, {
        previousBodies: preTexts,
        raw: first.raw,
      })
    ) {
      events.push({ kind: "robot", text: first.body })
    }
  }

  // Transcribe audios (só com deps completas / não em dry-run de ops)
  if (collected.audioIds.length && deps?.prisma && typeof deps?.getMediaBuffer === "function") {
    try {
      const tr = await transcreverAudios(deps, userId, collected.audioIds)
      for (const r of tr?.resultados || []) {
        if (r?.ok && r.texto) collected.textParts.push(`[áudio] ${r.texto}`)
      }
    } catch (err) {
      console.warn("[lead-alert] transcribe:", err?.message || err)
    }
  } else if (collected.audioIds.length) {
    // Sem transcricão: ainda sinaliza mídia para alerta 📎
    for (const a of collected.audioIds) {
      if (!collected.textParts.some((t) => /\[áudio\]/i.test(t))) {
        /* mediaEvents já carregados */
      }
    }
  }

  const answers = fourQ ? parseAnswerFields(collected.textParts) : parseAnswerFields([])
  // Perguntas do lead (podem vir antes das 4Q)
  const preAnswers = parseAnswerFields(preTexts)
  for (const p of preAnswers.perguntas_do_lead || []) {
    if (!answers.perguntas_do_lead.includes(p)) answers.perguntas_do_lead.push(p)
  }

  // Visão em imagens (Recepção/Qualificando) — VESTO
  if (collected.mediaEvents.some((m) => m.kind === "image") && deps) {
    try {
      const { analyzeLeadImage, formatVisionAlertBit } = require("./leadImageVision")
      for (const me of collected.mediaEvents) {
        if (me.kind !== "image") continue
        const msg = collected.msgs.find((m) => m.id === me.messageId)
        if (!msg) continue
        // Buffer: tenta localMedia / raw se deps trouxer getMediaBuffer
        let buf = null
        let mime = "image/jpeg"
        if (typeof deps.getMediaBuffer === "function") {
          // eslint-disable-next-line no-await-in-loop
          const got = await deps.getMediaBuffer(msg)
          buf = got?.buffer || got
          mime = got?.mime || mime
        }
        if (!buf && msg.localMediaBase64) {
          buf = Buffer.from(String(msg.localMediaBase64).replace(/^data:[^;]+;base64,/, ""), "base64")
        }
        if (!buf) continue
        // eslint-disable-next-line no-await-in-loop
        const vision = await analyzeLeadImage(deps, {
          userId,
          contact,
          conversation,
          message: msg,
          imageBuffer: buf,
          mime,
        })
        if (vision?.ok) {
          me.visionSummary = formatVisionAlertBit(vision)
          me.vision = vision
          if (vision.print_ig && vision.username) {
            events.push({
              kind: "profile",
              igMeta: { username: vision.username, precisa_confirmar: !vision.confirmado, confirmado: vision.confirmado },
              ig: { username: vision.username, seguidores: vision.seguidores },
            })
          }
        }
      }
    } catch (err) {
      console.warn("[lead-alert] vision:", err?.message || err)
    }
  }

  if (collected.mediaEvents.length) {
    events.push({ kind: "media", media: collected.mediaEvents })
  }
  if (answers.perguntas_do_lead.length) {
    events.push({
      kind: "question",
      questionText: answers.perguntas_do_lead.join(" / "),
    })
  }

  const igMeta = await resolveIgForContact(userId, contact, allCandidateTexts)
  if (igMeta?.username && igMeta.ig) {
    events.push({ kind: "profile", igMeta, ig: igMeta.ig })
  } else if (igMeta?.username && igMeta.source === "saved") {
    // já salvo — sem re-alertar perfil
  } else if (igMeta?.notFound && allCandidateTexts.length) {
    events.push({ kind: "ask_ig" })
  }

  const transcript = collected.textParts.join("\n")
  const buyer = detectBuyer(transcript) || preTexts.some((t) => detectBuyer(t))
  const nicho =
    detectOutOfNiche(transcript, igMeta?.ig?.biography || igMeta?.ig?.bio) ||
    preTexts.some((t) => detectOutOfNiche(t))

  if (buyer) events.push({ kind: "comprador" })
  if (nicho) events.push({ kind: "nicho" })

  let scoreBundle = { score: null, classe: null, breakdown: {} }
  let kind = "skip"
  // COMPRADOR / FORA DO NICHO: não classifica LEAD (confirmação humana primeiro)
  if (fourQ && canClassifyLead(answers) && !buyer && !nicho) {
    const repliedFast =
      collected.msgs[0] && fourQ
        ? (new Date(collected.msgs[0].timestamp) - new Date(fourQ.timestamp)) / 60000 < 10
        : false
    scoreBundle = scoreLead({
      answers,
      ig: igMeta?.ig,
      transcript,
      repliedFast,
    })
    kind = "classified"
    events.push({ kind: "classified", score: scoreBundle.score, classe: scoreBundle.classe })
  }

  // Persist custom fields (answers + ig)
  const custom = contact.customFields && typeof contact.customFields === "object" ? { ...contact.customFields } : {}
  custom.custom = { ...(custom.custom || {}) }
  if (answers.atacado_varejo) custom.custom.atacado_varejo = answers.atacado_varejo
  if (answers.fisica_online) custom.custom.fisica_online = answers.fisica_online
  if (answers.faturamento) custom.custom.faturamento = answers.faturamento
  if (answers.faturamento_mensal != null) custom.custom.faturamento_mensal = answers.faturamento_mensal
  if (answers.trafego_antes) custom.custom.trafego_antes = answers.trafego_antes
  if (answers.trafego_obs) custom.custom.trafego_obs = answers.trafego_obs
  custom.custom.respostas_completas = answers.answeredCount >= 3
  custom.custom.respostas_count = answers.answeredCount
  if (scoreBundle.score != null) {
    custom.custom.lead_score = scoreBundle.score
    custom.custom.classe_lead = scoreBundle.classe
  }
  if (igMeta?.username) {
    if (igMeta.confirmado) custom.instagram = igMeta.username
    else custom.instagram_sugerido = igMeta.username
    custom.instagram_resumo = {
      seguidores: igMeta.ig?.seguidores ?? null,
      ultimo_post: igMeta.ig?.ultimo_post_em ?? null,
      sinais: igMeta.ig?.sinais || [],
      precisa_confirmar: igMeta.precisa_confirmar,
    }
  }
  await prisma.crmContact.update({ where: { id: contact.id }, data: { customFields: custom } }).catch(() => {})

  const primary =
    events.find((e) => e.kind === "comprador") ||
    events.find((e) => e.kind === "nicho") ||
    events.find((e) => e.kind === "classified") ||
    events.find((e) => e.kind === "profile") ||
    events.find((e) => e.kind === "question") ||
    events.find((e) => e.kind === "media") ||
    events.find((e) => e.kind === "robot") ||
    events.find((e) => e.kind === "ask_ig")

  const messageText = primary
    ? formatAlertMessage({
        kind: primary.kind,
        contact,
        answers,
        ig: igMeta?.ig,
        igMeta,
        score: scoreBundle.score,
        classe: scoreBundle.classe,
        media: primary.media || collected.mediaEvents,
        questionText: primary.questionText,
      })
    : null

  return {
    kind: primary?.kind || kind,
    answers,
    ig: igMeta?.ig || null,
    igMeta,
    score: scoreBundle.score,
    classe: scoreBundle.classe,
    breakdown: scoreBundle.breakdown,
    messageText,
    events,
    fourQ: Boolean(fourQ),
    payload: {
      nome: contact.name || contact.pushName || "Lead",
      telefone: formatPhoneBr(contact.phone) || contact.phone,
      kind: primary?.kind || kind,
      answers,
    },
  }
}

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
    const messageId = resp?.key?.id || resp?.messageId || resp?.data?.key?.id || resp?.id || null
    return { ok: true, messageId }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
}

async function alreadySentKind(userId, contactId, kind, fingerprint) {
  const rows = await prisma.leadAlert.findMany({
    where: { userId, contactId, status: "sent" },
    orderBy: { sentAt: "desc" },
    take: 20,
  })
  for (const r of rows) {
    const k = r.payload?.kind || (r.classe ? "classified" : null)
    if (kind === "classified" || kind === "update") {
      if ((k === "classified" || k === "update") && r.fingerprint === fingerprint) return "duplicate"
      if (k === "classified" || k === "update") return "update"
    } else if (k === kind && r.fingerprint === fingerprint) {
      return "duplicate"
    }
  }
  return null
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
    forceTest,
  })

  if (!built.messageText || built.kind === "skip") {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: {
        status: "skipped",
        error: built.fourQ ? "sem evento novo / respostas incompletas" : "aguardando 4 perguntas ou sinal leve",
        extraction: built.answers || null,
        igSnapshot: built.ig || null,
        payload: built.payload,
      },
    })
    return { skipped: true }
  }

  const fp = fingerprintOf(built.kind, built.answers, built.igMeta?.username)
  const prior = await alreadySentKind(alertRow.userId, alertRow.contactId, built.kind, fp)
  let kind = built.kind
  let messageText = built.messageText
  if (prior === "duplicate") {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: { status: "skipped", error: "sem informação nova relevante", fingerprint: fp },
    })
    return { skipped: true, reason: "duplicate" }
  }
  if (prior === "update" && (built.kind === "classified" || built.kind === "update")) {
    kind = "update"
    messageText = formatAlertMessage({
      kind: "update",
      contact: conversation.contact,
      answers: built.answers,
      ig: built.ig,
      igMeta: built.igMeta,
      score: built.score,
      classe: built.classe,
    })
  }

  // Side-effects: tags / pause
  if (kind === "robot") {
    await addTagByName(alertRow.userId, alertRow.contactId, "AUTO-RESPOSTA", "#a78bfa")
  }
  if (kind === "nicho" || built.events.some((e) => e.kind === "nicho")) {
    await addTagByName(alertRow.userId, alertRow.contactId, "FORA DO NICHO?", "#f97316")
    await pauseFollowUps(alertRow.contactId)
  }
  if (kind === "comprador" || built.events.some((e) => e.kind === "comprador")) {
    await addTagByName(alertRow.userId, alertRow.contactId, "COMPRADOR?", "#38bdf8")
    await pauseFollowUps(alertRow.contactId)
  }

  if ((kind === "classified" || kind === "update") && built.classe) {
    await applyExclusiveLeadClassTags(alertRow.userId, alertRow.contactId, built.classe)
    // A/B → Qualificado + QUALIFICADO; C → REVISAR C
    if (built.classe === "A" || built.classe === "B") {
      const qualStage = await prisma.crmKanbanStage.findFirst({
        where: defaultBoardStageWhere(alertRow.userId, { name: { equals: "Qualificado", mode: "insensitive" } }),
      })
      if (qualStage) {
        await prisma.crmConversation.update({
          where: { id: conversation.id },
          data: { kanbanStageId: qualStage.id },
        })
      }
      await addTagByName(alertRow.userId, alertRow.contactId, "QUALIFICADO", "#22c55e")
    } else if (built.classe === "C") {
      await addTagByName(alertRow.userId, alertRow.contactId, "REVISAR C", "#94a3b8")
    }
  }

  if (!isWithinAlertWindow(now) && !forceTest) {
    await prisma.leadAlert.update({
      where: { id: alertRow.id },
      data: {
        status: "held_overnight",
        fingerprint: fp,
        score: built.score,
        classe: built.classe,
        payload: { ...built.payload, kind },
        messageText,
        extraction: built.answers,
        igSnapshot: built.ig,
      },
    })
    return { held: true }
  }

  let sendResult = { ok: true, mocked: !send }
  if (send) {
    sendResult = await sendAlertToLeo(deps, {
      userId: alertRow.userId,
      text: messageText,
      test: Boolean(forceTest),
    })
  }

  await prisma.leadAlert.update({
    where: { id: alertRow.id },
    data: {
      status: sendResult.ok ? "sent" : "error",
      error: sendResult.ok ? null : String(sendResult.error || "send_failed").slice(0, 500),
      fingerprint: fp,
      score: built.score,
      classe: built.classe,
      payload: { ...built.payload, kind },
      messageText,
      extraction: built.answers,
      igSnapshot: built.ig,
      sentAt: sendResult.ok ? new Date() : null,
      providerMessageId: sendResult.messageId || null,
    },
  })

  // Schedule waiting reminders for A/B
  if (sendResult.ok && (kind === "classified" || kind === "update") && (built.classe === "A" || built.classe === "B")) {
    await prisma.leadAlert.create({
      data: {
        userId: alertRow.userId,
        contactId: alertRow.contactId,
        conversationId: alertRow.conversationId,
        status: "pending",
        debounceUntil: new Date(Date.now() + WAITING_15_MS),
        fingerprint: `waiting:15:${alertRow.contactId}`,
        payload: { kind: "waiting", minutes: 15, classe: built.classe, score: built.score },
        score: built.score,
        classe: built.classe,
      },
    }).catch(() => {})
  }

  return { ok: sendResult.ok, built, sendResult, kind }
}

async function processWaitingAlerts(deps, { now = new Date(), send = true } = {}) {
  const due = await prisma.leadAlert.findMany({
    where: {
      userId: VESTO_USER_ID,
      status: "pending",
      debounceUntil: { lte: now },
      fingerprint: { startsWith: "waiting:" },
    },
    take: 20,
  })
  for (const row of due) {
    const convo = await prisma.crmConversation.findUnique({
      where: { id: row.conversationId },
      include: { contact: true },
    })
    if (!convo) {
      await prisma.leadAlert.update({ where: { id: row.id }, data: { status: "skipped", error: "sem conversa" } })
      continue
    }
    // Humano respondeu? (outbound não-flow após o alerta classificado)
    const human = await prisma.crmMessage.findFirst({
      where: {
        conversationId: row.conversationId,
        fromMe: true,
        source: { notIn: ["flow", "ai"] },
        timestamp: { gte: row.createdAt },
      },
    })
    if (human) {
      await prisma.leadAlert.update({ where: { id: row.id }, data: { status: "skipped", error: "humano respondeu" } })
      continue
    }
    const minutes = row.payload?.minutes || 15
    const text = formatAlertMessage({
      kind: "waiting",
      contact: convo.contact,
      score: row.score,
      classe: row.classe,
      media: { minutes },
    })
    let sendResult = { ok: true }
    if (send && isWithinAlertWindow(now)) {
      sendResult = await sendAlertToLeo(deps, { userId: VESTO_USER_ID, text })
    }
    await prisma.leadAlert.update({
      where: { id: row.id },
      data: {
        status: sendResult.ok ? "sent" : "error",
        messageText: text,
        sentAt: sendResult.ok ? new Date() : null,
        error: sendResult.ok ? null : String(sendResult.error || "").slice(0, 500),
      },
    })
    if (minutes === 15 && sendResult.ok) {
      await prisma.leadAlert.create({
        data: {
          userId: row.userId,
          contactId: row.contactId,
          conversationId: row.conversationId,
          status: "pending",
          debounceUntil: new Date(Date.now() + WAITING_60_MS - WAITING_15_MS),
          fingerprint: `waiting:60:${row.contactId}`,
          payload: { kind: "waiting", minutes: 60, classe: row.classe, score: row.score },
          score: row.score,
          classe: row.classe,
        },
      }).catch(() => {})
    }
  }
}

async function processDueLeadAlerts(deps, { now = new Date(), send = true } = {}) {
  if (!(await isVestoOfficialUser(VESTO_USER_ID))) return { processed: 0 }

  const due = await prisma.leadAlert.findMany({
    where: {
      userId: VESTO_USER_ID,
      status: "pending",
      debounceUntil: { lte: now },
      NOT: { fingerprint: { startsWith: "waiting:" } },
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

  await processWaitingAlerts(deps, { now, send }).catch((err) =>
    console.error("[lead-alert] waiting:", err?.message || err),
  )

  if (isMorningDigestHour(now)) {
    // digest held_overnight — keep simple
    const held = await prisma.leadAlert.findMany({
      where: { userId: VESTO_USER_ID, status: "held_overnight" },
      take: 40,
    })
    if (held.length && send) {
      const lines = held.map((h, i) => `${i + 1}. ${h.classe || h.payload?.kind || "?"} — ${h.payload?.nome || h.contactId}`)
      await sendAlertToLeo(deps, {
        userId: VESTO_USER_ID,
        text: `☀️ Resumo noturno — ${held.length} alerta(s)\n\n${lines.join("\n")}`,
      })
      for (const h of held) {
        if (h.messageText) {
          // eslint-disable-next-line no-await-in-loop
          await sendAlertToLeo(deps, { userId: VESTO_USER_ID, text: h.messageText })
        }
        // eslint-disable-next-line no-await-in-loop
        await prisma.leadAlert.update({ where: { id: h.id }, data: { status: "sent", sentAt: new Date() } })
      }
    }
  }

  return { processed }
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
      kind: r.payload?.kind || null,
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
      forceTest: kind,
    })
    out.push({ kind, classe: built.classe, score: built.score, message: built.messageText, alertKind: built.kind })
  }
  return out
}

/** Abertura contextual da msg das 4 perguntas (só VESTO QUALIFICANDO). */
function resolveQualificandoOpening(contact, lastLeadTexts = []) {
  const blob = lastLeadTexts.join("\n")
  if (extractInstagramCandidates(blob).length || normalizeUsername(contact?.customFields?.instagram)) {
    return "show, dei uma olhada no teu perfil 👀"
  }
  if (/pre[cç]o|valor(es)?|quanto|como\s+funciona|\?/i.test(blob)) {
    return "boa pergunta, já te explico direitinho 🙂"
  }
  if (/\[áudio\]|imagem|📷|foto/i.test(blob)) {
    return "recebi aqui 🙂"
  }
  return "show 👀"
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
  resolveQualificandoOpening,
  findFourQuestionsMessage,
  parseAnswerFields,
  canClassifyLead,
}

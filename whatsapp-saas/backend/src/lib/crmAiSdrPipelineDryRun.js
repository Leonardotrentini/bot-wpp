/**
 * Dry-run do pipeline atual — leads com histórico NUNCA recebem abertura 01/02/03.
 */

const {
  VESTO_USER_ID,
  phoneMatchesBlocked,
  normalizePhone,
  HUMAN_TAG,
  EXCLUDED_STAGES,
  PIPELINE_MAX_PER_DAY,
  PIPELINE_WINDOW_START,
  PIPELINE_WINDOW_END,
  PIPELINE_GAP_MS,
} = require("./crmAiSdrConfig")

const AUTO_EXCLUDE_STAGES = new Set(
  [
    "fechado",
    "agendado",
    "consultoria (downsell)",
    "consultoria",
    "reunião realizada",
    "reuniao realizada",
    "descarte",
  ].map((s) => s.toLowerCase()),
)

const BOT_SOURCES = new Set(["sdr", "ai_sdr", "ai", "flow"])

function priorityScore(row) {
  let s = 0
  const stage = String(row.stage || "").toLowerCase()
  if (stage === "qualificado" || row.action === "pedir_ligacao") s += 1000
  if (stage === "agendando" || row.action === "pedir_ligacao_ou_aguardar_raul") s += 900
  if (row.lastMessageFrom === "lead") s += 500
  if (row.hasRespondedTag) s += 200
  if (row.lastMessageAt) s += Math.min(100, Date.now() - new Date(row.lastMessageAt).getTime() < 0 ? 0 : 100)
  // mais recente = maior
  if (row.lastMessageAt) s += new Date(row.lastMessageAt).getTime() / 1e12
  return s
}

function buildRetakeMessage(lastLeadText, lastOursText, stage, action) {
  const leadBit = String(lastLeadText || "").trim().replace(/\s+/g, " ").slice(0, 140)
  const oursBit = String(lastOursText || "").trim().replace(/\s+/g, " ").slice(0, 100)

  if (action === "pedir_ligacao" || action === "pedir_ligacao_ou_aguardar_raul") {
    return `Pelo que você me contou, faz muito sentido a gente conversar 🙌

Podemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?`
  }

  if (action === "reabordagem") {
    return `Oii! Vi que a gente não chegou a avançar aqui 🙂

Me fala teu nome e o @ da empresa que eu já te explico como a Vesto trabalha com marcas de moda?`
  }

  if (action === "follow_up" || action === "retomar_qualificacao") {
    if (leadBit) {
      return `Oii! Voltando no que você falou (“${leadBit}${leadBit.length >= 140 ? "…" : ""}”) — onde a gente parou: ainda falta eu te entender melhor pra ver se faz sentido.

Me confirma: vocês vendem mais no atacado ou no varejo?`
    }
    if (oursBit) {
      return `Oii! Fiquei no aguardo da tua resposta sobre isso 🙂

${oursBit.length > 40 ? "Ainda faz sentido a gente continuar?" : "Me conta: atacado ou varejo?"}`
    }
    return `Oii! Retomando nossa conversa 🙂

Me fala teu nome e o @ da empresa pra eu olhar o perfil e seguir do ponto certo?`
  }

  return `Oii! Retomando por aqui 🙂 Me fala teu nome e o @ da empresa?`
}

function decideAction(conversation, tags, lastMsg, ctx) {
  const stage = String(conversation.kanbanStage?.name || "").toLowerCase()
  const tagSet = new Set(tags.map((t) => t.toLowerCase()))

  if (phoneMatchesBlocked(conversation.remoteJid) || phoneMatchesBlocked(conversation.contact?.phone)) {
    return { action: "nada", reason: "blocked_phone" }
  }
  if (AUTO_EXCLUDE_STAGES.has(stage)) {
    return { action: "nada", reason: "excluded_stage" }
  }
  if (tagSet.has("base antiga") || tagSet.has("lista/broadcast") || tagSet.has("auto-resposta")) {
    return { action: "nada", reason: "excluded_tag" }
  }

  if (lastMsg?.fromMe && lastMsg.source && !BOT_SOURCES.has(String(lastMsg.source))) {
    const age = Date.now() - new Date(lastMsg.timestamp || lastMsg.createdAt).getTime()
    if (age < 24 * 3600_000) return { action: "nada", reason: "leo_replied_24h" }
  }

  if (lastMsg && !lastMsg.fromMe) {
    const age = Date.now() - new Date(lastMsg.timestamp || lastMsg.createdAt).getTime()
    if (age < 3600_000) return { action: "nada", reason: "lead_waiting_under_1h" }
  }

  if (tagSet.has("passado pro raul") || stage === "agendando") {
    return { action: "pedir_ligacao_ou_aguardar_raul", reason: "ja_qualificado" }
  }
  if (tagSet.has("qualificado") || stage === "qualificado") {
    return { action: "pedir_ligacao", reason: "qualificado" }
  }

  // Histórico: nunca abertura 01/02/03
  if (ctx.hasLeadReply) {
    return { action: "retomar_qualificacao", reason: "ja_conversou" }
  }
  if (ctx.hasOurOutbound && !ctx.hasLeadReply) {
    return { action: "reabordagem", reason: "sem_resposta_boas_vindas" }
  }
  if (lastMsg?.fromMe) {
    return { action: "follow_up", reason: "sumiu_apos_resposta" }
  }
  // Sem histórico real de conversa (quase impossível no pipeline) — ainda assim NÃO usa abertura fixa
  return { action: "reabordagem", reason: "pipeline_sem_abertura" }
}

async function runPipelineDryRun(prisma, { userId = VESTO_USER_ID, limit = 300 } = {}) {
  const conversations = await prisma.crmConversation.findMany({
    where: {
      userId,
      lastMessageAt: { not: null },
      contact: { archived: false, isLid: false },
      kanbanStage: {
        name: {
          in: ["Novo", "Qualificando", "Qualificado", "Agendando", "Não agora", "Recuperar"],
        },
      },
    },
    include: {
      contact: { include: { tags: { include: { tag: true } } } },
      kanbanStage: true,
    },
    orderBy: { lastMessageAt: "desc" },
    take: limit,
  })

  const ids = conversations.map((c) => c.id)
  const lastMsgs = ids.length
    ? await prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("conversationId") "conversationId", "fromMe", body, source, timestamp, "createdAt"
         FROM "CrmMessage"
         WHERE "conversationId" = ANY($1::text[])
         ORDER BY "conversationId", timestamp DESC`,
        ids,
      ).catch(async () => {
        const map = new Map()
        for (const id of ids.slice(0, 100)) {
          const m = await prisma.crmMessage.findFirst({
            where: { conversationId: id },
            orderBy: { timestamp: "desc" },
            select: {
              conversationId: true,
              fromMe: true,
              body: true,
              source: true,
              timestamp: true,
              createdAt: true,
            },
          })
          if (m) map.set(id, m)
        }
        return [...map.values()]
      })
    : []
  const lastByConvo = new Map((lastMsgs || []).map((m) => [m.conversationId, m]))

  // Contagens inbound/outbound por conversa (amostra)
  const stats = ids.length
    ? await prisma.$queryRawUnsafe(
        `SELECT "conversationId",
            SUM(CASE WHEN "fromMe" = false THEN 1 ELSE 0 END)::int AS lead_n,
            SUM(CASE WHEN "fromMe" = true THEN 1 ELSE 0 END)::int AS our_n
         FROM "CrmMessage"
         WHERE "conversationId" = ANY($1::text[])
         GROUP BY "conversationId"`,
        ids,
      ).catch(() => [])
    : []
  const statsBy = new Map((stats || []).map((s) => [s.conversationId, s]))

  // Última msg do lead e última nossa (batch raw — evita N+1)
  const lastLeadBy = new Map()
  const lastOursBy = new Map()
  if (ids.length) {
    try {
      const leadRows = await prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("conversationId") "conversationId", body, timestamp
         FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[]) AND "fromMe" = false
         ORDER BY "conversationId", timestamp DESC`,
        ids,
      )
      for (const r of leadRows || []) lastLeadBy.set(r.conversationId, r)
      const oursRows = await prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("conversationId") "conversationId", body, timestamp, source
         FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[]) AND "fromMe" = true
         ORDER BY "conversationId", timestamp DESC`,
        ids,
      )
      for (const r of oursRows || []) lastOursBy.set(r.conversationId, r)
    } catch {
      /* stats + lastMsg bastam como fallback */
    }
  }

  const rows = []
  const candidates = []
  const excluded = []

  for (const c of conversations) {
    const phone = normalizePhone(c.contact?.phone || c.remoteJid)
    if (!phone || phone.length < 12 || phone.length > 13) continue

    const tags = (c.contact?.tags || []).map((t) => t.tag?.name || "").filter(Boolean)
    const lastMsg = lastByConvo.get(c.id) || null
    const st = statsBy.get(c.id) || {}
    const hasLeadReply = Number(st.lead_n || 0) > 0 || Boolean(lastLeadBy.get(c.id))
    const hasOurOutbound = Number(st.our_n || 0) > 0 || Boolean(lastOursBy.get(c.id))

    const decision = decideAction(c, tags, lastMsg, { hasLeadReply, hasOurOutbound })
    const firstMessage =
      decision.action === "nada"
        ? null
        : buildRetakeMessage(
            lastLeadBy.get(c.id)?.body,
            lastOursBy.get(c.id)?.body,
            c.kanbanStage?.name,
            decision.action,
          )

    const row = {
      conversationId: c.id,
      name: c.contact?.name || c.contact?.pushName || "—",
      phone,
      stage: c.kanbanStage?.name || "—",
      tags,
      hasHumanTag: tags.some((t) => t.toLowerCase() === HUMAN_TAG.toLowerCase()),
      hasRespondedTag: tags.some((t) => t.toLowerCase() === "respondeu"),
      lastMessageFrom: lastMsg ? (lastMsg.fromMe ? "nos" : "lead") : null,
      lastMessageAt: lastMsg?.timestamp || lastMsg?.createdAt || c.lastMessageAt || null,
      lastMessagePreview: String(lastMsg?.body || c.lastMessagePreview || "").slice(0, 160),
      lastContactLabel: (() => {
        const at = lastMsg?.timestamp || lastMsg?.createdAt || c.lastMessageAt
        if (!at) return "—"
        const who = lastMsg ? (lastMsg.fromMe ? "nós" : "lead") : "?"
        const when = new Date(at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })
        return `${who} · ${when}`
      })(),
      action: decision.action,
      reason: decision.reason,
      firstMessage,
    }

    rows.push(row)
    if (decision.action === "nada") excluded.push(row)
    else candidates.push(row)
  }

  candidates.sort((a, b) => priorityScore(b) - priorityScore(a))

  return {
    generatedAt: new Date().toISOString(),
    userId,
    total: rows.length,
    candidates: candidates.length,
    excluded: excluded.length,
    pipelineRules: {
      maxPerDay: PIPELINE_MAX_PER_DAY,
      window: `${PIPELINE_WINDOW_START}h–${PIPELINE_WINDOW_END}h SP`,
      gapMs: PIPELINE_GAP_MS,
      noOpeningOnHistory: true,
    },
    note:
      "Dry-run. Sem abertura 01/02/03 em leads com histórico. Não remover ATENDIMENTO HUMANO sem OK do Leo. Lotes: máx 20/dia, 45s+, 09–20.",
    candidatesList: candidates,
    excludedList: excluded.slice(0, 80),
  }
}

function toMarkdownTable(candidates, { limit = 80 } = {}) {
  const lines = [
    "| # | Nome | Telefone | Etapa | Último contato | Ação | Primeira mensagem |",
    "|---|------|----------|-------|----------------|------|-------------------|",
  ]
  candidates.slice(0, limit).forEach((r, i) => {
    const msg = String(r.firstMessage || "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, "<br>")
    const name = String(r.name || "—").replace(/\|/g, "\\|")
    lines.push(
      `| ${i + 1} | ${name}${r.hasHumanTag ? " 👤" : ""} | ${r.phone} | ${r.stage} | ${r.lastContactLabel} | ${r.action} | ${msg} |`,
    )
  })
  return lines.join("\n")
}

module.exports = {
  runPipelineDryRun,
  decideAction,
  buildRetakeMessage,
  toMarkdownTable,
  AUTO_EXCLUDE_STAGES,
  EXCLUDED_STAGES,
}

/**
 * Dry-run do pipeline atual (seção 11) — não envia nada.
 */

const {
  VESTO_USER_ID,
  phoneMatchesBlocked,
  normalizePhone,
  HUMAN_TAG,
  EXCLUDED_STAGES,
} = require("./crmAiSdrConfig")
/* opening helpers unused in fast dry-run path */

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

function stageLooksNew(conversation) {
  const s = String(conversation.kanbanStage?.name || "").toLowerCase()
  return s === "novo" || s === "qualificando"
}

function decideAction(conversation, tags, lastMsg, opening) {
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

  // Leo respondeu nas últimas 24h
  if (lastMsg?.fromMe && lastMsg.source && !["sdr", "ai_sdr", "ai", "flow"].includes(lastMsg.source)) {
    const age = Date.now() - new Date(lastMsg.timestamp || lastMsg.createdAt).getTime()
    if (age < 24 * 3600_000) return { action: "nada", reason: "leo_replied_24h" }
  }

  // Lead mandou há <1h sem resposta nossa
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
  if (opening?.phase === "need_01_02") {
    return { action: "abertura_01_02", reason: "novo" }
  }
  if (opening?.phase === "need_at_reinforce") {
    return { action: "reforcar_@", reason: "nome_sem_ig" }
  }
  if (opening?.phase === "need_03") {
    return { action: "msg_03_qualificar", reason: "tem_ig" }
  }
  if (lastMsg?.fromMe) {
    return { action: "follow_up", reason: "sumiu_apos_resposta" }
  }
  return { action: "retomar_qualificacao", reason: "pipeline" }
}

async function runPipelineDryRun(prisma, { userId = VESTO_USER_ID, limit = 300 } = {}) {
  const conversations = await prisma.crmConversation.findMany({
    where: {
      userId,
      lastMessageAt: { not: null },
      contact: { archived: false, isLid: false },
      kanbanStage: {
        name: {
          in: [
            "Novo",
            "Qualificando",
            "Qualificado",
            "Agendando",
            "Não agora",
            "Recuperar",
          ],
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
        // fallback sem raw
        const map = new Map()
        for (const id of ids.slice(0, 80)) {
          const m = await prisma.crmMessage.findFirst({
            where: { conversationId: id },
            orderBy: { timestamp: "desc" },
            select: { conversationId: true, fromMe: true, body: true, source: true, timestamp: true, createdAt: true },
          })
          if (m) map.set(id, m)
        }
        return [...map.values()]
      })
    : []
  const lastByConvo = new Map(
    (lastMsgs || []).map((m) => [m.conversationId, m]),
  )

  const rows = []
  const candidates = []
  const excluded = []

  for (const c of conversations) {
    const phone = normalizePhone(c.contact?.phone || c.remoteJid)
    // Descarta LID / IDs sem telefone BR útil
    if (!phone || phone.length < 12 || phone.length > 13) {
      continue
    }
    const tags = (c.contact?.tags || []).map((t) => t.tag?.name || "").filter(Boolean)
    const lastMsg = lastByConvo.get(c.id) || null
    // Heurística leve de abertura (sem varrer 40 msgs)
    const opening = {
      phase: tags.some((t) => /qualificado|passado pro raul/i.test(t))
        ? "done"
        : stageLooksNew(c) && !(c.lastMessagePreview || "").includes("fundador da VESTO")
          ? "need_01_02"
          : "done",
    }
    const decision = decideAction(c, tags, lastMsg, opening)
    let firstMessage = null
    if (!["nada"].includes(decision.action)) {
      if (decision.action === "abertura_01_02") {
        firstMessage = "Prazer, aqui é o Leonardo, fundador da VESTO 🤝…"
      } else if (decision.action === "pedir_ligacao" || decision.action === "pedir_ligacao_ou_aguardar_raul") {
        firstMessage =
          "Pelo que você me contou, faz muito sentido a gente conversar 🙌\n\nPodemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?"
      } else if (decision.action === "follow_up") {
        firstMessage = "(FU gerado pelo modelo com contexto do lead)"
      } else if (decision.action === "retomar_qualificacao" || decision.action === "msg_03_qualificar" || decision.action === "reforcar_@") {
        firstMessage = "(retomar do ponto — gerado pelo modelo / roteiro)"
      }
    }

    const row = {
      conversationId: c.id,
      name: c.contact?.name || "—",
      phone: normalizePhone(c.contact?.phone || c.remoteJid),
      stage: c.kanbanStage?.name || "—",
      tags,
      hasHumanTag: tags.some((t) => t.toLowerCase() === HUMAN_TAG.toLowerCase()),
      lastMessageFrom: lastMsg ? (lastMsg.fromMe ? "nos" : "lead") : null,
      lastMessageAt: lastMsg?.timestamp || lastMsg?.createdAt || null,
      lastMessagePreview: String(lastMsg?.body || "").slice(0, 120),
      action: decision.action,
      reason: decision.reason,
      firstMessage: firstMessage ? String(firstMessage).slice(0, 400) : null,
    }

    rows.push(row)
    if (decision.action === "nada") excluded.push(row)
    else candidates.push(row)
  }

  return {
    generatedAt: new Date().toISOString(),
    userId,
    total: rows.length,
    candidates: candidates.length,
    excluded: excluded.length,
    note:
      "Dry-run. Remover ATENDIMENTO HUMANO só após OK do Leo nos candidates. 1º contato proativo 08–23 + gap 45s.",
    candidatesList: candidates,
    excludedList: excluded.slice(0, 100),
  }
}

module.exports = { runPipelineDryRun, decideAction, AUTO_EXCLUDE_STAGES, EXCLUDED_STAGES }

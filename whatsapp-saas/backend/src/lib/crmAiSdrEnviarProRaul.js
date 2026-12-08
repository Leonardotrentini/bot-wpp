/**
 * Tag MANUAL "ENVIAR PRO RAUL" (Leo aplica; SDR nunca aplica).
 * = lead NÃO confirmou / não respondeu o pedido de ligação.
 * Monta pacote completo + SCRIPT DA LIGAÇÃO, envia ao Raul,
 * NÃO avisa o lead, NÃO aplica PASSADO PRO RAUL.
 * Idempotente via customFields.raul_enviado_em (só reenvia se tag removida e reaplicada).
 */
const {
  ENVIAR_PRO_RAUL_TAG_ID,
  ENVIAR_PRO_RAUL_TAG_NAME,
  VESTO_USER_ID,
  isVestoOfficialUser,
} = require("./crmAiSdrConfig")
const { formatRaulPackage, sendRaulPackage } = require("./crmAiSdrRaul")
const { appendSdrNote } = require("./crmAiSdrNotes")
const { trackEvent } = require("./crmAiSdrLearning")
const { offerFreeSlots } = require("./crmAiGoogleCalendar")
const { callSdrModel, FALLBACK_MODEL, anthropicConfigured } = require("./crmAiAnthropic")

function parseCf(v) {
  try {
    return typeof v === "string" ? JSON.parse(v || "{}") : { ...(v || {}) }
  } catch {
    return {}
  }
}

function isEnviarProRaulTag(tagId, tagName) {
  if (tagId && String(tagId) === ENVIAR_PRO_RAUL_TAG_ID) return true
  const n = String(tagName || "").trim().toLowerCase()
  return n === ENVIAR_PRO_RAUL_TAG_NAME.toLowerCase() || n === "enviar pro raul"
}

async function buildManualRaulPackage(prisma, conversation) {
  const contact = await prisma.crmContact.findUnique({
    where: { id: conversation.contactId },
  })
  const cf = parseCf(contact?.customFields)
  const msgs = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { timestamp: "asc" },
    take: 80,
    select: { body: true, fromMe: true, type: true },
  })
  const leadLines = msgs.filter((m) => !m.fromMe).map((m) => String(m.body || "").trim()).filter(Boolean)
  const ourLines = msgs.filter((m) => m.fromMe).map((m) => String(m.body || "").trim()).filter(Boolean)
  const notes = String(contact?.notes || "").slice(-2000)

  let freeSlots = []
  try {
    const slots = await offerFreeSlots(prisma, { count: 2, conversationId: conversation.id })
    freeSlots = (slots?.slots || slots?.offers || []).map((s) => s.labelSp || s.label || s.startAt).slice(0, 2)
  } catch {
    freeSlots = []
  }

  let scriptText = null
  let points = null
  let quotePain = null
  let quotePrice = null
  let operationSummary = null
  let trafficLine
  let teamLine
  let revenueLine = cf.faturamento_mensal
    ? `R$ ${Number(cf.faturamento_mensal).toLocaleString("pt-BR")}/mês${cf.faturamento_fonte ? ` — lead: "${cf.faturamento_fonte}"` : ""}`
    : null
  let igSummary = cf.instagram ? `@${String(cf.instagram).replace(/^@/, "")}` : null

  if (anthropicConfigured()) {
    try {
      const TOOL = {
        type: "function",
        function: {
          name: "montar_pacote_raul",
          description: "Monta briefing + SCRIPT DA LIGAÇÃO para o Raul (lead NÃO confirmou a call).",
          parameters: {
            type: "object",
            properties: {
              operationSummary: { type: "string" },
              revenueLine: {
                type: "string",
                description: 'Inclua o TRECHO EXATO do lead entre aspas se houver número',
              },
              trafficLine: { type: "string" },
              teamLine: { type: "string" },
              igSummary: { type: "string" },
              pontosFortes: { type: "string" },
              quotePain: { type: "string" },
              quotePrice: { type: "string" },
              scriptText: {
                type: "string",
                description:
                  "SCRIPT DA LIGAÇÃO pronto pra ler: 1) abertura (por que está ligando — Leo pediu, lead não confirmou) 2) potencial 3) autoridade curta 4) alinhamento/perguntas 5) oferta de 2 horários 6) objeção provável + resposta. Só fatos da conversa.",
              },
            },
            required: ["scriptText", "quotePain"],
          },
        },
      }
      const res = await callSdrModel({
        model: FALLBACK_MODEL,
        systemBlocks: [
          {
            type: "text",
            text: `Você monta o briefing do Raul (Closer) da Vesto.
CONTEXTO: o Leo aplicou ENVIAR PRO RAUL porque o lead NÃO confirmou / não respondeu o pedido de ligação.
NÃO diga que o lead confirmou a call. O script deve aquecer e retomar, não assumir aceite.
Use SÓ fatos da conversa/notas/campos. Faturamento: cite o trecho EXATO do lead.
Chame montar_pacote_raul.`,
          },
        ],
        messages: [
          {
            role: "user",
            content: `Contato: ${contact?.name || "—"}\nIG: ${cf.instagram || "—"}\nCampos: ${JSON.stringify(cf).slice(0, 800)}\nNotas: ${notes}\n\nLEAD:\n${leadLines.slice(-40).join("\n").slice(0, 6000)}\n\nNÓS:\n${ourLines.slice(-20).join("\n").slice(0, 3000)}`,
          },
        ],
        tools: [TOOL],
        toolChoice: { type: "auto" },
        maxTokens: 1400,
      })
      const call = (res.toolCalls || []).find((c) => c.function?.name === "montar_pacote_raul")
      if (call) {
        const raw = JSON.parse(call.function.arguments || "{}")
        operationSummary = raw.operationSummary
        if (raw.revenueLine) revenueLine = raw.revenueLine
        if (raw.igSummary) igSummary = raw.igSummary
        points = raw.pontosFortes
        quotePain = raw.quotePain
        quotePrice = raw.quotePrice
        scriptText = raw.scriptText
        trafficLine = raw.trafficLine
        teamLine = raw.teamLine
      }
    } catch (err) {
      console.warn("[enviar-pro-raul] llm:", err?.message || err)
    }
  }

  const packageText = formatRaulPackage({
    mode: "manual_sem_confirmacao",
    leadName: contact?.name || contact?.pushName || "Lead",
    company: "",
    phone: contact?.phone || conversation.remoteJid,
    instagram: cf.instagram || null,
    conversationId: conversation.id,
    operationLines: [
      ...(String(operationSummary || "")
        .split(/[;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)),
      ...(points ? [`Pontos fortes: ${points}`] : []),
    ],
    revenueLine: revenueLine || "—",
    trafficLine: trafficLine || null,
    teamLine: teamLine || null,
    igLines: String(igSummary || "")
      .split(/[;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean),
    quotePain: quotePain || leadLines.slice(-1)[0] || "—",
    quotePrice: quotePrice || "— (não respondeu / não viu)",
    freeSlots,
    scriptText:
      scriptText ||
      "Lead indicado manualmente pelo Leo — NÃO confirmou a ligação. Abra lembrando o contexto, reaqueça, tire dúvidas e ofereça 2 horários para a call de diagnóstico.",
  })

  return { packageText, freeSlots, contact, cf }
}

/**
 * Handler ao aplicar a tag. Idempotente.
 */
async function handleEnviarProRaulTag(deps, { conversation, tagId, tagName }) {
  if (!isEnviarProRaulTag(tagId, tagName)) return { skipped: true, reason: "not_tag" }
  const { prisma } = deps
  if (!isVestoOfficialUser(conversation?.userId) && String(conversation?.userId) !== String(VESTO_USER_ID)) {
    return { skipped: true, reason: "not_vesto" }
  }
  if (!conversation.contactId) return { skipped: true, reason: "no_contact" }

  const contact = await prisma.crmContact.findUnique({ where: { id: conversation.contactId } })
  const cf = parseCf(contact?.customFields)
  if (cf.raul_enviado_em) {
    return { skipped: true, reason: "already_sent", at: cf.raul_enviado_em }
  }

  const built = await buildManualRaulPackage(prisma, conversation)
  const sent = await sendRaulPackage(deps, {
    conversation,
    packageText: built.packageText,
    tagPassado: false,
    mode: "manual_sem_confirmacao",
  })
  if (!sent?.ok) return { ok: false, error: sent?.error || "send_failed" }

  const { ensureStage } = require("./crmAiSdrTools")
  const stage = await ensureStage(prisma, conversation.userId, "Agendando")
  await prisma.crmConversation.update({
    where: { id: conversation.id },
    data: { kanbanStageId: stage.id },
  })

  const hhmm = new Date().toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
  cf.raul_enviado_em = new Date().toISOString()
  cf.raul_enviado_modo = "manual_sem_confirmacao"
  await prisma.crmContact.update({
    where: { id: conversation.contactId },
    data: { customFields: cf },
  })
  await appendSdrNote(prisma, {
    contactId: conversation.contactId,
    note: `Enviado ao Raul (manual — lead NÃO confirmou) em ${hhmm}`,
  })
  await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: "raul_manual_send",
    payload: {
      tagId: tagId || ENVIAR_PRO_RAUL_TAG_ID,
      slots: built.freeSlots,
      mode: "manual_sem_confirmacao",
      packageText: String(built.packageText || "").slice(0, 8000),
    },
  })

  return { ok: true, to: sent.to, packageText: built.packageText, slots: built.freeSlots }
}

/** Ao remover a tag, limpa raul_enviado_em para permitir reenvio. */
async function handleEnviarProRaulTagRemoved(deps, { conversation, tagId, tagName }) {
  if (!isEnviarProRaulTag(tagId, tagName)) return { skipped: true }
  if (!conversation?.contactId) return { skipped: true }
  const { prisma } = deps
  const contact = await prisma.crmContact.findUnique({ where: { id: conversation.contactId } })
  const cf = parseCf(contact?.customFields)
  if (!cf.raul_enviado_em) return { skipped: true, reason: "no_flag" }
  delete cf.raul_enviado_em
  delete cf.raul_enviado_modo
  await prisma.crmContact.update({ where: { id: conversation.contactId }, data: { customFields: cf } })
  return { ok: true, cleared: true }
}

module.exports = {
  ENVIAR_PRO_RAUL_TAG_ID,
  isEnviarProRaulTag,
  handleEnviarProRaulTag,
  handleEnviarProRaulTagRemoved,
  buildManualRaulPackage,
}

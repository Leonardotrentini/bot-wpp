/**
 * Pacote + parser de respostas do Raul (SDR v2).
 */

const {
  RAUL_PHONE,
  LEO_ALERT_PHONE,
  VESTO_USER_ID,
  conversationCrmUrl,
  isWithinRaulCallHours,
  normalizePhone,
} = require("./crmAiSdrConfig")
const { appendSdrNote } = require("./crmAiSdrNotes")
const { trackEvent } = require("./crmAiSdrLearning")

/** Número do Raul em vigor (painel do SDR; padrão = env AI_SDR_RAUL_PHONE). */
function raulPhone() {
  return String(require("./crmAiSdrSettings").get()["raul.telefone"] || RAUL_PHONE).replace(/\D/g, "")
}

/**
 * @param {object} opts
 * @param {'confirmado'|'manual_sem_confirmacao'} [opts.mode='confirmado']
 *   confirmado = PASSADO PRO RAUL (lead aceitou)
 *   manual_sem_confirmacao = ENVIAR PRO RAUL (Leo mandou; lead NÃO confirmou)
 */
/** Tag/etapa bloqueada aplicada pelo fluxo do Raul → cancela FU pendente desta conversa. */
async function cancelFuIfBlocked(prisma, conversationId) {
  if (!conversationId) return
  await require("./crmAiSdrFollowUp")
    .cancelFollowUpsIfBlocked(prisma, { conversationId })
    .catch((err) => console.warn("[ai-sdr] cancelar FU (Raul):", err?.message || err))
}

function formatRaulPackage({
  leadName,
  company,
  phone,
  instagram,
  conversationId,
  operationLines = [],
  revenueLine,
  trafficLine,
  teamLine,
  igLines = [],
  quotePain,
  quotePrice,
  freeSlots = [],
  scriptText,
  urgenciaAmanha = false,
  mode = "confirmado",
}) {
  const st = require("./crmAiSdrSettings")
  const cfgNow = st.get()
  const wa = phone ? `wa.me/${normalizePhone(phone)}` : "—"
  const ig = instagram ? `instagram.com/${String(instagram).replace(/^@/, "")}` : "—"
  const crm = conversationId ? conversationCrmUrl(conversationId) : "—"
  const isManual = mode === "manual_sem_confirmacao"
  let header
  if (isManual) {
    header =
      "🟡 *ENVIAR PRO RAUL (manual) — lead NÃO confirmou / não respondeu o pedido de ligação*\nLeo mandou o contato pra você ligar e retomar."
  } else if (urgenciaAmanha) {
    header = cfgNow["raul.cabecalhoAmanha"]
  } else {
    header = cfgNow["raul.cabecalhoAgora"]
  }

  const slots =
    freeSlots.length > 0
      ? freeSlots.map((s) => `• ${s}`).join("\n")
      : "• (consultar agenda do Leo)"

  const objetivo = isManual
    ? "Retomar o lead (não confirmou), aquecer e agendar a call de diagnóstico com o Leo"
    : "Agendar a call de diagnóstico com o Leo (lead já topou a ligação)"

  const template = isManual ? cfgNow["raul.pacoteManual"] : cfgNow["raul.pacoteConfirmado"]
  return st.render(template, {
    cabecalho: header,
    nome: leadName || "Lead",
    empresa: company ? `, da ${company}` : "",
    whatsapp: wa,
    instagram: ig,
    crm,
    operacao: operationLines.map((l) => `• ${l}`).join("\n") || "• —",
    faturamento: revenueLine || "—",
    trafego: trafficLine || "—",
    equipe: teamLine || "—",
    igLinhas: igLines.map((l) => `• ${l}`).join("\n") || "• —",
    dorDoLead: String(quotePain || "—").slice(0, 280),
    reacaoPreco: String(quotePrice || "—").slice(0, 180),
    objetivo,
    horarios: slots,
    script: String(scriptText || "—").slice(0, 2800),
  })
}


/**
 * Envia pacote ao Raul pela instância Vesto (ou número de teste via AI_SDR_RAUL_PHONE).
 */
async function sendRaulPackage(deps, { conversation, packageText, tagPassado = true, mode = "confirmado" }) {
  const { prisma, sendText } = deps
  const { ensureWhatsAppConnected } = require("./whatsappConnection")
  const { ensureTag } = require("./crmAiSdrTools")

  const conn = await ensureWhatsAppConnected(prisma, conversation.userId)
  if (!conn) return { ok: false, error: "WhatsApp não conectado" }
  if (typeof sendText !== "function") return { ok: false, error: "sendText indisponível" }

  const RAUL_PHONE = raulPhone()
  const to = `${RAUL_PHONE}@s.whatsapp.net`
  await sendText(conn.instanceName, to, packageText)

  if (tagPassado && conversation.contactId) {
    const tag = await ensureTag(prisma, conversation.userId, "PASSADO PRO RAUL")
    try {
      await prisma.crmContactTag.create({
        data: { contactId: conversation.contactId, tagId: tag.id },
      })
    } catch (err) {
      if (err?.code !== "P2002") throw err
    }
    await cancelFuIfBlocked(prisma, conversation.id)
    await appendSdrNote(prisma, {
      contactId: conversation.contactId,
      note: `Pacote enviado ao Raul (${RAUL_PHONE}) — lead confirmou (PASSADO PRO RAUL)`,
    })
  }

  await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: "raul_package_sent",
    payload: {
      to: RAUL_PHONE,
      withinHours: isWithinRaulCallHours(),
      mode,
      packageText: String(packageText || "").slice(0, 8000),
    },
  })

  return { ok: true, to: RAUL_PHONE }
}

/**
 * Parser de resposta do Raul (texto livre).
 * @returns {{ action: string, when?: string, leadHint?: string, reason?: string }|null}
 */
function parseRaulReply(text) {
  const raw = String(text || "").trim()
  if (!raw) return null
  const upper = raw.toUpperCase()

  const weekdays = /^(seg|ter|qua|qui|sex|s[aá]b|dom|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|hoje|amanh[aã])/i
  const leadHintMatch = raw.match(
    /\b(AGENDADO|RETORNAR|NÃO ATENDEU|NAO ATENDEU|PERDIDO)\s+([A-Za-zÀ-ÿ][\wÀ-ÿ.]{1,30})(?:\s|$)/i,
  )
  let leadHint = leadHintMatch ? String(leadHintMatch[2] || "").trim() : null
  if (leadHint && (weekdays.test(leadHint) || /^\d/.test(leadHint))) leadHint = null

  if (/^AGENDADO\b/i.test(raw) || /\bAGENDADO\b/i.test(upper)) {
    let when = raw.replace(/^.*?\bAGENDADO\b\s*/i, "").trim()
    if (leadHint && when.toLowerCase().startsWith(leadHint.toLowerCase())) {
      when = when.slice(leadHint.length).trim()
    }
    return { action: "AGENDADO", when: when || null, leadHint }
  }
  if (/^RETORNAR\b/i.test(raw) || upper.startsWith("RETORNAR")) {
    let when = raw.replace(/^.*?\bRETORNAR\b\s*/i, "").trim()
    if (leadHint && when.toLowerCase().startsWith(leadHint.toLowerCase())) {
      when = when.slice(leadHint.length).trim()
    }
    return { action: "RETORNAR", when: when || null, leadHint }
  }
  if (/N[ÃA]O\s*ATENDEU/i.test(raw)) {
    return { action: "NAO_ATENDEU", leadHint }
  }
  if (/^PERDIDO\b/i.test(raw) || upper.startsWith("PERDIDO")) {
    let reason = raw.replace(/^.*?\bPERDIDO\b\s*/i, "").trim()
    if (leadHint && reason.toLowerCase().startsWith(leadHint.toLowerCase())) {
      reason = reason.slice(leadHint.length).trim()
    }
    return { action: "PERDIDO", reason: reason || null, leadHint }
  }
  return null
}

function isRaulInbound(message, conversation) {
  if (message?.fromMe) return false
  const candidates = [
    conversation?.remoteJid,
    conversation?.contact?.remoteJid,
    conversation?.contact?.phone,
  ]
  const RAUL_PHONE = raulPhone()
  for (const raw of candidates) {
    const phone = normalizePhone(raw)
    if (phone && (phone === RAUL_PHONE || phone.endsWith(RAUL_PHONE.slice(-10)) || RAUL_PHONE.endsWith(phone.slice(-10)))) {
      return true
    }
  }
  return false
}

async function resolveLeadFromRaul(prisma, parsed) {
  let leadConvo = null
  if (parsed.leadHint) {
    leadConvo = await prisma.crmConversation.findFirst({
      where: {
        userId: VESTO_USER_ID,
        contact: { name: { contains: parsed.leadHint, mode: "insensitive" } },
      },
      include: { contact: true, kanbanStage: true },
      orderBy: { lastMessageAt: "desc" },
    })
  }
  if (!leadConvo) {
    const tag = await prisma.crmTag.findFirst({
      where: { userId: VESTO_USER_ID, name: { equals: "PASSADO PRO RAUL", mode: "insensitive" } },
    })
    if (tag) {
      const links = await prisma.crmContactTag.findMany({
        where: { tagId: tag.id },
        orderBy: { createdAt: "desc" },
        take: 8,
      })
      if (links.length > 1 && !parsed.leadHint) {
        return { ambiguous: true, count: links.length }
      }
      if (links[0]?.contactId) {
        leadConvo = await prisma.crmConversation.findFirst({
          where: { contactId: links[0].contactId, userId: VESTO_USER_ID },
          include: { contact: true },
          orderBy: { lastMessageAt: "desc" },
        })
      }
    }
  }
  return { leadConvo }
}

/**
 * Processa inbound do Raul e atualiza CRM do lead em aberto.
 */
async function handleRaulInbound(deps, { conversation, message }) {
  if (!isRaulInbound(message, conversation)) return { handled: false }
  if (String(conversation.userId) !== String(VESTO_USER_ID)) return { handled: false }

  const parsed = parseRaulReply(message.body)
  if (!parsed) return { handled: false, reason: "unparsed" }

  const { prisma, sendText } = deps
  const resolved = await resolveLeadFromRaul(prisma, parsed)
  if (resolved.ambiguous) {
    if (typeof sendText === "function") {
      try {
        const { ensureWhatsAppConnected } = require("./whatsappConnection")
        const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
        if (conn) {
          await sendText(
            conn.instanceName,
            conversation.remoteJid,
            "Qual lead? Responde ex.: AGENDADO Patrícia terça 10h30",
          )
        }
      } catch {
        /* ignore */
      }
    }
    return { handled: true, needsClarify: true, parsed }
  }

  const leadConvo = resolved.leadConvo
  if (!leadConvo) {
    return { handled: true, needsClarify: true, parsed }
  }

  const { ensureTag, ensureStage, resolveStageBetween } = require("./crmAiSdrTools")
  const humanPending = require("./humanPending")
  const PROMESSAS = ["raul", "agenda", "fora_da_agenda"]

  if (parsed.action === "AGENDADO") {
    const stage = await resolveStageBetween(prisma, VESTO_USER_ID)
    await prisma.crmConversation.update({
      where: { id: leadConvo.id },
      data: { kanbanStageId: stage.id },
    })

    let meetLink = null
    let eventId = null
    try {
      const { parseSpRelativeWhen } = require("./crmAiSdrWhen")
      const { createCallEvent, calendarConfigured } = require("./crmAiGoogleCalendar")
      const when = parseSpRelativeWhen(parsed.when || "")
      if (when && (await calendarConfigured())) {
        const company = leadConvo.contact?.name || "Lead"
        const created = await createCallEvent({
          title: `Call Vesto — ${company}`,
          startAt: when.startAt,
          endAt: when.endAt,
          description: `Agendado via Raul. CRM ${conversationCrmUrl(leadConvo.id)}\nQuando: ${parsed.when || ""}`,
          prisma,
        })
        meetLink = created.meetLink
        eventId = created.eventId
        if (prisma.crmAiSdrState) {
          await prisma.crmAiSdrState.upsert({
            where: { conversationId: leadConvo.id },
            create: {
              conversationId: leadConvo.id,
              userId: VESTO_USER_ID,
              calendarEventId: eventId,
              meetLink,
            },
            update: { calendarEventId: eventId, meetLink },
          })
        }
      } else {
        // Sem Google conectado, ou horário do Raul não interpretável: Leo cria o Meet
        try {
          await require("./alertRetry").alertLeo(deps, {
            conversation: leadConvo,
            kind: "criar_evento",
            text: `🗓️ CRIAR EVENTO — ${leadConvo.contact?.name || "Lead"} · ${parsed.when || "horário a confirmar"} · ${conversationCrmUrl(leadConvo.id)}`,
          })
        } catch {
          /* ignore */
        }
      }
    } catch (err) {
      console.warn("[ai-sdr] raul AGENDADO meet:", err?.message || err)
    }

    await appendSdrNote(prisma, {
      contactId: leadConvo.contactId,
      note: `Raul AGENDADO${parsed.when ? ` — ${parsed.when}` : ""}${meetLink ? ` — ${meetLink}` : ""}`,
    })
    let enviado = false
    let leadMessage = null
    if (typeof sendText === "function" && leadConvo.remoteJid) {
      try {
        const { ensureWhatsAppConnected } = require("./whatsappConnection")
        const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
        if (conn) {
          let msg
          if (meetLink) {
            msg = `Fechado${parsed.when ? `, ${parsed.when}` : ""}! Link do Meet: ${meetLink}`
          } else if (parsed.when) {
            // extrai dia/hora aproximados do texto do Raul
            const whenClean = String(parsed.when).replace(/^Lead\s+\S+\s+/i, "").trim()
            msg = `Fechado, ${whenClean}! Já te mando o link 🙂`
          } else {
            msg = `Fechado! Já te mando o link 🙂`
          }
          leadMessage = msg
          await humanPending.noteAutoMessage(prisma, { conversationId: leadConvo.id, text: msg })
          await sendText(conn.instanceName, leadConvo.remoteJid, msg)
          enviado = true
        }
      } catch (err) {
        console.warn("[ai-sdr] raul agendado notify lead:", err?.message || err)
      }
    }
    await humanPending.afterCallConfirmed(prisma, { conversation: leadConvo, meetLink, enviado, leadMessage, only: PROMESSAS, reason: "raul_respondeu" })
  } else if (parsed.action === "RETORNAR") {
    await appendSdrNote(prisma, {
      contactId: leadConvo.contactId,
      note: `Raul RETORNAR${parsed.when ? ` — ${parsed.when}` : ""}`,
    })
  } else if (parsed.action === "NAO_ATENDEU") {
    await appendSdrNote(prisma, {
      contactId: leadConvo.contactId,
      note: "Raul: NÃO ATENDEU — SDR pede horário ao lead",
    })
    if (typeof sendText === "function" && leadConvo.remoteJid) {
      try {
        const { ensureWhatsAppConnected } = require("./whatsappConnection")
        const { offerFreeSlots } = require("./crmAiGoogleCalendar")
        const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
        let slotText = "me fala o melhor horário?"
        try {
          const slots = await offerFreeSlots(prisma, { count: 2, conversationId: leadConvo.id })
          const labels = (slots?.slots || slots?.offers || [])
            .map((s) => s.label || s.startAt)
            .filter(Boolean)
            .slice(0, 2)
          // (mensagem ao lead vem do painel: Mensagens › Raul não atendeu)
          if (labels.length) slotText = `consegue ${labels[0]} ou ${labels[1]}?`
        } catch {
          /* ignore */
        }
        if (conn) {
          const msg = require("./crmAiSdrSettings").render(require("./crmAiSdrSettings").get()["mensagens.raulNaoAtendeu"], { horarios: slotText })
          await humanPending.noteAutoMessage(prisma, { conversationId: leadConvo.id, text: msg })
          await sendText(conn.instanceName, leadConvo.remoteJid, msg)
          await humanPending.closeForConversation(prisma, leadConvo.id, "raul_respondeu", { only: ["raul"] })
        }
      } catch (err) {
        console.warn("[ai-sdr] raul nao atendeu:", err?.message || err)
      }
    }
  } else if (parsed.action === "PERDIDO") {
    const stageName = /preço|preco|momento|agência|agencia|pesquis/i.test(parsed.reason || "")
      ? "Não agora"
      : "DESCARTE"
    const stage = await ensureStage(prisma, VESTO_USER_ID, stageName)
    await prisma.crmConversation.update({
      where: { id: leadConvo.id },
      data: { kanbanStageId: stage.id },
    })
    if (parsed.reason) {
      const tag = await ensureTag(prisma, VESTO_USER_ID, `MOTIVO: ${String(parsed.reason).slice(0, 40).toUpperCase()}`)
      try {
        await prisma.crmContactTag.create({ data: { contactId: leadConvo.contactId, tagId: tag.id } })
      } catch (err) {
        if (err?.code !== "P2002") throw err
      }
    }
    await appendSdrNote(prisma, {
      contactId: leadConvo.contactId,
      note: `Raul PERDIDO${parsed.reason ? ` — ${parsed.reason}` : ""}`,
    })
  }
  await cancelFuIfBlocked(prisma, leadConvo.id)
  // "RETORNAR" continua esperando a gente; as outras respostas foram tratadas acima.
  if (parsed.action === "PERDIDO") await humanPending.closeForConversation(prisma, leadConvo.id, "raul_respondeu", { only: ["raul"] })

  await trackEvent(prisma, {
    conversationId: leadConvo.id,
    contactId: leadConvo.contactId,
    userId: VESTO_USER_ID,
    type: "raul_reply",
    payload: parsed,
  })

  return { handled: true, parsed, leadConversationId: leadConvo.id, crm: conversationCrmUrl(leadConvo.id) }
}

module.exports = {
  formatRaulPackage,
  sendRaulPackage,
  parseRaulReply,
  isRaulInbound,
  handleRaulInbound,
  RAUL_PHONE,
  LEO_ALERT_PHONE,
}

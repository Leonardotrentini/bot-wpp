/**
 * Tools do Agente SDR Vesto (Anthropic/OpenAI function-calling shape).
 */

const { logContactActivity } = require("./crmContactActivity")
const {
  offerFreeSlots,
  createCallEvent,
  moveCallEvent,
  bindHoldToConversation,
  calendarConfigured,
} = require("./crmAiGoogleCalendar")
const { HUMAN_TAG, VIP_REVENUE } = require("./crmAiSdrConfig")
const { trackEvent } = require("./crmAiSdrLearning")

const TOOL_DEFS = {
  ver_conversa: {
    type: "function",
    function: {
      name: "ver_conversa",
      description: "Lê as últimas 40 mensagens da conversa (já vêm no contexto; use se precisar reconsultar).",
      parameters: { type: "object", properties: { limit: { type: "number" } } },
    },
  },
  transcrever_audio: {
    type: "function",
    function: {
      name: "transcrever_audio",
      description: "Transcreve áudios da conversa (messageIds).",
      parameters: {
        type: "object",
        properties: { messageIds: { type: "array", items: { type: "string" } } },
        required: ["messageIds"],
      },
    },
  },
  avaliar_instagram: {
    type: "function",
    function: {
      name: "avaliar_instagram",
      description: "Avalia perfil Instagram do lead (@).",
      parameters: {
        type: "object",
        properties: { username: { type: "string" } },
        required: ["username"],
      },
    },
  },
  add_tag: {
    type: "function",
    function: {
      name: "add_tag",
      description: "Adiciona tag pelo nome (ex: QUALIFICADO, FORA DO NICHO?, DESQUALIFICADO, ATENDIMENTO HUMANO).",
      parameters: {
        type: "object",
        properties: { tagName: { type: "string" } },
        required: ["tagName"],
      },
    },
  },
  remove_tag: {
    type: "function",
    function: {
      name: "remove_tag",
      description: "Remove tag pelo nome.",
      parameters: {
        type: "object",
        properties: { tagName: { type: "string" } },
        required: ["tagName"],
      },
    },
  },
  move_stage: {
    type: "function",
    function: {
      name: "move_stage",
      description: "Move etapa: Qualificando | Qualificado | Agendando | Agendado | DESCARTE.",
      parameters: {
        type: "object",
        properties: { stageName: { type: "string" } },
        required: ["stageName"],
      },
    },
  },
  anotar_contato: {
    type: "function",
    function: {
      name: "anotar_contato",
      description: "Acrescenta nota interna no contato.",
      parameters: {
        type: "object",
        properties: { note: { type: "string" } },
        required: ["note"],
      },
    },
  },
  horarios_livres: {
    type: "function",
    function: {
      name: "horarios_livres",
      description: "Lista 2 horários livres (seg–sex 09–19, 30min) com reserva provisória 2h.",
      parameters: {
        type: "object",
        properties: { allowOutsideWindow: { type: "boolean" } },
      },
    },
  },
  criar_evento_call: {
    type: "function",
    function: {
      name: "criar_evento_call",
      description: "Cria evento Call [Nome] (Vesto) com Meet. Use após confirmação do lead.",
      parameters: {
        type: "object",
        properties: {
          startAt: { type: "string" },
          endAt: { type: "string" },
          holdId: { type: "string" },
          leadName: { type: "string" },
        },
        required: ["startAt", "leadName"],
      },
    },
  },
  remarcar_evento_call: {
    type: "function",
    function: {
      name: "remarcar_evento_call",
      description: "Move o evento existente (não cria outro).",
      parameters: {
        type: "object",
        properties: {
          eventId: { type: "string" },
          startAt: { type: "string" },
          endAt: { type: "string" },
        },
        required: ["eventId", "startAt"],
      },
    },
  },
  escalar_humano: {
    type: "function",
    function: {
      name: "escalar_humano",
      description: "Pausa SDR, tag ATENDIMENTO HUMANO e alerta no painel.",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string" },
          vip: { type: "boolean" },
        },
        required: ["reason"],
      },
    },
  },
}

function buildSdrTools() {
  return Object.values(TOOL_DEFS)
}

async function ensureTag(prisma, userId, name) {
  const existing = await prisma.crmTag.findFirst({
    where: { userId, name: { equals: name, mode: "insensitive" } },
  })
  if (existing) return existing
  return prisma.crmTag.create({
    data: { userId, name, color: name.toUpperCase().includes("HUMANO") ? "#ef4444" : "#22c55e" },
  })
}

async function ensureStage(prisma, userId, name) {
  const existing = await prisma.crmKanbanStage.findFirst({
    where: { userId, name: { equals: name, mode: "insensitive" } },
  })
  if (existing) return existing
  const max = await prisma.crmKanbanStage.aggregate({ where: { userId }, _max: { sortOrder: true } })
  return prisma.crmKanbanStage.create({
    data: { userId, name, sortOrder: (max._max.sortOrder || 0) + 1, color: "#38bdf8" },
  })
}

async function resolveStageBetween(prisma, userId) {
  // Garante "Agendado" entre Agendando e Reunião realizada.
  const stages = await prisma.crmKanbanStage.findMany({
    where: { userId },
    orderBy: { sortOrder: "asc" },
  })
  let agendado = stages.find((s) => String(s.name).toLowerCase() === "agendado")
  const agendando = stages.find((s) => String(s.name).toLowerCase() === "agendando")
  const reuniao = stages.find((s) => /reuni[aã]o realizada/i.test(s.name))
  if (!agendado) {
    let sortOrder = (agendando?.sortOrder ?? 0) + 1
    if (reuniao && reuniao.sortOrder <= sortOrder) sortOrder = reuniao.sortOrder
    await prisma.crmKanbanStage.updateMany({
      where: { userId, sortOrder: { gte: sortOrder } },
      data: { sortOrder: { increment: 1 } },
    })
    agendado = await prisma.crmKanbanStage.create({
      data: { userId, name: "Agendado", sortOrder, color: "#0ea5e9" },
    })
  } else if (agendando && reuniao) {
    const want = agendando.sortOrder + 1
    if (agendado.sortOrder <= agendando.sortOrder || agendado.sortOrder >= reuniao.sortOrder) {
      await prisma.crmKanbanStage.update({ where: { id: agendado.id }, data: { sortOrder: want } })
    }
  }
  return agendado
}

async function executeSdrTool(deps, { conversation, toolName, args, state = {} }) {
  const { prisma, io } = deps
  const name = String(toolName || "")
  const contact = conversation.contact || (await prisma.crmContact.findUnique({ where: { id: conversation.contactId } }))

  if (name === "ver_conversa") {
    const limit = Math.min(40, Number(args?.limit) || 40)
    const msgs = await prisma.crmMessage.findMany({
      where: { conversationId: conversation.id },
      orderBy: { timestamp: "desc" },
      take: limit,
      select: { id: true, fromMe: true, type: true, body: true, timestamp: true, messageId: true },
    })
    return { ok: true, messages: msgs.reverse() }
  }

  if (name === "transcrever_audio") {
    try {
      const { transcreverAudios } = require("./mcpAudioTranscript")
      const ids = Array.isArray(args?.messageIds) ? args.messageIds : []
      const result = await transcreverAudios(deps, conversation.userId, ids)
      const failed = (result?.resultados || []).filter((r) => r?.erro || r?.error)
      return {
        ok: !result?.erro,
        ...result,
        escalate: Boolean(result?.erro) || failed.length > 0,
      }
    } catch (err) {
      return { ok: false, error: err?.message || "Falha ao transcrever", escalate: true }
    }
  }

  if (name === "avaliar_instagram") {
    try {
      const { avaliarInstagram } = require("./mcpInstagramEval")
      const username = String(args?.username || "").replace(/^@/, "").trim()
      const result = await avaliarInstagram(conversation.userId, {
        usernames: username ? [username] : [],
        salvar_no_contato: conversation.contactId
          ? { contactId: conversation.contactId, username }
          : null,
      })
      return { ok: !result?.erro, ...result }
    } catch (err) {
      return { ok: false, error: err?.message || "Falha IG" }
    }
  }

  if (name === "add_tag") {
    const tag = await ensureTag(prisma, conversation.userId, String(args?.tagName || "").trim())
    let tagCreated = true
    try {
      await prisma.crmContactTag.create({ data: { contactId: conversation.contactId, tagId: tag.id } })
    } catch (err) {
      if (err?.code !== "P2002") throw err
      tagCreated = false
    }
    if (tagCreated) {
      const { fireMetaForNewContactTag } = require("./metaConversions")
      fireMetaForNewContactTag(prisma, {
        userId: conversation.userId,
        contactId: conversation.contactId,
        tagName: tag.name,
      }).catch(() => {})
    }
    await logContactActivity(prisma, {
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "ai_tool",
      payload: { action: "add_tag", tagId: tag.id, tagName: tag.name, source: "sdr" },
    })
    if (/qualificado/i.test(tag.name)) {
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "qualified",
        payload: { tag: tag.name },
      })
    }
    try {
      const { onSdrTagAdded } = require("./crmAiSdrVesto")
      await onSdrTagAdded(deps, {
        conversationId: conversation.id,
        userId: conversation.userId,
        tagName: tag.name,
      })
    } catch (err) {
      console.warn("[ai-sdr] onSdrTagAdded:", err?.message || err)
    }
    return { ok: true, tagId: tag.id, tagName: tag.name }
  }

  if (name === "remove_tag") {
    const tag = await prisma.crmTag.findFirst({
      where: { userId: conversation.userId, name: { equals: String(args?.tagName || "").trim(), mode: "insensitive" } },
    })
    if (!tag) return { ok: false, error: "Tag não encontrada" }
    await prisma.crmContactTag.deleteMany({ where: { contactId: conversation.contactId, tagId: tag.id } })
    return { ok: true, tagId: tag.id, tagName: tag.name }
  }

  if (name === "move_stage") {
    const stageName = String(args?.stageName || "").trim()
    let stage
    if (/^agendado$/i.test(stageName)) {
      stage = await resolveStageBetween(prisma, conversation.userId)
    } else {
      stage = await ensureStage(prisma, conversation.userId, stageName)
    }
    await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: { kanbanStageId: stage.id },
    })
    await logContactActivity(prisma, {
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "ai_tool",
      payload: { action: "move_stage", stageId: stage.id, stageName: stage.name, source: "sdr" },
    })
    if (/agendado/i.test(stage.name)) {
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "scheduled",
        payload: { stage: stage.name },
      })
    }
    if (/qualificado/i.test(stage.name)) {
      await trackEvent(prisma, {
        conversationId: conversation.id,
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "qualified",
        payload: { stage: stage.name },
      })
    }
    return { ok: true, stageId: stage.id, stageName: stage.name }
  }

  if (name === "anotar_contato") {
    const note = String(args?.note || "").trim()
    if (!note) return { ok: false, error: "Nota vazia" }
    const prev = contact?.notes || ""
    const next = prev ? `${prev}\n[SDR] ${note}` : `[SDR] ${note}`
    await prisma.crmContact.update({
      where: { id: conversation.contactId },
      data: { notes: next.slice(0, 8000) },
    })
    await logContactActivity(prisma, {
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "notes_updated",
      payload: { source: "sdr", note: note.slice(0, 500) },
    })
    return { ok: true }
  }

  if (name === "horarios_livres") {
    const result = await offerFreeSlots(prisma, {
      count: 2,
      allowOutsideWindow: Boolean(args?.allowOutsideWindow),
    })
    return result
  }

  if (name === "criar_evento_call") {
    if (!(await calendarConfigured())) {
      return { ok: false, error: "Google Calendar não configurado", escalate: false }
    }
    const leadName = String(args?.leadName || contact?.name || "Lead").trim()
    const created = await createCallEvent({
      title: `Call ${leadName} (Vesto)`,
      startAt: args.startAt,
      endAt: args.endAt,
      description: `Agendado pelo SDR Vesto. Conversa ${conversation.id}`,
      prisma,
    })
    if (args.holdId) await bindHoldToConversation(prisma, args.holdId, conversation.id)
    await prisma.crmContact.update({
      where: { id: conversation.contactId },
      data: {
        notes: `${contact?.notes || ""}\n[SDR] evento=${created.eventId} meet=${created.meetLink || ""}`.slice(0, 8000),
      },
    })
    // Persiste eventId no estado SDR
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.upsert({
        where: { conversationId: conversation.id },
        create: {
          conversationId: conversation.id,
          userId: conversation.userId,
          calendarEventId: created.eventId,
          meetLink: created.meetLink,
          enabled: true,
        },
        update: {
          calendarEventId: created.eventId,
          meetLink: created.meetLink,
        },
      })
    }
    await resolveStageBetween(prisma, conversation.userId)
    const stage = await prisma.crmKanbanStage.findFirst({
      where: { userId: conversation.userId, name: { equals: "Agendado", mode: "insensitive" } },
    })
    if (stage) {
      await prisma.crmConversation.update({
        where: { id: conversation.id },
        data: { kanbanStageId: stage.id },
      })
    }
    await trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "scheduled",
      payload: created,
    })
    return { ok: true, ...created }
  }

  if (name === "remarcar_evento_call") {
    if (!(await calendarConfigured())) return { ok: false, error: "Google Calendar não configurado" }
    const moved = await moveCallEvent(args.eventId, {
      startAt: args.startAt,
      endAt: args.endAt,
      prisma,
    })
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.updateMany({
        where: { conversationId: conversation.id },
        data: { calendarEventId: moved.eventId, meetLink: moved.meetLink },
      })
    }
    return { ok: true, ...moved }
  }

  if (name === "escalar_humano") {
    const reason = String(args?.reason || "escalado").slice(0, 300)
    const vip = Boolean(args?.vip) || Number(state.revenueMonthly) >= VIP_REVENUE
    const tag = await ensureTag(prisma, conversation.userId, HUMAN_TAG)
    try {
      await prisma.crmContactTag.create({ data: { contactId: conversation.contactId, tagId: tag.id } })
    } catch (err) {
      if (err?.code !== "P2002") throw err
    }
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.upsert({
        where: { conversationId: conversation.id },
        create: {
          conversationId: conversation.id,
          userId: conversation.userId,
          enabled: false,
          pausedUntil: null,
          lastEscalateReason: reason,
        },
        update: {
          enabled: false,
          lastEscalateReason: reason,
        },
      })
    }
    await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: { aiEnabled: false, assignedTo: "human", status: "pending" },
    })
    if (io) {
      io.to(`user:${conversation.userId}`).emit("crm:sdr_escalate", {
        conversationId: conversation.id,
        reason,
        vip,
      })
      io.to(`user:${conversation.userId}`).emit("crm:handoff", {
        conversationId: conversation.id,
        reason: vip ? `VIP: ${reason}` : reason,
      })
    }
    await trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "escalated",
      payload: { reason, vip },
    })
    return { ok: true, handoff: true, vip, reason }
  }

  return { ok: false, error: `Tool desconhecida: ${name}` }
}

module.exports = {
  TOOL_DEFS,
  buildSdrTools,
  executeSdrTool,
  ensureTag,
  ensureStage,
  resolveStageBetween,
}

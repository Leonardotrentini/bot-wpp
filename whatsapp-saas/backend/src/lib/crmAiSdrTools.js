/**
 * Tools do Agente SDR Vesto (Anthropic/OpenAI function-calling shape).
 */

const { defaultBoardStageWhere } = require("./crmQuadros")
const { logContactActivity } = require("./crmContactActivity")
const {
  offerFreeSlots,
  createCallEvent,
  moveCallEvent,
  bindHoldToConversation,
  readSlotRequest,
  offerRequestedSlots,
  slotProblem,
  releaseConversationHolds,
  calendarConfigured,
} = require("./crmAiGoogleCalendar")
const {
  HUMAN_TAG,
  VIP_REVENUE,
  DISQUALIFY_REVENUE,
  conversationCrmUrl,
  isWithinRaulCallHours,
} = require("./crmAiSdrConfig")
const { trackEvent } = require("./crmAiSdrLearning")
const { appendSdrNote } = require("./crmAiSdrNotes")
const { formatRaulPackage, sendRaulPackage } = require("./crmAiSdrRaul")
const { alertLeo } = require("./alertRetry")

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
  pausar_followup: {
    type: "function",
    function: {
      name: "pausar_followup",
      description:
        "Lead disse que agora não e indicou quando retomar (ex.: 'só em janeiro', 'me chama dia 20'): pausa os follow-ups automáticos até a data. Use também retomar=true se ele voltou atrás e quer seguir agora. Não envia nada ao lead: responda normalmente, sem insistir.",
      parameters: {
        type: "object",
        properties: {
          ate: { type: "string", description: "Data para voltar a falar, AAAA-MM-DD (só mês = dia 10 daquele mês)" },
          motivo: { type: "string", description: "O que o lead disse, curto" },
          retomar: { type: "boolean", description: "true = tira a pausa" },
        },
      },
    },
  },
  horarios_livres: {
    type: "function",
    function: {
      name: "horarios_livres",
      description:
        "Lista 2 horários REAIS livres do Google Calendar (seg–sex 08–20, sáb 08–12; preferência 10–16; 30min) com reserva provisória 2h. Ofereça exatamente esses 2 (labelSp) e, quando o lead escolher, chame criar_evento_call com startAt/endAt/holdId. Se o lead pediu dia, hora ou período, mande em dia/hora/periodo: devolve horários livres para o pedido. exact=true → o horário pedido está livre: se o lead já deu dia e hora, crie o evento direto.",
      parameters: {
        type: "object",
        properties: {
          dia: { type: "string", description: "Dia pedido pelo lead, AAAA-MM-DD" },
          hora: { type: "string", description: "Hora pedida pelo lead, HH:MM" },
          periodo: { type: "string", enum: ["manha", "tarde", "noite"] },
          allowOutsideWindow: { type: "boolean" },
        },
      },
    },
  },
  criar_evento_call: {
    type: "function",
    function: {
      name: "criar_evento_call",
      description:
        "Cria o evento 'Call Vesto — [Nome]' com Google Meet no calendário. Use assim que o lead escolher um dos horários de horarios_livres; depois envie o link do Meet (campo meetLink) ao lead.",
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
  enviar_pacote_raul: {
    type: "function",
    function: {
      name: "enviar_pacote_raul",
      description:
        "Envia pacote URGÊNCIA MÁXIMA ao Raul quando o lead confirmou a ligação. Tag PASSADO PRO RAUL + etapa Agendando.",
      parameters: {
        type: "object",
        properties: {
          scriptText: {
            type: "string",
            description:
              "SCRIPT DA LIGAÇÃO pronto pra ler (lead JÁ confirmou): 1) abertura 2) potencial 3) autoridade curta 4) alinhamento 5) oferecer 2 horários 6) objeção + resposta. Só fatos da conversa.",
          },
          revenueLine: { type: "string" },
          operationSummary: { type: "string" },
          trafficLine: { type: "string" },
          teamLine: { type: "string" },
          quotePain: { type: "string" },
          quotePrice: { type: "string" },
          igSummary: { type: "string" },
          company: { type: "string" },
        },
        required: ["scriptText", "revenueLine"],
      },
    },
  },
  avisar_leo: {
    type: "function",
    function: {
      name: "avisar_leo",
      description: "Aviso curto ao Leo no WhatsApp (downsell, REVISAR, erro, horário fora da agenda).",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string" },
          reason: { type: "string" },
        },
        required: ["text"],
      },
    },
  },
  interesse_consultoria: {
    type: "function",
    function: {
      name: "interesse_consultoria",
      description:
        "Downsell manual: avisa Leo, tag ATENDIMENTO HUMANO, etapa Consultoria (downsell), para o SDR. Mensagem ao lead: 'Perfeito, vou te passar todos os detalhes pessoalmente…'",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string" },
        },
        required: ["summary"],
      },
    },
  },
  pedir_agendamento_manual: {
    type: "function",
    function: {
      name: "pedir_agendamento_manual",
      description:
        "Modo agenda manual (sem Google): depois que o lead disse dia + manhã/tarde. Avisa Leo 'AGENDAR CALL', etapa Agendando. Lead recebe confirmação de que você vai mandar o link.",
      parameters: {
        type: "object",
        properties: {
          dia: { type: "string" },
          periodo: { type: "string", description: "manhã ou tarde" },
          resumo: { type: "string" },
          empresa: { type: "string" },
        },
        required: ["dia", "periodo"],
      },
    },
  },
}

/** Mensagem que o lead recebe quando a ferramenta roda (painel). Usada no atendimento E no "Testar". */
function toolLeadMessage(name) {
  const st = require("./crmAiSdrSettings").get()
  if (name === "interesse_consultoria") return st["mensagens.downsellLead"]
  if (name === "pedir_agendamento_manual") return st["mensagens.agendamentoManual"]
  return null
}

const RAUL_NOT_CONFIRMED = {
  ok: false,
  error: "Lead ainda não confirmou a ligação. Pergunte se pode ligar agora e só então envie o pacote.",
  leadMessage: null,
}

function slotRequestError(result) {
  return result.foraDaAgenda
    ? "Pedido fora da agenda aberta: NÃO confirme. Siga a regra de horário fora da agenda (avisar_leo)."
    : "Sem horário livre para esse pedido. Chame horarios_livres sem dia/hora/periodo e ofereça os que voltarem."
}

const SLOT_PROBLEM_TEXT = {
  ocupado: "Esse horário está ocupado. Chame horarios_livres com o dia e a hora pedidos e ofereça os livres.",
  fora_da_agenda: "Horário fora da agenda aberta: NÃO confirme. Siga a regra de horário fora da agenda (avisar_leo).",
  passado: "Esse horário já passou. Chame horarios_livres de novo.",
  data_invalida: "startAt inválido. Use o startAt devolvido por horarios_livres.",
}

/** Argumentos de pausar_followup. Mesma regra no atendimento e no "Testar". */
function readPauseArgs(args = {}) {
  if (args?.retomar === true) return { ok: true, ate: null, motivo: "" }
  const ate = require("./crmAiSdrFollowUpGuard").normalizePauseDate(args?.ate)
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date())
  if (!ate) return { ok: false, error: `Data inválida. Hoje é ${hoje}: mande "ate" em AAAA-MM-DD, no futuro e em até 1 ano.` }
  return { ok: true, ate, motivo: String(args?.motivo || "").trim() }
}

/** O lead aceitou a ligação? Mesma regra no atendimento e no "Testar". */
function leadAcceptedCall(lastLeadText, args = {}) {
  const acceptRe =
    /\b(pode sim|pode ser|pode ligar|pode chamar|bora|vamos|fechado|confirma|confirmado|quero|topo|topa|sim|ok|fechou|combinado|pode)\b/i
  const softConfirm = /aceit|confirm/i.test(String(args?.quotePrice || args?.quotePain || args?.operationSummary || ""))
  return acceptRe.test(String(lastLeadText || "")) || Boolean(args?.confirmedExplicitly) || softConfirm
}

/** Ferramentas com os textos em vigor (painel: Mensagens e Passagem pro Raul). */
function buildSdrTools() {
  const st = require("./crmAiSdrSettings").get()
  const defaults = require("./crmAiSdrSettings").buildDefaults()
  const tools = Object.values(TOOL_DEFS).map((t) => {
    // Texto trocado no painel: a descrição que o modelo lê acompanha (sem mudança, fica como sempre foi).
    if (t.function?.name === "interesse_consultoria" && st["mensagens.downsellLead"] !== defaults["mensagens.downsellLead"]) {
      const copy = JSON.parse(JSON.stringify(t))
      copy.function.description = copy.function.description.replace(/Mensagem ao lead: '.*'$/, () => `Mensagem ao lead: '${st["mensagens.downsellLead"]}'`)
      return copy
    }
    if (t.function?.name !== "enviar_pacote_raul" || !st["raul.scriptConfirmado"]) return t
    const copy = JSON.parse(JSON.stringify(t))
    copy.function.parameters.properties.scriptText.description = st["raul.scriptConfirmado"]
    return copy
  })
  return require("./crmAiSdrRules").withRules(tools)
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
  // Quadros: resolução por nome só no quadro padrão (etapa nova sem quadroId = quadro padrão).
  const existing = await prisma.crmKanbanStage.findFirst({
    where: defaultBoardStageWhere(userId, { name: { equals: name, mode: "insensitive" } }),
  })
  if (existing) return existing
  const max = await prisma.crmKanbanStage.aggregate({ where: defaultBoardStageWhere(userId), _max: { sortOrder: true } })
  return prisma.crmKanbanStage.create({
    data: { userId, name, sortOrder: (max._max.sortOrder || 0) + 1, color: "#38bdf8" },
  })
}

async function resolveStageBetween(prisma, userId) {
  // Garante "Agendado" entre Agendando e Reunião realizada.
  const stages = await prisma.crmKanbanStage.findMany({
    where: defaultBoardStageWhere(userId),
    orderBy: { sortOrder: "asc" },
  })
  let agendado = stages.find((s) => String(s.name).toLowerCase() === "agendado")
  const agendando = stages.find((s) => String(s.name).toLowerCase() === "agendando")
  const reuniao = stages.find((s) => /reuni[aã]o realizada/i.test(s.name))
  if (!agendado) {
    let sortOrder = (agendando?.sortOrder ?? 0) + 1
    if (reuniao && reuniao.sortOrder <= sortOrder) sortOrder = reuniao.sortOrder
    await prisma.crmKanbanStage.updateMany({
      where: defaultBoardStageWhere(userId, { sortOrder: { gte: sortOrder } }),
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

/** Registra a pendência e guarda um aviso ao Leo na fila de reenvio (1 por conversa). Nunca lança. */
async function raulNotReached(deps, { conversation, args }, error) {
  try {
    await require("./humanPending").afterSdrTool(deps.prisma, { conversation, toolName: "enviar_pacote_raul", args, out: { ok: false, withinRaulHours: null } })
    const { KIND_ALERT, STATUS, queueFailedAlert } = require("./alertRetry")
    const ja = await deps.prisma.crmDelivery.findFirst({ where: { conversationId: conversation.id, kind: KIND_ALERT, status: STATUS.wait } })
    if (ja) return
    const nome = conversation.contact?.name || "Lead"
    await queueFailedAlert(deps.prisma, {
      system: "sdr",
      conversation,
      tipo: "raul_nao_recebeu",
      error,
      text: `⚠️ ${nome} confirmou a ligação, mas o pacote não chegou ao Raul.\n${conversationCrmUrl(conversation.id)}`,
    })
  } catch (err) {
    console.warn("[ai-sdr] pacote do Raul não enviado:", err?.message || err)
  }
}

/** Executa a ferramenta e, se ela deixou a conversa com tag/etapa bloqueada, cancela os FU pendentes na hora. */
async function executeSdrTool(deps, opts) {
  let out
  try {
    out = await executeSdrToolInner(deps, opts)
  } catch (err) {
    // O pacote do Raul não saiu: o lead já confirmou a ligação e não pode sumir. O erro segue como antes.
    if (opts?.toolName === "enviar_pacote_raul" && !deps?.simulated) await raulNotReached(deps, opts, err?.message || String(err))
    throw err
  }
  if (opts?.toolName === "enviar_pacote_raul" && out && !out.ok && "withinRaulHours" in out && !deps?.simulated) {
    await raulNotReached(deps, opts, out.error)
  }
  const convId = opts?.conversation?.id
  if (convId && !deps?.simulated) {
    await require("./crmAiSdrFollowUp")
      .cancelFollowUpsIfBlocked(deps.prisma, { conversationId: convId })
      .catch((err) => console.warn("[ai-sdr] cancelar FU pós-ferramenta:", err?.message || err))
    // Prometeu retorno de uma pessoa: o lead entra em "Esperando a gente".
    await require("./humanPending")
      .afterSdrTool(deps.prisma, { ...opts, out })
      .catch((err) => console.warn("[ai-sdr] pendência:", err?.message || err))
  }
  return out
}

async function executeSdrToolInner(deps, { conversation, toolName, args, state = {} }) {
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
    const tagNameRaw = String(args?.tagName || "").trim()
    // ENVIAR PRO RAUL é MANUAL (só o Leo). SDR nunca aplica.
    if (/enviar\s*pro\s*raul/i.test(tagNameRaw)) {
      return { ok: false, error: "Tag ENVIAR PRO RAUL é manual — só o Leo aplica." }
    }
    const tag = await ensureTag(prisma, conversation.userId, tagNameRaw)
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
    const saved = await appendSdrNote(prisma, { contactId: conversation.contactId, note })
    if (!saved.skipped) {
      await logContactActivity(prisma, {
        contactId: conversation.contactId,
        userId: conversation.userId,
        type: "notes_updated",
        payload: { source: "sdr", note: note.slice(0, 500) },
      })
    }
    return { ok: true, skipped: Boolean(saved.skipped) }
  }

  if (name === "pausar_followup") {
    const pause = readPauseArgs(args)
    if (!pause.ok) return pause
    await require("./crmAiSdrFollowUpGuard").setFollowUpPause(prisma, { conversation, ate: pause.ate, motivo: pause.motivo })
    return { ok: true, pausadoAte: pause.ate }
  }

  if (name === "horarios_livres") {
    const count = Number(require("./crmAiSdrSettings").get()["agenda.qtdHorarios"]) || 2
    const request = readSlotRequest(args)
    const asked = Boolean(request.day || request.mins != null || request.period)
    const result = asked
      ? await offerRequestedSlots(prisma, { request, count, conversationId: conversation.id })
      : await offerFreeSlots(prisma, { count, conversationId: conversation.id, allowOutsideWindow: Boolean(args?.allowOutsideWindow) })
    if (asked && !result.ok && result.calendarConfigured) return { ...result, error: slotRequestError(result) }
    if (result?.escalateLeo || result?.calendarConfigured === false) {
      return {
        ok: false,
        calendarConfigured: false,
        manualMode: true,
        error:
          "MODO AGENDA MANUAL: NÃO sugira horário específico. Pergunte dia + manhã/tarde (seg–sex 08–20, sáb 08–12, preferência 10–16). Depois chame pedir_agendamento_manual.",
        escalate: false,
      }
    }
    return result
  }

  if (name === "pedir_agendamento_manual") {
    const dayPref = String(args?.dia || args?.day || "").trim()
    const period = String(args?.periodo || args?.period || "").trim().toLowerCase()
    if (!dayPref) {
      return {
        ok: false,
        error: "Pergunte ao lead o dia e se prefere manhã ou tarde antes de chamar esta tool.",
      }
    }
    const stage = await ensureStage(prisma, conversation.userId, "Agendando")
    await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: { kanbanStageId: stage.id },
    })
    const summary = String(args?.resumo || args?.summary || contact?.notes || "")
      .replace(/\s+/g, " ")
      .slice(0, 220)
    const periodLabel = /manh/i.test(period) ? "manhã" : /tard/i.test(period) ? "tarde" : period || "a combinar"
    await alertLeo(deps, {
      conversation,
      kind: "agendar_call",
      text: `🗓️ AGENDAR CALL — ${contact?.name || "Lead"}${args?.empresa ? ` / ${args.empresa}` : ""} · prefere ${dayPref} (${periodLabel}) · ${summary || "sem resumo"} · ${conversationCrmUrl(conversation.id)}`,
    })
    await appendSdrNote(prisma, {
      contactId: conversation.contactId,
      note: `Agenda manual: lead prefere ${dayPref} ${periodLabel} — Leo avisado`,
    })
    await trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "manual_schedule_request",
      payload: { dayPref, period: periodLabel },
    })
    return {
      ok: true,
      manualMode: true,
      leadMessage: toolLeadMessage("pedir_agendamento_manual"),
      handoff: false,
    }
  }

  if (name === "criar_evento_call") {
    if (!(await calendarConfigured())) {
      try {
        await alertLeo(deps, {
          conversation,
          kind: "sem_calendario",
          text: `⚠️ Tentativa de criar call sem Google Calendar conectado (${contact?.name || "lead"}).\n${conversationCrmUrl(conversation.id)}`,
        })
      } catch {
        /* ignore */
      }
      return {
        ok: false,
        error: "Google Calendar não configurado — não invente horário; avise que vai confirmar.",
        escalate: false,
      }
    }
    // Idempotência: mesmo horário já agendado para esta conversa → devolve o evento existente.
    try {
      const sameStart = new Date(args.startAt)
      const bound = prisma.crmAiSdrSlotHold
        ? await prisma.crmAiSdrSlotHold.findFirst({
            where: { conversationId: conversation.id, status: "bound", startAt: sameStart },
          })
        : null
      const freshState = bound && prisma.crmAiSdrState
        ? await prisma.crmAiSdrState.findUnique({ where: { conversationId: conversation.id } })
        : null
      if (bound && freshState?.calendarEventId && freshState?.meetLink) {
        return {
          ok: true,
          reused: true,
          eventId: freshState.calendarEventId,
          meetLink: freshState.meetLink,
          startAt: bound.startAt.toISOString(),
          endAt: bound.endAt.toISOString(),
        }
      }
    } catch {
      /* segue e cria */
    }
    const problem = await slotProblem(prisma, { startAt: args.startAt, endAt: args.endAt, conversationId: conversation.id })
    if (problem) return { ok: false, error: SLOT_PROBLEM_TEXT[problem] }
    const leadName = String(args?.leadName || contact?.name || "Lead").trim()
    const created = await createCallEvent({
      title: `Call Vesto — ${leadName}`,
      startAt: args.startAt,
      endAt: args.endAt,
      description: `Agendado pelo SDR Vesto. Conversa ${conversation.id}\n${conversationCrmUrl(conversation.id)}`,
      prisma,
    })
    if (args.holdId) await bindHoldToConversation(prisma, args.holdId, conversation.id)
    await releaseConversationHolds(prisma, conversation.id, { exceptHoldId: args.holdId || null })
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
      where: defaultBoardStageWhere(conversation.userId, { name: { equals: "Agendado", mode: "insensitive" } }),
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
    const problem = await slotProblem(prisma, { startAt: args.startAt, endAt: args.endAt, conversationId: conversation.id })
    if (problem) return { ok: false, error: SLOT_PROBLEM_TEXT[problem] }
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

  if (name === "acionar_regra") return require("./crmAiSdrRules").fireRule(deps, { conversation, args })

  if (name === "escalar_humano") {
    const reason = String(args?.reason || "escalado").slice(0, 300)
    const vip = Boolean(args?.vip) || Number(state.revenueMonthly) >= Number(require("./crmAiSdrSettings").get()["preco.vip"] || VIP_REVENUE)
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
    await alertLeo(deps, {
      conversation,
      kind: "escalou",
      text: `⚠️ SDR escalou: ${contact?.name || "Lead"}\n${reason}\n${conversationCrmUrl(conversation.id)}`,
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

  if (name === "enviar_pacote_raul") {
    // Hard gate: só se o lead ACEITOU a ligação (última fala do lead confirma).
    const lastLead = await prisma.crmMessage.findFirst({
      where: { conversationId: conversation.id, fromMe: false },
      orderBy: { timestamp: "desc" },
      select: { body: true },
    })
    if (!leadAcceptedCall(lastLead?.body, args)) return { ...RAUL_NOT_CONFIRMED }
    let freeSlots = []
    try {
      const qtd = Number(require("./crmAiSdrSettings").get()["agenda.qtdHorarios"]) || 2
      const slots = await offerFreeSlots(prisma, { count: qtd, conversationId: conversation.id })
      freeSlots = (slots?.slots || slots?.offers || []).map((s) => s.labelSp || s.label || s.startAt || String(s)).slice(0, qtd)
    } catch {
      freeSlots = []
    }
    const cf = (() => {
      try {
        return typeof contact?.customFields === "string"
          ? JSON.parse(contact.customFields || "{}")
          : contact?.customFields || {}
      } catch {
        return {}
      }
    })()
    const packageText = formatRaulPackage({
      mode: "confirmado",
      leadName: contact?.name || "Lead",
      company: args?.company || "",
      phone: contact?.phone || conversation.remoteJid,
      instagram: cf.instagram || null,
      conversationId: conversation.id,
      operationLines: String(args?.operationSummary || "")
        .split(/[;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      revenueLine: args?.revenueLine,
      trafficLine: args?.trafficLine,
      teamLine: args?.teamLine,
      igLines: String(args?.igSummary || "")
        .split(/[;\n]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      quotePain: args?.quotePain,
      quotePrice: args?.quotePrice,
      freeSlots,
      scriptText: args?.scriptText,
      urgenciaAmanha: !isWithinRaulCallHours(),
    })
    const sent = await sendRaulPackage(deps, {
      conversation,
      packageText,
      mode: "confirmado",
      tagPassado: true,
    })
    const stage = await ensureStage(prisma, conversation.userId, "Agendando")
    await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: { kanbanStageId: stage.id },
    })
    return { ok: Boolean(sent?.ok), ...sent, withinRaulHours: isWithinRaulCallHours() }
  }

  if (name === "avisar_leo") {
    const text = String(args?.text || "").trim()
    if (!text) return { ok: false, error: "texto vazio" }
    const reason = String(args?.reason || text)
    // Horário fora da agenda → fluxo OK/NÃO
    if (/fora da agenda|fora da janela|confirmar (esse )?hor[aá]rio/i.test(text + reason)) {
      try {
        const { requestOutOfHoursConfirm } = require("./crmAiSdrLeo")
        const out = await requestOutOfHoursConfirm(deps, {
          conversation,
          requestedWhen: text.slice(0, 120),
          startAt: args?.startAt || null,
          endAt: args?.endAt || null,
        })
        return { ok: true, pendingOkNao: true, ...out }
      } catch (err) {
        return { ok: false, error: err?.message || "falha pending" }
      }
    }
    try {
      const out = await alertLeo(deps, {
        conversation,
        kind: "avisar_leo",
        text: `${text}\n${conversationCrmUrl(conversation.id)}`,
      })
      await appendSdrNote(prisma, {
        contactId: conversation.contactId,
        note: `Aviso Leo: ${String(args?.reason || text).slice(0, 200)}`,
      })
      // Falhou mas está na fila de reenvio: para o modelo conta como feito (senão ele chama de novo e duplica).
      const { queued, ...sent } = out
      return queued ? { ok: true, queued: true } : sent
    } catch (err) {
      return { ok: false, error: err?.message || "falha aviso" }
    }
  }

  if (name === "interesse_consultoria") {
    const summary = String(args?.summary || "").slice(0, 800)
    const stage = await ensureStage(prisma, conversation.userId, "Consultoria (downsell)")
    await prisma.crmConversation.update({
      where: { id: conversation.id },
      data: { kanbanStageId: stage.id, aiEnabled: false, assignedTo: "human" },
    })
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
          lastEscalateReason: "interesse_consultoria",
        },
        update: { enabled: false, lastEscalateReason: "interesse_consultoria" },
      })
    }
    await alertLeo(deps, {
      conversation,
      kind: "consultoria",
      text: `💼 Interesse consultoria (downsell)\n${contact?.name || "Lead"} — fat. < R$${require("./crmAiSdrSettings").get()["preco.corteDownsell"]}\n${summary}\n${conversationCrmUrl(conversation.id)}`,
    })
    await appendSdrNote(prisma, {
      contactId: conversation.contactId,
      note: `Interesse consultoria — SDR parado. ${summary}`,
    })
    await trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: "downsell_interest",
      payload: { summary },
    })
    return {
      ok: true,
      handoff: true,
      leadMessage: toolLeadMessage("interesse_consultoria"),
    }
  }

  return { ok: false, error: `Tool desconhecida: ${name}` }
}

module.exports = {
  TOOL_DEFS,
  buildSdrTools,
  toolLeadMessage,
  leadAcceptedCall,
  readPauseArgs,
  slotRequestError,
  RAUL_NOT_CONFIRMED,
  executeSdrTool,
  ensureTag,
  ensureStage,
  resolveStageBetween,
}

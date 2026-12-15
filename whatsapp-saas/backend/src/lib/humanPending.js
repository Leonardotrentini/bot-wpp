/**
 * "Esperando a gente": leads a quem um agente prometeu retorno de uma PESSOA.
 *
 * Vale para o SDR Vesto v2, os agentes do construtor e os agentes antigos. Há no máximo uma pendência aberta
 * por conversa. Ela só fecha quando uma pessoa escreve para o lead, quando alguém encerra no painel ou quando a
 * conversa volta para o agente. Nunca vence sozinha.
 *
 * Abrir e mostrar não envia nada. Lembrete ao responsável só existe se estiver ligado e publicado:
 * no SDR, pelos campos "pendencia.*"; no construtor, pelo re-alerta de SLA; nas regras, pelos lembretes da regra.
 * Nada aqui escreve para o lead.
 */

const R = require("./handoffRules")

const tableOf = (prisma) => prisma?.crmHumanPending || null
const PRAZO_PADRAO = 30
const JANELA_PADRAO = { inicio: 8, fim: 23 }
const LIMITE = 500
/** O WhatsApp devolve o eco do envio automático sem autor por alguns instantes: "celular" espera este tempo. */
const ECO_MS = 90_000
/** Resposta do celular em menos tempo que isto depois do lead é saudação/ausência do WhatsApp Business. */
const AUSENCIA_MS = 5_000

const AUTO_SOURCES = ["ai", "ai_sdr", "sdr", "flow", "agent_media"]
const AUTO_AUTHORS = ["agente_ia", "fluxo", "sdr"]
/** Promessas que o próprio sistema pode cumprir (o horário foi confirmado), sem ninguém escrever ao lead. */
const MOTIVOS_AGENDA = ["agenda", "fora_da_agenda"]

/** leadMessage guarda mais de um texto automático, separados por esta linha. */
const SEP = "\n—§—\n"
const juntar = (a, b) => [...new Set([...String(a || "").split(SEP), ...String(b || "").split(SEP)].filter(Boolean))].slice(-8).join(SEP) || null

const plain = (s) => String(s || "").replace(/\s+/g, " ").trim()
function ehEco(body, leadMessage) {
  const b = plain(body)
  return String(leadMessage || "")
    .split(SEP)
    .map(plain)
    .some((own) => own && (b === own || (b.length >= 15 && own.includes(b))))
}

async function closeWhere(prisma, where, reason, by = null) {
  const out = await tableOf(prisma).updateMany({
    where: { ...where, status: "open" },
    data: { status: "closed", openKey: null, nextReminderAt: null, closedAt: new Date(), closedReason: reason, closedBy: by },
  })
  return out.count
}

/** Encerra a pendência da conversa. `only` limita aos motivos dados. Nunca lança. */
async function closeForConversation(prisma, conversationId, reason, { only = null, by = null } = {}) {
  if (!tableOf(prisma) || !conversationId) return 0
  try {
    return await closeWhere(prisma, { conversationId, ...(only ? { reasonKey: { in: only } } : {}) }, reason, by)
  } catch (err) {
    console.warn("[pendencias] encerrar:", err?.message || err)
    return 0
  }
}

/** A mensagem nossa foi escrita (ou mandada enviar) por uma pessoa? */
async function escritaPorPessoa(prisma, row, m, now) {
  const source = String(m.source || "")
  const author = String(m.sentBySource || "")
  if (AUTO_SOURCES.includes(source) || AUTO_AUTHORS.includes(author)) return false
  // Resposta dada no celular com o CRM desconectado chega depois, pela importação.
  if (source === "import" && author !== "celular") return false
  if (["humano", "atalho"].includes(author) || source === "mcp") return true
  const at = new Date(m.timestamp).getTime()
  if (now.getTime() - at < ECO_MS || ehEco(m.body, row.leadMessage)) return false
  const lead = await prisma.crmMessage.findFirst({
    where: { conversationId: row.conversationId, fromMe: false, timestamp: { lte: m.timestamp } },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  return !(lead && plain(m.body).length >= 12 && at - new Date(lead.timestamp).getTime() <= AUSENCIA_MS)
}

/** Confere as pendências dadas e fecha as que já foram respondidas ou encerradas. Devolve as que continuam abertas. */
async function settle(prisma, rows, { now = new Date() } = {}) {
  const abertas = []
  for (let i = 0; i < rows.length; i += 100) {
    const lote = rows.slice(i, i + 100)
    const ids = lote.map((r) => r.conversationId)
    const desde = new Date(Math.min(...lote.map((r) => new Date(r.createdAt).getTime())))
    const [convs, msgs] = await Promise.all([
      prisma.crmConversation.findMany({ where: { id: { in: ids } }, select: { id: true, userId: true, status: true, contact: { select: { archived: true } } } }),
      prisma.crmMessage.findMany({
        where: { conversationId: { in: ids }, fromMe: true, timestamp: { gt: desde }, source: { notIn: AUTO_SOURCES } },
        orderBy: { timestamp: "asc" },
        select: { conversationId: true, source: true, sentBySource: true, body: true, timestamp: true },
      }),
    ])
    const porConversa = new Map(convs.map((c) => [c.id, c]))
    for (const row of lote) {
      const conv = porConversa.get(row.conversationId)
      let motivo = null
      if (!conv) motivo = "conversa_removida"
      else if (["resolved", "archived"].includes(conv.status) || conv.contact?.archived) motivo = "conversa_encerrada"
      else {
        for (const m of msgs) {
          if (m.conversationId !== row.conversationId || new Date(m.timestamp) <= new Date(row.createdAt)) continue
          if (await escritaPorPessoa(prisma, row, m, now)) {
            motivo = "pessoa_respondeu"
            break
          }
        }
      }
      if (motivo) {
        await closeWhere(prisma, { id: row.id }, motivo)
        continue
      }
      // Lead passado para outro vendedor: a pendência acompanha a conversa.
      if (conv.userId && conv.userId !== row.userId) {
        await tableOf(prisma).updateMany({ where: { id: row.id }, data: { userId: conv.userId } })
        row.userId = conv.userId
      }
      abertas.push(row)
    }
  }
  return abertas
}

/** Uma pessoa acabou de escrever nesta conversa. Nunca lança. */
async function onHumanOutbound(prisma, conversationId) {
  const table = tableOf(prisma)
  if (!table || !conversationId) return
  try {
    await settle(prisma, await table.findMany({ where: { conversationId, status: "open" }, take: 1 }))
  } catch (err) {
    console.warn("[pendencias] resposta de pessoa:", err?.message || err)
  }
}

/**
 * O sistema vai mandar este texto ao lead sem gravá-lo na conversa (o eco volta como "celular").
 * Guarda o texto na pendência para ele não passar por resposta de uma pessoa. Nunca lança.
 */
async function noteAutoMessage(prisma, { conversationId, userId, phone, text }) {
  const table = tableOf(prisma)
  if (!table || !plain(text)) return
  try {
    let id = conversationId
    if (!id) {
      const digits = String(phone || "").replace(/\D/g, "")
      if (digits.length < 8) return
      id = (await prisma.crmConversation.findFirst({ where: { userId, remoteJid: `${digits}@s.whatsapp.net` }, select: { id: true } }))?.id
    }
    const [row] = id ? await table.findMany({ where: { conversationId: id, status: "open" }, take: 1 }) : []
    if (row) await table.updateMany({ where: { id: row.id }, data: { leadMessage: juntar(row.leadMessage, text) } })
  } catch (err) {
    console.warn("[pendencias] texto automático:", err?.message || err)
  }
}

/**
 * A IA foi ligada nesta conversa. Só fecha a pendência se o agente voltou mesmo a atender: com a tag
 * ATENDIMENTO HUMANO, ou com o agente ainda parado, ninguém responderia e o lead sumiria da lista. Nunca lança.
 */
async function closeIfAgentBack(prisma, conversationId, by = null) {
  if (!tableOf(prisma) || !conversationId) return 0
  try {
    const [conv, agente, sdr] = await Promise.all([
      prisma.crmConversation.findUnique({ where: { id: conversationId }, include: { contact: { include: { tags: { include: { tag: true } } } } } }),
      prisma.crmAiAgentConvState.findUnique({ where: { conversationId } }),
      prisma.crmAiSdrState.findUnique({ where: { conversationId } }),
    ])
    const comTag = (conv?.contact?.tags || []).some((l) => /atendimento humano/i.test(l.tag?.name || ""))
    if (comTag || agente?.humanSince || sdr?.enabled === false) return 0
    return await closeForConversation(prisma, conversationId, "devolvida_ao_agente", { by })
  } catch (err) {
    console.warn("[pendencias] IA ligada:", err?.message || err)
    return 0
  }
}

/** Prazo e lembretes do SDR, como publicados no painel. */
function politicaSdr() {
  const s = require("./crmAiSdrSettings").get()
  const prazo = Number(s["pendencia.prazoMin"]) || PRAZO_PADRAO
  const janela = { inicio: s["pendencia.janelaInicio"], fim: s["pendencia.janelaFim"] }
  const vezes = s["pendencia.lembrar"] ? Number(s["pendencia.maxLembretes"]) || 0 : 0
  return { prazo, janela, minutos: Array.from({ length: vezes }, (_, i) => prazo * (i + 1)) }
}

/**
 * Abre (ou atualiza) a pendência da conversa. Nunca lança: não pode derrubar o atendimento.
 *  - prazoMin: minutos até ser considerada atrasada (no SDR vem do painel).
 *  - lembra: false = o aviso já tem lembretes próprios (regra de passagem).
 *  - alertIssue: por que ninguém recebeu aviso. Uma passagem sem aviso não encobre outra que avisou.
 */
async function open(prisma, { system, agentId = null, conversation, reasonKey, reason, leadMessage = null, alertIssue = null, prazoMin = null, lembra = true, tz = R.TZ, now = new Date() }) {
  const table = tableOf(prisma)
  if (!table || !conversation?.id) return null
  try {
    const pol = system === "sdr" ? politicaSdr() : { prazo: Number(prazoMin) || PRAZO_PADRAO, janela: system === "legado" ? JANELA_PADRAO : { inicio: 0, fim: 0 }, minutos: [] }
    const reminders = lembra && pol.minutos.length ? { minutos: pol.minutos, ...pol.janela } : null
    const data = {
      system,
      agentId,
      contactId: conversation.contactId || null,
      reasonKey: String(reasonKey || "humano").slice(0, 80),
      reason: String(reason || "Passou para uma pessoa").replace(/\s+/g, " ").trim().slice(0, 300),
      leadMessage: leadMessage || null,
      alertIssue,
      // Campo Json: sem lembrete fica fora da gravação (nextReminderAt null já basta para não lembrar).
      ...(reminders ? { reminders } : {}),
      nextReminderAt: reminders ? R.horaLembrete(reminders, 0, now, tz) : null,
    }
    const [prev] = await settle(prisma, await table.findMany({ where: { conversationId: conversation.id, status: "open" }, take: 1 }), { now })
    if (prev) {
      if (alertIssue) return prev
      data.leadMessage = juntar(prev.leadMessage, leadMessage)
      // Confirmar um horário não cumpre outra promessa que já estava aberta.
      if (MOTIVOS_AGENDA.includes(data.reasonKey) && ![...MOTIVOS_AGENDA, "raul"].includes(prev.reasonKey)) data.reasonKey = prev.reasonKey
      // O lead espera desde a primeira promessa; lembretes em andamento não recomeçam.
      if (prev.reminders && reminders) Object.assign(data, { reminders: prev.reminders, nextReminderAt: prev.nextReminderAt })
      await table.updateMany({ where: { id: prev.id, status: "open" }, data })
      return { ...prev, ...data }
    }
    return await table.create({
      data: {
        ...data,
        userId: conversation.userId,
        conversationId: conversation.id,
        status: "open",
        openKey: conversation.id,
        dueAt: R.horaLembrete({ minutos: [pol.prazo], ...pol.janela }, 0, now, tz),
        remindersSent: 0,
        createdAt: now,
      },
    })
  } catch (err) {
    if (err?.code !== "P2002") console.warn("[pendencias] abrir:", err?.message || err)
    return null
  }
}

/** Depois de uma ferramenta do SDR: abre ou encerra a pendência conforme o que foi prometido ao lead. */
async function afterSdrTool(prisma, { conversation, toolName, args = {}, out }) {
  if (!out || !conversation?.id) return
  const abrir = (reasonKey, reason, extra = {}) => open(prisma, { system: "sdr", conversation, reasonKey, reason, leadMessage: out.leadMessage, ...extra })
  if (["criar_evento_call", "remarcar_evento_call"].includes(toolName) && out.ok) return closeForConversation(prisma, conversation.id, "call_agendada", { only: MOTIVOS_AGENDA })
  if (toolName === "enviar_pacote_raul" && "withinRaulHours" in out) return abrir("raul", "Ligação do Raul confirmada pelo lead", { alertIssue: out.ok ? null : "raul_nao_recebeu" })
  if (!out.ok) return
  if (toolName === "escalar_humano") return abrir("escalar_humano", args.reason || "Escalado pelo SDR")
  if (toolName === "interesse_consultoria") return abrir("interesse_consultoria", "Interesse na consultoria")
  if (toolName === "pedir_agendamento_manual") return abrir("agenda", "Pediu call: confirmar o horário")
  if (toolName === "avisar_leo" && out.pendingOkNao) return abrir("fora_da_agenda", "Pediu horário fora da agenda: responder OK ou NÃO")
  if (toolName === "acionar_regra" && out.handoff && !out.duplicado) {
    const regra = require("./crmAiSdrSettings").liveRules().find((r) => r.key === out.regra)
    return abrir(`regra:${out.regra}`, regra?.nome || out.regra, { lembra: !R.temLembretes(regra) })
  }
}

/** Resultado real do aviso de uma passagem por estágio (a pendência abre antes de o aviso sair). */
async function setAlertIssue(prisma, conversationId, alertIssue) {
  try {
    await tableOf(prisma)?.updateMany({ where: { conversationId, status: "open", alertIssue: "sem_aviso" }, data: { alertIssue } })
  } catch (err) {
    console.warn("[pendencias] aviso:", err?.message || err)
  }
}

/** Call confirmada por Leo ou Raul: cumprida só se o lead recebeu o link; senão ele continua esperando. Nunca lança. */
async function afterCallConfirmed(prisma, { conversation, meetLink, enviado, leadMessage, only, reason }) {
  if (meetLink && enviado) return closeForConversation(prisma, conversation.id, reason, { only })
  return open(prisma, {
    system: "sdr",
    conversation,
    reasonKey: "agenda",
    reason: enviado ? "Call confirmada: falta mandar o link do Meet" : "Call confirmada, mas a mensagem não chegou ao lead",
    leadMessage,
  })
}

/** O construtor mandou um re-alerta de SLA desta conversa. */
async function noteReminder(prisma, conversationId, now = new Date()) {
  const table = tableOf(prisma)
  if (!table) return
  const [row] = await table.findMany({ where: { conversationId, status: "open" }, take: 1 })
  if (row) await table.updateMany({ where: { id: row.id }, data: { remindersSent: row.remindersSent + 1, lastReminderAt: now } })
}

const tempo = (min) => (min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}` : `${Math.floor(min / 1440)} d ${Math.floor((min % 1440) / 60)} h`)

let lastSweep = 0
/** Fecha o que já foi respondido (1x por minuto) e manda os lembretes vencidos ao responsável. */
async function runDue(deps, { now = new Date(), force = false } = {}) {
  const { prisma } = deps
  const table = tableOf(prisma)
  if (!table) return 0
  if (force || Date.now() - lastSweep > 60_000) {
    lastSweep = Date.now()
    const lote = await table.findMany({ where: { status: "open" }, orderBy: { updatedAt: "asc" }, take: LIMITE })
    const abertas = await settle(prisma, lote, { now })
    // Passou do limite: manda os conferidos para o fim da fila, senão os mais novos nunca seriam vistos.
    if (lote.length === LIMITE) await table.updateMany({ where: { id: { in: abertas.map((r) => r.id) } }, data: { updatedAt: now } })
  }
  const due = await settle(prisma, await table.findMany({ where: { status: "open", system: "sdr", nextReminderAt: { lte: now } }, orderBy: { nextReminderAt: "asc" }, take: 20 }), { now })
  let sent = 0
  for (const row of due) {
    const lem = row.reminders
    const s = require("./crmAiSdrSettings").get()
    // Desligou no painel: os lembretes já marcados param também.
    if (!s["pendencia.lembrar"]) {
      await table.updateMany({ where: { id: row.id }, data: { nextReminderAt: null } })
      continue
    }
    if (!R.dentroDaJanela(lem, now)) {
      await table.updateMany({ where: { id: row.id, remindersSent: row.remindersSent }, data: { nextReminderAt: R.horaLembrete({ ...lem, minutos: [0.001] }, 0, now) } })
      continue
    }
    const n = row.remindersSent + 1
    // Reserva antes de enviar: dois laços nunca mandam o mesmo lembrete.
    const claim = await table.updateMany({
      where: { id: row.id, status: "open", remindersSent: row.remindersSent },
      data: { remindersSent: n, lastReminderAt: now, nextReminderAt: R.horaLembrete(lem, n, now) },
    })
    if (!claim.count) continue
    const conversation = await prisma.crmConversation.findUnique({ where: { id: row.conversationId }, include: { contact: true } })
    if (!conversation) continue
    const { conversationCrmUrl } = require("./crmAiSdrConfig")
    const min = Math.max(1, Math.round((now - new Date(row.createdAt)) / 60000))
    const nome = conversation.contact?.name || conversation.contact?.pushName || "Lead"
    await require("./alertRetry").alertLeo(deps, {
      conversation,
      kind: "pendencia",
      text: `⏰ Lembrete ${n} de ${lem.minutos.length}: ${nome} está esperando a gente há ${tempo(min)}\n📝 ${row.reason}\n🔗 ${conversationCrmUrl(conversation.id)}`,
    })
    sent += 1
  }
  return sent
}

/** Conversas com pendência aberta: nas métricas, quem espera a gente não é quem "parou de responder". Nunca lança. */
async function openConversationIds(prisma, userIds) {
  const table = tableOf(prisma)
  if (!table) return []
  try {
    const rows = await table.findMany({ where: { status: "open", userId: { in: [].concat(userIds) } }, select: { conversationId: true } })
    return rows.map((r) => r.conversationId)
  } catch (err) {
    console.warn("[pendencias] métricas:", err?.message || err)
    return []
  }
}

/** Contatos unificados (chamar DEPOIS da transação: um erro aqui não pode desfazer a união). Nunca lança. */
async function moveConversation(prisma, fromId, toId) {
  const table = tableOf(prisma)
  if (!table || !fromId || !toId || fromId === toId) return
  try {
    const [row] = await table.findMany({ where: { conversationId: fromId, status: "open" }, take: 1 })
    if (!row) return
    const [outra] = await table.findMany({ where: { conversationId: toId, status: "open" }, take: 1 })
    if (!outra) return void (await table.updateMany({ where: { id: row.id }, data: { conversationId: toId, openKey: toId } }))
    await closeWhere(prisma, { id: row.id }, "conversa_unificada")
  } catch (err) {
    console.warn("[pendencias] união de contatos:", err?.message || err)
  }
}

// ───────────────────────── painel ─────────────────────────

const nomeDe = (c) => c?.name || c?.pushName || "Lead"

/** Avisos internos que não chegaram ao responsável (na fila de reenvio ou esgotados). */
async function failedAlerts(prisma, where) {
  const { KIND_ALERT, STATUS } = require("./alertRetry")
  const rows = await prisma.crmDelivery.findMany({
    where: { ...where, kind: KIND_ALERT, status: { in: [STATUS.wait, STATUS.sending, STATUS.failed] } },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, conversationId: true, status: true, error: true, scheduledAt: true, createdAt: true },
  })
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversationId,
    desistiu: r.status === STATUS.failed,
    erro: r.error,
    proximaTentativa: r.status === STATUS.wait ? r.scheduledAt : null,
    criadoEm: r.createdAt,
  }))
}

/** where = escopo de contas da pessoa logada (readUserFilter). */
async function overview(prisma, where, { now = new Date() } = {}) {
  const table = tableOf(prisma)
  const total = await table.count({ where: { ...where, status: "open" } })
  const rows = await settle(prisma, await table.findMany({ where: { ...where, status: "open" }, orderBy: { createdAt: "asc" }, take: LIMITE }), { now })
  const avisos = await failedAlerts(prisma, where)
  const convs = await prisma.crmConversation.findMany({
    where: { id: { in: [...new Set([...rows, ...avisos].map((r) => r.conversationId))] } },
    select: { id: true, contact: { select: { name: true, pushName: true } } },
  })
  const nomes = new Map(convs.map((c) => [c.id, nomeDe(c.contact)]))
  const agentIds = [...new Set(rows.map((r) => r.agentId).filter(Boolean))]
  const agentes = agentIds.length ? await prisma.crmAiAgent.findMany({ where: { id: { in: agentIds } }, select: { id: true, name: true } }) : []
  const agenteDe = new Map(agentes.map((a) => [a.id, a.name]))
  return {
    total: Math.max(rows.length, total > LIMITE ? total : 0),
    itens: rows.map((r) => ({
      id: r.id,
      conversationId: r.conversationId,
      nome: nomes.get(r.conversationId) || "Lead",
      agente: r.system === "sdr" ? "SDR Vesto v2" : agenteDe.get(r.agentId) || "Agente",
      motivo: r.reason,
      desde: r.createdAt,
      minutos: Math.max(0, Math.round((now - new Date(r.createdAt)) / 60000)),
      atrasada: Boolean(r.dueAt && new Date(r.dueAt) <= now),
      lembretes: r.remindersSent,
      semAviso: r.alertIssue,
    })),
    avisos: avisos.map((a) => ({ ...a, nome: nomes.get(a.conversationId) || "Lead" })),
  }
}

/** Encerramento manual: para também os lembretes da regra de passagem e o re-alerta de SLA do construtor. */
async function closeManually(prisma, where, by) {
  const [row] = await tableOf(prisma).findMany({ where: { ...where, status: "open" }, take: 1 })
  if (!row) return false
  if (!(await closeWhere(prisma, { id: row.id }, "encerrada_no_painel", by))) return false
  await require("./handoffRuns").closeForConversation(prisma, row.conversationId, "encerrada_no_painel")
  await prisma.crmAiAgentConvState.updateMany({ where: { conversationId: row.conversationId }, data: { slaDueAt: null } })
  return true
}

module.exports = {
  open,
  settle,
  afterSdrTool,
  onHumanOutbound,
  closeForConversation,
  closeIfAgentBack,
  closeManually,
  noteAutoMessage,
  setAlertIssue,
  afterCallConfirmed,
  noteReminder,
  runDue,
  openConversationIds,
  moveConversation,
  overview,
}

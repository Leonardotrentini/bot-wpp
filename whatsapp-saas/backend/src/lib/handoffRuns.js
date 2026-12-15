/**
 * Acionamentos das regras de passagem: um aviso por evento, coleta de um dado e lembretes.
 *
 * Tabela CrmHandoffRun. Enquanto um acionamento está aberto, a mesma regra não avisa de novo na mesma
 * conversa. Ele fecha quando uma PESSOA responde o lead, quando a conversa volta para o agente ou depois
 * de 24 h. Nada aqui escreve para o lead: só para o responsável.
 */

const R = require("./handoffRules")

const DAY_MS = 24 * 3600000
/** Envios que não são de uma pessoa. O que alguém manda pelo conector MCP é resposta de pessoa. */
const AUTO_SOURCES = ["ai", "ai_sdr", "sdr", "flow", "agent_media", "import"]
const AUTO_AUTHORS = ["agente_ia", "fluxo", "sdr"]

const tableOf = (prisma) => prisma?.crmHandoffRun || null
const plain = (s) => String(s || "").replace(/\s+/g, " ").trim()
/** É a mensagem da regra, inteira ou um dos balões em que ela foi dividida? */
const isOwnText = (body, leadMessage) => {
  const b = plain(body)
  const own = plain(leadMessage)
  return Boolean(own) && (b === own || (b.length >= 15 && own.includes(b)))
}

/** Fecha e libera a regra para um novo evento. */
async function close(prisma, run, reason) {
  await tableOf(prisma).updateMany({
    where: { id: run.id, status: "open" },
    data: { status: "closed", openKey: null, nextReminderAt: null, closedAt: new Date(), closedReason: reason },
  })
}

/** Conversa voltou para o agente (ou alguém assumiu): fecha tudo que estava aberto nela. */
async function closeForConversation(prisma, conversationId, reason) {
  const table = tableOf(prisma)
  if (!table || !conversationId) return 0
  const out = await table.updateMany({
    where: { conversationId, status: "open" },
    data: { status: "closed", openKey: null, nextReminderAt: null, closedAt: new Date(), closedReason: reason },
  })
  return out.count
}

/** Uma pessoa já escreveu para o lead depois do acionamento? */
async function personAnswered(prisma, run) {
  const rows = await prisma.crmMessage.findMany({
    where: { conversationId: run.conversationId, fromMe: true, timestamp: { gt: run.createdAt } },
    orderBy: { timestamp: "desc" },
    take: 30,
    select: { source: true, sentBySource: true, body: true },
  })
  return rows.some(
    (m) =>
      !AUTO_SOURCES.includes(String(m.source || "")) &&
      !AUTO_AUTHORS.includes(String(m.sentBySource || "")) &&
      // Eco da própria mensagem da regra, que o WhatsApp devolve sem autor por alguns instantes.
      !isOwnText(m.body, run.leadMessage),
  )
}

/**
 * Abre o acionamento. Devolve { run } ou { duplicado: true } se a regra já avisou neste evento.
 * collected = valor do dado, se o lead já disse na mesma fala (aí não há o que esperar).
 */
async function open(prisma, { system, agentId = null, conversation, regra, vars, modelo, aviso, leadMessage = null, collected = null, tz = R.TZ, now = new Date() }) {
  const table = tableOf(prisma)
  if (!table) return { run: null }
  const openKey = `${system}:${conversation.id}:${regra.key}`
  const prev = await table.findFirst({ where: { openKey } })
  if (prev) {
    const velho = now.getTime() - new Date(prev.createdAt).getTime() > DAY_MS
    if (!velho && !(await personAnswered(prisma, prev))) return { duplicado: true }
    await close(prisma, prev, velho ? "venceu" : "pessoa_respondeu")
  }
  const coleta = R.temColeta(regra)
  try {
    const run = await table.create({
      data: {
        system,
        agentId,
        userId: conversation.userId,
        conversationId: conversation.id,
        contactId: conversation.contactId || null,
        ruleKey: regra.key,
        ruleName: regra.nome || regra.key,
        rule: regra, // cópia: mudar a regra depois não altera um acionamento em andamento
        vars,
        alertTemplate: modelo,
        alertText: aviso,
        leadMessage,
        timezone: tz,
        status: "open",
        openKey,
        collectStatus: coleta ? (collected ? "done" : "waiting") : null,
        collected: coleta ? collected : null,
        remindersSent: 0,
        nextReminderAt: R.temLembretes(regra) ? R.horaLembrete(regra.acao.lembretes, 0, now, tz) : null,
        createdAt: now,
      },
    })
    return { run }
  } catch (err) {
    if (err?.code === "P2002") return { duplicado: true } // outro processo abriu no mesmo instante
    throw err
  }
}

/** Manda um aviso ligado ao acionamento para quem recebe naquele sistema. Falhou = fica na fila de reenvio. */
async function notify(deps, run, text, kind) {
  const conversation = await deps.prisma.crmConversation.findUnique({ where: { id: run.conversationId } })
  if (!conversation) return
  if (run.system === "sdr") {
    await require("./alertRetry").alertLeo(deps, { conversation, text, kind })
    return
  }
  const hit = await require("./agents/store").loadPublished(deps.prisma, run.agentId)
  if (!hit) return
  await require("./agents/crmOps").sendAlertText(deps, {
    conv: conversation,
    agent: hit.agent,
    config: hit.config,
    tipo: run.rule?.acao?.alertaTipo || "humano",
    motivo: `${run.ruleName} (${kind})`,
    text,
  })
}

/**
 * O lead escreveu: se uma regra está esperando um dado, guarda e repassa ao responsável (uma vez).
 * Roda antes das travas do agente, porque nessa hora a conversa já está com uma pessoa.
 */
async function onLeadMessage(deps, { conversationId, message }) {
  const { prisma } = deps
  const table = tableOf(prisma)
  if (!table || !conversationId || !message || message.fromMe) return null
  const runs = await table.findMany({ where: { conversationId, status: "open", collectStatus: "waiting" }, orderBy: { createdAt: "asc" }, take: 5 })
  for (const run of runs) {
    if (Date.now() - new Date(run.createdAt).getTime() > DAY_MS) {
      await close(prisma, run, "venceu")
      continue
    }
    if (await personAnswered(prisma, run)) {
      await close(prisma, run, "pessoa_respondeu")
      continue
    }
    const coletar = run.rule.acao.coletar
    const valor = R.valorColetado(coletar, message.body)
    if (!valor) continue
    const claim = await table.updateMany({ where: { id: run.id, collectStatus: "waiting" }, data: { collectStatus: "done", collected: valor } })
    if (!claim.count) continue // a mesma mensagem já foi tratada em paralelo
    const vars = { ...run.vars, [coletar.chave]: valor, dado: coletar.nome || coletar.chave, valor, frase_lead: String(message.body).slice(0, 300) }
    // Os próximos lembretes já saem com o dado.
    const novas = { ...run.vars, [coletar.chave]: valor }
    await table.updateMany({ where: { id: run.id }, data: { vars: novas, alertText: R.preencherLinhas(run.alertTemplate, novas) } })
    await notify(deps, run, R.avisoColeta(run.rule, vars), "dado_coletado")
    return { run: run.id, valor }
  }
  return null
}

/** Mensagens do lead que chegaram enquanto a regra era acionada (o acionamento ainda não existia). */
async function catchUp(deps, { conversationId, since }) {
  if (!tableOf(deps.prisma)) return
  const rows = await deps.prisma.crmMessage.findMany({
    where: { conversationId, fromMe: false, createdAt: { gt: since } },
    orderBy: { timestamp: "asc" },
    take: 10,
  })
  for (const message of rows) if (await onLeadMessage(deps, { conversationId, message })) return
}

/** Lembretes vencidos (chamado pelo laço de envios). */
async function runDueReminders(deps, { now = new Date() } = {}) {
  const { prisma } = deps
  const table = tableOf(prisma)
  if (!table) return 0
  const due = await table.findMany({ where: { status: "open", nextReminderAt: { lte: now } }, orderBy: { nextReminderAt: "asc" }, take: 20 })
  let sent = 0
  for (const run of due) {
    const lem = run.rule.acao.lembretes
    const tz = run.timezone || R.TZ
    if (await personAnswered(prisma, run)) {
      await close(prisma, run, "pessoa_respondeu")
      continue
    }
    // Servidor ficou parado e acordou fora do horário: espera a abertura.
    if (!R.dentroDaJanela(lem, now, tz)) {
      await table.updateMany({ where: { id: run.id, remindersSent: run.remindersSent }, data: { nextReminderAt: R.horaLembrete({ ...lem, minutos: [0.001] }, 0, now, tz) } })
      continue
    }
    const n = run.remindersSent + 1
    // Reserva antes de enviar: dois laços nunca mandam o mesmo lembrete.
    const claim = await table.updateMany({
      where: { id: run.id, status: "open", remindersSent: run.remindersSent },
      data: { remindersSent: n, nextReminderAt: R.horaLembrete(lem, n, now, tz) },
    })
    if (!claim.count) continue
    const text = R.textoLembrete({ aviso: run.alertText, n, total: R.listaMinutos(lem).length, desde: new Date(run.createdAt), now })
    await notify(deps, run, text, "lembrete").catch((err) => console.warn("[regras] lembrete:", err?.message || err))
    sent += 1
  }
  return sent
}

module.exports = { open, onLeadMessage, catchUp, runDueReminders, closeForConversation, personAnswered }

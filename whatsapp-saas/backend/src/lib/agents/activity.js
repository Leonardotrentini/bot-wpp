/**
 * Atividade (seção 14): tokens e custo por dia, contagens, A/B da abertura, funil, gasto do mês x teto.
 * Tudo filtrado por agente E empresa.
 */

const { dayKey } = require("./timeutil")
const store = require("./store")
const cfgLib = require("./config")

const REPLY_TYPES = ["resposta", "abertura", "rascunho_aprovado"]

async function activity(prisma, { agentId, organizationId, dias = 14, now = new Date() }) {
  const agent = await store.getAgentForOrg(prisma, agentId, organizationId)
  const n = Math.max(1, Math.min(90, Number(dias) || 14))
  const since = new Date(now.getTime() - n * 86400000)
  const config = (await store.publishedConfig(prisma, agent)) || (agent.draftConfig ? cfgLib.normalizeConfig(agent.draftConfig) : cfgLib.blankConfig())
  const tz = config.equipe.timezone
  const events = await prisma.crmAiAgentEvent.findMany({
    where: { agentId, organizationId, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    select: { type: true, conversationId: true, costUsd: true, inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, model: true, payload: true, createdAt: true },
  })
  const byDay = new Map()
  const byModel = new Map()
  const totals = { custoUsd: 0, tokensEntrada: 0, tokensSaida: 0, tokensCache: 0, conversas: 0, respostas: 0, followUps: 0, escalacoes: 0, erros: 0, simulacoes: 0, ignorados: 0 }
  const convs = new Set()
  const ignoredReasons = {}
  for (let i = n - 1; i >= 0; i--) {
    const k = dayKey(new Date(now.getTime() - i * 86400000), tz)
    byDay.set(k, { dia: k, custoUsd: 0, tokensEntrada: 0, tokensSaida: 0, respostas: 0, followUps: 0, escalacoes: 0, erros: 0, conversas: new Set() })
  }
  for (const e of events) {
    const k = dayKey(new Date(e.createdAt), tz)
    const d = byDay.get(k) || byDay.set(k, { dia: k, custoUsd: 0, tokensEntrada: 0, tokensSaida: 0, respostas: 0, followUps: 0, escalacoes: 0, erros: 0, conversas: new Set() }).get(k)
    const cost = Number(e.costUsd || 0)
    d.custoUsd += cost
    d.tokensEntrada += e.inputTokens || 0
    d.tokensSaida += e.outputTokens || 0
    totals.custoUsd += cost
    totals.tokensEntrada += e.inputTokens || 0
    totals.tokensSaida += e.outputTokens || 0
    totals.tokensCache += e.cacheReadTokens || 0
    if (e.model) {
      const m = byModel.get(e.model) || { modelo: e.model, chamadas: 0, custoUsd: 0 }
      m.chamadas += 1
      m.custoUsd += cost
      byModel.set(e.model, m)
    }
    if (REPLY_TYPES.includes(e.type)) {
      d.respostas += 1
      totals.respostas += 1
      if (e.conversationId) {
        d.conversas.add(e.conversationId)
        convs.add(e.conversationId)
      }
    } else if (e.type === "follow_up" || e.type === "marco") {
      d.followUps += 1
      totals.followUps += 1
    } else if (e.type === "escalou") {
      d.escalacoes += 1
      totals.escalacoes += 1
    } else if (e.type === "erro" || e.type === "sem_chave") {
      d.erros += 1
      totals.erros += 1
    } else if (e.type === "simulacao") totals.simulacoes += 1
    else if (e.type === "ignorado") {
      totals.ignorados += 1
      const r = e.payload?.motivo || "outro"
      ignoredReasons[r] = (ignoredReasons[r] || 0) + 1
    }
  }
  totals.conversas = convs.size

  // A/B da abertura: por variante, quantas aberturas e quantas converteram (estado das conversas).
  const states = await prisma.crmAiAgentConvState.findMany({
    where: { agentId, organizationId, openingSentAt: { gte: since } },
    select: { abVariant: true, abConverted: true },
  })
  const ab = {}
  for (const s of states) {
    if (!s.abVariant) continue
    ab[s.abVariant] = ab[s.abVariant] || { variante: s.abVariant, aberturas: 0, conversoes: 0 }
    ab[s.abVariant].aberturas += 1
    if (s.abConverted) ab[s.abVariant].conversoes += 1
  }
  for (const v of Object.values(ab)) v.taxa = v.aberturas ? v.conversoes / v.aberturas : 0

  // Funil atual (conversas por estágio).
  const all = await prisma.crmAiAgentConvState.findMany({ where: { agentId, organizationId }, select: { stageKey: true, humanSince: true, pausedUntil: true, enabled: true } })
  const funil = config.funil.estagios.map((s) => ({ key: s.key, nome: s.nome, quemAtua: s.quemAtua, conversas: all.filter((x) => x.stageKey === s.key).length }))
  const comHumano = all.filter((x) => x.humanSince).length
  const pausadas = all.filter((x) => x.pausedUntil && new Date(x.pausedUntil) > now).length
  // Conversas do quadro com o interruptor "Atendimento por IA" desligado (o agente não responde nelas).
  const iaDesligada = all.filter((x) => x.enabled === false).length

  // Gasto do mês da EMPRESA (todos os agentes) x teto.
  const keysRow = await prisma.organizationAgentKeys.findUnique({ where: { organizationId } })
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 3))
  const agg = await prisma.crmAiAgentEvent.aggregate({ where: { organizationId, createdAt: { gte: monthStart } }, _sum: { costUsd: true } })
  const gastoMes = Number(agg?._sum?.costUsd || 0)

  return {
    agente: { id: agent.id, name: agent.name, status: agent.status },
    periodoDias: n,
    totais: totals,
    porDia: [...byDay.values()].map((d) => ({ ...d, conversas: d.conversas.size })),
    porModelo: [...byModel.values()].sort((a, b) => b.custoUsd - a.custoUsd),
    ab: Object.values(ab),
    funil,
    comHumano,
    pausadas,
    iaDesligada,
    ignorados: ignoredReasons,
    mes: { gastoUsd: gastoMes, tetoUsd: keysRow?.monthlyBudgetUsd ?? null, acaoNoTeto: keysRow?.budgetAction || "pausar", pct: keysRow?.monthlyBudgetUsd ? gastoMes / keysRow.monthlyBudgetUsd : null },
  }
}

/** Log de eventos (paginado) com filtros simples. */
async function events(prisma, { agentId, organizationId, type = null, conversationId = null, cursor = null, take = 50 }) {
  await store.getAgentForOrg(prisma, agentId, organizationId)
  const where = { agentId, organizationId }
  if (type) where.type = type
  if (conversationId) where.conversationId = conversationId
  if (cursor) where.createdAt = { lt: new Date(cursor) }
  const rows = await prisma.crmAiAgentEvent.findMany({ where, orderBy: { createdAt: "desc" }, take: Math.min(200, Number(take) || 50) })
  return { items: rows, nextCursor: rows.length ? rows[rows.length - 1].createdAt : null }
}

/** Conversas atendidas pelo agente, com estágio, situação e próximo follow-up. */
async function conversations(prisma, { agentId, organizationId, filtro = "todas", take = 100 }) {
  await store.getAgentForOrg(prisma, agentId, organizationId)
  const where = { agentId, organizationId }
  const now = new Date()
  if (filtro === "humano") where.humanSince = { not: null }
  else if (filtro === "pausadas") where.pausedUntil = { gt: now }
  else if (filtro === "ativas") Object.assign(where, { humanSince: null, enabled: true })
  const rows = await prisma.crmAiAgentConvState.findMany({ where, orderBy: { updatedAt: "desc" }, take: Math.min(300, Number(take) || 100) })
  const ids = rows.map((r) => r.conversationId)
  const [pend, convs] = await Promise.all([
    prisma.crmDelivery.findMany({ where: { conversationId: { in: ids }, status: "pending", kind: { in: ["agent", "agent_fu"] } }, orderBy: { scheduledAt: "asc" }, select: { conversationId: true, scheduledAt: true, kind: true, actionPayload: true } }),
    prisma.crmConversation.findMany({ where: { id: { in: ids } }, select: { id: true, contact: { select: { name: true, pushName: true, savedName: true, phone: true } } } }),
  ])
  const nextBy = new Map()
  for (const p of pend) if (!nextBy.has(p.conversationId)) nextBy.set(p.conversationId, p)
  const convBy = new Map(convs.map((c) => [c.id, c]))
  return rows.map((r) => {
    const c = convBy.get(r.conversationId)
    const n = nextBy.get(r.conversationId)
    return {
      conversationId: r.conversationId,
      nome: c?.contact?.savedName || c?.contact?.name || c?.contact?.pushName || "",
      telefone: c?.contact?.phone || "",
      estagio: r.stageKey,
      humano: Boolean(r.humanSince),
      motivoHumano: r.humanReason,
      pausadaAte: r.pausedUntil && new Date(r.pausedUntil) > now ? r.pausedUntil : null,
      desligada: r.enabled === false,
      modo: r.modeOverride,
      toques: r.fuTouches,
      proximo: n ? { quando: n.scheduledAt, tipo: n.kind === "agent" ? "resposta" : n.actionPayload?.marco ? "marco" : "follow-up" } : null,
      atualizadoEm: r.updatedAt,
    }
  })
}

module.exports = { activity, events, conversations }

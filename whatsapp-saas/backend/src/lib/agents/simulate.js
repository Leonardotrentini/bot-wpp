/**
 * Simulador (seção 13): roda o RASCUNHO (ou a versão publicada) sem enviar nada e sem tocar no CRM.
 *  - simulate: conversa digitada no painel, com estado inicial opcional e "tempo passando" (follow-ups previstos).
 *  - replay: pega uma conversa real (da própria empresa) e mostra o que o agente teria respondido em cada vez do lead.
 * Custos de simulação usam a chave da empresa e entram na Atividade como tipo "simulacao".
 */

const cfgLib = require("./config")
const creds = require("./credentials")
const store = require("./store")
const { buildHistory, composeReply, matchAdPhrase } = require("./compose")
const { createExecutor } = require("./tools")
const { stageByKey, previewPrompt, fill, baseVars } = require("./prompt")
const { clampToWindow, unitMs, fmtLocal, inHourWindow } = require("./timeutil")
const fu = require("./followup")
const atalhos = require("./quickReplies")

const MAX_SIM_MESSAGES = 60
const MAX_REPLAY_TURNS = 5

function toRows(mensagens, now) {
  const base = now.getTime() - mensagens.length * 60000
  return mensagens.slice(-MAX_SIM_MESSAGES).map((m, i) => ({
    id: `sim_${i}`,
    fromMe: m.de === "agente" || m.from === "agent" || m.fromMe === true,
    type: m.tipo || "text",
    body: String(m.texto ?? m.text ?? ""),
    timestamp: m.at ? new Date(m.at) : new Date(base + i * 60000),
    source: "sim",
  }))
}

async function resolveConfig(prisma, agent, { usarPublicada = false } = {}) {
  if (usarPublicada) {
    const pub = await store.publishedConfig(prisma, agent)
    if (!pub) throw store.httpError(400, "NO_VERSION", "Este agente ainda não tem versão publicada.")
    return pub
  }
  if (agent.draftConfig) return cfgLib.normalizeDraft(agent.draftConfig)
  const pub = await store.publishedConfig(prisma, agent)
  if (!pub) throw store.httpError(400, "NO_DRAFT", "Nada para simular.")
  return pub
}

/** No simulador, a oferta "só testes" vale como ligada. O atendimento real nunca passa por aqui. */
function comOfertasDeTeste(config) {
  if (!config.conhecimento.ofertasRoteiro?.length) return config
  return { ...config, conhecimento: { ...config.conhecimento, ofertasRoteiro: require("../offers").paraTeste(config.conhecimento.ofertasRoteiro) } }
}

async function keysOrThrow(prisma, agent, config) {
  const keys = await creds.resolveOrgKeys(prisma, agent.organizationId)
  const missing = creds.missingKeyReasons(config, keys)
  if (missing.length) throw store.httpError(400, "NO_KEY", missing[0], { reasons: missing })
  return keys
}

/** Prevê os próximos toques de follow-up para o estágio (o "tempo passando"). */
function forecastFollowUps(config, stageKey, from, { horas = 24 * 40 } = {}) {
  const seq = fu.sequenceFor(config, stageKey)
  const out = []
  let t = from
  for (let i = 0; i < seq.touches.length; i++) {
    const touch = seq.touches[i]
    const raw = new Date(t.getTime() + unitMs(touch.apos, touch.unidade))
    const at = clampToWindow(raw, config.followUp.janela, { spreadMin: config.followUp.distribuirMin, tz: config.equipe.timezone, rand: () => 0.5 })
    if (at - from > horas * 3600000) break
    out.push({ toque: i + 1, quando: at.toISOString(), quandoTexto: fmtLocal(at, config.equipe.timezone), angulo: touch.angulo, foraJanelaAjustado: at.getTime() !== raw.getTime() })
    t = at
  }
  if (seq.ultimo && out.length === seq.touches.length) {
    const st = seq.ultimo.estagio ? stageByKey(config, seq.ultimo.estagio) : null
    out.push({ depoisDoUltimo: true, estagio: st?.nome || null, tags: seq.ultimo.addTags || [] })
  }
  return out
}

async function runTurn(prisma, { agent, config, keys, rows, state, lead, now, mode = "reply", touch = null, fetchImpl, quickReplies = [] }) {
  const deps = { prisma, fetchImpl }
  const hist = await buildHistory({ deps, conversationId: null, config, keys, state, processMedia: false, rows, fetchImpl })
  const executor = createExecutor({ deps: null, conversation: null, agent, config, state, simulate: true, lead, quickReplies, now })
  const res = await composeReply({
    config,
    history: hist.messages,
    lead,
    state: { ...state, ficha: state.ficha || {}, marcos: state.marcos || [] },
    keys,
    executor,
    mode,
    touch,
    now,
    quickReplies,
    adPhrase: matchAdPhrase(config, hist.firstInbound),
    fetchImpl,
  })
  return res
}

/** Os mesmos atalhos do atendimento: os das contas do agente e os do dono da empresa. */
async function atalhosDoAgente(prisma, agent, config, userIds) {
  if (!config.ferramentas.enviar_atalho.ativo) return []
  return atalhos.listar(prisma, { organizationId: agent.organizationId, userIds })
}

function summarizeEffects(config, state, fx) {
  const stageKey = fx.stageKey || state.stageKey
  const st = stageByKey(config, stageKey)
  return {
    estagio: st ? { key: st.key, nome: st.nome, quemAtua: st.quemAtua } : null,
    parou: fx.stop,
    passouParaHumano: fx.escalation || null,
    tagsAdicionadas: fx.tagsAdded,
    tagsRemovidas: fx.tagsRemoved,
    ficha: fx.ficha,
    marcos: fx.marcos,
    alertas: fx.alerts,
    atalho: fx.quickReply || null,
  }
}

async function logSimCost(prisma, agent, res, extra) {
  if (!res?.costUsd) return
  await require("./crmOps").logEvent(prisma, { agent, type: "simulacao", payload: extra, usage: res.usage, model: res.model || null, costUsd: res.costUsd })
}

/**
 * body: { mensagens: [{de:'lead'|'agente', texto}], usarPublicada, estado: {stageKey, ficha, marcos, fuTouches},
 *         lead: {nome, telefone, tags}, avancarHoras (simula tempo sem resposta → gera o toque de FU), agora }
 */
async function simulate(prisma, { agentId, organizationId, body = {}, actor = null, channel = "painel", fetchImpl = fetch }) {
  const agent = await store.getAgentForOrg(prisma, agentId, organizationId)
  const config = comOfertasDeTeste(await resolveConfig(prisma, agent, { usarPublicada: body.usarPublicada }))
  const keys = await keysOrThrow(prisma, agent, config)
  const now = body.agora ? new Date(body.agora) : new Date()
  const mensagens = Array.isArray(body.mensagens) ? body.mensagens : []
  if (!mensagens.length) throw store.httpError(400, "VALIDATION", "Escreva ao menos uma mensagem do lead.")
  const state = {
    stageKey: body.estado?.stageKey && stageByKey(config, body.estado.stageKey) ? body.estado.stageKey : config.funil.estagioInicial,
    ficha: body.estado?.ficha || {},
    marcos: body.estado?.marcos || [],
    fuTouches: Number(body.estado?.fuTouches || 0),
    counters: {},
  }
  const lead = { nome: body.lead?.nome || "Lead de teste", telefone: body.lead?.telefone || "", tags: body.lead?.tags || [] }
  const rows = toRows(mensagens, now)
  const quickReplies = await atalhosDoAgente(prisma, agent, config, config.escopo.contas || [])
  const lastIsLead = rows.length && !rows[rows.length - 1].fromMe
  const avancar = Number(body.avancarHoras || 0)

  let res
  let mode = "reply"
  let touch = null
  let quando = now
  const avisos = []
  if (!cfgLib.usaRegrasNovas(config) && config.humano.gatilhos.some((g) => g.ativo && g.acao?.parar === false)) {
    avisos.push('Nesta versão publicada o agente para depois de qualquer gatilho, mesmo com "para de responder" desligado. Publique de novo para valer.')
  }
  if (avancar > 0 || !lastIsLead) {
    // Tempo passando sem resposta do lead: qual toque sairia e com que texto.
    mode = "fu"
    const seq = fu.sequenceFor(config, state.stageKey)
    const t = seq.touches[state.fuTouches]
    if (!t) {
      return { ok: true, modo: "fu", nadaAEnviar: true, motivo: "Este estágio não tem mais toques de follow-up.", previsao: forecastFollowUps(config, state.stageKey, now) }
    }
    quando = clampToWindow(new Date(now.getTime() + unitMs(t.apos, t.unidade)), config.followUp.janela, { spreadMin: config.followUp.distribuirMin, tz: config.equipe.timezone, rand: () => 0.5 })
    if (avancar > 0 && quando - now > avancar * 3600000) {
      return { ok: true, modo: "fu", nadaAEnviar: true, motivo: `Em ${avancar} h ainda não sai toque (o próximo sai ${fmtLocal(quando, config.equipe.timezone)}).`, previsao: forecastFollowUps(config, state.stageKey, now) }
    }
    touch = { angulo: t.angulo }
    res = await runTurn(prisma, { agent, config, keys, rows, state, lead, now: quando, mode, touch, fetchImpl, quickReplies })
  } else {
    if (!config.followUp.responderForaJanela && !inHourWindow(now, config.followUp.janela, config.equipe.timezone)) avisos.push("Fora da janela de atendimento: na vida real esta resposta sairia na abertura.")
    // Abertura fixa: primeira mensagem do lead numa conversa nova.
    const hadOutbound = rows.some((r) => r.fromMe)
    if (config.mensagens.abertura.ativo && !hadOutbound) {
      const vs = (config.mensagens.abertura.variantes || []).filter((v) => v.ativo !== false && (v.baloes || []).some((b) => String(b || "").trim()))
      const v = vs.find((x) => x.key === body.variante) || vs[0]
      if (v) {
        const balloons = v.baloes.map((b) => fill(b, { ...baseVars(config), nome: lead.nome })).filter((b) => b.trim())
        await store.audit(prisma, { organizationId, agentId, actor, channel, action: "simular", detail: { modo: "abertura", variante: v.key } })
        return { ok: true, modo: "abertura", variante: v.key, variantes: vs.map((x) => x.key), baloes: balloons, acoes: [], efeitos: summarizeEffects(config, state, { tagsAdded: [], tagsRemoved: [], ficha: {}, marcos: [], alerts: [] }), custoUsd: 0, previsao: forecastFollowUps(config, state.stageKey, now), avisos }
      }
    }
    res = await runTurn(prisma, { agent, config, keys, rows, state, lead, now, fetchImpl, quickReplies })
  }
  await logSimCost(prisma, agent, res, { canal: channel, modo: mode })
  await store.audit(prisma, { organizationId, agentId, actor, channel, action: "simular", detail: { modo: mode, mensagens: rows.length, custo: res.costUsd || 0 } })
  const fx = res.effects
  const novoEstagio = fx.stageKey || state.stageKey
  return {
    ok: res.ok,
    modo: mode,
    quando: quando.toISOString(),
    quandoTexto: fmtLocal(quando, config.equipe.timezone),
    baloes: res.balloons,
    acoes: res.actions.map((a) => ({ ferramenta: a.tool, entrada: a.input, resultado: a.out })),
    efeitos: summarizeEffects(config, state, fx),
    modelo: res.model,
    usouReserva: Boolean(res.usedReserve),
    usouModeloReserva: Boolean(res.usedFallback),
    erro: res.error || null,
    tokens: res.usage,
    custoUsd: res.costUsd || 0,
    previsao: fx.stop ? [] : forecastFollowUps(config, novoEstagio, quando),
    avisos,
  }
}

/** Replay: conversa real da empresa, rodando a config do rascunho nas últimas N vezes do lead. */
async function replay(prisma, { agentId, organizationId, conversationId, turnos = 1, usarPublicada = false, actor = null, channel = "painel", fetchImpl = fetch }) {
  const agent = await store.getAgentForOrg(prisma, agentId, organizationId)
  const config = comOfertasDeTeste(await resolveConfig(prisma, agent, { usarPublicada }))
  const conv = await prisma.crmConversation.findUnique({ where: { id: conversationId }, include: { contact: { include: { tags: { include: { tag: true } } } } } })
  if (!conv) throw store.httpError(404, "NOT_FOUND", "Conversa não encontrada.")
  const member = await prisma.organizationMember.findFirst({ where: { organizationId, userId: conv.userId } })
  if (!member) throw store.httpError(404, "NOT_FOUND", "Conversa não encontrada.") // outra empresa: nem confirma que existe
  const keys = await keysOrThrow(prisma, agent, config)
  const all = await prisma.crmMessage.findMany({
    where: { conversationId },
    orderBy: { timestamp: "asc" },
    select: { id: true, userId: true, conversationId: true, fromMe: true, type: true, body: true, mediaMime: true, timestamp: true, source: true, sentBySource: true, messageId: true, raw: true },
  })
  if (!all.length) throw store.httpError(400, "EMPTY", "Conversa sem mensagens.")
  // Pontos de corte: o fim de cada bloco de mensagens do lead.
  const cuts = []
  for (let i = 0; i < all.length; i++) if (!all[i].fromMe && (i === all.length - 1 || all[i + 1].fromMe)) cuts.push(i)
  const n = Math.max(1, Math.min(MAX_REPLAY_TURNS, Number(turnos) || 1))
  const chosen = cuts.slice(-n)
  const lead = {
    nome: conv.contact?.savedName || conv.contact?.name || conv.contact?.pushName || "",
    telefone: String(conv.contact?.phone || "").replace(/\D/g, ""),
    tags: (conv.contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
  }
  const st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId } })
  const state = { stageKey: st?.organizationId === organizationId && st?.stageKey ? st.stageKey : config.funil.estagioInicial, ficha: st?.organizationId === organizationId ? st?.ficha || {} : {}, marcos: [], counters: {} }
  const limit = Number(config.cerebro.contexto || 30)
  const quickReplies = await atalhosDoAgente(prisma, agent, config, [conv.userId])
  const turns = []
  let total = 0
  for (const idx of chosen) {
    const rows = all.slice(Math.max(0, idx + 1 - limit), idx + 1)
    const now = new Date(new Date(all[idx].timestamp).getTime() + 20000)
    const hist = await buildHistory({ deps: { prisma }, conversationId, config, keys, state, processMedia: true, rows, fetchImpl })
    const executor = createExecutor({ deps: null, conversation: null, agent, config, state, simulate: true, lead, quickReplies, now })
    const res = await composeReply({ config, history: hist.messages, lead, state, keys, executor, mode: "reply", now, quickReplies, adPhrase: matchAdPhrase(config, hist.firstInbound), fetchImpl })
    const real = []
    for (let j = idx + 1; j < all.length && all[j].fromMe; j++) real.push({ texto: all[j].body || `[${all[j].type}]`, origem: all[j].sentBySource || all[j].source || null })
    total += (res.costUsd || 0) + (hist.extraCost || 0)
    await logSimCost(prisma, agent, { ...res, costUsd: (res.costUsd || 0) + (hist.extraCost || 0) }, { canal: channel, modo: "replay", conversationId })
    turns.push({
      leadDisse: all.slice(Math.max(0, idx - 3), idx + 1).filter((m) => !m.fromMe).map((m) => m.body || `[${m.type}]`),
      em: all[idx].timestamp,
      agenteResponderia: res.balloons,
      acoes: res.actions.map((a) => ({ ferramenta: a.tool, entrada: a.input, resultado: a.out })),
      efeitos: summarizeEffects(config, state, res.effects),
      respostaReal: real,
      midia: hist.media,
      erro: res.error || null,
      custoUsd: (res.costUsd || 0) + (hist.extraCost || 0),
    })
  }
  await store.audit(prisma, { organizationId, agentId, actor, channel, action: "replay", detail: { conversationId, turnos: turns.length, custo: total } })
  return { ok: true, conversationId, lead: { nome: lead.nome }, turnos: turns, custoUsd: total }
}

function promptPreview(prisma, config, opts = {}) {
  return previewPrompt(config, opts)
}

module.exports = { simulate, replay, forecastFollowUps, promptPreview, resolveConfig, MAX_REPLAY_TURNS }

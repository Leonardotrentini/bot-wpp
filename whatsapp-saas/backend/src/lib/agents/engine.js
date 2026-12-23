/**
 * Motor do agente v2 (genérico, por empresa). Separado do SDR Vesto: nenhuma função do SDR é chamada.
 *
 * Entradas:
 *  - onInbound: mensagem do lead (crmFlows.dispatchCrmMessageFlows) → arma/re-arma a entrega com debounce.
 *  - materializeDelivery: CrmDelivery kind "agent" | "agent_fu" vencida (crmDelivery.processOneDelivery).
 *  - onHumanOutbound: humano respondeu pelo celular/painel → pausa o agente na conversa.
 *  - onKanbanStageChanged: humano mudou a etapa → sincroniza o estágio do agente.
 *  - sweep: SLA, relatório diário, teto de gasto (a cada ~1 min).
 */

const store = require("./store")
const { agentBoardAllows } = require("../crmQuadros")
const creds = require("./credentials")
const cfgLib = require("./config")
const ops = require("./crmOps")
const fu = require("./followup")
const alerts = require("./alerts")
const { buildHistory, composeReply, matchAdPhrase } = require("./compose")
const { createExecutor } = require("./tools")
const { stageByKey, fill, baseVars } = require("./prompt")
const { inHourWindow, nextWindowOpen, dayKey, teamStatus } = require("./timeutil")
const voiceReply = require("./voiceReply")

const KIND = "agent"
const KIND_FU = "agent_fu"
const running = new Set() // trava por conversa (um processo)
const recentSends = new Map() // conversationId → ms do último envio do agente
const monthSpendCache = new Map() // orgId → { at, usd }

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function randBetween(a, b, rand = Math.random) {
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  return lo + rand() * (hi - lo)
}

function digits(v) {
  return String(v || "").replace(/\D/g, "")
}

function agentIdFromSource(sourceId) {
  return String(sourceId || "").startsWith("agent:") ? String(sourceId).slice(6) : null
}

function isExcludedJid(jid) {
  return /@g\.us$|status@broadcast|@broadcast$|@newsletter$/i.test(String(jid || ""))
}

function leadOf(contact, conversation) {
  const phone = digits(contact?.phone || conversation?.remoteJid?.split("@")[0])
  return {
    nome: contact?.savedName || contact?.name || contact?.pushName || "",
    telefone: phone,
    tags: (contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
  }
}

const REPLY_MAX_LATE_MS = 30 * 60 * 1000
/** source das mensagens que o próprio agente v2 envia. */
const AGENT_SOURCES = ["ai", "agent_media"]

async function loadConversation(prisma, conversationId) {
  return prisma.crmConversation.findUnique({
    where: { id: conversationId },
    include: { contact: { include: { tags: { include: { tag: true } } } } },
  })
}

/**
 * Formas equivalentes de um telefone brasileiro: com/sem 55 e com/sem o 9 extra do celular
 * (o WhatsApp manda 554599061907@s.whatsapp.net; o contato pode estar salvo como 5545999061907).
 */
function phoneVariants(v) {
  let d = digits(v).replace(/^0+/, "")
  const out = new Set()
  if (d.length < 8) return out
  out.add(d)
  if ((d.length === 10 || d.length === 11) && !d.startsWith("55")) d = `55${d}`
  out.add(d)
  if (d.startsWith("55") && d.length === 12 && /[6-9]/.test(d[4])) out.add(`${d.slice(0, 4)}9${d.slice(4)}`)
  if (d.startsWith("55") && d.length === 13 && d[4] === "9" && /[6-9]/.test(d[5])) out.add(`${d.slice(0, 4)}${d.slice(5)}`)
  return out
}

/** phone pode ser um telefone ou uma lista (ex.: telefone do contato + número do WhatsApp). */
function phoneMatch(list, phone) {
  const phones = (Array.isArray(phone) ? phone : [phone]).map(digits).filter((p) => p.length >= 8)
  if (!phones.length) return false
  const mine = new Set(phones.flatMap((p) => [...phoneVariants(p)]))
  return (list || []).some((x) => {
    const d = digits(x)
    if (d.length < 8) return false
    if ([...phoneVariants(d)].some((v) => mine.has(v))) return true
    return phones.some((p) => d === p || d.endsWith(p.slice(-10)) || p.endsWith(d.slice(-10)))
  })
}

/** Telefones do lead para comparação: telefone salvo do contato e o número do WhatsApp (remoteJid). */
function leadPhones(contact, conversation) {
  const jid = String(conversation?.remoteJid || "")
  const fromJid = /@s\.whatsapp\.net$/i.test(jid) ? digits(jid.split("@")[0]) : ""
  return [...new Set([digits(contact?.phone), fromJid].filter((p) => p.length >= 8))]
}

async function monthSpend(prisma, organizationId, now = new Date()) {
  const hit = monthSpendCache.get(organizationId)
  if (hit && Date.now() - hit.at < 60000) return hit.usd
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 3)) // 00:00 BRT do dia 1
  const agg = await prisma.crmAiAgentEvent.aggregate({ where: { organizationId, createdAt: { gte: start } }, _sum: { costUsd: true } })
  const usd = Number(agg?._sum?.costUsd || 0)
  monthSpendCache.set(organizationId, { at: Date.now(), usd })
  return usd
}

/** Porteiro: o agente pode agir nesta conversa agora? */
async function gate(deps, { agent, config, conversation, state, kind = "reply", now = new Date(), payload = null }) {
  const contact = conversation.contact
  const lead = leadOf(contact, conversation)
  if (isExcludedJid(conversation.remoteJid)) return { ok: false, reason: "grupo_ou_lista" }
  if (!(config.escopo.contas || []).includes(conversation.userId)) return { ok: false, reason: "fora_escopo" }
  // Quadros: o agente só atua em contatos do quadro do seu funil (conta com 1 quadro = sempre passa).
  if (!(await agentBoardAllows(deps.prisma, config, conversation))) return { ok: false, reason: "fora_quadro" }
  const phones = leadPhones(contact, conversation)
  if (phoneMatch(config.escopo.telefonesBloqueados, phones)) return { ok: false, reason: "telefone_bloqueado" }
  if (phones.some((p) => alerts.isAlertRecipient(config, p))) return { ok: false, reason: "destinatario_alerta" }
  if (config.escopo.piloto.ativo && !phoneMatch(config.escopo.piloto.telefones, phones)) return { ok: false, reason: "fora_piloto" }
  if (config.escopo.cutoverAfter && new Date(conversation.createdAt) < new Date(config.escopo.cutoverAfter)) return { ok: false, reason: "antes_cutover" }
  const tags = lead.tags.map((t) => t.toLowerCase())
  if ((config.convivencia.tagsDesligam || []).some((t) => tags.includes(String(t).toLowerCase()))) return { ok: false, reason: "tag_desliga" }
  if (state) {
    if (state.enabled === false) return { ok: false, reason: "ia_desligada_no_contato" }
    const posVenda = Boolean(payload?.posVenda)
    if (state.humanSince && !posVenda) return { ok: false, reason: "humano_atendendo" }
    if (state.pausedUntil && new Date(state.pausedUntil) > now) return { ok: false, reason: "pausa_humana" }
    const st = stageByKey(config, state.stageKey)
    if (st && st.quemAtua !== "agente" && !posVenda) return { ok: false, reason: "estagio_humano" }
  }
  if (kind === "fu") {
    if (contact?.archived) return { ok: false, reason: "contato_arquivado" }
    if (contact?.flowsStoppedAt) return { ok: false, reason: "automacoes_paradas" }
    if ((config.convivencia.tagsBloqueiamFu || []).some((t) => tags.includes(String(t).toLowerCase()))) return { ok: false, reason: "tag_bloqueia_fu" }
    if (conversation.kanbanStageId && (config.convivencia.etapasBloqueiamFu || []).includes(conversation.kanbanStageId)) return { ok: false, reason: "etapa_bloqueia_fu" }
  }
  const keys = await creds.getRow(deps.prisma, agent.organizationId)
  if (keys?.monthlyBudgetUsd != null) {
    const spent = await monthSpend(deps.prisma, agent.organizationId, now)
    if (spent >= keys.monthlyBudgetUsd) {
      if (keys.budgetAction !== "so_responder" || kind === "fu") return { ok: false, reason: "teto_gasto" }
    }
  }
  return { ok: true, lead }
}

// ───────────────────────────── entrada: mensagem do lead ─────────────────────────────

/**
 * Chamado para TODA mensagem recebida. Devolve true se a conta é atendida por um agente v2 (o agente antigo não roda).
 */
async function onInbound(deps, { conversation, message, now = new Date(), rand = Math.random, internalNumber = false }) {
  const { prisma } = deps
  if (!conversation?.id || !message || message.fromMe) return false
  const hit = await store.findActiveAgentForUser(prisma, conversation.userId)
  if (!hit) return false
  const { agent, config } = hit
  const conv = conversation.contact?.tags ? conversation : await loadConversation(prisma, conversation.id)
  if (!conv) return true
  // Todo descarte fica registrado em "ignorados" com o motivo (bug de 14/12/2026: descartes silenciosos).
  const ignorar = async (motivo) => {
    await ops.logEvent(prisma, { agent, conv, type: "ignorado", payload: { motivo } })
    console.log(`[agents] ignorado agent=${agent.id} conv=${conv.id} motivo=${motivo}`)
    return true
  }
  // Número interno de alerta do dono (internalNotify): fluxos/Meta/SDR não rodam; o agente v2 só atende
  // se o número estiver no piloto dele (bug de 14/12/2026: o piloto 5545999049134 nunca chegava ao agente).
  if (internalNumber) {
    const pil = config.escopo.piloto || {}
    if (!(pil.ativo && phoneMatch(pil.telefones || [], leadPhones(conv.contact, conv)))) return ignorar("numero_interno")
  }
  // Quadros: contato de outro quadro → o agente nem cria estado (isolamento). Conta com 1 quadro: sempre passa.
  if ((config.escopo.contas || []).includes(conv.userId) && !(await agentBoardAllows(prisma, config, conv))) return ignorar("fora_quadro")
  const state = await ops.loadState(prisma, conv, agent, config)
  if (!state) return ignorar("estado_de_outra_empresa")

  // O lead falou: cancela toques pendentes (marcos combinados ficam), zera contagem, marca conversão da abertura.
  await fu.cancelTouches(prisma, conv.id, "Lead respondeu.")
  const upd = { lastInboundAt: now, fuTouches: 0 }
  if (state.openingSentAt && !state.abConverted && config.mensagens.abertura.conversao === "respondeu") {
    upd.abConverted = true
    await ops.logEvent(prisma, { agent, conv, type: "ab_conversao", payload: { variante: state.abVariant } })
  }
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: upd })

  // Tag na 1ª resposta do lead a uma mensagem nossa (ex.: RESPONDEU).
  const tagResp = String(config.funil.tagPrimeiraResposta || "").trim()
  if (tagResp && !(conv.contact?.tags || []).some((t) => String(t.tag?.name || "").toLowerCase() === tagResp.toLowerCase())) {
    const weSpoke = await prisma.crmMessage.findFirst({ where: { conversationId: conv.id, fromMe: true }, select: { id: true } })
    if (weSpoke) await ops.addTag(deps, conv, tagResp, { agentId: agent.id }).catch(() => {})
  }

  // Regra de passagem esperando um dado do lead: guarda e repassa, mesmo com o agente já parado.
  if ((config.escopo.contas || []).includes(conv.userId)) {
    await require("../handoffRuns")
      .onLeadMessage(deps, { conversationId: conv.id, message })
      .catch((err) => console.warn("[agents] coleta da regra:", err?.message || err))
  }

  const g = await gate(deps, { agent, config, conversation: conv, state: { ...state, ...upd }, now })
  if (!g.ok) return ignorar(g.reason)
  // Conversa atendida pelo agente: o interruptor "Atendimento por IA" do contato fica ligado (lead novo nasce
  // com ele desligado por padrão). Quem desliga no Chat grava enabled=false no estado e cai no "ignorado" acima.
  if (conv.aiEnabled !== true) await setConversationAi(deps, conv, true)
  const delayMs = Math.round(randBetween(config.identidade.debounceMinSeg, config.identidade.debounceMaxSeg, rand) * 1000)
  const at = new Date(now.getTime() + delayMs)
  const pending = await prisma.crmDelivery.findFirst({ where: { conversationId: conv.id, status: "pending", kind: KIND } })
  if (pending) {
    await prisma.crmDelivery.update({ where: { id: pending.id }, data: { scheduledAt: at } })
  } else {
    await prisma.crmDelivery.create({
      data: { userId: conv.userId, conversationId: conv.id, remoteJid: conv.remoteJid, kind: KIND, sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: at },
    })
  }
  return true
}

// ───────────────────────────── envio ─────────────────────────────

/** balloons: textos e, no máximo, um item { falar, baloes } (voiceReply.preparar) que sai como nota de voz. */
async function sendBalloons(deps, { agent = null, conv, config, balloons, rand = Math.random, presenceMs = 0 }) {
  const { sendCrmTextMessage } = require("../mcpScheduledSend")
  const sent = []
  const fila = [...balloons]
  for (let i = 0; i < fila.length; i++) {
    if (fila[i]?.falar) {
      recentSends.set(conv.id, Date.now())
      const a = await voiceReply.enviar(deps, { agent, conv, config, item: fila[i], presenceMs })
      recentSends.set(conv.id, Date.now())
      if (a.ok) {
        sent.push(fila[i].falar)
        continue
      }
      if (!a.texto) return { ok: false, sent, error: a.error }
      fila.splice(i, 1, ...fila[i].baloes)
    }
    const body = String(fila[i] || "").trim()
    if (!body) continue
    if (i > 0 && !deps.noTyping) {
      const ms = Math.round(randBetween(config.identidade.intervaloMinSeg, config.identidade.intervaloMaxSeg, rand) * 1000)
      try {
        const conn = await require("../whatsappConnection").ensureWhatsAppConnected(deps.prisma, conv.userId)
        if (conn && deps.sendPresence !== false) {
          await require("../evolution").sendPresence(conn.instanceName, digits(conv.remoteJid.split("@")[0]), { presence: "composing", delayMs: Math.min(ms, 15000) }).catch(() => {})
        }
      } catch {
        /* presença é melhor-esforço */
      }
      await sleep(ms)
    }
    recentSends.set(conv.id, Date.now())
    const r = await (deps.sendCrmTextMessage || sendCrmTextMessage)(deps, {
      userId: conv.userId,
      conversationId: conv.id,
      body,
      source: "ai",
      options: {
        bypassOutboundCooldown: true,
        bypassGap: true,
        bypassHourlyLimit: true,
        bypassWindow: true,
        skipHumanHook: true,
        applyGapAfter: false,
        sendMode: "active",
      },
    })
    if (!r?.ok) return { ok: false, sent, error: r?.error || "Falha ao enviar." }
    sent.push(body)
    recentSends.set(conv.id, Date.now())
  }
  return { ok: true, sent }
}

const atalhos = require("./quickReplies")

/** Atalho (pode ter mídia): vai pela fila normal de envio do CRM como kind "agent_media". */
async function sendQuickReply(deps, { conv, quickReplyId, agentId = null, organizationId = null }) {
  try {
    // O atalho pode ser do dono da empresa; o envio sai sempre pelo WhatsApp da conta da conversa.
    const contas = await atalhos.contasDeAtalho(deps.prisma, { organizationId, userIds: [conv.userId] })
    const qr = await deps.prisma.crmQuickReply.findFirst({ where: { id: quickReplyId, userId: { in: contas } } })
    if (!qr) return { ok: false, error: "Atalho não encontrado na conta do agente nem na do dono." }
    recentSends.set(conv.id, Date.now())
    await deps.prisma.crmDelivery.create({
      data: {
        userId: conv.userId,
        conversationId: conv.id,
        remoteJid: conv.remoteJid,
        kind: "agent_media",
        sourceId: agentId ? `agent:${agentId}` : null,
        body: qr.body || null,
        mediaType: qr.mediaType || "none",
        mediaBase64: qr.mediaBase64 || null,
        mediaMime: qr.mediaMime || null,
        mediaName: qr.mediaName || null,
        status: "pending",
        scheduledAt: new Date(Date.now() + 2000),
      },
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
}

/** Resposta do agente já com a decisão de áudio. Telefone de piloto = piloto ligado E número na lista. */
async function prepararVoz(deps, { agent, conv, config, balloons, audioDoLead, now }) {
  const piloto = config.escopo.piloto || {}
  const telefoneDePiloto = Boolean(piloto.ativo && phoneMatch(piloto.telefones, leadPhones(conv.contact, conv)))
  return voiceReply.preparar(deps, { agent, conv, config, baloes: balloons, audioDoLead, telefoneDePiloto, now })
}

// ───────────────────────────── materializar entregas ─────────────────────────────

async function finish(prisma, delivery, data) {
  await prisma.crmDelivery.update({ where: { id: delivery.id }, data })
}

function pickOpening(config, rand = Math.random) {
  const vs = (config.mensagens.abertura.variantes || []).filter((v) => v.ativo !== false && (v.baloes || []).some((b) => String(b || "").trim()))
  if (!vs.length) return null
  return vs[Math.floor(rand() * vs.length)]
}

async function materializeDelivery(deps, delivery, { now = new Date(), rand = Math.random } = {}) {
  const { prisma } = deps
  const agentId = agentIdFromSource(delivery.sourceId)
  const hit = agentId ? await store.loadPublished(prisma, agentId) : null
  if (!hit || hit.agent.status === "desligado") {
    await finish(prisma, delivery, { status: "cancelled", error: "Agente desligado ou sem versão publicada." })
    return null
  }
  const { agent, config } = hit
  const conv = await loadConversation(prisma, delivery.conversationId)
  if (!conv || conv.userId !== delivery.userId) {
    await finish(prisma, delivery, { status: "cancelled", error: "Conversa não encontrada." })
    return null
  }
  if (running.has(conv.id)) {
    await finish(prisma, delivery, { status: "pending", scheduledAt: new Date(now.getTime() + 5000) })
    return null
  }
  running.add(conv.id)
  try {
    return await materializeLocked(deps, { delivery, agent, config, conv, now, rand })
  } catch (err) {
    console.error("[agents] materialize:", err?.message || err)
    await finish(prisma, delivery, { status: "failed", error: String(err?.message || err).slice(0, 300) })
    await ops.logEvent(prisma, { agent, conv, type: "erro", payload: { etapa: "materialize", erro: String(err?.message || err).slice(0, 300) } })
    return null
  } finally {
    running.delete(conv.id)
  }
}

/** Chamado pela fila: marca "processing" (atômico) e roda sem bloquear a fila do CRM. */
async function dispatchDelivery(deps, delivery) {
  const claimed = await deps.prisma.crmDelivery.updateMany({ where: { id: delivery.id, status: "pending" }, data: { status: "processing" } })
  if (!claimed.count) return
  materializeDelivery(deps, { ...delivery, status: "processing" }).catch((err) => console.error("[agents] entrega:", err?.message || err))
}

async function materializeLocked(deps, { delivery, agent, config, conv, now, rand }) {
  const { prisma } = deps
  const isFu = delivery.kind === KIND_FU
  const payload = delivery.actionPayload || {}
  if (!(config.escopo.contas || []).includes(conv.userId)) {
    await finish(prisma, delivery, { status: "cancelled", error: "Conta fora do escopo do agente." })
    await ops.logEvent(prisma, { agent, conv, type: "ignorado", payload: { motivo: "fora_escopo", fu: isFu } })
    return null
  }
  const state = await ops.loadState(prisma, conv, agent, config)
  if (!state) {
    await finish(prisma, delivery, { status: "cancelled", error: "Conversa de outra empresa." })
    await ops.logEvent(prisma, { agent, conv, type: "ignorado", payload: { motivo: "estado_de_outra_empresa", fu: isFu } })
    return null
  }
  const keys = await creds.resolveOrgKeys(prisma, agent.organizationId)
  const missing = creds.missingKeyReasons(config, keys)
  if (missing.length) {
    await finish(prisma, delivery, { status: "cancelled", error: missing[0] })
    await ops.logEvent(prisma, { agent, conv, type: "sem_chave", payload: { motivos: missing } })
    return null
  }
  const g = await gate(deps, { agent, config, conversation: conv, state, kind: isFu ? "fu" : "reply", now, payload })
  if (!g.ok) {
    await finish(prisma, delivery, { status: "cancelled", error: `Bloqueado: ${g.reason}` })
    await ops.logEvent(prisma, { agent, conv, type: "ignorado", payload: { motivo: g.reason, fu: isFu } })
    return null
  }
  const lastIn = await prisma.crmMessage.findFirst({ where: { conversationId: conv.id, fromMe: false }, orderBy: { timestamp: "desc" }, select: { timestamp: true, body: true } })
  const lastAny = await prisma.crmMessage.findFirst({ where: { conversationId: conv.id }, orderBy: { timestamp: "desc" }, select: { fromMe: true, timestamp: true, source: true } })

  if (!isFu) {
    // Debounce: o lead ainda está digitando.
    const minMs = config.identidade.debounceMinSeg * 1000
    if (lastIn && now.getTime() - new Date(lastIn.timestamp).getTime() < minMs - 500) {
      const at = new Date(new Date(lastIn.timestamp).getTime() + Math.round(randBetween(config.identidade.debounceMinSeg, config.identidade.debounceMaxSeg, rand) * 1000))
      await finish(prisma, delivery, { status: "pending", scheduledAt: at })
      return null
    }
    if (!lastIn) {
      await finish(prisma, delivery, { status: "cancelled", error: "Sem mensagem do lead." })
      return null
    }
    // Já respondido: o agente cobriu esta mensagem, ou um humano/fluxo escreveu depois dela.
    // Mensagem que chegou enquanto os balões saíam NÃO conta como respondida (ganha resposta própria).
    const covered = state.answeredUntil && new Date(lastIn.timestamp) <= new Date(state.answeredUntil)
    const otherAfter = lastAny?.fromMe && new Date(lastAny.timestamp) > new Date(lastIn.timestamp) && !AGENT_SOURCES.includes(lastAny.source)
    if (covered || otherAfter) {
      await finish(prisma, delivery, { status: "cancelled", error: "Já respondido." })
      return null
    }
    // Nunca responde atrasado demais (servidor parado, fila travada): melhor um humano olhar.
    if (delivery.scheduledAt && now.getTime() - new Date(delivery.scheduledAt).getTime() > REPLY_MAX_LATE_MS) {
      await finish(prisma, delivery, { status: "cancelled", error: "Resposta velha (mais de 30 min na fila)." })
      await ops.logEvent(prisma, { agent, conv, type: "ignorado", payload: { motivo: "resposta_velha" } })
      return null
    }
    if (!config.followUp.responderForaJanela && !inHourWindow(now, config.followUp.janela, config.equipe.timezone)) {
      await finish(prisma, delivery, { status: "pending", scheduledAt: nextWindowOpen(now, config.followUp.janela, config.equipe.timezone) })
      return null
    }
  } else {
    // Toque de follow-up: o lead respondeu depois que ele foi agendado? Então não vale mais.
    if (!payload.marco && lastIn && new Date(lastIn.timestamp) > new Date(delivery.createdAt)) {
      await finish(prisma, delivery, { status: "cancelled", error: "Lead respondeu." })
      return null
    }
    if (!payload.marco && !payload.posVenda && (payload.stageKey !== state.stageKey || Number(payload.touchIndex) !== Number(state.fuTouches || 0))) {
      await finish(prisma, delivery, { status: "cancelled", error: "Estágio mudou." })
      return null
    }
    if (!inHourWindow(now, config.followUp.janela, config.equipe.timezone)) {
      const { clampToWindow } = require("./timeutil")
      await finish(prisma, delivery, { status: "pending", scheduledAt: clampToWindow(now, config.followUp.janela, { spreadMin: config.followUp.distribuirMin, tz: config.equipe.timezone, rand }) })
      return null
    }
    if (lastIn && now.getTime() - new Date(lastIn.timestamp).getTime() > Number(config.followUp.diasSemMensagem || 30) * 86400000) {
      await finish(prisma, delivery, { status: "cancelled", error: "Lead sem mensagem há muito tempo." })
      return null
    }
  }

  // Anti-loop: nunca mais que N nossas seguidas sem resposta.
  const { countOutboundStreakSinceLead } = require("../mcpScheduledSend")
  const streak = await countOutboundStreakSinceLead(prisma, conv.id)
  const maxStreak = isFu ? Number(config.followUp.maxSemResposta || 3) + 3 : cfgLib.usaRegrasNovas(config) ? Number(config.convivencia.maxSemRespostaReativo || 6) : 6
  if (streak >= maxStreak) {
    await finish(prisma, delivery, { status: "cancelled", error: `Limite anti-loop (${streak} seguidas).` })
    await ops.logEvent(prisma, { agent, conv, type: "anti_loop", payload: { streak } })
    return null
  }
  if (isFu && !payload.marco) {
    const fuStreak = await countFuStreak(prisma, conv.id)
    if (fuStreak >= Number(config.followUp.maxSemResposta || 3)) {
      await finish(prisma, delivery, { status: "cancelled", error: "Máximo de follow-ups sem resposta." })
      await ops.logEvent(prisma, { agent, conv, type: "ignorado", payload: { motivo: "limite_follow_up", fu: true } })
      return null
    }
  }

  const mode = state.modeOverride || agent.status
  const lead = leadOf(conv.contact, conv)

  // ── Abertura fixa (A/B) na primeira resposta de conversa nova ──
  if (!isFu && config.mensagens.abertura.ativo && !state.openingSentAt) {
    const hadOutbound = await prisma.crmMessage.findFirst({ where: { conversationId: conv.id, fromMe: true }, select: { id: true } })
    const variant = !hadOutbound ? pickOpening(config, rand) : null
    if (variant) {
      const balloons = variant.baloes.map((b) => fill(b, { ...baseVars(config), nome: lead.nome })).filter((b) => b.trim())
      const stUpd = { openingSentAt: now, abVariant: variant.key }
      if (mode === "rascunho") {
        await createDraft(deps, { agent, conv, balloons, actions: [], model: null, costUsd: 0, extra: { abertura: variant.key } })
        await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: stUpd })
        await finish(prisma, delivery, { status: "drafted", body: balloons.join("\n\n") })
        return null
      }
      const s = await sendBalloons(deps, { conv, config, balloons, rand })
      await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: { ...stUpd, lastAgentSendAt: new Date(), firstReplyAt: state.firstReplyAt || new Date(), answeredUntil: lastIn?.timestamp || now } })
      await ops.logEvent(prisma, { agent, conv, type: "abertura", payload: { variante: variant.key, enviados: s.sent.length } })
      await finish(prisma, delivery, s.ok ? { status: "sent", sentAt: new Date(), body: balloons.join("\n\n") } : { status: "failed", error: s.error })
      if (s.ok) await fu.scheduleNext(deps, { conv, agent, config, state: { ...state, fuTouches: 0 }, from: new Date(), rand })
      return null
    }
  }

  // ── Resposta (ou toque de follow-up) pelo modelo ──
  const quickReplies = config.ferramentas.enviar_atalho.ativo ? await atalhos.listar(prisma, { organizationId: agent.organizationId, userIds: [conv.userId] }) : []
  const hist = await buildHistory({ deps, conversationId: conv.id, config, keys, state, processMedia: !isFu })
  const simulate = mode === "rascunho"
  const executor = createExecutor({ deps, conversation: conv, agent, config, state, simulate, lead, quickReplies, now })
  const touch = isFu ? { angulo: payload.marco ? `retomar o que foi combinado com o lead: ${payload.motivo}` : payload.angulo } : null
  const res = await composeReply({
    config,
    history: hist.messages,
    lead,
    state: { ...state, ficha: state.ficha || {}, marcos: state.marcos || [] },
    keys,
    executor,
    mode: isFu ? "fu" : "reply",
    touch,
    now,
    quickReplies,
    adPhrase: matchAdPhrase(config, hist.firstInbound),
    fetchImpl: deps.fetchImpl || fetch,
  })
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: { counters: hist.counters } })
  await ops.logEvent(prisma, {
    agent,
    conv,
    type: isFu ? (payload.marco ? "marco" : "follow_up") : "resposta",
    payload: { modo: mode, acoes: res.actions.map((a) => ({ tool: a.tool, input: a.input, ok: a.out?.ok !== false })), baloes: res.balloons.length, reserva: Boolean(res.usedReserve), fallback: Boolean(res.usedFallback), erro: res.error || null, midia: hist.media },
    usage: res.usage,
    model: res.model,
    costUsd: (res.costUsd || 0) + (hist.extraCost || 0),
  })
  if (!res.ok) {
    await maybeErrorAlert(deps, { agent, config, conv, error: res.error })
    if (!res.balloons.length) {
      await finish(prisma, delivery, { status: "failed", error: String(res.error || "Falha no modelo.").slice(0, 300) })
      return null
    }
  }

  // Áudio só para a resposta escrita pelo modelo: mensagem de passagem e mensagem reserva vão em texto.
  const podeFalar = config.midia.voz.ativo && res.ok && !res.effects.stop && res.balloons.length > 0
  const audioDoLead = podeFalar ? await voiceReply.leadMandouAudio(prisma, conv, state) : false
  const voz = podeFalar ? await prepararVoz(deps, { agent, conv, config, balloons: res.balloons, audioDoLead, now }) : { items: res.balloons, motivo: null }

  if (mode === "rascunho") {
    // Nada é gerado aqui: o áudio nasce na aprovação, com o texto final.
    const extraVoz = podeFalar ? { voz: { audioDoLead, previsto: voz.items.some((x) => x?.falar) } } : {}
    await createDraft(deps, { agent, conv, balloons: res.balloons, actions: res.actions, model: res.model, costUsd: res.costUsd, extra: { fu: isFu ? payload : null, ...extraVoz } })
    await finish(prisma, delivery, { status: "drafted", body: res.balloons.join("\n\n") })
    return null
  }

  // Modo automático: ações já foram executadas pelo executor real. Pós-efeitos:
  const fx = res.effects
  if (fx.escalation && String(fx.escalation.gatilho).startsWith("estagio:")) {
    const aviso = await ops.sendAlert(deps, { conv, agent, config, alert: { tipo: "humano", motivo: fx.escalation.motivo }, lead, state: { ...state, stageKey: fx.stageKey } })
    await require("../humanPending").setAlertIssue(prisma, conv.id, aviso?.skipped ? "sem_destinatario" : null)
  }
  await conversionByEffects(prisma, { agent, conv, config, state, fx })

  let sendRes = { ok: true, sent: [] }
  if (voz.motivo) await voiceReply.registrarTexto(deps, { agent, conv, motivo: voz.motivo })
  if (res.balloons.length) sendRes = await sendBalloons(deps, { agent, conv, config, balloons: voz.items, rand })
  if (sendRes.ok && fx.quickReply && !fx.stop) await sendQuickReply(deps, { conv, quickReplyId: fx.quickReply, agentId: agent.id, organizationId: agent.organizationId })

  const fresh = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conv.id } })
  const stUpd = { lastAgentSendAt: new Date() }
  if (!state.firstReplyAt) stUpd.firstReplyAt = new Date()
  if (isFu && !payload.marco) stUpd.fuTouches = Number(fresh?.fuTouches || 0) + 1
  if (!isFu && lastIn && sendRes.ok) stUpd.answeredUntil = lastIn.timestamp
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: stUpd })
  await finish(prisma, delivery, sendRes.ok ? { status: "sent", sentAt: new Date(), body: res.balloons.join("\n\n") } : { status: "failed", error: sendRes.error })
  if (!sendRes.ok) {
    await ops.logEvent(prisma, { agent, conv, type: "erro", payload: { etapa: "envio_whatsapp", erro: String(sendRes.error || "").slice(0, 300) } })
    return null
  }

  // Próximo follow-up.
  if (!fx.stop) {
    let cur = { ...fresh, ...stUpd }
    if (isFu && !payload.marco) {
      const seq = fu.sequenceFor(config, cur.stageKey)
      if (cur.fuTouches >= seq.touches.length && seq.ultimo) {
        const newStage = await fu.applyLastTouch(deps, { conv, agent, config, state: cur, ultimo: seq.ultimo })
        if (newStage) cur = { ...cur, stageKey: newStage, fuTouches: 0 }
      }
    }
    await fu.scheduleNext(deps, { conv, agent, config, state: cur, from: new Date(), rand })
  }
  return null
}

/** Toques de follow-up enviados desde a última mensagem do lead. */
async function countFuStreak(prisma, conversationId) {
  const lastIn = await prisma.crmMessage.findFirst({ where: { conversationId, fromMe: false }, orderBy: { timestamp: "desc" }, select: { timestamp: true } })
  return prisma.crmDelivery.count({
    where: { conversationId, kind: KIND_FU, status: "sent", ...(lastIn ? { sentAt: { gt: lastIn.timestamp } } : {}) },
  })
}

async function conversionByEffects(prisma, { agent, conv, config, state, fx }) {
  const conv0 = config.mensagens.abertura.conversao || ""
  if (!state.openingSentAt || state.abConverted) return
  let hit = false
  if (conv0.startsWith("estagio:") && fx.stageKey === conv0.slice(8)) hit = true
  if (conv0.startsWith("tag:") && fx.tagsAdded.some((t) => t.toLowerCase() === conv0.slice(4).toLowerCase())) hit = true
  if (!hit) return
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: { abConverted: true } })
  await ops.logEvent(prisma, { agent, conv, type: "ab_conversao", payload: { variante: state.abVariant } })
}

const lastErrorAlert = new Map()
async function maybeErrorAlert(deps, { agent, config, conv, error }) {
  const last = lastErrorAlert.get(agent.id) || 0
  if (Date.now() - last < 3600000) return
  lastErrorAlert.set(agent.id, Date.now())
  const text = `⚠️ Agente ${agent.name}: falha ao responder (${String(error || "").slice(0, 160)}). Confira as chaves e o modelo no painel.`
  await alerts.sendAlert(deps, { config, tipo: "erro", text, fallbackUserId: conv.userId }).catch(() => {})
}

// ───────────────────────────── modo rascunho ─────────────────────────────

async function createDraft(deps, { agent, conv, balloons, actions, model, costUsd, extra = null }) {
  const { prisma } = deps
  await prisma.crmAiAgentDraftReply.updateMany({ where: { conversationId: conv.id, status: "pending" }, data: { status: "superseded" } })
  const row = await prisma.crmAiAgentDraftReply.create({
    data: {
      agentId: agent.id,
      organizationId: agent.organizationId,
      userId: conv.userId,
      conversationId: conv.id,
      contactId: conv.contactId,
      status: "pending",
      text: balloons.join("\n\n"),
      balloons,
      actions: { list: actions || [], extra },
      model,
      costUsd: Number(costUsd) || 0,
    },
  })
  ops.emitAgentState(deps, conv.userId, { conversationId: conv.id, draftId: row.id, type: "draft" })
  return row
}

/** Humano aprova a sugestão: executa as ações registradas e envia o texto (editado ou não). */
async function approveDraft(deps, { draftId, organizationId, actor, editedText = null, rand = Math.random }) {
  const { prisma } = deps
  const d = await prisma.crmAiAgentDraftReply.findFirst({ where: { id: draftId, organizationId, status: "pending" } })
  if (!d) throw store.httpError(404, "NOT_FOUND", "Sugestão não encontrada ou já tratada.")
  const hit = await store.loadPublished(prisma, d.agentId)
  if (!hit) throw store.httpError(400, "OFF", "Agente sem versão publicada.")
  const { agent, config } = hit
  const conv = await loadConversation(prisma, d.conversationId)
  if (!conv) throw store.httpError(404, "NOT_FOUND", "Conversa não encontrada.")
  const state = await ops.loadState(prisma, conv, agent, config)
  const lead = leadOf(conv.contact, conv)
  const exec = createExecutor({ deps, conversation: conv, agent, config, state, simulate: false, lead, quickReplies: await atalhos.listar(prisma, { organizationId: agent.organizationId, userIds: [conv.userId] }) })
  for (const a of d.actions?.list || []) {
    if (a.out?.ok === false) continue
    await exec.exec(a.tool, a.input || {})
  }
  const { splitBalloons } = require("./compose")
  const balloons = editedText != null ? splitBalloons(editedText, config.identidade.maxBaloes + 1) : d.balloons || [d.text]
  // Sugestão de antes do áudio (sem extra.voz) ou de passagem: sempre texto.
  const pedidoVoz = d.actions?.extra?.voz
  const voz = pedidoVoz && !exec.effects.stop ? await prepararVoz(deps, { agent, conv, config, balloons, audioDoLead: pedidoVoz.audioDoLead }) : { items: balloons, motivo: null }
  if (voz.motivo) await voiceReply.registrarTexto(deps, { agent, conv, motivo: voz.motivo })
  // Uma pessoa está esperando na tela: "gravando…" curto.
  const s = await sendBalloons(deps, { agent, conv, config, balloons: voz.items, rand, presenceMs: 3000 })
  if (exec.effects.quickReply && s.ok) await sendQuickReply(deps, { conv, quickReplyId: exec.effects.quickReply, agentId: agent.id, organizationId: agent.organizationId })
  await prisma.crmAiAgentDraftReply.update({
    where: { id: d.id },
    data: { status: s.ok ? (editedText != null ? "edited" : "approved") : "failed", editedText, reviewedAt: new Date(), reviewedBy: actor || null },
  })
  const extra = d.actions?.extra || {}
  const stUpd = { lastAgentSendAt: new Date() }
  if (extra.fu && !extra.fu.marco) stUpd.fuTouches = Number(state.fuTouches || 0) + 1
  if (!extra.fu && s.ok) stUpd.answeredUntil = d.createdAt
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: stUpd })
  await ops.logEvent(prisma, { agent, conv, type: "rascunho_aprovado", payload: { draftId: d.id, editado: editedText != null, acoes: (d.actions?.list || []).length } })
  if (s.ok && !exec.effects.stop) await fu.scheduleNext(deps, { conv, agent, config, state: { ...state, ...stUpd, stageKey: exec.effects.stageKey || state.stageKey }, from: new Date(), rand })
  return { ok: s.ok, sent: s.sent, error: s.error || null }
}

async function discardDraft(deps, { draftId, organizationId, actor, reason = null }) {
  const { prisma } = deps
  const d = await prisma.crmAiAgentDraftReply.findFirst({ where: { id: draftId, organizationId, status: "pending" } })
  if (!d) throw store.httpError(404, "NOT_FOUND", "Sugestão não encontrada ou já tratada.")
  await prisma.crmAiAgentDraftReply.update({ where: { id: d.id }, data: { status: "discarded", blockReason: reason, reviewedAt: new Date(), reviewedBy: actor || null } })
  return { ok: true }
}

// ───────────────────────────── humano respondeu / etapa mudou ─────────────────────────────

/** Chamado por crmFlows.onHumanOutboundMessage. Ignora os envios do próprio agente (eco do webhook). */
async function onHumanOutbound(deps, { conversationId, delayMs = 4000 }) {
  const { prisma } = deps
  if (!conversationId || !prisma.crmAiAgentConvState) return
  const st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId } }).catch(() => null)
  if (!st) return
  const run = async () => {
    const lastOwn = recentSends.get(conversationId) || 0
    if (Date.now() - lastOwn < 20000) return
    const lastOut = await prisma.crmMessage.findFirst({ where: { conversationId, fromMe: true }, orderBy: { timestamp: "desc" }, select: { source: true, sentBySource: true } })
    if (!lastOut) return
    const src = String(lastOut.source || "")
    const by = String(lastOut.sentBySource || "")
    if (["ai", "flow", "sdr", "ai_sdr", "mcp", "agent_media"].includes(src) || ["agente_ia", "fluxo"].includes(by)) return
    const hit = await store.loadPublished(prisma, st.agentId)
    if (!hit) return
    const hours = Number(hit.config.convivencia.pausaHumanaHoras || 0)
    if (hours <= 0) return
    const until = new Date(Date.now() + hours * 3600000)
    await prisma.crmAiAgentConvState.update({ where: { conversationId }, data: { pausedUntil: until, pauseReason: "humano_respondeu", slaDueAt: null } })
    await ops.cancelPendingAgentDeliveries(prisma, conversationId, "Humano respondeu.")
    await ops.logEvent(prisma, { agent: hit.agent, conv: { id: conversationId, userId: st.userId, contactId: st.contactId }, type: "pausa_humana", payload: { ate: until.toISOString() } })
    ops.emitAgentState(deps, st.userId, { conversationId, pausedUntil: until })
  }
  if (delayMs > 0) setTimeout(() => run().catch((err) => console.warn("[agents] pausa humana:", err?.message || err)), delayMs)
  else await run()
}

/** Etapa do Kanban mudou (humano ou fluxo): alinha o estágio do agente. */
async function onKanbanStageChanged(deps, { conversation, stageId, now = new Date() }) {
  const { prisma } = deps
  if (!conversation?.id || !stageId || !prisma.crmAiAgentConvState) return
  const st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conversation.id } }).catch(() => null)
  if (!st) return
  const hit = await store.loadPublished(prisma, st.agentId)
  if (!hit) return
  const stage = hit.config.funil.estagios.find((s) => s.etapaId === stageId)
  if (!stage || stage.key === st.stageKey) return
  const data = { stageKey: stage.key, stageEnteredAt: now, fuTouches: 0 }
  if (stage.quemAtua === "agente" && st.humanReason && String(st.humanReason).startsWith("estagio:")) Object.assign(data, { humanSince: null, humanReason: null })
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conversation.id }, data })
  if (data.humanSince === null) await require("../humanPending").closeForConversation(prisma, conversation.id, "devolvida_ao_agente")
  await fu.cancelTouches(prisma, conversation.id, "Etapa mudou.")
  const conv = await loadConversation(prisma, conversation.id)
  if (conv) await fu.scheduleNext(deps, { conv, agent: hit.agent, config: hit.config, state: { ...st, ...data }, from: now })
  await ops.logEvent(prisma, { agent: hit.agent, conv: conversation, type: "estagio_sincronizado", payload: { estagio: stage.key } })
}

/** Fluxo deve ser silenciado nesta conversa? (convivência: fluxos a suprimir). */
async function shouldSuppressFlow(prisma, flow, conversation) {
  if (!flow?.id || !conversation?.userId) return false
  const hit = await store.findActiveAgentForUser(prisma, conversation.userId)
  if (!hit) return false
  const cfg = hit.config
  const lead = leadPhones(conversation.contact, conversation)
  if (lead.some((p) => alerts.isAlertRecipient(cfg, p))) return true // conversa com o responsável: nada automático
  if (!(cfg.convivencia.fluxosSuprimidos || []).includes(flow.id)) return false
  if (!(await agentBoardAllows(prisma, cfg, conversation))) return false // contato fora do quadro do agente: fluxo segue
  if (cfg.escopo.piloto.ativo && !phoneMatch(cfg.escopo.piloto.telefones, lead)) return false
  const st = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conversation.id } }).catch(() => null)
  if (st?.humanSince || st?.enabled === false) return false
  return true
}

// ───────────────────────────── controles por conversa (Chat) ─────────────────────────────

async function controlConversation(deps, { conversationId, organizationId, action, hours = null, mode = null, actor }) {
  const { prisma } = deps
  const st = await prisma.crmAiAgentConvState.findFirst({ where: { conversationId, organizationId } })
  if (!st) throw store.httpError(404, "NOT_FOUND", "Esta conversa não tem agente.")
  const hit = await store.loadPublished(prisma, st.agentId)
  const now = new Date()
  const data = {}
  if (action === "pausar") Object.assign(data, { pausedUntil: new Date(now.getTime() + Math.max(1, Number(hours) || 24) * 3600000), pauseReason: "pausa_manual" })
  else if (action === "assumir") Object.assign(data, { humanSince: now, humanReason: "assumiu_no_chat", slaDueAt: null })
  else if (action === "devolver") Object.assign(data, { humanSince: null, humanReason: null, pausedUntil: null, pauseReason: null, enabled: true, slaDueAt: null })
  else if (action === "desligar") Object.assign(data, { enabled: false })
  else if (action === "ligar") Object.assign(data, { enabled: true })
  else if (action === "modo") {
    if (![null, "rascunho", "auto"].includes(mode)) throw store.httpError(400, "VALIDATION", "Modo inválido.")
    data.modeOverride = mode
  } else throw store.httpError(400, "VALIDATION", "Ação inválida.")
  await prisma.crmAiAgentConvState.update({ where: { conversationId }, data })
  if (action === "devolver" || action === "assumir") await require("../handoffRuns").closeForConversation(prisma, conversationId, `chat_${action}`).catch(() => {})
  if (action === "devolver") await require("../humanPending").closeForConversation(prisma, conversationId, "devolvida_ao_agente", { by: actor })
  if (["pausar", "assumir", "desligar"].includes(action)) await ops.cancelPendingAgentDeliveries(prisma, conversationId, `Chat: ${action}.`)
  // Interruptor "Atendimento por IA" do contato acompanha o liga/desliga do agente na conversa.
  if (action === "desligar") await setConversationAi(deps, { id: conversationId, userId: st.userId }, false)
  if (action === "ligar" || action === "devolver") await setConversationAi(deps, { id: conversationId, userId: st.userId }, true)
  if (action === "devolver" && hit) {
    const conv = await loadConversation(prisma, conversationId)
    if (conv) {
      // Devolver: tira a tag que desliga o agente (ex.: ATENDIMENTO HUMANO), senão ele continuaria parado.
      for (const t of hit.config.convivencia.tagsDesligam || []) await ops.removeTag(deps, conv, t).catch(() => {})
      await fu.scheduleNext(deps, { conv, agent: hit.agent, config: hit.config, state: { ...st, ...data }, from: now })
    }
  }
  if (hit) await ops.logEvent(prisma, { agent: hit.agent, conv: { id: conversationId, userId: st.userId, contactId: st.contactId }, type: "controle_chat", payload: { action, mode, hours, actor } })
  return prisma.crmAiAgentConvState.findUnique({ where: { conversationId } })
}

/** Liga/desliga o interruptor "Atendimento por IA" da conversa e avisa o Chat em tempo real. */
async function setConversationAi(deps, conv, on) {
  try {
    const core = require("../crmCore")
    const updated = await deps.prisma.crmConversation.update({
      where: { id: conv.id },
      data: { aiEnabled: Boolean(on), assignedTo: on ? "ai" : "human" },
      include: core.CONVERSATION_INCLUDE,
    })
    if (deps.io) {
      core.emitCrmEvent(deps.io, conv.userId, "crm:conversation", { conversation: core.formatConversationRow(updated) })
      core.emitCrmEvent(deps.io, conv.userId, "crm:agent_v2", { conversationId: conv.id, aiEnabled: updated.aiEnabled })
    }
  } catch (err) {
    console.warn("[agents] interruptor IA:", err?.message || err)
  }
}

/**
 * Interruptor "Atendimento por IA" mudado à mão no Chat: vale para o agente v2 da conta.
 * Desligar → o agente para nessa conversa (ignorado "ia_desligada_no_contato"); ligar → volta.
 * Conta sem agente v2: não faz nada (fica só o comportamento de antes).
 */
async function onConversationAiToggled(deps, { conversation, aiEnabled, actor = null }) {
  const { prisma } = deps
  if (typeof aiEnabled !== "boolean" || !conversation?.id) return null
  const hit = await store.findActiveAgentForUser(prisma, conversation.userId)
  if (!hit) return null
  const { agent, config } = hit
  if (!(config.escopo.contas || []).includes(conversation.userId)) return null
  const conv = await loadConversation(prisma, conversation.id)
  if (!conv || isExcludedJid(conv.remoteJid)) return null
  if (!(await agentBoardAllows(prisma, config, conv))) return null
  const st = await ops.loadState(prisma, conv, agent, config)
  if (!st) return null
  await prisma.crmAiAgentConvState.update({ where: { conversationId: conv.id }, data: { enabled: aiEnabled } })
  if (!aiEnabled) await ops.cancelPendingAgentDeliveries(prisma, conv.id, "IA desligada no contato.")
  await ops.logEvent(prisma, { agent, conv, type: "controle_chat", payload: { action: aiEnabled ? "ligar" : "desligar", origem: "interruptor_contato", actor } })
  return { agentId: agent.id, enabled: aiEnabled }
}

/** Painel do Chat: agente, estágio, próximos follow-ups, sugestão pendente, últimas ações. */
async function conversationPanel(prisma, { conversationId, organizationId }) {
  const st = await prisma.crmAiAgentConvState.findFirst({ where: { conversationId, organizationId } })
  if (!st) return { hasAgent: false }
  const hit = await store.loadPublished(prisma, st.agentId)
  const stage = hit ? stageByKey(hit.config, st.stageKey) : null
  const [pending, draft, events] = await Promise.all([
    fu.listForConversation(prisma, conversationId),
    prisma.crmAiAgentDraftReply.findFirst({ where: { conversationId, status: "pending" }, orderBy: { createdAt: "desc" } }),
    prisma.crmAiAgentEvent.findMany({ where: { conversationId, organizationId }, orderBy: { createdAt: "desc" }, take: 20 }),
  ])
  return {
    hasAgent: true,
    agent: hit ? { id: hit.agent.id, name: hit.agent.name, status: hit.agent.status } : null,
    state: { enabled: st.enabled, modeOverride: st.modeOverride, pausedUntil: st.pausedUntil, humanSince: st.humanSince, humanReason: st.humanReason, stageKey: st.stageKey, ficha: st.ficha || {}, marcos: st.marcos || [], fuTouches: st.fuTouches },
    stage: stage ? { key: stage.key, nome: stage.nome, quemAtua: stage.quemAtua } : null,
    stages: hit ? hit.config.funil.estagios.map((s) => ({ key: s.key, nome: s.nome })) : [],
    pending,
    draft,
    events: events.map((e) => ({ id: e.id, type: e.type, payload: e.payload, costUsd: e.costUsd, model: e.model, createdAt: e.createdAt })),
  }
}

// ───────────────────────────── varreduras ─────────────────────────────

let lastSweep = 0
async function sweep(deps, { now = new Date(), force = false } = {}) {
  if (!force && Date.now() - lastSweep < 60000) return
  lastSweep = Date.now()
  const { prisma } = deps
  if (!prisma.crmAiAgentConvState) return
  // Entrega presa em "processing" (ex.: reinício no meio): não reenvia, marca como interrompida.
  await prisma.crmDelivery
    .updateMany({ where: { status: "processing", kind: { in: [KIND, KIND_FU] }, scheduledAt: { lt: new Date(now.getTime() - 15 * 60000) } }, data: { status: "failed", error: "Interrompida (reinício)." } })
    .catch(() => {})
  await slaSweep(deps, now).catch((err) => console.warn("[agents] SLA:", err?.message || err))
  await reportSweep(deps, now).catch((err) => console.warn("[agents] relatório:", err?.message || err))
  await budgetSweep(deps, now).catch((err) => console.warn("[agents] teto:", err?.message || err))
}

async function slaSweep(deps, now) {
  const { prisma } = deps
  const due = await prisma.crmAiAgentConvState.findMany({ where: { slaDueAt: { lte: now }, humanSince: { not: null } }, take: 50 })
  for (const st of due) {
    const hit = await store.loadPublished(prisma, st.agentId)
    if (!hit || !hit.config.alertas.sla?.ativo) {
      await prisma.crmAiAgentConvState.update({ where: { id: st.id }, data: { slaDueAt: null } })
      continue
    }
    const humanReplied = await prisma.crmMessage.findFirst({
      where: { conversationId: st.conversationId, fromMe: true, timestamp: { gt: st.humanSince }, source: { notIn: ["ai", "flow", "agent_media"] } },
      select: { id: true },
    })
    if (humanReplied || st.slaAlerts >= Number(hit.config.alertas.sla.maxRealertas || 2)) {
      await prisma.crmAiAgentConvState.update({ where: { id: st.id }, data: { slaDueAt: null } })
      continue
    }
    const conv = await loadConversation(prisma, st.conversationId)
    if (!conv) continue
    const mins = Math.round((now - new Date(st.humanSince)) / 60000)
    await ops.sendAlert(deps, { conv, agent: hit.agent, config: hit.config, alert: { tipo: "sla", urgente: true, motivo: `Lead esperando humano há ${mins} min`, resumo: `Motivo da passagem: ${st.humanReason || "-"}` }, lead: leadOf(conv.contact, conv), state: st })
    await require("../humanPending").noteReminder(prisma, st.conversationId, now).catch(() => {})
    await prisma.crmAiAgentConvState.update({ where: { id: st.id }, data: { slaAlerts: st.slaAlerts + 1, slaDueAt: new Date(now.getTime() + Number(hit.config.alertas.sla.minutos || 30) * 60000) } })
  }
}

async function dailyStats(prisma, agent, since) {
  const ev = await prisma.crmAiAgentEvent.findMany({ where: { agentId: agent.id, createdAt: { gte: since } }, select: { type: true, conversationId: true, costUsd: true, payload: true } })
  const conversas = new Set(ev.filter((e) => ["resposta", "abertura"].includes(e.type)).map((e) => e.conversationId))
  const qualificados = ev.filter((e) => ["resposta", "rascunho_aprovado"].includes(e.type) && (e.payload?.acoes || []).some((a) => a.tool === "add_tag" && /qualificado/i.test(a.input?.tag || ""))).length
  return {
    conversas: conversas.size,
    respostas: ev.filter((e) => e.type === "resposta").length,
    followUps: ev.filter((e) => e.type === "follow_up" || e.type === "marco").length,
    escalacoes: ev.filter((e) => e.type === "escalou").length,
    qualificados,
    erros: ev.filter((e) => e.type === "erro").length,
    custo: ev.reduce((a, e) => a + Number(e.costUsd || 0), 0),
  }
}

async function reportSweep(deps, now) {
  const { prisma } = deps
  const agents = await prisma.crmAiAgent.findMany({ where: { engine: "v2", status: { not: "desligado" }, publishedVersion: { not: null } }, select: { id: true } })
  for (const a of agents) {
    const hit = await store.loadPublished(prisma, a.id)
    if (!hit?.config.relatorio?.ativo) continue
    const tz = hit.config.equipe.timezone
    const { parts, localToDate } = require("./timeutil")
    const p = parts(now, tz)
    if (p.hour !== Number(hit.config.relatorio.hora)) continue
    const today = dayKey(now, tz)
    const already = await prisma.crmAiAgentEvent.findFirst({ where: { agentId: a.id, type: "relatorio", createdAt: { gte: localToDate(p.y, p.mo, p.d, 0, 0, tz) } } })
    if (already) continue
    const s = await dailyStats(prisma, hit.agent, localToDate(p.y, p.mo, p.d, 0, 0, tz))
    const text = [`📊 *${hit.agent.name}* — resumo de ${today.split("-").reverse().join("/")}`, `Conversas: ${s.conversas} · Respostas: ${s.respostas} · Follow-ups: ${s.followUps}`, `Passadas para humano: ${s.escalacoes} · Qualificados: ${s.qualificados}`, `Erros: ${s.erros} · Custo IA: US$ ${s.custo.toFixed(2)}`].join("\n")
    const userId = hit.config.alertas.instanciaUserId || hit.config.escopo.contas[0]
    const out = await alerts.sendAlert(deps, { config: hit.config, tipo: "relatorio", text, fallbackUserId: userId })
    await ops.logEvent(prisma, { agent: hit.agent, type: "relatorio", payload: { ...s, enviados: out.sent } })
  }
}

async function budgetSweep(deps, now) {
  const { prisma } = deps
  const rows = await prisma.organizationAgentKeys.findMany({ where: { monthlyBudgetUsd: { not: null } } })
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`
  for (const r of rows) {
    if (!r.monthlyBudgetUsd) continue
    monthSpendCache.delete(r.organizationId)
    const spent = await monthSpend(prisma, r.organizationId, now)
    const pct = spent / r.monthlyBudgetUsd
    const level = pct >= 1 ? 100 : pct >= 0.8 ? 80 : 0
    if (!level) continue
    const field = level === 100 ? "budgetAlert100Month" : "budgetAlert80Month"
    if (r[field] === month) continue
    await prisma.organizationAgentKeys.update({ where: { id: r.id }, data: { [field]: month } })
    const agent = await prisma.crmAiAgent.findFirst({ where: { organizationId: r.organizationId, engine: "v2", publishedVersion: { not: null } }, orderBy: { updatedAt: "desc" } })
    if (!agent) continue
    const hit = await store.loadPublished(prisma, agent.id)
    if (!hit) continue
    const acao = r.budgetAction === "so_responder" ? "os agentes seguem só respondendo (sem follow-up)" : "os agentes foram pausados"
    const text = level === 100 ? `🔴 Limite de gasto de IA do mês atingido (US$ ${spent.toFixed(2)} de ${r.monthlyBudgetUsd}): ${acao}.` : `🟡 Gasto de IA em ${Math.round(pct * 100)}% do limite do mês (US$ ${spent.toFixed(2)} de ${r.monthlyBudgetUsd}).`
    await alerts.sendAlert(deps, { config: hit.config, tipo: "gasto", text, fallbackUserId: hit.config.escopo.contas[0] })
    await ops.logEvent(prisma, { agent, type: "teto_gasto", payload: { nivel: level, gasto: spent } })
  }
}

module.exports = {
  KIND,
  KIND_FU,
  gate,
  onInbound,
  materializeDelivery,
  dispatchDelivery,
  sendBalloons,
  approveDraft,
  discardDraft,
  onHumanOutbound,
  onKanbanStageChanged,
  shouldSuppressFlow,
  controlConversation,
  onConversationAiToggled,
  conversationPanel,
  sweep,
  dailyStats,
  monthSpend,
  isExcludedJid,
  leadOf,
  _recentSends: recentSends,
  _test: { phoneMatch, phoneVariants, leadPhones },
  _resetSweep: () => {
    lastSweep = 0
    monthSpendCache.clear()
  },
}

/**
 * Composição da resposta do agente v2 (pura o bastante para simulador, replay e testes).
 *
 * buildHistory → mensagens para o modelo (com transcrição de áudio / leitura de imagem usando as chaves da empresa).
 * composeReply → chama o modelo com as ferramentas e devolve balões + ações + custo.
 */

const llm = require("./llm")
const { buildSystem, fill, baseVars } = require("./prompt")
const { toolDefinitions } = require("./tools")
const { dayKey } = require("./timeutil")
const pricing = require("./pricing")

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
}

/** Texto do lead nunca pode se passar por instrução do sistema. */
function sanitizeLeadText(t) {
  return String(t || "")
    .replace(/\[\s*(sistema|system|instru[cç][aã]o|admin)/gi, "($1")
    .slice(0, 4000)
}

function splitBalloons(text, max = 3) {
  const clean = String(text || "")
    .replace(/\r/g, "")
    .replace(/^\s*(\*\*)?[A-ZÁ-Úa-zá-ú]{2,20}(\*\*)?:\s+/, "") // "Ana: ..."
    .replace(/\*\*(.+?)\*\*/g, "*$1*")
    .replace(/^#+\s+/gm, "")
    .trim()
  if (!clean) return []
  let parts = clean
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length > max) parts = [...parts.slice(0, max - 1), parts.slice(max - 1).join("\n")]
  return parts.map((p) => p.slice(0, 1500))
}

function mediaKind(msg) {
  const t = String(msg.type || "").toLowerCase()
  if (/audio|ptt|voice/.test(t)) return "audio"
  if (/image|sticker/.test(t)) return t.includes("sticker") ? "sticker" : "image"
  if (/video/.test(t)) return "video"
  if (/document|file/.test(t)) return "document"
  return "text"
}

async function transcribe(deps, msg, { keys, config }) {
  if (!keys.openai) return null
  const cached = await deps.prisma.messageTranscript?.findFirst({ where: { messageId: msg.id, userId: msg.userId } }).catch(() => null)
  if (cached?.text) return { text: cached.text, cached: true }
  try {
    const { loadAudioPayloadForMessage } = require("../mcpAudioTranscript")
    const { transcribeAudioBase64 } = require("../crmAiAudio")
    const payload = await loadAudioPayloadForMessage(deps, msg)
    if (!payload?.base64) return null
    const text = await transcribeAudioBase64({ apiKey: keys.openai, base64: payload.base64, mime: payload.mimetype || payload.mime, model: config.midia.audio.modelo })
    if (!text) return null
    await deps.prisma.messageTranscript?.create({ data: { messageId: msg.id, userId: msg.userId, text, provider: `openai:${config.midia.audio.modelo}` } }).catch(() => {})
    return { text, cached: false }
  } catch (err) {
    return { error: err?.message || String(err) }
  }
}

async function describeImage(deps, msg, { keys, config, fetchImpl = fetch }) {
  const model = config.midia.imagem.modelo || config.cerebro.modeloImagem || "gpt-4o-mini"
  const prov = pricing.providerOf(model)
  if (!keys[prov]) return null
  try {
    const { loadAudioPayloadForMessage } = require("../mcpAudioTranscript") // carrega qualquer mídia do WhatsApp
    const payload = await loadAudioPayloadForMessage(deps, msg)
    if (!payload?.base64) return null
    const mime = payload.mimetype || payload.mime || "image/jpeg"
    const ask = "Descreva objetivamente esta imagem enviada por um lead no WhatsApp (produto, cor, texto visível, print de pedido/pagamento). Máximo 3 frases em português."
    let r
    if (prov === "anthropic") {
      r = await llm.runWithTools({
        keys,
        model,
        system: [{ type: "text", text: "Você descreve imagens com precisão, sem inventar." }],
        messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: mime, data: payload.base64 } }, { type: "text", text: ask }] }],
        maxTokens: 300,
        effort: "low",
        fetchImpl,
      })
    } else {
      r = await llm.runWithTools({
        keys,
        model,
        system: [{ type: "text", text: "Você descreve imagens com precisão, sem inventar." }],
        messages: [{ role: "user", content: [{ type: "text", text: ask }, { type: "image_url", image_url: { url: `data:${mime};base64,${payload.base64}` } }] }],
        maxTokens: 300,
        fetchImpl,
      })
    }
    return { text: r.text, usage: r.usage, costUsd: r.costUsd, model }
  } catch (err) {
    return { error: err?.message || String(err) }
  }
}

/**
 * Monta o histórico para o modelo.
 * opts: { deps, conversationId, config, keys, state, processMedia(boolean), fetchImpl, rows (opcional, para simulador/replay) }
 * Devolve { messages, media: [{tipo, ok, custo}], counters, lastInbound, firstInbound }.
 */
async function buildHistory(opts) {
  const { deps, conversationId, config, keys = {}, state = {}, processMedia = true, rows: givenRows = null } = opts
  const limit = Number(config.cerebro.contexto || 30)
  const rows =
    givenRows ||
    (
      await deps.prisma.crmMessage.findMany({
        where: { conversationId },
        orderBy: { timestamp: "desc" },
        take: limit,
        select: { id: true, userId: true, conversationId: true, fromMe: true, type: true, body: true, mediaMime: true, timestamp: true, source: true, sentBySource: true, messageId: true, raw: true },
      })
    ).reverse()
  const today = dayKey(new Date(), config.equipe.timezone)
  const counters = JSON.parse(JSON.stringify(state.counters || {}))
  counters[today] = counters[today] || { audio: 0, imagem: 0 }
  const media = []
  let extraCost = 0
  const items = []
  for (const m of rows) {
    const kind = mediaKind(m)
    let text = String(m.body || "").trim()
    if (!m.fromMe && kind === "audio") {
      let tr = null
      if (processMedia && config.midia.audio.ativo && config.ferramentas.transcrever_audio.ativo !== false && counters[today].audio < config.midia.audio.limiteConversaDia) {
        tr = await transcribe(deps, m, { keys, config })
        if (tr && !tr.cached && tr.text) counters[today].audio += 1
      }
      media.push({ tipo: "audio", ok: Boolean(tr?.text), erro: tr?.error || null })
      text = tr?.text ? `[áudio transcrito] ${tr.text}` : "[o lead mandou um áudio que não deu para ouvir — peça para escrever, com gentileza]"
    } else if (!m.fromMe && (kind === "image" || kind === "sticker")) {
      if (kind === "image" && processMedia && config.midia.imagem.ativo && config.ferramentas.ler_imagem.ativo !== false && counters[today].imagem < config.midia.imagem.limiteConversaDia) {
        const d = await describeImage(deps, m, { keys, config, fetchImpl: opts.fetchImpl })
        if (d?.text) {
          counters[today].imagem += 1
          extraCost += d.costUsd || 0
        }
        media.push({ tipo: "imagem", ok: Boolean(d?.text), erro: d?.error || null })
        text = `[imagem${d?.text ? `: ${d.text}` : ""}]${text ? ` legenda: ${text}` : ""}`
      } else {
        text = `[${kind === "sticker" ? "figurinha" : "imagem"}]${text ? ` ${text}` : ""}`
      }
    } else if (kind === "video") text = `[vídeo]${text ? ` ${text}` : ""}`
    else if (kind === "document") text = `[documento]${text ? ` ${text}` : ""}`
    if (!text) continue
    items.push({ role: m.fromMe ? "assistant" : "user", content: m.fromMe ? text : sanitizeLeadText(text), at: m.timestamp })
  }
  // Junta mensagens seguidas do mesmo lado (o WhatsApp manda em pedaços).
  const merged = []
  for (const it of items) {
    const last = merged[merged.length - 1]
    if (last && last.role === it.role) last.content += `\n${it.content}`
    else merged.push({ role: it.role, content: it.content })
  }
  if (merged.length && merged[0].role !== "user") merged.unshift({ role: "user", content: "[início da conversa]" })
  const inbound = rows.filter((r) => !r.fromMe)
  return {
    messages: merged,
    media,
    counters,
    extraCost,
    lastInbound: inbound[inbound.length - 1]?.body || "",
    firstInbound: inbound[0]?.body || "",
  }
}

/** Frase de anúncio reconhecida na primeira mensagem do lead. */
function matchAdPhrase(config, firstInbound) {
  const t = norm(firstInbound)
  if (!t) return null
  return (config.mensagens.frasesAnuncio || []).find((f) => f.frase && t.includes(norm(f.frase))) || null
}

/**
 * Chama o modelo. ctx:
 *  { config, history (messages), lead, state, keys, executor ({exec, actions, effects}), mode: 'reply'|'fu', touch, now, quickReplies, fetchImpl, adPhrase }
 */
async function composeReply(ctx) {
  const { config, keys, executor, mode = "reply", now = new Date(), fetchImpl = fetch } = ctx
  const c = config.cerebro
  let messages = [...ctx.history]
  executor?.setLeadTexts?.(messages.filter((m) => m.role === "user" && typeof m.content === "string" && !m.content.startsWith("[")).map((m) => m.content))
  executor?.setAgentTexts?.(messages.filter((m) => m.role === "assistant").map((m) => m.content))
  if (!messages.length) messages = [{ role: "user", content: "[início da conversa]" }]
  if (mode === "fu") {
    messages.push({ role: "user", content: "[Sistema: o lead ainda não respondeu. Escreva agora o toque de follow-up descrito no contexto.]" })
  } else if (messages[messages.length - 1].role !== "user") {
    messages.push({ role: "user", content: "[Sistema: continue a conversa a partir da última mensagem.]" })
  }
  const system = buildSystem(config, { now, lead: ctx.lead, state: ctx.state, mode, touch: ctx.touch, adPhrase: ctx.adPhrase })
  const tools = mode === "fu" ? [] : toolDefinitions(config, { quickReplies: ctx.quickReplies || [] })
  let r
  try {
    r = await llm.runWithTools({
      keys,
      model: c.modelo,
      fallbackModel: c.modeloReserva || null,
      system,
      messages,
      tools,
      executeTool: tools.length ? executor.exec : null,
      maxRounds: 5,
      maxTokens: mode === "fu" ? c.tokensFu : c.tokens,
      effort: mode === "fu" ? c.esforcoFu : c.esforco,
      timeoutMs: Number(c.timeoutSeg || 60) * 1000,
      fetchImpl,
    })
  } catch (err) {
    // Sem resposta dos modelos: mensagem reserva (se houver) e erro registrado.
    const reserva = (config.mensagens.reserva || []).filter((x) => String(x || "").trim())
    return {
      ok: false,
      error: err?.message || String(err),
      errorCode: err?.code || null,
      balloons: mode === "reply" && reserva.length ? [fill(reserva[Math.floor(Math.random() * reserva.length)], baseVars(config))] : [],
      usedReserve: mode === "reply" && reserva.length > 0,
      actions: executor.actions,
      effects: executor.effects,
      usage: llm.emptyUsage(),
      costUsd: 0,
      model: null,
    }
  }
  const fx = executor.effects
  let balloons
  if (fx.stop) {
    const msg = fx.handoffMessage || (fx.escalation ? "" : fill(config.mensagens.passagem.padrao || "", { ...baseVars(config), quando: "" }).trim())
    balloons = msg ? [msg] : []
  } else {
    balloons = splitBalloons(r.text, config.identidade.maxBaloes)
    for (const extra of fx.extraBalloons) if (extra && !balloons.some((b) => b.includes(extra))) balloons.push(extra)
  }
  return {
    ok: true,
    balloons,
    text: r.text,
    actions: executor.actions,
    effects: fx,
    usage: r.usage,
    costUsd: r.costUsd,
    model: r.model,
    usedFallback: Boolean(r.usedFallback),
    refused: r.refused,
    calls: r.calls,
  }
}

module.exports = { buildHistory, composeReply, splitBalloons, sanitizeLeadText, matchAdPhrase, mediaKind }

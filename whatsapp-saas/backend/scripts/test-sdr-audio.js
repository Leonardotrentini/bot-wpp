/**
 * Resposta em áudio do SDR Vesto v2: quando sai, o que fica em texto, trava de teste, limite e volta para texto.
 * Usa o SDR, o envio de balões e a fila de mídia reais, com banco em memória, MiniMax e WhatsApp simulados.
 * Nada sai pelo WhatsApp:
 *   node scripts/test-sdr-audio.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-audio"
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000" // no teste, o número interno é o "lead"
process.env.AI_SDR_SKIP_WINDOW_CHECK = "1"

const conexao = require("../src/lib/whatsappConnection")
conexao.ensureWhatsAppConnected = async (_p, userId) => ({ connected: true, instanceName: `inst_${userId}` })

const { createDb } = require("./lib/fakePrismaSdr")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")
const cfg = require("../src/lib/crmAiSdrConfig")
const settings = require("../src/lib/crmAiSdrSettings")
const audio = require("../src/lib/crmAiSdrAudio")
const sdr = require("../src/lib/crmAiSdrVesto")

const VESTO = cfg.VESTO_USER_ID
const TESTE = "5545999049134"
const OUTRO = "5511988887777"
const VOZ = "Vesto_teste1"
let pass = 0
let fail = 0
const check = (label, cond, extra) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${cond || extra === undefined ? "" : `\n     ${JSON.stringify(extra).slice(0, 900)}`}`)
}

const LIGADO = {
  "audio.ativo": true,
  "audio.voz": VOZ,
  "formato.debounceMinSeg": 0,
  "formato.intervaloMinSeg": 0,
  "formato.intervaloMaxSeg": 0,
}

/** Banco novo + WhatsApp e MiniMax falsos. */
function ambiente({ vozes = [{ id: VOZ, name: "Leo", used: true }], chave = true } = {}) {
  const db = createDb()
  const crmMessage = db.prisma.crmMessage
  // O banco falso não conhece a chave composta do upsert de mensagens.
  const mensagens = {
    ...crmMessage,
    upsert: async ({ where, create, update }) => {
      const k = where.conversationId_messageId
      const row = db.t("crmMessage").find((m) => m.conversationId === k.conversationId && m.messageId === k.messageId)
      return row ? Object.assign(row, update) : crmMessage.create({ data: create })
    },
  }
  const entregas = db.prisma.crmDelivery
  const prisma = new Proxy(db.prisma, {
    get: (t, k) => {
      if (k === "crmMessage") return mensagens
      // "gravando…" de 3 s: aqui não esperamos.
      if (k === "crmDelivery") return { ...entregas, create: (a) => entregas.create(a.data.kind === "agent_media" ? { data: { ...a.data, presenceDelayMs: 1000 } } : a) }
      return t[k]
    },
  })
  db.t("organizationAgentKeys").push({ id: "k1", organizationId: cfg.VESTO_ORG_ID, minimaxKeyEnc: chave ? encryptApiKey("minimax-TESTE-wxyz") : null, minimaxLast4: "wxyz", minimaxVoices: vozes })
  const env = { db, prisma, saiu: [], tts: [], presenca: [], minimax: null, whatsapp: null, baloes: [], abertura: null, n: 0 }
  env.deps = {
    prisma,
    io: null,
    noTyping: true,
    composeSdrReply: async () => ({ text: env.baloes.join("\n\n"), balloons: env.baloes, model: "fake", costUsd: 0, ...(env.abertura ? { openingPhase: env.abertura } : {}) }),
    fetchImpl: async (_url, opts) => {
      env.tts.push({ body: JSON.parse(opts.body), auth: opts.headers.Authorization })
      return new Response(JSON.stringify(env.minimax || { data: { audio: Buffer.from("mp3-falso").toString("hex") }, extra_info: { usage_characters: 80, audio_length: 6000 }, base_resp: { status_code: 0 } }))
    },
    sendPresence: async (...a) => env.presenca.push(JSON.stringify(a)),
    sendText: async (_i, _para, texto) => {
      env.saiu.push({ tipo: "texto", texto })
      return { key: { id: `TEXTO_TESTE_${(env.n += 1)}` }, status: "SERVER_ACK" }
    },
    sendMedia: async () => {
      throw new Error("áudio tem de sair como nota de voz")
    },
    sendWhatsAppAudio: async (_i, _para, a) => {
      if (env.whatsapp) return env.whatsapp()
      env.saiu.push({ tipo: "audio", bytes: Buffer.from(a.audio, "base64").toString() })
      return { key: { id: `AUDIO_TESTE_${(env.n += 1)}` }, status: "SERVER_ACK" }
    },
  }
  return env
}

let seq = 0
function conversa(env, phone = TESTE) {
  const id = `c${(seq += 1)}`
  env.db.t("crmContact").push({ id: `ct_${id}`, userId: VESTO, phone, name: "Carol", archived: false, customFields: {} })
  env.db.t("crmConversation").push({ id, userId: VESTO, contactId: `ct_${id}`, remoteJid: `${phone}@s.whatsapp.net`, aiEnabled: true, createdAt: new Date(), lastMessageAt: new Date(), lastMessageFromMe: false })
  return id
}
function msg(env, conversationId, { type = "audio", fromMe = false, segAtras = 30, body, source = null }) {
  const at = new Date(Date.now() - segAtras * 1000)
  env.db.t("crmMessage").push({ id: `m${(seq += 1)}`, messageId: `w${seq}`, conversationId, userId: VESTO, fromMe, type, source, body: body ?? (type === "audio" ? "[Áudio] oi, quero saber mais" : "oi, quero saber mais"), timestamp: at, createdAt: at })
}
async function responder(env, conversationId, baloes, { over = {}, kind = cfg.KIND } = {}) {
  env.baloes = baloes
  env.saiu.length = 0
  env.tts.length = 0
  const conv = env.db.t("crmConversation").find((c) => c.id === conversationId)
  const d = await env.prisma.crmDelivery.create({
    data: { userId: VESTO, conversationId, remoteJid: conv.remoteJid, kind, sourceId: "sdr", scheduledAt: new Date(), ...(kind === cfg.KIND_FU ? { actionPayload: { touch: 1, angle: "x" } } : {}) },
  })
  await settings.runWith({ ...LIGADO, ...over }, () => sdr.materializeSdrDelivery(env.deps, d))
  return env.db.t("crmDelivery").find((x) => x.id === d.id)
}
const tipos = (env) => env.saiu.map((x) => x.tipo).join()
const textos = (env) => env.saiu.filter((x) => x.tipo === "texto").map((x) => x.texto)
const evs = (env, conversationId, type) => env.db.t("crmAiSdrEvent").filter((e) => e.conversationId === conversationId && e.type === type)
const FALA = ["Oi, Carol! Que bom te ouvir 😊", "Me conta, você vende no atacado ou no varejo?"]

async function main() {
  console.log("\n— Lead manda áudio —")
  let e = ambiente()
  let c = conversa(e)
  msg(e, c, { type: "text", segAtras: 60 })
  msg(e, c, {})
  let d = await responder(e, c, [...FALA, "O plano fica R$ 997 por mês.", "Faz sentido pra você?"])
  check("sai 1 áudio e o resto em texto, na ordem", tipos(e) === "audio,texto,texto" && textos(e)[0] === "O plano fica R$ 997 por mês." && textos(e)[1] === "Faz sentido pra você?" && d.status === "sent", { saiu: e.saiu, d })
  check("um áudio só, juntando os balões seguidos, sem emoji", e.tts.length === 1 && e.tts[0].body.text === "Oi, Carol! Que bom te ouvir\nMe conta, você vende no atacado ou no varejo?", e.tts)
  check("chave e voz da empresa, em HD", e.tts[0]?.auth === "Bearer minimax-TESTE-wxyz" && e.tts[0]?.body.voice_setting.voice_id === VOZ && e.tts[0]?.body.model === "speech-2.8-hd", e.tts)
  check('mostra "gravando áudio" antes', e.presenca.some((p) => /recording/.test(p)), e.presenca)
  const ok = evs(e, c, "audio_enviado")
  check("evento audio_enviado com caracteres, duração e custo", ok.length === 1 && ok[0].payload.caracteres === 80 && ok[0].payload.duracaoSeg === 6 && ok[0].costUsd === 0.008, ok)
  const nossa = e.db.t("crmMessage").find((m) => m.conversationId === c && m.type === "audio" && m.fromMe)
  check("fica no chat como mensagem do agente, com o texto falado", nossa?.source === "agent_media" && nossa.sentBySource === "agente_ia" && /Que bom te ouvir/.test(nossa.body), nossa)
  check("resposta contada como enviada (3 partes)", evs(e, c, "auto_sent")[0]?.payload.parts === 3, evs(e, c, "auto_sent"))
  d = await responder(e, c, FALA)
  check("já respondido em áudio: não responde de novo", d.status === "cancelled" && d.error === "ja_respondida" && !e.saiu.length, d)

  e = ambiente()
  c = conversa(e)
  msg(e, c, {})
  await responder(e, c, ["O plano fica R$ 997.", "Que bom te ouvir!"])
  check("número primeiro: texto e depois áudio", tipos(e) === "texto,audio", e.saiu)

  e = ambiente()
  c = conversa(e)
  msg(e, c, {})
  await responder(e, c, ["Que bom te ouvir!"])
  check("resposta de um balão: só o áudio, sem repetir em texto", tipos(e) === "audio" && evs(e, c, "auto_sent")[0]?.payload.parts === 1, e.saiu)
  for (let i = 0; i < 4; i += 1) e.db.t("crmMessage").push({ id: `x${i}`, conversationId: c, userId: VESTO, fromMe: true, type: "audio", source: "agent_media", body: "oi", timestamp: new Date(), createdAt: new Date() })
  const trava = await sdr.shouldSkipSdr(e.deps, e.db.t("crmConversation").find((x) => x.id === c))
  check("áudio conta na trava de mensagens seguidas sem resposta", trava.skip && trava.reason === "max_outbound_streak", trava)

  console.log("\n— Quando não é para sair áudio —")
  const soTexto = async (nome, { env = ambiente(), phone, prepara, baloes = FALA, over, kind, motivo } = {}) => {
    const id = conversa(env, phone)
    if (prepara) prepara(env, id)
    else msg(env, id, {})
    const row = await responder(env, id, baloes, { over, kind })
    const ev = evs(env, id, "audio_em_texto")
    const certo = tipos(env) === baloes.map(() => "texto").join() && JSON.stringify(textos(env)) === JSON.stringify(baloes) && row.status === "sent"
    check(nome, certo && !evs(env, id, "audio_enviado").length && (motivo ? ev.length === 1 && motivo.test(ev[0].payload.motivo) : ev.length === 0), { saiu: env.saiu, ev, row })
    return { env, id }
  }
  await soTexto("lead manda texto: só texto", { prepara: (x, id) => msg(x, id, { type: "text" }) })
  await soTexto("áudio antigo, já respondido: só texto", {
    prepara: (x, id) => {
      msg(x, id, { segAtras: 300 })
      msg(x, id, { type: "text", fromMe: true, source: "sdr", segAtras: 200, body: "oi" })
      msg(x, id, { type: "text" })
    },
  })
  await soTexto("áudio desligado no painel (padrão): só texto", { over: { "audio.ativo": false } })
  await soTexto("telefone fora da lista de teste: só texto", { phone: OUTRO })
  {
    const x = ambiente()
    const id = conversa(x, OUTRO)
    msg(x, id, {})
    await responder(x, id, FALA, { over: { "audio.liberarTodos": true } })
    check("liberado para todos: telefone fora da lista recebe áudio", tipos(x) === "audio", x.saiu)
  }
  {
    const x = ambiente()
    const id = conversa(x, "554599049134")
    msg(x, id, {})
    await responder(x, id, FALA)
    check("telefone de teste sem o nono dígito também vale", tipos(x) === "audio", x.saiu)
  }
  {
    // O lead manda o áudio enquanto os balões da resposta anterior ainda saem.
    const x = ambiente()
    const id = conversa(x)
    const ha = (s) => new Date(Date.now() - s * 1000)
    msg(x, id, { type: "text", segAtras: 100 })
    msg(x, id, { segAtras: 40 })
    msg(x, id, { type: "text", fromMe: true, source: "sdr", segAtras: 35, body: "segundo balão" })
    x.db.t("crmDelivery").push({ id: "ant", userId: VESTO, conversationId: id, kind: cfg.KIND, status: "sent", sentAt: ha(34), createdAt: ha(90), actionPayload: { coveredUntil: ha(60).toISOString() } })
    await responder(x, id, FALA)
    check("áudio que chegou no meio da resposta anterior também vale", tipos(x) === "audio", x.saiu)
  }
  {
    const x = ambiente()
    const id = conversa(x)
    msg(x, id, { segAtras: 7200 })
    const conteudo = ["Conseguiu pensar no que a gente conversou?"]
    await responder(x, id, conteudo, { kind: cfg.KIND_FU, over: { "horarios.proativoInicio": 0, "horarios.proativoFim": 24 } })
    check("follow-up nunca vira áudio", tipos(x) === "texto" && !x.tts.length, { saiu: x.saiu, d: x.db.t("crmDelivery") })
  }
  {
    const x = ambiente()
    x.abertura = "03"
    await soTexto("abertura fixa nunca vira áudio", { env: x })
  }
  {
    const x = ambiente()
    const id = conversa(x)
    msg(x, id, {})
    x.db.t("crmAiSdrState").push({ id: "s1", conversationId: id, userId: VESTO, enabled: true, modeOverride: "draft" })
    await responder(x, id, FALA)
    check("rascunho: nada é falado nem enviado", !x.saiu.length && !x.tts.length && x.db.t("crmAiSdrDraft").length === 1, x.saiu)
  }
  await soTexto("resposta com preço e horário: tudo em texto", { baloes: ["Fica R$ 997 por mês.", "Consegue terça às 10h?"], motivo: /preço/ })
  await soTexto("maior que o tamanho máximo: texto", { baloes: ["Que bom te ouvir por aqui, vamos conversar com calma sobre a sua marca"], over: { "audio.maxCaracteres": 50 }, motivo: /tamanho/ })

  console.log("\n— Falhas voltam para texto, sem duplicar —")
  const falha = async (nome, muda, motivo, opts = {}) => {
    const env = ambiente(opts)
    muda?.(env)
    const r = await soTexto(nome, { env, motivo, over: opts.over })
    check("   nenhum áudio fica na fila para sair depois", !env.db.t("crmDelivery").some((x) => x.kind === "agent_media" && ["pending", "sending"].includes(x.status)))
    return r
  }
  await falha("MiniMax com erro", (x) => (x.minimax = { base_resp: { status_code: 1008, status_msg: "insufficient balance" } }), /./)
  await falha("WhatsApp recusa o áudio", (x) => {
    x.whatsapp = async () => {
      throw new Error("Evolution fora do ar")
    }
  }, /não saiu.*Evolution/)
  await falha("sem chave MiniMax", null, /chave/, { chave: false })
  await falha("taxa da voz clonada pendente", null, /não ativada/, { vozes: [{ id: VOZ, name: "Leo", used: false }] })
  await falha("voz que o CRM não conhece (pode cobrar taxa)", null, /não ativada/, { vozes: [] })
  await falha("nenhuma voz escolhida", null, /nenhuma voz/, { over: { "audio.voz": "" } })
  {
    const x = ambiente()
    const id = conversa(x)
    msg(x, id, {})
    for (let i = 0; i < 2; i += 1) x.db.t("crmAiSdrEvent").push({ id: `ev${i}`, conversationId: id, type: "audio_enviado", createdAt: new Date(), payload: {} })
    await responder(x, id, FALA, { over: { "audio.limiteConversaDia": 2 } })
    check("limite do dia: texto, com o motivo", tipos(x) === "texto,texto" && /limite/.test(evs(x, id, "audio_em_texto")[0]?.payload.motivo), x.saiu)
  }

  console.log("\n— Painel, MCP e barra do Chat —")
  const D = settings.buildDefaults()
  check("padrões: desligado, só telefones de teste, 5 por dia, 400 caracteres", D["audio.ativo"] === false && D["audio.liberarTodos"] === false && D["audio.telefonesTeste"].join() === TESTE && D["audio.limiteConversaDia"] === 5 && D["audio.maxCaracteres"] === 400)
  check("validação recusa valores inválidos", !settings.validateOverrides({ "audio.maxCaracteres": 5000 }).ok && !settings.validateOverrides({ "audio.voz": "a b<" }).ok && !settings.validateOverrides({ "audio.quando": "sempre" }).ok && settings.validateOverrides(LIGADO).ok)
  const p = ambiente({ vozes: [{ id: VOZ, name: "Leo", used: true }, { id: "Vesto_nova", name: "Nova", used: false }] })
  check("a lista só tem vozes ativadas", JSON.stringify(await audio.vozesAtivadas(p.prisma)) === JSON.stringify([{ id: VOZ, nome: "Leo" }]))
  const avisos = audio.avisos({ ...D, "audio.ativo": true })
  check("avisa voz não escolhida e telefone de teste que o SDR não atende", avisos.length === 2 && /nenhuma voz/.test(avisos[0]) && /final 9134/.test(avisos[1]), avisos)
  check("desligado não avisa nada", !audio.avisos(D).length)
  check("MCP conhece a seção Áudio", require("../src/lib/crmAiSdrMcp").SECTION_TITLES.audio === "Áudio")
  const b = ambiente()
  c = conversa(b)
  const ev = (type, payload) => b.db.t("crmAiSdrEvent").push({ id: type, conversationId: c, type, payload, createdAt: new Date() })
  ev("audio_enviado", { duracaoSeg: 6 })
  ev("audio_em_texto", { motivo: "limite de áudios do dia nesta conversa" })
  const barra = await require("../src/lib/crmAiSdrChatPanel").conversationPanel(b.prisma, { conversationId: c })
  const linha = (t) => barra.events.find((x) => x.type === t)
  check("barra do Chat mostra os dois eventos", linha("audio_enviado")?.rotulo === "respondeu em áudio" && linha("audio_em_texto")?.rotulo === "áudio virou texto" && /limite/.test(linha("audio_em_texto").payload.motivo), barra.events)

  console.log(`\n${pass} ok, ${fail} falha(s)`)
  process.exit(fail ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

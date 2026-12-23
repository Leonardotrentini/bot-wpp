/**
 * Campanhas por frase do anúncio (SDR Vesto v2): gatilho, abertura, roteiro, vídeo "como funciona", follow-up,
 * reserva de 3 min, painel e MCP. Usa o SDR, o envio de balões e a fila de mídia reais, com banco em memória,
 * modelo e WhatsApp simulados. Nada sai pelo WhatsApp:
 *   node scripts/test-sdr-campanhas.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-campanhas"
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "auto"
process.env.ANTHROPIC_API_KEY = "sk-test-local-nao-usada"
process.env.AI_SDR_BLOCKED_PHONES = "5500000000000"
process.env.AI_SDR_SKIP_WINDOW_CHECK = "1"

// Modelo falso: cada teste diz o que ele responde; guarda o que recebeu.
const anthropic = require("../src/lib/crmAiAnthropic")
const ia = { chamadas: [], roteiro: [] }
anthropic.callSdrModel = async (req) => {
  ia.chamadas.push(req)
  const r = ia.roteiro.shift() || { content: "Me conta mais 🙂" }
  const toolCalls = (r.tools || []).map((t, i) => ({ id: `call_${ia.chamadas.length}_${i}`, function: { name: t.name, arguments: JSON.stringify(t.args || {}) } }))
  return { content: r.content || "", toolCalls, rawContent: [], model: "fake", costUsd: 0, stopReason: "end_turn" }
}
require("../src/lib/crmAiSdrRevenue").syncRevenueFromLead = async () => null
require("../src/lib/metaConversions").fireMetaForNewContactTag = async () => null
require("../src/lib/mcpInstagramEval").avaliarInstagram = async () => ({ erro: "teste" })
require("../src/lib/leadAlert").sendAlertToLeo = async () => ({ ok: true })
const conexao = require("../src/lib/whatsappConnection")
conexao.ensureWhatsAppConnected = async (_p, userId) => ({ connected: true, instanceName: `inst_${userId}` })

const { createDb } = require("./lib/fakePrismaSdr")
const cfg = require("../src/lib/crmAiSdrConfig")
const settings = require("../src/lib/crmAiSdrSettings")
const campanhas = require("../src/lib/crmAiSdrCampanhas")
const sdr = require("../src/lib/crmAiSdrVesto")

const VESTO = cfg.VESTO_USER_ID
const FRASE = "QUERO GARANTIR MINHA VAGA! 🙋‍♂️"
const DE_HOJE = "Quero aumentar as vendas da minha empresa!"
const LEGENDA = "Faz sentido pra tua marca?"
const EXPLICA = "A gente monta tudo agora e a campanha entra no ar na 1ª semana de janeiro."
let pass = 0
let fail = 0
const check = (label, cond, extra) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${cond || extra === undefined ? "" : `\n     ${JSON.stringify(extra).slice(0, 1200)}`}`)
}
const igual = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const [SEMENTE] = campanhas.padrao()
const VIDEO = { id: "midia_teste", nome: "como-funciona.mp4", tamanho: 9 }
const LIGADA = { ...SEMENTE, ativo: true, video: VIDEO }
const config = (lista, over = {}) => ({ "campanhas.lista": lista, "formato.debounceMinSeg": 0.001, "formato.intervaloMinSeg": 0, "formato.intervaloMaxSeg": 0, ...over })

/** Banco novo + WhatsApp falso. */
function ambiente() {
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
  const prisma = new Proxy(db.prisma, { get: (t, k) => (k === "crmMessage" ? mensagens : t[k]) })
  db.t("crmAiSdrMidia").push({ id: VIDEO.id, userId: VESTO, nome: VIDEO.nome, mime: "video/mp4", tamanho: 9, dados: Buffer.from("mp4-falso") })
  db.t("crmKanbanStage").push({ id: "et1", userId: VESTO, name: "Qualificando", sortOrder: 1 })
  const env = { db, prisma, saiu: [], n: 0, falhaVideo: null }
  env.deps = {
    prisma,
    io: null,
    noTyping: true,
    sendPresence: async () => null,
    sendText: async (_i, _para, texto) => {
      env.saiu.push(texto)
      return { key: { id: `TEXTO_TESTE_${(env.n += 1)}` }, status: "SERVER_ACK" }
    },
    sendMedia: async (_i, _para, m) => {
      env.ecoNosso = campanhas.videoSaindo(VESTO)
      if (env.falhaVideo) throw new Error(env.falhaVideo)
      env.midia = m
      env.saiu.push(`[${m.mediatype}]`)
      return { key: { id: `VIDEO_TESTE_${(env.n += 1)}` }, status: "SERVER_ACK", message: { videoMessage: { url: "https://exemplo.invalid/v", mediaKey: "k", directPath: "/v" } } }
    },
  }
  return env
}

let seq = 0
function conversa(env, { phone = "5511988887777" } = {}) {
  const id = `c${(seq += 1)}`
  env.db.t("crmContact").push({ id: `ct_${id}`, userId: VESTO, phone, name: "Carol", archived: false, customFields: {} })
  env.db.t("crmConversation").push({ id, userId: VESTO, contactId: `ct_${id}`, remoteJid: `${phone}@s.whatsapp.net`, aiEnabled: true, createdAt: new Date(), lastMessageAt: new Date(), lastMessageFromMe: false })
  return id
}
function lead(env, conversationId, body, { segAtras = 0, fromMe = false, source = null } = {}) {
  const at = new Date(Date.now() - segAtras * 1000)
  env.db.t("crmMessage").push({ id: `m${(seq += 1)}`, messageId: `w${seq}`, conversationId, userId: VESTO, fromMe, type: "text", source, body, timestamp: at, createdAt: at })
}
async function rodar(env, conversationId, over, { kind = cfg.KIND, respostas = [], payload = null } = {}) {
  await new Promise((r) => setTimeout(r, 5)) // horários diferentes entre o que o lead escreveu e a resposta
  env.saiu.length = 0
  ia.chamadas.length = 0
  ia.roteiro = respostas
  const conv = env.db.t("crmConversation").find((c) => c.id === conversationId)
  const d = await env.prisma.crmDelivery.create({ data: { userId: VESTO, conversationId, remoteJid: conv.remoteJid, kind, sourceId: "sdr", scheduledAt: new Date(), ...(payload ? { actionPayload: payload } : {}) } })
  await settings.runWith(over, () => sdr.materializeSdrDelivery(env.deps, d))
  await new Promise((r) => setTimeout(r, 5))
  return env.db.t("crmDelivery").find((x) => x.id === d.id)
}
const tagsDe = (env, c) => env.db.t("crmContactTag").filter((l) => l.contactId === `ct_${c}`).map((l) => env.db.t("crmTag").find((t) => t.id === l.tagId)?.name)
const evs = (env, c, type) => env.db.t("crmAiSdrEvent").filter((e) => e.conversationId === c && e.type === type)
const estado = (env, c) => env.db.t("crmAiSdrState").find((s) => s.conversationId === c)
const sistema = (i = 0) => (ia.chamadas[i]?.systemBlocks || []).map((b) => b.text).join("\n\n")
const ferramentas = (i = 0) => (ia.chamadas[i]?.tools || []).map((t) => t.function?.name || t.name)

/** Lead que já entrou na campanha e recebeu a abertura. */
async function naCampanha(over = config([LIGADA])) {
  const env = ambiente()
  const c = conversa(env)
  lead(env, c, FRASE)
  await rodar(env, c, over)
  return { env, c, over }
}
const pedeVideo = [{ tools: [{ name: "enviar_video_campanha", args: { explicacao: EXPLICA } }] }, { content: LEGENDA }]

async function main() {
  const padrao = settings.buildDefaults()

  console.log("\n— Semente —")
  check("vem pronta e DESLIGADA, sem vídeo", padrao["campanhas.lista"].length === 1 && SEMENTE.nome === "Oferta Janeiro" && SEMENTE.ativo === false && SEMENTE.video === null, SEMENTE)
  check("passa na própria validação e não conta como campo alterado", igual(settings.validateOverrides({ "campanhas.lista": padrao["campanhas.lista"] }).overrides, {}) && settings.validateOverrides({ "campanhas.lista": padrao["campanhas.lista"] }).ok)
  check("roteiro com 2 vagas, preço e ferramenta do vídeo", /restam 2 vagas/.test(SEMENTE.roteiro) && /R\$500 em janeiro, R\$997 em fevereiro, R\$997 em março/.test(SEMENTE.roteiro) && SEMENTE.roteiro.includes(campanhas.TOOL_VIDEO))

  console.log("\n— Abertura —")
  {
    const { env, c } = await naCampanha()
    check("lead com a frase: só a abertura da campanha, na ordem", igual(env.saiu, SEMENTE.abertura) && !ia.chamadas.length, env.saiu)
    check("sem msg 01, 02 e 03", !env.saiu.some((t) => [padrao["mensagens.msg01"], padrao["mensagens.msg02"], padrao["mensagens.msg03"]].includes(t)))
    check("aplica a tag", igual(tagsDe(env, c), ["OFERTA JANEIRO"]), tagsDe(env, c))
    check("grava a campanha no estado", estado(env, c)?.campanhaKey === "oferta_janeiro" && estado(env, c)?.enabled === true, estado(env, c))
    check("evento de entrada, uma vez", evs(env, c, "campanha_iniciada").length === 1)
    lead(env, c, "Tenho sim! Sou a Ana, @lojadaana")
    await rodar(env, c, config([LIGADA]), { respostas: [{ content: "Boa, Ana! Vocês vendem no atacado ou no varejo?" }] })
    check("depois da abertura segue o roteiro, sem msg 03", igual(env.saiu, ["Boa, Ana! Vocês vendem no atacado ou no varejo?"]) && ia.chamadas.length === 1, env.saiu)
    check("roteiro entra no prompt", sistema().includes("CAMPANHA DESTA CONVERSA: Oferta Janeiro") && sistema().includes(SEMENTE.roteiro))
    check("ferramenta do vídeo disponível", ferramentas().includes("enviar_video_campanha"), ferramentas())
    check("a frase aparece para a IA como mensagem automática do anúncio", JSON.stringify(ia.chamadas[0].messages).includes("Mensagem automática do anúncio"))
    check("tag e evento não se repetem", tagsDe(env, c).length === 1 && evs(env, c, "campanha_iniciada").length === 1)
  }
  for (const [nome, over, msg] of [
    ["frase de hoje, com a campanha ligada", config([LIGADA]), DE_HOJE],
    ["campanha desligada", config([{ ...LIGADA, ativo: false }]), FRASE],
    ["configuração padrão", config(padrao["campanhas.lista"]), FRASE],
  ]) {
    const env = ambiente()
    const c = conversa(env)
    lead(env, c, msg)
    await rodar(env, c, over)
    check(`${nome}: abertura normal (msg 01 + 02)`, igual(env.saiu, [padrao["mensagens.msg01"], padrao["mensagens.msg02"]]) && !tagsDe(env, c).length && !estado(env, c)?.campanhaKey, env.saiu)
    lead(env, c, "Sou a Ana, vendo no atacado")
    lead(env, c, "@lojadaana")
    await rodar(env, c, over, { respostas: [{ content: "ok" }] })
    if (ia.chamadas.length) check(`${nome}: prompt e ferramentas sem campanha`, !/CAMPANHA DESTA CONVERSA/.test(sistema()) && !ferramentas().includes("enviar_video_campanha"))
  }
  for (const v of ["quero garantir minha vaga", "Quéro garantir minha VAGA!!!", "  QUERO GARANTIR  MINHA VAGA 🙋🏽‍♀️🔥", "Quero garantir minha vaga! Meu nome é Ana"]) check(`casa: "${v}"`, campanhas.casar(v, [LIGADA])?.key === "oferta_janeiro")
  for (const v of ["quero garantir minha vagarosa", "oi, quero garantir minha vaga", "garantir minha vaga", DE_HOJE, "", "🙋‍♂️"]) check(`não casa: "${v}"`, campanhas.casar(v, [LIGADA]) === null)
  {
    const env = ambiente()
    const c = conversa(env)
    lead(env, c, "Oi, tudo bem?", { segAtras: 90000 })
    lead(env, c, "Tudo! Me conta da tua marca", { segAtras: 89000, fromMe: true, source: "sdr" })
    lead(env, c, FRASE)
    await rodar(env, c, config([LIGADA]), { respostas: [{ content: "Oi de novo!" }] })
    check("quem já tinha conversa não recebe a abertura da campanha", igual(env.saiu, ["Oi de novo!"]) && !estado(env, c)?.campanhaKey, env.saiu)
  }
  {
    const comEtapa = async (etapaNome) => {
      const r = await naCampanha(config([{ ...LIGADA, etapaNome }]))
      return { ...r, conv: r.env.db.t("crmConversation").find((x) => x.id === r.c) }
    }
    const a = await comEtapa("Qualificando")
    check("etapa do Kanban aplicada", a.conv.kanbanStageId === "et1", a.conv)
    const b = await comEtapa("Etapa Errada")
    check("etapa que não existe não é criada, e a abertura sai", !b.conv.kanbanStageId && b.env.db.t("crmKanbanStage").length === 1 && b.env.saiu.length === 3 && evs(b.env, b.c, "campanha_iniciada")[0].payload.etapaInexistente === "Etapa Errada")
  }
  {
    const { env, c } = await naCampanha()
    lead(env, c, "Tenho interesse")
    await rodar(env, c, config([{ ...LIGADA, ativo: false }]), { respostas: [{ content: "Boa!" }] })
    check("desligou a campanha: quem já entrou segue no roteiro", sistema().includes(SEMENTE.roteiro))
    env.db.t("crmAiSdrState").length = 0
    lead(env, c, "E aí?")
    await rodar(env, c, config([LIGADA]), { respostas: [{ content: "Oi!" }] })
    check("conversa unificada (estado perdido): reconhece pela abertura já enviada", sistema().includes(SEMENTE.roteiro))
  }

  console.log("\n— Vídeo —")
  {
    const { env, c, over } = await naCampanha()
    lead(env, c, "como funciona?")
    const d = await rodar(env, c, over, { respostas: [...pedeVideo] })
    check("vídeo primeiro, texto depois", igual(env.saiu, ["[video]", LEGENDA]) && d.status === "sent", env.saiu)
    check("arquivo guardado, já convertido, sem legenda no vídeo", Buffer.from(env.midia.media, "base64").toString() === "mp4-falso" && env.midia.jaConvertido === true && !env.midia.caption, env.midia)
    check("evento video_enviado", evs(env, c, "video_enviado").length === 1 && !evs(env, c, "video_em_texto").length)
    const m = env.db.t("crmMessage").find((x) => x.conversationId === c && x.type === "video")
    check("conta como mensagem nossa e não copia o arquivo na conversa", m?.fromMe && m.source === "agent_media" && m.sentBySource === "agente_ia" && !m.raw?._localMedia, m)
    const row = env.db.t("crmDelivery").find((x) => x.mediaType === "video")
    check("fila limpa o arquivo depois de enviar", row.status === "sent" && row.mediaBase64 === null && row.sourceId === `sdr:video:${VIDEO.id}`, row)
    check("eco do WhatsApp durante o envio é reconhecido como nosso", env.ecoNosso === true)
    lead(env, c, "me explica de novo como funciona")
    await rodar(env, c, over, { respostas: [{ content: "Funciona assim: a gente monta tudo agora." }] })
    check("2º pedido: só texto, sem a ferramenta", igual(env.saiu, ["Funciona assim: a gente monta tudo agora."]) && !ferramentas().includes("enviar_video_campanha") && /JÁ foi enviado/.test(sistema()), env.saiu)
    lead(env, c, "manda o vídeo de novo")
    await rodar(env, c, over, { respostas: [...pedeVideo] })
    check("mesmo se a IA insistir, não sai de novo", !env.saiu.includes("[video]") && evs(env, c, "video_enviado").length === 1, env.saiu)
  }
  {
    const { env, c, over } = await naCampanha()
    lead(env, c, "como funciona? e quanto custa?")
    await rodar(env, c, over, { respostas: [pedeVideo[0], { content: "São R$500 em janeiro e R$997 em fevereiro e março." }] })
    check("respondeu outra coisa junto: a legenda fecha", igual(env.saiu, ["[video]", "São R$500 em janeiro e R$997 em fevereiro e março.", LEGENDA]), env.saiu)
  }
  {
    const { env, c, over } = await naCampanha()
    env.falhaVideo = "Evolution fora do ar"
    lead(env, c, "como funciona?")
    const d = await rodar(env, c, over, { respostas: [...pedeVideo] })
    const ev = evs(env, c, "video_em_texto")
    check("falha no envio: explicação em texto + pergunta", igual(env.saiu, [EXPLICA, LEGENDA]) && d.status === "sent", env.saiu)
    check("evento video_em_texto com o motivo", ev.length === 1 && /fora do ar/.test(ev[0].payload.motivo) && !evs(env, c, "video_enviado").length, ev)
    env.falhaVideo = null
    lead(env, c, "não entendi como funciona")
    await rodar(env, c, over, { respostas: [...pedeVideo] })
    check("falha certa: pode tentar no próximo pedido", env.saiu[0] === "[video]", env.saiu)
  }
  {
    const { env, c, over } = await naCampanha()
    env.falhaVideo = "timeout ao enviar"
    lead(env, c, "como funciona?")
    await rodar(env, c, over, { respostas: [...pedeVideo] })
    env.falhaVideo = null
    lead(env, c, "como funciona mesmo?")
    await rodar(env, c, over, { respostas: [{ content: "Assim: a gente monta tudo." }] })
    check("envio incerto (tempo esgotado) conta como enviado", !ferramentas().includes("enviar_video_campanha") && !env.saiu.includes("[video]"))
  }
  {
    const { env, c, over } = await naCampanha()
    env.db.t("crmAiSdrMidia").length = 0
    lead(env, c, "como funciona?")
    await rodar(env, c, over, { respostas: [...pedeVideo] })
    check("arquivo sumiu: explicação em texto + evento", igual(env.saiu, [EXPLICA, LEGENDA]) && evs(env, c, "video_em_texto").length === 1, env.saiu)
  }
  {
    const { env, c, over } = await naCampanha()
    estado(env, c).modeOverride = "draft"
    lead(env, c, "como funciona?")
    await rodar(env, c, over, { respostas: [...pedeVideo] })
    check("modo rascunho: nada sai, sugestão com a explicação", !env.saiu.length && env.db.t("crmAiSdrDraft")[0]?.originalText === `${EXPLICA}\n\n${LEGENDA}`, env.db.t("crmAiSdrDraft"))
  }
  {
    const { env, c } = await naCampanha(config([{ ...LIGADA, video: null }]))
    lead(env, c, "como funciona?")
    await rodar(env, c, config([{ ...LIGADA, video: null }]), { respostas: [{ content: "Assim." }] })
    check("campanha sem vídeo: sem ferramenta, explica em texto", !ferramentas().includes("enviar_video_campanha") && /Não há vídeo disponível/.test(sistema()))
  }

  console.log("\n— Follow-up —")
  {
    const { env, c, over } = await naCampanha()
    const fus = env.db.t("crmDelivery").filter((d) => d.conversationId === c && d.kind === cfg.KIND_FU && d.status === "pending")
    check("abertura agenda a cadência de quem ainda não respondeu", fus.length > 0 && fus[0].actionPayload?.cadence === "nova", fus[0])
    const d = await rodar(env, c, over, { kind: cfg.KIND_FU, payload: { touch: 1, angle: "retomar", cadence: "nova" }, respostas: [{ content: "Ainda quer uma das 2 vagas de janeiro?" }] })
    check("follow-up mantém o contexto da campanha", sistema().includes(SEMENTE.roteiro) && /Neste follow-up/.test(sistema()) && /Nunca invente nem mude o número de vagas/.test(sistema()), d)
    check("follow-up sai e não tem ferramentas", igual(env.saiu, ["Ainda quer uma das 2 vagas de janeiro?"]) && !ferramentas().length, { d, saiu: env.saiu })
    const d2 = await rodar(env, c, over, { kind: cfg.KIND_FU, payload: { touch: 2, angle: "x", cadence: "nova" }, respostas: [{ content: "x" }] })
    check("limite das primeiras 24h continua valendo", d2.status === "pending" && d2.error === "limite_24h" && !env.saiu.length, d2)
  }

  console.log("\n— Reserva de 3 min —")
  for (const [nome, lista, esperado] of [
    ["campanha ligada: reserva é a abertura dela", [LIGADA], SEMENTE.abertura],
    ["campanha desligada: msg 01 + 02", [{ ...LIGADA, ativo: false }], [padrao["mensagens.msg01"], padrao["mensagens.msg02"]]],
  ]) {
    const env = ambiente()
    const c = conversa(env)
    lead(env, c, FRASE, { segAtras: 200 })
    const row = await env.prisma.crmDelivery.create({ data: { userId: VESTO, conversationId: c, remoteJid: "x", kind: "ai_sdr_fallback", status: "fallback_wait", body: JSON.stringify({ at: new Date(Date.now() - 201000).toISOString() }), scheduledAt: new Date() } })
    await settings.runWith(config(lista), () => require("../src/lib/crmAiSdrFallback").runOpeningFallback(env.deps, row))
    const fila = env.db.t("crmDelivery").filter((d) => d.kind === "sdr").map((d) => d.body)
    check(nome, igual(fila, esperado) && Boolean(estado(env, c)?.campanhaKey) === lista[0].ativo, fila)
  }

  console.log("\n— Validação, painel e MCP —")
  const erroDe = (c) => settings.validateOverrides({ "campanhas.lista": Array.isArray(c) ? c : [{ ...LIGADA, ...c }] }).errors.join(" ")
  check("frase curta demais é recusada", /curta demais/.test(erroDe({ frases: ["oi"] })))
  check("frase repetida em duas campanhas é recusada", /já está em outra campanha/.test(erroDe([LIGADA, { ...LIGADA, key: "outra", nome: "Outra", frases: ["quero garantir minha vaga"] }])))
  check("tag que tira o lead do SDR é recusada", /tira o lead do SDR/.test(erroDe({ tags: ["Atendimento Humano"] })))
  check("sem frase, abertura ou roteiro é recusada", [{ frases: [] }, { abertura: [" "] }, { roteiro: "" }].every((x) => erroDe(x)))
  check("ligada sem vídeo: aviso ao publicar", settings.warnings(settings.effectiveFrom({ "campanhas.lista": [{ ...LIGADA, video: null }] })).some((w) => /nenhum vídeo/.test(w)))
  check("ligada: a frase conta como frase de anúncio; desligada, não", settings.isAdPhrase(FRASE, settings.effectiveFrom({ "campanhas.lista": [LIGADA] })) && !settings.isAdPhrase(FRASE, settings.effectiveFrom({})))
  {
    const env = ambiente()
    let erro = null
    await campanhas.conferirVideos(env.prisma, [{ ...LIGADA, video: { id: "nao_existe" } }]).catch((e) => (erro = e))
    await campanhas.conferirVideos(env.prisma, [LIGADA])
    check("vídeo que não foi enviado pelo painel é recusado no rascunho", erro?.code === "VALIDATION", erro?.message)
  }
  check("MCP mostra a seção Campanhas", require("../src/lib/crmAiSdrMcp").SECTION_TITLES.campanhas === "Campanhas")
  {
    const chat = require("fs").readFileSync(require("path").join(__dirname, "../src/lib/crmAiSdrChatPanel.js"), "utf8")
    check('barra do Chat: "enviou o vídeo da campanha"', chat.includes('video_enviado: () => ["enviou o vídeo da campanha", ""]'))
  }

  console.log("\n— Testar (simulação) —")
  {
    const { simulateSdrReply } = require("../src/lib/crmAiSdrSimulate")
    const over = config([LIGADA])
    const a = await simulateSdrReply({ messages: [{ from: "lead", text: FRASE }], overrides: over })
    check("mostra a abertura e a tag, sem gravar", igual(a.balloons, SEMENTE.abertura) && a.actions.some((x) => /OFERTA JANEIRO/.test(x.what)), a)
    ia.roteiro = [...pedeVideo]
    const b = await simulateSdrReply({ messages: [{ from: "lead", text: FRASE }, ...SEMENTE.abertura.map((text) => ({ from: "sdr", text })), { from: "lead", text: "como funciona?" }], overrides: over })
    check("mostra que enviaria o vídeo", b.actions.some((x) => /Enviaria o vídeo/.test(x.what)) && igual(b.balloons, [LEGENDA]), b)
  }

  console.log(`\nCampanhas do SDR: ${pass} ok / ${fail} falha(s)`)
  process.exit(fail ? 1 : 0)
}
main().catch((err) => {
  console.error(err)
  process.exit(1)
})

/**
 * Resposta em áudio do agente v2: o que pode ser falado, trava do piloto, limites, custo, rascunho e volta para texto.
 * Usa a entrega real do CRM (crmDelivery) com MiniMax e WhatsApp simulados. Sem banco e sem rede:
 *   node scripts/test-agents-audio.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-audio"

const conexao = require("../src/lib/whatsappConnection")
conexao.ensureWhatsAppConnected = async (_p, userId) => ({ connected: true, instanceName: `inst_${userId}` })

const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const store = require("../src/lib/agents/store")
const engine = require("../src/lib/agents/engine")
const cfgLib = require("../src/lib/agents/config")
const voz = require("../src/lib/agents/voiceReply")
const { buildHistory } = require("../src/lib/agents/compose")
const { activity } = require("../src/lib/agents/activity")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")

const { check, done } = makeChecker("Resposta em áudio do agente")
const ORG = "org_a"
const USER = "u_vendas"
const PILOTO = "5511999990001"
const VOZ = "Vesto_teste1"

// ── provedores simulados ──
let respostas = []
let minimax = () => ({ data: { audio: Buffer.from("mp3-falso").toString("hex") }, extra_info: { usage_characters: 80, audio_length: 6000 }, base_resp: { status_code: 0 } })
const tts = []
const fetchImpl = async (url, opts) => {
  const body = JSON.parse(opts.body)
  if (String(url).includes("minimax")) {
    tts.push({ body, auth: opts.headers.Authorization })
    return new Response(JSON.stringify(minimax()))
  }
  return { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: respostas.shift() || "Oi!" }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 10 }, model: "claude-sonnet-5-5" }) }
}

/** Tudo que chegou ao WhatsApp, em ordem. */
const saiu = []
let whatsapp = async () => ({ key: { id: `audio_${saiu.length}` }, status: "SERVER_ACK" })

async function main() {
  // ═════════ O que pode ser falado ═════════
  const texto = ["Fica R$ 120 a peça", "custa cento e vinte reais", "Olha aqui: vesto.com.br/catalogo", "me chama no pix", "Estamos na Rua das Flores", "Chega em três dias", "O prazo é curto", "te entrego amanhã", "A gente envia ainda hoje", "Tenho duas cores", "Meu email é a@b", "- vestido\n- saia", "Parcelamos sim", "sexta eu te chamo"]
  check("preço, link, Pix, endereço, prazo, número e lista: sempre texto", texto.every(voz.precisaTexto), texto.filter((t) => !voz.precisaTexto(t)))
  const fala = ["Oi, tudo bem? Como posso te ajudar hoje?", "Que legal! Você vende em loja ou pela internet?", "Esse vestido é lindo mesmo 😍", "Me conta um pouco da sua marca"]
  check("conversa comum pode virar áudio", !fala.some(voz.precisaTexto), fala.filter(voz.precisaTexto))
  check("fala sem emoji, sem marcação e sem comando de pausa", voz.textoFalado("*Oi*, tudo bem 😊👍🏽 ? _Legal_ <#a#>") === "Oi, tudo bem? Legal a", voz.textoFalado("*Oi*, tudo bem 😊👍🏽 ? _Legal_ <#a#>"))
  check("só emoji não vira áudio", voz.separar(["😍"], 400).items.every((x) => typeof x === "string"))
  let s = voz.separar(["Oi!", "Que legal!", "Fica R$ 50.", "Quer ver?"], 400)
  check("mistura: 1 áudio, resto em texto, na mesma ordem", s.items.length === 3 && s.items[0].falar === "Oi!\nQue legal!" && s.items[1] === "Fica R$ 50." && s.items[2] === "Quer ver?", s)
  s = voz.separar(["a".repeat(60), "b".repeat(60)], 100)
  check("áudio nunca passa do tamanho máximo", s.items[0].falar.length === 60 && s.items[1] === "b".repeat(60), s)
  check("tudo grande demais: texto", voz.separar(["a".repeat(500)], 400).motivo === "resposta maior que o tamanho máximo")

  // ═════════ Agente publicado ═════════
  const db = createDb({
    organizationMember: [{ id: "m1", organizationId: ORG, userId: USER, role: "OWNER" }],
    whatsAppConnection: [{ id: "c1", userId: USER, phone: "5511911112222", phoneDigits: "5511911112222", status: "CONNECTED" }],
    crmKanbanStage: [{ id: "st_a", userId: USER, name: "Novo", sortOrder: 0 }],
    organizationAgentKeys: [{ id: "k1", organizationId: ORG, anthropicKeyEnc: encryptApiKey("sk-ant-api03-TESTE-abcd"), anthropicLast4: "abcd", minimaxKeyEnc: encryptApiKey("minimax-TESTE-wxyz"), minimaxLast4: "wxyz", minimaxVoices: [{ id: VOZ, name: "Leo", used: true }], budgetAction: "pausar" }],
  })
  const { prisma } = db
  const agent = await store.createAgent(prisma, { organizationId: ORG, ownerUserId: USER, name: "Ana", templateKey: "atacado_moda", actor: USER })
  const cfg = cfgLib.normalizeConfig(agent.draftConfig)
  cfg.identidade.empresa = "Teste"
  cfg.escopo.contas = [USER]
  cfg.escopo.piloto = { ativo: true, telefones: [PILOTO] }
  for (const e of cfg.funil.estagios) e.etapaId = "st_a"
  cfg.alertas.destinatarios = [{ nome: "Dono", telefone: "5511988887777", tipos: ["*"] }]
  cfg.alertas.instanciaUserId = USER
  cfg.mensagens.abertura.ativo = false
  cfg.midia.audio.ativo = false
  cfg.midia.imagem.ativo = false
  cfg.midia.voz = { ...cfg.midia.voz, ativo: true, vozId: VOZ, vozNome: "Leo", velocidade: 1.1, limiteConversaDia: 5 }
  const publicar = async (muda) => {
    muda?.(cfg)
    await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG, config: cfg, actor: USER })
    await store.publish(prisma, { agentId: agent.id, organizationId: ORG, actor: USER })
    store.invalidate()
  }
  await publicar()
  await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG, status: "auto", actor: USER })
  store.invalidate()

  const deps = {
    prisma,
    io: null,
    noTyping: true,
    fetchImpl,
    sendPresence: async () => ({}),
    sendText: async () => ({ key: { id: "alerta" } }),
    sendMedia: async () => {
      throw new Error("áudio tem de sair como nota de voz")
    },
    sendWhatsAppAudio: async (instancia, para, a) => {
      const r = await whatsapp()
      saiu.push({ tipo: "audio", para, bytes: Buffer.from(a.audio, "base64").toString() })
      return r
    },
    sendCrmTextMessage: async (_d, { userId, conversationId, body }) => {
      saiu.push({ tipo: "texto", body })
      await prisma.crmMessage.create({ data: { userId, conversationId, messageId: `t_${Math.random()}`, fromMe: true, type: "text", body, source: "ai", sentBySource: "agente_ia", timestamp: new Date() } })
      return { ok: true }
    },
  }
  // "gravando…" real dura o tempo do áudio; aqui não esperamos.
  const criar = prisma.crmDelivery.create
  prisma.crmDelivery.create = (a) => criar(a.data.kind === "agent_media" ? { data: { ...a.data, presenceDelayMs: 1000 } } : a)

  const conversa = async (phone = PILOTO) => {
    const contact = await prisma.crmContact.create({ data: { userId: USER, remoteJid: `${phone}@s.whatsapp.net`, phone, name: "Maria" } })
    return prisma.crmConversation.create({ data: { userId: USER, contactId: contact.id, remoteJid: `${phone}@s.whatsapp.net`, kanbanStageId: null } })
  }
  const lead = (conv, type = "audio", at = new Date(Date.now() - 60000)) => prisma.crmMessage.create({ data: { userId: USER, conversationId: conv.id, messageId: `in_${Math.random()}`, fromMe: false, type, body: type === "text" ? "oi, tudo bem?" : "", source: "webhook", timestamp: at } })
  const responder = async (conv, texto_) => {
    respostas = [texto_]
    saiu.length = 0
    tts.length = 0
    const d = await prisma.crmDelivery.create({ data: { userId: USER, conversationId: conv.id, remoteJid: conv.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
    await engine.materializeDelivery(deps, d, { rand: () => 0.5 })
    return prisma.crmDelivery.findFirst({ where: { id: d.id } })
  }
  const tipos = () => saiu.map((x) => x.tipo).join()
  const eventos = (conv, type) => db.t("crmAiAgentEvent").filter((e) => e.conversationId === conv.id && e.type === type)

  // ═════════ Automático ═════════
  const c1 = await conversa()
  await lead(c1)
  let d = await responder(c1, "Oi, Maria! Que bom te ouvir 😊\n\nO vestido fica R$ 89,90.\n\nQuer ver as cores?")
  check("lead mandou áudio: responde com 1 nota de voz e o preço em texto", tipos() === "audio,texto,texto" && saiu[0].bytes === "mp3-falso" && saiu[1].body === "O vestido fica R$ 89,90." && d.status === "sent", { saiu, d })
  check("usa voz, qualidade, velocidade e chave da empresa, sem emoji", tts.length === 1 && tts[0].body.voice_setting.voice_id === VOZ && tts[0].body.voice_setting.speed === 1.1 && tts[0].body.model === "speech-2.8-turbo" && tts[0].auth === "Bearer minimax-TESTE-wxyz" && tts[0].body.text === "Oi, Maria! Que bom te ouvir", tts)
  const msg = db.t("crmMessage").find((m) => m.conversationId === c1.id && m.type === "audio" && m.fromMe)
  check("áudio fica no chat como mensagem do agente, com o texto falado", msg?.source === "agent_media" && msg.sentBySource === "agente_ia" && /Que bom te ouvir/.test(msg.body), msg)
  const ev = eventos(c1, "audio_enviado")
  check("custo do áudio registrado", ev.length === 1 && ev[0].costUsd === 0.0048 && ev[0].model === "speech-2.8-turbo" && ev[0].payload.caracteres === 80, ev)
  const at = await activity(prisma, { agentId: agent.id, organizationId: ORG })
  check("custo entra na Atividade e no gasto do mês", at.porModelo.some((m) => m.modelo === "speech-2.8-turbo" && m.custoUsd === 0.0048) && at.mes.gastoUsd >= 0.0048, at.porModelo)
  const hist = await buildHistory({ deps, conversationId: c1.id, config: cfg, state: {}, processMedia: false })
  check("agente lembra o que disse no áudio", hist.messages.some((m) => m.role === "assistant" && /Que bom te ouvir/.test(m.content)), hist.messages)
  await require("../src/lib/crmCore").ingestCrmMessage({ prisma }, { userId: USER, record: { key: { remoteJid: c1.remoteJid, fromMe: true, id: msg.messageId }, message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", seconds: 6, ptt: true } }, messageTimestamp: Math.floor(Date.now() / 1000) } })
  const eco = db.t("crmMessage").filter((m) => m.messageId === msg.messageId)
  check("eco do WhatsApp não apaga o texto falado nem a autoria", eco.length === 1 && /Que bom te ouvir/.test(eco[0].body) && eco[0].source === "agent_media" && eco[0].sentBySource === "agente_ia", eco)
  engine._recentSends.clear()
  await engine.onHumanOutbound(deps, { conversationId: c1.id, delayMs: 0 })
  check("o próprio áudio não pausa o agente", !db.t("crmAiAgentConvState").find((x) => x.conversationId === c1.id).pausedUntil)

  const c2 = await conversa()
  await lead(c2, "text")
  await responder(c2, "Oi! Me conta da sua loja")
  check("lead escreveu: responde em texto e não gasta", tipos() === "texto" && tts.length === 0 && eventos(c2, "audio_em_texto").length === 0, saiu)

  // follow-up combinado agendado antes não segura o áudio
  const c3 = await conversa()
  await criar({ data: { userId: USER, conversationId: c3.id, remoteJid: c3.remoteJid, kind: "agent_fu", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date(Date.now() + 5 * 86400000), actionPayload: { marco: true, motivo: "ligar" } } })
  await lead(c3)
  await responder(c3, "Combinado, te espero!")
  check("follow-up agendado antes não atrasa o áudio", tipos() === "audio", saiu)

  // ═════════ Volta para texto ═════════
  const cairEmTexto = async (nome, motivo, geraAudio = false) => {
    const c = await conversa()
    await lead(c)
    d = await responder(c, "Oi! Me conta da sua loja")
    const e = eventos(c, "audio_em_texto")
    check(nome, tipos() === "texto" && d.status === "sent" && e.length === 1 && motivo.test(e[0].payload.motivo) && (tts.length > 0) === geraAudio, { saiu, d, e })
    check(`${nome}: nada fica na fila para sair depois`, !db.t("crmDelivery").some((x) => x.conversationId === c.id && x.kind === "agent_media" && ["pending", "sending"].includes(x.status)))
    return e[0]
  }
  const bom = minimax
  minimax = () => ({ base_resp: { status_code: 1008 } })
  await cairEmTexto("MiniMax sem saldo", /sem saldo/, true)
  minimax = bom
  const wOk = whatsapp
  whatsapp = async () => {
    throw new Error("instância caiu")
  }
  const falhou = await cairEmTexto("WhatsApp recusou o áudio", /não saiu: instância caiu/, true)
  check("áudio gerado e não enviado também conta no gasto", falhou.costUsd === 0.0048, falhou)
  whatsapp = wOk
  const chaves = db.t("organizationAgentKeys")[0]
  chaves.minimaxVoices[0].used = false
  await cairEmTexto("voz nunca usada (não cobra US$ 1,50 sozinho)", /não ativada/)
  chaves.minimaxVoices[0].used = true
  const enc = chaves.minimaxKeyEnc
  chaves.minimaxKeyEnc = null
  await cairEmTexto("sem chave MiniMax", /falta a chave/)
  chaves.minimaxKeyEnc = enc

  await publicar((c) => (c.midia.voz.limiteConversaDia = 1))
  const c4 = await conversa()
  await lead(c4)
  await responder(c4, "Oi, tudo bem?")
  const primeiro = tipos()
  await lead(c4, "audio", new Date(Date.now() + 1000))
  respostas = ["Que legal!"]
  saiu.length = 0
  const d4 = await criar({ data: { userId: USER, conversationId: c4.id, remoteJid: c4.remoteJid, kind: "agent", sourceId: `agent:${agent.id}`, status: "pending", scheduledAt: new Date() } })
  await engine.materializeDelivery(deps, d4, { now: new Date(Date.now() + 60000), rand: () => 0.5 })
  check("limite do dia: o 1º sai em áudio, o 2º em texto", primeiro === "audio" && tipos() === "texto" && /limite/.test(eventos(c4, "audio_em_texto")[0]?.payload.motivo), { primeiro, saiu })
  await publicar((c) => (c.midia.voz.limiteConversaDia = 5))

  // ═════════ Trava do piloto ═════════
  await publicar((c) => (c.escopo.piloto = { ativo: false, telefones: [PILOTO] }))
  await cairEmTexto("piloto desligado", /piloto/)
  await publicar((c) => (c.midia.voz.quando = "sempre"))
  const cCli = await conversa("5511922223333")
  await lead(cCli)
  await responder(cCli, "Oi! Me conta da sua loja")
  check('cliente fora do piloto nunca recebe áudio, nem com "sempre"', tipos() === "texto" && tts.length === 0, saiu)
  await publicar((c) => (c.escopo.piloto = { ativo: true, telefones: [PILOTO] }))
  const c5 = await conversa()
  await lead(c5, "text")
  await responder(c5, "Oi! Me conta da sua loja")
  check('"sempre": responde em áudio mesmo a texto', tipos() === "audio", saiu)
  await publicar((c) => (c.midia.voz.quando = "lead_audio"))

  // ═════════ Rascunho ═════════
  db.t("crmAiAgent")[0].status = "rascunho"
  store.invalidate()
  const c6 = await conversa()
  await lead(c6)
  await responder(c6, "Oi! Me conta da sua loja")
  const dr = db.t("crmAiAgentDraftReply").find((x) => x.conversationId === c6.id)
  check("sugestão: não gera nem envia áudio antes da aprovação", saiu.length === 0 && tts.length === 0 && dr.actions.extra.voz.previsto === true, dr)
  const ok = await engine.approveDraft(deps, { draftId: dr.id, organizationId: ORG, actor: USER, editedText: "Oi, Maria! Que bom falar com você\n\nFica R$ 50" })
  check("aprovada: áudio com o texto editado, preço em texto", ok.ok && tipos() === "audio,texto" && tts[0].body.text === "Oi, Maria! Que bom falar com você", { ok, saiu, tts })
  db.t("crmAiAgent")[0].status = "auto"

  // ═════════ Desligado ═════════
  await publicar((c) => (c.midia.voz.ativo = false))
  const c7 = await conversa()
  await lead(c7)
  await responder(c7, "Oi! Me conta da sua loja")
  check("áudio desligado: tudo como antes", tipos() === "texto" && tts.length === 0 && eventos(c7, "audio_em_texto").length === 0, saiu)
}

main()
  .then(() => done())
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })

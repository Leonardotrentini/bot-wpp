/**
 * Agentes do construtor — "o que está no painel tem que valer".
 * 1) Todo campo da configuração muda o que o agente recebe/faz, ou tem um leitor no motor (lista conferida).
 *    Campo novo sem efeito = teste falha.
 * 2) As regras novas do motor (gatilho que não para, fora do horário, limite de mensagens) e a garantia de
 *    que versões já publicadas continuam iguais.
 * Sem banco e sem rede:  node scripts/test-agents-campos.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-campos"

const fs = require("fs")
const path = require("path")
const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const cfgLib = require("../src/lib/agents/config")
const store = require("../src/lib/agents/store")
const engine = require("../src/lib/agents/engine")
const creds = require("../src/lib/agents/credentials")
const alerts = require("../src/lib/agents/alerts")
const retry = require("../src/lib/alertRetry")
const { buildSystem } = require("../src/lib/agents/prompt")
const { toolDefinitions, handoffText, createExecutor } = require("../src/lib/agents/tools")
const { teamStatus } = require("../src/lib/agents/timeutil")
const { forecastFollowUps } = require("../src/lib/agents/simulate")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")

const { check, done } = makeChecker("Agentes: campos do painel valem")
const clone = (x) => JSON.parse(JSON.stringify(x))

const ABERTO = new Date("2026-12-15T14:00:00-03:00") // terça 14h
const FECHADO = new Date("2026-12-13T23:30:00-03:00") // domingo 23h30

/** Config com TODOS os campos preenchidos. */
function fullConfig() {
  const c = cfgLib.normalizeDraft(cfgLib.BUILTIN_TEMPLATES.atacado_moda.config())
  c.identidade.empresa = "Loja X"
  c.escopo = { ...c.escopo, contas: ["u1"], piloto: { ativo: true, telefones: ["5511999990001"] }, cutoverAfter: "2026-01-01T00:00:00.000Z", telefonesBloqueados: ["5511999990009"] }
  const s = c.funil.estagios[0]
  Object.assign(s, { etapaId: "st1", mensagemEntrada: "bem-vindo", aoSair: { addTags: ["A"], removeTags: ["B"], etapaId: "st2" } })
  s.followUp = { ativo: true, toques: [{ apos: 1, unidade: "h", angulo: "retomar", ativo: true }], ultimo: { estagio: "negociacao", addTags: ["F"], etapaId: "st3" } }
  c.funil.estagios = [s, c.funil.estagios.find((x) => x.key === "negociacao"), c.funil.estagios.find((x) => x.quemAtua === "humano")]
  c.funil.estagios[2].followUp.toques = []
  c.funil.estagioInicial = s.key
  c.funil.qualificado = { ativo: true, tag: "QUALIFICADO", criterio: "quer comprar" }
  c.funil.tagPrimeiraResposta = "RESP"
  c.funil.quadroId = "q1"
  c.conhecimento.produtos = [{ id: "p1", nome: "Camiseta", categoria: "Básicos", preco: 30, faixas: [{ minQtd: 10, preco: 25 }], tamanhos: ["P"], cores: ["preta"], descricao: "algodão", ativo: true, origem: "manual" }]
  c.conhecimento.catalogo = { slug: "loja-x", ativo: true, ultimaSync: null, totalProdutos: 1, link: "https://exemplo.com/catalogo" }
  for (const k of Object.keys(c.conhecimento.regras)) c.conhecimento.regras[k] = `regra ${k}`
  c.conhecimento.ofertas = [{ titulo: "Frete", descricao: "grátis", validaDe: "2026-12-01", validaAte: "2026-12-31", ativo: true }]
  c.conhecimento.ofertasRoteiro = [
    {
      key: "plano", nome: "Plano", estado: "ligada", paraQuem: "lojistas", preco: 89, parcelas: 3, inclui: ["suporte"],
      etapas: [{ nome: "Porquê", objetivo: "mostrar valor", texto: "texto-base", pergunta: "quer saber mais?", avancar: "disser sim" }],
      precoAntes: "diga o preço", faq: [{ pergunta: "como paga?", resposta: "Pix" }], objecoes: [{ objecao: "sem tempo", resposta: "é rápido" }],
      nuncaPrometer: ["resultado"], regra: "g_regra", substitui: [],
    },
  ]
  c.conhecimento.links = [{ nome: "Site", url: "https://exemplo.com", quando: "pedir" }]
  c.conhecimento.faq = [{ pergunta: "troca?", resposta: "sim" }]
  c.conhecimento.objecoes = [{ objecao: "caro", resposta: "qualidade" }]
  c.conhecimento.texto = "texto livre"
  c.conhecimento.documentos = [{ nome: "doc", texto: "conteúdo" }]
  c.mensagens.abertura = { ativo: true, variantes: [{ key: "A", ativo: true, baloes: ["oi"] }], conversao: "respondeu" }
  c.mensagens.passagem = { padrao: "Já te chamo", porGatilho: { g1: "Por motivo" } }
  c.mensagens.reserva = ["volto já"]
  c.mensagens.foraHorario = "Voltamos {{quando}}"
  c.mensagens.frasesAnuncio = [{ frase: "vi o anúncio", instrucao: "fale da promo" }]
  c.humano.gatilhos = [
    { key: "g1", ativo: true, nome: "Pedido", descricao: "quer fechar", palavras: ["fechar"], acao: { tags: ["T1"], etapaId: "st4", estagio: "negociacao", mensagem: "", alertaTipo: "orcamento", parar: true } },
    {
      key: "g_regra", ativo: true, nome: "Aceitou", descricao: "aceitou comprar", palavras: ["fechado"], naoDispara: ["quanto custa?"],
      condicao: { tipo: "texto_enviado", valores: ["497"] }, dados: [{ chave: "inicio", nome: "Início" }],
      acao: {
        tags: ["T2"], etapaId: "st4", estagio: "negociacao", mensagem: "Pix ou cartão?", mensagemForaHorario: "Amanhã cedo", aviso: "GERAR LINK {{inicio}} {{pagamento}} {{loja}}", alertaTipo: "orcamento", parar: true,
        coletar: { ativo: true, chave: "pagamento", nome: "Pagamento", opcoes: ["Pix", "Cartão|crédito"], aviso: "{{nome}} {{dado}}: {{valor}}", mensagemJaInformado: "Vai de {{pagamento}}" },
        lembretes: { ativo: true, minutos: [15, 60], inicio: 8, fim: 23 },
      },
    },
  ]
  c.alertas = { ...c.alertas, destinatarios: [{ nome: "Dono", telefone: "5511988887777", tipos: ["humano"] }], template: "{{motivo}} {{nome}}", instanciaUserId: "u1", sla: { ativo: true, minutos: 30, maxRealertas: 2 } }
  for (const n of Object.keys(c.ferramentas)) c.ferramentas[n] = { ...c.ferramentas[n], ativo: true, permitidas: [] }
  Object.assign(c.convivencia, { tagsBloqueiamFu: ["X"], etapasBloqueiamFu: ["st9"], fluxosSuprimidos: ["f1"] })
  Object.assign(c.seguranca, { proibicoes: ["prometer"], naoInventar: ["preço"] })
  c.ficha = { ativo: true, campos: [{ key: "cidade", label: "Cidade", campoKey: "cidade" }], validarTrecho: true }
  c.relatorio = { ativo: true, hora: 19 }
  for (const d of Object.keys(c.equipe.horarios)) c.equipe.horarios[d] = { ativo: true, inicio: "08:00", fim: "18:00" }
  c.posVenda = { ativo: true, estagio: c.funil.estagios[2].key, toques: [{ apos: 7, unidade: "d", angulo: "recompra", ativo: true }] }
  return c
}

/** Tudo que o modelo lê + textos e regras calculados da configuração. */
function fingerprint(c) {
  const ctx = { lead: { nome: "Maria", telefone: "5511999990001", tags: [] }, state: {}, adPhrase: c.mensagens.frasesAnuncio[0] }
  return JSON.stringify([
    buildSystem(c, { ...ctx, now: ABERTO }),
    buildSystem(c, { ...ctx, now: FECHADO, mode: "fu", touch: c.funil.estagios[0].followUp.toques[0] }),
    // A primeira frase/oferta pode estar desligada: a base é renderizada inteira acima.
    toolDefinitions(c, { quickReplies: [{ id: "1", shortcut: "oi", title: "oi" }] }),
    c.humano.gatilhos.flatMap((g) => [ABERTO, FECHADO].map((now) => handoffText(c, g.key, { now }))),
    ["humano", "sla", "orcamento"].map((t) => alerts.recipientsFor(c, t).map((r) => r.telefone)),
    alerts.previewAlert(c),
    // 22h50 e 23h20: pega o início e o fim da janela dos lembretes.
    c.humano.gatilhos.flatMap((g) => [ABERTO, new Date("2026-12-15T22:50:00-03:00"), new Date("2026-12-15T23:20:00-03:00")].map((now) => alerts.previewRule(cfgLib.normalizeConfig(c), g.key, now))),
    creds.requiredProviders ? [...creds.requiredProviders(c)] : null,
    c.funil.estagios.flatMap((s) => [ABERTO, FECHADO, new Date("2026-12-15T06:00:00-03:00"), new Date("2026-12-15T21:15:00-03:00")].map((d) => forecastFollowUps(c, s.key, d))),
    c.humano.gatilhos.map((g) => cfgLib.gatilhoPara(c, g)),
    // Cada dia da semana, antes, dentro e depois do expediente; e gatilho sem mensagem própria.
    [0, 1, 2, 3, 4, 5, 6].flatMap((d) => [7.99, 8.005, 12, 17.99, 18.005].map((h) => teamStatus(new Date(Date.UTC(2026, 11, 13 + d, 3) + h * 3600000), c.equipe))),
    handoffText(c, "sem_mensagem_propria", { now: ABERTO }),
    buildSystem(c, { ...ctx, now: new Date("2026-11-20T12:00:00-03:00") }),
  ])
}

/**
 * Campos que não aparecem no prompt: arquivo do motor e trecho que os lê. Cada linha foi conferida à mão.
 * [] = item de lista.
 */
const READERS = require("./lib/agentsCamposLeitores")

const LIB = path.join(__dirname, "../src/lib/agents")
const srcCache = {}
const src = (f) => (srcCache[f] ||= fs.readFileSync(path.join(LIB, f), "utf8"))

function leaves(v, p = [], out = []) {
  if (Array.isArray(v) && v.length) v.forEach((x, i) => leaves(x, [...p, i], out))
  else if (v && typeof v === "object" && !Array.isArray(v)) for (const k of Object.keys(v)) leaves(v[k], [...p, k], out)
  else out.push(p)
  return out
}
const at = (o, p) => p.reduce((x, k) => x?.[k], o)
function setAt(o, p, v) {
  at(o, p.slice(0, -1))[p[p.length - 1]] = v
}
function mutate(v) {
  if (typeof v === "boolean") return !v
  if (typeof v === "number") return v + 1
  if (Array.isArray(v)) return ["MUTADO"]
  if (["min", "h", "d"].includes(v)) return v === "h" ? "d" : "h"
  if (/^\d\d:\d\d$/.test(v)) return v === "08:00" ? "08:01" : "17:59"
  if (/^\d{4}-\d\d-\d\d$/.test(v)) return v === "2026-12-01" ? "2026-12-20" : "2026-12-10"
  return `${v ?? ""}MUTADO`
}
const pathKey = (p) => p.map((k) => (typeof k === "number" ? "[]" : k)).join(".")

function checkFields() {
  const base = fullConfig()
  const ref = fingerprint(base)
  const alive = new Set()
  const all = new Set()
  for (const p of leaves(base)) {
    const k = pathKey(p)
    all.add(k)
    if (alive.has(k)) continue
    const c = clone(base)
    setAt(c, p, mutate(at(c, p)))
    try {
      if (fingerprint(c) !== ref) alive.add(k)
    } catch {
      alive.add(k) // valor inválido quebrou o cálculo = o campo é lido
    }
  }
  // Lista vazia num item e preenchida em outro: vale se os itens dela valem.
  const rest = [...all].filter((k) => !alive.has(k) && ![...alive].some((a) => a.startsWith(`${k}.[]`))).sort()
  const semLeitor = rest.filter((k) => !READERS[k])
  check("todo campo da configuração tem efeito no agente", semLeitor.length === 0, semLeitor)
  const quebrados = rest.filter((k) => READERS[k] && !READERS[k].informativo && !READERS[k].test(src(READERS[k].file)))
  check("os leitores dos campos continuam no motor", quebrados.length === 0, quebrados)
  const sobrando = Object.keys(READERS).filter((k) => !rest.includes(k))
  check("lista de leitores sem sobra", sobrando.length === 0, sobrando)

  // Resposta em áudio: em teste. Liberar para todos os clientes exige mudar a trava, a tela e esta checagem.
  check("áudio travado nos telefones do piloto", require("../src/lib/agents/voiceReply").SO_TELEFONES_DO_PILOTO === true)
  const telaVoz = fs.readFileSync(path.join(__dirname, "../../src/components/crm/agentsV2/VoiceReplyFields.jsx"), "utf8")
  check("a tela avisa que o áudio só sai para o piloto", telaVoz.includes("só para os números do piloto"))
  const vozCfg = (voz) => cfgLib.validateConfig({ ...base, midia: { ...base.midia, voz: { ...base.midia.voz, ...voz } } })
  const vozErros = (voz) => vozCfg(voz).errors.filter((e) => e.path.startsWith("midia.voz")).map((e) => e.path.split(".").pop())
  check("áudio nasce desligado, inclusive em agente antigo", cfgLib.blankConfig().midia.voz.ativo === false && base.midia.voz.ativo === false && cfgLib.normalizeConfig({ midia: { audio: { ativo: true } } }).midia.voz.ativo === false)
  check("agente antigo não ganha mudança para publicar", cfgLib.diffConfigs({ ...base, midia: { audio: base.midia.audio, imagem: base.midia.imagem } }, base).length === 0)
  check("desligado não exige voz", vozErros({}).length === 0)
  check("ligado sem voz: não publica", vozErros({ ativo: true }).join() === "vozId")
  const bom = vozCfg({ ativo: true, vozId: "Vesto_x1" })
  const avisoVoz = (ativo) => cfgLib.validateConfig({ ...base, escopo: { ...base.escopo, piloto: { ...base.escopo.piloto, ativo } }, midia: { ...base.midia, voz: { ...base.midia.voz, ativo: true, vozId: "Vesto_x1" } } }).warnings.find((w) => w.path === "midia.voz.ativo")?.msg
  check("ligado com voz: publica e avisa que é só para o piloto", !bom.errors.some((e) => e.path.startsWith("midia.voz")) && /só para os números do piloto/.test(avisoVoz(true)) && /só em texto/.test(avisoVoz(false)), [avisoVoz(true), avisoVoz(false)])
  for (const [campo, ruins] of Object.entries({ quando: ["x", null], modelo: ["x", null], velocidade: [0.4, 2.1, null], limiteConversaDia: [0, 51, 1.5, null], maxCaracteres: [49, 1001, null] })) {
    check(`áudio: ${campo} inválido é recusado`, ruins.every((v) => vozErros({ ativo: true, vozId: "Vesto_x1", [campo]: v }).join() === campo), ruins.map((v) => vozErros({ ativo: true, vozId: "Vesto_x1", [campo]: v })))
  }
  const copia = cfgLib.stripForCopy({ ...base, midia: { ...base.midia, voz: { ...base.midia.voz, ativo: true, vozId: "Vesto_x1", vozNome: "Leo" } } }).midia.voz
  check("cópia para outra empresa não leva a voz", copia.ativo === false && copia.vozId === null && copia.vozNome === "", copia)

  // Tudo que a tela grava existe na configuração (senão o campo da tela não vai a lugar nenhum).
  const jsx = fs.readFileSync(path.join(__dirname, "../../src/components/crm/agentsV2/sections.jsx"), "utf8") + telaVoz
  const paths = [...jsx.matchAll(/\bset\(\s*(['"`])([^'"`]+)\1/g)].map((m) => m[2])
  const known = [...all]
  const orphan = [...new Set(paths)].filter((raw) => {
    const re = new RegExp(`^${raw.replace(/\$\{[^}]+\}/g, "§").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/§/g, "[^.]+")}(\\.|$)`)
    return !known.some((k) => re.test(k))
  })
  check("todo campo gravado pela tela existe na configuração", paths.length > 60 && orphan.length === 0, orphan)
  const info = Object.entries(READERS).filter(([, r]) => r.informativo).map(([k]) => k)
  check("campo sem efeito não aparece na tela", !info.some((k) => paths.includes(k)), info)
}

// ───────────────────────── regras novas x versões publicadas ─────────────────────────
const ORG = "org_a"
const USER = "u1"
const PHONE = "5511999990001"
const DONO = "5511988887777"

async function world({ regras, mutateCfg, sendOk = true }) {
  const db = createDb({
    organizationMember: [{ id: "m1", organizationId: ORG, userId: USER, role: "OWNER" }],
    organizationAgentKeys: [{ id: "k1", organizationId: ORG, anthropicKeyEnc: encryptApiKey("sk-ant-api03-TESTE-abcd"), anthropicLast4: "abcd", budgetAction: "pausar" }],
    crmKanbanStage: [],
  })
  const { prisma } = db
  const agent = await store.createAgent(prisma, { organizationId: ORG, ownerUserId: USER, name: "Ana", templateKey: "atacado_moda", actor: USER })
  const c = cfgLib.normalizeDraft(agent.draftConfig)
  c.identidade.empresa = "Loja X"
  c.escopo.contas = [USER]
  c.escopo.piloto = { ativo: true, telefones: [PHONE] }
  c.alertas.destinatarios = [{ nome: "Dono", telefone: DONO, tipos: ["*"] }]
  c.alertas.instanciaUserId = USER
  c.mensagens.abertura.ativo = false
  c.midia.audio.ativo = false
  c.midia.imagem.ativo = false
  c.mensagens.passagem.padrao = "Vou confirmar com o time."
  c.humano.gatilhos = [{ key: "frete", ativo: true, nome: "Frete", descricao: "pediu frete", palavras: [], acao: { tags: ["FRETE"], etapaId: null, estagio: null, mensagem: "", alertaTipo: "humano", parar: false } }]
  mutateCfg?.(c)
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG, config: c, actor: USER })
  await store.publish(prisma, { agentId: agent.id, organizationId: ORG, actor: USER })
  if (regras === 1) {
    // Versão publicada antes desta mudança: não tem o campo regrasVersao.
    const row = db.t("crmAiAgentConfigVersion")[0]
    row.config = clone(row.config)
    delete row.config.regrasVersao
  }
  await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG, status: "auto", actor: USER })
  store.invalidate()
  const sent = []
  const alertas = []
  const queue = []
  const w = { db, prisma, agent, sent, alertas, queue, sendOk }
  w.deps = {
    prisma,
    io: null,
    noTyping: true,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => queue.shift() || { content: [{ type: "text", text: "Certo!" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, model: "claude-sonnet-5-5" } }),
    sendCrmTextMessage: async (_d, { userId, conversationId, body, source }) => {
      sent.push(body)
      await prisma.crmMessage.create({ data: { userId, conversationId, messageId: `o${sent.length}`, fromMe: true, type: "text", body, source, sentBySource: "agente_ia", timestamp: new Date() } })
      return { ok: true }
    },
    sendText: async (_i, number, text) => {
      if (!w.sendOk) throw new Error("WhatsApp fora do ar")
      alertas.push({ number, text })
      return { key: { id: "x" } }
    },
    ensureWhatsAppConnected: async () => ({ connected: true, instanceName: "inst" }),
  }
  const contact = await prisma.crmContact.create({ data: { userId: USER, remoteJid: `${PHONE}@s.whatsapp.net`, phone: PHONE, pushName: "Maria", name: "Maria" } })
  w.conv = await prisma.crmConversation.create({ data: { userId: USER, contactId: contact.id, remoteJid: `${PHONE}@s.whatsapp.net`, kanbanStageId: null, createdAt: new Date() } })
  w.say = async (body, replies) => {
    const message = await prisma.crmMessage.create({ data: { userId: USER, conversationId: w.conv.id, messageId: `i${Math.random()}`, fromMe: false, type: "text", body, source: "webhook", timestamp: new Date(Date.now() - 60000) } })
    await engine.onInbound(w.deps, { conversation: w.conv, message, rand: () => 0.5 })
    const d = db.t("crmDelivery").find((x) => x.kind === "agent" && x.status === "pending")
    if (!d) return null
    queue.push(...replies)
    await engine.materializeDelivery(w.deps, d, { now: new Date(), rand: () => 0.5 })
    return db.t("crmDelivery").find((x) => x.id === d.id)
  }
  w.state = () => db.t("crmAiAgentConvState").find((x) => x.conversationId === w.conv.id)
  return w
}
const text = (t) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, model: "claude-sonnet-5-5" })
const escalar = () => ({ content: [{ type: "tool_use", id: `t${Math.random().toString(36).slice(2)}`, name: "escalar_humano", input: { gatilho: "frete", motivo: "frete", resumo: "quer frete" } }], stop_reason: "tool_use", usage: { input_tokens: 1, output_tokens: 1 }, model: "claude-sonnet-5-5" })

async function checkRules() {
  // regras novas: avisa e continua
  const n = await world({ regras: 2 })
  await n.say("quanto fica o frete?", [escalar(), text("Me passa teu CEP?")])
  check("gatilho que não para: lead recebe a resposta e a mensagem de passagem", n.sent.includes("Me passa teu CEP?") && n.sent.some((b) => b.startsWith("Vou confirmar com o time.")), n.sent)
  check("gatilho que não para: responsável é avisado", n.alertas.length === 1 && n.alertas[0].number === DONO)
  check("gatilho que não para: conversa não fica com humano", !n.state().humanSince && !n.state().slaDueAt, n.state())
  const antes = n.sent.length
  n.db.t("crmMessage").forEach((m) => (m.timestamp = new Date(Date.now() - 300000)))
  await n.say("88000-000", [escalar(), text("Anotado!")])
  check("depois do aviso o agente continua respondendo", n.sent.length === antes + 1 && n.sent[antes] === "Anotado!", n.sent)
  check("mesmo motivo não gera aviso repetido", n.alertas.length === 1, n.alertas.length)

  // versão publicada antes: igual a ontem
  const o = await world({ regras: 1 })
  await o.say("quanto fica o frete?", [escalar(), text("Me passa teu CEP?")])
  check("versão já publicada: continua parando depois do gatilho, como antes", Boolean(o.state().humanSince) && !o.sent.some((b) => b.includes("Vou confirmar")), { st: o.state(), sent: o.sent })
  const oldCfg = (await store.loadPublished(o.prisma, o.agent.id)).config
  check("versão já publicada: prompt não muda", !cfgLib.usaRegrasNovas(oldCfg) && !JSON.stringify(buildSystem(oldCfg, { now: ABERTO })).includes("CONTINUE ATENDENDO"))
  const diff = await store.draftDiff(o.prisma, { agentId: o.agent.id, organizationId: ORG })
  check("a mudança de comportamento aparece antes de publicar", diff.changes.some((c) => c.path === "regrasVersao"), diff.changes)
  await store.publish(o.prisma, { agentId: o.agent.id, organizationId: ORG, actor: USER })
  store.invalidate()
  check("publicar de novo liga as regras novas", cfgLib.usaRegrasNovas((await store.loadPublished(o.prisma, o.agent.id)).config))
  await store.restore(o.prisma, { agentId: o.agent.id, organizationId: ORG, version: 1, actor: USER })
  store.invalidate()
  check("restaurar a versão antiga volta ao comportamento antigo", !cfgLib.usaRegrasNovas((await store.loadPublished(o.prisma, o.agent.id)).config))
  await store.saveDraft(o.prisma, { agentId: o.agent.id, organizationId: ORG, patch: { regrasVersao: 1 }, actor: USER })
  check("rascunho sempre usa as regras novas (nem o MCP volta atrás)", cfgLib.usaRegrasNovas(o.db.t("crmAiAgent")[0].draftConfig))

  // sem gatilho que continua: nada a republicar
  const igual = await world({ regras: 1, mutateCfg: (c) => { c.humano.gatilhos[0].acao.parar = true; c.mensagens.foraHorario = "" } })
  check("agente sem diferença de comportamento não acusa mudança", (await store.draftDiff(igual.prisma, { agentId: igual.agent.id, organizationId: ORG })).changes.length === 0)

  // tag que desliga vence o interruptor, com aviso
  const c = fullConfig()
  c.humano.gatilhos[0].acao = { ...c.humano.gatilhos[0].acao, tags: ["ATENDIMENTO HUMANO"], parar: false }
  check("tag que desliga vence, e o painel avisa", cfgLib.gatilhoPara(c, c.humano.gatilhos[0]) && cfgLib.validateConfig(c, {}).warnings.some((w) => w.path === "humano.gatilhos.0.acao.parar"))
  const c2 = fullConfig()
  c2.humano.gatilhos[0].acao.mensagem = "própria"
  check("mensagem por motivo encoberta pela do gatilho: painel avisa", cfgLib.validateConfig(c2, {}).warnings.some((w) => w.path === "mensagens.passagem.porGatilho.g1"))

  // continuar não desfaz parada pedida no mesmo turno
  const c3 = fullConfig()
  c3.humano.gatilhos = [c3.humano.gatilhos[0], { ...clone(c3.humano.gatilhos[0]), key: "g2", acao: { ...c3.humano.gatilhos[0].acao, parar: false } }]
  const ex = createExecutor({ config: c3, simulate: true, state: {}, lead: {}, now: ABERTO })
  await ex.exec("escalar_humano", { gatilho: "g1", motivo: "a", resumo: "b" })
  await ex.exec("escalar_humano", { gatilho: "g2", motivo: "a", resumo: "b" })
  check("gatilho que continua não desfaz a parada do outro", ex.effects.stop === true && ex.effects.handoffMessage === "Por motivo", ex.effects)

  // fora do horário
  check("fora do horário entra mesmo sem {{quando}}", /Voltamos/.test(handoffText(fullConfig(), "g1", { now: FECHADO })) && handoffText(fullConfig(), "g1", { now: ABERTO }) === "Por motivo")
  const velho = fullConfig()
  velho.regrasVersao = 1
  check("fora do horário: versão antiga igual a antes", handoffText(velho, "g1", { now: FECHADO }) === "Por motivo")

  // limite de mensagens seguidas
  for (const [regras, limite, seguidas, responde] of [[2, 3, 3, false], [2, 8, 6, true], [1, 3, 5, true], [1, 8, 6, false]]) {
    const w = await world({ regras, mutateCfg: (x) => { x.convivencia.maxSemRespostaReativo = limite } })
    const d = await (async () => {
      const message = await w.prisma.crmMessage.create({ data: { userId: USER, conversationId: w.conv.id, messageId: "i1", fromMe: false, type: "text", body: "oi", source: "webhook", timestamp: new Date(Date.now() - 600000) } })
      await engine.onInbound(w.deps, { conversation: w.conv, message, rand: () => 0.5 })
      for (let i = 0; i < seguidas; i += 1) await w.prisma.crmMessage.create({ data: { userId: USER, conversationId: w.conv.id, messageId: `s${i}`, fromMe: true, type: "text", body: "x", source: "ai", sentBySource: "agente_ia", timestamp: new Date(Date.now() - 500000 + i * 1000) } })
      const row = w.db.t("crmDelivery").find((x) => x.kind === "agent")
      await engine.materializeDelivery(w.deps, row, { now: new Date(), rand: () => 0.5 })
      return w.db.t("crmDelivery").find((x) => x.id === row.id)
    })()
    const barrou = /anti-loop/i.test(String(d.error || ""))
    check(`limite ${limite}, regras ${regras}, ${seguidas} seguidas: ${responde ? "passa" : "barra"}`, barrou === !responde, d.error)
  }

  // datas combinadas
  const m = fullConfig()
  m.followUp.marcos.ativo = false
  check("datas combinadas desligadas: agente não recebe a ferramenta", !toolDefinitions(m).some((t) => t.name === "agendar_follow_up"))
  m.regrasVersao = 1
  check("datas combinadas: versão antiga igual a antes", toolDefinitions(m).some((t) => t.name === "agendar_follow_up"))

  // modelo interno não exige chave nas regras novas
  const k = fullConfig()
  Object.assign(k.cerebro, { modelo: "gpt-4o-mini", modeloReserva: null, modeloInterno: "claude-haiku-5-5" })
  k.midia.imagem.ativo = false
  const so = { openai: "x" }
  check("modelo interno não exige chave", !creds.missingKeyReasons(k, so).some((r) => /Anthropic/.test(r)), creds.missingKeyReasons(k, so))
  k.regrasVersao = 1
  check("versão antiga segue exigindo a chave (agente parado não volta sozinho)", creds.missingKeyReasons(k, so).some((r) => /Anthropic/.test(r)))

  // aviso que falha é guardado e reenviado
  const f = await world({ regras: 2 })
  f.sendOk = false
  await f.say("quanto fica o frete?", [escalar(), text("Me passa teu CEP?")])
  const row = f.db.t("crmDelivery").find((x) => x.kind === "alert_retry")
  check("aviso do agente que falha fica guardado", row?.status === "alert_wait" && JSON.parse(row.body).to === DONO, row)
  f.sendOk = true
  await retry.runDueAlertRetries(f.deps, { now: new Date(Date.now() + 120000) })
  check("e é reenviado para o responsável", f.alertas.length === 1 && f.alertas[0].number === DONO && f.db.t("crmDelivery").find((x) => x.kind === "alert_retry").status === "alert_sent")
  f.sendOk = false
  f.db.t("crmAiAgentEvent").length = 0
  await f.say("e o frete?", [escalar(), text("ok")])
  const v = f.db.t("crmAiAgentConfigVersion")[0]
  v.config = { ...clone(v.config), alertas: { ...v.config.alertas, destinatarios: [] } }
  store.invalidate()
  f.sendOk = true
  await retry.runDueAlertRetries(f.deps, { now: new Date(Date.now() + 120000) })
  check("responsável removido do painel não recebe o reenvio", f.alertas.length === 1 && f.db.t("crmDelivery").filter((x) => x.kind === "alert_retry")[1]?.status === "alert_cancelled", f.db.t("crmDelivery").filter((x) => x.kind === "alert_retry"))
}

async function main() {
  checkFields()
  await checkRules()
  done()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

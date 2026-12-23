/**
 * Campanhas por frase do anúncio (SDR Vesto v2, seção Campanhas do painel).
 *
 * A 1ª mensagem do lead bate com a frase-gatilho de uma campanha ligada → tag/etapa, abertura própria no lugar
 * das msgs 01/02/03 e, dali em diante, o roteiro da campanha entra no prompt SÓ daquela conversa.
 * Qual é a campanha fica em CrmAiSdrState.campanhaKey. Lead sem a frase: nada muda.
 * Desligar a campanha para de pegar leads novos; quem já entrou segue no roteiro dela.
 */

const cfg = require("./crmAiSdrConfig")

const TOOL_VIDEO = "enviar_video_campanha"
const EVENT_INICIO = "campanha_iniciada"
const EVENT_VIDEO = "video_enviado"
const EVENT_VIDEO_TEXTO = "video_em_texto"
/** sourceId da entrega do vídeo: prefixo + id do arquivo (CrmAiSdrMidia). Também usado em crmDelivery.js e routes/crm.js. */
const SOURCE_VIDEO = "sdr:video:"
const PERGUNTA_PADRAO = "Faz sentido pra você?"
/** Balões da abertura padrão (msg 01 + 02): base do limite de mensagens nas primeiras 24h. */
const BALOES_ABERTURA_PADRAO = 2

const LIMITES = { campanhas: 20, frases: 10, tags: 10, abertura: 4, roteiro: 8000, legenda: 500 }

const settings = () => require("./crmAiSdrSettings")
const learning = () => require("./crmAiSdrLearning")

/** Sem acento, sem emoji, sem pontuação, minúsculo. */
const normFrase = (t) =>
  String(t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase()

// ───────────────────────── configuração ─────────────────────────

const texto = (v) => String(v ?? "").replace(/\r\n/g, "\n").trim()
const textos = (v) => (Array.isArray(v) ? v : typeof v === "string" ? [v] : []).map(texto).filter(Boolean)
/** Tags que param o SDR ou que só o dono aplica: na entrada da campanha travariam a conversa. */
const TAG_PROIBIDA = /atendimento\s*humano|enviar\s*pro\s*raul|passado\s*pro\s*raul|desqualificado/i

function normalizarVideo(v) {
  if (v == null || v === "") return { value: null }
  const id = texto(v?.id)
  if (!/^[\w-]{5,60}$/.test(id)) return { error: "vídeo inválido (suba o arquivo no painel)" }
  return { value: { id, nome: texto(v.nome).slice(0, 200) || "video.mp4", tamanho: Math.max(0, Math.round(Number(v.tamanho) || 0)) } }
}

/** Valida e completa a lista (painel, MCP e leitura do banco usam a mesma função). */
function normalizar(raw) {
  if (!Array.isArray(raw)) return { error: "precisa ser uma lista de campanhas" }
  if (raw.length > LIMITES.campanhas) return { error: `no máximo ${LIMITES.campanhas} campanhas` }
  const out = []
  const donos = new Map()
  for (const [i, c] of raw.entries()) {
    const nome = texto(c?.nome)
    const erro = (msg) => ({ error: `"${nome || `campanha ${i + 1}`}": ${msg}` })
    if (!nome || nome.length > 60) return erro("dê um nome de até 60 caracteres")
    const key = texto(c.key)
    if (!/^[a-z0-9_]{1,40}$/.test(key)) return erro("código inválido (use letras minúsculas, números e _)")
    if (out.some((x) => x.key === key)) return erro(`o código ${key} já é de outra campanha`)

    const frases = textos(c.frases)
    if (!frases.length) return erro("escreva a frase que o lead manda ao clicar no anúncio")
    if (frases.length > LIMITES.frases) return erro(`no máximo ${LIMITES.frases} frases`)
    for (const f of frases) {
      if (f.length > 200) return erro("frase passou de 200 caracteres")
      const n = normFrase(f)
      if (n.length < 8) return erro(`a frase "${f}" é curta demais e pegaria lead que não veio do anúncio (mínimo de 8 letras ou números)`)
      if (donos.has(n) && donos.get(n) !== key) return erro(`a frase "${f}" já está em outra campanha`)
      donos.set(n, key)
    }

    const tags = [...new Set(textos(c.tags))]
    if (tags.length > LIMITES.tags) return erro(`no máximo ${LIMITES.tags} tags`)
    for (const t of tags) {
      if (t.length > 60) return erro("tag passou de 60 caracteres")
      if (TAG_PROIBIDA.test(t)) return erro(`a tag "${t}" tira o lead do SDR e não pode ser aplicada na entrada`)
    }
    const etapaNome = texto(c.etapaNome)
    if (etapaNome.length > 60) return erro("etapa passou de 60 caracteres")

    const abertura = textos(c.abertura)
    if (!abertura.length) return erro("escreva a abertura")
    if (abertura.length > LIMITES.abertura) return erro(`a abertura pode ter até ${LIMITES.abertura} balões`)
    if (abertura.some((b) => b.length > 1000)) return erro("balão da abertura passou de 1000 caracteres")

    const roteiro = texto(c.roteiro)
    if (!roteiro) return erro("escreva as instruções do roteiro")
    if (roteiro.length > LIMITES.roteiro) return erro(`o roteiro passou de ${LIMITES.roteiro} caracteres`)
    const video = normalizarVideo(c.video)
    if (video.error) return erro(video.error)
    const legenda = texto(c.legenda)
    if (legenda.length > LIMITES.legenda) return erro(`a legenda passou de ${LIMITES.legenda} caracteres`)

    out.push({ key, nome, ativo: c.ativo === true || c.ativo === "true", frases, tags, etapaNome, abertura, roteiro, video: video.value, legenda })
  }
  return { value: out }
}

/** Ponto de partida, DESLIGADO: aparece no painel para o dono revisar, subir o vídeo, ligar e publicar. */
const OFERTA_JANEIRO = {
  key: "oferta_janeiro",
  nome: "Oferta Janeiro",
  ativo: false,
  frases: ["QUERO GARANTIR MINHA VAGA! 🙋‍♂️"],
  tags: ["OFERTA JANEIRO"],
  etapaNome: "",
  abertura: [
    "Opa, chegou a tempo! 🙌 Aqui é o Leonardo, fundador da Vesto.",
    "Vou ser direto contigo: dessa condição de janeiro restam só 2 vagas. E como são poucas, a gente tá filtrando quem entra: só pego marca que eu tenho certeza que consigo fazer vender.",
    "Tu tem interesse real em entrar agora? Se sim, me fala teu nome e o @ da marca que eu já vejo se vocês se encaixam 👇",
  ],
  roteiro: `Tom de escassez total do começo ao fim: restam 2 vagas e a gente está selecionando. Nunca diga outro número de vagas e nunca diga que "sobra vaga".

Ordem:
1) Confirmar interesse real.
2) Qualificar: nome, @, atacado ou varejo, faturamento por mês (até 10 mil, de 10 a 50 mil, acima de 50 mil).
3) Se qualificado, fechar a agenda de uma call de 30 min comigo pra garantir a vaga: ofereça 2 horários reais da agenda, de preferência entre 10h e 16h.

A condição: a gente monta tudo agora (posicionamento do Instagram, roteiro e criativos dos anúncios, gestão das campanhas, CRM de atendimento e apoio no comercial) e a campanha entra no ar na 1ª semana de janeiro. Pagamento: R$500 em janeiro, R$997 em fevereiro, R$997 em março. Anúncio a partir de R$35/dia, direto pra Meta, só quando a campanha ligar.

Se perguntar como funciona, o que inclui ou pedir detalhes: chame enviar_video_campanha e depois pergunte "Faz sentido pra tua marca?".

Faturamento abaixo de R$10 mil por mês: siga a regra atual da consultoria, explicando o porquê, sem oferecer a condição de janeiro.

Não feche pagamento no WhatsApp: quem for qualificado vai pra call comigo.`,
  video: null,
  legenda: "Faz sentido pra tua marca?",
}

const padrao = () => normalizar([OFERTA_JANEIRO]).value

/** Avisos que não impedem de publicar. */
function avisos(s) {
  const out = []
  for (const c of (s["campanhas.lista"] || []).filter((x) => x.ativo)) {
    if (!c.video && c.roteiro.includes(TOOL_VIDEO)) out.push(`Campanha "${c.nome}": o roteiro fala do vídeo, mas nenhum vídeo foi enviado ao painel. O SDR vai explicar em texto.`)
    for (const t of c.tags) {
      if (settings().tagMatches("onde.tagsDesligam", t, s)) out.push(`Campanha "${c.nome}": a tag "${t}" desliga o SDR (Onde atua).`)
      else if (settings().tagMatches("onde.tagsBloqueiamFu", t, s)) out.push(`Campanha "${c.nome}": a tag "${t}" bloqueia o follow-up (Onde atua).`)
    }
    if (!c.etapaNome) continue
    if (settings().tagMatches("onde.etapasNaoResponde", c.etapaNome, s)) out.push(`Campanha "${c.nome}": o SDR não responde na etapa "${c.etapaNome}" (Onde atua).`)
    else if (settings().tagMatches("onde.etapasBloqueiamFu", c.etapaNome, s)) out.push(`Campanha "${c.nome}": a etapa "${c.etapaNome}" bloqueia o follow-up (Onde atua).`)
  }
  return out
}

// ───────────────────────── gatilho ─────────────────────────

/** Mensagem igual à frase, ou que começa com ela. Entre duas que servem, vale a frase mais longa. */
function casar(mensagem, lista, { todas = false } = {}) {
  const n = normFrase(mensagem)
  if (!n) return null
  let melhor = null
  for (const c of lista || []) {
    if (!todas && !c.ativo) continue
    for (const f of c.frases.map(normFrase)) {
      if ((n === f || n.startsWith(`${f} `)) && f.length > (melhor?.tam || 0)) melhor = { campanha: c, tam: f.length }
    }
  }
  return melhor?.campanha || null
}

/** A mensagem é SÓ a frase pronta? (com algo escrito depois, é fala do lead) */
const ehFrase = (campanha, mensagem) => {
  const n = normFrase(mensagem)
  return Boolean(n) && (campanha?.frases || []).some((f) => normFrase(f) === n)
}
const ehFraseDeCampanhaLigada = (mensagem, s) => (s["campanhas.lista"] || []).some((c) => c.ativo && ehFrase(c, mensagem))

/**
 * Campanha desta conversa, ou null. `abrir` = ainda não saiu nenhuma mensagem nossa.
 * Conversa que já tinha mensagem nossa só entra se a abertura da campanha estiver nela (ex.: conversa unificada, que perde o estado).
 */
async function daConversa(prisma, conversation, { simulado = false } = {}) {
  try {
    const lista = settings().get()["campanhas.lista"] || []
    if (!lista.length) return null
    const where = { conversationId: conversation.id }
    const state = prisma.crmAiSdrState ? await prisma.crmAiSdrState.findUnique({ where }) : null
    const gravada = Boolean(state?.campanhaKey)
    let campanha = null
    if (gravada) {
      campanha = lista.find((c) => c.key === state.campanhaKey) || null
    } else {
      const primeira = await prisma.crmMessage.findFirst({ where: { ...where, fromMe: false }, orderBy: { timestamp: "asc" }, select: { body: true } })
      campanha = casar(primeira?.body, lista, { todas: true })
    }
    if (!campanha) return null
    const nossas = await prisma.crmMessage.findMany({ where: { ...where, fromMe: true }, orderBy: { timestamp: "asc" }, take: 10, select: { body: true } })
    const abrir = !nossas.length
    if (!gravada) {
      if (abrir ? !campanha.ativo : !(simulado && campanha.ativo) && !nossas.some((m) => normFrase(m.body) && normFrase(m.body) === normFrase(campanha.abertura[0]))) return null
    }
    return { campanha, abrir, gravada }
  } catch (err) {
    console.warn("[sdr-campanha]", err?.message || err)
    return null
  }
}

async function gravar(prisma, conversation, campanha) {
  if (!prisma.crmAiSdrState) return
  await prisma.crmAiSdrState.upsert({
    where: { conversationId: conversation.id },
    create: { conversationId: conversation.id, userId: conversation.userId, enabled: true, campanhaKey: campanha.key },
    update: { campanhaKey: campanha.key },
  })
}

/**
 * Entrada na campanha: grava no estado e aplica tag/etapa pelas mesmas ferramentas do SDR (Meta, histórico e barra do Chat).
 * `executar` troca as ferramentas pelas simuladas no "Testar". Falha em tag ou etapa não segura a abertura.
 */
async function iniciar(deps, conversation, { campanha, gravada }, { executar = null } = {}) {
  const { prisma } = deps
  if (gravada) return
  const rodar = executar || ((toolName, args) => require("./crmAiSdrTools").executeSdrTool(deps, { conversation, toolName, args }))
  const tentar = async (oque, fn) => {
    try {
      return await fn()
    } catch (err) {
      console.warn(`[sdr-campanha] ${oque}:`, err?.message || err)
      return null
    }
  }
  if (!executar) await tentar("estado", () => gravar(prisma, conversation, campanha))
  for (const tagName of campanha.tags) await tentar("tag", () => rodar("add_tag", { tagName }))
  let etapaInexistente = null
  if (campanha.etapaNome) {
    await tentar("etapa", async () => {
      // Etapa que não existe no funil não é criada por engano de digitação.
      const where = { name: { equals: campanha.etapaNome, mode: "insensitive" } }
      const existe = executar || (await prisma.crmKanbanStage.findFirst({ where: require("./crmQuadros").defaultBoardStageWhere(conversation.userId, where) }))
      if (existe) await rodar("move_stage", { stageName: campanha.etapaNome })
      else etapaInexistente = campanha.etapaNome
    })
  }
  if (!executar) {
    await learning().trackEvent(prisma, {
      conversationId: conversation.id,
      contactId: conversation.contactId,
      userId: conversation.userId,
      type: EVENT_INICIO,
      payload: { campanha: campanha.key, nome: campanha.nome, ...(etapaInexistente ? { etapaInexistente } : {}) },
    })
  }
}

/** Abertura fixa da campanha, no formato de buildOpeningReply. */
const abertura = (campanha) => ({
  balloons: [...campanha.abertura],
  text: campanha.abertura.join("\n\n"),
  openingPhase: "campanha",
  model: "fixed-opening",
  costUsd: 0,
  toolResults: [],
})

/** A abertura da campanha conta como a padrão no limite das primeiras 24h (senão 3 balões já segurariam o 1º follow-up). */
async function baloesExtrasDaAbertura(prisma, conversation) {
  const c = await daConversa(prisma, conversation)
  return c ? Math.max(0, c.campanha.abertura.length - BALOES_ABERTURA_PADRAO) : 0
}

// ───────────────────────── prompt ─────────────────────────

function prompt(campanha, { followUp = false, videoEnviado = false } = {}) {
  const linhas = [
    `# CAMPANHA DESTA CONVERSA: ${campanha.nome}`,
    `Este lead veio do anúncio desta campanha. Nesta conversa o roteiro abaixo MANDA: onde ele for diferente da base, da tabela de preço, da linha PROPOSTA, do pedido de ligação ou da passagem pro Raul, siga o roteiro. No que ele não disser, valem as regras de sempre (agenda, consultoria, quando chamar uma pessoa).`,
    `- A abertura desta campanha já saiu: não se apresente de novo e não mande a apresentação padrão da Vesto.`,
    `- Vagas, preços, datas e prazos: use só os que estão no roteiro, sempre iguais. Nunca invente nem mude o número de vagas.`,
    `- Nunca pergunte de novo o que o lead já respondeu.`,
    ``,
    `## Roteiro da campanha`,
    campanha.roteiro,
  ]
  if (followUp) {
    linhas.push("", "## Neste follow-up", "Retome pelo contexto desta campanha (a condição e a escassez das vagas, do jeito que está no roteiro), ligado ao que este lead já disse. Aqui não dá para enviar vídeo nem consultar a agenda: não prometa nenhum dos dois.")
  } else {
    linhas.push("", `## Vídeo "como funciona"`)
    if (videoEnviado) linhas.push(`O vídeo JÁ foi enviado nesta conversa e não sai de novo. Se o lead perguntar como funciona ou pedir detalhes, explique em texto curto, com o que está no roteiro.`)
    else if (!campanha.video) linhas.push(`Não há vídeo disponível. Se o lead perguntar como funciona ou pedir detalhes, explique em texto curto, com o que está no roteiro. Não fale de vídeo.`)
    else linhas.push(`Se o lead perguntar como funciona, o que está incluso ou pedir mais detalhes, chame ${TOOL_VIDEO}. Sai no máximo 1 vez por conversa.`)
  }
  return linhas.join("\n")
}

// ───────────────────────── vídeo ─────────────────────────

const TOOL_DEF = {
  type: "function",
  function: {
    name: TOOL_VIDEO,
    description:
      "Envia ao lead o vídeo \"como funciona\" desta campanha. Use quando ele perguntar como funciona, o que está incluso ou pedir mais detalhes. No máximo 1 vez por conversa. O vídeo sai antes do seu texto.",
    parameters: {
      type: "object",
      properties: {
        explicacao: {
          type: "string",
          description: "A mesma explicação em texto curto (2 a 4 frases, só com o que está no roteiro). Só vai ao lead se o vídeo não puder ser enviado.",
        },
      },
      required: ["explicacao"],
    },
  },
}

/**
 * Já saiu vídeo nesta conversa? Envio incerto (o WhatsApp não respondeu a tempo) conta como enviado: melhor explicar
 * em texto do que mandar duas vezes. A mensagem vem junto numa conversa unificada; o evento, não.
 */
async function videoJaEnviado(prisma, conversationId) {
  if (await prisma.crmMessage.count({ where: { conversationId, fromMe: true, source: "agent_media", type: "video" } })) return true
  if (!prisma.crmAiSdrEvent) return false
  const eventos = await prisma.crmAiSdrEvent.findMany({ where: { conversationId, type: { in: [EVENT_VIDEO, EVENT_VIDEO_TEXTO] } }, select: { type: true, payload: true } })
  return eventos.some((e) => e.type === EVENT_VIDEO || e.payload?.incerto)
}

/**
 * Execução da ferramenta: só PLANEJA. O envio acontece em materializeSdrDelivery, depois das checagens finais
 * (lead escreveu de novo, pausa, modo rascunho), para nenhum vídeo sair de uma resposta descartada.
 */
async function planejarVideo(prisma, conversation, args = {}, { simulado = false } = {}) {
  const atual = await daConversa(prisma, conversation, { simulado })
  const campanha = atual?.campanha
  if (!campanha?.video) return { ok: false, error: "Esta conversa não tem vídeo de campanha. Explique em texto curto." }
  if (await videoJaEnviado(prisma, conversation.id)) return { ok: false, error: "O vídeo já foi enviado nesta conversa. Explique em texto curto, sem mandar de novo." }
  const explicacao = texto(args.explicacao).slice(0, 1200)
  if (explicacao.length < 20) return { ok: false, error: "Preencha `explicacao` com a explicação curta em texto e chame de novo." }
  return {
    ok: true,
    video: { campanhaKey: campanha.key, explicacao, legenda: campanha.legenda },
    aviso: campanha.legenda
      ? `O vídeo sai agora e, logo depois, sai sozinha esta mensagem: "${campanha.legenda}". Se o lead só perguntou como funciona, responda exatamente com essa mensagem. Se perguntou outra coisa junto, responda essa outra coisa em 1 balão curto. Não repita a explicação do vídeo.`
      : "O vídeo sai agora, antes do seu texto. Escreva só uma pergunta curta para seguir o roteiro. Não repita a explicação do vídeo.",
  }
}

/** Balões que saem depois do vídeo: o que o modelo escreveu, sempre fechando com a legenda da campanha. */
function textoDepoisDoVideo(baloes, video, max = 3) {
  const { legenda } = video
  if (!legenda) return baloes.length ? baloes : [PERGUNTA_PADRAO]
  if (baloes.some((b) => normFrase(b).includes(normFrase(legenda)))) return baloes
  return [...baloes.slice(0, Math.max(0, max - 1)), legenda]
}

/** Vídeo saindo agora, por conta: o eco do WhatsApp pode chegar antes de a mensagem estar gravada (ver disparoEco.js). */
const ECO_MS = 3 * 60 * 1000
const saindo = new Map() // userId -> até quando (ms)
const videoSaindo = (userId) => (saindo.get(String(userId)) || 0) > Date.now()

/** @returns {Promise<{ ok:boolean }>} ok=false: quem chamou manda a explicação em texto. */
async function enviarVideo(deps, { conversation, video, partes = 1 }) {
  const { prisma } = deps
  const conversationId = conversation.id
  const registrar = (type, payload) => learning().trackEvent(prisma, { conversationId, contactId: conversation.contactId, userId: conversation.userId, type, payload: { campanha: video.campanhaKey, ...payload } })
  const emTexto = async (motivo, extra = {}) => {
    await registrar(EVENT_VIDEO_TEXTO, { motivo: String(motivo).slice(0, 200), ...extra })
    return { ok: false }
  }
  const inicio = new Date()
  let row = null
  try {
    // Mesmas travas do envio de texto, para a resposta inteira. Se alguma barrar, o envio do texto é que responde por ela.
    const gate = await require("./mcpScheduledSend").assessOutboundBurstGate(prisma, conversation, { partsCount: partes + 1, modeHint: "auto" })
    if (!gate.ok) return { ok: false }
    if (await videoJaEnviado(prisma, conversationId)) return { ok: false }
    const campanha = (settings().get()["campanhas.lista"] || []).find((c) => c.key === video.campanhaKey)
    const midia = campanha?.video ? await prisma.crmAiSdrMidia.findFirst({ where: { id: campanha.video.id, userId: cfg.VESTO_USER_ID } }) : null
    if (!midia) return emTexto("o arquivo do vídeo não foi encontrado")
    row = await prisma.crmDelivery.create({
      data: {
        userId: conversation.userId,
        conversationId,
        remoteJid: conversation.remoteJid,
        kind: "agent_media",
        sourceId: `${SOURCE_VIDEO}${midia.id}`,
        body: null,
        mediaType: "video",
        mediaBase64: Buffer.from(midia.dados).toString("base64"),
        mediaMime: midia.mime,
        mediaName: midia.nome,
        status: "sending", // reservado: o tick da fila não pega
        scheduledAt: new Date(),
      },
    })
    const conta = String(conversation.userId)
    saindo.set(conta, Date.now() + 2 * ECO_MS)
    try {
      await (deps.deliverCrmRow || require("./crmDelivery").processOneDelivery)(deps, row, { chain: false })
    } finally {
      // Envio que estourou o tempo ainda pode chegar: o eco dele também é nosso.
      saindo.set(conta, Date.now() + ECO_MS)
    }
  } catch (err) {
    console.warn("[sdr-campanha] vídeo:", err?.message || err)
    if (!row) return emTexto(err?.message || "falha ao preparar o vídeo")
  }
  const fim = await prisma.crmDelivery.findUnique({ where: { id: row.id } }).catch(() => null)
  const gravado = () => prisma.crmMessage.findFirst({ where: { conversationId, fromMe: true, source: "agent_media", type: "video", createdAt: { gte: inicio } }, select: { id: true } }).catch(() => null)
  // Erro depois de chamar o WhatsApp (ex.: banco): confere se a mensagem chegou a ser gravada antes de repetir em texto.
  if (fim?.status === "sent" || (["sending", undefined].includes(fim?.status) && (await gravado()))) {
    if (fim?.status !== "sent") await prisma.crmDelivery.update({ where: { id: row.id }, data: { status: "sent", sentAt: new Date(), mediaBase64: null } }).catch(() => {})
    await registrar(EVENT_VIDEO, { nome: row.mediaName })
    await prisma.crmConversation.update({ where: { id: conversationId }, data: { noReplySinceAt: new Date() } }).catch(() => {})
    return { ok: true }
  }
  // Não saiu: garante que a fila não tente de novo depois do texto.
  if (["pending", "sending"].includes(fim?.status)) {
    await prisma.crmDelivery.update({ where: { id: row.id }, data: { status: "cancelled", error: "Vídeo trocado por texto.", mediaBase64: null } }).catch(() => {})
  }
  const erro = fim?.error || "falha no envio"
  return emTexto(`o vídeo não saiu: ${erro}`, /timeout|tempo|timed out|sem payload/i.test(erro) ? { incerto: true } : {})
}

/** Upload do painel: mesma validação e conversão do vídeo de disparo. Guarda o arquivo uma vez só, em tabela própria. */
async function salvarVideo(prisma, { nome, mime, base64 }) {
  const { prepararMidia } = require("./disparoMidia")
  const { midia, erro } = await prepararMidia({ tipo: "video", mime: String(mime || ""), nome: String(nome || "").slice(0, 200), base64: String(base64 || "") })
  if (erro) throw Object.assign(new Error(erro), { code: "VALIDATION" })
  const row = await prisma.crmAiSdrMidia.create({
    data: { userId: cfg.VESTO_USER_ID, nome: midia.nome, mime: midia.mime, tamanho: midia.dados.length, dados: midia.dados },
    select: { id: true, nome: true, tamanho: true },
  })
  return { id: row.id, nome: row.nome, tamanho: row.tamanho }
}

/** O vídeo citado na lista precisa existir: arquivo só entra pelo upload do painel (nunca por um id escrito no MCP). */
async function conferirVideos(prisma, lista) {
  const ids = [...new Set((Array.isArray(lista) ? lista : []).map((c) => c?.video?.id).filter((id) => typeof id === "string"))]
  if (!ids.length) return
  const achados = await prisma.crmAiSdrMidia.findMany({ where: { id: { in: ids }, userId: cfg.VESTO_USER_ID }, select: { id: true } })
  if (ids.every((id) => achados.some((m) => m.id === id))) return
  const msg = "Campanhas: vídeo não encontrado. Suba o arquivo no painel (Agentes IA > SDR Vesto v2 > Campanhas)."
  throw Object.assign(new Error(msg), { code: "VALIDATION", errors: [msg] })
}

module.exports = {
  TOOL_VIDEO,
  TOOL_DEF,
  EVENT_INICIO,
  EVENT_VIDEO,
  EVENT_VIDEO_TEXTO,
  SOURCE_VIDEO,
  normFrase,
  normalizar,
  padrao,
  avisos,
  casar,
  ehFrase,
  ehFraseDeCampanhaLigada,
  daConversa,
  iniciar,
  abertura,
  baloesExtrasDaAbertura,
  prompt,
  videoJaEnviado,
  planejarVideo,
  textoDepoisDoVideo,
  videoSaindo,
  enviarVideo,
  salvarVideo,
  conferirVideos,
}

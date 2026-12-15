/**
 * Regras de passagem do SDR Vesto v2 (campo "regras.passagem" do painel).
 *
 * Sem nenhuma regra ligada, nada muda: as ferramentas, o prompt e os avisos são os de sempre.
 * Com regras ligadas, o modelo ganha UMA ferramenta (acionar_regra). O que ela faz sai de planRule(),
 * a mesma conta no atendimento e no "Testar".
 */

const R = require("./handoffRules")

const TOOL = "acionar_regra"
/** Ferramentas do SDR que uma regra pode substituir (somem enquanto a regra estiver ligada). */
const SUBSTITUIVEIS = ["interesse_consultoria"]
/** Depois que uma regra avisou, estas não avisam de novo na mesma resposta: é o mesmo evento. */
const MESMO_EVENTO = [TOOL, "escalar_humano", "interesse_consultoria", "avisar_leo"]
const VARIAVEIS = ["loja"]
const MAX_REGRAS = 15

const AVISO_PADRAO = "🙋 *{{regra}}*\n👤 {{nome}} · {{telefone}}\n📝 {{resumo}}\n💬 \"{{frase_lead}}\"\n🔗 {{link}}"

const regraBase = () => ({
  key: "",
  ativo: true,
  nome: "",
  descricao: "",
  palavras: [],
  ...R.extrasRegra(),
  substitui: [],
  acao: { tags: [], etapaNome: "", mensagem: "", parar: true, ...R.extrasAcao() },
})

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v)
/** Completa com o padrão, só com os campos conhecidos e sempre na mesma ordem (a comparação depende disso). */
function merge(base, over) {
  const out = {}
  for (const [k, v] of Object.entries(base)) {
    const o = isObj(over) ? over[k] : undefined
    if (isObj(v)) out[k] = merge(v, o)
    else if (o === undefined || o === null) out[k] = v
    else if (Array.isArray(o)) out[k] = o.map((x) => (typeof x === "string" ? x.trim() : x)).filter((x) => x !== "")
    else out[k] = typeof o === "string" ? o.replace(/\r\n/g, "\n").trim() : o
  }
  return out
}

function camposDesconhecidos(base, over, prefix = "") {
  if (!isObj(over)) return []
  return Object.entries(over).flatMap(([k, v]) => (!(k in base) ? [prefix + k] : isObj(base[k]) ? camposDesconhecidos(base[k], v, `${prefix}${k}.`) : []))
}

/** Valida a lista do painel/MCP. Devolve { value } ou { error }. */
function normalizeRules(raw) {
  if (!Array.isArray(raw)) return { error: "precisa ser uma lista de regras" }
  if (raw.length > MAX_REGRAS) return { error: `no máximo ${MAX_REGRAS} regras` }
  const out = []
  const keys = new Set()
  for (const [i, item] of raw.entries()) {
    const id = `regra ${i + 1}${item?.nome ? ` (${String(item.nome).slice(0, 40)})` : ""}`
    if (!isObj(item)) return { error: `${id}: formato inválido` }
    const extras = camposDesconhecidos(regraBase(), item)
    if (extras.length) return { error: `${id}: campo desconhecido: ${extras.join(", ")}` }
    const r = merge(regraBase(), item)
    if (!/^[a-z0-9_]{1,40}$/.test(r.key)) return { error: `${id}: chave inválida (minúsculas, números e _)` }
    if (keys.has(r.key)) return { error: `${id}: chave repetida (${r.key})` }
    keys.add(r.key)
    for (const [path, v] of [["ativo", r.ativo], ["acao.parar", r.acao.parar], ["acao.coletar.ativo", r.acao.coletar.ativo], ["acao.lembretes.ativo", r.acao.lembretes.ativo]]) {
      if (typeof v !== "boolean") return { error: `${id}: ${path} precisa ser true ou false` }
    }
    for (const [path, v, max] of [["nome", r.nome, 80], ["descricao", r.descricao, 1000], ["acao.etapaNome", r.acao.etapaNome, 80], ["acao.mensagem", r.acao.mensagem, 1000]]) {
      if (typeof v !== "string") return { error: `${id}: ${path} precisa ser texto` }
      if (v.length > max) return { error: `${id}: ${path} passou de ${max} caracteres` }
    }
    for (const [path, v] of [["palavras", r.palavras], ["acao.tags", r.acao.tags], ["substitui", r.substitui]]) {
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.length > 120) || v.length > 30) return { error: `${id}: ${path} precisa ser uma lista de textos curtos` }
    }
    if (!r.nome) return { error: `${id}: dê um nome` }
    if (!r.descricao) return { error: `${id}: descreva o que dispara a regra` }
    const ruim = r.substitui.find((x) => !SUBSTITUIVEIS.includes(x))
    if (ruim) return { error: `${id}: só pode substituir ${SUBSTITUIVEIS.join(", ")}` }
    const errs = R.validarExtras(r, { variaveis: VARIAVEIS })
    if (errs.length) return { error: `${id}: ${errs.map((e) => e.msg).join(" ")}` }
    r.dados = r.dados.map((d) => ({ chave: d.chave, nome: String(d.nome || d.chave).trim().slice(0, 80) }))
    r.acao.lembretes.minutos = r.acao.lembretes.minutos.map(Number).sort((a, b) => a - b)
    out.push(r)
  }
  return { value: out }
}

/** Ligadas e valendo agora: a regra do aceite de uma oferta acompanha o estado dela (ver offers.js). */
const activeRules = () => require("./crmAiSdrSettings").liveRules()

/** Ferramentas finais: sem regra ligada, devolve exatamente a lista recebida. */
function withRules(tools) {
  const rules = activeRules()
  if (!rules.length) return tools
  const fora = new Set(rules.flatMap((r) => r.substitui))
  return [
    ...tools.filter((t) => !fora.has(t.function?.name)),
    {
      type: "function",
      function: {
        name: TOOL,
        description: "Aciona uma REGRA DE PASSAGEM (lista nas instruções) quando o que o lead disse se encaixa nela. O sistema avisa a pessoa responsável e manda a mensagem certa ao lead. No máximo uma por resposta.",
        parameters: {
          type: "object",
          properties: {
            regra: { type: "string", enum: rules.map((r) => r.key) },
            motivo: { type: "string", description: "Em 1 frase, por que a regra se aplica." },
            resumo: { type: "string", description: "Resumo curto da conversa para a pessoa que vai assumir." },
            loja: { type: "string", description: "Nome da loja ou empresa do lead. Só se ele disse; senão deixe vazio." },
            ...R.parametrosExtras(rules),
          },
          required: ["regra", "motivo", "resumo"],
        },
      },
    },
  ]
}

/** Bloco de instruções das regras. Vazio sem regra ligada. */
function rulesPrompt() {
  const rules = activeRules()
  if (!rules.length) return ""
  const L = [`# REGRAS DE PASSAGEM\nQuando a última fala do lead se encaixar em uma delas, chame ${TOOL} e não escreva mais nada: o sistema manda a mensagem ao lead.`]
  for (const r of rules) {
    L.push(`- [${r.key}] ${r.nome}: ${r.descricao}${r.palavras.length ? ` (sinais: ${r.palavras.join(", ")})` : ""}${r.acao.parar ? "" : " → depois você continua atendendo."}${R.instrucoesExtras(r)}`)
  }
  for (const t of new Set(rules.flatMap((r) => r.substitui))) {
    L.push(`A ferramenta ${t} não existe mais. Onde as instruções falarem dela, use a regra: ${rules.filter((r) => r.substitui.includes(t)).map((r) => r.key).join(" ou ")}.`)
  }
  L.push("Pergunta, dúvida ou \"vou pensar\" não aciona regra nenhuma, a menos que a própria regra diga isso.")
  return L.join("\n")
}

/**
 * O que a regra faria agora. lead = { nome, telefone, loja, tags }; enviados = textos que já mandamos.
 * Não grava nem envia nada.
 */
function planRule({ args = {}, lead = {}, enviados = [], fraseLead = "", link = "", now = new Date() }) {
  const regra = activeRules().find((r) => r.key === String(args.regra || ""))
  if (!regra) return { ok: false, error: "Regra desconhecida ou desligada." }
  if (!R.condicaoCumprida(regra, { enviados, tags: lead.tags || [] })) return { ok: false, regra, error: R.erroCondicao(regra) }
  const { acao } = regra
  const dados = R.lerDados(regra, args)
  let collected = null
  if (R.temColeta(regra)) {
    const k = acao.coletar.chave
    const temOpcoes = R.nomesOpcoes(acao.coletar).length > 0
    collected = (temOpcoes ? R.valorColetado(acao.coletar, dados[k]) || R.valorColetado(acao.coletar, fraseLead) : dados[k]) || null
    dados[k] = collected || ""
  }
  const aberto = R.dentroDaJanela(acao.lembretes, now)
  const vars = {
    nome: lead.nome || "Lead",
    telefone: lead.telefone || "",
    whatsapp: lead.telefone || "",
    loja: String(args.loja || lead.loja || "").trim().slice(0, 120),
    regra: regra.nome,
    motivo: String(args.motivo || "").slice(0, 300),
    resumo: String(args.resumo || "").slice(0, 800),
    etapa: acao.etapaNome || lead.etapa || "",
    frase_lead: String(fraseLead || "").replace(/\s+/g, " ").slice(0, 300),
    link,
    quando: aberto ? "" : `às ${acao.lembretes.inicio}h`,
    ...dados,
  }
  vars.ultimo_trecho = vars.frase_lead
  vars.estagio = vars.etapa
  const modelo = acao.aviso || AVISO_PADRAO
  return {
    ok: true,
    regra,
    vars,
    modelo,
    collected,
    aviso: R.preencherLinhas(modelo, vars),
    mensagem: R.preencher(R.mensagemJaInformado(regra, collected) || (!aberto && acao.mensagemForaHorario) || acao.mensagem, { ...vars, nome: lead.nome || "" }).trim(),
    lembretes: R.previsaoLembretes(regra, now),
  }
}

/** Resposta da ferramenta para o laço do SDR (mesma no atendimento e no "Testar"). */
function toolResult(plan) {
  return {
    ok: true,
    ruleFired: true,
    regra: plan.regra.key,
    handoff: plan.regra.acao.parar,
    leadMessage: plan.mensagem || null,
    ...(plan.regra.acao.parar ? {} : { aviso: "Pessoa avisada. Você continua atendendo normalmente." }),
  }
}

const lojaDoContato = (contact) => {
  const cf = isObj(contact?.customFields) ? contact.customFields : {}
  const k = Object.keys(cf).find((x) => /^(nome_?(da_?)?)?(loja|empresa)$/i.test(x) && String(cf[x] || "").trim())
  return k ? String(cf[k]).trim() : ""
}

/** Aciona de verdade: tags, etapa, parada, aviso, coleta e lembretes. */
async function fireRule(deps, { conversation, args = {}, now = new Date() }) {
  const { prisma, io } = deps
  const { HUMAN_TAG, conversationCrmUrl } = require("./crmAiSdrConfig")
  const { trackEvent } = require("./crmAiSdrLearning")
  const { ensureTag } = require("./crmAiSdrTools")
  const runs = require("./handoffRuns")
  const contact = await prisma.crmContact.findUnique({ where: { id: conversation.contactId }, include: { tags: { include: { tag: true } } } })
  const enviados = await prisma.crmMessage.findMany({ where: { conversationId: conversation.id, fromMe: true }, orderBy: { timestamp: "desc" }, take: 300, select: { body: true } })
  const ultima = await prisma.crmMessage.findFirst({ where: { conversationId: conversation.id, fromMe: false }, orderBy: { timestamp: "desc" }, select: { body: true } })
  const jid = String(conversation.remoteJid || "")
  const plan = planRule({
    args,
    now,
    enviados: enviados.map((m) => m.body),
    fraseLead: ultima?.body || "",
    link: conversationCrmUrl(conversation.id),
    lead: {
      nome: contact?.name || contact?.pushName || "",
      telefone: String(contact?.phone || (jid.endsWith("@lid") ? "" : jid.split("@")[0])).replace(/\D/g, ""),
      loja: lojaDoContato(contact),
      tags: (contact?.tags || []).map((t) => t.tag?.name).filter(Boolean),
    },
  })
  const track = (type, payload) =>
    trackEvent(prisma, { conversationId: conversation.id, contactId: conversation.contactId, userId: conversation.userId, type, payload })
  if (!plan.ok) {
    await track("rule_refused", { rule: plan.regra?.key || String(args.regra || ""), error: plan.error })
    return { ok: false, error: plan.error }
  }
  const { regra } = plan
  const { acao } = regra

  // Etapa que não existe não é criada por engano de digitação: quem recebe o aviso fica sabendo.
  const stage = acao.etapaNome
    ? await prisma.crmKanbanStage.findFirst({ where: require("./crmQuadros").defaultBoardStageWhere(conversation.userId, { name: { equals: acao.etapaNome, mode: "insensitive" } }) })
    : null
  const aviso = acao.etapaNome && !stage ? `${plan.aviso}\n⚠️ A etapa "${acao.etapaNome}" da regra não existe no funil: o lead não mudou de etapa.` : plan.aviso

  const opened = await runs.open(prisma, {
    system: "sdr",
    conversation,
    regra,
    vars: plan.vars,
    modelo: plan.modelo,
    aviso,
    leadMessage: plan.mensagem || null,
    collected: plan.collected,
    now,
  })

  for (const name of [...new Set([...acao.tags, ...(acao.parar ? [HUMAN_TAG] : [])])]) {
    const tag = await ensureTag(prisma, conversation.userId, name)
    await prisma.crmContactTag.create({ data: { contactId: conversation.contactId, tagId: tag.id } }).catch((err) => {
      if (err?.code !== "P2002") throw err
    })
  }
  const convData = { ...(stage ? { kanbanStageId: stage.id } : {}), ...(acao.parar ? { aiEnabled: false, assignedTo: "human", status: "pending" } : {}) }
  if (Object.keys(convData).length) await prisma.crmConversation.update({ where: { id: conversation.id }, data: convData })
  if (acao.parar && prisma.crmAiSdrState) {
    const st = { enabled: false, lastEscalateReason: `regra:${regra.key}` }
    await prisma.crmAiSdrState.upsert({ where: { conversationId: conversation.id }, create: { conversationId: conversation.id, userId: conversation.userId, ...st }, update: st })
  }
  if (opened.duplicado) {
    await track("rule_repeated", { rule: regra.key })
    return { ok: true, ruleFired: true, duplicado: true, regra: regra.key, handoff: acao.parar, leadMessage: null, aviso: "A pessoa já foi avisada disso nesta conversa. Não avise de novo." }
  }
  await require("./alertRetry").alertLeo(deps, { conversation, text: aviso, kind: `regra:${regra.key}` })
  if (acao.parar && io) {
    io.to(`user:${conversation.userId}`).emit("crm:sdr_escalate", { conversationId: conversation.id, reason: regra.nome, vip: false })
    io.to(`user:${conversation.userId}`).emit("crm:handoff", { conversationId: conversation.id, reason: regra.nome })
  }
  await track(acao.parar ? "escalated" : "rule_fired", { reason: regra.nome, rule: regra.key, vip: false })
  return toolResult(plan)
}

/** Alguma regra disparou nesta resposta? */
const fired = (toolResults) => (toolResults || []).some((t) => t?.out?.ruleFired)

/** Exemplo da regra para o painel: aviso, mensagem e lembretes com um lead fictício. */
function previewRule(raw, { now = new Date() } = {}) {
  const n = normalizeRules([{ ...raw, ativo: true }])
  if (n.error) return { error: n.error }
  const settings = require("./crmAiSdrSettings")
  const regra = n.value[0]
  const col = regra.acao.coletar
  const exemplo = Object.fromEntries(regra.dados.map((d) => [d.chave, `(${d.nome})`]))
  return settings.runWith({ ...settings.currentOverrides(), "regras.passagem": n.value, "ofertas.lista": [] }, () => {
    const plan = planRule({
      args: { regra: regra.key, motivo: "O lead aceitou.", resumo: "Loja de moda feminina, quer começar em janeiro.", loja: "Loja da Maria", ...exemplo, ...(col.ativo ? { [col.chave]: "" } : {}) },
      lead: { nome: "Maria Souza", telefone: "5511999998888", tags: regra.condicao.tipo === "tag" ? regra.condicao.valores : [] },
      enviados: regra.condicao.valores,
      fraseLead: "pode mandar o link",
      link: "https://…/chat?c=exemplo",
      now,
    })
    const valor = R.nomesOpcoes(col)[0] || `(${col.nome || col.chave})`
    return {
      aviso: plan.aviso,
      mensagem: plan.mensagem,
      mensagemForaHorario: regra.acao.mensagemForaHorario || null,
      mensagemJaInformado: R.preencher(R.mensagemJaInformado(regra, valor), { ...plan.vars, [col.chave]: valor }).trim() || null,
      lembretes: plan.lembretes,
      avisoColeta: col.ativo ? R.avisoColeta(regra, { ...plan.vars, [col.chave]: valor, dado: col.nome || col.chave, valor, frase_lead: valor }) : null,
    }
  })
}

module.exports = { TOOL, SUBSTITUIVEIS, MESMO_EVENTO, VARIAVEIS, AVISO_PADRAO, regraBase, normalizeRules, activeRules, withRules, rulesPrompt, planRule, toolResult, fireRule, fired, previewRule }

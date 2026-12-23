/**
 * Cenários salvos e métricas por versão, para o SDR ("sdr") e para os agentes do construtor (id do agente).
 * Rodar um cenário usa as mesmas simulações do "Testar": nada é enviado e nada muda no CRM.
 */

const crypto = require("crypto")

const SDR = "sdr"
const MAX_CENARIOS = 50
const MAX_MENSAGENS = 40
const DIAS_METRICAS = 90
/** Antes disto não existia registro de passagem para uma pessoa. */
const PENDENCIAS_DESDE = new Date("2026-12-15T22:28:00.000Z")

const httpError = (status, code, message) => Object.assign(new Error(message), { status, code })
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim()
const texto = (v, max) => String(v ?? "").trim().slice(0, max)
const lista = (v, max = 10) => [...new Set((Array.isArray(v) ? v : []).map((x) => texto(x, 120)).filter(Boolean))].slice(0, max)
const simNao = (v) => (typeof v === "boolean" ? v : null)

function limpar(body = {}) {
  const messages = (Array.isArray(body.messages) ? body.messages : [])
    .map((m) => ({ from: m?.from === "lead" ? "lead" : "agente", text: texto(m?.text, 2000) }))
    .filter((m) => m.text)
    .slice(-MAX_MENSAGENS)
  if (!messages.length || messages[messages.length - 1].from !== "lead") {
    throw httpError(400, "VALIDATION", "A conversa do cenário precisa terminar com uma mensagem do lead.")
  }
  const name = texto(body.name, 120)
  if (!name) throw httpError(400, "VALIDATION", "Dê um nome ao cenário.")
  const e = body.expected || {}
  const expected = {
    responde: simNao(e.responde) ?? true,
    avisou: simNao(e.avisou),
    tag: texto(e.tag, 120),
    etapa: texto(e.etapa, 120),
    proibidos: lista(e.proibidos, 20),
  }
  return { name, messages, stage: texto(body.stage, 120) || null, tags: lista(body.tags), expected }
}

const onde = (ctx, id) => ({ organizationId: ctx.organizationId, agentRef: ctx.agentRef, ...(id ? { id } : {}) })

async function achar(prisma, ctx, id) {
  const row = await prisma.crmAgentScenario.findFirst({ where: onde(ctx, id) })
  if (!row) throw httpError(404, "NOT_FOUND", "Cenário não encontrado.")
  return row
}

async function salvar(prisma, ctx, body, id = null) {
  const data = limpar(body)
  if (id) {
    await achar(prisma, ctx, id)
    // Mudou o cenário: o resultado anterior não vale mais.
    return prisma.crmAgentScenario.update({ where: { id }, data: { ...data, lastRun: { custoUsd: 0 } } })
  }
  if ((await prisma.crmAgentScenario.count({ where: onde(ctx) })) >= MAX_CENARIOS) {
    throw httpError(400, "LIMIT", `Cada agente guarda até ${MAX_CENARIOS} cenários.`)
  }
  return prisma.crmAgentScenario.create({ data: { ...data, ...onde(ctx), createdById: ctx.actor || null } })
}

async function apagar(prisma, ctx, id) {
  await achar(prisma, ctx, id)
  await prisma.crmAgentScenario.deleteMany({ where: onde(ctx, id) })
}

// ───────────────────────── execução ─────────────────────────

function ordenado(v) {
  if (Array.isArray(v)) return v.map(ordenado)
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordenado(v[k])]))
  return v
}
const impressao = (config) => crypto.createHash("sha1").update(JSON.stringify(ordenado(config ?? null))).digest("hex").slice(0, 16)

/** Configuração que seria publicada: o rascunho, ou a que está no ar quando não há rascunho. */
async function configAtual(prisma, ctx) {
  if (ctx.agentRef === SDR) {
    const settings = require("./crmAiSdrSettings")
    await settings.refresh(prisma)
    return (await require("./crmAiSdrConfigDraft").draftOverrides(prisma)) || settings.currentOverrides()
  }
  const agent = await require("./agents/store").getAgentForOrg(prisma, ctx.agentRef, ctx.organizationId)
  return require("./agents/simulate").resolveConfig(prisma, agent)
}

async function simularSdr(c, overrides) {
  const out = await require("./crmAiSdrSimulate").simulateSdrReply({
    messages: c.messages.map((m) => ({ from: m.from === "lead" ? "lead" : "sdr", text: m.text })),
    overrides,
    stage: c.stage || undefined,
    tags: c.tags || [],
  })
  const fx = (out.actions || []).map((a) => a.fx || {})
  return {
    baloes: out.balloons || [],
    avisou: fx.some((f) => f.avisa),
    tags: fx.flatMap((f) => f.tags || []),
    etapa: fx.map((f) => f.etapa).filter(Boolean).pop() || c.stage || null,
    motivo: out.empty ? out.reason : null,
    custoUsd: out.costUsd || 0,
  }
}

async function simularAgente(prisma, ctx, c, config, fetchImpl) {
  const alvo = norm(c.stage)
  const estagio = alvo ? (config.funil?.estagios || []).find((s) => norm(s.nome) === alvo || norm(s.key) === alvo) : null
  if (alvo && !estagio) return { erro: `O estágio "${c.stage}" não existe neste agente.`, baloes: [], tags: [], custoUsd: 0 }
  const out = await require("./agents/simulate").simulate(prisma, {
    agentId: ctx.agentRef,
    organizationId: ctx.organizationId,
    actor: ctx.actor,
    channel: "cenarios",
    body: {
      mensagens: c.messages.map((m) => ({ de: m.from === "lead" ? "lead" : "agente", texto: m.text })),
      estado: estagio ? { stageKey: estagio.key } : undefined,
      lead: { tags: c.tags || [] },
    },
    ...(fetchImpl ? { fetchImpl } : {}),
  })
  const e = out.efeitos || {}
  return {
    baloes: out.baloes || [],
    avisou: Boolean(e.passouParaHumano || e.alertas?.length),
    tags: e.tagsAdicionadas || [],
    etapa: e.estagio?.nome || null,
    erro: out.erro ? String(out.erro?.message || out.erro).slice(0, 200) : null,
    custoUsd: out.custoUsd || 0,
  }
}

/** Compara o resultado com o esperado. Devolve a lista do que falhou. */
function conferir(expected = {}, r) {
  if (r.erro) return [`Não deu para testar: ${r.erro}`]
  const falhas = []
  const respondeu = r.baloes.length > 0
  if (expected.responde === false && respondeu) falhas.push("Respondeu, e deveria ficar em silêncio.")
  if (expected.responde !== false && !respondeu) falhas.push(`Não respondeu${r.motivo ? ` (${r.motivo})` : ""}.`)
  if (expected.avisou === true && !r.avisou) falhas.push("Não avisou o responsável.")
  if (expected.avisou === false && r.avisou) falhas.push("Avisou o responsável, e não deveria.")
  if (expected.tag && !r.tags.some((t) => norm(t) === norm(expected.tag))) falhas.push(`Não aplicou a tag "${expected.tag}".`)
  if (expected.etapa && norm(r.etapa) !== norm(expected.etapa)) falhas.push(`Ficou na etapa "${r.etapa || "nenhuma"}", e não em "${expected.etapa}".`)
  const dito = norm(r.baloes.join(" "))
  for (const p of expected.proibidos || []) if (dito.includes(norm(p))) falhas.push(`Usou o texto proibido "${p}".`)
  return falhas
}

const resultado = (row, hash) => {
  const l = row.lastRun
  if (!l?.em || l.config !== hash) return "nao_rodado"
  return l.falhas?.length ? "falhou" : "passou"
}

async function rodar(prisma, ctx, id, { fetchImpl } = {}) {
  const c = await achar(prisma, ctx, id)
  const config = await configAtual(prisma, ctx)
  const r = ctx.agentRef === SDR ? await simularSdr(c, config) : await simularAgente(prisma, ctx, c, config, fetchImpl)
  const falhas = conferir(c.expected, r)
  const lastRun = { em: new Date().toISOString(), config: impressao(config), falhas, baloes: r.baloes, avisou: Boolean(r.avisou), tags: r.tags, etapa: r.etapa || null, custoUsd: r.custoUsd }
  // Só grava se o cenário não foi editado enquanto rodava.
  await prisma.crmAgentScenario.updateMany({ where: { ...onde(ctx, id), updatedAt: c.updatedAt }, data: { lastRun } })
  return { id, resultado: falhas.length ? "falhou" : "passou", lastRun }
}

async function listar(prisma, ctx) {
  const rows = await prisma.crmAgentScenario.findMany({ where: onde(ctx), orderBy: { createdAt: "asc" } })
  const hash = rows.length ? impressao(await configAtual(prisma, ctx)) : null
  const itens = rows.map((r) => ({ id: r.id, name: r.name, messages: r.messages, stage: r.stage, tags: r.tags, expected: r.expected, lastRun: r.lastRun?.em ? r.lastRun : null, resultado: resultado(r, hash) }))
  return { itens }
}

// ───────────────────────── conversa real → cenário ─────────────────────────

const COMUNS = new Set("loja lojas moda modas store atacado varejo fashion boutique confeccao confeccoes roupas feminina masculina plus size para com dos das the".split(" "))
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** Tira contatos, links, documentos e os nomes que conhecemos deste lead. */
function anonimizar(body, nomes = []) {
  let t = String(body || "")
    .replace(/\S+@\S+\.\S+/g, "[e-mail]")
    .replace(/(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(/\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|br|me|app|store|shop|link)(?:\.br)?(?:\/\S*)?/gi, "[link]")
    .replace(/(^|[^\w])@[\w.]+/g, "$1[perfil]")
    .replace(/\d{2,3}\.?\d{3}\.?\d{3}(?:\/\d{4})?-\d{2}(?!\d)/g, "[documento]")
    .replace(/\+?\(?\d[\d\s().-]{6,}\d/g, (m) => (m.replace(/\D/g, "").length >= 8 ? "[número]" : m))
  for (const n of nomes) {
    const padrao = [...n].map((ch) => {
      const base = norm(ch)
      const grupo = { a: "aáàâã", e: "eéê", i: "ií", o: "oóôõ", u: "uúü", c: "cç" }[base]
      return grupo ? `[${grupo}]` : escapeRe(ch)
    }).join("")
    t = t.replace(new RegExp(`(?<![\\p{L}\\d])${padrao}(?![\\p{L}\\d])`, "giu"), "[nome]")
  }
  return t.replace(/\[nome\](?:\s+\[nome\])+/g, "[nome]").trim()
}

function nomesDoContato(contact = {}) {
  const campos = Object.entries(contact.customFields || {}).filter(([k]) => /nome|loja|empresa|marca|insta|cidade|endere/i.test(k)).map(([, v]) => v)
  const brutos = [contact.name, contact.pushName, ...campos].filter((v) => typeof v === "string" && v.trim())
  const partes = brutos.flatMap((v) => v.split(/[^\p{L}\d]+/u)).filter((p) => p.length >= 3 && !/^\d+$/.test(p) && !COMUNS.has(norm(p)))
  return [...new Set(partes)].sort((a, b) => b.length - a.length)
}

/** Monta o cenário (sem salvar) a partir de uma conversa que a rota já conferiu ser desta empresa. */
async function daConversa(prisma, conversationId) {
  const conv = await prisma.crmConversation.findUnique({ where: { id: conversationId }, include: { contact: { include: { tags: { include: { tag: true } } } } } })
  if (!conv) throw httpError(404, "NOT_FOUND", "Conversa não encontrada.")
  const rows = await prisma.crmMessage.findMany({ where: { conversationId }, orderBy: { timestamp: "desc" }, take: MAX_MENSAGENS, select: { fromMe: true, body: true, type: true } })
  const nomes = nomesDoContato(conv.contact || {})
  const messages = rows.reverse().map((m) => ({ from: m.fromMe ? "agente" : "lead", text: anonimizar(m.body, nomes) })).filter((m) => m.text)
  while (messages.length && messages[messages.length - 1].from !== "lead") messages.pop()
  if (!messages.length) throw httpError(400, "EMPTY", "Esta conversa não tem mensagem de texto do lead.")
  return { name: "", messages, stage: null, tags: [], expected: { responde: true, avisou: null, tag: "", etapa: "", proibidos: [] } }
}

const FONTES_SDR = ["sdr", "ai_sdr", "agent_media"]
const EVENTOS_RESPOSTA = ["resposta", "abertura", "rascunho_aprovado"]
const vestoId = () => require("./crmAiSdrConfig").VESTO_USER_ID

/** Últimas conversas atendidas pelo agente, para escolher qual vira cenário. */
async function conversasRecentes(prisma, ctx) {
  const rows =
    ctx.agentRef === SDR
      ? await prisma.crmMessage.findMany({ where: { userId: vestoId(), fromMe: true, source: { in: FONTES_SDR } }, orderBy: { timestamp: "desc" }, take: 300, select: { conversationId: true } })
      : await prisma.crmAiAgentEvent.findMany({ where: { agentId: ctx.agentRef, type: { in: EVENTOS_RESPOSTA } }, orderBy: { createdAt: "desc" }, take: 300, select: { conversationId: true } })
  const ids = [...new Set(rows.map((r) => r.conversationId).filter(Boolean))].slice(0, 30)
  if (!ids.length) return []
  const convs = await prisma.crmConversation.findMany({ where: { id: { in: ids }, ...(ctx.userIds ? { userId: { in: ctx.userIds } } : {}) }, include: { contact: { select: { name: true, pushName: true, phone: true } } } })
  const porId = new Map(convs.map((c) => [c.id, c]))
  return ids.filter((id) => porId.has(id)).map((id) => {
    const c = porId.get(id).contact || {}
    return { id, nome: c.name || c.pushName || `final ${String(c.phone || "").slice(-4)}` }
  })
}

// ───────────────────────── métricas por versão ─────────────────────────

async function versoes(prisma, ctx) {
  const rows =
    ctx.agentRef === SDR
      ? await prisma.crmAiSdrConfigVersion.findMany({ where: { userId: vestoId() }, orderBy: { version: "asc" }, select: { version: true, createdAt: true } })
      : await prisma.crmAiAgentConfigVersion.findMany({ where: { agentId: ctx.agentRef }, orderBy: { version: "asc" }, select: { version: true, createdAt: true } })
  const base = ctx.agentRef === SDR ? [{ version: 0, createdAt: new Date(0) }] : []
  return [...base, ...rows].map((v, i, all) => ({ versao: v.version, de: new Date(v.createdAt), ate: all[i + 1] ? new Date(all[i + 1].createdAt) : null }))
}

/**
 * Cada conversa conta só para a versão que fez o primeiro atendimento dela.
 * O resultado é o que aconteceu depois, até agora, mesmo que outra versão tenha continuado a conversa.
 */
async function metricas(prisma, ctx, { now = new Date() } = {}) {
  const desde = new Date(now.getTime() - DIAS_METRICAS * 86400000)
  const vs = await versoes(prisma, ctx)
  const sdr = ctx.agentRef === SDR
  const primeiros = sdr
    ? (await prisma.crmMessage.groupBy({ by: ["conversationId"], where: { userId: vestoId(), fromMe: true, source: { in: FONTES_SDR } }, _min: { timestamp: true } })).map((g) => [g.conversationId, g._min.timestamp])
    : (await prisma.crmAiAgentEvent.groupBy({ by: ["conversationId"], where: { agentId: ctx.agentRef, type: { in: EVENTOS_RESPOSTA } }, _min: { createdAt: true } })).map((g) => [g.conversationId, g._min.createdAt])
  const inicio = new Map(primeiros.filter(([id, t]) => id && t && new Date(t) >= desde).map(([id, t]) => [id, new Date(t)]))
  const ids = [...inicio.keys()]
  const depois = (id, t) => t && new Date(t) > inicio.get(id)
  const set = (rows, campo = "createdAt") => new Set(rows.filter((r) => inicio.has(r.conversationId) && depois(r.conversationId, r[campo])).map((r) => r.conversationId))

  let responderam = new Set()
  let preco = new Set()
  let aceitaram = new Set()
  let humano = new Set()
  let vencidas = new Set()
  let vendas = new Set()
  if (ids.length) {
    const emIds = { conversationId: { in: ids } }
    const dono = sdr ? { system: "sdr" } : { system: "agente", agentId: ctx.agentRef }
    const [entradas, precos, runs, pend, convs] = await Promise.all([
      prisma.crmMessage.groupBy({ by: ["conversationId"], where: { ...emIds, fromMe: false }, _max: { timestamp: true } }),
      prisma.crmMessage.findMany({ where: { ...emIds, fromMe: true, timestamp: { gte: desde }, body: { contains: "R$" } }, select: { conversationId: true, body: true, timestamp: true } }),
      prisma.crmHandoffRun.findMany({ where: { ...emIds, ...dono }, select: { conversationId: true, rule: true, createdAt: true } }),
      prisma.crmHumanPending.findMany({ where: { ...emIds, ...dono }, select: { conversationId: true, reasonKey: true, dueAt: true, closedAt: true, createdAt: true } }),
      prisma.crmConversation.findMany({ where: { id: { in: ids } }, select: { id: true, contactId: true } }),
    ])
    responderam = set(entradas.map((g) => ({ conversationId: g.conversationId, createdAt: g._max.timestamp })))
    // A primeira mensagem também pode trazer o preço, por isso aqui vale "a partir de".
    preco = new Set(precos.filter((m) => /R\$\s*\d/.test(m.body) && !/fatur/i.test(m.body) && new Date(m.timestamp) >= inicio.get(m.conversationId)).map((m) => m.conversationId))
    humano = set(pend)
    vencidas = set(pend.filter((p) => p.dueAt && new Date(p.dueAt) < new Date(p.closedAt || now)))
    aceitaram = new Set([
      ...set(runs.filter((r) => r.rule?.condicao?.tipo === "texto_enviado")),
      ...set(pend.filter((p) => sdr && ["interesse_consultoria", "raul", "agenda", "fora_da_agenda"].includes(p.reasonKey))),
    ])
    const porContato = new Map(convs.filter((c) => c.contactId).map((c) => [c.contactId, c.id]))
    const compras = await prisma.crmContactActivity.findMany({ where: { type: "purchase_confirmed", contactId: { in: [...porContato.keys()] }, createdAt: { gte: desde } }, select: { contactId: true, createdAt: true } })
    vendas = set(compras.map((v) => ({ conversationId: porContato.get(v.contactId), createdAt: v.createdAt })))
  }

  const linhas = vs
    .filter((v) => !v.ate || v.ate > desde)
    .map((v) => {
      const doGrupo = ids.filter((id) => inicio.get(id) >= v.de && (!v.ate || inicio.get(id) < v.ate))
      const n = (s) => doGrupo.filter((id) => s.has(id)).length
      const semRegistro = doGrupo.some((id) => inicio.get(id) < PENDENCIAS_DESDE)
      return {
        versao: v.versao,
        de: v.versao === 0 ? null : v.de,
        ate: v.ate,
        conversas: doGrupo.length,
        responderam: n(responderam),
        chegaramAoPreco: n(preco),
        aceitaram: n(aceitaram),
        passaramParaHumano: n(humano),
        pendenciasVencidas: n(vencidas),
        vendas: n(vendas),
        parcial: semRegistro,
      }
    })
    .reverse()
  return { dias: DIAS_METRICAS, versoes: linhas }
}

/**
 * Rotas iguais para os dois sistemas. contexto(req) confere a permissão e devolve { organizationId, agentRef, actor, userIds };
 * conversa(req, id) confere que a conversa é do escopo de quem pediu.
 */
function montarRotas(router, base, { prisma, wrap, contexto, conversa }) {
  const rota = (metodo, caminho, fn) => router[metodo](`${base}${caminho}`, wrap(async (req, res) => res.json(await fn(await contexto(req), req))))
  rota("get", "/scenarios", (ctx) => listar(prisma, ctx))
  rota("get", "/scenarios/conversations", async (ctx) => ({ itens: await conversasRecentes(prisma, ctx) }))
  rota("get", "/version-metrics", (ctx) => metricas(prisma, ctx))
  rota("post", "/scenarios/from-conversation", async (ctx, req) => {
    const id = String(req.body?.conversationId || "")
    await conversa(req, id)
    return daConversa(prisma, id)
  })
  rota("post", "/scenarios", (ctx, req) => salvar(prisma, ctx, req.body || {}))
  rota("put", "/scenarios/:sid", (ctx, req) => salvar(prisma, ctx, req.body || {}, req.params.sid))
  rota("delete", "/scenarios/:sid", async (ctx, req) => {
    await apagar(prisma, ctx, req.params.sid)
    return { ok: true }
  })
  rota("post", "/scenarios/:sid/run", (ctx, req) => rodar(prisma, ctx, req.params.sid))
}

module.exports = { SDR, limpar, salvar, apagar, listar, rodar, conferir, anonimizar, nomesDoContato, daConversa, conversasRecentes, metricas, montarRotas, httpError }

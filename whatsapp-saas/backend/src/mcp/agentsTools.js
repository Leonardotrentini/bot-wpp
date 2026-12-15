/**
 * Ferramentas MCP dos agentes IA v2 (seção 17).
 *
 * Regras:
 *  - Só RASCUNHO: criar agente (sempre desligado), editar rascunho, ver diff, simular. Nunca publica, nunca liga,
 *    nunca envia mensagem, nunca mexe em contato/conversa. Publicar e ligar é só no painel, por humano.
 *  - Só o dono da empresa (mesma regra do painel). Tudo filtrado pela empresa do usuário do MCP.
 *  - Toda chamada é auditada (CrmAiAgentAudit, canal "mcp"), inclusive as recusadas.
 *  - Segredos nunca saem: chaves aparecem só como status e últimos 4 dígitos.
 */

const { z } = require("zod")
const { prisma } = require("../lib/prisma")
const store = require("../lib/agents/store")
const cfgLib = require("../lib/agents/config")
const creds = require("../lib/agents/credentials")
const sim = require("../lib/agents/simulate")
const act = require("../lib/agents/activity")
const pricing = require("../lib/agents/pricing")

const CHANNEL = "mcp"
/** Ferramentas que gravam rascunho ou gastam a chave de IA da empresa. */
const WRITE_TOOLS = ["criar_agente_rascunho", "atualizar_rascunho", "testar_agente"]
const SUFFIX = " Agentes IA v2. Só rascunho: publicar e ligar o agente é feito por uma pessoa no painel."

async function orgContext(userId) {
  const m = await prisma.organizationMember.findUnique({ where: { userId }, select: { organizationId: true, role: true } })
  if (!m) throw store.httpError(400, "NO_ORG", "Sua conta não está em uma empresa.")
  return { orgId: m.organizationId, isOwner: m.role === "OWNER" }
}

function maskPhone(p) {
  const d = String(p || "").replace(/\D/g, "")
  return d.length > 6 ? `${d.slice(0, 4)}•••${d.slice(-3)}` : d ? "•••" : ""
}

/** Config para leitura no MCP: telefones mascarados, nada de segredo (a config não guarda chaves). */
function safeConfig(cfg) {
  if (!cfg) return null
  const c = JSON.parse(JSON.stringify(cfg))
  c.escopo.piloto.telefones = (c.escopo.piloto.telefones || []).map(maskPhone)
  c.escopo.telefonesBloqueados = (c.escopo.telefonesBloqueados || []).map(maskPhone)
  c.alertas.destinatarios = (c.alertas.destinatarios || []).map((d) => ({ ...d, telefone: maskPhone(d.telefone) }))
  return c
}

/** Patch vindo do MCP não pode mexer em escopo sensível (contas, piloto, telefones) nem em destinatários. */
const BLOCKED_PATCH_PREFIXES = ["escopo.contas", "escopo.piloto", "escopo.telefonesBloqueados", "alertas.destinatarios", "alertas.instanciaUserId"]

function flattenKeys(obj, prefix = "") {
  const out = []
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      const p = prefix ? `${prefix}.${k}` : k
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(p, ...flattenKeys(v, p))
      else out.push(p)
    }
  }
  return out
}

function blockedKeys(patch) {
  return flattenKeys(patch).filter((k) => BLOCKED_PATCH_PREFIXES.some((b) => k === b || k.startsWith(`${b}.`)))
}

function summaryOf(agent, extra = {}) {
  return {
    id: agent.id,
    nome: agent.name,
    status: agent.status,
    versaoPublicada: agent.publishedVersion,
    temRascunho: Boolean(agent.draftConfig),
    rascunhoAtualizadoEm: agent.draftUpdatedAt,
    template: agent.templateKey,
    ...extra,
  }
}

/** Contexto padrão (MCP do CRM): a empresa é a do próprio usuário. */
async function memberContext(userId) {
  const m = await orgContext(userId)
  return { ...m, actorId: userId, ownerUserId: userId, channel: CHANNEL }
}

/**
 * Handlers puros (testáveis sem o servidor MCP). Cada um recebe (principal, args).
 * resolveCtx(principal, args, { name, write }) → { orgId, isOwner, actorId, ownerUserId, channel }.
 * Padrão: principal = userId do MCP do CRM. O Scanner passa um resolvedor próprio (conta + trava de escrita).
 */
function handlers({ fetchImpl, resolveCtx = (userId) => memberContext(userId), channel = CHANNEL } = {}) {
  const guarded = (name, { owner = true } = {}, fn) => async (principal, args = {}) => {
    let ctx = null
    try {
      ctx = await resolveCtx(principal, args, { name, write: WRITE_TOOLS.includes(name) })
      if (owner && !ctx.isOwner) throw store.httpError(403, "FORBIDDEN", "Só o dono da empresa configura agentes.")
      const out = await fn(ctx, ctx.actorId, args)
      await store.audit(prisma, { organizationId: ctx.orgId, agentId: args.agente_id || out?.id || null, actor: ctx.actorId, channel: ctx.channel, action: name, detail: auditDetail(name, args), ok: true })
      return out
    } catch (err) {
      const actor = ctx?.actorId || (typeof principal === "string" ? principal : principal?.userId) || null
      await store.audit(prisma, { organizationId: ctx?.orgId || null, agentId: args.agente_id || null, actor, channel: ctx?.channel || channel, action: name, detail: { ...auditDetail(name, args), erro: String(err?.message || err).slice(0, 200) }, ok: false })
      return { erro: err?.message || String(err), codigo: err?.code || null, ...(err?.errors ? { erros: err.errors } : {}), ...(err?.reasons ? { motivos: err.reasons } : {}) }
    }
  }

  return {
    listar_agentes: guarded("listar_agentes", { owner: false }, async (ctx) => {
      const rows = await store.listAgents(prisma, ctx.orgId)
      return { agentes: rows.filter((a) => a.engine === "v2").map((a) => summaryOf(a)) }
    }),

    ver_agente: guarded("ver_agente", { owner: false }, async (ctx, _u, args) => {
      const agent = await store.getAgentForOrg(prisma, args.agente_id, ctx.orgId)
      const published = await store.publishedConfig(prisma, agent)
      const draft = agent.draftConfig ? cfgLib.normalizeDraft(agent.draftConfig) : null
      const which = args.versao === "publicada" ? published : draft || published
      const vctx = await store.validationContext(prisma, ctx.orgId)
      const v = which ? cfgLib.validateConfig(which, vctx) : { errors: [], warnings: [] }
      const keys = await creds.getRow(prisma, ctx.orgId)
      const secao = args.secao && which ? { [args.secao]: safeConfig(which)[args.secao] } : safeConfig(which)
      return {
        ...summaryOf(agent),
        mostrando: args.versao === "publicada" ? "publicada" : draft ? "rascunho" : "publicada",
        config: secao,
        erros: v.errors,
        avisos: v.warnings,
        prontoParaLigar: await store.readiness(prisma, agent),
        chaves: creds.maskedStatus(keys),
      }
    }),

    criar_agente_rascunho: guarded("criar_agente_rascunho", {}, async (ctx, userId, args) => {
      const agent = await store.createAgent(prisma, { organizationId: ctx.orgId, ownerUserId: ctx.ownerUserId, name: args.nome, templateKey: args.template || "atacado_moda", actor: userId, channel: ctx.channel })
      let errors = []
      if (args.alteracoes && Object.keys(args.alteracoes).length) {
        const bad = blockedKeys(args.alteracoes)
        if (bad.length) throw store.httpError(400, "BLOCKED", `Pelo MCP não dá para mudar: ${bad.join(", ")}. Faça isso no painel.`)
        const r = await store.saveDraft(prisma, { agentId: agent.id, organizationId: ctx.orgId, patch: args.alteracoes, actor: userId, channel: ctx.channel })
        errors = r.errors
      }
      return { ...summaryOf(agent), id: agent.id, criado: true, status: "desligado", erros: errors, proximoPasso: "Revise com ver_agente/diff_rascunho e teste com testar_agente. Publicar e ligar é no painel." }
    }),

    atualizar_rascunho: guarded("atualizar_rascunho", {}, async (ctx, userId, args) => {
      const bad = blockedKeys(args.alteracoes || {})
      if (bad.length) throw store.httpError(400, "BLOCKED", `Pelo MCP não dá para mudar: ${bad.join(", ")}. Faça isso no painel.`)
      const r = await store.saveDraft(prisma, { agentId: args.agente_id, organizationId: ctx.orgId, patch: args.alteracoes || {}, name: args.nome || null, actor: userId, channel: ctx.channel })
      const diff = await store.draftDiff(prisma, { agentId: args.agente_id, organizationId: ctx.orgId })
      return { ok: true, mudancasNoRascunho: diff.changes.length, erros: r.errors, avisos: r.warnings, lembrete: "Nada mudou no atendimento: o rascunho só vale depois de publicado no painel." }
    }),

    diff_rascunho: guarded("diff_rascunho", { owner: false }, async (ctx, _u, args) => {
      const { changes: diff, publishedVersion } = await store.draftDiff(prisma, { agentId: args.agente_id, organizationId: ctx.orgId })
      const mask = (path, v) => (/telefone|destinatarios|piloto/.test(path) ? (Array.isArray(v) ? `[${v.length} item(ns)]` : typeof v === "string" ? maskPhone(v) : v) : v)
      const filtered = args.secao ? diff.filter((d) => d.path === args.secao || d.path.startsWith(`${args.secao}.`)) : diff
      return {
        versaoPublicada: publishedVersion,
        ...(publishedVersion ? {} : { aviso: "Agente nunca publicado: tudo aparece como novo. Use 'secao' para ver uma parte." }),
        mudancas: filtered.slice(0, 300).map((d) => ({ campo: d.path, antes: mask(d.path, d.antes), depois: mask(d.path, d.depois) })),
        total: filtered.length,
      }
    }),

    testar_agente: guarded("testar_agente", {}, async (ctx, userId, args) => {
      if (args.conversa_id) {
        const conv = await prisma.crmConversation.findUnique({ where: { id: args.conversa_id }, select: { userId: true } })
        const member = conv ? await prisma.organizationMember.findFirst({ where: { organizationId: ctx.orgId, userId: conv.userId } }) : null
        if (!member) throw store.httpError(404, "NOT_FOUND", "Conversa não encontrada.")
        return sim.replay(prisma, { agentId: args.agente_id, organizationId: ctx.orgId, conversationId: args.conversa_id, turnos: args.turnos || 1, usarPublicada: args.versao === "publicada", actor: userId, channel: ctx.channel, fetchImpl })
      }
      return sim.simulate(prisma, {
        agentId: args.agente_id,
        organizationId: ctx.orgId,
        body: { mensagens: args.mensagens || [], usarPublicada: args.versao === "publicada", estado: args.estagio ? { stageKey: args.estagio } : undefined, avancarHoras: args.avancar_horas || 0, lead: args.nome ? { nome: args.nome } : undefined },
        actor: userId,
        channel: ctx.channel,
        fetchImpl,
      })
    }),

    ver_atividade_agente: guarded("ver_atividade_agente", { owner: false }, async (ctx, _u, args) => {
      const a = await act.activity(prisma, { agentId: args.agente_id, organizationId: ctx.orgId, dias: args.dias || 7 })
      return a
    }),

    listar_templates_agente: guarded("listar_templates_agente", { owner: false }, async () => {
      const rows = await prisma.crmAiAgentTemplate.findMany({ orderBy: { name: "asc" } }).catch(() => [])
      return {
        templates: [
          ...Object.values(cfgLib.BUILTIN_TEMPLATES).map((t) => ({ key: t.key, nome: t.name, nicho: t.niche, descricao: t.description })),
          ...rows.filter((r) => !cfgLib.BUILTIN_TEMPLATES[r.key]).map((r) => ({ key: r.key, nome: r.name, nicho: r.niche, descricao: r.description })),
        ],
      }
    }),

    listar_modelos_agente: guarded("listar_modelos_agente", { owner: false }, async () => ({ modelos: pricing.publicModelList(), transcricao: Object.keys(pricing.TRANSCRIBE_MODELS || {}) })),

    listar_versoes_agente: guarded("listar_versoes_agente", { owner: false }, async (ctx, _u, args) => {
      const rows = await store.listVersions(prisma, { agentId: args.agente_id, organizationId: ctx.orgId })
      return { versoes: rows }
    }),

    listar_recursos_crm_agente: guarded("listar_recursos_crm_agente", { owner: false }, async (ctx, _u, args = {}) => {
      // Etapas, tags, atalhos e campos das contas da empresa — para mapear o funil sem adivinhar ids.
      const members = await prisma.organizationMember.findMany({ where: { organizationId: ctx.orgId }, select: { userId: true, role: true, user: { select: { name: true, email: true } } } })
      const userIds = members.map((m) => m.userId)
      const [stages, tags, quick, fields] = await Promise.all([
        prisma.crmKanbanStage.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true, name: true, sortOrder: true, quadroId: true }, orderBy: { sortOrder: "asc" } }),
        prisma.crmTag.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true, name: true } }),
        prisma.crmQuickReply.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true, shortcut: true, title: true, mediaType: true } }),
        prisma.crmCustomFieldDef.findMany({ where: { userId: { in: userIds } }, select: { id: true, userId: true, key: true, name: true, tipo: true } }).catch(() => []),
      ])
      // Quadros: só contas com a flag ligada ganham quadroId/quadros (sem flag: saída igual a antes).
      const flagUsers = new Set(
        (await prisma.user.findMany({ where: { id: { in: userIds }, quadrosHabilitado: true }, select: { id: true } })).map((u) => u.id),
      )
      const quadros = flagUsers.size
        ? await prisma.crmQuadro.findMany({ where: { userId: { in: [...flagUsers] }, arquivado: false }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }] })
        : []
      const defaultOf = new Map(quadros.filter((q) => q.padrao).map((q) => [q.userId, q.id]))
      let etapas = stages.map(({ quadroId, ...st }) => (flagUsers.has(st.userId) ? { ...st, quadroId: quadroId || defaultOf.get(st.userId) || null } : st))
      const qRef = String(args.quadro || "").trim()
      if (qRef) {
        const alvo = quadros.filter((q) => q.id === qRef || q.nome.toLowerCase() === qRef.toLowerCase())
        if (!alvo.length) return { erro: `Quadro "${qRef}" não encontrado nas contas da empresa (ou quadros desligados).` }
        const ids = new Set(alvo.map((q) => q.id))
        etapas = etapas.filter((e) => ids.has(e.quadroId))
      }
      return {
        contas: members.map((m) => ({ userId: m.userId, nome: m.user?.name || m.user?.email || m.userId, papel: m.role })),
        ...(flagUsers.size ? { quadros: quadros.map((q) => ({ id: q.id, userId: q.userId, nome: q.nome, padrao: q.padrao, entradaDeLeads: q.entradaDeLeads })) } : {}),
        etapas,
        tags,
        // doDono: o agente também usa, mesmo rodando na conta de um vendedor.
        atalhos: quick.map((q) => ({ ...q, doDono: members.some((m) => m.userId === q.userId && m.role === "OWNER") })),
        notaAtalhos: "O agente usa os atalhos da conta onde roda e, se não achar, os do dono (doDono: true). Em ferramentas.enviar_atalho.permitidas vale o id ou o nome do atalho.",
        campos: fields,
      }
    }),
  }
}

function auditDetail(name, args) {
  if (name === "atualizar_rascunho" || name === "criar_agente_rascunho") return { campos: flattenKeys(args.alteracoes || {}).slice(0, 60), nome: args.nome || null, template: args.template || null }
  if (name === "testar_agente") return { mensagens: (args.mensagens || []).length, conversa: args.conversa_id || null, versao: args.versao || "rascunho" }
  return { ...(args.agente_id ? { agente_id: args.agente_id } : {}), ...(args.secao ? { secao: args.secao } : {}) }
}

const SECOES = ["escopo", "cerebro", "identidade", "funil", "conhecimento", "mensagens", "followUp", "humano", "alertas", "ferramentas", "convivencia", "midia", "seguranca", "equipe", "ficha", "relatorio", "posVenda"]

/** Definição das 11 ferramentas (nome, título, descrição, schema), comum ao MCP do CRM e ao Scanner. */
/** Formato da oferta com roteiro, igual no SDR e nos agentes (sem a chave de fechamento). */
const OFERTA_FORMATO =
  "{key, nome, estado: desligada|teste|ligada (teste = só no Testar/simulador), paraQuem, preco (número ou null), parcelas, inclui[], etapas:[{nome, objetivo, texto, pergunta, avancar}] em ordem (os textos aceitam {{preco}} {{parcelas}} {{oferta}}), precoAntes (o que fazer se perguntar o preço antes), faq:[{pergunta,resposta}], objecoes:[{objecao,resposta}], nuncaPrometer[], regra (obrigatória em teste ou ligada; com preço, ela só vale depois de ele ser enviado)"

function toolSpecs() {
  const agenteId = z.string().min(1).describe("ID do agente (veja listar_agentes).")
  return [
    ["listar_agentes", "Listar agentes IA", "Só leitura. Agentes IA da empresa, com status (desligado/rascunho/auto), versão publicada e se há rascunho.", {}],
    ["ver_agente", "Ver agente IA", "Só leitura. Configuração do agente (rascunho, ou a publicada), erros/avisos de validação, o que falta para ligar e status das chaves (sem mostrar as chaves). Telefones mascarados.", {
      agente_id: agenteId,
      versao: z.enum(["rascunho", "publicada"]).optional(),
      secao: z.enum(SECOES).optional().describe("Só uma seção."),
    }],
    ["criar_agente_rascunho", "Criar agente IA (rascunho)", "Cria um agente NOVO, desligado, a partir de um template (cópia independente). Opcionalmente já aplica alterações no rascunho. Não liga, não publica.", {
      nome: z.string().min(1).max(80),
      template: z.string().max(40).optional().describe("Veja listar_templates_agente. Padrão: atacado_moda."),
      alteracoes: z.record(z.string(), z.any()).optional().describe("Objeto parcial com as mesmas seções de ver_agente (merge profundo; listas são substituídas inteiras)."),
    }],
    ["atualizar_rascunho", "Atualizar rascunho do agente", "Altera só o RASCUNHO (merge profundo; listas são substituídas inteiras). Não muda o atendimento até alguém publicar no painel. Contas, piloto, telefones e destinatários de alerta só pelo painel. Regras de passagem em humano.gatilhos: {key, ativo, nome, descricao, palavras[], naoDispara[], condicao:{tipo: nenhuma|texto_enviado|tag, valores[]}, dados:[{chave,nome}], acao:{tags[], etapaId, estagio, mensagem, mensagemForaHorario, aviso, alertaTipo, parar, coletar:{ativo,chave,nome,opcoes[],aviso,mensagemJaInformado (sai no lugar da mensagem se o lead já disse o dado)}, lembretes:{ativo,minutos[],inicio,fim}}}. Ofertas com roteiro em conhecimento.ofertasRoteiro: " + OFERTA_FORMATO + "}. `regra` é a key de um gatilho de humano.gatilhos.", {
      agente_id: agenteId,
      alteracoes: z.record(z.string(), z.any()).describe("Objeto parcial com as seções a mudar."),
      nome: z.string().max(80).optional(),
    }],
    ["diff_rascunho", "Diferenças do rascunho", "Só leitura. O que mudou no rascunho em relação à versão publicada (campo, antes, depois).", { agente_id: agenteId, secao: z.enum(SECOES).optional() }],
    ["testar_agente", "Testar agente (simulação)", "Simula o agente (rascunho por padrão) numa conversa inventada OU faz replay de uma conversa real (conversa_id). Não envia nada, não grava nada no CRM; usa a chave de IA da empresa e o custo aparece na Atividade.", {
      agente_id: agenteId,
      mensagens: z.array(z.object({ de: z.enum(["lead", "agente"]), texto: z.string().min(1).max(2000) })).max(40).optional(),
      conversa_id: z.string().optional().describe("Replay de uma conversa real da empresa."),
      turnos: z.number().int().min(1).max(5).optional().describe("Replay: quantas vezes do lead (máx. 5)."),
      versao: z.enum(["rascunho", "publicada"]).optional(),
      estagio: z.string().max(40).optional(),
      avancar_horas: z.number().min(0).max(24 * 60).optional().describe("Simula o lead sumido por N horas: mostra o toque de follow-up que sairia."),
      nome: z.string().max(60).optional(),
    }],
    ["ver_atividade_agente", "Atividade do agente", "Só leitura. Custo e tokens por dia, respostas, follow-ups, passagens para humano, A/B da abertura, funil e gasto do mês x teto.", {
      agente_id: agenteId,
      dias: z.number().int().min(1).max(90).optional(),
    }],
    ["listar_templates_agente", "Templates de agente", "Só leitura. Templates disponíveis para criar agentes.", {}],
    ["listar_modelos_agente", "Modelos de IA", "Só leitura. Modelos aceitos (Claude e OpenAI) com preço por milhão de tokens e níveis de esforço.", {}],
    ["listar_versoes_agente", "Versões do agente", "Só leitura. Histórico de versões publicadas (quem, quando, nota).", { agente_id: agenteId }],
    ["listar_recursos_crm_agente", "Recursos do CRM para o agente", "Só leitura. Contas da empresa, quadros (Kanbans), etapas, tags, atalhos e campos personalizados, com ids — para mapear o funil e as ferramentas. quadro (opcional) filtra as etapas de um quadro; o funil do agente usa funil.quadroId.", {
      quadro: z.string().optional().describe("Quadro (nome ou id) para listar só as etapas dele"),
    }],
  ]
}

const AGENT_TOOL_NAMES = toolSpecs().map((t) => t[0])

/** MCP do CRM ("crm vesto"): a empresa é a do usuário logado; só o dono escreve. */
function registerAgentTools(server, userId, { logToolCall, textResult }) {
  const h = handlers()
  for (const [name, title, description, inputSchema] of toolSpecs()) {
    server.registerTool(name, { title, description: description + SUFFIX, inputSchema }, async (args) => {
      logToolCall(name, args || {}, userId)
      return textResult(await h[name](userId, args || {}))
    })
  }
}

/**
 * Resolvedor do Scanner: o admin da allowlist escolhe a empresa pelo parâmetro `conta`
 * (mesma resolução e blocklist das outras ferramentas do Scanner). Ferramentas que gravam
 * rascunho ou gastam a chave da empresa passam pela trava SCANNER_WRITE_ENABLED/SCANNER_WRITE_CONTAS.
 */
function scannerResolver(actor, deps = {}) {
  const scannerScope = deps.scannerScope || require("./scanner/scope").scannerScope
  const checkWrite = deps.checkScannerWriteAllowed || require("./scanner/config").checkScannerWriteAllowed
  const scopeDb = deps.scopeDb || (() => require("../lib/prismaReadonly").getPrismaReadonly())
  return async (_principal, args = {}, { write } = {}) => {
    const scope = await scannerScope(scopeDb(), args.conta)
    if (!scope.ok) {
      const err = store.httpError(400, "CONTA", scope.erro || "Conta inválida.")
      if (scope.opcoes) err.reasons = scope.opcoes
      throw err
    }
    if (write) {
      const gate = checkWrite(scope.accountId)
      if (!gate.ok) throw store.httpError(403, "WRITE_LOCKED", gate.erro)
    }
    const m = await prisma.organizationMember.findUnique({ where: { userId: scope.accountId }, select: { organizationId: true } })
    if (!m) throw store.httpError(400, "NO_ORG", "Esta conta não está em uma empresa: agentes IA são por empresa.")
    const owner = await prisma.organizationMember.findFirst({ where: { organizationId: m.organizationId, role: "OWNER" }, select: { userId: true } })
    return { orgId: m.organizationId, isOwner: true, actorId: actor.userId, ownerUserId: owner?.userId || scope.accountId, channel: "mcp_scanner", accountId: scope.accountId }
  }
}

/** Scanner ("Vesto CRM Scanner"): as mesmas 11 ferramentas + `conta`; as que gravam ou gastam são "ESCRITA —". */
function registerAgentToolsScanner(server, actor, { textResult, contaSchema, logAccess, deps } = {}) {
  const h = handlers({ resolveCtx: scannerResolver(actor, deps), channel: "mcp_scanner" })
  for (const [name, title, description, inputSchema] of toolSpecs()) {
    const write = WRITE_TOOLS.includes(name)
    const fullTitle = write ? `ESCRITA — ${title}` : title
    const fullDesc = `${write ? "ESCRITA — " : ""}${description} Empresa escolhida por \`conta\` (qualquer conta dela).${write ? " Respeita SCANNER_WRITE_ENABLED/SCANNER_WRITE_CONTAS." : ""}${SUFFIX}`
    const conta = contaSchema || z.string().describe("Conta da empresa (id, nome, apelido, telefone ou e-mail).")
    server.registerTool(name, { title: fullTitle, description: fullDesc, inputSchema: { conta, ...inputSchema } }, async (args) => {
      const out = await h[name](actor, args || {})
      if (logAccess) await logAccess({ actorEmail: actor.email, actorUserId: actor.userId, tool: name, accountId: null, params: { conta: args?.conta, agente_id: args?.agente_id }, resultCount: out?.erro ? 0 : 1 })
      return textResult(out)
    })
  }
}

module.exports = { registerAgentTools, registerAgentToolsScanner, scannerResolver, handlers, toolSpecs, AGENT_TOOL_NAMES, OFERTA_FORMATO, WRITE_TOOLS, BLOCKED_PATCH_PREFIXES, blockedKeys }

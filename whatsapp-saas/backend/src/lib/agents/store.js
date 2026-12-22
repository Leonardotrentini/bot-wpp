/**
 * Armazenamento dos agentes v2: rascunho, publicação versionada, rollback, status e auditoria.
 *
 * Isolamento: toda leitura/escrita recebe organizationId e confere que o agente é daquela empresa.
 * O que roda no atendimento é SEMPRE a versão publicada (publishedVersion), nunca o rascunho.
 */

const cfgLib = require("./config")
const creds = require("./credentials")

const STATUSES = ["desligado", "rascunho", "auto"]
const CACHE_MS = 15000
const publishedCache = new Map() // agentId -> { at, value }
let routeCache = { at: 0, byUser: new Map() }

function sdrUserId() {
  try {
    return require("../crmAiSdrConfig").VESTO_USER_ID
  } catch {
    return null
  }
}

function invalidate(agentId = null) {
  if (agentId) publishedCache.delete(agentId)
  else publishedCache.clear()
  routeCache = { at: 0, byUser: new Map() }
}

function httpError(status, code, message, extra = {}) {
  return Object.assign(new Error(message), { status, code, ...extra })
}

async function audit(prisma, { organizationId = null, agentId = null, actor, channel = "painel", action, detail = null, ok = true }) {
  try {
    await prisma.crmAiAgentAudit.create({
      data: { organizationId, agentId, actor: String(actor || "desconhecido"), channel, action, detail: detail ?? undefined, ok },
    })
  } catch (err) {
    console.warn("[agents] audit falhou:", err?.message || err)
  }
}

/** Contexto de validação: membros da empresa, conta do SDR, números conectados, etapas/atalhos/fluxos. */
async function validationContext(prisma, organizationId) {
  const members = await prisma.organizationMember.findMany({ where: { organizationId }, select: { userId: true } })
  const memberUserIds = members.map((m) => m.userId)
  const conns = await prisma.whatsAppConnection.findMany({ select: { userId: true, phone: true, phoneDigits: true } })
  return {
    memberUserIds,
    sdrUserId: sdrUserId(),
    instancePhones: conns.map((c) => ({ userId: c.userId, phone: c.phoneDigits || c.phone || "" })),
  }
}

async function getAgentForOrg(prisma, agentId, organizationId) {
  if (!organizationId) throw httpError(400, "NO_ORG", "Empresa não encontrada.")
  const agent = await prisma.crmAiAgent.findFirst({ where: { id: agentId, organizationId, engine: "v2" } })
  if (!agent) throw httpError(404, "NOT_FOUND", "Agente não encontrado nesta empresa.")
  return agent
}

async function listAgents(prisma, organizationId) {
  if (!organizationId) return []
  return prisma.crmAiAgent.findMany({
    where: { organizationId },
    orderBy: { createdAt: "asc" },
  })
}

async function templateConfig(prisma, templateKey) {
  const builtin = cfgLib.BUILTIN_TEMPLATES[templateKey]
  const row = prisma.crmAiAgentTemplate ? await prisma.crmAiAgentTemplate.findUnique({ where: { key: templateKey } }).catch(() => null) : null
  if (row?.config) return cfgLib.normalizeConfig(row.config)
  if (builtin) return cfgLib.normalizeConfig(builtin.config())
  throw httpError(400, "TEMPLATE", "Template não encontrado.")
}

/** Cria agente v2 (sempre desligado, só rascunho). Template vira cópia independente. */
async function createAgent(prisma, { organizationId, ownerUserId, name, templateKey = "atacado_moda", config = null, manterVinculos = false, actor, channel = "painel" }) {
  if (!organizationId) throw httpError(400, "NO_ORG", "Empresa não encontrada.")
  let base = config ? cfgLib.normalizeConfig(config) : await templateConfig(prisma, templateKey)
  // manterVinculos: cópia para outra conta da mesma empresa, com os ids já trocados (clone.js).
  if (config && !manterVinculos) base = cfgLib.stripForCopy(base)
  if (name) base.identidade.nome = base.identidade.nome || name
  const agent = await prisma.crmAiAgent.create({
    data: {
      userId: ownerUserId,
      organizationId,
      name: String(name || "Novo agente").slice(0, 80),
      engine: "v2",
      status: "desligado",
      enabled: false,
      systemPrompt: "",
      model: base.cerebro.modelo,
      draftConfig: base,
      draftUpdatedAt: new Date(),
      draftUpdatedBy: actor || null,
      templateKey: config ? null : templateKey,
      scopeUserIds: [],
    },
  })
  await audit(prisma, { organizationId, agentId: agent.id, actor, channel, action: "criar_agente", detail: { templateKey, name: agent.name } })
  return agent
}

/** Salva o rascunho (substitui inteiro ou mescla um patch). Nunca mexe no que está publicado. */
async function saveDraft(prisma, { agentId, organizationId, config = null, patch = null, actor, channel = "painel", name = null }) {
  const agent = await getAgentForOrg(prisma, agentId, organizationId)
  const current = cfgLib.normalizeDraft(agent.draftConfig || (await publishedConfig(prisma, agent)) || cfgLib.blankConfig())
  let next
  if (config) next = cfgLib.normalizeDraft(config)
  else if (patch) next = cfgLib.normalizeDraft(cfgLib.deepMerge(current, patch))
  else next = current
  const ctx = await validationContext(prisma, organizationId)
  const v = cfgLib.validateConfig(next, ctx)
  const data = { draftConfig: v.config, draftUpdatedAt: new Date(), draftUpdatedBy: actor || null }
  if (name) data.name = String(name).slice(0, 80)
  const saved = await prisma.crmAiAgent.update({ where: { id: agent.id }, data })
  await audit(prisma, {
    organizationId,
    agentId,
    actor,
    channel,
    action: "salvar_rascunho",
    detail: { mudancas: cfgLib.diffConfigs(current, v.config).length, erros: v.errors.length },
  })
  return { agent: saved, errors: v.errors, warnings: v.warnings }
}

async function versionRow(prisma, agentId, version) {
  if (!version) return null
  return prisma.crmAiAgentConfigVersion.findUnique({ where: { agentId_version: { agentId, version } } })
}

async function publishedConfig(prisma, agent) {
  const row = await versionRow(prisma, agent.id, agent.publishedVersion)
  return row ? cfgLib.normalizeConfig(row.config) : null
}

/** Diff rascunho × publicado. */
async function draftDiff(prisma, { agentId, organizationId }) {
  const agent = await getAgentForOrg(prisma, agentId, organizationId)
  const pub = await publishedConfig(prisma, agent)
  const draft = agent.draftConfig ? cfgLib.normalizeDraft(agent.draftConfig) : pub
  return { publishedVersion: agent.publishedVersion, changes: cfgLib.diffConfigs(pub, draft) }
}

/** Publica o rascunho como nova versão. Só humano no painel (a rota garante). */
async function publish(prisma, { agentId, organizationId, note = null, actor, actorName = null }) {
  const agent = await getAgentForOrg(prisma, agentId, organizationId)
  if (!agent.draftConfig) throw httpError(400, "NO_DRAFT", "Não há rascunho para publicar.")
  const ctx = await validationContext(prisma, organizationId)
  const v = cfgLib.validateConfig(cfgLib.normalizeDraft(agent.draftConfig), ctx)
  if (v.errors.length) throw httpError(400, "INVALID", "Corrija os erros antes de publicar.", { errors: v.errors, warnings: v.warnings })
  const pub = await publishedConfig(prisma, agent)
  const changes = cfgLib.diffConfigs(pub, v.config)
  if (pub && !changes.length) throw httpError(400, "NO_CHANGES", "O rascunho é igual à versão publicada.")
  const last = await prisma.crmAiAgentConfigVersion.findFirst({ where: { agentId }, orderBy: { version: "desc" }, select: { version: true } })
  const version = (last?.version || 0) + 1
  await prisma.crmAiAgentConfigVersion.create({
    data: { agentId, organizationId, version, config: v.config, note: note || null, authorId: actor || null, authorName: actorName || null },
  })
  const updated = await prisma.crmAiAgent.update({
    where: { id: agentId },
    data: { publishedVersion: version, scopeUserIds: v.config.escopo.contas, draftConfig: v.config, draftUpdatedAt: new Date() },
  })
  invalidate(agentId)
  await audit(prisma, { organizationId, agentId, actor, action: "publicar", detail: { version, mudancas: changes.length, note } })
  return { agent: updated, version, changes, warnings: v.warnings }
}

/** Rollback: publica uma cópia de uma versão antiga como nova versão (1 clique). */
async function restore(prisma, { agentId, organizationId, version, actor, actorName = null }) {
  const agent = await getAgentForOrg(prisma, agentId, organizationId)
  const row = await versionRow(prisma, agentId, Number(version))
  if (!row) throw httpError(404, "NOT_FOUND", "Versão não encontrada.")
  const cfg = cfgLib.normalizeConfig(row.config)
  const last = await prisma.crmAiAgentConfigVersion.findFirst({ where: { agentId }, orderBy: { version: "desc" }, select: { version: true } })
  const next = (last?.version || 0) + 1
  await prisma.crmAiAgentConfigVersion.create({
    data: { agentId, organizationId, version: next, config: cfg, note: `Restaurada da v${row.version}`, authorId: actor || null, authorName: actorName || null, restoredFrom: row.version },
  })
  const updated = await prisma.crmAiAgent.update({
    where: { id: agentId },
    data: { publishedVersion: next, scopeUserIds: cfg.escopo.contas, draftConfig: cfg, draftUpdatedAt: new Date() },
  })
  invalidate(agentId)
  await audit(prisma, { organizationId, agentId, actor, action: "restaurar_versao", detail: { de: agent.publishedVersion, restaurada: row.version, nova: next } })
  return { agent: updated, version: next }
}

async function listVersions(prisma, { agentId, organizationId }) {
  await getAgentForOrg(prisma, agentId, organizationId)
  return prisma.crmAiAgentConfigVersion.findMany({
    where: { agentId, organizationId },
    orderBy: { version: "desc" },
    select: { version: true, note: true, authorName: true, authorId: true, restoredFrom: true, createdAt: true },
  })
}

async function getVersion(prisma, { agentId, organizationId, version }) {
  await getAgentForOrg(prisma, agentId, organizationId)
  const row = await versionRow(prisma, agentId, Number(version))
  if (!row || row.organizationId !== organizationId) throw httpError(404, "NOT_FOUND", "Versão não encontrada.")
  return row
}

/** Por que o agente não pode ligar (lista vazia = pode). */
async function readiness(prisma, agent) {
  const reasons = []
  if (agent.engine !== "v2") reasons.push("Agente antigo: use \"Migrar para o novo construtor\".")
  if (!agent.publishedVersion) reasons.push("Publique uma versão antes de ligar.")
  const cfg = await publishedConfig(prisma, agent)
  if (cfg) {
    const keys = await creds.resolveOrgKeys(prisma, agent.organizationId)
    reasons.push(...creds.missingKeyReasons(cfg, keys))
    if (!cfg.escopo.contas.length) reasons.push("Nenhuma conta no escopo.")
    const sdr = sdrUserId()
    if (sdr && cfg.escopo.contas.includes(sdr)) reasons.push("Uma conta do escopo é atendida pelo SDR Vesto v2.")
    // Outra conta já atendida por outro agente v2 ligado da mesma empresa
    const others = await prisma.crmAiAgent.findMany({
      where: { organizationId: agent.organizationId, engine: "v2", status: { not: "desligado" }, id: { not: agent.id } },
      select: { name: true, scopeUserIds: true },
    })
    for (const o of others) {
      const dup = (o.scopeUserIds || []).filter((u) => cfg.escopo.contas.includes(u))
      if (dup.length) reasons.push(`O agente "${o.name}" já está ligado em uma das contas.`)
    }
  }
  return reasons
}

/** Liga/desliga. Só humano no painel. Desligar sempre é permitido (kill switch). */
async function setStatus(prisma, { agentId, organizationId, status, actor }) {
  if (!STATUSES.includes(status)) throw httpError(400, "VALIDATION", "Status inválido.")
  const agent = await getAgentForOrg(prisma, agentId, organizationId)
  if (status !== "desligado") {
    const reasons = await readiness(prisma, agent)
    if (reasons.length) throw httpError(400, "NOT_READY", reasons[0], { reasons })
  }
  const updated = await prisma.crmAiAgent.update({
    where: { id: agentId },
    data: { status, enabled: status !== "desligado", statusChangedAt: new Date(), statusChangedBy: actor || null },
  })
  invalidate(agentId)
  await audit(prisma, { organizationId, agentId, actor, action: "status", detail: { de: agent.status, para: status } })
  return updated
}

/**
 * Agente v2 ativo que atende a conta (userId). Usado pelo despacho de mensagens.
 * Retorna { agent, config } ou null. Só considera agentes da MESMA empresa da conta.
 */
async function findActiveAgentForUser(prisma, userId) {
  const now = Date.now()
  if (now - routeCache.at > CACHE_MS) {
    const rows = await prisma.crmAiAgent.findMany({
      where: { engine: "v2", status: { in: ["rascunho", "auto"] }, publishedVersion: { not: null } },
      select: { id: true, organizationId: true, scopeUserIds: true, status: true },
    })
    const memberRows = rows.length
      ? await prisma.organizationMember.findMany({
          where: { organizationId: { in: [...new Set(rows.map((r) => r.organizationId).filter(Boolean))] } },
          select: { userId: true, organizationId: true },
        })
      : []
    const orgOf = new Map(memberRows.map((m) => [m.userId, m.organizationId]))
    const byUser = new Map()
    for (const r of rows) {
      for (const uid of r.scopeUserIds || []) {
        if (orgOf.get(uid) !== r.organizationId) continue // conta de outra empresa: ignora
        if (!byUser.has(uid)) byUser.set(uid, r.id)
      }
    }
    routeCache = { at: now, byUser }
  }
  const agentId = routeCache.byUser.get(userId)
  if (!agentId) return null
  return loadPublished(prisma, agentId)
}

async function loadPublished(prisma, agentId) {
  const hit = publishedCache.get(agentId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const agent = await prisma.crmAiAgent.findFirst({ where: { id: agentId, engine: "v2" } })
  let value = null
  if (agent?.publishedVersion) {
    const cfg = await publishedConfig(prisma, agent)
    if (cfg) value = { agent, config: cfg }
  }
  publishedCache.set(agentId, { at: Date.now(), value })
  return value
}

/** Migra um agente antigo: cria um v2 desligado com o que der para aproveitar. O antigo fica desligado. */
async function migrateLegacy(prisma, { legacyId, organizationId, actor }) {
  const old = await prisma.crmAiAgent.findFirst({ where: { id: legacyId, organizationId, engine: "legacy" } })
  if (!old) throw httpError(404, "NOT_FOUND", "Agente antigo não encontrado nesta empresa.")
  const cfg = cfgLib.blankConfig()
  cfg.identidade.nome = old.name || "Assistente"
  cfg.identidade.instrucoes = String(old.systemPrompt || "").slice(0, 20000)
  const docs = await prisma.crmAiAgentKnowledge.findMany({ where: { agentId: old.id }, orderBy: { sortOrder: "asc" } }).catch(() => [])
  cfg.conhecimento.texto = [old.knowledgeText, ...docs.map((d) => (d.contentText ? `## ${d.name}\n${d.contentText}` : ""))]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 50000)
  if ((old.handoffKeywords || []).length) {
    cfg.humano.gatilhos.push({
      key: "pediu_humano",
      ativo: true,
      nome: "Pediu atendente",
      descricao: "O lead pede para falar com uma pessoa.",
      palavras: old.handoffKeywords,
      acao: { tags: [cfgLib.ATENDIMENTO_HUMANO], etapaId: null, estagio: null, mensagem: "", alertaTipo: "humano", parar: true },
    })
  }
  const agent = await createAgent(prisma, { organizationId, ownerUserId: old.userId, name: `${old.name || "Agente"} (novo)`, config: cfg, actor })
  // Mantém só o rascunho; não há chave de empresa herdada nem escopo.
  await prisma.crmAiAgent.update({ where: { id: old.id }, data: { enabled: false, status: "desligado" } })
  await audit(prisma, { organizationId, agentId: agent.id, actor, action: "migrar_legado", detail: { legacyId } })
  return agent
}

module.exports = {
  STATUSES,
  invalidate,
  audit,
  validationContext,
  getAgentForOrg,
  listAgents,
  templateConfig,
  createAgent,
  saveDraft,
  publishedConfig,
  draftDiff,
  publish,
  restore,
  listVersions,
  getVersion,
  readiness,
  setStatus,
  findActiveAgentForUser,
  loadPublished,
  migrateLegacy,
  httpError,
}

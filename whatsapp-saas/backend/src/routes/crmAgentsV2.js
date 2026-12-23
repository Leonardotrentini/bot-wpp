/**
 * Rotas do construtor de agentes v2 (painel). Montadas em /api/agents.
 *
 * - Tudo é por empresa (req.dataScope.orgId). Um agente de outra empresa responde 404.
 * - Editar/publicar/ligar: só o dono da empresa, logado no painel (JWT). O MCP não passa por aqui.
 */

const express = require("express")
const { prisma } = require("../lib/prisma")
const { authMiddleware } = require("../lib/auth")
const cfgLib = require("../lib/agents/config")
const store = require("../lib/agents/store")
const creds = require("../lib/agents/credentials")
const pricing = require("../lib/agents/pricing")
const voice = require("../lib/agents/minimaxVoice")

function actorOf(req) {
  return req.user?.sub || "desconhecido"
}

async function actorName(req) {
  const u = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { name: true, email: true } }).catch(() => null)
  return u?.name || u?.email || null
}

function wrap(fn) {
  return async (req, res) => {
    try {
      await fn(req, res)
    } catch (err) {
      const status = err?.status || 500
      if (status >= 500) console.error("[agentsV2]", req.method, req.path, err)
      res.status(status).json({
        error: err?.code || "ERROR",
        message: status >= 500 ? "Falha no servidor." : err.message,
        ...(err?.errors ? { errors: err.errors } : {}),
        ...(err?.warnings ? { warnings: err.warnings } : {}),
        ...(err?.reasons ? { reasons: err.reasons } : {}),
      })
    }
  }
}

function requireOrg(req) {
  if (!req.dataScope?.orgId) throw store.httpError(400, "NO_ORG", "Sua conta não está em uma empresa.")
  return req.dataScope.orgId
}

function requireOwner(req) {
  requireOrg(req)
  if (!req.dataScope.isOwner) throw store.httpError(403, "FORBIDDEN", "Só o dono da empresa configura agentes.")
}

/** Situação das chaves para o painel. Onde mais há chave conectada: só o dono vê. */
async function keysPayload(req) {
  const orgId = requireOrg(req)
  const status = creds.maskedStatus(await creds.getRow(prisma, orgId))
  return req.dataScope.isOwner ? { ...status, outras: await creds.keysElsewhere(prisma, orgId) } : status
}

async function agentPayload(agent) {
  const published = await store.publishedConfig(prisma, agent)
  const draft = agent.draftConfig ? cfgLib.normalizeDraft(agent.draftConfig) : published
  const ctx = await store.validationContext(prisma, agent.organizationId)
  const v = draft ? cfgLib.validateConfig(draft, ctx) : { errors: [], warnings: [] }
  const reasons = await store.readiness(prisma, agent)
  // Versão no ar anterior às regras novas do motor: avisa o que passa a valer só ao publicar.
  if (published && draft && !cfgLib.usaRegrasNovas(published)) {
    v.warnings.push(...cfgLib.impactoRegrasNovas(draft).map((t) => ({ path: "regrasVersao", msg: `Ao publicar, passa a valer: ${t}` })))
  }
  return {
    id: agent.id,
    name: agent.name,
    engine: agent.engine,
    status: agent.status,
    statusChangedAt: agent.statusChangedAt,
    publishedVersion: agent.publishedVersion,
    templateKey: agent.templateKey,
    scopeUserIds: agent.scopeUserIds,
    draftUpdatedAt: agent.draftUpdatedAt,
    draft,
    published,
    draftChanges: cfgLib.diffConfigs(published, draft).length,
    errors: v.errors,
    warnings: v.warnings,
    readiness: reasons,
    createdAt: agent.createdAt,
  }
}

function createAgentsV2Router({ io = null } = {}) {
  const router = express.Router()
  router.use(authMiddleware)

  // Rotas operacionais (simulador, atividade, conversas, catálogo, sugestões, Chat) — antes de "/:id" para não colidir.
  require("./crmAgentsV2Ops").register(router, { wrap, requireOrg, requireOwner, actorOf, actorName, agentPayload, io })

  // ── Metadados para o editor (seção 17 também usa as listas) ──
  router.get(
    "/meta",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const members = await prisma.organizationMember.findMany({
        where: { organizationId: orgId },
        select: { userId: true, role: true, user: { select: { name: true, email: true } } },
      })
      const ids = members.map((m) => m.userId)
      const [conns, stages, tags, flows, quick, fields] = await Promise.all([
        prisma.whatsAppConnection.findMany({ where: { userId: { in: ids } }, select: { userId: true, phone: true, phoneDigits: true, status: true, connected: true } }),
        prisma.crmKanbanStage.findMany({ where: { userId: { in: ids } }, orderBy: { sortOrder: "asc" }, select: { id: true, userId: true, name: true, color: true, quadroId: true } }),
        prisma.crmTag.findMany({ where: { userId: { in: ids } }, orderBy: { name: "asc" }, select: { id: true, userId: true, name: true, color: true } }),
        prisma.crmFlow.findMany({ where: { userId: { in: ids } }, select: { id: true, userId: true, name: true, enabled: true, trigger: true } }),
        prisma.crmQuickReply.findMany({ where: { userId: { in: ids } }, select: { id: true, userId: true, shortcut: true, title: true, mediaType: true } }),
        prisma.crmCustomFieldDef.findMany({ where: { userId: { in: ids } }, select: { id: true, userId: true, name: true, key: true } }),
      ])
      const sdr = (() => {
        try {
          return require("../lib/crmAiSdrConfig").VESTO_USER_ID
        } catch {
          return null
        }
      })()
      const connBy = new Map(conns.map((c) => [c.userId, c]))
      // Quadros (só contas com a flag ligada). Sem flag: lista vazia e etapas como antes.
      const flagUsers = new Set(
        (await prisma.user.findMany({ where: { id: { in: ids }, quadrosHabilitado: true }, select: { id: true } })).map((u) => u.id),
      )
      const quadros = flagUsers.size
        ? await prisma.crmQuadro.findMany({ where: { userId: { in: [...flagUsers] }, arquivado: false }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }] })
        : []
      const defaultBoardOf = new Map(quadros.filter((q) => q.padrao).map((q) => [q.userId, q.id]))
      res.json({
        isOwner: req.dataScope.isOwner,
        accounts: members.map((m) => ({
          userId: m.userId,
          name: m.user?.name || m.user?.email || m.userId,
          role: m.role,
          phone: connBy.get(m.userId)?.phoneDigits || connBy.get(m.userId)?.phone || null,
          // Mesmo critério do envio (ensureWhatsAppConnected): campo connected. O status vem da Evolution ("OPEN"/"open").
          connected: connBy.get(m.userId)?.connected === true || ["CONNECTED", "OPEN"].includes(String(connBy.get(m.userId)?.status || "").toUpperCase()),
          isSdr: m.userId === sdr,
        })),
        stages: stages.map(({ quadroId, ...st }) =>
          flagUsers.has(st.userId) ? { ...st, quadroId: quadroId || defaultBoardOf.get(st.userId) || null } : st,
        ),
        quadros: quadros.map((q) => ({ id: q.id, userId: q.userId, nome: q.nome, padrao: q.padrao, entradaDeLeads: q.entradaDeLeads })),
        tags,
        flows: flows.map((f) => ({ id: f.id, userId: f.userId, name: f.name, enabled: f.enabled, trigger: f.trigger?.type || null })),
        quickReplies: quick,
        customFields: fields,
        ...pricing.publicModelList(),
        templates: Object.values(cfgLib.BUILTIN_TEMPLATES).map((t) => ({ key: t.key, name: t.name, niche: t.niche, description: t.description })),
        tools: cfgLib.TOOL_NAMES,
        alertTypes: cfgLib.ALERT_TYPES,
        placeholders: ["nome", "telefone", "motivo", "estagio", "pedido", "cep", "ultimo_trecho", "resumo", "link", "urgencia", "agente", "empresa", "responsavel", "quando", "loja", "frase_lead", "regra"],
        blank: cfgLib.blankConfig(),
      })
    }),
  )

  // ── Chaves da empresa (Anthropic / OpenAI) e teto de gasto ──
  router.get(
    "/keys",
    wrap(async (req, res) => {
      res.json(await keysPayload(req))
    }),
  )
  router.put(
    "/keys/:provider",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await creds.saveKey(prisma, req.dataScope.orgId, req.params.provider, req.body?.apiKey, { actor: actorOf(req) }).catch((err) => {
        throw store.httpError(err.code === "VALIDATION" ? 400 : 500, err.code || "ERROR", err.message)
      })
      store.invalidate()
      await store.audit(prisma, { organizationId: req.dataScope.orgId, actor: actorOf(req), action: "salvar_chave", detail: { provider: req.params.provider, status: out.probe.status } })
      res.json(out)
    }),
  )
  router.delete(
    "/keys/:provider",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await creds.removeKey(prisma, req.dataScope.orgId, req.params.provider, { actor: actorOf(req) }).catch((err) => {
        throw store.httpError(err.code === "VALIDATION" ? 400 : 500, err.code || "ERROR", err.message)
      })
      store.invalidate()
      await store.audit(prisma, { organizationId: req.dataScope.orgId, actor: actorOf(req), action: "remover_chave", detail: { provider: req.params.provider } })
      res.json(out)
    }),
  )

  // ── Voz (MiniMax): lista e prévia. A prévia gasta caracteres da conta da empresa; nada é enviado ao WhatsApp. ──
  const voiceKey = async (req) => {
    requireOwner(req)
    const { minimax } = await creds.resolveOrgKeys(prisma, req.dataScope.orgId)
    if (!minimax) throw store.httpError(400, "NO_KEY", "Conecte a chave MiniMax da empresa para usar a voz.")
    return minimax
  }
  const voiceError = (err) => {
    // Nunca repassa 401 ao painel: ali 401 significa sessão expirada.
    throw store.httpError(err.code === "RATE_LIMIT" ? 429 : 400, err.code || "VOICE_ERROR", err.message)
  }
  router.get(
    "/voices",
    wrap(async (req, res) => {
      const apiKey = await voiceKey(req)
      const voices = await voice.listVoices(apiKey).catch(voiceError)
      const row = await creds.getRow(prisma, req.dataScope.orgId)
      res.json({ voices: voice.mergeVoices(voices, row), models: pricing.VOICE_MODELS, maxChars: voice.PREVIEW_MAX_CHARS, cloneFeeUsd: voice.CLONE_FEE_USD })
    }),
  )
  router.post(
    "/voices/preview",
    wrap(async (req, res) => {
      const apiKey = await voiceKey(req)
      const { voiceId, model, text, velocidade, aceitaTaxa } = req.body || {}
      const pending = voice.isPending(await creds.getRow(prisma, req.dataScope.orgId), voiceId)
      if (pending && aceitaTaxa !== true) {
        throw store.httpError(409, "VOICE_FEE", `O primeiro uso desta voz cobra US$ ${voice.CLONE_FEE_USD.toFixed(2)} na sua conta MiniMax.`)
      }
      const out = await voice.preview(apiKey, { voiceId, model, text, speed: velocidade }).catch(voiceError)
      if (pending) {
        out.costUsd += voice.CLONE_FEE_USD
        await voice.rememberVoice(prisma, req.dataScope.orgId, voiceId, { used: true })
      }
      await store.audit(prisma, { organizationId: req.dataScope.orgId, actor: actorOf(req), action: "previa_voz", detail: { voiceId, model: out.model, caracteres: out.chars, custo: out.costUsd } })
      res.json(out)
    }),
  )
  router.post(
    "/voices/clone",
    wrap(async (req, res) => {
      const apiKey = await voiceKey(req)
      const { nome, audioBase64, text, model, reduzirRuido, autorizado } = req.body || {}
      if (autorizado !== true) throw store.httpError(400, "CONSENT", "Confirme que a voz é sua ou que a pessoa autorizou.")
      let out
      let name
      try {
        name = voice.cleanName(nome)
        out = await voice.cloneVoice(apiKey, { audioBase64, text, model, reduceNoise: reduzirRuido === true })
      } catch (err) {
        voiceError(err)
      }
      await voice.rememberVoice(prisma, req.dataScope.orgId, out.voiceId, { name, used: false })
      await store.audit(prisma, { organizationId: req.dataScope.orgId, actor: actorOf(req), action: "clonar_voz", detail: { voiceId: out.voiceId, nome: name, segundos: out.seconds, autorizado: true, caracteres: out.chars, custo: out.costUsd } })
      res.json({ ...out, voice: { id: out.voiceId, name, description: "", own: true, pending: true } })
    }),
  )
  router.put(
    "/voices/name",
    wrap(async (req, res) => {
      const apiKey = await voiceKey(req)
      const voiceId = req.body?.voiceId
      const orgId = req.dataScope.orgId
      const all = voice.mergeVoices(await voice.listVoices(apiKey).catch(voiceError), await creds.getRow(prisma, orgId))
      if (!all.some((v) => v.own && v.id === voiceId)) throw store.httpError(404, "NOT_FOUND", "Voz própria não encontrada nesta conta.")
      let name
      try {
        name = voice.cleanName(req.body?.nome)
      } catch (err) {
        voiceError(err)
      }
      await voice.rememberVoice(prisma, orgId, voiceId, { name })
      res.json({ voiceId, name })
    }),
  )
  router.post(
    "/voices/delete",
    wrap(async (req, res) => {
      const apiKey = await voiceKey(req)
      const voiceId = req.body?.voiceId
      const orgId = req.dataScope.orgId
      const all = voice.mergeVoices(await voice.listVoices(apiKey).catch(voiceError), await creds.getRow(prisma, orgId))
      const target = all.find((v) => v.own && v.id === voiceId)
      if (!target) throw store.httpError(404, "NOT_FOUND", "Voz própria não encontrada nesta conta.")
      const deleted = await voice.deleteVoice(apiKey, voiceId).catch(voiceError)
      if (!deleted && !target.pending) throw store.httpError(400, "PROVIDER_ERROR", "A MiniMax não aceitou apagar esta voz.")
      await voice.forgetVoice(prisma, orgId, voiceId)
      await store.audit(prisma, { organizationId: orgId, actor: actorOf(req), action: "apagar_voz", detail: { voiceId, nome: target.name, apagadaNaMinimax: deleted } })
      res.json({ voiceId, apagadaNaMinimax: deleted })
    }),
  )

  router.put(
    "/budget",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await creds.saveBudget(prisma, req.dataScope.orgId, req.body || {}, { actor: actorOf(req) }).catch((err) => {
        throw store.httpError(400, "VALIDATION", err.message)
      })
      await store.audit(prisma, { organizationId: req.dataScope.orgId, actor: actorOf(req), action: "teto_gasto", detail: req.body || {} })
      res.json(out)
    }),
  )

  // ── Agentes ──
  router.get(
    "/",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const rows = await store.listAgents(prisma, orgId)
      const out = []
      for (const a of rows) {
        if (a.engine === "v2") {
          out.push({
            id: a.id,
            name: a.name,
            engine: "v2",
            status: a.status,
            publishedVersion: a.publishedVersion,
            scopeUserIds: a.scopeUserIds,
            readiness: await store.readiness(prisma, a),
            updatedAt: a.updatedAt,
          })
        } else {
          out.push({ id: a.id, name: a.name, engine: "legacy", status: "desligado", legacyEnabled: a.enabled })
        }
      }
      res.json({ agents: out, keys: await keysPayload(req) })
    }),
  )

  router.post(
    "/",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.createAgent(prisma, {
        organizationId: req.dataScope.orgId,
        ownerUserId: req.user.sub,
        name: req.body?.name,
        templateKey: req.body?.templateKey || "atacado_moda",
        actor: actorOf(req),
      })
      res.status(201).json(await agentPayload(agent))
    }),
  )

  router.post(
    "/import",
    wrap(async (req, res) => {
      requireOwner(req)
      const raw = req.body?.json ?? req.body
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
      const config = parsed?.config || parsed
      if (!config || typeof config !== "object") throw store.httpError(400, "VALIDATION", "JSON inválido.")
      const agent = await store.createAgent(prisma, {
        organizationId: req.dataScope.orgId,
        ownerUserId: req.user.sub,
        name: req.body?.name || parsed?.name || "Agente importado",
        config,
        actor: actorOf(req),
      })
      res.status(201).json(await agentPayload(agent))
    }),
  )

  router.post(
    "/legacy/:id/migrate",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.migrateLegacy(prisma, { legacyId: req.params.id, organizationId: req.dataScope.orgId, actor: actorOf(req) })
      res.status(201).json(await agentPayload(agent))
    }),
  )

  router.get(
    "/:id",
    wrap(async (req, res) => {
      const agent = await store.getAgentForOrg(prisma, req.params.id, requireOrg(req))
      res.json(await agentPayload(agent))
    }),
  )

  router.put(
    "/:id/draft",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await store.saveDraft(prisma, {
        agentId: req.params.id,
        organizationId: req.dataScope.orgId,
        config: req.body?.config || null,
        patch: req.body?.patch || null,
        name: req.body?.name || null,
        actor: actorOf(req),
      })
      res.json(await agentPayload(out.agent))
    }),
  )

  router.post(
    "/:id/draft/discard",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const pub = await store.publishedConfig(prisma, agent)
      const saved = await prisma.crmAiAgent.update({ where: { id: agent.id }, data: { draftConfig: pub || cfgLib.blankConfig(), draftUpdatedAt: new Date() } })
      await store.audit(prisma, { organizationId: req.dataScope.orgId, agentId: agent.id, actor: actorOf(req), action: "descartar_rascunho" })
      res.json(await agentPayload(saved))
    }),
  )

  router.get(
    "/:id/diff",
    wrap(async (req, res) => {
      res.json(await store.draftDiff(prisma, { agentId: req.params.id, organizationId: requireOrg(req) }))
    }),
  )

  router.post(
    "/:id/publish",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await store.publish(prisma, {
        agentId: req.params.id,
        organizationId: req.dataScope.orgId,
        note: req.body?.note || null,
        actor: actorOf(req),
        actorName: await actorName(req),
      })
      res.json({ ...(await agentPayload(out.agent)), publishedNow: out.version, changes: out.changes })
    }),
  )

  router.get(
    "/:id/versions",
    wrap(async (req, res) => {
      res.json({ versions: await store.listVersions(prisma, { agentId: req.params.id, organizationId: requireOrg(req) }) })
    }),
  )

  router.get(
    "/:id/versions/:version",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const row = await store.getVersion(prisma, { agentId: req.params.id, organizationId: orgId, version: req.params.version })
      const agent = await store.getAgentForOrg(prisma, req.params.id, orgId)
      const current = await store.publishedConfig(prisma, agent)
      res.json({ version: row.version, note: row.note, createdAt: row.createdAt, config: row.config, diffFromCurrent: cfgLib.diffConfigs(row.config, current) })
    }),
  )

  router.post(
    "/:id/restore",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await store.restore(prisma, {
        agentId: req.params.id,
        organizationId: req.dataScope.orgId,
        version: req.body?.version,
        actor: actorOf(req),
        actorName: await actorName(req),
      })
      res.json({ ...(await agentPayload(out.agent)), publishedNow: out.version })
    }),
  )

  router.post(
    "/:id/status",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.setStatus(prisma, { agentId: req.params.id, organizationId: req.dataScope.orgId, status: req.body?.status, actor: actorOf(req) })
      res.json(await agentPayload(agent))
    }),
  )

  router.get(
    "/:id/export",
    wrap(async (req, res) => {
      const agent = await store.getAgentForOrg(prisma, req.params.id, requireOrg(req))
      const which = req.query.from === "draft" ? "draft" : "published"
      const cfg = which === "draft" ? cfgLib.normalizeDraft(agent.draftConfig) : await store.publishedConfig(prisma, agent)
      res.json({ kind: "vesto-agente", schemaVersion: cfgLib.SCHEMA_VERSION, name: agent.name, from: which, exportedAt: new Date().toISOString(), config: cfgLib.stripForCopy(cfg || agent.draftConfig || {}) })
    }),
  )

  router.post(
    "/:id/duplicate",
    wrap(async (req, res) => {
      requireOwner(req)
      const src = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const agent = await store.createAgent(prisma, {
        organizationId: req.dataScope.orgId,
        ownerUserId: req.user.sub,
        name: `${src.name} (cópia)`,
        config: src.draftConfig || (await store.publishedConfig(prisma, src)),
        actor: actorOf(req),
      })
      res.status(201).json(await agentPayload(agent))
    }),
  )

  /** Cópia fiel para outra conta da empresa: nasce desligada; ligar é no interruptor. */
  router.post(
    "/:id/duplicate-to",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await require("../lib/agents/clone").duplicarParaConta(prisma, {
        agentId: req.params.id,
        organizationId: req.dataScope.orgId,
        targetUserId: String(req.body?.userId || ""),
        name: String(req.body?.name || "").trim() || null,
        actor: actorOf(req),
        actorName: await actorName(req),
      })
      res.status(201).json({ agent: await agentPayload(out.agent), avisos: out.avisos, publicada: out.publicada })
    }),
  )

  router.delete(
    "/:id",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      if (agent.status !== "desligado") throw store.httpError(400, "ON", "Desligue o agente antes de excluir.")
      await prisma.crmAiAgent.delete({ where: { id: agent.id } })
      await prisma.crmAgentScenario.deleteMany({ where: { organizationId: agent.organizationId, agentRef: agent.id } })
      store.invalidate(agent.id)
      await store.audit(prisma, { organizationId: req.dataScope.orgId, agentId: agent.id, actor: actorOf(req), action: "excluir_agente", detail: { name: agent.name } })
      res.json({ ok: true })
    }),
  )

  /** Cria no Kanban de cada conta do escopo as etapas que faltam e mapeia no rascunho. */
  router.post(
    "/:id/stages/create-missing",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const cfg = cfgLib.normalizeDraft(agent.draftConfig)
      const userId = req.body?.userId || cfg.escopo.contas[0]
      const ctx = await store.validationContext(prisma, req.dataScope.orgId)
      if (!userId || !ctx.memberUserIds.includes(userId)) throw store.httpError(400, "VALIDATION", "Escolha uma conta da empresa.")
      // Quadros: as etapas vêm do quadro do funil (funil.quadroId) se ele for desta conta; senão do quadro padrão.
      const quadrosLib = require("../lib/crmQuadros")
      const qBoard = cfg.funil.quadroId ? await prisma.crmQuadro.findFirst({ where: { id: String(cfg.funil.quadroId), userId, arquivado: false } }) : null
      const existing = await prisma.crmKanbanStage.findMany({
        where: qBoard ? quadrosLib.boardStageWhere(qBoard) : quadrosLib.defaultBoardStageWhere(userId),
        orderBy: { sortOrder: "asc" },
      })
      const byName = new Map(existing.map((s) => [s.name.trim().toLowerCase(), s]))
      let order = existing.length ? Math.max(...existing.map((s) => s.sortOrder)) + 1 : 0
      const created = []
      for (const st of cfg.funil.estagios) {
        const wanted = String(st.etapaNome || st.nome).trim()
        let row = st.etapaId ? existing.find((s) => s.id === st.etapaId) : null
        if (!row) row = byName.get(wanted.toLowerCase())
        if (!row) {
          row = await prisma.crmKanbanStage.create({
            data: { userId, name: wanted, sortOrder: order++, ...(qBoard ? { quadroId: qBoard.id } : await quadrosLib.principalQuadroData(prisma, userId)) },
          })
          created.push(row.name)
        }
        st.etapaId = row.id
        st.etapaNome = row.name
      }
      const out = await store.saveDraft(prisma, { agentId: agent.id, organizationId: req.dataScope.orgId, config: cfg, actor: actorOf(req) })
      await store.audit(prisma, { organizationId: req.dataScope.orgId, agentId: agent.id, actor: actorOf(req), action: "criar_etapas", detail: { userId, created } })
      res.json({ created, agent: await agentPayload(out.agent) })
    }),
  )

  return router
}

module.exports = { createAgentsV2Router }

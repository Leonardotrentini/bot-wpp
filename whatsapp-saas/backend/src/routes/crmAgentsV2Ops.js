/**
 * Rotas operacionais dos agentes v2 (montadas dentro de /api/agents, antes de "/:id").
 *  - Simulador / replay / prévias (dono)                      — seção 13
 *  - Atividade, eventos, conversas do agente                  — seção 14
 *  - Catálogo (prévia e sincronização no RASCUNHO)            — seção 5
 *  - Sugestões do modo rascunho (aprovar/descartar)           — modo "rascunho"
 *  - Chat: painel do agente na conversa + controles + FUs     — seção 18 (dono e vendedores, só conversas do seu escopo)
 */

const { prisma } = require("../lib/prisma")
const { can } = require("../lib/adminPermissions")
const store = require("../lib/agents/store")
const cfgLib = require("../lib/agents/config")
const sim = require("../lib/agents/simulate")
const act = require("../lib/agents/activity")
const knowledge = require("../lib/agents/knowledge")
const alerts = require("../lib/agents/alerts")
const fu = require("../lib/agents/followup")
const { previewPrompt } = require("../lib/agents/prompt")

function makeDeps(io) {
  const evo = require("../lib/evolution")
  return { prisma, io, sendText: evo.sendText, sendMedia: evo.sendMedia, sendPresence: evo.sendPresence }
}

/** Conversas da conta do SDR Vesto v2 usam a mesma barra do Chat, com os controles do SDR. */
const sdrPanel = () => require("../lib/crmAiSdrChatPanel")
function sdrDeps(io) {
  const evo = require("../lib/evolution")
  return { ...makeDeps(io), sendWhatsAppAudio: evo.sendWhatsAppAudio }
}

async function scopedConversation(req, conversationId) {
  const conv = await prisma.crmConversation.findUnique({ where: { id: conversationId }, select: { id: true, userId: true, remoteJid: true } })
  const ids = req.dataScope?.userIds || [req.user?.sub]
  if (!conv || !ids.includes(conv.userId)) throw store.httpError(404, "NOT_FOUND", "Conversa não encontrada.")
  return conv
}

function register(router, { wrap, requireOrg, requireOwner, actorOf, io }) {
  const engine = () => require("../lib/agents/engine")

  // ───────── Simulador / replay / prévias ─────────
  router.post(
    "/:id/simulate",
    wrap(async (req, res) => {
      requireOwner(req)
      const out = await sim.simulate(prisma, { agentId: req.params.id, organizationId: req.dataScope.orgId, body: req.body || {}, actor: actorOf(req) })
      res.json(out)
    }),
  )

  router.post(
    "/:id/replay",
    wrap(async (req, res) => {
      requireOwner(req)
      const { conversationId, turnos, usarPublicada } = req.body || {}
      if (!conversationId) throw store.httpError(400, "VALIDATION", "Informe a conversa.")
      await scopedConversation(req, conversationId)
      const out = await sim.replay(prisma, { agentId: req.params.id, organizationId: req.dataScope.orgId, conversationId, turnos, usarPublicada, actor: actorOf(req) })
      res.json(out)
    }),
  )

  // Cenários salvos e métricas por versão
  require("../lib/agentScenarios").montarRotas(router, "/:id", {
    prisma,
    wrap,
    contexto: async (req) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      return { organizationId: req.dataScope.orgId, agentRef: agent.id, actor: actorOf(req), userIds: req.dataScope.userIds || [req.user.sub] }
    },
    conversa: scopedConversation,
  })

  router.get(
    "/:id/prompt-preview",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const config = await sim.resolveConfig(prisma, agent, { usarPublicada: req.query.publicada === "1" })
      const text = previewPrompt(config)
      res.json({ text, chars: text.length, tokensAprox: Math.round(text.length / 3.6) })
    }),
  )

  router.post(
    "/:id/alert-preview",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const config = req.body?.config ? cfgLib.normalizeConfig(req.body.config) : await sim.resolveConfig(prisma, agent)
      if (req.body?.gatilho) {
        const regra = alerts.previewRule(cfgLib.normalizeDraft(config), String(req.body.gatilho))
        if (!regra) return res.status(404).json({ error: "NOT_FOUND", message: "Regra não encontrada." })
        return res.json({ regra })
      }
      res.json({ text: alerts.previewAlert(config), destinatarios: alerts.recipientsFor(config, req.body?.tipo || "humano").map((d) => ({ nome: d.nome, telefone: d.telefone })) })
    }),
  )

  router.get(
    "/:id/followup-preview",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const config = await sim.resolveConfig(prisma, agent)
      const from = req.query.de ? new Date(String(req.query.de)) : new Date()
      res.json({ estagios: config.funil.estagios.map((s) => ({ key: s.key, nome: s.nome, toques: sim.forecastFollowUps(config, s.key, from) })) })
    }),
  )

  // ───────── Atividade ─────────
  router.get(
    "/:id/activity",
    wrap(async (req, res) => {
      requireOrg(req)
      res.json(await act.activity(prisma, { agentId: req.params.id, organizationId: req.dataScope.orgId, dias: req.query.dias }))
    }),
  )

  router.get(
    "/:id/events",
    wrap(async (req, res) => {
      requireOrg(req)
      res.json(await act.events(prisma, { agentId: req.params.id, organizationId: req.dataScope.orgId, type: req.query.type || null, conversationId: req.query.conversationId || null, cursor: req.query.cursor || null, take: req.query.take }))
    }),
  )

  router.get(
    "/:id/conversations",
    wrap(async (req, res) => {
      requireOrg(req)
      const items = await act.conversations(prisma, { agentId: req.params.id, organizationId: req.dataScope.orgId, filtro: req.query.filtro || "todas" })
      const ids = req.dataScope.isOwner ? null : new Set(req.dataScope.userIds || [])
      if (!ids) return res.json({ items })
      const allowed = await prisma.crmConversation.findMany({ where: { id: { in: items.map((i) => i.conversationId) }, userId: { in: [...ids] } }, select: { id: true } })
      const ok = new Set(allowed.map((a) => a.id))
      res.json({ items: items.filter((i) => ok.has(i.conversationId)) })
    }),
  )

  // ───────── Catálogo (sempre no rascunho) ─────────
  router.get(
    "/:id/catalog/preview",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const config = await sim.resolveConfig(prisma, agent)
      const slug = String(req.query.slug || config.conhecimento.catalogo.slug || "").trim()
      if (!slug) throw store.httpError(400, "VALIDATION", "Informe o slug do catálogo.")
      const fetched = await knowledge.fetchCatalog(slug)
      const merged = knowledge.mergeCatalog({ ...config, conhecimento: { ...config.conhecimento, catalogo: { ...config.conhecimento.catalogo, slug } } }, fetched)
      res.json({ catalogo: fetched.catalog, link: fetched.link, produtos: fetched.products.length, resumo: merged.resumo })
    }),
  )

  router.post(
    "/:id/catalog/sync",
    wrap(async (req, res) => {
      requireOwner(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const config = await sim.resolveConfig(prisma, agent)
      const slug = String(req.body?.slug || config.conhecimento.catalogo.slug || "").trim()
      if (!slug) throw store.httpError(400, "VALIDATION", "Informe o slug do catálogo.")
      const fetched = await knowledge.fetchCatalog(slug)
      const base = { ...config, conhecimento: { ...config.conhecimento, catalogo: { ...config.conhecimento.catalogo, slug } } }
      const merged = knowledge.mergeCatalog(base, fetched)
      const saved = await store.saveDraft(prisma, { agentId: agent.id, organizationId: req.dataScope.orgId, config: merged.config, actor: actorOf(req) })
      await store.audit(prisma, { organizationId: req.dataScope.orgId, agentId: agent.id, actor: actorOf(req), action: "catalogo_sync", detail: { slug, ...merged.resumo } })
      res.json({ ok: true, resumo: merged.resumo, link: fetched.link, draftUpdatedAt: saved.agent?.draftUpdatedAt, avisos: saved.warnings, aviso: "Atualizado no rascunho. Publique para valer no atendimento." })
    }),
  )

  // Documento (PDF/TXT) → texto para a base de conhecimento. Não grava nada: o painel põe no rascunho.
  router.post(
    "/:id/documents/extract",
    wrap(async (req, res) => {
      requireOwner(req)
      await store.getAgentForOrg(prisma, req.params.id, req.dataScope.orgId)
      const { parseKnowledgeUpload } = require("../lib/crmAiKnowledge")
      const out = await parseKnowledgeUpload(req.body || {}).catch((err) => {
        throw store.httpError(400, "DOC", err?.message || "Falha ao ler o documento.")
      })
      res.json({ nome: out.name, tipo: out.type, texto: out.contentText, chars: out.contentText.length })
    }),
  )

  // ───────── Sugestões do modo rascunho ─────────
  router.get(
    "/drafts/pending",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const where = { organizationId: orgId, status: "pending" }
      if (req.query.conversationId) where.conversationId = String(req.query.conversationId)
      if (!req.dataScope.isOwner) where.userId = { in: req.dataScope.userIds || [] }
      const items = await prisma.crmAiAgentDraftReply.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 })
      res.json({ items })
    }),
  )

  router.post(
    "/drafts/:draftId/approve",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const d = await prisma.crmAiAgentDraftReply.findFirst({ where: { id: req.params.draftId, organizationId: orgId } })
      if (!d) throw store.httpError(404, "NOT_FOUND", "Sugestão não encontrada.")
      await scopedConversation(req, d.conversationId)
      const text = typeof req.body?.text === "string" && req.body.text.trim() && req.body.text.trim() !== String(d.text).trim() ? req.body.text : null
      const out = await engine().approveDraft(sdrDeps(io), { draftId: d.id, organizationId: orgId, actor: actorOf(req), editedText: text })
      res.json(out)
    }),
  )

  router.post(
    "/drafts/:draftId/discard",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const d = await prisma.crmAiAgentDraftReply.findFirst({ where: { id: req.params.draftId, organizationId: orgId } })
      if (!d) throw store.httpError(404, "NOT_FOUND", "Sugestão não encontrada.")
      await scopedConversation(req, d.conversationId)
      res.json(await engine().discardDraft(makeDeps(io), { draftId: d.id, organizationId: orgId, actor: actorOf(req), reason: req.body?.motivo || null }))
    }),
  )

  // ───────── Chat (seção 18) ─────────
  router.get(
    "/conv/:conversationId/panel",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const conv = await scopedConversation(req, req.params.conversationId)
      if (sdrPanel().atende(conv)) return res.json(await sdrPanel().conversationPanel(prisma, { conversationId: conv.id }))
      res.json(await engine().conversationPanel(prisma, { conversationId: req.params.conversationId, organizationId: orgId }))
    }),
  )

  router.post(
    "/conv/:conversationId/control",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const conv = await scopedConversation(req, req.params.conversationId)
      const { action, hours, mode } = req.body || {}
      if (sdrPanel().atende(conv)) return res.json(await sdrPanel().control(sdrDeps(io), { conversationId: conv.id, action, hours, mode: mode ?? null, actor: actorOf(req) }))
      const st = await engine().controlConversation(makeDeps(io), { conversationId: req.params.conversationId, organizationId: orgId, action, hours, mode: mode ?? null, actor: actorOf(req) })
      await store.audit(prisma, { organizationId: orgId, agentId: st.agentId, actor: actorOf(req), action: `chat_${action}`, detail: { conversationId: req.params.conversationId, hours, mode } })
      res.json({ ok: true, state: st })
    }),
  )

  router.post(
    "/conv/:conversationId/stage",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      await scopedConversation(req, req.params.conversationId)
      const st = await prisma.crmAiAgentConvState.findFirst({ where: { conversationId: req.params.conversationId, organizationId: orgId } })
      if (!st) throw store.httpError(404, "NOT_FOUND", "Esta conversa não tem agente.")
      const hit = await store.loadPublished(prisma, st.agentId)
      const next = hit?.config.funil.estagios.find((s) => s.key === req.body?.estagio)
      if (!next) throw store.httpError(400, "VALIDATION", "Estágio inexistente.")
      const ops = require("../lib/agents/crmOps")
      const conv = await prisma.crmConversation.findUnique({ where: { id: req.params.conversationId } })
      const prev = hit.config.funil.estagios.find((s) => s.key === st.stageKey)
      await ops.applyStage(makeDeps(io), conv, { prev, next, agentId: hit.agent.id, motivo: `Mudado no Chat por ${actorOf(req)}` })
      await fu.cancelTouches(prisma, conv.id, "Estágio mudado no Chat.")
      const fresh = await prisma.crmAiAgentConvState.findUnique({ where: { conversationId: conv.id } })
      if (next.quemAtua === "agente" && !fresh.humanSince) await fu.scheduleNext(makeDeps(io), { conv, agent: hit.agent, config: hit.config, state: fresh })
      await store.audit(prisma, { organizationId: orgId, agentId: hit.agent.id, actor: actorOf(req), action: "chat_estagio", detail: { conversationId: conv.id, estagio: next.key } })
      res.json({ ok: true })
    }),
  )

  router.post(
    "/conv/:conversationId/followups/:deliveryId/cancel",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const conv = await scopedConversation(req, req.params.conversationId)
      if (sdrPanel().atende(conv)) return res.json(await sdrPanel().cancelFollowUp(sdrDeps(io), { conversationId: conv.id, deliveryId: req.params.deliveryId, actor: actorOf(req) }))
      const st = await prisma.crmAiAgentConvState.findFirst({ where: { conversationId: req.params.conversationId, organizationId: orgId } })
      if (!st) throw store.httpError(404, "NOT_FOUND", "Esta conversa não tem agente.")
      const row = await fu.cancelOne(prisma, { deliveryId: req.params.deliveryId, conversationId: req.params.conversationId, actor: actorOf(req) })
      if (!row) throw store.httpError(404, "NOT_FOUND", "Follow-up não encontrado ou já enviado.")
      await store.audit(prisma, { organizationId: orgId, agentId: st.agentId, actor: actorOf(req), action: "chat_cancelar_fu", detail: { conversationId: req.params.conversationId, deliveryId: row.id } })
      res.json({ ok: true })
    }),
  )

  router.post(
    "/conv/:conversationId/followups/:deliveryId/postpone",
    wrap(async (req, res) => {
      const orgId = requireOrg(req)
      const conv = await scopedConversation(req, req.params.conversationId)
      if (sdrPanel().atende(conv)) return res.json(await sdrPanel().postponeFollowUp(sdrDeps(io), { conversationId: conv.id, deliveryId: req.params.deliveryId, actor: actorOf(req) }))
      const st = await prisma.crmAiAgentConvState.findFirst({ where: { conversationId: req.params.conversationId, organizationId: orgId } })
      if (!st) throw store.httpError(404, "NOT_FOUND", "Esta conversa não tem agente.")
      const until = new Date(req.body?.ate || "")
      if (Number.isNaN(until.getTime()) || until < new Date()) throw store.httpError(400, "VALIDATION", "Data inválida.")
      const hit = await store.loadPublished(prisma, st.agentId)
      const row = await fu.postpone(prisma, { deliveryId: req.params.deliveryId, conversationId: req.params.conversationId, until, config: hit?.config })
      if (!row) throw store.httpError(404, "NOT_FOUND", "Follow-up não encontrado ou já enviado.")
      await store.audit(prisma, { organizationId: orgId, agentId: st.agentId, actor: actorOf(req), action: "chat_adiar_fu", detail: { conversationId: req.params.conversationId, deliveryId: row.id, para: row.scheduledAt } })
      res.json({ ok: true, scheduledAt: row.scheduledAt })
    }),
  )

  // ───────── Templates (seção 15): lista para todos; salvar como template só admin da plataforma ─────────
  router.get(
    "/templates/list",
    wrap(async (req, res) => {
      const rows = await prisma.crmAiAgentTemplate.findMany({ orderBy: { name: "asc" } }).catch(() => [])
      const builtin = Object.values(cfgLib.BUILTIN_TEMPLATES).map((t) => ({ key: t.key, name: t.name, niche: t.niche, description: t.description, origem: "sistema" }))
      const custom = rows.filter((r) => !cfgLib.BUILTIN_TEMPLATES[r.key]).map((r) => ({ key: r.key, name: r.name, niche: r.niche, description: r.description, origem: "biblioteca" }))
      res.json({ items: [...builtin, ...custom] })
    }),
  )

  router.post(
    "/templates/from/:id",
    wrap(async (req, res) => {
      const me = await prisma.user.findUnique({ where: { id: req.user.sub }, select: { role: true, staffLevel: true } })
      if (!can(me, "templates.manage")) throw store.httpError(403, "FORBIDDEN", "Só administradores da plataforma salvam templates.")
      const orgId = requireOrg(req)
      const agent = await store.getAgentForOrg(prisma, req.params.id, orgId)
      const key = String(req.body?.key || "").trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 40)
      if (!key || cfgLib.BUILTIN_TEMPLATES[key]) throw store.httpError(400, "VALIDATION", "Chave inválida (ou é de um template do sistema).")
      const cfg = cfgLib.stripForCopy(agent.draftConfig || (await store.publishedConfig(prisma, agent)) || {})
      const data = { name: String(req.body?.name || agent.name).slice(0, 80), niche: req.body?.niche || null, description: req.body?.description || null, config: cfg, updatedBy: actorOf(req) }
      const row = await prisma.crmAiAgentTemplate.upsert({ where: { key }, create: { key, ...data }, update: data })
      await store.audit(prisma, { organizationId: orgId, agentId: agent.id, actor: actorOf(req), action: "salvar_template", detail: { key } })
      res.json({ ok: true, key: row.key })
    }),
  )

  // ───────── Auditoria (dono) ─────────
  router.get(
    "/audit/list",
    wrap(async (req, res) => {
      requireOwner(req)
      const where = { organizationId: req.dataScope.orgId }
      if (req.query.agentId) where.agentId = String(req.query.agentId)
      if (req.query.channel) where.channel = String(req.query.channel)
      const items = await prisma.crmAiAgentAudit.findMany({ where, orderBy: { createdAt: "desc" }, take: 200 })
      res.json({ items })
    }),
  )
}

module.exports = { register, makeDeps }

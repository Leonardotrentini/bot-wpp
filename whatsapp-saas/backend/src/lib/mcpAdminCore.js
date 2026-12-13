/**
 * Núcleo das tools MCP admin (VESTO OFICIAL): gate de org, prévia/aplicação,
 * auditoria (AdminChangeLog) e desfazer.
 *
 * Contrato das tools de escrita:
 * - confirmar=false (padrão) → prévia { estado_atual, estado_proposto, diff, impacto } sem gravar nada.
 * - confirmar=true → aplica + grava AdminChangeLog (antes/depois sanitizados, sem mediaBase64).
 */

const { Prisma } = require("@prisma/client")
const { prisma } = require("./prisma")
const { assertVestoOrgAllowed } = require("./mcpInstagramEval")

const ACTOR = "claude-mcp"
const MEDIA_OMITTED_KEY = "mediaOmitida"
const HISTORY_DEFAULT_LIMIT = 30
const HISTORY_MAX_LIMIT = 200
const DIFF_MAX_ENTRIES = 120

class AdminError extends Error {
  constructor(message, extra = {}) {
    super(message)
    this.userFacing = true
    this.extra = extra
  }
}

function adminError(message, extra = {}) {
  return new AdminError(message, extra)
}

async function withAdminGate(userId, fn) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }
  try {
    return await fn({ userId: String(userId), orgId: gate.orgId })
  } catch (err) {
    if (err?.userFacing) return { erro: err.message, ...(err.extra || {}) }
    if (err?.code === "P2002") return { erro: "Já existe um registro com esse nome/chave." }
    console.error("[mcp-admin] erro:", err?.stack || err?.message || err)
    return { erro: "Falha interna ao executar a operação admin.", detalhe: String(err?.message || err).slice(0, 300) }
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)
}

/** Clona para JSON puro (Date → ISO) e troca mediaBase64 por { mediaOmitida: true }. */
function sanitizeSnapshot(value) {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map((v) => sanitizeSnapshot(v))
  if (typeof value === "bigint") return Number(value)
  if (!isPlainObject(value)) return value
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (k === "mediaBase64") {
      if (v) out[MEDIA_OMITTED_KEY] = true
      continue
    }
    if (v === undefined) continue
    out[k] = sanitizeSnapshot(v)
  }
  return out
}

function stableString(v) {
  return JSON.stringify(v === undefined ? null : v)
}

/** Lista de { campo, antes, depois } para chaves alteradas (deep em objetos; arrays por índice). */
function jsonDiff(antes, depois, prefix = "", out = []) {
  if (out.length >= DIFF_MAX_ENTRIES) return out
  const a = antes === undefined ? null : antes
  const b = depois === undefined ? null : depois
  if (stableString(a) === stableString(b)) return out

  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    for (const k of keys) {
      jsonDiff(a[k], b[k], prefix ? `${prefix}.${k}` : k, out)
      if (out.length >= DIFF_MAX_ENTRIES) break
    }
    return out
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length)
    for (let i = 0; i < len; i += 1) {
      jsonDiff(a[i], b[i], `${prefix}[${i}]`, out)
      if (out.length >= DIFF_MAX_ENTRIES) break
    }
    return out
  }
  out.push({ campo: prefix || "(raiz)", antes: a, depois: b })
  return out
}

async function previewOrApply({ confirmar, estadoAtual = null, estadoProposto = null, impacto = null, avisos = [], apply }) {
  const atual = sanitizeSnapshot(estadoAtual)
  const proposto = sanitizeSnapshot(estadoProposto)
  const avisosList = (avisos || []).filter(Boolean)
  if (!confirmar) {
    return {
      previa: true,
      confirmado: false,
      estado_atual: atual,
      estado_proposto: proposto,
      diff: jsonDiff(atual, proposto),
      impacto,
      ...(avisosList.length ? { avisos: avisosList } : {}),
      instrucao: "Nada foi alterado. Chame novamente com confirmar=true para aplicar.",
    }
  }
  const result = (await apply()) || {}
  return {
    previa: false,
    confirmado: true,
    ...(avisosList.length ? { avisos: avisosList } : {}),
    ...result,
  }
}

async function recordChange(db, { orgId, entidade, entidadeId = null, acao = null, antes = null, depois = null, undoOfId = null }) {
  const row = await (db || prisma).adminChangeLog.create({
    data: {
      orgId: String(orgId),
      actor: ACTOR,
      entidade: String(entidade),
      entidadeId: entidadeId ? String(entidadeId) : null,
      acao: acao ? String(acao) : null,
      antes: antes == null ? undefined : sanitizeSnapshot(antes),
      depois: depois == null ? undefined : sanitizeSnapshot(depois),
      undoOfId: undoOfId || null,
    },
  })
  return row.id
}

function parseDateArg(value) {
  if (!value) return null
  const raw = String(value).trim()
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00.000-03:00`) : new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

function formatLogRow(row, { detalhado = false } = {}) {
  const diff = jsonDiff(row.antes, row.depois)
  return {
    id: row.id,
    quando: row.createdAt.toISOString(),
    actor: row.actor,
    entidade: row.entidade,
    entidadeId: row.entidadeId,
    acao: row.acao,
    desfeito_em: row.undoneAt ? row.undoneAt.toISOString() : null,
    desfaz_alteracao: row.undoOfId || null,
    pode_desfazer: !row.undoneAt && row.acao !== "desfazer" && Boolean(UNDO_HANDLERS[row.entidade]),
    campos_alterados: diff.slice(0, 15).map((d) => d.campo),
    ...(detalhado ? { antes: row.antes, depois: row.depois } : {}),
  }
}

async function historicoAlteracoes(userId, args = {}) {
  return withAdminGate(userId, async ({ orgId }) => {
    const where = { orgId }
    if (args.entidade) where.entidade = String(args.entidade)
    if (args.entidade_id || args.entidadeId) where.entidadeId = String(args.entidade_id || args.entidadeId)
    const desde = parseDateArg(args.desde)
    if (args.desde && !desde) throw adminError("desde inválido (use YYYY-MM-DD ou ISO).")
    if (desde) where.createdAt = { gte: desde }
    const n = Number(args.limite)
    const take = Number.isFinite(n) && n > 0 ? Math.min(HISTORY_MAX_LIMIT, Math.floor(n)) : HISTORY_DEFAULT_LIMIT
    const rows = await prisma.adminChangeLog.findMany({ where, orderBy: { createdAt: "desc" }, take })
    const detalhado = Boolean(args.detalhado)
    return {
      total: rows.length,
      alteracoes: rows.map((r) => formatLogRow(r, { detalhado })),
    }
  })
}

// ------------------------------------------------------------------ undo

/** Reaplica mediaBase64 das ações atuais quando o snapshot só tem { mediaOmitida: true }. */
function restoreFlowActionsMedia(snapshotActions, currentActions, avisos) {
  const current = Array.isArray(currentActions) ? currentActions : []
  return (Array.isArray(snapshotActions) ? snapshotActions : []).map((action, idx) => {
    if (!isPlainObject(action) || !action[MEDIA_OMITTED_KEY]) return action
    const { [MEDIA_OMITTED_KEY]: _omit, ...rest } = action
    const sameIdx = current[idx]
    let source = null
    if (sameIdx?.mediaBase64 && sameIdx.mediaType === rest.mediaType) source = sameIdx
    if (!source) {
      source = current.find(
        (a) => a?.mediaBase64 && a.mediaType === rest.mediaType && (a.mediaName || "") === (rest.mediaName || ""),
      )
    }
    if (source) return { ...rest, mediaBase64: source.mediaBase64 }
    avisos.push(`Ação ${idx + 1}: mídia original não está mais disponível — restaurada sem mídia.`)
    return { ...rest, mediaType: "none", mediaBase64: null, mediaMime: null, mediaName: null }
  })
}

/** Reverte só as chaves que mudaram entre antes/depois (1 nível + customFields.custom), preservando o resto. */
function revertChangedKeys(current, antes, depois) {
  const out = isPlainObject(current) ? { ...current } : {}
  const a = isPlainObject(antes) ? antes : {}
  const d = isPlainObject(depois) ? depois : {}
  for (const k of new Set([...Object.keys(a), ...Object.keys(d)])) {
    if (stableString(a[k]) === stableString(d[k])) continue
    if (k === "custom" && (isPlainObject(a[k]) || isPlainObject(d[k]))) {
      out[k] = revertChangedKeys(out[k], a[k], d[k])
      continue
    }
    if (a[k] === undefined) delete out[k]
    else out[k] = a[k]
  }
  return out
}

function flowUsesId(flow, id) {
  const raw = JSON.stringify([flow.trigger, flow.conditions, flow.actions].map((v) => sanitizeSnapshot(v)))
  return raw.includes(`"${id}"`) || raw.includes(`\\"${id}\\"`)
}

async function assertOwned(db, model, id, userId, label) {
  const row = await db[model].findFirst({ where: { id: String(id), userId } })
  if (!row) throw adminError(`${label} não encontrado(a) (pode já ter sido removido).`)
  return row
}

const UNDO_HANDLERS = {
  flow: {
    async apply(db, log, { userId }) {
      const avisos = []
      const flow = await assertOwned(db, "crmFlow", log.entidadeId, userId, "Fluxo")
      if (log.acao === "criar" || log.acao === "duplicar") {
        await db.crmFlow.update({
          where: { id: flow.id },
          data: { deletedAt: new Date(), enabled: false, enabledAt: null },
        })
        return { resultado: "Fluxo criado foi excluído (soft-delete, pausado).", avisos }
      }
      if (log.acao === "excluir") {
        await db.crmFlow.update({ where: { id: flow.id }, data: { deletedAt: null, enabled: false, enabledAt: null } })
        avisos.push("Fluxo restaurado PAUSADO. Use ativar_fluxo para ligar. Envios cancelados na exclusão não voltam.")
        return { resultado: "Fluxo restaurado.", avisos }
      }
      const antes = isPlainObject(log.antes) ? log.antes : null
      if (!antes) throw adminError("Registro sem estado anterior — não é possível desfazer.")
      const data = {
        name: antes.name,
        trigger: antes.trigger,
        conditions: antes.conditions ?? [],
        actions: restoreFlowActionsMedia(antes.actions, flow.actions, avisos),
        cooldownPerContactHours: antes.cooldownPerContactHours ?? flow.cooldownPerContactHours,
        quietHours: antes.quietHours == null ? Prisma.DbNull : antes.quietHours,
        cancelIfHumanReplies: antes.cancelIfHumanReplies !== false,
      }
      // Desfazer nunca liga um fluxo (evita disparos); só mantém ou pausa.
      if (antes.enabled === false) {
        data.enabled = false
        data.enabledAt = null
      } else if (!flow.enabled) {
        avisos.push("O fluxo estava ativo antes, mas continua PAUSADO. Use ativar_fluxo se quiser religar.")
      }
      await db.crmFlow.update({ where: { id: flow.id }, data })
      return { resultado: "Fluxo restaurado para o estado anterior.", avisos }
    },
  },

  tag: {
    async apply(db, log, { userId }) {
      const avisos = []
      if (log.acao === "criar") {
        const tag = await assertOwned(db, "crmTag", log.entidadeId, userId, "Tag")
        const links = await db.crmContactTag.count({ where: { tagId: tag.id } })
        if (links > 0) throw adminError(`Tag já está em ${links} contato(s) — não vou apagar. Use excluir_tag.`)
        const flows = await db.crmFlow.findMany({ where: { userId, deletedAt: null } })
        const used = flows.filter((f) => flowUsesId(f, tag.id))
        if (used.length) throw adminError("Tag é usada em fluxo(s) — não vou apagar.", { fluxos: used.map((f) => f.name) })
        await db.crmTag.delete({ where: { id: tag.id } })
        return { resultado: "Tag criada foi removida.", avisos }
      }
      const antes = isPlainObject(log.antes) ? log.antes : null
      if (!antes) throw adminError("Registro sem estado anterior — não é possível desfazer.")
      if (log.acao === "excluir") {
        const exists = await db.crmTag.findFirst({ where: { userId, name: { equals: antes.name, mode: "insensitive" } } })
        if (exists) throw adminError(`Já existe uma tag "${exists.name}" — renomeie antes de restaurar.`)
        await db.crmTag.create({ data: { id: antes.id, userId, name: antes.name, color: antes.color || "#22c55e" } })
        const ids = Array.isArray(antes.contactIds) ? antes.contactIds : []
        if (ids.length) {
          const valid = await db.crmContact.findMany({ where: { id: { in: ids }, userId }, select: { id: true } })
          await db.crmContactTag.createMany({
            data: valid.map((c) => ({ contactId: c.id, tagId: antes.id })),
            skipDuplicates: true,
          })
          if (antes.contactIdsTruncado) avisos.push("Lista de contatos estava truncada no log — parte dos vínculos não voltou.")
        }
        return { resultado: `Tag restaurada com ${ids.length} vínculo(s).`, avisos }
      }
      const tag = await assertOwned(db, "crmTag", log.entidadeId, userId, "Tag")
      await db.crmTag.update({ where: { id: tag.id }, data: { name: antes.name, color: antes.color || tag.color } })
      return { resultado: "Tag restaurada.", avisos }
    },
  },

  stage: {
    async apply(db, log, { userId }) {
      const avisos = []
      if (log.acao === "criar") {
        const stage = await assertOwned(db, "crmKanbanStage", log.entidadeId, userId, "Etapa")
        const convs = await db.crmConversation.count({ where: { kanbanStageId: stage.id } })
        if (convs > 0) throw adminError(`Etapa tem ${convs} contato(s) — mova-os antes (excluir_etapa).`)
        const flows = await db.crmFlow.findMany({ where: { userId, deletedAt: null } })
        const used = flows.filter((f) => flowUsesId(f, stage.id))
        if (used.length) throw adminError("Etapa é usada em fluxo(s) — não vou apagar.", { fluxos: used.map((f) => f.name) })
        await db.crmKanbanStage.delete({ where: { id: stage.id } })
        return { resultado: "Etapa criada foi removida.", avisos }
      }
      const antes = isPlainObject(log.antes) ? log.antes : null
      if (!antes) throw adminError("Registro sem estado anterior — não é possível desfazer.")
      if (log.acao === "excluir") {
        const exists = await db.crmKanbanStage.findFirst({ where: { id: antes.id } })
        if (exists) throw adminError("Etapa já existe.")
        await db.crmKanbanStage.create({
          data: {
            id: antes.id,
            userId,
            name: antes.name,
            color: antes.color || "#64748b",
            sortOrder: Number(antes.sortOrder) || 0,
            isDefault: Boolean(antes.isDefault),
            // Quadros: volta para o mesmo quadro, se ele ainda existir (senão, quadro padrão).
            ...(antes.quadroId && (await db.crmQuadro.findFirst({ where: { id: antes.quadroId, userId } })) ? { quadroId: antes.quadroId } : {}),
          },
        })
        const ids = Array.isArray(antes.conversationIds) ? antes.conversationIds : []
        let moved = 0
        if (ids.length) {
          const res = await db.crmConversation.updateMany({
            where: { id: { in: ids }, userId },
            data: { kanbanStageId: antes.id },
          })
          moved = res.count
        }
        avisos.push("Vínculo com etiqueta WhatsApp (se havia) não volta — rode sincronizar_etiquetas.")
        return { resultado: `Etapa restaurada; ${moved} contato(s) voltaram para ela.`, avisos }
      }
      const stage = await assertOwned(db, "crmKanbanStage", log.entidadeId, userId, "Etapa")
      await db.crmKanbanStage.update({
        where: { id: stage.id },
        data: { name: antes.name, color: antes.color || stage.color },
      })
      return { resultado: "Etapa restaurada.", avisos }
    },
  },

  stageOrder: {
    async apply(db, log, { userId }) {
      const ordem = Array.isArray(log.antes?.ordem) ? log.antes.ordem : []
      if (!ordem.length) throw adminError("Registro sem ordem anterior.")
      for (const row of ordem) {
        await db.crmKanbanStage.updateMany({ where: { id: row.id, userId }, data: { sortOrder: Number(row.sortOrder) || 0 } })
      }
      return { resultado: "Ordem das etapas restaurada.", avisos: [] }
    },
  },

  quickReply: {
    async apply(db, log, { userId }) {
      const avisos = []
      if (log.acao === "criar") {
        const qr = await assertOwned(db, "crmQuickReply", log.entidadeId, userId, "Atalho")
        await db.crmQuickReply.delete({ where: { id: qr.id } })
        return { resultado: "Atalho criado foi removido.", avisos }
      }
      const antes = isPlainObject(log.antes) ? log.antes : null
      if (!antes) throw adminError("Registro sem estado anterior.")
      const base = {
        shortcut: antes.shortcut,
        title: antes.title ?? null,
        body: antes.body ?? "",
      }
      if (log.acao === "excluir") {
        const lostMedia = antes[MEDIA_OMITTED_KEY] || (antes.mediaType && antes.mediaType !== "none")
        if (lostMedia) avisos.push("A mídia do atalho não é guardada no log — restaurado só com texto.")
        await db.crmQuickReply.create({ data: { id: antes.id, userId, ...base, mediaType: "none" } })
        return { resultado: "Atalho restaurado.", avisos }
      }
      const qr = await assertOwned(db, "crmQuickReply", log.entidadeId, userId, "Atalho")
      await db.crmQuickReply.update({ where: { id: qr.id }, data: base })
      return { resultado: "Atalho restaurado.", avisos }
    },
  },

  customField: {
    async apply(db, log, { userId }) {
      if (log.acao === "criar") {
        const def = await assertOwned(db, "crmCustomFieldDef", log.entidadeId, userId, "Campo")
        await db.crmCustomFieldDef.delete({ where: { id: def.id } })
        return { resultado: "Campo criado foi removido (valores nos contatos permanecem).", avisos: [] }
      }
      const antes = isPlainObject(log.antes) ? log.antes : null
      if (!antes) throw adminError("Registro sem estado anterior.")
      const data = { name: antes.name, key: antes.key, tipo: antes.tipo || "text", options: antes.options ?? undefined }
      if (log.acao === "excluir") {
        await db.crmCustomFieldDef.create({ data: { id: antes.id, userId, orgId: antes.orgId || null, ...data } })
      } else {
        const def = await assertOwned(db, "crmCustomFieldDef", log.entidadeId, userId, "Campo")
        await db.crmCustomFieldDef.update({ where: { id: def.id }, data })
      }
      return { resultado: "Campo restaurado.", avisos: [] }
    },
  },

  contact: {
    async apply(db, log, { userId }) {
      const contact = await assertOwned(db, "crmContact", log.entidadeId, userId, "Contato")
      const antes = isPlainObject(log.antes) ? log.antes : {}
      const depois = isPlainObject(log.depois) ? log.depois : {}
      const data = {}
      if (stableString(antes.name) !== stableString(depois.name)) data.name = antes.name ?? null
      if (stableString(antes.notes) !== stableString(depois.notes)) data.notes = antes.notes ?? null
      if (stableString(antes.customFields) !== stableString(depois.customFields)) {
        data.customFields = revertChangedKeys(contact.customFields, antes.customFields, depois.customFields)
      }
      if (!Object.keys(data).length) return { resultado: "Nada a restaurar.", avisos: [] }
      await db.crmContact.update({ where: { id: contact.id }, data })
      return { resultado: "Contato restaurado (só os campos alterados nesta operação).", avisos: [] }
    },
  },

  reminder: {
    async apply(db, log, { userId }) {
      const reminder = await assertOwned(db, "crmContactReminder", log.entidadeId, userId, "Lembrete")
      if (log.acao === "criar") {
        await db.crmContactReminder.update({ where: { id: reminder.id }, data: { status: "cancelled" } })
        return { resultado: "Lembrete criado foi cancelado.", avisos: [] }
      }
      const antes = isPlainObject(log.antes) ? log.antes : null
      if (!antes) throw adminError("Registro sem estado anterior.")
      await db.crmContactReminder.update({
        where: { id: reminder.id },
        data: {
          note: antes.note ?? null,
          scheduledAt: antes.scheduledAt ? new Date(antes.scheduledAt) : reminder.scheduledAt,
          status: antes.status || "pending",
          kind: antes.kind || "reminder",
          durationMinutes: antes.durationMinutes ?? null,
          triggeredAt: antes.triggeredAt ? new Date(antes.triggeredAt) : null,
          dismissedAt: antes.dismissedAt ? new Date(antes.dismissedAt) : null,
        },
      })
      return { resultado: "Lembrete restaurado.", avisos: [] }
    },
  },

  tagBatch: {
    async apply(db, log, { userId }) {
      const tagId = log.entidadeId
      const tag = await db.crmTag.findFirst({ where: { id: tagId, userId } })
      if (!tag) throw adminError("Tag não existe mais.")
      if (log.acao === "aplicar_lote") {
        const ids = Array.isArray(log.depois?.contactIds) ? log.depois.contactIds : []
        const res = await db.crmContactTag.deleteMany({ where: { tagId, contactId: { in: ids } } })
        return { resultado: `Tag removida de ${res.count} contato(s) que a receberam no lote.`, avisos: [] }
      }
      if (log.acao === "remover_lote") {
        const ids = Array.isArray(log.antes?.contactIds) ? log.antes.contactIds : []
        const valid = await db.crmContact.findMany({ where: { id: { in: ids }, userId }, select: { id: true } })
        const res = await db.crmContactTag.createMany({
          data: valid.map((c) => ({ contactId: c.id, tagId })),
          skipDuplicates: true,
        })
        return { resultado: `Tag devolvida a ${res.count} contato(s).`, avisos: [] }
      }
      throw adminError("Ação de lote desconhecida.")
    },
  },

  stageBatch: {
    async apply(db, log, { userId }) {
      const moves = Array.isArray(log.antes?.moves) ? log.antes.moves : []
      if (!moves.length) throw adminError("Registro sem movimentos anteriores.")
      const stageIds = [...new Set(moves.map((m) => m.stageId).filter(Boolean))]
      const existing = new Set(
        (await db.crmKanbanStage.findMany({ where: { id: { in: stageIds }, userId }, select: { id: true } })).map((s) => s.id),
      )
      const groups = new Map()
      const avisos = []
      for (const m of moves) {
        const target = m.stageId && existing.has(m.stageId) ? m.stageId : null
        if (m.stageId && !target) avisos.push(`Etapa ${m.stageId} não existe mais — contato ficou sem etapa.`)
        const key = target || "__null__"
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(m.conversationId)
      }
      let total = 0
      for (const [key, ids] of groups) {
        const res = await db.crmConversation.updateMany({
          where: { id: { in: ids }, userId },
          data: { kanbanStageId: key === "__null__" ? null : key },
        })
        total += res.count
      }
      return { resultado: `${total} contato(s) voltaram para a etapa anterior.`, avisos: [...new Set(avisos)].slice(0, 10) }
    },
  },

  labelLink: {
    async apply(db, log, { userId }) {
      const antes = isPlainObject(log.antes) ? log.antes : null
      const depois = isPlainObject(log.depois) ? log.depois : null
      if (depois?.id) {
        await db.crmWhatsappLabelLink.deleteMany({ where: { id: depois.id, userId } })
      }
      if (antes?.id) {
        const { id, createdAt, updatedAt, lastSyncedAt, realocados: _r, ...rest } = antes
        await db.crmWhatsappLabelLink.deleteMany({
          where: {
            connectionId: rest.connectionId,
            OR: [{ waLabelId: rest.waLabelId }, { kind: rest.kind, crmRefKey: rest.crmRefKey }],
          },
        })
        await db.crmWhatsappLabelLink.create({ data: { id, ...rest, userId } })
      }
      const realocado = Array.isArray(log.antes?.realocados) ? log.antes.realocados : []
      for (const link of realocado) {
        const { id, createdAt, updatedAt, lastSyncedAt, ...rest } = link
        const clash = await db.crmWhatsappLabelLink.findFirst({
          where: {
            connectionId: rest.connectionId,
            OR: [{ waLabelId: rest.waLabelId }, { kind: rest.kind, crmRefKey: rest.crmRefKey }],
          },
        })
        if (!clash) await db.crmWhatsappLabelLink.create({ data: { id, ...rest, userId } })
      }
      return { resultado: "Vínculo de etiqueta restaurado.", avisos: [] }
    },
  },
}

function registerUndoHandler(entidade, handler) {
  if (!entidade || typeof handler?.apply !== "function") return
  UNDO_HANDLERS[String(entidade)] = handler
}

async function desfazerAlteracao(userId, args = {}) {
  return withAdminGate(userId, async (ctx) => {
    const changeId = String(args.changeId || args.change_id || args.id || "").trim()
    if (!changeId) throw adminError("Informe change_id (veja historico_alteracoes).")
    const log = await prisma.adminChangeLog.findFirst({ where: { id: changeId, orgId: ctx.orgId } })
    if (!log) throw adminError("Alteração não encontrada.")
    if (log.undoneAt) throw adminError(`Esta alteração já foi desfeita em ${log.undoneAt.toISOString()}.`)
    if (log.acao === "desfazer") throw adminError("Não é possível desfazer um 'desfazer'. Refaça a operação original.")
    const handler = UNDO_HANDLERS[log.entidade]
    if (!handler) {
      throw adminError(`Desfazer não é suportado para "${log.entidade}" (ex.: vendas/CAPI, mesclar tags, sync de etiquetas).`)
    }

    const avisos = []
    if (log.entidadeId) {
      const later = await prisma.adminChangeLog.count({
        where: {
          orgId: ctx.orgId,
          entidadeId: log.entidadeId,
          createdAt: { gt: log.createdAt },
          undoneAt: null,
          acao: { not: "desfazer" },
        },
      })
      if (later > 0) avisos.push(`Há ${later} alteração(ões) posterior(es) nesta mesma entidade — desfazer pode sobrescrevê-las.`)
    }

    if (!Boolean(args.confirmar)) {
      return {
        previa: true,
        confirmado: false,
        alteracao: formatLogRow(log, { detalhado: true }),
        estado_proposto:
          log.acao === "criar" || log.acao === "duplicar"
            ? "remover/soft-delete o que foi criado"
            : log.acao === "excluir"
              ? "restaurar o registro excluído"
              : log.antes,
        ...(avisos.length ? { avisos } : {}),
        instrucao: "Nada foi alterado. Chame novamente com confirmar=true para desfazer.",
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const out = await handler.apply(tx, log, ctx)
      await tx.adminChangeLog.update({ where: { id: log.id }, data: { undoneAt: new Date() } })
      const newId = await recordChange(tx, {
        orgId: ctx.orgId,
        entidade: log.entidade,
        entidadeId: log.entidadeId,
        acao: "desfazer",
        antes: log.depois,
        depois: log.antes,
        undoOfId: log.id,
      })
      return { ...out, changeId: newId }
    })
    return {
      previa: false,
      confirmado: true,
      desfeito: log.id,
      changeId: result.changeId,
      resultado: result.resultado,
      avisos: [...avisos, ...(result.avisos || [])],
    }
  })
}

module.exports = {
  ACTOR,
  MEDIA_OMITTED_KEY,
  AdminError,
  adminError,
  withAdminGate,
  previewOrApply,
  recordChange,
  historicoAlteracoes,
  desfazerAlteracao,
  registerUndoHandler,
  sanitizeSnapshot,
  jsonDiff,
  parseDateArg,
  isPlainObject,
  restoreFlowActionsMedia,
}

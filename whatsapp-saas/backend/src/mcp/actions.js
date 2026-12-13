/**
 * Tools MCP de ação (envio, agendamento, tags, etapas, lembretes, notas).
 * Sempre filtradas pelo userId do token OAuth.
 */

const { randomUUID } = require("crypto")
const { prisma } = require("../lib/prisma")
const {
  CONVERSATION_INCLUDE,
  emitCrmEvent,
  formatContactRow,
  formatConversationRow,
} = require("../lib/crmCore")
const { logContactActivity } = require("../lib/crmContactActivity")
const { createContactReminder } = require("../lib/crmContactReminders")
const {
  notifyTagAddedForContact,
  onTagRemoved,
  onStageChange,
} = require("../lib/crmFlows")
const { isQualifiedTagName } = require("../lib/crmDefaults")
const { trackMetaForContactTag } = require("../lib/metaConversions")
const {
  sendCrmTextMessage,
  clampToSendWindow,
} = require("../lib/mcpScheduledSend")
const {
  previewContactImport,
  commitContactImport,
  listImportBatches,
  undoImportBatch,
  MAX_ROWS_MCP,
} = require("../lib/crmContactImport")
const {
  previewArchive,
  commitArchive,
  previewUnarchive,
  commitUnarchive,
  MAX_ARCHIVE_BATCH,
} = require("../lib/crmContactArchive")
const { findConversationByIdOrPhone, resolveTagId, resolveStageId } = require("./tools")
const { getMcpCrmDeps } = require("./deps")

const MAX_SCHEDULE_BATCH = 50

function contactPreview(convo) {
  const contact = formatContactRow(convo.contact)
  return {
    conversationId: convo.id,
    nome: contact?.name || contact?.phone || "Sem nome",
    telefone: contact?.phone || null,
  }
}

async function resolveTarget(userId, args) {
  const convo = await findConversationByIdOrPhone(userId, {
    conversationId: args.conversation_id || args.conversationId,
    telefone: args.telefone,
  })
  if (!convo) return { erro: "Conversa não encontrada para o id/telefone informado." }
  return { convo }
}

async function enviarMensagem(userId, args = {}) {
  const text = String(args.texto || "").trim()
  if (!text) return { erro: "Informe o texto da mensagem." }
  if (!args.conversation_id && !args.telefone && !args.conversationId) {
    return { erro: "Informe conversation_id ou telefone." }
  }

  const resolved = await resolveTarget(userId, args)
  if (resolved.erro) return resolved
  const { convo } = resolved
  const previa = { ...contactPreview(convo), texto: text }

  if (!args.confirmar) {
    return {
      previa: true,
      ...previa,
      aviso: "Prévia apenas. Chame de novo com confirmar=true para enviar.",
    }
  }

  const deps = getMcpCrmDeps()
  const result = await sendCrmTextMessage(deps, {
    userId,
    conversationId: convo.id,
    body: text,
    source: "mcp",
  })

  if (!result.ok) {
    return {
      enviado: false,
      ...previa,
      erro: result.error,
      canceled: Boolean(result.canceled),
      nextWindowAt: result.nextWindowAt || null,
    }
  }

  return {
    enviado: true,
    ...previa,
    messageId: result.message?.id || null,
    ackOk: result.ackOk !== false,
  }
}

async function agendarMensagens(userId, args = {}) {
  const itens = Array.isArray(args.itens) ? args.itens : []
  if (!itens.length) return { erro: "Informe itens: [{ conversation_id|telefone, texto, enviar_em }]." }
  if (itens.length > MAX_SCHEDULE_BATCH) {
    return { erro: `Máximo de ${MAX_SCHEDULE_BATCH} contatos por chamada.` }
  }

  const previas = []
  const erros = []

  for (let i = 0; i < itens.length; i += 1) {
    const item = itens[i] || {}
    const text = String(item.texto || "").trim()
    if (!text) {
      erros.push({ indice: i, erro: "Texto vazio." })
      continue
    }
    if (!item.conversation_id && !item.telefone && !item.conversationId) {
      erros.push({ indice: i, erro: "Informe conversation_id ou telefone." })
      continue
    }
    const whenRaw = item.enviar_em || item.enviarEm || item.sendAt
    const when = whenRaw ? new Date(whenRaw) : null
    if (!when || Number.isNaN(when.getTime())) {
      erros.push({ indice: i, erro: "enviar_em inválido (use ISO)." })
      continue
    }
    const resolved = await resolveTarget(userId, item)
    if (resolved.erro) {
      erros.push({ indice: i, erro: resolved.erro })
      continue
    }
    const sendAt = clampToSendWindow(when)
    previas.push({
      indice: i,
      ...contactPreview(resolved.convo),
      texto: text,
      enviar_em: sendAt.toISOString(),
      enviado_em_ajustado: sendAt.getTime() !== when.getTime(),
    })
  }

  if (!args.confirmar) {
    return {
      previa: true,
      total: previas.length,
      contatos: previas,
      erros,
      aviso: "Prévia apenas. Chame de novo com confirmar=true para agendar.",
    }
  }

  if (!previas.length) {
    return { agendado: false, batchId: null, erros, aviso: "Nenhum item válido para agendar." }
  }

  const batchId = randomUUID()
  const created = []
  for (const p of previas) {
    const row = await prisma.scheduledMessage.create({
      data: {
        userId,
        conversationId: p.conversationId,
        body: p.texto,
        sendAt: new Date(p.enviar_em),
        status: "pending",
        createdBy: "claude",
        batchId,
      },
    })
    created.push({
      id: row.id,
      conversationId: row.conversationId,
      nome: p.nome,
      telefone: p.telefone,
      texto: row.body,
      enviar_em: row.sendAt.toISOString(),
      status: row.status,
    })
  }

  return {
    agendado: true,
    batchId,
    total: created.length,
    agendamentos: created,
    erros,
  }
}

async function listarAgendamentos(userId, args = {}) {
  const where = { userId }
  if (args.status) where.status = String(args.status)
  if (args.batchId || args.batch_id) where.batchId = String(args.batchId || args.batch_id)

  const rows = await prisma.scheduledMessage.findMany({
    where,
    orderBy: [{ sendAt: "asc" }, { createdAt: "desc" }],
    take: 100,
  })

  const convoIds = [...new Set(rows.map((r) => r.conversationId))]
  const convos = convoIds.length
    ? await prisma.crmConversation.findMany({
        where: { userId, id: { in: convoIds } },
        include: { contact: true, kanbanStage: true },
      })
    : []
  const byId = new Map(convos.map((c) => [c.id, c]))

  return {
    total: rows.length,
    agendamentos: rows.map((r) => {
      const c = byId.get(r.conversationId)
      const contact = c ? formatContactRow(c.contact) : null
      return {
        id: r.id,
        batchId: r.batchId,
        conversationId: r.conversationId,
        nome: contact?.name || contact?.phone || null,
        telefone: contact?.phone || null,
        texto: r.body,
        enviar_em: r.sendAt.toISOString(),
        status: r.status,
        error: r.error,
        sentAt: r.sentAt ? r.sentAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        createdBy: r.createdBy,
      }
    }),
  }
}

async function cancelarAgendamento(userId, args = {}) {
  const id = args.id ? String(args.id) : null
  const batchId = args.batchId || args.batch_id ? String(args.batchId || args.batch_id) : null
  if (!id && !batchId) return { erro: "Informe id ou batchId." }

  const where = {
    userId,
    status: "pending",
    ...(id ? { id } : { batchId }),
  }

  const result = await prisma.scheduledMessage.updateMany({
    where,
    data: { status: "canceled", error: "Cancelado via MCP." },
  })

  return {
    cancelados: result.count,
    id: id || null,
    batchId: batchId || null,
  }
}

async function adicionarTag(userId, args = {}) {
  const tagName = String(args.tag || "").trim()
  if (!tagName) return { erro: "Informe a tag." }
  const resolved = await resolveTarget(userId, args)
  if (resolved.erro) return resolved
  const { convo } = resolved
  if (!convo.contactId) return { erro: "Conversa sem contato." }

  const tag = await resolveTagId(userId, tagName)
  if (!tag) return { erro: `Tag não encontrada: ${tagName}` }

  let created = false
  try {
    await prisma.crmContactTag.create({
      data: { contactId: convo.contactId, tagId: tag.id },
    })
    created = true
  } catch (err) {
    if (err?.code !== "P2002") throw err
  }

  if (created) {
    const deps = getMcpCrmDeps()
    logContactActivity(prisma, {
      userId,
      contactId: convo.contactId,
      type: "tag_added",
      payload: { tagId: tag.id, tagName: tag.name, source: "mcp" },
    }).catch(() => {})

    notifyTagAddedForContact(deps, { userId, contactId: convo.contactId, tagId: tag.id }).catch((err) =>
      console.warn("[mcp] tag_added flow:", err?.message || err),
    )

    if (isQualifiedTagName(tag.name)) {
      const contact = await prisma.crmContact.findUnique({
        where: { id: convo.contactId },
        include: { tags: { include: { tag: true } } },
      })
      trackMetaForContactTag(prisma, { userId, contact, tagName: tag.name }).catch(() => {})
    }

    const updated = await prisma.crmConversation.findFirst({
      where: { id: convo.id },
      include: CONVERSATION_INCLUDE,
    })
    emitCrmEvent(deps.io, userId, "crm:conversation", {
      conversation: formatConversationRow(updated),
    })
  }

  return {
    ok: true,
    adicionada: created,
    tag: tag.name,
    ...contactPreview(convo),
  }
}

async function removerTag(userId, args = {}) {
  const tagName = String(args.tag || "").trim()
  if (!tagName) return { erro: "Informe a tag." }
  const resolved = await resolveTarget(userId, args)
  if (resolved.erro) return resolved
  const { convo } = resolved
  if (!convo.contactId) return { erro: "Conversa sem contato." }

  const tag = await resolveTagId(userId, tagName)
  if (!tag) return { erro: `Tag não encontrada: ${tagName}` }

  const deleted = await prisma.crmContactTag.deleteMany({
    where: { contactId: convo.contactId, tagId: tag.id },
  })

  if (deleted.count > 0) {
    const deps = getMcpCrmDeps()
    logContactActivity(prisma, {
      userId,
      contactId: convo.contactId,
      type: "tag_removed",
      payload: { tagId: tag.id, tagName: tag.name, source: "mcp" },
    }).catch(() => {})

    onTagRemoved(deps, { conversation: convo, tagId: tag.id }).catch(() => {})

    const updated = await prisma.crmConversation.findFirst({
      where: { id: convo.id },
      include: CONVERSATION_INCLUDE,
    })
    emitCrmEvent(deps.io, userId, "crm:conversation", {
      conversation: formatConversationRow(updated),
    })
  }

  return {
    ok: true,
    removida: deleted.count > 0,
    tag: tag.name,
    ...contactPreview(convo),
  }
}

async function moverEtapa(userId, args = {}, opts = {}) {
  const etapaName = String(args.etapa || "").trim()
  const etapaId = String(args.etapa_id || "").trim()
  if (!etapaName && !etapaId) return { erro: "Informe a etapa." }
  const resolved = await resolveTarget(userId, args)
  if (resolved.erro) return resolved
  const { convo } = resolved

  const stage = etapaId
    ? await prisma.crmKanbanStage.findFirst({ where: { id: etapaId, userId }, select: { id: true, name: true } })
    : await resolveStageId(userId, etapaName, args.quadro)
  if (!stage) return { erro: `Etapa não encontrada: ${etapaId || etapaName}${args.quadro ? ` no quadro ${args.quadro}` : ""}` }

  const previousStageId = convo.kanbanStageId || null
  if (previousStageId === stage.id) {
    return { ok: true, inalterada: true, etapa: stage.name, ...contactPreview(convo) }
  }

  const updated = await prisma.crmConversation.update({
    where: { id: convo.id },
    data: { kanbanStageId: stage.id },
    include: CONVERSATION_INCLUDE,
  })

  const deps = getMcpCrmDeps()
  logContactActivity(prisma, {
    userId,
    contactId: convo.contactId,
    type: "stage_changed",
    payload: { stageId: stage.id, stageName: stage.name, previousStageId, source: opts.source || "mcp" },
  }).catch(() => {})

  onStageChange(deps, {
    conversation: updated,
    stageId: stage.id,
    previousStageId,
    cancelBrokenConditions: true,
  }).catch((err) => console.warn("[mcp] stage_change:", err?.message || err))

  emitCrmEvent(deps.io, userId, "crm:conversation", {
    conversation: formatConversationRow(updated),
  })

  return {
    ok: true,
    etapa: stage.name,
    etapaId: stage.id,
    ...contactPreview(convo),
  }
}

async function criarLembrete(userId, args = {}) {
  const whenRaw = args.quando || args.quando_iso || args.scheduledAt
  const note = String(args.nota || args.note || "").trim()
  if (!whenRaw) return { erro: "Informe quando (ISO)." }
  const resolved = await resolveTarget(userId, args)
  if (resolved.erro) return resolved
  const { convo } = resolved
  if (!convo.contactId) return { erro: "Conversa sem contato." }

  const deps = getMcpCrmDeps()
  const result = await createContactReminder(prisma, deps.io, {
    userId,
    contactId: convo.contactId,
    scheduledAt: whenRaw,
    note: note || null,
  })

  if (result.error) {
    return { erro: result.message || result.error }
  }

  return {
    ok: true,
    lembrete: result.reminder,
    ...contactPreview(convo),
  }
}

async function anotarNoContato(userId, args = {}) {
  const nota = String(args.nota || args.note || "").trim()
  if (!nota) return { erro: "Informe a nota." }
  const resolved = await resolveTarget(userId, args)
  if (resolved.erro) return resolved
  const { convo } = resolved
  if (!convo.contactId) return { erro: "Conversa sem contato." }

  const contact = await prisma.crmContact.findFirst({
    where: { id: convo.contactId, userId },
  })
  if (!contact) return { erro: "Contato não encontrado." }

  const prev = contact.notes ? String(contact.notes) : ""
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ")
  const line = `[Claude ${stamp}] ${nota}`
  const next = prev ? `${prev}\n${line}` : line

  const updated = await prisma.crmContact.update({
    where: { id: contact.id },
    data: { notes: next.slice(0, 4000) },
    include: { tags: { include: { tag: true } } },
  })

  const deps = getMcpCrmDeps()
  logContactActivity(prisma, {
    userId,
    contactId: contact.id,
    type: "notes_updated",
    payload: { source: "mcp", append: nota.slice(0, 200) },
  }).catch(() => {})

  const convoUpdated = await prisma.crmConversation.findFirst({
    where: { id: convo.id },
    include: CONVERSATION_INCLUDE,
  })
  emitCrmEvent(deps.io, userId, "crm:conversation", {
    conversation: formatConversationRow(convoUpdated),
  })

  return {
    ok: true,
    notes: updated.notes,
    ...contactPreview(convo),
  }
}

async function importarContatos(userId, args = {}) {
  const linhas = Array.isArray(args.linhas) ? args.linhas : Array.isArray(args.rows) ? args.rows : []
  if (!linhas.length) return { erro: "Informe linhas: [{ telefone, nome?, tags?, etapa?, origem?, observacao?, extras? }]." }
  if (linhas.length > MAX_ROWS_MCP) {
    return { erro: `Máximo de ${MAX_ROWS_MCP} linhas por chamada MCP.` }
  }

  const opts = {
    maxRows: MAX_ROWS_MCP,
    tagLote: args.tag_lote || args.tagLote || null,
    etapaPadrao: args.etapa_padrao || args.etapaPadrao || null,
    fileName: args.arquivo || args.fileName || "mcp-import",
    createdBy: "claude",
  }

  if (!args.confirmar) {
    const previa = await previewContactImport(userId, linhas, opts)
    if (previa.erro) return previa
    const { _classified, ...pub } = previa
    return pub
  }

  return commitContactImport(userId, linhas, opts)
}

async function listarImportacoes(userId, args = {}) {
  return listImportBatches(userId, { limit: args.limite || args.limit || 30 })
}

async function desfazerImportacao(userId, args = {}) {
  const batchId = args.batchId || args.batch_id || args.id
  if (!batchId) return { erro: "Informe batchId." }
  return undoImportBatch(userId, batchId)
}

async function arquivarContatos(userId, args = {}) {
  const filtro = args.filtro && typeof args.filtro === "object" ? args.filtro : {
    sem_mensagens: args.sem_mensagens ?? args.semMensagens,
    primeira_msg_antes_de: args.primeira_msg_antes_de || args.primeiraMsgAntesDe,
    tag: args.tag,
    etapa: args.etapa,
  }
  const hasFilter = Boolean(
    filtro.sem_mensagens ||
      filtro.semMensagens ||
      filtro.primeira_msg_antes_de ||
      filtro.primeiraMsgAntesDe ||
      filtro.tag ||
      filtro.etapa,
  )
  if (!hasFilter) {
    return {
      erro:
        "Informe filtro: { sem_mensagens?, primeira_msg_antes_de?, tag?, etapa? }. Máx. 2000 por chamada.",
    }
  }
  if (!args.confirmar) {
    return previewArchive(userId, filtro)
  }
  return commitArchive(userId, filtro, { createdBy: "claude", actorUserId: userId })
}

async function desarquivarContatos(userId, args = {}) {
  const telefones = Array.isArray(args.telefones)
    ? args.telefones
    : Array.isArray(args.phones)
      ? args.phones
      : null
  const filtro = args.filtro && typeof args.filtro === "object" ? args.filtro : {
    sem_mensagens: args.sem_mensagens ?? args.semMensagens,
    primeira_msg_antes_de: args.primeira_msg_antes_de || args.primeiraMsgAntesDe,
    tag: args.tag,
    etapa: args.etapa,
  }
  const hasFilter = Boolean(
    filtro.sem_mensagens ||
      filtro.semMensagens ||
      filtro.primeira_msg_antes_de ||
      filtro.primeiraMsgAntesDe ||
      filtro.tag ||
      filtro.etapa,
  )
  if (!telefones?.length && !hasFilter) {
    return { erro: "Informe filtro ou telefones[]. Máx. 2000 por chamada." }
  }
  if (!args.confirmar) {
    return previewUnarchive(userId, { filtro: hasFilter ? filtro : null, telefones })
  }
  return commitUnarchive(userId, { filtro: hasFilter ? filtro : null, telefones }, {
    createdBy: "claude",
    actorUserId: userId,
  })
}

module.exports = {
  enviarMensagem,
  agendarMensagens,
  listarAgendamentos,
  cancelarAgendamento,
  adicionarTag,
  removerTag,
  moverEtapa,
  criarLembrete,
  anotarNoContato,
  importarContatos,
  listarImportacoes,
  desfazerImportacao,
  arquivarContatos,
  desarquivarContatos,
  MAX_SCHEDULE_BATCH,
  MAX_ARCHIVE_BATCH,
}

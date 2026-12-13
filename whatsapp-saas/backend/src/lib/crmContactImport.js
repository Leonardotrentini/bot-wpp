/**
 * Importação de lista de contatos (CSV/XLSX/MCP).
 * Sem envio de mensagem e sem disparo de fluxos (tags silenciosas).
 */

const { defaultBoardStageWhere } = require("./crmQuadros")
const { prisma } = require("./prisma")
const {
  canonicalBrazilMobileDigits,
  phoneLookupVariants,
  digitsOnly,
  isLikelyPhoneDigits,
} = require("./participantIdentity")
const { findContactByPhone } = require("./crmContactMerge")
const { addContactTagLink } = require("./crmContactActivity")
const { isGenericSavedName } = require("./crmCore")

const MAX_ROWS_UI = 10_000
const MAX_ROWS_MCP = 1_000
const SAMPLE_SIZE = 10

/** Nome vazio OU igual ao telefone (com/sem formatação) → trata como vazio p/ sobrescrever. */
function isBlankOrPhoneAsName(name, phone) {
  if (isGenericSavedName(name)) return true
  const n = String(name || "").trim()
  if (!n) return true
  const nameDigits = digitsOnly(n)
  const phoneDigits = digitsOnly(phone)
  if (!nameDigits || !phoneDigits) return false
  if (nameDigits === phoneDigits) return true
  const variants = phoneLookupVariants(phoneDigits) || []
  if (variants.includes(nameDigits)) return true
  // Nome é só o número local (sem 55) enquanto phone tem 55…
  if (phoneDigits.endsWith(nameDigits) && nameDigits.length >= 10) return true
  if (nameDigits.endsWith(phoneDigits) && phoneDigits.length >= 10) return true
  return false
}

function normalizeImportPhone(raw) {
  const digits = digitsOnly(raw)
  if (!digits || digits.length < 10) {
    return { ok: false, error: "telefone inválido", phone: null, variants: [] }
  }
  const canon = canonicalBrazilMobileDigits(digits) || (isLikelyPhoneDigits(digits) ? digits : null)
  if (!canon || canon.length < 12) {
    return { ok: false, error: "telefone inválido", phone: null, variants: [] }
  }
  const variants = phoneLookupVariants(canon)
  return { ok: true, phone: canon, variants, error: null }
}

function splitTags(value) {
  if (Array.isArray(value)) {
    return [...new Set(value.map((t) => String(t || "").trim()).filter(Boolean))]
  }
  return [
    ...new Set(
      String(value || "")
        .split(/[;,|]/)
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ]
}

function appendNote(existing, addition) {
  const prev = existing ? String(existing).trim() : ""
  const add = String(addition || "").trim()
  if (!add) return { notes: prev || null, appended: false }
  if (prev.includes(add)) return { notes: prev, appended: false }
  const stamp = new Date().toISOString().slice(0, 10)
  const line = `[Import ${stamp}] ${add}`
  const next = prev ? `${prev}\n${line}` : line
  return { notes: next.slice(0, 4000), appended: true }
}

function mergeCustomFields(existing, patch) {
  const base = existing && typeof existing === "object" && !Array.isArray(existing) ? { ...existing } : {}
  const importBlock =
    base.import && typeof base.import === "object" && !Array.isArray(base.import) ? { ...base.import } : {}
  Object.assign(importBlock, patch)
  base.import = importBlock
  return base
}

async function ensureTagByName(userId, name) {
  const n = String(name || "").trim()
  if (!n) return null
  const existing = await prisma.crmTag.findFirst({
    where: { userId, name: { equals: n, mode: "insensitive" } },
  })
  if (existing) return existing
  return prisma.crmTag.create({
    data: { userId, name: n.slice(0, 80), color: "#6366f1" },
  })
}

async function resolveStageByName(userId, name) {
  const n = String(name || "").trim()
  if (!n) return null
  return prisma.crmKanbanStage.findFirst({
    where: defaultBoardStageWhere(userId, { name: { equals: n, mode: "insensitive" } }),
  })
}

function normalizeRowInput(row, index) {
  const telefone = row?.telefone ?? row?.phone ?? row?.Telefone ?? ""
  const nome = row?.nome ?? row?.name ?? row?.Nome ?? null
  const tags = splitTags(row?.tags ?? row?.Tags ?? "")
  const etapa = row?.etapa ?? row?.stage ?? row?.Etapa ?? null
  const origem = row?.origem ?? row?.origin ?? row?.Origem ?? null
  const observacao = row?.observacao ?? row?.observação ?? row?.notes ?? row?.nota ?? null
  const extras =
    row?.extras && typeof row.extras === "object" && !Array.isArray(row.extras)
      ? row.extras
      : Object.fromEntries(
          Object.entries(row || {}).filter(
            ([k]) =>
              !/^(telefone|phone|nome|name|tags|etapa|stage|origem|origin|observacao|observação|notes|nota|extras)$/i.test(
                k,
              ),
          ),
        )
  return {
    lineNumber: index + 1,
    telefone: String(telefone || "").trim(),
    nome: nome != null ? String(nome).trim() : null,
    tags,
    etapa: etapa != null ? String(etapa).trim() : null,
    origem: origem != null ? String(origem).trim() : null,
    observacao: observacao != null ? String(observacao).trim() : null,
    extras,
  }
}

/**
 * Classifica linhas sem gravar (prévia).
 */
async function previewContactImport(userId, rawRows = [], options = {}) {
  const maxRows = options.maxRows || MAX_ROWS_UI
  if (!Array.isArray(rawRows) || !rawRows.length) {
    return { erro: "Nenhuma linha para importar." }
  }
  if (rawRows.length > maxRows) {
    return { erro: `Máximo de ${maxRows} linhas por chamada.` }
  }

  const tagLote = options.tagLote ? String(options.tagLote).trim() : null
  const etapaPadrao = options.etapaPadrao ? String(options.etapaPadrao).trim() : null

  const matched = []
  const created = []
  const invalid = []
  const duplicates = []
  const seenPhones = new Map()

  for (let i = 0; i < rawRows.length; i += 1) {
    const row = normalizeRowInput(rawRows[i], i)
    const phoneInfo = normalizeImportPhone(row.telefone)
    if (!phoneInfo.ok) {
      invalid.push({
        lineNumber: row.lineNumber,
        telefone: row.telefone,
        nome: row.nome,
        erro: phoneInfo.error,
        status: "invalid",
      })
      continue
    }

    const prevLine = seenPhones.get(phoneInfo.phone)
    if (prevLine) {
      duplicates.push({
        lineNumber: row.lineNumber,
        telefone: row.telefone,
        phoneNorm: phoneInfo.phone,
        nome: row.nome,
        duplicadoDe: prevLine,
        status: "duplicate",
      })
      continue
    }
    seenPhones.set(phoneInfo.phone, row.lineNumber)

    // eslint-disable-next-line no-await-in-loop
    const existing = await findContactByPhone(prisma, { userId, phone: phoneInfo.phone })
    const tags = [...row.tags]
    if (tagLote) tags.push(tagLote)
    const etapa = row.etapa || etapaPadrao || null

    const item = {
      lineNumber: row.lineNumber,
      telefone: row.telefone,
      phoneNorm: phoneInfo.phone,
      nome: row.nome,
      tags: [...new Set(tags)],
      etapa,
      origem: row.origem,
      observacao: row.observacao,
      extras: row.extras,
    }

    if (existing) {
      matched.push({
        ...item,
        status: "matched",
        contactId: existing.id,
        contactName: existing.name || existing.phone || null,
      })
    } else {
      created.push({
        ...item,
        status: "created",
      })
    }
  }

  return {
    previa: true,
    total: rawRows.length,
    matchedCount: matched.length,
    createdCount: created.length,
    invalidCount: invalid.length,
    duplicateCount: duplicates.length,
    tagLote,
    etapaPadrao,
    amostras: {
      matched: matched.slice(0, SAMPLE_SIZE),
      created: created.slice(0, SAMPLE_SIZE),
      invalid: invalid.slice(0, SAMPLE_SIZE),
      duplicates: duplicates.slice(0, SAMPLE_SIZE),
    },
    // Linhas classificadas (para confirmar sem reprocessar classificação no MCP)
    _classified: { matched, created, invalid, duplicates },
  }
}

async function applySilentTags(userId, contactId, tagNames) {
  const added = []
  for (const name of tagNames) {
    // eslint-disable-next-line no-await-in-loop
    const tag = await ensureTagByName(userId, name)
    if (!tag) continue
    // eslint-disable-next-line no-await-in-loop
    const { created } = await addContactTagLink(prisma, contactId, tag.id)
    if (created) added.push(tag.name)
  }
  return added
}

async function applySilentStage(userId, contactId, stageName) {
  if (!stageName) return null
  const stage = await resolveStageByName(userId, stageName)
  if (!stage) return null
  const convo = await prisma.crmConversation.findFirst({
    where: { userId, contactId },
    select: { id: true, kanbanStageId: true },
  })
  if (!convo) return { pending: stage.name, stageId: null }
  if (convo.kanbanStageId === stage.id) return { stageId: stage.id, applied: false }
  await prisma.crmConversation.update({
    where: { id: convo.id },
    data: { kanbanStageId: stage.id },
  })
  return { stageId: stage.id, applied: true }
}

/**
 * Grava a importação (confirmada). Sem fluxos / sem mensagem.
 */
async function commitContactImport(userId, rawRows = [], options = {}) {
  const maxRows = options.maxRows || MAX_ROWS_UI
  const preview = await previewContactImport(userId, rawRows, { ...options, maxRows })
  if (preview.erro) return preview

  const { matched, created, invalid, duplicates } = preview._classified
  const tagLote = preview.tagLote
  const createdBy = options.createdBy || "ui"

  const batch = await prisma.importBatch.create({
    data: {
      userId,
      fileName: options.fileName ? String(options.fileName).slice(0, 255) : null,
      tagLote,
      status: "committed",
      createdBy,
      totalRows: preview.total,
      matchedCount: matched.length,
      createdCount: created.length,
      invalidCount: invalid.length,
      duplicateCount: duplicates.length,
    },
  })

  const report = []

  for (const row of invalid) {
    // eslint-disable-next-line no-await-in-loop
    await prisma.importBatchItem.create({
      data: {
        batchId: batch.id,
        lineNumber: row.lineNumber,
        phoneRaw: row.telefone,
        status: "invalid",
        error: row.erro,
        payload: row,
      },
    })
    report.push({
      lineNumber: row.lineNumber,
      telefone: row.telefone,
      status: "invalid",
      erro: row.erro,
    })
  }

  for (const row of duplicates) {
    // eslint-disable-next-line no-await-in-loop
    await prisma.importBatchItem.create({
      data: {
        batchId: batch.id,
        lineNumber: row.lineNumber,
        phoneRaw: row.telefone,
        phoneNorm: row.phoneNorm,
        status: "duplicate",
        error: `Duplicado na planilha (linha ${row.duplicadoDe})`,
        payload: row,
      },
    })
    report.push({
      lineNumber: row.lineNumber,
      telefone: row.telefone,
      phoneNorm: row.phoneNorm,
      status: "duplicate",
      erro: `Duplicado na planilha (linha ${row.duplicadoDe})`,
    })
  }

  for (const row of matched) {
    // eslint-disable-next-line no-await-in-loop
    const contact = await prisma.crmContact.findFirst({ where: { id: row.contactId, userId } })
    if (!contact) {
      report.push({ ...row, status: "invalid", erro: "Contato sumiu antes do commit." })
      continue
    }

    const nameUpdated = Boolean(
      row.nome && isBlankOrPhoneAsName(contact.name, contact.phone || row.phoneNorm),
    )
    const noteResult = appendNote(contact.notes, row.observacao)
    const extrasPatch = {}
    if (row.origem) extrasPatch.origem = row.origem
    if (row.extras && Object.keys(row.extras).length) extrasPatch.extras = row.extras
    // eslint-disable-next-line no-await-in-loop
    const tagsAdded = await applySilentTags(userId, contact.id, row.tags || [])
    // eslint-disable-next-line no-await-in-loop
    const stageResult = await applySilentStage(userId, contact.id, row.etapa)

    const customFields = mergeCustomFields(contact.customFields, {
      ...extrasPatch,
      ...(stageResult?.pending ? { pendingStageName: stageResult.pending } : {}),
      lastBatchId: batch.id,
    })

    // eslint-disable-next-line no-await-in-loop
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: {
        importBatchId: batch.id,
        ...(nameUpdated ? { name: row.nome.slice(0, 120) } : {}),
        ...(noteResult.appended ? { notes: noteResult.notes } : {}),
        customFields,
        phone: contact.phone || row.phoneNorm,
      },
    })

    // eslint-disable-next-line no-await-in-loop
    await prisma.importBatchItem.create({
      data: {
        batchId: batch.id,
        lineNumber: row.lineNumber,
        phoneRaw: row.telefone,
        phoneNorm: row.phoneNorm,
        status: "matched",
        contactId: contact.id,
        tagsAdded,
        nameUpdated,
        notesAppended: noteResult.appended,
        stageAppliedId: stageResult?.stageId || null,
        payload: row,
      },
    })

    report.push({
      lineNumber: row.lineNumber,
      telefone: row.telefone,
      phoneNorm: row.phoneNorm,
      status: "matched",
      contactId: contact.id,
      tagsAdded,
      nameUpdated,
      notesAppended: noteResult.appended,
    })
  }

  for (const row of created) {
    const remoteJid = `${row.phoneNorm}@s.whatsapp.net`
    const noteResult = appendNote(null, row.observacao)
    const extrasPatch = {}
    if (row.origem) extrasPatch.origem = row.origem
    if (row.extras && Object.keys(row.extras).length) extrasPatch.extras = row.extras
    if (row.etapa) extrasPatch.pendingStageName = row.etapa

    let contact
    try {
      // eslint-disable-next-line no-await-in-loop
      contact = await prisma.crmContact.create({
        data: {
          userId,
          remoteJid,
          phone: row.phoneNorm,
          name: row.nome ? row.nome.slice(0, 120) : null,
          notes: noteResult.notes,
          customFields: { import: { ...extrasPatch, lastBatchId: batch.id } },
          importBatchId: batch.id,
          isLid: false,
        },
      })
    } catch (err) {
      // Corrida / unique: tenta match e trata como matched
      // eslint-disable-next-line no-await-in-loop
      const existing = await findContactByPhone(prisma, { userId, phone: row.phoneNorm })
      if (!existing) {
        // eslint-disable-next-line no-await-in-loop
        await prisma.importBatchItem.create({
          data: {
            batchId: batch.id,
            lineNumber: row.lineNumber,
            phoneRaw: row.telefone,
            phoneNorm: row.phoneNorm,
            status: "invalid",
            error: err?.message || "Falha ao criar contato",
            payload: row,
          },
        })
        report.push({
          lineNumber: row.lineNumber,
          telefone: row.telefone,
          status: "invalid",
          erro: err?.message || "Falha ao criar",
        })
        continue
      }
      contact = existing
      // eslint-disable-next-line no-await-in-loop
      const tagsAdded = await applySilentTags(userId, contact.id, row.tags || [])
      // eslint-disable-next-line no-await-in-loop
      await prisma.crmContact.update({
        where: { id: contact.id },
        data: { importBatchId: batch.id },
      })
      // eslint-disable-next-line no-await-in-loop
      await prisma.importBatchItem.create({
        data: {
          batchId: batch.id,
          lineNumber: row.lineNumber,
          phoneRaw: row.telefone,
          phoneNorm: row.phoneNorm,
          status: "matched",
          contactId: contact.id,
          tagsAdded,
          payload: row,
        },
      })
      report.push({
        lineNumber: row.lineNumber,
        telefone: row.telefone,
        phoneNorm: row.phoneNorm,
        status: "matched",
        contactId: contact.id,
        tagsAdded,
      })
      continue
    }

    // eslint-disable-next-line no-await-in-loop
    const tagsAdded = await applySilentTags(userId, contact.id, row.tags || [])
    // etapa sem conversa → só pendingStageName no customFields (já gravado)

    // eslint-disable-next-line no-await-in-loop
    await prisma.importBatchItem.create({
      data: {
        batchId: batch.id,
        lineNumber: row.lineNumber,
        phoneRaw: row.telefone,
        phoneNorm: row.phoneNorm,
        status: "created",
        contactId: contact.id,
        tagsAdded,
        nameUpdated: Boolean(row.nome),
        notesAppended: noteResult.appended,
        payload: row,
      },
    })

    report.push({
      lineNumber: row.lineNumber,
      telefone: row.telefone,
      phoneNorm: row.phoneNorm,
      status: "created",
      contactId: contact.id,
      tagsAdded,
    })
  }

  await prisma.importBatch.update({
    where: { id: batch.id },
    data: { reportJson: report },
  })

  return {
    previa: false,
    batchId: batch.id,
    total: preview.total,
    matchedCount: matched.length,
    createdCount: created.length,
    invalidCount: invalid.length,
    duplicateCount: duplicates.length,
    tagLote,
    report,
  }
}

async function listImportBatches(userId, { limit = 30 } = {}) {
  const take = Math.min(100, Math.max(1, Number(limit) || 30))
  const rows = await prisma.importBatch.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take,
  })
  return {
    importacoes: rows.map((b) => ({
      id: b.id,
      fileName: b.fileName,
      tagLote: b.tagLote,
      status: b.status,
      createdBy: b.createdBy,
      totalRows: b.totalRows,
      matchedCount: b.matchedCount,
      createdCount: b.createdCount,
      invalidCount: b.invalidCount,
      duplicateCount: b.duplicateCount,
      createdAt: b.createdAt.toISOString(),
      undoneAt: b.undoneAt ? b.undoneAt.toISOString() : null,
    })),
  }
}

async function undoImportBatch(userId, batchId) {
  const batch = await prisma.importBatch.findFirst({
    where: { id: String(batchId), userId },
  })
  if (!batch) return { erro: "Importação não encontrada." }
  if (batch.status === "undone") return { ok: true, alreadyUndone: true, batchId: batch.id }

  const items = await prisma.importBatchItem.findMany({
    where: { batchId: batch.id },
  })

  let contactsDeleted = 0
  let tagsRemoved = 0

  for (const item of items) {
    if (!item.contactId) continue

    if (item.status === "created") {
      // Só apaga se o contato ainda aponta para este lote (não foi re-importado depois)
      // eslint-disable-next-line no-await-in-loop
      const contact = await prisma.crmContact.findFirst({
        where: { id: item.contactId, userId },
        include: { conversation: { select: { id: true } } },
      })
      if (contact && contact.importBatchId === batch.id && !contact.conversation) {
        // eslint-disable-next-line no-await-in-loop
        await prisma.crmContact.delete({ where: { id: contact.id } }).catch(() => {})
        contactsDeleted += 1
        continue
      }
    }

    if (item.tagsAdded?.length && item.contactId) {
      for (const tagName of item.tagsAdded) {
        // eslint-disable-next-line no-await-in-loop
        const tag = await prisma.crmTag.findFirst({
          where: { userId, name: { equals: tagName, mode: "insensitive" } },
        })
        if (!tag) continue
        // eslint-disable-next-line no-await-in-loop
        const deleted = await prisma.crmContactTag
          .delete({ where: { contactId_tagId: { contactId: item.contactId, tagId: tag.id } } })
          .catch(() => null)
        if (deleted) tagsRemoved += 1
      }
    }

    // eslint-disable-next-line no-await-in-loop
    await prisma.crmContact
      .updateMany({
        where: { id: item.contactId, userId, importBatchId: batch.id },
        data: { importBatchId: null },
      })
      .catch(() => {})
  }

  await prisma.importBatch.update({
    where: { id: batch.id },
    data: { status: "undone", undoneAt: new Date() },
  })

  return {
    ok: true,
    batchId: batch.id,
    contactsDeleted,
    tagsRemoved,
  }
}

function reportToCsv(report = []) {
  const header = ["lineNumber", "telefone", "phoneNorm", "status", "contactId", "tagsAdded", "erro"]
  const lines = [header.join(",")]
  for (const r of report) {
    const cols = [
      r.lineNumber,
      r.telefone || "",
      r.phoneNorm || "",
      r.status || "",
      r.contactId || "",
      Array.isArray(r.tagsAdded) ? r.tagsAdded.join("|") : "",
      r.erro || "",
    ].map((c) => `"${String(c).replace(/"/g, '""')}"`)
    lines.push(cols.join(","))
  }
  return `\uFEFF${lines.join("\n")}`
}

module.exports = {
  normalizeImportPhone,
  previewContactImport,
  commitContactImport,
  listImportBatches,
  undoImportBatch,
  reportToCsv,
  MAX_ROWS_UI,
  MAX_ROWS_MCP,
}

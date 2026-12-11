/**
 * Marcador do MCP scanner: preenche retroativamente o CRM de contas de clientes
 * (tag nativa QUALIFICADO, orçamento, venda) a partir da leitura das conversas.
 *
 * Regras de segurança:
 *  - Só existe com SCANNER_WRITE_ENABLED=true; só escreve nas contas de SCANNER_WRITE_CONTAS.
 *  - dry_run=true por padrão em toda escrita.
 *  - Nunca dispara fluxo nem envia mensagem ao lead (libs nativas chamadas com io=null).
 *  - Datas reais (event_time) no CRM; Meta só com enviar_meta=true e evento com até 7 dias.
 *  - Toda chamada vai para ScannerAccessLog; toda escrita aplicada vira um ScannerMarcacao (desfazer).
 */
const { Prisma } = require("@prisma/client")
const { getPrismaReadonly } = require("../../lib/prismaReadonly")
const { prisma } = require("../../lib/prisma")
const { CONVERSATION_INCLUDE, emitCrmEvent, formatConversationRow, normalizeMessageMediaKind } = require("../../lib/crmCore")
const {
  saveContactQuote,
  confirmContactPurchase,
  deleteContactActivity,
  logContactActivity,
  normalizeCustomerType,
  QUOTE_TAG_NAME,
  PURCHASE_TAG_NAME,
} = require("../../lib/crmContactActivity")
const { isQualifiedTagName, QUALIFIED_TAG_NAME, ensureDefaultTags } = require("../../lib/crmDefaults")
const {
  trackLeadQualifiedEvent,
  resolveMetaIntegrationForTracking,
  META_EVENT_MAX_AGE_MS,
} = require("../../lib/metaConversions")
const { loadAudioPayloadForMessage } = require("../../lib/mcpAudioTranscript")
const { findConversationByIdOrPhone } = require("../tools")
const { getMcpCrmDeps } = require("../deps")
const { scannerScope } = require("./scope")
const { maskPhone, displayContactName, maskPhonesInText, formatSp, truncateText } = require("./mask")
const {
  isScannerWriteEnabled,
  isScannerWriteAccountAllowed,
  scannerQualificadoMinRespostas,
} = require("./config")
const { logScannerAccess } = require("./accessLog")

const PURCHASE_STAGE_PATTERN = /fechado|ganho|vendido/i
const PAY_REGEX = "(pix|paguei|pago|comprovante|transferi|transfer[eê]ncia|depositei|pagamento|segue o)"
const PRICE_REGEX = "r\\$\\s*[0-9]"
const MAX_MEDIA_BYTES = 4 * 1024 * 1024
const DUP_WINDOW_MS = 3 * 24 * 3600 * 1000
// Margem para o evento não expirar entre a prévia e o envio.
const META_SAFE_AGE_MS = Math.max(0, (Number(META_EVENT_MAX_AGE_MS) || 7 * 86400000) - 30 * 60 * 1000)

function db() {
  return getPrismaReadonly()
}

function isDryRun(args) {
  const v = args?.dry_run
  if (v === false || v === "false") return false
  return true
}

function wantsMeta(args) {
  const v = args?.enviar_meta
  return v === true || v === "true"
}

function str(v) {
  return String(v ?? "").trim()
}

function parseAmount(v) {
  const n = Math.round(Number(String(v ?? "").replace(/[^\d,.-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")) * 100) / 100
  return Number.isFinite(n) && n > 0 ? n : null
}

/** ISO completo, "YYYY-MM-DD HH:mm" (horário de Brasília) ou "YYYY-MM-DD" (12:00 de Brasília). */
function parseEventTime(raw) {
  const s = str(raw)
  if (!s) return null
  let iso = s
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) iso = `${s}T12:00:00-03:00`
  else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) iso = `${s.replace(" ", "T")}${s.length === 16 ? ":00" : ""}-03:00`
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

function slimTracking(t) {
  if (!t || typeof t !== "object") return t ?? null
  const out = {}
  for (const k of ["sent", "skipped", "reason", "eventName", "eventId", "message", "error"]) {
    if (t[k] !== undefined) out[k] = typeof t[k] === "string" ? t[k].slice(0, 300) : t[k]
  }
  return out
}

function custom(contact) {
  const cf = contact?.customFields
  return cf && typeof cf === "object" && !Array.isArray(cf) ? cf : {}
}

function isAdsContact(contact) {
  const cf = custom(contact)
  return Boolean(cf.ctwaClid || cf.ctwa_clid || cf.meta?.ctwaClid || contact?.conversationStartedEventSentAt)
}

function contactLabel(contact, convoId) {
  return {
    conversation_id: convoId || null,
    nome: displayContactName(contact?.name || contact?.pushName, contact?.phone),
    telefone: maskPhone(contact?.phone),
  }
}

function erro(msg, extra = {}) {
  return { ok: false, erro: msg, ...extra }
}

// ---------------------------------------------------------------- escopo / log

async function withMarkScope(actor, args, tool, { write }, fn) {
  if (!isScannerWriteEnabled()) {
    return erro("Marcador desligado (SCANNER_WRITE_ENABLED != true).")
  }
  const scope = await scannerScope(db(), args?.conta)
  if (!scope.ok) {
    await logScannerAccess({ actorEmail: actor.email, actorUserId: actor.userId, tool, accountId: null, params: args, resultCount: 0 })
    return scope
  }
  if (write && !isScannerWriteAccountAllowed(scope.accountId)) {
    await logScannerAccess({
      actorEmail: actor.email,
      actorUserId: actor.userId,
      tool,
      accountId: scope.accountId,
      params: { ...args, bloqueado: "conta_sem_escrita" },
      resultCount: 0,
    })
    return erro(
      `Conta ${scope.account?.name || scope.accountId} não está liberada para escrita. Adicione o id em SCANNER_WRITE_CONTAS.`,
      { conta_id: scope.accountId },
    )
  }
  let result
  try {
    result = await fn(scope)
  } catch (err) {
    console.error(`[mcp-scanner] ${tool}:`, err?.message || err)
    result = erro(String(err?.message || err).slice(0, 300))
  }
  const count =
    result?.retornados ?? result?.candidatos?.length ?? result?.marcacoes?.length ?? (result?.ok === false ? 0 : 1)
  await logScannerAccess({
    actorEmail: actor.email,
    actorUserId: actor.userId,
    tool,
    accountId: scope.accountId,
    params: { ...args, dry_run: write ? isDryRun(args) : undefined },
    resultCount: Number(count) || 0,
  })
  return result
}

async function loadTarget(accountId, args) {
  const conversationId = str(args.conversation_id || args.conversationId)
  const telefone = str(args.telefone)
  if (!conversationId && !telefone) return { erro: "Informe conversation_id (ou telefone)." }
  const convo = await findConversationByIdOrPhone(accountId, { conversationId, telefone })
  if (!convo || !convo.contactId) return { erro: "Conversa não encontrada nesta conta." }
  const contact = await prisma.crmContact.findFirst({
    where: { id: convo.contactId, userId: accountId },
    include: { tags: { include: { tag: true } } },
  })
  if (!contact) return { erro: "Contato da conversa não encontrado." }
  return { convo, contact }
}

async function loadEvidence(accountId, convoId, messageId) {
  const id = str(messageId)
  if (!id) return { evidence: null }
  const msg = await prisma.crmMessage.findFirst({
    where: { id, userId: accountId },
    select: { id: true, conversationId: true, fromMe: true, timestamp: true, type: true, body: true },
  })
  if (!msg) return { erro: "evidencia_message_id não encontrada nesta conta." }
  if (msg.conversationId !== convoId) return { erro: "evidencia_message_id é de outra conversa." }
  return { evidence: msg }
}

function resolveWhen(args, evidence) {
  if (args.event_time) {
    const d = parseEventTime(args.event_time)
    if (!d) return { erro: "event_time inválido. Use ISO (2026-12-01T14:30:00-03:00) ou 'YYYY-MM-DD HH:mm' (Brasília)." }
    if (d.getTime() > Date.now() + 5 * 60 * 1000) return { erro: "event_time no futuro." }
    return { when: d, origem: "event_time" }
  }
  if (evidence?.timestamp) return { when: new Date(evidence.timestamp), origem: "horario_da_evidencia" }
  return { erro: "Informe event_time ou evidencia_message_id (a data real vem da mensagem)." }
}

function evidenceInfo(ev) {
  if (!ev) return null
  return {
    message_id: ev.id,
    autor: ev.fromMe ? "nos" : "lead",
    horario: formatSp(ev.timestamp),
    tipo: normalizeMessageMediaKind(ev.type) || "texto",
    texto: ev.body ? truncateText(maskPhonesInText(ev.body), 200) : null,
  }
}

async function metaPreview(accountId, kind, when, enviarMeta, contact) {
  if (!enviarMeta) return { envia: false, motivo: "enviar_meta=false — grava só no CRM" }
  if (Date.now() - when.getTime() > META_SAFE_AGE_MS) {
    return { envia: false, motivo: "evento com mais de 7 dias — a Meta rejeita; grava só no CRM" }
  }
  if (kind === "qualified" && contact?.qualifiedEventSentAt) {
    return { envia: false, motivo: "LeadQualified já enviado para este contato" }
  }
  if (kind === "quote" && contact?.quoteEventSentAt) {
    return { envia: false, motivo: "Quote já enviado para este contato (1 por contato)" }
  }
  try {
    const { integration } = await resolveMetaIntegrationForTracking(prisma, accountId)
    if (!integration?.enabled) return { envia: false, motivo: "integração Meta desativada" }
    if (kind === "quote" && !integration.sendQuotes) return { envia: false, motivo: "Meta desativada para orçamentos" }
    if (kind === "purchase" && !integration.sendPurchases) return { envia: false, motivo: "Meta desativada para compras" }
    if (!integration.pixelId || !integration.accessToken) return { envia: false, motivo: "pixel/token não configurados" }
  } catch (err) {
    return { envia: false, motivo: `não foi possível verificar a integração (${String(err?.message || err).slice(0, 80)})` }
  }
  return { envia: true, motivo: `envia ${kind === "qualified" ? "LeadQualified" : kind === "quote" ? "Quote" : "Purchase"} com event_time = ${formatSp(when)}` }
}

async function findActiveMark(accountId, tipo, evidenciaMessageId) {
  if (!evidenciaMessageId) return null
  return prisma.scannerMarcacao.findFirst({
    where: { accountId, tipo, evidenciaMessageId, desfeitoEm: null },
  })
}

async function emitConversation(accountId, contactId) {
  try {
    const deps = getMcpCrmDeps()
    const conversation = await prisma.crmConversation.findFirst({
      where: { contactId, userId: accountId },
      include: CONVERSATION_INCLUDE,
    })
    if (conversation) emitCrmEvent(deps.io, accountId, "crm:conversation", { conversation: formatConversationRow(conversation) })
  } catch {
    /* UI atualiza no próximo reload */
  }
}

async function contactQuoteState(accountId, contact) {
  const cf = custom(contact)
  if (cf.quote?.amount != null) return { tem: true, valor: Number(cf.quote.amount) }
  const act = await prisma.crmContactActivity.findFirst({
    where: { userId: accountId, contactId: contact.id, type: "quote_saved" },
    orderBy: { createdAt: "desc" },
  })
  if (act) return { tem: true, valor: Number(act.payload?.amount) || null }
  return { tem: false, valor: null }
}

async function findPurchaseStageRo(accountId) {
  const stages = await db().crmKanbanStage.findMany({ where: { userId: accountId }, orderBy: { sortOrder: "asc" } })
  return stages.find((s) => PURCHASE_STAGE_PATTERN.test(s.name)) || null
}

// ---------------------------------------------------------------- marcar_qualificado

async function marcarQualificado(actor, args = {}) {
  return withMarkScope(actor, args, "marcar_qualificado", { write: true }, async (scope) => {
    const accountId = scope.accountId
    const t = await loadTarget(accountId, args)
    if (t.erro) return erro(t.erro)
    const { convo, contact } = t
    const alvo = contactLabel(contact, convo.id)

    if ((contact.tags || []).some((l) => isQualifiedTagName(l.tag?.name))) {
      return { ok: true, status: "ja_marcado", ...alvo, aviso: "Contato já tem a tag QUALIFICADO. Nada feito." }
    }
    const ev = await loadEvidence(accountId, convo.id, args.evidencia_message_id)
    if (ev.erro) return erro(ev.erro)
    const w = resolveWhen(args, ev.evidence)
    if (w.erro) return erro(w.erro)

    const existingTag = await prisma.crmTag.findFirst({
      where: { userId: accountId, name: { equals: QUALIFIED_TAG_NAME, mode: "insensitive" } },
    })
    const meta = await metaPreview(accountId, "qualified", w.when, wantsMeta(args), contact)
    const plano = {
      acao: `aplicar tag nativa ${QUALIFIED_TAG_NAME}`,
      ...alvo,
      data_real: formatSp(w.when),
      data_origem: w.origem,
      evidencia: evidenceInfo(ev.evidence),
      tag_existe_na_conta: Boolean(existingTag),
      meta,
      fluxos: "não disparados",
    }
    if (isDryRun(args)) return { ok: true, dry_run: true, ...plano, aviso: "Prévia. Chame com dry_run=false para aplicar." }

    const tag = existingTag || (await ensureDefaultTags(accountId))
    let link
    try {
      link = await prisma.crmContactTag.create({ data: { contactId: contact.id, tagId: tag.id, createdAt: w.when } })
    } catch (err) {
      if (err?.code === "P2002") return { ok: true, status: "ja_marcado", ...alvo }
      throw err
    }
    const activity = await logContactActivity(prisma, {
      userId: accountId,
      contactId: contact.id,
      type: "tag_added",
      payload: { tagId: tag.id, tagName: tag.name, source: "scanner" },
      at: w.when,
    })

    let tracking = null
    if (meta.envia) {
      try {
        const fresh = await prisma.crmContact.findUnique({
          where: { id: contact.id },
          include: { tags: { include: { tag: true } } },
        })
        tracking = await trackLeadQualifiedEvent(prisma, { userId: accountId, contact: fresh, eventTime: w.when })
      } catch (err) {
        tracking = { sent: false, error: String(err?.message || err) }
      }
    }

    const mark = await prisma.scannerMarcacao.create({
      data: {
        actorEmail: String(actor.email || "").toLowerCase(),
        accountId,
        contactId: contact.id,
        conversationId: convo.id,
        tipo: "qualificado",
        eventTime: w.when,
        evidenciaMessageId: ev.evidence?.id || null,
        objetos: { contactTagId: link.id, tagId: tag.id, activityIds: [activity.id] },
        metaSolicitado: wantsMeta(args),
        metaEnviado: tracking?.sent === true,
        metaResposta: slimTracking(tracking),
      },
    })
    await emitConversation(accountId, contact.id)
    return { ok: true, status: "aplicado", marcacao_id: mark.id, ...plano, meta_resultado: slimTracking(tracking) }
  })
}

// ---------------------------------------------------------------- registrar_orcamento

async function applyQuote({ actor, accountId, convo, contact, valor, when, evidenceId, enviarMeta, meta, parentId = null }) {
  const res = await saveContactQuote(prisma, null, {
    userId: accountId,
    contactId: contact.id,
    amount: valor,
    actorUserId: accountId,
    actorName: null,
    at: when,
    skipTracking: !meta.envia,
    payloadExtra: { source: "scanner" },
  })
  if (res?.error) throw new Error(`orçamento: ${res.message || res.error}`)
  const mark = await prisma.scannerMarcacao.create({
    data: {
      actorEmail: String(actor.email || "").toLowerCase(),
      accountId,
      contactId: contact.id,
      conversationId: convo.id,
      tipo: "orcamento",
      valor,
      eventTime: when,
      evidenciaMessageId: evidenceId || null,
      objetos: { quoteActivityId: res.quoteActivityId, quoteTagId: res.quoteTagId },
      metaSolicitado: Boolean(enviarMeta),
      metaEnviado: res.tracking?.sent === true,
      metaResposta: slimTracking(res.tracking),
      parentId,
    },
  })
  return { mark, tracking: res.tracking }
}

async function registrarOrcamento(actor, args = {}) {
  return withMarkScope(actor, args, "registrar_orcamento", { write: true }, async (scope) => {
    const accountId = scope.accountId
    const valor = parseAmount(args.valor)
    if (!valor) return erro("valor inválido (número > 0, ex.: 1250.90).")
    const t = await loadTarget(accountId, args)
    if (t.erro) return erro(t.erro)
    const { convo, contact } = t
    const alvo = contactLabel(contact, convo.id)

    const ev = await loadEvidence(accountId, convo.id, args.evidencia_message_id)
    if (ev.erro) return erro(ev.erro)
    if (ev.evidence) {
      const dup = await findActiveMark(accountId, "orcamento", ev.evidence.id)
      if (dup) return { ok: true, status: "ja_marcado", marcacao_id: dup.id, ...alvo }
    }
    const quote = await contactQuoteState(accountId, contact)
    if (quote.tem) {
      return {
        ok: true,
        status: "ja_tem_orcamento",
        ...alvo,
        valor_atual: quote.valor,
        aviso: "O CRM guarda 1 orçamento por contato e este já tem. Nada feito.",
      }
    }
    const w = resolveWhen(args, ev.evidence)
    if (w.erro) return erro(w.erro)

    const meta = await metaPreview(accountId, "quote", w.when, wantsMeta(args), contact)
    const plano = {
      acao: "registrar orçamento (tag Orçamento)",
      ...alvo,
      valor,
      data_real: formatSp(w.when),
      data_origem: w.origem,
      evidencia: evidenceInfo(ev.evidence),
      meta,
      fluxos: "não disparados",
    }
    if (isDryRun(args)) return { ok: true, dry_run: true, ...plano, aviso: "Prévia. Chame com dry_run=false para aplicar." }

    const { mark, tracking } = await applyQuote({
      actor,
      accountId,
      convo,
      contact,
      valor,
      when: w.when,
      evidenceId: ev.evidence?.id,
      enviarMeta: wantsMeta(args),
      meta,
    })
    await emitConversation(accountId, contact.id)
    return { ok: true, status: "aplicado", marcacao_id: mark.id, ...plano, meta_resultado: slimTracking(tracking) }
  })
}

// ---------------------------------------------------------------- registrar_venda

async function registrarVenda(actor, args = {}) {
  return withMarkScope(actor, args, "registrar_venda", { write: true }, async (scope) => {
    const accountId = scope.accountId
    const valor = parseAmount(args.valor)
    if (!valor) return erro("valor inválido (número > 0, ex.: 1250.90).")
    if (!str(args.evidencia_message_id)) {
      return erro("Venda exige evidencia_message_id (mensagem do comprovante ou da confirmação de pagamento).")
    }
    const t = await loadTarget(accountId, args)
    if (t.erro) return erro(t.erro)
    const { convo, contact } = t
    const alvo = contactLabel(contact, convo.id)

    const ev = await loadEvidence(accountId, convo.id, args.evidencia_message_id)
    if (ev.erro) return erro(ev.erro)
    const dup = await findActiveMark(accountId, "venda", ev.evidence.id)
    if (dup) return { ok: true, status: "ja_marcado", marcacao_id: dup.id, ...alvo, aviso: "Esta evidência já gerou uma venda." }

    const w = resolveWhen(args, ev.evidence)
    if (w.erro) return erro(w.erro)

    let customerType = normalizeCustomerType(args.tipo_cliente)
    if (args.tipo_cliente && !customerType) return erro("tipo_cliente deve ser new ou returning.")
    if (!customerType) customerType = "new"
    const moveToClosed = !(args.mover_etapa === false || args.mover_etapa === "false")
    const criarOrcamento = !(args.criar_orcamento_se_faltar === false || args.criar_orcamento_se_faltar === "false")
    const enviarMeta = wantsMeta(args)

    const avisos = []
    if (ev.evidence.fromMe) {
      avisos.push("A evidência foi enviada por NÓS (atendente/fluxo), não pelo lead. Confirme que é mesmo comprovante do cliente.")
    }
    const sales = await prisma.crmContactActivity.findMany({
      where: { userId: accountId, contactId: contact.id, type: "purchase_confirmed" },
      orderBy: { createdAt: "desc" },
      take: 50,
    })
    const near = sales.filter(
      (s) => Math.abs(new Date(s.createdAt).getTime() - w.when.getTime()) <= DUP_WINDOW_MS && Number(s.payload?.amount) === valor,
    )
    if (near.length) {
      avisos.push(
        `Já existe venda de R$ ${valor} deste contato em ${near.map((s) => formatSp(s.createdAt)).join(", ")} (±3 dias). Pode ser comprovante repetido.`,
      )
    }

    const quote = await contactQuoteState(accountId, contact)
    const needQuote = !quote.tem && criarOrcamento
    const quoteWhen = new Date(w.when.getTime() - 60 * 1000)
    const metaSale = await metaPreview(accountId, "purchase", w.when, enviarMeta, contact)
    const metaQuote = needQuote ? await metaPreview(accountId, "quote", quoteWhen, enviarMeta, contact) : null
    const stage = moveToClosed ? await findPurchaseStageRo(accountId) : null

    const passos = []
    if (needQuote) passos.push({ passo: "orçamento automático (não havia orçamento)", valor, data_real: formatSp(quoteWhen), meta: metaQuote })
    passos.push({ passo: "venda (tag Comprou)", valor, tipo_cliente: customerType, data_real: formatSp(w.when), meta: metaSale })
    if (moveToClosed) {
      passos.push({
        passo: "etapa",
        detalhe: stage
          ? convo.kanbanStageId === stage.id
            ? `já está em ${stage.name}`
            : `mover para ${stage.name}`
          : "conta sem etapa de compra (fechado/ganho/vendido) — não move",
      })
    }
    const plano = {
      acao: "registrar venda",
      ...alvo,
      evidencia: evidenceInfo(ev.evidence),
      data_origem: w.origem,
      orcamento_existente: quote.tem ? { valor: quote.valor } : null,
      passos,
      fluxos: "não disparados",
      avisos,
    }
    if (isDryRun(args)) return { ok: true, dry_run: true, ...plano, aviso: "Prévia. Chame com dry_run=false para aplicar." }

    let quoteResult = null
    if (needQuote) {
      quoteResult = await applyQuote({
        actor,
        accountId,
        convo,
        contact,
        valor,
        when: quoteWhen,
        evidenceId: null,
        enviarMeta,
        meta: metaQuote,
      })
    }

    const res = await confirmContactPurchase(prisma, null, {
      userId: accountId,
      contactId: contact.id,
      amount: valor,
      ticket: null,
      customerType,
      moveToClosed,
      actorUserId: accountId,
      actorName: null,
      at: w.when,
      skipTracking: !metaSale.envia,
      payloadExtra: { source: "scanner" },
    })
    if (res?.error) throw new Error(`venda: ${res.message || res.error}`)

    let stageActivityId = null
    if (res.movedToStageId) {
      const sa = await prisma.crmContactActivity.findFirst({
        where: { userId: accountId, contactId: contact.id, type: "stage_changed" },
        orderBy: { createdAt: "desc" },
      })
      if (sa?.payload?.stageId === res.movedToStageId) stageActivityId = sa.id
    }

    const mark = await prisma.scannerMarcacao.create({
      data: {
        actorEmail: String(actor.email || "").toLowerCase(),
        accountId,
        contactId: contact.id,
        conversationId: convo.id,
        tipo: "venda",
        valor,
        eventTime: w.when,
        evidenciaMessageId: ev.evidence.id,
        objetos: {
          purchaseActivityId: res.purchaseActivityId,
          purchaseTagId: res.purchaseTagId,
          purchaseTagCreated: res.purchaseTagCreated,
          previousStageId: res.previousStageId,
          movedToStageId: res.movedToStageId,
          stageActivityId,
        },
        metaSolicitado: enviarMeta,
        metaEnviado: res.tracking?.sent === true,
        metaResposta: slimTracking(res.tracking),
      },
    })
    if (quoteResult?.mark) {
      await prisma.scannerMarcacao.update({ where: { id: quoteResult.mark.id }, data: { parentId: mark.id } })
    }
    await emitConversation(accountId, contact.id)
    return {
      ok: true,
      status: "aplicado",
      marcacao_id: mark.id,
      orcamento_marcacao_id: quoteResult?.mark?.id || null,
      ...plano,
      meta_resultado: {
        venda: slimTracking(res.tracking),
        ...(quoteResult ? { orcamento: slimTracking(quoteResult.tracking) } : {}),
      },
    }
  })
}

// ---------------------------------------------------------------- desfazer_marcacao

async function undoOne(mark) {
  const o = mark.objetos && typeof mark.objetos === "object" ? mark.objetos : {}
  const feito = []
  if (mark.tipo === "qualificado") {
    if (o.contactTagId) {
      const r = await prisma.crmContactTag.deleteMany({ where: { id: o.contactTagId } })
      feito.push(`tag QUALIFICADO removida (${r.count})`)
    }
    if (Array.isArray(o.activityIds) && o.activityIds.length) {
      await prisma.crmContactActivity.deleteMany({ where: { id: { in: o.activityIds }, contactId: mark.contactId } })
    }
  } else if (mark.tipo === "orcamento") {
    if (o.quoteActivityId) {
      await deleteContactActivity(prisma, mark.accountId, mark.contactId, o.quoteActivityId)
      feito.push("orçamento excluído")
    }
    const remaining = await prisma.crmContactActivity.count({
      where: { userId: mark.accountId, contactId: mark.contactId, type: "quote_saved" },
    })
    if (!remaining) {
      await prisma.crmContactTag.deleteMany({
        where: { contactId: mark.contactId, tag: { name: { startsWith: QUOTE_TAG_NAME } } },
      })
      feito.push("tag Orçamento removida")
    }
  } else if (mark.tipo === "venda") {
    if (o.purchaseActivityId) {
      await deleteContactActivity(prisma, mark.accountId, mark.contactId, o.purchaseActivityId)
      feito.push("venda excluída")
    }
    const remaining = await prisma.crmContactActivity.count({
      where: { userId: mark.accountId, contactId: mark.contactId, type: "purchase_confirmed" },
    })
    if (!remaining && o.purchaseTagCreated && o.purchaseTagId) {
      await prisma.crmContactTag.deleteMany({ where: { contactId: mark.contactId, tagId: o.purchaseTagId } })
      feito.push(`tag ${PURCHASE_TAG_NAME} removida`)
    }
    if (o.movedToStageId) {
      const convo = await prisma.crmConversation.findFirst({ where: { contactId: mark.contactId, userId: mark.accountId } })
      if (convo && convo.kanbanStageId === o.movedToStageId) {
        await prisma.crmConversation.update({ where: { id: convo.id }, data: { kanbanStageId: o.previousStageId || null } })
        feito.push("etapa restaurada")
      } else {
        feito.push("etapa NÃO restaurada (o contato já mudou de etapa depois)")
      }
      if (o.stageActivityId) {
        await prisma.crmContactActivity.deleteMany({ where: { id: o.stageActivityId, contactId: mark.contactId } })
      }
    }
  }
  await prisma.scannerMarcacao.update({ where: { id: mark.id }, data: { desfeitoEm: new Date() } })
  return feito
}

async function desfazerMarcacao(actor, args = {}) {
  return withMarkScope(actor, args, "desfazer_marcacao", { write: true }, async (scope) => {
    const id = str(args.marcacao_id)
    if (!id) return erro("Informe marcacao_id (veja listar_marcacoes).")
    const mark = await prisma.scannerMarcacao.findFirst({ where: { id, accountId: scope.accountId } })
    if (!mark) return erro("Marcação não encontrada nesta conta.")
    if (mark.desfeitoEm) return { ok: true, status: "ja_desfeita", marcacao_id: id, desfeita_em: formatSp(mark.desfeitoEm) }
    const filhos = await prisma.scannerMarcacao.findMany({ where: { parentId: mark.id, desfeitoEm: null } })
    const todos = [mark, ...filhos]
    const avisos = todos
      .filter((m) => m.metaEnviado)
      .map((m) => `${m.tipo}: evento já foi enviado à Meta — não dá para desfazer lá.`)
    const plano = {
      acao: "desfazer",
      marcacoes: todos.map((m) => ({ id: m.id, tipo: m.tipo, valor: m.valor, data_real: formatSp(m.eventTime) })),
      avisos,
    }
    if (isDryRun(args)) return { ok: true, dry_run: true, ...plano, aviso: "Prévia. Chame com dry_run=false para desfazer." }
    const resultado = []
    // Filhos (orçamento automático) depois da venda, para o recálculo do contato ficar certo.
    for (const m of todos) resultado.push({ id: m.id, tipo: m.tipo, feito: await undoOne(m) })
    await emitConversation(scope.accountId, mark.contactId)
    return { ok: true, status: "desfeito", ...plano, resultado }
  })
}

// ---------------------------------------------------------------- listar_marcacoes

async function listarMarcacoes(actor, args = {}) {
  return withMarkScope(actor, args, "listar_marcacoes", { write: false }, async (scope) => {
    const where = { accountId: scope.accountId }
    if (args.tipo) where.tipo = str(args.tipo)
    if (!(args.incluir_desfeitas === true || args.incluir_desfeitas === "true")) where.desfeitoEm = null
    const desde = parseEventTime(args.desde)
    const ate = args.ate ? parseEventTime(/^\d{4}-\d{2}-\d{2}$/.test(str(args.ate)) ? `${str(args.ate)} 23:59` : args.ate) : null
    if (desde || ate) where.criadoEm = { ...(desde ? { gte: desde } : {}), ...(ate ? { lte: ate } : {}) }
    const rows = await prisma.scannerMarcacao.findMany({ where, orderBy: { criadoEm: "desc" }, take: 200 })
    const contacts = rows.length
      ? await db().crmContact.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.contactId))] } },
          select: { id: true, name: true, pushName: true, phone: true },
        })
      : []
    const byId = new Map(contacts.map((c) => [c.id, c]))
    const totais = { qualificado: 0, orcamento: 0, venda: 0, valor_vendas: 0 }
    const marcacoes = rows.map((r) => {
      if (!r.desfeitoEm) {
        totais[r.tipo] = (totais[r.tipo] || 0) + 1
        if (r.tipo === "venda") totais.valor_vendas += Number(r.valor) || 0
      }
      const c = byId.get(r.contactId)
      return {
        marcacao_id: r.id,
        tipo: r.tipo,
        valor: r.valor,
        data_real: formatSp(r.eventTime),
        marcado_em: formatSp(r.criadoEm),
        ...contactLabel(c, r.conversationId),
        evidencia_message_id: r.evidenciaMessageId,
        meta_enviado: r.metaEnviado,
        automatico_da_venda: r.parentId || null,
        desfeita_em: r.desfeitoEm ? formatSp(r.desfeitoEm) : null,
        por: r.actorEmail,
      }
    })
    totais.valor_vendas = Math.round(totais.valor_vendas * 100) / 100
    return { retornados: marcacoes.length, totais_ativos: totais, marcacoes }
  })
}

// ---------------------------------------------------------------- ver_midia

/**
 * Devolve { ok, info, image?: { base64, mime }, pdf_texto? } — o servidor MCP monta o conteúdo de imagem.
 */
async function verMidia(actor, args = {}) {
  return withMarkScope(actor, args, "ver_midia", { write: false }, async (scope) => {
    const id = str(args.message_id)
    if (!id) return erro("Informe message_id (da ver_conversa ou candidatos_marcacao).")
    const msg = await db().crmMessage.findFirst({ where: { id, userId: scope.accountId } })
    if (!msg) return erro("Mensagem não encontrada nesta conta.")
    const kind = normalizeMessageMediaKind(msg.type)
    if (kind !== "image" && kind !== "document") return erro(`Mensagem não é imagem/documento (tipo: ${msg.type}).`)

    const info = {
      message_id: msg.id,
      conversation_id: msg.conversationId,
      autor: msg.fromMe ? "nos" : "lead",
      horario: formatSp(msg.timestamp),
      tipo: kind,
      mime: msg.mediaMime || null,
      legenda: msg.body ? truncateText(maskPhonesInText(msg.body), 300) : null,
    }
    let media
    try {
      media = await loadAudioPayloadForMessage(getMcpCrmDeps(), msg)
    } catch (err) {
      return erro(`Não foi possível baixar a mídia: ${String(err?.message || err).slice(0, 160)}`, { info })
    }
    if (!media?.base64) return erro("Mídia indisponível (expirou no WhatsApp ou não foi salva).", { info })
    const mime = String(media.mimetype || msg.mediaMime || (kind === "image" ? "image/jpeg" : "application/octet-stream"))
      .split(";")[0]
      .trim()
    const bytes = Math.floor((String(media.base64).length * 3) / 4)
    if (bytes > MAX_MEDIA_BYTES) return erro(`Mídia grande demais (${Math.round(bytes / 1024)} KB).`, { info })

    if (mime === "application/pdf") {
      let texto = null
      try {
        const pdfParse = require("pdf-parse")
        const parsed = await pdfParse(Buffer.from(media.base64, "base64"))
        texto = truncateText(maskPhonesInText(String(parsed?.text || "").trim()), 4000)
      } catch (err) {
        texto = null
        info.aviso_pdf = `não foi possível ler o PDF (${String(err?.message || err).slice(0, 100)})`
      }
      return { ok: true, info: { ...info, mime }, pdf_texto: texto || "(PDF sem texto extraível — provavelmente imagem escaneada)" }
    }
    if (!mime.startsWith("image/")) {
      return { ok: true, info: { ...info, mime }, aviso: "Documento não é imagem nem PDF; conteúdo não exibido." }
    }
    return { ok: true, info: { ...info, mime }, image: { base64: media.base64, mime } }
  })
}

// ---------------------------------------------------------------- candidatos_marcacao

function parseRangeDate(value, endOfDay) {
  const s = str(value)
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}-03:00`)
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

async function candidatosMarcacao(actor, args = {}) {
  return withMarkScope(actor, args, "candidatos_marcacao", { write: false }, async (scope) => {
    const accountId = scope.accountId
    const desde = parseRangeDate(args.desde, false)
    const ate = parseRangeDate(args.ate, true)
    if (!desde || !ate) return erro("Informe desde e ate (YYYY-MM-DD).")
    const tipoFiltro = str(args.tipo).toLowerCase() || null
    if (tipoFiltro && !["qualificado", "orcamento", "venda"].includes(tipoFiltro)) {
      return erro("tipo deve ser qualificado | orcamento | venda.")
    }
    const limite = Math.min(100, Math.max(1, Number(args.limite) || 30))
    const minResp = Number(args.min_respostas_lead) > 0 ? Math.floor(Number(args.min_respostas_lead)) : scannerQualificadoMinRespostas(accountId)

    const rows = await db().$queryRaw`
      WITH conv AS (
        SELECT DISTINCT m."conversationId" AS cid
        FROM "CrmMessage" m
        JOIN "CrmConversation" c ON c."id" = m."conversationId"
        WHERE m."userId" = ${accountId}
          AND m."timestamp" >= ${desde} AND m."timestamp" <= ${ate}
          AND c."remoteJid" NOT LIKE '%@g.us'
          AND c."status" <> 'archived'
      ),
      firsts AS (
        SELECT m."conversationId" AS cid, MIN(m."timestamp") FILTER (WHERE m."fromMe") AS first_our
        FROM "CrmMessage" m JOIN conv ON conv.cid = m."conversationId"
        WHERE m."userId" = ${accountId}
        GROUP BY m."conversationId"
      )
      SELECT m."conversationId" AS cid,
        COUNT(*) FILTER (WHERE NOT m."fromMe")::int AS lead_msgs,
        COUNT(*) FILTER (WHERE m."fromMe")::int AS our_msgs,
        COUNT(*) FILTER (WHERE NOT m."fromMe" AND f.first_our IS NOT NULL AND m."timestamp" > f.first_our)::int AS lead_after_our,
        MAX(m."timestamp") AS last_at,
        (ARRAY_AGG(m."id" ORDER BY m."timestamp" DESC) FILTER (
          WHERE NOT m."fromMe" AND (m."type" ILIKE '%image%' OR m."type" ILIKE '%document%') AND m."type" NOT ILIKE '%sticker%'
        ))[1:5] AS media_ids,
        (ARRAY_AGG(m."id" ORDER BY m."timestamp" DESC) FILTER (
          WHERE NOT m."fromMe" AND m."body" ~* ${PAY_REGEX}
        ))[1:3] AS pay_ids,
        (ARRAY_AGG(m."id" ORDER BY m."timestamp" DESC) FILTER (
          WHERE m."fromMe" AND m."body" ~* ${PRICE_REGEX}
        ))[1:3] AS price_ids
      FROM "CrmMessage" m
      JOIN firsts f ON f.cid = m."conversationId"
      WHERE m."userId" = ${accountId}
      GROUP BY m."conversationId"
    `
    const convoIds = rows.map((r) => r.cid)
    if (!convoIds.length) {
      return { retornados: 0, conversas_no_periodo: 0, candidatos: [], criterio_qualificado: `lead respondeu >= ${minResp}x depois da 1ª resposta nossa` }
    }

    const convos = await db().crmConversation.findMany({
      where: { id: { in: convoIds }, userId: accountId },
      select: {
        id: true,
        contactId: true,
        contact: {
          select: {
            id: true,
            name: true,
            pushName: true,
            phone: true,
            customFields: true,
            conversationStartedEventSentAt: true,
            archived: true,
            tags: { select: { tag: { select: { name: true } } } },
          },
        },
      },
    })
    const convoById = new Map(convos.map((c) => [c.id, c]))
    const contactIds = convos.map((c) => c.contactId).filter(Boolean)
    const acts = contactIds.length
      ? await db().crmContactActivity.findMany({
          where: { userId: accountId, contactId: { in: contactIds }, type: { in: ["quote_saved", "purchase_confirmed"] } },
          select: { contactId: true, type: true, payload: true, createdAt: true },
        })
      : []
    const money = new Map()
    for (const a of acts) {
      if (!money.has(a.contactId)) money.set(a.contactId, { quote: null, sales: 0, salesTotal: 0, lastSaleAt: null })
      const s = money.get(a.contactId)
      if (a.type === "quote_saved") s.quote = Number(a.payload?.amount) || 0
      if (a.type === "purchase_confirmed") {
        s.sales += 1
        s.salesTotal += Number(a.payload?.amount) || 0
        if (!s.lastSaleAt || a.createdAt > s.lastSaleAt) s.lastSaleAt = a.createdAt
      }
    }

    const evIds = [...new Set(rows.flatMap((r) => [...(r.media_ids || []), ...(r.pay_ids || []), ...(r.price_ids || [])]))]
    const evMsgs = evIds.length
      ? await db().crmMessage.findMany({
          where: { id: { in: evIds }, userId: accountId },
          select: { id: true, fromMe: true, timestamp: true, type: true, body: true },
        })
      : []
    const evById = new Map(evMsgs.map((m) => [m.id, m]))

    const prioridade = { venda: 3, orcamento: 2, qualificado: 1 }
    const all = []
    for (const r of rows) {
      const c = convoById.get(r.cid)
      if (!c?.contact || c.contact.archived) continue
      const contact = c.contact
      const m = money.get(contact.id) || { quote: null, sales: 0, salesTotal: 0, lastSaleAt: null }
      const temQualificado = (contact.tags || []).some((t) => isQualifiedTagName(t.tag?.name))
      const tipos = []
      const motivos = []

      const vendaEv = [...(r.media_ids || []), ...(r.pay_ids || [])]
        .map((id) => evById.get(id))
        .filter(Boolean)
        .filter((e) => !m.lastSaleAt || new Date(e.timestamp) > new Date(m.lastSaleAt))
      if (vendaEv.length) {
        tipos.push("venda")
        motivos.push(
          `lead mandou ${(r.media_ids || []).length ? "imagem/documento" : ""}${(r.media_ids || []).length && (r.pay_ids || []).length ? " e " : ""}${(r.pay_ids || []).length ? "mensagem de pagamento" : ""}${m.lastSaleAt ? " depois da última venda registrada" : " e não há venda registrada"}`,
        )
      }
      if (m.quote == null && (r.price_ids || []).length) {
        tipos.push("orcamento")
        motivos.push("atendente mandou valor em R$ e não há orçamento registrado")
      }
      if (!temQualificado && r.lead_after_our >= minResp) {
        tipos.push("qualificado")
        motivos.push(`lead respondeu ${r.lead_after_our}x depois da 1ª resposta nossa`)
      }
      if (!tipos.length) continue
      if (tipoFiltro && !tipos.includes(tipoFiltro)) continue

      const evidencias = [
        ...vendaEv.map((e) => ({ uso: "venda", ...evidenceInfo(e) })),
        ...(r.price_ids || [])
          .map((id) => evById.get(id))
          .filter(Boolean)
          .map((e) => ({ uso: "orcamento", ...evidenceInfo(e) })),
      ]
      all.push({
        score: Math.max(...tipos.map((t) => prioridade[t])),
        last_at: r.last_at,
        item: {
          ...contactLabel(contact, c.id),
          contact_id: contact.id,
          origem: isAdsContact(contact) ? "anuncio_ctwa" : "organico",
          tipos_sugeridos: tipos,
          motivos,
          ja_marcado: {
            qualificado: temQualificado,
            orcamento: m.quote != null ? { valor: m.quote } : null,
            vendas: m.sales ? { quantidade: m.sales, total: Math.round(m.salesTotal * 100) / 100, ultima: formatSp(m.lastSaleAt) } : null,
          },
          mensagens: { lead: r.lead_msgs, nos: r.our_msgs, lead_depois_da_1a_resposta: r.lead_after_our },
          ultima_mensagem: formatSp(r.last_at),
          evidencias,
        },
      })
    }
    all.sort((a, b) => b.score - a.score || new Date(b.last_at) - new Date(a.last_at))
    const page = all.slice(0, limite)

    // 1ª mensagem do lead (para avaliar origem/tráfego) só da página.
    const pageIds = page.map((p) => p.item.conversation_id)
    if (pageIds.length) {
      const firsts = await db().$queryRaw`
        SELECT DISTINCT ON ("conversationId") "conversationId", "body", "timestamp"
        FROM "CrmMessage"
        WHERE "userId" = ${accountId} AND "fromMe" = false AND "conversationId" IN (${Prisma.join(pageIds)})
        ORDER BY "conversationId", "timestamp" ASC
      `
      const fm = new Map(firsts.map((f) => [f.conversationId, f]))
      for (const p of page) {
        const f = fm.get(p.item.conversation_id)
        p.item.primeira_mensagem_lead = f
          ? { horario: formatSp(f.timestamp), texto: f.body ? truncateText(maskPhonesInText(f.body), 160) : null }
          : null
      }
    }

    const contagem = { venda: 0, orcamento: 0, qualificado: 0 }
    for (const a of all) for (const t of a.item.tipos_sugeridos) contagem[t] += 1
    return {
      periodo: { desde: formatSp(desde), ate: formatSp(ate) },
      conversas_no_periodo: rows.length,
      candidatos_total: all.length,
      por_tipo: contagem,
      retornados: page.length,
      criterio_qualificado: `lead respondeu >= ${minResp}x depois da 1ª resposta nossa`,
      nota: "Sinais automáticos, não conclusões. Confirme lendo a conversa (ver_conversa) e o comprovante (ver_midia) antes de marcar.",
      candidatos: page.map((p) => p.item),
    }
  })
}

module.exports = {
  candidatosMarcacao,
  verMidia,
  marcarQualificado,
  registrarOrcamento,
  registrarVenda,
  desfazerMarcacao,
  listarMarcacoes,
  // testes
  parseEventTime,
  parseAmount,
  isDryRun,
}

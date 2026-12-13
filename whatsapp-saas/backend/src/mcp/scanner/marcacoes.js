/**
 * Scanner — ferramentas de ESCRITA (marcações retroativas nativas).
 *
 * marcar_qualificado | registrar_orcamento | registrar_venda | desfazer_marcacao | listar_marcacoes
 *
 * Regras:
 * - Reutiliza os serviços nativos (saveContactQuote, confirmContactPurchase, addContactTagLink,
 *   logContactActivity, deleteContactActivity, track*Event) — sem INSERT paralelo.
 * - Nunca dispara fluxo nem envia mensagem: io = null + suppressSideEffects = true; a tag
 *   QUALIFICADO é aplicada sem fluxos tag_added, sem SDR auto-off e sem espelho no WhatsApp.
 * - dry_run = true por padrão: só calcula o plano, nada é gravado no CRM.
 * - Trava: SCANNER_WRITE_ENABLED + SCANNER_WRITE_CONTAS (inclusive para dry_run).
 * - Datas: tudo gravado com event_time (data real), não com "agora".
 * - Meta: enviar_meta=false por padrão. event_time > 7 dias → não envia (grava só no CRM).
 *   event_id = o nativo do CRM (determinístico): vesto-lead-qualified-{contato},
 *   vesto-quote-{contato}, vesto-purchase-{contato}-{vendaId}. ctwa_clid entra automático.
 * - Funil (D1): qualifiedEventSentAt / quoteEventSentAt recebem o event_time mesmo sem envio
 *   à Meta, para a Visão geral contar a marcação no dia certo.
 */

const { checkScannerWriteAllowed } = require("./config")
const { contactCtwaClid } = require("./origin")
const { formatSp } = require("./mask")

const TIPOS = ["qualificado", "orcamento", "venda"]
const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS
const DUP_WINDOW_MS = 3 * DAY_MS

function defaultDeps() {
  const { prisma } = require("../../lib/prisma")
  const activity = require("../../lib/crmContactActivity")
  const metaConv = require("../../lib/metaConversions")
  return {
    prisma,
    now: () => new Date(),
    services: {
      saveContactQuote: activity.saveContactQuote,
      confirmContactPurchase: activity.confirmContactPurchase,
      addContactTagLink: activity.addContactTagLink,
      logContactActivity: activity.logContactActivity,
      deleteContactActivity: activity.deleteContactActivity,
    },
    meta: {
      trackLeadQualifiedEvent: metaConv.trackLeadQualifiedEvent,
      trackCrmQuoteEvent: metaConv.trackCrmQuoteEvent,
      trackCrmPurchaseEvent: metaConv.trackCrmPurchaseEvent,
      isEventTimeExpired: metaConv.isEventTimeExpired,
      readiness: async (userId, kind) => {
        try {
          const { integration } = await metaConv.resolveMetaIntegrationForTracking(prisma, userId)
          if (!integration?.enabled) return { ativo: false, motivo: "integração Meta desativada" }
          if (kind === "quote" && !integration.sendQuotes) return { ativo: false, motivo: "envio de Quote desativado" }
          if (kind === "purchase" && !integration.sendPurchases) {
            return { ativo: false, motivo: "envio de Purchase desativado" }
          }
          if (!integration.pixelId || !integration.accessToken) return { ativo: false, motivo: "pixel/token não configurados" }
          return { ativo: true }
        } catch (err) {
          return { ativo: false, motivo: `não verificado (${String(err?.message || err).slice(0, 80)})` }
        }
      },
    },
  }
}

function resolveDeps(deps) {
  if (!deps) return defaultDeps()
  const base = deps.prisma && deps.services && deps.meta ? {} : defaultDeps()
  return { ...base, ...deps, now: deps.now || base.now || (() => new Date()) }
}

class ScannerWriteError extends Error {}
function fail(msg) {
  throw new ScannerWriteError(msg)
}

function isTrue(v, fallback) {
  if (v === undefined || v === null || v === "") return fallback
  if (typeof v === "boolean") return v
  const s = String(v).trim().toLowerCase()
  return s === "true" || s === "1" || s === "sim" || s === "yes"
}

function parseValor(v) {
  const n = Math.round(Number(String(v ?? "").replace(/\s/g, "").replace(",", ".")) * 100) / 100
  if (!Number.isFinite(n) || n <= 0) fail("valor inválido (número > 0, ex.: 189.90).")
  return n
}

/** ISO com ou sem fuso; sem fuso assume America/Sao_Paulo (-03:00). */
function parseEventTime(raw, now) {
  if (raw == null || raw === "") return null
  if (raw instanceof Date) return raw
  let s = String(raw).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) fail("event_time precisa de hora (ex.: 2026-12-01T14:32 ou ISO completo).")
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s = `${s.replace(" ", "T")}-03:00`
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) fail(`event_time inválido: ${raw}`)
  if (d.getTime() > now.getTime() + 5 * MINUTE_MS) fail("event_time no futuro.")
  if (d.getTime() < now.getTime() - 5 * 365 * DAY_MS) fail("event_time com mais de 5 anos.")
  return d
}

function idemKey(accountId, tipo, evidenciaId) {
  return `${accountId}:${tipo}:${evidenciaId}`
}

function contactLabel(c) {
  return c?.name || c?.pushName || "Sem nome"
}

/** contato = CrmContact.id | conversation_id | telefone (dígitos). */
async function resolveContact(prisma, accountId, contatoRaw) {
  const q = String(contatoRaw || "").trim()
  if (!q) fail("Parâmetro contato é obrigatório (id do contato, conversation_id ou telefone).")
  let contact = await prisma.crmContact.findFirst({
    where: { id: q, userId: accountId },
    include: { tags: { include: { tag: true } }, conversation: true },
  })
  if (!contact) {
    const convo = await prisma.crmConversation.findFirst({ where: { id: q, userId: accountId } })
    if (convo) {
      contact = await prisma.crmContact.findFirst({
        where: { id: convo.contactId, userId: accountId },
        include: { tags: { include: { tag: true } }, conversation: true },
      })
    }
  }
  if (!contact) {
    const digits = q.replace(/\D/g, "")
    if (digits.length >= 8) {
      const rows = await prisma.crmContact.findMany({
        where: { userId: accountId, phone: { contains: digits } },
        include: { tags: { include: { tag: true } }, conversation: true },
        take: 3,
      })
      if (rows.length > 1) fail("Telefone ambíguo nesta conta — use o id do contato ou conversation_id.")
      contact = rows[0] || null
    }
  }
  if (!contact) fail(`Contato não encontrado nesta conta: ${q}`)
  return contact
}

/** evidencia = CrmMessage.id (ou messageId do WhatsApp) da conversa do contato. */
async function resolveEvidence(prisma, accountId, contact, evidenciaRaw) {
  const id = String(evidenciaRaw || "").trim()
  if (!id) fail("evidencia_message_id é obrigatório (message_id da ver_conversa/candidatos_marcacao).")
  const convoId = contact.conversation?.id
  if (!convoId) fail("Contato sem conversa no CRM — não há como vincular evidência.")
  let msg = await prisma.crmMessage.findFirst({ where: { id, userId: accountId, conversationId: convoId } })
  if (!msg) msg = await prisma.crmMessage.findFirst({ where: { messageId: id, userId: accountId, conversationId: convoId } })
  if (!msg) fail("evidencia_message_id não pertence à conversa deste contato.")
  return msg
}

function metaDecision({ enviarMeta, eventTime, meta, now }) {
  if (!enviarMeta) return { enviar: false, motivo: "enviar_meta=false — grava só no CRM" }
  const sec = Math.floor(eventTime.getTime() / 1000)
  const nowSec = Math.floor(now.getTime() / 1000)
  if (meta.isEventTimeExpired(sec, nowSec)) {
    const dias = Math.round((nowSec - sec) / 86400)
    return {
      enviar: false,
      expirado: true,
      motivo: `event_time tem ${dias} dias (> 7) — a Meta rejeitaria; NÃO enviado, gravado só no CRM.`,
    }
  }
  return { enviar: true }
}

function hasQualifiedTag(contact) {
  return (contact.tags || []).some((l) => String(l.tag?.name || "").trim().toUpperCase() === "QUALIFICADO")
}

async function findActiveMark(prisma, key) {
  return prisma.scannerMarcacao.findFirst({ where: { chaveIdem: key, desfeitoEm: null } })
}

function formatMark(row) {
  if (!row) return null
  return {
    marcacao_id: row.id,
    tipo: row.tipo,
    contato_id: row.contatoId,
    valor: row.valor != null ? Number(row.valor) : null,
    event_time: formatSp(row.eventTime),
    event_time_iso: row.eventTime?.toISOString?.() || null,
    evidencia_message_id: row.evidenciaMessageId,
    status: row.dryRun ? "dry_run" : row.desfeitoEm ? "desfeita" : "ativa",
    meta_enviado: Boolean(row.metaEnviado),
    meta_resposta: row.metaResposta || null,
    objetos: row.objetos || null,
    admin: row.admin,
    criado_em: formatSp(row.criadoEm),
    desfeito_em: row.desfeitoEm ? formatSp(row.desfeitoEm) : null,
  }
}

function summarizeTracking(t) {
  if (!t) return null
  return {
    enviado: Boolean(t.sent),
    ...(t.skipped ? { pulado: true, motivo: t.reason || null } : {}),
    ...(t.eventId ? { event_id: t.eventId } : {}),
    ...(t.eventName ? { evento: t.eventName } : {}),
    ...(t.error ? { erro: String(t.error).slice(0, 300) } : {}),
    ...(t.message ? { mensagem: String(t.message).slice(0, 300) } : {}),
  }
}

/** Grava a linha de auditoria/idempotência. Em marcação real, claim pela chave única. */
async function createMarkRow(prisma, { actor, accountId, contact, tipo, valor, eventTime, evidence, dryRun, objetos }) {
  try {
    return await prisma.scannerMarcacao.create({
      data: {
        admin: String(actor?.email || "desconhecido").toLowerCase(),
        adminUserId: actor?.userId || null,
        contaId: accountId,
        contatoId: contact.id,
        tipo,
        valor: valor != null ? valor : null,
        eventTime,
        evidenciaMessageId: evidence.id,
        chaveIdem: dryRun ? null : idemKey(accountId, tipo, evidence.id),
        objetos: objetos || null,
        dryRun: Boolean(dryRun),
      },
    })
  } catch (err) {
    if (err?.code === "P2002") return null // corrida: outra chamada já registrou
    throw err
  }
}

/** Contexto comum: trava, contato, evidência, event_time, idempotência. */
async function prepare(d, { actor, accountId, args, tipo }) {
  const gate = checkScannerWriteAllowed(accountId)
  if (!gate.ok) return { early: { ok: false, erro: gate.erro, trava: true } }

  const now = d.now()
  const contact = await resolveContact(d.prisma, accountId, args.contato)
  const evidence = await resolveEvidence(d.prisma, accountId, contact, args.evidencia_message_id)
  const eventTime = parseEventTime(args.event_time, now) || evidence.timestamp
  const dryRun = isTrue(args.dry_run, true)
  const enviarMeta = isTrue(args.enviar_meta, false)

  const existing = await findActiveMark(d.prisma, idemKey(accountId, tipo, evidence.id))
  if (existing) {
    return {
      early: {
        ok: true,
        status: "ja_registrado",
        mensagem: `Já existe marcação ${tipo} ativa para esta evidência — nada foi feito.`,
        marcacao: formatMark(existing),
      },
    }
  }
  return { now, contact, evidence, eventTime, dryRun, enviarMeta }
}

function baseResult({ tipo, dryRun, contact, evidence, eventTime }) {
  return {
    ok: true,
    tipo,
    dry_run: dryRun,
    contato: { id: contact.id, nome: contactLabel(contact) },
    evidencia: {
      message_id: evidence.id,
      horario: formatSp(evidence.timestamp),
      autor: evidence.fromMe ? "atendente" : "lead",
    },
    event_time: formatSp(eventTime),
    event_time_iso: eventTime.toISOString(),
  }
}

// ------------------------------------------------------------------ qualificado

async function ensureQualifiedTag(prisma, userId) {
  const { QUALIFIED_TAG_NAME, QUALIFIED_TAG_COLOR } = require("../../lib/crmDefaults")
  const existing = await prisma.crmTag.findFirst({
    where: { userId, name: { equals: QUALIFIED_TAG_NAME, mode: "insensitive" } },
  })
  if (existing) return existing
  return prisma.crmTag.create({ data: { userId, name: QUALIFIED_TAG_NAME, color: QUALIFIED_TAG_COLOR } })
}

async function marcarQualificadoCore({ actor, accountId, args = {}, deps } = {}) {
  const d = resolveDeps(deps)
  const ctx = await prepare(d, { actor, accountId, args, tipo: "qualificado" })
  if (ctx.early) return ctx.early
  const { now, contact, evidence, eventTime, dryRun, enviarMeta } = ctx

  if (hasQualifiedTag(contact)) {
    return {
      ok: true,
      status: "ja_marcado",
      mensagem: "Contato já tem a tag QUALIFICADO — nada foi feito.",
      contato: { id: contact.id, nome: contactLabel(contact) },
    }
  }

  const decision = metaDecision({ enviarMeta, eventTime, meta: d.meta, now })
  const result = baseResult({ tipo: "qualificado", dryRun, contact, evidence, eventTime })
  const plano = {
    aplicar_tag: "QUALIFICADO",
    atividade: { tipo: "tag_added", data: formatSp(eventTime) },
    funil_qualifiedEventSentAt: contact.qualifiedEventSentAt
      ? `mantém ${formatSp(contact.qualifiedEventSentAt)} (já preenchido)`
      : `define ${formatSp(eventTime)}`,
    meta: decision.enviar
      ? {
          enviaria: !contact.qualifiedEventSentAt,
          evento: "LeadQualified",
          event_id: `vesto-lead-qualified-${contact.id}`,
          event_time: eventTime.toISOString(),
          inclui_ctwa_clid: Boolean(contactCtwaClid(contact)),
          ...(contact.qualifiedEventSentAt ? { motivo: "LeadQualified já enviado antes para este contato" } : {}),
        }
      : { enviaria: false, motivo: decision.motivo },
    fluxos: "nenhum (suprimidos)",
    mensagens: "nenhuma",
    etiqueta_whatsapp: "não espelhada",
  }

  if (dryRun) {
    if (enviarMeta && decision.enviar) plano.meta.integracao = await d.meta.readiness(accountId, "qualified")
    const row = await createMarkRow(d.prisma, { actor, accountId, contact, tipo: "qualificado", eventTime, evidence, dryRun: true, objetos: { plano } })
    return { ...result, status: "dry_run", marcacao_id: row?.id || null, plano, ...(decision.expirado ? { aviso: decision.motivo } : {}) }
  }

  const row = await createMarkRow(d.prisma, { actor, accountId, contact, tipo: "qualificado", eventTime, evidence, dryRun: false })
  if (!row) return { ok: true, status: "ja_registrado", mensagem: "Marcação concorrente já registrada — nada foi feito." }

  const objetos = { qualifiedEventSentAtAntes: contact.qualifiedEventSentAt ? contact.qualifiedEventSentAt.toISOString() : null }
  try {
    const tag = await ensureQualifiedTag(d.prisma, accountId)
    const link = await d.services.addContactTagLink(d.prisma, contact.id, tag.id)
    objetos.tagId = tag.id
    objetos.tagLinkCriado = Boolean(link.created)
    if (link.created) {
      const act = await d.services.logContactActivity(d.prisma, {
        userId: accountId,
        contactId: contact.id,
        type: "tag_added",
        payload: { tagId: tag.id, tagName: tag.name },
        at: eventTime,
      })
      objetos.tagActivityId = act?.id || null
    }

    let tracking = null
    if (decision.enviar) {
      const fresh = await d.prisma.crmContact.findUnique({ where: { id: contact.id } })
      tracking = await d.meta.trackLeadQualifiedEvent(d.prisma, { userId: accountId, contact: fresh, eventTime })
    }
    // Funil (D1): campo com a data real, com ou sem envio à Meta.
    // (Se a Meta aceitou, o nativo gravou "agora" — sobrescreve com a data real.)
    if (!contact.qualifiedEventSentAt && tracking?.reason !== "already_sent") {
      await d.prisma.crmContact.update({ where: { id: contact.id }, data: { qualifiedEventSentAt: eventTime } })
      objetos.qualifiedEventSentAtDefinido = eventTime.toISOString()
    }

    const metaResp = tracking ? summarizeTracking(tracking) : { enviado: false, motivo: decision.motivo }
    const saved = await d.prisma.scannerMarcacao.update({
      where: { id: row.id },
      data: { objetos, metaEnviado: Boolean(tracking?.sent), metaResposta: metaResp },
    })
    return {
      ...result,
      status: "aplicado",
      marcacao_id: saved.id,
      criado: objetos,
      meta: metaResp,
      ...(decision.expirado ? { aviso: decision.motivo } : {}),
    }
  } catch (err) {
    await rollbackFailedMark(d, row, objetos, "qualificado", accountId, contact.id)
    throw err
  }
}

// ------------------------------------------------------------------ orçamento

async function applyQuote(d, { accountId, contact, valor, eventTime, decision }) {
  const quoteSentBefore = contact.quoteEventSentAt || null
  const res = await d.services.saveContactQuote(d.prisma, null, {
    userId: accountId,
    contactId: contact.id,
    amount: valor,
    actorUserId: accountId,
    actorName: null,
    at: eventTime,
    skipMeta: true,
    suppressSideEffects: true,
  })
  if (res?.error) fail(`Falha ao registrar orçamento: ${res.error}`)
  const objetos = {
    quoteActivityId: res.quoteActivityId,
    quoteTagId: res.quoteTagId,
    quoteTagLinkCriado: Boolean(res.quoteTagLinkCreated),
    orcamentoAnterior: res.previousQuoteActivity
      ? {
          activityId: res.previousQuoteActivity.id,
          payload: res.previousQuoteActivity.payload,
          createdAt: new Date(res.previousQuoteActivity.createdAt).toISOString(),
        }
      : null,
    customQuoteAnterior: res.previousCustomQuote || null,
    quoteEventSentAtAntes: quoteSentBefore ? new Date(quoteSentBefore).toISOString() : null,
  }

  let tracking = null
  if (decision.enviar) {
    const fresh = await d.prisma.crmContact.findUnique({ where: { id: contact.id } })
    tracking = await d.meta.trackCrmQuoteEvent(d.prisma, { userId: accountId, contact: fresh, amount: valor, eventTime })
  }
  if (!quoteSentBefore && (!tracking || tracking.reason !== "already_sent")) {
    await d.prisma.crmContact.update({ where: { id: contact.id }, data: { quoteEventSentAt: eventTime } })
    objetos.quoteEventSentAtDefinido = eventTime.toISOString()
  }
  return { objetos, tracking }
}

async function registrarOrcamentoCore({ actor, accountId, args = {}, deps } = {}) {
  const d = resolveDeps(deps)
  const ctx = await prepare(d, { actor, accountId, args, tipo: "orcamento" })
  if (ctx.early) return ctx.early
  const { now, contact, evidence, eventTime, dryRun, enviarMeta } = ctx
  const valor = parseValor(args.valor)
  const decision = metaDecision({ enviarMeta, eventTime, meta: d.meta, now })
  const result = baseResult({ tipo: "orcamento", dryRun, contact, evidence, eventTime })

  const currentQuote = await d.prisma.crmContactActivity.findFirst({
    where: { contactId: contact.id, userId: accountId, type: "quote_saved" },
    orderBy: { createdAt: "desc" },
  })
  const avisos = []
  if (currentQuote) {
    avisos.push(
      `Contato já tem orçamento (${currentQuote.payload?.amount ?? "?"} em ${formatSp(currentQuote.createdAt)}). ` +
        "O CRM guarda 1 orçamento por contato: este SUBSTITUI o atual (desfazer restaura o anterior).",
    )
  }
  if (decision.expirado) avisos.push(decision.motivo)

  const plano = {
    orcamento: { valor, data: formatSp(eventTime), substitui_atual: Boolean(currentQuote) },
    tag: "Orçamento",
    funil_quoteEventSentAt: contact.quoteEventSentAt
      ? `mantém ${formatSp(contact.quoteEventSentAt)} (já preenchido)`
      : `define ${formatSp(eventTime)}`,
    meta: decision.enviar
      ? {
          enviaria: !contact.quoteEventSentAt,
          evento: "Quote",
          event_id: `vesto-quote-${contact.id}`,
          valor,
          event_time: eventTime.toISOString(),
          inclui_ctwa_clid: Boolean(contactCtwaClid(contact)),
          ...(contact.quoteEventSentAt ? { motivo: "Quote já enviado antes para este contato (1 por contato)" } : {}),
        }
      : { enviaria: false, motivo: decision.motivo },
    etapa_kanban: "não muda (comportamento nativo)",
    fluxos: "nenhum (suprimidos)",
    mensagens: "nenhuma",
  }

  if (dryRun) {
    if (enviarMeta && decision.enviar) plano.meta.integracao = await d.meta.readiness(accountId, "quote")
    const row = await createMarkRow(d.prisma, { actor, accountId, contact, tipo: "orcamento", valor, eventTime, evidence, dryRun: true, objetos: { plano } })
    return { ...result, status: "dry_run", marcacao_id: row?.id || null, plano, avisos }
  }

  const row = await createMarkRow(d.prisma, { actor, accountId, contact, tipo: "orcamento", valor, eventTime, evidence, dryRun: false })
  if (!row) return { ok: true, status: "ja_registrado", mensagem: "Marcação concorrente já registrada — nada foi feito." }
  let objetos = {}
  try {
    const applied = await applyQuote(d, { accountId, contact, valor, eventTime, decision })
    objetos = applied.objetos
    const metaResp = applied.tracking ? summarizeTracking(applied.tracking) : { enviado: false, motivo: decision.motivo }
    const saved = await d.prisma.scannerMarcacao.update({
      where: { id: row.id },
      data: { objetos, metaEnviado: Boolean(applied.tracking?.sent), metaResposta: metaResp },
    })
    return { ...result, status: "aplicado", marcacao_id: saved.id, criado: objetos, meta: metaResp, avisos }
  } catch (err) {
    await rollbackFailedMark(d, row, objetos, "orcamento", accountId, contact.id)
    throw err
  }
}

// ------------------------------------------------------------------ venda

async function registrarVendaCore({ actor, accountId, args = {}, deps } = {}) {
  const d = resolveDeps(deps)
  const ctx = await prepare(d, { actor, accountId, args, tipo: "venda" })
  if (ctx.early) return ctx.early
  const { now, contact, evidence, eventTime, dryRun, enviarMeta } = ctx
  const valor = parseValor(args.valor)
  const criarOrcamento = isTrue(args.criar_orcamento_se_faltar, true)
  const tipoCliente = args.tipo_cliente === "returning" ? "returning" : "new"
  const decision = metaDecision({ enviarMeta, eventTime, meta: d.meta, now })
  const result = baseResult({ tipo: "venda", dryRun, contact, evidence, eventTime })
  const avisos = []

  // Comprovante reenviado: mesma venda (contato + valor) em ±3 dias.
  const nearby = await d.prisma.crmContactActivity.findMany({
    where: {
      contactId: contact.id,
      userId: accountId,
      type: "purchase_confirmed",
      createdAt: { gte: new Date(eventTime.getTime() - DUP_WINDOW_MS), lte: new Date(eventTime.getTime() + DUP_WINDOW_MS) },
    },
  })
  const dups = nearby.filter((a) => Math.abs(Number(a.payload?.amount) - valor) < 0.005)
  if (dups.length) {
    avisos.push(
      `ATENÇÃO: já existe venda de ${valor} para este contato em ${dups.map((a) => formatSp(a.createdAt)).join(", ")} ` +
        "(janela de 3 dias). Confira se não é o mesmo comprovante reenviado.",
    )
  }

  const anyQuote = await d.prisma.crmContactActivity.findFirst({
    where: { contactId: contact.id, userId: accountId, type: "quote_saved" },
  })
  const precisaOrcamento = !anyQuote && criarOrcamento
  const quoteTime = new Date(eventTime.getTime() - MINUTE_MS)
  const quoteDecision = precisaOrcamento ? metaDecision({ enviarMeta, eventTime: quoteTime, meta: d.meta, now }) : null
  if (decision.expirado) avisos.push(decision.motivo)
  if (!anyQuote && !criarOrcamento) avisos.push("Contato sem orçamento e criar_orcamento_se_faltar=false — só a venda será registrada.")

  const stageInfo = await previewPurchaseStage(d.prisma, accountId, contact)
  const plano = {
    ...(precisaOrcamento
      ? {
          orcamento_antes: {
            valor,
            data: formatSp(quoteTime),
            meta: quoteDecision.enviar
              ? { enviaria: !contact.quoteEventSentAt, evento: "Quote", event_id: `vesto-quote-${contact.id}` }
              : { enviaria: false, motivo: quoteDecision.motivo },
          },
        }
      : {}),
    venda: { valor, data: formatSp(eventTime), tipo_cliente: tipoCliente },
    tag: "Comprou",
    etapa_kanban: stageInfo,
    meta: decision.enviar
      ? {
          enviaria: true,
          evento: "Purchase",
          event_id: `vesto-purchase-${contact.id}-{id da venda criada}`,
          valor,
          event_time: eventTime.toISOString(),
          inclui_ctwa_clid: Boolean(contactCtwaClid(contact)),
        }
      : { enviaria: false, motivo: decision.motivo },
    fluxos: "nenhum (suprimidos)",
    mensagens: "nenhuma",
  }

  if (dryRun) {
    if (enviarMeta && decision.enviar) plano.meta.integracao = await d.meta.readiness(accountId, "purchase")
    const row = await createMarkRow(d.prisma, { actor, accountId, contact, tipo: "venda", valor, eventTime, evidence, dryRun: true, objetos: { plano } })
    return { ...result, status: "dry_run", marcacao_id: row?.id || null, plano, avisos }
  }

  const row = await createMarkRow(d.prisma, { actor, accountId, contact, tipo: "venda", valor, eventTime, evidence, dryRun: false })
  if (!row) return { ok: true, status: "ja_registrado", mensagem: "Marcação concorrente já registrada — nada foi feito." }

  const objetos = {}
  const metaResp = {}
  let metaEnviado = false
  try {
    if (precisaOrcamento) {
      const q = await applyQuote(d, { accountId, contact, valor, eventTime: quoteTime, decision: quoteDecision })
      objetos.orcamentoCriado = { ...q.objetos, eventTime: quoteTime.toISOString() }
      metaResp.orcamento = q.tracking ? summarizeTracking(q.tracking) : { enviado: false, motivo: quoteDecision.motivo }
      if (q.tracking?.sent) metaEnviado = true
    }

    const res = await d.services.confirmContactPurchase(d.prisma, null, {
      userId: accountId,
      contactId: contact.id,
      amount: valor,
      ticket: null,
      customerType: tipoCliente,
      moveToClosed: true,
      actorUserId: accountId,
      actorName: null,
      at: eventTime,
      skipMeta: true,
      suppressSideEffects: true,
    })
    if (res?.error) fail(`Falha ao registrar venda: ${res.error}`)
    objetos.purchaseActivityId = res.purchaseActivityId
    objetos.purchaseTagId = res.purchaseTagId
    objetos.purchaseTagLinkCriado = Boolean(res.purchaseTagLinkCreated)
    objetos.customPurchaseAnterior = res.previousCustomPurchase || null
    objetos.etapa = res.stageMove || null
    objetos.purchaseEventSentAtAntes = contact.purchaseEventSentAt ? new Date(contact.purchaseEventSentAt).toISOString() : null

    if (decision.enviar) {
      const fresh = await d.prisma.crmContact.findUnique({ where: { id: contact.id }, include: { tags: { include: { tag: true } } } })
      const t = await d.meta.trackCrmPurchaseEvent(d.prisma, {
        userId: accountId,
        contact: fresh,
        amount: valor,
        ticket: res.purchaseActivityId,
        activityId: res.purchaseActivityId,
        eventTime,
      })
      metaResp.venda = summarizeTracking(t)
      if (t?.sent) metaEnviado = true
    } else {
      metaResp.venda = { enviado: false, motivo: decision.motivo }
    }

    const saved = await d.prisma.scannerMarcacao.update({
      where: { id: row.id },
      data: { objetos, metaEnviado, metaResposta: metaResp },
    })
    return { ...result, status: "aplicado", marcacao_id: saved.id, criado: objetos, meta: metaResp, avisos }
  } catch (err) {
    await rollbackFailedMark(d, row, objetos, "venda", accountId, contact.id)
    throw err
  }
}

async function previewPurchaseStage(prisma, accountId, contact) {
  // Quadros: a etapa de venda é procurada no quadro padrão (mesma regra de registrar a venda).
  const stages = await prisma.crmKanbanStage.findMany({
    where: require("../../lib/crmQuadros").defaultBoardStageWhere(accountId),
    orderBy: { sortOrder: "asc" },
  })
  const stage = stages.find((s) => /fechado|ganho|vendido/i.test(s.name)) || null
  if (!stage) return "nenhuma etapa de venda (fechado/ganho/vendido) — não move"
  if (contact.conversation?.kanbanStageId === stage.id) return `já está em "${stage.name}"`
  return `move para "${stage.name}" (nativo, sem disparar fluxo de etapa)`
}

// ------------------------------------------------------------------ desfazer

async function undoQualificado(d, accountId, contactId, o) {
  const feito = []
  if (o.tagLinkCriado && o.tagId) {
    await d.prisma.crmContactTag.deleteMany({ where: { contactId, tagId: o.tagId } })
    feito.push("tag QUALIFICADO removida")
  }
  if (o.tagActivityId) {
    await d.prisma.crmContactActivity.deleteMany({ where: { id: o.tagActivityId, contactId } })
    feito.push("atividade tag_added removida")
  }
  if (o.qualifiedEventSentAtDefinido) {
    await d.prisma.crmContact.update({
      where: { id: contactId },
      data: { qualifiedEventSentAt: o.qualifiedEventSentAtAntes ? new Date(o.qualifiedEventSentAtAntes) : null },
    })
    feito.push("funil (qualifiedEventSentAt) restaurado")
  }
  return feito
}

async function undoQuote(d, accountId, contactId, o) {
  const feito = []
  if (!o || !o.quoteActivityId) return feito
  const contact = await d.prisma.crmContact.findFirst({ where: { id: contactId, userId: accountId } })
  const custom = contact?.customFields && typeof contact.customFields === "object" && !Array.isArray(contact.customFields)
    ? { ...contact.customFields }
    : {}
  if (o.orcamentoAnterior) {
    await d.prisma.crmContactActivity.update({
      where: { id: o.orcamentoAnterior.activityId },
      data: { payload: o.orcamentoAnterior.payload, createdAt: new Date(o.orcamentoAnterior.createdAt) },
    })
    if (o.customQuoteAnterior) custom.quote = o.customQuoteAnterior
    else delete custom.quote
    feito.push("orçamento anterior restaurado")
  } else {
    await d.prisma.crmContactActivity.deleteMany({ where: { id: o.quoteActivityId, contactId } })
    delete custom.quote
    if (o.quoteTagLinkCriado && o.quoteTagId) {
      await d.prisma.crmContactTag.deleteMany({ where: { contactId, tagId: o.quoteTagId } })
      feito.push("tag Orçamento removida")
    }
    feito.push("orçamento excluído")
  }
  const data = { customFields: custom }
  if (o.quoteEventSentAtDefinido) data.quoteEventSentAt = o.quoteEventSentAtAntes ? new Date(o.quoteEventSentAtAntes) : null
  await d.prisma.crmContact.update({ where: { id: contactId }, data })
  if (o.quoteEventSentAtDefinido) feito.push("funil (quoteEventSentAt) restaurado")
  return feito
}

async function undoVenda(d, accountId, contactId, o) {
  const feito = []
  if (o.purchaseActivityId) {
    const exists = await d.prisma.crmContactActivity.findFirst({ where: { id: o.purchaseActivityId, contactId } })
    if (exists) {
      await d.services.deleteContactActivity(d.prisma, accountId, contactId, o.purchaseActivityId)
      feito.push("venda excluída")
    }
    if (o.purchaseTagLinkCriado && o.purchaseTagId) {
      const remaining = await d.prisma.crmContactActivity.count({ where: { contactId, userId: accountId, type: "purchase_confirmed" } })
      if (!remaining) {
        await d.prisma.crmContactTag.deleteMany({ where: { contactId, tagId: o.purchaseTagId } })
        feito.push("tag Comprou removida")
      }
    }
  }
  if (o.etapa?.conversationId && o.etapa.toStageId) {
    const convo = await d.prisma.crmConversation.findFirst({ where: { id: o.etapa.conversationId, userId: accountId } })
    if (convo && convo.kanbanStageId === o.etapa.toStageId) {
      await d.prisma.crmConversation.update({ where: { id: convo.id }, data: { kanbanStageId: o.etapa.fromStageId || null } })
      feito.push("etapa do Kanban restaurada")
    } else if (convo) {
      feito.push("etapa NÃO restaurada (lead já foi movido depois)")
    }
    if (o.etapa.activityId) await d.prisma.crmContactActivity.deleteMany({ where: { id: o.etapa.activityId, contactId } })
  }
  if (o.orcamentoCriado) feito.push(...(await undoQuote(d, accountId, contactId, o.orcamentoCriado)))
  return feito
}

/** Falha no meio da aplicação: desfaz o parcial e remove a linha (libera a chave). */
async function rollbackFailedMark(d, row, objetos, tipo, accountId, contactId) {
  try {
    if (tipo === "qualificado") await undoQualificado(d, accountId, contactId, objetos || {})
    if (tipo === "orcamento") await undoQuote(d, accountId, contactId, objetos || {})
    if (tipo === "venda") await undoVenda(d, accountId, contactId, objetos || {})
  } catch (err) {
    console.error("[mcp-scanner] rollback parcial falhou:", err?.message || err)
  }
  await d.prisma.scannerMarcacao.delete({ where: { id: row.id } }).catch(() => {})
}

async function desfazerMarcacaoCore({ actor, args = {}, deps } = {}) {
  const d = resolveDeps(deps)
  void actor
  const id = String(args.marcacao_id || "").trim()
  if (!id) fail("marcacao_id é obrigatório (veja listar_marcacoes).")
  const row = await d.prisma.scannerMarcacao.findFirst({ where: { id } })
  if (!row) fail("Marcação não encontrada.")
  const gate = checkScannerWriteAllowed(row.contaId)
  if (!gate.ok) return { ok: false, erro: gate.erro, trava: true, contaId: row.contaId }
  if (row.dryRun) return { ok: false, erro: "Esta marcação foi só dry_run — não há nada para desfazer." }
  if (row.desfeitoEm) return { ok: true, status: "ja_desfeita", marcacao: formatMark(row) }

  const dryRun = isTrue(args.dry_run, true)
  const o = row.objetos && typeof row.objetos === "object" ? row.objetos : {}
  const avisos = []
  if (row.metaEnviado) {
    avisos.push("O evento já foi enviado à Meta e NÃO pode ser desfeito lá — só o CRM é revertido.")
  }

  if (dryRun) {
    const plano = []
    if (row.tipo === "qualificado") {
      if (o.tagLinkCriado) plano.push("remover tag QUALIFICADO")
      if (o.tagActivityId) plano.push("excluir atividade tag_added")
      if (o.qualifiedEventSentAtDefinido) plano.push("restaurar qualifiedEventSentAt")
    } else if (row.tipo === "orcamento") {
      plano.push(o.orcamentoAnterior ? "restaurar orçamento anterior" : "excluir orçamento (+ tag Orçamento se criada)")
      if (o.quoteEventSentAtDefinido) plano.push("restaurar quoteEventSentAt")
    } else if (row.tipo === "venda") {
      plano.push("excluir venda")
      if (o.purchaseTagLinkCriado) plano.push("remover tag Comprou (se não sobrar outra venda)")
      if (o.etapa) plano.push("voltar etapa do Kanban (se o lead não foi movido depois)")
      if (o.orcamentoCriado) plano.push(o.orcamentoCriado.orcamentoAnterior ? "restaurar orçamento anterior" : "excluir orçamento criado junto")
    }
    return { ok: true, status: "dry_run", marcacao: formatMark(row), plano, avisos }
  }

  let feito = []
  if (row.tipo === "qualificado") feito = await undoQualificado(d, row.contaId, row.contatoId, o)
  else if (row.tipo === "orcamento") feito = await undoQuote(d, row.contaId, row.contatoId, o)
  else if (row.tipo === "venda") feito = await undoVenda(d, row.contaId, row.contatoId, o)

  const saved = await d.prisma.scannerMarcacao.update({
    where: { id: row.id },
    data: { desfeitoEm: d.now(), chaveIdem: null },
  })
  return { ok: true, status: "desfeita", marcacao: formatMark(saved), feito, avisos }
}

// ------------------------------------------------------------------ listar

async function listarMarcacoesCore({ accountId, args = {}, deps } = {}) {
  const d = resolveDeps(deps)
  const where = { contaId: accountId }
  if (args.tipo) {
    if (!TIPOS.includes(String(args.tipo))) fail(`tipo deve ser ${TIPOS.join(" | ")}`)
    where.tipo = String(args.tipo)
  }
  if (!isTrue(args.incluir_dry_run, false)) where.dryRun = false
  const parseDay = (v, end) => {
    if (!v) return null
    const s = String(v).trim()
    const dt = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T${end ? "23:59:59.999" : "00:00:00.000"}-03:00`) : new Date(s)
    return Number.isNaN(dt.getTime()) ? null : dt
  }
  const desde = parseDay(args.desde, false)
  const ate = parseDay(args.ate, true)
  if (desde || ate) where.eventTime = { ...(desde ? { gte: desde } : {}), ...(ate ? { lte: ate } : {}) }
  const rows = await d.prisma.scannerMarcacao.findMany({ where, orderBy: { criadoEm: "desc" }, take: 200 })
  const itens = rows.map(formatMark)
  const resumo = {}
  for (const r of itens) {
    const k = `${r.tipo}:${r.status}`
    resumo[k] = (resumo[k] || 0) + 1
  }
  return { total: itens.length, resumo, itens, nota: "Filtro desde/ate aplica-se ao event_time (data real da marcação)." }
}

module.exports = {
  marcarQualificadoCore,
  registrarOrcamentoCore,
  registrarVendaCore,
  desfazerMarcacaoCore,
  listarMarcacoesCore,
  ScannerWriteError,
  parseEventTime,
  metaDecision,
  idemKey,
  TIPOS,
}

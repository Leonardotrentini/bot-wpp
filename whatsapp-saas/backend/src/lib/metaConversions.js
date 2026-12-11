/**
 * Meta Conversions API — funil do CRM (Vesto).
 *
 * Eventos internos (CRM/LP):
 * - ConversationStarted — 1ª mensagem inbound de contato novo
 * - LeadQualified — tag QUALIFICADO
 * - Quote — orçamento salvo (1x por contato)
 * - Purchase — compra confirmada
 *
 * Modos de envio POR EMPRESA (MetaIntegration.sendMode):
 * - pixel_site: tudo no Pixel (pré-93ad56c)
 * - dataset_whatsapp: tudo no dataset WABA (business_messaging + aliases)
 * - automatico_por_origem: CTWA→WABA; LP/orgânico→Pixel
 * Flags env META_CTWA_* / META_USE_WABA_* não controlam mais o roteamento por tenant.
 */

const crypto = require("crypto")
const { formatAdsFields, normalizeAdAccountId } = require("./metaAds")
const { generateVestoPublicKey, parseAllowedOriginsInput } = require("./metaAttributionLead")
const {
  parseSellersInput,
  normalizeBrazilPhone,
  isValidBrazilWhatsapp,
  parseLpMessagesInput,
  formatLpMessagesForApi,
} = require("./lpSellers")
const {
  parseFacebookPageId,
  normalizeWabaIdList,
  listIntegrationWabaIds,
  resolveCtwaClid,
  resolveFbc,
  resolveFbp,
  resolvePageUrl,
  resolveClientIp,
  resolveClientUserAgent,
  resolveContactEmail,
  resolveContactEventId,
} = require("./metaMessaging")
const { getStoredClickAt, ensureAttributionBeforeMetaEvent, contactHasLpAttribution } = require("./metaAttributionLead")
const { recordMetaEventDelivery, isMetaDeliveryAccepted } = require("./metaEventDelivery")
const {
  SEND_MODE_PIXEL_SITE,
  SEND_MODE_DATASET_WHATSAPP,
  SEND_MODE_AUTO,
  SEND_MODES,
  SEND_MODE_LABELS,
  normalizeSendMode,
  resolveSendMode,
  shouldUseBusinessMessaging,
  shouldUseWabaDataset,
  shouldUseCtwaEventAliases,
  extractCtwaReferralIds,
  simulateRoutingDecision,
} = require("./metaSendMode")

const GRAPH_API_VERSION = "v22.0"
const VESTO_USER_AGENT = "Mozilla/5.0 (compatible; VestoCRM/1.0; +https://vesto.group)"
const VESTO_EVENT_SOURCE_URL = "https://vesto.group/dashboard/chat"
const META_MESSAGING_CHANNEL = "whatsapp"
const CRM_EVENT_SOURCE = "Vesto"
const WABA_DATASET_CACHE_MS = 60 * 60 * 1000

/** cache em memória: wabaId → { datasetId, expiresAt } */
const wabaDatasetCache = new Map()

const CONTACT_EVENT = "Contact"
const CONVERSATION_STARTED_EVENT = "ConversationStarted"
const LEAD_QUALIFIED_EVENT = "LeadQualified"
const QUOTE_EVENT = "Quote"
const PURCHASE_EVENT = "Purchase"

/** Mapa central estágio → (event_name, content_category, idempotência). */
const FUNNEL_STAGES = Object.freeze({
  [CONVERSATION_STARTED_EVENT]: {
    eventName: CONVERSATION_STARTED_EVENT,
    contentCategory: "conversation_started",
    eventIdPrefix: "vesto-conversation-started",
    idempotencyField: "conversationStartedEventSentAt",
    stableEventId: true,
  },
  [LEAD_QUALIFIED_EVENT]: {
    eventName: LEAD_QUALIFIED_EVENT,
    contentCategory: "qualified_lead",
    eventIdPrefix: "vesto-lead-qualified",
    idempotencyField: "qualifiedEventSentAt",
    stableEventId: true,
  },
  [QUOTE_EVENT]: {
    eventName: QUOTE_EVENT,
    contentCategory: "quote",
    eventIdPrefix: "vesto-quote",
    idempotencyField: "quoteEventSentAt",
    stableEventId: true,
  },
  [PURCHASE_EVENT]: {
    eventName: PURCHASE_EVENT,
    contentCategory: "purchase",
    eventIdPrefix: "vesto-purchase",
    idempotencyField: "purchaseEventSentAt",
    stableEventId: false,
  },
})

/** Nomes oficiais Meta para CTWA / business_messaging. */
const CTWA_META_EVENT_NAMES = {
  [CONVERSATION_STARTED_EVENT]: "LeadSubmitted",
  [LEAD_QUALIFIED_EVENT]: "QualifiedLead",
  [QUOTE_EVENT]: "InitiateCheckout",
  [PURCHASE_EVENT]: PURCHASE_EVENT,
}

/**
 * @deprecated Prefer shouldUseCtwaEventAliases(integration, mode). Mantido p/ scripts.
 * Env META_FORCE_CTWA_EVENT_ALIASES só força aliases; não redefine modo por empresa.
 */
function useCtwaEventAliases() {
  const force = String(process.env.META_FORCE_CTWA_EVENT_ALIASES || "").toLowerCase()
  return force === "true" || force === "1" || force === "on"
}

/** @deprecated Prefer shouldUseWabaDataset(integration, mode). */
function useWabaDatasetTarget() {
  return false
}

/** @deprecated Prefer shouldUseBusinessMessaging(integration, mode). */
function useCtwaBusinessMessaging() {
  return false
}

/** Fallback genérico BM→Pixel (subcódigos ≠ 2804117). 2804117 sempre faz fallback. */
function allowCtwaPixelFallback() {
  const raw = String(process.env.META_CTWA_ALLOW_PIXEL_FALLBACK || "").toLowerCase()
  return raw === "true" || raw === "1" || raw === "on"
}

function isMetaErrorSubcode(err, code) {
  const sub = Number(err?.metaResponse?.error?.error_subcode)
  if (sub === code) return true
  const msg = String(err?.message || err?.metaResponse?.error?.error_user_msg || "")
  return msg.includes(String(code))
}

/** Telefones de teste que NUNCA disparam CAPI (produção). */
const DEFAULT_META_BLOCKED_TEST_PHONES = Object.freeze(["5545999049134"])

function listMetaBlockedTestPhones() {
  const fromEnv = String(process.env.META_BLOCKED_TEST_PHONES || "")
    .split(/[,;\s]+/)
    .map((p) => String(p || "").replace(/\D/g, ""))
    .filter((p) => p.length >= 10)
  return [...new Set([...DEFAULT_META_BLOCKED_TEST_PHONES, ...fromEnv])]
}

function isMetaBlockedTestContact(contact) {
  const phone = normalizePhoneDigits(resolveContactPhone(contact))
  if (!phone) return false
  const blocked = listMetaBlockedTestPhones()
  if (blocked.some((b) => phone === b || phone.endsWith(b) || b.endsWith(phone))) return true
  try {
    const { isInternalNotifyPhone } = require("./internalNotify")
    if (isInternalNotifyPhone(phone)) return true
  } catch {
    /* ignore */
  }
  return false
}

/** Subcódigos Meta em que BM falha e system_generated + ctwa_clid ainda funciona (opt-in env). */
const CTWA_BM_PIXEL_FALLBACK_SUBCODES = new Set([2804116, 2804132, 2804070, 2804066])
/** Clique CTWA de outra Página/WABA — sempre reenvia pelo Pixel. */
const CTWA_WRONG_PAGE_SUBCODE = 2804117

function shouldFallbackCtwaBusinessMessaging(err) {
  if (isMetaErrorSubcode(err, CTWA_WRONG_PAGE_SUBCODE)) return true
  const sub = Number(err?.metaResponse?.error?.error_subcode)
  if (CTWA_BM_PIXEL_FALLBACK_SUBCODES.has(sub)) return true
  const msg = String(err?.message || err?.metaResponse?.error?.error_user_msg || "")
  return (
    msg.includes("2804116") ||
    msg.includes("2804132") ||
    msg.includes("2804070") ||
    msg.includes("whatsapp_business_account_id") ||
    msg.includes("page_id")
  )
}

function rebuildCtwaPayloadAsSystemGenerated(payload, contact = null) {
  if (!payload || payload.action_source !== "business_messaging") return payload
  const next = {
    ...payload,
    action_source: "system_generated",
    event_source_url: resolveEventSourceUrl(contact) || VESTO_EVENT_SOURCE_URL,
  }
  delete next.messaging_channel
  // Conversões personalizadas do Pixel (ConversationStarted/LeadQualified/Quote).
  const pixelName = CTWA_OFFICIAL_TO_PIXEL_EVENT_NAMES[next.event_name]
  if (pixelName) next.event_name = pixelName
  return next
}

function resolveMetaPayloadEventName(internalEventName, mode, integration = null) {
  // BM/dataset exige aliases oficiais (LeadSubmitted/QualifiedLead/InitiateCheckout).
  if (integration) {
    if (shouldUseCtwaEventAliases(integration, mode) || useCtwaEventAliases()) {
      return CTWA_META_EVENT_NAMES[internalEventName] || internalEventName
    }
    return internalEventName
  }
  if (mode?.mode === "ctwa" && (useCtwaEventAliases() || shouldUseBusinessMessaging(null, mode))) {
    return CTWA_META_EVENT_NAMES[internalEventName] || internalEventName
  }
  return internalEventName
}

/** No fallback BM→Pixel, volta aliases oficiais para os nomes das conversões do Ads. */
const CTWA_OFFICIAL_TO_PIXEL_EVENT_NAMES = {
  LeadSubmitted: CONVERSATION_STARTED_EVENT,
  QualifiedLead: LEAD_QUALIFIED_EVENT,
  InitiateCheckout: QUOTE_EVENT,
}

/** Valores fixos de content_category — espelham FUNNEL_STAGES. */
const CONTENT_CATEGORY = {
  CONVERSATION_STARTED: FUNNEL_STAGES[CONVERSATION_STARTED_EVENT].contentCategory,
  QUALIFIED_LEAD: FUNNEL_STAGES[LEAD_QUALIFIED_EVENT].contentCategory,
  QUOTE: FUNNEL_STAGES[QUOTE_EVENT].contentCategory,
  PURCHASE: FUNNEL_STAGES[PURCHASE_EVENT].contentCategory,
}

function getFunnelStage(eventName) {
  const stage = FUNNEL_STAGES[eventName]
  if (!stage) throw new Error(`Estágio de funil desconhecido: ${eventName}`)
  return stage
}

const FUNNEL_EVENT_NAMES = new Set(Object.keys(FUNNEL_STAGES))

function isFunnelEventName(eventName) {
  return FUNNEL_EVENT_NAMES.has(String(eventName || ""))
}

/** Guardrail: eventos do funil nunca saem sem content_category. */
function assertFunnelPayloadHasContentCategory(eventPayload) {
  const eventName = eventPayload?.event_name
  if (!isFunnelEventName(eventName)) return
  const category = eventPayload?.custom_data?.content_category
  if (!category || typeof category !== "string" || !category.trim()) {
    const err = new Error(
      `Evento ${eventName} bloqueado: custom_data.content_category é obrigatório em eventos contáveis do funil.`,
    )
    err.code = "MISSING_CONTENT_CATEGORY"
    throw err
  }
}

function buildOccurrenceEventId({ eventIdPrefix, contactId, ticket, stable = false }) {
  const base = `${eventIdPrefix}-${contactId}`
  if (stable) return base
  if (ticket) return `${base}-${String(ticket).slice(0, 80)}`
  return `${base}-${Date.now()}`
}

function resolveTestEventCode(integration, { useTestCode = false } = {}) {
  if (!useTestCode) return null
  const envCode = String(process.env.META_TEST_EVENT_CODE || "").trim()
  if (envCode) return envCode
  const dbCode = String(integration?.testEventCode || "").trim()
  return dbCode || null
}

function hashMetaValue(value) {
  if (value == null || value === "") return null
  const normalized = String(value).trim().toLowerCase()
  if (!normalized) return null
  return crypto.createHash("sha256").update(normalized).digest("hex")
}

function hashPhoneForMeta(phone) {
  const digits = normalizePhoneDigits(phone)
  if (!digits) return null
  return crypto.createHash("sha256").update(digits).digest("hex")
}

function normalizePhoneDigits(phone) {
  const digits = String(phone || "").replace(/\D/g, "")
  if (!digits) return null
  if (digits.length >= 10 && digits.length <= 11 && !digits.startsWith("55")) {
    return `55${digits}`
  }
  return digits
}

function resolveContactPhone(contact) {
  if (contact?.phone) return contact.phone
  const jid = String(contact?.remoteJid || "")
  const local = jid.split("@")[0]
  if (/^\d{8,15}$/.test(local)) return local
  return null
}

function buildUserData(contact, { userId, clientIp, clientUserAgent } = {}) {
  const userData = {}

  const phone = resolveContactPhone(contact)
  const hashedPhone = hashPhoneForMeta(phone)
  if (hashedPhone) userData.ph = [hashedPhone]

  const email = resolveContactEmail(contact)
  const hashedEmail = hashMetaValue(email)
  if (hashedEmail) userData.em = [hashedEmail]

  const { first, last } = splitContactName(contact)
  const hashedFn = hashMetaValue(first)
  if (hashedFn) userData.fn = [hashedFn]
  const hashedLn = hashMetaValue(last)
  if (hashedLn) userData.ln = [hashedLn]

  const hashedCountry = hashMetaValue("br")
  if (hashedCountry) userData.country = [hashedCountry]

  const externalKey = contact?.id || userId
  if (externalKey) {
    const hashedExternal = hashMetaValue(String(externalKey))
    if (hashedExternal) userData.external_id = [hashedExternal]
  }

  const ip = clientIp || resolveClientIp(contact)
  const ua = clientUserAgent || resolveClientUserAgent(contact)
  if (ip) userData.client_ip_address = String(ip)
  if (ua) userData.client_user_agent = String(ua)

  return userData
}

function resolveEventSourceUrl(contact) {
  return resolvePageUrl(contact) || VESTO_EVENT_SOURCE_URL
}

function ensureUserData(contact, options = {}) {
  const userData = buildUserData(contact, options)
  if (!userData.external_id?.length && options.userId) {
    const hashed = hashMetaValue(String(options.userId))
    if (hashed) userData.external_id = [hashed]
  }
  if (!Object.keys(userData).length) {
    const hashed = hashMetaValue(String(options.userId || "vesto-anonymous"))
    userData.external_id = [hashed]
  }
  return userData
}

/** Escolhe modo conforme documentação Meta: CTWA só com ctwa_clid capturado no webhook. */
function resolveTrackingMode(contact) {
  const ctwaClid = resolveCtwaClid(contact)
  if (ctwaClid) return { mode: "ctwa", ctwaClid }
  return { mode: "crm" }
}

function contactDisplayName(contact) {
  return contact?.name || contact?.pushName || "Lead WhatsApp"
}

function splitContactName(contact) {
  const raw = String(contactDisplayName(contact) || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z\s]/g, " ")
    .trim()
    .toLowerCase()
  if (!raw || raw === "lead whatsapp") return { first: null, last: null }
  const parts = raw.split(/\s+/).filter(Boolean)
  if (parts.length === 1) return { first: parts[0], last: null }
  return { first: parts[0], last: parts.slice(1).join(" ") }
}

function eventSourceForMode(mode) {
  return mode.mode === "ctwa" ? "ctwa" : "crm"
}

/** action_source por sendMode da empresa + origem do lead. */
function buildActionSourceFields(mode, contact = null, integration = null) {
  if (shouldUseBusinessMessaging(integration, mode)) {
    return {
      action_source: "business_messaging",
      messaging_channel: META_MESSAGING_CHANNEL,
    }
  }
  // Com fbc/fbp da LP, website + cookies dá melhor atribuição na coluna Compras do Ads.
  const hasLpClick = Boolean(resolveFbc(contact) || resolveFbp(contact))
  if (mode.mode === "crm" && hasLpClick) {
    return {
      action_source: "website",
      event_source_url: resolveEventSourceUrl(contact),
    }
  }
  // pixel_site CTWA ou CRM orgânico → system_generated (pré-93ad56c).
  return {
    action_source: "system_generated",
    event_source_url: resolveEventSourceUrl(contact),
  }
}

function buildFunnelCustomData({ contentCategory, eventSource, amount, contentName, ticket, contact = null }) {
  if (!contentCategory || typeof contentCategory !== "string") {
    throw new Error("custom_data.content_category é obrigatório em todos os eventos do funil")
  }
  const custom = {
    lead_event_source: CRM_EVENT_SOURCE,
    event_source: eventSource,
    content_category: contentCategory,
  }
  if (contentName) custom.content_name = contentName
  if (amount != null) {
    custom.currency = "BRL"
    custom.value = amount
  }
  if (ticket) custom.order_id = String(ticket).slice(0, 120)
  // ad_id ajuda o Ads a amarrar o evento na coluna certa da campanha (além do ctwa_clid).
  const referral = extractCtwaReferralIds(contact)
  if (referral.ad_id) custom.ad_id = referral.ad_id
  if (referral.source_id && referral.source_id !== referral.ad_id) custom.source_id = referral.source_id
  return custom
}

function buildCrmUserData(contact, { userId }) {
  const userData = ensureUserData(contact, { userId })
  attachLpAttributionToUserData(userData, contact)
  return userData
}

/** CTWA: ctwa_clid é obrigatório; WABA id opcional quando o destino é o pixel. */
function buildCtwaUserData(contact, { userId, whatsappBusinessAccountId, ctwaClid }) {
  const userData = ensureUserData(contact, { userId })
  const clid = ctwaClid || resolveCtwaClid(contact)
  if (!clid) {
    const err = new Error("Lead CTWA sem ctwa_clid persistido — evento não pode ser atribuído ao anúncio.")
    err.code = "MISSING_CTWA_CLID"
    throw err
  }
  userData.ctwa_clid = clid

  const wabaId = parseFacebookPageId(whatsappBusinessAccountId)
  if (wabaId) userData.whatsapp_business_account_id = wabaId

  // Híbrido raro (LP → depois CTWA): cookies da LP ajudam atribuição.
  attachLpAttributionToUserData(userData, contact)
  return userData
}

function attachLpAttributionToUserData(userData, contact) {
  const fbc = resolveFbc(contact)
  if (fbc) userData.fbc = fbc
  const fbp = resolveFbp(contact)
  if (fbp) userData.fbp = fbp

  if (!userData.client_ip_address) {
    const ip = resolveClientIp(contact)
    if (ip) userData.client_ip_address = ip
  }
  if (!userData.client_user_agent) {
    const ua = resolveClientUserAgent(contact)
    if (ua) userData.client_user_agent = ua
  }
}

function buildContactEvent({ contact, eventId, userId, integration, mode, eventTime }) {
  const sourceFields = buildActionSourceFields(mode, contact, integration)
  // Contact do clique LP deve ser website quando temos cookies/URL (exceto BM).
  if (
    sourceFields.action_source !== "business_messaging" &&
    (resolveFbc(contact) || resolveFbp(contact) || resolvePageUrl(contact))
  ) {
    sourceFields.action_source = "website"
    sourceFields.event_source_url = resolveEventSourceUrl(contact)
    delete sourceFields.messaging_channel
  }

  const clickSec = getStoredClickAt(contact)
  return {
    event_name: CONTACT_EVENT,
    event_time: eventTime != null ? eventTime : clickSec || Math.floor(Date.now() / 1000),
    event_id: eventId,
    ...sourceFields,
    user_data: buildCrmUserData(contact, { userId }),
    custom_data: {
      lead_event_source: CRM_EVENT_SOURCE,
      event_source: "crm",
      content_category: "contact",
    },
  }
}

function buildFunnelEvent({
  eventName,
  contact,
  eventId,
  userId,
  integration,
  mode,
  customData,
  eventTime,
}) {
  const eventSource = eventSourceForMode(mode)
  const eventTimeSec = eventTime != null ? eventTime : Math.floor(Date.now() / 1000)
  const useBm = shouldUseBusinessMessaging(integration, mode)

  const base = {
    event_name: resolveMetaPayloadEventName(eventName, mode, integration),
    event_time: eventTimeSec,
    event_id: eventId,
    custom_data: { ...customData, event_source: eventSource },
    ...buildActionSourceFields(mode, contact, integration),
  }
  // Guardrail: BM/dataset NUNCA sai com nomes do pixel (CS/LQ/Quote).
  if (base.action_source === "business_messaging") {
    base.event_name = CTWA_META_EVENT_NAMES[eventName] || base.event_name
  }

  // CTWA user_data (ctwa_clid) em qualquer modo — no pixel_site também, como pré-93ad56c.
  if (mode.mode === "ctwa") {
    const wabaIds = listIntegrationWabaIds(integration)
    return {
      ...base,
      user_data: buildCtwaUserData(contact, {
        userId,
        // waba_id no payload só faz sentido no destino BM/dataset; no Pixel polui (2804132).
        whatsappBusinessAccountId: useBm ? wabaIds[0] || integration.facebookPageId : null,
        ctwaClid: mode.ctwaClid,
      }),
    }
  }

  return {
    ...base,
    user_data: buildCrmUserData(contact, { userId }),
  }
}

function buildConversationStartedEvent({ contact, eventId, userId, integration, mode, eventTime }) {
  const stage = getFunnelStage(CONVERSATION_STARTED_EVENT)
  return buildFunnelEvent({
    eventName: stage.eventName,
    contact,
    eventId,
    userId,
    integration,
    mode,
    // Preferir eventTime explícito (1ª msg). Clique fica em fbc/fbp, não no event_time.
    eventTime,
    customData: buildFunnelCustomData({
      contentCategory: stage.contentCategory,
      eventSource: eventSourceForMode(mode),
      contact,
    }),
  })
}

function buildLeadQualifiedEvent({ contact, eventId, userId, integration, mode, eventTime }) {
  const stage = getFunnelStage(LEAD_QUALIFIED_EVENT)
  return buildFunnelEvent({
    eventName: stage.eventName,
    contact,
    eventId,
    userId,
    integration,
    mode,
    eventTime,
    customData: buildFunnelCustomData({
      contentCategory: stage.contentCategory,
      eventSource: eventSourceForMode(mode),
      contact,
    }),
  })
}

function buildQuoteEvent({ contact, amount, eventId, userId, integration, mode, eventTime }) {
  const stage = getFunnelStage(QUOTE_EVENT)
  const eventSource = eventSourceForMode(mode)
  return buildFunnelEvent({
    eventName: stage.eventName,
    contact,
    eventId,
    userId,
    integration,
    mode,
    eventTime,
    customData: buildFunnelCustomData({
      contentCategory: stage.contentCategory,
      eventSource,
      amount,
      contentName: mode.mode === "ctwa" ? contactDisplayName(contact) : "Orçamento WhatsApp",
      contact,
    }),
  })
}

function buildPurchaseEvent({ contact, amount, ticket, eventId, userId, integration, mode, eventTime }) {
  const stage = getFunnelStage(PURCHASE_EVENT)
  const eventSource = eventSourceForMode(mode)
  return buildFunnelEvent({
    eventName: stage.eventName,
    contact,
    eventId,
    userId,
    integration,
    mode,
    eventTime,
    customData: buildFunnelCustomData({
      contentCategory: stage.contentCategory,
      eventSource,
      amount,
      contentName: mode.mode === "ctwa" ? contactDisplayName(contact) : "Compra WhatsApp",
      ticket,
      contact,
    }),
  })
}

function toEventTimeSec(eventTime) {
  if (eventTime == null) return Math.floor(Date.now() / 1000)
  if (eventTime instanceof Date) return Math.floor(eventTime.getTime() / 1000)
  const n = Number(eventTime)
  if (!Number.isFinite(n) || n <= 0) return Math.floor(Date.now() / 1000)
  // aceita ms ou segundos
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n)
}

function contactHasAdsAttribution(contact) {
  return Boolean(
    contact?.customFields?.meta?.ctwaClid ||
      contact?.customFields?.meta?.fbc ||
      contact?.customFields?.meta?.fbp ||
      contact?.customFields?.meta?.fbclid,
  )
}

function formatMetaError(json) {
  const err = json?.error
  if (!err) return "Erro desconhecido na API da Meta"
  const parts = [err.message || "Erro na API da Meta"]
  if (err.error_user_msg && err.error_user_msg !== err.message) {
    parts.push(err.error_user_msg)
  }
  if (err.error_subcode) parts.push(`código ${err.error_subcode}`)
  return parts.join(" — ")
}

function formatIntegrationRow(row) {
  if (!row) return null
  const token = String(row.accessToken || "")
  const wabaIds = listIntegrationWabaIds(row)
  const sendMode = resolveSendMode(row)
  return {
    pixelId: row.pixelId,
    facebookPageId: wabaIds[0] || row.facebookPageId || "",
    wabaIds,
    sendMode,
    sendModeLabel: SEND_MODE_LABELS[sendMode] || sendMode,
    sendModes: SEND_MODES.map((id) => ({ id, label: SEND_MODE_LABELS[id] })),
    enabled: row.enabled,
    sendQuotes: row.sendQuotes,
    sendPurchases: row.sendPurchases,
    testEventCode: row.testEventCode || "",
    hasAccessToken: token.length > 0,
    accessTokenHint: token.length >= 4 ? `••••${token.slice(-4)}` : null,
    connected: Boolean(row.pixelId && token && row.enabled),
    lastEventAt: row.lastEventAt ? row.lastEventAt.toISOString() : null,
    lastEventName: row.lastEventName || null,
    lastError: row.lastError || null,
    lastSuccess: row.lastError ? null : row.lastEventAt ? true : null,
    updatedAt: row.updatedAt.toISOString(),
    ...formatAdsFields(row),
    vestoPublicKey: row.vestoPublicKey || "",
    allowedOrigins: Array.isArray(row.allowedOrigins) ? row.allowedOrigins : [],
    lpWhatsapp: row.lpWhatsapp || "",
    lpWhatsappMsg: row.lpWhatsappMsg || "",
    lpMessages: formatLpMessagesForApi(row),
    lpRotatorMode: row.lpRotatorMode || "sequential",
    lpSellers: parseSellersInput(row.lpSellers),
    lpGroupInviteUrl: row.lpGroupInviteUrl || "",
  }
}

async function getMetaIntegration(prisma, userId) {
  const row = await prisma.metaIntegration.findUnique({ where: { userId } })
  return formatIntegrationRow(row)
}

async function getMetaIntegrationEnriched(prisma, userId) {
  const row = await prisma.metaIntegration.findUnique({ where: { userId } })
  const integration = formatIntegrationRow(row)
  if (!integration) return null

  const sendMode = resolveSendMode(row)
  // Dataset WABA só importa se a empresa pode enviar por BM.
  if (sendMode === SEND_MODE_PIXEL_SITE) {
    return { ...integration, wabaDatasetId: null, wabaDatasetSkipped: true }
  }

  const wabaIds = listIntegrationWabaIds(row || integration)
  if (!wabaIds.length || !row?.accessToken) {
    return { ...integration, wabaDatasetId: null, wabaIds }
  }

  const datasets = []
  let firstError = null
  for (const wabaId of wabaIds) {
    try {
      const wabaDatasetId = await resolveWabaDatasetId(wabaId, row.accessToken)
      datasets.push({ wabaId, wabaDatasetId })
    } catch (err) {
      if (!firstError) firstError = err.message || "Não foi possível obter o dataset do WhatsApp."
      datasets.push({ wabaId, wabaDatasetId: null, error: err.message || firstError })
    }
  }
  const primary = datasets.find((d) => d.wabaDatasetId)
  if (primary) {
    return {
      ...integration,
      wabaIds,
      wabaDatasetId: primary.wabaDatasetId,
      wabaDatasets: datasets,
    }
  }
  return {
    ...integration,
    wabaIds,
    wabaDatasetId: null,
    wabaDatasets: datasets,
    wabaDatasetError: firstError || "Não foi possível obter o dataset do WhatsApp.",
    wabaDatasetOptional: true,
  }
}

async function getMetaIntegrationCredentials(prisma, userId) {
  return resolveMetaIntegrationForTracking(prisma, userId).then((r) => r.integration)
}

/**
 * Pixel/token ficam no OWNER; vendas do SELLER usam a integração da empresa.
 * Retorna também metaUserId (dono do Pixel / pool de atribuição LP).
 */
async function resolveMetaIntegrationForTracking(prisma, userId) {
  const own = await prisma.metaIntegration.findUnique({ where: { userId } })
  if (own?.enabled && own.pixelId && own.accessToken) {
    return { integration: own, metaUserId: userId, source: "self" }
  }

  const member = await prisma.organizationMember.findUnique({
    where: { userId },
    select: { organizationId: true, role: true },
  })
  if (!member || member.role === "OWNER") {
    return { integration: own || null, metaUserId: userId, source: own ? "self_disabled" : "none" }
  }

  const owner = await prisma.organizationMember.findFirst({
    where: { organizationId: member.organizationId, role: "OWNER" },
    select: { userId: true },
  })
  if (!owner?.userId) {
    return { integration: own || null, metaUserId: userId, source: "none" }
  }

  const ownerIntegration = await prisma.metaIntegration.findUnique({ where: { userId: owner.userId } })
  if (ownerIntegration?.enabled && ownerIntegration.pixelId && ownerIntegration.accessToken) {
    return { integration: ownerIntegration, metaUserId: owner.userId, source: "org_owner" }
  }

  return {
    integration: ownerIntegration || own || null,
    metaUserId: owner.userId,
    source: ownerIntegration ? "org_owner_disabled" : "none",
  }
}

async function upsertMetaIntegration(prisma, userId, data) {
  const existing = await prisma.metaIntegration.findUnique({ where: { userId } })
  const pixelId = String(data.pixelId || "").trim()
  const accessTokenRaw = data.accessToken != null ? String(data.accessToken).trim() : null
  const accessToken = accessTokenRaw || existing?.accessToken || ""

  if (!pixelId) {
    return { error: "VALIDATION", message: "Informe o ID do Pixel." }
  }
  if (!accessToken) {
    return { error: "VALIDATION", message: "Informe o token de acesso da API de Conversões." }
  }

  const wabaIdsFromPayload =
    data.wabaIds != null
      ? normalizeWabaIdList(data.wabaIds)
      : data.facebookPageId != null
        ? normalizeWabaIdList([data.facebookPageId])
        : null
  const wabaIds =
    wabaIdsFromPayload != null
      ? wabaIdsFromPayload
      : listIntegrationWabaIds(existing || {})
  const facebookPageId = wabaIds[0] || null

  const adAccountIdRaw =
    data.adAccountId != null ? String(data.adAccountId).trim() : existing?.adAccountId || ""
  const adAccountId = adAccountIdRaw ? normalizeAdAccountId(adAccountIdRaw) : null

  const adsAccessTokenRaw = data.adsAccessToken != null ? String(data.adsAccessToken).trim() : null
  const adsAccessToken = adsAccessTokenRaw || existing?.adsAccessToken || null

  const allowedOrigins =
    data.allowedOrigins != null
      ? parseAllowedOriginsInput(data.allowedOrigins)
      : existing?.allowedOrigins || []

  const lpWhatsappMsg =
    data.lpWhatsappMsg != null
      ? String(data.lpWhatsappMsg).trim() || null
      : existing?.lpWhatsappMsg || null

  const lpRotatorMode =
    data.lpRotatorMode != null
      ? String(data.lpRotatorMode).trim() || "sequential"
      : existing?.lpRotatorMode || "sequential"

  const lpSellers =
    data.lpSellers != null ? parseSellersInput(data.lpSellers) : parseSellersInput(existing?.lpSellers)

  if (data.lpSellers != null && lpSellers.length === 0) {
    return { error: "VALIDATION", message: "Informe ao menos um vendedor com WhatsApp válido." }
  }

  if (data.lpSellers != null) {
    for (let i = 0; i < lpSellers.length; i++) {
      if (!isValidBrazilWhatsapp(lpSellers[i].phone)) {
        return {
          error: "VALIDATION",
          message: `Vendedor ${i + 1}: telefone inválido. Use DDI+DDD+número (ex: 5547996747378).`,
        }
      }
    }
  }

  const lpWhatsapp =
    lpSellers.length > 0
      ? lpSellers[0].phone
      : data.lpWhatsapp != null
        ? normalizeBrazilPhone(data.lpWhatsapp) || null
        : existing?.lpWhatsapp || null

  const vestoPublicKey = existing?.vestoPublicKey || generateVestoPublicKey()

  const prevSendMode = resolveSendMode(existing)
  const nextSendMode =
    data.sendMode != null ? normalizeSendMode(data.sendMode) || prevSendMode : prevSendMode
  if (data.sendMode != null && !normalizeSendMode(data.sendMode)) {
    return {
      error: "VALIDATION",
      message: `modo_envio inválido. Use: ${SEND_MODES.join(" | ")}`,
    }
  }

  const row = await prisma.metaIntegration.upsert({
    where: { userId },
    create: {
      userId,
      pixelId,
      accessToken,
      facebookPageId,
      wabaIds,
      sendMode: nextSendMode,
      enabled: data.enabled !== false,
      sendQuotes: data.sendQuotes !== false,
      sendPurchases: data.sendPurchases !== false,
      testEventCode: data.testEventCode ? String(data.testEventCode).trim() : null,
      adAccountId,
      adsAccessToken,
      adsEnabled: data.adsEnabled === true,
      vestoPublicKey,
      allowedOrigins,
      lpWhatsapp,
      lpWhatsappMsg,
      lpRotatorMode,
      lpSellers,
    },
    update: {
      pixelId,
      accessToken,
      facebookPageId: data.wabaIds != null || data.facebookPageId != null ? facebookPageId : undefined,
      wabaIds: data.wabaIds != null || data.facebookPageId != null ? wabaIds : undefined,
      sendMode: data.sendMode != null ? nextSendMode : undefined,
      enabled: data.enabled !== false,
      sendQuotes: data.sendQuotes !== false,
      sendPurchases: data.sendPurchases !== false,
      testEventCode: data.testEventCode != null ? String(data.testEventCode).trim() || null : undefined,
      adAccountId: data.adAccountId != null ? adAccountId : undefined,
      adsAccessToken: data.adsAccessToken != null ? adsAccessToken || null : undefined,
      adsEnabled: data.adsEnabled != null ? data.adsEnabled === true : undefined,
      allowedOrigins: data.allowedOrigins != null ? allowedOrigins : undefined,
      lpWhatsapp: data.lpWhatsapp != null || data.lpSellers != null ? lpWhatsapp : undefined,
      lpWhatsappMsg: data.lpWhatsappMsg != null ? lpWhatsappMsg : undefined,
      lpRotatorMode: data.lpRotatorMode != null ? lpRotatorMode : undefined,
      lpSellers: data.lpSellers != null ? lpSellers : undefined,
      vestoPublicKey: existing?.vestoPublicKey ? undefined : vestoPublicKey,
    },
  })

  if (prevSendMode !== nextSendMode) {
    await logSendModeChange(prisma, userId, prevSendMode, nextSendMode).catch(() => {})
  }

  return { integration: formatIntegrationRow(row) }
}

async function logSendModeChange(prisma, userId, before, after) {
  console.warn(
    JSON.stringify({
      tag: "meta-send-mode",
      userId,
      before,
      after,
      at: new Date().toISOString(),
    }),
  )
  const member = await prisma.organizationMember.findUnique({
    where: { userId },
    select: { organizationId: true },
  })
  if (!member?.organizationId) return
  const { recordChange } = require("./mcpAdminCore")
  await recordChange(prisma, {
    orgId: member.organizationId,
    entidade: "metaIntegration",
    entidadeId: userId,
    acao: "sendMode",
    antes: { sendMode: before },
    depois: { sendMode: after },
  })
}

function normalizeLpGroupInviteUrl(raw) {
  const value = String(raw || "").trim()
  if (!value) return null
  let url = value
  if (!/^https?:\/\//i.test(url)) {
    if (/^chat\.whatsapp\.com\//i.test(url)) url = `https://${url}`
    else if (/^[A-Za-z0-9_-]{8,}$/.test(url)) url = `https://chat.whatsapp.com/${url}`
  }
  try {
    const parsed = new URL(url)
    if (parsed.hostname.toLowerCase() !== "chat.whatsapp.com") {
      return { error: "VALIDATION", message: "Link do grupo inválido. Use um convite chat.whatsapp.com/…" }
    }
    return parsed.toString().replace(/\/$/, "")
  } catch {
    return { error: "VALIDATION", message: "Link do grupo inválido. Use um convite chat.whatsapp.com/…" }
  }
}

async function updateMetaLpIntegration(prisma, userId, data) {
  const existing = await prisma.metaIntegration.findUnique({ where: { userId } })
  if (!existing) {
    return {
      error: "NOT_CONFIGURED",
      message: "Salve primeiro o Pixel e o token da Meta acima, depois configure a landing page.",
    }
  }

  const allowedOrigins =
    data.allowedOrigins != null
      ? parseAllowedOriginsInput(data.allowedOrigins)
      : existing.allowedOrigins || []

  if (!allowedOrigins.length) {
    return { error: "VALIDATION", message: "Informe ao menos um domínio da landing page." }
  }

  const messagesProvided = data.lpMessages != null
  const lpMessages = messagesProvided
    ? parseLpMessagesInput(data.lpMessages, data.lpWhatsappMsg || existing.lpWhatsappMsg || "")
    : parseLpMessagesInput(existing.lpMessages, existing.lpWhatsappMsg || "")

  const lpWhatsappMsg = messagesProvided
    ? lpMessages[0]?.message || null
    : data.lpWhatsappMsg != null
      ? String(data.lpWhatsappMsg).trim() || null
      : existing.lpWhatsappMsg || null

  const lpRotatorMode =
    data.lpRotatorMode != null
      ? String(data.lpRotatorMode).trim() || "sequential"
      : existing.lpRotatorMode || "sequential"

  let lpGroupInviteUrl = existing.lpGroupInviteUrl || null
  if (data.lpGroupInviteUrl !== undefined) {
    if (data.lpGroupInviteUrl === null || String(data.lpGroupInviteUrl).trim() === "") {
      lpGroupInviteUrl = null
    } else {
      const normalized = normalizeLpGroupInviteUrl(data.lpGroupInviteUrl)
      if (normalized && typeof normalized === "object" && normalized.error) return normalized
      lpGroupInviteUrl = normalized
    }
  }

  const sellersProvided = data.lpSellers != null
  const lpSellers = sellersProvided
    ? parseSellersInput(data.lpSellers)
    : parseSellersInput(existing.lpSellers)

  // LP → 1:1 precisa de vendedores. LP → Grupo pode salvar só domínios + convite.
  if (sellersProvided && !lpSellers.length) {
    return { error: "VALIDATION", message: "Informe ao menos um vendedor com WhatsApp válido." }
  }

  if (messagesProvided && !lpMessages.length) {
    return { error: "VALIDATION", message: "Informe ao menos uma mensagem padrão do WhatsApp." }
  }

  for (let i = 0; i < lpSellers.length; i++) {
    if (!isValidBrazilWhatsapp(lpSellers[i].phone)) {
      return {
        error: "VALIDATION",
        message: `Vendedor ${i + 1}: telefone inválido. Use DDI+DDD+número (ex: 5547996747378).`,
      }
    }
  }

  const lpWhatsapp = lpSellers.length > 0 ? lpSellers[0].phone : existing.lpWhatsapp || null
  const vestoPublicKey = existing.vestoPublicKey || generateVestoPublicKey()

  const row = await prisma.metaIntegration.update({
    where: { userId },
    data: {
      allowedOrigins,
      lpWhatsapp: sellersProvided ? lpWhatsapp : undefined,
      lpWhatsappMsg: messagesProvided || data.lpWhatsappMsg != null ? lpWhatsappMsg : undefined,
      lpMessages: messagesProvided ? lpMessages : undefined,
      lpRotatorMode: data.lpRotatorMode != null ? lpRotatorMode : undefined,
      lpSellers: sellersProvided ? lpSellers : undefined,
      lpGroupInviteUrl: data.lpGroupInviteUrl !== undefined ? lpGroupInviteUrl : undefined,
      vestoPublicKey: existing.vestoPublicKey ? undefined : vestoPublicKey,
    },
  })

  return { integration: formatIntegrationRow(row) }
}

async function resolveWabaDatasetId(wabaId, accessToken) {
  const key = String(wabaId)
  const cached = wabaDatasetCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.datasetId

  const token = encodeURIComponent(accessToken)
  const base = `https://graph.facebook.com/${GRAPH_API_VERSION}/${wabaId}/dataset`

  let res = await fetch(`${base}?access_token=${token}`)
  let json = await res.json().catch(() => ({}))
  if (!res.ok || !json?.id) {
    res = await fetch(`${base}?access_token=${token}`, { method: "POST" })
    json = await res.json().catch(() => ({}))
  }

  if (!res.ok || !json?.id) {
    const message = formatMetaError(json)
    const err = new Error(
      message ||
        "Não foi possível obter o dataset da conta WhatsApp. Verifique o WABA e permissões whatsapp_business_manage_events no token.",
    )
    err.metaResponse = json
    throw err
  }

  wabaDatasetCache.set(key, { datasetId: String(json.id), expiresAt: Date.now() + WABA_DATASET_CACHE_MS })
  return String(json.id)
}

/**
 * Destino CAPI conforme sendMode da empresa.
 * pixel_site → sempre Pixel; dataset/auto(CTWA) → dataset WABA.
 */
async function resolveEventTargetId(integration, mode) {
  if (shouldUseWabaDataset(integration, mode)) {
    const wabaIds = listIntegrationWabaIds(integration)
    const wabaId = wabaIds[0] ? parseFacebookPageId(wabaIds[0]) : null
    if (!wabaId) {
      const err = new Error(
        "Modo dataset/automático exige WABA na integração. Vincule o WhatsApp Business Account ou preencha wabaIds.",
      )
      err.code = "MISSING_WABA_FOR_CTWA"
      throw err
    }
    try {
      return await resolveWabaDatasetId(wabaId, integration.accessToken)
    } catch (err) {
      console.error(
        `[meta] dataset WABA ${wabaId} indisponível (sendMode=${resolveSendMode(integration)}):`,
        err?.message || err,
      )
      err.code = err.code || "WABA_DATASET_UNAVAILABLE"
      throw err
    }
  }
  return integration.pixelId
}

/** Meta rejeita event_time > 7 dias. */
function isEventTimeExpired(eventTimeSec, nowSec = Math.floor(Date.now() / 1000)) {
  const t = Number(eventTimeSec)
  if (!Number.isFinite(t) || t <= 0) return false
  const maxAgeSec = Math.floor(
    Number(process.env.META_EVENT_MAX_AGE_MS || 7 * 24 * 60 * 60 * 1000) / 1000,
  )
  return nowSec - t > maxAgeSec
}

/** Pixel + whatsapp_business_account_id sem vínculo = erro Meta 2804132. */
function sanitizeCtwaPayloadForTarget(payload, integration, eventTargetId) {
  if (!payload || payload.action_source !== "business_messaging") return payload
  const target = String(eventTargetId || "")
  const pixel = String(integration?.pixelId || "")
  if (pixel && target === pixel && payload.user_data?.whatsapp_business_account_id != null) {
    const next = {
      ...payload,
      user_data: { ...payload.user_data },
    }
    delete next.user_data.whatsapp_business_account_id
    return next
  }
  return payload
}

async function sendMetaEvent(integration, eventPayload, { useTestCode = false, eventTargetId = null } = {}) {
  assertFunnelPayloadHasContentCategory(eventPayload)

  const targetId = eventTargetId || integration.pixelId
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${targetId}/events?access_token=${encodeURIComponent(integration.accessToken)}`
  const body = { data: [eventPayload] }

  const testCode = resolveTestEventCode(integration, { useTestCode })
  if (testCode) body.test_event_code = testCode

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = formatMetaError(json)
    const err = new Error(message)
    err.metaResponse = json
    err.httpOk = false
    throw err
  }

  return {
    ...json,
    httpOk: true,
    testMode: Boolean(testCode),
    eventTargetId: targetId,
  }
}

async function recordIntegrationResult(prisma, userId, { eventName, error, eventsReceived }) {
  await prisma.metaIntegration
    .update({
      where: { userId },
      data: {
        lastEventAt: new Date(),
        lastEventName: eventName,
        lastError: error ? String(error).slice(0, 500) : null,
      },
    })
    .catch(() => {})
}

/** Eventos do funil que as colunas custom do Pixel/Ads esperam (espelho BM→pixel). */
const PIXEL_MIRROR_EVENT_NAMES = new Set([
  CONVERSATION_STARTED_EVENT,
  LEAD_QUALIFIED_EVENT,
  QUOTE_EVENT,
  PURCHASE_EVENT,
  "LeadSubmitted",
  "QualifiedLead",
  "InitiateCheckout",
])

/**
 * Cópia BM → Pixel do site (CS/LQ/Quote/Purchase) para colunas do Ads.
 * event_id sufixo -pixel evita dedupe com o envio do dataset.
 */
async function mirrorBmEventToSitePixel(
  prisma,
  { userId, contact, integration, payload, eventId, amount = null, activityId = null },
) {
  const pixelId = integration?.pixelId ? String(integration.pixelId) : null
  if (!pixelId || !payload || payload.action_source !== "business_messaging") {
    return { sent: false, skipped: true, reason: "not_bm_or_no_pixel" }
  }
  if (!PIXEL_MIRROR_EVENT_NAMES.has(String(payload.event_name || ""))) {
    return { sent: false, skipped: true, reason: "event_not_mirrored" }
  }

  const mirrorPayload = rebuildCtwaPayloadAsSystemGenerated(
    {
      ...payload,
      event_id: `${eventId}-pixel`,
      user_data: payload.user_data ? { ...payload.user_data } : undefined,
      custom_data: payload.custom_data ? { ...payload.custom_data } : undefined,
    },
    contact,
  )
  if (mirrorPayload?.user_data?.whatsapp_business_account_id != null) {
    delete mirrorPayload.user_data.whatsapp_business_account_id
  }

  try {
    const result = await sendMetaEvent(integration, mirrorPayload, { eventTargetId: pixelId })
    const accepted = isMetaDeliveryAccepted(result)
    const eventsReceived = Number(result.events_received) || 0
    await recordMetaEventDelivery(prisma, {
      userId,
      contactId: contact?.id,
      activityId,
      eventName: mirrorPayload.event_name,
      eventId: mirrorPayload.event_id,
      pixelId,
      actionSource: mirrorPayload.action_source || "system_generated",
      eventTime: mirrorPayload.event_time ?? null,
      value: amount,
      hasFbc: Boolean(mirrorPayload?.user_data?.fbc),
      hasFbp: Boolean(mirrorPayload?.user_data?.fbp),
      hasAdsAttribution: contactHasAdsAttribution(contact),
      httpOk: true,
      eventsReceived,
      fbtraceId: result.fbtrace_id || null,
      error: accepted ? null : "META_ZERO_EVENTS_RECEIVED",
      metaMessages: { ...(result.messages || {}), mirror: "bm_to_site_pixel" },
      testMode: Boolean(result.testMode),
    }).catch(() => {})

    return {
      sent: accepted,
      eventName: mirrorPayload.event_name,
      eventId: mirrorPayload.event_id,
      pixelId,
      eventsReceived,
      error: accepted ? null : "META_ZERO_EVENTS_RECEIVED",
    }
  } catch (err) {
    await recordMetaEventDelivery(prisma, {
      userId,
      contactId: contact?.id,
      activityId,
      eventName: mirrorPayload?.event_name || payload.event_name,
      eventId: `${eventId}-pixel`,
      pixelId,
      actionSource: "system_generated",
      eventTime: payload?.event_time ?? null,
      value: amount,
      hasFbc: Boolean(payload?.user_data?.fbc),
      hasFbp: Boolean(payload?.user_data?.fbp),
      hasAdsAttribution: contactHasAdsAttribution(contact),
      httpOk: false,
      eventsReceived: 0,
      error: `pixel_mirror: ${err.message}`,
      metaMessages: { ...(err?.metaResponse || {}), mirror: "bm_to_site_pixel" },
      testMode: false,
    }).catch(() => {})
    return { sent: false, error: err.message, eventName: mirrorPayload?.event_name }
  }
}

async function dispatchMetaEvent(prisma, {
  userId,
  contact,
  integration,
  eventName,
  eventIdPrefix,
  eventId: eventIdInput,
  stableEventId = false,
  ticket = null,
  buildPayload,
  amount = null,
  activityId = null,
  extraReturn = {},
}) {
  const mode = resolveTrackingMode(contact)
  const eventId =
    eventIdInput ||
    buildOccurrenceEventId({
      eventIdPrefix,
      contactId: contact.id,
      ticket,
      stable: stableEventId,
    })

  if (isMetaBlockedTestContact(contact)) {
    console.warn(
      `[meta] evento ${eventName} bloqueado — telefone de teste (${normalizePhoneDigits(resolveContactPhone(contact))})`,
    )
    return {
      skipped: true,
      reason: "test_phone_blocked",
      eventName,
      eventId,
      ...extraReturn,
    }
  }

  let payload = null
  let eventTargetId = null
  try {
    payload = buildPayload({ eventId, mode })

    if (isEventTimeExpired(payload?.event_time)) {
      const ageDays = Math.round((Date.now() / 1000 - Number(payload.event_time)) / 86400)
      // Não grava MetaEventDelivery como "failed" — poluía métricas; Meta rejeitaria igual.
      // Live (<7d) segue intacto. Log só pra ops.
      console.warn(
        JSON.stringify({
          tag: "meta-event-expired-skip",
          userId,
          contactId: contact?.id,
          eventName,
          eventId,
          event_time: payload.event_time,
          ageDays,
        }),
      )
      return {
        skipped: true,
        reason: "expirado",
        eventName,
        eventId,
        ageDays,
        ...extraReturn,
      }
    }

    eventTargetId = await resolveEventTargetId(integration, mode)
    payload = sanitizeCtwaPayloadForTarget(payload, integration, eventTargetId)

    let result
    try {
      result = await sendMetaEvent(integration, payload, { eventTargetId })
    } catch (bmErr) {
      const is2804117 = isMetaErrorSubcode(bmErr, CTWA_WRONG_PAGE_SUBCODE)
      const allowGeneric = allowCtwaPixelFallback()
      const canFallback =
        payload?.action_source === "business_messaging" &&
        shouldFallbackCtwaBusinessMessaging(bmErr) &&
        (is2804117 || allowGeneric)

      if (canFallback) {
        const referral = extractCtwaReferralIds(contact)
        const fallbackTag = is2804117 ? "fallback_2804117" : "fallback_bm_pixel"
        console.warn(
          JSON.stringify({
            tag: fallbackTag,
            userId,
            contactId: contact?.id,
            eventName,
            eventId,
            subcode: bmErr?.metaResponse?.error?.error_subcode || null,
            ad_id: referral.ad_id,
            source_id: referral.source_id,
            ctwa_clid_prefix: referral.ctwa_clid ? String(referral.ctwa_clid).slice(0, 12) : null,
            sendMode: resolveSendMode(integration),
          }),
        )
        await recordMetaEventDelivery(prisma, {
          userId,
          contactId: contact?.id,
          activityId,
          eventName,
          eventId: `${eventId}-bm-fail`,
          pixelId: eventTargetId || integration?.pixelId || null,
          actionSource: "business_messaging",
          eventTime: payload?.event_time ?? null,
          value: amount,
          hasFbc: Boolean(payload?.user_data?.fbc),
          hasFbp: Boolean(payload?.user_data?.fbp),
          hasAdsAttribution: contactHasAdsAttribution(contact),
          httpOk: false,
          eventsReceived: 0,
          fbtraceId: bmErr?.metaResponse?.error?.fbtrace_id || bmErr?.metaResponse?.fbtrace_id || null,
          error: `${fallbackTag}: ${bmErr.message}`,
          metaMessages: {
            ...(bmErr?.metaResponse || {}),
            fallback: fallbackTag,
            ad_id: referral.ad_id,
            source_id: referral.source_id,
          },
          testMode: false,
        }).catch(() => {})

        payload = rebuildCtwaPayloadAsSystemGenerated(payload, contact)
        if (payload?.user_data?.whatsapp_business_account_id != null) {
          delete payload.user_data.whatsapp_business_account_id
        }
        eventTargetId = integration.pixelId
        result = await sendMetaEvent(integration, payload, { eventTargetId })
      } else {
        throw bmErr
      }
    }

    const accepted = isMetaDeliveryAccepted(result)
    const eventsReceived = Number(result.events_received) || 0

    const sentEventNameForLog = payload?.event_name || eventName
    await recordMetaEventDelivery(prisma, {
      userId,
      contactId: contact?.id,
      activityId,
      eventName: sentEventNameForLog,
      eventId,
      pixelId: eventTargetId || integration.pixelId,
      actionSource: payload?.action_source || null,
      eventTime: payload?.event_time ?? null,
      value: amount,
      hasFbc: Boolean(payload?.user_data?.fbc),
      hasFbp: Boolean(payload?.user_data?.fbp),
      hasAdsAttribution: contactHasAdsAttribution(contact),
      httpOk: true,
      eventsReceived,
      fbtraceId: result.fbtrace_id || null,
      error: accepted ? null : "META_ZERO_EVENTS_RECEIVED",
      metaMessages: result.messages || null,
      testMode: Boolean(result.testMode),
    })

    // Espelho no Pixel do site: colunas Ads (ConversationStarted/LeadQualified) enxergam o pixel,
    // enquanto CTWA vai ao dataset WABA. Não substitui o BM — é cópia com nomes do pixel.
    let pixelMirror = null
    if (
      accepted &&
      payload?.action_source === "business_messaging" &&
      integration?.pixelId &&
      String(eventTargetId || "") !== String(integration.pixelId)
    ) {
      pixelMirror = await mirrorBmEventToSitePixel(prisma, {
        userId,
        contact,
        integration,
        payload,
        eventId,
        amount,
        activityId,
      }).catch((err) => {
        console.warn("[meta] pixel mirror:", err?.message || err)
        return { sent: false, error: err?.message || String(err) }
      })
    }

    // Histórico curto no painel do contato (VESTO / geral)
    if (contact?.id && accepted) {
      try {
        const row = await prisma.crmContact.findUnique({
          where: { id: contact.id },
          select: { customFields: true },
        })
        const cf = row?.customFields && typeof row.customFields === "object" ? { ...row.customFields } : {}
        const hist = Array.isArray(cf.meta_event_history) ? [...cf.meta_event_history] : []
        const sendMode = resolveSendMode(integration)
        hist.unshift({
          name: sentEventNameForLog,
          destination:
            payload?.action_source === "business_messaging" || sendMode === "dataset_whatsapp"
              ? `dataset ${eventTargetId || integration.pixelId || "WABA"}`
              : `pixel ${eventTargetId || integration.pixelId || ""}`,
          at: new Date().toISOString(),
          ok: true,
          eventsReceived,
        })
        if (pixelMirror?.sent) {
          hist.unshift({
            name: pixelMirror.eventName || LEAD_QUALIFIED_EVENT,
            destination: `pixel ${integration.pixelId}`,
            at: new Date().toISOString(),
            ok: true,
            eventsReceived: pixelMirror.eventsReceived ?? 1,
            mirror: true,
          })
        }
        cf.meta_event_history = hist.slice(0, 12)
        await prisma.crmContact.update({ where: { id: contact.id }, data: { customFields: cf } })
      } catch {
        /* ignore */
      }
    }

    if (!accepted) {
      const zeroErr = new Error(
        "Meta respondeu OK mas events_received=0 — evento não foi aceito no Pixel.",
      )
      zeroErr.code = "META_ZERO_EVENTS_RECEIVED"
      zeroErr.metaResponse = result
      await recordIntegrationResult(prisma, userId, { eventName, error: zeroErr.message })
      return {
        sent: false,
        eventId,
        eventName,
        contentCategory: payload?.custom_data?.content_category || null,
        value: amount,
        trackingMode: mode.mode,
        eventsReceived: 0,
        metaTargetId: eventTargetId,
        metaResponse: result,
        error: zeroErr.message,
        hasAdsAttribution: contactHasAdsAttribution(contact),
        ...extraReturn,
      }
    }

    await recordIntegrationResult(prisma, userId, { eventName, eventsReceived })

    const sentEventName = payload?.event_name || eventName
    const sendMode = resolveSendMode(integration)
    return {
      sent: true,
      eventId,
      eventName: sentEventName,
      internalEventName: eventName,
      contentCategory: payload?.custom_data?.content_category || null,
      value: amount,
      trackingMode: mode.mode,
      sendMode,
      actionSource: payload?.action_source || null,
      destination:
        payload?.action_source === "business_messaging" || sendMode === "dataset_whatsapp"
          ? `dataset ${eventTargetId || integration.pixelId || "WABA"}`
          : `pixel ${eventTargetId || integration.pixelId || ""}`,
      pixelId: eventTargetId || integration.pixelId,
      eventsReceived,
      metaTargetId: eventTargetId,
      metaResponse: result,
      hasAdsAttribution: contactHasAdsAttribution(contact),
      pixelMirror,
      payload,
      ...extraReturn,
    }
  } catch (err) {
    await recordMetaEventDelivery(prisma, {
      userId,
      contactId: contact?.id,
      activityId,
      eventName,
      eventId,
      pixelId: eventTargetId || integration?.pixelId || null,
      actionSource: payload?.action_source || null,
      eventTime: payload?.event_time ?? null,
      value: amount,
      hasFbc: Boolean(payload?.user_data?.fbc),
      hasFbp: Boolean(payload?.user_data?.fbp),
      hasAdsAttribution: contactHasAdsAttribution(contact),
      httpOk: Boolean(err?.httpOk),
      eventsReceived: Number(err?.metaResponse?.events_received) || 0,
      fbtraceId: err?.metaResponse?.fbtrace_id || null,
      error: err.message,
      metaMessages: err?.metaResponse?.messages || err?.metaResponse || null,
      testMode: false,
    }).catch(() => {})

    await recordIntegrationResult(prisma, userId, { eventName, error: err.message })
    return {
      sent: false,
      eventId,
      eventName,
      value: amount,
      trackingMode: mode?.mode || resolveTrackingMode(contact).mode,
      error: err.message,
      metaResponse: err.metaResponse,
      hasAdsAttribution: contactHasAdsAttribution(contact),
      ...extraReturn,
    }
  }
}

async function dispatchIdempotentMetaEvent(prisma, {
  userId,
  contact,
  integration,
  eventName,
  eventIdPrefix,
  idempotencyField,
  buildPayload,
  amount = null,
  ticket = null,
  gate = true,
}) {
  if (!gate) {
    return { sent: false, skipped: true, reason: "disabled" }
  }
  if (!integration?.pixelId || !integration?.accessToken) {
    return { sent: false, skipped: true, reason: "not_configured" }
  }
  if (contact[idempotencyField]) {
    return { sent: false, skipped: true, reason: "already_sent", eventName }
  }

  const result = await dispatchMetaEvent(prisma, {
    userId,
    contact,
    integration,
    eventName,
    eventIdPrefix,
    stableEventId: Boolean(getFunnelStage(eventName).stableEventId),
    buildPayload,
    amount,
    ticket,
  })

  if (result.sent) {
    const claim = await prisma.crmContact.updateMany({
      where: { id: contact.id, [idempotencyField]: null },
      data: { [idempotencyField]: new Date() },
    })
    if (claim.count === 0) {
      return { sent: false, skipped: true, reason: "already_sent", eventName, race: true }
    }
  }

  return result
}

async function getEnabledIntegration(prisma, userId) {
  const { integration, metaUserId, source } = await resolveMetaIntegrationForTracking(prisma, userId)
  if (!integration?.enabled) return { integration: null, metaUserId, source, skipped: true, reason: "disabled" }
  return { integration, metaUserId, source }
}

async function trackContactEvent(prisma, { userId, contact }) {
  const { integration, metaUserId, skipped, reason } = await getEnabledIntegration(prisma, userId)
  if (skipped) return { sent: false, skipped: true, reason }
  if (!integration?.pixelId || !integration?.accessToken) {
    return { sent: false, skipped: true, reason: "not_configured" }
  }
  if (!contactHasLpAttribution(contact)) {
    return { sent: false, skipped: true, reason: "no_lp_attribution" }
  }

  const eventId = resolveContactEventId(contact)
  if (!eventId) {
    return { sent: false, skipped: true, reason: "missing_contact_event_id" }
  }
  if (contact.contactEventSentAt) {
    return { sent: false, skipped: true, reason: "already_sent", eventName: CONTACT_EVENT }
  }

  const mode = resolveTrackingMode(contact)
  // Contact do LP usa pathway CRM (website), mesmo se depois veio CTWA
  const crmMode = { mode: "crm" }
  const recordUserId = metaUserId || userId

  try {
    const payload = buildContactEvent({
      contact,
      eventId,
      userId: recordUserId,
      integration,
      mode: crmMode,
    })
    if (isEventTimeExpired(payload?.event_time)) {
      const ageDays = Math.round((Date.now() / 1000 - Number(payload.event_time)) / 86400)
      console.warn(
        JSON.stringify({
          tag: "meta-event-expired-skip",
          userId: recordUserId,
          contactId: contact?.id,
          eventName: CONTACT_EVENT,
          eventId,
          ageDays,
        }),
      )
      return { sent: false, skipped: true, reason: "expirado", eventName: CONTACT_EVENT, ageDays }
    }
    // Contact não é evento de funil contável — envia sem assert de content_category do funil
    const eventTargetId = await resolveEventTargetId(integration, crmMode)
    const result = await sendMetaEvent(integration, payload, { eventTargetId })
    const accepted = isMetaDeliveryAccepted(result)
    const eventsReceived = Number(result.events_received) || 0

    await recordMetaEventDelivery(prisma, {
      userId: recordUserId,
      contactId: contact?.id,
      eventName: CONTACT_EVENT,
      eventId,
      pixelId: eventTargetId || integration.pixelId,
      actionSource: payload?.action_source || null,
      eventTime: payload?.event_time ?? null,
      hasFbc: Boolean(payload?.user_data?.fbc),
      hasFbp: Boolean(payload?.user_data?.fbp),
      hasAdsAttribution: contactHasAdsAttribution(contact),
      httpOk: true,
      eventsReceived,
      fbtraceId: result.fbtrace_id || null,
      error: accepted ? null : "META_ZERO_EVENTS_RECEIVED",
      metaMessages: result.messages || null,
      testMode: Boolean(result.testMode),
    })

    if (!accepted) {
      const msg = "Meta respondeu OK mas events_received=0 — evento não foi aceito no Pixel."
      await recordIntegrationResult(prisma, recordUserId, { eventName: CONTACT_EVENT, error: msg })
      return {
        sent: false,
        eventId,
        eventName: CONTACT_EVENT,
        eventsReceived: 0,
        error: msg,
        metaResponse: result,
      }
    }

    await recordIntegrationResult(prisma, recordUserId, {
      eventName: CONTACT_EVENT,
      eventsReceived,
    })

    const claim = await prisma.crmContact.updateMany({
      where: { id: contact.id, contactEventSentAt: null },
      data: { contactEventSentAt: new Date() },
    })
    if (claim.count === 0) {
      return { sent: false, skipped: true, reason: "already_sent", eventName: CONTACT_EVENT, race: true }
    }

    return {
      sent: true,
      eventId,
      eventName: CONTACT_EVENT,
      trackingMode: mode.mode,
      eventsReceived,
      metaTargetId: eventTargetId,
      metaResponse: result,
      payload,
    }
  } catch (err) {
    await recordMetaEventDelivery(prisma, {
      userId: recordUserId,
      contactId: contact?.id,
      eventName: CONTACT_EVENT,
      eventId,
      pixelId: integration?.pixelId || null,
      hasAdsAttribution: contactHasAdsAttribution(contact),
      httpOk: Boolean(err?.httpOk),
      eventsReceived: Number(err?.metaResponse?.events_received) || 0,
      fbtraceId: err?.metaResponse?.fbtrace_id || null,
      error: err.message,
      metaMessages: err?.metaResponse?.messages || err?.metaResponse || null,
    })
    await recordIntegrationResult(prisma, recordUserId, { eventName: CONTACT_EVENT, error: err.message })
    return {
      sent: false,
      eventId,
      eventName: CONTACT_EVENT,
      error: err.message,
      metaResponse: err.metaResponse,
    }
  }
}

async function trackConversationStartedEvent(prisma, { userId, contact, eventTime = null }) {
  const { integration, metaUserId, skipped, reason } = await getEnabledIntegration(prisma, userId)
  if (skipped) return { sent: false, skipped: true, reason }

  const eventTimeSec = toEventTimeSec(eventTime)
  // Fail-fast: 1ª inbound fora da janela Meta (>7d) — nem monta payload/atriuição.
  if (eventTimeSec != null && isEventTimeExpired(eventTimeSec)) {
    const ageDays = Math.round((Date.now() / 1000 - Number(eventTimeSec)) / 86400)
    console.warn(
      JSON.stringify({
        tag: "meta-event-expired-skip",
        userId,
        contactId: contact?.id,
        eventName: CONVERSATION_STARTED_EVENT,
        ageDays,
      }),
    )
    return {
      sent: false,
      skipped: true,
      reason: "expirado",
      eventName: CONVERSATION_STARTED_EVENT,
      ageDays,
    }
  }

  const contactReady = await ensureAttributionBeforeMetaEvent(prisma, {
    userId,
    contact,
    attributionUserId: metaUserId,
  })

  // Twin CAPI do Contact da LP (mesmo event_id do Pixel), se atribuição ainda não disparou
  if (contactHasLpAttribution(contactReady) && !contactReady.contactEventSentAt) {
    await trackContactEvent(prisma, { userId, contact: contactReady }).catch(() => {})
  }

  return dispatchIdempotentMetaEvent(prisma, {
    userId: metaUserId,
    contact: contactReady,
    integration,
    eventName: CONVERSATION_STARTED_EVENT,
    eventIdPrefix: "vesto-conversation-started",
    idempotencyField: "conversationStartedEventSentAt",
    buildPayload: ({ eventId, mode }) =>
      buildConversationStartedEvent({
        contact: contactReady,
        eventId,
        userId: metaUserId,
        integration,
        mode,
        // Horário da 1ª mensagem (não do clique) — campanha otimiza no dia da conversa.
        eventTime: eventTimeSec,
      }),
    gate: true,
  })
}

/** Meta CAPI rejeita event_time > 7 dias. Margem de 1h pra upload. */
const META_EVENT_MAX_AGE_MS = Number(process.env.META_EVENT_MAX_AGE_MS || 7 * 24 * 60 * 60 * 1000)
const META_EVENT_UPLOAD_SLACK_MS = Number(process.env.META_EVENT_UPLOAD_SLACK_MS || 60 * 60 * 1000)

/**
 * Replay ConversationStarted só com 1ª inbound REAL no CRM (não inventa lead).
 * Usado pós-reconnect/backfill pra fechar buraco de otimização dentro da janela de 7d.
 *
 * @returns {{ ok, dryRun, candidates, sent, skipped, errors, sample }}
 */
async function replayConversationStartedGap(prisma, {
  userId,
  since = null,
  until = null,
  dryRun = true,
  limit = 200,
  requireAdsAttribution = false,
} = {}) {
  if (!userId) return { ok: false, error: "missing_userId" }

  const now = Date.now()
  const maxAgeMs = Math.max(0, META_EVENT_MAX_AGE_MS - META_EVENT_UPLOAD_SLACK_MS)
  const oldestAllowed = new Date(now - maxAgeMs)
  const sinceDate = since ? new Date(since) : oldestAllowed
  const untilDate = until ? new Date(until) : new Date(now)
  const floor = sinceDate.getTime() > oldestAllowed.getTime() ? sinceDate : oldestAllowed

  const { integration, metaUserId, skipped, reason } = await getEnabledIntegration(prisma, userId)
  if (skipped) {
    return { ok: true, dryRun, sent: 0, skipped: 0, candidates: 0, reason, sample: [] }
  }

  const rows = await prisma.$queryRawUnsafe(
    `SELECT c.id AS "contactId",
            c."remoteJid" AS "remoteJid",
            c.phone,
            c.name,
            c."pushName" AS "pushName",
            c."customFields" AS "customFields",
            MIN(m.timestamp) AS "firstInbound"
     FROM "CrmContact" c
     JOIN "CrmConversation" cv ON cv."contactId" = c.id
     JOIN "CrmMessage" m ON m."conversationId" = cv.id AND m."fromMe" = false
     WHERE c."userId" = $1
       AND c."conversationStartedEventSentAt" IS NULL
       AND m.timestamp >= $2
       AND m.timestamp <= $3
     GROUP BY c.id
     HAVING MIN(m.timestamp) >= $2
     ORDER BY MIN(m.timestamp) ASC
     LIMIT $4`,
    userId,
    floor,
    untilDate,
    Math.max(1, Math.min(2000, Number(limit) || 200)),
  )

  const stats = {
    ok: true,
    dryRun: Boolean(dryRun),
    metaUserId,
    pixelId: integration?.pixelId || null,
    window: {
      since: floor.toISOString(),
      until: untilDate.toISOString(),
      maxAgeDays: Math.round(maxAgeMs / 86400000),
    },
    candidates: rows.length,
    sent: 0,
    skipped: 0,
    errors: 0,
    withAdsAttribution: 0,
    withoutAdsAttribution: 0,
    tooOld: 0,
    sample: [],
    results: [],
  }

  for (const row of rows) {
    const firstInbound = row.firstInbound instanceof Date ? row.firstInbound : new Date(row.firstInbound)
    const ageMs = now - firstInbound.getTime()
    if (!Number.isFinite(firstInbound.getTime()) || ageMs > maxAgeMs) {
      stats.tooOld += 1
      stats.skipped += 1
      continue
    }

    const contact = {
      id: row.contactId,
      remoteJid: row.remoteJid,
      phone: row.phone,
      name: row.name,
      pushName: row.pushName,
      customFields: row.customFields,
      conversationStartedEventSentAt: null,
    }
    const hasAds = contactHasAdsAttribution(contact)
    if (hasAds) stats.withAdsAttribution += 1
    else stats.withoutAdsAttribution += 1

    if (requireAdsAttribution && !hasAds) {
      stats.skipped += 1
      continue
    }

    const preview = {
      contactId: contact.id,
      phone: contact.phone || null,
      remoteJid: contact.remoteJid,
      firstInbound: firstInbound.toISOString(),
      ageHours: Math.round((ageMs / 3600000) * 10) / 10,
      hasAdsAttribution: hasAds,
      mode: resolveTrackingMode(contact).mode,
    }
    if (stats.sample.length < 15) stats.sample.push(preview)

    if (dryRun) {
      stats.results.push({ ...preview, action: "dry_run" })
      continue
    }

    try {
      const result = await trackConversationStartedEvent(prisma, {
        userId,
        contact,
        eventTime: firstInbound,
      })
      if (result?.sent) {
        stats.sent += 1
        stats.results.push({ ...preview, action: "sent", eventId: result.eventId || null })
      } else {
        stats.skipped += 1
        stats.results.push({
          ...preview,
          action: "skipped",
          reason: result?.reason || result?.error || "not_sent",
        })
      }
    } catch (err) {
      stats.errors += 1
      stats.results.push({ ...preview, action: "error", error: err?.message || String(err) })
    }

    // Evita rajada na Graph API
    await new Promise((r) => setTimeout(r, 120))
  }

  console.warn(
    JSON.stringify({
      tag: "meta-replay",
      event: CONVERSATION_STARTED_EVENT,
      userId,
      dryRun: stats.dryRun,
      candidates: stats.candidates,
      sent: stats.sent,
      skipped: stats.skipped,
      errors: stats.errors,
      withAds: stats.withAdsAttribution,
    }),
  )

  return stats
}

async function trackLeadQualifiedEvent(prisma, { userId, contact, eventTime = null }) {
  const { integration, metaUserId, skipped, reason } = await getEnabledIntegration(prisma, userId)
  if (skipped) return { sent: false, skipped: true, reason }

  const contactReady = await ensureAttributionBeforeMetaEvent(prisma, {
    userId,
    contact,
    attributionUserId: metaUserId,
  })

  // Momento real da qualificação (agora), nunca data de criação do lead / clique.
  const eventTimeSec = toEventTimeSec(eventTime != null ? eventTime : new Date())

  return dispatchIdempotentMetaEvent(prisma, {
    userId: metaUserId,
    contact: contactReady,
    integration,
    eventName: LEAD_QUALIFIED_EVENT,
    eventIdPrefix: "vesto-lead-qualified",
    idempotencyField: "qualifiedEventSentAt",
    buildPayload: ({ eventId, mode }) =>
      buildLeadQualifiedEvent({
        contact: contactReady,
        eventId,
        userId: metaUserId,
        integration,
        mode,
        eventTime: eventTimeSec,
      }),
    gate: true,
  })
}

async function trackCrmQuoteEvent(prisma, { userId, contact, amount, eventTime = null }) {
  const { integration, metaUserId, source } = await resolveMetaIntegrationForTracking(prisma, userId)
  if (!integration?.enabled || !integration.sendQuotes) {
    return {
      sent: false,
      skipped: true,
      reason: "disabled",
      message: "Meta desativada para orçamentos. Configure em Integrações (conta do dono da empresa).",
      metaSource: source,
    }
  }
  if (!integration.pixelId || !integration.accessToken) {
    return {
      sent: false,
      skipped: true,
      reason: "not_configured",
      message: "Pixel/token Meta não configurados na conta do dono.",
      metaSource: source,
    }
  }

  const contactReady = await ensureAttributionBeforeMetaEvent(prisma, {
    userId,
    contact,
    attributionUserId: metaUserId,
  })

  // eventTime opcional (ex.: marcação retroativa do scanner com a hora real do orçamento).
  const eventTimeSec = eventTime != null ? toEventTimeSec(eventTime) : undefined

  return dispatchIdempotentMetaEvent(prisma, {
    userId: metaUserId,
    contact: contactReady,
    integration,
    eventName: QUOTE_EVENT,
    eventIdPrefix: "vesto-quote",
    idempotencyField: "quoteEventSentAt",
    amount,
    buildPayload: ({ eventId, mode }) =>
      buildQuoteEvent({
        contact: contactReady,
        amount,
        eventId,
        userId: metaUserId,
        integration,
        mode,
        eventTime: eventTimeSec,
      }),
    gate: true,
  })
}

/**
 * Purchase ao vivo: 1 envio por venda (activityId), não 1x por lead para sempre.
 * Assim compras novas continuam indo à Meta mesmo se o lead já teve Purchase (ex.: backfill).
 */
async function trackCrmPurchaseEvent(
  prisma,
  { userId, contact, amount, ticket, force = false, activityId = null, eventTime = null },
) {
  const { integration, metaUserId, source } = await resolveMetaIntegrationForTracking(prisma, userId)
  if (!integration?.enabled || !integration.sendPurchases) {
    return {
      sent: false,
      skipped: true,
      reason: "disabled",
      message: "Meta desativada para compras. Configure em Integrações (conta do dono da empresa).",
      metaSource: source,
    }
  }
  if (!integration.pixelId || !integration.accessToken) {
    return {
      sent: false,
      skipped: true,
      reason: "not_configured",
      message: "Pixel/token Meta não configurados na conta do dono.",
      metaSource: source,
    }
  }

  let contactReady = await ensureAttributionBeforeMetaEvent(prisma, {
    userId,
    contact,
    attributionUserId: metaUserId,
  })

  const hasAttr = contactHasAdsAttribution(contactReady)
  const occurrenceTicket =
    (activityId && String(activityId)) || (ticket != null && String(ticket).trim()) || null

  // Idempotência por venda (activity), não por contato.
  if (activityId && !force) {
    const activity = await prisma.crmContactActivity.findFirst({
      where: { id: activityId, contactId: contactReady.id },
      select: { id: true, payload: true },
    })
    const payload =
      activity?.payload && typeof activity.payload === "object" && !Array.isArray(activity.payload)
        ? activity.payload
        : {}
    if (payload.metaPurchaseSentAt) {
      return {
        sent: false,
        skipped: true,
        reason: "already_sent",
        eventName: PURCHASE_EVENT,
        message: "Esta venda já foi enviada à Meta.",
        metaSource: source,
        hasAdsAttribution: hasAttr,
      }
    }
  }

  // Caminho legado (ex.: tag) sem activityId: mantém máx. 1 Purchase por lead.
  if (!activityId && contactReady.purchaseEventSentAt && !force) {
    return {
      sent: false,
      skipped: true,
      reason: "already_sent",
      eventName: PURCHASE_EVENT,
      message: "Purchase já enviado para este lead (use o botão Compra para nova venda).",
      metaSource: source,
      hasAdsAttribution: hasAttr,
    }
  }

  if (force && !activityId && contactReady.purchaseEventSentAt) {
    await prisma.crmContact.update({
      where: { id: contactReady.id },
      data: { purchaseEventSentAt: null },
    })
    contactReady = { ...contactReady, purchaseEventSentAt: null }
  }

  const eventTimeSec = toEventTimeSec(eventTime)

  const result = await dispatchMetaEvent(prisma, {
    userId: metaUserId,
    contact: contactReady,
    integration,
    eventName: PURCHASE_EVENT,
    eventIdPrefix: getFunnelStage(PURCHASE_EVENT).eventIdPrefix,
    ticket: occurrenceTicket,
    amount,
    activityId,
    buildPayload: ({ eventId, mode }) =>
      buildPurchaseEvent({
        contact: contactReady,
        amount,
        ticket: ticket || occurrenceTicket,
        eventId,
        userId: metaUserId,
        integration,
        mode,
        eventTime: eventTimeSec,
      }),
  })

  if (result.sent) {
    try {
      await prisma.crmContact.update({
        where: { id: contactReady.id },
        data: { purchaseEventSentAt: new Date() },
      })
    } catch (flagErr) {
      console.error("[meta] falha ao gravar purchaseEventSentAt", flagErr?.message || flagErr)
    }

    if (activityId) {
      try {
        const activity = await prisma.crmContactActivity.findFirst({
          where: { id: activityId, contactId: contactReady.id },
          select: { id: true, payload: true },
        })
        if (activity) {
          const prev =
            activity.payload && typeof activity.payload === "object" && !Array.isArray(activity.payload)
              ? activity.payload
              : {}
          await prisma.crmContactActivity.update({
            where: { id: activity.id },
            data: {
              payload: {
                ...prev,
                metaPurchaseSentAt: new Date().toISOString(),
                metaEventId: result.eventId || null,
                metaHasAdsAttribution: hasAttr,
                metaEventsReceived: result.eventsReceived ?? null,
              },
            },
          })
        }
      } catch (flagErr) {
        console.error("[meta] falha ao gravar metaPurchaseSentAt na activity", flagErr?.message || flagErr)
      }
    }
  }

  return {
    ...result,
    metaSource: source,
    hasAdsAttribution: hasAttr,
  }
}

async function testMetaIntegration(prisma, userId) {
  const integration = await getMetaIntegrationCredentials(prisma, userId)
  if (!integration?.pixelId || !integration?.accessToken) {
    return { error: "NOT_CONFIGURED", message: "Configure o Pixel e o token antes de testar." }
  }

  const results = []
  const testCode = resolveTestEventCode(integration, { useTestCode: true })
  if (!testCode) {
    return {
      error: "VALIDATION",
      message:
        "Configure o código de eventos de teste em Integrações → Meta antes de usar o botão Testar. Eventos de funil não são enviados ao dataset real por este botão.",
    }
  }
  const testHint = ` Código ${testCode} — veja em Eventos de teste.`

  const mockContact = {
    id: `test-contact-${userId}`,
    phone: "5547999999999",
    pushName: "Teste Vesto",
    customFields: {},
  }

  const testUserData = ensureUserData(mockContact, { userId })
  testUserData.client_ip_address = "254.254.254.254"
  testUserData.client_user_agent = VESTO_USER_AGENT

  const sendTest = async (name, payload) => {
    try {
      const result = await sendMetaEvent(integration, payload, { useTestCode: true })
      results.push({
        name,
        ok: true,
        eventsReceived: result.events_received,
        fbtrace_id: result.fbtrace_id,
        content_category: payload?.custom_data?.content_category,
        event_name: payload?.event_name,
        event_id: payload?.event_id,
      })
      return true
    } catch (err) {
      results.push({ name, ok: false, error: err.message, metaResponse: err.metaResponse })
      return false
    }
  }

  const ok = await sendTest("TestEvent", {
    event_name: "TestEvent",
    event_time: Math.floor(Date.now() / 1000),
    event_id: `vesto-test-${userId}-${Date.now()}`,
    action_source: "website",
    event_source_url: "https://vesto.group/dashboard/integrations",
    user_data: testUserData,
  })

  if (!ok) {
    const failed = results.find((r) => !r.ok)
    await recordIntegrationResult(prisma, userId, { eventName: "TestEvent", error: failed?.error })
    return { error: "META_API_ERROR", message: `TestEvent falhou: ${failed?.error}` }
  }

  const crmMode = { mode: "crm" }
  const tests = [
    {
      name: CONVERSATION_STARTED_EVENT,
      payload: buildConversationStartedEvent({
        contact: mockContact,
        eventId: `vesto-test-conversation-${userId}-${Date.now()}`,
        userId,
        integration,
        mode: crmMode,
      }),
    },
    {
      name: LEAD_QUALIFIED_EVENT,
      payload: buildLeadQualifiedEvent({
        contact: mockContact,
        eventId: `vesto-test-qualified-${userId}-${Date.now()}`,
        userId,
        integration,
        mode: crmMode,
      }),
    },
    {
      name: QUOTE_EVENT,
      payload: buildQuoteEvent({
        contact: mockContact,
        amount: 99.9,
        eventId: `vesto-test-quote-${userId}-${Date.now()}`,
        userId,
        integration,
        mode: crmMode,
      }),
    },
    {
      name: PURCHASE_EVENT,
      payload: buildPurchaseEvent({
        contact: mockContact,
        amount: 199.9,
        ticket: "TEST-001",
        eventId: `vesto-test-purchase-${userId}-${Date.now()}`,
        userId,
        integration,
        mode: crmMode,
      }),
    },
  ]

  for (const t of tests) {
    await sendTest(t.name, t.payload)
  }

  const testWabaIds = listIntegrationWabaIds(integration)
  if (resolveSendMode(integration) !== SEND_MODE_PIXEL_SITE && testWabaIds.length) {
    for (const rawId of testWabaIds) {
      const wabaId = parseFacebookPageId(rawId)
      try {
        const datasetId = await resolveWabaDatasetId(wabaId, integration.accessToken)
        results.push({ name: `CTWA Dataset (WABA ${rawId})`, ok: true, datasetId, optional: true })
      } catch (err) {
        results.push({
          name: `CTWA Dataset (WABA ${rawId})`,
          ok: false,
          error: err.message,
          optional: true,
        })
      }
    }
  }

  const failed = results.filter((r) => !r.ok && !r.optional)
  const lastOk = results.filter((r) => r.ok && !r.optional).pop() || results.filter((r) => r.ok).pop()
  await recordIntegrationResult(prisma, userId, {
    eventName: lastOk?.name || "TestEvent",
    error: failed.length ? failed.map((f) => `${f.name}: ${f.error}`).join("; ") : null,
  })

  if (failed.length > 0 && failed.length === results.filter((r) => !r.optional).length) {
    return { error: "META_API_ERROR", message: failed.map((f) => f.error).join(" | ") }
  }

  const summary = results.map((r) => (r.ok ? `${r.name} ✓` : `${r.name} ✗`)).join(" · ")

  return {
    ok: true,
    results,
    message: `Testes Meta: ${summary}.${testHint}`,
  }
}

const { isQualifiedTagName } = require("./crmDefaults")
const { parseContactCommerceField } = require("./crmCore")

const QUOTE_TAG_NAME = "Orçamento"
const PURCHASE_TAG_NAME = "Comprou"

function isQuoteTagName(name) {
  const n = String(name || "").trim()
  return n === QUOTE_TAG_NAME || n.startsWith(`${QUOTE_TAG_NAME} `)
}

async function trackMetaForContactTag(prisma, { userId, contact, tagName }) {
  const name = String(tagName || "")
  if (isQualifiedTagName(name)) {
    return trackLeadQualifiedEvent(prisma, { userId, contact })
  }
  if (isQuoteTagName(name)) {
    const quote = parseContactCommerceField(contact.customFields, "quote")
    const amount = Number(quote?.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        sent: false,
        skipped: true,
        reason: "no_quote_amount",
        eventName: QUOTE_EVENT,
        message: "Use o botão Orçamento com valor. Só a tag visual não envia Quote à Meta.",
      }
    }
    return trackCrmQuoteEvent(prisma, { userId, contact, amount })
  }
  if (name === PURCHASE_TAG_NAME) {
    const purchase = parseContactCommerceField(contact.customFields, "purchase")
    const amount = Number(purchase?.amount)
    if (!Number.isFinite(amount) || amount <= 0) {
      return {
        sent: false,
        skipped: true,
        reason: "no_purchase_amount",
        eventName: PURCHASE_EVENT,
        message: "Use o botão Compra com valor. Só a tag visual não envia Purchase à Meta.",
      }
    }
    return trackCrmPurchaseEvent(prisma, {
      userId,
      contact,
      amount,
      ticket: purchase.ticket || null,
    })
  }
  return null
}

/**
 * Dispara Meta após tag criada fora do POST /crm/contacts/:id/tags (flow/AI/alerta).
 * Idempotente (qualifiedEventSentAt) — não mexe em envios já feitos; falha não quebra a tag.
 */
async function fireMetaForNewContactTag(prisma, { userId, contactId, tagName }) {
  const name = String(tagName || "").trim()
  if (!name) return null
  if (!isQualifiedTagName(name) && !isQuoteTagName(name) && name !== PURCHASE_TAG_NAME) {
    return null
  }
  try {
    const contact = await prisma.crmContact.findUnique({ where: { id: contactId } })
    if (!contact) return null
    return await trackMetaForContactTag(prisma, { userId, contact, tagName: name })
  } catch (err) {
    console.warn(
      JSON.stringify({
        tag: "meta-tag-fire-failed",
        userId,
        contactId,
        tagName: name,
        error: err?.message || String(err),
      }),
    )
    return { sent: false, error: err?.message || String(err) }
  }
}

module.exports = {
  CONTACT_EVENT,
  CONVERSATION_STARTED_EVENT,
  LEAD_QUALIFIED_EVENT,
  QUOTE_EVENT,
  PURCHASE_EVENT,
  CONTENT_CATEGORY,
  FUNNEL_STAGES,
  FUNNEL_EVENT_NAMES,
  isFunnelEventName,
  assertFunnelPayloadHasContentCategory,
  VESTO_EVENT_SOURCE_URL,
  formatIntegrationRow,
  getMetaIntegration,
  getMetaIntegrationEnriched,
  getMetaIntegrationCredentials,
  resolveMetaIntegrationForTracking,
  resolveWabaDatasetId,
  resolveEventTargetId,
  sanitizeCtwaPayloadForTarget,
  resolveTestEventCode,
  buildOccurrenceEventId,
  upsertMetaIntegration,
  updateMetaLpIntegration,
  trackContactEvent,
  trackConversationStartedEvent,
  replayConversationStartedGap,
  META_EVENT_MAX_AGE_MS,
  trackLeadQualifiedEvent,
  trackCrmQuoteEvent,
  trackCrmPurchaseEvent,
  testMetaIntegration,
  sendMetaEvent,
  resolveTrackingMode,
  buildContactEvent,
  buildConversationStartedEvent,
  buildLeadQualifiedEvent,
  buildQuoteEvent,
  buildPurchaseEvent,
  buildFunnelCustomData,
  buildCrmUserData,
  buildCtwaUserData,
  attachLpAttributionToUserData,
  resolveEventSourceUrl,
  trackMetaForContactTag,
  fireMetaForNewContactTag,
  CTWA_META_EVENT_NAMES,
  resolveMetaPayloadEventName,
  useCtwaEventAliases,
  useCtwaBusinessMessaging,
  shouldFallbackCtwaBusinessMessaging,
  rebuildCtwaPayloadAsSystemGenerated,
  useWabaDatasetTarget,
  allowCtwaPixelFallback,
  isMetaBlockedTestContact,
  listMetaBlockedTestPhones,
  CTWA_META_EVENT_NAMES,
  resolveSendMode,
  normalizeSendMode,
  shouldUseBusinessMessaging,
  shouldUseWabaDataset,
  shouldUseCtwaEventAliases,
  simulateRoutingDecision,
  SEND_MODES,
  SEND_MODE_LABELS,
  SEND_MODE_PIXEL_SITE,
  SEND_MODE_DATASET_WHATSAPP,
  SEND_MODE_AUTO,
  isEventTimeExpired,
  extractCtwaReferralIds,
}

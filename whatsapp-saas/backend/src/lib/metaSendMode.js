/**
 * Modo de envio CAPI por empresa (substitui flags globais META_CTWA_* / META_USE_WABA_*).
 *
 * - pixel_site: tudo no Pixel (comportamento pré-93ad56c)
 * - dataset_whatsapp: tudo no dataset WABA (business_messaging + aliases oficiais)
 * - automatico_por_origem: CTWA→WABA; LP/orgânico→Pixel
 */

const SEND_MODE_PIXEL_SITE = "pixel_site"
const SEND_MODE_DATASET_WHATSAPP = "dataset_whatsapp"
const SEND_MODE_AUTO = "automatico_por_origem"

const SEND_MODES = Object.freeze([
  SEND_MODE_PIXEL_SITE,
  SEND_MODE_DATASET_WHATSAPP,
  SEND_MODE_AUTO,
])

const SEND_MODE_LABELS = Object.freeze({
  [SEND_MODE_PIXEL_SITE]:
    "Pixel do site — LP e CTWA no Pixel (website/system_generated). Comportamento clássico.",
  [SEND_MODE_DATASET_WHATSAPP]:
    "Dataset WhatsApp — todos os eventos no dataset do WABA (business_messaging).",
  [SEND_MODE_AUTO]:
    "Automático por origem — CTWA → dataset WABA; LP/orgânico → Pixel do site.",
})

function normalizeSendMode(raw) {
  const v = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/-/g, "_")
  if (v === "pixel" || v === "pixel_site" || v === "site") return SEND_MODE_PIXEL_SITE
  if (v === "dataset_whatsapp" || v === "waba" || v === "whatsapp") return SEND_MODE_DATASET_WHATSAPP
  if (v === "automatico_por_origem" || v === "auto" || v === "automatic") return SEND_MODE_AUTO
  return null
}

/**
 * Resolve modo da integração. Env globais NÃO sobrescrevem empresa com modo definido.
 * Sem modo no banco → pixel_site (seguro / pré-93ad56c). Env só documenta fallback de código.
 */
function resolveSendMode(integration) {
  const fromDb = normalizeSendMode(integration?.sendMode)
  if (fromDb) return fromDb
  // Fallback de código (nunca força BM global):
  return SEND_MODE_PIXEL_SITE
}

/** CTWA tracking mode + sendMode pedem business_messaging + aliases oficiais.
 * LP/orgânico NUNCA usa BM — mesmo em dataset_whatsapp — senão as colunas do pixel somem.
 */
function shouldUseBusinessMessaging(integration, trackingMode) {
  const sendMode = resolveSendMode(integration)
  if (sendMode === SEND_MODE_PIXEL_SITE) return false
  // Só CTWA (com ctwa_clid) vai para BM/dataset; LP permanece no Pixel.
  if (trackingMode?.mode !== "ctwa") return false
  if (sendMode === SEND_MODE_DATASET_WHATSAPP) return true
  return sendMode === SEND_MODE_AUTO
}

function shouldUseWabaDataset(integration, trackingMode) {
  return shouldUseBusinessMessaging(integration, trackingMode)
}

function shouldUseCtwaEventAliases(integration, trackingMode) {
  // Aliases oficiais só no caminho BM; Pixel mantém ConversationStarted/LeadQualified/Quote.
  return shouldUseBusinessMessaging(integration, trackingMode)
}

function extractCtwaReferralIds(contact) {
  const meta =
    contact?.customFields && typeof contact.customFields === "object"
      ? contact.customFields.meta || contact.customFields
      : {}
  const adId =
    meta.adId ||
    meta.ad_id ||
    meta.sourceId ||
    meta.source_id ||
    meta?.utm?.ad_id ||
    meta?.utm?.adid ||
    null
  const sourceId = meta.sourceId || meta.source_id || meta.ctwaSourceId || null
  return {
    ad_id: adId ? String(adId) : null,
    source_id: sourceId ? String(sourceId) : null,
    ctwa_clid: meta.ctwaClid || meta.ctwa_clid || null,
  }
}

/**
 * Simula roteamento (sem Graph/envio) para testes.
 * leadKind: "lp" | "ctwa" | "organic"
 * internalEventName: ConversationStarted | LeadQualified | Quote | Purchase
 */
function simulateRoutingDecision({
  sendMode,
  leadKind,
  pixelId = "PIXEL",
  wabaDatasetId = "WABA_DATASET",
  internalEventName = "ConversationStarted",
}) {
  const mode = normalizeSendMode(sendMode) || SEND_MODE_PIXEL_SITE
  const tracking =
    leadKind === "ctwa"
      ? { mode: "ctwa", ctwaClid: "SIM_CLID" }
      : { mode: "crm" }
  const fakeIntegration = { sendMode: mode, pixelId, wabaIds: ["1"] }
  const useBm = shouldUseBusinessMessaging(fakeIntegration, tracking)
  const dest = useBm ? wabaDatasetId : pixelId
  const action_source =
    useBm
      ? "business_messaging"
      : leadKind === "lp"
        ? "website"
        : "system_generated"
  const aliases = {
    ConversationStarted: "LeadSubmitted",
    LeadQualified: "QualifiedLead",
    Quote: "InitiateCheckout",
    Purchase: "Purchase",
  }
  const event_name = useBm ? aliases[internalEventName] || internalEventName : internalEventName
  return {
    sendMode: mode,
    leadKind,
    trackingMode: tracking.mode,
    destino: dest,
    action_source,
    event_name,
    messaging_channel: useBm ? "whatsapp" : null,
  }
}

module.exports = {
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
}

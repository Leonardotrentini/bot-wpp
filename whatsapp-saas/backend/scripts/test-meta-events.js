/**
 * Testa payloads e (opcionalmente) envio real à Meta.
 * Uso: node scripts/test-meta-events.js
 * Env: META_PIXEL_ID, META_ACCESS_TOKEN, META_TEST_CODE (opcional)
 */

const {
  CONTACT_EVENT,
  CONVERSATION_STARTED_EVENT,
  LEAD_QUALIFIED_EVENT,
  QUOTE_EVENT,
  PURCHASE_EVENT,
  CONTENT_CATEGORY,
  VESTO_EVENT_SOURCE_URL,
  resolveTrackingMode,
  buildContactEvent,
  buildConversationStartedEvent,
  buildLeadQualifiedEvent,
  buildQuoteEvent,
  buildPurchaseEvent,
} = require("../src/lib/metaConversions")

const mockContactCrm = {
  id: "contact-crm-1",
  phone: "554796747378",
  pushName: "Lead LP",
  customFields: {
    meta: {
      fbclid: "IwARtestFbclid123",
      pageUrl: "https://lp.exemplo.com.br/?fbclid=IwARtestFbclid123",
      clientIp: "189.1.2.3",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0",
      attributionRef: "vst_abc12345",
      contactEventId: "vst_contact_vst_abc12345",
      email: "lead@exemplo.com.br",
    },
  },
}

const mockContactCtwa = {
  id: "contact-ctwa-1",
  phone: "554796747378",
  pushName: "Lead CTWA",
  customFields: { meta: { ctwaClid: "ARAkTestCtwaClid12345678901234567890123456789012" } },
}

const mockIntegration = {
  pixelId: process.env.META_PIXEL_ID || "000000000000000",
  accessToken: process.env.META_ACCESS_TOKEN || "",
  facebookPageId: process.env.META_PAGE_ID || "61586091841500",
  testEventCode: process.env.META_TEST_CODE || "",
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function testPayloads() {
  const crmMode = resolveTrackingMode(mockContactCrm)
  assert(crmMode.mode === "crm", "CRM contact should use crm mode")

  const contactEvent = buildContactEvent({
    contact: mockContactCrm,
    eventId: "vst_contact_vst_abc12345",
    userId: "user-1",
    integration: mockIntegration,
    mode: crmMode,
  })
  assert(contactEvent.event_name === CONTACT_EVENT, "Contact event_name")
  assert(contactEvent.action_source === "website", "Contact LP → website")
  assert(contactEvent.event_id === "vst_contact_vst_abc12345", "Contact event_id estável")
  assert(
    contactEvent.event_source_url === "https://lp.exemplo.com.br/?fbclid=IwARtestFbclid123",
    "Contact usa pageUrl da LP",
  )
  assert(contactEvent.user_data.client_ip_address === "189.1.2.3", "Contact client_ip_address")
  assert(contactEvent.user_data.client_user_agent.includes("Chrome"), "Contact client_user_agent")
  assert(contactEvent.user_data.em?.length === 1, "Contact inclui em hasheado")
  assert(contactEvent.user_data.fbc, "Contact inclui fbc")

  const conversationStarted = buildConversationStartedEvent({
    contact: mockContactCrm,
    eventId: "test-conversation-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: crmMode,
  })
  assert(conversationStarted.event_name === CONVERSATION_STARTED_EVENT, "ConversationStarted event_name")
  assert(conversationStarted.action_source === "website", "ConversationStarted LP com fbclid → website")
  assert(
    conversationStarted.custom_data.content_category === CONTENT_CATEGORY.CONVERSATION_STARTED,
    "conversation_started category",
  )
  assert(
    conversationStarted.event_source_url === "https://lp.exemplo.com.br/?fbclid=IwARtestFbclid123",
    "ConversationStarted event_source_url da LP",
  )
  assert(conversationStarted.user_data.fbc, "CRM should include fbc when fbclid stored")
  assert(conversationStarted.user_data.client_ip_address === "189.1.2.3", "ConversationStarted client_ip")
  assert(conversationStarted.user_data.em?.length === 1, "ConversationStarted inclui em")

  const leadQualified = buildLeadQualifiedEvent({
    contact: mockContactCrm,
    eventId: "test-qualified-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: crmMode,
  })
  assert(leadQualified.event_name === LEAD_QUALIFIED_EVENT, "LeadQualified event_name")
  assert(leadQualified.custom_data.content_category === CONTENT_CATEGORY.QUALIFIED_LEAD, "qualified_lead category")
  assert(
    leadQualified.event_source_url === "https://lp.exemplo.com.br/?fbclid=IwARtestFbclid123",
    "LeadQualified event_source_url da LP",
  )
  assert(leadQualified.action_source === "website", "LeadQualified LP → website")

  const quote = buildQuoteEvent({
    contact: mockContactCrm,
    amount: 500,
    eventId: "test-quote-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: crmMode,
  })
  assert(quote.event_name === QUOTE_EVENT, "Quote event_name")
  assert(quote.action_source === "website", "Quote LP → website")
  assert(quote.custom_data.event_source === "crm", "Quote CRM event_source")
  assert(quote.custom_data.content_category === CONTENT_CATEGORY.QUOTE, "Quote content_category")
  assert(quote.custom_data.lead_event_source === "Vesto", "Quote lead_event_source")
  assert(
    quote.event_source_url === "https://lp.exemplo.com.br/?fbclid=IwARtestFbclid123",
    "Quote event_source_url da LP",
  )
  assert(!quote.messaging_channel, "CRM should not have messaging_channel")

  const ctwaMode = resolveTrackingMode(mockContactCtwa)
  assert(ctwaMode.mode === "ctwa", "CTWA contact should use ctwa mode")

  const prevCtwaSrc = process.env.META_CTWA_ACTION_SOURCE
  delete process.env.META_CTWA_ACTION_SOURCE

  // Padrão atual: business_messaging + nomes oficiais Meta
  const ctwaBmDefault = buildLeadQualifiedEvent({
    contact: mockContactCtwa,
    eventId: "test-qualified-ctwa-bm-default",
    userId: "user-1",
    integration: mockIntegration,
    mode: ctwaMode,
  })
  assert(ctwaBmDefault.action_source === "business_messaging", "CTWA padrão business_messaging")
  assert(ctwaBmDefault.messaging_channel === "whatsapp", "CTWA padrão messaging_channel=whatsapp")
  assert(ctwaBmDefault.event_name === "QualifiedLead", "CTWA padrão → QualifiedLead")
  assert(ctwaBmDefault.user_data.ctwa_clid, "CTWA ctwa_clid")
  assert(ctwaBmDefault.user_data.whatsapp_business_account_id === 61586091841500, "CTWA WABA id")
  assert(ctwaBmDefault.user_data.ph?.length, "CTWA ph hash")
  assert(ctwaBmDefault.user_data.external_id?.length, "CTWA external_id")
  assert(!ctwaBmDefault.user_data.page_id, "CTWA must not send page_id")
  assert(ctwaBmDefault.custom_data.content_category === CONTENT_CATEGORY.QUALIFIED_LEAD, "CTWA qualified category")

  const ctwaConversation = buildConversationStartedEvent({
    contact: mockContactCtwa,
    eventId: "test-conversation-ctwa-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: ctwaMode,
  })
  assert(ctwaConversation.event_name === "LeadSubmitted", "CTWA padrão → LeadSubmitted")
  assert(ctwaConversation.action_source === "business_messaging", "CTWA conversation BM")

  const ctwaPurchase = buildPurchaseEvent({
    contact: mockContactCtwa,
    amount: 199,
    ticket: "PED-CTWA",
    eventId: "test-purchase-ctwa-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: ctwaMode,
  })
  assert(ctwaPurchase.event_name === "Purchase", "CTWA Purchase")
  assert(ctwaPurchase.action_source === "business_messaging", "CTWA Purchase BM")

  // Legado Pixel (opt-out)
  process.env.META_CTWA_ACTION_SOURCE = "system_generated"
  const ctwaQuote = buildQuoteEvent({
    contact: mockContactCtwa,
    amount: 500,
    eventId: "test-quote-ctwa-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: ctwaMode,
  })
  assert(ctwaQuote.event_name === "Quote", "CTWA Pixel Quote (coluna Ads)")
  assert(ctwaQuote.action_source === "system_generated", "opt-out system_generated")
  assert(!ctwaQuote.messaging_channel, "Pixel sem messaging_channel")
  assert(ctwaQuote.event_source_url, "CTWA system_generated com event_source_url")

  const ctwaQualifiedPixel = buildLeadQualifiedEvent({
    contact: mockContactCtwa,
    eventId: "test-qualified-ctwa-pixel",
    userId: "user-1",
    integration: mockIntegration,
    mode: ctwaMode,
  })
  assert(ctwaQualifiedPixel.event_name === "LeadQualified", "Pixel LeadQualified")
  assert(ctwaQualifiedPixel.action_source === "system_generated", "Pixel qualified system_generated")

  if (prevCtwaSrc == null) delete process.env.META_CTWA_ACTION_SOURCE
  else process.env.META_CTWA_ACTION_SOURCE = prevCtwaSrc

  const crmPurchase = buildPurchaseEvent({
    contact: mockContactCrm,
    amount: 800,
    ticket: "PED-99",
    eventId: "test-purchase-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: crmMode,
  })
  assert(crmPurchase.event_name === PURCHASE_EVENT, "CRM purchase event")
  assert(crmPurchase.action_source === "website", "CRM purchase LP → website")
  assert(crmPurchase.custom_data.content_category === CONTENT_CATEGORY.PURCHASE, "Purchase content_category")
  assert(
    crmPurchase.event_source_url === "https://lp.exemplo.com.br/?fbclid=IwARtestFbclid123",
    "Purchase event_source_url da LP",
  )

  // Sem pageUrl → fallback dashboard URL
  const bare = {
    id: "c-bare",
    phone: "5547999999999",
    customFields: { meta: { fbclid: "IwARx" } },
  }
  const bareEvt = buildLeadQualifiedEvent({
    contact: bare,
    eventId: "bare-1",
    userId: "u1",
    integration: mockIntegration,
    mode: { mode: "crm" },
  })
  assert(bareEvt.event_source_url === VESTO_EVENT_SOURCE_URL, "Fallback VESTO_EVENT_SOURCE_URL sem pageUrl")

  const { sanitizeCtwaPayloadForTarget } = require("../src/lib/metaConversions")
  const withWaba = {
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    user_data: { ctwa_clid: "Afxx", whatsapp_business_account_id: 123 },
  }
  const stripped = sanitizeCtwaPayloadForTarget(withWaba, { pixelId: "pix1" }, "pix1")
  assert(!stripped.user_data.whatsapp_business_account_id, "Pixel CTWA remove waba_id (evita 2804132)")
  assert(stripped.user_data.ctwa_clid === "Afxx", "mantém ctwa_clid no Pixel")
  const kept = sanitizeCtwaPayloadForTarget(withWaba, { pixelId: "pix1" }, "dataset99")
  assert(kept.user_data.whatsapp_business_account_id === 123, "dataset WABA mantém waba_id")

  console.log("✓ Payload tests passed (CRM + CTWA BM/QualifiedLead + Pixel opt-out + Contact EMQ)")
}

async function testLiveApi() {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PIXEL_ID) {
    console.log("⊘ Live API skipped (set META_PIXEL_ID + META_ACCESS_TOKEN)")
    return
  }

  const testEventCode = String(process.env.META_TEST_EVENT_CODE || process.env.META_TEST_CODE || "").trim()
  if (!testEventCode) {
    console.log("⊘ Live API skipped (defina META_TEST_EVENT_CODE — scripts não enviam ao dataset real sem test code)")
    return
  }

  const integration = {
    ...mockIntegration,
    pixelId: process.env.META_PIXEL_ID,
    accessToken: process.env.META_ACCESS_TOKEN,
    testEventCode,
  }

  const payload = buildQuoteEvent({
    contact: mockContactCrm,
    amount: 1,
    eventId: `vesto-script-test-${Date.now()}`,
    userId: "script-test",
    integration,
    mode: { mode: "crm" },
  })

  const url = `https://graph.facebook.com/v22.0/${integration.pixelId}/events?access_token=${encodeURIComponent(integration.accessToken)}`
  const body = { data: [payload], test_event_code: testEventCode }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const json = await res.json()
  if (!res.ok) {
    throw new Error(JSON.stringify(json))
  }
  console.log(`✓ Live API Quote (CRM) accepted — events_received: ${json.events_received}`)
}

async function main() {
  testPayloads()
  await testLiveApi()
  console.log("All meta event tests OK")
}

main().catch((err) => {
  console.error("Meta event tests FAILED:", err.message || err)
  process.exit(1)
})

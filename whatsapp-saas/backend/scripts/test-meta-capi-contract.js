/**
 * Contrato CAPI Meta — content_category, event_id, test_event_code.
 * Uso: node scripts/test-meta-capi-contract.js
 */

const fs = require("fs")
const path = require("path")
const {
  CONVERSATION_STARTED_EVENT,
  LEAD_QUALIFIED_EVENT,
  QUOTE_EVENT,
  PURCHASE_EVENT,
  CONTENT_CATEGORY,
  FUNNEL_STAGES,
  resolveTrackingMode,
  buildConversationStartedEvent,
  buildLeadQualifiedEvent,
  buildQuoteEvent,
  buildPurchaseEvent,
  buildOccurrenceEventId,
  resolveTestEventCode,
  resolveMetaPayloadEventName,
  sendMetaEvent,
  assertFunnelPayloadHasContentCategory,
} = require("../src/lib/metaConversions")

const mockContactCrm = {
  id: "contact-crm-1",
  phone: "554796747378",
  pushName: "Lead LP",
  customFields: { meta: { fbclid: "IwARtestFbclid123" } },
}

const mockContactCtwa = {
  id: "contact-ctwa-1",
  phone: "554796747378",
  pushName: "Lead CTWA",
  customFields: { meta: { ctwaClid: "ARAkTestCtwaClid12345678901234567890123456789012" } },
}

const mockIntegration = {
  pixelId: "1566611764859334",
  accessToken: "test-token",
  facebookPageId: "538521692670287",
  testEventCode: "TEST_FROM_DB",
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function assertFunnelPayload(payload, { eventName, contentCategory }) {
  assert(payload.event_name === eventName, `event_name esperado ${eventName}, recebeu ${payload.event_name}`)
  assert(payload.event_id, "event_id ausente")
  assert(payload.custom_data, "custom_data ausente")
  assert(
    payload.custom_data.content_category === contentCategory,
    `content_category esperado ${contentCategory}, recebeu ${payload.custom_data.content_category}`,
  )
  assert(payload.custom_data.lead_event_source === "Vesto", "lead_event_source deve ser Vesto")
}

function testFunnelStageMap() {
  assert(FUNNEL_STAGES[CONVERSATION_STARTED_EVENT].contentCategory === "conversation_started")
  assert(FUNNEL_STAGES[LEAD_QUALIFIED_EVENT].contentCategory === "qualified_lead")
  assert(FUNNEL_STAGES[QUOTE_EVENT].contentCategory === "quote")
  assert(FUNNEL_STAGES[PURCHASE_EVENT].contentCategory === "purchase")
  assert(CONTENT_CATEGORY.QUALIFIED_LEAD === "qualified_lead")
  console.log("✓ FUNNEL_STAGES map")
}

function testStableEventIds() {
  const stable = buildOccurrenceEventId({
    eventIdPrefix: "vesto-lead-qualified",
    contactId: "abc",
    stable: true,
  })
  assert(stable === "vesto-lead-qualified-abc", "event_id estável por contato")

  const purchase = buildOccurrenceEventId({
    eventIdPrefix: "vesto-purchase",
    contactId: "abc",
    ticket: "PED-1",
    stable: false,
  })
  assert(purchase === "vesto-purchase-abc-PED-1", "event_id com ticket")
  console.log("✓ event_id estável / por ocorrência")
}

function testTestEventCodeEnv() {
  const prevEnv = process.env.META_TEST_EVENT_CODE
  const prevDb = mockIntegration.testEventCode
  try {
    delete process.env.META_TEST_EVENT_CODE
    assert(resolveTestEventCode(mockIntegration, { useTestCode: false }) === null, "sem useTestCode")
    assert(resolveTestEventCode(mockIntegration, { useTestCode: true }) === "TEST_FROM_DB", "fallback DB")

    process.env.META_TEST_EVENT_CODE = "TEST_ENV_ONLY"
    assert(resolveTestEventCode(mockIntegration, { useTestCode: true }) === "TEST_ENV_ONLY", "env tem prioridade")
  } finally {
    if (prevEnv == null) delete process.env.META_TEST_EVENT_CODE
    else process.env.META_TEST_EVENT_CODE = prevEnv
    mockIntegration.testEventCode = prevDb
  }
  console.log("✓ test_event_code só com useTestCode + env/DB")
}

function testCrmPayloads() {
  const crmMode = resolveTrackingMode(mockContactCrm)
  const integration = mockIntegration
  const userId = "user-1"

  const stages = [
    {
      build: () =>
        buildConversationStartedEvent({
          contact: mockContactCrm,
          eventId: "vesto-conversation-started-contact-crm-1",
          userId,
          integration,
          mode: crmMode,
        }),
      eventName: CONVERSATION_STARTED_EVENT,
      contentCategory: "conversation_started",
    },
    {
      build: () =>
        buildLeadQualifiedEvent({
          contact: mockContactCrm,
          eventId: "vesto-lead-qualified-contact-crm-1",
          userId,
          integration,
          mode: crmMode,
        }),
      eventName: LEAD_QUALIFIED_EVENT,
      contentCategory: "qualified_lead",
    },
    {
      build: () =>
        buildQuoteEvent({
          contact: mockContactCrm,
          amount: 500,
          eventId: "vesto-quote-contact-crm-1",
          userId,
          integration,
          mode: crmMode,
        }),
      eventName: QUOTE_EVENT,
      contentCategory: "quote",
    },
    {
      build: () =>
        buildPurchaseEvent({
          contact: mockContactCrm,
          amount: 800,
          ticket: "PED-99",
          eventId: "vesto-purchase-contact-crm-1-PED-99",
          userId,
          integration,
          mode: crmMode,
        }),
      eventName: PURCHASE_EVENT,
      contentCategory: "purchase",
    },
  ]

  for (const stage of stages) {
    const payload = stage.build()
    assertFunnelPayload(payload, stage)
  }
  console.log("✓ payloads CRM com content_category")
}

function testCtwaPayloadsOfficialNames() {
  const prevAlias = process.env.META_USE_CTWA_EVENT_ALIASES
  const prevSrc = process.env.META_CTWA_ACTION_SOURCE
  delete process.env.META_USE_CTWA_EVENT_ALIASES
  delete process.env.META_CTWA_ACTION_SOURCE
  try {
    const ctwaMode = resolveTrackingMode(mockContactCtwa)
    assert(ctwaMode.mode === "ctwa", "modo ctwa")

    const conversation = buildConversationStartedEvent({
      contact: mockContactCtwa,
      eventId: "vesto-conversation-started-contact-ctwa-1",
      userId: "user-1",
      integration: mockIntegration,
      mode: ctwaMode,
    })
    const qualified = buildLeadQualifiedEvent({
      contact: mockContactCtwa,
      eventId: "vesto-lead-qualified-contact-ctwa-1",
      userId: "user-1",
      integration: mockIntegration,
      mode: ctwaMode,
    })
    const quote = buildQuoteEvent({
      contact: mockContactCtwa,
      amount: 500,
      eventId: "vesto-quote-contact-ctwa-1",
      userId: "user-1",
      integration: mockIntegration,
      mode: ctwaMode,
    })
    const purchase = buildPurchaseEvent({
      contact: mockContactCtwa,
      amount: 800,
      ticket: "PED-CTWA",
      eventId: "vesto-purchase-contact-ctwa-1-PED-CTWA",
      userId: "user-1",
      integration: mockIntegration,
      mode: ctwaMode,
    })

    // Padrão BM: business_messaging + nomes oficiais Meta + ctwa_clid
    for (const payload of [conversation, qualified, quote, purchase]) {
      assert(payload.action_source === "business_messaging", "CTWA padrão business_messaging")
      assert(payload.messaging_channel === "whatsapp", "CTWA padrão messaging_channel")
      assert(payload.user_data?.ctwa_clid, "CTWA user_data.ctwa_clid")
      assert(payload.custom_data?.content_category, "CTWA content_category")
    }
    assert(conversation.event_name === "LeadSubmitted", "BM: LeadSubmitted")
    assert(qualified.event_name === "QualifiedLead", "BM: QualifiedLead")
    assert(quote.event_name === "InitiateCheckout", "BM: InitiateCheckout")
    assert(purchase.event_name === "Purchase", "Purchase permanece Purchase")

    const integrationNoWaba = { ...mockIntegration, facebookPageId: "" }
    const quoteNoWaba = buildQuoteEvent({
      contact: mockContactCtwa,
      amount: 100,
      eventId: "vesto-quote-no-waba",
      userId: "user-1",
      integration: integrationNoWaba,
      mode: ctwaMode,
    })
    assert(quoteNoWaba.user_data.ctwa_clid, "CTWA sem WABA configurado ainda envia ctwa_clid")
    assert(!quoteNoWaba.user_data.whatsapp_business_account_id, "sem WABA id quando não configurado")

    // Opt-out Pixel legado
    process.env.META_CTWA_ACTION_SOURCE = "system_generated"
    const pixelQualified = buildLeadQualifiedEvent({
      contact: mockContactCtwa,
      eventId: "vesto-lead-qualified-pixel",
      userId: "user-1",
      integration: mockIntegration,
      mode: ctwaMode,
    })
    assert(pixelQualified.action_source === "system_generated", "opt-out Pixel")
    assert(pixelQualified.event_name === "LeadQualified", "Pixel → LeadQualified")
    const pixelConversation = buildConversationStartedEvent({
      contact: mockContactCtwa,
      eventId: "vesto-conversation-pixel",
      userId: "user-1",
      integration: mockIntegration,
      mode: ctwaMode,
    })
    assert(pixelConversation.event_name === "ConversationStarted", "Pixel → ConversationStarted")
    delete process.env.META_CTWA_ACTION_SOURCE
  } finally {
    if (prevAlias == null) delete process.env.META_USE_CTWA_EVENT_ALIASES
    else process.env.META_USE_CTWA_EVENT_ALIASES = prevAlias
    if (prevSrc == null) delete process.env.META_CTWA_ACTION_SOURCE
    else process.env.META_CTWA_ACTION_SOURCE = prevSrc
  }
  console.log("✓ payloads CTWA BM (LeadSubmitted/QualifiedLead) + Pixel opt-out")
}

function testCrmLpAttributionPayloads() {
  const contactLp = {
    id: "contact-lp-1",
    phone: "554796747378",
    customFields: {
      meta: {
        fbclid: "IwARtestFbclid123",
        fbc: "fb.1.1700000000.IwARtestFbclid123",
        fbp: "fb.1.1700000000.1234567890",
      },
    },
  }
  const crmMode = resolveTrackingMode(contactLp)
  assert(crmMode.mode === "crm", "LP sem ctwa = crm")

  const qualified = buildLeadQualifiedEvent({
    contact: contactLp,
    eventId: "vesto-lead-qualified-contact-lp-1",
    userId: "user-1",
    integration: mockIntegration,
    mode: crmMode,
  })
  assert(qualified.action_source === "website", "LP com fbc/fbp usa website")
  assert(qualified.user_data.fbc, "LP user_data.fbc")
  assert(qualified.user_data.fbp, "LP user_data.fbp")
  assert(qualified.custom_data.content_category === "qualified_lead", "LP content_category")
  console.log("✓ payloads LP com fbc/fbp + content_category")
}

function testSendMetaGuardrail() {
  const integration = { pixelId: "1", accessToken: "x", testEventCode: "TEST" }
  const valid = buildLeadQualifiedEvent({
    contact: mockContactCrm,
    eventId: "guardrail-ok",
    userId: "user-1",
    integration: mockIntegration,
    mode: { mode: "crm" },
  })
  assertFunnelPayloadHasContentCategory(valid)

  const invalid = { ...valid, custom_data: { lead_event_source: "Vesto", event_source: "crm" } }
  let threw = false
  try {
    assertFunnelPayloadHasContentCategory(invalid)
  } catch (err) {
    threw = err.code === "MISSING_CONTENT_CATEGORY"
  }
  assert(threw, "assertFunnelPayloadHasContentCategory deve lançar sem content_category")
  console.log("✓ guardrail assertFunnelPayloadHasContentCategory")
}

async function testSendMetaGuardrailAsync() {
  const integration = { pixelId: "1", accessToken: "x", testEventCode: "TEST" }
  const valid = buildLeadQualifiedEvent({
    contact: mockContactCrm,
    eventId: "guardrail-send",
    userId: "user-1",
    integration: mockIntegration,
    mode: { mode: "crm" },
  })
  const invalid = { ...valid, custom_data: { lead_event_source: "Vesto" } }

  const originalFetch = global.fetch
  global.fetch = async () => {
    throw new Error("fetch não deveria ser chamado sem content_category")
  }
  let sendThrew = false
  try {
    await sendMetaEvent(integration, invalid, { useTestCode: true })
  } catch (err) {
    sendThrew = err.code === "MISSING_CONTENT_CATEGORY"
  }
  global.fetch = originalFetch
  assert(sendThrew, "sendMetaEvent deve bloquear funil sem content_category")
  console.log("✓ guardrail sendMetaEvent bloqueia funil sem content_category")
}

function testCrmFunnelNoBrowserTwin() {
  const feedbackSrc = fs.readFileSync(
    path.join(__dirname, "../../src/lib/metaTrackingFeedback.js"),
    "utf8",
  )
  assert(
    !feedbackSrc.includes("trackCrmMetaEvent"),
    "metaTrackingFeedback não deve importar/chamar trackCrmMetaEvent",
  )

  const pixelSrc = fs.readFileSync(path.join(__dirname, "../../src/lib/metaPixel.js"), "utf8")
  assert(pixelSrc.includes("CRM_FUNNEL_CAPI_ONLY_EVENTS"), "metaPixel lista eventos só-CAPI")
  assert(
    pixelSrc.includes("isCrmFunnelCapiOnlyEvent"),
    "metaPixel expõe helper isCrmFunnelCapiOnlyEvent",
  )

  const crmMode = { mode: "crm" }
  const stages = [
    [CONVERSATION_STARTED_EVENT, () =>
      buildConversationStartedEvent({
        contact: mockContactCrm,
        eventId: "browser-policy-conversation",
        userId: "user-1",
        integration: mockIntegration,
        mode: crmMode,
      })],
    [LEAD_QUALIFIED_EVENT, () =>
      buildLeadQualifiedEvent({
        contact: mockContactCrm,
        eventId: "browser-policy-qualified",
        userId: "user-1",
        integration: mockIntegration,
        mode: crmMode,
      })],
    [QUOTE_EVENT, () =>
      buildQuoteEvent({
        contact: mockContactCrm,
        amount: 100,
        eventId: "browser-policy-quote",
        userId: "user-1",
        integration: mockIntegration,
        mode: crmMode,
      })],
    [PURCHASE_EVENT, () =>
      buildPurchaseEvent({
        contact: mockContactCrm,
        amount: 100,
        ticket: "BP-1",
        eventId: "browser-policy-purchase-BP-1",
        userId: "user-1",
        integration: mockIntegration,
        mode: crmMode,
      })],
  ]

  for (const [name, build] of stages) {
    const payload = build()
    assert(payload.custom_data?.content_category, `CAPI ${name} tem content_category`)
    assert(FUNNEL_STAGES[name].contentCategory === payload.custom_data.content_category)
  }

  console.log("✓ funil CRM: sem gêmeo browser + CAPI com content_category nos 4 estágios")
}

function testMetaDeliveryAccepted() {
  const { isMetaDeliveryAccepted } = require("../src/lib/metaEventDelivery")
  assert(isMetaDeliveryAccepted({ events_received: 1 }) === true, "1 evento = aceito")
  assert(isMetaDeliveryAccepted({ events_received: 2 }) === true, "2 eventos = aceito")
  assert(isMetaDeliveryAccepted({ events_received: 0 }) === false, "0 = rejeitado")
  assert(isMetaDeliveryAccepted({}) === false, "sem campo = rejeitado")
  assert(isMetaDeliveryAccepted(null) === false, "null = rejeitado")
  console.log("✓ isMetaDeliveryAccepted (events_received >= 1)")
}

async function main() {
  testFunnelStageMap()
  testStableEventIds()
  testTestEventCodeEnv()
  testCrmPayloads()
  testCtwaPayloadsOfficialNames()
  testCrmLpAttributionPayloads()
  testSendMetaGuardrail()
  testCrmFunnelNoBrowserTwin()
  testMetaDeliveryAccepted()
  await testSendMetaGuardrailAsync()
  console.log("\nAll meta CAPI contract tests OK")
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})

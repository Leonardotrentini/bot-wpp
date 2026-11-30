/**
 * Reenvia ao PIXEL do site (1112…) CS / LQ / Quote / Purchase de hoje (VESTO),
 * para as colunas do Ads. Não manda WhatsApp. SEND=1 para aplicar.
 */
const { execSync } = require("child_process")
const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
for (const [k, v] of Object.entries(be)) {
  if (v != null && k !== "RAILWAY_TOKEN" && k !== "DATABASE_URL") process.env[k] = String(v)
}

const { PrismaClient } = require("@prisma/client")
const { recordChange } = require("../src/lib/mcpAdminCore")
const {
  getMetaIntegrationCredentials,
  buildConversationStartedEvent,
  buildLeadQualifiedEvent,
  buildQuoteEvent,
  buildPurchaseEvent,
  rebuildCtwaPayloadAsSystemGenerated,
  sendMetaEvent,
  resolveTrackingMode,
  CONVERSATION_STARTED_EVENT,
  LEAD_QUALIFIED_EVENT,
  QUOTE_EVENT,
  PURCHASE_EVENT,
} = require("../src/lib/metaConversions")
const { recordMetaEventDelivery } = require("../src/lib/metaEventDelivery")

const SEND = process.env.SEND === "1"
const VESTO = "cmwehh3490rbpmt01rfyypirl"
const ORG = "cmwehh30r0rbomt01nbgz19zm"
const SINCE = new Date("2026-11-29T03:00:00-03:00")

function toPixelEventName(name) {
  const n = String(name || "")
  if (n === "LeadSubmitted" || n === CONVERSATION_STARTED_EVENT) return CONVERSATION_STARTED_EVENT
  if (n === "QualifiedLead" || n === LEAD_QUALIFIED_EVENT) return LEAD_QUALIFIED_EVENT
  if (n === "InitiateCheckout" || n === QUOTE_EVENT) return QUOTE_EVENT
  if (n === PURCHASE_EVENT) return PURCHASE_EVENT
  return null
}

async function main() {
  const prisma = new PrismaClient()
  const integration = await getMetaIntegrationCredentials(prisma, VESTO)
  if (!integration?.enabled || !integration.pixelId || !integration.accessToken) {
    throw new Error("Meta integration / pixel / token ausente")
  }

  const dels = await prisma.metaEventDelivery.findMany({
    where: {
      userId: VESTO,
      createdAt: { gte: SINCE },
      httpOk: true,
      eventName: {
        in: [
          CONVERSATION_STARTED_EVENT,
          LEAD_QUALIFIED_EVENT,
          QUOTE_EVENT,
          PURCHASE_EVENT,
          "LeadSubmitted",
          "QualifiedLead",
          "InitiateCheckout",
        ],
      },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      contactId: true,
      eventName: true,
      actionSource: true,
      pixelId: true,
      eventTime: true,
      createdAt: true,
      hasAdsAttribution: true,
    },
  })

  // Já espelhados hoje no pixel do site (evita reenvio / duplicata).
  const alreadyOnPixel = new Set()
  for (const d of dels) {
    const pixelEvent = toPixelEventName(d.eventName)
    if (!pixelEvent || !d.contactId) continue
    if (String(d.pixelId) === String(integration.pixelId) && d.actionSource !== "business_messaging") {
      alreadyOnPixel.add(`${d.contactId}|${pixelEvent}`)
    }
  }

  // 1 por contato+evento pixel (prioriza BM / dataset); pula se pixel já tem.
  const picked = new Map()
  for (const d of dels) {
    const pixelEvent = toPixelEventName(d.eventName)
    if (!pixelEvent || !d.contactId) continue
    const key = `${d.contactId}|${pixelEvent}`
    if (alreadyOnPixel.has(key)) continue
    if (String(d.pixelId) === String(integration.pixelId) && d.actionSource !== "business_messaging") {
      continue
    }
    const prev = picked.get(key)
    if (!prev || d.actionSource === "business_messaging") picked.set(key, { ...d, pixelEvent })
  }

  const report = {
    send: SEND,
    sitePixel: integration.pixelId,
    candidates: picked.size,
    items: [],
  }

  for (const row of picked.values()) {
    const contact = await prisma.crmContact.findUnique({ where: { id: row.contactId } })
    if (!contact) continue
    const mode = resolveTrackingMode(contact)
    const eventTime =
      row.eventTime != null
        ? Number(row.eventTime)
        : Math.floor(new Date(row.createdAt).getTime() / 1000)
    const eventId = `vesto-pixel-mirror-${row.pixelEvent}-${contact.id}-${Date.now()}`

    let payload
    if (row.pixelEvent === LEAD_QUALIFIED_EVENT) {
      payload = buildLeadQualifiedEvent({
        contact,
        eventId,
        userId: VESTO,
        integration,
        mode,
        eventTime,
      })
    } else if (row.pixelEvent === QUOTE_EVENT) {
      payload = buildQuoteEvent({
        contact,
        amount: null,
        eventId,
        userId: VESTO,
        integration,
        mode,
      })
    } else if (row.pixelEvent === PURCHASE_EVENT) {
      payload = buildPurchaseEvent({
        contact,
        amount: null,
        ticket: null,
        eventId,
        userId: VESTO,
        integration,
        mode,
        eventTime,
      })
    } else {
      payload = buildConversationStartedEvent({
        contact,
        eventId,
        userId: VESTO,
        integration,
        mode,
        eventTime,
      })
    }

    if (payload.action_source === "business_messaging") {
      payload = rebuildCtwaPayloadAsSystemGenerated(payload, contact)
    } else {
      payload = {
        ...payload,
        event_name: row.pixelEvent,
        action_source: payload.action_source || "system_generated",
      }
    }
    payload.event_id = eventId
    if (payload.user_data?.whatsapp_business_account_id != null) {
      delete payload.user_data.whatsapp_business_account_id
    }

    const item = {
      contactId: contact.id,
      name: contact.name || contact.pushName || null,
      phone: contact.phone,
      pixelEvent: row.pixelEvent,
      fromDelivery: row.eventName,
      actionSourceOrig: row.actionSource,
      hasAdsAttribution: row.hasAdsAttribution,
      eventTime,
    }

    if (!SEND) {
      item.dry = true
      report.items.push(item)
      continue
    }

    try {
      const result = await sendMetaEvent(integration, payload, {
        eventTargetId: integration.pixelId,
      })
      const ok = Number(result.events_received) > 0 || result.httpOk
      item.sent = ok
      item.eventsReceived = result.events_received
      item.fbtraceId = result.fbtrace_id || null
      await recordMetaEventDelivery(prisma, {
        userId: VESTO,
        contactId: contact.id,
        eventName: payload.event_name,
        eventId,
        pixelId: integration.pixelId,
        actionSource: payload.action_source,
        eventTime: payload.event_time,
        hasFbc: Boolean(payload.user_data?.fbc),
        hasFbp: Boolean(payload.user_data?.fbp),
        hasAdsAttribution: Boolean(row.hasAdsAttribution),
        httpOk: true,
        eventsReceived: Number(result.events_received) || 0,
        fbtraceId: result.fbtrace_id || null,
        error: ok ? null : "META_ZERO_EVENTS_RECEIVED",
        metaMessages: { mirror: "replay_today_to_site_pixel", ...(result.messages || {}) },
        testMode: false,
      }).catch(() => {})
    } catch (err) {
      item.sent = false
      item.error = err.message
    }
    report.items.push(item)
    await new Promise((r) => setTimeout(r, 350))
  }

  if (SEND) {
    const changeId = await recordChange(prisma, {
      orgId: ORG,
      entidade: "meta",
      entidadeId: VESTO,
      acao: "pixel_mirror_replay_today",
      antes: { note: "eventos só no dataset/BM" },
      depois: {
        sitePixel: integration.pixelId,
        sent: report.items.filter((i) => i.sent).length,
        total: report.items.length,
      },
    })
    report.changeId = changeId
  }

  console.log(JSON.stringify(report, null, 2))
  await prisma.$disconnect()
}

main().catch(async (e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Testa eventos CTWA (Business Messaging) no Events Manager — só test_event_code.
 * Conta T.A oficial / Vesto. Não envia eventos reais de produção.
 *
 * Uso: node scripts/_test-ta-oficial-bm-events.js
 */
const { execSync } = require("child_process")

function loadEnv() {
  if (process.env.DATABASE_URL && !String(process.env.DATABASE_URL).includes("railway.internal")) return
  const pg = JSON.parse(
    execSync("railway variables --service Postgres --json", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
  )
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
}
loadEnv()

// Garante defaults BM (mesmo se o shell tiver legado)
process.env.META_CTWA_ACTION_SOURCE = process.env.META_CTWA_ACTION_SOURCE || "business_messaging"
delete process.env.META_USE_WABA_DATASET // default: ligado com BM

const {
  buildConversationStartedEvent,
  buildLeadQualifiedEvent,
  buildPurchaseEvent,
  resolveTrackingMode,
  resolveEventTargetId,
  sendMetaEvent,
  isMetaBlockedTestContact,
} = require("../src/lib/metaConversions")
const { isValidCtwaClid } = require("../src/lib/metaMessaging")
const { PrismaClient } = require("@prisma/client")
const prisma = new PrismaClient()

function redactPayload(payload) {
  const ud = { ...(payload.user_data || {}) }
  if (ud.ctwa_clid) ud.ctwa_clid = String(ud.ctwa_clid).slice(0, 16) + "…[redacted]"
  if (ud.ph) ud.ph = ud.ph.map(() => "[sha256]")
  if (ud.em) ud.em = ud.em.map(() => "[sha256]")
  if (ud.fn) ud.fn = ud.fn.map(() => "[sha256]")
  if (ud.ln) ud.ln = ud.ln.map(() => "[sha256]")
  if (ud.external_id) ud.external_id = ud.external_id.map(() => "[sha256]")
  if (ud.country) ud.country = ud.country.map(() => "[sha256]")
  return {
    event_name: payload.event_name,
    event_time: payload.event_time,
    event_id: payload.event_id,
    action_source: payload.action_source,
    messaging_channel: payload.messaging_channel,
    user_data: ud,
    custom_data: payload.custom_data,
  }
}

async function findOwner() {
  const metaRows = await prisma.metaIntegration.findMany({
    where: { enabled: true },
    include: { user: { select: { id: true, email: true, name: true } } },
  })
  const hit =
    metaRows.find((m) => String(m.pixelId || "") === "1112646731759323") ||
    metaRows.find(
      (m) =>
        String(m.facebookPageId || "") === "1637285744471273" ||
        (Array.isArray(m.wabaIds) && m.wabaIds.map(String).includes("1637285744471273")),
    ) ||
    metaRows.find((m) => /vestocooficial|t\.a|oficial/i.test(m.user?.email || "") || /oficial|t\.a/i.test(m.user?.name || ""))
  if (!hit) return null
  return { ...hit.user, metaIntegration: hit }
}

async function main() {
  const owner = await findOwner()
  if (!owner?.metaIntegration) throw new Error("integração Meta T.A oficial não encontrada")
  const meta = owner.metaIntegration
  if (!meta.testEventCode && !process.env.META_TEST_EVENT_CODE) {
    throw new Error("Configure testEventCode na integração ou META_TEST_EVENT_CODE para Testar eventos")
  }

  // Preferir contato cujo ctwa_clid casa com o WABA (evita 2804117).
  const preferredId = process.env.CTWA_CONTACT_ID || "cmwexy10h14zxmt01bnlp0fpl"
  let contact = preferredId
    ? await prisma.crmContact.findFirst({ where: { id: preferredId, userId: owner.id } })
    : null
  if (!contact || !isValidCtwaClid(contact.customFields?.meta?.ctwaClid)) {
    const candidates = await prisma.crmContact.findMany({
      where: {
        userId: owner.id,
        customFields: { path: ["meta", "ctwaClid"], not: null },
      },
      orderBy: { updatedAt: "desc" },
      take: 40,
    })
    contact = null
    const eventTargetIdProbe = await resolveEventTargetId(meta, { mode: "ctwa", ctwaClid: "probe" })
    for (const c of candidates) {
      if (!isValidCtwaClid(c.customFields?.meta?.ctwaClid)) continue
      if (isMetaBlockedTestContact(c)) continue
      const modeProbe = resolveTrackingMode(c)
      const probe = buildLeadQualifiedEvent({
        contact: c,
        eventId: `vesto-probe-${Date.now()}`,
        userId: owner.id,
        integration: meta,
        mode: modeProbe,
      })
      try {
        await sendMetaEvent(meta, probe, { useTestCode: true, eventTargetId: eventTargetIdProbe })
        contact = c
        break
      } catch {
        /* tenta próximo */
      }
    }
  }
  if (!contact || !isValidCtwaClid(contact.customFields?.meta?.ctwaClid)) {
    throw new Error("Nenhum contato CTWA cujo ctwa_clid case com o WABA 1637285744471273")
  }
  if (isMetaBlockedTestContact(contact)) throw new Error("contato bloqueado como telefone de teste")

  const mode = resolveTrackingMode(contact)
  if (mode.mode !== "ctwa") throw new Error("modo não é ctwa")

  const eventTargetId = await resolveEventTargetId(meta, mode)
  const stamp = Date.now()

  const payloads = {
    LeadSubmitted: buildConversationStartedEvent({
      contact,
      eventId: `vesto-test-leadsubmitted-${stamp}`,
      userId: owner.id,
      integration: meta,
      mode,
    }),
    QualifiedLead: buildLeadQualifiedEvent({
      contact,
      eventId: `vesto-test-qualifiedlead-${stamp}`,
      userId: owner.id,
      integration: meta,
      mode,
    }),
    Purchase: buildPurchaseEvent({
      contact,
      amount: 1,
      ticket: `TEST-${stamp}`,
      eventId: `vesto-test-purchase-${stamp}`,
      userId: owner.id,
      integration: meta,
      mode,
    }),
  }

  const results = {}
  for (const [label, payload] of Object.entries(payloads)) {
    const result = await sendMetaEvent(meta, payload, { useTestCode: true, eventTargetId })
    results[label] = {
      ok: Boolean(result.httpOk && (result.events_received || 0) >= 1),
      events_received: result.events_received,
      fbtrace_id: result.fbtrace_id || null,
      eventTargetId: result.eventTargetId,
      testMode: result.testMode,
      payload: redactPayload(payload),
    }
  }

  // Confirma blocklist
  const blockedProbe = isMetaBlockedTestContact({ phone: "5545999049134" })

  console.log(
    JSON.stringify(
      {
        owner: { id: owner.id, email: owner.email, name: owner.name },
        destination: {
          pixelId_web_dataset: meta.pixelId,
          wabaId: meta.facebookPageId || (meta.wabaIds && meta.wabaIds[0]) || null,
          eventTargetId_used: eventTargetId,
          isPixelTarget: String(eventTargetId) === String(meta.pixelId),
          note:
            String(eventTargetId) === String(meta.pixelId)
              ? "ATENÇÃO: caiu no Pixel (WEB). Dataset WABA deveria ser diferente do pixelId."
              : "OK: enviando ao dataset WABA (Business Messaging).",
        },
        testEventCode: meta.testEventCode ? "(usando código da integração)" : "(META_TEST_EVENT_CODE)",
        contactUsed: { id: contact.id, phone: contact.phone, hasCtwaClid: true },
        blocklistProbe_5545999049134: blockedProbe,
        results,
        howToCheck: [
          "Events Manager → dataset conectado ao WhatsApp (não o pixel WEB VESTO - CRM - K)",
          'Aba "Testar eventos" / Test events',
          "Confirme LeadSubmitted, QualifiedLead e Purchase com action_source=business_messaging",
        ],
      },
      null,
      2,
    ),
  )
}

main()
  .catch((e) => {
    console.error(e)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())

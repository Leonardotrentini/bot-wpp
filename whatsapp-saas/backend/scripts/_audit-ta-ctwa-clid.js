/**
 * Auditoria ctwa_clid — conta T.A oficial / Vesto (13–28/11).
 * Uso: node scripts/_audit-ta-ctwa-clid.js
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

const { PrismaClient } = require("@prisma/client")
const { isValidCtwaClid } = require("../src/lib/metaMessaging")
const prisma = new PrismaClient()

const SINCE = new Date("2026-11-13T00:00:00-03:00")
const UNTIL = new Date("2026-11-28T23:59:59.999-03:00")

async function findOwner() {
  const byEmail = await prisma.user.findFirst({
    where: {
      OR: [
        { email: "vestocooficial@gmail.com" },
        { email: { contains: "vestocooficial", mode: "insensitive" } },
        { name: { contains: "T.A", mode: "insensitive" } },
        { name: { contains: "VESTO OFICIAL", mode: "insensitive" } },
      ],
    },
    include: { metaIntegration: true },
  })
  if (byEmail) return byEmail
  const withMeta = await prisma.metaIntegration.findMany({
    where: { enabled: true },
    include: { user: { select: { id: true, email: true, name: true } } },
    take: 30,
  })
  const hit = withMeta.find(
    (m) =>
      String(m.pixelId || "") === "1112646731759323" ||
      String(m.facebookPageId || "") === "1637285744471273" ||
      (Array.isArray(m.wabaIds) && m.wabaIds.map(String).includes("1637285744471273")),
  )
  return hit ? { ...hit.user, metaIntegration: hit } : null
}

function hasCtwa(contact) {
  const clid = contact?.customFields?.meta?.ctwaClid
  return isValidCtwaClid(clid)
}

async function main() {
  const owner = await findOwner()
  if (!owner) {
    console.log(JSON.stringify({ error: "owner_not_found" }))
    return
  }
  const meta = owner.metaIntegration

  const contacts = await prisma.crmContact.findMany({
    where: {
      userId: owner.id,
      createdAt: { gte: SINCE, lte: UNTIL },
    },
    select: { id: true, phone: true, createdAt: true, customFields: true },
  })

  // Também conta leads que tiveram 1ª msg no período (mesmo se contato mais antigo)
  const firstInbound = await prisma.crmMessage.findMany({
    where: {
      userId: owner.id,
      fromMe: false,
      timestamp: { gte: SINCE, lte: UNTIL },
      source: { notIn: ["flow", "ai", "import"] },
    },
    select: { conversationId: true, timestamp: true },
    orderBy: { timestamp: "asc" },
    take: 20000,
  })
  const convIds = [...new Set(firstInbound.map((m) => m.conversationId))]
  const convs = convIds.length
    ? await prisma.crmConversation.findMany({
        where: { id: { in: convIds }, userId: owner.id },
        select: { id: true, contactId: true },
      })
    : []
  const contactIdsFromMsgs = [...new Set(convs.map((c) => c.contactId))]
  const contactsFromMsgs = contactIdsFromMsgs.length
    ? await prisma.crmContact.findMany({
        where: { id: { in: contactIdsFromMsgs } },
        select: { id: true, phone: true, createdAt: true, customFields: true },
      })
    : []

  const byId = new Map()
  for (const c of contacts) byId.set(c.id, c)
  for (const c of contactsFromMsgs) byId.set(c.id, c)
  const universe = [...byId.values()]

  let withClid = 0
  let without = 0
  const sampleWith = []
  const sampleWithout = []
  for (const c of universe) {
    if (hasCtwa(c)) {
      withClid += 1
      if (sampleWith.length < 5) {
        sampleWith.push({
          id: c.id,
          phone: c.phone,
          clidPrefix: String(c.customFields.meta.ctwaClid).slice(0, 12) + "…",
        })
      }
    } else {
      without += 1
      if (sampleWithout.length < 5) sampleWithout.push({ id: c.id, phone: c.phone })
    }
  }

  // Resolve dataset WABA (sem token no output)
  let wabaDataset = null
  let wabaDatasetError = null
  try {
    if (meta?.accessToken) {
      const { resolveWabaDatasetId } = require("../src/lib/metaConversions")
      const { listIntegrationWabaIds } = require("../src/lib/metaMessaging")
      const wabas = listIntegrationWabaIds(meta)
      const wabaId = wabas[0] || meta.facebookPageId
      if (wabaId) {
        wabaDataset = await resolveWabaDatasetId(String(wabaId).replace(/\D/g, ""), meta.accessToken)
      }
    }
  } catch (e) {
    wabaDatasetError = e.message
  }

  console.log(
    JSON.stringify(
      {
        owner: { id: owner.id, email: owner.email, name: owner.name },
        periodo: { desde: SINCE.toISOString(), ate: UNTIL.toISOString() },
        meta: {
          pixelId: meta?.pixelId || null,
          wabaIds: meta?.wabaIds || null,
          facebookPageId: meta?.facebookPageId || null,
          enabled: meta?.enabled || false,
          testEventCode: meta?.testEventCode ? "(configurado)" : null,
        },
        wabaDataset: wabaDataset || null,
        wabaDatasetError,
        comoVincularDatasetSeFaltar: [
          "Events Manager → Data sources → escolher o WhatsApp / WABA 1637285744471273",
          "Connect / Create dataset (ou Graph POST /{WABA_ID}/dataset com token + whatsapp_business_manage_events)",
          "Campanhas CONVERSATIONS→WHATSAPP usam esse dataset via CAPI business_messaging (não o pixel WEB)",
        ],
        leads: {
          totalUnicos: universe.length,
          comCtwaClid: withClid,
          semCtwaClid: without,
          pctComClid: universe.length ? Math.round((withClid / universe.length) * 1000) / 10 : 0,
          criadosNoPeriodo: contacts.length,
          sampleComClid: sampleWith,
          sampleSemClid: sampleWithout,
        },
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

/**
 * Origem do lead (somente leitura): trafego | provavel_trafego | organico | desconhecido.
 *
 * - trafego: contato tem ctwa_clid / anúncio capturado (customFields.meta) ou o raw
 *   da 1ª mensagem do lead traz referral/externalAdReply.
 * - provavel_trafego: sem referral, mas a 1ª mensagem do lead bate com texto padrão de anúncio.
 * - organico: tem 1ª mensagem do lead e nenhum sinal de anúncio.
 * - desconhecido: sem mensagem do lead.
 */

const { extractCtwaReferralFromRecord } = require("../../lib/metaMessaging")
const { truncateText, maskPhonesInText } = require("./mask")

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function matchesAdText(body, textos = []) {
  const n = normalizeText(body)
  if (!n) return false
  return textos.some((t) => {
    const k = normalizeText(t)
    return k && (n === k || n.startsWith(k))
  })
}

function readMeta(contact) {
  const cf = contact?.customFields && typeof contact.customFields === "object" && !Array.isArray(contact.customFields)
    ? contact.customFields
    : {}
  const meta = cf.meta && typeof cf.meta === "object" ? cf.meta : {}
  return {
    ctwaClid: meta.ctwaClid || cf.ctwaClid || cf.ctwa_clid || null,
    adId: meta.adId || meta.sourceId || null,
    adTitle: meta.adTitle || null,
    sourceUrl: meta.sourceUrl || null,
  }
}

/**
 * @param {object} contact CrmContact (com customFields)
 * @param {object|null} firstLeadMessage CrmMessage (body, raw, timestamp) — 1ª msg do lead
 * @param {{ textos_anuncio: string[] }} cfg config da conta
 */
function resolveLeadOrigin(contact, firstLeadMessage, cfg = {}) {
  const meta = readMeta(contact)
  let referral = null
  if (firstLeadMessage?.raw && typeof firstLeadMessage.raw === "object") {
    try {
      referral = extractCtwaReferralFromRecord(firstLeadMessage.raw)
    } catch {
      referral = null
    }
  }
  const ctwaClid = meta.ctwaClid || referral?.ctwaClid || null
  const adId = meta.adId || referral?.adId || referral?.sourceId || null
  const texto = firstLeadMessage?.body
    ? truncateText(maskPhonesInText(String(firstLeadMessage.body).trim()), 300)
    : null

  let origem = "desconhecido"
  if (ctwaClid || adId) origem = "trafego"
  else if (firstLeadMessage && matchesAdText(firstLeadMessage.body, cfg.textos_anuncio || [])) origem = "provavel_trafego"
  else if (firstLeadMessage) origem = "organico"

  return {
    origem,
    ...(origem === "trafego"
      ? {
          anuncio_id: adId || null,
          anuncio_titulo: meta.adTitle || referral?.adTitle || null,
          tem_ctwa_clid: Boolean(ctwaClid),
        }
      : {}),
    primeira_mensagem_texto: texto,
  }
}

/** Retorna ctwa_clid do contato (para avisos de Meta). */
function contactCtwaClid(contact) {
  return readMeta(contact).ctwaClid
}

/** Carrega a 1ª mensagem do lead de várias conversas (Map conversationId → msg). */
async function loadFirstLeadMessages(db, accountId, conversationIds) {
  const ids = [...new Set((conversationIds || []).filter(Boolean))]
  if (!ids.length) return new Map()
  const { Prisma } = require("@prisma/client")
  const rows = await db.$queryRaw`
    SELECT DISTINCT ON ("conversationId") "id", "conversationId", "body", "raw", "timestamp"
    FROM "CrmMessage"
    WHERE "userId" = ${accountId}
      AND "fromMe" = false
      AND "conversationId" IN (${Prisma.join(ids)})
    ORDER BY "conversationId", "timestamp" ASC
  `
  return new Map(rows.map((r) => [r.conversationId, r]))
}

module.exports = {
  resolveLeadOrigin,
  loadFirstLeadMessages,
  matchesAdText,
  normalizeText,
  contactCtwaClid,
}

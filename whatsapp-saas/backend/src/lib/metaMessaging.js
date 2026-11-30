/**
 * Utilitários Meta — WhatsApp business_messaging (page_id, ctwa_clid) + atribuição LP.
 */

function parseFacebookPageId(value) {
  const digits = String(value || "").replace(/\D/g, "")
  if (!digits) return null
  const num = Number(digits)
  if (!Number.isSafeInteger(num) || num <= 0) return null
  return num
}

/** Normaliza lista de IDs WABA (só dígitos, únicos, mín. 5). */
function normalizeWabaIdList(input) {
  const raw = Array.isArray(input)
    ? input
    : String(input || "")
        .split(/[,;\s]+/)
        .map((s) => s.trim())
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const digits = String(item || "").replace(/\D/g, "")
    if (digits.length < 5 || digits.length > 32) continue
    if (seen.has(digits)) continue
    seen.add(digits)
    out.push(digits)
  }
  return out
}

/** Todos os WABAs da integração (wabaIds + facebookPageId legado). */
function listIntegrationWabaIds(integration) {
  const fromArr = normalizeWabaIdList(integration?.wabaIds)
  const legacy = parseFacebookPageId(integration?.facebookPageId)
  if (legacy) {
    const asStr = String(legacy)
    if (!fromArr.includes(asStr)) fromArr.unshift(asStr)
  }
  return fromArr
}

function parseCustomFields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return { ...value }
}

/**
 * ctwa_clid da Meta (Baileys/Evolution: contextInfo.externalAdReply.ctwaClid).
 * Histórico: prefixo ARA… · CTWA Instagram/FB atual: frequentemente Af… (base64-url).
 */
function isValidCtwaClid(value) {
  const s = String(value || "").trim()
  if (s.length < 40) return false
  return /^(ARA|AF)[A-Za-z0-9_-]+$/i.test(s)
}

/** Extrai campos úteis do externalAdReply (clid + ad/campaign ids). */
function normalizeExternalAdReply(ad) {
  if (!ad || typeof ad !== "object") return null
  const ctwaClid = ad.ctwaClid || ad.ctwa_clid
  if (!isValidCtwaClid(ctwaClid)) return null
  const sourceId = ad.sourceId || ad.source_id || null
  return {
    ctwaClid: String(ctwaClid).trim(),
    // Em CTWA Baileys, sourceId = ad_id do anúncio.
    adId: sourceId ? String(sourceId).replace(/\D/g, "") || String(sourceId) : null,
    sourceId: sourceId ? String(sourceId) : null,
    sourceApp: ad.sourceApp || ad.source_app || null,
    sourceType: ad.sourceType || ad.source_type || null,
    sourceUrl: ad.sourceUrl || ad.sourceURL || ad.source_url || null,
    adTitle: ad.title ? String(ad.title).slice(0, 200) : null,
  }
}

function extractCtwaFromBaileysMessage(message) {
  if (!message || typeof message !== "object") return null

  const parts = [
    message.extendedTextMessage,
    message.imageMessage,
    message.videoMessage,
    message.documentMessage,
    message.audioMessage,
    message.stickerMessage,
  ].filter(Boolean)

  for (const part of parts) {
    const found = normalizeExternalAdReply(part.contextInfo?.externalAdReply)
    if (found) return found
  }

  return normalizeExternalAdReply(message.contextInfo?.externalAdReply)
}

function resolveCtwaClid(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const clid = custom.meta?.ctwaClid || custom.ctwaClid
  const s = clid ? String(clid).trim() : null
  return isValidCtwaClid(s) ? s : null
}

function resolveFbclid(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const fbclid = custom.meta?.fbclid || custom.fbclid
  return fbclid ? String(fbclid).trim() : null
}

function resolveFbp(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const fbp = custom.meta?.fbp || custom.fbp
  return fbp ? String(fbp).trim() : null
}

/** Monta fbc para CAPI — usa timestamp do clique na LP quando disponível (ms, conforme Meta). */
function resolveFbc(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const stored = custom.meta?.fbc || custom.fbc
  if (stored) return String(stored).trim()

  const fbclid = resolveFbclid(contact)
  if (!fbclid) return null

  const clickAt = custom.meta?.clickAt
  const clickMs =
    clickAt != null && Number.isFinite(Number(clickAt))
      ? Math.floor(Number(clickAt))
      : Date.now()
  return `fb.1.${clickMs}.${fbclid}`
}

function resolvePageUrl(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const url = custom.meta?.pageUrl || custom.pageUrl
  return url ? String(url).trim().slice(0, 2048) : null
}

function resolveClientIp(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const ip = custom.meta?.clientIp || custom.clientIp
  return ip ? String(ip).trim().slice(0, 64) : null
}

function resolveClientUserAgent(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const ua = custom.meta?.userAgent || custom.userAgent
  return ua ? String(ua).trim().slice(0, 512) : null
}

function resolveContactEmail(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const candidates = [custom.email, custom.Email, custom.meta?.email, custom.em]
  for (const value of candidates) {
    const email = String(value || "")
      .trim()
      .toLowerCase()
    if (email && email.includes("@") && email.includes(".")) return email
  }
  return null
}

function resolveContactEventId(contact) {
  const custom = parseCustomFields(contact?.customFields)
  const meta = custom.meta || {}
  if (meta.contactEventId) return String(meta.contactEventId).trim().slice(0, 120)
  if (meta.attributionRef) return `vst_contact_${String(meta.attributionRef).trim()}`
  return null
}

/** Referral CTWA completo (clid + ad_id) a partir do webhook/raw. */
function extractCtwaReferralFromRecord(record) {
  if (!record || typeof record !== "object") return null

  const fromBaileys = extractCtwaFromBaileysMessage(record.message)
  if (fromBaileys) return fromBaileys

  // Evolution v2: contextInfo costuma vir no topo do evento, não só em message.*.
  const top = normalizeExternalAdReply(record?.contextInfo?.externalAdReply)
  if (top) return top

  const referralNodes = [
    record?.referral,
    record?.context?.referral,
    record?.data?.referral,
  ].filter(Boolean)

  for (const ref of referralNodes) {
    const clid = ref.ctwa_clid || ref.ctwaClid
    if (!isValidCtwaClid(clid)) continue
    const sourceId = ref.source_id || ref.sourceId || ref.ad_id || ref.adId || null
    return {
      ctwaClid: String(clid).trim(),
      adId: sourceId ? String(sourceId).replace(/\D/g, "") || String(sourceId) : null,
      sourceId: sourceId ? String(sourceId) : null,
      sourceApp: ref.source_app || ref.sourceApp || null,
      sourceType: ref.source_type || ref.sourceType || null,
      sourceUrl: ref.source_url || ref.sourceUrl || null,
      adTitle: ref.headline || ref.title || null,
    }
  }

  const seen = new Set()
  const walk = (node, depth = 0) => {
    if (!node || typeof node !== "object" || depth > 12) return null
    if (seen.has(node)) return null
    seen.add(node)

    const fromAd = normalizeExternalAdReply(node.externalAdReply || node)
    if (fromAd) return fromAd

    for (const value of Object.values(node)) {
      const found = walk(value, depth + 1)
      if (found) return found
    }
    return null
  }

  return walk(record.message) || walk(record)
}

function extractCtwaClidFromRecord(record) {
  const referral = extractCtwaReferralFromRecord(record)
  return referral?.ctwaClid || null
}

async function storeContactMetaAttribution(
  prisma,
  contact,
  {
    ctwaClid,
    adId,
    sourceId,
    sourceApp,
    sourceType,
    sourceUrl,
    adTitle,
    fbclid,
    fbc,
    fbp,
    clickAt,
    utm,
    pageUrl,
    attributionRef,
    clientIp,
    userAgent,
    contactEventId,
    email,
  } = {},
) {
  if (!contact?.id) return contact

  const custom = parseCustomFields(contact.customFields)
  custom.meta = { ...(custom.meta || {}) }

  let changed = false
  const set = (key, value) => {
    if (value != null && value !== "" && custom.meta[key] !== value) {
      custom.meta[key] = value
      changed = true
    }
  }

  set("ctwaClid", ctwaClid)
  set("adId", adId)
  set("sourceId", sourceId)
  set("sourceApp", sourceApp)
  set("sourceType", sourceType)
  set("sourceUrl", sourceUrl)
  set("adTitle", adTitle)
  set("fbclid", fbclid)
  set("fbc", fbc)
  set("fbp", fbp)
  if (clickAt != null) set("clickAt", Number(clickAt))
  if (pageUrl) set("pageUrl", String(pageUrl).slice(0, 2048))
  if (attributionRef) set("attributionRef", attributionRef)
  if (clientIp) set("clientIp", String(clientIp).slice(0, 64))
  if (userAgent) set("userAgent", String(userAgent).slice(0, 512))
  if (contactEventId) set("contactEventId", String(contactEventId).slice(0, 120))
  if (email) {
    const normalized = String(email).trim().toLowerCase()
    if (normalized.includes("@")) set("email", normalized.slice(0, 320))
  }

  if (utm && typeof utm === "object") {
    custom.meta.utm = { ...(custom.meta.utm || {}) }
    for (const [k, v] of Object.entries(utm)) {
      if (v != null && v !== "") {
        custom.meta.utm[k] = String(v)
        changed = true
      }
    }
  }

  if (!changed) return contact
  return prisma.crmContact.update({
    where: { id: contact.id },
    data: { customFields: custom },
  })
}

async function storeContactCtwaClid(prisma, contact, ctwaClidOrReferral) {
  if (!contact?.id || !ctwaClidOrReferral) return contact
  if (typeof ctwaClidOrReferral === "object") {
    return storeContactMetaAttribution(prisma, contact, {
      ctwaClid: ctwaClidOrReferral.ctwaClid,
      adId: ctwaClidOrReferral.adId,
      sourceId: ctwaClidOrReferral.sourceId,
      sourceApp: ctwaClidOrReferral.sourceApp,
      sourceType: ctwaClidOrReferral.sourceType,
      sourceUrl: ctwaClidOrReferral.sourceUrl,
      adTitle: ctwaClidOrReferral.adTitle,
    })
  }
  return storeContactMetaAttribution(prisma, contact, { ctwaClid: ctwaClidOrReferral })
}

module.exports = {
  parseFacebookPageId,
  normalizeWabaIdList,
  listIntegrationWabaIds,
  parseCustomFields,
  isValidCtwaClid,
  resolveCtwaClid,
  resolveFbclid,
  resolveFbp,
  resolveFbc,
  resolvePageUrl,
  resolveClientIp,
  resolveClientUserAgent,
  resolveContactEmail,
  resolveContactEventId,
  extractCtwaClidFromRecord,
  extractCtwaReferralFromRecord,
  storeContactCtwaClid,
  storeContactMetaAttribution,
}

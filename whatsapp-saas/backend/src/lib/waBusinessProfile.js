/**
 * Perfil WhatsApp Business do lead (VESTO). Cache 7d, intervalo entre consultas.
 */

const { prisma } = require("./prisma")
const { assertVestoOrgAllowed, normalizeUsername, avaliarInstagram } = require("./mcpInstagramEval")
const { detectOutOfNiche } = require("./leadAlertParse")
const { fetchBusinessProfile, fetchBusinessCatalog } = require("./evolution")

const CACHE_DAYS = 7
const MIN_INTERVAL_MS = Math.max(800, Number(process.env.WA_BIZ_PROFILE_INTERVAL_MS || 1500))
let lastFetchAt = 0

const NICHO_OK_RE =
  /moda|confec[cç][aã]o|roupa|vestu[aá]rio|acess[oó]rio|atacado|boutique|lingerie|cal[cç]ado|bolsa|jeans|clothing|apparel|fashion|garment/i
const NICHO_BAD_RE =
  /cl[ií]nica|est[eé]tica|consult[oó]rio|dentista|restaurante|hamburguer|pizzaria|sal[aã]o|barbearia|advogad|contabil|psic[oó]log|fisioterap|nutri|pet\s*shop|oficina|health\s*\/?\s*beauty|beauty\s*salon|spa\b|sa[uú]de|clinic|hospital|medical/i

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function rateLimit() {
  const wait = MIN_INTERVAL_MS - (Date.now() - lastFetchAt)
  if (wait > 0) await sleep(wait)
  lastFetchAt = Date.now()
}

function isPlausibleIgUsername(u) {
  if (!u || u.length < 2) return false
  if (/whatsapp|s\.whatsapp|facebook|wpid|lid$/i.test(u)) return false
  if (/^\d+$/.test(u)) return false
  return /^[a-z0-9._]{2,30}$/i.test(u)
}

function extractIgFromBusiness(profile) {
  const candidates = [
    profile?.instagram,
    profile?.instagramHandle,
    profile?.linkedInstagram,
    profile?.igUsername,
    profile?.business?.instagram,
  ]
  for (const c of candidates) {
    const u = normalizeUsername(String(c || ""))
    if (isPlausibleIgUsername(u)) return { username: u, source: "wa_linked_field" }
  }
  // Só procura em campos de texto “seguros” (description/website), nunca no wid JID.
  const safeBlob = [
    profile?.description,
    profile?.website,
    ...(Array.isArray(profile?.websites) ? profile.websites : []),
    profile?.business?.description,
  ]
    .filter(Boolean)
    .join("\n")
  const at = safeBlob.match(/@([a-zA-Z0-9._]{2,30})/)
  if (at && isPlausibleIgUsername(at[1])) return { username: at[1].toLowerCase(), source: "wa_text_at" }
  const link = safeBlob.match(/instagram\.com\/([a-zA-Z0-9._]{2,30})/i)
  if (link && isPlausibleIgUsername(link[1])) return { username: link[1].toLowerCase(), source: "wa_text_link" }
  return null
}

function normalizeBusinessPayload(raw) {
  if (!raw || typeof raw !== "object") return null
  const p = raw.data || raw.profile || raw.businessProfile || raw
  const description = p.description || p.business_description || p.desc || null
  const category = p.category || p.business_category || p.businessCategory || p.vertical || null
  let address = null
  if (typeof p.address === "string") address = p.address
  else if (p.address && typeof p.address === "object") {
    address = [p.address.street, p.address.city, p.address.state].filter(Boolean).join(", ")
  }
  address = address || p.business_address || null
  const email = p.email || p.business_email || null
  const website = p.website || (Array.isArray(p.websites) ? p.websites[0] : null) || null
  const hours = p.business_hours || p.hours || p.businessHours || null
  const links = []
  if (website) links.push(String(website))
  for (const w of p.websites || []) if (w) links.push(String(w))
  for (const l of p.links || []) {
    const href = typeof l === "string" ? l : l?.url || l?.link
    if (href) links.push(String(href))
  }
  const isBusiness = Boolean(
    category || description || address || email || links.length || p.isBusiness || p.business,
  )
  return {
    isBusiness,
    categoria: category ? String(category) : null,
    descricao: description ? String(description).slice(0, 2000) : null,
    endereco: address ? String(address).slice(0, 500) : null,
    email: email ? String(email) : null,
    links: [...new Set(links)].slice(0, 10),
    horario: hours || null,
    foto: p.profilePictureUrl || p.picture || p.imgUrl || null,
    rawKeys: Object.keys(p).slice(0, 40),
  }
}

function classifyNichoFromCategory(categoria, descricao = "") {
  const blob = `${categoria || ""} ${descricao || ""}`
  if (NICHO_BAD_RE.test(blob) || detectOutOfNiche(blob)) {
    return { fora: true, reason: categoria || "categoria/serviço local" }
  }
  if (NICHO_OK_RE.test(blob)) return { fora: false, ok: true }
  return { fora: false, ok: null }
}

async function saveWaProfileOnContact(contactId, profile, catalog, igHint) {
  const contact = await prisma.crmContact.findUnique({
    where: { id: contactId },
    select: { customFields: true },
  })
  const custom = contact?.customFields && typeof contact.customFields === "object" ? { ...contact.customFields } : {}
  custom.wa_is_business = Boolean(profile?.isBusiness)
  custom.wa_categoria = profile?.categoria || null
  custom.wa_descricao = profile?.descricao || null
  custom.wa_endereco = profile?.endereco || null
  custom.wa_links = profile?.links || []
  custom.wa_tem_catalogo = Boolean(catalog?.tem_catalogo)
  custom.wa_catalogo_itens = catalog?.catalogo_itens ?? null
  custom.wa_profile_fetched_at = new Date().toISOString()
  if (igHint?.username) {
    custom.instagram = igHint.username
    custom.instagram_from_wa = igHint.username
    custom.instagram_wa_confirmado = true
  }
  custom.wa_nicho = classifyNichoFromCategory(profile?.categoria, profile?.descricao)
  await prisma.crmContact.update({ where: { id: contactId }, data: { customFields: custom } })
  return custom
}

async function enrichContactWaBusinessProfile(deps, { userId, contact, force = false }) {
  const gate = await assertVestoOrgAllowed(userId)
  if (!gate.ok) return { skipped: true, reason: "not_vesto" }
  if (!contact?.id || !contact?.phone) return { skipped: true, reason: "no_contact" }

  const custom = contact.customFields && typeof contact.customFields === "object" ? contact.customFields : {}
  const fetchedAt = custom.wa_profile_fetched_at ? new Date(custom.wa_profile_fetched_at).getTime() : 0
  if (!force && fetchedAt && Date.now() - fetchedAt < CACHE_DAYS * 86400000) {
    return { skipped: true, reason: "cache", custom }
  }

  const { ensureWhatsAppConnected } = require("./whatsappConnection")
  const conn = await ensureWhatsAppConnected(deps?.prisma || prisma, userId)
  if (!conn?.instanceName) return { skipped: true, reason: "wa_disconnected" }

  await rateLimit()
  let raw = null
  try {
    raw = await fetchBusinessProfile(conn.instanceName, contact.phone)
  } catch (err) {
    return { ok: false, error: err?.message || String(err), isBusiness: false }
  }

  const profile = normalizeBusinessPayload(raw)
  if (!profile?.isBusiness) {
    const custom2 = { ...custom, wa_is_business: false, wa_profile_fetched_at: new Date().toISOString() }
    await prisma.crmContact.update({ where: { id: contact.id }, data: { customFields: custom2 } })
    return { ok: true, isBusiness: false, profile: null, rawSanitized: { keys: Object.keys(raw || {}) } }
  }

  let catalog = null
  try {
    await rateLimit()
    const catRaw = await fetchBusinessCatalog(conn.instanceName, contact.phone)
    const products = catRaw?.products || catRaw?.data || catRaw?.catalog || []
    const list = Array.isArray(products) ? products : []
    catalog = {
      tem_catalogo: list.length > 0,
      catalogo_nome: catRaw?.name || catRaw?.business?.name || null,
      catalogo_itens: list.length,
    }
  } catch {
    catalog = { tem_catalogo: false, catalogo_itens: 0 }
  }

  const igHint = extractIgFromBusiness(raw)
  const saved = await saveWaProfileOnContact(contact.id, profile, catalog, igHint)

  let igEval = null
  if (igHint?.username) {
    try {
      igEval = await avaliarInstagram(userId, {
        usernames: [igHint.username],
        tentar_variacoes: false,
        salvar_no_contato: contact.id,
      })
    } catch (err) {
      console.warn("[wa-biz] ig eval:", err?.message || err)
    }
  }

  return {
    ok: true,
    isBusiness: true,
    profile,
    catalog,
    igHint,
    igEval,
    custom: saved,
    nicho: saved.wa_nicho,
    rawSanitized: {
      keys: profile.rawKeys,
      categoria: profile.categoria,
      hasDescription: Boolean(profile.descricao),
      links: profile.links,
      igHint,
    },
  }
}

module.exports = {
  enrichContactWaBusinessProfile,
  extractIgFromBusiness,
  classifyNichoFromCategory,
  normalizeBusinessPayload,
  CACHE_DAYS,
}

/**
 * MCP avaliar_instagram — Business Discovery (somente leitura).
 * Exclusivo da org VESTO OFICIAL. Nunca loga META_IG_TOKEN.
 */

const { prisma } = require("./prisma")
const { phoneDigitsFromValue, phoneLookupVariants } = require("./participantIdentity")

const GRAPH_API_VERSION = "v22.0"
const MAX_USERNAMES = 10
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MEDIA_LIMIT = 12
const MAX_VARIATIONS = 6
const DEFAULT_ALLOWED_ORG_ID = "cmwehh30r0rbomt01nbgz19zm" // VESTO OFICIAL

/** Forma canônica dos sinais (com acento quando fizer sentido). */
const SIGNAL_KEYWORDS = [
  "atacado",
  "varejo",
  "pedido mínimo",
  "moda center",
  "brás",
  "fortaleza",
  "toritama",
  "caruaru",
  "catálogo",
  "revenda",
  "revendedora",
  "fábrica",
  "fabricação própria",
  "envio",
  "whatsapp",
  "loja física",
  "feirão",
  "buraco da gia",
  "setor",
  "box",
  "galpão",
  "lojistas",
  "sacoleiras",
  "private label",
  "plus size",
  "fitness",
  "jeans",
]

/** Cache em memória do IG Business Account ID (processo). */
let cachedIgBusinessAccountId = null

function readIgToken() {
  let token = String(process.env.META_IG_TOKEN || "")
  token = token.replace(/^\uFEFF/, "").trim()
  if (
    (token.startsWith('"') && token.endsWith('"')) ||
    (token.startsWith("'") && token.endsWith("'"))
  ) {
    token = token.slice(1, -1).trim()
  }
  token = token.replace(/[\r\n]+/g, "").trim()
  return token || null
}

function allowedOrgId() {
  return String(process.env.IG_TOOL_ALLOWED_ORG_ID || DEFAULT_ALLOWED_ORG_ID).trim()
}

async function assertIgToolAllowed(userId) {
  const uid = String(userId || "").trim()
  if (!uid) {
    return { ok: false, erro: "recurso não habilitado para esta conta" }
  }
  const member = await prisma.organizationMember.findUnique({
    where: { userId: uid },
    select: { organizationId: true },
  })
  const orgId = member?.organizationId || null
  if (!orgId || orgId !== allowedOrgId()) {
    return { ok: false, erro: "recurso não habilitado para esta conta" }
  }
  if (!readIgToken()) {
    return {
      ok: false,
      erro: "META_IG_TOKEN não configurado no servidor. Peça ao admin para definir a variável.",
    }
  }
  return { ok: true, orgId }
}

function stripAccents(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
}

/**
 * Extrai username de "@user", "user" ou URL instagram.com/user/...
 */
function normalizeUsername(raw) {
  let s = String(raw || "").trim()
  if (!s) return null
  s = s.replace(/\s+/g, "")
  try {
    if (/^https?:\/\//i.test(s) || /^instagram\.com\//i.test(s) || /^www\.instagram\.com\//i.test(s)) {
      const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
      const parts = url.pathname.split("/").filter(Boolean)
      const blocked = new Set(["p", "reel", "reels", "stories", "explore", "tv", "tags"])
      s = parts.find((p) => !blocked.has(p.toLowerCase())) || parts[0] || ""
    }
  } catch {
    // não é URL
  }
  s = s.replace(/^@+/, "").replace(/[/?#].*$/, "").trim()
  if (!/^[A-Za-z0-9._]{1,30}$/.test(s)) return null
  return s.toLowerCase()
}

function classifyMediaType(mediaType, mediaProductType) {
  const prod = String(mediaProductType || "").toUpperCase()
  if (prod === "REELS") return "reels"
  const t = String(mediaType || "").toUpperCase()
  if (t === "VIDEO" || t === "REELS") return "reels"
  if (t === "CAROUSEL_ALBUM") return "carrossel"
  if (t === "IMAGE") return "fotos"
  return "outros"
}

function findSignals(...texts) {
  const hay = stripAccents(texts.filter(Boolean).join("\n"))
  const found = []
  const seen = new Set()
  for (const kw of SIGNAL_KEYWORDS) {
    const key = stripAccents(kw)
    if (!key || seen.has(key)) continue
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")
    // Limite de palavra: evita "bras" em "brasil"
    const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?=[^a-z0-9]|$)`, "i")
    if (re.test(hay)) {
      seen.add(key)
      found.push(kw)
    }
  }
  return found
}

const ERR_NOT_COMMERCIAL =
  "não encontrado como perfil comercial (pode ser @ errado, perfil pessoal ou inexistente)"
const ERR_USER_MISSING = "usuário não existe"
const ERR_PERSONAL = "conta não é comercial/criador"

function mapMetaError(json) {
  const code = Number(json?.error?.code || 0)
  const sub = Number(json?.error?.error_subcode || 0)
  const msg = String(json?.error?.message || json?.error?.error_user_msg || "").toLowerCase()
  if (code === 4 || code === 17 || code === 32 || code === 613 || /rate limit|user request limit|throttl/i.test(msg)) {
    return "limite da Meta atingido"
  }
  if (
    code === 10 ||
    /application does not have permission|permission for this action|insufficient.*permission/i.test(msg)
  ) {
    return "sem permissão na Meta (falta instagram_manage_insights ou Advanced Access no app)"
  }
  // Distinção quando a Meta deixa claro
  if (
    /not a business|personal account|not an instagram business|creator account required/i.test(msg) ||
    sub === 2207013 ||
    sub === 2207020
  ) {
    return ERR_PERSONAL
  }
  if (
    /does not exist|invalid user|unknown user|no user found|user not found|cannot find user/i.test(msg) ||
    sub === 2207004 ||
    sub === 2207018
  ) {
    return ERR_USER_MISSING
  }
  if (code === 100 || code === 110 || /business discovery|unsupported get request/i.test(msg)) {
    return ERR_NOT_COMMERCIAL
  }
  return ERR_NOT_COMMERCIAL
}

/**
 * Gera até 6 variações comuns de username (sem repetir o original).
 */
function buildUsernameVariations(username) {
  const base = String(username || "").toLowerCase()
  if (!base) return []
  const out = []
  const seen = new Set([base])
  const push = (v) => {
    const n = String(v || "").toLowerCase().replace(/[^a-z0-9._]/g, "")
    if (!n || n.length > 30 || seen.has(n)) return
    seen.add(n)
    out.push(n)
  }

  // typos collection (prioridade — costumam ser o acerto certo)
  const typoFixed = base
    .replace(/colletion/g, "collection")
    .replace(/colection/g, "collection")
    .replace(/collecton/g, "collection")
  if (typoFixed !== base) push(typoFixed)

  const stripOficial = (u) =>
    String(u || "")
      .replace(/(^|[._])oficial($|[._])/g, "$1$2")
      .replace(/(^|[._])ofc($|[._])/g, "$1$2")
      .replace(/oficial$/g, "")
      .replace(/ofc$/g, "")
      .replace(/(^|[._])of($|[._])/g, "$1$2")
      .replace(/of$/g, "")
      .replace(/\.+/g, ".")
      .replace(/_+/g, "_")
      .replace(/^[._]+|[._]+$/g, "")

  // com/sem oficial / ofc / of
  push(stripOficial(base))
  if (typoFixed !== base) push(stripOficial(typoFixed))
  if (!/oficial|ofc$/i.test(base)) {
    push(`${base}oficial`)
    push(`${base}_oficial`)
    push(`${base}.oficial`)
    push(`${base}ofc`)
  }
  if (!/(^|[._])of($|[._])/i.test(base) && !/oficial|ofc/i.test(base)) {
    push(`${base}of`)
  }

  // com/sem _ e .
  push(base.replace(/[._]/g, ""))
  push(base.replace(/\./g, "_"))
  push(base.replace(/_/g, "."))
  if (!base.includes("_") && !base.includes(".")) {
    // nada
  } else {
    push(base.replace(/_/g, ""))
    push(base.replace(/\./g, ""))
  }

  // letra final duplicada removida/adicionada
  if (base.length >= 2 && base[base.length - 1] === base[base.length - 2]) {
    push(base.slice(0, -1))
  } else if (/[a-z]$/.test(base)) {
    push(base + base[base.length - 1])
  }

  return out.slice(0, MAX_VARIATIONS)
}

async function graphGet(path, params = {}) {
  const token = readIgToken()
  if (!token) {
    const err = new Error("META_IG_TOKEN ausente")
    err.code = "NO_TOKEN"
    throw err
  }
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${path}`)
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== "") url.searchParams.set(k, String(v))
  }
  url.searchParams.set("access_token", token)

  const res = await fetch(url.toString())
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json?.error) {
    const mapped = mapMetaError(json)
    const err = new Error(mapped)
    err.metaCode = json?.error?.code
    err.metaSubcode = json?.error?.error_subcode
    err.mapped = mapped
    throw err
  }
  return json
}

async function resolveIgBusinessAccountId() {
  const fromEnv = String(process.env.IG_BUSINESS_ACCOUNT_ID || "").trim()
  if (fromEnv) {
    cachedIgBusinessAccountId = fromEnv
    return fromEnv
  }
  if (cachedIgBusinessAccountId) return cachedIgBusinessAccountId

  const data = await graphGet("me/accounts", {
    fields: "name,instagram_business_account{id,username}",
    limit: 100,
  })
  const pages = Array.isArray(data?.data) ? data.data : []
  const withIg = pages.filter((p) => p?.instagram_business_account?.id)
  if (!withIg.length) {
    const err = new Error("Nenhuma Página com Instagram Business vinculada ao token.")
    err.mapped = "sem permissão na Meta (falta instagram_manage_insights ou Advanced Access no app)"
    throw err
  }

  const vesto =
    withIg.find((p) => /vesto/i.test(String(p.name || ""))) ||
    withIg.find((p) => /vesto/i.test(String(p.instagram_business_account?.username || ""))) ||
    withIg[0]

  cachedIgBusinessAccountId = String(vesto.instagram_business_account.id)
  return cachedIgBusinessAccountId
}

function analyzeDiscovery(bd) {
  const followers = Number(bd.followers_count) || 0
  // Cópia defensiva — nunca compartilhar array/objeto entre perfis
  const media = Array.isArray(bd.media?.data) ? bd.media.data.map((m) => ({ ...m })) : []
  const now = Date.now()
  const d7 = now - 7 * 24 * 60 * 60 * 1000
  const d30 = now - 30 * 24 * 60 * 60 * 1000

  let posts7d = 0
  let posts30d = 0
  let lastPostAt = null
  let sumLikes = 0
  let sumComments = 0
  let scored = 0
  const tipos = { reels: 0, fotos: 0, carrossel: 0, outros: 0 }
  const captions = []

  for (const m of media) {
    const ts = m.timestamp ? new Date(m.timestamp).getTime() : NaN
    if (Number.isFinite(ts)) {
      if (!lastPostAt || ts > lastPostAt) lastPostAt = ts
      if (ts >= d7) posts7d += 1
      if (ts >= d30) posts30d += 1
    }
    const likes = Number(m.like_count)
    const comments = Number(m.comments_count)
    if (Number.isFinite(likes) || Number.isFinite(comments)) {
      sumLikes += Number.isFinite(likes) ? likes : 0
      sumComments += Number.isFinite(comments) ? comments : 0
      scored += 1
    }
    const kind = classifyMediaType(m.media_type, m.media_product_type)
    tipos[kind] = (tipos[kind] || 0) + 1
    if (m.caption) captions.push(String(m.caption))
  }

  const mediaCurtidas = scored ? Math.round((sumLikes / scored) * 10) / 10 : null
  const mediaComentarios = scored ? Math.round((sumComments / scored) * 10) / 10 : null
  let engajamentoPct = null
  if (followers > 0 && scored > 0) {
    engajamentoPct = Math.round((((sumLikes + sumComments) / scored / followers) * 100) * 100) / 100
  }

  const sinais = findSignals(bd.biography, ...captions)
  const ultimasLegendas = captions.slice(0, 3).map((c) => c.replace(/\s+/g, " ").trim().slice(0, 150))

  return {
    username: bd.username || null,
    nome: bd.name || null,
    bio: bd.biography || null,
    site: bd.website || null,
    seguidores: followers,
    seguindo: Number(bd.follows_count) || 0,
    total_posts: Number(bd.media_count) || 0,
    posts_7d: posts7d,
    posts_30d: posts30d,
    ultimo_post_em: lastPostAt ? new Date(lastPostAt).toISOString() : null,
    media_curtidas: mediaCurtidas,
    media_comentarios: mediaComentarios,
    engajamento_pct: engajamentoPct,
    tipos_de_post: {
      reels: tipos.reels || 0,
      fotos: tipos.fotos || 0,
      carrossel: tipos.carrossel || 0,
    },
    sinais,
    ultimas_legendas: ultimasLegendas,
    cache: false,
  }
}

async function readCache(orgId, username) {
  try {
    if (!prisma.instagramProfileCache?.findUnique) return null
    const row = await prisma.instagramProfileCache.findUnique({
      where: { orgId_username: { orgId, username } },
    })
    if (!row) return null
    if (row.expiresAt.getTime() < Date.now()) return null
    return row
  } catch {
    return null
  }
}

async function writeCache(orgId, username, { ok, error, payload }) {
  try {
    if (!prisma.instagramProfileCache?.upsert) return
    const expiresAt = new Date(Date.now() + CACHE_TTL_MS)
    await prisma.instagramProfileCache.upsert({
      where: { orgId_username: { orgId, username } },
      create: {
        orgId,
        username,
        ok: Boolean(ok),
        error: error || null,
        payload: payload || undefined,
        expiresAt,
      },
      update: {
        ok: Boolean(ok),
        error: error || null,
        payload: payload || undefined,
        fetchedAt: new Date(),
        expiresAt,
      },
    })
  } catch {
    // cache best-effort — não quebra a tool se a tabela/client estiver desatualizado
  }
}

async function fetchProfile(igBusinessId, username) {
  const fields = `business_discovery.username(${username}){username,name,biography,website,followers_count,follows_count,media_count,media.limit(${MEDIA_LIMIT}){caption,media_type,media_product_type,like_count,comments_count,timestamp,permalink}}`
  const json = await graphGet(igBusinessId, { fields })
  const bd = json?.business_discovery
  if (!bd || !bd.username) {
    const err = new Error(ERR_NOT_COMMERCIAL)
    err.mapped = ERR_NOT_COMMERCIAL
    throw err
  }
  return analyzeDiscovery(bd)
}

async function resolveContactForSave(userId, { conversationId, telefone }) {
  if (conversationId) {
    const convo = await prisma.crmConversation.findFirst({
      where: { id: String(conversationId), userId, NOT: { remoteJid: { endsWith: "@g.us" } } },
      select: { contactId: true },
    })
    return convo?.contactId || null
  }
  const digits = phoneDigitsFromValue(telefone) || String(telefone || "").replace(/\D/g, "")
  if (!digits || digits.length < 8) return null
  const variants = phoneLookupVariants(digits) || [digits]
  const contact = await prisma.crmContact.findFirst({
    where: {
      userId,
      OR: [
        { phone: { in: variants } },
        { remoteJid: { in: variants.map((d) => `${d}@s.whatsapp.net`) } },
      ],
    },
    select: { id: true },
    orderBy: { updatedAt: "desc" },
  })
  return contact?.id || null
}

async function saveInstagramOnContact(userId, salvarNoContato, username) {
  if (!salvarNoContato || typeof salvarNoContato !== "object") return null
  const telefone = salvarNoContato.telefone || salvarNoContato.phone || null
  const conversationId = salvarNoContato.conversation_id || salvarNoContato.conversationId || null
  if (!telefone && !conversationId) return { ok: false, erro: "Informe telefone ou conversation_id" }

  const contactId = await resolveContactForSave(userId, { conversationId, telefone })
  if (!contactId) return { ok: false, erro: "Contato não encontrado" }

  const contact = await prisma.crmContact.findFirst({
    where: { id: contactId, userId },
    select: { id: true, customFields: true },
  })
  if (!contact) return { ok: false, erro: "Contato não encontrado" }

  const prev =
    contact.customFields && typeof contact.customFields === "object" && !Array.isArray(contact.customFields)
      ? { ...contact.customFields }
      : {}
  prev.instagram = String(username).replace(/^@/, "").toLowerCase()

  await prisma.crmContact.update({
    where: { id: contact.id },
    data: { customFields: prev },
  })
  return { ok: true, contactId: contact.id, instagram: prev.instagram }
}

async function avaliarUmPerfil(igBusinessId, orgId, username, { tentarVariacoes }) {
  let apiCalls = 0
  const tried = [username]

  const tryOne = async (u) => {
    apiCalls += 1
    const profile = await fetchProfile(igBusinessId, u)
    return profile
  }

  // cache do original
  const cached = await readCache(orgId, username)
  if (cached) {
    if (cached.ok && cached.payload) {
      return {
        profile: {
          ...cached.payload,
          encontrado_como: cached.payload.username || username,
          tentativas_api: 0,
          cache: true,
          cache_em: cached.fetchedAt.toISOString(),
        },
        apiCalls: 0,
      }
    }
    // erro cacheado: se variações on, ainda tenta variações (não conta o original de novo)
  } else {
    try {
      const profile = await tryOne(username)
      await writeCache(orgId, username, { ok: true, payload: profile })
      return {
        profile: {
          ...profile,
          encontrado_como: profile.username || username,
          tentativas_api: apiCalls,
        },
        apiCalls,
      }
    } catch (err) {
      if (err?.mapped === "limite da Meta atingido" || String(err?.mapped || "").startsWith("sem permissão")) {
        throw err
      }
      await writeCache(orgId, username, { ok: false, error: err?.mapped || ERR_NOT_COMMERCIAL, payload: null }).catch(
        () => {},
      )
      if (!tentarVariacoes) {
        return {
          profile: { username, erro: err?.mapped || ERR_NOT_COMMERCIAL, tentativas_api: apiCalls },
          apiCalls,
        }
      }
    }
  }

  if (!tentarVariacoes) {
    return {
      profile: {
        username,
        erro: cached?.error || ERR_NOT_COMMERCIAL,
        tentativas_api: apiCalls,
        cache: Boolean(cached),
      },
      apiCalls,
    }
  }

  const variations = buildUsernameVariations(username)
  let lastErr = cached?.error || ERR_NOT_COMMERCIAL
  for (const variant of variations) {
    tried.push(variant)
    // cache da variação
    // eslint-disable-next-line no-await-in-loop
    const vCache = await readCache(orgId, variant)
    if (vCache?.ok && vCache.payload) {
      return {
        profile: {
          ...vCache.payload,
          input: username,
          encontrado_como: vCache.payload.username || variant,
          tentativas_api: apiCalls,
          variacoes_testadas: tried,
          cache: true,
          cache_em: vCache.fetchedAt.toISOString(),
        },
        apiCalls,
      }
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      const profile = await tryOne(variant)
      // eslint-disable-next-line no-await-in-loop
      await writeCache(orgId, variant, { ok: true, payload: profile })
      // também cacheia o input original apontando sucesso via payload
      // eslint-disable-next-line no-await-in-loop
      await writeCache(orgId, username, { ok: true, payload: { ...profile, via_variacao: variant } })
      return {
        profile: {
          ...profile,
          input: username,
          encontrado_como: profile.username || variant,
          tentativas_api: apiCalls,
          variacoes_testadas: tried,
        },
        apiCalls,
      }
    } catch (err) {
      if (err?.mapped === "limite da Meta atingido" || String(err?.mapped || "").startsWith("sem permissão")) {
        throw err
      }
      lastErr = err?.mapped || lastErr
    }
  }

  return {
    profile: {
      username,
      erro: lastErr || ERR_NOT_COMMERCIAL,
      tentativas_api: apiCalls,
      variacoes_testadas: tried,
    },
    apiCalls,
  }
}

async function avaliarInstagram(userId, args = {}) {
  const gate = await assertIgToolAllowed(userId)
  if (!gate.ok) return { erro: gate.erro }

  const rawList = Array.isArray(args.usernames)
    ? args.usernames
    : Array.isArray(args.usuarios)
      ? args.usuarios
      : []
  if (!rawList.length) {
    return { erro: "Informe usernames: string[] (máx. 10)." }
  }
  if (rawList.length > MAX_USERNAMES) {
    return { erro: `Máximo de ${MAX_USERNAMES} usernames por chamada.` }
  }

  const tentarVariacoes = args.tentar_variacoes !== false && args.tentarVariacoes !== false
  const salvarNoContato = args.salvar_no_contato || args.salvarNoContato || null

  const orgId = gate.orgId
  let igBusinessId
  try {
    igBusinessId = await resolveIgBusinessAccountId()
  } catch (err) {
    return {
      erro:
        err?.code === "NO_TOKEN"
          ? "META_IG_TOKEN não configurado no servidor."
          : err?.mapped || "Falha ao descobrir a conta Instagram Business da Vesto.",
    }
  }

  const perfis = []
  let totalApiCalls = 0
  for (const raw of rawList) {
    const username = normalizeUsername(raw)
    if (!username) {
      perfis.push({ input: raw, erro: "username inválido" })
      continue
    }

    try {
      // eslint-disable-next-line no-await-in-loop
      const { profile, apiCalls } = await avaliarUmPerfil(igBusinessId, orgId, username, { tentarVariacoes })
      totalApiCalls += apiCalls

      if (!profile.erro && salvarNoContato) {
        // eslint-disable-next-line no-await-in-loop
        const saved = await saveInstagramOnContact(
          userId,
          salvarNoContato,
          profile.encontrado_como || profile.username,
        )
        profile.salvo_no_contato = saved
      }

      perfis.push(profile)
    } catch (err) {
      perfis.push({
        username,
        erro: err?.mapped || ERR_NOT_COMMERCIAL,
      })
    }
  }

  return {
    ok: true,
    orgId,
    total: perfis.length,
    tentativas_api_total: totalApiCalls,
    perfis,
  }
}

module.exports = {
  avaliarInstagram,
  normalizeUsername,
  buildUsernameVariations,
  assertIgToolAllowed,
  findSignals,
  classifyMediaType,
  MAX_USERNAMES,
  DEFAULT_ALLOWED_ORG_ID,
  ERR_NOT_COMMERCIAL,
  ERR_USER_MISSING,
  ERR_PERSONAL,
}

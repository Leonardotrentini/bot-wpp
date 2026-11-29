/**
 * MCP avaliar_instagram — Business Discovery (somente leitura).
 * Exclusivo da org VESTO OFICIAL. Nunca loga META_IG_TOKEN.
 */

const { prisma } = require("./prisma")

const GRAPH_API_VERSION = "v22.0"
const MAX_USERNAMES = 10
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const MEDIA_LIMIT = 12
const DEFAULT_ALLOWED_ORG_ID = "cmwehh30r0rbomt01nbgz19zm" // VESTO OFICIAL

const SIGNAL_KEYWORDS = [
  "atacado",
  "varejo",
  "pedido mínimo",
  "pedido minimo",
  "moda center",
  "brás",
  "bras",
  "fortaleza",
  "toritama",
  "caruaru",
  "catálogo",
  "catalogo",
  "revenda",
  "revendedora",
  "fábrica",
  "fabrica",
  "fabricação própria",
  "fabricacao propria",
  "envio",
  "whatsapp",
  "loja física",
  "loja fisica",
]

/** Cache em memória do IG Business Account ID (processo). */
let cachedIgBusinessAccountId = null

function readIgToken() {
  // Só META_IG_TOKEN. Trim + remove aspas/quebras acidentais do painel Railway.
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
      // /user/ ou /user/reel/... → primeiro segmento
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

function classifyMediaType(mediaType) {
  const t = String(mediaType || "").toUpperCase()
  if (t === "VIDEO" || t === "REELS") return "reels"
  if (t === "CAROUSEL_ALBUM") return "carrossel"
  if (t === "IMAGE") return "fotos"
  return "outros"
}

function findSignals(...texts) {
  const hay = texts
    .filter(Boolean)
    .map((t) => String(t).toLowerCase())
    .join("\n")
  const found = []
  const seen = new Set()
  for (const kw of SIGNAL_KEYWORDS) {
    const key = kw
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
    const hayNorm = hay.normalize("NFD").replace(/\p{M}/gu, "")
    if (hayNorm.includes(key) && !seen.has(key)) {
      seen.add(key)
      // forma canônica com acento quando existir na lista original
      const pretty =
        [
          "pedido mínimo",
          "brás",
          "catálogo",
          "fábrica",
          "fabricação própria",
          "loja física",
        ].find((p) => p.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase() === key) || kw
      found.push(pretty)
    }
  }
  return found
}

function mapMetaError(json) {
  const code = Number(json?.error?.code || 0)
  const sub = Number(json?.error?.error_subcode || 0)
  const msg = String(json?.error?.message || json?.error?.error_user_msg || "").toLowerCase()
  if (code === 4 || code === 17 || code === 32 || code === 613 || /rate limit|user request limit|throttl/i.test(msg)) {
    return "limite da Meta atingido"
  }
  // (#10) costuma ser falta de instagram_manage_insights / Advanced Access no app
  if (
    code === 10 ||
    /application does not have permission|permission for this action|insufficient.*permission/i.test(msg)
  ) {
    return "sem permissão na Meta (falta instagram_manage_insights ou Advanced Access no app)"
  }
  if (
    /not a business|personal account|not an instagram business|creator account required|unsupported get request/i.test(
      msg,
    ) ||
    sub === 2207013 ||
    sub === 2207020
  ) {
    return "perfil pessoal (não comercial/criador)"
  }
  if (
    code === 100 ||
    code === 110 ||
    /does not exist|invalid user|cannot find|unknown user|no user found|business discovery/i.test(msg)
  ) {
    return "não encontrado"
  }
  return "não encontrado"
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
    const err = new Error(mapMetaError(json))
    err.metaCode = json?.error?.code
    err.mapped = mapMetaError(json)
    // Nunca anexar token / response completo com secrets
    throw err
  }
  return json
}

/**
 * Descobre o Instagram Business Account da Página Vesto.
 */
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
    err.mapped = "limite da Meta atingido"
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
  const media = Array.isArray(bd.media?.data) ? bd.media.data : []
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
    const kind = classifyMediaType(m.media_type)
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
  const row = await prisma.instagramProfileCache.findUnique({
    where: { orgId_username: { orgId, username } },
  })
  if (!row) return null
  if (row.expiresAt.getTime() < Date.now()) return null
  return row
}

async function writeCache(orgId, username, { ok, error, payload }) {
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
}

async function fetchProfile(igBusinessId, username) {
  const fields = `business_discovery.username(${username}){username,name,biography,website,followers_count,follows_count,media_count,media.limit(${MEDIA_LIMIT}){caption,media_type,like_count,comments_count,timestamp,permalink}}`
  const json = await graphGet(igBusinessId, { fields })
  const bd = json?.business_discovery
  if (!bd || !bd.username) {
    const err = new Error("não encontrado")
    err.mapped = "não encontrado"
    throw err
  }
  return analyzeDiscovery(bd)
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
  for (const raw of rawList) {
    const username = normalizeUsername(raw)
    if (!username) {
      perfis.push({ input: raw, erro: "username inválido" })
      continue
    }

    // eslint-disable-next-line no-await-in-loop
    const cached = await readCache(orgId, username)
    if (cached) {
      if (cached.ok && cached.payload) {
        perfis.push({ ...cached.payload, cache: true, cache_em: cached.fetchedAt.toISOString() })
      } else {
        perfis.push({
          username,
          erro: cached.error || "não encontrado",
          cache: true,
          cache_em: cached.fetchedAt.toISOString(),
        })
      }
      continue
    }

    try {
      // eslint-disable-next-line no-await-in-loop
      const profile = await fetchProfile(igBusinessId, username)
      // eslint-disable-next-line no-await-in-loop
      await writeCache(orgId, username, { ok: true, payload: profile })
      perfis.push(profile)
    } catch (err) {
      const mapped = err?.mapped || "não encontrado"
      // eslint-disable-next-line no-await-in-loop
      await writeCache(orgId, username, { ok: false, error: mapped, payload: null }).catch(() => {})
      perfis.push({ username, erro: mapped })
    }
  }

  return {
    ok: true,
    orgId,
    total: perfis.length,
    perfis,
  }
}

module.exports = {
  avaliarInstagram,
  normalizeUsername,
  assertIgToolAllowed,
  MAX_USERNAMES,
  DEFAULT_ALLOWED_ORG_ID,
}

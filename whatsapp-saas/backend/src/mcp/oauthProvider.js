const crypto = require("crypto")
const { prisma } = require("../lib/prisma")
const { isUserSuspended } = require("../lib/auth")
const {
  InvalidRequestError,
  InvalidGrantError,
  InvalidTokenError,
} = require("@modelcontextprotocol/sdk/server/auth/errors.js")

const ACCESS_TTL_SEC = Math.max(300, Number(process.env.MCP_OAUTH_ACCESS_TTL_SEC || 3600))
const REFRESH_TTL_SEC = Math.max(3600, Number(process.env.MCP_OAUTH_REFRESH_TTL_SEC || 60 * 60 * 24 * 30))
const CODE_TTL_MS = 10 * 60 * 1000
const PENDING_TTL_MS = 15 * 60 * 1000

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex")
}

function randomToken() {
  return crypto.randomBytes(32).toString("base64url")
}

function toClientInfo(row) {
  if (!row) return undefined
  const meta = row.metadata && typeof row.metadata === "object" ? row.metadata : {}
  return {
    ...meta,
    client_id: row.clientId,
    client_secret: row.clientSecret || undefined,
    client_id_issued_at: row.clientIdIssuedAt || undefined,
    client_secret_expires_at: row.clientSecretExpiresAt || undefined,
    redirect_uris: Array.isArray(row.redirectUris) ? row.redirectUris : meta.redirect_uris || [],
    token_endpoint_auth_method: row.tokenEndpointAuthMethod || meta.token_endpoint_auth_method,
    grant_types: Array.isArray(row.grantTypes) ? row.grantTypes : meta.grant_types,
    response_types: Array.isArray(row.responseTypes) ? row.responseTypes : meta.response_types,
    client_name: row.clientName || meta.client_name,
    client_uri: row.clientUri || meta.client_uri,
    logo_uri: row.logoUri || meta.logo_uri,
    scope: row.scope || meta.scope,
  }
}

const clientsStore = {
  async getClient(clientId) {
    const row = await prisma.mcpOAuthClient.findUnique({ where: { clientId: String(clientId) } })
    return toClientInfo(row)
  },

  async registerClient(client) {
    const clientId = client.client_id || crypto.randomUUID()
    const issuedAt = client.client_id_issued_at || Math.floor(Date.now() / 1000)
    const full = {
      ...client,
      client_id: clientId,
      client_id_issued_at: issuedAt,
    }

    await prisma.mcpOAuthClient.upsert({
      where: { clientId },
      create: {
        clientId,
        clientSecret: full.client_secret || null,
        clientIdIssuedAt: issuedAt,
        clientSecretExpiresAt: full.client_secret_expires_at ?? null,
        redirectUris: full.redirect_uris || [],
        tokenEndpointAuthMethod: full.token_endpoint_auth_method || null,
        grantTypes: full.grant_types || null,
        responseTypes: full.response_types || null,
        clientName: full.client_name || null,
        clientUri: full.client_uri || null,
        logoUri: full.logo_uri || null,
        scope: full.scope || null,
        contacts: full.contacts || null,
        tosUri: full.tos_uri || null,
        policyUri: full.policy_uri || null,
        jwksUri: full.jwks_uri || null,
        jwks: full.jwks || null,
        softwareId: full.software_id || null,
        softwareVersion: full.software_version || null,
        metadata: full,
      },
      update: {
        clientSecret: full.client_secret || null,
        clientSecretExpiresAt: full.client_secret_expires_at ?? null,
        redirectUris: full.redirect_uris || [],
        tokenEndpointAuthMethod: full.token_endpoint_auth_method || null,
        grantTypes: full.grant_types || null,
        responseTypes: full.response_types || null,
        clientName: full.client_name || null,
        clientUri: full.client_uri || null,
        logoUri: full.logo_uri || null,
        scope: full.scope || null,
        contacts: full.contacts || null,
        tosUri: full.tos_uri || null,
        policyUri: full.policy_uri || null,
        jwksUri: full.jwks_uri || null,
        jwks: full.jwks || null,
        softwareId: full.software_id || null,
        softwareVersion: full.software_version || null,
        metadata: full,
      },
    })

    return full
  },
}

function publicBackendUrl() {
  const raw =
    process.env.BACKEND_PUBLIC_URL ||
    process.env.PUBLIC_BACKEND_URL ||
    "http://localhost:4000"
  return String(raw).replace(/\/+$/, "")
}

function mcpResourceUrl() {
  return new URL("/mcp", `${publicBackendUrl()}/`)
}

function mcpScannerResourceUrl() {
  return new URL("/mcp-scanner", `${publicBackendUrl()}/`)
}

function isScannerResource(resource) {
  const raw = String(resource || "")
  return /\/mcp-scanner\/?$/i.test(raw) || raw.includes("/mcp-scanner")
}

async function authorize(client, params, res) {
  if (!client?.redirect_uris?.includes(params.redirectUri)) {
    throw new InvalidRequestError("Unregistered redirect_uri")
  }

  const requestId = crypto.randomUUID()
  const resource = params.resource ? String(params.resource) : String(mcpResourceUrl())
  const scanner = isScannerResource(resource)
  const scopeSet = new Set(
    Array.isArray(params.scopes) && params.scopes.length
      ? params.scopes
      : scanner
        ? ["mcp-scanner:tools"]
        : ["mcp:tools"],
  )
  // Scanner sempre precisa do scope próprio, mesmo se o cliente só pediu mcp:tools
  if (scanner) scopeSet.add("mcp-scanner:tools")
  const scopes = [...scopeSet]

  await prisma.mcpOAuthPendingAuth.create({
    data: {
      requestId,
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      state: params.state || null,
      scopes,
      resource,
      expiresAt: new Date(Date.now() + PENDING_TTL_MS),
    },
  })

  const loginPath = scanner ? "/mcp-scanner/oauth/login" : "/mcp/oauth/login"
  const url = new URL(loginPath, `${publicBackendUrl()}/`)
  url.searchParams.set("request_id", requestId)
  res.redirect(url.toString())
}

async function challengeForAuthorizationCode(client, authorizationCode) {
  const row = await prisma.mcpOAuthAuthCode.findUnique({ where: { code: String(authorizationCode) } })
  if (!row || row.usedAt || row.expiresAt < new Date() || row.clientId !== client.client_id) {
    throw new InvalidGrantError("Invalid authorization code")
  }
  return row.codeChallenge
}

async function exchangeAuthorizationCode(client, authorizationCode, _codeVerifier, redirectUri, resource) {
  const row = await prisma.mcpOAuthAuthCode.findUnique({ where: { code: String(authorizationCode) } })
  if (!row || row.usedAt || row.expiresAt < new Date()) {
    throw new InvalidGrantError("Invalid or expired authorization code")
  }
  if (row.clientId !== client.client_id) {
    throw new InvalidGrantError("Authorization code was not issued to this client")
  }
  if (redirectUri && row.redirectUri !== redirectUri) {
    throw new InvalidGrantError("redirect_uri mismatch")
  }
  if (resource && row.resource && String(resource) !== row.resource) {
    throw new InvalidGrantError("resource mismatch")
  }

  await prisma.mcpOAuthAuthCode.update({
    where: { id: row.id },
    data: { usedAt: new Date() },
  })

  const issuedResource = row.resource || (resource ? String(resource) : String(mcpResourceUrl()))
  let issuedScopes = row.scopes?.length ? [...row.scopes] : ["mcp:tools"]
  if (isScannerResource(issuedResource) && !issuedScopes.includes("mcp-scanner:tools")) {
    issuedScopes.push("mcp-scanner:tools")
  }
  return issueTokens({
    clientId: client.client_id,
    userId: row.userId,
    scopes: issuedScopes,
    resource: issuedResource,
  })
}

async function exchangeRefreshToken(client, refreshToken, scopes, resource) {
  const hash = sha256(refreshToken)
  const row = await prisma.mcpOAuthToken.findUnique({ where: { refreshTokenHash: hash } })
  if (!row || row.revokedAt || !row.refreshExpiresAt || row.refreshExpiresAt < new Date()) {
    throw new InvalidGrantError("Invalid refresh token")
  }
  if (row.clientId !== client.client_id) {
    throw new InvalidGrantError("Refresh token was not issued to this client")
  }
  // Não deixa o refresh trocar o resource do scanner pelo do MCP antigo (ou vice-versa)
  if (resource && row.resource && String(resource) !== row.resource) {
    throw new InvalidGrantError("resource mismatch")
  }

  // Rotate refresh token
  await prisma.mcpOAuthToken.update({
    where: { id: row.id },
    data: { revokedAt: new Date() },
  })

  const nextResource = row.resource || (resource ? String(resource) : String(mcpResourceUrl()))
  const nextScopesSet = new Set(
    Array.isArray(scopes) && scopes.length
      ? scopes
      : row.scopes?.length
        ? row.scopes
        : ["mcp:tools"],
  )
  // Preserva scopes do token original (evita perder mcp-scanner:tools no refresh)
  for (const s of row.scopes || []) nextScopesSet.add(s)
  if (isScannerResource(nextResource)) nextScopesSet.add("mcp-scanner:tools")

  return issueTokens({
    clientId: client.client_id,
    userId: row.userId,
    scopes: [...nextScopesSet],
    resource: nextResource,
  })
}

async function issueTokens({ clientId, userId, scopes, resource }) {
  const accessToken = randomToken()
  const refreshToken = randomToken()
  const now = Date.now()
  const accessExpiresAt = new Date(now + ACCESS_TTL_SEC * 1000)
  const refreshExpiresAt = new Date(now + REFRESH_TTL_SEC * 1000)

  await prisma.mcpOAuthToken.create({
    data: {
      accessTokenHash: sha256(accessToken),
      refreshTokenHash: sha256(refreshToken),
      clientId,
      userId,
      scopes: scopes || [],
      resource: resource || null,
      accessExpiresAt,
      refreshExpiresAt,
    },
  })

  return {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: ACCESS_TTL_SEC,
    refresh_token: refreshToken,
    scope: (scopes || []).join(" "),
  }
}

async function verifyAccessToken(token) {
  const row = await prisma.mcpOAuthToken.findUnique({
    where: { accessTokenHash: sha256(token) },
  })
  if (!row || row.revokedAt || row.accessExpiresAt < new Date()) {
    throw new InvalidTokenError("Invalid or expired token")
  }
  if (await isUserSuspended(row.userId)) throw new InvalidTokenError("Account suspended")

  return {
    token,
    clientId: row.clientId,
    scopes: row.scopes || [],
    expiresAt: Math.floor(row.accessExpiresAt.getTime() / 1000),
    resource: row.resource ? new URL(row.resource) : undefined,
    extra: { userId: row.userId },
  }
}

async function revokeToken(client, request) {
  const raw = String(request?.token || "").trim()
  if (!raw) return
  const hash = sha256(raw)
  const byAccess = await prisma.mcpOAuthToken.findUnique({ where: { accessTokenHash: hash } })
  const byRefresh = byAccess
    ? null
    : await prisma.mcpOAuthToken.findUnique({ where: { refreshTokenHash: hash } })
  const row = byAccess || byRefresh
  if (!row) return
  if (row.clientId !== client.client_id) return
  if (row.revokedAt) return
  await prisma.mcpOAuthToken.update({
    where: { id: row.id },
    data: { revokedAt: new Date() },
  })
}

async function completeAuthorization({ requestId, userId, allow }) {
  const pending = await prisma.mcpOAuthPendingAuth.findUnique({ where: { requestId: String(requestId) } })
  if (!pending || pending.expiresAt < new Date()) {
    const err = new Error("Pedido de autorização expirado ou inválido.")
    err.code = "PENDING_EXPIRED"
    throw err
  }

  const client = await clientsStore.getClient(pending.clientId)
  if (!client) {
    const err = new Error("Cliente OAuth não encontrado.")
    err.code = "CLIENT_NOT_FOUND"
    throw err
  }

  await prisma.mcpOAuthPendingAuth.delete({ where: { id: pending.id } }).catch(() => {})

  const redirect = new URL(pending.redirectUri)
  if (!allow) {
    redirect.searchParams.set("error", "access_denied")
    redirect.searchParams.set("error_description", "O usuário negou o acesso.")
    if (pending.state) redirect.searchParams.set("state", pending.state)
    return { redirectUrl: redirect.toString() }
  }

  const code = randomToken()
  await prisma.mcpOAuthAuthCode.create({
    data: {
      code,
      clientId: pending.clientId,
      userId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scopes: pending.scopes || [],
      resource: pending.resource || null,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    },
  })

  redirect.searchParams.set("code", code)
  if (pending.state) redirect.searchParams.set("state", pending.state)
  return { redirectUrl: redirect.toString() }
}

async function getPendingAuth(requestId) {
  const pending = await prisma.mcpOAuthPendingAuth.findUnique({ where: { requestId: String(requestId) } })
  if (!pending || pending.expiresAt < new Date()) return null
  const client = await clientsStore.getClient(pending.clientId)
  return { pending, client }
}

const mcpOAuthProvider = {
  get clientsStore() {
    return clientsStore
  },
  authorize,
  challengeForAuthorizationCode,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  verifyAccessToken,
  revokeToken,
}

module.exports = {
  mcpOAuthProvider,
  clientsStore,
  completeAuthorization,
  getPendingAuth,
  publicBackendUrl,
  mcpResourceUrl,
  mcpScannerResourceUrl,
  isScannerResource,
  ACCESS_TTL_SEC,
}

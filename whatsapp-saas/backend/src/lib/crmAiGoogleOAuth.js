/**
 * OAuth Google Calendar (SDR Vesto).
 * CLIENT_ID/SECRET vêm do Railway; refresh token fica cifrado no banco.
 * Nunca logar tokens.
 */

const crypto = require("crypto")
const { encryptApiKey, decryptApiKey } = require("./crmAiCredentials")
const { VESTO_ORG_ID } = require("./crmAiSdrConfig")

const SCOPES = ["https://www.googleapis.com/auth/calendar"].join(" ")
const STATE_TTL_MS = 15 * 60 * 1000

function backendPublicUrl() {
  return String(process.env.BACKEND_PUBLIC_URL || "").replace(/\/+$/, "")
}

function redirectUri() {
  return `${backendPublicUrl()}/api/crm/sdr/google/callback`
}

function clientId() {
  return String(process.env.GOOGLE_CALENDAR_CLIENT_ID || "").trim()
}

function clientSecret() {
  return String(process.env.GOOGLE_CALENDAR_CLIENT_SECRET || "").trim()
}

function oauthConfigured() {
  return Boolean(clientId() && clientSecret() && backendPublicUrl())
}

function signState(payload) {
  const secret = process.env.JWT_SECRET || process.env.AI_CREDENTIALS_SECRET || "sdr-google"
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url")
  return `${body}.${sig}`
}

function verifyState(state) {
  const secret = process.env.JWT_SECRET || process.env.AI_CREDENTIALS_SECRET || "sdr-google"
  const [body, sig] = String(state || "").split(".")
  if (!body || !sig) return null
  const expect = crypto.createHmac("sha256", secret).update(body).digest("base64url")
  const a = Buffer.from(sig)
  const b = Buffer.from(expect)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
    if (!payload?.exp || Date.now() > payload.exp) return null
    return payload
  } catch {
    return null
  }
}

function buildAuthUrl({ organizationId, userId }) {
  if (!oauthConfigured()) {
    const err = new Error("GOOGLE_CALENDAR_CLIENT_ID/SECRET ou BACKEND_PUBLIC_URL ausentes.")
    err.code = "OAUTH_NOT_CONFIGURED"
    throw err
  }
  const state = signState({
    orgId: organizationId,
    userId,
    exp: Date.now() + STATE_TTL_MS,
  })
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  })
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`
}

async function exchangeCode(code) {
  const body = new URLSearchParams({
    code: String(code || ""),
    client_id: clientId(),
    client_secret: clientSecret(),
    redirect_uri: redirectUri(),
    grant_type: "authorization_code",
  })
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.refresh_token && !data?.access_token) {
    const err = new Error(data?.error_description || data?.error || `OAuth token HTTP ${res.status}`)
    err.code = "OAUTH_EXCHANGE_FAILED"
    throw err
  }
  return data
}

async function fetchTokenEmail(accessToken) {
  if (!accessToken) return null
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { authorization: `Bearer ${accessToken}` },
    })
    const data = await res.json().catch(() => null)
    return data?.email || null
  } catch {
    return null
  }
}

async function saveRefreshToken(prisma, { organizationId, userId, refreshToken, accessToken, email }) {
  const enc = encryptApiKey(refreshToken)
  const last4 = String(refreshToken).slice(-4)
  return prisma.organizationGoogleCalendar.upsert({
    where: { organizationId },
    create: {
      organizationId,
      connectedByUserId: userId,
      refreshTokenEnc: enc,
      refreshTokenLast4: last4,
      calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
      accountEmail: email || null,
      connectedAt: new Date(),
    },
    update: {
      connectedByUserId: userId,
      refreshTokenEnc: enc,
      refreshTokenLast4: last4,
      accountEmail: email || undefined,
      connectedAt: new Date(),
      revokedAt: null,
    },
  })
}

async function getStoredRefreshToken(prisma, organizationId = VESTO_ORG_ID) {
  if (!prisma?.organizationGoogleCalendar) return null
  const row = await prisma.organizationGoogleCalendar.findUnique({ where: { organizationId } })
  if (!row?.refreshTokenEnc || row.revokedAt) return null
  try {
    return {
      refreshToken: decryptApiKey(row.refreshTokenEnc),
      calendarId: row.calendarId || "primary",
      accountEmail: row.accountEmail,
      last4: row.refreshTokenLast4,
      connectedAt: row.connectedAt,
    }
  } catch {
    return null
  }
}

async function publicCalendarStatus(prisma, organizationId = VESTO_ORG_ID) {
  const oauthOk = oauthConfigured()
  if (!prisma?.organizationGoogleCalendar) {
    return { oauthConfigured: oauthOk, connected: false, redirectUri: redirectUri() }
  }
  const row = await prisma.organizationGoogleCalendar.findUnique({ where: { organizationId } })
  return {
    oauthConfigured: oauthOk,
    connected: Boolean(row?.refreshTokenEnc && !row?.revokedAt),
    accountEmail: row?.accountEmail || null,
    last4: row?.refreshTokenLast4 || null,
    connectedAt: row?.connectedAt || null,
    calendarId: row?.calendarId || "primary",
    redirectUri: redirectUri(),
  }
}

async function disconnectCalendar(prisma, organizationId) {
  if (!prisma?.organizationGoogleCalendar) return { ok: true }
  await prisma.organizationGoogleCalendar.updateMany({
    where: { organizationId },
    data: { revokedAt: new Date(), refreshTokenEnc: "", refreshTokenLast4: null },
  })
  return { ok: true }
}

module.exports = {
  SCOPES,
  redirectUri,
  oauthConfigured,
  buildAuthUrl,
  verifyState,
  exchangeCode,
  fetchTokenEmail,
  saveRefreshToken,
  getStoredRefreshToken,
  publicCalendarStatus,
  disconnectCalendar,
  clientId,
  VESTO_ORG_ID,
}

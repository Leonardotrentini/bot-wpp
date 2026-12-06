/**
 * Google Calendar (vestocooficial@gmail.com) — freebusy, hold, create/move com Meet.
 * CLIENT_ID/SECRET: Railway env.
 * Refresh token: banco cifrado (OrganizationGoogleCalendar). Fallback legado: GOOGLE_CALENDAR_REFRESH_TOKEN.
 */

const TIME_ZONE = "America/Sao_Paulo"
const SLOT_MINUTES = 30
const HOLD_MS = 2 * 60 * 60 * 1000
const WORK_START = 9
const WORK_END = 19

const { getStoredRefreshToken, clientId, VESTO_ORG_ID } = require("./crmAiGoogleOAuth")

function clientSecret() {
  return String(process.env.GOOGLE_CALENDAR_CLIENT_SECRET || "").trim()
}

function envRefreshFallback() {
  return String(process.env.GOOGLE_CALENDAR_REFRESH_TOKEN || "").trim()
}

let prismaRef = null
let cachedCreds = { refreshToken: null, calendarId: "primary", accessToken: null, expiresAt: 0 }

function setCalendarPrisma(prisma) {
  prismaRef = prisma || null
}

async function resolveRefreshCreds() {
  if (prismaRef) {
    const stored = await getStoredRefreshToken(prismaRef, VESTO_ORG_ID)
    if (stored?.refreshToken) {
      return {
        refreshToken: stored.refreshToken,
        calendarId: stored.calendarId || process.env.GOOGLE_CALENDAR_ID || "primary",
      }
    }
  }
  const envTok = envRefreshFallback()
  if (envTok) {
    return {
      refreshToken: envTok,
      calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
    }
  }
  return null
}

async function calendarConfigured() {
  if (!clientId() || !clientSecret()) return false
  const creds = await resolveRefreshCreds()
  return Boolean(creds?.refreshToken)
}

function calendarConfiguredSync() {
  // Best-effort sync check (env only). Prefer await calendarConfigured().
  return Boolean(clientId() && clientSecret() && (cachedCreds.refreshToken || envRefreshFallback()))
}

function calendarId() {
  return String(cachedCreds.calendarId || process.env.GOOGLE_CALENDAR_ID || "primary").trim()
}

async function getAccessToken() {
  if (cachedCreds.accessToken && Date.now() < cachedCreds.expiresAt - 60000) {
    return cachedCreds.accessToken
  }
  const creds = await resolveRefreshCreds()
  if (!creds?.refreshToken || !clientId() || !clientSecret()) {
    const err = new Error("Google Calendar não configurado (OAuth ou CLIENT_ID/SECRET).")
    err.code = "CALENDAR_NOT_CONFIGURED"
    throw err
  }
  cachedCreds.refreshToken = creds.refreshToken
  cachedCreds.calendarId = creds.calendarId
  const body = new URLSearchParams({
    client_id: clientId(),
    client_secret: clientSecret(),
    refresh_token: creds.refreshToken,
    grant_type: "refresh_token",
  })
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.access_token) {
    const err = new Error(data?.error_description || data?.error || `Google token HTTP ${res.status}`)
    err.code = "CALENDAR_AUTH_ERROR"
    throw err
  }
  cachedCreds.accessToken = data.access_token
  cachedCreds.expiresAt = Date.now() + Number(data.expires_in || 3600) * 1000
  return cachedCreds.accessToken
}

async function gcalFetch(path, { method = "GET", body } = {}) {
  const token = await getAccessToken()
  const res = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Calendar HTTP ${res.status}`)
    err.code = "CALENDAR_HTTP_ERROR"
    err.status = res.status
    throw err
  }
  return data
}

function spParts(date) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
  return Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]))
}

function isWeekdaySp(date) {
  const wd = spParts(date).weekday
  return !["Sat", "Sun"].includes(wd)
}

/** Constrói Date a partir de Y-M-D H:M em America/Sao_Paulo (BRT fixo -03). */
function spLocalToDate(y, m, d, hour, minute = 0) {
  return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hour) + 3, Number(minute), 0))
}

function addDaysSp(y, m, d, days) {
  const base = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d) + days))
  return {
    year: base.getUTCFullYear(),
    month: String(base.getUTCMonth() + 1).padStart(2, "0"),
    day: String(base.getUTCDate()).padStart(2, "0"),
  }
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd
}

async function listBusy(timeMin, timeMax) {
  const data = await gcalFetch("/freeBusy", {
    method: "POST",
    body: {
      timeMin: new Date(timeMin).toISOString(),
      timeMax: new Date(timeMax).toISOString(),
      timeZone: TIME_ZONE,
      items: [{ id: calendarId() }],
    },
  })
  const busy = data?.calendars?.[calendarId()]?.busy || []
  return busy.map((b) => ({ start: new Date(b.start), end: new Date(b.end) }))
}

async function loadDbHolds(prisma, timeMin, timeMax) {
  if (!prisma?.crmAiSdrSlotHold) return []
  const rows = await prisma.crmAiSdrSlotHold.findMany({
    where: {
      expiresAt: { gt: new Date() },
      startAt: { lt: timeMax },
      endAt: { gt: timeMin },
    },
  })
  return rows.map((r) => ({ start: r.startAt, end: r.endAt, holdId: r.id, conversationId: r.conversationId }))
}

/**
 * Oferece até 2 horários livres (hoje/amanhã, seg–sex 09–19, 30 min).
 */
async function offerFreeSlots(prisma, { count = 2, allowOutsideWindow = false } = {}) {
  if (prisma) setCalendarPrisma(prisma)
  const now = new Date()
  const parts = spParts(now)
  const candidates = []
  for (let dayOffset = 0; dayOffset < 5 && candidates.length < count * 4; dayOffset += 1) {
    const day = addDaysSp(parts.year, parts.month, parts.day, dayOffset)
    const probe = spLocalToDate(day.year, day.month, day.day, 12, 0)
    if (!isWeekdaySp(probe) && !allowOutsideWindow) continue
    for (let hour = WORK_START; hour < WORK_END; hour += 1) {
      for (const minute of [0, 30]) {
        if (hour === WORK_END - 0 && minute > 0) continue
        if (hour * 60 + minute + SLOT_MINUTES > WORK_END * 60) continue
        const start = spLocalToDate(day.year, day.month, day.day, hour, minute)
        const end = new Date(start.getTime() + SLOT_MINUTES * 60 * 1000)
        if (start <= now) continue
        candidates.push({ start, end })
      }
    }
  }

  if (!candidates.length) return { ok: false, error: "Sem horários na janela.", slots: [], calendarConfigured: false }

  const calOk = await calendarConfigured()
  // Sem Google conectado: NÃO inventar horário.
  if (!calOk) {
    return {
      ok: false,
      error: "Google Calendar não conectado — avise o Leo, não sugira horário.",
      calendarConfigured: false,
      slots: [],
      escalateLeo: true,
    }
  }

  const rangeMin = candidates[0].start
  const rangeMax = candidates[candidates.length - 1].end
  let busy = []
  busy = await listBusy(rangeMin, rangeMax)
  const holds = await loadDbHolds(prisma, rangeMin, rangeMax)
  const blocked = [...busy, ...holds]

  const free = candidates.filter((c) => !blocked.some((b) => overlaps(c.start, c.end, b.start, b.end)))
  const picked = free.slice(0, count)

  const holdsCreated = []
  for (const slot of picked) {
    if (!prisma?.crmAiSdrSlotHold) continue
    const hold = await prisma.crmAiSdrSlotHold.create({
      data: {
        startAt: slot.start,
        endAt: slot.end,
        expiresAt: new Date(Date.now() + HOLD_MS),
        status: "provisional",
      },
    })
    holdsCreated.push(hold)
    slot.holdId = hold.id
  }

  return {
    ok: true,
    calendarConfigured: calOk,
    slots: picked.map((s) => ({
      startAt: s.start.toISOString(),
      endAt: s.end.toISOString(),
      holdId: s.holdId || null,
      labelSp: formatSlotLabel(s.start),
    })),
  }
}

function formatSlotLabel(date) {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIME_ZONE,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date)
}

async function createCallEvent({ title, startAt, endAt, description, attendeeEmail, prisma }) {
  if (prisma) setCalendarPrisma(prisma)
  const start = new Date(startAt)
  const end = new Date(endAt || start.getTime() + SLOT_MINUTES * 60 * 1000)
  const body = {
    summary: title,
    description: description || "",
    start: { dateTime: start.toISOString(), timeZone: TIME_ZONE },
    end: { dateTime: end.toISOString(), timeZone: TIME_ZONE },
    reminders: {
      useDefault: false,
      overrides: [
        { method: "popup", minutes: 30 },
        { method: "popup", minutes: 10 },
        { method: "email", minutes: 30 },
      ],
    },
    conferenceData: {
      createRequest: {
        requestId: `vesto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    },
  }
  if (attendeeEmail) {
    body.attendees = [{ email: attendeeEmail }]
  }
  const data = await gcalFetch(
    `/calendars/${encodeURIComponent(calendarId())}/events?conferenceDataVersion=1`,
    { method: "POST", body },
  )
  const meet =
    data?.hangoutLink ||
    data?.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ||
    null
  return {
    eventId: data.id,
    htmlLink: data.htmlLink,
    meetLink: meet,
    startAt: data.start?.dateTime,
    endAt: data.end?.dateTime,
  }
}

async function moveCallEvent(eventId, { startAt, endAt, prisma }) {
  if (prisma) setCalendarPrisma(prisma)
  const start = new Date(startAt)
  const end = new Date(endAt || start.getTime() + SLOT_MINUTES * 60 * 1000)
  const existing = await gcalFetch(`/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(eventId)}`)
  const body = {
    ...existing,
    start: { dateTime: start.toISOString(), timeZone: TIME_ZONE },
    end: { dateTime: end.toISOString(), timeZone: TIME_ZONE },
  }
  const data = await gcalFetch(
    `/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(eventId)}?conferenceDataVersion=1`,
    { method: "PUT", body },
  )
  const meet =
    data?.hangoutLink ||
    data?.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ||
    null
  return {
    eventId: data.id,
    htmlLink: data.htmlLink,
    meetLink: meet,
    startAt: data.start?.dateTime,
    endAt: data.end?.dateTime,
  }
}

async function deleteCallEvent(eventId, { prisma } = {}) {
  if (prisma) setCalendarPrisma(prisma)
  if (!eventId) return { ok: true }
  const token = await getAccessToken()
  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId())}/events/${encodeURIComponent(eventId)}`,
    { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
  )
  if (res.status !== 204 && res.status !== 200 && res.status !== 410) {
    const data = await res.json().catch(() => null)
    const err = new Error(data?.error?.message || `Calendar delete HTTP ${res.status}`)
    err.code = "CALENDAR_HTTP_ERROR"
    throw err
  }
  return { ok: true }
}

async function bindHoldToConversation(prisma, holdId, conversationId) {
  if (!holdId || !prisma?.crmAiSdrSlotHold) return
  await prisma.crmAiSdrSlotHold.updateMany({
    where: { id: holdId },
    data: { conversationId, status: "bound" },
  })
}

async function releaseHold(prisma, holdId) {
  if (!holdId || !prisma?.crmAiSdrSlotHold) return
  await prisma.crmAiSdrSlotHold.updateMany({
    where: { id: holdId },
    data: { status: "released", expiresAt: new Date() },
  })
}

module.exports = {
  TIME_ZONE,
  SLOT_MINUTES,
  setCalendarPrisma,
  calendarConfigured,
  calendarConfiguredSync,
  offerFreeSlots,
  createCallEvent,
  moveCallEvent,
  deleteCallEvent,
  bindHoldToConversation,
  releaseHold,
  formatSlotLabel,
}

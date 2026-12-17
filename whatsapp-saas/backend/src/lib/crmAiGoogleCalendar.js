/**
 * Google Calendar (vestocooficial@gmail.com) — freebusy, hold, create/move com Meet.
 * CLIENT_ID/SECRET: Railway env.
 * Refresh token: banco cifrado (OrganizationGoogleCalendar). Fallback legado: GOOGLE_CALENDAR_REFRESH_TOKEN.
 */

const TIME_ZONE = "America/Sao_Paulo"
const SLOT_MINUTES = 30
/** Agenda em vigor (painel: Agenda). SLOT_MINUTES / 3 dias / 60 min / 2 horários são o padrão. */
function agendaCfg() {
  let st = {}
  try {
    st = require("./crmAiSdrSettings").get()
  } catch {
    st = {}
  }
  const n = (k, d) => (Number.isFinite(Number(st[k])) && Number(st[k]) > 0 ? Number(st[k]) : d)
  return {
    slot: n("agenda.duracaoMin", SLOT_MINUTES),
    days: n("agenda.diasUteis", 3),
    buffer: n("agenda.antecedenciaMin", 60),
    count: n("agenda.qtdHorarios", 2),
  }
}
const HOLD_MS = 2 * 60 * 60 * 1000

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
  // Carrega antes a agenda certa: sem isto, a 1ª consulta após reiniciar podia perguntar por outra agenda e achar tudo livre.
  await getAccessToken()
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

async function loadDbHolds(prisma, timeMin, timeMax, { excludeConversationId = null } = {}) {
  if (!prisma?.crmAiSdrSlotHold) return []
  const rows = await prisma.crmAiSdrSlotHold.findMany({
    where: {
      expiresAt: { gt: new Date() },
      startAt: { lt: timeMax },
      endAt: { gt: timeMin },
      ...(excludeConversationId
        ? { NOT: { conversationId: excludeConversationId, status: "provisional" } }
        : {}),
    },
  })
  return rows.map((r) => ({ start: r.startAt, end: r.endAt, holdId: r.id, conversationId: r.conversationId }))
}

/**
 * Agenda do Leo (America/Sao_Paulo): seg–sex 08–20, sáb 08–12, domingo fechado.
 * Preferência: seg–sex 10–16, sáb 10–12. Slots de 30 min.
 */
function dayWindow(weekday, allowOutsideWindow) {
  // Padrão: seg–sex 08–20 (pref. 10–16), sáb 08–12 (pref. 10–12), dom fechado. Editável no painel do SDR.
  return require("./crmAiSdrSettings").agendaWindow(weekday, allowOutsideWindow)
}

/** Candidatos (a partir de agora + buffer) nos próximos N dias úteis (ou corridos se allowOutsideWindow). */
function buildCandidates({ businessDays = agendaCfg().days, allowOutsideWindow = false, bufferMinutes = agendaCfg().buffer, now = new Date(), maxDays = 14 } = {}) {
  const SLOT_MINUTES = agendaCfg().slot
  const parts = spParts(now)
  const minStart = new Date(now.getTime() + bufferMinutes * 60 * 1000)
  const candidates = []
  let counted = 0
  for (let dayOffset = 0; dayOffset < maxDays && counted < businessDays; dayOffset += 1) {
    const day = addDaysSp(parts.year, parts.month, parts.day, dayOffset)
    const probe = spLocalToDate(day.year, day.month, day.day, 12, 0)
    const weekday = spParts(probe).weekday
    const win = dayWindow(weekday, allowOutsideWindow)
    if (!win) continue
    const isBusiness = !["Sat", "Sun"].includes(weekday)
    let added = 0
    for (let mins = win.open * 60; mins + SLOT_MINUTES <= win.close * 60; mins += SLOT_MINUTES) {
      const start = spLocalToDate(day.year, day.month, day.day, Math.floor(mins / 60), mins % 60)
      if (start < minStart) continue
      const end = new Date(start.getTime() + agendaCfg().slot * 60 * 1000)
      const preferred = mins >= win.prefOpen * 60 && mins + SLOT_MINUTES <= win.prefClose * 60
      candidates.push({ start, end, preferred, dayKey: `${day.year}-${day.month}-${day.day}` })
      added += 1
    }
    if (isBusiness && added > 0) counted += 1
  }
  return candidates
}

async function freeCandidates(prisma, opts) {
  const candidates = buildCandidates(opts)
  if (!candidates.length) return { candidates: [], free: [] }
  const rangeMin = candidates[0].start
  const rangeMax = candidates[candidates.length - 1].end
  const busy = await listBusy(rangeMin, rangeMax)
  const holds = await loadDbHolds(prisma, rangeMin, rangeMax, { excludeConversationId: opts?.conversationId || null })
  const blocked = [...busy, ...holds]
  const free = candidates.filter((c) => !blocked.some((b) => overlaps(c.start, c.end, b.start, b.end)))
  return { candidates, free, busy }
}

/** Holds provisórios ainda válidos desta conversa (ofertas ativas). */
async function activeOffersForConversation(prisma, conversationId) {
  if (!conversationId || !prisma?.crmAiSdrSlotHold) return []
  const rows = await prisma.crmAiSdrSlotHold.findMany({
    where: {
      conversationId,
      status: "provisional",
      expiresAt: { gt: new Date() },
      startAt: { gt: new Date(Date.now() + 15 * 60 * 1000) },
    },
    orderBy: { startAt: "asc" },
  })
  return rows.map((r) =>
    slotOut({ start: r.startAt, end: r.endAt, holdId: r.id, preferred: true }),
  )
}

async function releaseConversationHolds(prisma, conversationId, { exceptHoldId = null } = {}) {
  if (!conversationId || !prisma?.crmAiSdrSlotHold) return
  await prisma.crmAiSdrSlotHold.updateMany({
    where: {
      conversationId,
      status: "provisional",
      ...(exceptHoldId ? { id: { not: exceptHoldId } } : {}),
    },
    data: { status: "released", expiresAt: new Date() },
  })
}

/** Escolhe `count` slots: preferidos primeiro, em dias diferentes quando possível. */
function pickSlots(free, count) {
  const pool = free.filter((c) => c.preferred)
  const rest = free.filter((c) => !c.preferred)
  const picked = []
  for (const c of pool) {
    if (picked.length >= count) break
    if (!picked.some((p) => p.dayKey === c.dayKey)) picked.push(c)
  }
  for (const c of [...pool, ...rest]) {
    if (picked.length >= count) break
    if (picked.includes(c)) continue
    if (picked.some((p) => Math.abs(p.start - c.start) < 2 * 60 * 60 * 1000)) continue
    picked.push(c)
  }
  return picked.sort((a, b) => a.start - b.start)
}

function slotOut(s) {
  const labelSp = formatSlotLabel(s.start)
  return {
    startAt: s.start.toISOString(),
    endAt: s.end.toISOString(),
    holdId: s.holdId || null,
    labelSp,
    label: labelSp,
    preferred: Boolean(s.preferred),
  }
}

/** Lista todos os horários livres dos próximos N dias úteis (sem criar hold). */
async function listFreeSlots(prisma, { businessDays = agendaCfg().days, allowOutsideWindow = false } = {}) {
  if (prisma) setCalendarPrisma(prisma)
  if (!(await calendarConfigured())) return { ok: false, calendarConfigured: false, slots: [] }
  const { free } = await freeCandidates(prisma, { businessDays, allowOutsideWindow })
  return { ok: true, calendarConfigured: true, slots: free.map(slotOut) }
}

/**
 * Oferece até `count` horários livres reais (preferência 10–16) com reserva provisória de 2h.
 */
async function offerFreeSlots(
  prisma,
  { count = agendaCfg().count, allowOutsideWindow = false, businessDays = agendaCfg().days, conversationId = null, forceNew = false } = {},
) {
  if (prisma) setCalendarPrisma(prisma)
  if (!buildCandidates({ businessDays, allowOutsideWindow }).length) {
    return { ok: false, error: "Sem horários na janela.", slots: [], calendarConfigured: false }
  }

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

  // Já ofereci horários a esta conversa e continuam livres? Devolve os MESMOS (idempotente).
  if (conversationId && !forceNew) {
    const existing = await activeOffersForConversation(prisma, conversationId)
    if (existing.length >= count) {
      const { busy } = await freeCandidates(prisma, { businessDays, allowOutsideWindow, conversationId })
      const stillFree = existing.filter(
        (s) => !busy.some((b) => overlaps(new Date(s.startAt), new Date(s.endAt), b.start, b.end)),
      )
      if (stillFree.length >= count) return { ok: true, calendarConfigured: calOk, reused: true, slots: stillFree.slice(0, count) }
    }
    await releaseConversationHolds(prisma, conversationId)
  }

  const { free } = await freeCandidates(prisma, { businessDays, allowOutsideWindow, conversationId })
  const picked = pickSlots(free, count)

  for (const slot of picked) {
    if (!prisma?.crmAiSdrSlotHold) continue
    const hold = await prisma.crmAiSdrSlotHold.create({
      data: {
        conversationId: conversationId || null,
        startAt: slot.start,
        endAt: slot.end,
        expiresAt: new Date(Date.now() + HOLD_MS),
        status: "provisional",
      },
    })
    slot.holdId = hold.id
  }

  return {
    ok: true,
    calendarConfigured: calOk,
    slots: picked.map(slotOut),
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
  const end = new Date(endAt || start.getTime() + agendaCfg().slot * 60 * 1000)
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

const PERIODS = { manha: [0, 12], tarde: [13, 18], noite: [18, 24] }
const MAX_REQUEST_DAYS = 45

/** Pedido do lead ("sexta às 17h", "de tarde"): { dia: AAAA-MM-DD, hora: HH:MM, periodo } → normalizado. */
function readSlotRequest({ dia, hora, periodo } = {}) {
  const d = String(dia || "").trim().match(/^\d{4}-\d{2}-\d{2}/)
  const h = String(hora || "").trim().match(/^(\d{1,2})(?:[:h](\d{2})?)?/i)
  const p = String(periodo || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim()
  const mins = h && Number(h[1]) < 24 && Number(h[2] || 0) < 60 ? Number(h[1]) * 60 + Number(h[2] || 0) : null
  return { day: d ? d[0] : null, mins, period: PERIODS[p] ? p : null }
}

const slotMins = (c) => {
  const p = spParts(c.start)
  return (Number(p.hour) % 24) * 60 + Number(p.minute)
}

/** Candidatos que atendem o pedido, dentro da agenda aberta. */
function requestCandidates(req, now = new Date()) {
  const wide = Boolean(req.day)
  const all = buildCandidates({ now, ...(wide ? { businessDays: Infinity, maxDays: MAX_REQUEST_DAYS } : {}) })
  return all.filter((c) => {
    if (req.day && c.dayKey !== req.day) return false
    if (!req.period || req.mins != null) return true
    const [from, to] = PERIODS[req.period]
    return slotMins(c) >= from * 60 && slotMins(c) < to * 60
  })
}

/** O horário pedido cai fora da agenda aberta (ex.: 21h, domingo)? */
function requestOutsideAgenda({ day, mins, period }) {
  const weekday = day ? spParts(new Date(`${day}T12:00:00-03:00`)).weekday : "Mon"
  const win = dayWindow(weekday, false)
  if (!win) return true
  if (mins != null) return mins < win.open * 60 || mins + agendaCfg().slot > win.close * 60
  if (period) return PERIODS[period][0] * 60 + agendaCfg().slot > win.close * 60
  return false
}

/**
 * Horários para o que o lead pediu. Horário exato livre → só ele (exact); ocupado → os livres mais próximos.
 * Entre os livres, a preferência do Leo continua vindo primeiro.
 */
async function offerRequestedSlots(prisma, { request, count = agendaCfg().count, conversationId = null, now = new Date() }) {
  if (prisma) setCalendarPrisma(prisma)
  if (!(await calendarConfigured())) return { ok: false, calendarConfigured: false, slots: [], escalateLeo: true }
  if (requestOutsideAgenda(request)) return { ok: false, calendarConfigured: true, foraDaAgenda: true, slots: [] }
  const candidates = requestCandidates(request, now)
  let free = []
  if (candidates.length) {
    const min = candidates[0].start
    const max = candidates[candidates.length - 1].end
    const blocked = [...(await listBusy(min, max)), ...(await loadDbHolds(prisma, min, max, { excludeConversationId: conversationId }))]
    free = candidates.filter((c) => !blocked.some((b) => overlaps(c.start, c.end, b.start, b.end)))
  }
  if (!free.length) return { ok: false, calendarConfigured: true, semHorario: true, slots: [] }
  let picked
  let exact = false
  if (request.mins != null) {
    const same = free.filter((c) => slotMins(c) === request.mins)
    exact = same.length > 0
    picked = exact
      ? same.slice(0, request.day ? 1 : count)
      : [...free].sort((a, b) => Math.abs(slotMins(a) - request.mins) - Math.abs(slotMins(b) - request.mins) || a.start - b.start).slice(0, count)
    picked.sort((a, b) => a.start - b.start)
  } else {
    picked = pickSlots(free, count)
  }
  if (conversationId) await releaseConversationHolds(prisma, conversationId)
  for (const slot of picked) {
    if (!prisma?.crmAiSdrSlotHold) continue
    const hold = await prisma.crmAiSdrSlotHold.create({
      data: { conversationId, startAt: slot.start, endAt: slot.end, expiresAt: new Date(Date.now() + HOLD_MS), status: "provisional" },
    })
    slot.holdId = hold.id
  }
  return { ok: true, calendarConfigured: true, exact, slots: picked.map(slotOut) }
}

/** Antes de criar/mover a call: por que este horário não pode ser marcado, ou null. */
async function slotProblem(prisma, { startAt, endAt, conversationId = null, now = new Date() }) {
  if (prisma) setCalendarPrisma(prisma)
  const start = new Date(startAt)
  if (Number.isNaN(start.getTime())) return "data_invalida"
  if (start <= now) return "passado"
  const end = new Date(endAt || start.getTime() + agendaCfg().slot * 60 * 1000)
  const p = spParts(start)
  if (requestOutsideAgenda({ day: `${p.year}-${p.month}-${p.day}`, mins: slotMins({ start }) })) return "fora_da_agenda"
  const blocked = [...(await listBusy(start, end)), ...(await loadDbHolds(prisma, start, end, { excludeConversationId: conversationId }))]
  return blocked.some((b) => overlaps(start, end, b.start, b.end)) ? "ocupado" : null
}

async function moveCallEvent(eventId, { startAt, endAt, prisma }) {
  if (prisma) setCalendarPrisma(prisma)
  const start = new Date(startAt)
  const end = new Date(endAt || start.getTime() + agendaCfg().slot * 60 * 1000)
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
  listFreeSlots,
  activeOffersForConversation,
  releaseConversationHolds,
  createCallEvent,
  moveCallEvent,
  deleteCallEvent,
  bindHoldToConversation,
  releaseHold,
  formatSlotLabel,
  buildCandidates,
  readSlotRequest,
  requestCandidates,
  requestOutsideAgenda,
  offerRequestedSlots,
  slotProblem,
  pickSlots,
}

/* Lista eventos dos próximos 4 dias (título + início + meet) e opcionalmente apaga os de teste (DELETE_TEST=1). */
const cal = require("../src/lib/crmAiGoogleCalendar")
async function main() {
  const tok = await (async () => {
    const body = new URLSearchParams({
      client_id: process.env.GOOGLE_CALENDAR_CLIENT_ID,
      client_secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET,
      refresh_token: process.env.GOOGLE_CALENDAR_REFRESH_TOKEN,
      grant_type: "refresh_token",
    })
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body })
    return (await r.json()).access_token
  })()
  const min = new Date().toISOString()
  const max = new Date(Date.now() + 4 * 86400000).toISOString()
  const r = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${min}&timeMax=${max}&singleEvents=true&orderBy=startTime`,
    { headers: { authorization: `Bearer ${tok}` } },
  )
  const d = await r.json()
  console.log("calendário:", d.summary)
  for (const e of d.items || []) {
    console.log("-", e.id.slice(0, 6), "|", e.summary, "|", e.start?.dateTime, "|", e.hangoutLink || "")
    const ids = String(process.env.DELETE_IDS || "").split(",").filter(Boolean)
    if (ids.some((p) => e.id.startsWith(p))) {
      await cal.deleteCallEvent(e.id)
      console.log("   apagado")
    }
  }
}
main().catch((e) => console.error(e.message))

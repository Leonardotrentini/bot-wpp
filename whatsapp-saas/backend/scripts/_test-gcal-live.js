/* Teste real da agenda: slots dos próximos 3 dias úteis + evento de teste com Meet (apagado ao final). */
const cal = require("../src/lib/crmAiGoogleCalendar")

async function main() {
  console.log("configured:", await cal.calendarConfigured())
  const all = await cal.listFreeSlots(null, { businessDays: 3 })
  const byDay = {}
  for (const s of all.slots) {
    const d = s.labelSp.split(",")[0].split(" ").slice(0, 2).join(" ")
    const day = new Intl.DateTimeFormat("pt-BR", { timeZone: cal.TIME_ZONE, weekday: "short", day: "2-digit", month: "2-digit" }).format(new Date(s.startAt))
    const hm = new Intl.DateTimeFormat("pt-BR", { timeZone: cal.TIME_ZONE, hour: "2-digit", minute: "2-digit" }).format(new Date(s.startAt))
    ;(byDay[day] = byDay[day] || []).push(hm + (s.preferred ? "*" : ""))
    void d
  }
  console.log("LIVRES (* = preferência 10–16):")
  for (const [d, arr] of Object.entries(byDay)) console.log(" ", d, "→", arr.join(" "))
  const offer = await cal.offerFreeSlots(null, { count: 2 })
  console.log("OFERTA (2):", offer.slots.map((s) => s.labelSp).join(" | "))

  // evento de teste: daqui 2 dias às 10h (BRT)
  const now = new Date()
  const p = cal.TIME_ZONE
  const sp = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: p, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((x) => [x.type, x.value]))
  const base = new Date(Date.UTC(+sp.year, +sp.month - 1, +sp.day + 2, 13, 0, 0)) // 10h BRT = 13h UTC
  const ev = await cal.createCallEvent({
    title: "TESTE SDR — apagar",
    startAt: base,
    endAt: new Date(base.getTime() + 30 * 60 * 1000),
    description: "Teste automático — pode apagar",
  })
  console.log("EVENTO:", ev.eventId ? "criado" : "falhou", "| início:", ev.startAt, "| Meet:", ev.meetLink)
  await cal.deleteCallEvent(ev.eventId)
  console.log("EVENTO apagado")
}
main().catch((e) => {
  console.error("ERRO:", e.code, e.message)
  process.exit(1)
})

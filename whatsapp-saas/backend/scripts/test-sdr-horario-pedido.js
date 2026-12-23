/**
 * Preferência 10h–16h, mas aceita o horário que o lead sugerir se estiver livre.
 * Google Agenda FALSO (fetch trocado) e banco em memória: nada é criado de verdade.
 *
 * Uso: node scripts/test-sdr-horario-pedido.js
 */
process.env.GOOGLE_CALENDAR_CLIENT_ID = process.env.GOOGLE_CALENDAR_CLIENT_ID || "x"
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = "x"
process.env.GOOGLE_CALENDAR_REFRESH_TOKEN = "x"
process.env.GOOGLE_CALENDAR_ID = "leo@teste"
const { createDb } = require("./lib/fakePrismaSdr")

let pass = 0
let fail = 0
const ok = (cond, label) => {
  if (cond) pass += 1
  else fail += 1
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`)
}

let busy = []
const created = []
global.fetch = async (url, opts = {}) => {
  const json = (data) => ({ ok: true, status: 200, json: async () => data })
  if (/oauth2/.test(url)) return json({ access_token: "t", expires_in: 3600 })
  const body = opts.body ? JSON.parse(opts.body) : null
  // Só a agenda certa tem os compromissos (como no Google).
  if (/freeBusy/.test(url)) return json({ calendars: Object.fromEntries(body.items.map((i) => [i.id, { busy: i.id === "leo@teste" ? busy : [] }])) })
  if (/events/.test(url) && opts.method === "POST") {
    created.push(body)
    return json({ id: `ev${created.length}`, hangoutLink: "https://meet.google.com/abc-defg-hij", start: body.start, end: body.end })
  }
  throw new Error(`rota inesperada ${url}`)
}

const tools = require("../src/lib/crmAiSdrTools")
const VESTO = "cmwehh3490rbpmt01rfyypirl"
const DAY = 86400e3
const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(d)
const wd = (d) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(d)
const hour = (iso) => Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }).format(new Date(iso)))
const nextDay = (test, from = 1) => {
  for (let i = from; ; i++) if (test(wd(new Date(Date.now() + i * DAY)))) return ymd(new Date(Date.now() + i * DAY))
}
const util = nextDay((w) => !["Sat", "Sun"].includes(w))
const longe = nextDay((w) => w === "Wed", 15)
const at = (d, h) => new Date(`${d}T${h}:00-03:00`)

function setup() {
  const db = createDb()
  db.t("crmContact").push({ id: "ct", userId: VESTO, phone: "5545999049134", name: "Lead Teste", customFields: {}, notes: "" })
  db.t("crmConversation").push({ id: "c", userId: VESTO, contactId: "ct", remoteJid: "5545999049134@s.whatsapp.net" })
  created.length = 0
  busy = []
  const call = async (toolName, args) =>
    tools.executeSdrTool({ prisma: db.prisma, io: null }, { conversation: await db.prisma.crmConversation.findUnique({ where: { id: "c" } }), toolName, args })
  return { db, call }
}

async function main() {
  let t = setup()
  // 1ª consulta do processo: já precisa ler a agenda certa
  busy = [{ start: at(util, "17:00"), end: at(util, "17:30") }]
  let r = await t.call("horarios_livres", { dia: util, hora: "17:00" })
  ok(r.ok && !r.exact && r.slots.every((s) => new Date(s.startAt).getTime() !== at(util, "17:00").getTime()), "17h ocupado: oferece outro, nunca o ocupado")
  ok(r.slots.length === 2 && r.slots.every((s) => [16, 17].includes(hour(s.startAt))), `oferece os mais próximos (${r.slots.map((s) => s.labelSp).join(" | ")})`)

  t = setup()
  r = await t.call("horarios_livres", {})
  ok(r.ok && r.slots.length === 2 && r.slots.every((s) => hour(s.startAt) >= 10 && hour(s.startAt) < 16), `sem pedido: entre 10h e 16h (${r.slots.map((s) => s.labelSp).join(" | ")})`)

  r = await t.call("horarios_livres", { periodo: "tarde" })
  ok(r.ok && r.slots.every((s) => hour(s.startAt) >= 13 && hour(s.startAt) < 16), `"de tarde": tarde, ainda antes das 16h (${r.slots.map((s) => s.labelSp).join(" | ")})`)

  r = await t.call("horarios_livres", { dia: util, hora: "17:00" })
  ok(r.ok && r.exact && r.slots.length === 1 && hour(r.slots[0].startAt) === 17, "lead sugeriu 17h e está livre: aceita")
  let ev = await t.call("criar_evento_call", { ...r.slots[0], leadName: "Lead" })
  ok(ev.ok && created.length === 1 && new Date(created[0].start.dateTime).getTime() === at(util, "17:00").getTime(), "a call das 17h entra na agenda")

  t = setup()
  r = await t.call("horarios_livres", { dia: longe, hora: "9h" })
  ok(r.ok && r.exact && hour(r.slots[0].startAt) === 9, "dia mais distante também é aceito")

  r = await t.call("horarios_livres", { dia: util, hora: "21:00" })
  ok(!r.ok && r.foraDaAgenda && /avisar_leo/.test(r.error), "21h: não confirma, pergunta ao Leo")
  r = await t.call("horarios_livres", { dia: nextDay((w) => w === "Sun") })
  ok(!r.ok && r.foraDaAgenda, "domingo: não confirma, pergunta ao Leo")

  busy = [{ start: at(util, "08:00"), end: at(util, "20:00") }]
  r = await t.call("horarios_livres", { dia: util, periodo: "tarde" })
  ok(!r.ok && r.semHorario, "dia bloqueado na agenda: não oferece")
  ev = await t.call("criar_evento_call", { startAt: at(util, "15:00").toISOString(), leadName: "Lead" })
  ok(!ev.ok && created.length === 0 && /ocupado/.test(ev.error), "dia bloqueado: a call não é criada nem se o modelo insistir")
  ev = await t.call("remarcar_evento_call", { eventId: "ev1", startAt: at(util, "15:00").toISOString() })
  ok(!ev.ok && /ocupado/.test(ev.error), "remarcar para horário ocupado também é recusado")

  console.log(`\n${pass} passaram, ${fail} falharam`)
  process.exit(fail ? 1 : 0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

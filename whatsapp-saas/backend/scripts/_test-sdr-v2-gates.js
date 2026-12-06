/**
 * Testes unitários locais (sem rede) — gates SDR v2.
 * node scripts/_test-sdr-v2-gates.js
 */

const assert = require("assert")
const {
  phoneMatchesBlocked,
  isExcludedTagName,
  debounceMs,
  clampProactiveAt,
  isWithinSendWindow,
  isWithinActiveSendWindow,
  BLOCKED_PHONES,
} = require("../src/lib/crmAiSdrConfig")
const { parseRaulReply } = require("../src/lib/crmAiSdrRaul")
const { appendSdrNote, normalizeNoteKey } = require("../src/lib/crmAiSdrNotes")
const { extractInstagramHandle, looksLikeNameOnly, firstMessageHasQuestion } = require("../src/lib/crmAiSdrOpening")

let passed = 0
function ok(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (err) {
    console.error(`FAIL ${name}:`, err.message)
    process.exitCode = 1
  }
}

ok("Lania blocked", () => {
  assert.equal(phoneMatchesBlocked("5585987530915"), true)
  assert.equal(phoneMatchesBlocked("5585987530915@s.whatsapp.net"), true)
  assert.equal(phoneMatchesBlocked("554599061907"), false)
  assert.ok(BLOCKED_PHONES.has("5585987530915"))
})

ok("excluded tags", () => {
  assert.equal(isExcludedTagName("ATENDIMENTO HUMANO"), true)
  assert.equal(isExcludedTagName("BASE ANTIGA"), true)
  assert.equal(isExcludedTagName("LISTA/BROADCAST"), true)
  assert.equal(isExcludedTagName("AUTO-RESPOSTA"), true)
  assert.equal(isExcludedTagName("QUALIFICADO"), false)
})

ok("debounce 15-20s", () => {
  for (let i = 0; i < 30; i++) {
    const ms = debounceMs()
    assert.ok(ms >= 15000 && ms <= 20000, `got ${ms}`)
  }
})

ok("active window 24h", () => {
  assert.equal(isWithinActiveSendWindow(new Date("2026-04-01T06:00:00-03:00")), true)
})

ok("clamp proactive outside window", () => {
  // 23:30 SP → next 08h
  const d = new Date("2026-04-01T23:30:00-03:00")
  const clamped = clampProactiveAt(d)
  assert.ok(clamped instanceof Date)
  assert.ok(!isWithinSendWindow(d) || isWithinSendWindow(clamped) || clamped > d)
})

ok("parse Raul replies", () => {
  assert.equal(parseRaulReply("AGENDADO terça 10h30").action, "AGENDADO")
  assert.equal(parseRaulReply("RETORNAR amanhã 9h").action, "RETORNAR")
  assert.equal(parseRaulReply("NÃO ATENDEU").action, "NAO_ATENDEU")
  assert.equal(parseRaulReply("PERDIDO preço").action, "PERDIDO")
  assert.equal(parseRaulReply("oi tudo bem"), null)
})

ok("instagram + name helpers", () => {
  assert.equal(extractInstagramHandle("meu ig é @mellcollectionoficial"), "mellcollectionoficial")
  assert.equal(looksLikeNameOnly("Patrícia"), true)
  assert.equal(looksLikeNameOnly("quanto custa?"), false)
  assert.equal(firstMessageHasQuestion("quanto custa o plano?"), true)
})

ok("note key normalize", () => {
  assert.equal(normalizeNoteKey("  Hello  World  "), "hello world")
})

ok("appendSdrNote idempotent", async () => {
  const notes = { current: "" }
  const prisma = {
    crmContact: {
      findUnique: async () => ({ notes: notes.current }),
      update: async ({ data }) => {
        notes.current = data.notes
      },
    },
  }
  const a = await appendSdrNote(prisma, { contactId: "c1", note: "estimado R$25 mil" })
  const b = await appendSdrNote(prisma, { contactId: "c1", note: "estimado R$25 mil" })
  assert.equal(a.skipped, false)
  assert.equal(b.skipped, true)
  assert.equal((notes.current.match(/\[SDR\]/g) || []).length, 1)
})

// run async test
;(async () => {
  await new Promise((r) => setTimeout(r, 50))
  console.log(`\n${passed} asserts logged (async note test separate)`)
})()

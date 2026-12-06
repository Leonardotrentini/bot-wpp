/**
 * Notas [SDR] idempotentes — não duplica o mesmo texto.
 */

function normalizeNoteKey(note) {
  return String(note || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .slice(0, 400)
}

async function appendSdrNote(prisma, { contactId, note, force = false }) {
  const text = String(note || "").trim()
  if (!contactId || !text) return { ok: false, skipped: true, reason: "empty" }

  const contact = await prisma.crmContact.findUnique({
    where: { id: contactId },
    select: { notes: true },
  })
  const prev = String(contact?.notes || "")
  const key = normalizeNoteKey(text)
  const existingLines = prev
    .split(/\n+/)
    .map((l) => l.replace(/^\[SDR\]\s*/i, "").trim())
    .filter(Boolean)
  if (!force && existingLines.some((l) => normalizeNoteKey(l) === key || normalizeNoteKey(l).includes(key))) {
    return { ok: true, skipped: true, reason: "duplicate" }
  }

  const line = `[SDR] ${text}`
  const next = prev ? `${prev}\n${line}` : line
  await prisma.crmContact.update({
    where: { id: contactId },
    data: { notes: next.slice(0, 8000) },
  })
  return { ok: true, skipped: false }
}

module.exports = { appendSdrNote, normalizeNoteKey }

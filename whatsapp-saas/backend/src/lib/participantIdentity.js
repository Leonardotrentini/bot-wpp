/** Utilitários para JID/LID do WhatsApp e exibição de nome/telefone. */

function jidDomain(jid) {
  const s = String(jid || "")
  const at = s.indexOf("@")
  return at >= 0 ? s.slice(at + 1).toLowerCase() : ""
}

function jidUserPart(jid) {
  return String(jid || "").split("@")[0].split(":")[0]
}

function digitsOnly(value) {
  return String(value || "").replace(/\D/g, "")
}

function isLikelyPhoneDigits(digits) {
  if (!digits) return false
  const len = digits.length
  if (len < 10 || len > 13) return false
  if (digits.startsWith("55") && len >= 12 && len <= 13) return true
  if (len === 10 || len === 11) return true
  return false
}

function phoneDigitsFromJid(jid) {
  const domain = jidDomain(jid)
  if (!jid || domain === "lid" || domain === "g.us" || domain.includes("broadcast")) return null
  if (domain.includes("whatsapp") || domain === "c.us") {
    const digits = jidUserPart(jid)
    return isLikelyPhoneDigits(digits) ? digits : null
  }
  return null
}

function phoneDigitsFromValue(value) {
  if (value == null || value === "") return null
  const s = String(value)
  const fromJid = phoneDigitsFromJid(s)
  if (fromJid) return fromJid
  const digits = digitsOnly(s)
  return isLikelyPhoneDigits(digits) ? digits : null
}

/**
 * Forma canônica de celular BR para o campo `phone` (com +55 e 9º dígito).
 * Não altera o remoteJid da Evolution (que muitas vezes omite o 9).
 */
function canonicalBrazilMobileDigits(value) {
  const d = digitsOnly(value)
  if (!d || !isLikelyPhoneDigits(d)) return null
  if (d.startsWith("55") && d.length === 13) return d
  if (d.startsWith("55") && d.length === 12) return d.slice(0, 4) + "9" + d.slice(4)
  if (!d.startsWith("55") && d.length === 11) return "55" + d
  if (!d.startsWith("55") && d.length === 10) return "55" + d.slice(0, 2) + "9" + d.slice(2)
  return d
}

/** Prefere a variante com 9º dígito quando as duas representam o mesmo celular. */
function preferCanonicalPhone(...candidates) {
  let best = null
  for (const raw of candidates) {
    const canon = canonicalBrazilMobileDigits(raw) || (isLikelyPhoneDigits(digitsOnly(raw)) ? digitsOnly(raw) : null)
    if (!canon) continue
    if (!best) {
      best = canon
      continue
    }
    // Mesmo sufixo de 8 dígitos → fica com a forma mais completa (13).
    if (best.slice(-8) === canon.slice(-8) && canon.length > best.length) best = canon
    else if (canon.length === 13 && best.length < 13 && phoneLookupVariants(best).includes(canon)) best = canon
  }
  return best
}

/** Variantes BR (9º dígito / +55) para achar o mesmo número em JIDs diferentes. */
function phoneLookupVariants(digits) {
  const d = digitsOnly(digits)
  const out = new Set()
  if (!d || d.length < 8) return []
  out.add(d)

  // "9 a mais na frente" (digitação errada): 9 + DDD… ou 9 + 55…
  if (d.startsWith("9") && d.length >= 11 && d.length <= 14 && !d.startsWith("55")) {
    const stripped = d.slice(1)
    if (stripped.length >= 10) out.add(stripped)
  }
  if (d.startsWith("955") && (d.length === 14 || d.length === 13)) {
    out.add(d.slice(1))
  }

  if (d.startsWith("55") && d.length === 13) {
    out.add(d.slice(0, 4) + d.slice(5))
    out.add(d.slice(2))
  } else if (d.startsWith("55") && d.length === 12) {
    out.add(d.slice(0, 4) + "9" + d.slice(4))
    out.add(d.slice(2))
  }
  if (!d.startsWith("55") && d.length === 11) {
    // DDD + 9 + 8 dígitos (como digitado da agenda/WhatsApp).
    out.add("55" + d)
    // Variante sem o 9º dígito — JID legado da Evolution muitas vezes omite o 9.
    out.add(d.slice(0, 2) + d.slice(3))
    out.add("55" + d.slice(0, 2) + d.slice(3))
  }
  if (!d.startsWith("55") && d.length === 10) {
    out.add("55" + d)
    out.add("55" + d.slice(0, 2) + "9" + d.slice(2))
  }

  // Expande 1 nível as formas derivadas (ex.: 9+local → local → 55±9).
  for (const seed of [...out]) {
    if (seed === d) continue
    if (seed.startsWith("55") && seed.length === 13) {
      out.add(seed.slice(0, 4) + seed.slice(5))
      out.add(seed.slice(2))
    } else if (seed.startsWith("55") && seed.length === 12) {
      out.add(seed.slice(0, 4) + "9" + seed.slice(4))
      out.add(seed.slice(2))
    } else if (!seed.startsWith("55") && seed.length === 11) {
      out.add("55" + seed)
      out.add(seed.slice(0, 2) + seed.slice(3))
      out.add("55" + seed.slice(0, 2) + seed.slice(3))
    } else if (!seed.startsWith("55") && seed.length === 10) {
      out.add("55" + seed)
      out.add("55" + seed.slice(0, 2) + "9" + seed.slice(2))
    }
  }

  // Sufixos para contains (agenda com/sem 55, digitação parcial).
  for (const n of [...out]) {
    if (n.length >= 11) out.add(n.slice(-11))
    if (n.length >= 10) out.add(n.slice(-10))
    if (n.length >= 9) out.add(n.slice(-9))
    if (n.length >= 8) out.add(n.slice(-8))
  }
  return [...out].filter((v) => v && v.length >= 8)
}

/**
 * Termos de busca de conversa/contato a partir do que o usuário digitou.
 * Cobre nome textual + telefone com variantes BR (com/sem 9, +55, últimos dígitos).
 */
function buildConversationSearchClauses(term) {
  const raw = String(term || "").trim()
  if (!raw) return []
  const digits = digitsOnly(raw)
  const clauses = [
    { contact: { name: { contains: raw, mode: "insensitive" } } },
    { contact: { pushName: { contains: raw, mode: "insensitive" } } },
    { lastMessagePreview: { contains: raw, mode: "insensitive" } },
  ]
  if (!digits || digits.length < 3) return clauses

  const variants = phoneLookupVariants(digits)
  const needles = [...new Set([digits, ...variants].filter((v) => v && v.length >= 3))]
  // Prioriza needles longos; limita OR para não explodir o SQL.
  const ranked = needles.sort((a, b) => b.length - a.length).slice(0, 12)
  for (const n of ranked) {
    clauses.push({ contact: { phone: { contains: n } } })
    clauses.push({ remoteJid: { contains: n } })
    clauses.push({ contact: { remoteJid: { contains: n } } })
    clauses.push({ contact: { lidJid: { contains: n } } })
  }
  const jids = ranked
    .filter((n) => n.length >= 10 && n.length <= 15)
    .flatMap((n) => [`${n}@s.whatsapp.net`, `${n}@lid`])
    .slice(0, 16)
  if (jids.length) {
    clauses.push({ remoteJid: { in: jids } })
    clauses.push({ contact: { remoteJid: { in: jids } } })
    clauses.push({ contact: { lidJid: { in: jids } } })
    clauses.push({ contact: { phone: { in: ranked.filter((n) => n.length >= 10 && n.length <= 15) } } })
  }
  return clauses
}

function formatPhoneBr(digits) {
  if (!digits) return "—"
  if (digits.length === 13 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`
  }
  if (digits.length === 12 && digits.startsWith("55")) {
    return `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 8)}-${digits.slice(8)}`
  }
  if (digits.length === 11) {
    return `+55 (${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`
  }
  if (digits.length === 10) {
    return `+55 (${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`
  }
  return `+${digits}`
}

function looksLikeInternalIdName(name, phoneDigits) {
  const n = String(name || "").trim()
  if (!n) return true
  const nd = digitsOnly(n)
  if (phoneDigits && nd === phoneDigits) return true
  if (nd.length >= 14 && !n.includes(" ")) return true
  return false
}

function displayNameFromParticipant(participant, phoneDigits) {
  const fields = [
    participant?.name,
    participant?.pushName,
    participant?.notify,
    participant?.verifiedName,
    participant?.displayName,
    participant?.contactName,
    participant?.shortName,
    participant?.profileName,
    participant?.wa_name,
  ]
  for (const f of fields) {
    const n = String(f || "").trim()
    if (!n || looksLikeInternalIdName(n, phoneDigits)) continue
    return n
  }
  return null
}

function resolvePhoneDigits(participant) {
  const candidates = [
    participant?.phoneNumber,
    participant?.phone,
    participant?.pn,
    participant?.wuid,
    participant?.id,
    participant?.jid,
    participant?.number,
  ]
  for (const c of candidates) {
    const digits = phoneDigitsFromValue(c)
    if (digits) return digits
  }
  return null
}

function mapEvolutionParticipant(participant) {
  const rawId = participant?.id || participant?.jid || participant?.number || participant
  const participantJid = String(rawId || "")
  const isLid = jidDomain(participantJid) === "lid"
  const phoneDigits = resolvePhoneDigits(participant)
  const displayName = displayNameFromParticipant(participant, phoneDigits)

  let name = displayName
  if (!name) {
    if (isLid) name = "Contato (número oculto no grupo)"
    else name = null
  }

  const phone = phoneDigits ? formatPhoneBr(phoneDigits) : "—"
  const role = participant?.admin === "superadmin" ? "superadmin" : participant?.admin ? "admin" : "membro"

  return {
    participantJid,
    name,
    phone,
    phoneDigits,
    isLid,
    role,
    status: "ativo",
    raw: participant,
  }
}

function enrichParticipantFromContact(participant, contact) {
  if (!contact) return participant
  const phoneDigits = participant.phoneDigits || resolvePhoneDigits(contact) || phoneDigitsFromJid(contact?.id || contact?.remoteJid)
  const displayName = displayNameFromParticipant(contact, phoneDigits) || participant.name
  return {
    ...participant,
    phoneDigits: phoneDigits || participant.phoneDigits,
    phone: phoneDigits ? formatPhoneBr(phoneDigits) : participant.phone,
    name: displayName && !looksLikeInternalIdName(displayName, phoneDigits) ? displayName : participant.name,
  }
}

function normalizeContactList(payload) {
  if (Array.isArray(payload)) return payload
  if (Array.isArray(payload?.contacts)) return payload.contacts
  if (Array.isArray(payload?.data)) return payload.data
  if (Array.isArray(payload?.response)) return payload.response
  return []
}

function buildContactIndex(contacts) {
  const index = new Map()
  for (const c of contacts) {
    const keys = [c?.id, c?.remoteJid, c?.jid, c?.lid].filter(Boolean).map(String)
    const pd = resolvePhoneDigits(c) || phoneDigitsFromJid(c?.id || c?.remoteJid)
    if (pd) keys.push(`digits:${pd}`)
    for (const k of keys) index.set(k, c)
  }
  return index
}

function hasRealDisplayName(participant) {
  const n = String(participant?.name || "").trim()
  if (!n) return false
  if (n === "Participante" || n === "Sem nome" || n.includes("número oculto")) return false
  if (participant.phoneDigits && digitsOnly(n) === participant.phoneDigits) return false
  if (looksLikeInternalIdName(n, participant.phoneDigits)) return false
  return true
}

function finalizeParticipantName(participant) {
  if (hasRealDisplayName(participant)) return participant.name
  if (participant.isLid) return participant.name || "Contato (número oculto no grupo)"
  if (participant.phoneDigits) return "Sem nome"
  return participant.name || "Participante"
}

function lookupContact(index, participant) {
  if (!index?.size) return null
  return (
    index.get(participant.participantJid) ||
    (participant.phoneDigits ? index.get(`digits:${participant.phoneDigits}`) : null) ||
    null
  )
}

module.exports = {
  mapEvolutionParticipant,
  enrichParticipantFromContact,
  normalizeContactList,
  buildContactIndex,
  formatPhoneBr,
  jidDomain,
  hasRealDisplayName,
  looksLikeInternalIdName,
  finalizeParticipantName,
  lookupContact,
  resolvePhoneDigits,
  phoneDigitsFromJid,
  phoneDigitsFromValue,
  phoneLookupVariants,
  buildConversationSearchClauses,
  canonicalBrazilMobileDigits,
  preferCanonicalPhone,
  displayNameFromParticipant,
  digitsOnly,
  isLikelyPhoneDigits,
}

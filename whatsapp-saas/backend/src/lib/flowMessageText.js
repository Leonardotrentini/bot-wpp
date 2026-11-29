/**
 * Texto de ações send_message: variáveis + sorteio de variações.
 */

/** Nome inutilizável para saudação: vazio, só emoji/símbolos, ou telefone. */
function isUnusableFlowDisplayName(raw) {
  const s = String(raw || "").trim()
  if (!s) return true
  // Telefone: só dígitos / + / espaços / hífen / parênteses, com >= 8 dígitos
  const digits = s.replace(/\D/g, "")
  if (digits.length >= 8 && !/[A-Za-zÀ-ÿ]/.test(s)) return true
  // Sem nenhuma letra (emoji, símbolos, pontuação)
  try {
    if (!/\p{L}/u.test(s)) return true
  } catch {
    if (!/[A-Za-zÀ-ÿ]/.test(s)) return true
  }
  return false
}

function resolveContactDisplayName(contact) {
  const candidates = [contact?.name, contact?.pushName, contact?.savedName]
  for (const raw of candidates) {
    let s = String(raw || "").trim()
    if (!s) continue
    // Prefixo típico de notificação WhatsApp (~Nome)
    s = s.replace(/^[~*_]+/, "").trim()
    if (isUnusableFlowDisplayName(s)) continue
    return s
  }
  return ""
}

function resolveFirstName(fullName) {
  const name = String(fullName || "").trim()
  if (!name || isUnusableFlowDisplayName(name)) return ""
  const first = name.split(/\s+/)[0] || ""
  if (isUnusableFlowDisplayName(first)) return ""
  return first
}

/**
 * Substitui {nome} / {primeiro_nome}.
 * Se o valor estiver vazio, remove vírgula/espaço sobrando ao redor do placeholder
 * (ex.: "Oi, {nome}!" → "Oi!" ; "Oi {nome}," → "Oi," ; "oi {primeiro_nome}!" → "oi!").
 */
function interpolateFlowBody(template, contact) {
  const text = String(template || "")
  if (!text) return ""
  const nome = resolveContactDisplayName(contact)
  const primeiro = resolveFirstName(nome)
  const values = { nome, primeiro_nome: primeiro }

  return text.replace(/\{(nome|primeiro_nome)\}/gi, (match, key, offset, full) => {
    const value = values[String(key).toLowerCase()] || ""
    if (value) return value

    const before = full.slice(0, offset)
    const after = full.slice(offset + match.length)

    // "Oi, {nome}" / "Oi, {nome}!" → remove ", "
    if (/,\s*$/.test(before) && (/^[!.?…]/.test(after) || after === "" || /^\s/.test(after))) {
      return ""
    }
    // "{nome}, tudo bem" no início ou após espaço → remove o placeholder (vírgula fica no after)
    if (/^\s*,/.test(after) && (/^$|\s$/.test(before) || before === "" || /\s$/.test(before))) {
      return ""
    }
    // Espaço duplo / sobra ao redor
    if (/\s$/.test(before) && /^\s/.test(after)) return ""
    return ""
  })
    .replace(/,\s*([!.?…])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([!.?…,;:])/g, "$1")
    .replace(/^[ \t]+|[ \t]+$/gm, "")
    .trim()
}

/** body + bodyVariants (até 2) → lista de 1–3 textos não vazios. */
function collectMessageBodies(action) {
  const primary = String(action?.body || "").trim()
  const variants = Array.isArray(action?.bodyVariants)
    ? action.bodyVariants.map((v) => String(v || "").trim()).filter(Boolean).slice(0, 2)
    : []
  const all = []
  if (primary) all.push(primary)
  for (const v of variants) {
    if (!all.includes(v)) all.push(v)
  }
  return all.slice(0, 3)
}

function pickMessageBody(action, rng = Math.random) {
  const bodies = collectMessageBodies(action)
  if (!bodies.length) return ""
  if (bodies.length === 1) return bodies[0]
  const idx = Math.floor(Number(rng()) * bodies.length) % bodies.length
  return bodies[Math.max(0, idx)]
}

/** Igual a pickMessageBody, mas devolve também o índice sorteado (0 = body principal). */
function pickMessageBodyWithIndex(action, rng = Math.random) {
  const bodies = collectMessageBodies(action)
  if (!bodies.length) return { body: "", variantIndex: 0 }
  if (bodies.length === 1) return { body: bodies[0], variantIndex: 0 }
  const idx = Math.max(0, Math.floor(Number(rng()) * bodies.length) % bodies.length)
  return { body: bodies[idx], variantIndex: idx }
}

function resolveSendMessageBodyWithMeta(action, contact, rng = Math.random) {
  const picked = pickMessageBodyWithIndex(action, rng)
  return { body: interpolateFlowBody(picked.body, contact), variantIndex: picked.variantIndex }
}

function resolveSendMessageBody(action, contact, rng = Math.random) {
  return resolveSendMessageBodyWithMeta(action, contact, rng).body
}

module.exports = {
  isUnusableFlowDisplayName,
  resolveContactDisplayName,
  resolveFirstName,
  interpolateFlowBody,
  collectMessageBodies,
  pickMessageBody,
  pickMessageBodyWithIndex,
  resolveSendMessageBody,
  resolveSendMessageBodyWithMeta,
}

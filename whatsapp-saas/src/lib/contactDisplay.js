/** Todo telefone do Brasil aparece como (11) 98765-4321; de fora, com o código do país. */
export function formatPhoneBr(digits) {
  const d = String(digits || '').replace(/\D/g, '')
  if (!d) return ''
  if (d.length === 13 && d.startsWith('55')) {
    return `(${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`
  }
  if (d.length === 12 && d.startsWith('55')) {
    return `(${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`
  }
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return `+${d}`
}

function phoneFromRemoteJid(remoteJid) {
  const jid = String(remoteJid || '')
  if (/@lid$/i.test(jid)) return null
  const digits = jid.split('@')[0].replace(/\D/g, '')
  if (digits.length >= 10 && digits.length <= 15) return digits
  return null
}

export function resolveContactPhone(contact) {
  if (!contact) return null
  return contact.phone || phoneFromRemoteJid(contact.remoteJid) || null
}

export function isSelfOrGenericPushName(name) {
  const n = String(name || '').trim().toLowerCase()
  if (!n) return true
  if (n === 'você' || n === 'voce' || n === 'you' || n === 'me') return true
  if (n === 'contato') return true
  return false
}

export function isGenericContactName(name) {
  const n = String(name || '').trim()
  return !n || n === 'Contato' || n.startsWith('Contato #') || /^#\d+$/.test(n) || isSelfOrGenericPushName(n)
}

/** Nome salvo (Vesto) → nome WhatsApp válido → telefone → "Contato". */
export function contactTitle(contact) {
  if (!contact) return 'Contato'

  const saved = String(contact.savedName || '').trim()
  if (saved && !isGenericContactName(saved)) return saved

  const push = String(contact.pushName || '').trim()
  if (push && !isSelfOrGenericPushName(push)) return push

  const phone = resolveContactPhone(contact)
  if (phone) return formatPhoneBr(phone)

  const resolved = String(contact.name || '').trim()
  if (resolved && !isGenericContactName(resolved)) return resolved

  return 'Contato'
}

/** Subtítulo: telefone quando o título é nome, ou aviso. */
export function contactSubtitle(contact) {
  const phone = resolveContactPhone(contact)
  const title = contactTitle(contact)
  const phoneFormatted = phone ? formatPhoneBr(phone) : null

  if (phoneFormatted && title !== phoneFormatted && !isSelfOrGenericPushName(title)) {
    return phoneFormatted
  }
  if (contact?.needsIdentification) {
    return contact?.isLid ? 'Buscando número…' : 'Salve um nome para identificar'
  }
  return null
}

export function contactNeedsIdentification(contact) {
  if (!contact) return true
  if (contact.needsIdentification != null) return Boolean(contact.needsIdentification)
  const saved = String(contact.savedName || '').trim()
  if (saved && !isGenericContactName(saved)) return false
  if (resolveContactPhone(contact)) return false
  const push = String(contact.pushName || '').trim()
  if (push && !isSelfOrGenericPushName(push)) return false
  return true
}

/** Status da nossa última mensagem: o aviso em tempo real não traz, então vale o que já se sabia, menos quando saiu outra mensagem nossa. */
export function keepLastStatus(prev, next) {
  if (!prev?.lastMessageId || !next || next.lastMessageId || (next.lastMessageFromMe && (!prev.lastMessageFromMe || prev.lastMessageAt !== next.lastMessageAt))) return next
  return { ...next, lastMessageId: prev.lastMessageId, lastMessageStatus: prev.lastMessageStatus }
}

/** Conversa que chegou junto com uma mensagem nossa: a última mensagem é ela. */
export function withLastMessage(conversation, message) {
  if (!conversation?.lastMessageFromMe || !message?.fromMe) return conversation
  return { ...conversation, lastMessageId: message.messageId, lastMessageStatus: message.status }
}

/** Mantém o nome salvo no CRM quando um evento em tempo real chega sem `savedName`. */
export function mergeIncomingConversation(prev, incoming) {
  if (!prev) return incoming
  const { lastMessageId, lastMessageStatus } = keepLastStatus(prev, incoming) || {}
  const prevContact = prev.contact || {}
  const nextContact = incoming?.contact || {}
  const incomingSaved = String(nextContact.savedName || '').trim()
  const prevSaved = String(prevContact.savedName || '').trim()
  const savedName =
    incomingSaved && !isGenericContactName(incomingSaved)
      ? incomingSaved
      : prevSaved && !isGenericContactName(prevSaved)
        ? prevSaved
        : incomingSaved || prevSaved || null
  return {
    ...prev,
    ...incoming,
    lastMessageId,
    lastMessageStatus,
    contact: {
      ...prevContact,
      ...nextContact,
      savedName,
    },
  }
}

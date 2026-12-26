// Rotas /api/crm (conversas, contatos, etapas, quadros, tags, vendas, lembretes, fluxos, agendamentos, análise).
import * as S from './seed.mjs'
import { EMPTY, OFFLINE_WA, MIN, HOUR, DAY, NOW, iso, ts, newId, round2, brl, norm, clone, notFound, bad, created, raw, HttpError, avatarUri, productImage, voiceNote, pdfDoc } from './util.mjs'

const { contacts, conversations, messages, media, activities, reminders, tags, stages, quadros, equipes, users } = S
const by = (list, id, what) => list.find((x) => x.id === id) || (() => { throw notFound(what) })()
const drop = (list, id) => { const i = list.findIndex((x) => x.id === id); if (i >= 0) list.splice(i, 1); return i >= 0 }
const convById = (id) => by(conversations, id, 'Conversa')
const contactById = (id) => by(contacts, id, 'Contato')
const convOf = (contactId) => conversations.find((c) => c.contactId === contactId)
export const visible = (user, row) => user.orgRole === 'OWNER' || row.userId === user.id
const displayName = (c) => c.savedName || c.name || c.pushName || c.phone || 'Contato'

export const contactView = (c) => {
  const mine = reminders.filter((r) => r.contactId === c.id && r.status === 'pending').sort((a, b) => (a.scheduledAt < b.scheduledAt ? -1 : 1))
  const rows = mine.map(({ id, note, scheduledAt, status }) => ({ id, note, scheduledAt, status }))
  const next = rows.find((r) => ts(r.scheduledAt) > Date.now())
  const { tagIds, attribution, userId, ...rest } = c
  return {
    ...rest, tags: tagIds.map((t) => tags.find((x) => x.id === t)).filter(Boolean), reminders: rows, nextReminder: next ? { id: next.id, note: next.note, scheduledAt: next.scheduledAt } : null,
    metaFunnel: { conversationStarted: true, leadQualified: tagIds.includes('t1'), quote: Boolean(c.quote), contact: true, purchase: Boolean(c.purchase), hasAttribution: Boolean(attribution) },
  }
}
export const convView = (v) => {
  const list = messages[v.id] || []
  const last = list[list.length - 1]
  const sent = list.findLast((m) => m.fromMe)
  const { contactId, ...rest } = v
  return { ...rest, syncedCount: list.length, lastMessageAt: last?.timestamp || v.createdAt, lastMessagePreview: S.previewOf(last), lastMessageFromMe: Boolean(last?.fromMe), ...(sent ? { lastMessageId: sent.messageId || sent.id, lastMessageStatus: sent.status } : {}), contact: contactView(contactById(contactId)) }
}
export const allSales = () => contacts.flatMap((c) => (activities[c.id] || []).filter((a) => a.type === 'purchase_confirmed').map((a) => {
  const u = users.find((x) => x.id === c.userId) || { id: c.userId, name: 'Vendedor removido', email: '' }
  return { id: a.id, amount: a.payload.amount, ticket: a.payload.ticket, customerType: a.payload.customerType, confirmedAt: a.at, userId: c.userId, seller: { userId: u.id, name: u.name, email: u.email }, tags: contactView(c).tags, contact: { id: c.id, name: displayName(c), phone: c.phone, conversationId: convOf(c.id)?.id || null } }
})).sort((a, b) => (a.confirmedAt < b.confirmedAt ? 1 : -1))
const sum = (rows) => { const totalAmount = round2(rows.reduce((s, r) => s + r.amount, 0)); return { count: rows.length, totalAmount, averageAmount: rows.length ? round2(totalAmount / rows.length) : 0 } }
export const salesSummary = (rows) => ({ ...sum(rows), byCustomerType: { new: sum(rows.filter((r) => r.customerType === 'new')), returning: sum(rows.filter((r) => r.customerType === 'returning')) } })

const boardOf = (v) => stages.find((s) => s.id === v.kanbanStageId)?.quadroId || quadros.find((q) => q.padrao).id
const quadrosPayload = (user) => {
  const owner = user.orgRole === 'OWNER'
  const inBoard = (q, uid) => conversations.filter((v) => boardOf(v) === q.id && !contactById(v.contactId).archived && (!uid || v.userId === uid)).length
  const out = [...quadros].sort((a, b) => a.ordem - b.ordem).filter((q) => owner || q.padrao || equipes[q.id]?.find((e) => e.userId === user.id)?.naEquipe).map((q) => ({
    ...q, etapas: stages.filter((s) => s.quadroId === q.id).length, contatos: inBoard(q, owner ? null : user.id), daEmpresa: !q.padrao,
    ...(owner && !q.padrao ? { equipe: (equipes[q.id] || []).map((e) => ({ ...e, nome: users.find((u) => u.id === e.userId)?.name, contatos: inBoard(q, e.userId) })) } : {}),
    ...(!owner && !q.padrao ? { permissao: equipes[q.id]?.find((e) => e.userId === user.id)?.permissao || 'usar' } : {}),
  }))
  return { quadros: out, podeGerenciar: owner, vendedores: owner ? users.filter((u) => u.orgRole !== 'OWNER').map((u) => ({ userId: u.id, nome: u.name })) : [] }
}
const moveStage = (v, stageId) => {
  if (v.kanbanStageId === stageId) return
  v.kanbanStageId = stageId || null
  const s = stages.find((x) => x.id === stageId)
  S.addActivity(v.contactId, 'stage_changed', s ? `Movido para ${s.name}` : 'Sem etapa', { stageId: stageId || null })
}
const tracking = () => ({ sent: true, ok: true, skipped: false })
const sortedStages = (rows) => [...rows].sort((a, b) => a.sortOrder - b.sortOrder)
const REPLIES = ['Perfeito, obrigada!', 'Tem como mandar mais uma foto?', 'Vou ver e já te respondo 😊', 'Qual o prazo de entrega?']

/** O cliente "responde" sozinho alguns segundos depois, para o chat parecer vivo. */
const simulateReply = (v) => {
  const list = messages[v.id]
  const t = setTimeout(() => { list.push(S.makeMessage(v, { id: newId('m'), body: REPLIES[list.length % REPLIES.length], timestamp: iso(Date.now()) })); v.unreadCount += 1 }, 9000)
  t.unref?.()
}
const deliver = (m) => [['sent', 700], ['delivered', 1800], ['read', 5000]].forEach(([s, ms]) => setTimeout(() => { if (m.status !== 'failed') m.status = s }, ms).unref?.())

export const createContact = (user, { phone, name, sellerUserId }) => {
  const digits = String(phone || '').replace(/\D/g, '')
  if (digits.length < 10) throw bad('Informe um telefone válido com DDD.')
  const full = digits.startsWith('55') && digits.length > 11 ? digits : `55${digits}`
  const old = contacts.find((c) => c.phone === full)
  if (old) return { created: false, contact: old, conversation: convOf(old.id) }
  const id = newId('ct')
  const contact = { id, userId: sellerUserId || user.id, remoteJid: `${full}@s.whatsapp.net`, name: name || full, savedName: name || null, pushName: null, phone: full, avatarUrl: null, isLid: false, needsIdentification: false, notes: '', instagram: '', archived: false, archivedAt: null, createdAt: iso(Date.now()), quote: null, purchase: null, lastSeenAt: null, tagIds: [], attribution: null }
  const conv = { id: newId('conv'), userId: contact.userId, remoteJid: contact.remoteJid, contactId: id, status: 'open', unreadCount: 0, assignedTo: 'human', aiEnabled: false, aiAgentId: null, kanbanStageId: 's1', kanbanOrder: -1, syncStatus: 'DONE', oldestSyncedAt: null, createdAt: iso(Date.now()) }
  contacts.unshift(contact); conversations.unshift(conv); messages[conv.id] = []
  S.addActivity(id, 'lead_created', 'Lead criado manualmente')
  return { created: true, contact, conversation: conv }
}

let syncJob = EMPTY ? { status: 'idle', discoveryStatus: 'idle', finishedAt: null, totalMessages: 0, doneChats: 0, totalChats: 0, etaSeconds: null, retryAfter: null, error: null }
  : { status: 'done', discoveryStatus: 'done', startedAt: iso(NOW - 3 * HOUR), finishedAt: iso(NOW - 2.8 * HOUR), totalMessages: 18432, doneChats: 412, totalChats: 412, etaSeconds: 0, retryAfter: null, error: null }

export const sellerFilter = (user, id) => (r) => visible(user, r) && (!id || r.userId === id)

export default function register(r) {
  // ── conversas ──
  r.get('/crm/conversations', ({ query: q, user }) => {
    let rows = conversations.filter(sellerFilter(user, q.sellerUserId)).filter((v) => {
      const c = contactById(v.contactId)
      if (q.status === 'archived' ? !c.archived : c.archived) return false
      if (q.status && !['archived', 'all'].includes(q.status) && v.status !== q.status) return false
      if (q.stageId && (q.stageId === 'none' ? v.kanbanStageId : v.kanbanStageId !== q.stageId)) return false
      if (q.quadroId && q.quadroId !== 'all' && boardOf(v) !== q.quadroId) return false
      if (q.tagId && !c.tagIds.includes(q.tagId)) return false
      if (q.unread === 'true' || q.unread === '1') if (!v.unreadCount) return false
      if (q.q) { const s = norm(q.q); const d = s.replace(/\D/g, ''); if (!norm(`${c.name} ${c.savedName || ''} ${c.pushName || ''} ${c.notes}`).includes(s) && !(d.length > 2 && String(c.phone).includes(d))) return false }
      return true
    }).map(convView).sort((a, b) => (a.lastMessageAt < b.lastMessageAt ? 1 : -1))
    const total = rows.length
    const limit = Math.min(200, Number(q.limit) || 100)
    const offset = Number(q.offset) || 0
    rows = rows.slice(offset, offset + limit)
    return { conversations: rows, total, limit, offset }
  })
  r.get('/crm/conversations/:id', ({ params }) => ({ conversation: convView(convById(params.id)) }))
  r.get('/crm/conversations/:id/messages', ({ params, query }) => {
    convById(params.id)
    const limit = Math.min(100, Number(query.limit) || 50)
    let list = messages[params.id] || []
    if (query.before) {
      const byId = list.findIndex((m) => m.id === query.before || m.messageId === query.before)
      list = byId >= 0 ? list.slice(0, byId) : list.filter((m) => ts(m.timestamp) < ts(query.before))
    }
    return { messages: list.slice(-limit), hasMore: list.length > limit }
  })
  r.get('/crm/messages/:id/media', ({ params }) => media[params.id] || (() => { throw notFound('Mídia') })())
  r.post('/crm/conversations/:id/send', ({ params, body }) => {
    if (OFFLINE_WA) throw new HttpError(409, 'WHATSAPP_NOT_CONNECTED', 'Conecte o WhatsApp para enviar mensagens.')
    const v = convById(params.id)
    const kind = body.mediaType && body.mediaType !== 'none' ? body.mediaType : null
    if (!kind && !String(body.body || '').trim()) throw bad('Escreva uma mensagem.')
    const quotedId = body.quotedMessageId || body.quoted?.messageId || body.replyTo
    const q = quotedId && messages[v.id].find((m) => m.messageId === quotedId || m.id === quotedId)
    const m = S.makeMessage(v, { id: newId('m'), fromMe: true, type: kind || 'text', mediaKind: kind, hasMedia: Boolean(kind), body: body.body || '', mediaMime: kind ? body.mediaMime || null : null, mediaName: kind ? body.mediaName || null : null, status: 'pending', source: 'app', timestamp: iso(Date.now()), quoted: q ? { messageId: q.messageId, fromMe: q.fromMe, body: S.previewOf(q) } : null })
    if (kind) media[m.id] = { kind, mimetype: body.mediaMime || 'application/octet-stream', base64: String(body.mediaBase64 || '').replace(/^data:[^,]+,/, '') }
    messages[v.id].push(m)
    v.unreadCount = 0
    deliver(m); simulateReply(v)
    return { message: m, conversation: convView(v) }
  })
  r.post('/crm/conversations/:id/read', ({ params }) => { const v = convById(params.id); v.unreadCount = 0; return { conversation: convView(v) } })
  const msg = (params) => { const m = (messages[params.id] || []).find((x) => x.id === params.mid || x.messageId === params.mid); if (!m) throw notFound('Mensagem'); return m }
  r.patch('/crm/conversations/:id/messages/:mid', ({ params, body }) => { const m = msg(params); Object.assign(m, { body: String(body.body ?? body.text ?? m.body), edited: true }); return { message: m } })
  r.delete('/crm/conversations/:id/messages/:mid', ({ params }) => { const m = msg(params); Object.assign(m, { deleted: true, type: 'deleted', body: '', hasMedia: false, mediaKind: null }); return { message: m } })
  const forward = ({ params, body }) => {
    const m = msg(params)
    const results = (body.targetConversationIds || []).map((id) => {
      const v = convById(id)
      const copy = { ...clone(m), id: newId('m'), conversationId: id, status: 'pending', fromMe: true, source: 'app', quoted: null, timestamp: iso(Date.now()) }
      copy.messageId = `WA${copy.id}`
      if (media[m.id]) media[copy.id] = media[m.id]
      messages[v.id].push(copy); deliver(copy)
      return { conversationId: id, ok: true }
    })
    return { forwarded: results.length, results }
  }
  r.post('/crm/conversations/:id/messages/:mid/forward', forward)
  r.patch('/crm/conversations/:id', ({ params, body }) => {
    const v = convById(params.id)
    if ('kanbanStageId' in body) moveStage(v, body.kanbanStageId)
    for (const k of ['status', 'kanbanOrder', 'aiEnabled', 'aiAgentId', 'assignedTo']) if (k in body) v[k] = body[k]
    if ('aiEnabled' in body) v.assignedTo = body.aiEnabled ? 'ai' : 'human'
    return { conversation: convView(v) }
  })

  // ── contatos ──
  const both = (c) => ({ contact: contactView(c), conversation: convView(convOf(c.id)) })
  r.post('/crm/contacts', ({ body, user }) => {
    const x = createContact(user, body)
    if (x.created && body.kanbanStageId) x.conversation.kanbanStageId = body.kanbanStageId
    const out = { created: x.created, message: x.created ? 'Contato criado.' : 'Este contato já existia.', ...both(x.contact) }
    return x.created ? created(out) : out
  })
  r.post('/crm/contacts/bulk-delete', ({ body }) => {
    const ids = body.contactIds || []
    const found = ids.filter((id) => contacts.some((c) => c.id === id))
    found.forEach(removeContact)
    return { ok: true, deleted: found.length, deletedIds: found, notFound: ids.filter((i) => !found.includes(i)), forbidden: [] }
  })
  const archive = (flag) => ({ body }) => {
    const rows = contacts.filter((c) => (body.contactIds || []).includes(c.id))
    rows.forEach((c) => { c.archived = flag; c.archivedAt = flag ? iso(Date.now()) : null; const v = convOf(c.id); if (v) v.status = flag ? 'archived' : 'open' })
    return { ok: true, [flag ? 'archived' : 'unarchived']: rows.length }
  }
  r.post('/crm/contacts/bulk-archive', archive(true))
  r.post('/crm/contacts/bulk-unarchive', archive(false))
  const classify = (rows = []) => {
    const out = { matched: [], created: [], invalid: [], duplicates: [] }
    const seen = new Set()
    rows.forEach((row, i) => {
      const phone = String(row.telefone || row.phone || '').replace(/\D/g, '')
      const item = { lineNumber: i + 2, nome: row.nome || row.name || '', telefone: row.telefone || row.phone || '', phone, name: row.nome || row.name || '', reason: null, motivo: null }
      if (phone.length < 10) out.invalid.push({ ...item, reason: 'Telefone inválido', motivo: 'Telefone inválido' })
      else if (seen.has(phone)) out.duplicates.push(item)
      else (contacts.some((c) => c.phone?.endsWith(phone.slice(-11))) ? out.matched : out.created).push(item)
      seen.add(phone)
    })
    return out
  }
  const counts = (k, rows) => ({ total: rows?.length || 0, matchedCount: k.matched.length, createdCount: k.created.length, invalidCount: k.invalid.length, duplicateCount: k.duplicates.length })
  r.post('/crm/contacts/import/preview', ({ body }) => { const k = classify(body.rows); return { previa: true, ...counts(k, body.rows), amostras: { matched: k.matched.slice(0, 5), created: k.created.slice(0, 5), invalid: k.invalid.slice(0, 5), duplicates: k.duplicates.slice(0, 5) } } })
  r.post('/crm/contacts/import/confirm', ({ body, user }) => {
    const k = classify(body.rows)
    const id = newId('lote')
    const stage = stages.find((s) => s.id === body.etapaPadrao || norm(s.name) === norm(body.etapaPadrao))
    k.created.forEach((row) => { const x = createContact(user, { phone: row.phone, name: row.nome }); x.contact.importId = id; if (stage) x.conversation.kanbanStageId = stage.id })
    S.importBatches.unshift({ id, batchId: id, fileName: body.fileName || 'contatos.csv', tagLote: body.tagLote || '', etapaPadrao: body.etapaPadrao || '', ...counts(k, body.rows), status: 'committed', undoneAt: null, createdAt: iso(Date.now()), createdBy: user.name })
    return { previa: false, batchId: id, ...counts(k, body.rows), report: [] }
  })
  r.get('/crm/contacts/import/batches', () => ({ importacoes: S.importBatches }))
  r.post('/crm/contacts/import/batches/:id/undo', ({ params }) => {
    const b = by(S.importBatches, params.id, 'Importação')
    const mine = contacts.filter((c) => c.importId === b.id).map((c) => c.id)
    mine.forEach(removeContact)
    Object.assign(b, { status: 'undone', undoneAt: iso(Date.now()) })
    return { ok: true, batchId: b.id, contactsDeleted: mine.length || b.createdCount, tagsRemoved: b.matchedCount }
  })
  r.get('/crm/contacts/import/batches/:id/report', () => raw('text/csv; charset=utf-8', 'linha,nome,telefone,status\n2,Loja Exemplo,5511900009001,criado\n3,Cliente Exemplo,5511900009002,casado\n'))
  const removeContact = (id) => { const v = convOf(id); drop(contacts, id); if (v) { drop(conversations, v.id); delete messages[v.id] } delete activities[id]; for (let i = reminders.length - 1; i >= 0; i--) if (reminders[i].contactId === id) reminders.splice(i, 1) }
  r.patch('/crm/contacts/:id', ({ params, body }) => {
    const c = contactById(params.id)
    if ('notes' in body && body.notes !== c.notes) S.addActivity(c.id, 'notes_updated', 'Anotações atualizadas')
    const name = body.savedName ?? body.name
    if (name !== undefined && name !== c.savedName) { c.savedName = name || null; c.name = name || c.pushName || c.phone; S.addActivity(c.id, 'contact_named', `Contato salvo como ${name || '—'}`) }
    for (const k of ['notes', 'instagram', 'phone', 'archived']) if (k in body) c[k] = body[k]
    return both(c)
  })
  r.delete('/crm/contacts/:id', ({ params }) => { contactById(params.id); removeContact(params.id); return { ok: true } })
  r.post('/crm/contacts/:id/save', ({ params, body }) => { const c = contactById(params.id); c.savedName = c.name = body.name || c.name; S.addActivity(c.id, 'contact_named', `Contato salvo como ${c.name}`); return { contact: contactView(c), whatsappSaved: !OFFLINE_WA } })
  r.post('/crm/contacts/:id/reassign', ({ params, body }) => {
    const c = contactById(params.id); const u = by(users, body.sellerUserId, 'Vendedor'); const v = convOf(c.id)
    c.userId = v.userId = u.id
    S.addActivity(c.id, 'lead_reassigned', `Lead passado para ${u.name}`, { sellerUserId: u.id })
    return { ok: true, merged: false, message: `Lead passado para ${u.name}.`, ...both(c) }
  })
  r.post('/crm/contacts/:id/tags', ({ params, body }) => { const c = contactById(params.id); const t = by(tags, body.tagId, 'Tag'); if (!c.tagIds.includes(t.id)) { c.tagIds.push(t.id); S.addActivity(c.id, 'tag_added', `Tag adicionada: ${t.name}`, { tagId: t.id }) } return { contact: contactView(c), tracking: null } })
  r.delete('/crm/contacts/:id/tags/:tagId', ({ params }) => { const c = contactById(params.id); c.tagIds = c.tagIds.filter((t) => t !== params.tagId); S.addActivity(c.id, 'tag_removed', `Tag removida: ${tags.find((t) => t.id === params.tagId)?.name || ''}`); return { contact: contactView(c) } })
  r.post('/crm/contacts/:id/refresh-avatar', ({ params }) => { const c = contactById(params.id); return { avatarUrl: c.avatarUrl, contact: contactView(c) } })
  r.post('/crm/avatars/enqueue', () => ({ ok: true, queued: 0, candidates: 0 }))
  r.post('/crm/profiles/refresh', () => ({ ok: true, enriched: 4, queued: 0, directorySize: contacts.length, message: 'Perfis atualizados.' }))

  r.get('/crm/contacts/:id/activity', ({ params }) => { contactById(params.id); return { activities: activities[params.id] || [] } })
  const act = (p) => by(activities[p.id] || [], p.aid, 'Atividade')
  const syncAmounts = (c) => {
    const last = (t) => (activities[c.id] || []).find((a) => a.type === t)
    const q = last('quote_saved'); const s = last('purchase_confirmed')
    c.quote = q ? { amount: q.payload.amount, currency: 'BRL', savedAt: q.at, tagName: 'Orçamento enviado' } : null
    c.purchase = s ? { amount: s.payload.amount, ticket: s.payload.ticket, customerType: s.payload.customerType, currency: 'BRL', confirmedAt: s.at } : null
  }
  r.delete('/crm/contacts/:id/activity/:aid', ({ params }) => { act(params); drop(activities[params.id], params.aid); const c = contactById(params.id); syncAmounts(c); return { ok: true, contact: contactView(c) } })
  r.patch('/crm/contacts/:id/activity/:aid', ({ params, body }) => {
    const a = act(params); const c = contactById(params.id)
    for (const k of ['amount', 'ticket', 'customerType']) if (k in body) a.payload[k] = body[k]
    if (body.at || body.confirmedAt) a.at = iso(ts(body.at || body.confirmedAt))
    if (body.note !== undefined) a.payload.note = body.note
    if (a.type === 'purchase_confirmed') a.label = `Compra confirmada: ${brl(a.payload.amount)}${a.payload.customerType === 'new' ? ' · Cliente novo' : a.payload.customerType ? ' · Cliente antigo' : ''}`
    if (a.type === 'quote_saved') a.label = `Orçamento salvo: ${brl(a.payload.amount)}`
    activities[c.id].sort((x, y) => (x.at < y.at ? 1 : -1))
    syncAmounts(c)
    return { activity: a, contact: contactView(c) }
  })
  r.post('/crm/contacts/:id/quote', ({ params, body }) => { const c = contactById(params.id); const amount = Number(body.amount) || 0; S.addActivity(c.id, 'quote_saved', `Orçamento salvo: ${brl(amount)}`, { amount }); syncAmounts(c); if (tags.some((t) => t.id === 't7') && !c.tagIds.includes('t7')) c.tagIds.push('t7'); return { contact: contactView(c), tracking: tracking() } })
  const confirmSale = (c, body) => {
    const amount = Number(body.amount)
    if (!(amount > 0)) throw bad('Informe o valor da compra.')
    const when = body.at || body.confirmedAt ? ts(body.at || body.confirmedAt) : Date.now()
    S.addSale(c, { amount, ticket: body.ticket, customerType: body.customerType || null }, when)
    syncAmounts(c)
    if (body.moveToClosed !== false) moveStage(convOf(c.id), 's6')
    return { ...both(c), tracking: tracking(), confirmedAt: iso(when) }
  }
  r.post('/crm/contacts/:id/purchase/confirm', ({ params, body }) => confirmSale(contactById(params.id), body))

  // ── vendas ──
  r.get('/crm/sales', ({ query: q, user }) => {
    const rows = allSales().filter(sellerFilter(user, q.sellerUserId)).filter((s) => (!q.from || s.confirmedAt >= iso(ts(q.from))) && (!q.to || s.confirmedAt <= iso(ts(q.to))) && (!q.tagId || s.tags.some((t) => t.id === q.tagId)) && (!q.customerType || q.customerType === 'all' || (['none', 'unset'].includes(q.customerType) ? !s.customerType : s.customerType === q.customerType)) && (!q.q || norm(`${s.contact.name} ${s.contact.phone} ${s.ticket || ''}`).includes(norm(q.q))))
    const limit = Number(q.limit) || 25; const page = Number(q.page) || 1
    return { sales: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / limit)) }, summary: salesSummary(rows) }
  })
  r.post('/crm/sales', ({ body, user }) => {
    const c = body.contactId ? contactById(body.contactId) : null
    const x = c ? { created: false, contact: c } : createContact(user, body)
    return created({ ok: true, contactCreated: x.created, message: 'Venda registrada.', ...confirmSale(x.contact, body) })
  })

  // ── lembretes ──
  const remView = (x) => ({ id: x.id, note: x.note, scheduledAt: x.scheduledAt, status: x.status })
  r.get('/crm/contacts/:id/reminders', ({ params }) => ({ reminders: reminders.filter((x) => x.contactId === params.id && x.status === 'pending').map(remView) }))
  r.post('/crm/contacts/:id/reminders', ({ params, body }) => { const c = contactById(params.id); if (!body.scheduledAt) throw bad('Escolha a data do lembrete.'); const x = { id: newId('r'), contactId: c.id, note: body.note || '', scheduledAt: iso(ts(body.scheduledAt)), status: 'pending', dismissed: false }; reminders.push(x); S.addActivity(c.id, 'reminder_set', `Lembrete agendado${x.note ? `: ${x.note}` : ''}`, { scheduledAt: x.scheduledAt }); return created({ reminder: remView(x), contact: contactView(c) }) })
  r.delete('/crm/contacts/:id/reminders/:rid', ({ params }) => { const c = contactById(params.id); drop(reminders, params.rid); S.addActivity(c.id, 'reminder_cancelled', 'Lembrete cancelado'); return { ok: true, contact: contactView(c) } })
  r.get('/crm/reminders/alerts', ({ user }) => ({ alerts: reminders.filter((x) => !x.dismissed && x.status === 'pending' && ts(x.scheduledAt) <= Date.now()).map((x) => ({ x, c: contactById(x.contactId) })).filter(({ c }) => visible(user, c)).map(({ x, c }) => ({ id: x.id, reminderId: x.id, userId: c.userId, contactId: c.id, conversationId: convOf(c.id)?.id, contactName: displayName(c), note: x.note, scheduledAt: x.scheduledAt, triggeredAt: x.scheduledAt })) }))
  r.post('/crm/reminders/:id/dismiss', ({ params }) => { const x = by(reminders, params.id, 'Lembrete'); Object.assign(x, { dismissed: true, status: 'done' }); return { ok: true } })

  // ── tags, etapas e quadros ──
  r.get('/crm/tags', () => ({ tags }))
  r.post('/crm/tags', ({ body }) => { if (!body.name?.trim()) throw bad('Dê um nome para a tag.'); if (tags.some((t) => norm(t.name) === norm(body.name))) throw new HttpError(409, 'TAG_EXISTS', 'Já existe uma tag com esse nome.'); const t = { id: newId('t'), name: body.name.trim(), color: body.color || '#22c55e' }; tags.push(t); return created({ tag: t }) })
  r.patch('/crm/tags/:id', ({ params, body }) => ({ tag: Object.assign(by(tags, params.id, 'Tag'), body) }))
  r.delete('/crm/tags/:id', ({ params }) => { drop(tags, params.id); contacts.forEach((c) => { c.tagIds = c.tagIds.filter((t) => t !== params.id) }); return { ok: true } })
  r.get('/crm/stages', ({ query }) => {
    const padrao = quadros.find((q) => q.padrao).id
    if (!query.quadroId) return { stages: sortedStages(stages.filter((s) => s.quadroId === padrao)).map(({ quadroId, ...s }) => s) }
    const order = new Map(quadros.map((q) => [q.id, q.ordem]))
    return { stages: query.quadroId === 'all' ? [...stages].sort((a, b) => order.get(a.quadroId) - order.get(b.quadroId) || a.sortOrder - b.sortOrder) : sortedStages(stages.filter((s) => s.quadroId === query.quadroId)) }
  })
  r.post('/crm/stages', ({ body }) => { if (!body.name?.trim()) throw bad('Dê um nome para a etapa.'); const quadroId = body.quadroId || 'qd1'; const s = { id: newId('s'), name: body.name.trim(), color: body.color || '#38bdf8', sortOrder: stages.filter((x) => x.quadroId === quadroId).length, isDefault: false, quadroId }; stages.push(s); return created({ stage: s }) })
  r.post('/crm/stages/reorder', ({ body }) => { (body.order || []).forEach((id, i) => { const s = stages.find((x) => x.id === id); if (s) s.sortOrder = i }); return { ok: true, stages: sortedStages(stages.filter((s) => (body.order || []).includes(s.id))) } })
  r.patch('/crm/stages/:id', ({ params, body }) => ({ stage: Object.assign(by(stages, params.id, 'Etapa'), body) }))
  r.delete('/crm/stages/:id', ({ params }) => { const s = by(stages, params.id, 'Etapa'); if (s.isDefault) throw new HttpError(400, 'DEFAULT_STAGE', 'A etapa de entrada não pode ser excluída.'); drop(stages, s.id); conversations.forEach((v) => { if (v.kanbanStageId === s.id) v.kanbanStageId = null }); return { ok: true } })
  r.get('/crm/quadros', ({ user }) => ({ habilitado: true, ...quadrosPayload(user) }))
  r.post('/crm/quadros', ({ body, user }) => {
    if (!String(body.nome || '').trim()) throw bad('Dê um nome para o quadro.')
    const q = { id: newId('qd'), nome: body.nome, ordem: quadros.length, padrao: false, entradaDeLeads: Boolean(body.entradaDeLeads), arquivado: false, createdAt: iso(Date.now()), updatedAt: iso(Date.now()) }
    if (q.entradaDeLeads) quadros.forEach((x) => { x.entradaDeLeads = false })
    quadros.push(q)
    ;(body.etapas?.length ? body.etapas : ['Novo']).forEach((e, i) => stages.push({ id: newId('s'), name: e.nome || e, color: e.cor || '#38bdf8', sortOrder: i, isDefault: false, quadroId: q.id }))
    equipes[q.id] = users.filter((u) => u.orgRole !== 'OWNER').map((u) => { const e = body.equipe?.find((x) => x.userId === u.id); return { userId: u.id, naEquipe: body.equipe ? Boolean(e) : true, permissao: e?.permissao || 'usar', recebeLeads: Boolean(e?.recebeLeads) } })
    return created({ quadro: q, ...quadrosPayload(user) })
  })
  r.post('/crm/quadros/reorder', ({ body, user }) => { (body.order || []).forEach((id, i) => { const q = quadros.find((x) => x.id === id); if (q) q.ordem = i }); return quadrosPayload(user) })
  r.patch('/crm/quadros/:id', ({ params, body, user }) => { const q = by(quadros, params.id, 'Quadro'); if (body.nome) q.nome = body.nome; if (body.entradaDeLeads) quadros.forEach((x) => { x.entradaDeLeads = x.id === q.id }); q.updatedAt = iso(Date.now()); return quadrosPayload(user) })
  const moveBoard = (q, stageId, only) => { let n = 0; conversations.forEach((v) => { if (boardOf(v) === q.id && (!only || only.includes(v.userId))) { moveStage(v, stageId); n++ } }); return n }
  r.put('/crm/quadros/:id/equipe', ({ params, body, user }) => {
    const q = by(quadros, params.id, 'Quadro')
    if (q.padrao) throw new HttpError(400, 'QUADRO_PADRAO', 'O quadro Principal é de cada conta: não tem equipe.')
    const saem = (body.equipe || []).filter((e) => e.naEquipe === false).map((e) => e.userId)
    const presos = conversations.filter((v) => boardOf(v) === q.id && saem.includes(v.userId)).length
    if (presos && !body.moverParaEtapaId) throw new HttpError(409, 'QUADRO_COM_CONTATOS', `Há ${presos} contato(s) de quem vai sair. Escolha para onde eles vão.`, { contatos: presos })
    const movidos = presos ? moveBoard(q, body.moverParaEtapaId, saem) : 0
    equipes[q.id] = (equipes[q.id] || []).map((e) => { const n = (body.equipe || []).find((x) => x.userId === e.userId); return n ? { ...e, naEquipe: n.naEquipe !== false, permissao: n.permissao || e.permissao, recebeLeads: n.recebeLeads ?? e.recebeLeads } : e })
    return { ok: true, movidos, ...quadrosPayload(user) }
  })
  r.post('/crm/quadros/:id/arquivar', ({ params, body, user }) => {
    const q = by(quadros, params.id, 'Quadro')
    if (q.padrao) throw new HttpError(400, 'QUADRO_PADRAO', 'O quadro Principal não pode ser arquivado.')
    if (q.entradaDeLeads) throw new HttpError(400, 'QUADRO_ENTRADA', 'Escolha outro quadro para receber os leads antes de arquivar este.')
    const n = conversations.filter((v) => boardOf(v) === q.id).length
    if (n && !body?.moverParaEtapaId) throw new HttpError(409, 'QUADRO_COM_CONTATOS', `Este quadro tem ${n} contato(s). Escolha para onde eles vão.`, { contatos: n })
    const movidos = n ? moveBoard(q, body.moverParaEtapaId) : 0
    q.arquivado = true
    return { ok: true, movidos, ...quadrosPayload(user) }
  })
  r.post('/crm/quadros/:id/desarquivar', ({ params, user }) => { by(quadros, params.id, 'Quadro').arquivado = false; return quadrosPayload(user) })

  const labels = new Set(['s1', 's4', 's6'])
  r.get('/crm/whatsapp-labels', () => {
    const rows = stages.filter((s) => s.quadroId === 'qd1').map((s) => ({ stageId: s.id, name: s.name, color: s.color, linked: labels.has(s.id), waLabelId: labels.has(s.id) ? s.id.slice(1) : null, waLabelName: labels.has(s.id) ? s.name : null }))
    const linkedCount = rows.filter((s) => s.linked).length + 1
    return { connection: { id: 'conn1', phone: OFFLINE_WA ? null : '5511900000001', instanceName: 'lumi-carlos', connected: !OFFLINE_WA }, qualified: { name: 'QUALIFICADO', kind: 'qualified', effect: 'Aplica tag no CRM → dispara LeadQualified → Meta', linked: true, waLabelId: '20', waLabelName: 'QUALIFICADO' }, stages: rows, linkedCount, pendingCount: rows.length + 1 - linkedCount }
  })
  r.post('/crm/whatsapp-labels/sync', () => { const missing = stages.filter((s) => s.quadroId === 'qd1' && !labels.has(s.id)); if (missing[0]) labels.add(missing[0].id); return { ok: true, linked: missing.slice(0, 1).map((s) => s.name), missing: missing.slice(1).map((s) => s.name), message: missing.length ? '1 etiqueta vinculada.' : 'Tudo vinculado.' } })

  // ── respostas rápidas e fluxos ──
  const qrMedia = {}
  const qrRow = (b, old = {}) => ({ ...old, shortcut: b.shortcut ?? old.shortcut, title: b.title ?? old.title, body: b.body ?? old.body ?? '', mediaType: b.mediaType ?? old.mediaType ?? 'none', mediaMime: b.mediaMime ?? old.mediaMime ?? null, mediaName: b.mediaName ?? old.mediaName ?? null, hasMedia: Boolean(b.mediaType ? b.mediaType !== 'none' : old.hasMedia) })
  r.get('/crm/quick-replies', () => ({ quickReplies: S.quickReplies }))
  r.post('/crm/quick-replies', ({ body }) => { const q = { id: newId('qr'), ...qrRow(body) }; if (body.mediaBase64) qrMedia[q.id] = body.mediaBase64; S.quickReplies.push(q); return created({ quickReply: q }) })
  r.put('/crm/quick-replies/:id', ({ params, body }) => { const q = by(S.quickReplies, params.id, 'Atalho'); Object.assign(q, qrRow(body, q)); if (body.mediaBase64) qrMedia[q.id] = body.mediaBase64; return { quickReply: q } })
  r.delete('/crm/quick-replies/:id', ({ params }) => { drop(S.quickReplies, params.id); return { ok: true } })
  r.get('/crm/quick-replies/:id/content', ({ params }) => { const q = by(S.quickReplies, params.id, 'Atalho'); const base64 = !q.hasMedia ? null : qrMedia[q.id] || { image: productImage('Mais vendido', 4), audio: voiceNote(6) }[q.mediaType]?.base64 || pdfDoc('Catalogo de verao').base64; return { quickReply: { ...q, mediaBase64: base64 } } })
  const { flows, flowRuns } = S
  r.get('/crm/flows', () => ({ flows }))
  r.post('/crm/flows', ({ body }) => { if (!body.name?.trim()) throw bad('Dê um nome para a automação.'); const f = { conditions: [], actions: [], cooldownPerContactHours: 24, quietHours: null, cancelIfHumanReplies: true, enabled: false, ...body, id: newId('f'), enabledAt: body.enabled ? iso(Date.now()) : null, createdAt: iso(Date.now()) }; flows.unshift(f); flowRuns[f.id] = []; return created({ flow: f }) })
  const flowTest = (f, conversationId) => { const v = conversations.find((x) => x.id === conversationId) || conversations[0]; if (!v) throw notFound('Conversa'); return { ok: true, detail: (f.actions || []).map((a) => ({ send_message: 'mensagem enviada', add_tag: 'tag adicionada', remove_tag: 'tag removida', move_stage: 'etapa alterada', assign_ai: 'agente ativado', set_status: 'status alterado', stop_flows: 'automações paradas' })[a.type] || a.type), conversationId: v.id, contactName: displayName(contactById(v.contactId)), message: 'Teste concluído. Nada foi enviado de verdade.' } }
  r.post('/crm/flows/test', ({ body }) => flowTest(body.flow || {}, body.conversationId))
  const editFlow = ({ params, body }) => { const f = by(flows, params.id, 'Automação'); const was = f.enabled; Object.assign(f, body, { id: f.id }); if (f.enabled !== was) f.enabledAt = f.enabled ? iso(Date.now()) : null; return { flow: f } }
  r.put('/crm/flows/:id', editFlow)
  r.patch('/crm/flows/:id', editFlow)
  r.delete('/crm/flows/:id', ({ params }) => { drop(flows, params.id); return { ok: true } })
  r.get('/crm/flows/:id/runs', ({ params }) => ({ runs: flowRuns[params.id] || [] }))
  r.post('/crm/flows/:id/test', ({ params, body }) => flowTest(by(flows, params.id, 'Automação'), body.conversationId))
  r.post('/crm/packs/import', ({ body }) => { (body.flows || []).forEach((f) => { const x = { conditions: [], actions: [], ...f, id: newId('f'), enabled: false, createdAt: iso(Date.now()) }; flows.unshift(x); flowRuns[x.id] = [] }); return { ok: true, created: { flows: body.flows?.length || 0, tags: 0, quickReplies: 0 }, message: 'Pacote importado.' } })

  // ── fila de espera ──
  r.get('/crm/waiting', () => { const itens = S.waiting.map(({ since, ...w }) => ({ ...w, minutos: Math.round((Date.now() - since) / MIN) })).sort((a, b) => b.minutos - a.minutos); return { total: itens.length, itens, avisos: S.waitingAlerts } })
  r.post('/crm/waiting/:id/close', ({ params }) => { drop(S.waiting, params.id); return { ok: true } })
  r.post('/crm/waiting/alerts/:id/retry', ({ params }) => { drop(S.waitingAlerts, params.id); return { ok: true, enviado: true } })
  r.post('/crm/waiting/alerts/:id/dismiss', ({ params }) => { drop(S.waitingAlerts, params.id); return { ok: true } })

  // ── agendadas, sincronização e resumo ──
  r.get('/crm/scheduled-messages', ({ query: q }) => ({ items: S.scheduled.filter((x) => (!q.status || q.status === 'all' || x.status === q.status) && (!q.batchId || x.batchId === q.batchId)).slice(0, Number(q.limit) || 200) }))
  r.post('/crm/scheduled-messages/:id/cancel', ({ params }) => { const x = by(S.scheduled, params.id, 'Agendamento'); x.status = 'canceled'; return { item: x } })
  r.post('/crm/scheduled-messages/batch/:id/cancel', ({ params }) => { const rows = S.scheduled.filter((x) => x.batchId === params.id && x.status === 'pending'); rows.forEach((x) => { x.status = 'canceled' }); return { cancelados: rows.length } })
  r.post('/crm/sync', () => {
    const started = Date.now()
    syncJob = { status: 'running', discoveryStatus: 'done', startedAt: iso(started), finishedAt: null, totalMessages: 0, doneChats: 0, totalChats: 80, etaSeconds: 16, retryAfter: null, error: null, _t: started }
    return { started: true, job: syncJob }
  })
  r.get('/crm/sync/status', () => {
    if (syncJob.status === 'running') {
      const p = Math.min(1, (Date.now() - syncJob._t) / 16000)
      Object.assign(syncJob, { doneChats: Math.round(80 * p), totalMessages: Math.round(5200 * p), etaSeconds: Math.round(16 * (1 - p)) })
      if (p >= 1) Object.assign(syncJob, { status: 'done', finishedAt: iso(Date.now()) })
    }
    const { _t, ...job } = syncJob
    return { job }
  })
  r.post('/crm/sync/cancel', () => { if (syncJob.status === 'running') Object.assign(syncJob, { status: 'cancelled', finishedAt: iso(Date.now()) }); return { ok: true, job: syncJob } })
  r.get('/crm/overview', ({ user }) => { const mine = conversations.filter((v) => visible(user, v) && v.status !== 'archived'); const n = (s) => mine.filter((v) => v.status === s).length; return { open: n('open'), pending: n('pending'), resolved: n('resolved'), unread: mine.filter((v) => v.unreadCount).length, contacts: mine.length, aiConfigured: true } })
}

import { useCallback, useEffect, useRef } from 'react'
import { sendCrmMessage, sendMessage } from '../../services/api.js'
import { onSocketEvent } from '../../services/socket.js'
import { isGroupChatId, parseGroupChatId } from '../../lib/chatGroups.js'
import { withLastMessage } from '../../lib/contactDisplay.js'
import { getCachedConversationMessages } from '../../lib/conversationMessagesCache.js'
import { revokeAudioPreview } from '../../lib/audioRecorder.js'
import { primeCrmMessageMediaCache } from '../crm/ChatMessageContent.jsx'
import { failReason, newId } from './chatHelpers.js'
import { addOutbox, getOutbox, patchOutbox, removeOutbox } from './conversationStore.js'
import { fetchGroupPage, fetchPage } from './useThread.js'

/** Uma fila por conversa: as mensagens chegam na ordem em que foram escritas. */
const chains = new Map()
const wait = (t) => new Promise((resolve) => setTimeout(resolve, t))
let pushMomentSent = false
/** Convite de notificações: espera a pessoa parar de digitar, para a janela não roubar o foco. */
export function pushMoment() {
  if (pushMomentSent) return
  pushMomentSent = true
  let last = Date.now()
  const touch = () => (last = Date.now())
  const events = ['keydown', 'pointerdown', 'input']
  events.forEach((e) => window.addEventListener(e, touch, true))
  const timer = setInterval(() => {
    const el = document.activeElement
    if (Date.now() - last < 4000 || el?.value || document.querySelector('[role=dialog],[role=menu]')) return
    clearInterval(timer)
    events.forEach((e) => window.removeEventListener(e, touch, true))
    window.dispatchEvent(new Event('vesto:push-moment'))
  }, 1000)
}

export const isMatch = (item, m) => m.fromMe && !m.deleted && String(m.body || '').trim() === item.body && (m.mediaKind || null) === item.mediaKind

/** Sem resposta não é falha: pode ter saído. O servidor respondeu com o motivo? Aí sim falhou. */
function unknownOutcome(err) {
  const res = err?.response
  return !res || ([502, 503, 504].includes(res.status) && !res.data?.error)
}

export function useSender({ userId, thread, inbox }) {
  const live = useRef({})
  useEffect(() => {
    live.current = { userId, thread, inbox }
  })

  const delivered = useCallback((id, item, message, conversation) => {
    const { thread: t, inbox: box } = live.current
    if (message) {
      if (item.attachment?.base64) primeCrmMessageMediaCache(message.id, item.attachment.mime, item.attachment.base64)
      // O servidor não devolve a duração do áudio gravado: guarda a que já sabemos.
      t.confirm(id, item.mediaDuration && !message.mediaDuration ? { ...message, mediaDuration: item.mediaDuration } : message)
    }
    removeOutbox(id, item.id)
    if (conversation) box.upsert(withLastMessage(conversation, message), { merge: true })
    pushMoment()
  }, [])

  const settleGroup = useCallback(async (id, jid, item) => {
    // O grupo entra numa fila de envio: o balão só sai quando a mensagem de verdade aparece.
    const from = new Date(item.timestamp).getTime() - 60_000
    for (const t of [2500, 5000, 10_000, 20_000, 40_000]) {
      await wait(t)
      try {
        const page = await fetchGroupPage(jid)
        if (!page.messages.some((m) => isMatch(item, m) && new Date(m.timestamp).getTime() > from)) continue
        await live.current.thread.refresh(id)
        removeOutbox(id, item.id)
        return
      } catch {
        /* tenta de novo na próxima volta */
      }
    }
  }, [])

  const deliverGroup = useCallback(async (id, item) => {
    const jid = parseGroupChatId(id)
    const a = item.attachment
    try {
      await sendMessage({ groupIds: [jid], body: item.body, mediaType: a?.type || 'none', mediaBase64: a?.base64, mediaMime: a?.mime, mediaName: a?.name })
    } catch (err) {
      patchOutbox(id, item.id, { status: 'failed', reason: unknownOutcome(err) ? 'Sem resposta do servidor. Confira no celular antes de reenviar.' : failReason(err) })
      return
    }
    patchOutbox(id, item.id, { status: 'sent' })
    live.current.inbox.patchGroup(jid, { lastMessage: item.body || a?.name || 'Arquivo', lastMessageAt: new Date().toISOString() })
    pushMoment()
    void settleGroup(id, jid, item)
  }, [settleGroup])

  const deliver = useCallback(
    async (id, itemId) => {
      const item = getOutbox(id).find((m) => m.id === itemId)
      if (!item) return
      if (isGroupChatId(id)) return deliverGroup(id, item)
      const known = new Set((getCachedConversationMessages(id, live.current.userId)?.messages || []).map((m) => m.id))
      const a = item.attachment
      const payload = { body: item.body }
      if (a) Object.assign(payload, { mediaType: a.type, mediaBase64: a.base64, mediaMime: a.mime, mediaName: a.name })
      if (item.quotedId) payload.quotedMessageId = item.quotedId
      try {
        const { data } = await sendCrmMessage(id, payload)
        delivered(id, item, data.message, data.conversation)
        return
      } catch (err) {
        if (!unknownOutcome(err)) {
          patchOutbox(id, itemId, { status: 'failed', reason: failReason(err) })
          return
        }
      }
      patchOutbox(id, itemId, { status: 'checking' })
      let answers = 0
      for (let i = 0; i < 6 && answers < 2; i++) {
        await wait(i ? 5000 : 1500)
        if (!getOutbox(id).some((m) => m.id === itemId)) return // o tempo real já confirmou
        try {
          const page = await fetchPage(id, { limit: 50 })
          answers += 1
          const hit = page.messages.find((m) => !known.has(m.id) && isMatch(item, m))
          if (hit) return delivered(id, item, hit)
        } catch {
          /* ainda sem conexão */
        }
      }
      patchOutbox(id, itemId, { status: 'failed', reason: answers ? 'A conexão caiu antes de enviar.' : 'Sem resposta do servidor. Confira no celular antes de reenviar.' })
    },
    [delivered, deliverGroup],
  )

  const enqueue = useCallback(
    (id, itemId) => {
      const next = (chains.get(id) || Promise.resolve()).then(() => deliver(id, itemId)).catch(() => patchOutbox(id, itemId, { status: 'failed', reason: '' }))
      chains.set(id, next)
    },
    [deliver],
  )

  const send = useCallback(
    (id, { body = '', attachment = null, replyTo = null }) => {
      const text = body.trim()
      if (!id || (!text && !attachment)) return false
      const item = {
        id: newId(),
        conversationId: id,
        fromMe: true,
        local: true,
        type: attachment?.type || 'text',
        mediaKind: attachment?.type || null,
        mediaMime: attachment?.mime || null,
        mediaName: attachment?.name || null,
        mediaDuration: attachment?.durationSeconds || null,
        body: text,
        attachment,
        quotedId: replyTo?.id || replyTo?.messageId || null,
        quoted: replyTo ? { messageId: replyTo.messageId || replyTo.id, fromMe: Boolean(replyTo.fromMe), body: String(replyTo.body || '').slice(0, 200) || 'Mensagem' } : null,
        status: 'pending',
        timestamp: new Date().toISOString(),
      }
      if (attachment?.base64) primeCrmMessageMediaCache(item.id, attachment.mime, attachment.base64)
      if (attachment) revokeAudioPreview(attachment)
      addOutbox(id, item)
      enqueue(id, item.id)
      return true
    },
    [enqueue],
  )

  const retry = useCallback(
    (id, itemId) => {
      patchOutbox(id, itemId, { status: 'pending', reason: '', timestamp: new Date().toISOString() })
      enqueue(id, itemId)
    },
    [enqueue],
  )

  // A mensagem pode chegar pelo tempo real antes da resposta do envio.
  useEffect(
    () =>
      onSocketEvent('crm:message', ({ conversationId, message }) => {
        if (!message?.fromMe) return
        const item = getOutbox(conversationId).find((m) => m.status === 'checking' && isMatch(m, message))
        if (item) removeOutbox(conversationId, item.id)
      }),
    [],
  )

  return { send, retry, discard: removeOutbox }
}

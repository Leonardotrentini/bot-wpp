import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCrmConversation, getCrmConversationMessages, getGroupMessages, markCrmConversationRead } from '../../services/api.js'
import { onSocketEvent, onSocketReconnect } from '../../services/socket.js'
import { isGroupChatId, mapGroupMessageToChat, parseGroupChatId } from '../../lib/chatGroups.js'
import { canKeepActiveConversation } from '../../lib/crmConversationScope.js'
import {
  appendCachedMessage,
  fetchConversationMessagesCached,
  getCachedConversationMessages,
  prefetchConversationMessages,
  setCachedConversationMessages,
} from '../../lib/conversationMessagesCache.js'

const GROUP_POLL_MS = 10_000
const EMPTY = { id: null, messages: [], status: 'loading', hasMore: false, newFrom: null }
const ms = (m) => new Date(m?.timestamp || 0).getTime()
const same = (a, b) => a.id === b.id || (b.messageId && a.messageId === b.messageId)

export async function fetchPage(conversationId, params = {}) {
  const { data } = await getCrmConversationMessages(conversationId, params)
  return { messages: data.messages || [], hasMore: Boolean(data.hasMore) }
}
export async function fetchGroupPage(groupJid) {
  const { data } = await getGroupMessages(groupJid, 100)
  return { messages: (data.messages || []).map(mapGroupMessageToChat).sort((a, b) => ms(a) - ms(b)), hasMore: false }
}

/** Página nova por cima do que já está na tela, sem perder o histórico carregado antes. */
function mergeTail(prev, page) {
  // A duração do áudio gravado aqui não volta do servidor.
  const known = prev.filter((m) => m.mediaDuration)
  const fresh = known.length ? page.map((m) => (m.mediaDuration ? m : { ...m, mediaDuration: known.find((k) => same(k, m))?.mediaDuration })) : page
  if (!prev.length || !fresh.length) return fresh.length ? fresh : prev
  const first = ms(fresh[0])
  const last = ms(fresh.at(-1))
  const extra = prev.filter((m) => !fresh.some((f) => same(m, f)))
  return [...extra.filter((m) => ms(m) < first), ...fresh, ...extra.filter((m) => ms(m) > last)]
}

/** A partir de qual mensagem o cliente escreveu enquanto você não olhava. */
function firstUnread(messages, count) {
  if (!count) return null
  let left = count
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].fromMe) return left < count ? messages[i + 1]?.id : null
    left -= 1
    if (!left) return messages[i].id
  }
  return messages[0]?.id || null
}

/** Mensagens da conversa aberta: carga, páginas antigas, tempo real e reserva. */
export function useThread({ activeId, userId, inbox, toast }) {
  const [state, setState] = useState(EMPTY)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const live = useRef({})
  const lastRead = useRef(new Map())
  const unreadAtOpen = useRef({ id: null, count: 0 })
  useEffect(() => {
    live.current = { activeId, userId, inbox, state }
  })

  const update = useCallback((id, fn) => {
    if (live.current.activeId !== id) return
    setState((s) => {
      const next = { ...(s.id === id ? s : { ...EMPTY, id }), ...fn(s.id === id ? s : { ...EMPTY, id }) }
      if (!isGroupChatId(id) && next.status === 'ready') setCachedConversationMessages(id, next, live.current.userId)
      return next
    })
  }, [])

  const markRead = useCallback((id) => {
    if (isGroupChatId(id) || !live.current.inbox.byId[id]?.unreadCount || document.visibilityState === 'hidden') return
    const now = Date.now()
    if (now - (lastRead.current.get(id) || 0) < 2000) return
    lastRead.current.set(id, now)
    markCrmConversationRead(id)
      .then(({ data }) => data.conversation && live.current.inbox.upsert(data.conversation, { list: false }))
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!activeId) return undefined
    let cancelled = false
    const id = activeId
    live.current.activeId = id
    const run = async () => {
      if (isGroupChatId(id)) {
        setState({ ...EMPTY, id })
        try {
          const page = await fetchGroupPage(parseGroupChatId(id))
          if (!cancelled) setState({ id, ...page, status: 'ready', newFrom: null })
        } catch {
          if (!cancelled) setState({ ...EMPTY, id, status: 'error' })
        }
        return
      }
      const cached = getCachedConversationMessages(id, userId)
      const known = live.current.inbox.byId[id]
      unreadAtOpen.current = { id, count: known?.unreadCount || 0 }
      setState(cached?.messages?.length ? { id, messages: cached.messages, hasMore: cached.hasMore, status: 'ready', newFrom: null } : { ...EMPTY, id })
      // Conversa e mensagens ao mesmo tempo; o acesso é conferido antes de mostrar.
      const loading = fetchConversationMessagesCached(id, fetchPage, { force: true, userId })
      loading.catch(() => {})
      try {
        if (!known) {
          const { data } = await getCrmConversation(id)
          if (cancelled) return
          const convo = data?.conversation
          if (!convo || !canKeepActiveConversation(convo, live.current.inbox.scope)) {
            setState({ ...EMPTY, id, status: 'denied' })
            return
          }
          unreadAtOpen.current = { id, count: convo.unreadCount || 0 }
          live.current.inbox.upsert(convo)
        }
        const page = await loading
        if (cancelled) return
        update(id, (s) => {
          const messages = mergeTail(s.messages, page.messages)
          return { messages, status: 'ready', hasMore: messages.length > page.messages.length && s.messages.length ? s.hasMore : page.hasMore, newFrom: firstUnread(messages, unreadAtOpen.current.count) }
        })
        markRead(id)
      } catch (err) {
        if (cancelled) return
        const denied = [403, 404].includes(err?.response?.status)
        setState((s) => (s.id === id && s.status === 'ready' && !denied ? s : { ...EMPTY, id, status: denied ? 'denied' : 'error' }))
      }
    }
    run()
    return () => {
      cancelled = true
    }
  }, [activeId, userId, attempt, update, markRead])

  const refresh = useCallback(
    async (id = live.current.activeId) => {
      if (!id) return
      try {
        const page = isGroupChatId(id) ? await fetchGroupPage(parseGroupChatId(id)) : await fetchPage(id, { limit: 50 })
        update(id, (s) => (isGroupChatId(id) ? { ...page, status: 'ready' } : { messages: mergeTail(s.messages, page.messages), status: 'ready', hasMore: s.messages.length > page.messages.length ? s.hasMore : page.hasMore }))
        markRead(id)
      } catch {
        /* a próxima atualização resolve */
      }
    },
    [update, markRead],
  )

  const loadOlder = useCallback(async () => {
    const { activeId: id, state: s } = live.current
    if (!id || !s.messages.length) return
    setLoadingOlder(true)
    try {
      const page = await fetchPage(id, { limit: 50, before: s.messages[0].timestamp })
      update(id, (prev) => ({ messages: [...page.messages.filter((m) => !prev.messages.some((p) => p.id === m.id)), ...prev.messages], hasMore: page.hasMore }))
    } catch {
      toast.error('Não deu para carregar as mensagens antigas.')
    } finally {
      setLoadingOlder(false)
    }
  }, [toast, update])

  /** Mensagem confirmada pelo servidor: na tela se a conversa está aberta, sempre no cache. */
  const confirm = useCallback(
    (id, message) => {
      appendCachedMessage(id, message, live.current.userId)
      update(id, (s) => ({ messages: s.messages.some((m) => same(m, message)) ? s.messages.map((m) => (same(m, message) ? { ...m, ...message } : m)) : [...s.messages, message] }))
    },
    [update],
  )
  const patchMessage = useCallback((id, messageId, data) => update(id, (s) => ({ messages: s.messages.map((m) => (m.id === messageId ? { ...m, ...data } : m)) })), [update])

  useEffect(() => {
    const offs = [
      onSocketEvent('crm:message', ({ conversationId, message }) => {
        if (!message || conversationId !== live.current.activeId) return
        confirm(conversationId, message)
        markRead(conversationId)
      }),
      onSocketEvent('crm:message_status', ({ conversationId, message }) => {
        if (message) update(conversationId, (s) => ({ messages: s.messages.map((m) => (same(m, message) ? { ...m, ...message } : m)) }))
      }),
      onSocketEvent('crm:delivery_failed', ({ conversationId }) => {
        if (conversationId === live.current.activeId) toast.error('Uma mensagem automática não saiu nesta conversa.')
      }),
      onSocketEvent('crm:sdr_draft', (p) => {
        if (p?.draft?.status === 'sent' && p.conversationId === live.current.activeId) refresh(p.conversationId)
      }),
      onSocketReconnect(() => refresh()),
    ]
    const onVisible = () => document.visibilityState === 'visible' && live.current.activeId && markRead(live.current.activeId)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      offs.forEach((off) => off?.())
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [confirm, markRead, refresh, toast, update])

  useEffect(() => {
    if (!isGroupChatId(activeId)) return undefined
    const t = setInterval(() => refresh(activeId), GROUP_POLL_MS)
    return () => clearInterval(t)
  }, [activeId, refresh])

  // Reserva: a lista já sabe de uma mensagem que a conversa aberta ainda não tem.
  const own = state.id === activeId ? state : null
  const listAt = activeId && !isGroupChatId(activeId) ? inbox.byId[activeId]?.lastMessageAt : null
  const lastAt = own?.status === 'ready' ? ms(own.messages.at(-1)) : null
  useEffect(() => {
    if (lastAt != null && listAt && new Date(listAt).getTime() > lastAt + 1000) refresh(activeId)
    // Só quando a lista muda: a própria releitura não pode disparar outra.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listAt])

  // Mensagem que o servidor ainda não confirmou: relê algumas vezes, para o relógio não ficar preso se o aviso se perder.
  const pendingId = own?.messages.slice(-50).findLast((m) => m.status === 'pending')?.id || null
  useEffect(() => {
    if (!pendingId || isGroupChatId(activeId)) return undefined
    const timers = [8000, 25000, 60000].map((after) => setTimeout(() => refresh(activeId), after))
    return () => timers.forEach(clearTimeout)
  }, [activeId, pendingId, refresh])

  // Aberta e com não lidas (abriu pelo endereço, chegou mensagem com a tela à vista): marca como lida.
  const unread = activeId ? inbox.byId[activeId]?.unreadCount || 0 : 0
  const ready = own?.status === 'ready'
  useEffect(() => {
    if (!unread || !ready) return undefined
    const t = setTimeout(() => markRead(activeId), Math.max(0, 2000 - (Date.now() - (lastRead.current.get(activeId) || 0))))
    return () => clearTimeout(t)
  }, [activeId, unread, ready, markRead])

  const prefetch = useCallback((id) => !isGroupChatId(id) && prefetchConversationMessages(id, fetchPage, live.current.userId), [])

  return useMemo(
    () => ({ messages: own?.messages || EMPTY.messages, status: own?.status || 'loading', hasMore: Boolean(own?.hasMore), newFrom: own?.newFrom || null, loadingOlder, loadOlder, refresh, confirm, patchMessage, prefetch, retry: () => setAttempt((n) => n + 1) }),
    [own, loadingOlder, loadOlder, refresh, confirm, patchMessage, prefetch],
  )
}

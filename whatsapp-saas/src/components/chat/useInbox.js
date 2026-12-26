import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchOrgMembers, getCrmConversations, getGroups } from '../../services/api.js'
import { onSocketEvent, onSocketReconnect } from '../../services/socket.js'
import { dedupeGroupsByJid, groupToListItem, isMonitoredGroup } from '../../lib/chatGroups.js'
import { getCachedConversationsList, mirrorConversationsListCache } from '../../lib/conversationsListCache.js'
import { keepLastStatus, mergeIncomingConversation, withLastMessage } from '../../lib/contactDisplay.js'
import { isConversationInScope } from '../../lib/crmConversationScope.js'

/** Reserva para quando o tempo real cai. */
const INBOX_POLL_MS = 20_000
const GROUPS_POLL_MS = 30_000
const FIRST_PAGE = 100
const NEXT_PAGE = 30
const EMPTY = { byId: {}, ids: [], status: 'loading', hasMore: false, fetched: 0 }

const time = (c) => (c?.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0)
const index = (byId, rows) => ({ ...byId, ...Object.fromEntries(rows.map((c) => [c.id, c])) })

/**
 * Lista de conversas: `byId` guarda tudo que já foi visto (a conversa aberta não some
 * quando sai do filtro) e `ids` diz o que está na lista agora.
 */
export function useInbox({ user, isOrgOwner, query, filters, archived }) {
  const userId = user?.id
  const [state, setState] = useState(EMPTY)
  const [allGroups, setAllGroups] = useState([])
  const [members, setMembers] = useState([])
  const [loadingMore, setLoadingMore] = useState(false)
  const seq = useRef(0)

  const params = useMemo(() => {
    const p = { includeTotal: 0 }
    if (query.trim()) p.q = query.trim()
    if (filters.tagId) p.tagId = filters.tagId
    if (filters.stageId) p.stageId = filters.stageId
    if (isOrgOwner && filters.sellerUserId) p.sellerUserId = filters.sellerUserId
    if (archived) p.status = 'archived'
    return p
  }, [query, filters.tagId, filters.stageId, filters.sellerUserId, isOrgOwner, archived])
  const narrow = Boolean(params.q || params.tagId || params.stageId || params.sellerUserId || archived)

  const scope = useMemo(
    () => ({ userId, isOrgOwner, filterSellerUserId: filters.sellerUserId || '', orgUserIds: [userId, ...members.map((m) => m.userId)].filter(Boolean) }),
    [userId, isOrgOwner, filters.sellerUserId, members],
  )
  const live = useRef({ scope, narrow, params })
  const stateRef = useRef(state)
  useEffect(() => {
    live.current = { scope, narrow, params }
    stateRef.current = state
  })

  const loadGroups = useCallback(async () => {
    try {
      const { data } = await getGroups()
      setAllGroups(dedupeGroupsByJid((data.groups || []).filter(isMonitoredGroup), userId))
    } catch {
      /* os grupos que já estão na tela continuam */
    }
  }, [userId])

  const load = useCallback(
    async ({ silent = true } = {}) => {
      const mine = ++seq.current
      if (!silent) setState((s) => ({ ...s, status: 'loading' }))
      try {
        const { data } = await getCrmConversations({ ...params, limit: FIRST_PAGE, offset: 0 })
        if (mine !== seq.current) return
        const rows = data.conversations || []
        setState((s) => {
          // O que já foi carregado além da primeira página continua na lista.
          const fresh = new Set(rows.map((c) => c.id))
          const oldest = time(rows.at(-1))
          const full = rows.length >= FIRST_PAGE
          const extra = s.status === 'ready' && full ? s.ids.filter((id) => !fresh.has(id) && time(s.byId[id]) < oldest) : []
          return {
            byId: index(s.byId, rows),
            ids: [...rows.map((c) => c.id), ...extra],
            status: 'ready',
            hasMore: extra.length ? s.hasMore : full,
            fetched: extra.length ? s.fetched : rows.length,
          }
        })
        if (!archived) mirrorConversationsListCache(rows, params, userId)
      } catch {
        if (mine !== seq.current) return
        // Com a lista na tela, uma falha de fundo não assusta: a próxima tentativa resolve.
        setState((s) => (s.status === 'ready' ? s : { ...s, status: 'error' }))
      }
    },
    [params, archived, userId],
  )

  const loadMore = useCallback(async () => {
    const { hasMore, fetched } = stateRef.current
    if (!hasMore) return true
    setLoadingMore(true)
    try {
      const { data } = await getCrmConversations({ ...params, limit: NEXT_PAGE, offset: fetched })
      if (live.current.params !== params) return true
      const rows = data.conversations || []
      setState((s) => {
        const known = new Set(s.ids)
        return {
          ...s,
          byId: index(s.byId, rows),
          ids: [...s.ids, ...rows.filter((c) => !known.has(c.id)).map((c) => c.id)],
          hasMore: rows.length >= NEXT_PAGE,
          fetched: fetched + rows.length,
        }
      })
      return true
    } catch {
      return false
    } finally {
      setLoadingMore(false)
    }
  }, [params])

  useEffect(() => {
    const cached = archived ? null : getCachedConversationsList(params, userId)
    setState((s) => ({
      ...EMPTY,
      byId: cached ? index(s.byId, cached) : s.byId,
      ...(cached?.length && { ids: cached.map((c) => c.id), status: 'ready', hasMore: cached.length >= FIRST_PAGE, fetched: cached.length }),
    }))
    const t = setTimeout(load, params.q ? 350 : 0)
    return () => clearTimeout(t)
  }, [load, params, archived, userId])

  useEffect(() => {
    loadGroups()
    const visible = (fn) => () => document.visibilityState !== 'hidden' && fn()
    const a = setInterval(visible(load), INBOX_POLL_MS)
    const b = setInterval(visible(loadGroups), GROUPS_POLL_MS)
    const onVisible = visible(load)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(a)
      clearInterval(b)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [load, loadGroups])

  useEffect(() => {
    if (!isOrgOwner) return undefined
    let alive = true
    fetchOrgMembers()
      .then((res) => alive && setMembers(res?.members || []))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [isOrgOwner])

  /** Guarda a conversa e, sem filtro ligado, põe na lista. */
  const upsert = useCallback((conv, { merge = false, list = true } = {}) => {
    if (!conv?.id) return
    setState((s) => ({
      ...s,
      byId: { ...s.byId, [conv.id]: merge ? mergeIncomingConversation(s.byId[conv.id], conv) : keepLastStatus(s.byId[conv.id], conv) },
      ids: !list || live.current.narrow || s.ids.includes(conv.id) ? s.ids : [conv.id, ...s.ids],
    }))
  }, [])
  const patch = useCallback((id, fn) => {
    setState((s) => (s.byId[id] ? { ...s, byId: { ...s.byId, [id]: fn(s.byId[id]) } } : s))
  }, [])
  const patchContact = useCallback((contactId, fn) => {
    setState((s) => {
      const hits = Object.values(s.byId).filter((c) => c.contact?.id === contactId)
      return hits.length ? { ...s, byId: index(s.byId, hits.map((c) => ({ ...c, contact: fn(c.contact) }))) } : s
    })
  }, [])
  const patchAllContacts = useCallback((fn) => {
    setState((s) => ({ ...s, byId: Object.fromEntries(Object.entries(s.byId).map(([id, c]) => [id, c.contact ? { ...c, contact: fn(c.contact) } : c])) }))
  }, [])
  const remove = useCallback((test) => {
    setState((s) => {
      const gone = Object.values(s.byId).filter(test).map((c) => c.id)
      if (!gone.length) return s
      const byId = { ...s.byId }
      gone.forEach((id) => delete byId[id])
      return { ...s, byId, ids: s.ids.filter((id) => !gone.includes(id)) }
    })
  }, [])
  const patchGroup = useCallback((jid, data) => setAllGroups((prev) => prev.map((g) => (g.id === jid ? { ...g, ...data } : g))), [])

  useEffect(() => {
    const onConversation = ({ conversation, message }) => conversation && isConversationInScope(conversation, live.current.scope) && upsert(withLastMessage(conversation, message), { merge: true })
    const offs = [
      onSocketEvent('crm:message', onConversation),
      onSocketEvent('crm:conversation', onConversation),
      onSocketEvent('crm:message_status', ({ conversationId, messageId, status }) =>
        patch(conversationId, (c) => (c.lastMessageId === messageId ? { ...c, lastMessageStatus: status } : c)),
      ),
      onSocketEvent('crm:conversation_removed', ({ conversationId, contactId }) => remove((c) => c.id === conversationId || (contactId && c.contact?.id === contactId))),
      onSocketEvent('crm:handoff', () => load()),
      onSocketReconnect(() => load()),
    ]
    return () => offs.forEach((off) => off?.())
  }, [upsert, patch, remove, load])

  const groups = useMemo(() => allGroups.filter((g) => !filters.sellerUserId || g.ownerUserId === filters.sellerUserId).map(groupToListItem), [allGroups, filters.sellerUserId])
  const conversations = useMemo(() => state.ids.map((id) => state.byId[id]).filter(Boolean), [state.ids, state.byId])
  const direct = useMemo(() => conversations.filter((c) => isConversationInScope(c, scope) && !String(c.remoteJid || '').endsWith('@g.us')), [conversations, scope])

  return { byId: state.byId, conversations: direct, groups, members, scope, status: state.status, hasMore: state.hasMore, loaded: state.fetched, loadingMore, load, loadMore, upsert, patch, patchContact, patchAllContacts, remove, patchGroup, loadGroups }
}

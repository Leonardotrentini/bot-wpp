import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCrmConversations } from '../../../services/api.js'
import { onSocketEvent, onSocketReconnect } from '../../../services/socket.js'
import { mergeIncomingConversation, withLastMessage } from '../../../lib/contactDisplay.js'
import { isConversationInScope } from '../../../lib/crmConversationScope.js'
import { CRM_CONVERSATIONS_LIST_PARAMS, mirrorConversationsListCache } from '../../../lib/conversationsListCache.js'

export const PAGE = 200
const AUTO_LIMIT = 1000
const POLL_MS = 25_000

const at = (c) => (c?.lastMessageAt ? new Date(c.lastMessageAt).getTime() : 0)
const byRecent = (a, b) => at(b) - at(a)
const isGone = (c) => c.status === 'archived' || c.contact?.archived === true
const EMPTY = { key: '', status: 'loading', rows: [], total: null, loaded: 0, cap: AUTO_LIMIT, complete: false, loadingMore: false, pageFailed: false, staleSince: null, unstagedTotal: null }

/** Junta por código, sem repetir e sem trocar o objeto que não mudou. */
function join(prev, incoming) {
  const map = new Map(prev.map((c) => [c.id, c]))
  for (const c of incoming) {
    const old = map.get(c.id)
    map.set(c.id, old && JSON.stringify(old) === JSON.stringify(c) ? old : c)
  }
  return [...map.values()].sort(byRecent)
}

/**
 * Conversas de um quadro: primeira página na hora, o resto em segundo plano (uma página por vez, até 1.000)
 * e a primeira relida no fim. Nunca filtra por etapa: contas da equipe usam cópias das etapas, com código próprio.
 */
export function useBoardConversations({ userId, params, unstagedParams, enabled, scopeRef, accepts }) {
  const key = useMemo(() => JSON.stringify([userId, params]), [userId, params])
  const [state, setState] = useState(EMPTY)
  const stateRef = useRef(state)
  const runRef = useRef(0)
  const busyRef = useRef(false)
  const okAtRef = useRef(null)
  const frozenRef = useRef(null)
  /** Mudança feita aqui e ainda não confirmada: leitura antiga não pode desfazer. */
  const localRef = useRef(new Map())
  const acceptsRef = useRef(accepts)
  const snapshots = useRef(new Map())

  useEffect(() => {
    acceptsRef.current = accepts
  })

  const update = useCallback((fn) => {
    // Durante um arrasto nada muda na tela: tirar o cartão do lugar cancelaria o gesto.
    if (frozenRef.current) {
      frozenRef.current.push(fn)
      return
    }
    const next = fn(stateRef.current)
    if (next === stateRef.current) return
    stateRef.current = next
    setState(next)
  }, [])

  const freeze = useCallback(
    (on) => {
      if (on) {
        frozenRef.current = frozenRef.current || []
        return
      }
      const queue = frozenRef.current || []
      frozenRef.current = null
      queue.forEach(update)
    },
    [update],
  )

  const guard = useCallback((rows, startedAt) => {
    return rows.map((c) => {
      const local = localRef.current.get(c.id)
      if (!local) return c
      if (!local.settledAt || startedAt <= local.settledAt) return { ...c, ...local.patch }
      localRef.current.delete(c.id)
      return c
    })
  }, [])

  /** Relê só a primeira página e encaixa no que já está na tela. */
  const refreshFirst = useCallback(
    async (run) => {
      const startedAt = Date.now()
      const { data } = await getCrmConversations({ ...params, limit: PAGE, offset: 0, includeTotal: 0 })
      if (run !== runRef.current) return
      const page = guard(data?.conversations || [], startedAt)
      okAtRef.current = Date.now()
      update((s) => {
        const ids = new Set(page.map((c) => c.id))
        const oldest = page.length < PAGE ? -Infinity : Math.min(...page.map(at))
        // Mais recente que a última da página e fora dela: saiu do quadro (excluída, arquivada ou movida por outra pessoa).
        const kept = s.rows.filter((c) => ids.has(c.id) || localRef.current.has(c.id) || at(c) < oldest)
        const rows = join(kept, page)
        // Incompleto, o total é o que o servidor contou: a linha nova pode ser de uma página que ainda não veio.
        return { ...s, status: 'ready', rows, total: s.complete ? rows.length : s.total, staleSince: null }
      })
      if (!params.sellerUserId && !params.quadroId && !params.tagId && !params.q) {
        mirrorConversationsListCache(data?.conversations || [], CRM_CONVERSATIONS_LIST_PARAMS, userId)
      }
    },
    [params, guard, update, userId],
  )

  const loadRest = useCallback(
    async (run) => {
      if (busyRef.current === run) return
      busyRef.current = run
      update((s) => ({ ...s, loadingMore: true, pageFailed: false }))
      try {
        for (;;) {
          const { loaded, total, cap } = stateRef.current
          if (loaded >= total || loaded >= cap) break
          const startedAt = Date.now()
          const { data } = await getCrmConversations({ ...params, limit: PAGE, offset: loaded, includeTotal: 0 })
          if (run !== runRef.current) return
          const raw = data?.conversations || []
          const page = guard(raw, startedAt)
          const end = raw.length < PAGE
          update((s) => ({ ...s, rows: join(s.rows, page), loaded: end ? Math.max(s.total, loaded + raw.length) : loaded + raw.length }))
          // Congelado por um arrasto: espera soltar antes de pedir a próxima.
          while (frozenRef.current && run === runRef.current) await new Promise((r) => setTimeout(r, 200))
          if (run !== runRef.current) return
          if (end) break
        }
        await refreshFirst(run)
        if (run !== runRef.current) return
        update((s) => {
          const complete = s.loaded >= s.total
          return { ...s, loadingMore: false, complete, total: complete ? s.rows.length : s.total }
        })
      } catch {
        if (run === runRef.current) update((s) => ({ ...s, loadingMore: false, pageFailed: true }))
      } finally {
        if (busyRef.current === run) busyRef.current = false
      }
    },
    [params, guard, update, refreshFirst],
  )

  const open = useCallback(async () => {
    const run = ++runRef.current
    frozenRef.current = null
    const saved = snapshots.current.get(key)
    update((s) => (s.key === key && s.status === 'ready' ? s : saved ? { ...saved, loadingMore: false } : { ...EMPTY, key }))
    const startedAt = Date.now()
    try {
      const { data } = await getCrmConversations({ ...params, limit: PAGE, offset: 0 })
      if (run !== runRef.current) return
      const raw = data?.conversations || []
      const page = guard(raw, startedAt)
      const total = Math.max(Number(data?.total) || 0, raw.length)
      const complete = raw.length >= total
      okAtRef.current = Date.now()
      update((s) => ({ ...EMPTY, key, status: 'ready', rows: complete ? join([], page) : join(s.rows, page), total, loaded: raw.length, complete }))
      if (!params.sellerUserId && !params.quadroId && !params.tagId && !params.q) mirrorConversationsListCache(raw, CRM_CONVERSATIONS_LIST_PARAMS, userId)
      if (complete) return
      void loadRest(run)
      if (unstagedParams) {
        getCrmConversations({ ...unstagedParams, limit: PAGE, offset: 0 })
          .then((res) => {
            if (run !== runRef.current) return
            const rows = guard(res.data?.conversations || [], startedAt)
            update((s) => ({ ...s, rows: join(s.rows, rows), unstagedTotal: Number(res.data?.total) || 0 }))
          })
          .catch(() => {})
      }
    } catch {
      if (run !== runRef.current) return
      update((s) => (s.rows.length ? { ...s, staleSince: okAtRef.current || Date.now() } : { ...EMPTY, key, status: 'error' }))
    }
  }, [key, params, unstagedParams, guard, update, loadRest, userId])

  const refresh = useCallback(async () => {
    const s = stateRef.current
    if (s.status !== 'ready' || s.key !== key) return open()
    if (busyRef.current || frozenRef.current) return undefined
    const run = runRef.current
    try {
      await refreshFirst(run)
    } catch {
      if (run === runRef.current) update((x) => ({ ...x, staleSince: x.staleSince || okAtRef.current || Date.now() }))
    }
    return undefined
  }, [key, open, refreshFirst, update])

  useEffect(() => {
    if (!enabled) return undefined
    void open()
    const saved = snapshots.current
    return () => {
      runRef.current += 1
      const s = stateRef.current
      if (s.key === key && s.status === 'ready') saved.set(key, s)
      if (saved.size > 6) saved.delete(saved.keys().next().value)
    }
  }, [enabled, open, key])

  const refreshRef = useRef(refresh)
  useEffect(() => {
    refreshRef.current = refresh
  })
  useEffect(() => {
    if (!enabled) return undefined
    const tick = () => {
      if (document.visibilityState === 'visible') void refreshRef.current()
    }
    const timer = setInterval(tick, POLL_MS)
    document.addEventListener('visibilitychange', tick)
    const offReconnect = onSocketReconnect(tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
      offReconnect?.()
    }
  }, [enabled])

  const remove = useCallback(
    (match) => {
      update((s) => {
        const rows = s.rows.filter((c) => !match(c))
        const n = s.rows.length - rows.length
        return n ? { ...s, rows, total: s.total == null ? null : Math.max(0, s.total - n) } : s
      })
    },
    [update],
  )

  useEffect(() => {
    const onConversation = ({ conversation: incoming, message }) => {
      const conversation = withLastMessage(incoming, message)
      if (!conversation || !isConversationInScope(conversation, scopeRef.current)) return
      if (isGone(conversation)) {
        remove((c) => c.id === conversation.id)
        return
      }
      const [row] = guard([conversation], localRef.current.get(conversation.id)?.settledAt ? Date.now() : 0)
      update((s) => {
        if (s.status !== 'ready') return s
        const old = s.rows.find((c) => c.id === row.id)
        if (!old && !acceptsRef.current(row)) return s
        const rows = join(s.rows, [mergeIncomingConversation(old, row)])
        return { ...s, rows, total: s.complete ? rows.length : s.total }
      })
    }
    const offs = [
      onSocketEvent('crm:conversation', onConversation),
      onSocketEvent('crm:message', onConversation),
      onSocketEvent('crm:message_status', ({ conversationId, messageId, status }) =>
        update((s) => (s.rows.some((c) => c.id === conversationId && c.lastMessageId === messageId) ? { ...s, rows: s.rows.map((c) => (c.id === conversationId ? { ...c, lastMessageStatus: status } : c)) } : s)),
      ),
      onSocketEvent('crm:conversation_removed', ({ conversationId, contactId }) => remove((c) => c.id === conversationId || (contactId && c.contact?.id === contactId))),
    ]
    return () => offs.forEach((off) => off?.())
  }, [guard, remove, scopeRef, update])

  /** Troca campos de uma conversa só na tela. */
  const patchRow = useCallback((id, patch) => update((s) => ({ ...s, rows: s.rows.map((c) => (c.id === id ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c)) })), [update])

  /** Mostra na hora, grava, e volta atrás se o servidor recusar. */
  const saveRow = useCallback(
    async (conv, patch, save) => {
      const before = Object.fromEntries(Object.keys(patch).map((k) => [k, conv[k]]))
      const mark = { patch, settledAt: null }
      localRef.current.set(conv.id, mark)
      patchRow(conv.id, patch)
      try {
        const res = await save()
        mark.settledAt = Date.now()
        return res
      } catch (err) {
        if (localRef.current.get(conv.id) === mark) {
          localRef.current.delete(conv.id)
          patchRow(conv.id, before)
        }
        throw err
      }
    },
    [patchRow],
  )

  const restore = useCallback(
    (conv) => update((s) => (s.rows.some((c) => c.id === conv.id) ? s : { ...s, rows: join(s.rows, [conv]), total: s.total == null ? null : s.total + 1 })),
    [update],
  )

  const loadMore = useCallback(() => {
    update((s) => ({ ...s, cap: Math.max(s.cap, s.loaded) + (s.loaded >= s.cap ? PAGE : 0) }))
    void loadRest(runRef.current)
  }, [loadRest, update])

  const current = state.key === key ? state : { ...EMPTY, key }
  return { ...current, reload: open, refresh, loadMore, patchRow, saveRow, remove, restore, freeze }
}

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from './AuthContext.jsx'
import { useReminderAlerts } from './ReminderAlertsContext.jsx'
import { useSdrDraftAlerts } from './SdrDraftAlertsContext.jsx'
import { getCrmConversation, getCrmWaiting, getWhatsAppStatus } from '../services/api.js'
import { agentsV2 } from '../services/agentsV2Api.js'
import { onSocketEvent, onSocketReconnect } from '../services/socket.js'
import { contactTitle } from '../lib/contactDisplay.js'
import { resolveUseRealApi } from '../lib/runtimeEnv.js'

const AttentionContext = createContext(null)
const POLL_MS = 30_000

/** O que o status do WhatsApp significa para quem usa (ESPECIFICACAO 1.3). */
function readWhatsApp(data) {
  if (!data) return { state: 'unknown' }
  const s = data.syncState
  if (!data.connected) return { state: 'off', data }
  if (data.stale === true || s === 'needs_qr') return { state: 'needs_qr', data }
  if (data.syncDead === true || s === 'dead') return { state: 'stopped', data }
  if (data.delayed || data.recovering || s === 'delayed' || s === 'recovering') return { state: 'late', data }
  return { state: 'ok', data }
}

/** Sino "Precisa de você" e situação do WhatsApp, para o painel inteiro. */
export function AttentionProvider({ children }) {
  const { user } = useAuth()
  const { alerts, failed: remindersFailed } = useReminderAlerts()
  const { drafts: sdrDrafts, failed: sdrFailed, refresh: refreshSdr } = useSdrDraftAlerts()
  const [waiting, setWaiting] = useState({ items: [], failed: false })
  const [agentDrafts, setAgentDrafts] = useState({ items: [], failed: false })
  const [names, setNames] = useState({})
  const [whatsapp, setWhatsapp] = useState({ state: 'unknown' })
  const [unread, setUnread] = useState(null)
  const [ready, setReady] = useState(false)
  const asked = useRef(new Set())
  const live = resolveUseRealApi() && Boolean(user?.id)

  const refresh = useCallback(async () => {
    if (!live) return
    // 403/404: recurso que esta conta não tem. Só o resto é falha de verdade.
    const read = (promise, pick, set) =>
      promise
        .then((res) => set({ items: pick(res.data) || [], failed: false }))
        .catch((err) => set((prev) => ([403, 404].includes(err?.response?.status) ? { items: [], failed: false } : { ...prev, failed: true })))
    await Promise.all([
      read(getCrmWaiting(), (d) => d?.itens, setWaiting),
      read(agentsV2.pendingDrafts(), (d) => d?.items, setAgentDrafts),
    ])
    setReady(true)
  }, [live])

  const refreshWhatsapp = useCallback(async () => {
    if (!live) return
    try {
      const { data } = await getWhatsAppStatus()
      setWhatsapp(readWhatsApp(data))
    } catch {
      /* mantém a última situação conhecida */
    }
  }, [live])

  useEffect(() => {
    if (!live) return undefined
    const all = () => {
      if (document.visibilityState !== 'visible') return
      refresh()
      refreshWhatsapp()
    }
    all()
    const timer = setInterval(all, POLL_MS)
    const onInbox = (e) => setUnread(e.detail.unread)
    const onWa = (e) => (e.detail ? setWhatsapp(readWhatsApp(e.detail)) : refreshWhatsapp())
    const offReconnect = onSocketReconnect(all)
    const offHandoff = onSocketEvent('crm:handoff', all)
    document.addEventListener('visibilitychange', all)
    window.addEventListener('vesto:inbox', onInbox)
    window.addEventListener('vesto:whatsapp', onWa)
    window.addEventListener('vesto:attention', all)
    return () => {
      clearInterval(timer)
      offReconnect?.()
      offHandoff?.()
      document.removeEventListener('visibilitychange', all)
      window.removeEventListener('vesto:inbox', onInbox)
      window.removeEventListener('vesto:whatsapp', onWa)
      window.removeEventListener('vesto:attention', all)
    }
  }, [live, refresh, refreshWhatsapp])

  const suggestions = useMemo(
    () => [
      ...agentDrafts.items.map((d) => ({ ...d, kind: 'agent' })),
      ...sdrDrafts.map((d) => ({ ...d, kind: 'sdr' })),
    ],
    [agentDrafts.items, sdrDrafts],
  )

  // As sugestões chegam sem nome: busca uma vez por conversa.
  useEffect(() => {
    if (!live) return
    for (const { conversationId: id, leadName } of suggestions.slice(0, 20)) {
      if (!id || leadName || asked.current.has(id)) continue
      asked.current.add(id)
      getCrmConversation(id)
        .then(({ data }) => {
          const conv = data?.conversation || data
          setNames((n) => ({ ...n, [id]: { name: contactTitle(conv?.contact), avatar: conv?.contact?.avatarUrl } }))
        })
        .catch(() => {})
    }
  }, [live, suggestions])

  const value = useMemo(() => {
    const named = suggestions.map((d) => ({ ...d, name: d.leadName || names[d.conversationId]?.name || '', avatar: names[d.conversationId]?.avatar }))
    return {
      waiting: waiting.items,
      waitingFailed: waiting.failed,
      suggestions: named,
      suggestionsFailed: agentDrafts.failed || sdrFailed,
      reminders: alerts,
      remindersFailed,
      total: waiting.items.length + named.length + alerts.length,
      ready,
      unread,
      whatsapp,
      refreshWhatsapp,
      refresh: () => {
        refresh()
        refreshSdr()
      },
    }
  }, [waiting, suggestions, names, agentDrafts.failed, sdrFailed, alerts, remindersFailed, ready, unread, whatsapp, refreshWhatsapp, refresh, refreshSdr])

  return <AttentionContext.Provider value={value}>{children}</AttentionContext.Provider>
}

export function useAttention() {
  const ctx = useContext(AttentionContext)
  if (!ctx) throw new Error('useAttention outside AttentionProvider')
  return ctx
}

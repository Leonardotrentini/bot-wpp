import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from './AuthContext.jsx'
import { getSdrDrafts, sendSdrDraft } from '../services/api'
import { onSocketEvent } from '../services/socket'
import { resolveUseRealApi } from '../lib/runtimeEnv.js'
import { ensureNotificationPermission, showBrowserReminderNotification } from '../lib/browserNotifications.js'

const SdrDraftAlertsContext = createContext(null)

function playSdrChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = 'sine'
    o.frequency.value = 880
    g.gain.value = 0.04
    o.connect(g)
    g.connect(ctx.destination)
    o.start()
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35)
    o.stop(ctx.currentTime + 0.4)
    setTimeout(() => ctx.close().catch(() => {}), 500)
  } catch {
    /* ignore */
  }
}

export function SdrDraftAlertsProvider({ children }) {
  const { user, isImpersonating } = useAuth()
  const navigate = useNavigate()
  const demoMode = !resolveUseRealApi()
  const [pendingCount, setPendingCount] = useState(0)
  const [latest, setLatest] = useState(null)
  const seenRef = useRef(new Set())

  const refresh = useCallback(async () => {
    if (!user?.id || demoMode || isImpersonating) {
      setPendingCount(0)
      return
    }
    try {
      const { data } = await getSdrDrafts()
      const drafts = Array.isArray(data?.drafts) ? data.drafts.filter((d) => d.status === 'pending') : []
      setPendingCount(typeof data?.pendingCount === 'number' ? data.pendingCount : drafts.length)
      if (drafts[0]) setLatest(drafts[0])
      else setLatest(null)
    } catch {
      /* ignore */
    }
  }, [user?.id, demoMode, isImpersonating])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 60_000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => {
    if (!user?.id || demoMode || isImpersonating) return undefined

    const offDraft = onSocketEvent('crm:sdr_draft', (payload) => {
      const draft = payload?.draft
      if (!draft) {
        refresh()
        return
      }
      if (draft.status === 'pending' || (!draft.status && draft.id && draft.text)) {
        const id = draft.id
        if (id && !seenRef.current.has(id)) {
          seenRef.current.add(id)
          playSdrChime()
          void ensureNotificationPermission().then((perm) => {
            if (perm !== 'granted') return
            showBrowserReminderNotification({
              title: `Rascunho SDR · ${draft.leadName || 'Lead'}`,
              body: [draft.leadPreview, draft.text].filter(Boolean).map((s) => String(s).slice(0, 80)).join(' · '),
              tag: `sdr-draft-${id}`,
              onClick: () => {
                navigate(
                  `/dashboard/chat?c=${encodeURIComponent(payload.conversationId)}&sdrDraft=${encodeURIComponent(id)}`,
                )
              },
            })
          })
        }
        setLatest({ ...draft, conversationId: payload.conversationId })
        setPendingCount((n) => Math.max(n, 1) + (seenRef.current.has(`count-${id}`) ? 0 : 0))
        refresh()
      } else if (['sent', 'discarded', 'superseded'].includes(draft.status)) {
        refresh()
      } else {
        refresh()
      }
    })

    const onSwMessage = (event) => {
      const data = event?.data
      if (!data || data.type !== 'VESTO_SDR_ACTION') return
      const { action, draftId, conversationId } = data
      if (action === 'open' && conversationId) {
        navigate(
          `/dashboard/chat?c=${encodeURIComponent(conversationId)}${
            draftId ? `&sdrDraft=${encodeURIComponent(draftId)}` : ''
          }`,
        )
        return
      }
      if ((action === 'accept' || action === 'accept_continue') && draftId) {
        void sendSdrDraft(draftId, undefined, {
          acceptAndContinue: action === 'accept_continue',
        })
          .then(() => {
            refresh()
            if (conversationId) {
              navigate(`/dashboard/chat?c=${encodeURIComponent(conversationId)}`)
            }
          })
          .catch(() => {
            if (conversationId) {
              navigate(
                `/dashboard/chat?c=${encodeURIComponent(conversationId)}&sdrDraft=${encodeURIComponent(draftId)}`,
              )
            }
          })
      }
    }
    navigator.serviceWorker?.addEventListener?.('message', onSwMessage)

    return () => {
      if (typeof offDraft === 'function') offDraft()
      navigator.serviceWorker?.removeEventListener?.('message', onSwMessage)
    }
  }, [user?.id, demoMode, isImpersonating, navigate, refresh])

  useEffect(() => {
    const onNav = (event) => {
      const url = event?.data?.url
      if (event?.data?.type === 'VESTO_PUSH_NAV' && url) {
        try {
          const u = new URL(url, window.location.origin)
          navigate(`${u.pathname}${u.search}`)
        } catch {
          navigate(url)
        }
      }
    }
    navigator.serviceWorker?.addEventListener?.('message', onNav)
    return () => navigator.serviceWorker?.removeEventListener?.('message', onNav)
  }, [navigate])

  const value = useMemo(
    () => ({
      pendingCount,
      latest,
      refresh,
      goToLatest: () => {
        const c = latest?.conversationId
        if (!c) {
          navigate('/dashboard/chat')
          return
        }
        navigate(
          `/dashboard/chat?c=${encodeURIComponent(c)}${
            latest?.id ? `&sdrDraft=${encodeURIComponent(latest.id)}` : ''
          }`,
        )
      },
    }),
    [pendingCount, latest, refresh, navigate],
  )

  return <SdrDraftAlertsContext.Provider value={value}>{children}</SdrDraftAlertsContext.Provider>
}

export function useSdrDraftAlerts() {
  const ctx = useContext(SdrDraftAlertsContext)
  if (!ctx) {
    return { pendingCount: 0, latest: null, refresh: () => {}, goToLatest: () => {} }
  }
  return ctx
}

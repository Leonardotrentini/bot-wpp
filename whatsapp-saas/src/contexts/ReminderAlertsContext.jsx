import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from './AuthContext.jsx'
import { onSocketEvent, connectSocket } from '../services/socket.js'
import { createCrmContactReminder, dismissCrmReminderAlert, getCrmReminderAlerts } from '../services/api.js'
import { showBrowserReminderNotification } from '../lib/browserNotifications.js'
import { Modal } from '../components/common/Modal.jsx'
import { Button } from '../components/common/Button.jsx'
import { UserAvatar } from '../components/common/UserAvatar.jsx'
import { useToast } from './ToastContext.jsx'
import { resolveUseRealApi } from '../lib/runtimeEnv.js'

const ReminderAlertsContext = createContext(null)

function formatWhen(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function alertKey(alert) {
  return alert?.reminderId || alert?.id
}

export function ReminderAlertsProvider({ children }) {
  const { user, isOrgOwner } = useAuth()
  const navigate = useNavigate()
  const [alerts, setAlerts] = useState([])
  const [popupAlert, setPopupAlert] = useState(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [snoozing, setSnoozing] = useState(false)
  const toast = useToast()
  const seenRef = useRef(new Set())
  const popupQueueRef = useRef([])
  const scopeRef = useRef({ userId: user?.id, isOrgOwner })
  scopeRef.current = { userId: user?.id, isOrgOwner }

  const alertInScope = useCallback((alert) => {
    if (!alert) return false
    const { userId, isOrgOwner: owner } = scopeRef.current
    if (!userId) return true
    if (!alert.userId) return true
    if (alert.userId === userId) return true
    return Boolean(owner)
  }, [])

  const mergeAlerts = useCallback((incoming) => {
    if (!incoming?.length) return
    setAlerts((prev) => {
      const map = new Map(prev.map((a) => [alertKey(a), a]))
      for (const item of incoming) {
        map.set(alertKey(item), item)
      }
      return Array.from(map.values()).sort(
        (a, b) => new Date(b.triggeredAt || b.scheduledAt) - new Date(a.triggeredAt || a.scheduledAt),
      )
    })
  }, [])

  const openPopup = useCallback((alert) => {
    if (!alert) return
    setPopupAlert((current) => {
      if (current) {
        const q = popupQueueRef.current
        if (!q.some((x) => alertKey(x) === alertKey(alert))) q.push(alert)
        return current
      }
      return alert
    })
  }, [])

  const notifyReminder = useCallback(
    (alert, { showPopup = true } = {}) => {
      if (!alertInScope(alert)) return
      const key = alertKey(alert)
      if (!key || seenRef.current.has(key)) return
      seenRef.current.add(key)

      mergeAlerts([alert])

      const title = `Lembrete: ${alert.contactName || 'Contato'}`
      const body = alert.note
        ? `${alert.note} · ${formatWhen(alert.scheduledAt)}`
        : `Hora de retornar · ${formatWhen(alert.scheduledAt)}`

      showBrowserReminderNotification({
        title,
        body,
        tag: `reminder-${key}`,
        onClick: () => {
          if (alert.conversationId) navigate(`/dashboard/chat?c=${encodeURIComponent(alert.conversationId)}`)
        },
      })

      if (showPopup) openPopup(alert)
    },
    [alertInScope, mergeAlerts, navigate, openPopup],
  )

  const refreshAlerts = useCallback(async () => {
    if (!user || !resolveUseRealApi()) return
    setLoading(true)
    try {
      const { data } = await getCrmReminderAlerts()
      const rows = data.alerts || []
      setFailed(false)
      // O servidor manda a lista atual: o que foi concluído em outra tela sai. O que tocou agora há pouco fica.
      const recent = Date.now() - 60_000
      setAlerts((prev) => prev.filter((a) => rows.some((r) => alertKey(r) === alertKey(a)) || new Date(a.triggeredAt || 0) > recent))
      mergeAlerts(rows)
      for (const alert of rows) {
        notifyReminder(alert, { showPopup: false })
      }
      const newest = rows[0]
      if (newest && popupQueueRef.current.length === 0 && !popupAlert) {
        const key = alertKey(newest)
        const triggeredMs = new Date(newest.triggeredAt || newest.scheduledAt).getTime()
        if (Date.now() - triggeredMs < 120_000 && !seenRef.current.has(`popup-${key}`)) {
          seenRef.current.add(`popup-${key}`)
          openPopup(newest)
        }
      }
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }, [user, mergeAlerts, notifyReminder, openPopup, popupAlert])

  const dismissAlert = useCallback(
    async (alert) => {
      const id = alert?.reminderId || alert?.id
      if (!id) return
      try {
        await dismissCrmReminderAlert(id)
      } catch {
        // remove localmente mesmo se API falhar
      }
      setAlerts((prev) => prev.filter((a) => alertKey(a) !== id))
      seenRef.current.delete(id)

      setPopupAlert((current) => {
        if (!current || alertKey(current) !== id) return current
        const next = popupQueueRef.current.shift()
        return next || null
      })
    },
    [],
  )

  /** Fechar só fecha: o lembrete continua no sino até Concluir. */
  const closePopup = useCallback(() => setPopupAlert(popupQueueRef.current.shift() || null), [])

  /** Adiar cria outro lembrete para daqui a 1 hora e conclui o atual. */
  const snoozeAlert = useCallback(
    async (alert) => {
      if (!alert?.contactId) return
      setSnoozing(true)
      try {
        await createCrmContactReminder(alert.contactId, {
          scheduledAt: new Date(Date.now() + 3600_000).toISOString(),
          note: alert.note || '',
        })
        await dismissAlert(alert)
        toast.success('Lembrete adiado para daqui a 1 hora.')
      } catch {
        toast.error('Não deu para adiar o lembrete. Tente de novo.')
      } finally {
        setSnoozing(false)
      }
    },
    [dismissAlert, toast],
  )

  const goToConversation = useCallback(
    (alert) => {
      if (alert?.conversationId) {
        navigate(`/dashboard/chat?c=${encodeURIComponent(alert.conversationId)}`)
      }
      dismissAlert(alert)
      setPopupAlert(null)
      popupQueueRef.current = []
    },
    [dismissAlert, navigate],
  )

  useEffect(() => {
    if (!user || !resolveUseRealApi()) return undefined
    connectSocket()
    refreshAlerts()
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') refreshAlerts()
    }, 20_000)

    const offDue = onSocketEvent('crm:reminder_due', ({ alert }) => {
      if (alert) notifyReminder(alert, { showPopup: true })
    })

    return () => {
      clearInterval(poll)
      offDue()
    }
  }, [user, notifyReminder, refreshAlerts])

  const value = useMemo(
    () => ({
      alerts,
      loading,
      refreshAlerts,
      dismissAlert,
      goToConversation,
      snoozeAlert,
      openAlert: openPopup,
      failed,
      unreadCount: alerts.length,
    }),
    [alerts, loading, failed, refreshAlerts, dismissAlert, goToConversation, snoozeAlert, openPopup],
  )

  return (
    <ReminderAlertsContext.Provider value={value}>
      {children}
      <Modal
        isOpen={Boolean(popupAlert)}
        onClose={closePopup}
        title="Lembrete"
        size="sm"
        footer={
          <>
            {popupAlert?.contactId ? (
              <Button variant="ghost" onClick={() => snoozeAlert(popupAlert)} loading={snoozing}>
                Adiar 1 h
              </Button>
            ) : null}
            <Button variant="secondary" onClick={() => dismissAlert(popupAlert)}>
              Concluir
            </Button>
            {popupAlert?.conversationId ? (
              <Button onClick={() => goToConversation(popupAlert)}>Abrir conversa</Button>
            ) : null}
          </>
        }
      >
        {popupAlert && (
          <div className="flex items-start gap-3">
            <UserAvatar name={popupAlert.contactName} size="list" autoFetch={false} />
            <div className="min-w-0 flex-1">
              <p className="text-base font-semibold text-ink">{popupAlert.contactName || 'Contato'}</p>
              <p className="text-sm text-ink3">{formatWhen(popupAlert.scheduledAt)}</p>
              <p className="mt-2 whitespace-pre-wrap text-[15px] leading-[22px] text-ink2">
                {popupAlert.note || 'Hora de retornar a este contato.'}
              </p>
            </div>
          </div>
        )}
      </Modal>
    </ReminderAlertsContext.Provider>
  )
}

export function useReminderAlerts() {
  const ctx = useContext(ReminderAlertsContext)
  if (!ctx) throw new Error('useReminderAlerts outside ReminderAlertsProvider')
  return ctx
}

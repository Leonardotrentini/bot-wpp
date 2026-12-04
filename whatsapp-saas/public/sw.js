/* Vesto PWA — Web Push + open chat on click (v4 · SDR UI refresh) */
const SW_VERSION = 'v4-sdr-ui'
self.addEventListener('install', (event) => {
  self.skipWaiting()
  event.waitUntil(Promise.resolve())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim()
      const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of all) {
        try {
          client.postMessage({ type: 'VESTO_SW_UPDATED', version: SW_VERSION })
        } catch {
          /* ignore */
        }
      }
    })(),
  )
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : '' }
  }

  const title = data.title || 'Vesto'
  const payloadData = data.data || { url: '/dashboard/chat' }
  const isSdr = payloadData.type === 'sdr_draft' || payloadData.type === 'sdr_draft_remind'
  const options = {
    body: data.body || 'Nova mensagem',
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    tag: data.tag || 'vesto-crm',
    renotify: true,
    requireInteraction: Boolean(data.requireInteraction) || isSdr,
    silent: false,
    vibrate: [120, 60, 120],
    data: payloadData,
    actions: isSdr
      ? [
          { action: 'accept', title: 'Aceitar' },
          { action: 'accept_continue', title: 'Aceitar e continuar' },
          { action: 'open', title: 'Abrir' },
        ]
      : undefined,
  }

  event.waitUntil(self.registration.showNotification(title, options))
})

async function openOrFocus(urlPath) {
  const abs = new URL(urlPath || '/dashboard/chat', self.location.origin).href
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  for (const client of all) {
    if (client.url.startsWith(self.location.origin) && 'focus' in client) {
      await client.focus()
      try {
        client.postMessage({ type: 'VESTO_PUSH_NAV', url: abs })
      } catch {
        /* ignore */
      }
      return client
    }
  }
  if (self.clients.openWindow) {
    return self.clients.openWindow(abs)
  }
  return null
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification?.data || {}
  const action = event.action || 'open'
  const conversationId = data.conversationId
  const draftId = data.draftId
  const url =
    data.url ||
    (conversationId
      ? `/dashboard/chat?c=${encodeURIComponent(conversationId)}${
          draftId ? `&sdrDraft=${encodeURIComponent(draftId)}` : ''
        }`
      : '/dashboard/chat')

  event.waitUntil(
    (async () => {
      const client = await openOrFocus(url)
      if (
        (action === 'accept' || action === 'accept_continue' || action === 'open') &&
        (data.type === 'sdr_draft' || data.type === 'sdr_draft_remind')
      ) {
        const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        for (const c of all) {
          try {
            c.postMessage({
              type: 'VESTO_SDR_ACTION',
              action,
              draftId,
              conversationId,
            })
          } catch {
            /* ignore */
          }
        }
        if (!all.length && client) {
          try {
            client.postMessage({
              type: 'VESTO_SDR_ACTION',
              action,
              draftId,
              conversationId,
            })
          } catch {
            /* ignore */
          }
        }
      }
    })(),
  )
})

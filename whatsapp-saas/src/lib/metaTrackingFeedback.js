/**
 * Toast para respostas `tracking` da API — deixa claro quando a Meta NÃO recebeu.
 * Formato: ✅ Evento <nome> enviado à Meta (<destino>) | ⚠️ não enviado: <motivo>
 */

function destinationLabel(tracking) {
  if (tracking?.destination) return tracking.destination
  if (tracking?.actionSource === 'business_messaging' || tracking?.sendMode === 'dataset_whatsapp') {
    return tracking?.pixelId || tracking?.datasetId || 'dataset WhatsApp'
  }
  if (tracking?.pixelId) return `pixel ${tracking.pixelId}`
  if (tracking?.sendMode === 'pixel_site') return 'pixel_site'
  return tracking?.actionSource || 'Meta'
}

export function toastMetaTracking(toast, tracking, fallbackLabel = 'Evento') {
  if (!tracking) return false

  const eventName = tracking.eventName || tracking.metaEventName || fallbackLabel
  const dest = destinationLabel(tracking)

  if (tracking.sent) {
    const received =
      tracking.eventsReceived != null ? ` · ${tracking.eventsReceived} aceito` : ''
    toast.success(`✅ Evento ${eventName} enviado à Meta (${dest})${received}`)
    return true
  }

  if (tracking.skipped && tracking.reason === 'already_sent') {
    toast.info(`⚠️ não enviado: já enviado antes (${eventName})`)
    return true
  }

  if (tracking.skipped && tracking.reason === 'tag_already_present') {
    toast.info(tracking.message || `⚠️ tag já aplicada — nenhum evento novo (${eventName})`)
    return true
  }

  if (tracking.skipped && tracking.reason === 'test_phone_blocked') {
    toast.info(`⚠️ não enviado: telefone de teste bloqueado (${eventName})`)
    return true
  }

  if (tracking.skipped && tracking.reason === 'expirado') {
    toast.info(`⚠️ não enviado: expirado >7d (${eventName})`)
    return true
  }

  if (tracking.skipped && (tracking.reason === 'disabled' || tracking.reason === 'not_configured')) {
    toast.error(
      tracking.message ||
        `⚠️ não enviado: Meta desativada/não configurada (${eventName})`,
    )
    return true
  }

  if (tracking.skipped && tracking.reason === 'no_ctwa_clid') {
    toast.info(`⚠️ não enviado: sem ctwa_clid (${eventName})`)
    return true
  }

  if (tracking.message) {
    toast.error(`⚠️ não enviado: ${tracking.message}`)
    return true
  }

  if (tracking.error) {
    toast.error(`⚠️ não enviado: ${tracking.error}`)
    return true
  }

  if (tracking.skipped) {
    toast.info(`⚠️ não enviado: ${tracking.reason || 'ignorado'} (${eventName})`)
    return true
  }

  return false
}

export function metaFunnelLabel(metaFunnel) {
  if (!metaFunnel) return null
  const parts = []
  if (metaFunnel.conversationStarted) parts.push('Conversa')
  if (metaFunnel.leadQualified) parts.push('Qualificado')
  if (metaFunnel.quote) parts.push('Orçamento')
  if (metaFunnel.purchase) parts.push('Compra')
  if (!parts.length) return 'Meta: nenhum evento enviado ainda'
  const attr = metaFunnel.hasAttribution ? ' · com atribuição de anúncio' : ' · sem atribuição de LP/anúncio'
  return `Meta enviado: ${parts.join(', ')}${attr}`
}

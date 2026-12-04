/**
 * Política de etiquetas WhatsApp ↔ CRM (2026-12-04).
 *
 * Padrão: PONTE DESLIGADA.
 * - Mensagens WhatsApp → CRM: sempre (outro pipeline)
 * - Etiquetas WhatsApp nativo → CRM: NÃO
 * - Etiquetas/estágios/tags do CRM: ficam no CRM (Meta/tracking seguem no CRM)
 * - Espelho CRM → etiqueta no WhatsApp: NÃO
 *
 * Opt-in legado: WHATSAPP_LABEL_BRIDGE_ENABLED=true
 */

function labelBridgeEnabled() {
  return String(process.env.WHATSAPP_LABEL_BRIDGE_ENABLED || "false").toLowerCase() === "true"
}

function isLabelsWebhookEvent(event) {
  const e = String(event || "")
  return e === "LABELS_ASSOCIATION" || e === "LABELS_EDIT" || e.startsWith("LABELS_")
}

module.exports = {
  labelBridgeEnabled,
  isLabelsWebhookEvent,
}

import { Check, CheckCheck, CircleAlert, Clock } from 'lucide-react'

const STATUS = {
  failed: [CircleAlert, 'text-err', 'Não enviada'],
  falhou: [CircleAlert, 'text-err', 'Não enviada'],
  read: [CheckCheck, 'text-go', 'Lida'],
  lido: [CheckCheck, 'text-go', 'Lida'],
  delivered: [CheckCheck, 'text-ink3', 'Entregue'],
  entregue: [CheckCheck, 'text-ink3', 'Entregue'],
  sent: [Check, 'text-ink3', 'Enviada'],
  enviado: [Check, 'text-ink3', 'Enviada'],
}

/** Sinal de entrega das mensagens enviadas por nós. */
export function MessageDeliveryIcon({ status, className = '' }) {
  const [Icon, color, label] = STATUS[String(status || 'sent').toLowerCase()] || [Clock, 'text-ink3', 'Enviando']
  return <Icon size={15} strokeWidth={1.6} className={`shrink-0 ${color} ${className}`} role="img" aria-label={label} />
}

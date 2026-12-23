import { Copy, Forward, Pencil, Reply, Trash2 } from 'lucide-react'

/** Ações de uma mensagem: as mesmas no menu do computador e na folha do celular. */
export function messageActions(message, { onReply, onForward, onEdit, onDelete, onCopy }) {
  if (!message || message.deleted) return []
  const text = Boolean(String(message.body || '').trim())
  return [
    { label: 'Responder', icon: Reply, onSelect: () => onReply?.(message) },
    { label: 'Encaminhar', icon: Forward, onSelect: () => onForward?.(message) },
    text && { label: 'Copiar', icon: Copy, onSelect: () => onCopy?.(message) },
    message.fromMe && String(message.type || '') === 'text' && { label: 'Editar', icon: Pencil, onSelect: () => onEdit?.(message) },
    message.fromMe && { label: 'Apagar', icon: Trash2, danger: true, onSelect: () => onDelete?.(message) },
  ].filter(Boolean)
}

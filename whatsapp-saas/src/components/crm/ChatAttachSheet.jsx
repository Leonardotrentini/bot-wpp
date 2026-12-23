import { CalendarPlus, Camera, FileText, Image as ImageIcon, NotebookPen, ReceiptText, Tag, Zap } from 'lucide-react'
import { Sheet } from '../common/Modal.jsx'

/** Folha do "+" no celular: o que mandar e o que registrar sobre o contato. */
export function ChatAttachSheet({ open, onClose, onCamera, onGallery, onDocument, onQuickReply, onSale, onReminder, onTag, onNote }) {
  const actions = [
    ['Câmera', Camera, onCamera],
    ['Fotos', ImageIcon, onGallery],
    ['Documento', FileText, onDocument],
    ['Pronta', Zap, onQuickReply, 'Mensagem pronta'],
    ['Venda', ReceiptText, onSale, 'Registrar venda'],
    ['Lembrete', CalendarPlus, onReminder],
    ['Tag', Tag, onTag],
    ['Anotação', NotebookPen, onNote],
  ].filter(([, , run]) => run)
  return (
    <Sheet isOpen={open} onClose={onClose}>
      <div className="grid grid-cols-4 gap-y-2 pb-1">
        {actions.map(([label, Icon, run, name]) => (
          <button
            key={label}
            type="button"
            aria-label={name}
            onClick={() => {
              onClose?.()
              run()
            }}
            className="flex min-h-[82px] flex-col items-center justify-center gap-2.5 rounded-lg text-sm font-medium text-ink active:bg-s2"
          >
            <Icon size={24} strokeWidth={1.6} className="text-go" aria-hidden />
            {label}
          </button>
        ))}
      </div>
    </Sheet>
  )
}

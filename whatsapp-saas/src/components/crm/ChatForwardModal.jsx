import { useEffect, useState } from 'react'
import { Button } from '../common/Button.jsx'
import { Modal } from '../common/Modal.jsx'
import { ContactPickerList } from '../chat/ContactPicker.jsx'

const MAX = 10

/** Escolhe até 10 conversas para encaminhar. */
export function ChatForwardModal({ open, conversations = [], onClose, onConfirm, forwarding }) {
  const [selected, setSelected] = useState(() => new Set())
  useEffect(() => {
    if (open) setSelected(new Set())
  }, [open])

  const toggle = (c) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(c.id)) next.delete(c.id)
      else if (next.size < MAX) next.add(c.id)
      return next
    })

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      dismissible={!forwarding}
      title="Encaminhar para"
      size="sm"
      footer={
        <Button className="w-full" disabled={!selected.size} loading={forwarding} onClick={() => onConfirm?.([...selected])}>
          {forwarding ? 'Encaminhando' : selected.size ? `Encaminhar para ${selected.size}` : 'Encaminhar'}
        </Button>
      }
    >
      <ContactPickerList conversations={conversations} selected={selected} onPick={toggle} />
      {selected.size >= MAX ? <p className="mt-2 text-xs text-ink3">Até {MAX} conversas por vez.</p> : null}
    </Modal>
  )
}

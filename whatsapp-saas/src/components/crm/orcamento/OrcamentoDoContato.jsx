import { useState } from 'react'
import { OrcamentoEditor } from './OrcamentoEditor.jsx'
import { OrcamentoPdfModal } from './OrcamentoPdfModal.jsx'

/** Orçamento aberto de dentro da conversa: monta, mostra o PDF e envia ao mesmo contato. */
export function OrcamentoDoContato({ contact, onClose, onContact }) {
  const [editor, setEditor] = useState({})
  const [pronto, setPronto] = useState(null)
  const atualizar = (contato) => contato && onContact?.(contato)
  if (pronto) {
    return (
      <OrcamentoPdfModal
        orcamento={pronto}
        onClose={onClose}
        onEdit={() => {
          setEditor({ id: pronto.id })
          setPronto(null)
        }}
        onChanged={(_o, contato) => atualizar(contato)}
      />
    )
  }
  return (
    <OrcamentoEditor
      contact={contact}
      orcamentoId={editor.id}
      onClose={onClose}
      onSaved={setPronto}
      onSent={(r) => {
        atualizar(r.contact)
        onClose()
      }}
    />
  )
}

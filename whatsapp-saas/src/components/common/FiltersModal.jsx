import { Button } from './Button.jsx'
import { Modal } from './Modal.jsx'

/** A janela de filtros de todas as telas: escolhe à vontade e só aplica em "Ver…". */
export function FiltersModal({ isOpen, onClose, active, onClear, onApply, applyLabel, applyDisabled, children }) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Filtros"
      size="sm"
      footer={
        <>
          <Button variant="ghost" disabled={!active} onClick={onClear}>Limpar</Button>
          <Button disabled={applyDisabled} onClick={() => { onApply(); onClose() }}>{applyLabel}</Button>
        </>
      }
    >
      <div className="space-y-5 pt-1">{children}</div>
    </Modal>
  )
}

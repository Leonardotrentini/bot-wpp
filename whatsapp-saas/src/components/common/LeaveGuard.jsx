import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useOverlay } from '../../hooks/useOverlay.js'
import { ConfirmModal } from '../common/Modal.jsx'

const QUIET = { trap: false, lock: false, initialFocus: false }

/** Uma entrada para o Voltar do celular e para o Esc. Gasta a cada uso: a `key` arma de novo. */
function BackEntry({ onBack }) {
  useOverlay(true, onBack, QUIET)
  return null
}

/**
 * Cuida da saída de uma tela de edição. `leave()` sai direto se nada mudou; com mudanças, pergunta antes,
 * também ao clicar em outro item do menu ou fechar a aba do navegador.
 * `armed` falso deixa o Voltar do celular e o Esc como sempre.
 * `onStepBack` (opcional) recebe o Voltar primeiro e devolve true se já tratou.
 */
export function useLeaveGuard({ dirty, onLeave, onStepBack, armed = true, message = 'O que você mudou aqui se perde.' }) {
  const navigate = useNavigate()
  const [asking, setAsking] = useState(null)
  const [turn, setTurn] = useState(0)
  const leave = () => (dirty ? setAsking({ to: null }) : onLeave())
  const onBack = () => {
    if (onStepBack?.()) setTurn((n) => n + 1)
    else leave()
  }
  useEffect(() => {
    if (!dirty) return undefined
    const warn = (e) => e.preventDefault()
    const onClick = (e) => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const link = e.target.closest?.('a[href]')
      if (!link || link.target === '_blank' || link.origin !== window.location.origin) return
      e.preventDefault()
      e.stopPropagation()
      setAsking({ to: link.pathname + link.search })
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', warn)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty])
  const guard = (
    <>
      {armed ? <BackEntry key={turn} onBack={onBack} /> : null}
      <ConfirmModal
        isOpen={Boolean(asking)}
        onClose={() => {
          setAsking(null)
          setTurn((n) => n + 1)
        }}
        onConfirm={() => {
          onLeave()
          if (asking?.to) navigate(asking.to)
        }}
        title="Sair sem salvar?"
        message={message}
        confirmLabel="Sair sem salvar"
      />
    </>
  )
  return { leave, guard }
}

import { useEffect } from 'react'
import { useToast } from '../../contexts/ToastContext.jsx'
import { onSocketEvent } from '../../services/socket.js'
import { somLigado, tocarSomVenda } from '../../lib/metas.js'

/** Mostra os avisos de venda, incentivo e corrida dentro do painel aberto. */
export function GamificacaoAvisos() {
  const toast = useToast()
  useEffect(
    () =>
      onSocketEvent('gamificacao:aviso', ({ tipo, titulo, corpo }) => {
        toast.push({ type: tipo === 'corrida' ? 'info' : 'success', title: titulo, message: corpo, duration: 7000 })
        if (tipo === 'venda' && somLigado()) tocarSomVenda()
        window.dispatchEvent(new CustomEvent('vesto:meta-mudou'))
      }),
    [toast],
  )
  return null
}

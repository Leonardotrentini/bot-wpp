import { useState } from 'react'
import { impersonateAdminUser } from '../../services/api.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { homePathFor } from '../layout/navItems.js'
import { errorMessage } from './adminFormat.js'

/** Entrar na conta de um cliente: 'view' (só ver) ou 'full' (controle total). */
export function useEnterAccount() {
  const toast = useToast()
  const [entering, setEntering] = useState(false)

  async function enter(userId, mode) {
    setEntering(true)
    try {
      const { user } = await impersonateAdminUser(userId, mode)
      // Recarrega de propósito: nada do admin sobra na memória e o vendedor cai direto em Conversas.
      window.location.assign(homePathFor(user))
    } catch (e) {
      toast.error(errorMessage(e, 'Não foi possível acessar a conta.'))
      setEntering(false)
    }
  }

  return { enter, entering }
}

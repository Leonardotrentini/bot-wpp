import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { impersonateAdminUser } from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { errorMessage } from './adminFormat.js'

/** Entrar na conta de um cliente: 'view' (só ver) ou 'full' (controle total). */
export function useEnterAccount() {
  const { setCurrentUser, refreshImpersonation } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [entering, setEntering] = useState(false)

  async function enter(userId, mode) {
    setEntering(true)
    try {
      const { user } = await impersonateAdminUser(userId, mode)
      setCurrentUser(user)
      refreshImpersonation()
      navigate('/dashboard')
    } catch (e) {
      toast.error(errorMessage(e, 'Não foi possível acessar a conta.'))
      setEntering(false)
    }
  }

  return { enter, entering }
}

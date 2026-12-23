import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  loadSessionFromStorage,
  logout as apiLogout,
  fetchMe,
  getImpersonationInfo,
  exitImpersonation as apiExitImpersonation,
} from '../services/api.js'
import { resolveUseRealApi } from '../lib/runtimeEnv.js'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => loadSessionFromStorage())
  const [impersonation, setImpersonation] = useState(() => getImpersonationInfo())

  const login = (u) => setUser(u)
  const setCurrentUser = (updater) => {
    setUser((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      return next
    })
  }
  const logout = () => {
    apiLogout()
    setUser(null)
    setImpersonation(null)
  }

  const exitImpersonation = useCallback(() => {
    const adminUser = apiExitImpersonation()
    setImpersonation(null)
    setUser(adminUser)
    return adminUser
  }, [])

  const refreshImpersonation = useCallback(() => {
    setImpersonation(getImpersonationInfo())
  }, [])

  useEffect(() => {
    if (!resolveUseRealApi()) return
    const token = localStorage.getItem('vg_auth_token')
    if (!token) return
    fetchMe()
      .then((d) => setUser(d.user))
      .catch((err) => {
        // Sem internet ou servidor fora: a sessão guardada continua. Só a recusa encerra.
        const { status, data } = err?.response || {}
        // 404 sem NOT_FOUND é a hospedagem respondendo com o servidor fora, não uma conta apagada.
        if (![401, 403].includes(status) && !(status === 404 && data?.error === 'NOT_FOUND')) return
        // O acesso à conta do cliente caiu e a sessão da equipe já foi restaurada: não apagar.
        if (localStorage.getItem('vg_auth_token') !== token) return
        apiLogout()
        setUser(null)
        setImpersonation(null)
      })
  }, [])

  const orgRole = user?.orgRole || null
  // Papel da conta visualizada (inclui impersonação admin em conta OWNER/SELLER).
  const isOrgOwner = orgRole === 'OWNER'
  const isOrgSeller = orgRole === 'SELLER'

  // Permissões da equipe da plataforma (o servidor confere de novo em cada chamada).
  // Dentro da conta de um cliente valem as de quem entrou, não as da conta visualizada.
  const permissions = impersonation ? impersonation.staffPermissions : user?.permissions
  const can = useCallback((permission) => Boolean(permissions?.includes(permission)), [permissions])

  const value = useMemo(
    () => ({
      user,
      login,
      setCurrentUser,
      logout,
      exitImpersonation,
      refreshImpersonation,
      impersonation,
      isImpersonating: Boolean(impersonation),
      isAuthenticated: !!user,
      isAdmin: user?.role === 'ADMIN' && !impersonation,
      /** Análise IA: admin na própria conta ou visualizando conta de cliente */
      canAccessAnalysis: can('analysis.view'),
      /** Aba Disparos: o servidor diz quais empresas já podem usar */
      podeDisparar: user?.disparos,
      temChecklist: user?.checklist,
      can,
      isReadOnly: Boolean(impersonation && impersonation.mode === 'view'),
      org: user?.orgId ? { id: user.orgId, name: user.orgName || '' } : null,
      orgRole,
      isOrgOwner,
      isOrgSeller,
    }),
    [user, impersonation, exitImpersonation, refreshImpersonation, orgRole, isOrgOwner, isOrgSeller, can],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth outside AuthProvider')
  return ctx
}

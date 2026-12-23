import { useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { AuthLayout, AuthLink, FormError, isEmail, netError } from '../components/auth/AuthLayout.jsx'
import { Button } from '../components/common/Button.jsx'
import { Input } from '../components/common/Input.jsx'
import { Modal } from '../components/common/Modal.jsx'
import { homePathFor } from '../components/layout/navItems.js'
import { useAuth } from '../contexts/AuthContext.jsx'
import { login } from '../services/api.js'

export function Login() {
  const navigate = useNavigate()
  const { state } = useLocation()
  const [params] = useSearchParams()
  const { login: setUser } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const [forgot, setForgot] = useState(false)

  async function onSubmit(ev) {
    ev.preventDefault()
    const e = {
      email: !email.trim() ? 'Digite seu e-mail.' : !isEmail(email) ? 'Confira o e-mail. Falta alguma parte.' : '',
      password: password ? '' : 'Digite sua senha.',
    }
    setErrors(e)
    if (e.email || e.password) return
    setLoading(true)
    try {
      const { data } = await login(email.trim(), password)
      setUser(data.user)
      const back = params.get('expired') ? sessionStorage.getItem('vg_back') : null
      sessionStorage.removeItem('vg_back')
      navigate(state?.from || back || homePathFor(data.user), { replace: true })
    } catch (err) {
      setErrors({ form: netError(err) || (['ACCOUNT_SUSPENDED', 'SUSPENDED'].includes(err.response.data?.error) ? err.response.data.message : '') || ([400, 401].includes(err.response.status) ? 'E-mail ou senha não conferem.' : 'Não deu para entrar agora. Tente de novo.') })
      setLoading(false)
    }
  }

  return (
    <AuthLayout
      title="Entrar"
      subtitle={params.get('suspended') ? 'Seu acesso está suspenso. Fale com o suporte.' : params.get('expired') ? 'Sua sessão terminou. Entre de novo para continuar.' : 'Suas conversas estão esperando.'}
      footer={<>Ainda não tem conta? <AuthLink to="/register">Criar conta</AuthLink></>}
    >
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Input label="E-mail" type="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" value={email} disabled={loading} onChange={(e) => setEmail(e.target.value)} error={errors.email} />
        <div className="relative">
          <button type="button" onClick={() => setForgot(true)} className="absolute right-0 top-0 z-10 text-xs font-medium leading-5 text-go hover:underline max-lg:-top-3 max-lg:min-h-11 max-lg:text-sm">Esqueci minha senha</button>
          <Input label="Senha" type="password" revealable name="password" autoComplete="current-password" value={password} disabled={loading} onChange={(e) => setPassword(e.target.value)} error={errors.password} />
        </div>
        <FormError>{errors.form}</FormError>
        <Button type="submit" className="!h-[46px] w-full max-lg:!h-12" loading={loading}>{loading ? 'Entrando…' : 'Entrar'}</Button>
      </form>
      <Modal isOpen={forgot} onClose={() => setForgot(false)} title="Recuperar acesso" size="sm" footer={<Button onClick={() => setForgot(false)}>Entendi</Button>}>
        <div className="space-y-3 text-ink2 max-lg:text-base">
          <p><b className="font-semibold text-ink">Vendedor:</b> peça ao dono da empresa para falar com o suporte.</p>
          <p><b className="font-semibold text-ink">Dono:</b> fale com o suporte do Vesto.</p>
          <p>Por segurança, a senha atual não pode ser vista por ninguém.</p>
        </div>
      </Modal>
    </AuthLayout>
  )
}

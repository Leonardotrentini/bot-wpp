import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AuthLayout, AuthLink, FormError, netError } from '../components/auth/AuthLayout.jsx'
import { Button } from '../components/common/Button.jsx'
import { Input } from '../components/common/Input.jsx'
import { useAuth } from '../contexts/AuthContext.jsx'
import { acceptOrgInvite } from '../services/api.js'

export function AcceptInvite() {
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const navigate = useNavigate()
  const { login } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const footer = <>Já tem conta? <AuthLink to="/login">Entrar</AuthLink></>

  async function onSubmit(ev) {
    ev.preventDefault()
    const e = { password: password.length < 6 ? 'Use pelo menos 6 caracteres.' : '', confirm: password !== confirm ? 'As senhas não são iguais.' : '' }
    setErrors(e)
    if (e.password || e.confirm) return
    setLoading(true)
    try {
      const data = await acceptOrgInvite({ token, password })
      login(data.user)
      localStorage.setItem('vg_auth_token', data.token)
      navigate('/dashboard/connect', { replace: true })
    } catch (err) {
      setLoading(false)
      const s = err?.response?.status
      setErrors({ form: netError(err) || (s < 500 ? 'Este convite venceu ou já foi usado. Peça um novo link.' : 'Não deu para entrar agora. Tente de novo.') })
    }
  }

  if (!token) return <AuthLayout title="Entrar na equipe" subtitle="Este link está incompleto. Peça um novo ao dono da empresa." footer={footer} />
  return (
    <AuthLayout title="Entrar na equipe" subtitle="Crie sua senha para atender como vendedor." footer={footer}>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Input label="Nova senha" type="password" revealable name="password" autoComplete="new-password" value={password} disabled={loading} onChange={(e) => setPassword(e.target.value)} error={errors.password} placeholder="Pelo menos 6 caracteres" />
        <Input label="Confirmar senha" type="password" revealable name="confirm" autoComplete="new-password" value={confirm} disabled={loading} onChange={(e) => setConfirm(e.target.value)} error={errors.confirm} />
        <FormError>{errors.form}</FormError>
        <Button type="submit" className="!h-[46px] w-full max-lg:!h-12" loading={loading}>{loading ? 'Entrando…' : 'Entrar na equipe'}</Button>
      </form>
    </AuthLayout>
  )
}

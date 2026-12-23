import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AuthLayout, AuthLink, FormError, isEmail, netError } from '../components/auth/AuthLayout.jsx'
import { Button } from '../components/common/Button.jsx'
import { Input } from '../components/common/Input.jsx'
import { useAuth } from '../contexts/AuthContext.jsx'
import { register } from '../services/api.js'

export function Register() {
  const navigate = useNavigate()
  const { login: setUser } = useAuth()
  const [f, setF] = useState({ name: '', email: '', password: '', confirm: '' })
  const [errors, setErrors] = useState({})
  const [loading, setLoading] = useState(false)
  const [closed, setClosed] = useState(false)
  const field = (key) => ({ value: f[key], disabled: loading, error: errors[key], onChange: (e) => setF((x) => ({ ...x, [key]: e.target.value })) })

  async function onSubmit(ev) {
    ev.preventDefault()
    const e = {
      name: f.name.trim().length < 2 ? 'Digite seu nome.' : '',
      email: !f.email.trim() ? 'Digite seu e-mail.' : !isEmail(f.email) ? 'Confira o e-mail. Falta alguma parte.' : '',
      password: f.password.length < 6 ? 'Use pelo menos 6 caracteres.' : '',
      confirm: f.password !== f.confirm ? 'As senhas não são iguais.' : '',
    }
    setErrors(e)
    if (Object.values(e).some(Boolean)) return
    setLoading(true)
    try {
      const { data } = await register(f.name.trim(), f.email.trim(), f.password)
      setUser(data.user)
      navigate('/dashboard/connect', { replace: true })
    } catch (err) {
      setLoading(false)
      const code = err?.response?.data?.error
      if (code === 'REGISTRATION_DISABLED') setClosed(true)
      else if (code === 'EMAIL_IN_USE') setErrors({ email: 'Este e-mail já tem conta. Entre com ele.' })
      else setErrors({ form: netError(err) || 'Não deu para criar a conta. Tente de novo.' })
    }
  }

  if (closed) {
    return (
      <AuthLayout title="Criar conta" subtitle="O cadastro está fechado no momento. Peça acesso ao suporte.">
        <Button className="!h-[46px] w-full max-lg:!h-12" onClick={() => navigate('/login')}>Entrar</Button>
      </AuthLayout>
    )
  }
  return (
    <AuthLayout title="Criar conta" subtitle="Depois é só conectar seu WhatsApp." footer={<>Já tem conta? <AuthLink to="/login">Entrar</AuthLink></>}>
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Input label="Nome" name="name" autoComplete="name" {...field('name')} />
        <Input label="E-mail" type="email" name="email" autoComplete="email" inputMode="email" autoCapitalize="none" {...field('email')} />
        <Input label="Senha" type="password" revealable name="password" autoComplete="new-password" placeholder="Pelo menos 6 caracteres" {...field('password')} />
        <Input label="Confirmar senha" type="password" revealable name="confirm" autoComplete="new-password" {...field('confirm')} />
        <FormError>{errors.form}</FormError>
        <Button type="submit" className="!h-[46px] w-full max-lg:!h-12" loading={loading}>{loading ? 'Criando conta…' : 'Criar conta'}</Button>
        <p className="text-center text-xs text-ink3 max-lg:text-sm">Leia os <AuthLink to="/termos">termos de uso</AuthLink> e a <AuthLink to="/privacidade">privacidade</AuthLink>.</p>
      </form>
    </AuthLayout>
  )
}

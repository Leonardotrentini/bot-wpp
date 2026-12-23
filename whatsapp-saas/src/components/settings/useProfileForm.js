import { useState } from 'react'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { updateProfile } from '../../services/api.js'
import { showPhone } from '../../lib/money.js'
import { errorText } from './helpers.js'

const formOf = (user) => ({ name: user?.name || '', email: user?.email || '', phone: showPhone(user?.phone), avatar: user?.avatar || null })
const clean = (s) => String(s || '').trim()

/** Grava a conta sem perder empresa e papel, que a resposta do perfil não traz. */
export function useApplyUser() {
  const { setCurrentUser } = useAuth()
  return (patch) =>
    setCurrentUser((prev) => {
      const next = { ...(prev || {}), ...patch }
      localStorage.setItem('vg_auth', JSON.stringify(next))
      return next
    })
}

/** Rascunho do perfil. Mora na tela de Ajustes, então trocar de seção não perde nada. */
export function useProfileForm() {
  const toast = useToast()
  const { user } = useAuth()
  const applyUser = useApplyUser()
  const [edits, setEdits] = useState({})
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)

  const saved = formOf(user)
  const form = { ...saved, ...edits }
  const dirty =
    'avatar' in edits ||
    clean(form.name) !== clean(saved.name) ||
    clean(form.email).toLowerCase() !== clean(saved.email).toLowerCase() ||
    clean(form.phone) !== clean(saved.phone)

  const set = (key, value) => {
    setEdits((e) => ({ ...e, [key]: value }))
    setErrors((e) => (e[key] ? { ...e, [key]: null } : e))
  }
  const reset = () => {
    setEdits({})
    setErrors({})
  }

  const save = async () => {
    const name = clean(form.name)
    const email = clean(form.email).toLowerCase()
    const bad = {}
    if (name.length < 2) bad.name = 'Escreva seu nome.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) bad.email = 'Confira o e-mail.'
    setErrors(bad)
    if (Object.keys(bad).length) return false
    const payload = { name, email, phone: 'phone' in edits ? clean(form.phone) || null : user?.phone || null }
    if ('avatar' in edits) payload.avatar = form.avatar
    setSaving(true)
    try {
      const data = await updateProfile(payload)
      applyUser(data?.user || payload)
      reset()
      toast.success('Perfil salvo.')
      return true
    } catch (err) {
      if (err?.response?.data?.error === 'EMAIL_IN_USE') setErrors({ email: 'Este e-mail já está em uso.' })
      else toast.error(errorText(err, 'Não deu para salvar o perfil. Tente de novo.'))
      return false
    } finally {
      setSaving(false)
    }
  }

  return { form, set, save, reset, dirty, saving, errors }
}

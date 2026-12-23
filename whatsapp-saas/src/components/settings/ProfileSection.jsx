import { useRef, useState } from 'react'
import { useToast } from '../../contexts/ToastContext.jsx'
import { updateProfile } from '../../services/api.js'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { UserAvatar } from '../common/UserAvatar.jsx'
import { SectionTitle } from '../layout/Page.jsx'
import { errorText } from './helpers.js'
import { SectionHead } from './parts.jsx'
import { PHOTO_ACCEPT, readPhoto } from './pickPhoto.js'

const EMPTY = { current: '', next: '', confirm: '' }

function PasswordForm() {
  const toast = useToast()
  const [form, setForm] = useState(EMPTY)
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }))
    setErrors({})
  }
  const submit = async (e) => {
    e.preventDefault()
    const v = { current: form.current.trim(), next: form.next.trim(), confirm: form.confirm.trim() }
    if (!v.current) return setErrors({ current: 'Escreva a senha atual.' })
    if (v.next.length < 6) return setErrors({ next: 'Use pelo menos 6 caracteres.' })
    if (v.next !== v.confirm) return setErrors({ confirm: 'As duas senhas estão diferentes.' })
    setSaving(true)
    try {
      await updateProfile({ currentPassword: v.current, newPassword: v.next })
      setForm(EMPTY)
      toast.success('Senha trocada.')
    } catch (err) {
      if (err?.response?.data?.error === 'INVALID_PASSWORD') setErrors({ current: 'A senha atual não confere.' })
      else toast.error(errorText(err, 'Não deu para trocar a senha. Tente de novo.'))
    } finally {
      setSaving(false)
    }
    return undefined
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <Input label="Senha atual" type="password" revealable autoComplete="current-password" value={form.current} onChange={set('current')} error={errors.current} />
      <Input label="Nova senha" type="password" revealable autoComplete="new-password" placeholder="Pelo menos 6 caracteres" value={form.next} onChange={set('next')} error={errors.next} />
      <Input label="Repita a nova senha" type="password" revealable autoComplete="new-password" value={form.confirm} onChange={set('confirm')} error={errors.confirm} />
      <Button type="submit" variant="secondary" loading={saving} disabled={!form.current.trim() || !form.next.trim()}>
        {saving ? 'Trocando' : 'Trocar senha'}
      </Button>
    </form>
  )
}

export function ProfileSection({ profile }) {
  const toast = useToast()
  const fileRef = useRef(null)
  const [reading, setReading] = useState(false)
  const { form, set, save, dirty, saving, errors } = profile

  const onPick = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setReading(true)
    try {
      set('avatar', await readPhoto(file))
    } catch (err) {
      toast.error(err.message)
    } finally {
      setReading(false)
    }
  }

  return (
    <div className="max-w-[520px] space-y-9">
      <section>
        <SectionHead>Meu perfil</SectionHead>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <div className="flex items-center gap-4 pb-1">
            <UserAvatar name={form.name} src={form.avatar} size="md" autoFetch={false} />
            <div className="min-w-0">
              <div className="flex flex-wrap gap-2">
                <input ref={fileRef} type="file" accept={PHOTO_ACCEPT} className="hidden" onChange={onPick} aria-label="Escolher foto" />
                <Button variant="secondary" size="sm" loading={reading} onClick={() => fileRef.current?.click()}>
                  {form.avatar ? 'Trocar foto' : 'Pôr foto'}
                </Button>
                {form.avatar ? <Button variant="ghost" size="sm" disabled={reading} onClick={() => set('avatar', null)}>Remover</Button> : null}
              </div>
              <p className="mt-2 text-xs text-ink3">JPG ou PNG, até 5 MB.</p>
            </div>
          </div>
          <Input label="Nome" autoComplete="name" value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
          <Input label="E-mail" type="email" autoComplete="email" value={form.email} onChange={(e) => set('email', e.target.value)} error={errors.email} />
          <Input label="Telefone" type="tel" autoComplete="tel" placeholder="(11) 99999-0000" value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={saving} disabled={!dirty}>{saving ? 'Salvando' : 'Salvar perfil'}</Button>
            {dirty && !saving ? <span role="status" className="text-sm text-ink2">Você tem mudanças sem salvar.</span> : null}
          </div>
        </form>
      </section>
      <section>
        <SectionTitle>Senha</SectionTitle>
        <PasswordForm />
      </section>
    </div>
  )
}

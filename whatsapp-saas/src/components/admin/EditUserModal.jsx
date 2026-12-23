import { useState } from 'react'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Modal } from '../common/Modal.jsx'
import { patchAdminUser } from '../../services/api.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { errorMessage, isEmail } from './adminFormat.js'

export function EditUserModal({ user, onClose, onSaved }) {
  const toast = useToast()
  const [form, setForm] = useState({ name: user.name, email: user.email, password: '' })
  const [saving, setSaving] = useState(false)
  const bind = (k) => ({ value: form[k], onChange: (e) => setForm((f) => ({ ...f, [k]: e.target.value })) })

  async function submit(e) {
    e.preventDefault()
    const body = {}
    const name = form.name.trim()
    const email = form.email.trim().toLowerCase()
    if (name.length < 2) return toast.error('O nome precisa de pelo menos 2 caracteres.')
    if (!isEmail(email)) return toast.error('Informe um e-mail válido.')
    if (form.password && form.password.length < 6) return toast.error('A senha precisa de pelo menos 6 caracteres.')
    if (name !== user.name) body.name = name
    if (email !== user.email) body.email = email
    if (form.password) body.password = form.password
    if (!Object.keys(body).length) return onClose()
    setSaving(true)
    try {
      await patchAdminUser(user.id, body)
      toast.success('Usuário atualizado.')
      onSaved()
    } catch (err) {
      toast.error(errorMessage(err))
      setSaving(false)
    }
  }

  return (
    <Modal isOpen onClose={() => !saving && onClose()} title={`Editar ${user.name}`}>
      <form onSubmit={submit} className="space-y-4">
        <Input label="Nome" {...bind('name')} />
        <Input label="E-mail (login)" type="email" {...bind('email')} />
        <Input label="Nova senha" type="password" revealable autoComplete="new-password" placeholder="Deixe vazio para manter a atual" {...bind('password')} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={saving} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

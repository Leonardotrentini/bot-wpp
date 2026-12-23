import { useEffect, useMemo, useState } from 'react'
import { Modal } from '../common/Modal.jsx'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Textarea } from '../common/Textarea.jsx'
import { Notice } from '../common/States.jsx'
import { Select } from '../common/Select.jsx'
import { createCrmContact } from '../../services/api.js'

function normalizePhoneDigits(input) {
  let digits = String(input || '').replace(/\D/g, '')
  if (!digits) return ''
  if (digits.length >= 10 && digits.length <= 11 && !digits.startsWith('55')) {
    digits = `55${digits}`
  }
  return digits
}

function isValidCrmPhone(input) {
  const digits = normalizePhoneDigits(input)
  if (digits.length < 12 || digits.length > 13) return false
  if (!digits.startsWith('55')) return false
  return true
}

function formatCrmPhonePreview(input) {
  const digits = normalizePhoneDigits(input)
  if (!isValidCrmPhone(input)) return ''
  const ddd = digits.slice(2, 4)
  const rest = digits.slice(4)
  const split = rest.length === 9 ? 5 : 4
  return `(${ddd}) ${rest.slice(0, split)}-${rest.slice(split)}`
}

export function AddCrmContactModal({
  isOpen,
  onClose,
  onCreated,
  members = [],
  showSellerSelect = false,
  defaultSellerUserId = '',
  initialTerm = '',
}) {
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [sellerUserId, setSellerUserId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')

  useEffect(() => {
    if (!isOpen) return
    // Veio da busca sem resultado: o que foi digitado já entra no campo certo.
    const isPhone = /^[\d\s()+-]+$/.test(initialTerm)
    setPhone(isPhone ? initialTerm : '')
    setName(isPhone ? '' : initialTerm)
    setNotes('')
    setSellerUserId(defaultSellerUserId || '')
    setError('')
    setErrorCode('')
    setSaving(false)
  }, [isOpen, defaultSellerUserId, initialTerm])

  const phoneValid = useMemo(() => isValidCrmPhone(phone), [phone])
  const phonePreview = useMemo(() => formatCrmPhonePreview(phone), [phone])
  const phoneDigitsTyped = String(phone || '').replace(/\D/g, '').length
  const phoneInvalidUi =
    errorCode === 'INVALID_WHATSAPP_NUMBER' ||
    errorCode === 'VALIDATION_ERROR' ||
    (Boolean(error) && !phoneValid)

  const handleSubmit = async (e) => {
    e?.preventDefault?.()
    if (!phoneValid) {
      setErrorCode('VALIDATION_ERROR')
      setError('Escreva o DDD e o número, como (11) 98765-4321.')
      return
    }
    setSaving(true)
    setError('')
    setErrorCode('')
    try {
      const { data } = await createCrmContact({
        phone: normalizePhoneDigits(phone),
        name: name.trim() || undefined,
        notes: notes.trim() || undefined,
        sellerUserId: showSellerSelect && sellerUserId ? sellerUserId : undefined,
      })
      onCreated?.(data)
      onClose?.()
    } catch (err) {
      const code = err?.response?.data?.error || ''
      setErrorCode(code)
      setError(
        err?.response?.data?.message ||
          'Não deu para adicionar o contato. Tente de novo.',
      )
    } finally {
      setSaving(false)
    }
  }

  const numberError = errorCode === 'INVALID_WHATSAPP_NUMBER' ? 'Este número não tem WhatsApp. Confira e tente de novo.' : phoneInvalidUi ? error : ''
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Novo contato"
      size="sm"
      dismissible={!saving}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={handleSubmit} disabled={!phoneValid} loading={saving}>
            {saving ? 'Conferindo' : 'Adicionar e abrir'}
          </Button>
        </>
      }
    >
      <form className="space-y-4" onSubmit={handleSubmit}>
        <div>
          <Input
            label="Telefone"
            value={phone}
            onChange={(e) => {
              setPhone(e.target.value)
              setError('')
              setErrorCode('')
            }}
            placeholder="(11) 98765-4321"
            type="tel"
            autoComplete="off"
            data-autofocus
            error={numberError}
          />
          {numberError ? null : (
            <p className="mt-1.5 text-xs text-ink3" aria-live="polite">
              {phonePreview ? (
                <>
                  Vai ser salvo como <span className="v-num font-medium text-ink">{phonePreview}</span>
                </>
              ) : phoneDigitsTyped > 0 ? (
                'Falta completar: DDD e número. O +55 entra sozinho.'
              ) : (
                'Com DDD. Pode colar com espaços ou traços.'
              )}
            </p>
          )}
        </div>
        {error && !numberError ? (
          <Notice tone="err" title="Não deu para adicionar">
            {error}
          </Notice>
        ) : null}
        <Input label="Nome (opcional)" value={name} onChange={(e) => setName(e.target.value)} placeholder="Como você chama este contato" />
        {showSellerSelect && members.length > 0 ? (
          <Select label="Vendedor" value={sellerUserId} onChange={(e) => setSellerUserId(e.target.value)}>
            <option value="">Eu</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.name || m.email}
                {m.role === 'OWNER' ? ' (dono)' : ''}
              </option>
            ))}
          </Select>
        ) : null}
        <Textarea label="Anotação (opcional)" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Só a sua equipe vê" />
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  )
}

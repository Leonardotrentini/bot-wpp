import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Input } from '../../common/Input.jsx'
import { ColorField } from './pieces.jsx'

/** Nome + cor: criar ou editar etapa e tag. Só limpa depois que o servidor confirma. */
export function NameColorForm({ initial, placeholder, submitLabel, colorLabel, onSubmit, onCancel, nextColor, maxLength = 40, initialColor, autoFocus = false }) {
  const [name, setName] = useState(initial?.name || '')
  const [color, setColor] = useState(initial?.color || initialColor || '#38bdf8')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e) => {
    e.preventDefault()
    if (!name.trim() || saving) return
    setSaving(true)
    setError('')
    const problem = await onSubmit({ name: name.trim(), color })
    setSaving(false)
    if (problem) setError(problem)
    else if (!initial) {
      setName('')
      if (nextColor) setColor(nextColor(color))
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-start gap-2">
      <ColorField value={color} onChange={setColor} label={colorLabel} />
      <div className={`min-w-[130px] flex-1 ${onCancel ? 'max-[480px]:basis-[calc(100%-52px)]' : ''}`}>
        <Input
          aria-label={placeholder}
          placeholder={placeholder}
          value={name}
          maxLength={maxLength}
          error={error}
          onChange={(e) => {
            setName(e.target.value)
            setError('')
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !onCancel) return
            e.stopPropagation()
            onCancel()
          }}
          {...(initial || autoFocus ? { 'data-autofocus': '', autoFocus: true } : null)}
        />
      </div>
      {onCancel ? (
        <Button variant="ghost" className="max-[480px]:ml-auto" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
      ) : null}
      <Button type="submit" variant={initial ? 'primary' : 'secondary'} disabled={!name.trim()} loading={saving}>
        {initial ? null : <Plus size={18} strokeWidth={1.8} aria-hidden />}
        {submitLabel}
      </Button>
    </form>
  )
}

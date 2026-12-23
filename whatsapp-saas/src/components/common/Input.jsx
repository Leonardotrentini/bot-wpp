import { useId, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { fieldClass, FieldError, FieldLabel } from './Field.jsx'

export function Input({ label, error, className = '', id, type = 'text', revealable = false, icon: Icon = null, ...props }) {
  const autoId = useId()
  const inputId = id || props.name || autoId
  const canReveal = type === 'password' && revealable
  const [visible, setVisible] = useState(false)

  return (
    <div className="block w-full">
      {label ? <label htmlFor={inputId}><FieldLabel>{label}</FieldLabel></label> : null}
      <span className="relative block">
        {Icon ? <Icon size={18} strokeWidth={1.6} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink3" aria-hidden /> : null}
        <input
          id={inputId}
          type={canReveal && visible ? 'text' : type}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${inputId}-erro` : undefined}
          className={`${fieldClass} h-9 px-3 max-lg:h-11 ${Icon ? 'pl-9' : ''} ${canReveal ? 'pr-11' : ''} ${error ? 'border-err' : 'border-field'} ${className}`}
          {...props}
        />
        {canReveal && (
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-lg text-ink3 hover:text-ink"
            aria-label={visible ? 'Ocultar senha' : 'Mostrar senha'}
          >
            {visible ? <EyeOff size={18} strokeWidth={1.6} /> : <Eye size={18} strokeWidth={1.6} />}
          </button>
        )}
      </span>
      <FieldError id={`${inputId}-erro`}>{error}</FieldError>
    </div>
  )
}

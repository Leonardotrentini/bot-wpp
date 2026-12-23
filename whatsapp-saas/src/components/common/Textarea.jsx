import { forwardRef } from 'react'
import { fieldClass, FieldError, FieldLabel } from './Field.jsx'

export const Textarea = forwardRef(function Textarea({ label, error, className = '', rows = 4, ...props }, ref) {
  return (
    <label className="block w-full">
      {label && <FieldLabel>{label}</FieldLabel>}
      <textarea
        ref={ref}
        rows={rows}
        aria-invalid={error ? true : undefined}
        className={`${fieldClass} resize-y px-3 py-2.5 leading-[21px] ${error ? 'border-err' : 'border-field'} ${className}`}
        {...props}
      />
      <FieldError>{error}</FieldError>
    </label>
  )
})

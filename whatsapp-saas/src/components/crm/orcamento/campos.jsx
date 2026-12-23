import { fieldClass } from '../../common/Field.jsx'

export const inputClass = `${fieldClass} h-9 border-field px-3 max-lg:h-11 max-lg:text-base`

export const areaClass = `${fieldClass} border-field px-3 py-2 max-lg:text-base`

export function Campo({ label, className = '', children }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-sm font-semibold text-ink">{label}</span>
      {children}
    </label>
  )
}

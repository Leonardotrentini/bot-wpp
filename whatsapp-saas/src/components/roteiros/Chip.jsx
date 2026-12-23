import { Check } from 'lucide-react'

/** Opção de marcar, em forma de botão. */
export function Chip({ on, off, type = 'checkbox', name, title, onChange, children }) {
  return (
    <label title={title} className={`relative inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-go max-lg:h-11 ${on ? 'border-go bg-sel font-semibold' : 'border-line bg-s1 text-ink2 hover:text-ink'} ${off ? 'cursor-not-allowed opacity-45' : ''}`}>
      <input type={type} name={name} className="sr-only" checked={on} disabled={off} onChange={onChange} />
      {on ? <Check size={15} strokeWidth={2.2} className="text-go" aria-hidden /> : null}
      {children}
    </label>
  )
}

export const inputClass =
  'w-full rounded-xl border border-brand-700 bg-brand-950/60 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-600 outline-none focus:border-accent-500/50'

export function Campo({ label, className = '', children }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1 block text-xs font-medium text-stone-400">{label}</span>
      {children}
    </label>
  )
}

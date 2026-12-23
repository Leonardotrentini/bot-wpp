export function Toggle({ checked, onChange, label, disabled, ariaLabel }) {
  const control = (
    <button
      type="button"
      role="switch"
      aria-checked={!!checked}
      aria-label={label ? undefined : ariaLabel || 'Ligar ou desligar'}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onChange?.(!checked)
      }}
      className={`relative h-[22px] w-[38px] shrink-0 rounded-full border-[1.5px] transition-colors duration-[120ms] after:absolute after:-inset-3 disabled:opacity-45 ${checked ? 'border-primary bg-primary' : 'border-field'}`}
    >
      <span
        className={`absolute left-[2.5px] top-1/2 h-3.5 w-3.5 -translate-y-1/2 rounded-full transition-transform duration-[120ms] ${checked ? 'translate-x-4 bg-[#fff]' : 'bg-field'}`}
      />
    </button>
  )
  if (!label) return control
  return (
    <label className={`flex items-center gap-3 max-lg:min-h-11 ${disabled ? 'pointer-events-none opacity-50' : 'cursor-pointer'}`}>
      {control}
      <span className="text-sm text-ink">{label}</span>
    </label>
  )
}

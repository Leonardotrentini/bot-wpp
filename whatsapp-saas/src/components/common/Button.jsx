const variants = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover active:bg-primary-press',
  secondary: 'border border-line bg-s1 text-ink hover:bg-s2 active:bg-s3',
  ghost: 'text-ink2 hover:bg-s2 hover:text-ink active:bg-s3',
  danger: 'bg-danger text-on-primary hover:bg-danger-hover active:brightness-90',
  outline: 'border border-line bg-s1 text-ink hover:bg-s2 active:bg-s3',
}
const sizes = {
  sm: 'relative h-8 px-3 rounded-lg max-lg:h-10 text-sm max-lg:after:absolute max-lg:after:-inset-y-[3px] max-lg:after:inset-x-0',
  md: 'h-9 px-3.5 rounded-lg max-lg:h-11 text-sm max-lg:text-[15px]',
  lg: 'h-11 px-5 rounded-lg text-[15px] max-lg:h-12',
}

/** Três peças do Trilho acendendo: o carregamento dentro do botão. */
export function ButtonProgress() {
  return (
    <span className="inline-flex h-[3px] w-9 gap-[3px]" aria-hidden>
      {[0, 1, 2].map((i) => (
        <i key={i} className="flex-1 bg-current" style={{ transform: 'skewX(-35deg)', animation: `v-run 900ms ${i * 150}ms infinite` }} />
      ))}
    </span>
  )
}

export function Button({
  children,
  variant = 'primary',
  className = '',
  size = 'md',
  disabled,
  loading = false,
  type = 'button',
  ...props
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap font-semibold transition-[background-color,color,transform] duration-[120ms] active:scale-[0.98] disabled:pointer-events-none ${loading ? '' : 'disabled:opacity-45'} ${variants[variant] || variants.primary} ${sizes[size] || sizes.md} ${className}`}
      {...props}
    >
      {children}
      {loading ? <ButtonProgress /> : null}
    </button>
  )
}

/** Botão só de ícone: 36 px no computador, 44 px no toque. `label` é obrigatório. */
export function IconButton({ icon: Icon, label, className = '', size = 20, active = false, type = 'button', ...props }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg transition-colors duration-[120ms] hover:bg-s2 hover:text-ink active:bg-s3 disabled:pointer-events-none disabled:opacity-45 max-lg:h-11 max-lg:w-11 ${active ? 'bg-sel text-go' : 'text-ink2'} ${className}`}
      {...props}
    >
      <Icon size={size} strokeWidth={1.6} aria-hidden />
    </button>
  )
}

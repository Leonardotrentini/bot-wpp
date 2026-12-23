const styles = {
  default: 'border-line text-ink2',
  success: 'border-line text-go',
  warning: 'border-line text-warn',
  muted: 'border-line text-ink3',
}
export function Badge({ children, variant = 'default', className = '' }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-xs font-medium ${styles[variant] || styles.default} ${className}`}>
      {children}
    </span>
  )
}

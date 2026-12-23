/** Aparência única dos campos de texto. */
export const fieldClass =
  'w-full rounded-lg border bg-s1 text-sm text-ink placeholder:text-ink3 outline-none transition-[border-color,box-shadow] duration-[120ms] focus:border-go focus:shadow-[0_0_0_1px_var(--v-go)] disabled:cursor-not-allowed disabled:opacity-50 read-only:text-ink2'

export function FieldLabel({ children, hint }) {
  return (
    <span className="mb-1.5 block text-sm font-semibold text-ink">
      {children}
      {hint ? <span className="ml-1.5 font-normal text-ink3">{hint}</span> : null}
    </span>
  )
}
export function FieldError({ children, id }) {
  return children ? (
    <span id={id} role="alert" className="mt-1.5 block text-xs text-err">
      {children}
    </span>
  ) : null
}

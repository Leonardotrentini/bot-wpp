/** V de metal: quatro facetas, o corte de 35° que dá origem ao Trilho. */
export function BrandMark({ size = 26, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden>
      <path fill="#A8843C" d="M8 12l5 3 19 37v5z" />
      <path fill="#E4CB8C" d="M8 12h11l13 29v11L13 15z" />
      <path fill="#C9A95A" d="M56 12l-5 3-19 37v5z" />
      <path fill="#F0DDA9" d="M56 12H45L32 41v11l19-37z" />
    </svg>
  )
}

export function BrandLogo({ collapsed = false, className = '' }) {
  return (
    <span className={`flex min-w-0 items-center gap-2 ${className}`}>
      <BrandMark />
      {collapsed ? <span className="sr-only">Vesto</span> : <span className="v-title text-lg leading-6 text-ink">Vesto</span>}
    </span>
  )
}

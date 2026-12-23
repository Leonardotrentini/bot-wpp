/** Bloco com moldura. `padding={false}` quando o conteúdo cuida das próprias margens. */
export function Card({ children, className = '', padding = true, ...props }) {
  return (
    <div className={`rounded-xl border border-line bg-s1 text-ink ${padding ? 'p-5 max-lg:p-4' : ''} ${className}`} {...props}>
      {children}
    </div>
  )
}

/** Trilho em movimento: a única forma de "carregando" do sistema. */
export function Spinner({ className = '' }) {
  const small = /\bh-(3|3\.5|4|5)\b/.test(className)
  return (
    <span className={`inline-flex items-center justify-center ${small ? 'w-5' : 'w-16'}`} role="status" aria-label="Carregando">
      <span className={`flex w-full ${small ? 'h-[3px] gap-[2px]' : 'h-1 gap-1'}`}>
        {Array.from({ length: small ? 3 : 5 }, (_, i) => (
          <i key={i} className="flex-1 bg-go" style={{ transform: 'skewX(-35deg)', animation: `v-run 1000ms ${i * 130}ms infinite` }} />
        ))}
      </span>
    </span>
  )
}

export function Skeleton({ className = '' }) {
  return <div className={`animate-pulse rounded-md bg-s2 ${className}`} aria-hidden />
}

/** Lista carregando: mesma forma da lista pronta. */
export function ListSkeleton({ rows = 6, avatar = true, className = '' }) {
  return (
    <div className={className} role="status" aria-label="Carregando">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 py-3">
          {avatar ? <Skeleton className="h-10 w-10 shrink-0 !rounded-full" /> : null}
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3" />
            <div style={{ width: `${52 + ((i * 17) % 38)}%` }}>
              <Skeleton className="h-3" />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

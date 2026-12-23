/** Etapa de perda não existe no banco: reconhecida só pelo nome, para mostrar em cinza. */
export const isLostStage = (name) => /perdid|desist|cancelad|sem interesse/i.test(String(name || ''))

/**
 * Trilho: um segmento por etapa, aceso até a atual. O ouro vem só de venda registrada.
 * index: posição da etapa (0..n-1) ou -1 para "Sem etapa".
 * fresh: muda quando uma venda acaba de ser registrada, e o ouro se enche da esquerda para a direita.
 */
export function Trilho({ total, index = -1, won = false, lost = false, fresh = null, className = '', label }) {
  if (!total || total < 2) return null
  const text = label || (index < 0 ? 'Sem etapa' : `Etapa ${index + 1} de ${total}`)
  const spoken = won ? `${text}, com venda registrada` : text
  const gold = won ? (
    <span key={fresh || 'ouro'} data-ouro={fresh ? 'novo' : ''} className={`ml-[3px] flex flex-[0.45] ${fresh ? 'v-gold' : ''}`}>
      <i className="flex-1 bg-gold-fill" style={{ transform: 'skewX(-35deg)' }} />
    </span>
  ) : null
  if (total > 8) {
    return (
      <span role="img" aria-label={spoken} className={`flex h-[3px] w-full gap-1 ${className}`}>
       <span className="relative flex-[8] overflow-hidden bg-track">
        <i className={`absolute inset-y-0 -left-0.5 ${lost ? 'bg-ink3' : 'bg-go'}`} style={{ width: `${((index + 1) / total) * 100}%`, transform: 'skewX(-35deg)' }} />
       </span>
        {gold}
      </span>
    )
  }
  return (
    <span role="img" aria-label={spoken} className={`flex h-[3px] w-full gap-1 ${className}`}>
      {Array.from({ length: total }, (_, i) => {
        const on = lost ? i === index : i <= index
        return (
          <i
            key={i}
            className={`flex-1 transition-colors duration-200 ${on ? (lost ? 'bg-ink3' : 'bg-go') : 'bg-track'}`}
            style={{ transform: 'skewX(-35deg)', transitionDelay: `${i * 30}ms` }}
          />
        )
      })}
      {gold}
    </span>
  )
}

/** Barra de quantidade com a ponta cortada. */
export function CutBar({ value, max, gold = false, className = 'h-[3px]' }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0
  return (
    <span className={`relative block w-full overflow-hidden bg-track ${className}`} aria-hidden>
      {pct > 0 ? (
        <i
          className={`absolute inset-y-0 -left-1 transition-[width] duration-[280ms] ${gold ? 'bg-gold-fill' : 'bg-go'}`}
          style={{ width: `calc(${pct}% + 4px)`, transform: 'skewX(-35deg)' }}
        />
      ) : null}
    </span>
  )
}

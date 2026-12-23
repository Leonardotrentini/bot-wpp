import { useState } from 'react'
import { Lightbulb, X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { markTipSeen, tipSeen } from './chatHelpers.js'

/** Dica de uma linha no lugar de uso. Fechou, não volta. */
export function Tip({ id, children, className = '' }) {
  const [hidden, setHidden] = useState(() => tipSeen(id))
  if (hidden) return null
  return (
    <p className={`flex items-center gap-2 text-sm text-ink2 ${className}`}>
      <Lightbulb size={16} strokeWidth={1.6} className="shrink-0 text-go" aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
      <IconButton
        icon={X}
        size={16}
        label="Fechar dica"
        onClick={() => {
          markTipSeen(id)
          setHidden(true)
        }}
      />
    </p>
  )
}

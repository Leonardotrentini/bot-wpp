import { useState } from 'react'
import { GripVertical } from 'lucide-react'

export function Dot({ color, className = 'h-2 w-2' }) {
  return <span aria-hidden className={`shrink-0 rounded-full ${color ? '' : 'border border-ink3'} ${className}`} style={color ? { backgroundColor: color } : undefined} />
}

/** Bolinha de cor que abre a escolha de cor do sistema. */
export function ColorField({ value, onChange, label = 'Cor' }) {
  return (
    <label title={label} className="relative grid h-9 w-9 shrink-0 cursor-pointer place-items-center rounded-lg border border-field bg-s1 focus-within:border-go max-lg:h-11 max-lg:w-11">
      <span aria-hidden className="h-4 w-4 rounded-full" style={{ backgroundColor: value }} />
      <input type="color" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
    </label>
  )
}

/** Ordenar arrastando pela alça. Devolve o que cada linha e cada alça precisam. */
export function useRowDrag(onDrop, disabled) {
  const [drag, setDrag] = useState({ from: null, over: null })
  const end = () => setDrag({ from: null, over: null })
  return {
    row: (i) => ({
      onDragOver: (e) => {
        if (drag.from == null) return
        e.preventDefault()
        if (drag.over !== i) setDrag((d) => ({ ...d, over: i }))
      },
      onDrop: (e) => {
        if (drag.from == null) return
        e.preventDefault()
        const { from } = drag
        end()
        if (from !== i) onDrop(from, i)
      },
    }),
    rowClass: (i) => (drag.from === i ? 'opacity-45' : drag.over === i && drag.from != null ? 'bg-sel' : ''),
    handle: (i, label) => (
      <span
        draggable={!disabled}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', String(i))
          setTimeout(() => setDrag({ from: i, over: null }))
        }}
        onDragEnd={end}
        title={label}
        className={`grid h-9 w-6 shrink-0 place-items-center text-ink3 max-lg:hidden ${disabled ? 'opacity-45' : 'cursor-grab hover:text-ink active:cursor-grabbing'}`}
      >
        <GripVertical size={18} strokeWidth={1.6} aria-hidden />
      </span>
    ),
  }
}

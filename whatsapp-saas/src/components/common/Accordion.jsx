import { ChevronDown } from 'lucide-react'
import { useState } from 'react'

export function Accordion({ items }) {
  const [open, setOpen] = useState(null)
  return (
    <div className="border-t border-line">
      {items.map((item, i) => (
        <div key={item.q} className="border-b border-line">
          <button
            type="button"
            className="flex min-h-14 w-full items-center gap-4 py-3 text-left text-base font-semibold text-ink"
            onClick={() => setOpen(open === i ? null : i)}
            aria-expanded={open === i}
          >
            <span className="flex-1">{item.q}</span>
            <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-200 ${open === i ? 'rotate-180' : ''}`} aria-hidden />
          </button>
          {open === i ? <p className="v-in max-w-[68ch] pb-5 text-[15px] leading-6 text-ink2">{item.a}</p> : null}
        </div>
      ))}
    </div>
  )
}

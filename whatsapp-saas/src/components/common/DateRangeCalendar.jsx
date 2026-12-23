import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button, IconButton } from './Button.jsx'
import { shortDay, todayYmd } from '../../lib/period.js'

const WEEKDAYS = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S']
const WEEKDAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']
const pad = (n) => String(n).padStart(2, '0')
const ymdOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`

/** Escolha de início e fim em dois cliques. `bare` tira a moldura, para usar dentro de painel. */
export function DateRangeCalendar({ start = '', end = '', onChange, onApply, maxDate, minDate, bare = false }) {
  const last = maxDate || todayYmd()
  const today = todayYmd()
  const [view, setView] = useState(() => {
    const [y, m] = (end || start || last).split('-').map(Number)
    return { y, m: m - 1 }
  })
  const cells = useMemo(() => {
    const lead = new Date(view.y, view.m, 1).getDay()
    const count = new Date(view.y, view.m + 1, 0).getDate()
    return [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => ymdOf(view.y, view.m, i + 1))]
  }, [view])
  const shift = (n) => {
    const d = new Date(view.y, view.m + n, 1)
    setView({ y: d.getFullYear(), m: d.getMonth() })
  }
  const pick = (ymd) => {
    if (!start || end) onChange?.({ start: ymd, end: '' })
    else if (ymd < start) onChange?.({ start: ymd, end: start })
    else onChange?.({ start, end: ymd })
  }
  const month = new Date(view.y, view.m, 1).toLocaleDateString('pt-BR', { month: 'long' })
  const label = start && end ? (start === end ? shortDay(start) : `${shortDay(start)} a ${shortDay(end)}`) : start ? `${shortDay(start)}, escolha o fim` : 'Escolha o início'
  const lastMonth = ymdOf(view.y, view.m, 31) >= last
  const firstMonth = Boolean(minDate && ymdOf(view.y, view.m, 1) <= minDate)

  return (
    <div role="group" aria-label="Período" className={`w-[292px] max-w-full select-none text-ink max-lg:w-full ${bare ? '' : 'rounded-xl border border-line bg-s3 p-3 shadow-xl'}`}>
      <div className="mb-1 flex items-center">
        <IconButton icon={ChevronLeft} label="Mês anterior" size={18} onClick={() => shift(-1)} disabled={firstMonth} />
        <p className="flex-1 text-center text-sm font-semibold first-letter:uppercase" aria-live="polite">{month} {view.y}</p>
        <IconButton icon={ChevronRight} label="Próximo mês" size={18} onClick={() => shift(1)} disabled={lastMonth} />
      </div>
      <div className="grid grid-cols-7 text-center text-xs text-ink3" aria-hidden>
        {WEEKDAYS.map((w, i) => <span key={i} className="py-1.5">{w}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-y-0.5">
        {cells.map((ymd, i) => {
          if (!ymd) return <span key={`v${i}`} />
          const off = ymd > last || (minDate && ymd < minDate)
          const edge = ymd === start || ymd === end
          const inside = start && end && ymd > start && ymd < end
          return (
            <button
              key={ymd}
              type="button"
              disabled={off}
              aria-pressed={Boolean(edge || inside)}
              aria-current={ymd === today ? 'date' : undefined}
              aria-label={`${WEEKDAY_NAMES[i % 7]}, ${shortDay(ymd, true)}`}
              onClick={() => pick(ymd)}
              className={`v-num h-9 text-sm transition-colors duration-[120ms] disabled:opacity-35 max-lg:h-11 max-lg:text-base ${edge ? 'rounded-lg bg-primary font-semibold text-on-primary' : inside ? 'bg-sel text-ink' : 'rounded-lg text-ink enabled:hover:bg-s2'} ${ymd === today && !edge ? 'font-semibold text-go underline decoration-2 underline-offset-4' : ''}`}
            >
              {Number(ymd.slice(8))}
            </button>
          )
        })}
      </div>
      <div className="mt-2 flex min-h-9 items-center gap-2 border-t border-line pt-2.5">
        <span className="flex-1 text-sm text-ink2">{label}</span>
        {onApply ? <Button size="sm" onClick={onApply} disabled={!start}>Aplicar</Button> : null}
      </div>
    </div>
  )
}

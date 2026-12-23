import { useRef, useState } from 'react'
import { Tabs } from './Tabs.jsx'
import { Popover } from './Menu.jsx'
import { Sheet } from './Modal.jsx'
import { Button } from './Button.jsx'
import { DateRangeCalendar } from './DateRangeCalendar.jsx'
import { shortDay } from '../../lib/period.js'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

/** Hoje, 7 dias, 30 dias e Período. `extras` são atalhos longos dentro de Período. */
export function PeriodTabs({ value, onChange, extras = [], extraTabs = [], minDate, className = '' }) {
  const { period, start, end } = value
  const phone = useMobileLayout()
  const box = useRef(null)
  const [anchor, setAnchor] = useState(null)
  const [draft, setDraft] = useState(null)
  const extra = extras.find((e) => e.id === period)
  const custom = extra?.label || (period === 'custom' && start ? (!end || end === start ? shortDay(start) : `${shortDay(start)} a ${shortDay(end)}`) : 'Período')
  const tabs = [{ id: 'hoje', label: 'Hoje' }, ...extraTabs, { id: '7d', label: '7 dias' }, { id: '30d', label: '30 dias' }, { id: 'custom', label: custom }]
  const close = () => setDraft(null)
  const apply = (next) => {
    onChange(next)
    close()
  }
  const pick = (id) => {
    if (id !== 'custom') return apply({ period: id, start: '', end: '' })
    setAnchor(box.current?.querySelector('[role="tab"]:last-of-type') || box.current)
    setDraft({ start: period === 'custom' ? start : '', end: period === 'custom' ? end : '' })
  }
  const panel = draft ? (
    <>
      {extras.length ? (
        <div className="mb-3 flex flex-wrap gap-2 border-b border-line pb-3">
          {extras.map((e) => (
            <Button key={e.id} size="sm" variant="secondary" className={period === e.id ? '!border-go !bg-sel' : ''} onClick={() => apply({ period: e.id, start: '', end: '' })}>
              {e.label}
            </Button>
          ))}
        </div>
      ) : null}
      <DateRangeCalendar
        bare
        start={draft.start}
        end={draft.end}
        minDate={minDate}
        onChange={(d) => setDraft(d)}
        onApply={() => apply({ period: 'custom', start: draft.start, end: draft.end || draft.start })}
      />
    </>
  ) : null
  return (
    <div ref={box} className={`min-w-0 ${className}`}>
      <Tabs label="Período" tabs={tabs} active={extra ? 'custom' : period} onChange={pick} />
      {phone ? (
        <Sheet isOpen={Boolean(draft)} onClose={close} title="Período">{panel}</Sheet>
      ) : (
        <Popover anchor={anchor} open={Boolean(draft)} onClose={close} align="start" role="dialog" label="Escolher período" className="p-3">{panel}</Popover>
      )}
    </div>
  )
}

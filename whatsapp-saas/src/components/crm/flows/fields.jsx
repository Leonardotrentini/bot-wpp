import { useState } from 'react'
import { Check } from 'lucide-react'
import { fieldClass } from '../../common/Field.jsx'
import { Select } from '../../common/Select.jsx'
import { MAX_NO_REPLY_MINUTES, buildNoReplyTriggerPatch, getNoReplyDelayUi, resolveNoReplyMinutes } from '../../../lib/flowNoReplyDelay.js'

/** Número que pode ficar vazio enquanto a pessoa digita; ao sair, volta para um valor válido. */
export function NumberField({ value, onChange, min = 0, max, label, className = 'w-20' }) {
  const [draft, setDraft] = useState(null)
  const commit = (text) => {
    const n = Number(text)
    if (text !== '' && Number.isFinite(n) && n >= min) onChange(Math.min(max ?? n, Math.round(n)))
  }
  return (
    <span className={`inline-block ${className}`}>
      <input
        type="number"
        inputMode="numeric"
        aria-label={label}
        min={min}
        max={max}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value)
          commit(e.target.value)
        }}
        onBlur={() => setDraft(null)}
        className={`${fieldClass} v-num h-9 border-field px-3 max-lg:h-11`}
      />
    </span>
  )
}

export function InlineSelect({ label, value, onChange, options, error, className = 'w-auto min-w-[104px] max-w-full', menu = 200 }) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={className} minMenuWidth={menu} triggerClassName={error ? 'border-err' : ''}>
      {options.map(([v, text]) => (
        <option key={v || 'vazio'} value={v}>
          {text}
        </option>
      ))}
    </Select>
  )
}
export const TagSelect = ({ tags, value, ...rest }) => <InlineSelect label="Tag" value={value || ''} options={[['', 'Escolher tag'], ...tags.map((t) => [t.id, t.name])]} {...rest} />
export const StageSelect = ({ stages, value, lead = [], ...rest }) => (
  <InlineSelect label="Etapa" value={value || ''} options={[...lead, ...stages.map((s) => [s.id, s.label || s.name])]} menu={240} {...rest} />
)

const UNIT = { minutes: 1, hours: 60, days: 1440 }
/** "2 dias": tempo sem resposta. Dias são guardados em horas, como o servidor espera. */
export function NoReplyField({ trigger, onChange }) {
  const minutes = resolveNoReplyMinutes(trigger)
  const [unit, setUnit] = useState(() => (minutes >= 2880 && minutes % 1440 === 0 ? 'days' : getNoReplyDelayUi(trigger).unit))
  const value = Math.max(1, Math.round(minutes / UNIT[unit]))
  const save = (n, u) => onChange(buildNoReplyTriggerPatch(u === 'days' ? n * 24 : n, u === 'days' ? 'hours' : u))
  return (
    <span className="flex items-center gap-2">
      <NumberField label="Tempo sem resposta" min={1} max={Math.floor(MAX_NO_REPLY_MINUTES / UNIT[unit])} value={value} onChange={(n) => save(n, unit)} className="w-[72px]" />
      <InlineSelect
        label="Unidade do tempo"
        value={unit}
        menu={130}
        options={[['minutes', value === 1 ? 'minuto' : 'minutos'], ['hours', value === 1 ? 'hora' : 'horas'], ['days', value === 1 ? 'dia' : 'dias']]}
        onChange={(u) => {
          setUnit(u)
          save(Math.min(value, Math.floor(MAX_NO_REPLY_MINUTES / UNIT[u])), u)
        }}
      />
    </span>
  )
}

/** Marcar várias tags. */
export function TagChecks({ tags, value = [], onChange, label }) {
  if (!tags.length) return <p className="text-sm text-ink3">Você ainda não tem tags.</p>
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {tags.map((t) => {
        const on = value.includes(t.id)
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((id) => id !== t.id) : [...value, t.id])}
            className={`inline-flex h-8 max-w-full items-center gap-2 rounded-lg border px-2.5 text-sm max-lg:h-11 max-lg:px-3 ${on ? 'border-go bg-sel font-semibold text-ink' : 'border-line text-ink2 hover:bg-s2 hover:text-ink'}`}
          >
            {on ? <Check size={14} strokeWidth={2.2} className="shrink-0 text-go" aria-hidden /> : <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: t.color }} />}
            <span className="truncate">{t.name}</span>
          </button>
        )
      })}
    </div>
  )
}

import { X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import { InlineSelect, NumberField } from './flows/fields.jsx'
import { buildActionDelayPatch, getActionDelayUi, maxDelayForUnit } from '../../lib/flowActionDelay.js'

/** "Esperar 2 horas antes deste passo". Zero tira a espera. */
export function FlowActionDelay({ action, onChange }) {
  const { value, unit } = getActionDelayUi(action)
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
      Esperar
      <NumberField label="Tempo de espera" min={1} max={maxDelayForUnit(unit)} value={value} onChange={(n) => onChange(buildActionDelayPatch(n, unit))} className="w-[72px]" />
      <InlineSelect
        label="Unidade da espera"
        value={unit}
        menu={140}
        options={[['seconds', value === 1 ? 'segundo' : 'segundos'], ['minutes', value === 1 ? 'minuto' : 'minutos'], ['hours', value === 1 ? 'hora' : 'horas']]}
        onChange={(u) => onChange(buildActionDelayPatch(Math.min(value, maxDelayForUnit(u)), u))}
      />
      <span className="max-lg:hidden">antes deste passo</span>
      <IconButton icon={X} size={18} label="Tirar a espera" onClick={() => onChange(buildActionDelayPatch(0, 'minutes'))} />
    </div>
  )
}

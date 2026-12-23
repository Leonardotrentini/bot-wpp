import { NumberField } from './flows/fields.jsx'
import { MAX_RECORDING_DELAY_SECONDS, buildRecordingDelayPatch, getRecordingDelayUi } from '../../lib/flowRecordingDelay.js'

/** Quanto tempo o cliente vê "gravando áudio" antes de o áudio chegar. */
export function FlowRecordingDelay({ action, onChange }) {
  const seconds = getRecordingDelayUi(action)
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
        Mostrar “gravando áudio” por
        <NumberField label="Segundos gravando" min={0} max={MAX_RECORDING_DELAY_SECONDS} value={seconds} onChange={(n) => onChange(buildRecordingDelayPatch(n))} className="w-[72px]" />
        segundos
      </div>
      {seconds ? null : <p className="mt-1 text-xs text-ink3">Com 0, usamos a duração do próprio áudio.</p>}
    </div>
  )
}

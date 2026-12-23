import { useMemo } from 'react'
import { Plus, Trash2, ChevronUp, ChevronDown } from 'lucide-react'
import {
  DEFAULT_FUNNEL_STEPS,
  createFunnelStepId,
  normalizeFunnelSteps,
} from '../../../lib/reportFunnelConfig.js'
import { Button, IconButton } from '../../common/Button.jsx'
import { Input } from '../../common/Input.jsx'
import { FunnelBars } from '../../home/FunnelBars.jsx'

function conversionRate(from, to) {
  if (!from || from <= 0) return null
  return Math.round((to / from) * 1000) / 10
}

export function FunnelWidget({ payload }) {
  const stages = payload?.stages || []
  if (!stages.length) {
    return <p className="text-ink2">Nenhuma etapa criada.</p>
  }

  return <FunnelBars steps={stages.map((x) => ({ label: x.stageName, value: x.count }))} />
}

function FunnelTagEditor({ steps, tags, onChange }) {
  const availableTags = tags || []

  const updateStep = (index, patch) => {
    const next = steps.map((s, i) => (i === index ? { ...s, ...patch } : s))
    onChange(normalizeFunnelSteps(next))
  }

  const toggleTag = (index, tagId) => {
    const step = steps[index]
    const has = step.tagIds.includes(tagId)
    const tagIds = has ? step.tagIds.filter((id) => id !== tagId) : [...step.tagIds, tagId]
    const selected = availableTags.filter((t) => tagIds.includes(t.id))
    const label =
      selected.length > 0
        ? selected.map((t) => t.name).join(' · ')
        : step.systemKey
          ? DEFAULT_FUNNEL_STEPS.find((d) => d.systemKey === step.systemKey)?.label || step.label
          : step.label
    updateStep(index, {
      tagIds,
      label,
      systemKey: tagIds.length ? null : step.systemKey || DEFAULT_FUNNEL_STEPS[index]?.systemKey || null,
    })
  }

  const moveStep = (index, direction) => {
    const nextIdx = direction === 'up' ? index - 1 : index + 1
    if (nextIdx < 0 || nextIdx >= steps.length) return
    const next = [...steps]
    const [item] = next.splice(index, 1)
    next.splice(nextIdx, 0, item)
    onChange(normalizeFunnelSteps(next))
  }

  const removeStep = (index) => {
    if (steps.length <= 1) return
    onChange(normalizeFunnelSteps(steps.filter((_, i) => i !== index)))
  }

  const addStep = () => {
    onChange(
      normalizeFunnelSteps([
        ...steps,
        {
          id: createFunnelStepId(),
          label: `Etapa ${steps.length + 1}`,
          systemKey: null,
          tagIds: [],
        },
      ]),
    )
  }

  return (
    <div className="mb-5 border-b border-line pb-4">
      <div className="mb-1 flex items-center gap-2">
        <p className="flex-1 font-semibold">Etapas deste gráfico</p>
        <Button size="sm" variant="ghost" onClick={() => onChange(DEFAULT_FUNNEL_STEPS.map((x) => ({ ...x, tagIds: [] })))}>Usar o padrão</Button>
      </div>
      {!availableTags.length ? <p className="mb-2 text-ink2">Crie tags em Conversas para montar o seu.</p> : null}
      {steps.map((step, index) => (
        <div key={step.id} className="border-t border-line py-3">
          <div className="flex items-center gap-1">
            <span className="v-num w-5 text-ink3">{index + 1}</span>
            <Input value={step.label} onChange={(e) => updateStep(index, { label: e.target.value })} placeholder="Nome da etapa" aria-label={`Nome da etapa ${index + 1}`} />
            <IconButton icon={ChevronUp} size={18} label="Subir etapa" disabled={index === 0} onClick={() => moveStep(index, 'up')} />
            <IconButton icon={ChevronDown} size={18} label="Descer etapa" disabled={index === steps.length - 1} onClick={() => moveStep(index, 'down')} />
            <IconButton icon={Trash2} size={18} label="Tirar etapa" disabled={steps.length <= 1} onClick={() => removeStep(index)} />
          </div>
          {step.systemKey && !step.tagIds.length ? <p className="mt-1.5 pl-6 text-xs text-ink3">Contada pelo Vesto. Marque tags para contar do seu jeito.</p> : null}
          <div className="mt-2 flex flex-wrap gap-1.5 pl-6">
            {availableTags.map((tag) => {
              const selected = step.tagIds.includes(tag.id)
              return (
                <button key={tag.id} type="button" aria-pressed={selected} onClick={() => toggleTag(index, tag.id)} className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs max-lg:h-10 max-lg:text-sm ${selected ? 'border-go bg-sel text-ink' : 'border-line text-ink2 hover:bg-s2'}`}>
                  <i className="h-2 w-2 rounded-full" style={{ backgroundColor: tag.color || 'var(--v-ink3)' }} aria-hidden />{tag.name}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <Button size="sm" variant="secondary" onClick={addStep}><Plus size={16} strokeWidth={1.6} />Adicionar etapa</Button>
    </div>
  )
}

export function ConversionsWidget({ payload, editing, funnelSteps, onFunnelStepsChange }) {
  const steps = payload?.steps || []
  const editorSteps = useMemo(() => normalizeFunnelSteps(funnelSteps), [funnelSteps])
  const total = steps.length > 1 ? conversionRate(steps[0].value, steps[steps.length - 1].value) : null
  return (
    <>
      {editing && onFunnelStepsChange ? <FunnelTagEditor steps={editorSteps} tags={payload?.tags || []} onChange={onFunnelStepsChange} /> : null}
      {steps.some((x) => x.value > 0) ? <FunnelBars steps={steps} /> : <p className="text-ink2">Nada neste período.</p>}
      {total != null ? <p className="mt-2 text-ink2">Da primeira à última etapa: <b className="font-semibold text-ink">{total.toLocaleString('pt-BR')}%</b></p> : null}
    </>
  )
}

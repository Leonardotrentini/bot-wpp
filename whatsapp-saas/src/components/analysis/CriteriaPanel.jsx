import { Plus, Trash2 } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { Select } from '../common/Select.jsx'
import { Textarea } from '../common/Textarea.jsx'

/** O que a IA avalia em cada conversa. */
export function CriteriaPanel({ profiles, profile, onPick, onChange, dirty, saving, onSave, onDiscard }) {
  const criteria = profile.criteria || []
  const edit = (i, patch) => onChange({ criteria: criteria.map((c, j) => (j === i ? { ...c, ...patch } : c)) })
  const add = () => {
    let n = criteria.length + 1
    while (criteria.some((c) => c.id === `criterio_${n}`)) n += 1
    onChange({ criteria: [...criteria, { id: `criterio_${n}`, label: '', description: '', weight: 1 }] })
  }
  const nameless = criteria.some((c) => !String(c.label || '').trim())
  return (
    <div className="max-w-[640px] space-y-5">
      {profiles.length > 1 ? (
        <Select label="Conjunto de critérios" value={profile.id} disabled={dirty} onChange={(e) => onPick(e.target.value)}>
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
      ) : null}
      <ul className="divide-y divide-line border-y border-line">
        {criteria.map((c, i) => (
          <li key={c.id || i} className="space-y-2.5 py-4">
            <div className="flex items-end gap-2">
              <Input aria-label={`Critério ${i + 1}`} maxLength={120} placeholder="Nome do critério" value={c.label || ''} onChange={(e) => edit(i, { label: e.target.value })} />
              <div className="w-20 shrink-0">
                <Input aria-label={`Peso do critério ${i + 1}`} title="Peso: quanto conta na nota" type="number" min="0.5" max="5" step="0.5" inputMode="decimal" value={c.weight ?? 1} onChange={(e) => edit(i, { weight: e.target.value === '' ? '' : Number(e.target.value) })} />
              </div>
              <IconButton icon={Trash2} label={`Tirar critério ${i + 1}`} disabled={criteria.length <= 1} onClick={() => onChange({ criteria: criteria.filter((_, j) => j !== i) })} />
            </div>
            <Textarea aria-label={`O que avaliar no critério ${i + 1}`} rows={2} maxLength={500} placeholder="O que a IA deve olhar?" value={c.description || ''} onChange={(e) => edit(i, { description: e.target.value })} />
          </li>
        ))}
      </ul>
      <p className="text-sm text-ink2">O número ao lado do nome é o peso, de 0,5 a 5: quanto maior, mais conta na nota.</p>
      <Button variant="secondary" disabled={criteria.length >= 20} onClick={add}><Plus size={18} strokeWidth={1.6} aria-hidden /> Novo critério</Button>
      <Textarea label="Instruções para a IA" rows={8} maxLength={12000} value={profile.systemPrompt || ''} onChange={(e) => onChange({ systemPrompt: e.target.value })} />
      <div className="flex flex-wrap items-center gap-3">
        <Button loading={saving} disabled={!dirty || nameless} onClick={onSave}>{saving ? 'Salvando' : 'Salvar critérios'}</Button>
        {dirty ? <Button variant="ghost" disabled={saving} onClick={onDiscard}>Descartar</Button> : null}
        {nameless ? <p role="alert" className="text-sm text-err">Dê um nome a cada critério.</p> : dirty ? <p className="text-sm text-ink2">A análise usa os critérios salvos.</p> : null}
      </div>
    </div>
  )
}

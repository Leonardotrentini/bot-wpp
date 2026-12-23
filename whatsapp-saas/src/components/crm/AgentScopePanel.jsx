import { CheckList, ChipsInput, Field, SelectInput, Switch } from './agentsV2/ui.jsx'
import { MODES } from './agentLabels.js'

export function AgentScopePanel({ agent, tags, stages, onChange }) {
  const cfg = agent.activationConfig || {}
  const mode = agent.activationMode || 'manual'
  const patch = (p) => onChange({ activationConfig: { ...cfg, ...p } })
  return (
    <div className="space-y-6">
      <Field label="Começa a responder" hint={mode === 'manual' ? 'Ligue a IA dentro de cada conversa, ou por um fluxo.' : null}>
        <SelectInput value={mode} onChange={(v) => onChange({ activationMode: v || 'manual' })} options={Object.entries(MODES).map(([value, label]) => ({ value, label }))} />
      </Field>
      {mode !== 'manual' && <Switch label="Ligar a IA na conversa quando isso acontecer" checked={cfg.autoEnableOnMatch !== false} onChange={(v) => patch({ autoEnableOnMatch: v })} />}
      {mode === 'auto_keyword' && (
        <>
          <Field label="Palavras">
            <ChipsInput value={cfg.keywords || []} onChange={(v) => patch({ keywords: v })} placeholder="Ex.: orçamento" />
          </Field>
          <Field label="A mensagem precisa">
            <SelectInput value={cfg.matchMode || 'contains'} onChange={(v) => patch({ matchMode: v || 'contains' })} options={[{ value: 'contains', label: 'Ter a palavra' }, { value: 'exact', label: 'Ser só a palavra' }]} />
          </Field>
        </>
      )}
      {mode === 'auto_tag' && (
        <Field label="Tags">
          <CheckList value={cfg.tagIds || []} onChange={(v) => patch({ tagIds: v })} options={tags.map((t) => ({ value: t.id, label: t.name }))} empty="Nenhuma tag criada ainda." />
        </Field>
      )}
      {mode === 'auto_stage' && (
        <Field label="Etapas do Funil">
          <CheckList value={cfg.stageIds || []} onChange={(v) => patch({ stageIds: v })} options={stages.map((s) => ({ value: s.id, label: s.name }))} empty="Nenhuma etapa no Funil." />
        </Field>
      )}
    </div>
  )
}

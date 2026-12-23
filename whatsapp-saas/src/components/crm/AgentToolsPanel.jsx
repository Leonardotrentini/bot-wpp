import { CheckList, Field } from './agentsV2/ui.jsx'
import { TOOLS } from './agentLabels.js'

export function AgentToolsPanel({ agent, tags, onChange }) {
  const allowed = agent.allowedTools || []
  const usesTags = allowed.includes('add_tag') || allowed.includes('remove_tag')
  return (
    <div className="space-y-6">
      <Field label="Além de responder, ele pode" hint="Nada marcado: só responde.">
        <CheckList value={allowed} onChange={(v) => onChange({ allowedTools: v })} options={Object.entries(TOOLS).map(([value, label]) => ({ value, label }))} />
      </Field>
      {usesTags && (
        <Field label="Tags que ele pode usar" hint="Nenhuma marcada: qualquer tag.">
          <CheckList value={agent.allowedTagIds || []} onChange={(v) => onChange({ allowedTagIds: v })} options={tags.map((t) => ({ value: t.id, label: t.name }))} empty="Nenhuma tag criada ainda." />
        </Field>
      )}
    </div>
  )
}

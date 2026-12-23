import { AGENT_PROMPT_TEMPLATES } from '../../lib/agentPromptTemplates.js'
import { ChipsInput, Field, Grid, NumberInput, SelectInput, TextArea, TextInput } from './agentsV2/ui.jsx'

const NAMES = { moda_atacado: 'Moda no atacado', fabricante: 'Fábrica própria', varejo_moda: 'Loja de moda no varejo', custom: 'Em branco' }

export function AgentPromptGuide({ agent, onChange }) {
  const template = AGENT_PROMPT_TEMPLATES.find((t) => t.id === agent.promptTemplateId)
  const apply = (id) => {
    const t = AGENT_PROMPT_TEMPLATES.find((x) => x.id === id)
    if (t) onChange({ promptTemplateId: id, locale: t.locale, systemPrompt: t.systemPrompt })
  }
  const int = (key, min, fallback) => (v) => onChange({ [key]: Math.max(min, v || fallback) })
  return (
    <div className="space-y-6">
      <Field label="Nome">
        <TextInput value={agent.name} onChange={(v) => onChange({ name: v })} placeholder="Ex.: Consultor do atacado" />
      </Field>
      <Field label="Modelo de texto" hint="Escolher outro troca as instruções abaixo.">
        <SelectInput value={agent.promptTemplateId || 'custom'} onChange={apply} options={AGENT_PROMPT_TEMPLATES.map((t) => ({ value: t.id, label: NAMES[t.id] || t.label }))} />
      </Field>
      <Field label="Instruções" hint="Pode usar {{MARCA}} e {{NOME}}. O que ele sabe entra no lugar de {{KNOWLEDGE}}.">
        <TextArea value={agent.systemPrompt} onChange={(v) => onChange({ systemPrompt: v })} rows={10} />
      </Field>
      {template && template.id !== 'custom' && (
        <details className="text-sm text-ink2">
          <summary className="inline-flex min-h-9 cursor-pointer items-center underline decoration-line underline-offset-4 hover:text-ink max-lg:min-h-11">Ver o texto original do modelo</summary>
          <p className="mt-2 whitespace-pre-wrap rounded-lg bg-s2 p-3">{template.systemPrompt}</p>
        </details>
      )}
      <Grid>
        <Field label="Modelo de IA">
          <TextInput value={agent.model} onChange={(v) => onChange({ model: v })} placeholder="gpt-4o-mini" />
        </Field>
        <Field label="Máximo de respostas por conversa por dia">
          <NumberInput value={agent.maxRepliesPerConversation} onChange={int('maxRepliesPerConversation', 1, 10)} min={1} max={100} />
        </Field>
        <Field label="Espera mínima para responder">
          <NumberInput value={agent.replyDelayMinSec} onChange={int('replyDelayMinSec', 1, 5)} min={1} max={120} suffix="segundos" />
        </Field>
        <Field label="Espera máxima para responder">
          <NumberInput value={agent.replyDelayMaxSec} onChange={int('replyDelayMaxSec', 1, 20)} min={1} max={300} suffix="segundos" />
        </Field>
      </Grid>
      <Field label="Palavras que chamam uma pessoa">
        <ChipsInput value={agent.handoffKeywords || []} onChange={(v) => onChange({ handoffKeywords: v })} placeholder="Ex.: atendente" />
      </Field>
    </div>
  )
}

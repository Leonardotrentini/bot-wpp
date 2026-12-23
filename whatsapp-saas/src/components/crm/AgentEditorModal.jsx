import { useEffect, useState } from 'react'
import { Modal, ConfirmModal } from '../common/Modal.jsx'
import { Button } from '../common/Button.jsx'
import { Tabs } from '../common/Tabs.jsx'
import { AgentPromptGuide } from './AgentPromptGuide.jsx'
import { AgentScopePanel } from './AgentScopePanel.jsx'
import { AgentKnowledgePanel } from './AgentKnowledgePanel.jsx'
import { AgentToolsPanel } from './AgentToolsPanel.jsx'
import { AgentPlayground } from './AgentPlayground.jsx'
import { getAgentTemplate } from '../../lib/agentPromptTemplates.js'

const EMPTY_AGENT = {
  name: '',
  enabled: false,
  systemPrompt: '',
  model: 'gpt-4o-mini',
  temperature: 0.7,
  maxTokens: 400,
  maxRepliesPerConversation: 10,
  handoffKeywords: ['humano', 'atendente'],
  replyDelayMinSec: 5,
  replyDelayMaxSec: 20,
  activationMode: 'manual',
  activationConfig: { keywords: [], matchMode: 'contains', tagIds: [], stageIds: [], autoEnableOnMatch: true },
  allowedTools: [],
  allowedTagIds: [],
  knowledgeText: '',
  promptTemplateId: 'moda_atacado',
  locale: 'pt-BR',
}

const TABS = [
  { id: 'identity', label: 'Quem é' },
  { id: 'scope', label: 'Quando responde' },
  { id: 'knowledge', label: 'O que sabe' },
  { id: 'tools', label: 'O que pode fazer' },
  { id: 'test', label: 'Testar' },
]

/** Editor dos agentes antigos. O teste usa o que já foi salvo. */
export function AgentEditorModal({ isOpen, onClose, initial, tags, stages, aiConfigured, onSave, saving }) {
  const [agent, setAgent] = useState(EMPTY_AGENT)
  const [dirty, setDirty] = useState(false)
  const [asking, setAsking] = useState(false)
  const [tab, setTab] = useState('identity')

  useEffect(() => {
    if (!isOpen) return
    setAgent(initial ? { ...EMPTY_AGENT, ...initial } : { ...EMPTY_AGENT, systemPrompt: getAgentTemplate('moda_atacado')?.systemPrompt || '' })
    setTab('identity')
    setDirty(false)
    setAsking(false)
  }, [isOpen, initial])

  const patch = (p) => {
    setAgent((a) => ({ ...a, ...p }))
    setDirty(true)
  }
  const close = () => (dirty ? setAsking(true) : onClose())
  const missing = !agent.name.trim() ? 'Falta o nome.' : agent.systemPrompt.trim().length < 10 ? 'Escreva as instruções.' : ''

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={close}
        title={initial?.id ? initial.name : 'Agente no modelo antigo'}
        size="xl"
        footer={
          <>
            {missing && <span className="mr-auto self-center text-sm text-ink2">{missing}</span>}
            <Button variant="ghost" onClick={close} disabled={saving}>
              Cancelar
            </Button>
            <Button onClick={() => onSave(agent)} disabled={Boolean(missing)} loading={saving}>
              {saving ? 'Salvando' : 'Salvar agente'}
            </Button>
          </>
        }
      >
        <Tabs tabs={TABS} active={tab} onChange={setTab} label="Partes do agente" className="mb-5 border-b border-line" />
        {tab === 'identity' && <AgentPromptGuide agent={agent} onChange={patch} />}
        {tab === 'scope' && <AgentScopePanel agent={agent} tags={tags} stages={stages} onChange={patch} />}
        {tab === 'knowledge' && <AgentKnowledgePanel agentId={initial?.id} knowledgeText={agent.knowledgeText} onChange={patch} />}
        {tab === 'tools' && <AgentToolsPanel agent={agent} tags={tags} onChange={patch} />}
        {tab === 'test' &&
          (initial?.id ? (
            <div className="space-y-3">
              {dirty && <p className="text-sm text-ink2">O teste usa o que já foi salvo.</p>}
              <AgentPlayground key={initial.id} agentId={initial.id} aiConfigured={aiConfigured} />
            </div>
          ) : (
            <p className="text-sm text-ink2">Salve o agente antes de testar.</p>
          ))}
      </Modal>
      <ConfirmModal isOpen={isOpen && asking} onClose={() => setAsking(false)} onConfirm={onClose} title="Sair sem salvar" message="O que você mudou neste agente se perde." confirmLabel="Sair sem salvar" />
    </>
  )
}

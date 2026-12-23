import { useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { Button, ButtonProgress } from '../common/Button.jsx'
import { Modal } from '../common/Modal.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { testCrmAgent } from '../../services/api.js'
import { Callout, TextInput } from './agentsV2/ui.jsx'

/** Conversa de teste de um agente antigo. Nada é gravado. */
export function AgentPlayground({ agentId, aiConfigured }) {
  const toast = useToast()
  const [input, setInput] = useState('')
  const [turns, setTurns] = useState([])
  const [testing, setTesting] = useState(false)

  const send = async () => {
    const message = input.trim()
    if (!message || !agentId || testing || !aiConfigured) return
    setTesting(true)
    setInput('')
    const next = [...turns, { role: 'user', content: message }]
    setTurns(next)
    try {
      const history = turns.map((t) => ({ role: t.role, content: t.content, actions: t.actions || [] }))
      const { data } = await testCrmAgent(agentId, message, history)
      setTurns([...next, { role: 'assistant', content: data.reply || '(sem resposta)', actions: Array.isArray(data.actions) ? data.actions : [] }])
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para testar.')
      setTurns(turns)
      setInput(message)
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="space-y-3">
      {!aiConfigured && <Callout tone="warn">Falta a chave de IA dos agentes antigos. O dono conecta em Chaves de IA.</Callout>}
      <div className="vg-scrollbar flex max-h-80 flex-col gap-2 overflow-y-auto" aria-live="polite">
        {!turns.length && <p className="text-sm text-ink2">Escreva como se fosse um cliente. Se o agente mexer em tag ou etapa, aparece aqui, sem gravar nada.</p>}
        {turns.map((t, i) => (
          <div key={i} className={`max-w-[85%] rounded-xl px-3 py-2 text-sm text-ink ${t.role === 'user' ? 'self-end bg-out' : 'self-start bg-s2'}`}>
            <p className="whitespace-pre-wrap break-words">{t.content}</p>
            {t.actions?.length > 0 && (
              <ul className="mt-1 text-xs text-ink2">
                {t.actions.map((a, j) => (
                  <li key={j}>{a.label}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
        {testing && (
          <div className="self-start rounded-xl bg-s2 px-3 py-3 text-ink2" role="status">
            <span className="sr-only">Respondendo</span>
            <ButtonProgress />
          </div>
        )}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          send()
        }}
      >
        <div className="min-w-0 flex-1">
          <TextInput value={input} onChange={setInput} placeholder="Escreva como se fosse um cliente" ariaLabel="Mensagem de teste" />
        </div>
        <Button type="submit" aria-label="Enviar no teste" className="!w-9 !px-0 max-lg:!w-11" disabled={testing || !input.trim() || !aiConfigured}>
          <ArrowUp size={18} strokeWidth={1.8} aria-hidden />
        </Button>
      </form>
      {turns.length > 0 && (
        <Button size="sm" variant="ghost" onClick={() => setTurns([])} disabled={testing}>
          Recomeçar
        </Button>
      )}
    </div>
  )
}

export function AgentTestModal({ agent, onClose, aiConfigured }) {
  return (
    <Modal isOpen={Boolean(agent)} onClose={onClose} title={`Testar ${agent?.name || ''}`} size="lg">
      {agent && <AgentPlayground key={agent.id} agentId={agent.id} aiConfigured={aiConfigured} />}
    </Modal>
  )
}

/** Nome antigo, ainda importado pela tela antiga do CRM. */
export function AgentTestBench({ agents, aiConfigured }) {
  return agents.length ? <AgentPlayground key={agents[0].id} agentId={agents[0].id} aiConfigured={aiConfigured} /> : null
}

// Agentes antigos: continuam funcionando, recolhidos no fim da tela. Quem quiser leva para o editor novo.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRightLeft, ChevronDown, MessageSquareText, Pencil, Plus, Trash2 } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { Menu } from '../common/Menu.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import {
  createCrmAgent,
  deleteCrmAgent,
  deleteCrmAiSettings,
  fetchOrgMembers,
  getCrmAgents,
  getCrmQuadros,
  getCrmStages,
  getCrmTags,
  saveCrmAiSettings,
  updateCrmAgent,
} from '../../services/api.js'
import { AgentEditorModal } from './AgentEditorModal.jsx'
import { AgentTestModal } from './AgentPlayground.jsx'
import { boardStageLabel } from './Quadros.jsx'
import { audienceText } from './agentLabels.js'
import { KeyRow } from './agentsV2/AiKeysPanel.jsx'
import { Callout, plural } from './agentsV2/ui.jsx'

function buildAgentPayload(agent, overrides = {}) {
  const merged = { ...agent, ...overrides }
  return {
    name: merged.name.trim(),
    enabled: merged.enabled,
    systemPrompt: merged.systemPrompt.trim(),
    model: merged.model.trim() || 'gpt-4o-mini',
    temperature: merged.temperature,
    maxTokens: merged.maxTokens,
    maxRepliesPerConversation: merged.maxRepliesPerConversation,
    handoffKeywords: merged.handoffKeywords,
    replyDelayMinSec: merged.replyDelayMinSec,
    replyDelayMaxSec: Math.max(merged.replyDelayMinSec, merged.replyDelayMaxSec),
    activationMode: merged.activationMode || 'manual',
    activationConfig: merged.activationConfig || null,
    allowedTools: merged.allowedTools || [],
    allowedTagIds: merged.allowedTagIds || [],
    knowledgeText: merged.knowledgeText || '',
    promptTemplateId: merged.promptTemplateId || null,
    locale: merged.locale || 'pt-BR',
    numberScope: merged.numberScope === 'member' ? 'member' : 'all',
    numberUserId: merged.numberScope === 'member' ? merged.numberUserId || null : null,
    boardScope: merged.boardScope === 'member' ? 'member' : 'all',
    boardUserId: merged.boardScope === 'member' ? merged.boardUserId || null : null,
  }
}

const message = (err, fallback) => err?.response?.data?.message || fallback

export function useOldAgents() {
  const [state, setState] = useState({ agents: null, configured: false, last4: null, failed: false })
  const seq = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++seq.current
    try {
      const { data } = await getCrmAgents()
      if (mine === seq.current) setState({ agents: data.agents || [], configured: Boolean(data.aiConfigured), last4: data.aiKeyLast4 || null, failed: false })
    } catch {
      if (mine === seq.current) setState((s) => ({ ...s, failed: true }))
    }
  }, [])
  useEffect(() => {
    reload()
  }, [reload])
  return { ...state, reload, setAgents: (fn) => setState((s) => ({ ...s, agents: fn(s.agents || []) })) }
}

/** A chave dos agentes antigos é outra, guardada à parte. */
export function OldKeyRow({ old }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  if (!old.agents?.length && !old.configured) return null
  const run = async (fn, ok, fallback) => {
    setBusy(true)
    try {
      await fn()
      toast.success(ok)
      await old.reload()
      return true
    } catch (err) {
      toast.error(message(err, fallback))
      return false
    } finally {
      setBusy(false)
      setAsking(false)
    }
  }
  return (
    <>
      <KeyRow
        label="Agentes antigos"
        hint="OpenAI. Usada só por eles, para responder e testar."
        placeholder="sk-…"
        info={{ configured: old.configured, last4: old.last4 }}
        busy={busy}
        onSave={(apiKey) => run(() => saveCrmAiSettings({ apiKey }), 'Chave dos agentes antigos salva.', 'Não deu para salvar a chave.')}
        onRemove={() => setAsking(true)}
      />
      <ConfirmModal
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => run(() => deleteCrmAiSettings(), 'Chave removida.', 'Não deu para remover a chave.')}
        loading={busy}
        loadingLabel="Removendo"
        title="Remover chave"
        message="Os agentes que usam esta chave param de responder."
        confirmLabel="Remover chave"
      />
    </>
  )
}

export function OldAgents({ old, isOwner, onMigrate, migrating }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(null) // null | {} (novo) | agente
  const [testing, setTesting] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [busy, setBusy] = useState(null)
  const [refs, setRefs] = useState(null)
  const { agents } = old

  useEffect(() => {
    if (!open || refs) return undefined
    let alive = true
    const load = async () => {
      const [tags, quadros, members] = await Promise.all([
        getCrmTags().then((r) => r.data.tags || []).catch(() => null),
        getCrmQuadros().then((r) => r.data).catch(() => null),
        isOwner ? fetchOrgMembers().then((d) => d?.members || d?.data?.members || []).catch(() => []) : [],
      ])
      const on = Boolean(quadros?.habilitado && quadros.quadros?.length)
      const stages = await getCrmStages(on ? { quadroId: 'all' } : undefined).then((r) => r.data.stages || []).catch(() => null)
      if (!alive) return
      setRefs({ tags: tags || [], stages: (stages || []).map((s) => (on ? { ...s, name: boardStageLabel(s, quadros.quadros) } : s)), members, failed: !tags || !stages })
    }
    load()
    return () => {
      alive = false
    }
  }, [open, refs, isOwner])

  if (!agents) return old.failed ? <OldFailed onRetry={old.reload} /> : null
  if (!agents.length && !old.failed) return null

  const save = async (agent) => {
    setBusy('save')
    try {
      const payload = buildAgentPayload(agent)
      if (editing.id) {
        const { data } = await updateCrmAgent(editing.id, payload)
        old.setAgents((l) => l.map((a) => (a.id === editing.id ? data.agent : a)))
      } else {
        const { data } = await createCrmAgent(payload)
        old.setAgents((l) => [...l, data.agent])
      }
      setEditing(null)
      toast.success('Agente salvo.')
    } catch (err) {
      toast.error(message(err, 'Não deu para salvar o agente.'))
    } finally {
      setBusy(null)
    }
  }
  const toggle = async (agent, enabled) => {
    setBusy(agent.id)
    try {
      const { data } = await updateCrmAgent(agent.id, buildAgentPayload(agent, { enabled }))
      old.setAgents((l) => l.map((a) => (a.id === agent.id ? data.agent : a)))
      toast.success(enabled ? `${agent.name} ligado.` : `${agent.name} desligado.`)
    } catch (err) {
      toast.error(message(err, 'Não deu para mudar o agente.'))
    } finally {
      setBusy(null)
    }
  }
  const remove = async () => {
    setBusy('remove')
    try {
      await deleteCrmAgent(removing.id)
      old.setAgents((l) => l.filter((a) => a.id !== removing.id))
      toast.success('Agente excluído.')
      setRemoving(null)
    } catch (err) {
      toast.error(message(err, 'Não deu para excluir.'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="border-y border-line">
      <h2>
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-h-[60px] w-full items-center gap-3 py-2.5 text-left focus-visible:-outline-offset-2">
          <span className="min-w-0 flex-1">
            <span className="block text-base font-semibold text-ink">Agentes antigos</span>
            <span className="block text-sm text-ink2">
              {plural(agents.length, 'agente', 'agentes')}, {agents.some((a) => a.enabled) ? plural(agents.filter((a) => a.enabled).length, 'ligado', 'ligados') : 'todos desligados'}
            </span>
          </span>
          <ChevronDown size={20} strokeWidth={1.6} className={`shrink-0 text-ink3 transition-transform duration-[120ms] ${open ? 'rotate-180' : ''}`} aria-hidden />
        </button>
      </h2>
      {open && (
        <div className="space-y-4 pb-5">
          <p className="max-w-[68ch] text-sm text-ink2">Eles continuam como estão. Levar para o editor novo copia as instruções e o que o agente sabe para um agente desligado, e pausa o antigo.</p>
          {!old.configured && <Callout tone="warn">{isOwner ? 'Falta a chave de IA dos agentes antigos. Conecte em "…", Chaves de IA e limite de gasto.' : 'Peça ao dono para conectar a IA.'}</Callout>}
          {refs?.failed && <Callout tone="warn">Não deu para carregar tags e etapas. Recarregue a página antes de editar.</Callout>}
          {!refs ? (
            <ListSkeleton rows={agents.length} />
          ) : (
            <ul className="divide-y divide-line rounded-xl border border-line bg-s1">
              {agents.map((a) => (
                <li key={a.id} className="flex min-h-16 items-center gap-3 py-3 pl-4 pr-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 break-words text-sm font-semibold text-ink max-lg:text-base lg:line-clamp-1">{a.name}</p>
                    <p className="truncate text-xs text-ink2">{a.systemPrompt}</p>
                    <p className="text-xs text-ink3">
                      {audienceText(a, refs.members)}. Espera de {a.replyDelayMinSec} a {a.replyDelayMaxSec} segundos. {a.model}
                    </p>
                  </div>
                  {isOwner ? <Toggle ariaLabel={`Ligar ${a.name}`} checked={a.enabled} disabled={busy === a.id} onChange={(v) => toggle(a, v)} /> : <span className="pr-2 text-sm text-ink2">{a.enabled ? 'Ligado' : 'Desligado'}</span>}
                  <Menu
                    label={`Mais opções de ${a.name}`}
                    title={a.name}
                    items={[
                      isOwner && { label: 'Levar para o editor novo', icon: ArrowRightLeft, onSelect: () => onMigrate(a), disabled: Boolean(migrating) },
                      { label: 'Testar', icon: MessageSquareText, onSelect: () => setTesting(a) },
                      isOwner && { label: 'Editar', icon: Pencil, onSelect: () => setEditing(a) },
                      isOwner && { divider: true },
                      isOwner && { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setRemoving(a) },
                    ]}
                  />
                </li>
              ))}
            </ul>
          )}
          {isOwner && (
            <Button size="sm" variant="ghost" disabled={!refs} onClick={() => setEditing({})}>
              <Plus size={16} strokeWidth={1.6} aria-hidden /> Criar no modelo antigo
            </Button>
          )}
        </div>
      )}
      <AgentEditorModal isOpen={Boolean(editing)} onClose={() => setEditing(null)} initial={editing?.id ? editing : null} tags={refs?.tags || []} stages={refs?.stages || []} aiConfigured={old.configured} onSave={save} saving={busy === 'save'} />
      <AgentTestModal agent={testing} onClose={() => setTesting(null)} aiConfigured={old.configured} />
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy === 'remove'}
        loadingLabel="Excluindo"
        title="Excluir agente"
        message={`${removing?.name || ''} some da lista e não volta.`}
        confirmLabel="Excluir agente"
      />
    </section>
  )
}

function OldFailed({ onRetry }) {
  return (
    <div className="flex items-center gap-3 border-y border-line py-3 text-sm text-ink2">
      <span className="flex-1">Não deu para carregar os agentes antigos.</span>
      <Button size="sm" variant="secondary" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  )
}

// Aba "Agentes IA": chaves da empresa (Anthropic/OpenAI), teto de gasto, lista de agentes v2, criar/importar/migrar.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Plus, Upload, Copy, Trash2, Settings2, KeyRound, ArrowRightLeft } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Card } from '../../common/Card.jsx'
import { Modal, ConfirmModal } from '../../common/Modal.jsx'
import { Spinner } from '../../common/Spinner.jsx'
import { Toggle } from '../../common/Toggle.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError, STATUS_LABEL } from '../../../services/agentsV2Api.js'
import { Field, TextInput, NumberInput, SelectInput, Callout } from './ui.jsx'
import { AgentV2Editor } from './AgentV2Editor.jsx'
import { VoicePreview } from './VoicePreview.jsx'

function KeyRow({ provider, label, info, outras = [], onSave, onRemove, busy }) {
  const [val, setVal] = useState('')
  const st = info || {}
  const tone = !st.configured ? (outras.length ? 'text-amber-300' : 'text-stone-500') : st.status === 'invalida' ? 'text-red-400' : 'text-emerald-300'
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-sm">
        <KeyRound className="h-4 w-4 text-stone-500" />
        <span className="text-stone-200">{label}</span>
        <span className={`text-xs ${tone}`}>
          {!st.configured ? (outras.length ? 'conectada em outro lugar' : 'não conectada') : `•••• ${st.last4 || ''}${st.status === 'invalida' ? ' · inválida' : String(st.status || '').startsWith('sem_') || String(st.status || '').startsWith('erro_') ? ' · não verificada' : ' · ok'}`}
        </span>
      </div>
      {outras.length > 0 && (
        <p className="text-xs text-stone-400">
          Em uso: {outras.map((o) => `${o.onde} (•••• ${o.last4 || ''})`).join(' · ')}.
          {!st.configured && ' Os agentes novos não usam essa chave: para eles, salve uma aqui.'}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          type="password"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder={provider === 'anthropic' ? 'sk-ant-…' : provider === 'openai' ? 'sk-…' : 'Cole a chave aqui'}
          aria-label={`Chave ${label}`}
          autoComplete="off"
          className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60"
        />
        <Button
          size="sm"
          disabled={busy || !val.trim()}
          onClick={async () => {
            if (await onSave(provider, val.trim())) setVal('')
          }}
        >
          Salvar
        </Button>
        {st.configured && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onRemove(provider)}>
            Remover
          </Button>
        )}
      </div>
    </div>
  )
}

export function AgentsV2Panel({ isOwner, legacyAgents = [], onLegacyChanged }) {
  const toast = useToast()
  const [meta, setMeta] = useState(null)
  const [agents, setAgents] = useState(null)
  const [keys, setKeys] = useState(null)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newTemplate, setNewTemplate] = useState('atacado_moda')
  const [templates, setTemplates] = useState([])
  const [budget, setBudget] = useState({ monthlyUsd: null, action: 'pausar' })
  const [confirm, setConfirm] = useState(null)
  const [ligar, setLigar] = useState(null) // agente aguardando confirmação para ligar
  const [mudando, setMudando] = useState(null) // id do agente com o interruptor em andamento
  const [copia, setCopia] = useState(null) // { agent, userId, name }
  const [resultado, setResultado] = useState(null) // { agent, avisos, publicada }
  const fileRef = useRef(null)

  const loadMeta = useCallback(async () => {
    const { data } = await agentsV2.meta()
    setMeta(data)
  }, [])

  const load = useCallback(async () => {
    try {
      const [{ data }, t] = await Promise.all([agentsV2.list(), agentsV2.templates().catch(() => ({ data: { items: [] } }))])
      setAgents(data.agents.filter((a) => a.engine === 'v2'))
      setKeys(data.keys)
      setBudget({ monthlyUsd: data.keys?.budget?.monthlyUsd ?? null, action: data.keys?.budget?.action || 'pausar' })
      setTemplates(t.data.items || [])
    } catch (err) {
      if (err?.response?.status === 400) {
        setAgents([])
        return
      }
      toast.error(apiError(err, 'Falha ao carregar os agentes.'))
    }
  }, [toast])

  useEffect(() => {
    load()
    loadMeta().catch(() => {})
  }, [load, loadMeta])

  const saveKey = async (provider, apiKey) => {
    setBusy(true)
    try {
      const { data } = await agentsV2.saveKey(provider, apiKey)
      setKeys((k) => ({ ...data, outras: k?.outras }))
      if (data.probe?.status === 'ok') toast.success('Chave salva e verificada.')
      else if (data.probe?.status === 'invalida') toast.error(provider === 'minimax' ? 'A MiniMax recusou esta chave (inválida).' : 'O provedor recusou esta chave (inválida). O agente não liga com ela.')
      else toast.info('Chave salva. Não deu para verificar agora; o status aparece aqui.')
      load()
      return true
    } catch (err) {
      toast.error(apiError(err, 'Chave recusada.'))
      return false
    } finally {
      setBusy(false)
    }
  }

  const removeKey = async (provider) => {
    setBusy(true)
    try {
      await agentsV2.removeKey(provider)
      toast.success(provider === 'minimax' ? 'Chave da MiniMax removida.' : 'Chave removida. Agentes que dependem dela param de responder.')
      load()
    } catch (err) {
      toast.error(apiError(err))
    } finally {
      setBusy(false)
    }
  }

  const saveBudget = async () => {
    try {
      await agentsV2.saveBudget({ monthlyUsd: budget.monthlyUsd, action: budget.action })
      toast.success('Limite de gasto salvo.')
      load()
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const create = async () => {
    try {
      const { data } = await agentsV2.create({ name: newName.trim() || 'Novo agente', templateKey: newTemplate })
      setCreateOpen(false)
      setNewName('')
      await load()
      setEditing(data.id)
    } catch (err) {
      toast.error(apiError(err, 'Falha ao criar.'))
    }
  }

  const importFile = async (file) => {
    try {
      const json = JSON.parse(await file.text())
      if (json?.kind !== 'vesto-agente') throw new Error('Este arquivo não é um agente exportado do Vesto.')
      const { data } = await agentsV2.importJson(json)
      toast.success('Agente importado desligado. Revise contas, piloto e alertas antes de publicar.')
      await load()
      setEditing(data.id)
    } catch (err) {
      toast.error(apiError(err, err?.message || 'Falha ao importar.'))
    }
  }

  const nomeConta = (id) => meta?.accounts?.find((c) => c.userId === id)?.name || 'conta'
  const contasDe = (a) => (a.scopeUserIds || []).map(nomeConta).join(', ')

  const mudarStatus = async (a, status) => {
    setMudando(a.id)
    try {
      await agentsV2.setStatus(a.id, status)
      toast.success(status === 'desligado' ? `“${a.name}” desligado. Não responde mais ninguém.` : `“${a.name}” ligado no automático.`)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para mudar o agente.'))
    } finally {
      await load()
      setMudando(null)
    }
  }

  const duplicarPara = async () => {
    setBusy(true)
    try {
      const { data } = await agentsV2.duplicateTo(copia.agent.id, copia.userId, copia.name.trim())
      setCopia(null)
      setResultado(data)
      load()
    } catch (err) {
      toast.error(apiError(err, 'Falha ao duplicar.'))
    } finally {
      setBusy(false)
    }
  }

  const duplicate = async (a) => {
    try {
      const { data } = await agentsV2.duplicate(a.id, `${a.name} (cópia)`)
      toast.success('Cópia criada desligada.')
      await load()
      setEditing(data.id)
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const remove = async (a) => {
    try {
      await agentsV2.remove(a.id)
      toast.success('Agente excluído.')
      load()
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const migrate = async (legacy) => {
    try {
      const { data } = await agentsV2.migrateLegacy(legacy.id)
      toast.success('Migrado para o novo construtor (desligado). O agente antigo foi pausado.')
      onLegacyChanged?.()
      await load()
      setEditing(data.id)
    } catch (err) {
      toast.error(apiError(err, 'Falha ao migrar.'))
    }
  }

  if (agents == null) return <div className="flex justify-center py-8"><Spinner /></div>

  return (
    <div className="space-y-3">
      {isOwner && (
        <Card className="space-y-3">
          <div>
            <p className="text-sm font-medium text-stone-100">Chaves de IA desta empresa</p>
            <p className="text-xs text-stone-500">Cada empresa usa a própria conta de IA: respostas, follow-up, áudio e imagem. Sem a chave certa o agente não liga e o motivo aparece aqui. Nada usa a chave da Vesto.</p>
          </div>
          <KeyRow provider="anthropic" label="Anthropic (Claude)" info={keys?.anthropic} outras={keys?.outras?.anthropic} onSave={saveKey} onRemove={removeKey} busy={busy} />
          <KeyRow provider="openai" label="OpenAI (áudio, imagem e modelos GPT)" info={keys?.openai} outras={keys?.outras?.openai} onSave={saveKey} onRemove={removeKey} busy={busy} />
          <KeyRow provider="minimax" label="MiniMax (voz do agente)" info={keys?.minimax} outras={keys?.outras?.minimax} onSave={saveKey} onRemove={removeKey} busy={busy} />
          {keys?.minimax?.configured && keys.minimax.status !== 'invalida' && <VoicePreview key={keys.minimax.checkedAt} />}
          <div className="flex flex-wrap items-end gap-3 border-t border-brand-800 pt-3">
            <Field label="Limite de gasto por mês (US$)" hint="Alerta em 80%. Vazio = sem limite.">
              <NumberInput value={budget.monthlyUsd} onChange={(v) => setBudget((b) => ({ ...b, monthlyUsd: v }))} min={1} step={1} />
            </Field>
            <Field label="Ao atingir 100%">
              <SelectInput value={budget.action} onChange={(v) => setBudget((b) => ({ ...b, action: v || 'pausar' }))} options={[{ value: 'pausar', label: 'Pausar os agentes' }, { value: 'so_responder', label: 'Só responder (sem follow-up)' }]} />
            </Field>
            <Button size="sm" variant="secondary" onClick={saveBudget}>
              Salvar limite
            </Button>
          </div>
        </Card>
      )}

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-stone-400">Agentes do novo construtor: rascunho → testar → publicar → ligar. Cada empresa tem os seus, separados.</p>
        {isOwner && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> Importar JSON
            </Button>
            <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0]).finally(() => (e.target.value = ''))} />
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" /> Novo agente
            </Button>
          </div>
        )}
      </div>

      {agents.length === 0 ? (
        <Card className="py-8 text-center">
          <Bot className="mx-auto h-8 w-8 text-stone-600" />
          <p className="mt-2 text-sm text-stone-400">Nenhum agente no novo construtor.</p>
        </Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {agents.map((a) => (
            <Card key={a.id} className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-medium text-stone-100">
                    <Bot className="h-4 w-4 text-accent-400" />
                    <span className="truncate">{a.name}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {a.publishedVersion ? `v${a.publishedVersion}` : 'não publicado'} · {a.scopeUserIds?.length ? `atende ${contasDe(a)}` : 'nenhuma conta'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${a.status === 'desligado' ? 'bg-brand-800 text-stone-400' : a.status === 'auto' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                    {STATUS_LABEL[a.status]}
                  </span>
                  {isOwner && (
                  <span title={a.status === 'desligado' ? 'Ligar agente' : 'Desligar agente'}>
                    <Toggle
                      checked={a.status !== 'desligado'}
                      disabled={mudando === a.id || (a.status === 'desligado' && a.readiness?.length > 0)}
                      onChange={(on) => (on ? setLigar(a) : mudarStatus(a, 'desligado'))}
                    />
                  </span>
                )}
                </div>
              </div>
              {a.readiness?.length > 0 && <p className="text-[11px] text-amber-300/80">Para ligar: {a.readiness.join(' · ')}</p>}
              <div className="flex gap-1">
                <Button size="sm" variant="secondary" onClick={() => setEditing(a.id)}>
                  <Settings2 className="h-4 w-4" /> {isOwner ? 'Abrir' : 'Ver atividade'}
                </Button>
                {isOwner && (
                  <>
                    <button type="button" title="Duplicar" onClick={() => setCopia({ agent: a, userId: '', name: '' })} className="rounded-lg p-1.5 text-stone-500 hover:bg-white/5 hover:text-stone-200">
                      <Copy className="h-4 w-4" />
                    </button>
                    <button type="button" title="Excluir" onClick={() => setConfirm(a)} className="rounded-lg p-1.5 text-stone-500 hover:bg-white/5 hover:text-red-400">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      {isOwner && legacyAgents.length > 0 && (
        <Callout>
          <div className="flex flex-wrap items-center gap-2">
            <span>Agentes antigos ({legacyAgents.length}) continuam abaixo. Migrar copia instruções e conhecimento para o novo construtor (desligado) e pausa o antigo.</span>
            {legacyAgents.map((l) => (
              <Button key={l.id} size="sm" variant="outline" onClick={() => migrate(l)}>
                <ArrowRightLeft className="h-3.5 w-3.5" /> Migrar “{l.name}”
              </Button>
            ))}
          </div>
        </Callout>
      )}

      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Novo agente"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={create}>Criar (desligado)</Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Field label="Nome">
            <TextInput value={newName} onChange={setNewName} placeholder="Ex.: Ana — Baseset" />
          </Field>
          <Field label="Começar de">
            <SelectInput value={newTemplate} onChange={(v) => setNewTemplate(v || 'atacado_moda')} options={(templates.length ? templates : meta?.templates || []).map((t) => ({ value: t.key, label: `${t.name}${t.niche ? ` · ${t.niche}` : ''}` }))} />
          </Field>
          <p className="text-xs text-stone-500">{(templates.find((t) => t.key === newTemplate) || meta?.templates?.find((t) => t.key === newTemplate))?.description}</p>
          <Callout>O agente nasce como cópia do template (mudar o template depois não muda o seu) e desligado.</Callout>
        </div>
      </Modal>

      <Modal
        isOpen={Boolean(copia)}
        onClose={() => setCopia(null)}
        title={`Duplicar “${copia?.agent.name || ''}”`}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setCopia(null)}>
              Cancelar
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                const a = copia.agent
                setCopia(null)
                duplicate(a)
              }}
            >
              Só a base, sem vínculos
            </Button>
            <Button disabled={busy || !copia?.userId} onClick={duplicarPara}>
              {busy ? 'Duplicando…' : 'Duplicar (desligado)'}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Field label="Para qual número">
            <SelectInput
              value={copia?.userId || ''}
              onChange={(v) => setCopia((c) => ({ ...c, userId: v || '', name: v ? `${c.agent.name} (${nomeConta(v)})`.slice(0, 80) : '' }))}
              options={[
                { value: '', label: 'Escolha a conta' },
                ...(meta?.accounts || [])
                  .filter((c) => !c.isSdr && !(copia?.agent.scopeUserIds || []).includes(c.userId))
                  .map((c) => ({ value: c.userId, label: `${c.name}${c.connected ? '' : ' (WhatsApp desconectado)'}` })),
              ]}
            />
          </Field>
          <Field label="Nome da cópia">
            <TextInput value={copia?.name || ''} onChange={(v) => setCopia((c) => ({ ...c, name: v }))} />
          </Field>
          <Callout>Copia a versão que está no ar, com funil, regras, atalhos e avisos. Nasce desligada, só vale para conversas novas, e o agente original não muda.</Callout>
        </div>
      </Modal>

      <Modal isOpen={Boolean(resultado)} onClose={() => setResultado(null)} title="Cópia criada, desligada" footer={<Button onClick={() => setResultado(null)}>Entendi</Button>}>
        <div className="space-y-3 text-sm text-stone-300">
          <p>{resultado?.publicada ? 'Está pronta. Use o interruptor no cartão para ligar quando quiser.' : 'Ficou em rascunho. Abra, complete o que falta e publique antes de ligar.'}</p>
          {resultado?.avisos?.map((t) => (
            <Callout key={t} tone="warn">{t}</Callout>
          ))}
        </div>
      </Modal>

      <Modal
        isOpen={Boolean(ligar)}
        onClose={() => setLigar(null)}
        title="Ligar agente"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setLigar(null)}>
              Cancelar
            </Button>
            <Button
              onClick={() => {
                const a = ligar
                setLigar(null)
                mudarStatus(a, 'auto')
              }}
            >
              Ligar no automático
            </Button>
          </div>
        }
      >
        <p className="text-sm text-stone-300">
          “{ligar?.name}” vai responder sozinho os leads no WhatsApp de {ligar ? contasDe(ligar) : ''}. Você pode desligar no mesmo interruptor a qualquer momento.
        </p>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const a = confirm
          setConfirm(null)
          remove(a)
        }}
        title="Excluir agente"
        message={`Excluir “${confirm?.name}”? Versões e histórico deste agente somem. Desligue antes se ele estiver atendendo.`}
        confirmLabel="Excluir"
      />

      {editing && meta && (
        <AgentV2Editor
          agentId={editing}
          meta={meta}
          keys={keys}
          reloadMeta={loadMeta}
          onChanged={load}
          onClose={() => {
            setEditing(null)
            load()
          }}
        />
      )}
    </div>
  )
}

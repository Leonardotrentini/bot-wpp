// Editor do agente v2 (tela cheia). Rascunho → publicar; nada muda no atendimento até publicar.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { X, Save, Upload, Undo2, AlertTriangle, CheckCircle2, Power } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { Modal } from '../../common/Modal.jsx'
import { Spinner } from '../../common/Spinner.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError, STATUS_LABEL } from '../../../services/agentsV2Api.js'
import { setPath, Callout, SectionCard, TextInput, TextArea } from './ui.jsx'
import { SECTIONS, SectionBody, errorsInSection } from './sections.jsx'
import { AgentV2Simulator } from './AgentV2Simulator.jsx'
import { AgentScenarios } from '../AgentScenarios.jsx'
import { agentScenarios } from '../../../services/scenariosApi.js'
import { AgentV2Activity, AgentV2Versions } from './AgentV2Activity.jsx'

const TABS = [
  { key: 'config', label: 'Configurar' },
  { key: 'test', label: 'Testar (13)' },
  { key: 'activity', label: 'Atividade (14)' },
  { key: 'versions', label: 'Versões (15)' },
]

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = reject
    r.readAsDataURL(file)
  })
}

export function AgentV2Editor({ agentId, meta, keys, onClose, onChanged, reloadMeta }) {
  const toast = useToast()
  const [agent, setAgent] = useState(null)
  const [cfg, setCfg] = useState(null)
  const [name, setName] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState('config')
  const [section, setSection] = useState('escopo')
  const [diffOpen, setDiffOpen] = useState(false)
  const [diff, setDiff] = useState(null)
  const [note, setNote] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [promptText, setPromptText] = useState(null)
  const [alertPreview, setAlertPreview] = useState('')
  const [syncing, setSyncing] = useState(false)
  const [closeAsk, setCloseAsk] = useState(false)

  const applyAgent = useCallback((a) => {
    setAgent(a)
    setCfg(a.draft)
    setName(a.name)
    setDirty(false)
  }, [])

  useEffect(() => {
    let alive = true
    agentsV2
      .get(agentId)
      .then(({ data }) => alive && applyAgent(data))
      .catch((err) => toast.error(apiError(err, 'Falha ao abrir o agente.')))
    return () => {
      alive = false
    }
  }, [agentId, applyAgent, toast])

  const set = useCallback((path, value) => {
    setCfg((prev) => setPath(prev, path, value))
    setDirty(true)
  }, [])

  const save = useCallback(
    async ({ quiet = false } = {}) => {
      if (!dirty) return agent
      setSaving(true)
      try {
        const { data } = await agentsV2.saveDraft(agentId, { config: cfg, name: name !== agent.name ? name : undefined })
        applyAgent(data)
        onChanged?.()
        if (!quiet) toast.success(data.errors?.length ? `Rascunho salvo com ${data.errors.length} pendência(s).` : 'Rascunho salvo.')
        return data
      } catch (err) {
        toast.error(apiError(err, 'Falha ao salvar.'))
        throw err
      } finally {
        setSaving(false)
      }
    },
    [dirty, agentId, cfg, name, agent, applyAgent, onChanged, toast],
  )

  const discard = async () => {
    try {
      const { data } = await agentsV2.discardDraft(agentId)
      applyAgent(data)
      toast.success('Rascunho descartado: voltou ao que está publicado.')
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const openPublish = async () => {
    try {
      await save({ quiet: true })
      const { data } = await agentsV2.diff(agentId)
      setDiff(data)
      setDiffOpen(true)
    } catch (err) {
      if (err?.response) toast.error(apiError(err))
    }
  }

  const publish = async () => {
    setPublishing(true)
    try {
      const { data } = await agentsV2.publish(agentId, note || null)
      applyAgent(data)
      setDiffOpen(false)
      setNote('')
      onChanged?.()
      toast.success(`Versão ${data.publishedNow} publicada.${data.status === 'desligado' ? ' Ligue o agente quando quiser.' : ' Já vale no atendimento.'}`)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para publicar.'))
    } finally {
      setPublishing(false)
    }
  }

  const setStatus = async (status) => {
    try {
      const { data } = await agentsV2.setStatus(agentId, status)
      applyAgent({ ...data, draft: dirty ? cfg : data.draft })
      if (dirty) setDirty(true)
      onChanged?.()
      toast.success(status === 'desligado' ? 'Agente desligado.' : status === 'auto' ? 'Agente ligado no automático.' : 'Agente ligado no modo sugestão.')
    } catch (err) {
      toast.error(apiError(err, 'Não deu para mudar o status.'))
    }
  }

  const createMissing = async () => {
    try {
      await save({ quiet: true })
      const { data } = await agentsV2.createMissingStages(agentId)
      applyAgent(data.agent)
      await reloadMeta?.()
      toast.success(`${data.created?.length || 0} etapa(s) criada(s) no Kanban e mapeada(s).`)
    } catch (err) {
      if (err?.response) toast.error(apiError(err))
    }
  }

  const catalogSync = async (slug) => {
    setSyncing(true)
    try {
      await save({ quiet: true })
      const { data } = await agentsV2.catalogSync(agentId, slug)
      const fresh = await agentsV2.get(agentId)
      applyAgent(fresh.data)
      const r = data.resumo
      toast.success(`Catálogo: ${r.total} produtos (${r.novos.length} novos, ${r.removidos.length} removidos, ${r.precoMudou.length} com preço novo). Publique para valer.`)
    } catch (err) {
      if (err?.response) toast.error(apiError(err, 'Falha ao sincronizar o catálogo.'))
    } finally {
      setSyncing(false)
    }
  }

  const extractDoc = async (file) => {
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
      const body = isPdf ? { name: file.name, type: 'pdf', base64: await fileToBase64(file), mimeType: file.type } : { name: file.name, type: 'text', contentText: await file.text() }
      const { data } = await agentsV2.extractDocument(agentId, body)
      set('conhecimento.documentos', [...(cfg.conhecimento.documentos || []), { nome: data.nome, texto: data.texto }])
      toast.success(`${data.nome}: ${data.chars.toLocaleString('pt-BR')} caracteres adicionados ao rascunho.`)
    } catch (err) {
      toast.error(apiError(err, 'Falha ao ler o documento.'))
    }
  }

  const previewPrompt = async () => {
    try {
      await save({ quiet: true })
      const { data } = await agentsV2.promptPreview(agentId)
      setPromptText(data)
    } catch (err) {
      if (err?.response) toast.error(apiError(err))
    }
  }

  const previewAlert = async () => {
    try {
      const { data } = await agentsV2.alertPreview(agentId, cfg)
      setAlertPreview(data.text)
    } catch (err) {
      toast.error(apiError(err))
    }
  }

  const errors = useMemo(() => agent?.errors || [], [agent])
  const warnings = agent?.warnings || []
  const sectionErrorCount = useMemo(() => Object.fromEntries(SECTIONS.map((s) => [s.key, errorsInSection(errors, s.key).length])), [errors])

  const tryClose = () => (dirty ? setCloseAsk(true) : onClose())

  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[150] flex flex-col bg-brand-950">
      {/* Topo */}
      <div className="flex flex-wrap items-center gap-2 border-b border-brand-800 px-4 py-3">
        <button type="button" onClick={tryClose} className="rounded-lg p-1.5 text-stone-400 hover:bg-white/5 hover:text-stone-100">
          <X className="h-5 w-5" />
        </button>
        {!agent ? (
          <Spinner />
        ) : (
          <>
            <input
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setDirty(true)
              }}
              className="min-w-0 max-w-xs flex-1 rounded-lg border border-transparent bg-transparent px-2 py-1 text-lg font-semibold text-stone-100 outline-none hover:border-brand-700 focus:border-accent-500/50"
            />
            <span className={`rounded-full px-2 py-0.5 text-xs ${agent.status === 'desligado' ? 'bg-brand-800 text-stone-400' : agent.status === 'auto' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
              {STATUS_LABEL[agent.status]}
            </span>
            <span className="text-xs text-stone-500">
              {agent.publishedVersion ? `v${agent.publishedVersion} no ar` : 'nunca publicado'}
              {agent.draftChanges ? ` · ${agent.draftChanges} mudança(s) no rascunho` : ''}
              {dirty ? ' · não salvo' : ''}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={discard} disabled={!agent.publishedVersion || (!agent.draftChanges && !dirty)}>
                <Undo2 className="h-4 w-4" /> Descartar rascunho
              </Button>
              <Button variant="secondary" size="sm" onClick={() => save()} disabled={!dirty || saving}>
                <Save className="h-4 w-4" /> {saving ? 'Salvando…' : 'Salvar rascunho'}
              </Button>
              <Button size="sm" onClick={openPublish} disabled={saving}>
                <Upload className="h-4 w-4" /> Publicar
              </Button>
            </div>
          </>
        )}
      </div>

      {agent && cfg && (
        <>
          {/* Status (seção 1: kill switch) */}
          <div className="flex flex-wrap items-center gap-2 border-b border-brand-800 bg-brand-900/40 px-4 py-2 text-xs">
            <Power className="h-4 w-4 text-stone-400" />
            <span className="text-stone-300">Atendimento:</span>
            {['desligado', 'rascunho', 'auto'].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => s !== agent.status && setStatus(s)}
                className={`rounded-full border px-3 py-1 ${agent.status === s ? 'border-accent-500 bg-accent-500/15 text-accent-200' : 'border-brand-700 text-stone-400 hover:text-stone-200'}`}
              >
                {s === 'desligado' ? 'Desligado' : s === 'rascunho' ? 'Só sugere (humano aprova)' : 'Automático'}
              </button>
            ))}
            {agent.readiness?.length > 0 ? (
              <span className="flex items-center gap-1 text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" /> Para ligar: {agent.readiness.join(' · ')}
              </span>
            ) : (
              <span className="flex items-center gap-1 text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" /> Pronto para ligar
              </span>
            )}
          </div>

          <div className="flex gap-1 border-b border-brand-800 px-4">
            {TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)} className={`border-b-2 px-3 py-2 text-sm ${tab === t.key ? 'border-accent-500 text-stone-100' : 'border-transparent text-stone-400 hover:text-stone-200'}`}>
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex min-h-0 flex-1">
            {tab === 'config' && (
              <nav className="hidden w-56 shrink-0 overflow-y-auto border-r border-brand-800 p-2 md:block">
                {SECTIONS.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    onClick={() => setSection(s.key)}
                    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${section === s.key ? 'bg-accent-500/15 text-accent-200' : 'text-stone-300 hover:bg-white/5'}`}
                  >
                    <span className="w-5 text-[11px] text-stone-500">{s.n}</span>
                    <span className="flex-1">{s.label}</span>
                    {sectionErrorCount[s.key] > 0 && <span className="rounded-full bg-red-500/20 px-1.5 text-[10px] text-red-300">{sectionErrorCount[s.key]}</span>}
                  </button>
                ))}
              </nav>
            )}
            <div className="min-w-0 flex-1 overflow-y-auto p-4">
              <div className="mx-auto max-w-4xl space-y-4">
                {tab === 'config' && (
                  <>
                    <div className="md:hidden">
                      <select value={section} onChange={(e) => setSection(e.target.value)} className="w-full rounded-xl border border-brand-700 bg-brand-900 px-3 py-2 text-sm text-stone-100">
                        {SECTIONS.map((s) => (
                          <option key={s.key} value={s.key}>
                            {s.n}. {s.label}
                            {sectionErrorCount[s.key] ? ` (${sectionErrorCount[s.key]})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    {errorsInSection(errors, section).length > 0 && (
                      <Callout tone="error">
                        <ul className="space-y-0.5">
                          {errorsInSection(errors, section).map((e) => (
                            <li key={e.path}>• {e.msg}</li>
                          ))}
                        </ul>
                        {dirty && <p className="mt-1 opacity-75">(Salve o rascunho para reconferir.)</p>}
                      </Callout>
                    )}
                    {(section === 'escopo' ? warnings : errorsInSection(warnings, section)).length > 0 && (
                      <Callout tone="warn">
                        {(section === 'escopo' ? warnings : errorsInSection(warnings, section)).map((w) => (
                          <div key={w.path + w.msg}>• {w.msg}</div>
                        ))}
                      </Callout>
                    )}
                    <SectionBody
                      section={section}
                      cfg={cfg}
                      set={set}
                      meta={meta}
                      keys={keys}
                      errors={errors}
                      agentId={agentId}
                      onCreateMissing={createMissing}
                      onCatalogSync={catalogSync}
                      syncing={syncing}
                      onExtractDoc={extractDoc}
                      onPreviewPrompt={previewPrompt}
                      onPreviewAlert={previewAlert}
                      onPreviewRule={async (rule) => (await agentsV2.rulePreview(agentId, cfg, rule.key)).data.regra}
                      alertPreview={alertPreview}
                    />
                  </>
                )}
                {tab === 'test' && (
                  <>
                    {dirty && <Callout tone="warn">Há mudanças não salvas: o teste usa o rascunho salvo. <button className="underline" onClick={() => save()}>Salvar agora</button></Callout>}
                    <AgentV2Simulator agent={agent} config={cfg} />
                    <SectionCard title="Cenários salvos">
                      <AgentScenarios key={agent.draftUpdatedAt || agentId} api={agentScenarios(agentId)} />
                    </SectionCard>
                  </>
                )}
                {tab === 'activity' && <AgentV2Activity agent={agent} />}
                {tab === 'versions' && <AgentV2Versions agent={agent} onChanged={(d) => { applyAgent(d); onChanged?.() }} />}
              </div>
            </div>
          </div>
        </>
      )}

      <Modal
        isOpen={diffOpen}
        onClose={() => setDiffOpen(false)}
        title="Publicar nova versão"
        size="xl"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDiffOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={publish} disabled={publishing || errors.length > 0 || !diff?.changes?.length}>
              {publishing ? 'Publicando…' : `Publicar v${(agent?.publishedVersion || 0) + 1}`}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {errors.length > 0 && (
            <Callout tone="error">
              Corrija antes de publicar: {errors.slice(0, 6).map((e) => e.msg).join(' · ')}
              {errors.length > 6 ? ` (+${errors.length - 6})` : ''}
            </Callout>
          )}
          {diff?.changes?.length === 0 && <Callout>Nada mudou em relação à versão no ar.</Callout>}
          <p className="text-xs text-stone-400">{diff?.changes?.length || 0} mudança(s) em relação a {diff?.publishedVersion ? `v${diff.publishedVersion}` : 'nada (primeira versão)'}:</p>
          <div className="max-h-80 overflow-y-auto rounded-lg bg-brand-950/60 p-2 text-[11px]">
            {(diff?.changes || []).slice(0, 300).map((d) => (
              <div key={d.path} className="border-b border-brand-800 py-1">
                <span className="text-stone-400">{d.path}</span>
                <div className="text-red-300">− {JSON.stringify(d.antes)?.slice(0, 300)}</div>
                <div className="text-emerald-300">+ {JSON.stringify(d.depois)?.slice(0, 300)}</div>
              </div>
            ))}
          </div>
          {diffOpen && <AgentScenarios api={agentScenarios(agentId)} compact />}
          <TextInput value={note} onChange={setNote} placeholder="Nota da versão (opcional): o que mudou e por quê" />
          {agent?.status !== 'desligado' && <Callout tone="warn">O agente está ligado: a versão nova vale no atendimento assim que publicar.</Callout>}
        </div>
      </Modal>

      <Modal isOpen={Boolean(promptText)} onClose={() => setPromptText(null)} title="Prompt que o agente recebe (rascunho)" size="xl">
        <p className="mb-2 text-xs text-stone-500">
          {promptText?.chars?.toLocaleString('pt-BR')} caracteres · ~{promptText?.tokensAprox?.toLocaleString('pt-BR')} tokens. O bloco da base de conhecimento vai em cache (fica mais barato a partir da 2ª mensagem).
        </p>
        <TextArea value={promptText?.text || ''} onChange={() => {}} rows={24} mono />
      </Modal>

      <Modal
        isOpen={closeAsk}
        onClose={() => setCloseAsk(false)}
        title="Sair sem salvar?"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onClose()}>
              Sair sem salvar
            </Button>
            <Button
              onClick={async () => {
                try {
                  await save()
                  onClose()
                } catch {
                  /* toast já mostrou */
                }
              }}
            >
              Salvar e sair
            </Button>
          </div>
        }
      >
        <p className="text-sm text-stone-300">Há mudanças no rascunho que ainda não foram salvas.</p>
      </Modal>
    </div>,
    document.body,
  )
}

// Editor do agente: grupos à esquerda, formulário no meio, conversa de teste à direita.
// Tudo vai para o rascunho; nada muda no atendimento até publicar.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Activity, ChevronRight, CircleX, Copy, Download, FileText, History, MessageSquareText, Trash2, Undo2 } from 'lucide-react'
import { Button } from '../../common/Button.jsx'
import { ConfirmModal, Modal } from '../../common/Modal.jsx'
import { Menu } from '../../common/Menu.jsx'
import { Tabs } from '../../common/Tabs.jsx'
import { ListSkeleton, Skeleton } from '../../common/Skeleton.jsx'
import { ErrorState } from '../../common/States.jsx'
import { Page } from '../../layout/Page.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { useHideBottomBar } from '../../../contexts/SidebarContext.jsx'
import { useMediaQuery } from '../../../hooks/useMediaQuery.js'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { agentScenarios } from '../../../services/scenariosApi.js'
import { AgentScenarios } from '../AgentScenarios.jsx'
import { AgentV2Activity, AgentV2Versions } from './AgentV2Activity.jsx'
import { AgentV2Simulator, PromptText, useTestChat } from './AgentV2Simulator.jsx'
import { ChangeList, changeRows, metaNames } from './Changes.jsx'
import { friendly, friendlyList, groupOf, GROUPS } from './groups.js'
import { GroupBody } from './sections.jsx'
import { readinessText, STATUS } from './status.jsx'
import { Callout, Field, FormContext, plural, RadioRows, setPath, TextInput, under } from './ui.jsx'
import { useLeaveGuard } from './useLeaveGuard.js'

const LIST = '/dashboard/crm?tab=agentes'

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = reject
    r.readAsDataURL(file)
  })
}

async function downloadAgent(agent, from) {
  const { data } = await agentsV2.exportJson(agent.id, from)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  a.download = `agente-${agent.name.replace(/\W+/g, '-').toLowerCase()}-${from === 'draft' ? 'rascunho' : 'publicado'}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}

export function AgentV2Editor({ agentId, meta, keys, isOwner, onChanged, reloadMeta, onDuplicate, onDelete }) {
  const [agent, setAgent] = useState(null)
  const [error, setError] = useState('')
  const [tries, setTries] = useState(0)

  useEffect(() => {
    let alive = true
    agentsV2
      .get(agentId)
      .then(({ data }) => alive && setAgent(data))
      .catch((err) => alive && setError(apiError(err, 'Não deu para abrir o agente.')))
    return () => {
      alive = false
    }
  }, [agentId, tries])

  useHideBottomBar(true)
  if (!agent) {
    return (
      <Page title="Agente de IA" back={LIST}>
        {error ? (
          <ErrorState
            onRetry={() => {
              setError('')
              setTries((n) => n + 1)
            }}
          >
            {error}
          </ErrorState>
        ) : (
          <div className="grid gap-8 lg:grid-cols-[240px_minmax(0,540px)]">
            <ListSkeleton rows={6} avatar={false} />
            <div className="space-y-6">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          </div>
        )}
      </Page>
    )
  }
  if (!isOwner) {
    return (
      <Page title={agent.name} back={LIST}>
        <AgentV2Activity agent={agent} />
      </Page>
    )
  }
  return <Editor key={agent.id} first={agent} meta={meta} keys={keys} onChanged={onChanged} reloadMeta={reloadMeta} onDuplicate={onDuplicate} onDelete={onDelete} />
}

function Editor({ first, meta, keys, onChanged, reloadMeta, onDuplicate, onDelete }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { state } = useLocation()
  const [params, setParams] = useSearchParams()
  const [agent, setAgent] = useState(first)
  const [cfg, setCfg] = useState(first.draft)
  const [name, setName] = useState(first.name)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [diff, setDiff] = useState(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(null)
  const [promptText, setPromptText] = useState(null)
  const [alertPreview, setAlertPreview] = useState('')
  const [turnOn, setTurnOn] = useState(false)
  const [discardAsk, setDiscardAsk] = useState(false)
  const [jump, setJump] = useState(null)
  const chat = useTestChat(agent.id)

  const wide = useMediaQuery('(min-width: 1280px)')
  const phone = useMediaQuery('(max-width: 699px)')
  const desktop = useMediaQuery('(min-width: 1024px)')
  const view = params.get('ver')
  const chosen = GROUPS.find((g) => g.key === params.get('grupo'))
  const group = chosen || (phone ? null : GROUPS[0])
  const id = agent.id
  const names = useMemo(() => metaNames(meta), [meta])
  const errors = useMemo(() => agent.errors || [], [agent])
  const form = useMemo(() => ({ errors, jump }), [errors, jump])

  const go = useCallback(
    (patch, replace = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
          return next
        },
        { replace, state: replace ? state : { inside: true } },
      )
      window.scrollTo(0, 0)
    },
    [setParams, state],
  )

  const guard = useLeaveGuard(dirty, (url) => url.pathname === '/dashboard/crm' && url.searchParams.get('agente') === id)

  const apply = useCallback((a) => {
    setAgent(a)
    setCfg(a.draft)
    setName(a.name)
    setDirty(false)
  }, [])
  const set = useCallback((path, value) => {
    setCfg((prev) => setPath(prev, path, value))
    setDirty(true)
  }, [])

  const live = useRef({})
  useEffect(() => {
    live.current = { cfg, name }
  }, [cfg, name])

  const save = async ({ quiet = false } = {}) => {
    if (!dirty) return agent
    setSaving(true)
    try {
      const { data } = await agentsV2.saveDraft(id, { config: cfg, name: name !== agent.name ? name : undefined })
      // O que foi digitado enquanto salvava continua na tela, ainda por salvar.
      if (live.current.cfg === cfg && live.current.name === name) apply(data)
      else setAgent(data)
      onChanged?.()
      if (!quiet) toast.success(data.errors?.length ? `Rascunho salvo. Falta corrigir ${plural(data.errors.length, 'campo', 'campos')} para publicar.` : 'Rascunho salvo.')
      return data
    } catch (err) {
      toast.error(apiError(err, 'Não deu para salvar.'))
      return null
    } finally {
      setSaving(false)
    }
  }

  // Leva ao campo com erro: abre o grupo, o bloco e o item, e põe o foco nele.
  const goTo = (path) => {
    const key = groupOf(path)
    if (key !== group?.key || view) go({ grupo: key, ver: null }, !phone)
    setJump((j) => ({ path, n: (j?.n || 0) + 1 }))
  }
  useEffect(() => {
    if (!jump) return undefined
    const t = setTimeout(() => {
      const best = [...document.querySelectorAll('[data-path]')].filter((el) => under(jump.path, el.dataset.path)).sort((a, b) => b.dataset.path.length - a.dataset.path.length)[0]
      if (!best) return
      best.scrollIntoView({ block: 'center' })
      best.querySelector('input,textarea,button,select')?.focus({ preventScroll: true })
    }, 120)
    return () => clearTimeout(t)
  }, [jump])

  const act = async (key, fn, fallback) => {
    setBusy(key)
    try {
      return await fn()
    } catch (err) {
      toast.error(apiError(err, fallback))
      return null
    } finally {
      setBusy(null)
    }
  }

  const openPublish = () =>
    act(
      'diff',
      async () => {
        const saved = await save({ quiet: true })
        if (!saved) return
        if (saved.errors?.length) {
          toast.error(`Falta corrigir ${plural(saved.errors.length, 'campo', 'campos')} antes de publicar.`)
          goTo(saved.errors[0].path)
          return
        }
        const { data } = await agentsV2.diff(id)
        setNote('')
        setDiff(data)
      },
      'Não deu para ver o que mudou.',
    )

  const publish = async () => {
    setBusy('publish')
    try {
      const { data } = await agentsV2.publish(id, note.trim() || null)
      apply(data)
      setDiff(null)
      onChanged?.()
      toast.success(`Versão ${data.publishedNow} publicada. ${data.status === 'desligado' ? 'Ligue o agente quando quiser.' : 'Já vale no atendimento.'}`)
    } catch (err) {
      const list = err?.response?.data?.errors
      toast.error(apiError(err, 'Não deu para publicar.'))
      if (list?.[0]?.path) {
        setDiff(null)
        setAgent((a) => ({ ...a, errors: list }))
        goTo(list[0].path)
      }
    } finally {
      setBusy(null)
    }
  }

  const setStatus = (status) =>
    act(
      'status',
      async () => {
        const { data } = await agentsV2.setStatus(id, status)
        // O que está sendo digitado continua na tela.
        setAgent(data)
        onChanged?.()
        setTurnOn(false)
        toast.success({ desligado: 'Agente desligado. Não responde mais ninguém.', auto: 'Agente ligado. Responde sozinho.', rascunho: 'Agente ligado. Ele sugere e você aprova.' }[status])
      },
      'Não deu para mudar o atendimento.',
    )

  const discard = () =>
    act(
      'discard',
      async () => {
        const { data } = await agentsV2.discardDraft(id)
        apply(data)
        onChanged?.()
        setDiscardAsk(false)
        toast.success('Mudanças descartadas.')
      },
      'Não deu para descartar.',
    )

  const createMissing = () =>
    act(
      'stages',
      async () => {
        if (!(await save({ quiet: true }))) return
        const { data } = await agentsV2.createMissingStages(id)
        apply(data.agent)
        await reloadMeta?.()
        toast.success(data.created?.length ? `${plural(data.created.length, 'etapa criada', 'etapas criadas')} no Funil e já ligadas ao agente.` : 'As etapas foram ligadas às que já existem no Funil.')
      },
      'Não deu para criar as etapas.',
    )

  const catalogSync = (slug) =>
    act(
      'catalog',
      async () => {
        if (!(await save({ quiet: true }))) return
        const { data } = await agentsV2.catalogSync(id, slug)
        const fresh = await agentsV2.get(id)
        apply(fresh.data)
        const r = data.resumo
        toast.success(`Catálogo com ${plural(r.total, 'produto', 'produtos')}: ${plural(r.novos.length, 'novo', 'novos')}, ${plural(r.removidos.length, 'removido', 'removidos')}, ${r.precoMudou.length} com preço novo. Publique para valer.`)
      },
      'Não deu para atualizar o catálogo.',
    )

  const extractDoc = async (file) => {
    try {
      const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
      const body = isPdf ? { name: file.name, type: 'pdf', base64: await fileToBase64(file), mimeType: file.type } : { name: file.name, type: 'text', contentText: await file.text() }
      const { data } = await agentsV2.extractDocument(id, body)
      setCfg((c) => setPath(c, 'conhecimento.documentos', [...(c.conhecimento.documentos || []), { nome: data.nome, texto: data.texto }]))
      setDirty(true)
      toast.success(`${data.nome} entrou no rascunho.`)
    } catch (err) {
      toast.error(apiError(err, 'Não deu para ler o arquivo.'))
    }
  }

  const previewPrompt = () =>
    act(
      'prompt',
      async () => {
        if (!(await save({ quiet: true }))) return
        const { data } = await agentsV2.promptPreview(id)
        setPromptText(data)
      },
      'Não deu para montar as instruções.',
    )
  const previewAlert = () =>
    act(
      'alert',
      async () => {
        const { data } = await agentsV2.alertPreview(id, cfg)
        setAlertPreview(data.text)
      },
      'Não deu para gerar o exemplo.',
    )
  const exportAs = (from) => act('export', () => downloadAgent(agent, from), 'Não deu para baixar o arquivo.')

  const pending = agent.draftChanges || 0
  const neverPublished = !agent.publishedVersion
  const canPublish = dirty || pending > 0 || neverPublished
  const canDiscard = !neverPublished && (pending > 0 || dirty)
  const situation = dirty ? 'Mudanças não salvas' : neverPublished ? 'Ainda não publicado' : pending ? plural(pending, 'mudança não publicada', 'mudanças não publicadas') : ''
  const on = agent.status !== 'desligado'
  const scope = (agent.scopeUserIds || []).map((u) => meta?.accounts?.find((a) => a.userId === u)).filter(Boolean)
  const offline = on ? scope.filter((a) => !a.connected) : []
  const blocked = !on && agent.readiness?.length > 0

  const statusControl = (
    <Field label="Atendimento" hint={blocked ? null : 'Vale na hora, sem precisar publicar.'}>
      <RadioRows
        label="Atendimento"
        value={agent.status}
        disabled={busy === 'status'}
        onChange={(s) => (s === 'auto' ? setTurnOn(true) : setStatus(s))}
        options={Object.entries(STATUS).map(([value, s]) => ({ value, label: s.label, hint: s.hint, disabled: value !== 'desligado' && blocked }))}
      />
      {blocked && (
        <Callout tone="warn" className="mt-2.5">
          Para ligar: {readinessText(agent.readiness)}.
        </Callout>
      )}
      {offline.length > 0 && (
        <Callout tone="warn" className="mt-2.5">
          O agente está ligado, mas não responde sem o WhatsApp conectado: {offline.map((a) => a.name).join(', ')}.
        </Callout>
      )}
    </Field>
  )

  const warnings = (agent.warnings || []).filter((w) => groupOf(w.path) === group?.key)
  const wrongIn = (key) => errors.filter((e) => groupOf(e.path) === key).length
  const body = group ? (
    <>
      {errors.length > 0 && wrongIn(group.key) > 0 && (
        <Callout tone="error" className="mb-6">
          <p className="font-semibold">Falta corrigir para publicar</p>
          <ul>
            {errors
              .filter((e) => groupOf(e.path) === group.key)
              .map((e) => (
                <li key={e.path + e.msg}>
                  <button type="button" onClick={() => goTo(e.path)} className="py-0.5 text-left underline decoration-line underline-offset-4 hover:decoration-current max-lg:py-2.5">
                    {friendly(e.msg)}
                  </button>
                </li>
              ))}
          </ul>
        </Callout>
      )}
      {warnings.length > 0 && (
        <Callout tone="warn" className="mb-6">
          {friendlyList(warnings.map((w) => w.msg)).map((t) => (
                <p key={t}>{t}</p>
              ))}
        </Callout>
      )}
      <GroupBody
        key={group.key}
        group={group.key}
        cfg={cfg}
        set={set}
        meta={meta}
        keys={keys}
        errors={errors}
        name={name}
        onName={(v) => {
          setName(v)
          setDirty(true)
        }}
        statusControl={phone ? null : statusControl}
        onCreateMissing={createMissing}
        onCatalogSync={catalogSync}
        syncing={busy === 'catalog'}
        onExtractDoc={extractDoc}
        onPreviewPrompt={previewPrompt}
        onPreviewAlert={previewAlert}
        onPreviewRule={async (rule) => (await agentsV2.rulePreview(id, cfg, rule.key)).data.regra}
        alertPreview={alertPreview}
      />
    </>
  ) : null

  const menu = (
    <Menu
      title={agent.name}
      items={[
        !wide && { label: 'Atividade', icon: Activity, onSelect: () => go({ ver: 'atividade' }) },
        !wide && { label: 'Versões', icon: History, onSelect: () => go({ ver: 'versoes' }) },
        !wide && !phone && { label: 'Conversa de teste', icon: MessageSquareText, onSelect: () => go({ ver: 'teste' }) },
        { label: 'Ver instruções completas', icon: FileText, onSelect: previewPrompt },
        !neverPublished && { label: 'Baixar versão no ar', icon: Download, hint: 'Sem contas, números e avisos', onSelect: () => exportAs('published') },
        { label: 'Baixar rascunho', icon: Download, hint: 'Sem contas, números e avisos', onSelect: () => exportAs('draft') },
        { label: 'Duplicar', icon: Copy, onSelect: () => onDuplicate(agent) },
        { divider: true },
        canDiscard && { label: 'Descartar mudanças', icon: Undo2, onSelect: () => setDiscardAsk(true) },
        { label: 'Excluir agente', icon: Trash2, danger: true, onSelect: () => onDelete(agent) },
      ]}
    />
  )
  const publishButton = (
    <Button onClick={openPublish} disabled={!canPublish || saving} loading={busy === 'diff'} className={phone ? '!bg-transparent !px-2 !text-go' : ''} variant={phone ? 'ghost' : 'primary'}>
      Publicar
    </Button>
  )
  const saveButton = dirty ? (
    <Button variant="secondary" onClick={() => save()} loading={saving}>
      {saving ? 'Salvando' : 'Salvar rascunho'}
    </Button>
  ) : null

  const windows = (
    <>
      <PublishWindow agent={agent} diff={diff} names={names} note={note} setNote={setNote} busy={busy === 'publish'} onClose={() => busy !== 'publish' && setDiff(null)} onPublish={publish} />
      <Modal isOpen={Boolean(promptText)} onClose={() => setPromptText(null)} title="Instruções completas" size="xl">
        <PromptText data={promptText} />
      </Modal>
      <ConfirmModal
        isOpen={turnOn}
        onClose={() => setTurnOn(false)}
        onConfirm={() => setStatus('auto')}
        loading={busy === 'status'}
        loadingLabel="Ligando"
        variant="primary"
        title="Ligar agente"
        message={`O agente vai responder clientes reais em ${plural(agent.scopeUserIds?.length || 0, 'conta', 'contas')}, sem você aprovar.`}
        confirmLabel="Ligar"
      />
      <ConfirmModal
        isOpen={discardAsk}
        onClose={() => setDiscardAsk(false)}
        onConfirm={discard}
        loading={busy === 'discard'}
        loadingLabel="Descartando"
        title="Descartar mudanças"
        message="As mudanças não publicadas somem. O que está no ar não muda."
        confirmLabel="Descartar mudanças"
      />
      <ConfirmModal
        isOpen={guard.asking}
        onClose={guard.stay}
        onConfirm={guard.leave}
        title="Sair sem salvar"
        message="O que você mudou desde o último salvamento se perde."
        confirmLabel="Sair sem salvar"
        extraAction={
          <Button
            variant="secondary"
            loading={saving}
            onClick={async () => {
              if (await save()) guard.leave()
              else guard.stay()
            }}
          >
            Salvar e sair
          </Button>
        }
      />
    </>
  )

  const test = (hideTitle) => <AgentV2Simulator agent={agent} config={cfg} chat={chat} dirty={dirty} saving={saving} onSave={() => save()} hideTitle={hideTitle} />
  // Veio de dentro do editor: volta de verdade, para o Voltar do navegador não ficar indo e vindo.
  const back = () => (state?.inside ? navigate(-1) : go({ ver: null, grupo: phone ? null : params.get('grupo') }, true))
  const page = (title, content, extra = {}) => (
    <FormContext.Provider value={form}>
      <Page title={title} docTitle={typeof title === 'string' ? `${title}, ${agent.name}` : agent.name} {...extra}>
        {content}
      </Page>
      {windows}
    </FormContext.Provider>
  )

  if (view === 'atividade') return page('Atividade', <AgentV2Activity agent={agent} />, { back })
  if (view === 'versoes') {
    return page(
      'Versões',
      <div className="lg:max-w-[920px]">
        <AgentV2Versions
          agent={agent}
          names={names}
          onChanged={(d) => {
            apply(d)
            onChanged?.()
          }}
        />
      </div>,
      { back },
    )
  }

  if (phone) {
    if (view === 'teste') {
      return page('Conversa de teste', <div className="h-[calc(100dvh-var(--top-h,0px)-var(--safe-top,0px)-84px)] pb-[env(safe-area-inset-bottom)]">{test(true)}</div>, { back, contentClassName: '!pb-0' })
    }
    if (group) {
      return page(
        group.label,
        <>
          {body}
          {dirty && (
            <div data-selection-bar className="sticky bottom-0 z-20 -mx-4 mt-8 border-t border-line bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
              <Button className="w-full" onClick={() => save()} loading={saving}>
                {saving ? 'Salvando' : 'Salvar rascunho'}
              </Button>
            </div>
          )}
        </>,
        { back, contentClassName: dirty ? '!pb-0' : '' },
      )
    }
    return page(
      agent.name,
      <div className="flex min-h-[calc(100dvh-var(--top-h,0px)-var(--safe-top,0px)-76px)] flex-col">
        <div className="flex-1 space-y-7 pb-6">
          {situation && (
            <div className="flex min-h-10 items-center gap-3 text-sm text-ink2">
              <span className="flex-1">{situation}</span>
              {saveButton}
            </div>
          )}
          {statusControl}
          <nav aria-label="Configuração do agente" className="divide-y divide-line border-y border-line">
            {GROUPS.map((g) => (
              <button key={g.key} type="button" onClick={() => go({ grupo: g.key })} className="flex min-h-[64px] w-full items-center gap-3 py-2.5 text-left focus-visible:-outline-offset-2">
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold text-ink">{g.label}</span>
                  <span className="block text-sm text-ink2">{g.hint}</span>
                </span>
                <Wrong n={wrongIn(g.key)} />
                <ChevronRight size={20} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
              </button>
            ))}
          </nav>
        </div>
        <div data-selection-bar className="sticky bottom-0 -mx-4 bg-bg px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3">
          <Button variant="secondary" size="lg" className="w-full" onClick={() => go({ ver: 'teste' })}>
            <MessageSquareText size={20} strokeWidth={1.6} aria-hidden /> Testar conversa
          </Button>
        </div>
      </div>,
      {
        back: LIST,
        contentClassName: '!pb-0',
        actions: (
          <>
            {publishButton}
            {menu}
          </>
        ),
      },
    )
  }

  return page(
    agent.name,
    <div className="flex items-start gap-9 max-lg:block">
      {desktop && (
        <nav aria-label="Configuração do agente" className="sticky top-[calc(var(--top-h,0px)+76px)] -ml-3 w-60 shrink-0 space-y-0.5">
          {GROUPS.map((g) => {
            const here = g.key === group.key
            return (
              <button
                key={g.key}
                type="button"
                aria-current={here ? 'page' : undefined}
                onClick={() => go({ grupo: g.key }, true)}
                className={`flex min-h-14 w-full items-center gap-2 rounded-lg px-3.5 py-2 text-left transition-colors duration-[120ms] ${here ? 'v-cut-y bg-sel' : 'hover:bg-s2'}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-ink">{g.label}</span>
                  <span className={`block text-xs ${here ? 'text-ink2' : 'text-ink3'}`}>{g.hint}</span>
                </span>
                <Wrong n={wrongIn(g.key)} />
              </button>
            )
          })}
        </nav>
      )}
      <div className="min-w-0 max-w-[620px] flex-1 max-lg:max-w-none">{desktop && !wide && situation ? <p className="mb-4 text-sm text-ink2">{situation}</p> : null}{body}</div>
      {wide && <aside className="sticky top-[calc(var(--top-h,0px)+68px)] -mb-10 h-[calc(100dvh-var(--top-h,0px)-68px)] w-80 shrink-0 border-l border-line pb-8 pl-6">{test(false)}</aside>}
      {!wide && (
        <Modal isOpen={view === 'teste'} onClose={() => go({ ver: null }, true)} title="Conversa de teste" size="lg">
          <div className="h-[min(62dvh,560px)]">{test(true)}</div>
        </Modal>
      )}
    </div>,
    {
      back: LIST,
      tabs: desktop ? null : <Tabs label="Configuração do agente" active={group.key} onChange={(k) => go({ grupo: k }, true)} tabs={GROUPS.map((g) => ({ id: g.key, label: g.label, count: wrongIn(g.key) || null }))} />,
      actions: (
        <>
          {desktop && (
            <>
              {wide ? (
                <>
                  <Button variant="ghost" onClick={() => go({ ver: 'atividade' })}>
                    <Activity size={18} strokeWidth={1.6} aria-hidden /> Atividade
                  </Button>
                  <Button variant="ghost" onClick={() => go({ ver: 'versoes' })}>
                    <History size={18} strokeWidth={1.6} aria-hidden /> Versões
                  </Button>
                </>
              ) : (
                <Button variant="ghost" onClick={() => go({ ver: 'teste' })}>
                  <MessageSquareText size={18} strokeWidth={1.6} aria-hidden /> Testar
                </Button>
              )}
              <span className="mx-1 h-5 w-px bg-line" aria-hidden />
            </>
          )}
          {(wide || !desktop) && situation && <span className="whitespace-nowrap pr-1 text-sm text-ink2">{situation}</span>}
          {saveButton}
          {publishButton}
          {menu}
        </>
      ),
    },
  )
}

function Wrong({ n }) {
  if (!n) return null
  return (
    <span className="v-num flex shrink-0 items-center gap-1 text-xs text-err">
      <CircleX size={14} aria-hidden /> {n}
      <span className="sr-only"> para corrigir</span>
    </span>
  )
}

function PublishWindow({ agent, diff, names, note, setNote, busy, onClose, onPublish }) {
  const changes = diff?.changes || []
  const firstTime = !diff?.publishedVersion
  const count = diff ? changeRows(changes).length : 0
  return (
    <Modal
      isOpen={Boolean(diff)}
      onClose={onClose}
      title={`Publicar versão ${(agent.publishedVersion || 0) + 1}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button onClick={onPublish} loading={busy} disabled={!changes.length}>
            {busy ? 'Publicando' : 'Publicar'}
          </Button>
        </>
      }
    >
      {diff && (
        <div className="space-y-6">
          {!changes.length ? (
            <p className="text-sm text-ink2">Nada mudou em relação à versão que está no ar.</p>
          ) : firstTime ? (
            <div className="text-sm text-ink2">
              <p>É a primeira versão: tudo o que está no rascunho entra no ar. O agente continua desligado até você ligar.</p>
              <details className="mt-2">
                <summary className="inline-flex min-h-9 cursor-pointer items-center underline decoration-line underline-offset-4 hover:text-ink max-lg:min-h-11">Ver tudo o que entra</summary>
                <div className="mt-2">
                  <ChangeList changes={changes} names={names} />
                </div>
              </details>
            </div>
          ) : (
            <div>
              <p className="mb-2 text-sm text-ink2">
                {plural(count, 'mudança', 'mudanças')} em relação à versão {diff.publishedVersion}, que está no ar:
              </p>
              <ChangeList changes={changes} names={names} />
            </div>
          )}
          {agent.warnings?.length > 0 && (
            <Callout tone="warn">
              {friendlyList(agent.warnings.map((w) => w.msg)).map((t) => (
                <p key={t}>{t}</p>
              ))}
            </Callout>
          )}
          <AgentScenarios api={agentScenarios(agent.id)} compact />
          <Field label="O que mudou e por quê (opcional)">
            <TextInput value={note} onChange={setNote} maxLength={300} />
          </Field>
          {agent.status !== 'desligado' && <Callout tone="warn">O agente está ligado: a versão nova vale no atendimento assim que você publicar.</Callout>}
        </div>
      )}
    </Modal>
  )
}

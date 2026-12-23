// Agentes de IA: lista, números, eventos e, por endereço, o editor (&agente=) e o atendimento do sistema (&sistema=1).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Activity, Copy, KeyRound, Plus, Power, PowerOff, Trash2, Upload } from 'lucide-react'
import { Button, IconButton } from '../../common/Button.jsx'
import { ConfirmModal, Modal } from '../../common/Modal.jsx'
import { Menu } from '../../common/Menu.jsx'
import { ListSkeleton, Skeleton } from '../../common/Skeleton.jsx'
import { EmptyState, ErrorState, Notice } from '../../common/States.jsx'
import { UserAvatar } from '../../common/UserAvatar.jsx'
import { Page, SectionTitle } from '../../layout/Page.jsx'
import { useAttention } from '../../../contexts/AttentionContext.jsx'
import { useSidebar } from '../../../contexts/SidebarContext.jsx'
import { useToast } from '../../../contexts/ToastContext.jsx'
import { agentsV2, apiError } from '../../../services/agentsV2Api.js'
import { listTime } from '../../../lib/relativeTime.js'
import { OldAgents, OldKeyRow, useOldAgents } from '../OldAgents.jsx'
import { SdrSystemCard, SdrSystemScreen } from '../SdrSystemPanel.jsx'
import { WaitingCard } from '../WaitingCard.jsx'
import { EventText, Numbers, OpenChat } from './AgentV2Activity.jsx'
import { AgentV2Editor } from './AgentV2Editor.jsx'
import { AiKeysPanel } from './AiKeysPanel.jsx'
import { friendly } from './groups.js'
import { readinessText, StatusLine } from './status.jsx'
import { Callout, Field, SelectInput, TextInput, plural, usd } from './ui.jsx'

const LIST = '/dashboard/crm?tab=agentes'
// O modelo pronto vem do servidor com nomes técnicos.
const TEMPLATE_HINT = {
  atacado_moda: 'Já vem com etapas de venda, retomada de contato e regras para chamar uma pessoa.',
  em_branco: 'Só o mínimo. Você monta tudo.',
}
const agentUrl = (id, extra = '') => `${LIST}&agente=${encodeURIComponent(id)}${extra}`
const joinNames = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} e ${l.at(-1)}`)

/** Números dos últimos 7 dias e eventos recentes, somando todos os agentes. */
function useWeek(ids) {
  const [week, setWeek] = useState({ key: null, byId: {}, events: [], failed: false })
  const key = ids?.join(',')
  useEffect(() => {
    if (!key) return undefined
    let alive = true
    const list = key.split(',')
    Promise.all([
      Promise.allSettled(list.map((id) => agentsV2.activity(id, 7))),
      Promise.allSettled(list.map((id) => agentsV2.events(id, { take: 8 }))),
    ]).then(([acts, evs]) => {
      if (!alive) return
      const byId = {}
      acts.forEach((r, i) => r.status === 'fulfilled' && (byId[list[i]] = r.value.data.totais))
      const events = evs
        .flatMap((r, i) => (r.status === 'fulfilled' ? (r.value.data.items || []).map((e) => ({ ...e, agentId: list[i] })) : []))
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .slice(0, 8)
      setWeek({ key, byId, events, failed: [...acts, ...evs].some((r) => r.status === 'rejected') })
    })
    return () => {
      alive = false
    }
  }, [key])
  return { ...week, loading: Boolean(key) && week.key !== key }
}

export function AgentsV2Panel({ isOwner }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { isMobile } = useSidebar()
  const { suggestions } = useAttention()
  const [params] = useSearchParams()
  const editing = params.get('agente')
  const system = params.get('sistema')
  const [meta, setMeta] = useState(null)
  const [metaFailed, setMetaFailed] = useState(false)
  const [agents, setAgents] = useState(null)
  const [keys, setKeys] = useState(null)
  const [templates, setTemplates] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(null)
  const [create, setCreate] = useState(null)
  const [keysOpen, setKeysOpen] = useState(false)
  const [turnOn, setTurnOn] = useState(null)
  const [copy, setCopy] = useState(null)
  const [result, setResult] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [gone, setGone] = useState(null)
  const fileRef = useRef(null)
  const old = useOldAgents()

  const loadMeta = useCallback(async () => {
    try {
      const { data } = await agentsV2.meta()
      setMeta(data)
      setMetaFailed(false)
    } catch {
      setMetaFailed(true)
    }
  }, [])
  const load = useCallback(async () => {
    try {
      const { data } = await agentsV2.list()
      setAgents(data.agents.filter((a) => a.engine === 'v2'))
      setKeys(data.keys)
      setError('')
    } catch (err) {
      // 400: conta sem empresa. Não é falha.
      if (err?.response?.status === 400) setAgents([])
      else setError(apiError(err, 'Não deu para carregar os agentes.'))
    }
  }, [])

  useEffect(() => {
    loadMeta()
    agentsV2
      .templates()
      .then(({ data }) => setTemplates(data.items || []))
      .catch(() => {})
  }, [loadMeta])
  useEffect(() => {
    if (!editing) load()
  }, [editing, load])
  useEffect(() => {
    if (gone && editing === gone) navigate(LIST, { replace: true })
  }, [gone, editing, navigate])

  const week = useWeek(editing || system ? null : agents?.map((a) => a.id))
  const waitingOf = useMemo(() => {
    const m = {}
    for (const s of suggestions) if (s.kind === 'agent' && s.agentId) m[s.agentId] = (m[s.agentId] || 0) + 1
    return m
  }, [suggestions])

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

  const accountName = (id) => meta?.accounts?.find((c) => c.userId === id)?.name || 'uma conta'
  const templateList = templates.length ? templates : meta?.templates || []

  const createAgent = () =>
    act(
      'create',
      async () => {
        const { data } = await agentsV2.create({ name: create.name.trim() || 'Novo agente', templateKey: create.template })
        setCreate(null)
        navigate(agentUrl(data.id))
        load()
      },
      'Não deu para criar o agente.',
    )
  const importFile = async (file) => {
    let json
    try {
      json = JSON.parse(await file.text())
    } catch {
      json = null
    }
    if (json?.kind !== 'vesto-agente') {
      toast.error('Este arquivo não é um agente baixado do Vesto.')
      return
    }
    await act(
      'import',
      async () => {
        const { data } = await agentsV2.importJson(json)
        toast.success('Agente importado, desligado. Confira as contas e os avisos antes de publicar.')
        navigate(agentUrl(data.id))
        load()
      },
      'Não deu para importar.',
    )
  }
  const setStatus = (a, status) =>
    act(
      `status-${a.id}`,
      async () => {
        await agentsV2.setStatus(a.id, status)
        toast.success(status === 'desligado' ? `${a.name} desligado. Não responde mais ninguém.` : `${a.name} ligado. Responde sozinho.`)
        setTurnOn(null)
        await load()
      },
      'Não deu para mudar o agente.',
    )
  const duplicateTo = () =>
    act(
      'copy',
      async () => {
        const { data } = await agentsV2.duplicateTo(copy.agent.id, copy.userId, copy.name.trim())
        setCopy(null)
        setResult(data)
        load()
      },
      'Não deu para duplicar.',
    )
  const duplicateBase = () =>
    act(
      'copy',
      async () => {
        const { data } = await agentsV2.duplicate(copy.agent.id, `${copy.agent.name} (cópia)`)
        setCopy(null)
        toast.success('Cópia criada, desligada.')
        navigate(agentUrl(data.id))
        load()
      },
      'Não deu para duplicar.',
    )
  const remove = () =>
    act(
      'remove',
      async () => {
        const { id, name } = removing
        await agentsV2.remove(id)
        setRemoving(null)
        setGone(id)
        toast.success(`${name} excluído.`)
        await load()
      },
      'Não deu para excluir.',
    )
  const migrate = async (legacy) => {
    await act(
      `migrate-${legacy.id}`,
      async () => {
        const { data } = await agentsV2.migrateLegacy(legacy.id)
        toast.success('Agente levado para o editor novo, desligado. O antigo foi pausado.')
        old.reload()
        navigate(agentUrl(data.id))
        load()
      },
      'Não deu para migrar.',
    )
  }

  const openCopy = (agent) => setCopy({ agent, userId: '', name: '' })
  const copyAccounts = (meta?.accounts || []).filter((c) => !c.isSdr && !(copy?.agent.scopeUserIds || []).includes(c.userId))
  const windows = isOwner && (
    <>
      <Modal
        isOpen={Boolean(create)}
        onClose={() => !busy && setCreate(null)}
        title="Novo agente"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCreate(null)} disabled={Boolean(busy)}>
              Cancelar
            </Button>
            <Button onClick={createAgent} loading={busy === 'create'}>
              {busy === 'create' ? 'Criando' : 'Criar agente'}
            </Button>
          </>
        }
      >
        {create && (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) createAgent()
            }}
          >
            <Field label="Nome">
              <TextInput value={create.name} onChange={(v) => setCreate((c) => ({ ...c, name: v }))} placeholder="Ex.: Ana" maxLength={80} />
            </Field>
            <Field label="Começar de" hint={TEMPLATE_HINT[create.template] || friendly(templateList.find((t) => t.key === create.template)?.description)}>
              <SelectInput value={create.template} onChange={(v) => setCreate((c) => ({ ...c, template: v || 'atacado_moda' }))} options={templateList.map((t) => ({ value: t.key, label: t.name }))} />
            </Field>
            <p className="text-sm text-ink2">Ele nasce desligado e só responde quando você ligar.</p>
          </form>
        )}
      </Modal>

      <Modal
        isOpen={Boolean(copy)}
        onClose={() => busy !== 'copy' && setCopy(null)}
        title={`Duplicar ${copy?.agent.name || ''}`}
        footer={
          <>
            <Button variant="ghost" disabled={busy === 'copy'} onClick={() => setCopy(null)}>
              Cancelar
            </Button>
            <Button disabled={!copy?.userId} loading={busy === 'copy'} onClick={duplicateTo}>
              {busy === 'copy' ? 'Duplicando' : 'Duplicar'}
            </Button>
          </>
        }
      >
        {copy && (
          <div className="space-y-5">
            {copy.agent.publishedVersion ? (
              <>
                <Field label="Para qual conta">
                  <SelectInput
                    value={copy.userId}
                    onChange={(v) => setCopy((c) => ({ ...c, userId: v || '', name: v ? `${c.agent.name} (${accountName(v)})`.slice(0, 80) : '' }))}
                    options={copyAccounts.map((c) => ({ value: c.userId, label: `${c.name}${c.connected ? '' : ' (WhatsApp desconectado)'}` }))}
                    placeholder={copyAccounts.length ? 'Escolha a conta' : 'Nenhuma outra conta livre'}
                  />
                </Field>
                <Field label="Nome da cópia">
                  <TextInput value={copy.name} onChange={(v) => setCopy((c) => ({ ...c, name: v }))} maxLength={80} />
                </Field>
                <p className="text-sm text-ink2">Copia a versão no ar, com etapas, regras, atalhos e avisos. A cópia nasce desligada e só vale para conversas novas.</p>
              </>
            ) : (
              <p className="text-sm text-ink2">Este agente ainda não foi publicado, então dá para copiar só os textos e as regras.</p>
            )}
            <div className="flex items-center gap-3 border-t border-line pt-4">
              <p className="min-w-0 flex-1 text-sm text-ink2">Sem conta, etapas ligadas, números nem avisos.</p>
              <Button size="sm" variant="secondary" disabled={busy === 'copy'} onClick={duplicateBase}>
                Copiar só a base
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={Boolean(result)}
        onClose={() => setResult(null)}
        title="Cópia criada, desligada"
        footer={
          <>
            <Button variant="ghost" onClick={() => setResult(null)}>
              Fechar
            </Button>
            {result?.agent?.id && (
              <Button
                onClick={() => {
                  const { id } = result.agent
                  setResult(null)
                  navigate(agentUrl(id))
                }}
              >
                Abrir cópia
              </Button>
            )}
          </>
        }
      >
        <div className="space-y-3 text-sm text-ink2">
          <p>{result?.publicada ? 'Está pronta para ligar quando você quiser.' : 'Ficou em rascunho. Complete o que falta e publique antes de ligar.'}</p>
          {result?.avisos?.map((t) => (
            <Callout key={t} tone="warn">
              {friendly(t)}
            </Callout>
          ))}
        </div>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(turnOn)}
        onClose={() => setTurnOn(null)}
        onConfirm={() => setStatus(turnOn, 'auto')}
        loading={busy === `status-${turnOn?.id}`}
        loadingLabel="Ligando"
        variant="primary"
        title={`Ligar ${turnOn?.name || ''}`}
        message={`O agente vai responder clientes reais em ${plural(turnOn?.scopeUserIds?.length || 0, 'conta', 'contas')}, sem você aprovar.`}
        confirmLabel="Ligar"
      />
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy === 'remove'}
        loadingLabel="Excluindo"
        title="Excluir agente"
        message={`${removing?.name || ''} some com as versões e o histórico, e não volta.${removing && removing.status !== 'desligado' ? ' Ele está atendendo agora e para de responder.' : ''}`}
        confirmLabel="Excluir agente"
      />
      <Modal isOpen={keysOpen} onClose={() => setKeysOpen(false)} title="Chaves de IA e limite de gasto" size="lg">
        {keysOpen && <AiKeysPanel keys={keys} onChanged={load} extra={<OldKeyRow old={old} />} />}
      </Modal>
    </>
  )

  if (editing && editing !== gone) {
    if (!meta) {
      return (
        <Page title="Agente de IA" back={LIST}>
          {metaFailed ? <ErrorState onRetry={loadMeta}>Não deu para carregar as contas e etapas. Tente de novo.</ErrorState> : <ListSkeleton rows={6} avatar={false} />}
        </Page>
      )
    }
    return (
      <>
        <EditorWithKeys key={editing} keys={keys} load={load} agentId={editing} meta={meta} isOwner={isOwner} reloadMeta={loadMeta} onDuplicate={openCopy} onDelete={setRemoving} />
        {windows}
      </>
    )
  }
  if (system && isOwner) return <SdrSystemScreen />

  const noKey = keys && !keys.anthropic?.configured && !keys.openai?.configured
  const offline = (agents || []).filter((a) => {
    const on = (a.scopeUserIds || []).map((id) => meta?.accounts?.find((c) => c.userId === id)).filter(Boolean)
    return a.status !== 'desligado' && on.length > 0 && on.every((c) => !c.connected)
  })
  const openCreate = () => setCreate({ name: '', template: templateList.some((t) => t.key === 'atacado_moda') || !templateList.length ? 'atacado_moda' : templateList[0].key })
  const sum = (f) => Object.values(week.byId).reduce((s, t) => s + Number(t?.[f] || 0), 0)
  const note = (a) => {
    if (a.status === 'desligado' && a.readiness?.length) return `Para ligar: ${readinessText(a.readiness)}`
    if (waitingOf[a.id]) return plural(waitingOf[a.id], 'sugestão esperando', 'sugestões esperando')
    const t = week.byId[a.id]
    return t && a.publishedVersion ? `${plural(t.conversas, 'conversa', 'conversas')} em 7 dias` : ''
  }
  const serves = (a) => (!a.publishedVersion ? 'Ainda não publicado' : `${a.scopeUserIds?.length ? `Atende ${joinNames(a.scopeUserIds.map(accountName))}` : 'Sem conta escolhida'}, versão ${a.publishedVersion}`)

  return (
    <Page
      title="Agentes de IA"
      actions={
        isOwner ? (
          <>
            {isMobile ? (
              <IconButton icon={Plus} label="Novo agente" onClick={openCreate} />
            ) : (
              <Button onClick={openCreate}>
                <Plus size={18} strokeWidth={1.8} aria-hidden /> Novo agente
              </Button>
            )}
            <Menu
              title="Agentes de IA"
              items={[
                { label: 'Chaves de IA e limite de gasto', icon: KeyRound, onSelect: () => setKeysOpen(true), disabled: !keys },
                { label: 'Importar agente', icon: Upload, onSelect: () => fileRef.current?.click() },
              ]}
            />
            <input
              ref={fileRef}
              type="file"
              aria-label="Arquivo do agente"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const input = e.target
                if (input.files?.[0]) importFile(input.files[0]).finally(() => (input.value = ''))
              }}
            />
          </>
        ) : null
      }
    >
      <div className="space-y-9">
        <div className="space-y-7 empty:hidden">
          <WaitingCard isOwner={isOwner} />
          {noKey && (
            <Notice
              icon={KeyRound}
              title="Falta conectar uma chave de IA."
              action={
                isOwner ? (
                  <Button variant="secondary" onClick={() => setKeysOpen(true)}>
                    Conectar chave
                  </Button>
                ) : null
              }
            >
              {isOwner ? 'Sem ela, os agentes não respondem.' : 'Peça ao dono para conectar a IA.'}
            </Notice>
          )}
          {offline.length > 0 && (
            <Notice title={`${joinNames(offline.map((a) => a.name))} sem WhatsApp`}>
              {offline.length === 1 ? 'O agente está ligado, mas não responde sem o WhatsApp conectado.' : 'Os agentes estão ligados, mas não respondem sem o WhatsApp conectado.'}
            </Notice>
          )}
          {error && !agents ? (
            <ErrorState onRetry={load}>{error}</ErrorState>
          ) : !agents ? (
            <ListSkeleton rows={3} />
          ) : agents.length === 0 ? (
            <EmptyState title="Nenhum agente ainda" action={isOwner ? <Button onClick={openCreate}>Novo agente</Button> : null}>
              Ele nasce desligado e só responde quando você ligar.
            </EmptyState>
          ) : (
            <>
              {error && <Callout tone="error">Não deu para atualizar. A lista pode estar antiga.</Callout>}
              <ul className="divide-y divide-line rounded-xl border border-line bg-s1">
                {agents.map((a) => (
                  <li key={a.id} className="relative flex min-h-[73px] items-center gap-4 py-3 pl-4 pr-3 max-lg:gap-3 max-lg:pr-1">
                    <UserAvatar name={a.name.split(/[\s—-]/)[0]} size="list" autoFetch={false} />
                    <div className="min-w-0 flex-1 lg:flex lg:items-center lg:gap-6">
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 break-words text-base font-semibold leading-[22px] text-ink lg:line-clamp-1">{a.name}</p>
                        <p className="truncate text-sm text-ink2 max-lg:whitespace-normal">{serves(a)}</p>
                      </div>
                      <StatusLine status={a.status} note={note(a)} className="max-lg:mt-1.5 lg:w-[280px]" />
                    </div>
                    <Button
                      variant="secondary"
                      aria-label={`${isOwner ? 'Abrir' : 'Ver atividade de'} ${a.name}`}
                      onClick={() => navigate(agentUrl(a.id))}
                      className="max-lg:absolute max-lg:inset-0 max-lg:!h-auto max-lg:rounded-none max-lg:border-0 max-lg:bg-transparent max-lg:hover:bg-transparent"
                    >
                      <span className="max-lg:hidden">{isOwner ? 'Abrir' : 'Ver atividade'}</span>
                    </Button>
                    {isOwner && a.status === 'desligado' && a.publishedVersion && !a.readiness?.length ? (
                      <Button variant="secondary" className="relative" aria-label={`Ligar ${a.name}`} loading={busy === `status-${a.id}`} onClick={() => setTurnOn(a)}>
                        Ligar
                      </Button>
                    ) : null}
                    {isOwner && (
                      <span className="relative">
                        <Menu
                          label={`Mais opções de ${a.name}`}
                          title={a.name}
                          items={[
                            a.status === 'desligado'
                              ? { label: 'Ligar', icon: Power, onSelect: () => setTurnOn(a), disabled: busy === `status-${a.id}` || a.readiness?.length > 0 }
                              : { label: 'Desligar', icon: PowerOff, onSelect: () => setStatus(a, 'desligado'), disabled: busy === `status-${a.id}` },
                            { label: 'Ver atividade', icon: Activity, onSelect: () => navigate(agentUrl(a.id, '&ver=atividade')) },
                            { label: 'Duplicar', icon: Copy, onSelect: () => openCopy(a) },
                            { divider: true },
                            { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setRemoving(a) },
                          ]}
                        />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {agents?.length > 0 && (
          <>
            <section>
              <SectionTitle>Últimos 7 dias</SectionTitle>
              {week.loading ? (
                <Skeleton className="h-14 w-full" />
              ) : (
                <Numbers
                  items={[
                    ['Conversas atendidas', sum('conversas').toLocaleString('pt-BR')],
                    ['Passaram para uma pessoa', sum('escalacoes').toLocaleString('pt-BR')],
                    ['Respostas enviadas', sum('respostas').toLocaleString('pt-BR')],
                    ['Gasto', usd(sum('custoUsd'))],
                  ]}
                />
              )}
              {week.failed && !week.loading && (
                <Callout tone="warn" className="mt-3">
                  Não deu para ler todos os agentes agora. Os números podem estar incompletos.
                </Callout>
              )}
            </section>
            <section>
              <SectionTitle>Últimos eventos</SectionTitle>
              {week.loading ? (
                <ListSkeleton rows={4} />
              ) : week.events.length ? (
                <ul className="border-b border-line">
                  {week.events.map((e) => {
                    const a = agents.find((x) => x.id === e.agentId)
                    const short = a?.name.split(/ [—-] /)[0] || ''
                    return (
                      <li key={`${e.agentId}-${e.id}`} className="flex min-h-11 items-center gap-3 border-t border-line py-2 text-sm">
                        <UserAvatar name={short.split(' ')[0]} size="xs" autoFetch={false} />
                        <p className="min-w-0 flex-1 break-words text-ink2">
                          <span className="mr-3 inline-block font-semibold text-ink lg:min-w-11">{short}</span>
                          <EventText e={e} />
                        </p>
                        <OpenChat id={e.conversationId} />
                        <span className="v-num w-11 shrink-0 text-right text-xs text-ink3">{listTime(e.createdAt)}</span>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="text-sm text-ink2">{week.failed ? 'Não deu para carregar os eventos agora.' : 'Nada aconteceu nos últimos dias.'}</p>
              )}
            </section>
          </>
        )}

        <SdrSystemCard enabled={isOwner} />
        <OldAgents old={old} isOwner={isOwner} onMigrate={migrate} migrating={busy} />
      </div>
      {windows}
    </Page>
  )
}

/** Quem abre o endereço direto no editor ainda não tem as chaves: busca aqui. */
function EditorWithKeys({ keys, load, ...props }) {
  const has = Boolean(keys)
  useEffect(() => {
    if (!has) load()
  }, [has, load])
  return <AgentV2Editor keys={keys} onChanged={load} {...props} />
}

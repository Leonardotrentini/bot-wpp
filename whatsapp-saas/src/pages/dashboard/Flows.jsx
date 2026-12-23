import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { ChevronRight, FileUp, Plus } from 'lucide-react'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { EmptyState, ErrorState } from '../../components/common/States.jsx'
import { Skeleton } from '../../components/common/Skeleton.jsx'
import { AutomationsTabs } from '../../components/layout/AutomationsTabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { FlowTestModal } from '../../components/crm/FlowTester.jsx'
import { boardStageLabel, useQuadros } from '../../components/crm/Quadros.jsx'
import { FlowEditor } from '../../components/crm/flows/FlowEditor.jsx'
import { FlowList } from '../../components/crm/flows/FlowList.jsx'
import { blankFlow, flowModels, flowToForm } from '../../components/crm/flows/flowText.js'
import { PackPanel } from '../../components/crm/funnel/PackPanel.jsx'
import { serverMessage } from '../../components/crm/funnel/funnelHelpers.js'
import { useFunnelMeta } from '../../components/crm/funnel/useFunnelMeta.js'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { deleteCrmFlow, getCrmAgents, getCrmFlowRuns, getCrmFlows, toggleCrmFlow } from '../../services/api.js'

const box = 'overflow-hidden rounded-xl border border-line bg-s1 max-lg:overflow-visible max-lg:rounded-none max-lg:border-x-0 max-lg:border-t-0 max-lg:bg-transparent'

export function Flows() {
  const { user, isAdmin, isImpersonating } = useAuth()
  return <FlowsScreen key={user?.id || 'anon'} userId={user?.id} canImport={isAdmin || isImpersonating} />
}

/** Última vez que cada fluxo ligado rodou. Poucas leituras por vez, e nenhuma trava a tela. */
function useLastRuns(flows) {
  const [runs, setRuns] = useState({})
  const ids = flows.filter((f) => f.enabled).map((f) => f.id).join('|')
  useEffect(() => {
    if (!ids) return undefined
    let live = true
    const queue = ids.split('|')
    const worker = async () => {
      while (live && queue.length) {
        const id = queue.shift()
        try {
          const { data } = await getCrmFlowRuns(id)
          const last = (data?.runs || []).find((r) => r.status !== 'skipped' && r.status !== 'claimed')
          if (live) setRuns((m) => ({ ...m, [id]: last ? { at: last.createdAt, failed: last.status === 'error' || last.status === 'failed' } : { at: null } }))
        } catch {
          // Sem a última vez, a linha só não mostra a hora.
        }
      }
    }
    for (let i = 0; i < 4; i++) void worker()
    return () => {
      live = false
    }
  }, [ids])
  return runs
}

function Models({ models, onPick }) {
  return (
    <section className="mt-9 max-lg:mt-7">
      <h2 className="mb-3 text-base font-semibold max-lg:mb-2">Comece por um modelo</h2>
      <ul className="grid gap-3 md:max-lg:gap-0 lg:grid-cols-3 max-lg:gap-0">
        {models.map((m) => (
          <li key={m.id} className="max-lg:border-t max-lg:border-line">
            <button type="button" onClick={() => onPick(m)} className="flex h-full w-full items-center gap-3 rounded-xl border border-line bg-s1 px-3 py-3 text-left hover:bg-s2 max-lg:min-h-[59px] max-lg:rounded-lg max-lg:border-0 max-lg:bg-transparent max-lg:px-0 max-lg:py-2">
              <span className="min-w-0 flex-1 text-sm max-lg:text-[15px]">
                <span className="block font-semibold">{m.name}</span>
                <span className="mt-1.5 block text-ink2 max-lg:mt-0.5 max-lg:text-sm">{m.hint}</span>
              </span>
              <ChevronRight size={18} strokeWidth={1.6} className="shrink-0 text-ink3 lg:hidden" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-2.5 text-xs text-ink3">Os modelos nascem desligados. Você revisa o texto antes de ligar.</p>
    </section>
  )
}

function FlowsScreen({ userId, canImport }) {
  const { isMobile: phone } = useSidebar()
  const { whatsapp } = useAttention()
  const toast = useToast()
  const { key: visit } = useLocation()
  const waConnected = !['off', 'needs_qr', 'stopped'].includes(whatsapp.state)

  const quadros = useQuadros(userId)
  const boardsOn = quadros.habilitado && quadros.ativos.length > 0
  const meta = useFunnelMeta({ userId, boardsOn, enabled: true, isOrgOwner: false, paused: true })
  const [agents, setAgents] = useState([])
  const [flows, setFlows] = useState([])
  const [state, setState] = useState('loading')
  const [editing, setEditing] = useState(null)
  const [testing, setTesting] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(null)
  const [packing, setPacking] = useState(false)
  const runs = useLastRuns(flows)

  const load = useCallback(() => {
    getCrmFlows()
      .then(({ data }) => {
        setFlows(data?.flows || [])
        setState('ready')
      })
      .catch(() => setState('error'))
  }, [])
  useEffect(() => {
    load()
    getCrmAgents()
      .then(({ data }) => setAgents(data?.agents || []))
      .catch(() => {})
  }, [load])
  // Clicar em Automações com o editor aberto volta para a lista.
  const [opened, setOpened] = useState(visit)
  if (opened !== visit) {
    setOpened(visit)
    setEditing(null)
  }

  // Sem os nomes de etapas e tags, as frases sairiam erradas.
  const loading = state === 'loading' || (state === 'ready' && !meta.ready && !meta.failed)

  const { ativos } = quadros
  const ctx = useMemo(() => {
    const live = new Set(ativos.map((q) => q.id))
    const stages = meta.stages.filter((s) => !boardsOn || !s.quadroId || live.has(s.quadroId)).map((s) => ({ ...s, label: ativos.length > 1 ? boardStageLabel(s, ativos) : s.name }))
    return { tags: meta.tags, stages, agents }
  }, [meta.stages, meta.tags, agents, ativos, boardsOn])
  const models = useMemo(() => flowModels(ctx.stages), [ctx.stages])

  const toggle = async (flow, on) => {
    setBusy(flow.id)
    try {
      const { data } = await toggleCrmFlow(flow.id, on)
      setFlows((list) => list.map((f) => (f.id === flow.id ? { ...f, ...data.flow } : f)))
      if (on) toast.success('Fluxo ligado. Vale só para o que acontecer a partir de agora.')
      else toast.success('Fluxo desligado.')
    } catch (err) {
      toast.error(serverMessage(err, on ? 'Não deu para ligar o fluxo.' : 'Não deu para desligar o fluxo.'))
    } finally {
      setBusy(null)
    }
  }
  const remove = async () => {
    setRemoving(true)
    try {
      await deleteCrmFlow(deleting.id)
      setFlows((list) => list.filter((f) => f.id !== deleting.id))
      setDeleting(null)
      toast.success('Fluxo excluído.')
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para excluir o fluxo.'))
    } finally {
      setRemoving(false)
    }
  }
  const open = (form) => {
    setEditing(form)
    window.scrollTo(0, 0)
  }

  if (editing) {
    return (
      <FlowEditor
        initial={editing}
        ctx={ctx}
        metaFailed={meta.failed}
        onRetryMeta={meta.reload}
        waConnected={waConnected}
        onClose={() => setEditing(null)}
        onSaved={(flow, turnedOn) => {
          setFlows((list) => (list.some((f) => f.id === flow.id) ? list.map((f) => (f.id === flow.id ? flow : f)) : [flow, ...list]))
          setEditing(null)
          window.scrollTo(0, 0)
          toast.success(turnedOn ? 'Fluxo ligado. Vale só para o que acontecer a partir de agora.' : 'Fluxo salvo.')
        }}
      />
    )
  }

  return (
    <Page
      title="Automações"
      tabs={<AutomationsTabs active="fluxos" />}
      actions={
        <>
          {canImport ? <Menu items={[{ label: 'Importar pacote', icon: FileUp, onSelect: () => setPacking(true) }]} /> : null}
          {phone ? (
            <IconButton icon={Plus} label="Novo fluxo" onClick={() => open(blankFlow())} />
          ) : (
            <Button onClick={() => open(blankFlow())}>
              <Plus size={18} strokeWidth={1.8} aria-hidden /> Novo fluxo
            </Button>
          )}
        </>
      }
      contentClassName="pt-4 lg:pt-5"
    >
      {loading ? (
        <div role="status" aria-label="Carregando" className={box}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-4 border-t border-line px-4 py-3 first:border-t-0 max-lg:px-0">
              <Skeleton className="h-5 w-5 shrink-0 max-lg:hidden" />
              <div className="grid flex-1 gap-2.5 py-1">
                <Skeleton className="h-3.5 w-2/5" />
                <Skeleton className="h-3 w-1/4" />
              </div>
              <Skeleton className="h-[22px] w-[38px] !rounded-full" />
            </div>
          ))}
        </div>
      ) : state === 'error' ? (
        <ErrorState
          title="Não deu para carregar os fluxos"
          onRetry={() => {
            setState('loading')
            load()
          }}
        >
          Os fluxos ligados continuam funcionando.
        </ErrorState>
      ) : flows.length ? (
        <>
          <FlowList flows={flows} ctx={ctx} runs={runs} busyId={busy} onToggle={toggle} onEdit={(flow) => open(flowToForm(flow))} onTest={setTesting} onDelete={setDeleting} />
          <p className="mt-4 text-xs text-ink3">Cada fluxo vale para o que acontecer depois que você ligar.</p>
        </>
      ) : (
        <EmptyState title="Nenhum fluxo ainda" className="!py-8">Comece por um modelo; ele nasce desligado.</EmptyState>
      )}
      {loading || state !== 'ready' || flows.length > 3 ? null : <Models models={models} onPick={(m) => open(m.build())} />}

      <FlowTestModal isOpen={Boolean(testing)} onClose={() => setTesting(null)} flow={testing} flowId={testing?.id} ctx={ctx} waConnected={waConnected} />
      {canImport ? <PackPanel open={packing} onClose={() => setPacking(false)} onImported={() => { load(); meta.reload() }} /> : null}
      <ConfirmModal
        isOpen={Boolean(deleting)}
        onClose={() => (removing ? null : setDeleting(null))}
        onConfirm={remove}
        loading={removing}
        loadingLabel="Excluindo"
        title={`Excluir o fluxo ${deleting?.name || ''}?`}
        message="O fluxo para na hora e as regras dele somem."
        confirmLabel="Excluir fluxo"
      />
    </Page>
  )
}

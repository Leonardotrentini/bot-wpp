import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { CheckSquare, Eye, EyeOff, Search } from 'lucide-react'
import { Page } from '../../components/layout/Page.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { SelectionBar } from '../../components/common/SelectionBar.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, NoResults, Notice } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { dedupeGroupsByJid, isMonitoredGroup } from '../../lib/chatGroups.js'
import { discoverGroups, getGroups, setGroupsStatus } from '../../services/api.js'
import { matches } from '../../components/automations/GroupPicker.jsx'
import { errText, groupsText, plural } from '../../components/automations/sendForm.js'
import { useResource } from '../../components/automations/useResource.js'
import { GroupsList } from '../../components/groups/GroupsList.jsx'

const DEFAULT_MAX_GROUPS = 50
const SEARCHING = ['QUEUED', 'DISCOVERING_GROUPS', 'FETCHING_GROUPS']
const TABS = [
  { id: 'decidir', label: 'Para decidir', test: (g) => !isMonitoredGroup(g) && g.status !== 'inativo', empty: ['Nada para decidir', 'Grupos novos aparecem aqui depois de procurar.'] },
  { id: 'acompanhando', label: 'Acompanhando', test: isMonitoredGroup, empty: ['Você ainda não acompanha nenhum grupo', 'Acompanhe para ver as conversas e quem entra e sai.'] },
  { id: 'parados', label: 'Parados', test: (g) => g.status === 'inativo', empty: ['Nenhum grupo parado', 'Os que você parar de acompanhar ficam aqui.'] },
]
const time = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

export function Groups() {
  const toast = useToast()
  const navigate = useNavigate()
  const phone = useMobileLayout()
  const { user } = useAuth()
  const list = useResource(() => getGroups().then((r) => r.data))
  const { data, setData, reload } = list
  const [chosen, setChosen] = useState(null)
  const [q, setQ] = useState('')
  const [picking, setPicking] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const groups = useMemo(() => dedupeGroupsByJid(data?.groups || [], user?.id || null), [data?.groups, user?.id])
  const sync = data?.sync
  const searching = starting || SEARCHING.includes(sync?.status)
  const waiting = sync?.status === 'RATE_LIMITED' && sync.retryAfter && new Date(sync.retryAfter).getTime() > nowMs
  const failed = sync?.status === 'ERROR'
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])
  const polling = SEARCHING.includes(sync?.status)
  useEffect(() => {
    if (!polling) return undefined
    const t = setInterval(reload, 3000)
    return () => clearInterval(t)
  }, [polling, reload])

  const counts = Object.fromEntries(TABS.map((t) => [t.id, groups.filter(t.test).length]))
  const tabId = chosen || (counts.decidir ? 'decidir' : 'acompanhando')
  const tab = TABS.find((t) => t.id === tabId)
  const rows = groups.filter((g) => tab.test(g) && (!q.trim() || matches(g.name, q)))
  const max = data?.limits?.maxGroups ?? user?.plan?.maxGroups ?? DEFAULT_MAX_GROUPS
  const following = data?.limits?.monitored ?? counts.acompanhando
  const room = Math.max(0, max - following)
  const full = room === 0
  const picked = groups.filter((g) => selected.has(g.id) && tab.test(g))
  const selecting = picking || picked.length > 0
  const limitText = `Você já acompanha ${groupsText(max)}. Pare de acompanhar um para liberar vaga.`

  const clear = () => {
    setSelected(new Set())
    setPicking(false)
  }
  const goTab = (id) => {
    setChosen(id)
    clear()
  }
  const toggle = (g) =>
    setSelected((s) => {
      const n = new Set(s)
      if (!n.delete(g.id)) n.add(g.id)
      return n
    })
  const toggleAll = (all) => setSelected(all ? new Set() : new Set(rows.map((g) => g.id)))

  async function discover() {
    setStarting(true)
    try {
      const { data: res } = await discoverGroups()
      setData((d) => ({ ...d, ...res }))
      if (res.sync?.status === 'RATE_LIMITED' || res.sync?.status === 'ERROR') return
      if (SEARCHING.includes(res.sync?.status)) toast.info('Procurando grupos no seu WhatsApp.')
      else toast.success(`Busca pronta. ${groupsText(res.groups?.length ?? 0)} na lista.`)
    } catch (err) {
      if (err?.response?.data?.sync) setData((d) => ({ ...d, sync: err.response.data.sync }))
      toast.error(errText(err, 'Não deu para procurar grupos.'))
    } finally {
      setStarting(false)
    }
  }

  async function change(targets, follow, undoing = false) {
    const wanted = targets.filter((g) => isMonitoredGroup(g) !== follow || (!follow && g.status !== 'inativo'))
    const ids = wanted.map((g) => g.id)
    if (!ids.length) return clear()
    if (follow && full) return toast.error(limitText)
    setChosen(tabId)
    setBusy(true)
    try {
      const { data: res } = await setGroupsStatus(ids, follow ? 'ativo' : 'inativo')
      setData((d) => ({ ...d, ...res }))
      const after = new Map((res.groups || []).map((g) => [g.id, g]))
      const done = wanted.filter((g) => !after.has(g.id) || isMonitoredGroup(after.get(g.id)) === follow)
      clear()
      const one = done.length === 1 ? `“${done[0].name}”` : groupsText(done.length)
      if (done.length < wanted.length) {
        toast.info(done.length ? `Acompanhando ${one}. ${plural(wanted.length - done.length, 'ficou', 'ficaram')} de fora: o plano vai até ${groupsText(max)}.` : limitText)
        return undefined
      }
      // Só dá para desfazer o que volta ao mesmo lugar: "Para decidir" não aceita volta.
      const back = !undoing && wanted.every((g) => (follow ? g.status === 'inativo' : isMonitoredGroup(g)))
      toast.success(follow ? `Acompanhando ${one}.` : done.length === 1 ? `Você não acompanha ${one}.` : `Você não acompanha mais ${one}.`, back ? { action: { label: 'Desfazer', onClick: () => change(done.map((g) => after.get(g.id) || g), !follow, true) } } : undefined)
    } catch (err) {
      toast.error(errText(err, follow ? 'Não deu para acompanhar.' : 'Não deu para parar de acompanhar.'))
    } finally {
      setBusy(false)
    }
    return undefined
  }

  const openGroup = (g, sub = '') => navigate(`/dashboard/groups/${encodeURIComponent(g.id)}${sub}`)
  const searchLabel = searching ? 'Procurando' : waiting ? `Procurar às ${time(sync.retryAfter)}` : 'Procurar grupos'
  const canPick = rows.length > 0
  const pickItem = { label: selecting ? 'Cancelar seleção' : 'Selecionar', icon: CheckSquare, disabled: !canPick, onSelect: () => (selecting ? clear() : setPicking(true)) }
  const barActions = [
    tabId !== 'acompanhando' && { icon: Eye, label: 'Acompanhar', go: () => change(picked, true) },
    tabId !== 'parados' && { icon: EyeOff, label: tabId === 'decidir' ? 'Não acompanhar' : 'Parar de acompanhar', go: () => change(picked, false) },
  ].filter(Boolean)

  return (
    <Page
      title="Grupos"
      contentClassName="flex flex-col"
      actions={
        data && groups.length ? (
          phone ? (
            <>
              <Button variant="secondary" onClick={discover} loading={searching} disabled={waiting}>{searchLabel}</Button>
              <Menu label="Opções de grupos" title="Grupos" items={[pickItem]} />
            </>
          ) : (
            <>
              <Button onClick={discover} loading={searching} disabled={waiting}>{searchLabel}</Button>
              <Menu label="Opções de grupos" items={[pickItem]} />
            </>
          )
        ) : null
      }
      tabs={data && groups.length ? <Tabs tabs={TABS.map(({ id, label }) => ({ id, label, count: counts[id] }))} active={tabId} onChange={goTab} label="Grupos por situação" /> : null}
    >
      {!data ? (
        list.error && !list.loading ? <ErrorState title="Não deu para carregar os grupos" onRetry={reload} /> : <ListSkeleton rows={8} />
      ) : (
        <>
          {searching ? <Notice tone="info" icon={Search} className="mb-4 mt-2" title="Procurando grupos no seu WhatsApp">{sync?.groupsCount ? `${groupsText(sync.groupsCount)} até agora.` : 'Pode levar alguns minutos.'}</Notice> : null}
          {waiting ? <Notice className="mb-4 mt-2" title="O WhatsApp pediu para esperar">Dá para procurar de novo às {time(sync.retryAfter)}.</Notice> : null}
          {failed && !searching ? (
            <Notice tone="err" className="mb-4 mt-2" title="A busca parou" action={groups.length ? <Button variant="secondary" size="sm" onClick={discover}>Tentar de novo</Button> : null}>
              Tente de novo em alguns minutos.
              {sync.error ? <details className="mt-1"><summary className="cursor-pointer text-xs">Ver detalhes</summary><p className="mt-1 break-words text-xs">{String(sync.error)}</p></details> : null}
            </Notice>
          ) : null}
          {!groups.length ? (
            searching ? <ListSkeleton rows={6} /> : <EmptyState title="Nenhum grupo na lista" action={<Button onClick={discover} disabled={waiting}>{searchLabel}</Button>}>Procure os grupos do seu WhatsApp e escolha quais acompanhar.</EmptyState>
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-center gap-3 pt-3">
                <div className="w-72 max-lg:w-full"><Input icon={Search} type="search" aria-label="Buscar grupo" placeholder="Buscar grupo" value={q} onChange={(e) => setQ(e.target.value)} /></div>
                <p className={`v-num ml-auto text-sm max-lg:ml-0 ${full ? 'text-warn' : 'text-ink2'}`}>Acompanhando {following} de {max}</p>
                {phone && selecting ? <Button variant="ghost" size="sm" className="ml-auto" onClick={() => toggleAll(rows.every((g) => selected.has(g.id)))}>{rows.every((g) => selected.has(g.id)) ? 'Desmarcar todos' : 'Marcar todos'}</Button> : null}
              </div>
              {full && tabId !== 'acompanhando' ? <Notice className="my-3" title="Limite do plano">{limitText}</Notice> : null}
              {rows.length ? (
                <GroupsList
                  rows={rows}
                  phone={phone}
                  selecting={selecting}
                  selected={selected}
                  onToggle={toggle}
                  onToggleAll={toggleAll}
                  onHold={(g) => { setPicking(true); setSelected((s) => new Set(s).add(g.id)) }}
                  onOpen={(g) => openGroup(g)}
                  onRules={(g) => openGroup(g, '?tab=config')}
                  onFollow={(g) => change([g], true)}
                  onStop={(g) => change([g], false)}
                  pendingTab={tabId === 'decidir'}
                  busy={busy}
                  full={full}
                />
              ) : q.trim() ? (
                <NoResults title={`Nenhum grupo com “${q.trim()}”.`} onClear={() => setQ('')} />
              ) : (
                <EmptyState title={tab.empty[0]}>{tab.empty[1]}</EmptyState>
              )}
            </>
          )}
          <div className="flex-1" />
          <SelectionBar count={picked.length} noun={['grupo', 'grupos']} onClear={clear}>
            {barActions.map((a) =>
              phone && barActions.length > 1 ? <IconButton key={a.label} icon={a.icon} label={a.label} disabled={busy} onClick={a.go} /> : <Button key={a.label} variant="ghost" disabled={busy} onClick={a.go}><a.icon size={18} strokeWidth={1.6} aria-hidden />{a.label}</Button>,
            )}
          </SelectionBar>
        </>
      )}
    </Page>
  )
}

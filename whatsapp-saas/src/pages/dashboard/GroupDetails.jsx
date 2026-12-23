import { useMemo, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { RefreshCw, Tags, UserCheck, UserX } from 'lucide-react'
import { Page } from '../../components/layout/Page.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { getGroupDetails, setGroupParticipantsStatus, setGroupsStatus, syncGroupMessages, updateGroupConfig } from '../../services/api.js'
import { isMonitoredGroup } from '../../lib/chatGroups.js'
import { useLeaveGuard } from '../../components/common/LeaveGuard.jsx'
import { errText, plural } from '../../components/automations/sendForm.js'
import { useResource } from '../../components/automations/useResource.js'
import { DirectMessages, KINDS } from '../../components/groups/DirectMessages.jsx'
import { GroupRules } from '../../components/groups/GroupRules.jsx'
import { GroupSummary } from '../../components/groups/GroupSummary.jsx'
import { GroupTagsModal, Participants, STATUS } from '../../components/groups/Participants.jsx'
import { SaveBar } from '../../components/groups/SaveBar.jsx'
import { auditEntry, loadLocalTags, readDirect, readGovernance, readStatusRules, saveLocalTags, variationFilled, writeDirect } from '../../components/groups/groupConfig.js'

const LIST = '/dashboard/groups'
const TABS = [
  { id: 'resumo', label: 'Resumo' },
  { id: 'participantes', label: 'Participantes' },
  { id: 'mensagem', label: 'Mensagem de entrada e saída' },
  { id: 'config', label: 'Regras' },
]
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const people = (n) => plural(n, 'participante', 'participantes')

function readSaved(data) {
  const c = data.config || {}
  return {
    rules: { governance: readGovernance(c.governance || data.settings?.governance), statusRules: readStatusRules(c.statusRules) },
    direct: readDirect(c.x1Automation),
    routines: c.routines || [],
    snapshots: c.snapshots || [],
    auditLog: c.auditLog || [],
    catalogExtras: c.catalogExtras || [],
  }
}

function checkRules({ governance: g, statusRules: s }) {
  const e = {}
  const hours = Number(s.inactiveAfterHours)
  if (s.enabled && !(Number.isInteger(hours) && hours >= 1 && hours <= 8760)) e.hours = 'De 1 a 8760 horas.'
  if (g.postingWindowEnabled && (!g.postingStart || !g.postingEnd || g.postingStart === g.postingEnd)) e.window = 'Escolha dois horários diferentes.'
  if (g.antiFloodPerMinute != null && !(g.antiFloodPerMinute >= 1)) e.flood = 'Use 1 ou mais.'
  const words = Object.fromEntries(g.keywordRules.filter((k) => !k.keyword.trim()).map((k) => [k.id, 'Escreva a palavra.']))
  if (Object.keys(words).length) e.words = words
  return e
}
function checkDirect(d) {
  const e = {}
  for (const kind of ['join', 'leave']) {
    const b = d[kind]
    const bad = {}
    if (d[KINDS[kind].flag] && !b.templates.some(variationFilled)) bad.text = 'Escreva a mensagem ou anexe um arquivo.'
    if (Number(b.maxDelaySec) < Number(b.minDelaySec)) bad.wait = 'A mínima passa da máxima.'
    if (!(Number(b.maxX1PerUser24h) >= 1)) bad.max = 'Use 1 ou mais.'
    if (b.quietHoursEnabled && (!b.quietHoursStart || !b.quietHoursEnd)) bad.quiet = 'Escolha os dois horários.'
    if (Object.keys(bad).length) e[kind] = bad
  }
  return e
}

function Loaded({ id, data, setData, reload }) {
  const toast = useToast()
  const navigate = useNavigate()
  const { key } = useLocation()
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'resumo'
  const [saved, setSaved] = useState(() => readSaved(data))
  const [rules, setRules] = useState(saved.rules)
  const [direct, setDirect] = useState(saved.direct)
  const [checked, setChecked] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [filter, setFilter] = useState('todos')
  const [local, setLocal] = useState(() => loadLocalTags(id))
  const { group } = data
  const following = isMonitoredGroup(group)

  const members = useMemo(() => (data.members || []).map((m) => ({ ...m, localTags: local.byMember[m.id] || [] })), [data.members, local])
  const catalog = useMemo(() => [...new Set([...saved.catalogExtras, ...local.extras, ...Object.values(local.byMember).flat()])].filter((t) => t && t !== 'admin').sort(), [saved.catalogExtras, local])
  const rulesDirty = !same(rules, saved.rules)
  const directDirty = !same(direct, saved.direct)
  const rulesErrors = checked ? checkRules(rules) : {}
  const directErrors = checked ? checkDirect(direct) : {}

  const goList = () => (key === 'default' ? navigate(LIST, { replace: true }) : navigate(LIST))
  const { leave, guard } = useLeaveGuard({ dirty: rulesDirty || directDirty, onLeave: goList, armed: rulesDirty || directDirty })
  const goTab = (next) => {
    setChecked(false)
    setSaveError('')
    setParams(next === 'resumo' ? {} : { tab: next }, { replace: true })
  }

  /** Grava e só então muda a tela. Devolve a resposta, ou null se falhou. */
  async function store(patch, entries, fallback) {
    const auditLog = [...entries, ...saved.auditLog].slice(0, 50)
    try {
      const res = await updateGroupConfig(id, { ...patch, auditLog })
      setSaved((s) => ({ ...s, auditLog }))
      return res.data || {}
    } catch (err) {
      const text = errText(err, fallback)
      if (fallback === SAVE_FAILED) setSaveError(text)
      else toast.error(text)
      return null
    }
  }
  /** O registro é complemento: se falhar, a ação principal continua valendo. */
  const note = (action, details) => {
    const auditLog = [auditEntry(action, details), ...saved.auditLog].slice(0, 50)
    updateGroupConfig(id, { auditLog }).then(() => setSaved((s) => ({ ...s, auditLog }))).catch(() => {})
  }
  const run = async (job) => {
    setBusy(true)
    try {
      return await job()
    } finally {
      setBusy(false)
    }
  }

  async function saveRules() {
    setChecked(true)
    setSaveError('')
    if (Object.keys(checkRules(rules)).length) return undefined
    setSaving(true)
    const next = { governance: { ...rules.governance, keywordRules: rules.governance.keywordRules.map((k) => ({ ...k, keyword: k.keyword.trim() })) }, statusRules: { ...rules.statusRules, inactiveAfterHours: Number(rules.statusRules.inactiveAfterHours) } }
    const was = saved.rules
    const patch = {}
    const entries = []
    if (!same(next.statusRules, was.statusRules)) {
      patch.statusRules = next.statusRules
      entries.push(auditEntry('statusRules.save', next.statusRules.enabled ? `${next.statusRules.inactiveAfterHours} horas sem falar` : 'desligada'))
    }
    if (!same(next.governance, was.governance)) {
      patch.governance = next.governance
      for (const a of next.governance.admins.filter((x) => !was.governance.admins.includes(x))) entries.push(auditEntry('admin.add', a))
      for (const a of was.governance.admins.filter((x) => !next.governance.admins.includes(x))) entries.push(auditEntry('admin.remove', a))
      entries.push(auditEntry('governance.save'))
    }
    const res = await store(patch, entries, SAVE_FAILED)
    setSaving(false)
    if (!res) return undefined
    setSaved((s) => ({ ...s, rules: next }))
    setRules(next)
    setChecked(false)
    const n = res.statusRulesApplied?.updated || 0
    toast.success(n ? `Salvo. ${n === 1 ? '1 participante passou' : `${n} participantes passaram`} a inativo${n > 1 ? 's' : ''}.` : 'Salvo.')
    if (n) reload()
    return undefined
  }

  async function saveDirect() {
    setChecked(true)
    setSaveError('')
    if (Object.keys(checkDirect(direct)).length) return undefined
    setSaving(true)
    const x1Automation = writeDirect(direct, following)
    const res = await store({ x1Automation }, [auditEntry('x1.settings_save')], SAVE_FAILED)
    setSaving(false)
    if (!res) return undefined
    const next = readDirect(x1Automation)
    setSaved((s) => ({ ...s, direct: next }))
    setDirect(next)
    setChecked(false)
    toast.success('Salvo.')
    return undefined
  }

  async function setStatus(list, status) {
    const ids = list.filter((m) => m.status !== status).map((m) => m.id)
    if (!ids.length) {
      toast.info(list.length === 1 ? 'Já está assim.' : 'Todos já estão assim.')
      return true
    }
    return run(async () => {
      try {
        const res = await setGroupParticipantsStatus(id, ids, status)
        const n = res?.data?.updated ?? res?.updated ?? 0
        if (!n) {
          toast.error('Esses participantes não foram encontrados. Sincronize o grupo e tente de novo.')
          return false
        }
        const done = new Set(ids)
        setData((d) => ({ ...d, members: d.members.map((m) => (done.has(m.id) ? { ...m, status } : m)) }))
        if (n < ids.length) reload()
        note(ids.length > 1 ? 'member.status_bulk' : 'member.status', `${people(n)}, ${STATUS[status].toLowerCase()}`)
        toast.success(`${people(n)} ${n === 1 ? 'marcado' : 'marcados'} como ${status}${n > 1 ? 's' : ''}.`)
        return true
      } catch (err) {
        toast.error(errText(err, 'Não deu para mudar a situação.'))
        return false
      }
    })
  }

  function storeTags(next, message, action, details) {
    if (!saveLocalTags(id, next)) {
      toast.error('Este navegador não deixou salvar a tag.')
      return false
    }
    setLocal(next)
    note(action, details)
    toast.success(message)
    return true
  }
  const changeTags = (ids, tags, add) => {
    const byMember = { ...local.byMember }
    for (const m of ids) {
      const cur = byMember[m] || []
      byMember[m] = add ? [...new Set([...cur, ...tags])] : cur.filter((t) => !tags.includes(t))
    }
    const extras = [...new Set([...local.extras, ...tags])]
    return storeTags({ byMember, extras }, add ? `Tag posta em ${people(ids.length)}.` : `Tag tirada de ${people(ids.length)}.`, add ? 'tag.bulk_add' : ids.length > 1 ? 'tag.bulk_remove' : 'tag.remove_single', people(ids.length))
  }

  async function sync() {
    setSyncing(true)
    try {
      await syncGroupMessages(id)
      toast.success('Busca iniciada. As mensagens chegam aos poucos.')
      await new Promise((r) => setTimeout(r, 2500))
      await reload()
    } catch (err) {
      toast.error(errText(err, 'Não deu para sincronizar.'))
    } finally {
      setSyncing(false)
    }
  }
  const follow = (on) =>
    run(async () => {
      try {
        const { data: res } = await setGroupsStatus([id], on ? 'ativo' : 'inativo')
        const now = (res.groups || []).find((g) => g.id === id)
        if (on && now && !isMonitoredGroup(now)) {
          toast.error('Você já acompanha o máximo de grupos do plano. Pare de acompanhar um para liberar vaga.')
          return
        }
        setData((d) => ({ ...d, group: { ...d.group, status: on ? 'ativo' : 'inativo', monitoringEnabled: on, activatedAt: now?.activatedAt ?? d.group.activatedAt } }))
        toast.success(on ? 'Agora você acompanha este grupo.' : 'Você parou de acompanhar este grupo.')
      } catch (err) {
        toast.error(errText(err, on ? 'Não deu para acompanhar o grupo.' : 'Não deu para parar de acompanhar.'))
      }
    })

  const storeRoutines = (routines, entry, message) =>
    run(async () => {
      if (!(await store({ routines }, [entry], 'Não deu para salvar a rotina.'))) return false
      setSaved((s) => ({ ...s, routines }))
      toast.success(message)
      return true
    })
  const snapshot = () =>
    run(async () => {
      const copy = { id: crypto.randomUUID(), at: new Date().toISOString(), title: 'Cópia de segurança', governance: saved.rules.governance, statusRules: saved.rules.statusRules, settings: data.settings || null, routines: saved.routines, x1Automation: writeDirect(saved.direct, following) }
      const snapshots = [copy, ...saved.snapshots].slice(0, 20)
      if (!(await store({ snapshots }, [auditEntry('snapshot.create')], 'Não deu para criar a cópia.'))) return
      setSaved((s) => ({ ...s, snapshots }))
      toast.success('Cópia criada.')
    })
  const rollback = (copy) =>
    run(async () => {
      const back = {
        rules: { governance: readGovernance(copy.governance), statusRules: copy.statusRules ? readStatusRules(copy.statusRules) : saved.rules.statusRules },
        routines: copy.routines || saved.routines,
        direct: copy.x1Automation ? readDirect(copy.x1Automation) : saved.direct,
      }
      const patch = { governance: back.rules.governance, routines: back.routines, x1Automation: writeDirect(back.direct, following) }
      if (copy.statusRules) patch.statusRules = back.rules.statusRules
      if (copy.settings) patch.settings = copy.settings
      if (!(await store(patch, [auditEntry('snapshot.rollback')], 'Não deu para voltar a esta cópia.'))) return false
      setSaved((s) => ({ ...s, ...back }))
      setRules(back.rules)
      setDirect(back.direct)
      setChecked(false)
      toast.success('Regras de volta à cópia.')
      reload()
      return true
    })

  const seeInactive = () => {
    setFilter('inativos')
    goTab('participantes')
  }
  return (
    <Page
      title={group.name}
      contentClassName="flex flex-col [&>*]:shrink-0"
      back={leave}
      actions={
        <>
          {following ? null : <Button onClick={() => follow(true)} loading={busy} className="max-lg:hidden">Acompanhar</Button>}
          <Menu
            title={group.name}
            label="Opções do grupo"
            items={[
              { label: syncing ? 'Sincronizando' : 'Sincronizar mensagens', icon: RefreshCw, onSelect: sync, disabled: syncing || !following, hint: following ? undefined : 'Só em grupos que você acompanha' },
              { label: 'Tags do grupo', icon: Tags, onSelect: () => setTagsOpen(true) },
              following ? { label: 'Parar de acompanhar', icon: UserX, onSelect: () => follow(false), disabled: busy } : { label: 'Acompanhar', icon: UserCheck, onSelect: () => follow(true), disabled: busy },
            ]}
          />
        </>
      }
      tabs={<Tabs tabs={TABS.map((t) => (t.id === 'participantes' ? { ...t, count: members.length } : t))} active={tab} onChange={goTab} label="Partes do grupo" />}
    >
      {tab === 'resumo' ? <GroupSummary group={group} activity={data.activity} members={members} governance={saved.rules.governance} onSeeInactive={seeInactive} onSeeRules={() => goTab('config')} /> : null}
      {tab === 'participantes' ? (
        <Participants
          groupId={id}
          members={members}
          rule={saved.rules.statusRules}
          catalog={catalog}
          filter={filter}
          setFilter={setFilter}
          busy={busy}
          syncing={syncing}
          onSync={sync}
          onStatus={setStatus}
          onAddTags={(ids, tags) => changeTags(ids, tags, true)}
          onRemoveTags={(ids, tags) => changeTags(ids, tags, false)}
        />
      ) : null}
      {tab === 'mensagem' ? (
        <>
          <DirectMessages groupId={id} following={following} onFollow={() => follow(true)} followBusy={busy} direct={direct} setDirect={setDirect} errors={directErrors} dirty={directDirty} members={members} toast={toast} onTested={(kind, name) => note(`x1.test_${kind}`, name)} />
          <SaveBar dirty={directDirty} saving={saving} error={Object.keys(directErrors).length ? FIX_FIRST : saveError} onSave={saveDirect} onDiscard={() => { setDirect(saved.direct); setChecked(false); setSaveError('') }} />
        </>
      ) : null}
      {tab === 'config' ? (
        <>
          <GroupRules
            rules={rules}
            setRules={setRules}
            errors={rulesErrors}
            dirty={rulesDirty || directDirty}
            members={members}
            routines={saved.routines}
            snapshots={saved.snapshots}
            auditLog={saved.auditLog}
            busy={busy}
            onAddRoutine={(r) => storeRoutines([{ id: crypto.randomUUID(), ...r, enabled: true }, ...saved.routines], auditEntry('routine.add', r.description), 'Rotina criada.')}
            onToggleRoutine={(r) => storeRoutines(saved.routines.map((x) => (x.id === r.id ? { ...x, enabled: !x.enabled } : x)), auditEntry('routine.toggle', r.description), r.enabled ? 'Rotina pausada.' : 'Rotina ligada.')}
            onDeleteRoutine={(r) => storeRoutines(saved.routines.filter((x) => x.id !== r.id), auditEntry('routine.delete', r.description), 'Rotina excluída.')}
            onSnapshot={snapshot}
            onRollback={rollback}
          />
          <SaveBar dirty={rulesDirty} saving={saving} error={Object.keys(rulesErrors).length ? FIX_FIRST : saveError} onSave={saveRules} onDiscard={() => { setRules(saved.rules); setChecked(false); setSaveError('') }} />
        </>
      ) : null}
      {tagsOpen ? (
        <GroupTagsModal
          catalog={catalog}
          onClose={() => setTagsOpen(false)}
          onCreate={(t) => storeTags({ ...local, extras: [...local.extras, t] }, 'Tag criada.', 'tag.create', t)}
        />
      ) : null}
      {guard}
    </Page>
  )
}

const SAVE_FAILED = 'Não salvou.'
const FIX_FIRST = 'Falta corrigir um campo acima.'

export function GroupDetails() {
  const { id: raw } = useParams()
  return <GroupById key={raw} id={raw} />
}

function GroupById({ id }) {
  const navigate = useNavigate()
  const [gone, setGone] = useState(false)
  const one = useResource(() =>
    getGroupDetails(id)
      .then((r) => r.data)
      .catch((err) => {
        setGone(err?.response?.status === 404)
        throw err
      }),
  )
  if (one.data) return <Loaded id={id} data={one.data} setData={one.setData} reload={one.reload} />
  return (
    <Page title="Grupo" back={LIST}>
      {one.error && gone ? (
        <EmptyState title="Este grupo não está mais na sua lista." action={<Button onClick={() => navigate(LIST)}>Ver grupos</Button>} />
      ) : one.error && !one.loading ? (
        <ErrorState title="Não deu para carregar o grupo" onRetry={one.reload} />
      ) : (
        <ListSkeleton rows={8} />
      )}
    </Page>
  )
}

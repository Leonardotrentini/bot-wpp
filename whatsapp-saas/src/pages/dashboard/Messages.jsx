import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { Page } from '../../components/layout/Page.jsx'
import { AutomationsTabs } from '../../components/layout/AutomationsTabs.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { EmptyState } from '../../components/common/States.jsx'
import { SendEditor } from '../../components/automations/SendEditor.jsx'
import { SendHistory } from '../../components/automations/SendHistory.jsx'
import { SendProgress, SendsTab } from '../../components/automations/SendsTab.jsx'
import { NameModal, SequenceDetail, SequencesTab } from '../../components/automations/SequencesTab.jsx'
import { TemplateEditor } from '../../components/automations/TemplateEditor.jsx'
import { TemplatesTab } from '../../components/automations/TemplatesTab.jsx'
import { emptyMessage, emptySend, errText, hasMedia, messageOf, sendFormOf } from '../../components/automations/sendForm.js'
import { useResource } from '../../components/automations/useResource.js'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { isMonitoredGroup } from '../../lib/chatGroups.js'
import {
  createAutomation,
  createCadence,
  createTemplate,
  deleteAutomation,
  deleteCadence,
  deleteTemplate,
  getAutomation,
  getAutomations,
  getCadences,
  getGroups,
  getMembers,
  getMessageHistory,
  getSendJob,
  getTemplate,
  getTemplates,
  putAutomation,
  renameCadence,
  setCadenceAutomations,
  setCadenceStatus,
  updateAutomation,
} from '../../services/api.js'

const TABS = {
  automacoes: { id: 'grupos', to: '/dashboard/automations', action: 'Novo envio' },
  criar: { id: 'prontas', to: '/dashboard/automations/library', action: 'Nova mensagem' },
  cadencia: { id: 'sequencias', to: '/dashboard/automations/cadences', action: 'Nova sequência' },
}
const needsMedia = (x) => hasMedia(x) && !x.mediaBase64

/** Acompanha o envio que está saindo, perguntando ao servidor a cada 1,5 s. */
function useSendJob(onFinish) {
  const [job, setJob] = useState(null)
  const [stalled, setStalled] = useState(false)
  const finish = useRef(onFinish)
  useEffect(() => {
    finish.current = onFinish
  })
  const id = job?.id
  const running = Boolean(job) && job.status === 'running' && !stalled
  useEffect(() => {
    if (!running) return undefined
    let live = true
    let misses = 0
    let timer
    const tick = async () => {
      try {
        const { data } = await getSendJob(id)
        if (!live) return
        misses = 0
        setJob(data.job)
        if (data.job.status !== 'running') return finish.current(data.job)
      } catch {
        if (!live) return
        misses += 1
        if (misses >= 4) return setStalled(true)
      }
      timer = setTimeout(tick, 1500)
    }
    tick()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id, running])
  const over = Boolean(job) && job.status !== 'running'
  useEffect(() => {
    if (!over) return undefined
    const t = setTimeout(() => setJob(null), 8000)
    return () => clearTimeout(t)
  }, [over, id])
  return {
    job,
    stalled,
    start: (next) => {
      setStalled(false)
      setJob(next)
    },
    retry: () => setStalled(false),
  }
}

export function Messages({ defaultTab = 'automacoes' }) {
  const toast = useToast()
  const navigate = useNavigate()
  const phone = useMobileLayout()
  const [params, setParams] = useSearchParams()
  const tab = TABS[defaultTab] ? defaultTab : 'automacoes'

  const groups = useResource(() => getGroups().then((r) => (r.data.groups || []).filter(isMonitoredGroup)))
  const templates = useResource(() => getTemplates().then((r) => r.data.templates || []))
  const sends = useResource(() => getAutomations().then((r) => r.data.automations || []))
  const cadences = useResource(() => getCadences().then((r) => r.data.cadences || []))
  const recent = useResource(() => getMessageHistory({ limit: 5, offset: 0 }).then((r) => r.data))
  const failures = useResource(() => getMessageHistory({ limit: 100, offset: 0, status: 'falhou' }).then((r) => r.data.items || []))
  const members = useResource(() => getMembers({ activeGroupsOnly: true }).then((r) => r.data.members || []))

  const [editor, setEditor] = useState(null)
  const [naming, setNaming] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [busyId, setBusyId] = useState(null)

  const refreshHistory = () => {
    recent.reload()
    failures.reload()
  }
  const sending = useSendJob((job) => {
    refreshHistory()
    sends.reload()
    if (job.status !== 'done') toast.error('O envio parou. Veja no histórico o que saiu.')
  })

  // Trocou de aba pelo menu: fecha o editor que estava por cima.
  useEffect(() => setEditor(null), [tab])

  const uses = useMemo(() => {
    const map = {}
    for (const a of sends.data || []) if (a.templateId && a.status !== 'concluida') map[a.templateId] = (map[a.templateId] || 0) + 1
    return map
  }, [sends.data])

  /* ---------- envios ---------- */
  const openEditor = (next) => {
    setEditor(next)
    window.scrollTo(0, 0)
  }
  const newSend = (over) => openEditor({ kind: 'send', mode: 'new', initial: emptySend(over) })
  async function editSend(a) {
    let full = a
    if (!a.templateId && needsMedia(a)) {
      setBusyId(a.id)
      try {
        full = (await getAutomation(a.id)).data.automation || a
      } catch (err) {
        return toast.error(errText(err, 'Não deu para abrir este envio.'))
      } finally {
        setBusyId(null)
      }
    }
    openEditor({ kind: 'send', mode: 'edit', id: a.id, initial: sendFormOf(full) })
  }
  async function saveSend(payload) {
    if (editor.mode === 'edit') {
      await putAutomation(editor.id, payload)
      toast.success('Envio salvo.')
    } else {
      const { data } = await createAutomation(payload)
      if (data?.job?.id) sending.start(data.job)
      else toast.success(editor.cadence ? 'Envio adicionado à sequência.' : payload.frequency === 'now' ? 'Envio iniciado.' : 'Envio agendado.')
      if (payload.frequency === 'now') refreshHistory()
    }
    setEditor(null)
    sends.reload()
    if (tab === 'criar') navigate(TABS.automacoes.to)
  }
  async function toggleSend(a) {
    const status = a.status === 'pausada' ? 'ativa' : 'pausada'
    setBusyId(a.id)
    try {
      await updateAutomation(a.id, { status })
      await sends.reload()
      toast.success(status === 'ativa' ? 'Envio ligado.' : 'Envio pausado.')
    } catch (err) {
      toast.error(errText(err, status === 'ativa' ? 'Não deu para ligar o envio.' : 'Não deu para pausar o envio.'))
    } finally {
      setBusyId(null)
    }
  }

  /* ---------- mensagens prontas ---------- */
  async function fullTemplate(t) {
    if (!needsMedia(t)) return t
    setBusyId(t.id)
    try {
      return (await getTemplate(t.id)).data.template || t
    } finally {
      setBusyId(null)
    }
  }
  const newTemplate = () => openEditor({ kind: 'template', initial: { id: null, name: '', ...emptyMessage() } })
  async function editTemplate(t) {
    try {
      const full = await fullTemplate(t)
      openEditor({ kind: 'template', initial: { id: full.id, name: full.name, ...messageOf(full) } })
    } catch (err) {
      toast.error(errText(err, 'Não deu para abrir a mensagem.'))
    }
  }
  async function duplicateTemplate(t) {
    try {
      const f = await fullTemplate(t)
      await createTemplate({ name: `${f.name} (cópia)`, body: f.body, mediaType: f.mediaType, mediaBase64: f.mediaBase64, mediaMime: f.mediaMime, mediaName: f.mediaName, mentionsJson: f.mentionsJson, linkPreview: f.linkPreview })
      await templates.reload()
      toast.success('Mensagem duplicada.')
    } catch (err) {
      toast.error(errText(err, 'Não deu para duplicar.'))
    }
  }

  /* ---------- sequências ---------- */
  const seqId = tab === 'cadencia' ? params.get('s') : null
  const cadence = seqId ? (cadences.data || []).find((c) => c.id === seqId) : null
  const seqMissing = Boolean(seqId && cadences.data && !cadence)
  async function saveName(name) {
    if (naming.id) {
      await renameCadence(naming.id, name)
      cadences.setData((list) => (list || []).map((c) => (c.id === naming.id ? { ...c, name } : c)))
      toast.success('Nome salvo.')
    } else {
      const { data } = await createCadence(name)
      if (data?.cadence) {
        cadences.setData((list) => [data.cadence, ...(list || [])])
        navigate(`${TABS.cadencia.to}?s=${encodeURIComponent(data.cadence.id)}`)
      } else cadences.reload()
    }
    setNaming(null)
  }
  async function toggleSequence(c, on) {
    setBusyId(c.id)
    try {
      const { data } = await setCadenceStatus(c.id, on ? 'ativa' : 'pausada')
      if (data.automations) sends.setData(data.automations)
      if (data.cadence) cadences.setData((list) => (list || []).map((x) => (x.id === c.id ? { ...x, ...data.cadence } : x)))
      toast.success(on ? 'Sequência ligada.' : 'Sequência pausada.')
    } catch (err) {
      toast.error(errText(err, on ? 'Não deu para ligar a sequência.' : 'Não deu para pausar a sequência.'))
    } finally {
      setBusyId(null)
    }
  }
  const idsIn = (id) => (sends.data || []).filter((a) => a.cadenceId === id).map((a) => a.id)
  async function addExisting(ids) {
    const { data } = await setCadenceAutomations(cadence.id, [...new Set([...idsIn(cadence.id), ...ids])])
    sends.setData(data.automations || [])
    toast.success(ids.length === 1 ? 'Envio adicionado.' : 'Envios adicionados.')
  }
  async function detach(a) {
    setBusyId(a.id)
    try {
      const { data } = await setCadenceAutomations(cadence.id, idsIn(cadence.id).filter((id) => id !== a.id))
      sends.setData(data.automations || [])
      toast.success('Envio fora da sequência. Ele continua em "Sem sequência".')
    } catch (err) {
      toast.error(errText(err, 'Não deu para tirar da sequência.'))
    } finally {
      setBusyId(null)
    }
  }

  /* ---------- excluir ---------- */
  const REMOVE = {
    send: { title: 'Excluir envio?', message: 'Os próximos envios não saem mais.', call: deleteAutomation, done: 'Envio excluído.' },
    template: { title: 'Excluir mensagem?', message: 'A mensagem some daqui. Confira os envios que a usam antes.', call: deleteTemplate, done: 'Mensagem excluída.' },
    sequence: { title: 'Excluir sequência?', message: "A sequência some. Os envios dela continuam em 'Sem sequência'.", call: deleteCadence, done: 'Sequência excluída.' },
  }
  const removal = removing ? REMOVE[removing.kind] : null
  async function remove() {
    setDeleting(true)
    try {
      await removal.call(removing.item.id)
      toast.success(removal.done)
      // Sai da lista assim que o servidor confirma; a releitura vem depois.
      const without = (list) => list?.filter((x) => x.id !== removing.item.id)
      if (removing.kind === 'template') templates.setData(without)
      else if (removing.kind === 'send') sends.setData(without)
      if (removing.kind === 'template') templates.reload()
      else sends.reload()
      if (removing.kind === 'sequence') {
        cadences.setData((list) => (list || []).filter((c) => c.id !== removing.item.id))
        if (seqId === removing.item.id) navigate(TABS.cadencia.to, { replace: true })
      }
      setRemoving(null)
    } catch (err) {
      toast.error(errText(err, 'Não deu para excluir.'))
    } finally {
      setDeleting(false)
    }
  }

  const rowActions = {
    onEdit: editSend,
    onToggle: toggleSend,
    onDelete: (item) => setRemoving({ kind: 'send', item }),
    onSeeFailure: () => navigate(`${TABS.automacoes.to}?ver=historico&status=falhou`),
  }
  const overlays = (
    <>
      <NameModal
        open={Boolean(naming)}
        initial={naming?.name || ''}
        title={naming?.id ? 'Renomear sequência' : 'Nova sequência'}
        action={naming?.id ? 'Salvar' : 'Continuar'}
        onClose={() => setNaming(null)}
        onSave={saveName}
      />
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => (deleting ? null : setRemoving(null))}
        onConfirm={remove}
        loading={deleting}
        loadingLabel="Excluindo"
        title={removal?.title}
        message={removal ? <><b className="font-semibold text-ink">{removing.item.name}</b><br />{removal.message}</> : null}
        confirmLabel="Excluir"
      />
    </>
  )

  if (editor?.kind === 'send') {
    return <SendEditor initial={editor.initial} mode={editor.mode} cadence={editor.cadence} groups={groups} templates={templates} members={members.data || []} onSave={saveSend} onClose={() => setEditor(null)} />
  }
  if (editor?.kind === 'template') {
    return (
      <TemplateEditor
        initial={editor.initial}
        members={members.data || []}
        onClose={() => setEditor(null)}
        onSaved={() => {
          setEditor(null)
          templates.reload()
          toast.success('Mensagem salva.')
        }}
      />
    )
  }

  if (tab === 'automacoes' && params.get('ver') === 'historico') {
    return (
      <Page title="Histórico" back={TABS.automacoes.to}>
        <SendHistory groups={groups.data} status={params.get('status') || ''} />
      </Page>
    )
  }
  if (seqId) {
    const close = () => setParams({}, { replace: true })
    return (
      <Page
        title={cadence?.name || 'Sequência'}
        back={close}
        actions={
          cadence ? (
            <Menu
              label="Opções da sequência"
              title={cadence.name}
              items={[
                { label: 'Renomear', icon: Pencil, onSelect: () => setNaming(cadence) },
                { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setRemoving({ kind: 'sequence', item: cadence }) },
              ]}
            />
          ) : null
        }
      >
        {seqMissing ? (
          <EmptyState title="Esta sequência não existe mais" action={<Button variant="secondary" onClick={close}>Ver sequências</Button>} />
        ) : (
          <SequenceDetail
            cadence={cadence}
            cadences={cadences}
            sends={sends}
            failures={failures}
            busyId={busyId}
            rowActions={rowActions}
            onToggleAll={toggleSequence}
            onAddNew={() => openEditor({ kind: 'send', mode: 'new', cadence, initial: emptySend({ frequency: 'daily' }) })}
            onAddExisting={addExisting}
            onDetach={detach}
          />
        )}
        {overlays}
      </Page>
    )
  }

  const create = { automacoes: () => newSend(), criar: newTemplate, cadencia: () => setNaming({ id: null, name: '' }) }[tab]
  const label = TABS[tab].action
  return (
    <Page
      title="Automações"
      tabs={<AutomationsTabs active={TABS[tab].id} />}
      actions={phone ? <IconButton icon={Plus} label={label} onClick={create} /> : <Button onClick={create}><Plus size={18} strokeWidth={1.8} aria-hidden /> {label}</Button>}
    >
      {tab === 'automacoes' ? (
        <SendsTab
          sends={sends}
          cadences={cadences}
          recent={recent}
          failures={failures}
          busyId={busyId}
          job={<SendProgress job={sending.job} stalled={sending.stalled} onRetry={sending.retry} />}
          onNew={() => newSend()}
          onHistory={() => navigate(`${TABS.automacoes.to}?ver=historico`)}
          {...rowActions}
        />
      ) : tab === 'criar' ? (
        <TemplatesTab
          templates={templates}
          uses={uses}
          busyId={busyId}
          onNew={newTemplate}
          onEdit={editTemplate}
          onDuplicate={duplicateTemplate}
          onDelete={(item) => setRemoving({ kind: 'template', item })}
          onUse={(t) => newSend({ source: 'template', templateId: t.id })}
        />
      ) : (
        <SequencesTab
          cadences={cadences}
          sends={sends}
          failures={failures}
          busyId={busyId}
          onNew={create}
          onOpen={(c) => navigate(`${TABS.cadencia.to}?s=${encodeURIComponent(c.id)}`)}
          onToggleAll={toggleSequence}
          onRename={setNaming}
          onDelete={(item) => setRemoving({ kind: 'sequence', item })}
          rowActions={rowActions}
        />
      )}
      {overlays}
    </Page>
  )
}

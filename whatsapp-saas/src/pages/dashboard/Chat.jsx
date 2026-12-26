import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { MessageSquare } from 'lucide-react'
import { Button } from '../../components/common/Button.jsx'
import { ConfirmModal, Modal, Sheet } from '../../components/common/Modal.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { Textarea } from '../../components/common/Textarea.jsx'
import { AddCrmContactModal } from '../../components/crm/AddCrmContactModal.jsx'
import { ChatForwardModal } from '../../components/crm/ChatForwardModal.jsx'
import { ChatMessageActionSheet } from '../../components/crm/ChatMessageActionSheet.jsx'
import { ContactLeadActions } from '../../components/crm/ContactLeadActions.jsx'
import { AgentV2ChatPanel } from '../../components/crm/agentsV2/AgentV2ChatPanel.jsx'
import { EMPTY_FILTERS } from '../../components/dashboard/ChatConversationFilters.jsx'
import { ImportHistoryModal } from '../../components/dashboard/ChatSyncBar.jsx'
import { adsFeedback } from '../../components/chat/adsFeedback.js'
import { apiMessage } from '../../components/chat/chatHelpers.js'
import { Composer } from '../../components/chat/Composer.jsx'
import { ContactPanel } from '../../components/chat/ContactPanel.jsx'
import { ContactPicker } from '../../components/chat/ContactPicker.jsx'
import { ConversationList } from '../../components/chat/ConversationList.jsx'
import { bindStoreOwner, patchComposer, useOutbox } from '../../components/chat/conversationStore.js'
import { MessageList } from '../../components/chat/MessageList.jsx'
import { TagDialog } from '../../components/chat/TagDialog.jsx'
import { ThreadHeader } from '../../components/chat/ThreadHeader.jsx'
import { useAiPanel } from '../../components/chat/useAiPanel.js'
import { useCatalogs, useHistoryImport } from '../../components/chat/useCatalogs.js'
import { useInbox } from '../../components/chat/useInbox.js'
import { isMatch, pushMoment, useSender } from '../../components/chat/useSender.js'
import { useThread } from '../../components/chat/useThread.js'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useCrmAvatarAutoFetch } from '../../hooks/useCrmAvatarAutoFetch.js'
import { useMediaQuery, useMobileLayout } from '../../hooks/useMediaQuery.js'
import { SidePanel } from '../../components/groups/SidePanel.jsx'
import { markNavigated } from '../../hooks/useOverlay.js'
import { useVisualViewportHeight } from '../../hooks/useVisualViewport.js'
import { isGroupChatId } from '../../lib/chatGroups.js'
import { contactTitle } from '../../lib/contactDisplay.js'
import { contactHasTag, mergeCrmTagCatalog, tagNameKey } from '../../lib/crmTags.js'
import { onSocketEvent } from '../../services/socket.js'
import {
  addCrmContactTag,
  bulkDeleteCrmContacts,
  createCrmStage,
  createCrmTag,
  deleteCrmMessage,
  deleteCrmTag,
  editCrmMessage,
  forwardCrmMessage,
  patchCrmContact,
  patchCrmConversation,
  reassignCrmContact,
  refreshCrmContactAvatar,
  removeCrmContactTag,
  saveCrmContact,
  updateCrmTag,
} from '../../services/api.js'

const STATUS_DONE = { resolved: 'Conversa concluída.', archived: 'Conversa arquivada.', pending: 'Marcada como pendente.', open: 'Conversa reaberta.' }

/** Endereço antigo podia vir codificado duas vezes. */
function readId(raw) {
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** Os avisos sobem para cima da faixa da IA e do campo de escrever. */
const liftToasts = (el) => {
  if (!el) return undefined
  const root = document.documentElement.style
  const ro = new ResizeObserver(() => root.setProperty('--toast-lift', `${el.offsetHeight}px`))
  ro.observe(el)
  return () => {
    ro.disconnect()
    root.removeProperty('--toast-lift')
  }
}

export function Chat() {
  const toast = useToast()
  const { user, isOrgOwner } = useAuth()
  const userId = user?.id
  const { whatsapp } = useAttention()
  const phone = useMobileLayout()
  const navigate = useNavigate()
  const location = useLocation()
  const [params, setParams] = useSearchParams()
  const activeId = readId(params.get('c'))
  const group = isGroupChatId(activeId)
  const shellRef = useRef(null)

  // Antes de qualquer leitura: rascunhos de uma conta nunca aparecem na outra.
  useState(() => bindStoreOwner(userId))

  const [tab, setTab] = useState(() => (params.get('filtro') === 'esperando' ? 'waiting' : 'all'))
  const [query, setQuery] = useState('')
  const [filters, setFilters] = useState(() => ({ ...EMPTY_FILTERS, sellerUserId: (isOrgOwner && params.get('vendedor')) || '' }))
  const [archived, setArchived] = useState(false)
  const [selection, setSelection] = useState(null)
  const inbox = useInbox({ user, isOrgOwner, query, filters, archived })
  const { byId, upsert, patch, patchContact, patchAllContacts, remove, load, groups, members } = inbox
  const catalogs = useCatalogs(userId)
  const { stages, quadros, agents, tags, setTags, setStages } = catalogs
  const thread = useThread({ activeId, userId, inbox, toast })
  const { confirm, patchMessage, refresh, prefetch } = thread
  const { send, retry, discard } = useSender({ userId, thread, inbox })
  const waitingOut = useOutbox(activeId)
  // Grupo: a mensagem de verdade pode chegar antes de o balão provisório sair.
  const outbox = useMemo(
    () => waitingOut.filter((item) => item.status !== 'sent' || !thread.messages.some((m) => isMatch(item, m) && new Date(m.timestamp) - new Date(item.timestamp) > -60_000)),
    [waitingOut, thread.messages],
  )
  const online = !['off', 'needs_qr', 'unknown'].includes(whatsapp.state)
  const onImported = useCallback(() => load(), [load])
  const sync = useHistoryImport({ connected: online, toast, onFinished: onImported })
  useCrmAvatarAutoFetch(inbox.conversations, { enabled: online && inbox.status === 'ready' })

  const active = group ? groups.find((g) => g.id === activeId) || null : byId[activeId] || null
  const contact = group ? null : active?.contact || null
  const contactId = contact?.id

  const [dialog, setDialog] = useState(null)
  const floating = !useMediaQuery('(min-width: 1280px)') // sem largura para três colunas: os dados abrem por cima
  const [panelOpen, setPanelOpen] = useState(true) // coluna do computador
  const [sheetOpen, setSheetOpen] = useState(false) // folha do celular ou painel por cima
  const [freshSale, setFreshSale] = useState(null)
  // O ouro se enche uma vez por venda: voltar à conversa não repete.
  useEffect(() => {
    if (!freshSale) return undefined
    const t = setTimeout(() => setFreshSale(null), 1000)
    return () => clearTimeout(t)
  }, [freshSale])
  const [panelFocus, setPanelFocus] = useState(null)
  const [tagsOpen, setTagsOpen] = useState(false)
  const [busyTags, setBusyTags] = useState(() => new Set())
  const [addContact, setAddContact] = useState(null)
  const [importOpen, setImportOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [actionMessage, setActionMessage] = useState(null)
  const [forwarding, setForwarding] = useState(null)
  const [editing, setEditing] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [moving, setMoving] = useState(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  // ---------------------------------------------------------------- endereço

  const openConversation = useCallback(
    (id, { state } = {}) => {
      const next = new URLSearchParams(window.location.search)
      const had = next.has('c')
      next.set('c', id)
      // No celular a conversa entra no histórico: Voltar do aparelho volta para a lista.
      navigate({ search: `?${next}` }, phone && !had ? { state: { ...state, fromList: true } } : { replace: true, state: window.history.state?.usr })
    },
    [navigate, phone],
  )
  const closeConversation = useCallback(() => {
    if (location.state?.fromList) return navigate(-1)
    const next = new URLSearchParams(window.location.search)
    next.delete('c')
    navigate({ search: next.size ? `?${next}` : '' }, { replace: true })
  }, [navigate, location.state])

  // Trocou de conversa: o que estava aberto por cima era da outra.
  const [shownId, setShownId] = useState(activeId)
  if (shownId !== activeId) {
    setShownId(activeId)
    setSheetOpen(false)
    setPanelFocus(null)
    setTagsOpen(false)
    setActionMessage(null)
    setForwarding(null)
    setEditing(null)
    setDeleting(null)
    setMoving(null)
  }
  useEffect(() => {
    markNavigated()
  }, [activeId])

  const filtro = params.get('filtro')
  const acao = params.get('acao')
  const vendedor = params.get('vendedor')
  useEffect(() => {
    if (!filtro && !acao && !vendedor) return
    if (vendedor && isOrgOwner) {
      setTab('all')
      setQuery('')
      setFilters({ ...EMPTY_FILTERS, sellerUserId: vendedor })
      setArchived(false)
    }
    if (filtro === 'esperando') {
      setTab('waiting')
      setQuery('')
      setFilters(EMPTY_FILTERS)
      setArchived(false)
    }
    if (acao === 'lembrete') setPicking(true)
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('filtro')
        next.delete('acao')
        next.delete('vendedor')
        return next
      },
      { replace: true, state: window.history.state?.usr },
    )
  }, [filtro, acao, vendedor, isOrgOwner, setParams])

  // ---------------------------------------------------------------- celular: tela cheia e teclado

  const fullScreen = Boolean(phone && activeId)
  const { keyboardOpen } = useVisualViewportHeight(fullScreen, shellRef)
  useEffect(() => {
    if (!fullScreen) return undefined
    const { overflow, position, top, width } = document.body.style
    const y = window.scrollY || 0
    Object.assign(document.body.style, { overflow: 'hidden', position: 'fixed', top: `-${y}px`, width: '100%' })
    return () => {
      Object.assign(document.body.style, { overflow, position, top, width })
      window.scrollTo(0, y)
    }
  }, [fullScreen])

  // ---------------------------------------------------------------- conversa e contato

  const onContact = useCallback((next) => patchContact(next.id, (prev) => ({ ...prev, ...next })), [patchContact])
  const onConversation = useCallback((next) => patch(next.id, (prev) => ({ ...prev, ...next, contact: next.contact || prev.contact })), [patch])

  const updateConversation = useCallback(
    async (data, { id = activeId, fallback = 'Não deu para salvar a mudança.' } = {}) => {
      try {
        const res = await patchCrmConversation(id, data)
        if (res.data.conversation) onConversation(res.data.conversation)
        return true
      } catch (err) {
        toast.error(apiMessage(err, fallback))
        return false
      }
    },
    [activeId, onConversation, toast],
  )
  const setStage = useCallback((stageId) => updateConversation({ kanbanStageId: stageId || null }, { fallback: 'Não deu para mudar a etapa.' }), [updateConversation])

  /** Cria a etapa e já põe a conversa nela. Devolve o erro para o formulário, ou ''. */
  const createStage = useCallback(
    async (form) => {
      let stage
      try {
        stage = (await createCrmStage(form)).data.stage
      } catch (err) {
        return apiMessage(err, 'Não deu para criar a etapa.')
      }
      setStages((prev) => [...prev, stage])
      if (await setStage(stage.id)) toast.success(`Etapa ${stage.name} criada. A conversa já está nela.`)
      return ''
    },
    [setStage, setStages, toast],
  )

  const setStatus = useCallback(
    async (status) => {
      const id = activeId
      const before = active?.status || 'open'
      if (!(await updateConversation({ status }, { id }))) return
      window.dispatchEvent(new Event('vesto:attention'))
      toast.success(STATUS_DONE[status], {
        action: {
          label: 'Desfazer',
          onClick: async () => {
            if (await updateConversation({ status: before }, { id })) window.dispatchEvent(new Event('vesto:attention'))
          },
        },
      })
    },
    [active?.status, activeId, toast, updateConversation],
  )

  const saveName = useCallback(
    async (name) => {
      const { data } = await saveCrmContact(contactId, { name })
      if (data.contact) onContact(data.contact)
    },
    [contactId, onContact],
  )
  const saveNotes = useCallback(
    async (notes) => {
      const { data } = await patchCrmContact(contactId, { notes })
      if (data.contact) onContact(data.contact)
    },
    [contactId, onContact],
  )
  const onAiSent = useCallback(() => {
    refresh()
    load()
  }, [refresh, load])
  const ai = useAiPanel(group ? null : activeId, {
    conversation: active,
    onSent: onAiSent,
    onChangeStage: setStage,
    onPatch: updateConversation,
    onSwitched: (aiEnabled) => {
      patch(activeId, (prev) => ({ ...prev, aiEnabled }))
      load({ silent: true })
    },
  })

  const refreshAvatar = useCallback(
    async (id) => {
      try {
        const { data } = await refreshCrmContactAvatar(id)
        if (data.contact) onContact(data.contact)
        return data.avatarUrl || data.contact?.avatarUrl || null
      } catch {
        return null
      }
    },
    [onContact],
  )

  const reassign = async () => {
    setBusy(true)
    try {
      const { data } = await reassignCrmContact(contactId, { sellerUserId: moving.userId })
      const next = data.conversation
      const oldId = activeId
      toast.success(`Conversa passada para ${moving.name}.`)
      setMoving(null)
      if (!next) {
        closeConversation()
        remove((c) => c.id === oldId)
        return
      }
      upsert(next)
      if (next.id !== oldId) {
        openConversation(next.id)
        remove((c) => c.id === oldId)
      }
      load()
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para passar a conversa.'))
    } finally {
      setBusy(false)
    }
  }

  // ---------------------------------------------------------------- tags

  const showDetails = useCallback((text) => setDialog({ type: 'details', text }), [])
  const toggleTag = useCallback(
    async (tag) => {
      if (!contact || busyTags.has(tag.id)) return
      const has = contactHasTag(contact.tags, tag)
      const before = contact.tags || []
      const others = before.filter((t) => t.id !== tag.id && tagNameKey(t.name) !== tagNameKey(tag.name))
      const setContactTags = (list) => patchContact(contact.id, (c) => ({ ...c, tags: list }))
      setContactTags(has ? others : [...others, { id: tag.id, name: tag.name, color: tag.color }])
      setBusyTags((prev) => new Set(prev).add(tag.id))
      try {
        const { data } = has ? await removeCrmContactTag(contact.id, tag.id) : await addCrmContactTag(contact.id, tag.id)
        if (data.contact) onContact(data.contact)
        if (!has) adsFeedback(toast, data.metaTracking, { scope: contact.id, what: `A tag ${tag.name}`, onDetails: showDetails })
      } catch (err) {
        setContactTags(before)
        toast.error(apiMessage(err, 'Não deu para mudar a tag.'))
      } finally {
        setBusyTags((prev) => {
          const next = new Set(prev)
          next.delete(tag.id)
          return next
        })
      }
    },
    [contact, busyTags, patchContact, onContact, toast, showDetails],
  )
  const attempt = async (fn, fallback) => {
    try {
      await fn()
      return true
    } catch (err) {
      toast.error(apiMessage(err, fallback))
      return false
    }
  }
  const createTag = (form) =>
    attempt(async () => {
      const { data } = await createCrmTag(form)
      setTags((prev) => mergeCrmTagCatalog(prev, [data.tag]))
      await toggleTag(data.tag)
    }, 'Não deu para criar a tag.')
  const updateTag = (id, form) =>
    attempt(async () => {
      const { data } = await updateCrmTag(id, form)
      setTags((prev) => prev.map((t) => (t.id === id ? data.tag : t)).sort((a, b) => a.name.localeCompare(b.name)))
      patchAllContacts((c) => ({ ...c, tags: (c.tags || []).map((t) => (t.id === id ? data.tag : t)) }))
    }, 'Não deu para salvar a tag.')
  const deleteTag = (tag) =>
    attempt(async () => {
      await deleteCrmTag(tag.id)
      setTags((prev) => prev.filter((t) => t.id !== tag.id))
      patchAllContacts((c) => ({ ...c, tags: (c.tags || []).filter((t) => t.id !== tag.id) }))
      toast.success('Tag excluída.')
    }, 'Não deu para excluir a tag.')
  useEffect(() => onSocketEvent('crm:tag_meta', ({ contactId: id, metaTracking }) => adsFeedback(toast, metaTracking, { scope: id, what: 'A tag', onDetails: showDetails })), [toast, showDetails])

  // ---------------------------------------------------------------- mensagens

  const messageActions = useMemo(
    () => ({
      onReply: (m) => patchComposer(activeId, { replyTo: m }),
      onForward: setForwarding,
      onEdit: (m) => setEditing({ message: m, text: m.body || '' }),
      onDelete: setDeleting,
      onCopy: async (m) => {
        try {
          await navigator.clipboard.writeText(m.body)
          toast.success('Texto copiado.')
        } catch {
          toast.error('Não deu para copiar.')
        }
      },
    }),
    [activeId, toast],
  )
  const onRetry = useCallback(
    (m) => {
      if (m.local) return retry(activeId, m.id)
      // Falha gravada pelo servidor: manda o mesmo texto de novo; a antiga fica marcada, sem repetir o botão.
      patchMessage(activeId, m.id, { resent: true })
      send(activeId, { body: m.body || '' })
    },
    [activeId, retry, send, patchMessage],
  )
  const onDiscard = useCallback((m) => discard(activeId, m.id), [activeId, discard])

  const forward = async (ids) => {
    setBusy(true)
    try {
      const { data } = await forwardCrmMessage(activeId, forwarding.id, ids)
      const n = data.forwarded ?? ids.length
      toast.success(n === 1 ? 'Mensagem encaminhada.' : `Encaminhada para ${n} conversas.`)
      setForwarding(null)
      load()
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para encaminhar.'))
    } finally {
      setBusy(false)
    }
  }
  const saveEdit = async () => {
    const text = editing.text.trim()
    if (!text) return
    setBusy(true)
    try {
      const { data } = await editCrmMessage(activeId, editing.message.id, text)
      confirm(activeId, data.message || { ...editing.message, body: text, edited: true })
      if (data.conversation) onConversation(data.conversation)
      setEditing(null)
      toast.success('Mensagem editada.')
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para editar. O WhatsApp só aceita mudanças por pouco tempo.'))
    } finally {
      setBusy(false)
    }
  }
  const deleteMessage = async () => {
    setBusy(true)
    try {
      const { data } = await deleteCrmMessage(activeId, deleting.id)
      confirm(activeId, data.message || { ...deleting, deleted: true, body: '' })
      if (data.conversation) onConversation(data.conversation)
      setDeleting(null)
      toast.success('Mensagem apagada para todos.')
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para apagar. O WhatsApp só aceita por pouco tempo.'))
    } finally {
      setBusy(false)
    }
  }

  // ---------------------------------------------------------------- lista

  const deleteContacts = async () => {
    setBusy(true)
    try {
      const { data } = await bulkDeleteCrmContacts([...selection], { confirmPhrase: 'EXCLUIR' })
      const gone = new Set(data?.deletedIds || selection)
      setBulkOpen(false)
      setSelection(null)
      if (contactId && gone.has(contactId)) closeConversation()
      remove((c) => gone.has(c.contact?.id))
      const n = data?.deleted ?? gone.size
      toast.success(n === 1 ? 'Contato excluído.' : `${n} contatos excluídos.`)
    } catch (err) {
      toast.error(apiMessage(err, 'Não deu para excluir.'))
    } finally {
      setBusy(false)
    }
  }
  // A conversa aberta foi apagada ou passada para outra pessoa.
  useEffect(
    () =>
      onSocketEvent('crm:conversation_removed', ({ conversationId, contactId: gone }) => {
        if (conversationId === activeId || (gone && gone === contactId)) closeConversation()
        const left = gone || byId[conversationId]?.contact?.id
        setSelection((prev) => (left && prev?.has(left) ? new Set([...prev].filter((id) => id !== left)) : prev))
      }),
    [activeId, contactId, closeConversation, byId],
  )
  const closePicker = useCallback(() => setPicking(false), [])
  const pickForReminder = (c) => {
    setPicking(false)
    upsert(c, { list: false })
    setDialog({ type: 'reminder', contactId: c.contact.id })
  }
  const switchArchived = (on) => {
    setArchived(on)
    setTab('all')
    setQuery('')
    setFilters(EMPTY_FILTERS)
  }

  // Aviso "revisar sugestão": rola até ela.
  const wantedDraft = params.get('sdrDraft')
  const suggestionId = ai.suggestion?.id
  useEffect(() => {
    if (wantedDraft && suggestionId) document.getElementById(`sdr-draft-${wantedDraft}`)?.scrollIntoView({ block: 'center' })
  }, [wantedDraft, suggestionId])

  // ---------------------------------------------------------------- tela

  const dialogContact = dialog?.contactId ? Object.values(byId).find((c) => c.contact?.id === dialog.contactId)?.contact : contact
  const openDialog = useCallback((next) => {
    if (next) setSheetOpen(false)
    // Mantém o contato escolhido (lembrete pelo Ctrl K) nas janelas que abrem em seguida.
    setDialog((prev) => (next && prev?.contactId ? { contactId: prev.contactId, ...next } : next))
  }, [])
  const openPanel = (section) => {
    if (floating) setSheetOpen(true)
    else setPanelOpen(true)
    setPanelFocus(section ? { section, at: Date.now() } : null)
  }
  const sellerName = isOrgOwner && active?.userId && active.userId !== userId ? members.find((m) => m.userId === active.userId)?.name : null
  // O estado do WhatsApp é o da conta de quem está logado: conversa de outro vendedor usa o dele.
  const offline = ['off', 'needs_qr'].includes(whatsapp.state) && (group || !active?.userId || active.userId === userId)

  const details = contact ? (
    <ContactPanel
      key={contact.id}
      conversation={active}
      phone={phone}
      ai={ai}
      stages={stages}
      quadros={quadros}
      agents={agents}
      members={members}
      isOrgOwner={isOrgOwner}
      focus={panelFocus}
      busyTags={busyTags}
      onStage={setStage}
      onCreateStage={createStage}
      onContact={onContact}
      onSaveName={saveName}
      onSaveNotes={saveNotes}
      onTags={() => setTagsOpen(true)}
      onToggleTag={toggleTag}
      onAgent={(id) => updateConversation({ aiAgentId: id })}
      onReassign={(id) => setMoving(members.find((m) => m.userId === id) || null)}
      onDialog={openDialog}
      onRefreshAvatar={refreshAvatar}
    />
  ) : null
  const canWrite = active && thread.status !== 'denied' && thread.status !== 'error'

  return (
    <div className="flex min-h-0 w-full overflow-hidden" style={{ height: 'calc(100dvh - var(--top-h, 0px) - var(--bar-h, 0px))' }}>
      {fullScreen ? null : (
        <ConversationList
          inbox={inbox}
          activeId={activeId}
          tab={tab}
          onTab={setTab}
          query={query}
          onQuery={setQuery}
          filters={filters}
          onFilters={setFilters}
          archived={archived}
          onArchived={switchArchived}
          tags={tags}
          stages={catalogs.stageOptions}
          isOrgOwner={isOrgOwner}
          sync={sync}
          onOpen={openConversation}
          onPrefetch={prefetch}
          onRefreshAvatar={refreshAvatar}
          onAdd={(term) => setAddContact({ term })}
          onImport={() => setImportOpen(true)}
          onDelete={() => setBulkOpen(true)}
          selection={selection}
          onSelection={setSelection}
        />
      )}

      {activeId ? (
        <section
          ref={shellRef}
          aria-label="Conversa aberta"
          className={fullScreen ? 'fixed inset-x-0 top-0 z-[45] flex h-dvh flex-col overflow-hidden bg-bg' : 'flex min-w-0 flex-1 flex-col bg-bg'}
          style={fullScreen ? { paddingTop: 'var(--top-h, 0px)' } : undefined}
        >
          <ThreadHeader
            conversation={active}
            phone={phone}
            sellerName={sellerName}
            stages={stages}
            quadros={quadros}
            freshSale={freshSale && freshSale.id === contactId ? freshSale.at : null}
            panelOpen={floating ? sheetOpen : panelOpen}
            onBack={closeConversation}
            onPanel={() => (floating ? setSheetOpen(true) : setPanelOpen((v) => !v))}
            onDialog={openDialog}
            onStatus={setStatus}
            onStage={setStage}
            onCreateStage={createStage}
            onRefreshAvatar={refreshAvatar}
          />
          <MessageList
            key={activeId}
            thread={thread}
            outbox={outbox}
            contact={contact}
            group={group}
            phone={phone}
            keyboardOpen={keyboardOpen}
            showReceipts={user?.showReadReceipts !== false}
            actions={messageActions}
            onHold={setActionMessage}
            onRetry={onRetry}
            onDiscard={onDiscard}
            onBack={closeConversation}
          />
          {canWrite ? (
            <div ref={liftToasts} data-selection-bar className="flex shrink-0 flex-col gap-2.5 px-5 pb-[18px] pt-1 max-lg:gap-2 max-lg:px-2 max-lg:pb-2">
              {group ? null : (
                <div className="empty:hidden max-lg:px-1.5">
                  <AgentV2ChatPanel key={activeId} ai={ai} onShowDetails={() => openPanel('ai')} />
                </div>
              )}
              <Composer
                key={activeId}
                conversationId={activeId}
                contact={contact}
                group={group}
                phone={phone}
                offline={offline}
                keyboardOpen={keyboardOpen}
                quickReplies={catalogs.quickReplies}
                onQuickRepliesChange={catalogs.setQuickReplies}
                toast={toast}
                onSend={send}
                onSale={group ? null : () => openDialog({ type: 'sale' })}
                onReminder={group ? null : () => openDialog({ type: 'reminder' })}
                onTag={group ? null : () => setTagsOpen(true)}
                onNote={group ? null : () => openPanel('notes')}
              />
            </div>
          ) : null}
        </section>
      ) : phone ? null : (
        <section aria-label="Nenhuma conversa aberta" className="grid min-w-0 flex-1 place-items-center">
          <div className="text-center">
            <MessageSquare size={24} strokeWidth={1.6} className="mx-auto mb-3 text-ink3" aria-hidden />
            <p className="text-sm text-ink2">Escolha uma conversa para começar.</p>
          </div>
        </section>
      )}

      {!floating && activeId && panelOpen && !group && thread.status !== 'denied' ? (
        <aside aria-label="Dados do contato" className="vg-scrollbar w-72 shrink-0 overflow-y-auto border-l border-line px-5 py-1">
          {details || <ListSkeleton rows={5} avatar={false} />}
        </aside>
      ) : null}
      {phone ? (
        <Sheet isOpen={sheetOpen && Boolean(details)} onClose={() => setSheetOpen(false)}>
          {details}
        </Sheet>
      ) : floating && sheetOpen && details ? (
        <SidePanel title="Dados do contato" className="max-w-[340px]" onClose={() => setSheetOpen(false)}>
          {details}
        </SidePanel>
      ) : null}

      <ContactLeadActions contact={dialogContact} dialog={dialog} onDialog={openDialog} onContact={onContact} onConversation={onConversation} onSaved={(kind) => (kind === 'reminder' ? pushMoment() : setFreshSale({ id: dialogContact?.id, at: Date.now() }))} />
      <TagDialog open={tagsOpen} onClose={() => setTagsOpen(false)} contact={contact} tags={tags} busyIds={busyTags} onToggle={toggleTag} onCreate={createTag} onUpdate={updateTag} onDelete={deleteTag} />
      <ContactPicker open={picking} title="Lembrete para quem?" conversations={inbox.conversations} onClose={closePicker} onPick={pickForReminder} />
      <AddCrmContactModal
        key={addContact ? `novo-${addContact.term}` : 'novo'}
        isOpen={Boolean(addContact)}
        onClose={() => setAddContact(null)}
        members={members}
        showSellerSelect={isOrgOwner}
        initialTerm={addContact?.term}
        onCreated={(data) => {
          setAddContact(null)
          if (!data?.conversation) return
          upsert(data.conversation)
          openConversation(data.conversation.id)
        }}
      />
      <ImportHistoryModal isOpen={importOpen} onClose={() => setImportOpen(false)} onStart={sync.start} starting={sync.starting} job={sync.job} />
      <ChatMessageActionSheet open={Boolean(actionMessage)} message={actionMessage} onClose={() => setActionMessage(null)} {...messageActions} />
      <ChatForwardModal open={Boolean(forwarding)} conversations={inbox.conversations} onClose={() => setForwarding(null)} onConfirm={forward} forwarding={busy} />
      <Modal
        isOpen={Boolean(editing)}
        onClose={() => setEditing(null)}
        dismissible={!busy}
        title="Editar mensagem"
        size="sm"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setEditing(null)}>
              Cancelar
            </Button>
            <Button loading={busy} disabled={!editing?.text.trim() || editing.text.trim() === editing.message.body} onClick={saveEdit}>
              {busy ? 'Salvando' : 'Salvar'}
            </Button>
          </>
        }
      >
        <Textarea aria-label="Texto da mensagem" rows={4} value={editing?.text || ''} onChange={(e) => setEditing((prev) => ({ ...prev, text: e.target.value }))} data-autofocus />
        <p className="mt-2 text-xs text-ink3">O cliente vê que a mensagem foi editada.</p>
      </Modal>
      <ConfirmModal isOpen={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={deleteMessage} loading={busy} loadingLabel="Apagando" title="Apagar mensagem" message="A mensagem some para você e para o cliente." confirmLabel="Apagar para todos" />
      <ConfirmModal
        isOpen={Boolean(moving)}
        onClose={() => setMoving(null)}
        onConfirm={reassign}
        loading={busy}
        loadingLabel="Passando"
        variant="primary"
        title={`Passar para ${moving?.name}`}
        message={`A conversa com ${contactTitle(contact)} sai da lista atual e vai para a de ${moving?.name}.`}
        confirmLabel={`Passar para ${moving?.name}`}
      />
      <ConfirmModal
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        onConfirm={deleteContacts}
        loading={busy}
        loadingLabel="Excluindo"
        requireTypedPhrase="EXCLUIR"
        title={selection?.size === 1 ? 'Excluir contato' : `Excluir ${selection?.size || 0} contatos`}
        message="As conversas, vendas, orçamentos e lembretes vão junto. Isso não tem volta. Para só tirar da lista, use Arquivar."
        confirmLabel="Excluir"
      />
    </div>
  )
}

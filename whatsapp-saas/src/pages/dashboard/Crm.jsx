import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  Kanban,
  Loader2,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Tag as TagIcon,
  Trash2,
  Unplug,
  AlertTriangle,
  Upload,
  X,
  Zap,
  Smartphone,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  CalendarClock,
  LayoutGrid,
} from 'lucide-react'
import { MessageDeliveryIcon } from '../../components/crm/MessageDeliveryIcon.jsx'
import { Button } from '../../components/common/Button.jsx'
import { Card } from '../../components/common/Card.jsx'
import { Badge } from '../../components/common/Badge.jsx'
import { Modal, ConfirmModal } from '../../components/common/Modal.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Select } from '../../components/common/Select.jsx'
import { Toggle } from '../../components/common/Toggle.jsx'
import { Spinner } from '../../components/common/Spinner.jsx'
import { UserAvatar } from '../../components/common/UserAvatar.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { QuickReplyFormModal } from '../../components/crm/QuickReplyFormModal.jsx'
import { FlowActionsEditor } from '../../components/crm/FlowActionsEditor.jsx'
import { FlowPreview } from '../../components/crm/FlowPreview.jsx'
import { FlowTester } from '../../components/crm/FlowTester.jsx'
import { AgentEditorModal } from '../../components/crm/AgentEditorModal.jsx'
import { AgentTestBench } from '../../components/crm/AgentPlayground.jsx'
import { SdrSystemCard } from '../../components/crm/SdrSystemPanel.jsx'
import { AgentsV2Panel } from '../../components/crm/agentsV2/AgentsV2Panel.jsx'
import {
  useQuadros,
  QuadrosBar,
  QuadrosManagerModal,
  NovoQuadroModal,
  BoardStagePicker,
  stageBoardId,
  boardStageLabel,
} from '../../components/crm/Quadros.jsx'
import { describeAgentAudience } from '../../lib/agentPromptTemplates.js'
import { buildQuickReplyPayload, QUICK_REPLY_MEDIA_LABELS } from '../../lib/quickReplyMedia.js'
import { contactTitle, contactSubtitle, resolveContactPhone, formatPhoneBr, mergeIncomingConversation } from '../../lib/contactDisplay.js'
import { useCrmAvatarAutoFetch } from '../../hooks/useCrmAvatarAutoFetch.js'
import {
  buildNoReplyTriggerPatch,
  formatNoReplyDelay,
  getNoReplyDelayUi,
  MAX_NO_REPLY_MINUTES,
} from '../../lib/flowNoReplyDelay.js'
import {
  flowMessageHasContent,
  stripFlowActionForSave,
  emptyFlowMessageMedia,
  FLOW_MEDIA_LABELS,
  buildFlowApiPayload,
  normalizeFlowCooldown,
  DEFAULT_FLOW_COOLDOWN_HOURS,
} from '../../lib/flowMedia.js'
import { FlowExtraTriggerRow } from '../../components/crm/FlowExtraTriggerRow.jsx'
import {
  hydrateFlowForEditor,
  emptyExtraTrigger,
  formatFlowTriggerSummary,
  flowExtraTriggersValid,
  PRIMARY_TRIGGER_LABELS,
} from '../../lib/flowTriggers.js'
import { onSocketEvent, onSocketReconnect } from '../../services/socket.js'

const KANBAN_POLL_MS = 25000
import { useAuth } from '../../contexts/AuthContext.jsx'
import { isConversationInScope } from '../../lib/crmConversationScope.js'
import { contactHasTag, mergeCrmTagCatalog } from '../../lib/crmTags.js'
import { getCrmBootstrapCache, setCrmBootstrapCache } from '../../lib/crmBootstrapCache.js'
import {
  CRM_CONVERSATIONS_LIST_PARAMS,
  getBestCachedConversationsList,
  mirrorConversationsListCache,
} from '../../lib/conversationsListCache.js'
import {
  getCrmConversations,
  patchCrmConversation,
  patchCrmContact,
  addCrmContactTag,
  removeCrmContactTag,
  getCrmTags,
  createCrmTag,
  updateCrmTag,
  deleteCrmTag,
  getCrmStages,
  createCrmStage,
  updateCrmStage,
  reorderCrmStages,
  deleteCrmStage,
  getCrmWhatsappLabels,
  syncCrmWhatsappLabels,
  getCrmQuickReplies,
  createCrmQuickReply,
  updateCrmQuickReply,
  deleteCrmQuickReply,
  getCrmFlows,
  createCrmFlow,
  updateCrmFlow,
  toggleCrmFlow,
  deleteCrmFlow,
  importCrmPack,
  getCrmAgents,
  createCrmAgent,
  updateCrmAgent,
  deleteCrmAgent,
  getCrmAiSettings,
  saveCrmAiSettings,
  deleteCrmAiSettings,
  fetchOrgMembers,
  getWhatsAppStatus,
  refreshCrmContactAvatar,
  bulkDeleteCrmContacts,
  getCrmScheduledMessages,
  cancelCrmScheduledMessage,
  cancelCrmScheduledBatch,
} from '../../services/api.js'

const TABS = [
  { id: 'kanban', label: 'Kanban' },
  { id: 'flows', label: 'Fluxos' },
  { id: 'agents', label: 'Agentes IA' },
  { id: 'claude-scheduled', label: 'Agendados pelo Claude' },
]

const SCHEDULED_STATUS_LABEL = {
  pending: 'Pendente',
  sent: 'Enviada',
  failed: 'Falhou',
  canceled: 'Cancelada',
}

function readCrmInitialState(userId) {
  const boot = getCrmBootstrapCache(userId)
  const conversations = getBestCachedConversationsList(CRM_CONVERSATIONS_LIST_PARAMS, userId) || []
  const stages = boot?.stages || []
  const hasCachedKanban = conversations.length > 0 || stages.length > 0
  return {
    conversations,
    stages,
    tags: boot?.tags || [],
    quickReplies: boot?.quickReplies || [],
    agents: boot?.agents || [],
    aiConfigured: boot?.aiStatusLoaded ? Boolean(boot.aiConfigured) : false,
    aiKeyLast4: boot?.aiStatusLoaded ? boot.aiKeyLast4 || null : null,
    waConnected: boot?.waConnected ?? true,
    waSyncStale: Boolean(boot?.waSyncStale),
    loading: !hasCachedKanban,
  }
}

function CrmSettingsToolBtn({ title, label, onClick, children }) {
  return (
    <Button size="sm" variant="ghost" onClick={onClick} title={title}>
      {children}
      <span>{label}</span>
    </Button>
  )
}

function CrmTabHeader({
  tab,
  onChange,
  onOpenSettings,
  refreshing,
  onImportPack,
  packImporting,
  showImportPack = false,
  showSellerFilter,
  sellerFilter,
  onSellerFilterChange,
  members,
  onOpenQuadros = null,
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-800 pb-2">
      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => onChange(t.id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
              tab === t.id
                ? 'border border-accent-500/30 bg-accent-500/15 text-accent-400'
                : 'text-stone-400 hover:bg-white/5 hover:text-stone-100'
            }`}
          >
            {t.label}
          </button>
        ))}
        {refreshing ? (
          <span className="inline-flex items-center gap-1.5 text-xs text-stone-500">
            <Loader2 className="h-3 w-3 animate-spin" />
            Atualizando…
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {showSellerFilter ? (
          <div className="w-full min-w-0 sm:w-48">
            <Select
              value={sellerFilter || ''}
              onChange={(e) => onSellerFilterChange?.(e.target.value)}
              aria-label="Filtrar Kanban por vendedor"
              menuClassName="max-h-56"
            >
              <option value="">Vendedor: todos</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name || m.email}
                  {m.role === 'OWNER' ? ' (dono)' : ''}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {showImportPack ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={packImporting}
            onClick={onImportPack}
            title="Importar pack JSON (tags, estágios e fluxos)"
          >
            {packImporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            Importar pack
          </Button>
        ) : null}
        <CrmSettingsToolBtn title="Gerenciar tags do CRM" label="Tags" onClick={() => onOpenSettings('tags')}>
          <TagIcon className="h-4 w-4" />
        </CrmSettingsToolBtn>
        <CrmSettingsToolBtn
          title="Gerenciar estágios do Kanban"
          label="Estágios"
          onClick={() => onOpenSettings('stages')}
        >
          <Kanban className="h-4 w-4" />
        </CrmSettingsToolBtn>
        {onOpenQuadros ? (
          <CrmSettingsToolBtn title="Criar e gerenciar os quadros (Kanbans) da empresa" label="Quadros" onClick={onOpenQuadros}>
            <LayoutGrid className="h-4 w-4" />
          </CrmSettingsToolBtn>
        ) : null}
        <CrmSettingsToolBtn
          title="Etiquetas do WhatsApp Business (celular)"
          label="Etiquetas WhatsApp"
          onClick={() => onOpenSettings('whatsappLabels')}
        >
          <Smartphone className="h-4 w-4" />
        </CrmSettingsToolBtn>
        <CrmSettingsToolBtn
          title="Gerenciar atalhos de mensagem"
          label="Atalhos"
          onClick={() => onOpenSettings('quickReplies')}
        >
          <MessageSquare className="h-4 w-4" />
        </CrmSettingsToolBtn>
      </div>
    </div>
  )
}

function timeAgo(iso) {
  if (!iso) return ''
  const diff = Date.now() - new Date(iso).getTime()
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'agora'
  if (min < 60) return `${min}min`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

// ============================================================ KANBAN

function KanbanActionBtn({ title, onClick, children, active }) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`rounded-lg p-1.5 transition ${
        active
          ? 'bg-accent-500/20 text-accent-300'
          : 'text-stone-500 hover:bg-brand-800 hover:text-stone-200'
      }`}
    >
      {children}
    </button>
  )
}

function attendantInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
}

function KanbanAttendantBadge({ attendant }) {
  if (!attendant) return null
  const label = attendant.name || attendant.email || 'Atendente'
  const src = attendant.avatarUrl || attendant.avatar || null
  return (
    <span
      title={`Atendendo: ${label}`}
      className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center overflow-hidden rounded-full border-2 border-brand-900 bg-accent-500/90 text-[8px] font-bold leading-none text-brand-950 shadow-sm ring-1 ring-brand-950/40"
    >
      {src ? (
        <img src={src} alt="" className="h-full w-full object-cover" />
      ) : (
        <span aria-hidden>{attendantInitials(label)}</span>
      )}
    </span>
  )
}

function KanbanCard({
  conversation: c,
  dragId,
  onDragStart,
  onDragEnd,
  onOpenChat,
  onEdit,
  onTags,
  onRefreshAvatar,
  attendant,
  selectable,
  selected,
  onToggleSelect,
  showReadReceipts = true,
}) {
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      className={`rounded-xl border border-brand-700/70 bg-brand-900/90 shadow-sm transition hover:border-accent-500/30 ${
        dragId === c.id ? 'opacity-40' : ''
      } ${selected ? 'ring-1 ring-accent-500/40' : ''}`}
    >
      <div className="cursor-grab p-3 active:cursor-grabbing">
        <div className="flex items-start gap-2.5">
          {selectable ? (
            <input
              type="checkbox"
              checked={Boolean(selected)}
              onChange={() => onToggleSelect?.(c.contact?.id)}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="vg-checkbox mt-1 shrink-0"
              aria-label={`Selecionar ${contactTitle(c.contact)}`}
            />
          ) : null}
          <div className="relative shrink-0">
            <UserAvatar
              name={contactTitle(c.contact)}
              src={c.contact?.avatarUrl}
              size="sm"
              contactId={c.contact?.id}
              onRefreshAvatar={onRefreshAvatar}
            />
            <KanbanAttendantBadge attendant={attendant} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-stone-100">{contactTitle(c.contact)}</p>
            <p className="truncate text-[11px] text-stone-500">
              {contactSubtitle(c.contact) ||
                (resolveContactPhone(c.contact) ? formatPhoneBr(resolveContactPhone(c.contact)) : c.remoteJid?.split('@')[0])}
            </p>
          </div>
          {c.aiEnabled && <Bot className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" title="IA ativa" />}
        </div>
        <div className="mt-2 flex items-center gap-1.5 text-xs text-stone-400">
          {showReadReceipts && c.lastMessageFromMe && (
            <MessageDeliveryIcon status="sent" className="shrink-0" />
          )}
          <p className="line-clamp-2 min-w-0 flex-1 leading-snug">{c.lastMessagePreview || '—'}</p>
        </div>
        {(c.contact?.tags || []).length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {(c.contact?.tags || []).slice(0, 3).map((t) => (
              <span
                key={t.id}
                className="rounded-full px-1.5 py-px text-[9px] font-semibold"
                style={{ backgroundColor: `${t.color}26`, color: t.color }}
              >
                {t.name}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between border-t border-brand-700/50 px-2 py-1.5">
        <div className="flex items-center gap-0.5">
          <KanbanActionBtn title="Abrir conversa" onClick={() => onOpenChat(c)}>
            <MessageSquare className="h-3.5 w-3.5" />
          </KanbanActionBtn>
          <KanbanActionBtn title="Etiquetas" onClick={() => onTags(c)}>
            <TagIcon className="h-3.5 w-3.5" />
          </KanbanActionBtn>
          <KanbanActionBtn title="Editar contato" onClick={() => onEdit(c)}>
            <Pencil className="h-3.5 w-3.5" />
          </KanbanActionBtn>
        </div>
        <div className="flex items-center gap-1.5">
          {c.unreadCount > 0 && (
            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-500 px-1 text-[10px] font-bold text-brand-950">
              {c.unreadCount}
            </span>
          )}
          <span className="text-[10px] text-stone-500">{timeAgo(c.lastMessageAt)}</span>
        </div>
      </div>
    </div>
  )
}

function KanbanColumn({ stage, stageId, cards, dragId, overStage, columnProps, renderCard }) {
  return (
    <div className="flex h-full w-[min(100%,300px)] shrink-0 flex-col" {...columnProps(stageId)}>
      <div className="mb-2 flex shrink-0 items-center gap-2 px-1">
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{ backgroundColor: stage?.color || '#64748b' }}
        />
        <p className="truncate text-sm font-semibold text-stone-200">{stage?.name || 'Sem estágio'}</p>
        <span className="ml-auto rounded-full bg-brand-800 px-2 py-0.5 text-[11px] font-medium text-stone-400">
          {cards.length}
        </span>
      </div>
      <div
        className={`min-h-0 flex-1 space-y-2 overflow-y-auto vg-scrollbar rounded-xl p-1.5 transition ${
          overStage === stageId ? 'bg-accent-500/10 outline-dashed outline-1 outline-accent-500/40' : 'bg-brand-950/40'
        }`}
      >
        {cards.map(renderCard)}
        {cards.length === 0 && (
          <p className="px-2 py-8 text-center text-xs text-stone-600">Arraste conversas para cá</p>
        )}
      </div>
    </div>
  )
}

function KanbanQuickEditModal({ conversation, stages, open, onClose, onSaved, quadros = null }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [status, setStatus] = useState('open')
  const [stageId, setStageId] = useState('')
  const [stageTouched, setStageTouched] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!conversation) return
    setName(conversation.contact?.name || '')
    setNotes(conversation.contact?.notes || '')
    setStatus(conversation.status || 'open')
    setStageId(conversation.kanbanStageId || '')
    setStageTouched(false)
  }, [conversation])

  const save = async () => {
    if (!conversation) return
    setSaving(true)
    try {
      const contactRes = await patchCrmContact(conversation.contact.id, {
        name: name.trim() || null,
        notes: notes.trim() || null,
      })
      const convoPayload = { status }
      // Só manda estágio se o usuário alterou o select — evita gravar snapshot velho
      // (ex.: etiqueta WA já moveu o card enquanto o modal estava aberto).
      if (stageTouched) convoPayload.kanbanStageId = stageId || null
      const convoRes = await patchCrmConversation(conversation.id, convoPayload)
      onSaved({
        ...convoRes.data.conversation,
        contact: contactRes.data.contact || {
          ...conversation.contact,
          name: name.trim() || conversation.contact?.name,
          notes: notes.trim() || '',
        },
      })
      onClose()
      toast.success('Contato atualizado.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao salvar.')
    } finally {
      setSaving(false)
    }
  }

  if (!open || !conversation) return null

  return (
    <Modal isOpen={open} onClose={onClose} title="Editar contato">
      <div className="space-y-3">
        <Input label="Nome" value={name} onChange={(e) => setName(e.target.value)} />
        <div>
          <label className="mb-1 block text-xs text-stone-400">Notas</label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60"
          />
        </div>
        <Select label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">Aberta</option>
          <option value="pending">Pendente</option>
          <option value="resolved">Resolvida</option>
          <option value="archived">Arquivada</option>
        </Select>
        {quadros ? (
          // Quadros ligados: "Mover para outro quadro" = escolher quadro + etapa (histórico igual ao de hoje).
          <BoardStagePicker
            quadros={quadros}
            stages={stages}
            value={stageId}
            onChange={(v) => {
              setStageTouched(true)
              setStageId(v)
            }}
          />
        ) : (
          <Select
            label="Estágio"
            value={stageId}
            onChange={(e) => {
              setStageTouched(true)
              setStageId(e.target.value)
            }}
          >
            <option value="">Sem estágio</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={save} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

function KanbanTagModal({ conversation, tags, open, onClose, onSaved }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)

  const contactTags = conversation?.contact?.tags || []
  const hasTag = (tag) => contactHasTag(contactTags, tag)

  const toggle = async (tag) => {
    if (!conversation?.contact?.id) return
    setBusy(tag.id)
    try {
      const { data } = hasTag(tag)
        ? await removeCrmContactTag(conversation.contact.id, tag.id)
        : await addCrmContactTag(conversation.contact.id, tag.id)
      if (data.contact) {
        onSaved({ ...conversation, contact: data.contact })
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao atualizar tag.')
    } finally {
      setBusy(null)
    }
  }

  if (!open || !conversation) return null

  return (
    <Modal isOpen={open} onClose={onClose} title={`Etiquetas — ${conversation.contact?.name}`}>
      <div className="space-y-2">
        {tags.length === 0 ? (
          <p className="text-sm text-stone-500">Nenhuma tag criada. Use o botão de tags no topo do CRM.</p>
        ) : (
          tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              disabled={busy === tag.id}
              onClick={() => toggle(tag)}
              className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-sm transition ${
                hasTag(tag)
                  ? 'border-accent-500/40 bg-accent-500/10 text-stone-100'
                  : 'border-brand-700 bg-brand-900/60 text-stone-300 hover:border-brand-600'
              }`}
            >
              <span className="h-3 w-3 rounded-full" style={{ backgroundColor: tag.color }} />
              <span className="flex-1">{tag.name}</span>
              {busy === tag.id ? <Loader2 className="h-4 w-4 animate-spin" /> : hasTag(tag) ? '✓' : null}
            </button>
          ))
        )}
      </div>
    </Modal>
  )
}

function KanbanBoard({
  stages,
  conversations,
  onMove,
  onOpenChat,
  onEdit,
  onTags,
  onRefreshAvatar,
  attendantByUserId,
  selectedContactIds,
  onToggleSelect,
  showReadReceipts = true,
  hideUnstaged = false,
}) {
  const [dragId, setDragId] = useState(null)
  const [overStage, setOverStage] = useState(null)
  const [canScrollLeft, setCanScrollLeft] = useState(false)
  const [canScrollRight, setCanScrollRight] = useState(false)
  const scrollRef = useRef(null)

  const byStage = useMemo(() => {
    const map = new Map()
    for (const s of stages) map.set(s.id, [])
    const unstaged = []
    for (const c of conversations) {
      if (c.kanbanStageId && map.has(c.kanbanStageId)) map.get(c.kanbanStageId).push(c)
      else unstaged.push(c)
    }
    return { map, unstaged }
  }, [stages, conversations])

  const updateScrollHints = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setCanScrollLeft(el.scrollLeft > 4)
    setCanScrollRight(max > 4 && el.scrollLeft < max - 4)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    updateScrollHints()
    const onScroll = () => updateScrollHints()
    el.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateScrollHints) : null
    ro?.observe(el)
    window.addEventListener('resize', updateScrollHints)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      window.removeEventListener('resize', updateScrollHints)
    }
  }, [updateScrollHints, stages, byStage.unstaged.length])

  const scrollByColumns = (dir) => {
    const el = scrollRef.current
    if (!el) return
    el.scrollBy({ left: dir * Math.min(320, el.clientWidth * 0.7), behavior: 'smooth' })
  }

  const renderCard = (c) => (
    <KanbanCard
      key={c.id}
      conversation={c}
      dragId={dragId}
      attendant={c.userId ? attendantByUserId?.[c.userId] || null : null}
      selectable={Boolean(c.contact?.id)}
      selected={c.contact?.id ? selectedContactIds?.has(c.contact.id) : false}
      onToggleSelect={onToggleSelect}
      onDragStart={(e) => {
        setDragId(c.id)
        e.dataTransfer.effectAllowed = 'move'
      }}
      onDragEnd={() => {
        setDragId(null)
        setOverStage(null)
      }}
      onOpenChat={onOpenChat}
      onEdit={onEdit}
      onTags={onTags}
      onRefreshAvatar={onRefreshAvatar}
      showReadReceipts={showReadReceipts}
    />
  )

  const columnProps = (stageId) => ({
    onDragOver: (e) => {
      e.preventDefault()
      setOverStage(stageId)
    },
    onDragLeave: () => setOverStage((s) => (s === stageId ? null : s)),
    onDrop: (e) => {
      e.preventDefault()
      if (dragId) onMove(dragId, stageId)
      setDragId(null)
      setOverStage(null)
    },
  })

  return (
    <div className="relative">
      {(canScrollLeft || canScrollRight) && (
        <div className="mb-2 flex items-center justify-end gap-2">
          {canScrollRight && (
            <span className="mr-auto text-xs text-stone-500">
              Há mais estágios à direita →
            </span>
          )}
          <button
            type="button"
            aria-label="Rolar Kanban para a esquerda"
            disabled={!canScrollLeft}
            onClick={() => scrollByColumns(-1)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-brand-700 bg-brand-900 text-stone-300 transition hover:border-accent-500/50 hover:text-accent-300 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="Rolar Kanban para a direita"
            disabled={!canScrollRight}
            onClick={() => scrollByColumns(1)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-brand-700 bg-brand-900 text-stone-300 transition hover:border-accent-500/50 hover:text-accent-300 disabled:cursor-not-allowed disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="relative">
        {canScrollLeft && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 bg-gradient-to-r from-brand-950 via-brand-950/80 to-transparent"
          />
        )}
        {canScrollRight && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 z-10 w-14 bg-gradient-to-l from-brand-950 via-brand-950/85 to-transparent"
          />
        )}

        <div
          ref={scrollRef}
          className="flex h-[calc(100vh-13rem)] min-h-[420px] gap-3 overflow-x-scroll vg-scrollbar-board pb-1"
        >
          {byStage.unstaged.length > 0 && !hideUnstaged && (
            <KanbanColumn
              stage={{ name: 'Sem estágio', color: '#64748b' }}
              stageId="__none__"
              cards={byStage.unstaged}
              dragId={dragId}
              overStage={overStage}
              columnProps={columnProps}
              renderCard={renderCard}
            />
          )}
          {stages.map((stage) => (
            <KanbanColumn
              key={stage.id}
              stage={stage}
              stageId={stage.id}
              cards={byStage.map.get(stage.id) || []}
              dragId={dragId}
              overStage={overStage}
              columnProps={columnProps}
              renderCard={renderCard}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

// ============================================================ FLUXOS

const TRIGGER_LABELS = PRIMARY_TRIGGER_LABELS

const ACTION_LABELS = {
  send_message: 'Enviar mensagem',
  add_tag: 'Adicionar tag',
  remove_tag: 'Remover tag',
  move_stage: 'Mover no Kanban',
  assign_ai: 'Ativar IA',
  set_status: 'Mudar status',
  stop_flows: 'STOP — parar automações',
}

const EMPTY_FLOW = {
  name: '',
  enabled: false,
  trigger: { type: 'new_conversation' },
  conditions: [],
  extraTriggers: [],
  actions: [{ type: 'send_message', body: '', bodyVariants: [], ...emptyFlowMessageMedia() }],
  cooldownPerContactHours: DEFAULT_FLOW_COOLDOWN_HOURS,
  quietHours: null,
  cancelIfHumanReplies: true,
}

function normalizeKeywordChip(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function KeywordChipsInput({ keywords = [], onChange }) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef(null)

  function commitDraft(raw = draft) {
    const parts = String(raw)
      .split(/[,;\n]+/)
      .map(normalizeKeywordChip)
      .filter(Boolean)
    if (!parts.length) {
      setDraft('')
      return
    }
    const existing = new Set((keywords || []).map(normalizeKeywordChip))
    const next = [...(keywords || [])]
    for (const part of parts) {
      if (!existing.has(part)) {
        existing.add(part)
        next.push(part)
      }
    }
    onChange(next)
    setDraft('')
  }

  function removeKeyword(index) {
    onChange((keywords || []).filter((_, i) => i !== index))
  }

  function onKeyDown(e) {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault()
      commitDraft(draft)
      return
    }
    if (e.key === 'Backspace' && !draft && (keywords || []).length) {
      e.preventDefault()
      removeKeyword(keywords.length - 1)
    }
  }

  return (
    <div className="mt-2 space-y-2">
      <p className="text-sm font-medium text-stone-300">Palavras-chave</p>
      <div
        className="flex min-h-[46px] cursor-text flex-wrap items-center gap-1.5 rounded-xl border border-brand-700 bg-brand-900/50 px-2.5 py-2 focus-within:border-accent-500/60 focus-within:ring-2 focus-within:ring-accent-500/20"
        onClick={() => inputRef.current?.focus()}
      >
        {(keywords || []).map((kw, i) => (
          <span
            key={`${kw}-${i}`}
            className="inline-flex items-center gap-1 rounded-full border border-accent-500/30 bg-accent-500/15 px-2.5 py-0.5 text-xs text-accent-200"
          >
            {kw}
            <button
              type="button"
              className="rounded p-0.5 text-accent-300/70 hover:bg-white/10 hover:text-red-300"
              aria-label={`Remover ${kw}`}
              onClick={(e) => {
                e.stopPropagation()
                removeKeyword(i)
              }}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={() => {
            if (draft.trim()) commitDraft()
          }}
          placeholder={(keywords || []).length ? 'Outra palavra…' : 'Digite e pressione Enter'}
          className="min-w-[140px] flex-1 bg-transparent px-1 py-0.5 text-sm text-stone-100 placeholder:text-stone-500 outline-none"
        />
      </div>
      <p className="text-[11px] leading-relaxed text-stone-500">
        Pressione <span className="text-stone-300">Enter</span> ou <span className="text-stone-300">vírgula</span> para
        salvar cada palavra. Maiúsculas/minúsculas não importam: basta cadastrar{' '}
        <span className="text-stone-300">preço</span> — também dispara com Preço, PREÇO, etc.
      </p>
    </div>
  )
}

function FlowModal({ isOpen, onClose, initial, tags, stages, agents, conversations, waConnected, onSave, saving }) {
  const toast = useToast()
  const [flow, setFlow] = useState(EMPTY_FLOW)

  useEffect(() => {
    if (isOpen) {
      setFlow(
        initial
          ? {
              ...hydrateFlowForEditor(initial),
              cooldownPerContactHours: normalizeFlowCooldown(initial.cooldownPerContactHours),
              quietHours: initial.quietHours?.enabled
                ? {
                    enabled: true,
                    start: initial.quietHours.start || '22:00',
                    end: initial.quietHours.end || '08:00',
                  }
                : null,
              cancelIfHumanReplies: initial.cancelIfHumanReplies !== false,
            }
          : {
              ...EMPTY_FLOW,
              actions: [{ type: 'send_message', body: '', bodyVariants: [], ...emptyFlowMessageMedia() }],
            },
      )
    }
  }, [isOpen, initial])

  const setTrigger = (patch) => setFlow((f) => ({ ...f, trigger: { ...f.trigger, ...patch } }))

  const setExtraTriggers = (next) =>
    setFlow((f) => ({
      ...f,
      extraTriggers: typeof next === 'function' ? next(f.extraTriggers || []) : next,
    }))

  const addExtraTrigger = () => {
    setExtraTriggers((prev) => [...(prev || []), emptyExtraTrigger('has_tag')])
  }

  const updateExtraTrigger = (index, data) => {
    setExtraTriggers((prev) =>
      prev.map((t, i) => {
        if (i !== index) return t
        if (data.type && data.type !== t.type) return { ...data }
        return { ...t, ...data }
      }),
    )
  }

  const removeExtraTrigger = (index) => {
    setExtraTriggers((prev) => prev.filter((_, i) => i !== index))
  }

  const valid =
    flow.name.trim() &&
    flow.actions.length > 0 &&
    (flow.trigger.type !== 'keyword' || (flow.trigger.keywords || []).length > 0) &&
    (flow.trigger.type !== 'tag_added' || Boolean(flow.trigger.tagId)) &&
    flowExtraTriggersValid(flow.extraTriggers || []) &&
    flow.actions.every((a) => {
      if (a.type === 'send_message') return flowMessageHasContent(a)
      if (a.type === 'add_tag' || a.type === 'remove_tag') return a.tagId
      if (a.type === 'move_stage') return a.stageId
      if (a.type === 'set_status') return a.value
      return true
    })

  const toggleContactReplyTag = (tagId) => {
    const id = String(tagId)
    const current = Array.isArray(flow.trigger.tagIds) ? flow.trigger.tagIds : []
    const next = current.includes(id) ? current.filter((t) => t !== id) : [...current, id]
    setTrigger({ tagIds: next })
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={initial ? 'Editar fluxo' : 'Novo fluxo'}
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button onClick={() => onSave(flow)} disabled={!valid || saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Salvar fluxo
          </Button>
        </>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[1fr,minmax(260px,320px)]">
        <div className="max-h-[min(70vh,640px)] space-y-4 overflow-y-auto pr-1">
        <Input
          label="Nome do fluxo"
          value={flow.name}
          onChange={(e) => setFlow((f) => ({ ...f, name: e.target.value }))}
          placeholder="Ex.: Boas-vindas automáticas"
        />

        <div>
          <p className="mb-1.5 text-sm font-medium text-stone-300">Quando (gatilho)</p>
          <Select value={flow.trigger.type} onChange={(e) => setFlow((f) => ({ ...f, trigger: { type: e.target.value } }))}>
            <option value="new_conversation">Nova conversa iniciada</option>
            <option value="keyword">Contato envia palavra-chave</option>
            <option value="no_reply">Contato sem responder há um tempo</option>
            <option value="stage_change">Card movido no Kanban</option>
            <option value="tag_added">Quando a tag é adicionada</option>
            <option value="contact_reply">Quando o contato responde</option>
          </Select>
          {flow.trigger.type === 'keyword' && (
            <KeywordChipsInput
              keywords={flow.trigger.keywords || []}
              onChange={(keywords) => setTrigger({ keywords })}
            />
          )}
          {flow.trigger.type === 'no_reply' && (() => {
            const delay = getNoReplyDelayUi(flow.trigger)
            const max = delay.unit === 'minutes' ? MAX_NO_REPLY_MINUTES : 720
            return (
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <div className="min-w-[120px] flex-1">
                  <Input
                    label="Tempo sem resposta"
                    type="number"
                    min={1}
                    max={max}
                    value={delay.value}
                    onChange={(e) => {
                      const n = Math.max(1, Number(e.target.value) || 1)
                      setTrigger(buildNoReplyTriggerPatch(n, delay.unit))
                    }}
                  />
                </div>
                <div className="w-36">
                  <p className="mb-1.5 text-sm font-medium text-stone-300">Unidade</p>
                  <Select
                    value={delay.unit}
                    onChange={(e) => {
                      const unit = e.target.value === 'minutes' ? 'minutes' : 'hours'
                      const n = Math.max(1, Number(delay.value) || 1)
                      setTrigger(buildNoReplyTriggerPatch(n, unit))
                    }}
                  >
                    <option value="minutes">Minutos</option>
                    <option value="hours">Horas</option>
                  </Select>
                </div>
                <p className="w-full text-[11px] text-stone-500">
                  Ex.: 30 minutos ou 24 horas após a última mensagem sua sem resposta do contato.
                </p>
                <label className="mt-2 flex w-full cursor-pointer items-start gap-2 rounded-xl border border-brand-700/60 bg-brand-950/30 px-3 py-2">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={flow.trigger.onlyAfterFlowCreated !== false}
                    onChange={(e) => setTrigger({ onlyAfterFlowCreated: e.target.checked })}
                  />
                  <span className="text-xs text-stone-300">
                    Só em conversas criadas depois que o fluxo foi ativado
                    <span className="mt-0.5 block text-[11px] text-stone-500">
                      Ligado = não varre histórico antigo. Cada vez que você liga o fluxo, a contagem recomeça desse momento.
                    </span>
                  </span>
                </label>
              </div>
            )
          })()}
          {flow.trigger.type === 'stage_change' && (
            <div className="mt-2">
              <p className="mb-1.5 text-sm font-medium text-stone-300">Para o estágio</p>
              <Select
                value={flow.trigger.stageId || ''}
                onChange={(e) => setTrigger({ stageId: e.target.value || null })}
              >
                <option value="">Qualquer estágio</option>
                <option value="__none__">Sem estágio</option>
                {stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1.5 text-[11px] text-stone-500">
                “Sem estágio” é a coluna dos cards que ainda não estão em nenhum estágio do Kanban.
              </p>
              <p className="mt-2 rounded-xl border border-brand-700/60 bg-brand-950/30 px-3 py-2 text-[11px] text-stone-400">
                Só dispara quando o card <span className="text-stone-200">entra</span> no estágio{' '}
                <span className="text-stone-200">depois que o fluxo estiver ativo</span>. Ativar não envia para quem já
                está nele.
              </p>
            </div>
          )}
          {flow.trigger.type === 'tag_added' && (
            <div className="mt-2">
              <p className="mb-1.5 text-sm font-medium text-stone-300">Qual tag</p>
              <Select value={flow.trigger.tagId || ''} onChange={(e) => setTrigger({ tagId: e.target.value || '' })}>
                <option value="">Selecione a tag…</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
              <p className="mt-1.5 text-[11px] text-stone-500">
                Dispara quando essa tag é adicionada ao contato (manual, outro fluxo, orçamento/compra).
              </p>
            </div>
          )}
          {flow.trigger.type === 'contact_reply' && (
            <div className="mt-2 space-y-2">
              <p className="mb-1.5 text-sm font-medium text-stone-300">Somente se o contato tiver a(s) tag(s)</p>
              <div className="max-h-40 space-y-1.5 overflow-y-auto rounded-xl border border-brand-700/70 bg-brand-950/40 p-2">
                {tags.length === 0 ? (
                  <p className="px-1 py-2 text-xs text-stone-500">Crie tags no CRM para filtrar (opcional).</p>
                ) : (
                  tags.map((t) => {
                    const checked = (flow.trigger.tagIds || []).includes(t.id)
                    return (
                      <label
                        key={t.id}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-stone-200 hover:bg-white/5"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleContactReplyTag(t.id)}
                          className="h-3.5 w-3.5 rounded border-brand-600 bg-brand-900 text-accent-500 focus:ring-accent-500/40"
                        />
                        <span className="truncate">{t.name}</span>
                      </label>
                    )
                  })
                )}
              </div>
              <p className="text-[11px] text-stone-500">
                Opcional. Sem tags = qualquer resposta do lead (conversa já existente). Com tags = dispara se tiver
                qualquer uma delas. Combine com “Estágio do Kanban é” nos gatilhos adicionais se quiser.
              </p>
              <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-brand-700/60 bg-brand-950/30 px-3 py-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={flow.trigger.firstReplyOnly === true}
                  onChange={(e) => setTrigger({ firstReplyOnly: e.target.checked })}
                />
                <span className="text-xs text-stone-300">
                  Somente na primeira resposta do lead nesta conversa
                  <span className="mt-0.5 block text-[11px] text-stone-500">
                    Ignora respostas seguintes do mesmo contato nesta conversa.
                  </span>
                </span>
              </label>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-brand-800/80 bg-brand-950/30 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-stone-300">Gatilhos adicionais</p>
              <p className="text-[11px] text-stone-500">Combine com o gatilho principal (todos devem ser verdadeiros).</p>
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={addExtraTrigger}>
              <Plus className="h-3.5 w-3.5" />
              Adicionar
            </Button>
          </div>
          {(flow.extraTriggers || []).length === 0 ? (
            <p className="text-xs text-stone-500">
              Ex.: <span className="text-stone-400">Sem resposta há 4h</span> +{' '}
              <span className="text-stone-400">Contém a tag RECEBEU LINK</span>
            </p>
          ) : (
            <div className="space-y-2">
              {(flow.extraTriggers || []).map((extra, index) => (
                <FlowExtraTriggerRow
                  key={`extra-${index}`}
                  extra={extra}
                  index={index}
                  primaryType={flow.trigger.type}
                  tags={tags}
                  stages={stages}
                  KeywordChipsInput={KeywordChipsInput}
                  onChange={updateExtraTrigger}
                  onRemove={removeExtraTrigger}
                />
              ))}
            </div>
          )}
        </div>

        <FlowActionsEditor
          actions={flow.actions}
          tags={tags}
          stages={stages}
          agents={agents}
          onChange={(actions) => setFlow((f) => ({ ...f, actions }))}
          onError={(msg) => toast.error(msg)}
        />

        <div>
          <Input
            label="Cooldown por contato (horas)"
            type="number"
            min={0}
            max={720}
            value={flow.cooldownPerContactHours}
            onChange={(e) =>
              setFlow((f) => ({
                ...f,
                cooldownPerContactHours: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0),
              }))
            }
            onBlur={() =>
              setFlow((f) => ({
                ...f,
                cooldownPerContactHours: normalizeFlowCooldown(f.cooldownPerContactHours),
              }))
            }
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-stone-500">
            Use <span className="text-stone-400">0</span> para desligar o cooldown por contato. Padrão recomendado:{' '}
            <span className="text-stone-400">{DEFAULT_FLOW_COOLDOWN_HOURS}h</span> — evita que o mesmo contato receba
            este fluxo repetido em sequência.
          </p>
        </div>

        <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-brand-700/60 bg-brand-950/30 px-3 py-2">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={flow.cancelIfHumanReplies !== false}
            onChange={(e) => setFlow((f) => ({ ...f, cancelIfHumanReplies: e.target.checked }))}
          />
          <span className="text-xs text-stone-300">
            Cancelar se um humano responder antes
            <span className="mt-0.5 block text-[11px] text-stone-500">
              Cancela mensagens ainda em “Aguardar…” se alguém enviar pelo CRM ou pelo WhatsApp. Também cancela se o
              card sair do estágio/tag que era condição do gatilho.
            </span>
          </span>
        </label>

        <div className="rounded-xl border border-brand-700/60 bg-brand-950/30 p-3">
          <label className="flex cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={flow.quietHours?.enabled === true}
              onChange={(e) =>
                setFlow((f) => ({
                  ...f,
                  quietHours: e.target.checked
                    ? { enabled: true, start: f.quietHours?.start || '22:00', end: f.quietHours?.end || '08:00' }
                    : null,
                }))
              }
            />
            <span className="text-xs text-stone-300">
              Horário silencioso
              <span className="mt-0.5 block text-[11px] text-stone-500">
                Mensagens que cairiam neste intervalo ficam na fila e saem no fim (fuso America/Sao_Paulo).
              </span>
            </span>
          </label>
          {flow.quietHours?.enabled === true && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="w-28">
                <Input
                  label="Início"
                  type="time"
                  value={flow.quietHours.start || '22:00'}
                  onChange={(e) =>
                    setFlow((f) => ({
                      ...f,
                      quietHours: { ...(f.quietHours || { enabled: true }), enabled: true, start: e.target.value },
                    }))
                  }
                />
              </div>
              <div className="w-28">
                <Input
                  label="Fim"
                  type="time"
                  value={flow.quietHours.end || '08:00'}
                  onChange={(e) =>
                    setFlow((f) => ({
                      ...f,
                      quietHours: { ...(f.quietHours || { enabled: true }), enabled: true, end: e.target.value },
                    }))
                  }
                />
              </div>
            </div>
          )}
        </div>
        </div>

        <div className="space-y-4 lg:sticky lg:top-0 lg:self-start">
          <div className="rounded-xl border border-brand-700/60 bg-brand-950/50 px-3 py-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Resumo do gatilho</p>
            <p className="mt-1 text-sm leading-snug text-stone-200">
              {formatFlowTriggerSummary(flow, tags, stages, { formatNoReplyDelay })}
            </p>
          </div>
          <FlowPreview flow={flow} tags={tags} stages={stages} agents={agents} />
          <FlowTester
            flow={flow}
            flowId={initial?.id}
            conversations={conversations}
            waConnected={waConnected}
            testDraft
          />
        </div>
      </div>
    </Modal>
  )
}

function FlowTestModal({ isOpen, onClose, flow, tags, stages, agents, conversations, waConnected }) {
  if (!flow) return null
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Testar: ${flow.name}`} size="md">
      <div className="space-y-4">
        <FlowPreview flow={flow} tags={tags} stages={stages} agents={agents} compact />
        <FlowTester
          flow={flow}
          flowId={flow.id}
          conversations={conversations}
          waConnected={waConnected}
        />
      </div>
    </Modal>
  )
}

// ============================================================ AGENTES — ver AgentEditorModal.jsx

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

// ============================================================ CONFIGURAÇÕES

function CrmSettingsPanels({
  tags,
  setTags,
  stages: allStages,
  setStages,
  quickReplies,
  setQuickReplies,
  openPanel,
  onClosePanel,
  quadrosCtx = null,
}) {
  const toast = useToast()
  const { user } = useAuth()
  // Quadros ligados: a tela Estágios configura as etapas de UM quadro (escolhido no topo do modal).
  const [panelBoardId, setPanelBoardId] = useState('')
  // Ao abrir Estágios, começa no quadro aberto no Kanban.
  useEffect(() => {
    if (openPanel === 'stages') setPanelBoardId('')
  }, [openPanel])
  const panelBoard = quadrosCtx
    ? quadrosCtx.ativos.find((q) => q.id === panelBoardId) || quadrosCtx.selected || quadrosCtx.padrao
    : null
  // Vendedor num quadro da empresa: etapas definidas pelo dono (só leitura aqui).
  const stagesReadOnly = Boolean(panelBoard && !panelBoard.padrao && panelBoard.daEmpresa && !quadrosCtx?.podeGerenciar)
  const stages = useMemo(
    () => (panelBoard ? allStages.filter((st) => stageBoardId(st, quadrosCtx?.padrao?.id) === panelBoard.id) : allStages),
    [allStages, panelBoard, quadrosCtx?.padrao?.id],
  )
  const [tagName, setTagName] = useState('')
  const [tagColor, setTagColor] = useState('#22c55e')
  const [stageName, setStageName] = useState('')
  const [stageColor, setStageColor] = useState('#64748b')
  const [qrModal, setQrModal] = useState(false)
  const [qrEditing, setQrEditing] = useState(null)
  const [qrSaving, setQrSaving] = useState(false)
  const [tagModal, setTagModal] = useState(false)
  const [tagEditing, setTagEditing] = useState(null)
  const [tagForm, setTagForm] = useState({ name: '', color: '#22c55e' })
  const [tagSaving, setTagSaving] = useState(false)
  const [stageModal, setStageModal] = useState(false)
  const [stageEditing, setStageEditing] = useState(null)
  const [stageForm, setStageForm] = useState({ name: '', color: '#64748b' })
  const [stageSaving, setStageSaving] = useState(false)
  const [dragStageId, setDragStageId] = useState(null)
  const [dragOverStageId, setDragOverStageId] = useState(null)
  const [reorderingStages, setReorderingStages] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null) // { kind, id, label }
  const [waLabelsStatus, setWaLabelsStatus] = useState(null)
  const [waLabelsLoading, setWaLabelsLoading] = useState(false)
  const [waLabelsSyncing, setWaLabelsSyncing] = useState(false)

  const loadWhatsappLabels = useCallback(async () => {
    setWaLabelsLoading(true)
    try {
      const { data } = await getCrmWhatsappLabels()
      setWaLabelsStatus(data)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao carregar etiquetas do WhatsApp.')
    } finally {
      setWaLabelsLoading(false)
    }
  }, [toast])

  useEffect(() => {
    if (openPanel !== 'whatsappLabels') return
    loadWhatsappLabels()
  }, [openPanel, loadWhatsappLabels])

  const syncWhatsappLabels = async () => {
    setWaLabelsSyncing(true)
    try {
      const { data } = await syncCrmWhatsappLabels()
      setWaLabelsStatus((prev) => ({
        ...(prev || {}),
        connection: data.connection || prev?.connection,
        linkedCount: data.linked?.length ?? prev?.linkedCount,
        pendingCount: data.missing?.length ?? prev?.pendingCount,
      }))
      await loadWhatsappLabels()
      toast.success(data.message || 'Etiquetas sincronizadas.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao sincronizar etiquetas.')
    } finally {
      setWaLabelsSyncing(false)
    }
  }

  const addTag = async () => {
    if (!tagName.trim()) return
    try {
      const { data } = await createCrmTag({ name: tagName.trim(), color: tagColor })
      setTags((prev) => mergeCrmTagCatalog(prev, [data.tag]))
      setTagName('')
      toast.success('Tag criada.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao criar tag.')
    }
  }

  const addStage = async () => {
    if (!stageName.trim()) return
    try {
      const { data } = await createCrmStage(
        panelBoard ? { name: stageName.trim(), color: stageColor, quadroId: panelBoard.id } : { name: stageName.trim(), color: stageColor },
      )
      setStages((prev) => [...prev, data.stage])
      if (panelBoard) quadrosCtx?.reload?.()
      setStageName('')
      toast.success('Estágio criado.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao criar estágio.')
    }
  }

  const moveStageBefore = async (fromId, toId) => {
    if (!fromId || !toId || fromId === toId || reorderingStages) return
    const prev = stages
    const fromIdx = prev.findIndex((s) => s.id === fromId)
    const toIdx = prev.findIndex((s) => s.id === toId)
    if (fromIdx < 0 || toIdx < 0) return
    const next = [...prev]
    const [item] = next.splice(fromIdx, 1)
    next.splice(toIdx, 0, item)
    // Com quadros, `stages` é só o quadro do painel: reordena dentro dele e mantém os outros quadros.
    const merge = (boardList) => {
      if (!panelBoard) return boardList
      const ids = new Set(boardList.map((x) => x.id))
      const byId = new Map(allStages.map((x) => [x.id, x]))
      return [...allStages.filter((x) => !ids.has(x.id)), ...boardList.map((x, i) => ({ ...byId.get(x.id), ...x, sortOrder: i }))]
    }
    const allPrev = allStages
    setStages(merge(next))
    setReorderingStages(true)
    try {
      const { data } = await reorderCrmStages(next.map((s) => s.id))
      const ordered = panelBoard ? merge(next) : data?.stages || next
      setStages(ordered)
      setCrmBootstrapCache({ stages: ordered }, user?.id)
    } catch (err) {
      setStages(panelBoard ? allPrev : prev)
      toast.error(err?.response?.data?.message || 'Falha ao reordenar estágios.')
    } finally {
      setReorderingStages(false)
    }
  }

  const openEditTag = (tag) => {
    setTagEditing(tag)
    setTagForm({ name: tag.name, color: tag.color || '#22c55e' })
    setTagModal(true)
  }

  const saveTagEdit = async () => {
    if (!tagEditing || !tagForm.name.trim()) return
    setTagSaving(true)
    try {
      const { data } = await updateCrmTag(tagEditing.id, {
        name: tagForm.name.trim(),
        color: tagForm.color,
      })
      setTags((prev) =>
        prev.map((t) => (t.id === tagEditing.id ? data.tag : t)).sort((a, b) => a.name.localeCompare(b.name)),
      )
      setTagModal(false)
      toast.success('Tag atualizada.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao atualizar tag.')
    } finally {
      setTagSaving(false)
    }
  }

  const openEditStage = (stage) => {
    setStageEditing(stage)
    setStageForm({ name: stage.name, color: stage.color || '#64748b' })
    setStageModal(true)
  }

  const saveStageEdit = async () => {
    if (!stageEditing || !stageForm.name.trim()) return
    setStageSaving(true)
    try {
      const { data } = await updateCrmStage(stageEditing.id, {
        name: stageForm.name.trim(),
        color: stageForm.color,
      })
      setStages((prev) => prev.map((s) => (s.id === stageEditing.id ? { ...s, ...data.stage } : s)))
      setStageModal(false)
      toast.success('Estágio atualizado.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao atualizar estágio.')
    } finally {
      setStageSaving(false)
    }
  }

  const saveQr = async (form) => {
    const payload = buildQuickReplyPayload(form)
    setQrSaving(true)
    try {
      let nextList
      if (qrEditing) {
        const { data } = await updateCrmQuickReply(qrEditing.id, payload)
        nextList = quickReplies.map((q) => (q.id === qrEditing.id ? data.quickReply : q))
      } else {
        const { data } = await createCrmQuickReply(payload)
        nextList = [...quickReplies, data.quickReply].sort((a, b) => a.shortcut.localeCompare(b.shortcut))
      }
      setQuickReplies(nextList)
      setCrmBootstrapCache({ quickReplies: nextList }, user?.id)
      setQrModal(false)
      toast.success('Atalho salvo.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao salvar atalho.')
    } finally {
      setQrSaving(false)
    }
  }

  const runDelete = async () => {
    const target = confirmDelete
    if (!target) return
    try {
      if (target.kind === 'tag') {
        await deleteCrmTag(target.id)
        setTags((prev) => prev.filter((t) => t.id !== target.id))
      } else if (target.kind === 'stage') {
        await deleteCrmStage(target.id)
        setStages((prev) => prev.filter((s) => s.id !== target.id))
      } else if (target.kind === 'qr') {
        await deleteCrmQuickReply(target.id)
        const nextList = quickReplies.filter((q) => q.id !== target.id)
        setQuickReplies(nextList)
        setCrmBootstrapCache({ quickReplies: nextList }, user?.id)
      }
      toast.success('Removido.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao remover.')
    } finally {
      setConfirmDelete(null)
    }
  }

  return (
    <>
      <Modal isOpen={openPanel === 'tags'} onClose={onClosePanel} title="Tags" size="lg">
        <div className="flex gap-2">
          <input
            value={tagName}
            onChange={(e) => setTagName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addTag()}
            placeholder="Nova tag…"
            className="flex-1 rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
          />
          <input
            type="color"
            value={tagColor}
            onChange={(e) => setTagColor(e.target.value)}
            className="h-10 w-12 cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
            title="Cor da tag"
          />
          <Button size="sm" onClick={addTag} disabled={!tagName.trim()}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {tags.length === 0 && <p className="text-sm text-stone-500">Nenhuma tag criada.</p>}
          {tags.map((t) => (
            <span
              key={t.id}
              className="group inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium"
              style={{ borderColor: `${t.color}66`, backgroundColor: `${t.color}1a`, color: t.color }}
            >
              {t.name}
              <button
                type="button"
                onClick={() => openEditTag(t)}
                className="opacity-40 transition hover:opacity-100"
                title="Editar tag"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete({ kind: 'tag', id: t.id, label: `tag "${t.name}"` })}
                className="opacity-40 transition hover:opacity-100"
                title="Excluir tag"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      </Modal>

      <Modal isOpen={openPanel === 'stages'} onClose={onClosePanel} title="Estágios do Kanban" size="lg">
        {panelBoard ? (
          <div className="mb-3">
            <Select label="Quadro" value={panelBoard.id} onChange={(e) => setPanelBoardId(e.target.value)}>
              {quadrosCtx.ativos.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.nome}
                </option>
              ))}
            </Select>
          </div>
        ) : null}
        {stagesReadOnly ? (
          <p className="mb-2 rounded-xl border border-brand-700 bg-brand-900/50 px-3 py-2 text-xs text-stone-400">
            Este quadro é da empresa: as etapas são definidas pelo dono. Você pode mover os seus contatos entre elas no Kanban.
          </p>
        ) : null}
        <div className={`flex gap-2 ${stagesReadOnly ? 'hidden' : ''}`}>
          <input
            value={stageName}
            onChange={(e) => setStageName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addStage()}
            placeholder="Novo estágio…"
            className="flex-1 rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
          />
          <input
            type="color"
            value={stageColor}
            onChange={(e) => setStageColor(e.target.value)}
            className="h-10 w-12 cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
            title="Cor do estágio"
          />
          <Button size="sm" onClick={addStage} disabled={!stageName.trim()}>
            <Plus className="h-4 w-4" />
          </Button>
        </div>
        <p className="mt-3 text-xs text-stone-500">
          Arraste pelo ícone <GripVertical className="mx-0.5 inline h-3.5 w-3.5 align-text-bottom" /> para reordenar as
          colunas do Kanban.
        </p>
        <div className="mt-2 space-y-2">
          {stages.map((s) => {
            const isDragging = dragStageId === s.id
            const isOver = dragOverStageId === s.id && dragStageId && dragStageId !== s.id
            return (
              <div
                key={s.id}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (dragStageId && dragStageId !== s.id) setDragOverStageId(s.id)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  const fromId = dragStageId || e.dataTransfer.getData('text/plain')
                  setDragOverStageId(null)
                  setDragStageId(null)
                  void moveStageBefore(fromId, s.id)
                }}
                className={`flex items-center gap-2 rounded-xl border bg-brand-900/50 px-3 py-2 transition ${
                  isOver
                    ? 'border-accent-500/70 bg-accent-500/10'
                    : isDragging
                      ? 'border-brand-600 opacity-50'
                      : 'border-brand-700/60'
                }`}
              >
                <button
                  type="button"
                  draggable={!reorderingStages && !stagesReadOnly}
                  disabled={stagesReadOnly}
                  onDragStart={(e) => {
                    setDragStageId(s.id)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', s.id)
                  }}
                  onDragEnd={() => {
                    setDragStageId(null)
                    setDragOverStageId(null)
                  }}
                  className="cursor-grab touch-none rounded-lg p-1 text-stone-500 transition hover:bg-white/5 hover:text-stone-200 active:cursor-grabbing"
                  title="Arrastar para reordenar"
                  aria-label={`Arrastar estágio ${s.name}`}
                >
                  <GripVertical className="h-4 w-4" />
                </button>
                <span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: s.color }} />
                <span className="flex-1 truncate text-sm text-stone-200">{s.name}</span>
                {s.isDefault && <Badge variant="muted">padrão</Badge>}
                {stagesReadOnly ? null : (
                <>
                <button
                  type="button"
                  onClick={() => openEditStage(s)}
                  className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-stone-200"
                  title="Editar estágio"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete({ kind: 'stage', id: s.id, label: `estágio "${s.name}"` })}
                  className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-red-400"
                  title="Excluir estágio"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
                </>
                )}
              </div>
            )
          })}
        </div>
      </Modal>

      <Modal isOpen={openPanel === 'whatsappLabels'} onClose={onClosePanel} title="Etiquetas do WhatsApp" size="lg">
        <p className="text-xs text-stone-500">
          Estas etiquetas aparecem no <strong className="text-stone-400">WhatsApp Business do celular</strong>. Crie-as no
          app com o <strong className="text-stone-400">mesmo nome</strong> e clique em sincronizar. A única que dispara
          evento na Meta é <strong className="text-stone-300">QUALIFICADO</strong>. Orçamento e venda continuam só no CRM
          (com valor).
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={syncWhatsappLabels} disabled={waLabelsSyncing || waLabelsLoading}>
            {waLabelsSyncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Sincronizar agora
          </Button>
          {waLabelsStatus?.connection ? (
            <span className="text-xs text-stone-500">
              WhatsApp {waLabelsStatus.connection.connected ? 'conectado' : 'desconectado'}
              {waLabelsStatus.connection.phone ? ` · ${waLabelsStatus.connection.phone}` : ''}
            </span>
          ) : (
            <span className="text-xs text-amber-400/90">Nenhum WhatsApp conectado nesta conta.</span>
          )}
        </div>

        {waLabelsLoading && !waLabelsStatus ? (
          <div className="mt-8 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-stone-500" />
          </div>
        ) : (
          <div className="mt-5 space-y-5">
            <div className="rounded-xl border border-blue-500/30 bg-blue-500/5 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-blue-300">Acionamento (Meta)</p>
              <div className="mt-2 flex items-start gap-3">
                {waLabelsStatus?.qualified?.linked ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                )}
                <div className="min-w-0">
                  <p className="text-sm font-medium text-stone-100">
                    {waLabelsStatus?.qualified?.name || 'QUALIFICADO'}
                  </p>
                  <p className="mt-0.5 text-xs text-stone-500">
                    {waLabelsStatus?.qualified?.effect ||
                      'Aplica tag no CRM → dispara LeadQualified → Meta'}
                  </p>
                  <p className="mt-1 text-xs text-stone-400">
                    {waLabelsStatus?.qualified?.linked
                      ? `Vinculada à etiqueta WA: ${waLabelsStatus.qualified.waLabelName || waLabelsStatus.qualified.waLabelId}`
                      : 'Pendente — crie a etiqueta QUALIFICADO no WhatsApp Business e sincronize.'}
                  </p>
                </div>
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-400">
                Estágios do Kanban (= etiquetas no celular)
              </p>
              <p className="mt-1 text-xs text-stone-500">
                Ao marcar a etiqueta no WhatsApp, o lead move para a coluna correspondente no CRM. Arrastar no Kanban
                também espelha no celular (quando vinculado).
              </p>
              <div className="mt-3 space-y-2">
                {(waLabelsStatus?.stages || stages).map((s) => {
                  const row = waLabelsStatus?.stages?.find((x) => x.stageId === s.stageId || x.stageId === s.id) || s
                  const linked = Boolean(row.linked)
                  const name = row.name || s.name
                  const color = row.color || s.color
                  return (
                    <div
                      key={row.stageId || s.id}
                      className="flex items-center gap-2 rounded-xl border border-brand-700/60 bg-brand-900/40 px-3 py-2.5"
                    >
                      {linked ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                      ) : (
                        <AlertCircle className="h-4 w-4 shrink-0 text-amber-400" />
                      )}
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} />
                      <span className="min-w-0 flex-1 truncate text-sm text-stone-200">{name}</span>
                      <span className={`text-[11px] ${linked ? 'text-emerald-400/90' : 'text-amber-400/90'}`}>
                        {linked ? 'Vinculada' : 'Criar no WhatsApp'}
                      </span>
                    </div>
                  )
                })}
                {(waLabelsStatus?.stages || stages).length === 0 && (
                  <p className="text-sm text-stone-500">Nenhum estágio no Kanban. Crie colunas em Estágios.</p>
                )}
              </div>
            </div>

            <p className="rounded-lg border border-brand-800 bg-brand-950/40 px-3 py-2 text-[11px] text-stone-500">
              A Evolution não cria etiquetas novas no celular automaticamente. Use o mesmo nome da coluna (ex.:{' '}
              <span className="text-stone-400">Novo</span>, <span className="text-stone-400">Em atendimento</span>) e
              depois sincronize.
            </p>
          </div>
        )}
      </Modal>

      <Modal isOpen={openPanel === 'quickReplies'} onClose={onClosePanel} title="Atalhos de mensagem" size="xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-xs text-stone-500">
            Na aba Conversas, digite <span className="rounded bg-brand-800 px-1.5 py-0.5 font-mono text-accent-400">/atalho</span>{' '}
            no campo de mensagem.
          </p>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setQrEditing(null)
              setQrModal(true)
            }}
          >
            <Plus className="h-4 w-4" /> Novo atalho
          </Button>
        </div>
        {quickReplies.length === 0 ? (
          <p className="text-sm text-stone-500">Nenhum atalho criado ainda.</p>
        ) : (
          <div className="grid gap-2 md:grid-cols-2">
            {quickReplies.map((q) => (
              <div key={q.id} className="flex items-start gap-2 rounded-xl border border-brand-700/60 bg-brand-900/50 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-accent-400">/{q.shortcut}</p>
                  {q.title && <p className="text-xs text-stone-400">{q.title}</p>}
                  <p className="mt-0.5 truncate text-xs text-stone-500">
                    {q.body || (q.hasMedia ? `Anexo: ${QUICK_REPLY_MEDIA_LABELS[q.mediaType] || q.mediaType}` : '')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setQrEditing(q)
                    setQrModal(true)
                  }}
                  className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-stone-200"
                  title="Editar atalho"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete({ kind: 'qr', id: q.id, label: `atalho "/${q.shortcut}"` })}
                  className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        isOpen={tagModal}
        onClose={() => setTagModal(false)}
        title="Editar tag"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTagModal(false)} disabled={tagSaving}>
              Cancelar
            </Button>
            <Button onClick={saveTagEdit} disabled={!tagForm.name.trim() || tagSaving}>
              {tagSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Salvar
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input
            label="Nome da tag"
            value={tagForm.name}
            onChange={(e) => setTagForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="Ex.: Qualificado"
          />
          <div>
            <p className="mb-1.5 text-sm font-medium text-stone-300">Cor</p>
            <input
              type="color"
              value={tagForm.color}
              onChange={(e) => setTagForm((f) => ({ ...f, color: e.target.value }))}
              className="h-10 w-full cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
            />
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={stageModal}
        onClose={() => setStageModal(false)}
        title="Editar estágio"
        footer={
          <>
            <Button variant="ghost" onClick={() => setStageModal(false)} disabled={stageSaving}>
              Cancelar
            </Button>
            <Button onClick={saveStageEdit} disabled={!stageForm.name.trim() || stageSaving}>
              {stageSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Salvar
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Input
            label="Nome do estágio"
            value={stageForm.name}
            onChange={(e) => setStageForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="Ex.: Em negociação"
          />
          <div>
            <p className="mb-1.5 text-sm font-medium text-stone-300">Cor</p>
            <input
              type="color"
              value={stageForm.color}
              onChange={(e) => setStageForm((f) => ({ ...f, color: e.target.value }))}
              className="h-10 w-full cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
            />
          </div>
        </div>
      </Modal>

      <QuickReplyFormModal
        isOpen={qrModal}
        onClose={() => setQrModal(false)}
        initial={qrEditing}
        onSave={saveQr}
        saving={qrSaving}
        onError={(msg) => toast.error(msg)}
      />

      <ConfirmModal
        isOpen={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        onConfirm={runDelete}
        title="Remover"
        message={`Tem certeza que deseja remover ${confirmDelete?.label || 'este item'}?`}
      />
    </>
  )
}

// ============================================================ PÁGINA

export function Crm() {
  const toast = useToast()
  const navigate = useNavigate()
  const { user, isOrgOwner, isAdmin, isImpersonating } = useAuth()
  const canImportPack = isAdmin || isImpersonating
  const [sellerFilter, setSellerFilter] = useState('')
  const [orgMembers, setOrgMembers] = useState([])
  const orgUserIds = useMemo(() => {
    const ids = new Set()
    if (user?.id) ids.add(user.id)
    for (const m of orgMembers) {
      if (m?.userId) ids.add(m.userId)
    }
    return [...ids]
  }, [user?.id, orgMembers])
  const scopeRef = useRef({ userId: user?.id, isOrgOwner, filterSellerUserId: '', orgUserIds: [] })
  scopeRef.current = {
    userId: user?.id,
    isOrgOwner,
    filterSellerUserId: sellerFilter || '',
    orgUserIds,
  }
  const [tab, setTab] = useState('kanban')
  const initial = useMemo(() => readCrmInitialState(user?.id), [user?.id])

  const [conversations, setConversations] = useState(initial.conversations)
  const [stages, setStages] = useState(initial.stages)
  // Quadros (flag por conta). Desligada: habilitado=false e tudo abaixo fica igual a antes.
  const quadrosState = useQuadros(user?.id)
  const quadrosOn = quadrosState.habilitado && quadrosState.ativos.length > 0
  const selectedBoard = quadrosOn ? quadrosState.selected : null
  const [quadrosModal, setQuadrosModal] = useState(false)
  const [novoQuadroModal, setNovoQuadroModal] = useState(false)
  const podeGerenciarQuadros = quadrosOn && quadrosState.podeGerenciar
  const padraoBoardId = quadrosState.padrao?.id || null
  // Colunas do quadro aberto.
  const boardStages = useMemo(
    () => (selectedBoard ? stages.filter((st) => stageBoardId(st, padraoBoardId) === selectedBoard.id) : stages),
    [stages, selectedBoard, padraoBoardId],
  )
  // Cards do quadro aberto (o socket pode trazer conversas de outros quadros para a lista).
  const boardConversations = useMemo(() => {
    if (!selectedBoard) return conversations
    const boardIds = new Set(boardStages.map((st) => st.id))
    const accountIds = new Set(stages.map((st) => st.id))
    return conversations.filter((c) => {
      if (!c.kanbanStageId) return Boolean(selectedBoard.entradaDeLeads)
      if (boardIds.has(c.kanbanStageId)) return true
      return !accountIds.has(c.kanbanStageId) && Boolean(selectedBoard.padrao) // etapa da equipe (quadro padrão)
    })
  }, [conversations, selectedBoard, boardStages, stages])
  // Fluxos/agentes: "Quadro › Etapa" quando há quadros.
  const labeledStages = useMemo(
    () =>
      quadrosOn
        ? stages.map((st) => ({ ...st, name: boardStageLabel({ ...st, quadroId: stageBoardId(st, padraoBoardId) }, quadrosState.quadros) }))
        : stages,
    [quadrosOn, stages, padraoBoardId, quadrosState.quadros],
  )
  const [tags, setTags] = useState(initial.tags)
  const [quickReplies, setQuickReplies] = useState(initial.quickReplies)
  const [flows, setFlows] = useState([])
  const [agents, setAgents] = useState(initial.agents)
  const [aiConfigured, setAiConfigured] = useState(initial.aiConfigured)
  const [aiKeyLast4, setAiKeyLast4] = useState(initial.aiKeyLast4)
  const [aiKeyDraft, setAiKeyDraft] = useState('')
  const [aiKeySaving, setAiKeySaving] = useState(false)
  const [loading, setLoading] = useState(initial.loading)
  const [refreshing, setRefreshing] = useState(false)
  const [flowsLoading, setFlowsLoading] = useState(false)
  const [agentsLoading, setAgentsLoading] = useState(false)
  const [scheduledItems, setScheduledItems] = useState([])
  const [scheduledLoading, setScheduledLoading] = useState(false)
  const [scheduledStatusFilter, setScheduledStatusFilter] = useState('pending')
  const [scheduledCancelId, setScheduledCancelId] = useState(null)

  const conversationsRef = useRef(conversations)
  const loadKanbanDataRef = useRef(() => {})
  const flowsLoadedRef = useRef(false)
  const agentsLoadedRef = useRef(initial.agents.length > 0)
  const sessionUserIdRef = useRef(user?.id)
  const [flowToggleId, setFlowToggleId] = useState(null)
  const kanbanLoadSeq = useRef(0)
  const aiStatusSeq = useRef(0)

  useEffect(() => {
    conversationsRef.current = conversations
  }, [conversations])

  const [flowModal, setFlowModal] = useState(false)
  const [flowEditing, setFlowEditing] = useState(null)
  const [flowSaving, setFlowSaving] = useState(false)
  const [flowTestTarget, setFlowTestTarget] = useState(null)
  const [packImporting, setPackImporting] = useState(false)
  const packFileRef = useRef(null)
  const [agentModal, setAgentModal] = useState(false)
  const [agentEditing, setAgentEditing] = useState(null)
  const [agentSaving, setAgentSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [kanbanEdit, setKanbanEdit] = useState(null)
  const [kanbanTags, setKanbanTags] = useState(null)
  const [selectedContactIds, setSelectedContactIds] = useState(() => new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [deletingLeads, setDeletingLeads] = useState(false)
  const [settingsPanel, setSettingsPanel] = useState(null)
  const [waConnected, setWaConnected] = useState(initial.waConnected)
  const [waSyncStale, setWaSyncStale] = useState(Boolean(initial.waSyncStale))
  useCrmAvatarAutoFetch(conversations, { enabled: waConnected && !waSyncStale && !loading })

  const kanbanListParams = useMemo(() => {
    const params = { ...CRM_CONVERSATIONS_LIST_PARAMS }
    if (isOrgOwner && sellerFilter) params.sellerUserId = sellerFilter
    if (selectedBoard?.id) params.quadroId = selectedBoard.id
    return params
  }, [isOrgOwner, sellerFilter, selectedBoard?.id])

  const loadKanbanData = useCallback(async () => {
    const seq = ++kanbanLoadSeq.current
    const requestUserId = user?.id
    const hasData = conversationsRef.current.length > 0
    if (!hasData) setLoading(true)
    else setRefreshing(true)
    try {
      const [convos, st, tg] = await Promise.allSettled([
        getCrmConversations(kanbanListParams),
        getCrmStages(quadrosOn ? { quadroId: 'all' } : undefined),
        getCrmTags(),
      ])
      if (seq !== kanbanLoadSeq.current) return
      if (requestUserId !== sessionUserIdRef.current) return
      const nextBoot = { ...(getCrmBootstrapCache(requestUserId) || {}) }
      if (convos.status === 'fulfilled') {
        const rows = convos.value.data.conversations || []
        setConversations(rows)
        // Só espelha cache global da inbox quando não há filtro de vendedor (nem de quadro)
        if (!kanbanListParams.sellerUserId && !kanbanListParams.quadroId) {
          mirrorConversationsListCache(rows, CRM_CONVERSATIONS_LIST_PARAMS, requestUserId)
        }
      }
      if (st.status === 'fulfilled') {
        setStages(st.value.data.stages || [])
        nextBoot.stages = st.value.data.stages || []
      }
      if (tg.status === 'fulfilled') {
        setTags(tg.value.data.tags || [])
        nextBoot.tags = tg.value.data.tags || []
      }
      if (nextBoot.stages || nextBoot.tags) setCrmBootstrapCache(nextBoot, requestUserId)
    } finally {
      if (seq === kanbanLoadSeq.current && requestUserId === sessionUserIdRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [kanbanListParams, user?.id, quadrosOn])

  useEffect(() => {
    if (!isOrgOwner) {
      setOrgMembers([])
      setSellerFilter('')
      return
    }
    let cancelled = false
    fetchOrgMembers()
      .then((res) => {
        if (cancelled) return
        setOrgMembers(res?.members || [])
      })
      .catch(() => {
        if (!cancelled) setOrgMembers([])
      })
    return () => {
      cancelled = true
    }
  }, [isOrgOwner])

  const attendantByUserId = useMemo(() => {
    const map = {}
    for (const m of orgMembers) {
      if (!m?.userId) continue
      map[m.userId] = {
        name: m.name || m.email || 'Atendente',
        email: m.email || null,
        avatarUrl: m.avatarUrl || m.avatar || null,
      }
    }
    if (user?.id) {
      map[user.id] = {
        name: user.name || user.email || map[user.id]?.name || 'Eu',
        email: user.email || map[user.id]?.email || null,
        avatarUrl: user.avatar || user.avatarUrl || map[user.id]?.avatarUrl || null,
      }
    }
    return map
  }, [orgMembers, user])

  const loadSecondary = useCallback(async () => {
    const requestUserId = user?.id
    const nextBoot = { ...(getCrmBootstrapCache(requestUserId) || {}) }
    const [qr, wa] = await Promise.allSettled([getCrmQuickReplies(), getWhatsAppStatus()])
    if (requestUserId !== sessionUserIdRef.current) return
    if (qr.status === 'fulfilled') {
      setQuickReplies(qr.value.data.quickReplies || [])
      nextBoot.quickReplies = qr.value.data.quickReplies || []
    }
    if (wa.status === 'fulfilled') {
      const connected = Boolean(wa.value.data?.connected)
      const syncState = String(wa.value.data?.syncState || '').toLowerCase()
      // Precisa QR ou sync morta — banners. delayed/recovering = chip na Connect, sem alerta vermelho aqui.
      const stale = Boolean(
        connected &&
          (wa.value.data?.stale === true ||
            wa.value.data?.syncDead === true ||
            syncState === 'needs_qr' ||
            syncState === 'dead'),
      )
      setWaConnected(connected)
      setWaSyncStale(stale)
      nextBoot.waConnected = connected
      nextBoot.waSyncStale = stale
    }
    setCrmBootstrapCache(nextBoot, requestUserId)
  }, [user?.id])

  const loadFlows = useCallback(async () => {
    if (flowsLoadedRef.current) return
    flowsLoadedRef.current = true
    setFlowsLoading(true)
    try {
      const { data } = await getCrmFlows()
      setFlows(data.flows || [])
    } catch {
      flowsLoadedRef.current = false
      toast.error('Falha ao carregar fluxos.')
    } finally {
      setFlowsLoading(false)
    }
  }, [toast])

  const reloadFlowsForce = useCallback(async () => {
    flowsLoadedRef.current = false
    await loadFlows()
  }, [loadFlows])

  const handleImportPackFile = useCallback(
    async (file) => {
      if (!canImportPack) {
        toast.error('Somente administradores podem importar pack.')
        return
      }
      if (!file) return
      setPackImporting(true)
      try {
        const text = await file.text()
        let pack
        try {
          pack = JSON.parse(text)
        } catch {
          throw new Error('Arquivo JSON inválido.')
        }
        const { data } = await importCrmPack(pack)
        const s = data.summary || {}
        toast.success(
          `Pack “${s.packName || 'CRM'}”: ${s.flowsCreated || 0} fluxo(s), ${s.tagsCreated || 0} tag(s) nova(s), ${s.stagesCreated || 0} estágio(s) novo(s).`,
        )
        // Atualiza listas locais
        const [tagsRes, stagesRes] = await Promise.all([getCrmTags(), getCrmStages(quadrosOn ? { quadroId: 'all' } : undefined)])
        setTags(tagsRes.data.tags || [])
        setStages(stagesRes.data.stages || [])
        setCrmBootstrapCache(
          {
            ...(getCrmBootstrapCache(user?.id) || {}),
            tags: tagsRes.data.tags || [],
            stages: stagesRes.data.stages || [],
          },
          user?.id,
        )
        await reloadFlowsForce()
      } catch (err) {
        toast.error(err?.response?.data?.message || err?.message || 'Falha ao importar pack.')
      } finally {
        setPackImporting(false)
        if (packFileRef.current) packFileRef.current.value = ''
      }
    },
    [toast, reloadFlowsForce, canImportPack, user?.id, quadrosOn],
  )

  const loadAgents = useCallback(async () => {
    if (agentsLoadedRef.current) return
    agentsLoadedRef.current = true
    setAgentsLoading(true)
    try {
      const { data } = await getCrmAgents()
      setAgents(data.agents || [])
      setAiConfigured(Boolean(data.aiConfigured))
      setAiKeyLast4(data.aiKeyLast4 || null)
      setCrmBootstrapCache(
        {
          agents: data.agents || [],
          aiConfigured: Boolean(data.aiConfigured),
          aiKeyLast4: data.aiKeyLast4 || null,
          aiStatusLoaded: true,
        },
        user?.id,
      )
    } catch {
      agentsLoadedRef.current = false
      toast.error('Falha ao carregar agentes.')
    } finally {
      setAgentsLoading(false)
    }
  }, [toast, user?.id])

  loadKanbanDataRef.current = loadKanbanData

  useEffect(() => {
    loadKanbanData()
    loadSecondary()
  }, [loadKanbanData, loadSecondary])

  // Poll + reconnect: kanban/lista CRM também dependem de socket para tempo real.
  useEffect(() => {
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      loadKanbanDataRef.current()
    }
    const id = setInterval(tick, KANBAN_POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    const offReconnect = onSocketReconnect(() => loadKanbanDataRef.current())
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
      offReconnect()
    }
  }, [])

  const applyAiStatus = useCallback(
    (configured, keyLast4) => {
      setAiConfigured(configured)
      setAiKeyLast4(keyLast4)
      setCrmBootstrapCache(
        { aiConfigured: configured, aiKeyLast4: keyLast4, aiStatusLoaded: true },
        sessionUserIdRef.current,
      )
    },
    [],
  )

  const loadAiStatus = useCallback(async () => {
    const seq = ++aiStatusSeq.current
    try {
      const { data } = await getCrmAiSettings()
      if (seq !== aiStatusSeq.current) return
      applyAiStatus(Boolean(data?.configured), data?.last4 || null)
    } catch {
      /* a lista de agentes continua; o status é relido na próxima abertura */
    }
  }, [applyAiStatus])

  const loadScheduled = useCallback(async () => {
    setScheduledLoading(true)
    try {
      const { data } = await getCrmScheduledMessages({
        status: scheduledStatusFilter || undefined,
        limit: 100,
      })
      setScheduledItems(data?.items || [])
    } catch {
      toast.error('Falha ao carregar agendamentos do Claude.')
      setScheduledItems([])
    } finally {
      setScheduledLoading(false)
    }
  }, [scheduledStatusFilter])

  useEffect(() => {
    if (tab === 'flows') loadFlows()
    if (tab === 'agents') {
      loadAgents()
      loadAiStatus()
    }
    if (tab === 'claude-scheduled') loadScheduled()
  }, [tab, loadFlows, loadAgents, loadAiStatus, loadScheduled, user?.id])

  useEffect(() => {
    if (tab !== 'agents' || !isOrgOwner) return undefined
    let cancelled = false
    fetchOrgMembers()
      .then((data) => {
        if (!cancelled) setOrgMembers(data.members || [])
      })
      .catch(() => {
        if (!cancelled) setOrgMembers([])
      })
    return () => {
      cancelled = true
    }
  }, [tab, isOrgOwner])

  const saveCompanyAiKey = async () => {
    if (!aiKeyDraft.trim()) return toast.error('Cole a chave de API da empresa.')
    const seq = ++aiStatusSeq.current
    setAiKeySaving(true)
    try {
      const { data } = await saveCrmAiSettings({ apiKey: aiKeyDraft.trim() })
      if (seq !== aiStatusSeq.current) return
      applyAiStatus(Boolean(data.configured), data.last4 || null)
      setAiKeyDraft('')
      toast.success('API de IA conectada nesta empresa.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao salvar a chave.')
    } finally {
      setAiKeySaving(false)
    }
  }

  const removeCompanyAiKey = async () => {
    const seq = ++aiStatusSeq.current
    setAiKeySaving(true)
    try {
      await deleteCrmAiSettings()
      if (seq !== aiStatusSeq.current) return
      applyAiStatus(false, null)
      toast.success('Chave de IA removida.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao remover a chave.')
    } finally {
      setAiKeySaving(false)
    }
  }

  /** Ao trocar de conta (login / impersonação), recarrega fluxos e agentes do usuário correto. */
  useEffect(() => {
    if (sessionUserIdRef.current === user?.id) return
    sessionUserIdRef.current = user?.id
    flowsLoadedRef.current = false
    agentsLoadedRef.current = false
    aiStatusSeq.current += 1
    setFlows([])
    setAgents([])
    setAiConfigured(false)
    setAiKeyLast4(null)
    if (tab === 'flows') loadFlows()
    if (tab === 'agents') {
      loadAgents()
      loadAiStatus()
    }
  }, [user?.id, tab, loadFlows, loadAgents, loadAiStatus])

  useEffect(() => {
    const offConvo = onSocketEvent('crm:conversation', ({ conversation }) => {
      if (!conversation || !isConversationInScope(conversation, scopeRef.current)) return
      setConversations((prev) => {
        const current = prev.find((c) => c.id === conversation.id)
        const merged = mergeIncomingConversation(current, conversation)
        if (!current) return [merged, ...prev]
        return prev.map((c) => (c.id === conversation.id ? merged : c))
      })
    })
    const offMessage = onSocketEvent('crm:message', ({ conversation }) => {
      if (!conversation || !isConversationInScope(conversation, scopeRef.current)) return
      setConversations((prev) => {
        const current = prev.find((c) => c.id === conversation.id)
        const merged = mergeIncomingConversation(current, conversation)
        if (!current) return [merged, ...prev]
        return prev.map((c) => (c.id === conversation.id ? merged : c))
      })
    })
    const offRemoved = onSocketEvent('crm:conversation_removed', ({ conversationId, contactId }) => {
      setConversations((prev) => prev.filter((c) => c.id !== conversationId && c.contact?.id !== contactId))
      if (contactId) {
        setSelectedContactIds((prev) => {
          if (!prev.has(contactId)) return prev
          const next = new Set(prev)
          next.delete(contactId)
          return next
        })
      }
    })
    return () => {
      offConvo()
      offMessage()
      offRemoved()
    }
  }, [])

  const handleMove = useCallback(
    async (conversationId, stageId) => {
      const normalizedStageId = stageId === '__none__' ? null : stageId
      const prev = conversations
      setConversations((cs) =>
        cs.map((c) => (c.id === conversationId ? { ...c, kanbanStageId: normalizedStageId } : c)),
      )
      try {
        await patchCrmConversation(conversationId, { kanbanStageId: normalizedStageId })
      } catch (err) {
        setConversations(prev)
        toast.error(err?.response?.data?.message || 'Falha ao mover o card.')
      }
    },
    [conversations, toast],
  )

  const toggleKanbanSelect = useCallback((contactId) => {
    if (!contactId) return
    setSelectedContactIds((prev) => {
      const next = new Set(prev)
      if (next.has(contactId)) next.delete(contactId)
      else next.add(contactId)
      return next
    })
  }, [])

  const selectAllKanbanLeads = useCallback(() => {
    setSelectedContactIds(new Set(conversations.filter((c) => c.contact?.id).map((c) => c.contact.id)))
  }, [conversations])

  const clearKanbanSelection = useCallback(() => {
    setSelectedContactIds(new Set())
  }, [])

  const handleBulkDeleteLeads = useCallback(async () => {
    const ids = [...selectedContactIds]
    if (!ids.length) return
    setDeletingLeads(true)
    try {
      const { data } = await bulkDeleteCrmContacts(ids, { confirmPhrase: 'EXCLUIR' })
      const deletedIds = new Set(data?.deletedIds || ids)
      setSelectedContactIds(new Set())
      setBulkDeleteOpen(false)
      setConversations((prev) => prev.filter((c) => !deletedIds.has(c.contact?.id)))
      const deleted = data?.deleted ?? deletedIds.size
      toast.success(`${deleted} lead(s) excluído(s).`)
      if (data?.notFound?.length) {
        toast.info(`${data.notFound.length} lead(s) já não existiam.`)
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Falha ao excluir leads.')
    } finally {
      setDeletingLeads(false)
    }
  }, [selectedContactIds, toast])

  const updateConversation = useCallback((updated) => {
    if (!updated) return
    setConversations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
  }, [])

  const refreshAvatar = useCallback(async (contactId) => {
    try {
      const { data } = await refreshCrmContactAvatar(contactId)
      if (data.contact) {
        setConversations((prev) =>
          prev.map((c) => (c.contact?.id === contactId ? { ...c, contact: data.contact } : c)),
        )
      }
      return data.avatarUrl || data.contact?.avatarUrl || null
    } catch {
      return null
    }
  }, [])

  const saveFlow = useCallback(
    async (flow) => {
      setFlowSaving(true)
      try {
        const payload = buildFlowApiPayload(flow)
        if (flowEditing) {
          const { data } = await updateCrmFlow(flowEditing.id, payload)
          setFlows((prev) => prev.map((f) => (f.id === flowEditing.id ? data.flow : f)))
        } else {
          const { data } = await createCrmFlow(payload)
          setFlows((prev) => [data.flow, ...prev])
        }
        setFlowModal(false)
        toast.success('Fluxo salvo.')
      } catch (err) {
        toast.error(err?.response?.data?.message || 'Falha ao salvar fluxo.')
      } finally {
        setFlowSaving(false)
      }
    },
    [flowEditing, toast],
  )

  const saveAgent = useCallback(
    async (agent) => {
      setAgentSaving(true)
      try {
        const payload = buildAgentPayload(agent)
        if (agentEditing) {
          const { data } = await updateCrmAgent(agentEditing.id, payload)
          setAgents((prev) => prev.map((a) => (a.id === agentEditing.id ? data.agent : a)))
        } else {
          const { data } = await createCrmAgent(payload)
          setAgents((prev) => [...prev, data.agent])
        }
        setAgentModal(false)
        toast.success('Agente salvo.')
      } catch (err) {
        toast.error(err?.response?.data?.message || 'Falha ao salvar agente.')
      } finally {
        setAgentSaving(false)
      }
    },
    [agentEditing, toast],
  )

  const runDelete = useCallback(async () => {
    const target = confirmDelete
    if (!target) return
    try {
      if (target.kind === 'flow') {
        await deleteCrmFlow(target.id)
        setFlows((prev) => prev.filter((f) => f.id !== target.id))
      } else if (target.kind === 'agent') {
        await deleteCrmAgent(target.id)
        setAgents((prev) => prev.filter((a) => a.id !== target.id))
      }
      toast.success('Removido.')
    } catch {
      toast.error('Falha ao remover.')
    } finally {
      setConfirmDelete(null)
    }
  }, [confirmDelete, toast])

  if (loading) {
    return (
      <div className="space-y-4">
        {canImportPack ? (
          <input
            ref={packFileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleImportPackFile(file)
            }}
          />
        ) : null}
        <CrmTabHeader
          tab={tab}
          onChange={setTab}
          onOpenSettings={setSettingsPanel}
          onImportPack={() => packFileRef.current?.click()}
          packImporting={packImporting}
          showImportPack={canImportPack}
        />
        <div className="flex justify-center py-20">
          <Spinner />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {canImportPack ? (
        <input
          ref={packFileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void handleImportPackFile(file)
          }}
        />
      ) : null}
      <CrmTabHeader
        tab={tab}
        onChange={setTab}
        onOpenSettings={setSettingsPanel}
        refreshing={refreshing}
        onImportPack={() => packFileRef.current?.click()}
        packImporting={packImporting}
        showImportPack={canImportPack}
        showSellerFilter={tab === 'kanban' && isOrgOwner && orgMembers.length > 0}
        sellerFilter={sellerFilter}
        onSellerFilterChange={setSellerFilter}
        members={orgMembers}
        onOpenQuadros={podeGerenciarQuadros ? () => setQuadrosModal(true) : null}
      />

      {tab === 'kanban' && (
        <>
          {!waConnected && (
            <div className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-100 sm:flex-row sm:items-center">
              <Unplug className="h-4 w-4 shrink-0 text-amber-400" />
              <span className="min-w-0 flex-1">WhatsApp desconectado — reconecte para sincronizar fotos, mídia e envios.</span>
              <Link to="/dashboard/connect" className="w-full font-medium text-accent-300 underline hover:text-accent-200 sm:w-auto sm:shrink-0">
                Conectar WhatsApp
              </Link>
            </div>
          )}
          {waConnected && waSyncStale && (
            <div className="flex flex-col gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-100 sm:flex-row sm:items-center">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span className="min-w-0 flex-1">
                Sync com problema — mensagens novas podem não aparecer no CRM. Veja o status em Conectar (atrasada / morta / precisa QR).
              </span>
              <Link to="/dashboard/connect" className="w-full font-medium text-accent-300 underline hover:text-accent-200 sm:w-auto sm:shrink-0">
                Ver conexão
              </Link>
            </div>
          )}
          {conversations.length === 0 && (
            <Card className="flex flex-col items-center gap-3 py-5 text-center sm:flex-row sm:justify-between sm:px-6 sm:text-left">
              <div className="flex items-center gap-3">
                <Kanban className="h-8 w-8 shrink-0 text-stone-600" />
                <div>
                  <p className="text-sm text-stone-300">Nenhuma conversa no CRM ainda.</p>
                  <p className="text-xs text-stone-500">
                    Vá em Conversas e sincronize o histórico, ou aguarde novas mensagens. Elas aparecem aqui como cards.
                  </p>
                </div>
              </div>
              <Button variant="secondary" onClick={() => navigate('/dashboard/chat')}>
                <MessageSquare className="h-4 w-4" /> Abrir Conversas
              </Button>
            </Card>
          )}
          {quadrosOn ? (
            <QuadrosBar
              ativos={quadrosState.ativos}
              selected={selectedBoard}
              onSelect={quadrosState.setSelectedId}
              podeGerenciar={podeGerenciarQuadros}
              onNew={() => setNovoQuadroModal(true)}
              onManage={() => setQuadrosModal(true)}
            />
          ) : null}
          {conversations.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-800/80 bg-brand-950/40 px-3 py-2">
              {selectedContactIds.size > 0 ? (
                <>
                  <span className="text-sm text-stone-400">
                    <strong className="text-stone-200">{selectedContactIds.size}</strong> selecionado
                    {selectedContactIds.size !== 1 ? 's' : ''}
                  </span>
                  <Button size="sm" variant="danger" onClick={() => setBulkDeleteOpen(true)} disabled={deletingLeads}>
                    <Trash2 className="h-4 w-4" />
                    Excluir selecionados
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clearKanbanSelection} disabled={deletingLeads}>
                    Limpar
                  </Button>
                </>
              ) : (
                <>
                  <span className="text-sm text-stone-500">Marque cards para excluir leads do CRM</span>
                  <Button size="sm" variant="outline" onClick={selectAllKanbanLeads}>
                    Selecionar todos
                  </Button>
                </>
              )}
            </div>
          ) : null}
          <KanbanBoard
            stages={boardStages}
            conversations={boardConversations}
            hideUnstaged={Boolean(selectedBoard && !selectedBoard.entradaDeLeads)}
            onMove={handleMove}
            onOpenChat={(c) => navigate(`/dashboard/chat?c=${c.id}`)}
            onEdit={setKanbanEdit}
            onTags={setKanbanTags}
            onRefreshAvatar={refreshAvatar}
            attendantByUserId={attendantByUserId}
            selectedContactIds={selectedContactIds}
            onToggleSelect={toggleKanbanSelect}
            showReadReceipts={user?.showReadReceipts !== false}
          />
          <KanbanQuickEditModal
            conversation={kanbanEdit}
            stages={stages}
            quadros={quadrosOn ? quadrosState.quadros : null}
            open={Boolean(kanbanEdit)}
            onClose={() => setKanbanEdit(null)}
            onSaved={updateConversation}
          />
          <KanbanTagModal
            conversation={kanbanTags}
            tags={tags}
            open={Boolean(kanbanTags)}
            onClose={() => setKanbanTags(null)}
            onSaved={updateConversation}
          />
        </>
      )}

      {tab === 'claude-scheduled' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-stone-400">
              Mensagens agendadas pelo Claude via MCP — envio automático com janela 08–21 e anti-spam.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={scheduledStatusFilter}
                onChange={(e) => setScheduledStatusFilter(e.target.value)}
                aria-label="Filtrar status"
                menuClassName="max-h-56"
              >
                <option value="pending">Pendentes</option>
                <option value="sent">Enviadas</option>
                <option value="failed">Falhas</option>
                <option value="canceled">Canceladas</option>
                <option value="">Todas</option>
              </Select>
              <Button size="sm" variant="ghost" onClick={loadScheduled} disabled={scheduledLoading}>
                <RefreshCw className={`h-4 w-4 ${scheduledLoading ? 'animate-spin' : ''}`} />
                Atualizar
              </Button>
            </div>
          </div>
          {scheduledLoading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : scheduledItems.length === 0 ? (
            <Card className="py-12 text-center">
              <CalendarClock className="mx-auto h-10 w-10 text-stone-600" />
              <p className="mt-3 text-sm text-stone-400">Nenhum agendamento neste filtro.</p>
            </Card>
          ) : (
            <div className="space-y-2">
              {scheduledItems.map((item) => (
                <Card key={item.id} className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate font-medium text-stone-100">
                        {item.contactName || item.contactPhone || 'Contato'}
                      </p>
                      <Badge
                        variant={
                          item.status === 'pending'
                            ? 'warning'
                            : item.status === 'sent'
                              ? 'success'
                              : 'muted'
                        }
                      >
                        {SCHEDULED_STATUS_LABEL[item.status] || item.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-stone-500">
                      {item.contactPhone || '—'} · enviar{' '}
                      {item.sendAt
                        ? new Date(item.sendAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
                        : '—'}
                      {item.batchId ? ` · lote ${String(item.batchId).slice(0, 8)}…` : ''}
                    </p>
                    <p className="whitespace-pre-wrap text-sm text-stone-300">{item.body}</p>
                    {item.error ? <p className="text-xs text-amber-300/90">{item.error}</p> : null}
                  </div>
                  {item.status === 'pending' ? (
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={scheduledCancelId === item.id}
                        onClick={async () => {
                          setScheduledCancelId(item.id)
                          try {
                            await cancelCrmScheduledMessage(item.id)
                            toast.success('Agendamento cancelado.')
                            await loadScheduled()
                          } catch (err) {
                            toast.error(err?.response?.data?.message || 'Falha ao cancelar.')
                          } finally {
                            setScheduledCancelId(null)
                          }
                        }}
                      >
                        Cancelar
                      </Button>
                      {item.batchId ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={Boolean(scheduledCancelId)}
                          onClick={async () => {
                            setScheduledCancelId(item.batchId)
                            try {
                              const { data } = await cancelCrmScheduledBatch(item.batchId)
                              toast.success(`Lote cancelado (${data?.cancelados ?? 0}).`)
                              await loadScheduled()
                            } catch (err) {
                              toast.error(err?.response?.data?.message || 'Falha ao cancelar lote.')
                            } finally {
                              setScheduledCancelId(null)
                            }
                          }}
                        >
                          Cancelar lote
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'flows' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-stone-400">
              Automações que reagem a eventos das conversas — sempre com cooldown e limites anti-spam.
            </p>
            <Button
              onClick={() => {
                setFlowEditing(null)
                setFlowModal(true)
              }}
            >
              <Plus className="h-4 w-4" /> Novo fluxo
            </Button>
          </div>
          {flowsLoading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : flows.length === 0 ? (
            <Card className="py-12 text-center">
              <Zap className="mx-auto h-10 w-10 text-stone-600" />
              <p className="mt-3 text-sm text-stone-400">Nenhum fluxo criado.</p>
              <p className="mt-1 text-xs text-stone-500">Ex.: boas-vindas em nova conversa, resposta a palavra-chave.</p>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {flows.map((flow) => (
                <Card key={flow.id}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-stone-100">{flow.name}</p>
                      <p className="mt-0.5 text-xs text-stone-500">
                        Quando:{' '}
                        <span className="text-stone-300">
                          {formatFlowTriggerSummary(flow, tags, labeledStages, { formatNoReplyDelay })}
                        </span>
                      </p>
                      <p className="mt-0.5 text-xs text-stone-500">
                        Ações:{' '}
                        <span className="text-stone-300">
                          {(flow.actions || [])
                            .map((a) => {
                              if (a.type === 'send_message' && a.mediaType && a.mediaType !== 'none') {
                                const label = FLOW_MEDIA_LABELS[a.mediaType] || a.mediaType
                                return `${ACTION_LABELS[a.type]} (${label.toLowerCase()})`
                              }
                              if (a.type === 'stop_flows') return ACTION_LABELS.stop_flows
                              return ACTION_LABELS[a.type] || a.type
                            })
                            .join(' → ')}
                        </span>
                      </p>
                    </div>
                    <Toggle
                      checked={flow.enabled}
                      disabled={flowToggleId === flow.id}
                      onChange={async (v) => {
                        setFlowToggleId(flow.id)
                        try {
                          const { data } = await toggleCrmFlow(flow.id, v)
                          setFlows((prev) => prev.map((f) => (f.id === flow.id ? data.flow : f)))
                        } catch (err) {
                          toast.error(err?.response?.data?.message || 'Falha ao alterar o fluxo.')
                        } finally {
                          setFlowToggleId(null)
                        }
                      }}
                    />
                  </div>
                  <div className="mt-3">
                    <FlowPreview flow={flow} tags={tags} stages={labeledStages} agents={agents} compact />
                  </div>
                  <div className="mt-3 flex items-center gap-2">
                    <Badge variant={flow.enabled ? 'success' : 'muted'}>{flow.enabled ? 'Ativo' : 'Pausado'}</Badge>
                    {flow.enabled ? (
                      <span className="text-[10px] text-stone-500">Só eventos após ativar</span>
                    ) : null}
                    <div className="ml-auto flex gap-1">
                      <button
                        type="button"
                        title="Testar fluxo"
                        onClick={() => setFlowTestTarget(flow)}
                        className="rounded-lg p-1.5 text-stone-500 transition hover:bg-accent-500/10 hover:text-accent-300"
                      >
                        <Play className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFlowEditing(flow)
                          setFlowModal(true)
                        }}
                        className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-stone-200"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete({ kind: 'flow', id: flow.id, label: `fluxo "${flow.name}"` })}
                        className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'agents' && (
        <div className="space-y-3">
          <AgentsV2Panel
            isOwner={isOrgOwner}
            legacyAgents={agents}
            onLegacyChanged={() => {
              agentsLoadedRef.current = false
              loadAgents()
            }}
          />
          <p className="pt-4 text-xs font-medium uppercase tracking-wide text-stone-500">Agentes antigos e SDR Vesto</p>
          {isOrgOwner ? (
            <Card className="space-y-3">
              <p className="text-sm font-medium text-stone-100">API de IA desta empresa</p>
              <p className="text-xs text-stone-500">
                {aiConfigured
                  ? `Chave desta empresa conectada. Termina em ${aiKeyLast4 || '••••'}. O gerador, o teste e as respostas usam só ela.`
                  : 'Cada empresa conecta a própria chave. Sem ela, o gerador, o teste e as respostas deste agente não abrem.'}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="password"
                  value={aiKeyDraft}
                  onChange={(e) => setAiKeyDraft(e.target.value)}
                  placeholder="sk-..."
                  autoComplete="off"
                  className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-sm text-stone-100 outline-none focus:border-accent-500/60"
                />
                <Button onClick={saveCompanyAiKey} disabled={aiKeySaving}>
                  Salvar chave
                </Button>
                {aiConfigured && (
                  <Button variant="ghost" onClick={removeCompanyAiKey} disabled={aiKeySaving}>
                    Remover
                  </Button>
                )}
              </div>
            </Card>
          ) : (
            !aiConfigured && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
                <Bot className="mr-1.5 inline h-4 w-4" />
                A empresa ainda não conectou a API de IA. Peça ao dono para colar o token em Agentes.
              </div>
            )
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-sm text-stone-400">
              Cada agente guarda identidade, onde atua, conhecimento e permissões. Salve e teste na lista.
            </p>
            {isOrgOwner && (
              <Button
                className="w-full sm:w-auto"
                onClick={() => {
                  setAgentEditing(null)
                  setAgentModal(true)
                }}
              >
                <Plus className="h-4 w-4" /> Novo agente
              </Button>
            )}
          </div>
          <SdrSystemCard enabled={isOrgOwner} />
          {agentsLoading ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : agents.length === 0 ? (
            <Card className="py-12 text-center">
              <Bot className="mx-auto h-10 w-10 text-stone-600" />
              <p className="mt-3 text-sm text-stone-400">Nenhum agente criado.</p>
              <p className="mt-1 text-xs text-stone-500">Crie um agente com instruções do seu negócio.</p>
            </Card>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {agents.map((agent) => (
                <Card key={agent.id}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-medium text-stone-100">
                        <Bot className="h-4 w-4 text-sky-400" />
                        <span className="truncate">{agent.name}</span>
                      </p>
                      <p className="mt-1 line-clamp-2 text-xs text-stone-500">{agent.systemPrompt}</p>
                      <p className="mt-1 text-[11px] text-stone-500">
                        {agent.model} · {describeAgentAudience(agent, orgMembers)} · delay {agent.replyDelayMinSec}–{agent.replyDelayMaxSec}s
                      </p>
                    </div>
                    {isOrgOwner && (
                      <Toggle
                        checked={agent.enabled}
                        onChange={async (v) => {
                          try {
                            const { data } = await updateCrmAgent(agent.id, buildAgentPayload(agent, { enabled: v }))
                            setAgents((prev) => prev.map((a) => (a.id === agent.id ? data.agent : a)))
                          } catch (err) {
                            toast.error(err?.response?.data?.message || 'Falha ao alterar o agente.')
                          }
                        }}
                      />
                    )}
                  </div>
                  <div className="mt-3 flex items-center gap-2">
                    <Badge variant={agent.enabled ? 'success' : 'muted'}>{agent.enabled ? 'Ativo' : 'Pausado'}</Badge>
                    <div className="ml-auto flex gap-1">
                      {isOrgOwner && (
                        <>
                      <button
                        type="button"
                        onClick={() => {
                          setAgentEditing(agent)
                          setAgentModal(true)
                        }}
                        className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-stone-200"
                      >
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete({ kind: 'agent', id: agent.id, label: `agente "${agent.name}"` })}
                        className="rounded-lg p-1.5 text-stone-500 transition hover:bg-white/5 hover:text-red-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                        </>
                      )}
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
          <AgentTestBench agents={agents} members={orgMembers} aiConfigured={aiConfigured} />
        </div>
      )}

      <CrmSettingsPanels
        tags={tags}
        setTags={setTags}
        stages={stages}
        setStages={setStages}
        quickReplies={quickReplies}
        setQuickReplies={setQuickReplies}
        openPanel={settingsPanel}
        onClosePanel={() => setSettingsPanel(null)}
        quadrosCtx={quadrosOn ? quadrosState : null}
      />
      {quadrosOn ? (
        <QuadrosManagerModal
          open={quadrosModal}
          onClose={() => setQuadrosModal(false)}
          quadros={quadrosState.quadros}
          setQuadros={quadrosState.setQuadros}
          applyPayload={quadrosState.applyPayload}
          stages={stages}
          onChanged={() => {
            void quadrosState.reload()
            void loadKanbanDataRef.current?.()
          }}
          onNew={() => setNovoQuadroModal(true)}
          onEditStages={(qid) => {
            setQuadrosModal(false)
            quadrosState.setSelectedId(qid)
            setSettingsPanel('stages')
          }}
        />
      ) : null}
      {podeGerenciarQuadros ? (
        <NovoQuadroModal
          open={novoQuadroModal}
          onClose={() => setNovoQuadroModal(false)}
          principalStages={stages.filter((st) => stageBoardId(st, padraoBoardId) === padraoBoardId)}
          onCreated={(data) => {
            quadrosState.applyPayload(data)
            if (data?.quadro?.id) quadrosState.setSelectedId(data.quadro.id)
            void quadrosState.reload()
            void loadKanbanDataRef.current?.()
          }}
        />
      ) : null}

      <FlowModal
        isOpen={flowModal}
        onClose={() => setFlowModal(false)}
        initial={flowEditing}
        tags={tags}
        stages={labeledStages}
        agents={agents}
        conversations={conversations}
        waConnected={waConnected}
        onSave={saveFlow}
        saving={flowSaving}
      />
      <FlowTestModal
        isOpen={Boolean(flowTestTarget)}
        onClose={() => setFlowTestTarget(null)}
        flow={flowTestTarget}
        tags={tags}
        stages={labeledStages}
        agents={agents}
        conversations={conversations}
        waConnected={waConnected}
      />
      <AgentEditorModal
        isOpen={agentModal}
        onClose={() => setAgentModal(false)}
        initial={agentEditing}
        tags={tags}
        stages={stages}
        members={orgMembers}
        aiConfigured={aiConfigured}
        onSave={saveAgent}
        saving={agentSaving}
      />
      <ConfirmModal
        isOpen={Boolean(confirmDelete)}
        onClose={() => setConfirmDelete(null)}
        onConfirm={runDelete}
        title="Remover"
        message={`Tem certeza que deseja remover ${confirmDelete?.label || 'este item'}?`}
      />
      <ConfirmModal
        isOpen={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        onConfirm={handleBulkDeleteLeads}
        loading={deletingLeads}
        title="Excluir leads selecionados"
        requireTypedPhrase="EXCLUIR"
        confirmLabel="Excluir definitivamente"
        message={`Excluir ${selectedContactIds.size} lead(s) do nosso banco? Conversas, mensagens e histórico do CRM serão removidos. O WhatsApp do celular NÃO é alterado. Prefira arquivar. Se o lead mandar mensagem de novo, volta como conversa nova.`}
      />
    </div>
  )
}

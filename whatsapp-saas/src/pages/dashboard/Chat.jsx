import { useCallback, useEffect, useMemo, useRef, useState, memo } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Send,
  Paperclip,
  X,
  Bot,
  Tag as TagIcon,
  StickyNote,
  Zap,
  Loader2,
  MessageSquare,
  ChevronDown,
  ArrowLeft,
  User,
  UserPlus,
  Mic,
  Film,
  FileText,
  Unplug,
  AlertTriangle,
  Users,
  Pencil,
  Trash2,
  Plus,
  MoreVertical,
  CheckSquare,
} from 'lucide-react'
import { Button } from '../../components/common/Button.jsx'
import { Badge } from '../../components/common/Badge.jsx'
import { Modal, ConfirmModal } from '../../components/common/Modal.jsx'
import { Select } from '../../components/common/Select.jsx'
import { Toggle } from '../../components/common/Toggle.jsx'
import { UserAvatar } from '../../components/common/UserAvatar.jsx'
import { Spinner } from '../../components/common/Spinner.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { onSocketEvent, onSocketReconnect } from '../../services/socket.js'
import { AgentV2ChatPanel } from '../../components/crm/agentsV2/AgentV2ChatPanel.jsx'

/** Fallback quando o socket falha: lista 1:1 não tem poll nativo. */
const INBOX_POLL_MS = 20000
import { canKeepActiveConversation, isConversationInScope } from '../../lib/crmConversationScope.js'
import { hasSeenChatOnboarding } from '../../lib/chatOnboarding.js'
import { useCrmAvatarAutoFetch } from '../../hooks/useCrmAvatarAutoFetch.js'
import { runBackgroundAvatarSweep } from '../../lib/crmAvatarEnqueue.js'
import { ChatOnboardingModal } from '../../components/dashboard/ChatOnboardingModal.jsx'
import { ChatSyncBar } from '../../components/dashboard/ChatSyncBar.jsx'
import { ChatConversationFilters } from '../../components/dashboard/ChatConversationFilters.jsx'
import { ChatMessageContent, primeCrmMessageMediaCache } from '../../components/crm/ChatMessageContent.jsx'
import { MessageDeliveryIcon } from '../../components/crm/MessageDeliveryIcon.jsx'
import { ChatQuickRepliesMenu } from '../../components/crm/ChatQuickRepliesMenu.jsx'
import { ChatEmojiPicker } from '../../components/crm/ChatEmojiPicker.jsx'
import { ContactLeadActions } from '../../components/crm/ContactLeadActions.jsx'
import SdrDraftPanel from '../../components/crm/SdrDraftPanel.jsx'
import SdrAutoContinueBanner from '../../components/crm/SdrAutoContinueBanner.jsx'

/** ATENDIMENTO HUMANO bloqueia o SDR: o interruptor "IA ativa" não pode aparecer ligado com ela. */
const hasHumanHoldTag = (c) => (c?.contact?.tags || []).some((t) => /atendimento\s*humano/i.test(String(t?.name || '')))
const aiReallyOn = (c) => Boolean(c?.aiEnabled) && !hasHumanHoldTag(c)
import { AddCrmContactModal } from '../../components/crm/AddCrmContactModal.jsx'
import { AudioRecorderButton } from '../../components/crm/AudioRecorderButton.jsx'
import { ChatAttachSheet } from '../../components/crm/ChatAttachSheet.jsx'
import { ChatCameraCapture } from '../../components/crm/ChatCameraCapture.jsx'
import { ChatMessageActionSheet } from '../../components/crm/ChatMessageActionSheet.jsx'
import { ChatMessageDesktopMenu } from '../../components/crm/ChatMessageDesktopMenu.jsx'
import { ChatForwardModal } from '../../components/crm/ChatForwardModal.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { useVisualViewportHeight } from '../../hooks/useVisualViewport.js'
import {
  getCrmConversations,
  getCrmConversation,
  getCrmConversationMessages,
  sendCrmMessage,
  markCrmConversationRead,
  editCrmMessage,
  deleteCrmMessage,
  forwardCrmMessage,
  patchCrmConversation,
  patchCrmContact,
  saveCrmContact,
  reassignCrmContact,
  getCrmTags,
  createCrmTag,
  updateCrmTag,
  deleteCrmTag,
  addCrmContactTag,
  removeCrmContactTag,
  getCrmStages,
  getCrmQuadros,
  getCrmQuickReplies,
  getCrmQuickReplyContent,
  getCrmAgents,
  setSdrConversationEnabled,
  startCrmSync,
  cancelCrmSync,
  getCrmSyncStatus,
  refreshCrmProfiles,
  refreshCrmContactAvatar,
  getWhatsAppStatus,
  getGroups,
  getGroupMessages,
  sendMessage,
  fetchOrgMembers,
  bulkDeleteCrmContacts,
} from '../../services/api.js'

import { contactTitle, contactSubtitle, contactNeedsIdentification, resolveContactPhone, formatPhoneBr, isSelfOrGenericPushName, isGenericContactName, mergeIncomingConversation } from '../../lib/contactDisplay.js'
import { toastMetaTracking } from '../../lib/metaTrackingFeedback.js'
import { contactHasTag, mergeCrmTagCatalog, tagNameKey } from '../../lib/crmTags.js'
import {
  dedupeGroupsByJid,
  groupChatId,
  groupToListItem,
  isGroupChatId,
  isMonitoredGroup,
  mapGroupMessageToChat,
  parseGroupChatId,
  sortChatListItems,
} from '../../lib/chatGroups.js'
import { revokeAudioPreview, warmUpAudioRecording } from '../../lib/audioRecorder.js'
import {
  AUDIO_MAX_BYTES,
  VIDEO_MAX_BYTES,
  VIDEO_FILE_ACCEPT,
  audioMaxLabel,
  videoMaxLabel,
  stripBase64Payload,
  isAcceptedChatVideo,
} from '../../lib/mediaLimits.js'
import {
  appendCachedMessage,
  fetchConversationMessagesCached,
  getCachedConversationMessages,
  prefetchConversationMessages,
  removeCachedMessage,
  replaceCachedMessage,
  setCachedConversationMessages,
} from '../../lib/conversationMessagesCache.js'
import { getCachedConversationsList, mirrorConversationsListCache } from '../../lib/conversationsListCache.js'
import {
  getCrmBootstrapCache,
  markProfilesRefreshDone,
  profilesRefreshDoneThisSession,
  setCrmBootstrapCache,
} from '../../lib/crmBootstrapCache.js'

// ---------------------------------------------------------------- helpers

function formatChatTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return 'Ontem'
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
}

function formatMsgTime(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
}

function dayLabel(iso) {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return 'Hoje'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return 'Ontem'
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
}

function mediaTypeFromMime(mime, name = '') {
  const m = String(mime || '').toLowerCase()
  const n = String(name || '')
  if (/\.pdf$/i.test(n) || m === 'application/pdf') return 'document'
  if (m.startsWith('image/') || /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(n)) return 'image'
  if (m.startsWith('video/') || /\.(mp4|mov|m4v|webm)$/i.test(n)) return 'video'
  if (m.startsWith('audio/') || /\.(mp3|ogg|m4a|aac|wav|opus|oga)$/i.test(n)) return 'audio'
  if (!m) return 'none'
  return 'none'
}

const ConversationListItem = memo(function ConversationListItem({
  conversation: c,
  active,
  onOpen,
  onPrefetch,
  onRefreshAvatar,
  selectable,
  selected,
  onToggleSelect,
  compactMobile = false,
  showReadReceipts = true,
}) {
  const isGroup = c.kind === 'group'
  const subtitle = isGroup ? null : contactSubtitle(c.contact)
  const unidentified = !isGroup && contactNeedsIdentification(c.contact)
  return (
    <div
      className={`flex items-stretch gap-1 transition ${
        compactMobile
          ? `border-b border-brand-800/40 ${c.id === active ? 'bg-accent-500/10' : 'active:bg-white/[0.04]'}`
          : `rounded-xl ${c.id === active ? 'bg-accent-500/12 ring-1 ring-inset ring-accent-500/30' : 'hover:bg-white/[0.04]'}`
      }`}
    >
      {selectable ? (
        <div className="flex items-center pl-2">
          <input
            type="checkbox"
            checked={Boolean(selected)}
            onChange={() => onToggleSelect?.(c.contact?.id)}
            onClick={(e) => e.stopPropagation()}
            className="vg-checkbox h-5 w-5"
            aria-label={`Selecionar ${contactTitle(c.contact)}`}
          />
        </div>
      ) : null}
      <button
        type="button"
        onClick={() => onOpen(c.id)}
        onMouseEnter={() => onPrefetch(c.id)}
        onFocus={() => onPrefetch(c.id)}
        className={`flex min-w-0 flex-1 items-center gap-3 text-left ${compactMobile ? 'px-3 py-3' : 'px-3 py-2.5'}`}
      >
        <UserAvatar
          name={contactTitle(c.contact)}
          src={c.contact?.avatarUrl}
          size="sm"
          contactId={isGroup ? undefined : c.contact?.id}
          onRefreshAvatar={isGroup ? undefined : onRefreshAvatar}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[15px] font-medium text-stone-100">{contactTitle(c.contact)}</p>
            <span
              className={`shrink-0 text-[11px] ${c.unreadCount > 0 ? 'font-semibold text-accent-400' : 'text-stone-500'}`}
            >
              {formatChatTime(c.lastMessageAt)}
            </span>
          </div>
          {!compactMobile && subtitle ? (
            <p className={`truncate text-[10px] ${unidentified ? 'text-amber-400/90' : 'text-stone-500'}`}>{subtitle}</p>
          ) : null}
          <div className="mt-0.5 flex items-center gap-1.5">
            {showReadReceipts && c.lastMessageFromMe && (
              <MessageDeliveryIcon status="sent" className="shrink-0" />
            )}
            <p className="min-w-0 flex-1 truncate text-[13px] text-stone-400">{c.lastMessagePreview || '—'}</p>
            {c.unreadCount > 0 && (
              <span className="ml-1 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent-500 px-1.5 text-[11px] font-bold text-brand-950">
                {c.unreadCount > 99 ? '99+' : c.unreadCount}
              </span>
            )}
            {c.aiEnabled && <Bot className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
          </div>
          {!compactMobile && !isGroup && (c.contact?.tags || []).length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {c.contact.tags.slice(0, 3).map((t) => (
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
      </button>
    </div>
  )
})

// ---------------------------------------------------------------- página

export function Chat() {
  const toastApi = useToast()
  const toastRef = useRef(toastApi)
  toastRef.current = toastApi
  const tagMetaToastAtRef = useRef({ key: '', at: 0 })
  /** Dedup HTTP + socket crm:tag_meta (mesmo QUALIFICADO gerava 2 toasts iguais). */
  const showTagMetaToast = useCallback((metaTracking, contactId = '') => {
    if (!metaTracking) return false
    const key = `${contactId || ''}:${metaTracking.eventName || ''}:${metaTracking.sent ? '1' : '0'}:${metaTracking.reason || ''}:${metaTracking.eventsReceived ?? ''}`
    const now = Date.now()
    const prev = tagMetaToastAtRef.current
    if (prev.key === key && now - prev.at < 4000) return false
    tagMetaToastAtRef.current = { key, at: now }
    return toastMetaTracking(toastRef.current, metaTracking)
  }, [])
  const { user, isImpersonating, isOrgOwner } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const isMobileLayout = useMobileLayout()
  const chatShellRef = useRef(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [listToolsOpen, setListToolsOpen] = useState(false)

  const CONV_LIST_INITIAL = 100
  const CONV_LIST_PAGE = 30

  const [conversations, setConversations] = useState([])
  const [monitoredGroups, setMonitoredGroups] = useState([])
  const [allMonitoredGroups, setAllMonitoredGroups] = useState([])
  const [loadingList, setLoadingList] = useState(true)
  const [refreshingList, setRefreshingList] = useState(false)
  const [loadingMoreConversations, setLoadingMoreConversations] = useState(false)
  const [hasMoreConversations, setHasMoreConversations] = useState(false)
  const conversationsFetchedRef = useRef(0)
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState('')
  const [stageFilter, setStageFilter] = useState('')
  const [sellerFilter, setSellerFilter] = useState('')
  const [orgMembers, setOrgMembers] = useState([])
  const [groupsOnly, setGroupsOnly] = useState(false)
  const [unidentifiedOnly, setUnidentifiedOnly] = useState(false)

  const scopeRef = useRef({ userId: user?.id, isOrgOwner, filterSellerUserId: '', orgUserIds: [] })
  const userIdRef = useRef(user?.id)
  userIdRef.current = user?.id
  const orgUserIds = useMemo(() => {
    const ids = new Set()
    if (user?.id) ids.add(user.id)
    for (const m of orgMembers) {
      if (m?.userId) ids.add(m.userId)
    }
    return [...ids]
  }, [user?.id, orgMembers])
  scopeRef.current = {
    userId: user?.id,
    isOrgOwner,
    filterSellerUserId: sellerFilter || '',
    orgUserIds,
  }

  const [activeId, setActiveId] = useState(() => {
    // URLSearchParams já devolve decodificado — não usar encodeURIComponent ao gravar
    const raw = searchParams.get('c')
    if (!raw) return null
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  })
  const { keyboardOpen: vvKeyboardOpen } = useVisualViewportHeight(
    Boolean(isMobileLayout && activeId),
    chatShellRef,
  )
  /** Evita limpar a thread na 1ª montagem (só ao trocar filtro de membro/tag/estágio). */
  const filtersMountedRef = useRef(false)
  const [messages, setMessages] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loadingMessages, setLoadingMessages] = useState(false)
  const [refreshingMessages, setRefreshingMessages] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [attachment, setAttachment] = useState(null) // { base64, mime, name, type }
  const [isRecording, setIsRecording] = useState(false)
  const [replyTo, setReplyTo] = useState(null)
  const [actionMessage, setActionMessage] = useState(null)
  const [forwardMessage, setForwardMessage] = useState(null)
  const [forwarding, setForwarding] = useState(false)
  const [editMessage, setEditMessage] = useState(null)
  const [editDraft, setEditDraft] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const [deleteConfirmMsg, setDeleteConfirmMsg] = useState(null)
  const longPressTimerRef = useRef(null)
  const [tagBusyIds, setTagBusyIds] = useState(() => new Set())
  const [tagsManageOpen, setTagsManageOpen] = useState(false)

  const [tags, setTags] = useState([])
  const [stages, setStages] = useState([])
  // Quadros (flag por conta): com a flag, o Chat lista as etapas de todos os quadros como "Quadro › Etapa".
  const [chatQuadros, setChatQuadros] = useState(null)
  const stagesDisplay = useMemo(() => {
    if (!chatQuadros?.length) return stages
    const padraoId = chatQuadros.find((q) => q.padrao)?.id
    const nome = new Map(chatQuadros.map((q) => [q.id, q.nome]))
    return stages.map((st) => ({ ...st, name: `${nome.get(st.quadroId || padraoId) || ''} › ${st.name}` }))
  }, [stages, chatQuadros])
  const [agents, setAgents] = useState([])
  const [quickReplies, setQuickReplies] = useState([])
  const [qrOpen, setQrOpen] = useState(false)
  const [qrFilter, setQrFilter] = useState('')

  const [syncJob, setSyncJob] = useState(null)
  const [syncStarting, setSyncStarting] = useState(false)
  const [syncCancelling, setSyncCancelling] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(false)
  const [waConnected, setWaConnected] = useState(true)
  const [waSyncStale, setWaSyncStale] = useState(false)
  const [addContactOpen, setAddContactOpen] = useState(false)
  useCrmAvatarAutoFetch(conversations, { enabled: waConnected && !waSyncStale && !loadingList })
  const listLoadSeq = useRef(0)
  const listErrorAt = useRef(0)

  const [showPanel, setShowPanel] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  )
  const [attachSheetOpen, setAttachSheetOpen] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [notesDraft, setNotesDraft] = useState('')
  const [nameDraft, setNameDraft] = useState('')
  const [savingContact, setSavingContact] = useState(false)
  const [reassigningSeller, setReassigningSeller] = useState(false)
  const [newTagModal, setNewTagModal] = useState(false)
  const [newTagName, setNewTagName] = useState('')
  const [newTagColor, setNewTagColor] = useState('#22c55e')
  const [tagEditModal, setTagEditModal] = useState(false)
  const [tagEditing, setTagEditing] = useState(null)
  const [tagForm, setTagForm] = useState({ name: '', color: '#22c55e' })
  const [tagSaving, setTagSaving] = useState(false)
  const [tagToDelete, setTagToDelete] = useState(null)
  const [selectedContactIds, setSelectedContactIds] = useState(() => new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [deletingLeads, setDeletingLeads] = useState(false)

  const listEndRef = useRef(null)
  const threadRef = useRef(null)
  const inputRef = useRef(null)
  const fileRef = useRef(null)
  const galleryRef = useRef(null)
  const documentRef = useRef(null)
  const activeIdRef = useRef(activeId)
  const conversationsRef = useRef(conversations)
  const loadConversationsRef = useRef(() => {})
  const scrollToEndRef = useRef(true)
  const loadingOlderRef = useRef(false)
  const lastReadAtRef = useRef(new Map())
  useEffect(() => {
    activeIdRef.current = activeId
    scrollToEndRef.current = true
    setReplyTo(null)
    setActionMessage(null)
    setForwardMessage(null)
    setEditMessage(null)
    setDeleteConfirmMsg(null)
    setTagsManageOpen(false)
    setTagBusyIds(new Set())
  }, [activeId])

  // Trava scroll do body no iOS enquanto a thread está full-screen (evita buraco preto / bounce).
  useEffect(() => {
    if (!isMobileLayout || !activeId) return undefined
    const prevOverflow = document.body.style.overflow
    const prevPos = document.body.style.position
    const prevTop = document.body.style.top
    const prevWidth = document.body.style.width
    const scrollY = window.scrollY || 0
    document.body.style.overflow = 'hidden'
    document.body.style.position = 'fixed'
    document.body.style.top = `-${scrollY}px`
    document.body.style.width = '100%'
    return () => {
      document.body.style.overflow = prevOverflow
      document.body.style.position = prevPos
      document.body.style.top = prevTop
      document.body.style.width = prevWidth
      window.scrollTo(0, scrollY)
    }
  }, [isMobileLayout, activeId])

  // Teclado abriu: rola pro fim só depois do settle (evita “sobe e volta” no meio da animação).
  const prevKeyboardOpenRef = useRef(false)
  useEffect(() => {
    if (!isMobileLayout || !activeId) {
      prevKeyboardOpenRef.current = false
      return
    }
    const justOpened = vvKeyboardOpen && !prevKeyboardOpenRef.current
    prevKeyboardOpenRef.current = vvKeyboardOpen
    if (!justOpened) return
    const t = window.setTimeout(() => {
      const el = threadRef.current
      if (!el) return
      // Só mexe se ainda não estiver perto do fim
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight
      if (dist > 24) el.scrollTop = el.scrollHeight
    }, 260)
    return () => window.clearTimeout(t)
  }, [isMobileLayout, activeId, vvKeyboardOpen])

  useEffect(() => {
    conversationsRef.current = conversations
  }, [conversations])

  const listParams = useMemo(() => {
    const params = { includeTotal: 0 }
    if (query.trim()) params.q = query.trim()
    if (tagFilter) params.tagId = tagFilter
    if (stageFilter) params.stageId = stageFilter
    if (isOrgOwner && sellerFilter) params.sellerUserId = sellerFilter
    return params
  }, [query, tagFilter, stageFilter, sellerFilter, isOrgOwner])

  const markReadDebounced = useCallback((conversationId) => {
    if (isGroupChatId(conversationId)) return
    const conv = conversationsRef.current.find((c) => c.id === conversationId)
    if (!conv?.unreadCount) return
    const now = Date.now()
    const last = lastReadAtRef.current.get(conversationId) || 0
    if (now - last < 2000) return
    lastReadAtRef.current.set(conversationId, now)
    markCrmConversationRead(conversationId)
      .then(({ data: d }) => {
        if (d.conversation) {
          setConversations((prev) => prev.map((c) => (c.id === conversationId ? d.conversation : c)))
        }
      })
      .catch(() => {})
  }, [])

  const chatList = useMemo(() => {
    const groupItems = dedupeGroupsByJid(monitoredGroups, user?.id).map(groupToListItem)
    return sortChatListItems([...conversations, ...groupItems])
  }, [conversations, monitoredGroups, user?.id])

  const active = useMemo(() => chatList.find((c) => c.id === activeId) || null, [chatList, activeId])
  const activeIsGroup = active?.kind === 'group'

  const monitoredGroupCount = useMemo(
    () => dedupeGroupsByJid(monitoredGroups, user?.id).length,
    [monitoredGroups, user?.id],
  )

  const displayedConversations = useMemo(() => {
    const term = query.trim().toLowerCase()
    const scope = {
      userId: user?.id,
      isOrgOwner,
      filterSellerUserId: sellerFilter || '',
      orgUserIds,
    }

    const filterGroup = (c) => {
      if (sellerFilter && c.ownerUserId && c.ownerUserId !== sellerFilter) return false
      if (!term) return true
      const name = (c.contact?.name || '').toLowerCase()
      const preview = (c.lastMessagePreview || '').toLowerCase()
      return name.includes(term) || preview.includes(term)
    }

    if (groupsOnly) {
      return sortChatListItems(
        dedupeGroupsByJid(monitoredGroups, user?.id)
          .map(groupToListItem)
          .filter(filterGroup),
      )
    }

    let direct = conversations.filter((c) => isConversationInScope(c, scope))
    if (unidentifiedOnly) {
      // Sem telefone / só LID / sem nome utilizável — buraco estilo Bina.
      direct = direct.filter((c) => {
        const contact = c.contact
        if (!contact) return true
        if (contactNeedsIdentification(contact)) return true
        if (contact.isLid) return true
        if (!contact.phone && /@lid$/i.test(String(contact.remoteJid || ""))) return true
        if (!contact.phone) return true
        return false
      })
    }
    // Defesa: conversas CRM antigas com JID de grupo não devem poluir a inbox.
    direct = direct.filter((c) => !String(c.remoteJid || '').endsWith('@g.us'))

    const groups = dedupeGroupsByJid(monitoredGroups, user?.id)
      .map(groupToListItem)
      .filter(filterGroup)
    return sortChatListItems([...groups, ...direct])
  }, [monitoredGroups, conversations, groupsOnly, unidentifiedOnly, query, sellerFilter, user?.id, isOrgOwner, orgUserIds])

  const unidentifiedCount = useMemo(
    () =>
      conversations.filter((c) => {
        const contact = c.contact
        if (!contact) return false
        if (contactNeedsIdentification(contact)) return true
        if (contact.isLid) return true
        if (!contact.phone) return true
        return false
      }).length,
    [conversations],
  )

  const selectableLeadConversations = useMemo(
    () => displayedConversations.filter((c) => c.kind !== 'group' && c.contact?.id),
    [displayedConversations],
  )

  const toggleContactSelect = useCallback((contactId) => {
    if (!contactId) return
    setSelectedContactIds((prev) => {
      const next = new Set(prev)
      if (next.has(contactId)) next.delete(contactId)
      else next.add(contactId)
      return next
    })
  }, [])

  const selectAllVisibleLeads = useCallback(() => {
    setSelectedContactIds(new Set(selectableLeadConversations.map((c) => c.contact.id)))
  }, [selectableLeadConversations])

  const clearLeadSelection = useCallback(() => {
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
      if (active?.contact?.id && deletedIds.has(active.contact.id)) {
        setActiveId(null)
        setMessages([])
      }
      const deleted = data?.deleted ?? deletedIds.size
      toastRef.current.success(`${deleted} lead(s) excluído(s).`)
      if (data?.notFound?.length) {
        toastRef.current.info(`${data.notFound.length} lead(s) já não existiam.`)
      }
    } catch (err) {
      toastRef.current.error(err?.response?.data?.message || 'Falha ao excluir leads.')
    } finally {
      setDeletingLeads(false)
    }
  }, [selectedContactIds, active?.contact?.id])

  // ------------------------------------------------ carregamento

  useEffect(() => {
    if (!user) return
    if (!hasSeenChatOnboarding(user)) setShowOnboarding(true)
  }, [user])

  const loadConversations = useCallback(async () => {
    const seq = ++listLoadSeq.current
    const requestUserId = user?.id
    const hasData = conversationsRef.current.length > 0
    if (!hasData) setLoadingList(true)
    else setRefreshingList(true)
    try {
      const [convRes, groupsRes] = await Promise.allSettled([
        getCrmConversations({ ...listParams, limit: CONV_LIST_INITIAL, offset: 0 }),
        getGroups(),
      ])
      if (seq !== listLoadSeq.current) return
      if (requestUserId !== userIdRef.current) return
      if (convRes.status === 'fulfilled') {
        const rows = convRes.value.data.conversations || []
        conversationsFetchedRef.current = rows.length
        setHasMoreConversations(rows.length >= CONV_LIST_INITIAL)
        setConversations((prev) => {
          const active = activeIdRef.current
          if (!active || isGroupChatId(active) || rows.some((c) => c.id === active)) return rows
          // Deep link (Vendas/Kanban): mantém conversa ativa mesmo fora do top da inbox.
          // Dono pode manter inbox de membro da org; vendedor nunca mantém alheia.
          const kept = prev.find((c) => c.id === active)
          if (!kept) return rows
          if (
            !canKeepActiveConversation(kept, {
              userId: requestUserId,
              isOrgOwner: scopeRef.current.isOrgOwner,
              orgUserIds: scopeRef.current.orgUserIds,
            })
          ) {
            return rows
          }
          return [kept, ...rows]
        })
        mirrorConversationsListCache(rows, listParams, requestUserId)
      }
      if (groupsRes.status === 'fulfilled') {
        const preferred = user?.id || null
        setAllMonitoredGroups(
          dedupeGroupsByJid((groupsRes.value.data.groups || []).filter(isMonitoredGroup), preferred),
        )
      }
      if (convRes.status === 'rejected') throw convRes.reason
    } catch (err) {
      if (seq !== listLoadSeq.current) return
      if (requestUserId !== userIdRef.current) return
      // Poll/refresh em background: não assusta com toast se a inbox já está na tela.
      // (Timeout comum enquanto várias mídias baixam em paralelo.)
      const alreadyLoaded = conversationsRef.current.length > 0
      if (alreadyLoaded) {
        console.warn('[chat] inbox refresh failed:', err?.message || err)
        return
      }
      const now = Date.now()
      if (now - listErrorAt.current > 10000) {
        listErrorAt.current = now
        toastRef.current.error('Falha ao carregar conversas.')
      }
    } finally {
      if (seq === listLoadSeq.current && requestUserId === userIdRef.current) {
        setLoadingList(false)
        setRefreshingList(false)
      }
    }
  }, [listParams, user?.id])

  const loadMoreConversations = useCallback(async () => {
    if (loadingMoreConversations || !hasMoreConversations || groupsOnly) return
    setLoadingMoreConversations(true)
    const seq = listLoadSeq.current
    const requestUserId = user?.id
    try {
      const offset = conversationsFetchedRef.current
      const { data } = await getCrmConversations({
        ...listParams,
        limit: CONV_LIST_PAGE,
        offset,
      })
      if (seq !== listLoadSeq.current) return
      if (requestUserId !== userIdRef.current) return
      const rows = data.conversations || []
      conversationsFetchedRef.current = offset + rows.length
      setHasMoreConversations(rows.length >= CONV_LIST_PAGE)
      if (!rows.length) return
      setConversations((prev) => {
        const ids = new Set(prev.map((c) => c.id))
        const unique = rows.filter((c) => !ids.has(c.id))
        const next = [...prev, ...unique]
        mirrorConversationsListCache(next, listParams, requestUserId)
        return next
      })
    } catch {
      toastRef.current.error('Falha ao carregar mais conversas.')
    } finally {
      setLoadingMoreConversations(false)
    }
  }, [loadingMoreConversations, hasMoreConversations, groupsOnly, listParams, user?.id])

  loadConversationsRef.current = loadConversations

  // Poll leve da inbox 1:1 — cobre socket morto / eventos perdidos sem precisar reconnect WA.
  useEffect(() => {
    if (groupsOnly) return undefined
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      loadConversationsRef.current()
    }
    const id = setInterval(tick, INBOX_POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [groupsOnly])

  useEffect(() => {
    const preferred = user?.id || null
    const refreshGroups = () => {
      getGroups()
        .then(({ data }) =>
          setAllMonitoredGroups(dedupeGroupsByJid((data.groups || []).filter(isMonitoredGroup), preferred)),
        )
        .catch(() => {})
    }
    refreshGroups()
    const id = setInterval(refreshGroups, 30000)
    return () => clearInterval(id)
  }, [user?.id])

  useEffect(() => {
    if (!sellerFilter) {
      setMonitoredGroups(allMonitoredGroups)
      return
    }
    // Sem ownerUserId não mistura — só grupos daquele membro
    setMonitoredGroups(allMonitoredGroups.filter((g) => g.ownerUserId === sellerFilter))
  }, [allMonitoredGroups, sellerFilter])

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

  // Troca de membro/tag/estágio: zera lista e thread (não na digitação da busca).
  // Não depende de setSearchParams — no RR7 a referência muda com a URL e re-disparava
  // este efeito ao abrir conversa (limpava activeId e a lista 1:1; sobravam só grupos).
  useEffect(() => {
    if (!filtersMountedRef.current) {
      filtersMountedRef.current = true
      return
    }
    setConversations([])
    conversationsFetchedRef.current = 0
    setHasMoreConversations(false)
    setActiveId(null)
    setMessages([])
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('c')
        return next
      },
      { replace: true },
    )
    setLoadingList(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setSearchParams propositalmente omitido
  }, [sellerFilter, tagFilter, stageFilter])

  // Troca de conta: zera estado local imediatamente (Outlet key já remonta; defesa extra).
  useEffect(() => {
    listLoadSeq.current += 1
    setConversations([])
    conversationsFetchedRef.current = 0
    setHasMoreConversations(false)
    setMessages([])
    setActiveId(null)
    setSyncJob(null)
    setAllMonitoredGroups([])
    setMonitoredGroups([])
    setLoadingList(true)
  }, [user?.id])

  useEffect(() => {
    const cached = getCachedConversationsList(listParams, user?.id)
    if (cached?.length) {
      setConversations(cached)
      setLoadingList(false)
    }
    const t = setTimeout(loadConversations, query ? 350 : 0)
    return () => clearTimeout(t)
  }, [loadConversations, query, listParams, user?.id])

  useEffect(() => {
    const boot = getCrmBootstrapCache(user?.id)
    if (boot) {
      if (boot.tags) setTags(boot.tags)
      if (boot.stages) setStages(boot.stages)
      if (boot.agents) setAgents(boot.agents)
      if (boot.quickReplies) setQuickReplies(boot.quickReplies)
      if (boot.waConnected != null) setWaConnected(boot.waConnected)
      if (boot.waSyncStale != null) setWaSyncStale(Boolean(boot.waSyncStale))
    }
    const requestUserId = user?.id
    Promise.allSettled([getCrmTags(), getCrmStages(), getCrmAgents(), getCrmQuickReplies(), getCrmSyncStatus(), getWhatsAppStatus()]).then(
      ([t, s, a, q, sync, wa]) => {
        if (requestUserId !== userIdRef.current) return
        const next = {}
        if (t.status === 'fulfilled') {
          setTags(t.value.data.tags || [])
          next.tags = t.value.data.tags || []
        }
        if (s.status === 'fulfilled') {
          setStages(s.value.data.stages || [])
          next.stages = s.value.data.stages || []
        }
        getCrmQuadros()
          .then(async ({ data }) => {
            if (requestUserId !== userIdRef.current) return
            if (!data?.habilitado || !(data.quadros || []).some((q) => !q.arquivado)) return
            const all = await getCrmStages({ quadroId: 'all' })
            if (requestUserId !== userIdRef.current) return
            setStages(all.data.stages || [])
            setChatQuadros(data.quadros)
          })
          .catch(() => {})
        if (a.status === 'fulfilled') {
          setAgents(a.value.data.agents || [])
          next.agents = a.value.data.agents || []
          next.aiConfigured = Boolean(a.value.data.aiConfigured)
          next.aiKeyLast4 = a.value.data.aiKeyLast4 || null
          next.aiStatusLoaded = true
        }
        if (q.status === 'fulfilled') {
          setQuickReplies(q.value.data.quickReplies || [])
          next.quickReplies = q.value.data.quickReplies || []
        }
        if (sync.status === 'fulfilled') setSyncJob(sync.value.data.job || null)
        if (wa.status === 'fulfilled') {
          const connected = Boolean(wa.value.data?.connected)
          const syncState = String(wa.value.data?.syncState || '').toLowerCase()
          const stale = Boolean(
            connected &&
              (wa.value.data?.stale === true ||
                wa.value.data?.syncDead === true ||
                syncState === 'needs_qr' ||
                syncState === 'dead'),
          )
          setWaConnected(connected)
          setWaSyncStale(stale)
          next.waConnected = connected
          next.waSyncStale = stale
        }
        setCrmBootstrapCache(next, requestUserId)
      },
    )
  }, [user?.id])

  useEffect(() => {
    if (!waConnected || profilesRefreshDoneThisSession()) return
    markProfilesRefreshDone()
    const t = setTimeout(() => {
      refreshCrmProfiles().catch(() => {})
    }, 4000)
    return () => clearTimeout(t)
  }, [waConnected])

  useEffect(() => {
    if (!activeId || !waConnected) return undefined
    const t = setTimeout(() => {
      warmUpAudioRecording().catch(() => {})
    }, 600)
    return () => clearTimeout(t)
  }, [activeId, waConnected])

  // Poll do status de sync enquanto job ativo (fallback se socket cair)
  useEffect(() => {
    const active = syncJob && ['running', 'rate_limited'].includes(syncJob.status)
    if (!active) return undefined
    const poll = () => {
      getCrmSyncStatus()
        .then(({ data }) => {
          if (data.job) setSyncJob(data.job)
        })
        .catch(() => {})
    }
    poll()
    const id = setInterval(poll, 5000)
    return () => clearInterval(id)
  }, [syncJob?.id, syncJob?.status])

  const fetchMessagesPage = useCallback(async (conversationId, params = {}) => {
    const { data } = await getCrmConversationMessages(conversationId, params)
    return { messages: data.messages || [], hasMore: Boolean(data.hasMore) }
  }, [])

  const fetchGroupMessagesPage = useCallback(async (groupJid) => {
    const { data } = await getGroupMessages(groupJid, 100)
    const rows = (data.messages || []).map(mapGroupMessageToChat).reverse()
    return { messages: rows, hasMore: false, groupName: data.groupName }
  }, [])

  const refreshGroupInList = useCallback((groupJid, patch) => {
    setAllMonitoredGroups((prev) =>
      prev.map((g) => (g.id === groupJid ? { ...g, ...patch } : g)),
    )
  }, [])

  const prefetchConversation = useCallback(
    (conversationId) => {
      if (isGroupChatId(conversationId)) return
      prefetchConversationMessages(conversationId, (id, params) => fetchMessagesPage(id, params), userIdRef.current)
    },
    [fetchMessagesPage],
  )

  const openConversation = useCallback(
    async (id) => {
      setActiveId(id)
      // Mobile: painel do contato fechado por padrão (abre pelo ⋮). Desktop inalterado.
      if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches) {
        setShowPanel(false)
      }
      // Passar o id cru: o router codifica uma vez. encodeURIComponent duplo quebrava o ?c=
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          if (id) next.set('c', id)
          else next.delete('c')
          return next
        },
        { replace: true },
      )

      if (isGroupChatId(id)) {
        const groupJid = parseGroupChatId(id)
        setMessages([])
        setHasMore(false)
        setLoadingMessages(true)
        setRefreshingMessages(false)
        try {
          const fresh = await fetchGroupMessagesPage(groupJid)
          if (activeIdRef.current !== id) return
          setMessages(fresh.messages)
          setHasMore(false)
        } catch {
          if (activeIdRef.current === id) {
            toastRef.current.error('Falha ao carregar mensagens do grupo.')
          }
        } finally {
          if (activeIdRef.current === id) {
            setLoadingMessages(false)
            setRefreshingMessages(false)
          }
        }
        return
      }

      // Deep link (Vendas/Kanban/alerta): garantir que a conversa exista na lista
      // mesmo fora do top da inbox — senão a UI fica em "Selecione uma conversa".
      if (!conversationsRef.current.some((c) => c.id === id)) {
        try {
          const { data } = await getCrmConversation(id)
          if (activeIdRef.current !== id) return
          const convo = data?.conversation
          // GET /conversations/:id já passou pelo dataScope do backend.
          // Só rejeita no client se for claramente fora do escopo (vendedor / outra org).
          if (
            convo &&
            !canKeepActiveConversation(convo, {
              userId: userIdRef.current,
              isOrgOwner: scopeRef.current.isOrgOwner,
              orgUserIds: scopeRef.current.orgUserIds,
            })
          ) {
            setActiveId(null)
            setSearchParams(
              (prev) => {
                const next = new URLSearchParams(prev)
                next.delete('c')
                return next
              },
              { replace: true },
            )
            return
          }
          if (convo) {
            setConversations((prev) => {
              if (prev.some((c) => c.id === id)) return prev
              return [convo, ...prev]
            })
          }
        } catch {
          // 404 = conversa de outra conta ou apagada — limpa URL residual.
          if (activeIdRef.current === id) {
            setActiveId(null)
            setMessages([])
            setSearchParams(
              (prev) => {
                const next = new URLSearchParams(prev)
                next.delete('c')
                return next
              },
              { replace: true },
            )
          }
          return
        }
      }

      const cacheUserId = userIdRef.current
      const cached = getCachedConversationMessages(id, cacheUserId)
      if (cached?.messages?.length) {
        setMessages(cached.messages)
        setHasMore(cached.hasMore)
        setLoadingMessages(false)
        setRefreshingMessages(true)
      } else {
        setMessages([])
        setHasMore(false)
        setLoadingMessages(true)
        setRefreshingMessages(false)
      }

      try {
        const fresh = await fetchConversationMessagesCached(
          id,
          (convId, params) => fetchMessagesPage(convId, params),
          {
            force: true,
            userId: cacheUserId,
            onUpdated: (entry) => {
              if (activeIdRef.current !== id) return
              if (cacheUserId !== userIdRef.current) return
              setMessages(entry.messages)
              setHasMore(entry.hasMore)
            },
          },
        )
        if (activeIdRef.current !== id) return
        setMessages(fresh.messages)
        setHasMore(fresh.hasMore)
        markReadDebounced(id)
      } catch {
        if (activeIdRef.current === id && !cached?.messages?.length) {
          toastRef.current.error('Falha ao carregar mensagens.')
        }
      } finally {
        if (activeIdRef.current === id) {
          setLoadingMessages(false)
          setRefreshingMessages(false)
        }
      }
    },
    [setSearchParams, fetchMessagesPage, fetchGroupMessagesPage, markReadDebounced],
  )

  const closeMobileThread = useCallback(() => {
    setActiveId(null)
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('c')
        return next
      },
      { replace: true },
    )
  }, [setSearchParams])

  // Deep link (?c=): sempre carregar mensagens na montagem.
  // activeId já pode vir da URL — não pular openConversation nesse caso (Kanban → Chat ficava vazio).
  useEffect(() => {
    const raw = searchParams.get('c')
    if (!raw) return
    let fromUrl = raw
    try {
      fromUrl = decodeURIComponent(raw)
    } catch {
      /* raw já ok */
    }
    if (fromUrl) openConversation(fromUrl)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Troca de ?c= sem remount (ex.: alerta → outra conversa já estando no Chat).
  useEffect(() => {
    const raw = searchParams.get('c')
    if (!raw) return
    let fromUrl = raw
    try {
      fromUrl = decodeURIComponent(raw)
    } catch {
      /* raw já ok */
    }
    if (fromUrl && fromUrl !== activeIdRef.current) openConversation(fromUrl)
  }, [searchParams, openConversation])

  // Deep link do rascunho SDR (?sdrDraft=) → foca o card.
  useEffect(() => {
    const draftId = searchParams.get('sdrDraft')
    if (!draftId) return undefined
    const t = setTimeout(() => {
      const el = document.getElementById(`sdr-draft-${draftId}`)
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 400)
    return () => clearTimeout(t)
  }, [searchParams, activeId])

  // Poll da inbox às vezes tira a conversa deep-linked do state → thread some ao “rolar”.
  // Reanexa se activeId ainda aponta para ela.
  const activeInConversations = useMemo(
    () => Boolean(activeId && !isGroupChatId(activeId) && conversations.some((c) => c.id === activeId)),
    [activeId, conversations],
  )
  useEffect(() => {
    if (!activeId || isGroupChatId(activeId) || activeInConversations) return undefined
    let cancelled = false
    getCrmConversation(activeId)
      .then(({ data }) => {
        if (cancelled || activeIdRef.current !== activeId) return
        const convo = data?.conversation
        if (!convo) return
        if (
          !canKeepActiveConversation(convo, {
            userId: userIdRef.current,
            isOrgOwner: scopeRef.current.isOrgOwner,
            orgUserIds: scopeRef.current.orgUserIds,
          })
        ) {
          return
        }
        setConversations((prev) => {
          if (prev.some((c) => c.id === activeId)) return prev
          return [convo, ...prev]
        })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeId, activeInConversations])

  useEffect(() => {
    if (!activeId || !isGroupChatId(activeId)) return undefined
    const groupJid = parseGroupChatId(activeId)
    const poll = () => {
      fetchGroupMessagesPage(groupJid)
        .then((fresh) => {
          if (activeIdRef.current !== activeId) return
          setMessages(fresh.messages)
        })
        .catch(() => {})
      getGroups()
        .then(({ data }) => {
          const group = (data.groups || []).find((g) => g.id === groupJid)
          if (group && isMonitoredGroup(group)) {
            refreshGroupInList(groupJid, {
              lastMessage: group.lastMessage,
              lastMessageAt: group.lastMessageAt,
              name: group.name,
              image: group.image,
              memberCount: group.memberCount,
            })
          }
        })
        .catch(() => {})
    }
    const intervalId = setInterval(poll, 10000)
    return () => clearInterval(intervalId)
  }, [activeId, fetchGroupMessagesPage, refreshGroupInList])

  const loadOlder = useCallback(async () => {
    if (!activeId || activeIsGroup || !messages.length || loadingOlder) return
    loadingOlderRef.current = true
    scrollToEndRef.current = false
    setLoadingOlder(true)
    try {
      const before = messages[0]?.timestamp
      const result = await fetchMessagesPage(activeId, { limit: 50, before })
      setMessages((prev) => {
        const ids = new Set(prev.map((m) => m.id))
        const unique = result.messages.filter((m) => !ids.has(m.id))
        const next = [...unique, ...prev]
        setCachedConversationMessages(activeId, { messages: next, hasMore: result.hasMore }, userIdRef.current)
        return next
      })
      setHasMore(result.hasMore)
    } catch {
      toastRef.current.error('Falha ao carregar histórico.')
    } finally {
      loadingOlderRef.current = false
      setLoadingOlder(false)
    }
  }, [activeId, activeIsGroup, messages, loadingOlder, fetchMessagesPage])

  // ------------------------------------------------ tempo real

  useEffect(() => {
    const offMessage = onSocketEvent('crm:message', ({ conversationId, message, conversation }) => {
      if (conversation && isConversationInScope(conversation, scopeRef.current)) {
        setConversations((prev) => {
          const current = prev.find((c) => c.id === conversation.id)
          const merged = mergeIncomingConversation(current, conversation)
          const rest = prev.filter((c) => c.id !== conversation.id)
          return [merged, ...rest]
        })
      }
      if (conversationId === activeIdRef.current && message) {
        scrollToEndRef.current = true
        setMessages((prev) => {
          const idx = prev.findIndex(
            (m) => m.id === message.id || (message.messageId && m.messageId === message.messageId),
          )
          if (idx !== -1) {
            const next = [...prev]
            next[idx] = { ...next[idx], ...message }
            return next
          }
          appendCachedMessage(conversationId, message, userIdRef.current)
          return [...prev, message]
        })
        markReadDebounced(conversationId)
      }
    })
    const offStatus = onSocketEvent('crm:message_status', ({ conversationId, message }) => {
      if (!message || conversationId !== activeIdRef.current) return
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === message.id || m.messageId === message.messageId)
        if (idx === -1) return prev
        const next = [...prev]
        next[idx] = { ...next[idx], ...message }
        return next
      })
    })
    const offDeliveryFailed = onSocketEvent('crm:delivery_failed', ({ conversationId, error }) => {
      if (conversationId !== activeIdRef.current) return
      toastRef.current.error(error || 'Fluxo/automação não conseguiu enviar a mensagem.')
    })
    const offConvo = onSocketEvent('crm:conversation', ({ conversation }) => {
      if (!conversation || !isConversationInScope(conversation, scopeRef.current)) return
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === conversation.id)
        if (!exists) return [conversation, ...prev]
        return prev.map((c) => (c.id === conversation.id ? mergeIncomingConversation(c, conversation) : c))
      })
    })
    const offSync = onSocketEvent('crm:sync', ({ job }) => {
      setSyncJob(job)
      if (job?.status === 'done') {
        toastRef.current.success('Sincronização concluída.')
        loadConversationsRef.current()
        runBackgroundAvatarSweep(conversationsRef.current)
      } else if (job?.status === 'partial' && job?.discoveryStatus === 'empty_store') {
        toastRef.current.info(
          job.error ||
            'Sessão sem histórico na API. Se o CRM continuar atrasado, use Reconectar na tela Conectar.',
        )
        loadConversationsRef.current()
      } else if (job?.status === 'partial' && job?.finishedAt) {
        toastRef.current.info('Sincronização parcial concluída — você pode continuar depois.')
        loadConversationsRef.current()
      }
    })
    const offHandoff = onSocketEvent('crm:handoff', () => {
      toastRef.current.info('Uma conversa foi transferida da IA para atendimento humano.', 'Transferência')
      loadConversationsRef.current()
    })
    const offSdrDraft = onSocketEvent('crm:sdr_draft', (payload) => {
      if (payload?.conversationId !== activeIdRef.current) return
      // Rascunho enviado → força refresh da thread (não depender só de crm:message).
      if (payload?.draft?.status === 'sent') {
        scrollToEndRef.current = true
        fetchMessagesPage(payload.conversationId, { limit: 50 })
          .then((result) => {
            if (result?.messages && activeIdRef.current === payload.conversationId) {
              setMessages(result.messages)
            }
          })
          .catch(() => {})
      }
    })
    const offTagMeta = onSocketEvent('crm:tag_meta', ({ contactId, metaTracking }) => {
      // Mesmo payload que a resposta HTTP do add-tag — dedupe evita toast duplo.
      showTagMetaToast(metaTracking, contactId)
    })
    const offRemoved = onSocketEvent('crm:conversation_removed', ({ conversationId, contactId }) => {
      setConversations((prev) =>
        prev.filter((c) => c.id !== conversationId && c.contact?.id !== contactId),
      )
      if (contactId) {
        setSelectedContactIds((prev) => {
          if (!prev.has(contactId)) return prev
          const next = new Set(prev)
          next.delete(contactId)
          return next
        })
      }
      if (
        activeIdRef.current === conversationId ||
        conversationsRef.current.find((c) => c.id === activeIdRef.current)?.contact?.id === contactId
      ) {
        setActiveId(null)
        setMessages([])
      }
    })
    const offReconnect = onSocketReconnect(() => {
      loadConversationsRef.current()
      const id = activeIdRef.current
      if (!id || isGroupChatId(id)) return
      fetchMessagesPage(id, { limit: 50 })
        .then((result) => {
          if (activeIdRef.current !== id) return
          setMessages(result.messages)
          setHasMore(result.hasMore)
          setCachedConversationMessages(id, { messages: result.messages, hasMore: result.hasMore }, userIdRef.current)
        })
        .catch(() => {})
    })
    return () => {
      offMessage()
      offStatus()
      offDeliveryFailed()
      offConvo()
      offSync()
      offHandoff()
      offSdrDraft()
      offTagMeta()
      offRemoved()
      offReconnect()
    }
  }, [markReadDebounced, fetchMessagesPage, showTagMetaToast])

  useEffect(() => {
    scrollToEndRef.current = true
    requestAnimationFrame(() => {
      listEndRef.current?.scrollIntoView({ behavior: 'auto' })
    })
  }, [activeId])

  useEffect(() => {
    if (!messages.length || loadingOlderRef.current || !scrollToEndRef.current) return
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length])

  useEffect(() => {
    setNotesDraft(active?.contact?.notes || '')
    setNameDraft(active?.contact?.savedName || '')
  }, [activeId, active?.contact?.notes, active?.contact?.savedName])

  // ------------------------------------------------ ações

  const handleSend = useCallback(async (attachmentOverride = null) => {
    const body = draft.trim()
    const activeAttachment = attachmentOverride || attachment
    if ((!body && !activeAttachment) || !activeId || sending) return

    // Congela o destino no momento do envio — após await a UI pode estar em outra conversa.
    const sentToId = activeId

    if (isGroupChatId(sentToId)) {
      const groupJid = parseGroupChatId(sentToId)
      if (activeAttachment && !['image', 'video', 'audio', 'document'].includes(activeAttachment.type)) {
        toastRef.current.error('Tipo de arquivo não suportado no grupo.')
        return
      }

      const tempId = `temp-${Date.now()}`
      const optimistic = {
        id: tempId,
        conversationId: sentToId,
        fromMe: true,
        type: activeAttachment?.type || 'text',
        mediaKind: activeAttachment?.type || null,
        mediaMime: activeAttachment?.mime || null,
        mediaDuration: activeAttachment?.durationSeconds || null,
        body: body || activeAttachment?.name || '',
        timestamp: new Date().toISOString(),
        source: 'group',
      }

      if (activeAttachment?.base64) {
        primeCrmMessageMediaCache(tempId, activeAttachment.mime, activeAttachment.base64)
      }

      scrollToEndRef.current = true
      setMessages((prev) => [...prev, optimistic])

      const savedDraft = draft
      const savedAttachment = activeAttachment
      setDraft('')
      if (activeAttachment) revokeAudioPreview(activeAttachment)
      setAttachment(null)
      setSending(true)

      try {
        await sendMessage({
          groupIds: [groupJid],
          body,
          mediaType: savedAttachment?.type || 'none',
          mediaBase64: savedAttachment?.base64,
          mediaMime: savedAttachment?.mime,
          mediaName: savedAttachment?.name,
        })
        toastRef.current.success('Mensagem enviada ao grupo.')
        refreshGroupInList(groupJid, {
          lastMessage: body || savedAttachment?.name || 'Mídia',
          lastMessageAt: new Date().toISOString(),
        })
        window.setTimeout(async () => {
          try {
            const fresh = await fetchGroupMessagesPage(groupJid)
            if (activeIdRef.current !== groupChatId(groupJid)) return
            setMessages(fresh.messages)
          } catch {
            if (activeIdRef.current === sentToId) {
              setMessages((prev) => prev.filter((m) => m.id !== tempId))
            }
          }
        }, 2500)
      } catch (err) {
        if (activeIdRef.current === sentToId) {
          setMessages((prev) => prev.filter((m) => m.id !== tempId))
          setDraft(savedDraft)
          if (savedAttachment) setAttachment(savedAttachment)
        }
        toastRef.current.error(err?.response?.data?.message || 'Falha ao enviar mensagem ao grupo.')
      } finally {
        setSending(false)
        if (activeIdRef.current === sentToId) inputRef.current?.focus()
      }
      return
    }

    const tempId = `temp-${Date.now()}`
    const quotedSnapshot = replyTo
    const optimistic = {
      id: tempId,
      conversationId: sentToId,
      fromMe: true,
      type: activeAttachment?.type || 'text',
      mediaKind: activeAttachment?.type || null,
      body: body || activeAttachment?.name || '',
      mediaMime: activeAttachment?.mime || null,
      mediaDuration: activeAttachment?.durationSeconds || null,
      status: 'pending',
      timestamp: new Date().toISOString(),
      quoted: quotedSnapshot
        ? {
            messageId: quotedSnapshot.messageId || quotedSnapshot.id,
            fromMe: Boolean(quotedSnapshot.fromMe),
            body: String(quotedSnapshot.body || '').slice(0, 200) || 'Mensagem',
          }
        : null,
    }

    // Pré-carrega áudio/mídia na bolha otimista (evita “Áudio indisponível” no iPhone)
    if (activeAttachment?.base64) {
      primeCrmMessageMediaCache(tempId, activeAttachment.mime, activeAttachment.base64)
    }

    scrollToEndRef.current = true
    setMessages((prev) => [...prev, optimistic])
    appendCachedMessage(sentToId, optimistic, userIdRef.current)

    const savedDraft = draft
    const savedAttachment = activeAttachment
    const savedQuotedId = quotedSnapshot?.id || quotedSnapshot?.messageId || null
    setDraft('')
    setReplyTo(null)
    if (activeAttachment) revokeAudioPreview(activeAttachment)
    setAttachment(null)
    setSending(true)

    try {
      const payload = { body }
      if (savedAttachment) {
        payload.mediaType = savedAttachment.type
        payload.mediaBase64 = savedAttachment.base64
        payload.mediaMime = savedAttachment.mime
        payload.mediaName = savedAttachment.name
      }
      if (savedQuotedId) payload.quotedMessageId = savedQuotedId
      const { data } = await sendCrmMessage(sentToId, payload)
      if (data.message) {
        if (savedAttachment?.base64) {
          primeCrmMessageMediaCache(data.message.id, savedAttachment.mime, savedAttachment.base64)
        }
        // Cache sempre na conversa de origem; UI só se ainda estivermos nela.
        replaceCachedMessage(sentToId, tempId, data.message, userIdRef.current)
        if (activeIdRef.current === sentToId) {
          setMessages((prev) => {
            const withoutTemp = prev.filter((m) => m.id !== tempId)
            if (withoutTemp.some((m) => m.id === data.message.id)) return withoutTemp
            return [...withoutTemp, data.message]
          })
        }
      } else {
        removeCachedMessage(sentToId, tempId, userIdRef.current)
        if (activeIdRef.current === sentToId) {
          setMessages((prev) => prev.filter((m) => m.id !== tempId))
        }
      }
      if (data.conversation) {
        setConversations((prev) => {
          const rest = prev.filter((c) => c.id !== data.conversation.id)
          return [data.conversation, ...rest]
        })
      }
    } catch (err) {
      removeCachedMessage(sentToId, tempId, userIdRef.current)
      if (activeIdRef.current === sentToId) {
        setMessages((prev) => prev.filter((m) => m.id !== tempId))
        setDraft(savedDraft)
        if (savedAttachment) setAttachment(savedAttachment)
      }
      toastRef.current.error(err?.response?.data?.message || 'Falha ao enviar mensagem.')
    } finally {
      setSending(false)
      if (activeIdRef.current === sentToId) inputRef.current?.focus()
    }
  }, [draft, attachment, activeId, sending, fetchGroupMessagesPage, refreshGroupInList])

  const handleSendRef = useRef(handleSend)
  handleSendRef.current = handleSend

  const handleFile = useCallback((file, options = {}) => {
    if (!file) return
    const type = mediaTypeFromMime(file.type, file.name)
    if (type === 'none') {
      toastRef.current.error('Envie imagem, vídeo (MP4/MOV), áudio ou PDF.')
      return
    }
    if (type === 'video') {
      if (!isAcceptedChatVideo(file)) {
        toastRef.current.error('Use vídeo em MP4 ou MOV.')
        return
      }
      if (file.size > VIDEO_MAX_BYTES) {
        toastRef.current.error(`Vídeo grande demais. Limite: ${videoMaxLabel}.`)
        return
      }
    }
    if (type === 'audio' && file.size > AUDIO_MAX_BYTES) {
      toastRef.current.error(`Áudio grande demais. Limite: ${audioMaxLabel}.`)
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const base64 = stripBase64Payload(reader.result)
      let mime = file.type || (type === 'image' ? 'image/jpeg' : file.type)
      // iOS: galeria manda quicktime/.MOV — preserva mime real p/ o backend converter.
      if (type === 'video' && !mime) {
        if (/\.mov$/i.test(file.name || '')) mime = 'video/quicktime'
        else if (/\.m4v$/i.test(file.name || '')) mime = 'video/x-m4v'
        else mime = 'video/mp4'
      }
      const next = { base64, mime, name: file.name, type }
      if (options.autoSend) {
        void handleSendRef.current(next)
        return
      }
      setAttachment(next)
    }
    reader.readAsDataURL(file)
  }, [])

  /** Print/Ctrl+V: cola imagem do clipboard como anexo (desktop). */
  const handleComposerPaste = useCallback(
    (e) => {
      const items = Array.from(e.clipboardData?.items || [])
      const imageItem = items.find((it) => String(it.type || '').startsWith('image/'))
      if (!imageItem) return
      const blob = imageItem.getAsFile()
      if (!blob) return
      e.preventDefault()
      if (attachment) {
        toastRef.current.error('Remova o anexo atual para colar outra imagem.')
        return
      }
      const ext = String(blob.type || 'image/png').split('/')[1] || 'png'
      const file = new File([blob], `print-${Date.now()}.${ext}`, {
        type: blob.type || 'image/png',
      })
      handleFile(file)
    },
    [attachment, handleFile],
  )

  const syncTextareaHeight = useCallback(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    const max = isMobileLayout ? 96 : 160
    el.style.height = `${Math.min(el.scrollHeight, max)}px`
  }, [isMobileLayout])

  useEffect(() => {
    syncTextareaHeight()
  }, [draft, syncTextareaHeight])

  const updateConversation = useCallback(
    async (payload) => {
      if (!activeId) return
      try {
        const { data } = await patchCrmConversation(activeId, payload)
        if (data.conversation) {
          setConversations((prev) => prev.map((c) => (c.id === data.conversation.id ? data.conversation : c)))
        }
      } catch (err) {
        toastRef.current.error(err?.response?.data?.message || 'Falha ao atualizar conversa.')
      }
    },
    [activeId],
  )

  const saveNotes = useCallback(async () => {
    if (!active?.contact?.id) return
    try {
      const { data } = await patchCrmContact(active.contact.id, { notes: notesDraft })
      if (data.contact) {
        setConversations((prev) =>
          prev.map((c) => (c.id === activeId ? { ...c, contact: { ...c.contact, ...data.contact } } : c)),
        )
        toastRef.current.success('Notas salvas.')
      }
    } catch {
      toastRef.current.error('Falha ao salvar notas.')
    }
  }, [active, notesDraft, activeId])

  const saveContactName = useCallback(async () => {
    const name = nameDraft.trim()
    if (!active?.contact?.id || !name) return
    setSavingContact(true)
    try {
      const { data } = await saveCrmContact(active.contact.id, { name })
      if (data.contact) {
        setConversations((prev) =>
          prev.map((c) => (c.id === activeId ? { ...c, contact: { ...c.contact, ...data.contact } } : c)),
        )
        setNameDraft(data.contact.savedName || name)
      }
      if (data.whatsappSaved) toastRef.current.success(data.message || 'Contato salvo.')
      else toastRef.current.success(data.message || 'Nome salvo.')
    } catch (err) {
      toastRef.current.error(err?.response?.data?.message || 'Falha ao salvar contato.')
    } finally {
      setSavingContact(false)
    }
  }, [active, nameDraft, activeId])

  const reassignContactSeller = useCallback(
    async (sellerUserId) => {
      if (!active?.contact?.id || !sellerUserId || !isOrgOwner) return
      if (sellerUserId === active.userId) return
      const member = orgMembers.find((m) => m.userId === sellerUserId)
      const label = member?.name || 'esse vendedor'
      if (!window.confirm(`Atribuir este lead a ${label}? Ele sai da inbox atual e vai para a de ${label}.`)) {
        return
      }
      setReassigningSeller(true)
      try {
        const { data } = await reassignCrmContact(active.contact.id, { sellerUserId })
        toastRef.current.success(data.message || 'Lead atribuído.')
        if (data.conversation) {
          const next = data.conversation
          setConversations((prev) => {
            const withoutOld = prev.filter(
              (c) => c.id !== activeId && c.contact?.id !== active.contact.id && c.id !== next.id,
            )
            // Se filtro de vendedor ativo e o lead saiu desse filtro, não mantém na lista.
            if (sellerFilter && next.userId !== sellerFilter) {
              return withoutOld
            }
            return [next, ...withoutOld]
          })
          if (next.id !== activeId) {
            setActiveId(next.id)
            setSearchParams(
              (prev) => {
                const p = new URLSearchParams(prev)
                p.set('c', next.id)
                return p
              },
              { replace: true },
            )
          }
        } else {
          setConversations((prev) => prev.filter((c) => c.id !== activeId))
          setActiveId(null)
        }
      } catch (err) {
        toastRef.current.error(err?.response?.data?.message || 'Falha ao atribuir o lead.')
      } finally {
        setReassigningSeller(false)
      }
    },
    [active, activeId, isOrgOwner, orgMembers, sellerFilter, setSearchParams],
  )

  const applyTagToConversations = useCallback((updater) => {
    setConversations((prev) =>
      prev.map((c) => {
        if (!c.contact?.tags?.length) return c
        const nextTags = updater(c.contact.tags)
        if (nextTags === c.contact.tags) return c
        return { ...c, contact: { ...c.contact, tags: nextTags } }
      }),
    )
  }, [])

  const toggleContactTag = useCallback(
    async (tag) => {
      if (!active?.contact) return
      if (tagBusyIds.has(tag.id)) return
      const contactId = active.contact.id
      const has = contactHasTag(active.contact.tags, tag)
      const prevTags = active.contact.tags || []

      // UI otimista: chip responde no toque (Qualificado não espera Meta)
      const optimisticTags = has
        ? prevTags.filter((t) => t.id !== tag.id && tagNameKey(t.name) !== tagNameKey(tag.name))
        : [...prevTags.filter((t) => tagNameKey(t.name) !== tagNameKey(tag.name)), { id: tag.id, name: tag.name, color: tag.color }]
      setConversations((prev) =>
        prev.map((c) => (c.id === activeId ? { ...c, contact: { ...c.contact, tags: optimisticTags } } : c)),
      )
      setTagBusyIds((prev) => new Set(prev).add(tag.id))

      try {
        const { data } = has
          ? await removeCrmContactTag(contactId, tag.id)
          : await addCrmContactTag(contactId, tag.id)
        if (data.contact) {
          setConversations((prev) => prev.map((c) => (c.id === activeId ? { ...c, contact: data.contact } : c)))
        }
        if (!has) {
          const shown = showTagMetaToast(data.metaTracking, contactId)
          // Fallback se a API não trouxe tracking (build antigo / tag sem Meta)
          if (!shown && data.metaTracking == null && (tag.name || '').trim().toUpperCase() === 'QUALIFICADO') {
            toastRef.current.info('QUALIFICADO aplicado. Sem retorno da Meta neste toque — confira “Eventos Meta” no painel do lead.')
          }
        }
      } catch (err) {
        setConversations((prev) =>
          prev.map((c) => (c.id === activeId ? { ...c, contact: { ...c.contact, tags: prevTags } } : c)),
        )
        toastRef.current.error(err?.response?.data?.message || 'Falha ao atualizar tags.')
      } finally {
        setTagBusyIds((prev) => {
          const next = new Set(prev)
          next.delete(tag.id)
          return next
        })
      }
    },
    [active, activeId, tagBusyIds, showTagMetaToast],
  )

  const handleCreateTag = useCallback(async () => {
    const name = newTagName.trim()
    if (!name) return
    try {
      const { data } = await createCrmTag({ name, color: newTagColor })
      setTags((prev) => mergeCrmTagCatalog(prev, [data.tag]))
      setNewTagModal(false)
      setNewTagName('')
      setNewTagColor('#22c55e')
      toastRef.current.success('Tag criada.')
    } catch (err) {
      toastRef.current.error(err?.response?.data?.message || 'Falha ao criar tag.')
    }
  }, [newTagName, newTagColor])

  const openEditTag = useCallback((tag) => {
    setTagEditing(tag)
    setTagForm({ name: tag.name, color: tag.color || '#22c55e' })
    setTagEditModal(true)
  }, [])

  const handleSaveTagEdit = useCallback(async () => {
    if (!tagEditing || !tagForm.name.trim()) return
    setTagSaving(true)
    try {
      const { data } = await updateCrmTag(tagEditing.id, {
        name: tagForm.name.trim(),
        color: tagForm.color,
      })
      const updated = data.tag
      setTags((prev) => prev.map((t) => (t.id === updated.id ? updated : t)).sort((a, b) => a.name.localeCompare(b.name)))
      applyTagToConversations((contactTags) =>
        contactTags.some((t) => t.id === updated.id)
          ? contactTags.map((t) => (t.id === updated.id ? updated : t))
          : contactTags,
      )
      setTagEditModal(false)
      setTagEditing(null)
      toastRef.current.success('Tag atualizada.')
    } catch (err) {
      toastRef.current.error(err?.response?.data?.message || 'Falha ao atualizar tag.')
    } finally {
      setTagSaving(false)
    }
  }, [tagEditing, tagForm, applyTagToConversations])

  const handleDeleteTag = useCallback(async () => {
    if (!tagToDelete) return
    try {
      await deleteCrmTag(tagToDelete.id)
      setTags((prev) => prev.filter((t) => t.id !== tagToDelete.id))
      applyTagToConversations((contactTags) => contactTags.filter((t) => t.id !== tagToDelete.id))
      toastRef.current.success('Tag excluída.')
    } catch (err) {
      toastRef.current.error(err?.response?.data?.message || 'Falha ao excluir tag.')
    } finally {
      setTagToDelete(null)
    }
  }, [tagToDelete, applyTagToConversations])

  const refreshAvatar = useCallback(
    async (contactId) => {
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
    },
    [],
  )

  const handleStartSync = useCallback(async (days) => {
    setSyncStarting(true)
    try {
      const { data } = await startCrmSync({ days })
      if (data.job) setSyncJob(data.job)
      if (data.rateLimited) {
        toastRef.current.info('WhatsApp limitou consultas. Aguarde antes de sincronizar de novo.')
        return true
      }
      if (data.alreadyRunning) {
        toastRef.current.info('Sincronização já está em andamento.')
        return true
      }
      toastRef.current.success('Sincronização iniciada.')
      return true
    } catch (err) {
      const status = err?.response?.status
      const body = err?.response?.data
      if (body?.job) setSyncJob(body.job)
      if (status === 429) {
        toastRef.current.info(body?.message || 'WhatsApp limitou consultas. Aguarde antes de sincronizar de novo.')
        return true
      }
      toastRef.current.error(body?.message || 'Falha ao iniciar sincronização.')
      return false
    } finally {
      setSyncStarting(false)
    }
  }, [])

  const handleCancelSync = useCallback(async () => {
    setSyncCancelling(true)
    try {
      const { data } = await cancelCrmSync()
      if (data.job) setSyncJob(data.job)
      if (data.cancelled) {
        toastRef.current.success('Sincronização cancelada.')
      } else {
        toastRef.current.info(data.message || 'Nenhuma sincronização em andamento.')
      }
    } catch (err) {
      toastRef.current.error(err?.response?.data?.message || 'Falha ao cancelar a sincronização.')
    } finally {
      setSyncCancelling(false)
    }
  }, [])

  const applyQuickReply = useCallback(
    async (qr) => {
      setQrOpen(false)
      // remove o "/texto" digitado
      setDraft((prev) => prev.replace(/\/[a-z0-9_-]*$/i, '').trimEnd())
      if (qr.hasMedia) {
        try {
          const { data } = await getCrmQuickReplyContent(qr.id)
          const full = data.quickReply
          if (full?.mediaBase64) {
            setAttachment({
              base64: stripBase64Payload(full.mediaBase64),
              mime: full.mediaMime || 'image/jpeg',
              name: full.mediaName || 'midia',
              type: full.mediaType,
            })
          }
        } catch {
          toastRef.current.error('Falha ao carregar a mídia do atalho.')
        }
      }
      setDraft((prev) => (qr.body ? (prev ? `${prev} ${qr.body}` : qr.body) : prev))
      inputRef.current?.focus()
    },
    [],
  )

  const onDraftChange = useCallback((value) => {
    setDraft(value)
    const match = value.match(/(?:^|\s)\/([a-z0-9_-]*)$/i)
    if (match) {
      setQrFilter(match[1].toLowerCase())
      setQrOpen(true)
    } else {
      setQrOpen(false)
    }
  }, [])

  const insertEmojiAtCursor = useCallback((emoji) => {
    if (!emoji) return
    const el = inputRef.current
    const current = el?.value ?? draft ?? ''
    const start = typeof el?.selectionStart === 'number' ? el.selectionStart : current.length
    const end = typeof el?.selectionEnd === 'number' ? el.selectionEnd : start
    const next = `${current.slice(0, start)}${emoji}${current.slice(end)}`
    onDraftChange(next)
    const caret = start + emoji.length
    requestAnimationFrame(() => {
      const node = inputRef.current
      if (!node) return
      node.focus()
      try {
        node.setSelectionRange(caret, caret)
      } catch {
        /* ignore */
      }
    })
  }, [draft, onDraftChange])

  const filteredQuickReplies = useMemo(() => {
    if (!qrFilter) return quickReplies
    return quickReplies.filter(
      (q) => q.shortcut.includes(qrFilter) || (q.title || '').toLowerCase().includes(qrFilter),
    )
  }, [quickReplies, qrFilter])

  // ------------------------------------------------ agrupamento por dia

  const groupedMessages = useMemo(() => {
    const groups = []
    let currentDay = null
    for (const msg of messages) {
      const day = msg.timestamp ? new Date(msg.timestamp).toDateString() : 'unknown'
      if (day !== currentDay) {
        currentDay = day
        groups.push({ type: 'day', id: `day-${day}`, label: msg.timestamp ? dayLabel(msg.timestamp) : '' })
      }
      groups.push({ type: 'msg', id: msg.id, msg })
    }
    return groups
  }, [messages])

  // ------------------------------------------------ render

  return (
    <>
      <ChatOnboardingModal
        isOpen={showOnboarding}
        user={user}
        onComplete={() => setShowOnboarding(false)}
      />
      <AddCrmContactModal
        isOpen={addContactOpen}
        onClose={() => setAddContactOpen(false)}
        members={orgMembers}
        showSellerSelect={isOrgOwner && orgMembers.length > 0}
        defaultSellerUserId={sellerFilter || ''}
        onCreated={(data) => {
          const conversation = data?.conversation
          if (data?.created === false) {
            toastRef.current.info(data?.message || 'Este contato já existe no CRM.')
          } else {
            toastRef.current.success(data?.message || 'Contato criado.')
          }
          if (conversation?.id) {
            setConversations((prev) => {
              const exists = prev.some((c) => c.id === conversation.id)
              if (!exists) return [conversation, ...prev]
              return prev.map((c) =>
                c.id === conversation.id ? mergeIncomingConversation(c, conversation) : c,
              )
            })
            setGroupsOnly(false)
            setUnidentifiedOnly(false)
            openConversation(conversation.id)
          }
        }}
      />
      <div
        ref={chatShellRef}
        className={`flex w-full max-w-full overflow-hidden border-y border-brand-800/80 bg-brand-900/35 max-lg:border-y-0 lg:mx-0 lg:mb-0 lg:rounded-2xl lg:border ${
          isMobileLayout ? '' : '-mx-4 -mb-4'
        } ${
          !isMobileLayout
            ? isImpersonating
              ? 'min-h-[420px] lg:h-[calc(100vh-9.75rem)]'
              : 'min-h-[420px] lg:h-[calc(100vh-7.5rem)]'
            : ''
        }`}
        style={
          isMobileLayout && activeId
            ? {
                // iOS: top/height sincronizados no DOM pelo useVisualViewportHeight (sem tremor)
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                height: '100dvh',
                maxHeight: '100dvh',
                zIndex: 45,
                transform: 'none',
                overscrollBehavior: 'none',
                WebkitOverflowScrolling: 'touch',
                backgroundColor: '#0a1612',
              }
            : isMobileLayout
              ? {
                  // Header mobile = 3.5rem + safe-area; evita lista “entrar” debaixo do menu/avatar
                  height: isImpersonating
                    ? 'calc(100dvh - 6.75rem - env(safe-area-inset-top, 0px))'
                    : 'calc(100dvh - 3.5rem - env(safe-area-inset-top, 0px))',
                  minHeight: 320,
                }
              : isImpersonating
                ? { height: 'calc(100dvh - 9.25rem)' }
                : { height: 'calc(100dvh - 7.25rem)' }
        }
      >
      {/* Lista de conversas */}
      <div
        className={`flex w-full min-h-0 flex-col border-r border-brand-800/80 lg:max-w-[min(100%,360px)] lg:shrink-0 ${
          activeId ? 'hidden lg:flex' : 'flex'
        }`}
      >
        {/* Desktop: sync + add contact. Mobile: escondidos (menu ⋯). */}
        <div className="max-lg:hidden">
          <ChatSyncBar
            job={syncJob}
            onStartSync={handleStartSync}
            onCancelSync={handleCancelSync}
            syncStarting={syncStarting}
            syncCancelling={syncCancelling}
          />
          <div className="shrink-0 border-b border-brand-800/80 px-3 py-2">
            <Button
              type="button"
              variant="secondary"
              className="w-full justify-center gap-1.5 text-xs"
              onClick={() => setAddContactOpen(true)}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Adicionar contato
            </Button>
          </div>
        </div>

        {/* Mobile list toolbar */}
        {isMobileLayout && selectionMode ? (
          <div className="flex shrink-0 items-center gap-1 border-b border-brand-800/40 px-2 py-1.5 lg:hidden">
            <span className="mr-auto px-2 text-sm text-stone-300">
              {selectedContactIds.size} selecionado{selectedContactIds.size === 1 ? '' : 's'}
            </span>
            <Button size="sm" variant="ghost" onClick={selectAllVisibleLeads}>
              Todos
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={!selectedContactIds.size || deletingLeads}
              onClick={() => setBulkDeleteOpen(true)}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSelectionMode(false)
                clearLeadSelection()
              }}
            >
              OK
            </Button>
          </div>
        ) : null}

        {!waConnected && (
          <div className="flex items-center gap-2 border-b border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-100">
            <Unplug className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="min-w-0 flex-1">WhatsApp desconectado — reconecte para fotos e mídia.</span>
            <Link to="/dashboard/connect" className="shrink-0 font-medium text-accent-300 underline hover:text-accent-200">
              Conectar
            </Link>
          </div>
        )}
        {waConnected && waSyncStale && (
          <div className="flex items-center gap-2 border-b border-amber-500/25 bg-amber-500/8 px-3 py-2 text-xs text-amber-100">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span className="min-w-0 flex-1">Sync com problema — mensagens novas podem não aparecer no CRM.</span>
            <Link to="/dashboard/connect" className="shrink-0 font-medium text-accent-300 underline hover:text-accent-200">
              Ver
            </Link>
          </div>
        )}
        <ChatConversationFilters
          query={query}
          onQueryChange={setQuery}
          tagFilter={tagFilter}
          onTagFilterChange={setTagFilter}
          stageFilter={stageFilter}
          onStageFilterChange={setStageFilter}
          sellerFilter={sellerFilter}
          onSellerFilterChange={setSellerFilter}
          members={orgMembers}
          showSellerFilter={isOrgOwner && orgMembers.length > 0}
          tags={tags}
          stages={stagesDisplay}
          groupsOnly={groupsOnly}
          onToggleGroupsOnly={() => {
            setGroupsOnly((v) => {
              const next = !v
              if (next) setUnidentifiedOnly(false)
              return next
            })
          }}
          unidentifiedOnly={unidentifiedOnly}
          onToggleUnidentifiedOnly={() => {
            setUnidentifiedOnly((v) => {
              const next = !v
              if (next) setGroupsOnly(false)
              return next
            })
          }}
          unidentifiedCount={unidentifiedCount}
          monitoredGroupCount={monitoredGroupCount}
          compact={isMobileLayout}
          trailing={
            isMobileLayout && !selectionMode ? (
              <button
                type="button"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-brand-700 bg-brand-900/70 text-stone-400"
                aria-label="Mais opções"
                onClick={() => setListToolsOpen(true)}
              >
                <MoreVertical className="h-5 w-5" />
              </button>
            ) : null
          }
        />
        {!isMobileLayout && displayedConversations.length > 0 && (
          <p className="shrink-0 px-3 pt-2 text-[10px] font-semibold uppercase tracking-widest text-stone-600">
            {displayedConversations.length} conversa{displayedConversations.length !== 1 ? 's' : ''}
          </p>
        )}
        {!isMobileLayout && !groupsOnly && selectableLeadConversations.length > 0 ? (
          <div className="mx-2 mb-1 flex flex-wrap items-center gap-2 rounded-xl border border-brand-800/80 bg-brand-950/40 px-2.5 py-2">
            {selectedContactIds.size > 0 ? (
              <>
                <span className="text-xs text-stone-400">
                  <strong className="text-stone-200">{selectedContactIds.size}</strong> selecionado
                  {selectedContactIds.size !== 1 ? 's' : ''}
                </span>
                <Button size="sm" variant="danger" onClick={() => setBulkDeleteOpen(true)} disabled={deletingLeads}>
                  <Trash2 className="h-3.5 w-3.5" />
                  Excluir
                </Button>
                <Button size="sm" variant="ghost" onClick={clearLeadSelection} disabled={deletingLeads}>
                  Limpar
                </Button>
              </>
            ) : (
              <>
                <span className="text-xs text-stone-500">Selecione leads para excluir</span>
                <Button size="sm" variant="outline" onClick={selectAllVisibleLeads}>
                  Selecionar todos
                </Button>
              </>
            )}
          </div>
        ) : null}
        <div className={`flex-1 overflow-y-auto vg-scrollbar ${isMobileLayout ? 'px-0 py-0' : 'px-1.5 py-1'}`}>
          {refreshingList && !loadingList && (
            <div className="flex justify-center py-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-stone-500" />
            </div>
          )}
          {loadingList && chatList.length === 0 ? (
            <div className="flex justify-center py-16">
              <Spinner />
            </div>
          ) : displayedConversations.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-16 text-center">
              <div className="mb-4 rounded-2xl border border-brand-800/60 bg-brand-950/50 p-4">
                <MessageSquare className="h-8 w-8 text-stone-500" />
              </div>
              <p className="text-sm font-medium text-stone-300">
                {groupsOnly
                  ? 'Nenhum grupo ativo'
                  : unidentifiedOnly
                    ? 'Nenhuma conversa sem identificação'
                    : 'Nenhuma conversa ainda'}
              </p>
              <p className="mt-1.5 max-w-[220px] text-xs text-stone-500">
                {groupsOnly
                  ? 'Ative grupos na aba Grupos para vê-los aqui.'
                  : 'Sincronize o histórico ou aguarde novas mensagens.'}
              </p>
            </div>
          ) : (
            <>
              {displayedConversations.map((c) => (
                <ConversationListItem
                  key={c.kind === 'group' ? `${c.id}:${c.ownerUserId || 'self'}` : c.id}
                  conversation={c}
                  active={activeId}
                  onOpen={openConversation}
                  onPrefetch={prefetchConversation}
                  onRefreshAvatar={refreshAvatar}
                  selectable={
                    (isMobileLayout ? selectionMode : true) &&
                    c.kind !== 'group' &&
                    Boolean(c.contact?.id)
                  }
                  selected={c.contact?.id ? selectedContactIds.has(c.contact.id) : false}
                  onToggleSelect={toggleContactSelect}
                  compactMobile={isMobileLayout}
                  showReadReceipts={user?.showReadReceipts !== false}
                />
              ))}
              {!groupsOnly && hasMoreConversations && (
                <div className="flex justify-center px-2 py-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={loadMoreConversations}
                    disabled={loadingMoreConversations}
                  >
                    {loadingMoreConversations ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      'Carregar mais conversas'
                    )}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>

        {listToolsOpen ? (
          <div className="fixed inset-0 z-[90] lg:hidden" role="dialog" aria-modal="true">
            <button
              type="button"
              className="absolute inset-0 bg-black/55"
              aria-label="Fechar"
              onClick={() => setListToolsOpen(false)}
            />
            <div className="absolute inset-x-0 bottom-0 space-y-1 rounded-t-2xl border border-brand-700/80 bg-brand-900 p-3 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl">
              <p className="px-2 pb-2 text-sm font-semibold text-stone-100">Ferramentas</p>
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-stone-200 hover:bg-white/5"
                onClick={() => {
                  setListToolsOpen(false)
                  setSelectionMode(true)
                }}
              >
                <CheckSquare className="h-5 w-5 text-accent-400" />
                Selecionar conversas
              </button>
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm text-stone-200 hover:bg-white/5"
                onClick={() => {
                  setListToolsOpen(false)
                  setAddContactOpen(true)
                }}
              >
                <UserPlus className="h-5 w-5 text-accent-400" />
                Adicionar contato
              </button>
              <div className="rounded-xl border border-brand-800/80 bg-brand-950/40 p-2">
                <ChatSyncBar
                  job={syncJob}
                  onStartSync={handleStartSync}
                  onCancelSync={handleCancelSync}
                  syncStarting={syncStarting}
                  syncCancelling={syncCancelling}
                />
              </div>
              <Button type="button" variant="ghost" className="w-full" onClick={() => setListToolsOpen(false)}>
                Fechar
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Thread */}
      <div className={`min-h-0 min-w-0 flex-1 flex-col ${activeId ? 'flex' : 'hidden lg:flex'}`}>
        {!active ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-stone-500">
            <div className="rounded-2xl border border-brand-800/50 bg-brand-950/40 p-5">
              <MessageSquare className="h-10 w-10 text-stone-600" />
            </div>
            <div>
              <p className="text-sm font-medium text-stone-400">Selecione uma conversa</p>
              <p className="mt-1 text-xs text-stone-600">Escolha um contato na lista para ver mensagens e responder.</p>
            </div>
          </div>
        ) : (
          <>
            <div className="flex shrink-0 items-center gap-2 border-b border-brand-800/80 bg-brand-950/95 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3 max-lg:bg-brand-900/95 max-lg:pt-[max(0.5rem,env(safe-area-inset-top))]">
              <button
                type="button"
                onClick={closeMobileThread}
                className="lg:hidden flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-stone-300 transition hover:bg-white/5 hover:text-stone-100"
                aria-label="Voltar para conversas"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 text-left lg:pointer-events-none"
                onClick={() => {
                  if (isMobileLayout) setShowPanel(true)
                }}
              >
                <UserAvatar
                  name={contactTitle(active.contact)}
                  src={active.contact?.avatarUrl}
                  size="sm"
                  contactId={activeIsGroup ? undefined : active.contact?.id}
                  onRefreshAvatar={activeIsGroup ? undefined : refreshAvatar}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-stone-100 max-lg:text-[15px]">
                    {contactTitle(active.contact)}
                  </p>
                  {activeIsGroup ? (
                    <p className="flex items-center gap-1 text-xs text-stone-500">
                      <Users className="h-3 w-3 shrink-0" />
                      {active.contact?.memberCount || 0} membros
                    </p>
                  ) : (
                    <p className="truncate text-xs text-stone-500 max-lg:text-[11px] max-lg:text-stone-500/90">
                      {(() => {
                        const phone = resolveContactPhone(active.contact)
                        if (phone) return formatPhoneBr(phone)
                        if (active.contact?.isLid) return `ID ${active.remoteJid.split('@')[0]}`
                        return active.remoteJid.split('@')[0]
                      })()}
                    </p>
                  )}
                </div>
              </button>
              {activeIsGroup && (
                <Link
                  to={`/dashboard/groups/${encodeURIComponent(active.groupJid)}`}
                  className="shrink-0 rounded-lg border border-brand-700 px-2.5 py-1 text-xs text-stone-300 transition hover:bg-white/5 max-lg:hidden"
                >
                  Detalhes
                </Link>
              )}
              {!activeIsGroup && aiReallyOn(active) && (
                <Badge variant="default" className="border-sky-500/30 bg-sky-500/10 text-sky-300 max-lg:hidden">
                  <Bot className="mr-1 h-3 w-3" /> IA ativa
                </Badge>
              )}
              {/* Mobile: toque no header já abre o painel — chevron só no desktop */}
              <button
                type="button"
                onClick={() => setShowPanel((v) => !v)}
                className={`rounded-lg p-2.5 transition hover:bg-white/5 max-lg:hidden ${
                  showPanel ? 'text-accent-300' : 'text-stone-400 hover:text-stone-100'
                }`}
                title={showPanel ? 'Ocultar painel (histórico, orçamento, compra)' : 'Abrir painel do contato'}
                aria-pressed={showPanel}
              >
                <ChevronDown className={`h-4 w-4 transition ${showPanel ? 'rotate-90' : '-rotate-90'}`} />
              </button>
            </div>

            <div
              ref={threadRef}
              className={`flex-1 overflow-y-auto overscroll-contain vg-scrollbar px-3 py-3 sm:px-4 max-lg:px-2.5 max-lg:py-2 max-lg:overscroll-none ${
                isMobileLayout ? 'vg-chat-wallpaper' : ''
              }`}
            >
              {/* min-h-full + justify-end: mensagens grudam no composer (estilo WA), sem buraco vazio */}
              <div className="flex min-h-full flex-col justify-end space-y-1.5">
                {refreshingMessages && !loadingMessages && (
                  <div className="flex justify-center pb-1">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-800/80 px-2.5 py-0.5 text-[10px] text-stone-500">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Atualizando…
                    </span>
                  </div>
                )}
                {hasMore && !loadingMessages && (
                  <div className="flex justify-center pb-2">
                    <Button size="sm" variant="ghost" onClick={loadOlder} disabled={loadingOlder}>
                      {loadingOlder ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Carregar mensagens antigas'}
                    </Button>
                  </div>
                )}
                {loadingMessages && messages.length === 0 ? (
                  <div className="flex justify-center py-10">
                    <Spinner />
                  </div>
                ) : (
                  groupedMessages.map((item) =>
                    item.type === 'day' ? (
                      <div key={item.id} className="flex justify-center py-2">
                        <span className="rounded-full bg-brand-800/80 px-3 py-1 text-[10px] font-medium text-stone-400">
                          {item.label}
                        </span>
                      </div>
                    ) : (
                      <div key={item.id} className={`flex ${item.msg.fromMe ? 'justify-end' : 'justify-start'}`}>
                        <div
                          role={isMobileLayout ? 'button' : undefined}
                          tabIndex={isMobileLayout ? 0 : undefined}
                          onContextMenu={(e) => {
                            // Só no toque/mobile: sheet. No desktop o menu nativo copia o texto selecionado.
                            if (!isMobileLayout || activeIsGroup || item.msg.deleted) return
                            e.preventDefault()
                            setActionMessage(item.msg)
                          }}
                          onPointerDown={(e) => {
                            // Desktop/mouse: nunca abre sheet — permite arrastar e selecionar texto.
                            if (e.pointerType !== 'touch') return
                            if (activeIsGroup || item.msg.deleted) return
                            if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current)
                            longPressTimerRef.current = window.setTimeout(() => {
                              longPressTimerRef.current = null
                              setActionMessage(item.msg)
                            }, 480)
                          }}
                          onPointerMove={(e) => {
                            if (e.pointerType !== 'touch') return
                            if (longPressTimerRef.current) {
                              clearTimeout(longPressTimerRef.current)
                              longPressTimerRef.current = null
                            }
                          }}
                          onPointerUp={(e) => {
                            if (e.pointerType !== 'touch') return
                            if (longPressTimerRef.current) {
                              clearTimeout(longPressTimerRef.current)
                              longPressTimerRef.current = null
                            }
                          }}
                          onPointerLeave={() => {
                            if (longPressTimerRef.current) {
                              clearTimeout(longPressTimerRef.current)
                              longPressTimerRef.current = null
                            }
                          }}
                          onPointerCancel={() => {
                            if (longPressTimerRef.current) {
                              clearTimeout(longPressTimerRef.current)
                              longPressTimerRef.current = null
                            }
                          }}
                          className={`group/msg relative max-w-[85%] select-text rounded-2xl px-3.5 py-2 text-sm shadow sm:max-w-[75%] max-lg:max-w-[82%] max-lg:px-3 max-lg:py-1.5 max-lg:leading-snug max-lg:touch-manipulation ${
                            item.msg.fromMe
                              ? 'rounded-br-md bg-accent-500/25 text-stone-100 max-lg:bg-[#1a3d2e] max-lg:shadow-md'
                              : 'rounded-bl-md bg-brand-800 text-stone-200 max-lg:bg-[#152820] max-lg:shadow-md'
                          } ${actionMessage?.id === item.msg.id ? 'ring-2 ring-accent-400/50' : ''}`}
                        >
                          {!isMobileLayout && !activeIsGroup && !item.msg.deleted ? (
                            <ChatMessageDesktopMenu
                              message={item.msg}
                              align={item.msg.fromMe ? 'end' : 'start'}
                              onReply={(msg) => {
                                setReplyTo(msg)
                                inputRef.current?.focus()
                              }}
                              onForward={(msg) => setForwardMessage(msg)}
                              onEdit={(msg) => {
                                setEditMessage(msg)
                                setEditDraft(String(msg.body || ''))
                              }}
                              onDelete={(msg) => setDeleteConfirmMsg(msg)}
                              onCopy={async (msg) => {
                                try {
                                  await navigator.clipboard.writeText(String(msg.body || ''))
                                  toastRef.current.success('Texto copiado.')
                                } catch {
                                  toastRef.current.error('Não foi possível copiar.')
                                }
                              }}
                            />
                          ) : null}
                          {!item.msg.fromMe && activeIsGroup && item.msg.senderName && (
                            <p className="mb-0.5 text-[10px] font-semibold text-accent-400/90">{item.msg.senderName}</p>
                          )}
                          {item.msg.quoted ? (
                            <div
                              className={`mb-1.5 rounded-lg border-l-2 px-2 py-1 text-[11px] ${
                                item.msg.fromMe
                                  ? 'border-emerald-300/70 bg-black/20 text-stone-300'
                                  : 'border-sky-400/70 bg-black/25 text-stone-300'
                              }`}
                            >
                              <p className="font-semibold text-stone-200">
                                {item.msg.quoted.fromMe ? 'Você' : contactTitle(active?.contact) || 'Contato'}
                              </p>
                              <p className="line-clamp-2 opacity-90">{item.msg.quoted.body || 'Mensagem'}</p>
                            </div>
                          ) : null}
                          {item.msg.deleted || item.msg.type === 'deleted' ? (
                            <p className="italic text-stone-400">Mensagem apagada</p>
                          ) : (
                            <ChatMessageContent message={item.msg} />
                          )}
                          <div className="mt-1 flex items-center justify-end gap-1">
                            {item.msg.edited ? <span className="text-[10px] text-stone-500">editada</span> : null}
                            {(item.msg.source === 'ai' || item.msg.source === 'sdr' || item.msg.source === 'ai_sdr') && (
                              <Bot className="h-3 w-3 text-sky-400" />
                            )}
                            {item.msg.source === 'flow' && <Zap className="h-3 w-3 text-amber-400" />}
                            <span className="text-[10px] text-stone-500">{formatMsgTime(item.msg.timestamp)}</span>
                            {user?.showReadReceipts !== false && item.msg.fromMe && (
                              <MessageDeliveryIcon status={item.msg.status} />
                            )}
                          </div>
                        </div>
                      </div>
                    ),
                  )
                )}
                <div ref={listEndRef} />
              </div>
            </div>

            {!activeIsGroup && active?.id ? <SdrAutoContinueBanner conversationId={active.id} /> : null}
            {!activeIsGroup && active?.id ? (
              <AgentV2ChatPanel
                conversationId={active.id}
                refreshKey={messages.length}
                onSent={async () => {
                  scrollToEndRef.current = true
                  try {
                    const result = await fetchMessagesPage(active.id, { limit: 50 })
                    if (activeIdRef.current === active.id && result?.messages) setMessages(result.messages)
                  } catch {
                    /* ignore */
                  }
                }}
              />
            ) : null}
            {!activeIsGroup && active?.id ? (
              <SdrDraftPanel
                conversationId={active.id}
                onSent={async () => {
                  scrollToEndRef.current = true
                  try {
                    const result = await fetchMessagesPage(active.id, { limit: 50 })
                    if (activeIdRef.current === active.id && result?.messages) {
                      setMessages(result.messages)
                    }
                  } catch {
                    /* ignore */
                  }
                }}
              />
            ) : null}

            {/* Composer */}
            <div
              className="relative shrink-0 border-t border-brand-800 bg-brand-950/90 p-3 max-lg:border-brand-800/50 max-lg:bg-[#0c1814] max-lg:px-2 max-lg:pt-2 max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
            >
              {replyTo && !isRecording ? (
                <div className="mb-2 flex items-start gap-2 rounded-xl border border-brand-700/70 bg-brand-900/70 px-3 py-2">
                  <div className="min-w-0 flex-1 border-l-2 border-accent-400 pl-2">
                    <p className="text-[11px] font-semibold text-accent-300">
                      {replyTo.fromMe ? 'Você' : contactTitle(active?.contact) || 'Contato'}
                    </p>
                    <p className="truncate text-xs text-stone-400">
                      {replyTo.deleted ? 'Mensagem apagada' : String(replyTo.body || replyTo.type || 'Mensagem')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReplyTo(null)}
                    className="shrink-0 rounded-lg p-1 text-stone-500 hover:bg-white/5 hover:text-stone-200"
                    aria-label="Cancelar resposta"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : null}
              {qrOpen && filteredQuickReplies.length > 0 && (
                <div className="absolute bottom-full left-2 z-20 mb-1 max-h-56 w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-brand-700 bg-brand-900 shadow-2xl">
                  {filteredQuickReplies.map((qr) => (
                    <button
                      key={qr.id}
                      type="button"
                      onClick={() => applyQuickReply(qr)}
                      className="flex w-full flex-col gap-0.5 border-b border-brand-800/60 px-3 py-2 text-left transition hover:bg-white/5"
                    >
                      <span className="text-xs font-semibold text-accent-400">/{qr.shortcut}</span>
                      <span className="truncate text-xs text-stone-400">{qr.title || qr.body}</span>
                    </button>
                  ))}
                </div>
              )}
              {attachment && (
                <div className="mb-2 flex max-h-20 items-center gap-2 overflow-hidden rounded-lg border border-brand-700 bg-brand-800/60 px-2.5 py-1.5 text-xs text-stone-300">
                  {attachment.type === 'image' && attachment.base64 ? (
                    <img
                      src={`data:${attachment.mime};base64,${attachment.base64}`}
                      alt=""
                      className="h-12 w-12 shrink-0 rounded-md object-cover"
                    />
                  ) : attachment.type === 'audio' ? (
                    <Mic className="h-3.5 w-3.5 shrink-0" />
                  ) : attachment.type === 'video' ? (
                    <Film className="h-3.5 w-3.5 shrink-0" />
                  ) : attachment.type === 'document' ? (
                    <FileText className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Paperclip className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">{attachment.name || 'Anexo'}</span>
                    {attachment.type === 'audio' && (
                      <audio
                        src={attachment.previewUrl || `data:${attachment.mime};base64,${attachment.base64}`}
                        controls
                        className="mt-0.5 h-7 w-full max-w-[14rem]"
                        preload="auto"
                      />
                    )}
                    {attachment.type === 'image' ? (
                      <span className="text-[10px] text-stone-500">Print / imagem pronta para enviar</span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      revokeAudioPreview(attachment)
                      setAttachment(null)
                    }}
                    className="shrink-0 text-stone-500 hover:text-stone-200"
                    aria-label="Remover anexo"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <div className="flex min-h-[48px] w-full min-w-0 items-end gap-1.5 sm:gap-2">
                {/* Inputs de arquivo ficam montados mesmo gravando (refs estáveis) */}
                <input
                  ref={fileRef}
                  type="file"
                  accept={`image/*,${VIDEO_FILE_ACCEPT},audio/*,.mp3,.ogg,.m4a,.pdf,application/pdf`}
                  className="hidden"
                  onChange={(e) => {
                    handleFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
                <input
                  ref={galleryRef}
                  type="file"
                  accept={`image/*,${VIDEO_FILE_ACCEPT}`}
                  className="hidden"
                  onChange={(e) => {
                    handleFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
                <input
                  ref={documentRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    handleFile(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />

                {/* Gravação WA: some zap / + / Mensagem — só a barra de áudio + mic pressionado */}
                {!isRecording && (
                  <ChatQuickRepliesMenu
                    quickReplies={quickReplies}
                    onQuickRepliesChange={(updater) => {
                      setQuickReplies((prev) => {
                        const next = typeof updater === 'function' ? updater(prev) : updater
                        setCrmBootstrapCache({ quickReplies: next }, user?.id)
                        return next
                      })
                    }}
                    onApply={applyQuickReply}
                    draft={draft}
                  />
                )}
                {!isRecording && (
                  <button
                    type="button"
                    onClick={() => {
                      if (isMobileLayout) setAttachSheetOpen(true)
                      else fileRef.current?.click()
                    }}
                    disabled={Boolean(attachment)}
                    className="mb-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-stone-400 transition hover:bg-white/5 hover:text-stone-100 disabled:opacity-40 max-lg:h-11 max-lg:w-10 max-lg:text-stone-300"
                    title={isMobileLayout ? 'Anexar ou câmera' : 'Anexar imagem, vídeo, áudio ou PDF'}
                    aria-label={isMobileLayout ? 'Anexar ou câmera' : 'Anexar'}
                  >
                    {isMobileLayout ? <Plus className="h-6 w-6" /> : <Paperclip className="h-5 w-5" />}
                  </button>
                )}
                {!isRecording && !isMobileLayout && (
                  <ChatEmojiPicker onPick={insertEmojiAtCursor} disabled={sending} />
                )}
                {!isRecording && (
                  <textarea
                    ref={inputRef}
                    value={draft}
                    onChange={(e) => {
                      onDraftChange(e.target.value)
                      requestAnimationFrame(syncTextareaHeight)
                    }}
                    onPaste={handleComposerPaste}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        void handleSend()
                      }
                      if (e.key === 'Escape') setQrOpen(false)
                    }}
                    rows={1}
                    placeholder={
                      isMobileLayout
                        ? 'Mensagem'
                        : 'Digite uma mensagem… (Ctrl+V cola print · / atalhos)'
                    }
                    className="max-h-40 min-h-[42px] flex-1 resize-none overflow-y-auto rounded-xl border border-brand-700 bg-brand-900/60 px-4 py-2.5 text-sm text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60 max-lg:max-h-24 max-lg:min-h-[44px] max-lg:rounded-full max-lg:border-transparent max-lg:bg-[#15241e] max-lg:px-3.5 max-lg:py-2.5 max-lg:text-base max-lg:leading-5 max-lg:focus:border-brand-600/70"
                  />
                )}
                {(isMobileLayout ? isRecording || (!draft.trim() && !attachment) : true) && (
                  <AudioRecorderButton
                    disabled={sending || (!isRecording && Boolean(attachment))}
                    mode={isMobileLayout ? 'hold' : 'click'}
                    onRecorded={(att, meta) => {
                      if (meta?.autoSend) {
                        void handleSend(att)
                        return
                      }
                      setAttachment(att)
                    }}
                    onError={(msg) => toastRef.current.error(msg)}
                    onRecordingChange={setIsRecording}
                  />
                )}
                {isMobileLayout && !isRecording && (draft.trim() || attachment) ? (
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={sending || (!draft.trim() && !attachment)}
                    className="mb-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#25d366] text-white transition hover:bg-[#20bd5a] disabled:opacity-40"
                    aria-label="Enviar"
                  >
                    {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5" />}
                  </button>
                ) : null}
                {!isMobileLayout && !isRecording ? (
                  <Button onClick={() => void handleSend()} disabled={sending || (!draft.trim() && !attachment)}>
                    {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  </Button>
                ) : null}
              </div>
            </div>
            <ChatAttachSheet
              open={attachSheetOpen}
              onClose={() => setAttachSheetOpen(false)}
              onCamera={() => setCameraOpen(true)}
              onGallery={() => galleryRef.current?.click()}
              onDocument={() => documentRef.current?.click()}
            />
            <ChatCameraCapture
              open={cameraOpen}
              onClose={() => setCameraOpen(false)}
              onCapture={(file) => handleFile(file, { autoSend: true })}
              onError={(msg) => toastRef.current.error(msg)}
            />
            {isMobileLayout ? (
              <ChatMessageActionSheet
                open={Boolean(actionMessage)}
                message={actionMessage}
                onClose={() => setActionMessage(null)}
                onReply={(msg) => {
                  setReplyTo(msg)
                  inputRef.current?.focus()
                }}
                onForward={(msg) => setForwardMessage(msg)}
                onEdit={(msg) => {
                  setEditMessage(msg)
                  setEditDraft(String(msg.body || ''))
                }}
                onDelete={(msg) => setDeleteConfirmMsg(msg)}
                onCopy={async (msg) => {
                  try {
                    await navigator.clipboard.writeText(String(msg.body || ''))
                    toastRef.current.success('Texto copiado.')
                  } catch {
                    toastRef.current.error('Não foi possível copiar.')
                  }
                }}
              />
            ) : null}
            <ChatForwardModal
              open={Boolean(forwardMessage)}
              conversations={conversations.filter((c) => c.id !== activeId)}
              forwarding={forwarding}
              onClose={() => setForwardMessage(null)}
              onConfirm={async (ids) => {
                if (!forwardMessage || !activeId) return
                setForwarding(true)
                try {
                  const { data } = await forwardCrmMessage(activeId, forwardMessage.id, ids)
                  const n = data?.forwarded || 0
                  if (n > 0) toastRef.current.success(`Encaminhada para ${n} conversa${n === 1 ? '' : 's'}.`)
                  else toastRef.current.error('Não foi possível encaminhar.')
                  setForwardMessage(null)
                } catch (err) {
                  toastRef.current.error(err?.response?.data?.message || 'Falha ao encaminhar.')
                } finally {
                  setForwarding(false)
                }
              }}
            />
            <Modal
              isOpen={Boolean(editMessage)}
              onClose={() => {
                if (!editSaving) setEditMessage(null)
              }}
              title="Editar mensagem"
            >
              <textarea
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                rows={4}
                className="mb-3 w-full resize-none rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-base text-stone-100 outline-none focus:border-accent-500/60"
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" disabled={editSaving} onClick={() => setEditMessage(null)}>
                  Cancelar
                </Button>
                <Button
                  disabled={editSaving || !editDraft.trim()}
                  onClick={async () => {
                    if (!editMessage || !activeId) return
                    setEditSaving(true)
                    try {
                      const { data } = await editCrmMessage(activeId, editMessage.id, editDraft.trim())
                      if (data?.message) {
                        setMessages((prev) =>
                          prev.map((m) => (m.id === editMessage.id || m.id === data.message.id ? { ...m, ...data.message } : m)),
                        )
                      }
                      setEditMessage(null)
                      toastRef.current.success('Mensagem editada.')
                    } catch (err) {
                      toastRef.current.error(err?.response?.data?.message || 'Falha ao editar.')
                    } finally {
                      setEditSaving(false)
                    }
                  }}
                >
                  {editSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar'}
                </Button>
              </div>
            </Modal>
            <ConfirmModal
              isOpen={Boolean(deleteConfirmMsg)}
              onClose={() => setDeleteConfirmMsg(null)}
              title="Apagar mensagem"
              message="Apagar esta mensagem para todos no WhatsApp?"
              onConfirm={async () => {
                if (!deleteConfirmMsg || !activeId) return
                try {
                  const { data } = await deleteCrmMessage(activeId, deleteConfirmMsg.id)
                  if (data?.message) {
                    setMessages((prev) =>
                      prev.map((m) =>
                        m.id === deleteConfirmMsg.id || m.id === data.message.id ? { ...m, ...data.message } : m,
                      ),
                    )
                  }
                  toastRef.current.success('Mensagem apagada.')
                } catch (err) {
                  toastRef.current.error(err?.response?.data?.message || 'Falha ao apagar.')
                } finally {
                  setDeleteConfirmMsg(null)
                }
              }}
            />
          </>
        )}
      </div>


      {/* Painel do contato — lg+ coluna fixa; mobile: acima do chat fixed (z-45) */}
      {active && showPanel && (
        <>
          <button
            type="button"
            className="fixed inset-0 z-[50] bg-black/45 lg:hidden"
            onClick={() => setShowPanel(false)}
            aria-label="Fechar painel do contato"
          />
          <div className="fixed inset-y-0 right-0 z-[51] flex w-[min(100vw,20rem)] flex-col overflow-y-auto vg-scrollbar border-l border-brand-800/80 bg-brand-950 shadow-2xl lg:static lg:z-auto lg:w-72 lg:shrink-0 lg:shadow-none lg:bg-brand-950/20">
          <div className="flex flex-col items-center gap-2 border-b border-brand-800 px-4 py-5">
            <UserAvatar
              name={contactTitle(active.contact)}
              src={active.contact?.avatarUrl}
              size="md"
              contactId={activeIsGroup ? undefined : active.contact?.id}
              onRefreshAvatar={activeIsGroup ? undefined : refreshAvatar}
            />
            <p className="text-center text-sm font-semibold text-stone-100">{contactTitle(active.contact)}</p>
            {activeIsGroup ? (
              <p className="flex items-center gap-1 text-xs text-stone-500">
                <Users className="h-3 w-3" />
                {active.contact?.memberCount || 0} membros · Grupo ativo
              </p>
            ) : (
              <>
                {active.contact?.pushName && !isSelfOrGenericPushName(active.contact.pushName) && active.contact.pushName !== active.contact?.savedName && (
                  <p className="text-center text-xs text-stone-500">WhatsApp: {active.contact.pushName}</p>
                )}
                <p className="text-xs text-stone-500">
                  {(() => {
                    const phone = resolveContactPhone(active.contact)
                    if (phone) return formatPhoneBr(phone)
                    if (active.contact?.isLid) return `ID ${active.remoteJid.split('@')[0]}`
                    return active.remoteJid.split('@')[0]
                  })()}
                </p>
              </>
            )}
          </div>

          {activeIsGroup ? (
            <div className="space-y-4 p-4">
              <p className="text-xs leading-relaxed text-stone-400">
                Este é um grupo monitorado. Mensagens aparecem aqui em tempo quase real; use a aba Grupos para
                automações e configurações.
              </p>
              <Link to={`/dashboard/groups/${encodeURIComponent(active.groupJid)}`}>
                <Button variant="secondary" className="w-full">
                  <Users className="h-4 w-4" />
                  Abrir detalhes do grupo
                </Button>
              </Link>
            </div>
          ) : (
            <>
          {contactNeedsIdentification(active.contact) && (
            <div className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100">
              <p className="font-medium">Contato não identificado</p>
              <p className="mt-1 text-amber-200/80">
                Salve um nome abaixo para não perder este contato no CRM. O WhatsApp não expôs telefone ou nome de perfil.
              </p>
            </div>
          )}

          <div className="space-y-4 p-4">
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
                <UserPlus className="mr-1 inline h-3 w-3" />
                {active.contact?.savedName && !isGenericContactName(active.contact.savedName)
                  ? 'Nome no CRM'
                  : 'Salvar contato'}
              </p>
              <input
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                placeholder="Nome para identificar este contato"
                className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
              />
              <Button
                size="sm"
                variant="secondary"
                className="mt-2 w-full"
                onClick={saveContactName}
                disabled={savingContact || !nameDraft.trim()}
              >
                {savingContact ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                {active.contact?.savedName && !isGenericContactName(active.contact.savedName)
                  ? 'Salvar nome'
                  : 'Salvar contato'}
              </Button>
            </div>

            <ContactLeadActions
              contact={active.contact}
              conversationId={active.id}
              onContactUpdate={(contact) => {
                setConversations((prev) =>
                  prev.map((c) => (c.id === activeId ? { ...c, contact: { ...c.contact, ...contact } } : c)),
                )
                // Dedupa por nome: tags do contato podem ter outro id (vendedor ≠ dono).
                setTags((prev) => mergeCrmTagCatalog(prev, contact.tags || []))
              }}
              onConversationUpdate={(conversation) => {
                setConversations((prev) => prev.map((c) => (c.id === conversation.id ? conversation : c)))
              }}
            />

            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">Estágio (CRM)</p>
              <Select
                value={active.kanbanStageId || ''}
                onChange={(e) => updateConversation({ kanbanStageId: e.target.value || null })}
              >
                <option value="">Sem estágio</option>
                {stagesDisplay.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </div>

            {isOrgOwner && orgMembers.length > 0 ? (
              <div>
                <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
                  Vendedor responsável
                </p>
                <Select
                  value={active.userId || ''}
                  disabled={reassigningSeller}
                  onChange={(e) => reassignContactSeller(e.target.value)}
                >
                  {orgMembers.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name || m.email || m.userId}
                      {m.role === 'OWNER' ? ' (dono)' : ''}
                    </option>
                  ))}
                </Select>
                <p className="mt-1 text-[11px] text-stone-500">
                  {reassigningSeller
                    ? 'Movendo lead…'
                    : 'Corrige leads que entraram na inbox errada (ex.: WhatsApp conectado na conta de outro).'}
                </p>
              </div>
            ) : null}

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">
                  <TagIcon className="mr-1 inline h-3 w-3" />
                  Tags
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTagsManageOpen((v) => !v)}
                    className={`text-xs transition ${
                      tagsManageOpen ? 'text-accent-300' : 'text-stone-500 hover:text-stone-300'
                    }`}
                  >
                    {tagsManageOpen ? 'Pronto' : 'Editar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewTagModal(true)}
                    className="text-xs text-accent-400 hover:text-accent-300"
                  >
                    + Nova
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {tags.length === 0 && <p className="text-xs text-stone-500">Nenhuma tag criada.</p>}
                {tags.map((t) => {
                  const selected = contactHasTag(active.contact?.tags, t)
                  const busy = tagBusyIds.has(t.id)
                  return (
                    <div
                      key={t.id}
                      className={`inline-flex max-w-full items-stretch overflow-hidden rounded-full border transition ${
                        selected ? 'shadow-sm' : 'opacity-55'
                      } ${busy ? 'pointer-events-none opacity-70' : ''}`}
                      style={{
                        borderColor: selected ? `${t.color}99` : `${t.color}55`,
                        backgroundColor: selected ? `${t.color}30` : `${t.color}10`,
                        color: t.color,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleContactTag(t)}
                        disabled={busy}
                        className="min-h-10 min-w-0 flex-1 truncate px-3.5 py-2 text-left text-sm font-semibold tracking-tight transition active:scale-[0.97] disabled:opacity-60 max-lg:min-h-11"
                        title={selected ? 'Remover do lead' : 'Aplicar ao lead'}
                        aria-pressed={selected}
                      >
                        {busy ? '…' : t.name}
                      </button>
                      {tagsManageOpen ? (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditTag(t)}
                            className="flex min-h-10 items-center border-l px-2.5 opacity-80 transition hover:bg-white/10 max-lg:min-h-11"
                            style={{ borderColor: `${t.color}44` }}
                            title="Editar tag"
                            aria-label={`Editar ${t.name}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setTagToDelete(t)}
                            className="flex min-h-10 items-center border-l px-2.5 pr-3 opacity-80 transition hover:bg-white/10 hover:text-red-300 max-lg:min-h-11"
                            style={{ borderColor: `${t.color}44` }}
                            title="Excluir tag"
                            aria-label={`Excluir ${t.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : null}
                    </div>
                  )
                })}
              </div>
              <p className="mt-2 text-[11px] text-stone-500">
                Toque na tag para aplicar ou remover. Use Editar para alterar o catálogo.
              </p>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
                <Bot className="mr-1 inline h-3 w-3" />
                Atendimento por IA
              </p>
              <Toggle
                checked={aiReallyOn(active)}
                onChange={async (v) => {
                  // Primeiro o SDR (tira/aplica ATENDIMENTO HUMANO), depois a conversa — a tela fica com o estado real.
                  await setSdrConversationEnabled(active.id, v).catch(() => {})
                  updateConversation({ aiEnabled: v })
                }}
                label={
                  aiReallyOn(active)
                    ? 'IA / SDR respondendo'
                    : hasHumanHoldTag(active)
                      ? 'Desligada (ATENDIMENTO HUMANO)'
                      : 'Desligada'
                }
              />
              <p className="mt-1 text-[11px] text-stone-500">
                SDR Vesto: kill switch global <code className="text-stone-400">AI_SDR_ENABLED</code>, modo{' '}
                <code className="text-stone-400">AI_SDR_MODE=draft|auto</code>.
              </p>
              {active.aiEnabled && agents.length > 0 && (
                <div className="mt-2">
                  <Select
                    value={active.aiAgentId || ''}
                    onChange={(e) => updateConversation({ aiAgentId: e.target.value || null })}
                  >
                    <option value="">Agente padrão</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                </div>
              )}
            </div>

            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
                <StickyNote className="mr-1 inline h-3 w-3" />
                Notas internas
              </p>
              <textarea
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                rows={4}
                placeholder="Anotações sobre este contato…"
                className="w-full resize-none rounded-xl border border-brand-700 bg-brand-900/60 px-3 py-2 text-xs text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
              />
              <Button size="sm" variant="secondary" className="mt-1.5 w-full" onClick={saveNotes}>
                Salvar notas
              </Button>
            </div>

            {active.syncedCount > 0 && (
              <p className="text-[10px] text-stone-500">
                {active.syncedCount} msgs importadas
                {active.oldestSyncedAt ? ` · desde ${new Date(active.oldestSyncedAt).toLocaleDateString('pt-BR')}` : ''}
              </p>
            )}
          </div>
            </>
          )}
          </div>
        </>
      )}

      <Modal
        isOpen={newTagModal}
        onClose={() => setNewTagModal(false)}
        title="Nova tag"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewTagModal(false)}>
              Cancelar
            </Button>
            <Button onClick={handleCreateTag} disabled={!newTagName.trim()}>
              Criar tag
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <input
            value={newTagName}
            onChange={(e) => setNewTagName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreateTag()}
            placeholder="Nome da tag (ex.: Lead quente)"
            className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-4 py-2.5 text-sm text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
          />
          <div>
            <p className="mb-1.5 text-xs font-medium text-stone-500">Cor</p>
            <input
              type="color"
              value={newTagColor}
              onChange={(e) => setNewTagColor(e.target.value)}
              className="h-10 w-full cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
            />
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={tagEditModal}
        onClose={() => setTagEditModal(false)}
        title="Editar tag"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTagEditModal(false)} disabled={tagSaving}>
              Cancelar
            </Button>
            <Button onClick={handleSaveTagEdit} disabled={!tagForm.name.trim() || tagSaving}>
              {tagSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Salvar'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <input
            value={tagForm.name}
            onChange={(e) => setTagForm((f) => ({ ...f, name: e.target.value }))}
            onKeyDown={(e) => e.key === 'Enter' && handleSaveTagEdit()}
            placeholder="Nome da tag"
            className="w-full rounded-xl border border-brand-700 bg-brand-900/60 px-4 py-2.5 text-sm text-stone-100 placeholder:text-stone-500 outline-none focus:border-accent-500/60"
          />
          <div>
            <p className="mb-1.5 text-xs font-medium text-stone-500">Cor</p>
            <input
              type="color"
              value={tagForm.color}
              onChange={(e) => setTagForm((f) => ({ ...f, color: e.target.value }))}
              className="h-10 w-full cursor-pointer rounded-lg border border-brand-700 bg-brand-900"
            />
          </div>
        </div>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(tagToDelete)}
        onClose={() => setTagToDelete(null)}
        onConfirm={handleDeleteTag}
        title="Excluir tag"
        message={`Excluir a tag "${tagToDelete?.name || ''}"? Ela será removida de todos os leads.`}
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
    </>
  )
}

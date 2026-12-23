import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Archive, ArrowRight, Bot, CheckCheck, ChevronDown, Clock, FileUp, Inbox, Columns3, MessageSquareText, Pencil, Plus, RotateCcw, Search, Settings2, SquareCheck, SquareKanban, Tag, Trash2, X } from 'lucide-react'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { SelectionBar } from '../../components/common/SelectionBar.jsx'
import { EmptyState, ErrorState, NoResults } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { Page } from '../../components/layout/Page.jsx'
import { AddCrmContactModal } from '../../components/crm/AddCrmContactModal.jsx'
import { boardStageLabel, NovoQuadroModal, QuadrosManagerModal, stageBoardId, useQuadros } from '../../components/crm/Quadros.jsx'
import { Board, BoardSkeleton, CardList, columnCount } from '../../components/crm/funnel/Board.jsx'
import { EditContactDialog, MoveDialog, TagsDialog } from '../../components/crm/funnel/CardDialogs.jsx'
import { FilterButton } from '../../components/crm/funnel/FilterButton.jsx'
import { FunnelCard } from '../../components/crm/funnel/FunnelCard.jsx'
import { PackPanel } from '../../components/crm/funnel/PackPanel.jsx'
import { QuickRepliesPanel } from '../../components/crm/funnel/QuickRepliesPanel.jsx'
import { StagesPanel } from '../../components/crm/funnel/StagesPanel.jsx'
import { TagsPanel } from '../../components/crm/funnel/TagsPanel.jsx'
import { columnMoney, groupByStage, NO_STAGE, plural, serverMessage } from '../../components/crm/funnel/funnelHelpers.js'
import { useBoardConversations } from '../../components/crm/funnel/useBoardConversations.js'
import { useFunnelMeta } from '../../components/crm/funnel/useFunnelMeta.js'
import { aiReallyOn, hasHumanHoldTag, isWaiting } from '../../components/chat/chatHelpers.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { contactTitle } from '../../lib/contactDisplay.js'
import { contactHasTag, mergeCrmTagCatalog } from '../../lib/crmTags.js'
import { hhmm, moneyShort } from '../../lib/relativeTime.js'
import { bulkArchiveCrmContacts, bulkDeleteCrmContacts, bulkUnarchiveCrmContacts, patchCrmConversation } from '../../services/api.js'

const PANELS = ['etapas', 'tags', 'quadros', 'prontas', 'pacote']
const nf = (n) => Number(n).toLocaleString('pt-BR')
const stageMemory = (userId, boardId) => `vesto.funil.etapa.${userId}.${boardId || 'unico'}`

function Line({ children, action, onAction }) {
  return (
    <p role="status" className="flex min-h-9 flex-wrap items-center gap-x-3 text-sm text-ink2">
      {children}
      {action ? (
        <Button variant="secondary" size="sm" onClick={onAction}>
          {action}
        </Button>
      ) : null}
    </p>
  )
}

export function Funnel() {
  const { user } = useAuth()
  // Trocar de conta (admin vendo cliente) começa do zero.
  return <FunnelScreen key={user?.id || 'anon'} />
}

function FunnelScreen() {
  const { user, isOrgOwner, isAdmin, isImpersonating } = useAuth()
  const { isMobile: phone } = useSidebar()
  const toast = useToast()
  const navigate = useNavigate()
  const [search, setSearch] = useSearchParams()
  const userId = user?.id

  // ── quadros ──
  const quadros = useQuadros(userId)
  const { reload: reloadQuadros } = quadros
  const boardsOn = quadros.habilitado && quadros.ativos.length > 0
  const board = boardsOn ? quadros.selected : null
  const canManage = boardsOn && quadros.podeGerenciar
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), 2500)
    return () => clearTimeout(t)
  }, [])
  const known = boardsOn || quadros.ready || quadros.tried || waited

  // ── janelas ──
  const [panel, setPanel] = useState(null)
  const [newBoard, setNewBoard] = useState(false)
  const [adding, setAdding] = useState(false)
  const [moving, setMoving] = useState(null)
  const [tagging, setTagging] = useState(null)
  const [editing, setEditing] = useState(null)
  const [stagesBoardId, setStagesBoardId] = useState('')
  const canImport = isAdmin || isImpersonating
  const openPanel = useCallback((id, boardId = '') => {
    setStagesBoardId(boardId)
    setPanel(id)
  }, [])

  const abrir = search.get('abrir')
  useEffect(() => {
    if (!abrir) return
    if (PANELS.includes(abrir)) openPanel(abrir)
    setSearch(
      (p) => {
        const next = new URLSearchParams(p)
        next.delete('abrir')
        return next
      },
      { replace: true },
    )
  }, [abrir, openPanel, setSearch])
  useEffect(() => {
    if (panel === 'pacote' && !canImport) {
      setPanel(null)
      toast.info('Só a administração pode importar pacote.')
    }
    if (panel === 'quadros' && quadros.ready && !canManage) {
      setPanel(null)
      toast.info(quadros.habilitado ? 'Só o dono da empresa organiza os quadros.' : 'Os quadros não estão ligados nesta conta.')
    }
  }, [panel, canImport, canManage, quadros.ready, quadros.habilitado, toast])

  // ── etapas, tags, equipe ──
  const meta = useFunnelMeta({ userId, boardsOn, enabled: known, isOrgOwner, paused: Boolean(panel) })
  const { stages, setStages, tags, setTags, members, reload: reloadMeta } = meta
  const padraoId = quadros.padrao?.id || null
  const boardStages = useMemo(() => {
    const list = board ? stages.filter((s) => stageBoardId(s, padraoId) === board.id) : stages
    return [...list].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
  }, [board, stages, padraoId])
  const entryBoard = !board || Boolean(board.entradaDeLeads)

  /** Cartões do quadro aberto: o tempo real pode trazer conversa de outro quadro. */
  const inBoard = useCallback(
    (c) => {
      if (!board) return true
      if (!c.kanbanStageId) return Boolean(board.entradaDeLeads)
      const stage = stages.find((s) => s.id === c.kanbanStageId)
      return stage ? stageBoardId(stage, padraoId) === board.id : Boolean(board.padrao) // sem par: etapa da equipe
    },
    [board, stages, padraoId],
  )

  // ── filtros ──
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [seller, setSeller] = useState('')
  const [tagId, setTagId] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), text ? 350 : 0)
    return () => clearTimeout(t)
  }, [text])
  const filtered = Boolean(q || seller || tagId)
  const clearFilters = () => {
    setText('')
    setQ('')
    setSeller('')
    setTagId('')
  }
  const catalog = useMemo(() => mergeCrmTagCatalog(tags), [tags])

  const boardId = board?.id || ''
  const params = useMemo(
    () => ({ ...(boardId ? { quadroId: boardId } : {}), ...(isOrgOwner && seller ? { sellerUserId: seller } : {}), ...(tagId ? { tagId } : {}), ...(q ? { q } : {}) }),
    [boardId, isOrgOwner, seller, tagId, q],
  )
  const unstagedParams = useMemo(() => (entryBoard ? { ...params, stageId: 'none' } : null), [entryBoard, params])
  const scopeRef = useRef({})
  useEffect(() => {
    scopeRef.current = { userId, isOrgOwner, filterSellerUserId: seller, orgUserIds: [userId, ...members.map((m) => m.userId)].filter(Boolean) }
  }, [userId, isOrgOwner, seller, members])
  const accepts = (c) => !q && (!tagId || contactHasTag(c.contact?.tags, tags.find((t) => t.id === tagId))) && inBoard(c)
  const data = useBoardConversations({ userId, params, unstagedParams, enabled: known, scopeRef, accepts })
  const { saveRow, patchRow, remove, restore, freeze, refresh } = data

  const rows = useMemo(() => data.rows.filter(inBoard), [data.rows, inBoard])
  const columns = useMemo(() => groupByStage(boardStages, rows, entryBoard), [boardStages, rows, entryBoard])
  const total = data.complete ? rows.length : data.total == null ? null : Math.max(rows.length, data.total - (data.rows.length - rows.length))
  const waiting = useMemo(() => rows.filter(isWaiting).length, [rows])
  const loadState = { complete: data.complete, unstagedTotal: data.unstagedTotal }

  const [minute, setMinute] = useState(0)
  useEffect(() => {
    const t = setInterval(() => setMinute((n) => n + 1), 60_000)
    return () => clearInterval(t)
  }, [])

  // ── celular: uma etapa por vez ──
  const [stageChoice, setStageChoice] = useState({})
  const remembered = useMemo(() => {
    try {
      return sessionStorage.getItem(stageMemory(userId, boardId))
    } catch {
      return null
    }
  }, [userId, boardId])
  const wanted = stageChoice[boardId] || remembered
  const real = columns.filter((c) => c.id !== NO_STAGE)
  const column = columns.find((c) => c.id === wanted) || real.find((c) => c.cards.length) || real[0] || columns[0] || null
  const chooseStage = (id) => {
    setStageChoice((s) => ({ ...s, [boardId]: id }))
    try {
      sessionStorage.setItem(stageMemory(userId, boardId), id)
    } catch {
      /* só não lembra */
    }
  }

  // ── ações do cartão ──
  const stageName = useCallback(
    (id) => {
      const s = stages.find((x) => x.id === id)
      if (!s) return 'Sem etapa'
      const b = stageBoardId(s, padraoId)
      return boardsOn && b !== boardId ? boardStageLabel({ ...s, quadroId: b }, quadros.quadros) : s.name
    },
    [stages, padraoId, boardsOn, boardId, quadros.quadros],
  )
  const moveCard = useCallback(
    (conv, target) => {
      const go = async (from, to, undoing) => {
        try {
          await saveRow({ ...conv, kanbanStageId: from }, { kanbanStageId: to }, () => patchCrmConversation(conv.id, { kanbanStageId: to }))
          if (undoing) toast.success(`De volta em ${stageName(to)}.`)
          else toast.success(`Movido para ${stageName(to)}.`, { action: { label: 'Desfazer', onClick: () => go(to, from, true) } })
        } catch (err) {
          toast.error(err?.response?.status === 403 ? serverMessage(err, '') : `Não deu para mover ${contactTitle(conv.contact)}. Tente de novo.`)
        }
      }
      const from = conv.kanbanStageId || null
      const to = !target || target === NO_STAGE ? null : target
      if (from !== to) void go(from, to, false)
    },
    [saveRow, stageName, toast],
  )
  const setStatus = useCallback(
    (conv, status, message) => {
      const go = async (from, to, undoing) => {
        const row = { ...conv, status: from }
        try {
          if (to === 'archived') {
            await patchCrmConversation(conv.id, { status: to })
            remove((c) => c.id === conv.id)
          } else if (from === 'archived') {
            await patchCrmConversation(conv.id, { status: to })
            restore({ ...conv, status: to })
          } else await saveRow(row, { status: to }, () => patchCrmConversation(conv.id, { status: to }))
          if (undoing) toast.success('Desfeito.')
          else toast.success(message, { action: { label: 'Desfazer', onClick: () => go(to, from, true) } })
        } catch (err) {
          toast.error(serverMessage(err, `Não deu para mudar ${contactTitle(conv.contact)}.`))
        }
      }
      void go(conv.status || 'open', status, false)
    },
    [remove, restore, saveRow, toast],
  )
  const setAi = useCallback(
    async (conv, on) => {
      try {
        await saveRow(conv, { aiEnabled: on }, () => patchCrmConversation(conv.id, { aiEnabled: on }))
        toast.success(on ? 'Atendimento por IA ligado.' : 'Atendimento por IA desligado.')
      } catch (err) {
        toast.error(serverMessage(err, 'Não deu para mudar o atendimento por IA.'))
      }
    },
    [saveRow, toast],
  )
  const saveContact = useCallback((id, contact) => patchRow(id, (c) => ({ contact: { ...c.contact, ...contact } })), [patchRow])

  // ── seleção ──
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState(() => new Set())
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState('')
  const pickable = useMemo(() => new Set(rows.map((c) => c.contact?.id).filter(Boolean)), [rows])
  const chosen = useMemo(() => [...picked].filter((id) => pickable.has(id)), [picked, pickable])
  const stopSelecting = useCallback(() => {
    setSelecting(false)
    setPicked(new Set())
  }, [setPicked])
  const toggle = useCallback((c) => {
    setSelecting(true)
    setPicked((prev) => {
      const next = new Set(prev)
      if (!next.delete(c.contact.id)) next.add(c.contact.id)
      return next
    })
  }, [setPicked])
  useEffect(stopSelecting, [boardId, stopSelecting])
  const archiveChosen = async () => {
    setBusy('archive')
    try {
      await bulkArchiveCrmContacts(chosen)
      const ids = new Set(chosen)
      remove((c) => ids.has(c.contact?.id))
      stopSelecting()
      setDeleting(false)
      toast.success(`${plural(chosen.length, 'contato arquivado', 'contatos arquivados')}.`, {
        action: {
          label: 'Desfazer',
          onClick: () =>
            bulkUnarchiveCrmContacts(chosen)
              .then(() => data.reload())
              .catch((err) => toast.error(serverMessage(err, 'Não deu para desfazer.'))),
        },
      })
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para arquivar.'))
    } finally {
      setBusy('')
    }
  }
  const deleteChosen = async () => {
    setBusy('delete')
    try {
      const { data: res } = await bulkDeleteCrmContacts(chosen, { confirmPhrase: 'EXCLUIR' })
      const gone = new Set([...(res?.deletedIds?.length ? res.deletedIds : res?.deleted ? chosen : []), ...(res?.notFound || [])])
      remove((c) => gone.has(c.contact?.id))
      stopSelecting()
      setDeleting(false)
      const n = res?.deleted ?? gone.size
      if (n) toast.success(`${plural(n, 'contato excluído', 'contatos excluídos')}.`)
      if (res?.forbidden?.length) toast.error(`${plural(res.forbidden.length, 'contato não foi excluído', 'contatos não foram excluídos')}: só o vendedor de cada um pode excluir.`)
    } catch (err) {
      toast.error(serverMessage(err, 'Não deu para excluir.'))
    } finally {
      setBusy('')
    }
  }

  const cardMenu = useCallback(
    (c) => {
      const status = c.status || 'open'
      const held = hasHumanHoldTag(c)
      return [
        { label: 'Mover', icon: ArrowRight, onSelect: () => setMoving(c) },
        c.contact?.id ? { label: 'Tags', icon: Tag, onSelect: () => setTagging(c.id) } : null,
        c.contact?.id ? { label: 'Editar contato', icon: Pencil, onSelect: () => setEditing(c.id) } : null,
        { divider: true },
        status === 'resolved' ? null : { label: 'Concluir', icon: CheckCheck, onSelect: () => setStatus(c, 'resolved', 'Conversa concluída.') },
        status === 'pending' ? null : { label: 'Deixar pendente', icon: Clock, onSelect: () => setStatus(c, 'pending', 'Conversa pendente.') },
        status === 'open' ? null : { label: 'Reabrir', icon: RotateCcw, onSelect: () => setStatus(c, 'open', 'Conversa reaberta.') },
        { label: 'Arquivar', icon: Archive, onSelect: () => setStatus(c, 'archived', 'Conversa arquivada.') },
        { divider: true },
        {
          label: aiReallyOn(c) ? 'Desligar atendimento por IA' : 'Ligar atendimento por IA',
          icon: Bot,
          disabled: held && !aiReallyOn(c),
          hint: held ? 'A tag Atendimento humano segura a IA' : undefined,
          onSelect: () => setAi(c, !aiReallyOn(c)),
        },
      ].filter(Boolean)
    },
    [setAi, setStatus],
  )
  const attendants = useMemo(() => {
    if (!isOrgOwner || members.length < 2) return null
    return Object.fromEntries(members.map((m) => [m.userId, { name: m.name || m.email || 'Atendente', avatarUrl: m.avatarUrl || m.avatar || null }]))
  }, [isOrgOwner, members])
  const cardProps = (c) => ({
    attendant: attendants?.[c.userId] || null,
    phone,
    selecting,
    selected: picked.has(c.contact?.id),
    menu: cardMenu,
    onSelect: toggle,
    onMove: setMoving,
    minute,
  })

  const byId = (id) => (id ? data.rows.find((c) => c.id === id) || null : null)
  const afterBoards = () => {
    void reloadQuadros()
    void reloadMeta()
    void data.reload()
  }

  // ── topo ──
  const organize = [
    phone ? { label: 'Novo contato', icon: Plus, onSelect: () => setAdding(true) } : null,
    phone ? { divider: true } : null,
    { label: 'Etapas', icon: Columns3, onSelect: () => openPanel('etapas') },
    { label: 'Tags', icon: Tag, onSelect: () => openPanel('tags') },
    canManage ? { label: 'Quadros', icon: SquareKanban, onSelect: () => openPanel('quadros') } : null,
    { label: 'Mensagens prontas do chat', icon: MessageSquareText, onSelect: () => openPanel('prontas') },
    { divider: true },
    { label: 'Selecionar', icon: SquareCheck, disabled: !rows.length, onSelect: () => setSelecting(true) },
    canImport ? { label: 'Importar pacote', icon: FileUp, onSelect: () => openPanel('pacote') } : null,
  ]
  const searchField = (
    <Input
      icon={Search}
      type="search"
      aria-label="Buscar no funil"
      placeholder="Buscar no funil"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => e.key === 'Escape' && setText('')}
      autoFocus={phone}
    />
  )
  const actions = phone ? (
    <>
      <IconButton
        icon={searchOpen ? X : Search}
        label={searchOpen ? 'Fechar busca' : 'Buscar no funil'}
        size={24}
        onClick={() => {
          setSearchOpen((v) => !v)
          setText('')
        }}
      />
      <FilterButton phone members={isOrgOwner ? members : []} tags={catalog} seller={seller} tag={tagId} onSeller={setSeller} onTag={setTagId} />
      <Menu label="Organizar" title="Organizar" items={organize} />
    </>
  ) : (
    <>
      <div className="w-[220px]">{searchField}</div>
      <FilterButton members={isOrgOwner ? members : []} tags={catalog} seller={seller} tag={tagId} onSeller={setSeller} onTag={setTagId} />
      <Menu
        items={organize}
        label="Organizar"
        trigger={(props) => (
          <Button variant="secondary" {...props}>
            <Settings2 size={18} strokeWidth={1.6} aria-hidden /> Organizar
          </Button>
        )}
      />
      <Button onClick={() => setAdding(true)}>
        <Plus size={18} strokeWidth={1.8} aria-hidden /> Novo contato
      </Button>
    </>
  )

  const ready = data.status === 'ready' && meta.ready
  const failed = data.status === 'error' || meta.failed
  const countText = !ready ? (
    failed ? '—' : ''
  ) : filtered ? (
    `${total == null ? '—' : nf(total)} com este filtro`
  ) : (
    <>
      {total == null ? '—' : plural(total, 'contato', 'contatos')}
      {waiting ? (
        <>
          , <b className="font-semibold text-warn">{nf(waiting)}{data.complete ? '' : '+'} esperando você</b>
        </>
      ) : null}
    </>
  )
  const boardTabs = quadros.ativos.map((b) => ({
    id: b.id,
    label:
      b.entradaDeLeads && quadros.ativos.length > 1 ? (
        <span title="Recebe os contatos novos" className="inline-flex items-center gap-1.5">
          {b.nome}
          <Inbox size={14} strokeWidth={1.8} className="text-ink3" aria-label="recebe os contatos novos" />
        </span>
      ) : (
        b.nome
      ),
  }))
  const columnValue = column && data.complete ? columnMoney(column.cards).value : 0
  const tabs = phone ? (
    <>
      {searchOpen ? <div className="pb-2">{searchField}</div> : null}
      <div className="flex min-h-11 items-center gap-3">
        {boardsOn ? (
          <Menu
            align="start"
            title="Quadros"
            label="Trocar de quadro"
            items={[
              ...quadros.ativos.map((b) => ({ label: b.nome, checked: b.id === boardId, hint: b.entradaDeLeads ? 'Recebe os contatos novos' : undefined, onSelect: () => quadros.setSelectedId(b.id) })),
              canManage ? { divider: true } : null,
              canManage ? { label: 'Novo quadro', icon: Plus, onSelect: () => setNewBoard(true) } : null,
            ]}
            trigger={(props) => (
              <button type="button" {...props} className="-ml-1 flex h-11 min-w-0 items-center gap-2 rounded-lg px-1 text-base font-semibold">
                <span className="truncate">{board?.nome}</span>
                <ChevronDown size={18} strokeWidth={1.8} className="shrink-0" aria-hidden />
              </button>
            )}
          />
        ) : null}
        <span className={`v-num min-w-0 flex-1 truncate text-[15px] text-ink2 ${boardsOn ? 'text-right' : ''}`}>
          {!ready || !column ? countText : filtered ? countText : `${columnValue ? `${moneyShort(columnValue)} em ` : ''}${columnCount(column, loadState)} ${columnCount(column, loadState) === '1' ? 'contato' : 'contatos'}`}
        </span>
      </div>
      {ready && column ? <Tabs label="Etapas" active={column.id} onChange={chooseStage} tabs={columns.map((c) => ({ id: c.id, label: c.name, count: columnCount(c, loadState) }))} /> : null}
    </>
  ) : (
    <div className="flex min-h-10 items-center gap-2">
      {boardsOn ? <Tabs label="Quadros" active={boardId} onChange={quadros.setSelectedId} tabs={boardTabs} className="min-w-0" /> : null}
      {canManage ? <IconButton icon={Plus} size={18} label="Novo quadro" onClick={() => setNewBoard(true)} /> : null}
      <span className="flex-1" />
      <span className="v-num shrink-0 text-sm text-ink2">{countText}</span>
    </div>
  )

  const footer = !ready ? null : data.pageFailed ? (
    <Line action="Tentar de novo" onAction={data.loadMore}>
      Parte do quadro não carregou.
    </Line>
  ) : data.loadingMore ? (
    <Line>
      Carregando: {nf(rows.length)} de {nf(total)} conversas
    </Line>
  ) : !data.complete ? (
    <Line action="Mostrar mais 200" onAction={data.loadMore}>
      Mostrando {nf(rows.length)} de {nf(total)} conversas.
    </Line>
  ) : null

  let body
  if (failed) {
    body = (
      <ErrorState
        title="Não deu para carregar o funil"
        onRetry={() => {
          void reloadMeta()
          void data.reload()
        }}
      >
        Pode ser a internet ou o nosso servidor. Nada foi perdido.
      </ErrorState>
    )
  } else if (!ready) body = <BoardSkeleton phone={phone} />
  else if (!rows.length && !filtered && data.complete) {
    body = entryBoard ? (
      <EmptyState title="Seu funil está vazio" action={<Button onClick={() => navigate('/dashboard/chat')}>Abrir Conversas</Button>}>
        Quando alguém mandar mensagem, aparece aqui na primeira etapa.
      </EmptyState>
    ) : (
      <EmptyState title="Nenhum contato neste quadro" action={boardStages.length ? null : <Button variant="secondary" onClick={() => openPanel('etapas')}>Criar etapas</Button>}>
        Use Mover, no cartão de outro quadro, para trazer alguém.
      </EmptyState>
    )
  } else if (!columns.length) {
    body = <EmptyState title="Este quadro não tem etapas" action={<Button onClick={() => openPanel('etapas')}>Criar etapas</Button>} />
  } else if (phone) {
    body = (
      <>
        {column.cards.length ? (
          <CardList key={column.id} cards={column.cards} className="grid grid-cols-[minmax(0,1fr)] gap-2.5 md:grid-cols-2" renderCard={(c) => <FunnelCard key={c.id} conversation={c} {...cardProps(c)} />} />
        ) : rows.length || data.loadingMore ? (
          <p className="py-10 text-center text-[15px] text-ink3">Nenhuma conversa nesta etapa</p>
        ) : null}
        {footer ? <div className="pt-3">{footer}</div> : null}
      </>
    )
  } else {
    body = <Board columns={columns} loadState={loadState} freeze={freeze} onDrop={moveCard} cardProps={cardProps} footer={footer} />
  }

  return (
    <Page title="Funil" actions={actions} tabs={tabs} contentClassName="!pb-4 lg:!pt-3">
      {data.staleSince && ready ? (
        <Line action="Tentar de novo" onAction={refresh}>
          Não deu para atualizar. Mostrando os dados das {hhmm(data.staleSince)}.
        </Line>
      ) : null}
      {selecting ? (
        <div className="flex min-h-11 flex-wrap items-center gap-2 pb-2 text-sm text-ink2">
          <span className="mr-auto" aria-live="polite">
            {chosen.length
              ? data.complete
                ? `${plural(chosen.length, 'selecionado', 'selecionados')} de ${nf(rows.length)}.`
                : `Selecionadas ${nf(chosen.length)} carregadas de ${nf(total)}.`
              : 'Marque os cartões que quer arquivar ou excluir.'}
          </span>
          <Button variant="secondary" size="sm" onClick={() => setPicked(new Set(pickable))}>
            Selecionar {data.complete ? 'todos' : 'os carregados'}
          </Button>
          <Button variant="ghost" size="sm" className={chosen.length ? 'max-lg:hidden' : ''} onClick={stopSelecting}>
            Cancelar
          </Button>
        </div>
      ) : null}
      {ready && filtered && !rows.length && data.complete ? <NoResults onClear={clearFilters} className="!py-6" /> : null}
      {body}
      <SelectionBar count={chosen.length} noun={['contato', 'contatos']} onClear={stopSelecting}>
        <Button variant="ghost" loading={busy === 'archive'} onClick={archiveChosen}>
          <Archive size={18} strokeWidth={1.6} aria-hidden /> Arquivar
        </Button>
        <Menu label="Mais ações" items={[{ label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setDeleting(true) }]} />
      </SelectionBar>

      <MoveDialog
        conversation={moving}
        stages={stages}
        quadros={boardsOn ? quadros.ativos : []}
        padraoId={padraoId}
        boardId={boardId}
        onClose={() => setMoving(null)}
        onPick={(s) => {
          setMoving(null)
          void moveCard(moving, s.id)
        }}
      />
      <TagsDialog
        conversation={byId(tagging)}
        tags={tags}
        onClose={() => setTagging(null)}
        onSaved={saveContact}
        onCreate={() => {
          setTagging(null)
          openPanel('tags')
        }}
      />
      <EditContactDialog conversation={byId(editing)} onClose={() => setEditing(null)} onSaved={saveContact} />
      <AddCrmContactModal
        isOpen={adding}
        onClose={() => setAdding(false)}
        members={members}
        showSellerSelect={isOrgOwner && members.length > 1}
        defaultSellerUserId={seller}
        onCreated={(res) => {
          if (res?.created === false) toast.info('Este contato já existe.')
          else toast.success('Contato criado.')
          if (res?.conversation?.id) navigate(`/dashboard/chat?c=${encodeURIComponent(res.conversation.id)}`)
          else void data.reload()
        }}
      />
      <StagesPanel
        key={`etapas-${stagesBoardId || boardId}`}
        open={panel === 'etapas'}
        onClose={() => setPanel(null)}
        stages={stages}
        setStages={setStages}
        quadros={boardsOn ? quadros : null}
        initialBoardId={stagesBoardId}
        onChanged={(info) => {
          void reloadQuadros()
          if (info?.stageRemoved || !info) void refresh()
        }}
      />
      <TagsPanel open={panel === 'tags'} onClose={() => setPanel(null)} tags={tags} setTags={setTags} onChanged={refresh} />
      <QuickRepliesPanel open={panel === 'prontas'} onClose={() => setPanel(null)} />
      {canImport ? <PackPanel open={panel === 'pacote'} onClose={() => setPanel(null)} onImported={reloadMeta} /> : null}
      {canManage ? (
        <>
          <QuadrosManagerModal
            open={panel === 'quadros'}
            onClose={() => setPanel(null)}
            quadros={quadros.quadros}
            setQuadros={quadros.setQuadros}
            applyPayload={quadros.applyPayload}
            stages={stages}
            onChanged={afterBoards}
            onNew={() => {
              setPanel(null)
              setNewBoard(true)
            }}
            onEditStages={(id) => openPanel('etapas', id)}
          />
          <NovoQuadroModal
            open={newBoard}
            onClose={() => setNewBoard(false)}
            existingStages={stages}
            vendedores={quadros.vendedores}
            onCreated={(res) => {
              quadros.applyPayload(res)
              if (res?.quadro?.id) quadros.setSelectedId(res.quadro.id)
              afterBoards()
            }}
          />
        </>
      ) : null}
      <ConfirmModal
        isOpen={deleting}
        onClose={() => (busy ? undefined : setDeleting(false))}
        onConfirm={deleteChosen}
        loading={busy === 'delete'}
        requireTypedPhrase="EXCLUIR"
        title={`Excluir ${plural(chosen.length, 'contato', 'contatos')}?`}
        confirmLabel={`Excluir ${plural(chosen.length, 'contato', 'contatos')}`}
        loadingLabel="Excluindo…"
        extraAction={
          <Button variant="secondary" loading={busy === 'archive'} disabled={Boolean(busy)} onClick={archiveChosen}>
            Arquivar
          </Button>
        }
        message={`Conversas, mensagens, orçamentos, vendas e lembretes de ${plural(chosen.length, 'contato', 'contatos')} saem do CRM. O WhatsApp do celular não muda. Não dá para desfazer. Se for só para limpar a tela, arquive.`}
      />
    </Page>
  )
}

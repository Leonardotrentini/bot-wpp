import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Archive, ArrowLeft, CheckSquare, History, Trash2, SquarePen, X } from 'lucide-react'
import { Button, IconButton } from '../common/Button.jsx'
import { Menu } from '../common/Menu.jsx'
import { EmptyState, ErrorState, NoResults } from '../common/States.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { Tabs } from '../common/Tabs.jsx'
import { ActiveFilters, ChatFiltersButton, ChatSearch, EMPTY_FILTERS, countFilters } from '../dashboard/ChatConversationFilters.jsx'
import { ChatSyncBar } from '../dashboard/ChatSyncBar.jsx'
import { Bell } from '../layout/Bell.jsx'
import { useAttention } from '../../contexts/AttentionContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { sortChatListItems } from '../../lib/chatGroups.js'
import { hasNoVisibleNumber, isWaiting } from './chatHelpers.js'
import { ConversationRow } from './ConversationRow.jsx'

const AUTO_PAGES = 3
const isUnread = (c) => c.unreadCount > 0

export function ConversationList({ inbox, activeId, tab, onTab, query, onQuery, filters, onFilters, archived, onArchived, tags, stages, isOrgOwner, sync, onOpen, onPrefetch, onRefreshAvatar, onAdd, onImport, onDelete, selection, onSelection }) {
  const phone = useMobileLayout()
  const { whatsapp } = useAttention()
  const [sticky, setSticky] = useState(null) // conversa aberta nesta aba: não some da frente enquanto está aberta
  const selecting = selection !== null
  const term = query.trim()
  const filtering = countFilters(filters) > 0
  const { conversations, groups, status, hasMore, loadMore, loadingMore } = inbox

  const direct = useMemo(() => {
    const byStatus = archived ? conversations.filter((c) => c.status === 'archived' || c.contact?.archived) : conversations.filter((c) => c.status !== 'archived')
    return filters.noNumber ? byStatus.filter((c) => hasNoVisibleNumber(c.contact)) : byStatus
  }, [conversations, archived, filters.noNumber])
  const groupRows = useMemo(() => {
    const t = term.toLowerCase()
    return groups.filter((g) => !t || `${g.contact?.name || ''} ${g.lastMessagePreview || ''}`.toLowerCase().includes(t))
  }, [groups, term])
  const unread = direct.filter(isUnread)
  const waiting = direct.filter(isWaiting)

  const rows = useMemo(() => {
    if (archived) return sortChatListItems(direct)
    if (tab === 'groups') return sortChatListItems(groupRows)
    if (tab === 'all') return sortChatListItems(filters.tagId || filters.stageId || filters.noNumber ? direct : [...groupRows, ...direct])
    const test = tab === 'unread' ? isUnread : isWaiting
    return sortChatListItems(direct.filter((c) => test(c) || (c.id === activeId && sticky === c.id)))
  }, [archived, tab, direct, groupRows, filters.tagId, filters.stageId, filters.noNumber, activeId, sticky])

  // Não lidas e Esperando você olham só o que está carregado: busca mais um pouco sozinho e avisa.
  const partial = !archived && (tab === 'unread' || tab === 'waiting') && hasMore
  const pages = useRef(0)
  useEffect(() => {
    pages.current = 0
  }, [tab, term, filters])
  useEffect(() => {
    if (!partial || status !== 'ready' || loadingMore || pages.current >= AUTO_PAGES) return
    pages.current += 1
    loadMore()
  }, [partial, status, loadingMore, loadMore, inbox.loaded])

  const more = hasMore ? '+' : ''
  const count = (n) => (n ? `${n}${more}` : '')
  const tabs = [
    { id: 'all', label: 'Todas' },
    { id: 'unread', label: 'Não lidas', count: count(unread.length) },
    { id: 'waiting', label: 'Esperando você', count: count(waiting.length) },
    { id: 'groups', label: 'Grupos' },
  ]
  const selectable = rows.filter((c) => c.kind !== 'group' && c.contact?.id)
  const toggle = useCallback(
    (c) =>
      onSelection((prev) => {
        const next = new Set(prev)
        if (!next.delete(c.contact.id)) next.add(c.contact.id)
        return next
      }),
    [onSelection],
  )
  const hold = useCallback((c) => onSelection(new Set([c.contact.id])), [onSelection])
  const open = useCallback(
    (id) => {
      setSticky(id)
      onOpen(id)
    },
    [onOpen],
  )
  const clear = () => {
    onQuery('')
    onFilters(EMPTY_FILTERS)
  }

  const menu = (
    <Menu
      label="Mais opções"
      items={[
        { label: 'Selecionar', icon: CheckSquare, onSelect: () => onSelection(new Set()) },
        { label: 'Arquivadas', icon: Archive, onSelect: () => onArchived(true) },
        { label: 'Importar conversas antigas', icon: History, onSelect: onImport },
      ]}
    />
  )
  const loadMoreButton = (
    <Button variant="secondary" size="sm" loading={loadingMore} onClick={loadMore}>
      {loadingMore ? 'Carregando' : 'Carregar mais'}
    </Button>
  )

  let empty = null
  if (!rows.length && status === 'ready') {
    if (term) {
      empty = (
        <EmptyState
          title={`Nenhuma conversa com "${term}".`}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={() => onQuery('')}>
                Limpar busca
              </Button>
              {archived ? null : <Button onClick={() => onAdd(term)}>Adicionar contato</Button>}
            </div>
          }
        />
      )
    } else if (filtering) empty = <NoResults onClear={clear} />
    else if (archived) empty = <EmptyState title="Nenhuma conversa arquivada">Conversas que você arquivar ficam aqui e voltam sozinhas quando o cliente escrever.</EmptyState>
    else if (tab === 'groups') empty = <EmptyState title="Nenhum grupo acompanhado" action={<Link to="/dashboard/groups" className="font-semibold text-go underline underline-offset-2">Escolher grupos</Link>} />
    else if (tab !== 'all') {
      empty = (
        <EmptyState done={!hasMore} title={hasMore ? (tab === 'unread' ? 'Nenhuma não lida nas conversas carregadas.' : 'Ninguém esperando nas conversas carregadas.') : tab === 'unread' ? 'Tudo lido.' : 'Ninguém esperando você.'} action={hasMore ? loadMoreButton : null} />
      )
    } else if (['off', 'needs_qr'].includes(whatsapp.state)) {
      empty = (
        <EmptyState title="Conecte o WhatsApp para começar a receber mensagens." action={<Link to="/dashboard/connect" className="inline-flex h-9 items-center rounded-lg bg-primary px-3.5 text-sm font-semibold text-on-primary hover:bg-primary-hover max-lg:h-11">Conectar WhatsApp</Link>} />
      )
    } else {
      empty = (
        <EmptyState title="Suas conversas aparecem aqui" action={<Button variant="secondary" onClick={onImport}>Importar conversas antigas</Button>}>
          Mensagens novas chegam sozinhas.
        </EmptyState>
      )
    }
  }

  return (
    <section aria-label="Conversas" className="flex h-full min-h-0 w-full flex-col lg:w-[340px] lg:shrink-0 lg:border-r lg:border-line">
      {selecting ? (
        <div className="flex min-h-[54px] shrink-0 items-center gap-1 px-2 max-lg:mt-[var(--safe-top,0px)] max-lg:min-h-[60px]">
          <IconButton icon={X} label="Sair da seleção" onClick={() => onSelection(null)} />
          <p className="min-w-0 flex-1 truncate text-base font-semibold" aria-live="polite">
            <span className="v-num">{selection.size}</span> {selection.size === 1 ? 'selecionada' : 'selecionadas'}
          </p>
          <Button size="sm" variant="ghost" onClick={() => onSelection(new Set(selectable.map((c) => c.contact.id)))}>
            Todas
          </Button>
          <Menu label="Ações da seleção" title="Conversas selecionadas" disabled={!selection.size} items={[{ label: `Excluir ${selection.size === 1 ? 'contato' : 'contatos'}`, icon: Trash2, danger: true, onSelect: onDelete }]} />
        </div>
      ) : (
        <header className="flex shrink-0 flex-col gap-2.5 px-4 pb-1 pt-3.5 max-lg:gap-3 max-lg:pt-[calc(8px+var(--safe-top,0px))]">
          <div className="flex items-center">
            {archived ? <IconButton icon={ArrowLeft} label="Voltar para Conversas" className="-ml-2 mr-1" onClick={() => onArchived(false)} /> : null}
            <h1 className="v-title min-w-0 flex-1 truncate text-xl leading-7 max-lg:text-[27px] max-lg:leading-[34px]">{archived ? 'Arquivadas' : 'Conversas'}</h1>
            {archived ? null : (
              <div className="-mr-2 flex">
                {phone ? <Bell /> : null}
                <IconButton icon={SquarePen} label="Novo contato" size={phone ? 22 : 20} onClick={() => onAdd('')} />
                {phone ? null : <ChatFiltersButton filters={filters} onChange={onFilters} members={inbox.members} showSeller={isOrgOwner} tags={tags} stages={stages} />}
                {menu}
              </div>
            )}
          </div>
          <div className="flex gap-2">
            <ChatSearch value={query} onChange={onQuery} />
            {phone ? <ChatFiltersButton filters={filters} onChange={onFilters} members={inbox.members} showSeller={isOrgOwner} tags={tags} stages={stages} className="border border-line" /> : null}
          </div>
          {archived ? null : <Tabs tabs={tabs} active={tab} onChange={onTab} label="Filtrar conversas" className="-mr-4 !gap-[15px] pr-4 max-lg:!gap-5 lg:[&_button]:text-[13px]" />}
          <ActiveFilters filters={filters} onChange={onFilters} members={inbox.members} tags={tags} stages={stages} />
        </header>
      )}
      <ChatSyncBar job={sync.job} onCancelSync={sync.cancel} syncCancelling={sync.cancelling} onRetry={onImport} />
      <div className="vg-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain" data-list>
        {partial && rows.length ? (
          <p className="flex items-center justify-between gap-2 px-4 py-1.5 text-xs text-ink3">
            Só nas {inbox.loaded} conversas carregadas.
            <button type="button" disabled={loadingMore} onClick={loadMore} className="min-h-9 font-semibold text-go underline underline-offset-2 disabled:opacity-60 max-lg:min-h-11">
              {loadingMore ? 'Carregando' : 'Carregar mais'}
            </button>
          </p>
        ) : null}
        {status === 'loading' && !(tab === 'groups' && rows.length) ? <ListSkeleton rows={8} className="px-4" /> : null}
        {status === 'error' ? <ErrorState title="Não deu para carregar as conversas" onRetry={() => inbox.load({ silent: false })} /> : null}
        {status === 'ready' || tab === 'groups'
          ? rows.map((c) => (
              <ConversationRow
                key={c.id}
                conversation={c}
                active={c.id === activeId}
                selecting={selecting}
                selected={selecting && selection.has(c.contact?.id)}
                onOpen={open}
                onToggle={toggle}
                onHold={hold}
                onPrefetch={onPrefetch}
                onRefreshAvatar={onRefreshAvatar}
              />
            ))
          : null}
        {empty}
        {hasMore && rows.length && status === 'ready' && tab !== 'groups' && !partial ? (
          <div className="grid place-items-center py-3">
            <Button variant="ghost" size="sm" loading={loadingMore} onClick={loadMore}>
              Mostrar mais
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  )
}

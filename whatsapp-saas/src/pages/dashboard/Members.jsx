import { Archive, ArchiveRestore, Copy, Download, Info, ListFilter, MessageCircle, MessageCirclePlus, Plus, RefreshCw, Search, Tag, Tags, Trash2, Upload, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { bulkArchiveCrmContacts, bulkDeleteCrmContacts, bulkUnarchiveCrmContacts, createCrmContact, fetchOrgMembers, getCrmStages, getCrmTags, syncMembersParticipants } from '../../services/api.js'
import { displayTag, normalizeTag, removeTagGlobally, renameTagGlobally, setMemberCustomTags } from '../../utils/memberTagsStorage.js'
import { Page } from '../../components/layout/Page.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { ConfirmModal, Modal } from '../../components/common/Modal.jsx'
import { SelectionBar } from '../../components/common/SelectionBar.jsx'
import { ListSkeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, NoResults, Notice } from '../../components/common/States.jsx'
import { Tabs } from '../../components/common/Tabs.jsx'
import { ApplyTagModal, ContactDetails, ContactFilters, ManageTagsModal } from '../../components/contacts/ContactModals.jsx'
import { ContactsCards, ContactsTable, nameOf, phoneText } from '../../components/contacts/ContactsList.jsx'
import { countFilters, exportCsv, NO_FILTERS, useContacts, usesTagDate } from '../../components/contacts/useContacts.js'

const AddCrmContactModal = lazy(() => import('../../components/crm/AddCrmContactModal.jsx').then((m) => ({ default: m.AddCrmContactModal })))
const ImportContactsModal = lazy(() => import('../../components/crm/ImportContactsModal.jsx').then((m) => ({ default: m.ImportContactsModal })))

const plural = (n, one, many) => (n === 1 ? `1 ${one}` : `${n.toLocaleString('pt-BR')} ${many}`)

export function Members() {
  const toast = useToast()
  const navigate = useNavigate()
  const phone = useMobileLayout()
  const { user, isOrgOwner } = useAuth()
  const [filters, setFilters] = useState(NO_FILTERS)
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [selecting, setSelecting] = useState(false)
  /** { type: 'filters' | 'tag' | 'tags' | 'details' | 'start' | 'archive' | 'delete' | 'import' | 'new', ... } */
  const [win, setWin] = useState(null)
  const [busy, setBusy] = useState(false)
  const [crmTags, setCrmTags] = useState([])
  const [team, setTeam] = useState([])
  const { rows, groups, meta, loading, failed, ready, load, store, setStore, listTags, removeRows } = useContacts({ filters, q: term, userId: user?.id || user?.email || 'default' })

  useEffect(() => {
    const t = setTimeout(() => setTerm(q.trim()), 350)
    return () => clearTimeout(t)
  }, [q])
  useEffect(() => {
    let alive = true
    getCrmTags().then(({ data }) => alive && setCrmTags(data?.tags || [])).catch(() => {})
    if (isOrgOwner) fetchOrgMembers().then((r) => alive && setTeam(r.members || [])).catch(() => {})
    return () => {
      alive = false
    }
  }, [isOrgOwner])

  const colors = useMemo(() => new Map(crmTags.map((t) => [t.name.toLowerCase(), t.color])), [crmTags])
  const byTagDate = usesTagDate(filters)
  const picked = rows.filter((m) => selected.has(m.id))
  const active = countFilters(filters)
  const close = () => setWin(null)
  const clearSelection = () => {
    setSelected(new Set())
    setSelecting(false)
  }
  const change = (patch) => {
    setFilters((f) => ({ ...f, ...patch }))
    clearSelection()
  }
  const toggle = (m) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (!next.delete(m.id)) next.add(m.id)
      return next
    })
  const open = (m) => (m.conversationId ? navigate(`/dashboard/chat?c=${encodeURIComponent(m.conversationId)}`) : setWin({ type: 'details', id: m.id }))

  /* ---------- tags da lista ---------- */
  const applyTag = (tag, list) => {
    let overrides = store.overrides
    list.forEach((m) => {
      overrides = setMemberCustomTags(overrides, m.id, [...m.tags, tag])
    })
    setStore({ overrides, catalogExtras: store.catalogExtras.includes(tag) ? store.catalogExtras : [...store.catalogExtras, tag] })
    toast.success(`${displayTag(tag)} em ${plural(list.length, 'contato', 'contatos')}.`)
  }
  const removeTag = (m, tag) => setStore({ ...store, overrides: setMemberCustomTags(store.overrides, m.id, m.tags.filter((t) => normalizeTag(t) !== normalizeTag(tag))) })

  /* ---------- arquivar e excluir ---------- */
  const crmOf = (list) => list.filter((m) => m.crmContactId)
  const unarchive = async (ids) => {
    try {
      await bulkUnarchiveCrmContacts(ids)
      toast.success(plural(ids.length, 'contato de volta à lista.', 'contatos de volta à lista.'))
      clearSelection()
      load()
    } catch {
      toast.error('Não deu para desarquivar. Tente de novo.')
    }
  }
  const archive = async (list) => {
    const ids = crmOf(list).map((m) => m.crmContactId)
    setBusy(true)
    try {
      await bulkArchiveCrmContacts(ids)
      // O servidor responde sucesso mesmo quando o contato é de um vendedor. Só a lista relida diz a verdade.
      const now = await load()
      const left = new Set((now || []).filter((m) => !m.archived).map((m) => m.crmContactId))
      const done = now ? ids.filter((id) => !left.has(id)) : ids
      const stuck = ids.length - done.length
      if (done.length) toast.success(plural(done.length, 'contato arquivado.', 'contatos arquivados.'), { action: { label: 'Desfazer', onClick: () => unarchive(done) } })
      if (stuck) toast.error(stuck === 1 ? '1 contato é de um vendedor. Só esse vendedor pode arquivar.' : `${stuck} contatos são de vendedores. Só os próprios vendedores podem arquivar.`)
      clearSelection()
    } catch {
      toast.error('Não deu para arquivar. Tente de novo.')
    } finally {
      setBusy(false)
      close()
    }
  }
  const destroy = async (list) => {
    const ids = crmOf(list).map((m) => m.crmContactId)
    setBusy(true)
    try {
      const { data } = await bulkDeleteCrmContacts(ids, { confirmPhrase: 'EXCLUIR' })
      const gone = new Set(data?.deletedIds || ids)
      removeRows(gone)
      toast.success(plural(data?.deleted ?? gone.size, 'contato excluído.', 'contatos excluídos.'))
      const kept = data?.forbidden?.length || 0
      if (kept) toast.error(`${plural(kept, 'contato não foi excluído', 'contatos não foram excluídos')}: só o vendedor de cada um pode excluir.`)
      clearSelection()
      load()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para excluir. Tente de novo.')
    } finally {
      setBusy(false)
      close()
    }
  }
  const askArchive = (list) => {
    const ids = crmOf(list).map((m) => m.crmContactId)
    if (!ids.length) return toast.info('Quem está só em grupo não tem conversa para arquivar.')
    if (filters.archived) return unarchive(ids)
    return setWin({ type: 'archive', list })
  }
  const askDelete = (list) => (crmOf(list).length ? setWin({ type: 'delete', list }) : toast.info('Quem está só em grupo não tem conversa para excluir.'))

  /* ---------- outras ações ---------- */
  const startChat = async (m) => {
    setBusy(true)
    try {
      const { data } = await createCrmContact({ phone: m.phone, name: nameOf(m) === 'Sem nome' ? undefined : m.name })
      const id = data?.conversation?.id
      navigate(id ? `/dashboard/chat?c=${encodeURIComponent(id)}` : '/dashboard/chat')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para criar o contato. Tente de novo.')
      setBusy(false)
      close()
    }
  }
  const openImport = async () => {
    const stages = await getCrmStages().then(({ data }) => data?.stages || []).catch(() => [])
    setWin({ type: 'import', stages })
  }
  const doExport = (list, partial) => {
    if (!list.length) return toast.info('Nenhum contato para exportar.')
    exportCsv(list, byTagDate, partial)
    return toast.success(`Arquivo com ${plural(list.length, 'contato', 'contatos')} baixado.`)
  }
  const syncGroups = async () => {
    toast.info('Atualizando participantes. Pode levar um minuto.')
    try {
      const { data } = await syncMembersParticipants(12)
      toast.success(`Participantes atualizados em ${plural(data?.synced || 0, 'grupo', 'grupos')}.`)
      load()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Não deu para atualizar os participantes. Tente de novo.')
    }
  }
  const copyPhone = (m) => navigator.clipboard?.writeText(phoneText(m)).then(() => toast.success('Telefone copiado.')).catch(() => toast.error('Não deu para copiar.'))
  const archiveItem = (list) => ({ label: filters.archived ? 'Desarquivar' : 'Arquivar', icon: filters.archived ? ArchiveRestore : Archive, onSelect: () => askArchive(list) })
  const menuFor = (m) => [
    m.conversationId ? { label: 'Abrir conversa', icon: MessageCircle, onSelect: () => open(m) } : { label: 'Iniciar conversa', icon: MessageCirclePlus, onSelect: () => setWin({ type: 'start', contact: m }) },
    { label: 'Ver dados', icon: Info, onSelect: () => setWin({ type: 'details', id: m.id }) },
    { label: 'Copiar telefone', icon: Copy, onSelect: () => copyPhone(m) },
    { label: 'Pôr tag', icon: Tag, onSelect: () => setWin({ type: 'tag', list: [m] }) },
    ...(m.crmContactId ? [archiveItem([m]), { divider: true }, { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => askDelete([m]) }] : []),
  ]
  const pageMenu = (
    <Menu
      items={[
        { label: 'Importar lista', icon: Upload, onSelect: openImport },
        { label: 'Exportar', icon: Download, onSelect: () => doExport(rows, false), disabled: !rows.length },
        { label: 'Gerenciar tags', icon: Tags, onSelect: () => setWin({ type: 'tags' }) },
        phone ? { label: 'Selecionar', icon: ListFilter, onSelect: () => setSelecting(true), disabled: !rows.length } : null,
        { label: 'Atualizar participantes dos grupos', icon: RefreshCw, onSelect: syncGroups },
        { label: 'Como ler esta lista', icon: Info, onSelect: () => setWin({ type: 'help' }) },
      ]}
      width="min-w-[272px]"
    />
  )

  const total = meta?.filteredTotal ?? rows.length
  const filtered = active > 0 || Boolean(term) || Boolean(filters.origin)
  const clearAll = () => {
    change(NO_FILTERS)
    setQ('')
  }
  const detail = win?.type === 'details' ? rows.find((m) => m.id === win.id) : null
  let body
  if (!ready && loading) body = <ListSkeleton rows={9} />
  else if (!rows.length && failed) body = <ErrorState onRetry={load} />
  else if (!rows.length && filters.archived && !term && !filters.origin && active === 1) body = <EmptyState title="Nenhum contato arquivado" action={<Button variant="secondary" onClick={() => change({ archived: false })}>Voltar aos contatos</Button>} />
  else if (!rows.length && filtered) body = <NoResults onClear={clearAll}>Nenhum contato combina com a busca e os filtros.</NoResults>
  else if (!rows.length) body = <EmptyState title="Nenhum contato ainda" action={<Button variant="secondary" onClick={openImport}>Importar lista</Button>}>Seus contatos aparecem aqui quando alguém escreve ou quando você importa uma lista.</EmptyState>
  else if (phone) body = <ContactsCards rows={rows} selected={selected} selecting={selecting} onToggle={toggle} onOpen={open} onHold={(m) => { setSelecting(true); setSelected((s) => new Set(s).add(m.id)) }} colors={colors} byTagDate={byTagDate} />
  else body = <ContactsTable rows={rows} selected={selected} onToggle={toggle} onToggleAll={(all) => setSelected(all ? new Set() : new Set(rows.map((m) => m.id)))} onOpen={open} menuFor={menuFor} colors={colors} byTagDate={byTagDate} />

  const n = win?.list ? crmOf(win.list).length : 0
  const skipped = win?.list ? win.list.length - n : 0
  const skippedText = skipped ? ` ${plural(skipped, 'contato que está só em grupo fica', 'contatos que estão só em grupo ficam')} na lista.` : ''

  return (
    <Page
      title="Contatos"
      actions={phone ? <><IconButton icon={Plus} label="Novo contato" size={22} onClick={() => setWin({ type: 'new' })} />{pageMenu}</> : <><Button onClick={() => setWin({ type: 'new' })}><Plus size={18} strokeWidth={1.8} />Novo contato</Button>{pageMenu}</>}
    >
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Input icon={Search} enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={ready && !filtered ? `Buscar entre ${total.toLocaleString('pt-BR')}${phone ? '' : ' contatos'}` : 'Nome, telefone, grupo ou anúncio'} aria-label="Buscar contato" className="!h-11 !text-[15px] max-lg:!text-base" />
          {q ? <button type="button" aria-label="Limpar busca" onClick={() => setQ('')} className="absolute inset-y-0 right-0 grid w-11 place-items-center text-ink3 hover:text-ink"><X size={18} strokeWidth={1.6} /></button> : null}
        </div>
        <Button variant="secondary" className="!h-11 max-lg:!px-3" onClick={() => setWin({ type: 'filters' })} aria-label={active ? `Filtros, ${active} em uso` : 'Filtros'}>
          <ListFilter size={20} strokeWidth={1.6} />{phone ? null : 'Filtros'}{active ? <span className="v-num text-go">{active}</span> : null}
        </Button>
      </div>
      <div className="mb-1 mt-4 flex items-end gap-4 max-lg:mt-2">
        <Tabs
          className="min-w-0 flex-1"
          label="Origem do contato"
          active={filters.origin}
          onChange={(origin) => change({ origin })}
          tabs={[{ id: '', label: 'Todos' }, { id: 'x1', label: phone ? 'Direta' : 'Conversa direta' }, { id: 'group', label: 'Só grupo' }, { id: 'both', label: 'Os dois' }]}
        />
        {filtered && ready && !phone ? <span className="v-num pb-2.5 text-ink2" role="status">{plural(total, 'contato', 'contatos')}{filters.archived ? ', arquivados' : ''}</span> : null}
      </div>
      {byTagDate ? <p className="py-2 text-ink2">O período conta a data em que a tag foi aplicada.</p> : null}
      {failed && rows.length ? <Notice className="my-2" action={<Button size="sm" variant="secondary" onClick={load}>Tentar de novo</Button>}>Não deu para atualizar. Esta é a última lista carregada.</Notice> : null}
      <div className={`transition-opacity duration-200 ${loading && ready ? 'opacity-60' : ''}`} aria-busy={loading}>{body}</div>

      {phone && selecting && !selected.size ? (
        <div data-selection-bar className="sticky z-30 mt-4 flex justify-center" style={{ bottom: 'calc(var(--bar-h, 0px) + 12px)' }}>
          <div className="v-in flex items-center gap-3 rounded-xl border border-line bg-s3 py-2 pl-4 pr-2 shadow-xl">Toque nos contatos.<Button size="sm" variant="ghost" onClick={clearSelection}>Cancelar</Button></div>
        </div>
      ) : null}
      <SelectionBar count={picked.length} onClear={clearSelection}>
        {phone ? (
          <>
            <IconButton icon={Tag} label="Pôr tag" onClick={() => setWin({ type: 'tag', list: picked })} />
            <IconButton icon={filters.archived ? ArchiveRestore : Archive} label={filters.archived ? 'Desarquivar' : 'Arquivar'} onClick={() => askArchive(picked)} />
            <IconButton icon={Download} label="Exportar" onClick={() => doExport(picked, true)} />
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => setWin({ type: 'tag', list: picked })}><Tag size={18} strokeWidth={1.6} />Tag</Button>
            <Button variant="ghost" onClick={() => askArchive(picked)}>{filters.archived ? <ArchiveRestore size={18} strokeWidth={1.6} /> : <Archive size={18} strokeWidth={1.6} />}{filters.archived ? 'Desarquivar' : 'Arquivar'}</Button>
            <Button variant="ghost" onClick={() => doExport(picked, true)}><Download size={18} strokeWidth={1.6} />Exportar</Button>
          </>
        )}
        <Menu label="Mais ações" items={[{ label: 'Excluir', icon: Trash2, danger: true, onSelect: () => askDelete(picked) }]} />
      </SelectionBar>

      {win?.type === 'filters' ? <ContactFilters value={filters} groups={groups} crmTags={crmTags} listTags={listTags} onApply={change} onClose={close} /> : null}
      {win?.type === 'tag' ? <ApplyTagModal count={win.list.length} tags={listTags} onApply={(t) => applyTag(t, win.list)} onClose={close} /> : null}
      {win?.type === 'tags' ? (
        <ManageTagsModal
          tags={listTags}
          onClose={close}
          onCreate={(t) => setStore({ ...store, catalogExtras: [...store.catalogExtras, t] })}
          onRename={(a, b) => { const r = renameTagGlobally(store.overrides, store.catalogExtras, a, b); if (r) setStore(r); if (filters.tag === a) change({ tag: b }) }}
          onDelete={(t) => { setStore(removeTagGlobally(store.overrides, store.catalogExtras, t)); if (filters.tag === t) change({ tag: '' }); toast.success(`Tag ${displayTag(t)} excluída.`) }}
        />
      ) : null}
      {detail ? (
        <ContactDetails
          contact={detail}
          onClose={close}
          onRemoveTag={removeTag}
          actions={<><Button variant="secondary" onClick={() => copyPhone(detail)}><Copy size={18} strokeWidth={1.6} />Copiar telefone</Button>{detail.conversationId ? <Button onClick={() => open(detail)}>Abrir conversa</Button> : <Button onClick={() => setWin({ type: 'start', contact: detail })}>Iniciar conversa</Button>}</>}
        />
      ) : null}
      <Modal isOpen={win?.type === 'help'} onClose={close} title="Como ler esta lista" size="sm" footer={<Button onClick={close}>Entendi</Button>}>
        <p className="text-sm text-ink2">Reúne quem conversa com você e quem está nos seus grupos. O mesmo telefone aparece uma vez só.</p>
        <dl className="mt-4 divide-y divide-line border-y border-line text-sm">
          {[['Conversa direta', 'Escreveu para você ou recebeu mensagem sua.'], ['Só grupo', 'Está em um grupo seu, mas vocês ainda não conversaram.'], ['Os dois', 'Está em um grupo e também conversa com você.']].map(([name, text]) => (
            <div key={name} className="py-3"><dt className="font-medium text-ink">{name}</dt><dd className="mt-0.5 text-ink2">{text}</dd></div>
          ))}
        </dl>
      </Modal>
      <ConfirmModal isOpen={win?.type === 'start'} onClose={close} onConfirm={() => startChat(win.contact)} loading={busy} variant="primary" title={`Iniciar conversa com ${!win?.contact ? '' : nameOf(win.contact) === 'Sem nome' ? phoneText(win.contact) : win.contact.name}?`} confirmLabel="Iniciar conversa" message="Isso cria o contato no seu CRM. Nenhuma mensagem é enviada." />
      <ConfirmModal isOpen={win?.type === 'archive'} onClose={close} onConfirm={() => archive(win.list)} loading={busy} loadingLabel="Arquivando…" variant="primary" title={`Arquivar ${plural(n, 'contato', 'contatos')}?`} confirmLabel="Arquivar" message={`${n === 1 ? 'Sai' : 'Saem'} da lista e do Funil e ${n === 1 ? 'ganha' : 'ganham'} a tag BASE ANTIGA. Nada é apagado.${skippedText}`} />
      <ConfirmModal
        isOpen={win?.type === 'delete'}
        onClose={close}
        onConfirm={() => destroy(win.list)}
        loading={busy}
        loadingLabel="Excluindo…"
        title={`Excluir ${plural(n, 'contato', 'contatos')}?`}
        confirmLabel={`Excluir ${plural(n, 'contato', 'contatos')}`}
        requireTypedPhrase="EXCLUIR"
        extraAction={filters.archived ? null : <Button variant="secondary" disabled={busy} onClick={() => setWin({ type: 'archive', list: win.list })}>Arquivar</Button>}
        message={`Conversas, mensagens, orçamentos, vendas e lembretes de ${plural(n, 'contato', 'contatos')} saem do CRM. O WhatsApp do celular não muda. Não dá para desfazer. Se quiser guardar o histórico, arquive.${skippedText}`}
      />
      <Suspense fallback={null}>
        {win?.type === 'new' ? <AddCrmContactModal isOpen onClose={close} members={team} showSellerSelect={isOrgOwner && team.length > 1} onCreated={(r) => { close(); const id = r?.conversation?.id; if (id) navigate(`/dashboard/chat?c=${encodeURIComponent(id)}`); else load() }} /> : null}
        {win?.type === 'import' ? <ImportContactsModal isOpen onClose={close} stages={win.stages} onDone={load} /> : null}
      </Suspense>
    </Page>
  )
}

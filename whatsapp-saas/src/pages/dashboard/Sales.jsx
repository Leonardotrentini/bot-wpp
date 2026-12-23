import { ChevronLeft, ChevronRight, ListChecks, ListFilter, MessageCircle, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'
import { periodText, rangeOf, shortDay } from '../../lib/period.js'
import { dayTime, hhmm, money, moneyShort } from '../../lib/relativeTime.js'
import { deleteCrmContactActivity, fetchOrgSellers, getCrmSales, getCrmTags, getReportDashboard } from '../../services/api.js'
import { Page } from '../../components/layout/Page.jsx'
import { Button, IconButton } from '../../components/common/Button.jsx'
import { DayChart } from '../../components/common/DayChart.jsx'
import { FieldLabel } from '../../components/common/Field.jsx'
import { Input } from '../../components/common/Input.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { FiltersModal } from '../../components/common/FiltersModal.jsx'
import { ConfirmModal } from '../../components/common/Modal.jsx'
import { PeriodTabs } from '../../components/common/PeriodTabs.jsx'
import { Select } from '../../components/common/Select.jsx'
import { SelectionBar } from '../../components/common/SelectionBar.jsx'
import { ListSkeleton, Skeleton } from '../../components/common/Skeleton.jsx'
import { EmptyState, ErrorState, NoResults, Notice } from '../../components/common/States.jsx'
import { Segmented } from '../../components/common/Tabs.jsx'
import { UserAvatar } from '../../components/common/UserAvatar.jsx'
import { Dot } from '../../components/crm/funnel/pieces.jsx'
import { fillDays, salesParams } from '../../components/home/useHomeData.js'
import { SaleModal } from '../../components/sales/SaleModal.jsx'

const LIMIT = 30
const NONE = { seller: '', tag: '', type: '' }
const TYPE = { new: 'Cliente novo', returning: 'Já comprou' }
const first = (s) => String(s || '').split(' ')[0]
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const spDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
const salesText = (n) => (n === 1 ? '1 venda' : `${n} vendas`)

export function Sales() {
  const toast = useToast()
  const navigate = useNavigate()
  const phone = useMobileLayout()
  const { isOrgOwner } = useAuth()
  const [params, setParams] = useSearchParams()
  const [period, setPeriod] = useState({ period: params.get('vendedor') ? '30d' : '7d', start: '', end: '' })
  const [filters, setFilters] = useState({ ...NONE, seller: params.get('vendedor') || '' })
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  const [state, setState] = useState({ rows: [], summary: null, total: 0, pages: 0, loading: true, failed: false })
  const [chart, setChart] = useState(null)
  const [sellers, setSellers] = useState([])
  const [tags, setTags] = useState([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState(() => new Map())
  const [form, setForm] = useState(null)
  const [removing, setRemoving] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const seq = useRef(0)

  const asked = params.get('nova') === '1'
  const linkedSeller = params.get('vendedor')
  useEffect(() => {
    if (!asked && !linkedSeller) return
    if (asked) setForm({})
    setParams({}, { replace: true })
  }, [asked, linkedSeller, setParams])

  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q.trim())
      setPage(1)
    }, 350)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    let alive = true
    if (isOrgOwner) fetchOrgSellers().then((r) => alive && setSellers(r.sellers || [])).catch(() => {})
    getCrmTags().then(({ data }) => alive && setTags(data?.tags || [])).catch(() => {})
    return () => {
      alive = false
    }
  }, [isOrgOwner])

  const range = useMemo(() => rangeOf(period), [period])
  const load = useCallback(async () => {
    const id = ++seq.current
    setState((s) => ({ ...s, loading: true }))
    try {
      const { data } = await getCrmSales({
        ...salesParams(range),
        q: term || undefined,
        page,
        limit: LIMIT,
        sellerUserId: filters.seller || undefined,
        tagId: filters.tag || undefined,
        customerType: filters.type || undefined,
      })
      if (id !== seq.current) return
      const rows = data.sales || []
      const p = data.pagination || {}
      // Excluiu o último da página: volta uma.
      if (!rows.length && page > 1) return setPage(page - 1)
      setState((s) => ({
        rows: phone && page > 1 ? [...s.rows.filter((r) => !rows.some((x) => x.id === r.id)), ...rows] : rows,
        summary: data.summary || { count: 0, totalAmount: 0, averageAmount: 0 },
        total: p.total || 0,
        pages: p.pages || 0,
        loading: false,
        failed: false,
      }))
    } catch {
      if (id === seq.current) setState((s) => ({ ...s, loading: false, failed: true }))
    }
  }, [range, term, page, filters, phone])
  useEffect(() => {
    load()
    return () => {
      seq.current += 1
    }
  }, [load])

  // O gráfico acompanha período e vendedor. Com busca, tag ou tipo ele não teria como bater com o total.
  const chartable = !phone && range && range.days > 1 && range.days <= 92 && !term && !filters.tag && !filters.type
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!chartable) return undefined
    let alive = true
    getReportDashboard({ period: 'custom', startDate: range.start, endDate: range.end, metaPeriod: 'custom', sellerUserId: filters.seller || undefined })
      .then(({ data }) => alive && setChart({ range, seller: filters.seller, points: fillDays(data?.crm?.sales?.byDay, range) }))
      .catch(() => alive && setChart(null))
    return () => {
      alive = false
    }
  }, [chartable, range, filters.seller, version])

  const reload = () => {
    setVersion((v) => v + 1)
    if (phone && page > 1) setPage(1)
    else load()
  }
  const changePeriod = (v) => {
    setPeriod(v)
    setPage(1)
  }
  const changeFilters = (v) => {
    setFilters(v)
    setPage(1)
  }
  const active = Object.values(filters).filter(Boolean).length
  const filtered = active > 0 || Boolean(term)
  const clearAll = () => {
    changeFilters(NONE)
    setQ('')
    setTerm('')
  }
  const { rows, summary } = state
  const stopSelecting = () => {
    setSelecting(false)
    setPicked(new Map())
  }
  const toggle = (sale) =>
    setPicked((prev) => {
      const next = new Map(prev)
      if (!next.delete(sale.id)) next.set(sale.id, sale)
      return next
    })
  const pageAll = rows.length > 0 && rows.every((r) => picked.has(r.id))
  const open = (sale) => (selecting ? toggle(sale) : sale.contact?.conversationId ? navigate(`/dashboard/chat?c=${encodeURIComponent(sale.contact.conversationId)}`) : setForm({ sale }))

  const removeSales = async () => {
    const list = removing.filter((s) => s.contact?.id)
    setDeleting(true)
    const done = []
    for (const sale of list) {
      try {
        await deleteCrmContactActivity(sale.contact.id, sale.id)
        done.push(sale.id)
      } catch {
        /* contado abaixo */
      }
    }
    setDeleting(false)
    setRemoving(null)
    const fail = removing.length - done.length
    if (done.length) toast.success(done.length === 1 ? 'Venda excluída.' : `${done.length} vendas excluídas.`)
    if (fail) toast.error(fail === 1 ? '1 venda não pôde ser excluída.' : `${fail} vendas não puderam ser excluídas.`)
    setPicked((prev) => new Map([...prev].filter(([id]) => !done.includes(id))))
    if (!fail) setSelecting(false)
    reload()
  }

  const rowMenu = (sale) => [
    { label: 'Editar', icon: Pencil, onSelect: () => setForm({ sale }), disabled: !sale.contact?.id },
    sale.contact?.conversationId ? { label: 'Abrir conversa', icon: MessageCircle, onSelect: () => navigate(`/dashboard/chat?c=${encodeURIComponent(sale.contact.conversationId)}`) } : null,
    { divider: true },
    { label: 'Excluir', icon: Trash2, danger: true, onSelect: () => setRemoving([sale]), disabled: !sale.contact?.id },
  ].filter(Boolean)
  const pageMenu = (
    <Menu
      items={[
        { label: 'Selecionar', icon: ListChecks, onSelect: () => setSelecting(true), disabled: !rows.length },
        { label: 'Atualizar', icon: RefreshCw, onSelect: reload },
      ]}
    />
  )
  const register = () => setForm({})
  const tabs = <PeriodTabs value={period} onChange={changePeriod} extras={[{ id: '90d', label: '90 dias' }, { id: 'all', label: 'Todo o período' }]} />
  const search = (
    <div className="relative w-full">
      <Input icon={Search} enterKeyHint="search" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={phone} placeholder="Cliente, telefone ou nº do pedido" aria-label="Buscar venda" className={q ? 'pr-10' : ''} />
      {q ? <button type="button" aria-label="Limpar busca" onClick={() => setQ('')} className="absolute inset-y-0 right-0 grid w-10 place-items-center text-ink3 hover:text-ink"><X size={16} /></button> : null}
    </div>
  )
  const showChart = chartable && chart?.range === range && chart.seller === filters.seller && chart.points.some((p) => p.amount > 0)
  const total = summary ? money(summary.totalAmount, 0) : null

  let list
  if (!rows.length && state.loading) list = <ListSkeleton rows={8} avatar={!phone} />
  else if (!rows.length && state.failed) list = <ErrorState onRetry={load} />
  else if (!rows.length && filtered) list = <NoResults onClear={clearAll}>Nenhuma venda combina com a busca e os filtros.</NoResults>
  else if (!rows.length && period.period !== 'all')
    list = <EmptyState title="Nenhuma venda neste período" action={<Button variant="secondary" onClick={() => changePeriod({ period: 'all', start: '', end: '' })}>Ver todo o período</Button>}>Vendas registradas em outras datas continuam guardadas.</EmptyState>
  else if (!rows.length) list = <EmptyState title="Nenhuma venda registrada ainda" action={<Button onClick={register}>Registrar venda</Button>}>Registre pela conversa ou aqui. O total aparece em ouro.</EmptyState>
  else if (phone) list = <PhoneList {...{ rows, selecting, picked, toggle, open, rowMenu, isOrgOwner }} />
  else list = <SalesTable {...{ rows, selecting, picked, toggle, open, rowMenu, isOrgOwner, pageAll }} onAll={() => setPicked((prev) => { const next = new Map(prev); rows.forEach((r) => (pageAll ? next.delete(r.id) : next.set(r.id, r))); return next })} />

  const removeTotal = removing?.reduce((s, x) => s + Number(x.amount || 0), 0)
  const from = (page - 1) * LIMIT + 1

  return (
    <Page
      title="Vendas"
      contentClassName="max-lg:flex max-lg:flex-col max-lg:!pb-0"
      actions={
        phone ? (
          <>
            <IconButton icon={Search} label="Buscar" active={searchOpen} onClick={() => { setSearchOpen((v) => !v); if (searchOpen) setQ('') }} />
            <IconButton icon={ListFilter} label={active ? `Filtros, ${active} ligados` : 'Filtros'} active={active > 0} onClick={() => setFiltersOpen(true)} />
            {pageMenu}
          </>
        ) : (
          <><Button onClick={register}><Plus size={18} strokeWidth={1.8} />Registrar venda</Button>{pageMenu}</>
        )
      }
    >
      {phone ? <>{searchOpen ? <div className="mb-2">{search}</div> : null}{tabs}</> : null}
      <section aria-label="Resumo" className="flex items-end gap-12 max-lg:block max-lg:py-3 lg:min-h-[104px]">
        <div>
          <p className="text-ink2 max-lg:sr-only">Vendido {periodText(period)}</p>
          {total ? <p title={money(summary.totalAmount)} className="v-title text-[46px] leading-[56px] text-gold max-lg:text-[38px] max-lg:leading-[46px]">{total}</p> : state.failed ? <p className="v-title text-[46px] leading-[56px] text-ink3 max-lg:text-[38px] max-lg:leading-[46px]">—</p> : <Skeleton className="my-2 h-10 w-52" />}
        </div>
        {phone ? (
          <p className="min-h-6 text-ink2 max-lg:text-[15px]">{summary?.count ? `${salesText(summary.count)}, ${money(summary.averageAmount, 0)} em média` : ''}</p>
        ) : (
          <>
            <div><p className="text-ink2">Vendas</p><p className="v-title text-2xl leading-[42px]">{summary ? summary.count.toLocaleString('pt-BR') : state.failed ? '—' : '…'}</p></div>
            <div><p className="text-ink2">Valor médio por venda</p><p className="v-title text-2xl leading-[42px]">{summary?.count ? money(summary.averageAmount, 0) : '—'}</p></div>
            {showChart ? <DayChart points={chart.points} height={100} className="ml-auto max-w-[440px]" /> : null}
          </>
        )}
      </section>
      {phone ? null : (
        <div className="mt-6 flex items-center gap-2">
          <div className="min-w-0 flex-1">{tabs}</div>
          <div className="w-[300px]">{search}</div>
          <Button variant="secondary" onClick={() => setFiltersOpen(true)}><ListFilter size={18} strokeWidth={1.6} />Filtros{active ? <span className="v-num text-go">{active}</span> : null}</Button>
        </div>
      )}
      {state.failed && rows.length ? <Notice className="mt-3" action={<Button size="sm" variant="secondary" onClick={load}>Tentar de novo</Button>}>Não deu para atualizar. Esta é a última lista carregada.</Notice> : null}
      <div className={`transition-opacity duration-200 ${state.loading && rows.length && !(phone && page > 1) ? 'opacity-60' : ''}`} aria-busy={state.loading}>{list}</div>

      {phone && rows.length > 0 && rows.length < state.total ? (
        <Button variant="secondary" className="mt-4 w-full" loading={state.loading} onClick={() => setPage((p) => p + 1)}>Mostrar mais</Button>
      ) : null}
      {!phone && state.pages > 1 ? (
        <nav aria-label="Páginas" className="mt-3 flex items-center justify-end gap-1 text-ink2">
          <span className="v-num mr-2">{from} a {Math.min(state.total, from + rows.length - 1)} de {state.total}</span>
          <IconButton icon={ChevronLeft} label="Página anterior" disabled={page <= 1 || state.loading} onClick={() => setPage(page - 1)} />
          <IconButton icon={ChevronRight} label="Próxima página" disabled={page >= state.pages || state.loading} onClick={() => setPage(page + 1)} />
        </nav>
      ) : null}

      {selecting ? (
        picked.size ? (
          <SelectionBar count={picked.size} noun={['selecionada', 'selecionadas']} onClear={stopSelecting}>
            <Button variant="ghost" className="!text-err" onClick={() => setRemoving([...picked.values()])}><Trash2 size={18} strokeWidth={1.6} />Excluir</Button>
          </SelectionBar>
        ) : (
          <div data-selection-bar className="sticky z-30 mt-4 flex justify-center" style={{ bottom: 'calc(var(--bar-h, 0px) + 16px)' }}>
            <div className="v-in flex items-center gap-3 rounded-xl border border-line bg-s3 py-2 pl-4 pr-2 shadow-xl">Toque nas vendas para selecionar.<Button size="sm" variant="ghost" onClick={stopSelecting}>Cancelar</Button></div>
          </div>
        )
      ) : phone && (rows.length > 0 || period.period !== 'all' || filtered) ? (
        <div data-selection-bar className="sticky z-20 mt-auto bg-bg pb-3 pt-5" style={{ bottom: 'var(--bar-h, 0px)' }}>
          <Button size="lg" className="w-full" onClick={register}><Plus size={18} strokeWidth={1.8} />Registrar venda</Button>
        </div>
      ) : null}

      <SalesFilters key={filtersOpen ? 'aberto' : 'fechado'} isOpen={filtersOpen} onClose={() => setFiltersOpen(false)} value={filters} onApply={changeFilters} sellers={isOrgOwner ? sellers : []} tags={tags} />
      <SaleModal isOpen={Boolean(form)} sale={form?.sale} sellers={sellers} isOwner={isOrgOwner} onClose={() => setForm(null)} onSaved={reload} />
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={removeSales}
        loading={deleting}
        loadingLabel="Excluindo…"
        title={removing?.length === 1 ? 'Excluir esta venda?' : `Excluir ${removing?.length} vendas?`}
        confirmLabel={removing?.length === 1 ? 'Excluir venda' : 'Excluir vendas'}
        message={removing?.length === 1 ? `${moneyShort(removeTotal)} de ${removing[0].contact?.name || 'contato'} saem do total. Não dá para desfazer.` : `${moneyShort(removeTotal)} saem do total. Não dá para desfazer.`}
      />
    </Page>
  )
}

function SaleTags({ tags }) {
  const list = tags || []
  if (!list.length) return <span className="text-ink3">—</span>
  return (
    <span className="flex min-w-0 items-center gap-3 text-xs text-ink2" title={list.map((t) => t.name).join(', ')}>
      {list.slice(0, 2).map((t) => (
        <span key={t.id} className="flex min-w-0 items-center gap-1.5"><Dot color={t.color} /><span className="truncate">{t.name}</span></span>
      ))}
      {list.length > 2 ? <span className="shrink-0 text-ink3">+{list.length - 2}</span> : null}
    </span>
  )
}

function SalesTable({ rows, selecting, picked, toggle, open, rowMenu, isOrgOwner, pageAll, onAll }) {
  const th = 'h-10 px-3 text-left text-xs font-normal text-ink3'
  return (
    <div className="-mx-3 mt-1">
      <table className="w-full table-fixed">
        <colgroup>{selecting ? <col className="w-11" /> : null}<col /><col className="w-[17%] max-2xl:hidden" />{isOrgOwner ? <col className="w-[17%] 2xl:w-[15%]" /> : null}<col className="w-[17%] 2xl:w-[14%]" /><col className="w-[16%] 2xl:w-[13%]" /><col className="w-[14%] 2xl:w-[11%]" /><col className="w-14" /></colgroup>
        <thead>
          <tr>
            {selecting ? <th className={th}><input type="checkbox" className="vg-checkbox" checked={pageAll} onChange={onAll} aria-label="Selecionar esta página" /></th> : null}
            <th className={th}>Cliente</th><th className={`${th} max-2xl:hidden`}>Tags</th>{isOrgOwner ? <th className={th}>Vendedor</th> : null}<th className={th}>Tipo</th><th className={th}>Data</th><th className={`${th} !text-right`}>Valor</th><th className={th}><span className="sr-only">Ações</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id} onClick={() => open(s)} className={`group h-[52px] cursor-pointer border-t border-line transition-colors hover:bg-s1 ${picked.has(s.id) ? 'bg-sel hover:bg-sel' : ''}`}>
              {selecting ? <td className="px-3" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="vg-checkbox" checked={picked.has(s.id)} onChange={() => toggle(s)} aria-label={`Selecionar venda de ${s.contact?.name || 'contato'}`} /></td> : null}
              <td className="px-3">
                <button type="button" onClick={(e) => { e.stopPropagation(); open(s) }} className="flex w-full items-center gap-3 text-left">
                  <UserAvatar name={s.contact?.name} src={s.contact?.avatarUrl} size="sm" className="!h-7 !w-7 !text-xs" autoFetch={false} />
                  <span className="min-w-0">
                    <span data-nome className="block truncate font-semibold">{s.contact?.name || 'Sem nome'}</span>
                    {s.ticket ? <span className="v-num block truncate text-xs leading-4 text-ink3">{/^ped/i.test(s.ticket) ? s.ticket : `Pedido ${s.ticket}`}</span> : null}
                  </span>
                </button>
              </td>
              <td className="px-3 max-2xl:hidden"><SaleTags tags={s.tags} /></td>
              {isOrgOwner ? <td className="truncate px-3">{s.seller?.name || '—'}</td> : null}
              <td className="truncate px-3">{TYPE[s.customerType] || <span className="text-ink3">Não informado</span>}</td>
              <td className="v-num truncate px-3">{upper(dayTime(s.confirmedAt))}</td>
              <td className="v-num px-3 text-right font-semibold">{money(s.amount)}</td>
              <td className="px-1 text-right" onClick={(e) => e.stopPropagation()}><Menu label={`Ações da venda de ${s.contact?.name || 'contato'}`} items={rowMenu(s)} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100" /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PhoneList({ rows, selecting, picked, toggle, open, rowMenu, isOrgOwner }) {
  const days = []
  rows.forEach((s) => {
    const day = spDay(s.confirmedAt)
    if (days.at(-1)?.day !== day) days.push({ day, rows: [] })
    days.at(-1).rows.push(s)
  })
  const name = (g) => {
    const word = dayTime(g.rows[0].confirmedAt).split(',')[0]
    return /hoje|ontem/.test(word) ? upper(word) : shortDay(g.day, g.day.slice(0, 4) !== String(new Date().getFullYear()))
  }
  return days.map((g) => (
    <section key={g.day} className="mb-3">
      <h2 className="border-b border-line pb-1.5 text-xs font-semibold text-ink3">{name(g)}</h2>
      {g.rows.map((s) => (
        <div key={s.id} className={`flex min-h-[58px] items-center border-b border-line last:border-b-0 ${picked.has(s.id) ? '-mx-4 bg-sel px-4' : ''}`}>
          {selecting ? <input type="checkbox" className="vg-checkbox mr-3" checked={picked.has(s.id)} onChange={() => toggle(s)} aria-label={`Selecionar venda de ${s.contact?.name || 'contato'}`} /> : null}
          <button type="button" onClick={() => open(s)} className="flex min-h-[58px] min-w-0 flex-1 items-center gap-3 text-left">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-semibold leading-[22px]">{s.contact?.name || 'Sem nome'}</span>
              <span className="block truncate text-ink2">{[isOrgOwner ? first(s.seller?.name) : hhmm(s.confirmedAt), (s.customerType === 'new' ? 'novo' : TYPE[s.customerType]?.toLowerCase()), s.ticket].filter(Boolean).join(', ')}</span>
            </span>
            <b className="v-num text-base font-semibold">{money(s.amount)}</b>
          </button>
          {selecting ? null : <Menu title={s.contact?.name || 'Venda'} label={`Ações da venda de ${s.contact?.name || 'contato'}`} items={rowMenu(s)} className="-mr-2.5" />}
        </div>
      ))}
    </section>
  ))
}

function SalesFilters({ isOpen, onClose, value, onApply, sellers, tags }) {
  const [draft, setDraft] = useState(value)
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }))
  return (
    <FiltersModal isOpen={isOpen} onClose={onClose} active={Object.values(draft).some(Boolean)} onClear={() => setDraft(NONE)} onApply={() => onApply(draft)} applyLabel="Ver vendas">
        {sellers.length > 1 ? (
          <Select label="Vendedor" value={draft.seller} onChange={(e) => set({ seller: e.target.value })}>
            <option value="">Toda a equipe</option>
            {sellers.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
          </Select>
        ) : null}
        <Select label="Tag do cliente" value={draft.tag} onChange={(e) => set({ tag: e.target.value })}>
          <option value="">Qualquer tag</option>
          {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>
        <div>
          <FieldLabel>Tipo</FieldLabel>
          <Segmented label="Tipo de cliente" value={draft.type} onChange={(type) => set({ type })} options={[{ value: '', label: 'Todos' }, { value: 'new', label: 'Novo' }, { value: 'returning', label: 'Já comprou' }]} className="!flex" />
        </div>
    </FiltersModal>
  )
}

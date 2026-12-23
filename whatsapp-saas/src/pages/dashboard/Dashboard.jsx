import { ArrowRight, ChartNoAxesColumn, LayoutDashboard, RefreshCw, UserRound, UsersRound } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useReportLayout } from '../../hooks/useReportLayout.js'
import { encodeFunnelTagGroups, funnelStepsToTagGroups } from '../../lib/reportFunnelConfig.js'
import { resolveMetricData } from '../../lib/reportMetricCatalog.js'
import { includesToday, periodText, previousRange, rangeOf } from '../../lib/period.js'
import { money, moneyShort } from '../../lib/relativeTime.js'
import { fetchOrgSellers } from '../../services/api.js'
import { Page, SectionTitle } from '../../components/layout/Page.jsx'
import { Button } from '../../components/common/Button.jsx'
import { DayChart } from '../../components/common/DayChart.jsx'
import { Menu } from '../../components/common/Menu.jsx'
import { PeriodTabs } from '../../components/common/PeriodTabs.jsx'
import { Select } from '../../components/common/Select.jsx'
import { Skeleton } from '../../components/common/Skeleton.jsx'
import { ErrorState, Notice } from '../../components/common/States.jsx'
import { CutBar } from '../../components/common/Trilho.jsx'
import { UserAvatar } from '../../components/common/UserAvatar.jsx'
import { FirstSteps } from '../../components/home/FirstSteps.jsx'
import { FullReport } from '../../components/home/FullReport.jsx'
import { FunnelBars } from '../../components/home/FunnelBars.jsx'
import { NowStrip } from '../../components/home/NowStrip.jsx'
import { Overview } from '../../components/home/Overview.jsx'
import { fillDays, usePeriodData, useSellerRanking, useWaitingForMe } from '../../components/home/useHomeData.js'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

const greeting = () => {
  const h = new Date().getHours()
  return h < 5 ? 'Boa noite' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'
}
const change = (now, before) => (before > 0 && now != null ? Math.round(((now - before) / before) * 100) : null)

function Stat({ label, value, delta, unit = '%', digits = 0, goodWhenDown = false }) {
  const show = delta != null && Math.abs(delta) >= (digits ? 0.1 : 1)
  const good = goodWhenDown ? delta < 0 : delta > 0
  return (
    <div className="min-w-0">
      <p className="text-ink2">{label}</p>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="v-title text-2xl leading-[34px]">{value}</span>
        {show ? <span className={`v-num text-xs font-semibold ${good ? 'text-go' : 'text-ink3'}`}>{delta > 0 ? '+' : '−'}{Math.abs(delta).toLocaleString('pt-BR', { maximumFractionDigits: digits })}{unit}</span> : null}
      </p>
    </div>
  )
}

export function Dashboard() {
  const [params] = useSearchParams()
  return params.get('relatorio') ? <FullReport /> : <Home />
}

function Home() {
  const { user, isOrgOwner } = useAuth()
  const navigate = useNavigate()
  const phone = useMobileLayout()
  const { layout } = useReportLayout(user?.id)
  const [value, setValue] = useState({ period: '7d', start: '', end: '' })
  const [seller, setSeller] = useState('')
  const [sellers, setSellers] = useState([])
  const waiting = useWaitingForMe()

  useEffect(() => {
    if (!isOrgOwner) return undefined
    let alive = true
    fetchOrgSellers().then((r) => alive && setSellers(r.sellers || [])).catch(() => {})
    return () => {
      alive = false
    }
  }, [isOrgOwner])

  const range = useMemo(() => rangeOf(value), [value])
  const previous = useMemo(() => previousRange(range, value.period), [range, value.period])
  const tagGroups = useMemo(() => encodeFunnelTagGroups(funnelStepsToTagGroups(layout.funnelSteps)), [layout.funnelSteps])
  const soFar = includesToday(range)
  const { data, loading, failed, at, reload, refresh } = usePeriodData({ range, previous, sellerUserId: seller, funnelTagGroups: tagGroups, live: soFar })
  const ranking = useSellerRanking({ sellers, range, enabled: isOrgOwner && sellers.length > 1 && !seller })

  const report = data?.report
  const sales = data?.sales || report?.crm?.sales?.summary || { count: 0, totalAmount: 0, averageAmount: 0 }
  const oldSales = data?.beforeSales || data?.before?.crm?.sales?.summary
  const newContacts = report ? resolveMetricData('crm.conversations_started', report).value : null
  const oldContacts = data?.before ? resolveMetricData('crm.conversations_started', data.before).value : null
  const rate = newContacts ? (sales.count / newContacts) * 100 : null
  const oldRate = oldContacts && oldSales ? (oldSales.count / oldContacts) * 100 : null
  const cost = report ? resolveMetricData('attr.cost_per_lead', report) : null
  const oldCost = data?.before ? resolveMetricData('attr.cost_per_lead', data.before).value : null
  const noReport = Boolean(data) && !report
  const adsOn = Boolean(report?.meta?.connected)
  const adsFailed = (report?.meta_info?.partialErrors || []).some((e) => /meta|an[uú]ncio/i.test(`${e.source}`)) || (adsOn && cost?.unavailable)
  const points = report && range ? fillDays(report.crm?.sales?.byDay, range) : []
  const before = data?.before && previous ? fillDays(data.before.crm?.sales?.byDay, previous) : null
  const beforeOn = Boolean(before?.some((p) => p.amount > 0))
  const delta = oldSales ? change(sales.totalAmount, oldSales.totalAmount) : null
  const steps = report ? resolveMetricData('meta.conversions', { ...report, funnelSteps: layout.funnelSteps }).steps : []
  const beforeText = previous ? (previous.days === 1 ? 'no dia anterior' : `nos ${previous.days} dias anteriores`) : ''
  const chart = points.length > 1 && sales.count > 0
  const people = new Map(sellers.map((s) => [s.userId, s]))

  const tabs = <PeriodTabs value={value} onChange={setValue} />
  const more = (
    <Menu
      items={[
        { label: 'Ver relatório completo', icon: ChartNoAxesColumn, onSelect: () => navigate('/dashboard?relatorio=1') },
        { label: 'Personalizar relatório', icon: LayoutDashboard, onSelect: () => navigate('/dashboard?relatorio=1&editar=1') },
        { label: 'Atualizar', icon: RefreshCw, onSelect: reload },
        ...(phone && isOrgOwner && sellers.length > 1
          ? [{ divider: true }, { label: 'Toda a equipe', icon: UsersRound, checked: !seller, onSelect: () => setSeller('') }, ...sellers.map((s) => ({ label: s.name, icon: UserRound, checked: seller === s.userId, onSelect: () => setSeller(s.userId) }))]
          : []),
      ]}
    />
  )
  const sellerFilter = isOrgOwner && sellers.length > 1 ? (
    <Select value={seller} onChange={(e) => setSeller(e.target.value)} aria-label="Vendedor" className="w-[176px]">
      <option value="">Toda a equipe</option>
      {sellers.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
    </Select>
  ) : null

  return (
    <Page
      title={`${greeting()}, ${String(user?.name || '').split(' ')[0]}`}
      docTitle="Início"
      bell
      actions={phone ? null : <>{sellerFilter}<span className="ml-3">{tabs}</span>{more}</>}
      contentClassName="flex flex-col gap-7 max-lg:gap-5"
    >
      <NowStrip waiting={waiting} />
      <FirstSteps userId={user?.id} waiting={waiting} />
      {phone ? (
        <div className="-mb-2 flex items-center">
          <div className="min-w-0 flex-1">{tabs}</div>{more}
        </div>
      ) : null}

      {!data ? (
        failed ? <ErrorState onRetry={reload} /> : <HomeSkeleton />
      ) : (
        <div className={`flex flex-col gap-7 transition-opacity duration-200 max-lg:gap-5 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
          {failed ? <p role="status" className="text-warn">Não deu para atualizar agora. Estes são os últimos números carregados.</p> : null}
          <section aria-label="Vendido" className="grid items-center gap-x-10 gap-y-4 lg:grid-cols-[300px_minmax(0,1fr)]">
            <div>
              <p className="text-ink2 max-lg:text-[15px]">Vendido {periodText(value)}{seller ? `, ${people.get(seller)?.name}` : ''}</p>
              <p className="v-title my-0.5 text-[46px] leading-[56px] text-gold max-lg:text-[38px] max-lg:leading-[46px]" title={money(sales.totalAmount)}>{money(sales.totalAmount, 0)}</p>
              {delta != null && beforeText ? (
                <p className="text-ink2">
                  {delta === 0 ? `O mesmo que ${beforeText}` : <>{soFar ? 'Até agora, ' : ''}<b className={`font-semibold ${delta > 0 ? 'text-go' : 'text-ink'}`}>{Math.abs(delta)}% a {delta > 0 ? 'mais' : 'menos'}</b> que {beforeText}</>}
                </p>
              ) : null}
              {chart && beforeOn ? (
                <p className="mt-4 flex gap-4 text-xs text-ink2 max-lg:mt-2">
                  <span className="flex items-center gap-1.5"><i className="h-[2.5px] w-3.5 bg-go" aria-hidden />Agora</span>
                  <span className="flex items-center gap-1.5"><i className="w-3.5 border-t-2 border-dotted border-ink3" aria-hidden />Antes</span>
                </p>
              ) : null}
            </div>
            {chart ? (
              <DayChart points={points} previous={beforeOn ? before : null} height={phone ? 132 : 200} />
            ) : sales.count === 0 ? (
              <div className="flex flex-wrap items-center gap-3 text-ink2">
                Sem vendas neste período.
                {value.period !== '30d' ? <Button size="sm" variant="secondary" onClick={() => setValue({ period: '30d', start: '', end: '' })}>Ver 30 dias</Button> : null}
              </div>
            ) : null}
          </section>

          {noReport ? <Notice action={<Button size="sm" variant="secondary" onClick={reload}>Tentar de novo</Button>}>Contatos, funil e anúncios não carregaram agora.</Notice> : null}
          <section aria-label="Números do período" className="grid grid-cols-2 gap-x-8 gap-y-4 border-t border-line pt-5 lg:grid-cols-4">
            <Stat label="Contatos novos" value={newContacts == null ? '—' : newContacts.toLocaleString('pt-BR')} delta={change(newContacts, oldContacts)} />
            <Stat label="Taxa de venda" value={rate == null ? '—' : `${rate.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`} delta={rate != null && oldRate != null ? rate - oldRate : null} unit=" pt" digits={1} />
            <Stat label="Valor médio por venda" value={sales.count ? moneyShort(Math.round(sales.averageAmount)) : '—'} delta={oldSales?.count && sales.count ? change(sales.averageAmount, oldSales.averageAmount) : null} />
            {adsOn && !adsFailed ? (
              <Stat label="Custo por contato" value={cost?.value ? money(cost.value) : '—'} delta={cost?.value ? change(cost.value, oldCost) : null} goodWhenDown />
            ) : (
              <div className="min-w-0 text-ink2">
                <p>Custo por contato</p>
                {noReport ? <p className="mt-1">—</p> : adsFailed ? <p className="mt-1 text-sm">Dados de anúncios não carregaram agora.</p> : isOrgOwner ? (
                  <Link to="/dashboard/integrations" className="mt-1 inline-block font-semibold text-go hover:underline max-lg:py-2">Conectar anúncios</Link>
                ) : <p className="mt-1">—</p>}
              </div>
            )}
          </section>

          <section className={`grid gap-x-14 gap-y-7 ${ranking?.length ? 'lg:grid-cols-[1.25fr_1fr]' : ''}`}>
            <div className="min-w-0">
              <SectionTitle action={ranking?.length ? null : <ReportLink />}>Do primeiro oi à venda</SectionTitle>
              {steps.some((s) => s.value > 0) ? <FunnelBars steps={steps} /> : <p className="text-ink2">{noReport ? 'Não carregou agora.' : 'Nenhum contato novo neste período.'}</p>}
            </div>
            {ranking?.length ? (
              <div className="min-w-0">
                <SectionTitle action={<ReportLink />}>Quem vendeu</SectionTitle>
                <ul>
                  {ranking.map((r) => {
                    const s = people.get(r.id)
                    return (
                      <li key={r.id}>
                        <button type="button" onClick={() => navigate(`/dashboard/sales?vendedor=${encodeURIComponent(r.id)}`)} className="-mx-2 flex h-12 w-[calc(100%+16px)] items-center gap-3 rounded-lg px-2 text-left hover:bg-s1">
                          <UserAvatar name={s?.name} src={s?.avatarUrl} size="sm" className="!h-7 !w-7 !text-xs" autoFetch={false} />
                          <span className="min-w-0 flex-1">
                            <span className="flex gap-3"><span className="min-w-0 flex-1 truncate">{s?.name || 'Vendedor'}</span><b className="v-num font-semibold">{moneyShort(r.totalAmount)}</b></span>
                            <CutBar value={r.totalAmount} max={ranking[0].totalAmount} className="mt-[5px] h-[3px]" />
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ) : null}
          </section>
          {report ? <Overview report={report} layout={layout} updatedAt={at} live={soFar} onRefresh={refresh} /> : null}
        </div>
      )}
    </Page>
  )
}

const ReportLink = () => (
  <Link to="/dashboard?relatorio=1" className="group flex items-center gap-1 text-xs font-medium text-ink2 hover:text-ink max-lg:-my-3 max-lg:py-3 max-lg:text-sm">
    Ver relatório completo <ArrowRight size={14} strokeWidth={1.8} aria-hidden />
  </Link>
)

function HomeSkeleton() {
  return (
    <div role="status" aria-label="Carregando números" className="flex flex-col gap-7">
      <div className="grid gap-x-10 gap-y-5 lg:grid-cols-[300px_1fr]">
        <div className="space-y-3 self-center"><Skeleton className="h-4 w-32" /><Skeleton className="h-11 w-56" /><Skeleton className="h-4 w-44" /></div>
        <Skeleton className="h-[200px] max-lg:h-[132px]" />
      </div>
      <div className="grid grid-cols-2 gap-8 border-t border-line pt-5 lg:grid-cols-4">
        {[1, 2, 3, 4].map((i) => <div key={i} className="space-y-2"><Skeleton className="h-4 w-24" /><Skeleton className="h-7 w-20" /></div>)}
      </div>
    </div>
  )
}

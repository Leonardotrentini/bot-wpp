import { ListFilter, Plus, RefreshCw, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { useSidebar } from '../../contexts/SidebarContext.jsx'
import { useToast } from '../../contexts/ToastContext.jsx'
import { useReportDashboard } from '../../hooks/useReportDashboard.js'
import { useReportLayout } from '../../hooks/useReportLayout.js'
import { addDays, todayYmd } from '../../lib/period.js'
import { hhmm } from '../../lib/relativeTime.js'
import { mapPeriodToMetaPeriod } from '../../lib/reportPeriod.js'
import { fetchOrgSellers, getGroups } from '../../services/api.js'
import { Button, IconButton } from '../common/Button.jsx'
import { FieldLabel } from '../common/Field.jsx'
import { Menu } from '../common/Menu.jsx'
import { FiltersModal } from '../common/FiltersModal.jsx'
import { ConfirmModal } from '../common/Modal.jsx'
import { PeriodTabs } from '../common/PeriodTabs.jsx'
import { Select } from '../common/Select.jsx'
import { Skeleton } from '../common/Skeleton.jsx'
import { ErrorState, Notice } from '../common/States.jsx'
import { Page } from '../layout/Page.jsx'
import { GroupFilterBar } from '../reports/GroupFilterBar.jsx'
import { MetricPickerModal } from '../reports/MetricPickerModal.jsx'
import { ReportGrid } from '../reports/ReportGrid.jsx'

const SOURCES = { meta: 'Dados de anúncios', groups: 'Dados dos grupos', crm: 'Dados das conversas', attribution: 'Origem dos contatos' }

/** O painel completo de antes, em tela própria. Lê a arrumação que a pessoa já salvou. */
export function FullReport() {
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const { user, isOrgOwner } = useAuth()
  const { isMobile } = useSidebar()
  const { layout, editing, setEditing, setFilters, setFunnelSteps, addWidget, removeWidget, moveWidget, placeWidget, restoreDefault } = useReportLayout(user?.id)
  const [groups, setGroups] = useState([])
  const [groupIds, setGroupIds] = useState([])
  const [sellers, setSellers] = useState([])
  const [seller, setSeller] = useState('')
  const [picker, setPicker] = useState(false)
  const [draft, setDraft] = useState(null)
  const [restoring, setRestoring] = useState(false)
  const { data, loading, refreshing, load, refresh, lastUpdatedAt, error } = useReportDashboard({ filters: layout.filters, groupIds, sellerUserId: seller || undefined, funnelSteps: layout.funnelSteps })

  const wantsEdit = params.get('editar') === '1'
  useEffect(() => {
    if (!wantsEdit) return
    setEditing(true)
    setParams({ relatorio: '1' }, { replace: true })
  }, [wantsEdit, setEditing, setParams])

  useEffect(() => {
    let alive = true
    getGroups().then((r) => alive && setGroups(r.data?.groups || [])).catch(() => {})
    if (isOrgOwner) fetchOrgSellers().then((r) => alive && setSellers(r.sellers || [])).catch(() => {})
    return () => {
      alive = false
    }
  }, [isOrgOwner])

  const { period, startDate, endDate } = layout.filters
  const waitingDates = period === 'custom' && (!startDate || !endDate)
  useEffect(() => {
    if (!waitingDates) load()
  }, [load, waitingDates])

  const setPeriod = useCallback(
    (v) => setFilters({ ...layout.filters, period: v.period, metaPeriod: mapPeriodToMetaPeriod(v.period), startDate: v.start || undefined, endDate: v.end || undefined }),
    [layout.filters, setFilters],
  )
  const onRefresh = async () => {
    try {
      const { syncNote } = await refresh()
      toast.success(
        syncNote === 'whatsapp_offline' ? 'Relatório atualizado. Com o WhatsApp fora do ar, os grupos ficam como estavam.' : syncNote === 'sync_failed' ? 'Relatório atualizado. Alguns grupos não responderam.' : 'Relatório atualizado.',
      )
    } catch {
      toast.error('Não deu para atualizar o relatório. Tente de novo.')
    }
  }
  const active = groupIds.length + (seller ? 1 : 0)
  const partial = data?.meta_info?.partialErrors || []
  const existing = useMemo(() => layout.widgets.map((w) => w.metricId), [layout.widgets])
  const keepDays = data?.meta_info?.groupsRetentionDays ?? 2
  const sinceActivation = data?.meta_info?.groupsRetentionMode === 'activation'
  const busy = refreshing || (loading && data)

  return (
    <Page
      title={editing ? 'Personalizar' : 'Relatório completo'}
      back="/dashboard"
      contentClassName="flex flex-col gap-6"
      actions={
        editing ? (
          <>
            <Button variant="secondary" onClick={() => setPicker(true)} aria-label={isMobile ? 'Adicionar indicador' : undefined}><Plus size={18} strokeWidth={1.6} />{isMobile ? '' : 'Adicionar indicador'}</Button>
            <Menu items={[{ label: 'Restaurar padrão', icon: RotateCcw, onSelect: () => setRestoring(true) }]} />
            <Button onClick={() => setEditing(false)}>Concluir</Button>
          </>
        ) : (
          <>
            {isMobile ? <IconButton icon={ListFilter} label={active ? `Filtros, ${active} em uso` : 'Filtros'} active={active > 0} onClick={() => setDraft({ groupIds, seller })} /> : <Button variant="secondary" onClick={() => setDraft({ groupIds, seller })}><ListFilter size={18} strokeWidth={1.6} />Filtros{active ? <span className="v-num text-go">{active}</span> : null}</Button>}
            <Menu
              items={[
                { label: 'Personalizar', icon: SlidersHorizontal, onSelect: () => setEditing(true) },
                { label: 'Restaurar padrão', icon: RotateCcw, onSelect: () => setRestoring(true) },
                { label: 'Atualizar', icon: RefreshCw, onSelect: onRefresh, disabled: refreshing },
              ]}
            />
          </>
        )
      }
    >
      <div>
        <PeriodTabs
          value={{ period, start: startDate || '', end: endDate || '' }}
          onChange={setPeriod}
          extraTabs={[{ id: '2d', label: '2 dias' }]}
          minDate={addDays(todayYmd(), sinceActivation ? -365 : -keepDays)}
        />
        <p className="mt-2 text-xs text-ink3" aria-live="polite">
          {busy ? 'Atualizando…' : lastUpdatedAt ? `Atualizado às ${hhmm(lastUpdatedAt)}. ` : ''}
          {!busy && data ? (sinceActivation ? 'Mensagens de grupo guardadas desde a ativação.' : `Mensagens de grupo: últimos ${keepDays} dias.`) : ''}
        </p>
        {partial.map((e) => <p key={`${e.source}${e.message}`} className="mt-1 text-sm text-warn">{SOURCES[e.source] || e.source} não carregaram agora.</p>)}
      </div>
      {editing ? <p className="text-ink2">{isMobile ? 'Use Subir e Descer para mudar a ordem.' : 'Arraste para mudar a ordem ou use as setas.'} A arrumação fica salva neste navegador.</p> : null}
      {error && data ? <Notice action={<Button size="sm" variant="secondary" onClick={onRefresh}>Tentar de novo</Button>}>Não deu para atualizar agora. Você está vendo o último relatório carregado.</Notice> : null}
      {data ? (
        <div className={`transition-opacity duration-200 ${busy ? 'opacity-60' : ''}`}>
          <ReportGrid widgets={layout.widgets} data={data} editing={editing} funnelSteps={layout.funnelSteps} onFunnelStepsChange={setFunnelSteps} onRemove={removeWidget} onMove={moveWidget} onPlace={placeWidget} />
        </div>
      ) : waitingDates ? (
        <p className="py-10 text-center text-ink2">Escolha o começo e o fim em Período.</p>
      ) : error ? (
        <ErrorState onRetry={load} />
      ) : (
        <div role="status" aria-label="Carregando relatório" className="grid grid-cols-2 gap-x-8 gap-y-6 lg:grid-cols-4">
          {Array.from({ length: 12 }, (_, i) => <div key={i} className="space-y-2 border-t border-line pt-4"><Skeleton className="h-4 w-28" /><Skeleton className="h-7 w-20" /></div>)}
        </div>
      )}

      {draft ? (
        <FiltersModal isOpen onClose={() => setDraft(null)} active={Boolean(draft.groupIds.length || draft.seller)} onClear={() => setDraft({ groupIds: [], seller: '' })} onApply={() => { setGroupIds(draft.groupIds); setSeller(draft.seller) }} applyLabel="Ver relatório">
          {isOrgOwner && sellers.length > 1 ? (
            <Select label="Vendedor" value={draft.seller} onChange={(e) => setDraft((d) => ({ ...d, seller: e.target.value }))}>
              <option value="">Toda a equipe</option>
              {sellers.map((s) => <option key={s.userId} value={s.userId}>{s.name}</option>)}
            </Select>
          ) : null}
          <div><FieldLabel>Grupos</FieldLabel><GroupFilterBar groups={groups} selectedIds={draft.groupIds} onChange={(ids) => setDraft((d) => ({ ...d, groupIds: ids }))} /></div>
        </FiltersModal>
      ) : null}
      <ConfirmModal
        isOpen={restoring}
        onClose={() => setRestoring(false)}
        onConfirm={() => { restoreDefault(); setRestoring(false); toast.success('Arrumação original de volta.') }}
        title="Restaurar a arrumação padrão?"
        message="Seus indicadores voltam à arrumação original neste navegador."
        confirmLabel="Restaurar"
        variant="primary"
      />
      <MetricPickerModal open={picker} onClose={() => setPicker(false)} onSelect={addWidget} existingMetricIds={existing} />
    </Page>
  )
}

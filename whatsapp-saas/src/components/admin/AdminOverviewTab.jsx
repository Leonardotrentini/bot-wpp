import { useCallback } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { Button } from '../common/Button.jsx'
import { Card } from '../common/Card.jsx'
import { getAdminOverview } from '../../services/api.js'
import { useAuth } from '../../contexts/AuthContext.jsx'
import { DataState, PeriodPicker, Situation, Stat } from './AdminUi.jsx'
import { MessagesChart } from './MessagesChart.jsx'
import { fmtAgo, fmtMoney, fmtNumber, plural } from './adminFormat.js'
import { useAdminData } from './useAdminData.js'

export function AdminOverviewTab({ days, onDays, onOpenCompany, onFilterSituation }) {
  const { can } = useAuth()
  const state = useAdminData(useCallback((opts) => getAdminOverview({ days, ...(opts?.refresh ? { refresh: 1 } : {}) }), [days]))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodPicker days={days} onChange={onDays} />
        <div className="flex items-center gap-3 text-sm text-ink2">
          {state.data && <span>Números de {fmtAgo(state.data.generatedAt)}</span>}
          <Button size="sm" variant="secondary" disabled={state.loading} onClick={() => state.reload({ refresh: true })}>
            <RefreshCw className={`h-4 w-4 ${state.loading ? 'animate-spin' : ''}`} /> Atualizar
          </Button>
        </div>
      </div>
      <DataState state={state}>
        {(d) => (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Stat label="Empresas" value={fmtNumber(d.companies.total)} detail={`${plural(d.companies.new, 'nova', 'novas')} nos últimos ${d.days} dias`} />
              <Stat
                label="WhatsApps conectados"
                value={`${fmtNumber(d.whatsapp.connected)} de ${fmtNumber(d.whatsapp.total)}`}
                detail={`${plural(d.whatsapp.needsQr, 'precisa', 'precisam')} de QR · ${fmtNumber(d.whatsapp.dead)} sem sincronizar`}
              />
              <Stat
                label="Pessoas ativas em 7 dias"
                value={fmtNumber(d.users.active7d)}
                detail={`${fmtNumber(d.users.active24h)} nas últimas 24 h · ${fmtNumber(d.users.total)} cadastradas`}
              />
              <Stat
                label="Mensagens"
                value={fmtNumber(d.messages?.total)}
                current={d.messages?.total}
                previous={d.messages?.previous}
                detail={d.messages ? `${fmtNumber(d.messages.ai)} respondidas por IA` : 'Indisponível agora'}
              />
              <Stat
                label="Novos contatos"
                value={fmtNumber(d.contacts?.current)}
                current={d.contacts?.current}
                previous={d.contacts?.previous}
                detail={d.contacts ? 'Sem contar listas importadas' : 'Indisponível agora'}
              />
              {can('revenue.view') && (
                <Stat
                  label="Vendas dos clientes"
                  value={fmtMoney(d.sales?.amount)}
                  current={d.sales?.amount}
                  previous={d.sales?.previousAmount}
                  detail={d.sales ? `${plural(d.sales.count, 'venda registrada', 'vendas registradas')} no CRM` : 'Indisponível agora'}
                />
              )}
            </div>

            <div className="grid gap-4 xl:grid-cols-5">
              <Card className="xl:col-span-3">
                <h2 className="mb-3 text-base font-semibold text-ink">Mensagens por dia</h2>
                <MessagesChart daily={d.daily} />
              </Card>
              <Card className="xl:col-span-2">
                <h2 className="mb-3 text-base font-semibold text-ink">Situação das empresas</h2>
                <ul className="space-y-1">
                  {d.companies.situations.map((s) => (
                    <li key={s.key}>
                      <button
                        type="button"
                        onClick={() => onFilterSituation(s.key)}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-left hover:bg-s2"
                      >
                        <Situation situation={s} />
                        <span className="flex items-center gap-1 text-sm tabular-nums text-ink2">
                          {fmtNumber(s.count)} <ChevronRight className="h-4 w-4 text-ink3" />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>

            <Card>
              <h2 className="text-base font-semibold text-ink">Precisam de atenção</h2>
              {d.attention.length === 0 ? (
                <p className="py-6 text-sm text-ink2">Nenhuma empresa com problema agora.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line">
                  {d.attention.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => onOpenCompany(c.id)}
                        className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-2 py-3 text-left hover:bg-s2"
                      >
                        <span className="min-w-40 flex-1 font-medium text-ink">{c.name}</span>
                        <span className="text-sm text-ink2">{c.situation.reason}</span>
                        <Situation situation={c.situation} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {d.attentionTotal > d.attention.length && (
                <p className="mt-2 text-sm text-ink2">
                  Mostrando {d.attention.length} de {d.attentionTotal}. Veja todas na aba Empresas.
                </p>
              )}
            </Card>
          </>
        )}
      </DataState>
    </div>
  )
}

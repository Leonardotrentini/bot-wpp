import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ExternalLink, Image as ImageIcon } from 'lucide-react'
import { ago } from '../../lib/relativeTime.js'
import { getMetaAdsDashboard, testMetaAdsConnection } from '../../services/api.js'
import { Button } from '../common/Button.jsx'
import { Input } from '../common/Input.jsx'
import { ListSkeleton } from '../common/Skeleton.jsx'
import { EmptyState, ErrorState, Notice } from '../common/States.jsx'
import { Segmented } from '../common/Tabs.jsx'
import { Toggle } from '../common/Toggle.jsx'
import { errorText } from '../settings/helpers.js'
import { Fold, Step } from './ui.jsx'

const PERIODS = [
  { value: 'today', label: 'Hoje' },
  { value: '7d', label: '7 dias' },
  { value: '30d', label: '30 dias' },
  { value: 'month', label: 'Este mês' },
]
const cash = (v, currency = 'BRL') => (v == null ? 'sem dado' : new Intl.NumberFormat('pt-BR', { style: 'currency', currency }).format(v))
const count = (v) => (v == null ? 'sem dado' : new Intl.NumberFormat('pt-BR').format(v))
const AD_STATUS = { ACTIVE: 'No ar', ENABLED: 'No ar', PAUSED: 'Pausado', CAMPAIGN_PAUSED: 'Campanha pausada', ADSET_PAUSED: 'Conjunto pausado', ARCHIVED: 'Arquivado', DELETED: 'Excluído', DISAPPROVED: 'Reprovado', PENDING_REVIEW: 'Em análise', IN_PROCESS: 'Em análise', WITH_ISSUES: 'Com problema' }

function Results({ data, currency }) {
  const s = data.summary || {}
  const cards = [['Gasto', cash(s.spend, currency)], ['Vezes que apareceu', count(s.impressions)], ['Cliques', count(s.clicks)], ['Custo por clique', cash(s.cpc, currency)]]
  const campaigns = data.campaigns || []
  const ads = data.creatives || []
  return (
    <>
      <dl className="grid grid-cols-4 border-y border-line max-lg:grid-cols-2">
        {cards.map(([label, value]) => (
          <div key={label} className="py-4 pr-4">
            <dt className="text-sm text-ink2">{label}</dt>
            <dd className="v-title v-num mt-1 text-xl leading-7">{value}</dd>
          </div>
        ))}
      </dl>
      {campaigns.length ? (
        <div className="mt-8">
          <h3 className="mb-2 text-base font-semibold">Campanhas</h3>
          <table className="w-full text-left text-sm max-lg:hidden">
            <thead>
              <tr className="text-xs text-ink3 [&>th]:py-2.5 [&>th]:font-normal">
                <th>Campanha</th><th className="text-right">Gasto</th><th className="text-right">Apareceu</th><th className="text-right">Cliques</th><th className="text-right">Por clique</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => (
                <tr key={c.id} className="h-[46px] border-t border-line [&>td+td]:v-num [&>td+td]:pl-4 [&>td+td]:text-right">
                  <td className="font-semibold">{c.name}</td><td>{cash(c.spend, currency)}</td><td>{count(c.impressions)}</td><td>{count(c.clicks)}</td><td>{cash(c.cpc, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="divide-y divide-line border-t border-line lg:hidden">
            {campaigns.map((c) => (
              <li key={c.id} className="py-3">
                <p className="flex gap-3 text-[15px] font-semibold"><span className="min-w-0 flex-1">{c.name}</span><span className="v-num">{cash(c.spend, currency)}</span></p>
                <p className="v-num text-sm text-ink2">{count(c.clicks)} cliques, {cash(c.cpc, currency)} cada</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {ads.length ? (
        <div className="mt-8">
          <h3 className="mb-2 text-base font-semibold">Anúncios</h3>
          <ul className="grid grid-cols-2 gap-x-8 border-t border-line max-lg:grid-cols-1">
            {ads.map((a) => (
              <li key={a.id} className="flex gap-3 border-b border-line py-3.5">
                <span className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-s2">
                  {a.thumbnailUrl ? <img src={a.thumbnailUrl} alt="" className="h-full w-full object-cover" /> : <ImageIcon size={22} strokeWidth={1.6} className="text-ink3" aria-hidden />}
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="flex items-baseline gap-3"><b className="min-w-0 flex-1 truncate font-semibold" title={a.name}>{a.name}</b><span className="shrink-0 text-ink2">{AD_STATUS[String(a.status || '').toUpperCase()] || 'Parado'}</span></p>
                  <p className="truncate text-ink2">{a.campaignName}</p>
                  {a.title || a.body ? <p className="mt-0.5 line-clamp-2 text-ink3">{[a.title, a.body].filter(Boolean).join('. ')}</p> : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  )
}

/** Conta de anúncios: resultado em cima; ID, chave e teste embaixo. */
export function MetaAdsPanel({ form, setForm, meta, onSave, saving, ref }) {
  const [period, setPeriod] = useState('7d')
  const [data, setData] = useState(null)
  const [failed, setFailed] = useState('')
  const [loading, setLoading] = useState(false)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState(null)
  const seq = useRef(0)
  const active = Boolean(meta?.adsEnabled && (meta?.adsConnected || meta?.adsConfigured))

  const load = useCallback(async () => {
    if (!active) return
    const mine = ++seq.current
    setLoading(true)
    setFailed('')
    try {
      const { data: d } = await getMetaAdsDashboard(period)
      if (mine === seq.current) setData(d)
    } catch (err) {
      if (mine === seq.current) {
        setData(null)
        setFailed(errorText(err, 'A Meta não respondeu. Tente de novo.'))
      }
    } finally {
      if (mine === seq.current) setLoading(false)
    }
  }, [active, period])
  useEffect(() => {
    load()
  }, [load])
  useImperativeHandle(ref, () => ({ reload: load }), [load])

  const runTest = async () => {
    const adAccountId = form.adAccountId.trim()
    setTesting(true)
    setTest(null)
    try {
      const token = form.adsAccessToken.trim()
      const { data: d } = await testMetaAdsConnection({ adAccountId, ...(token ? { adsAccessToken: token } : {}) })
      setTest(d)
      if (d.account?.id) setForm((f) => ({ ...f, adAccountId: d.account.id }))
    } catch (err) {
      setTest({ ok: false, message: errorText(err, 'A Meta não respondeu. Tente de novo.') })
    } finally {
      setTesting(false)
    }
  }
  const confirmed = Boolean(test?.ok && test?.matchesRequested)
  const confirm = async () => {
    if (await onSave('Conta de anúncios salva.')) setTest(null)
  }
  const edit = (key) => (e) => {
    setTest(null)
    setForm((f) => ({ ...f, [key]: e.target.value }))
  }
  const currency = data?.account?.currency || 'BRL'
  const nothing = data && !Number(data.summary?.spend) && !Number(data.summary?.impressions) && !(data.campaigns || []).length

  const setup = (
    <div className="max-w-[640px]">
      <Step
        title={active ? undefined : 'Ligar a conta de anúncios'}
        hint={active ? undefined : 'Mostra quanto você gastou e quais anúncios trazem contatos.'}
      >
        <div>
          <Input label="Número da conta de anúncios" placeholder="act_123456789 ou só os números" value={form.adAccountId} onChange={edit('adAccountId')} autoComplete="off" />
          <p className="mt-1.5 text-sm text-ink2">No Gerenciador de Anúncios, em Configurações da conta.</p>
        </div>
        <div>
          <Input
            label="Chave da conta de anúncios (opcional)"
            type="password"
            autoComplete="off"
            placeholder={meta?.hasAdsAccessToken ? `Salva, ${meta.adsAccessTokenHint}. Deixe vazio para manter` : 'Só se for diferente da chave do Pixel'}
            value={form.adsAccessToken}
            onChange={edit('adsAccessToken')}
          />
          <p className="mt-1.5 text-sm text-ink2">
            Precisa da permissão ads_read. <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-go hover:underline max-lg:min-h-11">Abrir usuários do sistema<ExternalLink size={14} aria-hidden /></a>
          </p>
        </div>
        {test ? (
          <Notice tone={confirmed ? 'info' : 'warn'} title={confirmed ? 'Conta encontrada' : 'Conta não confirmada'}>
            {test.account ? <span className="block">{test.account.name}, {test.account.id}</span> : null}
            {!confirmed && test.requestedAdAccountId && test.account?.id && test.requestedAdAccountId !== test.account.id ? <span className="block">Você pediu {test.requestedAdAccountId}. Confira o número.</span> : null}
            {test.message ? <span className="block">{test.message}</span> : null}
          </Notice>
        ) : null}
        <Toggle checked={form.adsEnabled} onChange={(v) => setForm((f) => ({ ...f, adsEnabled: v }))} label="Mostrar gastos e anúncios" />
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" loading={testing} disabled={!form.adAccountId.trim()} onClick={runTest}>{testing ? 'Testando' : 'Testar conta'}</Button>
          <Button loading={saving} disabled={!confirmed || testing} onClick={confirm}>{saving ? 'Salvando' : 'Confirmar conta'}</Button>
        </div>
      </Step>
    </div>
  )

  if (!active) {
    return (
      <>
        {meta?.adsVerified && !meta?.adsEnabled ? <Notice tone="info" className="mt-4">A conta está confirmada. Ligue "Mostrar gastos e anúncios" e salve para ver os resultados.</Notice> : null}
        {setup}
      </>
    )
  }
  return (
    <div className="pt-4">
      {meta?.lastAdsError ? <Notice tone="err" title="A última atualização falhou" className="mb-5">{meta.lastAdsError}</Notice> : null}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented label="Período" options={PERIODS} value={period} onChange={setPeriod} />
        <p className="text-sm text-ink3" role="status">{loading ? 'Atualizando' : data?.syncedAt ? `Atualizado ${ago(data.syncedAt)}` : ''}</p>
      </div>
      {failed ? <ErrorState onRetry={load}>{failed}</ErrorState> : !data ? <ListSkeleton rows={5} avatar={false} /> : nothing ? <EmptyState title="Nenhum gasto neste período.">Escolha um período maior ou confira se há campanha no ar.</EmptyState> : <Results data={data} currency={currency} />}
      <div className="mt-8">
        <Fold title="Conta e chave" hint={[data?.account?.name, meta.adAccountId].filter(Boolean).join(', ')}>{setup}</Fold>
      </div>
    </div>
  )
}

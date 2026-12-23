import { formatMetricValue } from '../../../lib/reportMetricCatalog.js'

export function KpiWidget({ payload, format, gold = false }) {
  if (payload?.unavailable || payload?.value == null) {
    return (
      <>
        <p className="v-title text-2xl leading-[34px] text-ink3">—</p>
        <p className="text-xs text-ink3">{payload?.unavailable ? 'Sem anúncios conectados' : payload?.hint || 'Sem dado no período'}</p>
      </>
    )
  }
  return (
    <>
      <p className={`v-title truncate text-2xl leading-[34px] ${gold ? 'text-gold' : 'text-ink'}`}>{formatMetricValue(payload.value, format)}</p>
      {payload.hint ? <p className="line-clamp-2 text-xs text-ink3">{payload.hint}</p> : null}
    </>
  )
}

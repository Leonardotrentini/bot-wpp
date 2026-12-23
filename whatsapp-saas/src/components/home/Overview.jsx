import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { RefreshCw } from 'lucide-react'
import { hhmm } from '../../lib/relativeTime.js'
import { IconButton } from '../common/Button.jsx'
import { ReportGrid } from '../reports/ReportGrid.jsx'

/** O funil já está logo acima, na mesma tela. */
const SHOWN_ABOVE = new Set(['meta.conversions'])

/** Visão geral: os mesmos indicadores do painel antigo, na arrumação que a pessoa salvou. */
export function Overview({ report, layout, updatedAt, live, onRefresh }) {
  const [busy, setBusy] = useState(false)
  const widgets = useMemo(() => layout.widgets.filter((w) => !SHOWN_ABOVE.has(w.metricId)), [layout.widgets])
  const refresh = async () => {
    setBusy(true)
    await onRefresh()
    setBusy(false)
  }
  return (
    <section aria-label="Visão geral" className="border-t border-line pt-6">
      <div className="mb-5 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="v-title text-lg leading-6">Visão geral</h2>
          <p role="status" className="v-num mt-0.5 flex items-center gap-2 text-xs text-ink2">
            {live ? <i className="h-2 w-2 shrink-0 rounded-full bg-go" aria-hidden /> : null}
            {busy ? 'Atualizando' : updatedAt ? `${live ? 'Ao vivo, atualizado' : 'Atualizado'} às ${hhmm(updatedAt)}` : ''}
          </p>
        </div>
        <Link to="/dashboard?relatorio=1&editar=1" className="rounded-lg px-2.5 py-2 text-sm font-medium text-ink2 hover:bg-s2 hover:text-ink max-lg:py-3">Personalizar</Link>
        <IconButton icon={RefreshCw} label="Atualizar números" disabled={busy} onClick={refresh} className="max-lg:-mr-2" />
      </div>
      <ReportGrid widgets={widgets} data={report} funnelSteps={layout.funnelSteps} nested />
    </section>
  )
}

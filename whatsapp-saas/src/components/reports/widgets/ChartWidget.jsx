import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

/** Cores com papel: verde é o movimento principal, azul informa, ouro é venda. */
const SERIES = { lead_created: 'var(--v-go)', quote_saved: 'var(--v-info)', purchase_confirmed: 'var(--v-gold)' }
const TIP = {
  contentStyle: { background: 'var(--v-s3)', border: '1px solid var(--v-line)', borderRadius: 8, fontSize: 12, padding: '6px 10px' },
  labelStyle: { color: 'var(--v-ink3)' },
  itemStyle: { color: 'var(--v-ink)' },
  cursor: { fill: 'var(--v-s2)', stroke: 'var(--v-field)' },
}
const NAMES = { msgs: 'Mensagens', count: 'Quantidade', amount: 'Valor' }
const axis = { stroke: 'var(--v-ink3)', fontSize: 12, tickLine: false, axisLine: false }
const day = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? `${v.slice(8)}/${v.slice(5, 7)}` : v)

/** Barra com o corte de 35° na ponta. */
function CutBar({ x, y, width, height, fill, layout }) {
  if (!(width > 0 && height > 0)) return null
  if (layout === 'vertical') {
    const c = Math.min(width, height * 0.7)
    return <path d={`M${x} ${y}h${width}l${-c} ${height}h${c - width}z`} fill={fill} />
  }
  const c = Math.min(height, width * 0.7)
  return <path d={`M${x} ${y + c}l${width} ${-c}v${height}h${-width}z`} fill={fill} />
}

export function ChartWidget({ chartType, payload }) {
  const { series = [], dataKey = 'msgs', xKey = 'day', multiSeries } = payload || {}
  if (!series.length) return <p className="py-6 text-ink2">Sem dados no período.</p>
  const horizontal = chartType === 'bar_horizontal'
  const name = NAMES[dataKey] || dataKey
  const grid = <CartesianGrid stroke="var(--v-line)" vertical={false} />
  const xAxis = <XAxis dataKey={xKey} {...axis} tickFormatter={day} minTickGap={16} />
  const yAxis = <YAxis {...axis} width={34} allowDecimals={false} />
  const tip = <Tooltip {...TIP} labelFormatter={day} isAnimationActive={false} />
  return (
    <div className="w-full text-xs" style={{ height: horizontal ? Math.max(120, series.length * 34) : 220 }}>
      <ResponsiveContainer width="100%" height="100%">
        {horizontal ? (
          <BarChart layout="vertical" data={series} margin={{ left: 0, right: 8 }}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey={xKey} width={120} {...axis} stroke="var(--v-ink2)" />
            {tip}
            <Bar dataKey={dataKey} name={name} fill="var(--v-go)" barSize={12} shape={<CutBar layout="vertical" />} isAnimationActive={false} label={{ position: 'right', fill: 'var(--v-ink)', fontSize: 12 }} />
          </BarChart>
        ) : chartType === 'bar' ? (
          <BarChart data={series}>{grid}{xAxis}{yAxis}{tip}<Bar dataKey={dataKey} name={name} fill="var(--v-go)" maxBarSize={22} shape={<CutBar />} isAnimationActive={false} /></BarChart>
        ) : (
          <LineChart data={series} margin={{ right: 8 }}>
            {grid}{xAxis}{yAxis}{tip}
            {multiSeries?.length ? <Legend iconType="plainline" formatter={(v) => <span className="text-ink2">{v}</span>} /> : null}
            {multiSeries?.length
              ? multiSeries.map((s) => <Line key={s.key} dataKey={s.key} name={s.label === 'Leads' ? 'Contatos' : s.label} stroke={SERIES[s.key] || 'var(--v-go)'} strokeWidth={2} dot={false} isAnimationActive={false} />)
              : <Line dataKey={dataKey} name={name} stroke="var(--v-go)" strokeWidth={2.5} dot={false} isAnimationActive={false} />}
          </LineChart>
        )}
      </ResponsiveContainer>
    </div>
  )
}

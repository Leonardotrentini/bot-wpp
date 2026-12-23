import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmtDay, fmtNumber } from './adminFormat.js'

// Tons validados (contraste e daltonismo) sobre o fundo verde-escuro do painel.
const SERIES = [
  { key: 'received', name: 'Recebidas', color: 'var(--v-info)' },
  { key: 'sent', name: 'Enviadas', color: 'var(--v-go)' },
]

export function MessagesChart({ daily, height = 240 }) {
  if (!daily) return <p className="py-10 text-center text-sm text-ink2">Indicador de mensagens indisponível agora. Atualize em um minuto.</p>
  return (
    <>
      <div aria-hidden>
        <ResponsiveContainer width="100%" height={height}>
          <LineChart data={daily} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--v-line)" strokeOpacity={0.6} vertical={false} />
            <XAxis dataKey="day" tickFormatter={fmtDay} stroke="var(--v-ink3)" tick={{ fontSize: 12, fill: 'var(--v-ink3)' }} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis allowDecimals={false} tickFormatter={fmtNumber} stroke="var(--v-ink3)" tick={{ fontSize: 12, fill: 'var(--v-ink3)' }} tickLine={false} axisLine={false} width={52} />
            <Tooltip
              labelFormatter={fmtDay}
              formatter={(v, name) => [fmtNumber(v), name]}
              contentStyle={{ background: 'var(--v-s3)', border: '1px solid var(--v-line)', borderRadius: 12, fontSize: 13 }}
              labelStyle={{ color: 'var(--v-ink)' }}
              itemStyle={{ color: 'var(--v-ink2)' }}
              cursor={{ stroke: 'var(--v-line)' }}
            />
            <Legend iconType="plainline" formatter={(v) => <span className="text-xs text-ink2">{v}</span>} />
            {SERIES.map((s) => (
              <Line key={s.key} dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs text-ink2">O último ponto é hoje, até agora.</p>
      <table className="sr-only">
        <caption>Mensagens por dia</caption>
        <thead>
          <tr>
            <th>Dia</th>
            {SERIES.map((s) => (
              <th key={s.key}>{s.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {daily.map((d) => (
            <tr key={d.day}>
              <td>{fmtDay(d.day)}</td>
              <td>{d.received}</td>
              <td>{d.sent}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  )
}

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { fmtDay, fmtNumber } from './adminFormat.js'

// Tons validados (contraste e daltonismo) sobre o fundo verde-escuro do painel.
const SERIES = [
  { key: 'received', name: 'Recebidas', color: '#3987e5' },
  { key: 'sent', name: 'Enviadas', color: '#a8861f' },
]

export function MessagesChart({ daily, height = 240 }) {
  if (!daily) return <p className="py-10 text-center text-sm text-stone-400">Indicador de mensagens indisponível agora. Atualize em um minuto.</p>
  return (
    <>
      <div aria-hidden>
        <ResponsiveContainer width="100%" height={height}>
          <LineChart data={daily} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="#1d4836" strokeOpacity={0.6} vertical={false} />
            <XAxis dataKey="day" tickFormatter={fmtDay} stroke="#a8a29e" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} minTickGap={24} />
            <YAxis allowDecimals={false} tickFormatter={fmtNumber} stroke="#a8a29e" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} width={52} />
            <Tooltip
              labelFormatter={fmtDay}
              formatter={(v, name) => [fmtNumber(v), name]}
              contentStyle={{ background: '#070f0c', border: '1px solid #1d4836', borderRadius: 12, fontSize: 13 }}
              labelStyle={{ color: '#fafaf9' }}
              itemStyle={{ color: '#d6d3d1' }}
              cursor={{ stroke: '#3d8f6a' }}
            />
            <Legend iconType="plainline" formatter={(v) => <span className="text-xs text-stone-300">{v}</span>} />
            {SERIES.map((s) => (
              <Line key={s.key} dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-2 text-xs text-stone-400">O último ponto é hoje, até agora.</p>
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

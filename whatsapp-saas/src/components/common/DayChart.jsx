import { useEffect, useRef, useState } from 'react'
import { money, moneyShort } from '../../lib/relativeTime.js'
import { shortDay } from '../../lib/period.js'

/** Vendas por dia: linha verde agora, pontilhada antes. Sem eixo de valor: o último dia diz o número. */
export function DayChart({ points, previous = null, height = 200, className = '' }) {
  const box = useRef(null)
  const [w, setW] = useState(0)
  const [hover, setHover] = useState(null)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e.contentRect.width)))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])
  const n = points.length
  const max = Math.max(1, ...points.map((p) => p.amount), ...(previous || []).map((p) => p.amount))
  const last = points[n - 1]
  const lastText = last ? money(last.amount, 0) : ''
  const right = Math.max(58, lastText.length * 7.2 + 18)
  const top = 14
  const bottom = height - 26
  const x = (i) => 6 + (n > 1 ? (i * (w - right - 6)) / (n - 1) : 0)
  const y = (v) => bottom - 6 - (v / max) * (bottom - top - 6)
  const path = (rows) => rows.slice(0, n).map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.amount).toFixed(1)}`).join('')
  const step = Math.max(1, Math.ceil((n - 1) / Math.max(1, Math.floor((w - right) / 62))))
  const ticks = points.map((_, i) => i).filter((i) => (n - 1 - i) % step === 0)
  const move = (e) => {
    const r = box.current.getBoundingClientRect()
    setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - 6) / Math.max(1, w - right - 6)) * (n - 1)))))
  }
  const total = points.reduce((s, p) => s + p.amount, 0)
  return (
    <div ref={box} className={`relative w-full ${className}`} style={{ height }} onPointerMove={move} onPointerLeave={() => setHover(null)}>
      {w > 0 && n > 1 ? (
        <svg width={w} height={height} role="img" aria-label={`Vendido por dia, de ${shortDay(points[0].date)} a ${shortDay(last.date)}: ${moneyShort(total)}`} className="block overflow-visible text-xs">
          {[0, 0.5, 1].map((k) => <path key={k} d={`M0 ${Math.round(top + k * (bottom - top)) + 0.5}H${w}`} stroke="var(--v-line)" />)}
          {previous?.length ? <path d={path(previous)} fill="none" stroke="var(--v-ink3)" strokeWidth="1.5" strokeDasharray="2 5" strokeLinecap="round" /> : null}
          <path d={path(points)} fill="none" stroke="var(--v-go)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          {hover == null ? (
            <>
              <circle cx={x(n - 1)} cy={y(last.amount)} r="4.5" fill="var(--v-go)" />
              <text x={x(n - 1) + 10} y={y(last.amount) + 4} fill="var(--v-ink)" fontWeight="600">{lastText}</text>
            </>
          ) : (
            <>
              <path d={`M${x(hover)} ${top}V${bottom}`} stroke="var(--v-field)" />
              {previous?.[hover] ? <circle cx={x(hover)} cy={y(previous[hover].amount)} r="3" fill="var(--v-ink3)" /> : null}
              <circle cx={x(hover)} cy={y(points[hover].amount)} r="4.5" fill="var(--v-go)" stroke="var(--v-bg)" strokeWidth="2" />
            </>
          )}
          {ticks.map((i) => (
            <text key={i} x={x(i)} y={height - 6} textAnchor={i === 0 ? 'start' : 'middle'} fill="var(--v-ink3)">
              {i === n - 1 || i === ticks[0] ? shortDay(points[i].date) : Number(points[i].date.slice(8))}
            </text>
          ))}
        </svg>
      ) : null}
      {hover != null && points[hover] ? (
        <div className="pointer-events-none absolute top-0 z-10 rounded-lg border border-line bg-s3 px-2.5 py-1.5 text-xs shadow-xl" style={x(hover) > w / 2 ? { right: w - x(hover) + 12 } : { left: x(hover) + 12 }}>
          <p className="text-ink3">{shortDay(points[hover].date)}</p>
          <p className="v-num font-semibold">{moneyShort(points[hover].amount)}</p>
          {previous?.[hover] ? <p className="v-num text-ink2">Antes: {moneyShort(previous[hover].amount)}</p> : null}
        </div>
      ) : null}
    </div>
  )
}

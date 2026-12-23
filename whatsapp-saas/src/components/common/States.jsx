import { AlertTriangle, CloudOff, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { Button } from './Button.jsx'

function Frame({ mark, title, children, action, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-12 text-center ${className}`}>
      <div className="mb-4">{mark}</div>
      <p className="text-base font-semibold text-ink">{title}</p>
      {children ? <p className="mt-1.5 max-w-[320px] text-sm text-ink2 max-lg:text-[15px]">{children}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  )
}
const TrackMark = ({ lit }) => (
  <span className="flex h-[3px] w-[122px] gap-[5px]" aria-hidden>
    {[0, 1, 2, 3, 4].map((i) => (
      <i key={i} className={`flex-1 ${lit ? 'bg-go' : 'bg-track'}`} style={{ transform: 'skewX(-35deg)' }} />
    ))}
  </span>
)

export function EmptyState({ title, children, action, done = false, className }) {
  return (
    <Frame mark={<TrackMark lit={done} />} title={title} action={action} className={className}>
      {children}
    </Frame>
  )
}
export function NoResults({ title = 'Nada com esses filtros', children, onClear, className }) {
  return (
    <Frame
      mark={<SlidersHorizontal size={24} strokeWidth={1.6} className="text-ink3" aria-hidden />}
      title={title}
      className={className}
      action={onClear ? <Button variant="secondary" onClick={onClear}>Limpar filtros</Button> : null}
    >
      {children}
    </Frame>
  )
}
export function ErrorState({ title = 'Não deu para carregar', children = 'Confira a internet e tente de novo.', onRetry, className }) {
  return (
    <Frame
      mark={<CloudOff size={26} strokeWidth={1.6} className="text-err" aria-hidden />}
      title={title}
      className={className}
      action={
        onRetry ? (
          <Button variant="secondary" onClick={onRetry}>
            <RotateCcw size={18} strokeWidth={1.6} /> Tentar de novo
          </Button>
        ) : null
      }
    >
      {children}
    </Frame>
  )
}

/** Faixa de aviso. tone: warn | err | info | neutral */
export function Notice({ tone = 'warn', icon: Icon = AlertTriangle, title, children, action, className = '' }) {
  const box = { warn: 'border-warn/35 bg-warn-bg', err: 'border-err/35 bg-err-bg', info: 'border-line bg-s1', neutral: 'border-line bg-s1' }[tone]
  const mark = { warn: 'text-warn', err: 'text-err', info: 'text-info', neutral: 'text-ink2' }[tone]
  return (
    <div role={tone === 'err' ? 'alert' : 'status'} className={`flex items-center gap-3 rounded-xl border px-3.5 py-3 ${box} ${className}`}>
      <Icon size={20} strokeWidth={1.6} className={`shrink-0 ${mark}`} aria-hidden />
      <div className="min-w-0 flex-1">
        {title ? <p className="font-semibold text-ink">{title}</p> : null}
        {children ? <div className="text-sm text-ink2">{children}</div> : null}
      </div>
      {action}
    </div>
  )
}

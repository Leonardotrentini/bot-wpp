import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { Popover } from '../common/Menu.jsx'
import { Sheet } from '../common/Modal.jsx'
import { isLostStage } from '../common/Trilho.jsx'
import { TagDot } from './TagDialog.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

/** Troca de etapa. Com mais de um quadro, as etapas vêm agrupadas. */
export function StagePicker({ value, stages, quadros, onChange, children }) {
  const phone = useMobileLayout()
  const [anchor, setAnchor] = useState(null)
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const groups = useMemo(() => {
    const byOrder = (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    if (!quadros || quadros.length < 2) return [{ id: 'all', stages: [...stages].sort(byOrder) }]
    const padrao = quadros.find((q) => q.padrao)?.id
    return quadros.map((q) => ({ id: q.id, name: q.nome, stages: stages.filter((s) => (s.quadroId || padrao) === q.id).sort(byOrder) })).filter((g) => g.stages.length)
  }, [stages, quadros])
  const option = (id, name, color) => {
    const on = (value || '') === id
    return (
      <button
        key={id || 'none'}
        type="button"
        role="menuitemradio"
        aria-checked={on}
        onClick={() => {
          close()
          if (!on) onChange(id || null)
        }}
        className={`flex w-full items-center gap-2 rounded-lg px-2.5 text-left hover:bg-s2 ${phone ? 'min-h-[54px] !gap-3 !rounded-xl !px-3.5 text-base active:bg-s2' : 'min-h-9 text-sm'} ${on ? 'bg-sel font-semibold' : 'font-medium'} ${isLostStage(name) ? 'text-ink2' : 'text-ink'}`}
      >
        <TagDot color={color} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {on ? <Check size={phone ? 20 : 16} strokeWidth={2} className="shrink-0 text-go" aria-hidden /> : null}
      </button>
    )
  }
  const body = (
    <div role="menu" aria-label="Etapa" className={phone ? '-mx-2' : ''}>
      {groups.map((g) => (
        <div key={g.id}>
          {g.name ? <p className="px-2.5 pb-1 pt-2 text-xs text-ink3">{g.name}</p> : null}
          {g.stages.map((s) => option(s.id, s.name, s.color))}
        </div>
      ))}
      <hr className="my-1.5 border-line" />
      {option('', 'Sem etapa')}
    </div>
  )
  return (
    <>
      {children({
        onClick: (e) => {
          setAnchor(e.currentTarget)
          setOpen((v) => !v)
        },
        'aria-haspopup': 'menu',
        'aria-expanded': open,
      })}
      {phone ? (
        <Sheet isOpen={open} onClose={close} title="Mudar etapa">
          {body}
        </Sheet>
      ) : (
        <Popover anchor={anchor} open={open} onClose={close} align="start" className="vg-scrollbar max-h-[min(440px,70dvh)] w-[260px] overflow-y-auto p-1.5">
          {body}
        </Popover>
      )}
    </>
  )
}

import { useMemo, useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { Popover } from '../common/Menu.jsx'
import { Sheet } from '../common/Modal.jsx'
import { isLostStage } from '../common/Trilho.jsx'
import { NameColorForm } from '../crm/funnel/NameColorForm.jsx'
import { nameKey, STAGE_COLORS } from '../crm/funnel/funnelHelpers.js'
import { stagePosition } from './chatHelpers.js'
import { TagDot } from './TagDialog.jsx'
import { useMobileLayout } from '../../hooks/useMediaQuery.js'

/** No celular o formulário abre no fim da folha: rola até os botões aparecerem. */
const showWhole = (el) => el?.scrollIntoView({ block: 'end' })

/**
 * Troca de etapa. Com mais de um quadro, as etapas vêm agrupadas.
 * onCreate(form): cria a etapa no quadro da conversa e já põe a conversa nela; devolve o erro ou ''.
 */
export function StagePicker({ value, stages, quadros, onChange, onCreate, children }) {
  const phone = useMobileLayout()
  const [anchor, setAnchor] = useState(null)
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const close = () => {
    setOpen(false)
    setCreating(false)
  }
  const { path, boardId } = stagePosition({ kanbanStageId: value }, stages, quadros)
  const board = quadros?.find((q) => q.id === boardId)
  const canCreate = Boolean(onCreate) && !board?.etapasSoDoDono
  const create = async (form) => {
    if (path.some((s) => nameKey(s.name) === nameKey(form.name))) return 'Já existe uma etapa com esse nome.'
    const problem = await onCreate({ ...form, ...(board ? { quadroId: board.id } : {}) })
    if (!problem) close()
    return problem
  }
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
  const list = (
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
  const body = (
    <>
      {list}
      {canCreate ? (
        <div className={`border-t border-line bg-s3 ${phone ? '-mx-2 mt-1.5 pt-1.5' : 'sticky -bottom-1.5 -mx-1.5 -mb-1.5 mt-1.5 p-1.5'}`}>
          {creating ? (
            <div ref={showWhole} className="p-1">
              {quadros?.length > 1 && board ? <p className="pb-1.5 text-xs text-ink3">No quadro {board.nome}</p> : null}
              <NameColorForm autoFocus initialColor={STAGE_COLORS[path.length % STAGE_COLORS.length]} placeholder="Nome da etapa" colorLabel="Cor da etapa" submitLabel="Criar" onSubmit={create} onCancel={() => setCreating(false)} />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 text-left font-semibold text-go hover:bg-s2 ${phone ? 'min-h-[54px] !gap-3 !rounded-xl !px-3.5 text-base active:bg-s2' : 'min-h-9 text-sm'}`}
            >
              <Plus size={phone ? 20 : 16} strokeWidth={1.8} className="shrink-0" aria-hidden />
              Nova etapa
            </button>
          )}
        </div>
      ) : null}
    </>
  )
  return (
    <>
      {children({
        onClick: (e) => {
          setAnchor(e.currentTarget)
          setCreating(false)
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

import { ArrowDown, ArrowUp, Bot, ChevronDown, CircleDot, Clock, Columns3, MessageSquareText, OctagonX, Plus, Tag, Tags, Trash2 } from 'lucide-react'
import { Menu } from '../common/Menu.jsx'
import { FlowActionDelay } from './FlowActionDelay.jsx'
import { FlowMessageMedia } from './FlowMessageMedia.jsx'
import { InlineSelect, StageSelect, TagSelect } from './flows/fields.jsx'
import { STATUS, newAction } from './flows/flowText.js'
import { move } from './funnel/funnelHelpers.js'
import { useRowDrag } from './funnel/pieces.jsx'
import { resolveActionDelayMs } from '../../lib/flowActionDelay.js'

const MAX = 10
const STEPS = [
  ['send_message', 'Enviar mensagem', MessageSquareText],
  ['add_tag', 'Pôr a tag', Tag],
  ['remove_tag', 'Tirar a tag', Tags],
  ['move_stage', 'Mover para a etapa', Columns3],
  ['assign_ai', 'Ligar o atendimento por IA', Bot],
  ['set_status', 'Mudar a situação', CircleDot],
  ['stop_flows', 'Parar todos os fluxos', OctagonX],
]
const titleOf = (type) => STEPS.find((s) => s[0] === type)?.[1] || 'Passo'

/** Passos do fluxo: até 10, em ordem, por arrasto ou pelo "…". */
export function FlowActionsEditor({ actions, tags, stages, agents, onChange, onError, problems = {}, empty = '' }) {
  const patch = (i, data) => onChange(actions.map((a, k) => (k === i ? { ...a, ...data } : a)))
  /** Troca o tipo no lugar: fica a posição e a espera, o resto recomeça. */
  const patchType = (i, type) => onChange(actions.map((a, k) => (k === i ? { ...newAction(type), _key: a._key, delayValue: a.delayValue, delayUnit: a.delayUnit } : a)))
  const reorder = (from, to) => onChange(move(actions, from, to))
  const drag = useRowDrag(reorder, actions.length < 2)

  const field = (a, i, bad) => {
    const set = (data) => patch(i, data)
    if (a.type === 'add_tag' || a.type === 'remove_tag') return <TagSelect tags={tags} value={a.tagId} onChange={(tagId) => set({ tagId })} error={bad} />
    if (a.type === 'move_stage') return <StageSelect stages={stages} value={a.stageId} lead={[['', 'Escolher etapa']]} onChange={(stageId) => set({ stageId })} error={bad} />
    if (a.type === 'assign_ai')
      return <InlineSelect label="Agente" value={a.agentId || ''} options={[['', 'Agente padrão'], ...agents.map((x) => [x.id, x.name])]} onChange={(agentId) => set({ agentId: agentId || undefined })} error={bad} />
    if (a.type === 'set_status') return <InlineSelect label="Situação" value={a.value || ''} options={[['', 'Escolher situação'], ...STATUS]} onChange={(value) => set({ value })} error={bad} />
    return null
  }

  return (
    <div>
      <ol className="grid gap-2.5">
        {actions.map((a, i) => {
          const key = a._key || i
          const bad = problems[key]
          const control = field(a, i, bad)
          const waits = resolveActionDelayMs(a) > 0
          const title = titleOf(a.type)
          return (
            <li key={key} data-step={a.type} data-problem={bad ? '' : undefined} {...drag.row(i)} className={`rounded-xl border bg-s1 px-3.5 py-2 ${bad ? 'border-err' : 'border-line'} ${drag.rowClass(i)}`}>
              <div className="flex min-h-10 flex-wrap items-center gap-x-1.5 gap-y-2 max-lg:min-h-11">
                <span className="-ml-2 contents">{drag.handle(i, 'Arrastar para mudar a ordem')}</span>
                <h3 className="min-w-0 flex-1 text-sm font-semibold max-lg:text-[15px]">
                  <Menu
                    label={`Trocar o passo ${i + 1}`}
                    title="Trocar este passo por"
                    align="start"
                    width="min-w-[260px]"
                    items={STEPS.map(([type, label, icon]) => ({ label, icon, checked: type === a.type, onSelect: () => type !== a.type && patchType(i, type) }))}
                    trigger={(props) => (
                      <button type="button" {...props} className="-ml-1.5 inline-flex min-h-8 max-w-full items-center gap-1 rounded-lg px-1.5 text-left hover:bg-s2 max-lg:min-h-11">
                        <span className="truncate">{title}</span>
                        <ChevronDown size={16} strokeWidth={1.6} className="shrink-0 text-ink3" aria-hidden />
                      </button>
                    )}
                  />
                </h3>
                {control ? <div className="max-w-full max-[480px]:order-last max-[480px]:w-full max-[480px]:pb-1.5 max-[480px]:[&>div]:w-full">{control}</div> : null}
                <Menu
                  label={`Mais opções do passo ${i + 1}`}
                  title={title}
                  className="-mr-2"
                  items={[
                    i > 0 && { label: 'Subir', icon: ArrowUp, onSelect: () => reorder(i, i - 1) },
                    i < actions.length - 1 && { label: 'Descer', icon: ArrowDown, onSelect: () => reorder(i, i + 1) },
                    !waits && { label: 'Esperar antes', icon: Clock, onSelect: () => patch(i, { delayValue: 5, delayUnit: 'minutes' }) },
                    actions.length > 1 && { label: 'Tirar passo', icon: Trash2, danger: true, onSelect: () => onChange(actions.filter((_, k) => k !== i)) },
                  ]}
                />
              </div>
              {waits ? <div className="pb-2 pt-1"><FlowActionDelay action={a} onChange={(d) => patch(i, d)} /></div> : null}
              {a.type === 'send_message' ? (
                <div className="pb-1.5 pt-1">
                  <FlowMessageMedia action={a} onChange={(d) => patch(i, d)} onError={onError} error={bad} />
                </div>
              ) : null}
              {a.type === 'stop_flows' ? <p className="pb-2 text-sm text-ink2">Cancela o que está esperando para sair e nenhum fluxo começa de novo para este contato.</p> : null}
              {bad ? <p role="alert" className="pb-1.5 text-xs text-err">{bad}</p> : null}
            </li>
          )
        })}
      </ol>
      {empty ? <p role="alert" className="text-sm text-err">{empty}</p> : null}
      {actions.length < MAX ? (
        <Menu
          label="Adicionar passo"
          title="Adicionar passo"
          align="start"
          width="min-w-[260px]"
          items={STEPS.map(([type, label, icon]) => ({ label, icon, onSelect: () => onChange([...actions, newAction(type)]) }))}
          trigger={(props) => (
            <button type="button" {...props} className="mt-2.5 inline-flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm font-medium text-ink2 hover:bg-s2 hover:text-ink max-lg:h-11 max-lg:text-base">
              <Plus size={18} strokeWidth={1.6} aria-hidden />
              Adicionar passo
            </button>
          )}
        />
      ) : (
        <p className="mt-2.5 text-xs text-ink3">Um fluxo tem no máximo 10 passos.</p>
      )}
    </div>
  )
}

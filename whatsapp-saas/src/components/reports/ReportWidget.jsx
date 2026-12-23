import { ChevronUp, ChevronDown, GripVertical, X } from 'lucide-react'
import { IconButton } from '../common/Button.jsx'
import {
  getMetricDef,
  getMetricSourceNote,
  resolveMetricData,
} from '../../lib/reportMetricCatalog.js'
import { KpiWidget } from './widgets/KpiWidget.jsx'
import { ChartWidget } from './widgets/ChartWidget.jsx'
import { TableWidget, ListWidget } from './widgets/TableWidget.jsx'
import { FunnelWidget, ConversionsWidget } from './widgets/FunnelWidget.jsx'

/** Ouro só em valor de venda registrada. */
const GOLD = new Set(['crm.sales_revenue', 'crm.sales_new_revenue', 'crm.sales_returning_revenue'])

function WidgetBody({ def, payload, editing, funnelSteps, onFunnelStepsChange }) {
  if (payload?.empty) {
    return <p className="py-4 text-sm text-ink2">Indicador não disponível.</p>
  }

  switch (def.chartType) {
    case 'kpi':
      return <KpiWidget payload={payload} format={def.format} gold={GOLD.has(def.id)} />
    case 'area':
    case 'bar':
    case 'bar_horizontal':
      return <ChartWidget chartType={def.chartType} payload={payload} title={def.id} />
    case 'table':
      return <TableWidget payload={payload} />
    case 'list':
      return <ListWidget payload={payload} />
    case 'funnel':
      return <FunnelWidget payload={payload} />
    case 'conversions':
      return (
        <ConversionsWidget
          payload={payload}
          editing={editing}
          funnelSteps={funnelSteps}
          onFunnelStepsChange={onFunnelStepsChange}
        />
      )
    default:
      return <p className="text-sm text-ink2">Este indicador não pode ser mostrado.</p>
  }
}

function EditControls({ name, onMoveUp, onMoveDown, onRemove, isFirst, isLast }) {
  return (
    <div className="-mr-2 flex shrink-0 items-center">
      <IconButton icon={ChevronUp} size={18} label={`Subir ${name}`} disabled={isFirst} onClick={onMoveUp} />
      <IconButton icon={ChevronDown} size={18} label={`Descer ${name}`} disabled={isLast} onClick={onMoveDown} />
      <IconButton icon={X} size={18} label={`Tirar ${name}`} onClick={onRemove} />
    </div>
  )
}

export function ReportWidget({
  widget,
  data,
  editing,
  variant = 'chart',
  onRemove,
  onMoveUp,
  onMoveDown,
  isFirst,
  isLast,
  funnelSteps,
  onFunnelStepsChange,
  draggable = false,
  dragging = false,
  dragOver = false,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}) {
  const def = getMetricDef(widget.metricId)
  if (!def) return null
  const payload = resolveMetricData(widget.metricId, data)
  const sourceNote = getMetricSourceNote(widget.metricId, data)
  const body = <WidgetBody def={def} payload={payload} editing={editing} funnelSteps={funnelSteps} onFunnelStepsChange={onFunnelStepsChange} />
  const controls = editing ? <EditControls name={def.label} onMoveUp={onMoveUp} onMoveDown={onMoveDown} onRemove={onRemove} isFirst={isFirst} isLast={isLast} /> : null

  if (variant === 'kpi') {
    return (
      <div
        draggable={draggable}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDrop={onDrop}
        className={`h-full min-w-0 border-t pt-3.5 transition-colors ${dragOver ? 'border-go' : 'border-line'} ${draggable ? 'cursor-grab active:cursor-grabbing' : ''} ${dragging ? 'opacity-40' : ''}`}
      >
        <div className="flex min-h-6 items-start gap-1.5">
          {draggable ? <GripVertical size={16} strokeWidth={1.6} className="mt-0.5 shrink-0 text-ink3 max-lg:hidden" aria-hidden /> : null}
          <p className="min-w-0 flex-1 text-ink2">{def.label}</p>
        </div>
        {body}
        {sourceNote && editing ? <p className="mt-1 text-xs text-ink3">{sourceNote}</p> : null}
        {controls ? <div className="mt-1 flex justify-end">{controls}</div> : null}
      </div>
    )
  }
  return (
    <section className="h-full min-w-0 border-t border-line pt-4">
      <div className="mb-3 flex min-h-6 items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold leading-[22px]">{def.label}</h3>
          {sourceNote && editing ? <p className="mt-0.5 text-xs text-ink3">{sourceNote}</p> : null}
        </div>
        {controls}
      </div>
      {body}
    </section>
  )
}

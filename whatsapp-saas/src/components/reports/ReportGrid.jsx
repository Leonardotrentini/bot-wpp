import { useMemo, useState } from 'react'
import { getMetricDef } from '../../lib/reportMetricCatalog.js'
import { inferWidgetGroup } from '../../lib/reportLayoutStorage.js'
import { EmptyState } from '../common/States.jsx'
import { ReportWidget } from './ReportWidget.jsx'

const KPI_SECTIONS = [
  { id: 'main', title: 'Resumo' },
  { id: 'new', title: 'Clientes novos' },
  { id: 'returning', title: 'Quem já comprou antes' },
]

function WidgetSlot({
  widget,
  data,
  editing,
  onRemove,
  onMove,
  index,
  total,
  funnelSteps,
  onFunnelStepsChange,
  draggable,
  draggingId,
  dragOverId,
  onDragStart,
  onDragEnd,
  onDragOverCard,
  onDropCard,
}) {
  const def = getMetricDef(widget.metricId)
  const isKpi = def?.chartType === 'kpi'
  const wide = !isKpi && widget.colSpan >= 2

  return (
    <div className={wide ? 'min-w-0 sm:col-span-2' : 'min-w-0'} data-widget-id={widget.id}>
      <ReportWidget
        widget={widget}
        data={data}
        editing={editing}
        variant={isKpi ? 'kpi' : 'chart'}
        onRemove={() => onRemove(widget.id)}
        onMoveUp={() => onMove(widget.id, 'up')}
        onMoveDown={() => onMove(widget.id, 'down')}
        isFirst={index === 0}
        isLast={index === total - 1}
        funnelSteps={funnelSteps}
        onFunnelStepsChange={onFunnelStepsChange}
        draggable={draggable}
        dragging={draggingId === widget.id}
        dragOver={dragOverId === widget.id && draggingId !== widget.id}
        onDragStart={(event) => onDragStart(event, widget.id)}
        onDragEnd={onDragEnd}
        onDragOver={(event) => onDragOverCard(event, widget.id)}
        onDrop={(event) => onDropCard(event, widget)}
      />
    </div>
  )
}

export function ReportGrid({
  widgets,
  data,
  editing,
  onRemove,
  onMove,
  onPlace,
  funnelSteps,
  onFunnelStepsChange,
  /** Dentro de outra seção: títulos um nível abaixo. */
  nested = false,
}) {
  const Heading = nested ? 'h3' : 'h2'
  const [draggingId, setDraggingId] = useState(null)
  const [dragOverId, setDragOverId] = useState(null)
  const [dragOverGroup, setDragOverGroup] = useState(null)
  const dataWithFunnel = useMemo(
    () => (data ? { ...data, funnelSteps } : data),
    [data, funnelSteps],
  )

  const { sections, charts } = useMemo(() => {
    const grouped = { main: [], new: [], returning: [] }
    const chartList = []
    for (const widget of widgets) {
      const def = getMetricDef(widget.metricId)
      if (def?.chartType === 'kpi') grouped[inferWidgetGroup(widget)].push(widget)
      else chartList.push(widget)
    }
    return { sections: grouped, charts: chartList }
  }, [widgets])

  const startDrag = (event, widgetId) => {
    if (event.target?.closest?.('button')) {
      event.preventDefault()
      return
    }
    event.dataTransfer.setData('text/plain', widgetId)
    event.dataTransfer.effectAllowed = 'move'
    requestAnimationFrame(() => setDraggingId(widgetId))
  }

  const endDrag = () => {
    setDraggingId(null)
    setDragOverId(null)
    setDragOverGroup(null)
  }

  const dragOverCard = (event, widgetId) => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDragOverId((current) => (current === widgetId ? current : widgetId))
    setDragOverGroup(null)
  }

  const dropOnCard = (event, widget) => {
    event.preventDefault()
    event.stopPropagation()
    const activeId = event.dataTransfer.getData('text/plain')
    endDrag()
    if (!activeId || activeId === widget.id) return
    onPlace?.(activeId, { overId: widget.id, group: inferWidgetGroup(widget) })
  }

  const dropOnSection = (event, group) => {
    if (event.target?.closest?.('[data-widget-id]')) return
    event.preventDefault()
    const activeId = event.dataTransfer.getData('text/plain')
    endDrag()
    if (!activeId) return
    onPlace?.(activeId, { group })
  }

  if (!widgets.length) {
    return <EmptyState title="Nenhum indicador aqui">Abra “…”, Personalizar, para escolher o que quer ver.</EmptyState>
  }

  return (
    <div className="space-y-9">
      {KPI_SECTIONS.map((section) => {
        const items = sections[section.id]
        if (!items.length && draggingId == null) return null
        return (
          <section
            key={section.id}
            aria-label={section.title}
            onDragOver={(event) => {
              event.preventDefault()
              if (event.target?.closest?.('[data-widget-id]')) return
              setDragOverGroup((current) => (current === section.id ? current : section.id))
              setDragOverId(null)
            }}
            onDrop={(event) => dropOnSection(event, section.id)}
            className={`rounded-xl transition-shadow ${dragOverGroup === section.id ? 'shadow-[0_0_0_1px_var(--v-go),0_0_0_12px_var(--v-sel)]' : ''}`}
          >
            <Heading className="mb-3 text-base font-semibold">{section.title}</Heading>
            <div className={`grid min-h-[40px] grid-cols-2 gap-x-8 gap-y-5 max-lg:gap-x-5 lg:grid-cols-4 ${nested ? 'xl:grid-cols-5 xl:gap-x-6' : ''}`}>
              {items.map((widget, index) => (
                <WidgetSlot
                  key={widget.id}
                  widget={widget}
                  data={dataWithFunnel}
                  editing={editing}
                  onRemove={onRemove}
                  onMove={onMove}
                  index={index}
                  total={items.length}
                  funnelSteps={funnelSteps}
                  onFunnelStepsChange={onFunnelStepsChange}
                  draggable={editing}
                  draggingId={draggingId}
                  dragOverId={dragOverId}
                  onDragStart={startDrag}
                  onDragEnd={endDrag}
                  onDragOverCard={dragOverCard}
                  onDropCard={dropOnCard}
                />
              ))}
            </div>
          </section>
        )
      })}
      {charts.length > 0 && (
        <section aria-label="Detalhes">
          {nested ? null : <h2 className="mb-3 text-base font-semibold">Detalhes</h2>}
          <div className="grid grid-cols-1 gap-x-14 gap-y-7 sm:grid-cols-2">
            {charts.map((widget, index) => (
              <WidgetSlot
                key={widget.id}
                widget={widget}
                data={dataWithFunnel}
                editing={editing}
                onRemove={onRemove}
                onMove={onMove}
                index={index}
                total={charts.length}
                funnelSteps={funnelSteps}
                onFunnelStepsChange={onFunnelStepsChange}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

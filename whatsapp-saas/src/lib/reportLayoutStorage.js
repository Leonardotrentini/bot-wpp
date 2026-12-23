import {
  DEFAULT_REPORT_FILTERS,
  DEFAULT_REPORT_WIDGETS,
  createWidgetId,
  getMetricDef,
} from './reportMetricCatalog.js'
import { DEFAULT_FUNNEL_STEPS, normalizeFunnelSteps } from './reportFunnelConfig.js'

const STORAGE_VERSION = 4

const NEW_METRIC_IDS = new Set([
  'crm.sales_new_count',
  'crm.sales_new_revenue',
  'crm.sales_new_ticket',
  'attr.cost_per_new_sale',
  'crm.roas_new',
])

const RETURNING_METRIC_IDS = new Set([
  'crm.sales_returning_count',
  'crm.sales_returning_revenue',
  'crm.sales_returning_ticket',
  'crm.sales_returning_share',
])

/** Agrupa KPIs do dashboard (main / clientes novos / recorrentes). */
export function inferWidgetGroup(widget) {
  if (widget?.group === 'main' || widget?.group === 'new' || widget?.group === 'returning') return widget.group
  if (NEW_METRIC_IDS.has(widget?.metricId)) return 'new'
  if (RETURNING_METRIC_IDS.has(widget?.metricId)) return 'returning'
  return 'main'
}

const LEGACY_DEFAULT_METRIC_IDS = [
  'groups.active',
  'crm.conversations_started',
  'crm.sales_revenue',
  'meta.spend',
  'groups.messages_series',
  'crm.funnel_stages',
  'groups.top_groups',
  'crm.sales_series',
  'groups.comparison_table',
  'meta.campaigns_table',
  'meta.conversions',
]

function isLegacyDefaultLayout(widgets) {
  if (!Array.isArray(widgets) || widgets.length !== LEGACY_DEFAULT_METRIC_IDS.length) return false
  const ids = widgets.map((w) => w.metricId).sort()
  const legacy = [...LEGACY_DEFAULT_METRIC_IDS].sort()
  return ids.every((id, i) => id === legacy[i])
}

function defaultLayout() {
  return {
    version: STORAGE_VERSION,
    filters: { ...DEFAULT_REPORT_FILTERS },
    widgets: DEFAULT_REPORT_WIDGETS.map((w) => ({ ...w })),
    funnelSteps: DEFAULT_FUNNEL_STEPS.map((s) => ({ ...s, tagIds: [] })),
  }
}

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/

function isIsoDay(value) {
  return typeof value === 'string' && ISO_DAY_RE.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00Z`))
}

function sanitizeFilters(filters = {}) {
  const next = { ...DEFAULT_REPORT_FILTERS, ...filters }
  if (next.period && next.period !== 'custom') {
    delete next.startDate
    delete next.endDate
    return next
  }
  // "Personalizado" salvo sem datas (clicou e saiu sem escolher) deixava o painel
  // preso no carregamento para sempre: volta ao período padrão.
  if (!isIsoDay(next.startDate)) {
    delete next.startDate
    delete next.endDate
    next.period = DEFAULT_REPORT_FILTERS.period
    next.metaPeriod = DEFAULT_REPORT_FILTERS.metaPeriod
    return next
  }
  // Só a data inicial: trata como um único dia (mesmo critério do backend).
  if (!isIsoDay(next.endDate)) next.endDate = next.startDate
  if (next.endDate < next.startDate) {
    const start = next.endDate
    next.endDate = next.startDate
    next.startDate = start
  }
  next.metaPeriod = 'custom'
  return next
}

function migrateLayout(parsed) {
  if (!parsed?.widgets) return { ...defaultLayout(), ...parsed, funnelSteps: normalizeFunnelSteps(parsed.funnelSteps) }

  let widgets = parsed.widgets.map((w) =>
    w.id === 'w2' && w.metricId === 'groups.new_leads'
      ? { ...w, metricId: 'crm.conversations_started' }
      : w,
  )

  if ((parsed.version === 2 || parsed.version === 3) && isLegacyDefaultLayout(widgets)) {
    widgets = DEFAULT_REPORT_WIDGETS.map((w) => ({ ...w }))
  }

  return {
    ...parsed,
    filters: sanitizeFilters(parsed.filters),
    widgets,
    funnelSteps: normalizeFunnelSteps(parsed.funnelSteps),
    version: STORAGE_VERSION,
  }
}

function storageKey(userId) {
  return `vesto_report_layout_${String(userId || 'default')}`
}

export function loadReportLayout(userId) {
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (!raw) return defaultLayout()
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.version !== STORAGE_VERSION) {
      const migrated =
        parsed?.version === 1 || parsed?.version === 2 || parsed?.version === 3
          ? migrateLayout(parsed)
          : null
      if (migrated) {
        saveReportLayout(userId, migrated)
        return migrated
      }
      return defaultLayout()
    }
    return {
      version: STORAGE_VERSION,
      filters: sanitizeFilters(parsed.filters),
      widgets: Array.isArray(parsed.widgets) && parsed.widgets.length
        ? parsed.widgets
        : DEFAULT_REPORT_WIDGETS.map((w) => ({ ...w })),
      funnelSteps: normalizeFunnelSteps(parsed.funnelSteps),
    }
  } catch {
    return defaultLayout()
  }
}

export function saveReportLayout(userId, layout) {
  try {
    localStorage.setItem(
      storageKey(userId),
      JSON.stringify({
        version: STORAGE_VERSION,
        filters: layout.filters,
        widgets: layout.widgets,
        funnelSteps: normalizeFunnelSteps(layout.funnelSteps),
      }),
    )
  } catch {
    /* quota exceeded — ignora */
  }
}

export function resetReportLayout(userId) {
  try {
    localStorage.removeItem(storageKey(userId))
  } catch {
    /* ignore */
  }
  return defaultLayout()
}

export function addWidgetToLayout(layout, metricId) {
  if (layout.widgets.find((w) => w.metricId === metricId)) return layout
  const def = getMetricDef(metricId)
  return {
    ...layout,
    widgets: [
      ...layout.widgets,
      {
        id: createWidgetId(),
        metricId,
        colSpan: def?.defaultColSpan || 1,
      },
    ],
  }
}

export function removeWidgetFromLayout(layout, widgetId) {
  return {
    ...layout,
    widgets: layout.widgets.filter((w) => w.id !== widgetId),
  }
}

/** Bloco da tela em que o indicador aparece. */
function widgetSection(widget) {
  return getMetricDef(widget.metricId)?.chartType === 'kpi' ? inferWidgetGroup(widget) : 'charts'
}

/** Soltar um indicador sobre outro (`overId`) ou no fim de um bloco (`group`). */
export function placeWidgetInLayout(layout, widgetId, { overId, group } = {}) {
  const from = layout.widgets.findIndex((w) => w.id === widgetId)
  if (from < 0 || overId === widgetId) return layout
  const over = overId ? layout.widgets.findIndex((w) => w.id === overId) : -1
  const item = { ...layout.widgets[from], ...(group ? { group } : {}) }
  const widgets = layout.widgets.filter((w) => w.id !== widgetId)
  // Sem o item na lista, o índice antigo do alvo já cai no lugar certo nos dois sentidos.
  widgets.splice(over < 0 ? widgets.length : over, 0, item)
  return { ...layout, widgets }
}

export function moveWidgetInLayout(layout, widgetId, direction) {
  const idx = layout.widgets.findIndex((w) => w.id === widgetId)
  if (idx < 0) return layout
  // Troca com o vizinho do mesmo bloco da tela, não com o da lista guardada.
  const step = direction === 'up' ? -1 : 1
  const section = widgetSection(layout.widgets[idx])
  let next = idx + step
  while (layout.widgets[next] && widgetSection(layout.widgets[next]) !== section) next += step
  if (!layout.widgets[next]) return layout
  const widgets = [...layout.widgets]
  const [item] = widgets.splice(idx, 1)
  widgets.splice(next, 0, item)
  return { ...layout, widgets }
}

export function updateLayoutFilters(layout, filters) {
  const nextFilters = { ...layout.filters, ...filters }
  // Fora de personalizado, remove datas residuais (localStorage antigo).
  if (nextFilters.period && nextFilters.period !== 'custom') {
    delete nextFilters.startDate
    delete nextFilters.endDate
  }
  return {
    ...layout,
    filters: nextFilters,
  }
}

export function updateLayoutFunnelSteps(layout, funnelSteps) {
  return {
    ...layout,
    funnelSteps: normalizeFunnelSteps(funnelSteps),
  }
}

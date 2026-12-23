import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getMembers } from '../../services/api.js'
import { addDays, todayYmd } from '../../lib/period.js'
import { loadMemberTagsStore, mergeMemberTags, normalizeTag, saveMemberTagsStore } from '../../utils/memberTagsStorage.js'

export const NO_FILTERS = { origin: '', tag: '', groupId: '', activeOnly: true, archived: false, period: '', from: '', to: '' }
export const PERIODS = [
  { value: '', label: 'Todo o período' },
  { value: '1', label: 'Hoje' },
  { value: '7', label: '7 dias' },
  { value: '14', label: '14 dias' },
  { value: '30', label: '30 dias' },
  { value: 'custom', label: 'Escolher datas' },
]
export const periodDates = (f) => (f.period === 'custom' ? { from: f.from, to: f.to || f.from } : f.period ? { from: addDays(todayYmd(), 1 - Number(f.period)), to: todayYmd() } : { from: '', to: '' })
export const countFilters = (f) => [f.tag, f.groupId, !f.activeOnly, f.archived, f.period].filter(Boolean).length
/** Com tag e período, a data que conta é a da tag. */
export const usesTagDate = (f) => Boolean(f.tag && periodDates(f).from)

export const originOf = (m) => m.origin || (m.hasX1 ? 'x1' : 'group')
export const ORIGIN = { x1: 'Conversa direta', group: 'Só grupo', both: 'Os dois' }
export const groupsOf = (m) => m.groupNames || (m.groups || []).filter((g) => g !== 'WhatsApp direto')

/** Lista de contatos com as tags que moram neste navegador já juntas. */
export function useContacts({ filters, q, userId }) {
  const [state, setState] = useState({ rows: [], groups: [], meta: null, loading: true, failed: false, ready: false })
  const [store, setStoreState] = useState(() => loadMemberTagsStore(userId))
  const ctrl = useRef(null)
  const load = useCallback(async () => {
    ctrl.current?.abort()
    const c = new AbortController()
    ctrl.current = c
    setState((s) => ({ ...s, loading: true }))
    const { from, to } = periodDates(filters)
    const params = { activeGroupsOnly: filters.activeOnly ? '1' : '0' }
    if (filters.groupId) params.groupId = filters.groupId
    if (filters.tag) params.tag = filters.tag
    if (filters.origin) params.origin = filters.origin
    if (from) params.dateFrom = from
    if (to) params.dateTo = to
    if (from || to) params.dateMode = filters.tag ? 'tag' : 'activity'
    if (q) params.q = q
    if (filters.archived) params.showArchived = '1'
    try {
      const { data } = await getMembers(params, { signal: c.signal })
      if (c.signal.aborted) return null
      setState({ rows: data.members || [], groups: data.groups || [], meta: data.meta || null, loading: false, failed: false, ready: true })
      return data.members || []
    } catch {
      if (c.signal.aborted) return null
      setState((s) => ({ ...s, loading: false, failed: true }))
      return null
    }
  }, [filters, q])
  useEffect(() => {
    load()
    return () => ctrl.current?.abort()
  }, [load])

  const setStore = useCallback(
    (next) => {
      saveMemberTagsStore(userId, next)
      setStoreState(next)
    },
    [userId],
  )
  const rows = useMemo(() => state.rows.map((m) => ({ ...m, tags: mergeMemberTags(m, store.overrides) })), [state.rows, store])
  const removeRows = useCallback((contactIds) => setState((s) => ({ ...s, rows: s.rows.filter((m) => !contactIds.has(m.crmContactId)) })), [])
  const listTags = useMemo(() => {
    const set = new Set(store.catalogExtras.map(normalizeTag).filter(Boolean))
    rows.forEach((m) => m.tags.forEach((t) => set.add(normalizeTag(t))))
    set.delete('admin')
    return [...set].sort()
  }, [rows, store])
  return { ...state, rows, load, store, setStore, listTags, removeRows }
}

/** Só as linhas que aparecem na tela vão para o documento. Rola junto com a página. */
export function useWindowRows(count, rowHeight) {
  const ref = useRef(null)
  const [win, setWin] = useState({ start: 0, end: 40 })
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    let box = el.parentElement
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
    const target = box || window
    let frame = 0
    const measure = () => {
      frame = 0
      const top = el.getBoundingClientRect().top
      const start = Math.max(0, Math.floor(-top / rowHeight) - 10)
      const end = Math.ceil((window.innerHeight - top) / rowHeight) + 10
      setWin((w) => (w.start === start && w.end === end ? w : { start, end }))
    }
    const later = () => {
      frame ||= requestAnimationFrame(measure)
    }
    measure()
    target.addEventListener('scroll', later, { passive: true })
    window.addEventListener('resize', later)
    return () => {
      cancelAnimationFrame(frame)
      target.removeEventListener('scroll', later)
      window.removeEventListener('resize', later)
    }
  }, [count, rowHeight])
  const start = Math.min(win.start, Math.max(0, count - 1))
  const end = Math.min(count, Math.max(win.end, start + 1))
  return { ref, start, end, before: start * rowHeight, after: Math.max(0, (count - end) * rowHeight) }
}

const veio = { both: 'ctwa+lp', ctwa: 'ctwa', lp: 'lp' }
/** Mesmas colunas de sempre: planilhas que já usam o arquivo continuam funcionando. */
export function exportCsv(rows, byTagDate, partial) {
  const header = ['nome', 'telefone', 'origem', 'campanha_meta', 'veio_de', 'campanha_computou', 'grupos', 'tags', byTagDate ? 'tag_adicionada' : 'ultima_atividade']
  const lines = rows.map((m) => {
    const ma = m.metaAttribution || {}
    return [
      m.name,
      m.phone,
      m.origin === 'both' ? 'nos_dois' : m.origin === 'x1' ? 'lead_1x1' : 'so_grupo',
      ma.campaign || '',
      veio[ma.source] || '',
      ma.campaignComputed ? 'sim' : ma.qualifiedSentToMeta ? 'enviado_sem_atribuicao' : 'nao',
      groupsOf(m).join('; '),
      [...(m.crmTags || []), ...(m.tags || [])].join('; '),
      (byTagDate ? m.tagAppliedAt || m.lastActivity : m.lastActivity) || '',
    ]
      .map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`)
      .join(',')
  })
  const url = URL.createObjectURL(new Blob([`\uFEFF${header.join(',')}\n${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `contatos${partial ? `-${rows.length}-selecionados` : ''}-${todayYmd()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { getCrmConversations, getCrmSales, getReportDashboard } from '../../services/api.js'
import { addDays, dayEndIso, dayStartIso } from '../../lib/period.js'

export const salesParams = (range) => (range ? { from: dayStartIso(range.start), to: dayEndIso(range.end) } : {})

/** Preenche os dias sem venda: o gráfico não pode pular dia. */
export function fillDays(byDay, range) {
  const map = new Map((byDay || []).map((d) => [d.date, d]))
  return Array.from({ length: range.days }, (_, i) => {
    const date = addDays(range.start, i)
    return { date, amount: Number(map.get(date)?.amount || 0), count: Number(map.get(date)?.count || 0) }
  })
}

const report = (range, sellerUserId, funnelTagGroups) =>
  getReportDashboard({ period: 'custom', startDate: range.start, endDate: range.end, metaPeriod: 'custom', sellerUserId, funnelTagGroups }).then((r) => r.data)
const summary = (range, sellerUserId) => getCrmSales({ ...salesParams(range), sellerUserId, limit: 1, page: 1 }).then((r) => r.data?.summary)

/** De quanto em quanto tempo os números de hoje se atualizam sozinhos. */
const LIVE_MS = 120_000

/** Números do período e do período anterior, contados do mesmo jeito. Com `live`, o período atual se atualiza sozinho. */
export function usePeriodData({ range, previous, sellerUserId, funnelTagGroups, live = false }) {
  const [state, setState] = useState({ data: null, loading: true, failed: false, at: null })
  const seq = useRef(0)
  const checked = useRef(0)
  const { start, end } = range || {}
  const prevStart = previous?.start
  const prevEnd = previous?.end
  const load = useCallback(async () => {
    if (!start) return
    const id = ++seq.current
    checked.current = Date.now()
    setState((s) => ({ ...s, loading: true }))
    const now = { start, end }
    const before = prevStart ? { start: prevStart, end: prevEnd } : null
    const seller = sellerUserId || undefined
    const [cur, curSales, old, oldSales] = await Promise.allSettled([
      report(now, seller, funnelTagGroups),
      summary(now, seller),
      before ? report(before, seller, funnelTagGroups) : null,
      before ? summary(before, seller) : null,
    ])
    if (id !== seq.current) return
    const get = (r) => (r.status === 'fulfilled' ? r.value : null)
    // Falhou tudo: mantém o painel que já estava na tela.
    if (!get(cur) && !get(curSales)) return setState((s) => ({ ...s, loading: false, failed: true }))
    const key = `${start}|${end}|${sellerUserId}`
    // Só o relatório falhou: no mesmo período, os números de antes continuam na tela.
    setState((s) => ({ at: get(cur) ? Date.now() : s.at, loading: false, failed: !get(cur) && s.data?.key === key && Boolean(s.data.report), data: { key, report: get(cur) || (s.data?.key === key ? s.data.report : null), sales: get(curSales), before: get(old), beforeSales: get(oldSales) } }))
  }, [start, end, prevStart, prevEnd, sellerUserId, funnelTagGroups])
  useEffect(() => {
    load()
    return () => {
      seq.current += 1
    }
  }, [load])
  // Só o período atual, sem apagar nem piscar a tela. O anterior já fechou e não muda.
  const refresh = useCallback(async () => {
    if (!start) return
    const id = seq.current
    checked.current = Date.now()
    const now = { start, end }
    const seller = sellerUserId || undefined
    const [cur, sales] = await Promise.allSettled([report(now, seller, funnelTagGroups), summary(now, seller)])
    if (id !== seq.current || cur.status !== 'fulfilled') return
    setState((s) => (s.data ? { ...s, at: Date.now(), failed: false, data: { ...s.data, report: cur.value, sales: sales.status === 'fulfilled' ? sales.value : s.data.sales } } : s))
  }, [start, end, sellerUserId, funnelTagGroups])
  useEffect(() => {
    if (!live) return undefined
    const tick = () => document.visibilityState === 'visible' && Date.now() - checked.current >= LIVE_MS && refresh()
    const timer = setInterval(tick, 15_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [live, refresh])
  return { ...state, reload: load, refresh }
}

/** Quem falou por último foi o cliente e ninguém concluiu. Conta só o que foi carregado. */
export function useWaitingForMe() {
  const [state, setState] = useState(null)
  useEffect(() => {
    let alive = true
    const load = () =>
      document.visibilityState === 'visible' &&
      getCrmConversations({ limit: 200, includeTotal: 0 })
        .then(({ data }) => {
          if (!alive) return
          const rows = data?.conversations || []
          const mine = rows.filter((c) => c.lastMessageAt && c.lastMessageFromMe === false && !['resolved', 'archived', 'closed'].includes(c.status) && !c.contact?.archived)
          const oldest = mine.reduce((a, c) => (!a || c.lastMessageAt < a ? c.lastMessageAt : a), null)
          setState({ count: mine.length, more: rows.length >= 200, oldest, any: rows.length > 0, replied: rows.some((c) => c.lastMessageFromMe) })
        })
        .catch(() => alive && setState((s) => s || { failed: true, count: 0 }))
    load()
    const timer = setInterval(load, 60_000)
    window.addEventListener('vesto:attention', load)
    return () => {
      alive = false
      clearInterval(timer)
      window.removeEventListener('vesto:attention', load)
    }
  }, [])
  return state
}

/** Uma consulta por vendedor, até 10. */
export function useSellerRanking({ sellers, range, enabled }) {
  const [rows, setRows] = useState(null)
  const ids = sellers.slice(0, 10).map((s) => s.userId).join(',')
  const { start, end } = range || {}
  useEffect(() => {
    if (!enabled || !ids || !start) return undefined
    let alive = true
    Promise.allSettled(ids.split(',').map((id) => summary({ start, end }, id))).then((res) => {
      if (!alive) return
      const list = ids.split(',').map((id, i) => ({ id, failed: res[i].status !== 'fulfilled', ...(res[i].value || {}) }))
      setRows(list.every((r) => r.failed) ? [] : list.filter((r) => r.totalAmount > 0).sort((a, b) => b.totalAmount - a.totalAmount))
    })
    return () => {
      alive = false
    }
  }, [enabled, ids, start, end])
  return rows
}

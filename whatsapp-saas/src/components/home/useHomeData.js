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

/** Números do período e do período anterior, contados do mesmo jeito. */
export function usePeriodData({ range, previous, sellerUserId, funnelTagGroups }) {
  const [state, setState] = useState({ data: null, loading: true, failed: false })
  const seq = useRef(0)
  const { start, end } = range || {}
  const prevStart = previous?.start
  const prevEnd = previous?.end
  const load = useCallback(async () => {
    if (!start) return
    const id = ++seq.current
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
    setState((s) => ({ loading: false, failed: !get(cur) && s.data?.key === key && Boolean(s.data.report), data: { key, report: get(cur) || (s.data?.key === key ? s.data.report : null), sales: get(curSales), before: get(old), beforeSales: get(oldSales) } }))
  }, [start, end, prevStart, prevEnd, sellerUserId, funnelTagGroups])
  useEffect(() => {
    load()
    return () => {
      seq.current += 1
    }
  }, [load])
  return { ...state, reload: load }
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

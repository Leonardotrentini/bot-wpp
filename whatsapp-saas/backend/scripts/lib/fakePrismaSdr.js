/** Banco em memória genérico para os testes do SDR (cópia do usado em test-sdr-fixes-abcd.js, com etapa). */
// ── banco em memória genérico ─────────────────────────────────────────────
function matchValue(v, cond) {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond)) {
    if ("in" in cond && !cond.in.includes(v)) return false
    if ("notIn" in cond && cond.notIn.includes(v)) return false
    if ("not" in cond && v === cond.not) return false
    if ("equals" in cond && v !== cond.equals) return false
    if ("lt" in cond && !(v != null && new Date(v) < new Date(cond.lt))) return false
    if ("lte" in cond && !(v != null && new Date(v) <= new Date(cond.lte))) return false
    if ("gt" in cond && !(v != null && new Date(v) > new Date(cond.gt))) return false
    if ("gte" in cond && !(v != null && new Date(v) >= new Date(cond.gte))) return false
    if ("endsWith" in cond && !String(v || "").endsWith(cond.endsWith)) return false
    if ("startsWith" in cond && !String(v || "").startsWith(cond.startsWith)) return false
    return true
  }
  if (cond instanceof Date) return v && new Date(v).getTime() === cond.getTime()
  return v === cond
}
function matches(row, where = {}) {
  for (const [k, cond] of Object.entries(where || {})) {
    if (k === "AND") {
      if (!cond.every((w) => matches(row, w))) return false
      continue
    }
    if (k === "NOT") {
      if (matches(row, cond)) return false
      continue
    }
    if (k === "OR") {
      if (!cond.some((w) => matches(row, w))) return false
      continue
    }
    if (cond && typeof cond === "object" && !(cond instanceof Date) && !Array.isArray(cond) && row[k] && typeof row[k] === "object" && !(row[k] instanceof Date)) continue
    if (k === "tag" || k === "contact" || k === "conversation") continue // filtros de relação: ignorados
    if (!matchValue(row[k], cond)) return false
  }
  return true
}

function createDb() {
  const tables = {}
  const t = (m) => (tables[m] = tables[m] || [])
  let seq = 0
  const writes = []
  const joins = {
    crmContactTag: (r) => ({ ...r, tag: t("crmTag").find((x) => x.id === r.tagId) || null }),
    crmContact: (r) => ({ ...r, tags: t("crmContactTag").filter((l) => l.contactId === r.id).map(joins.crmContactTag) }),
    crmConversation: (r) => ({
      ...r,
      contact: r.contactId ? joins.crmContact(t("crmContact").find((c) => c.id === r.contactId) || { id: r.contactId }) : null,
      kanbanStage: r.kanbanStageId ? t("crmKanbanStage").find((s) => s.id === r.kanbanStageId) || null : null,
    }),
  }
  const shape = (m, r) => (r && joins[m] ? joins[m](r) : r ? { ...r } : r)
  const sort = (rows, orderBy) => {
    if (!orderBy) return rows
    const [[k, dir]] = Object.entries(Array.isArray(orderBy) ? orderBy[0] : orderBy)
    return [...rows].sort((a, b) => (new Date(a[k]) - new Date(b[k])) * (dir === "desc" ? -1 : 1))
  }
  const model = (m) => ({
    findUnique: async ({ where }) => shape(m, t(m).find((r) => matches(r, where)) || null),
    findFirst: async ({ where, orderBy } = {}) => shape(m, sort(t(m).filter((r) => matches(r, where)), orderBy)[0] || null),
    findMany: async ({ where, orderBy, take } = {}) => sort(t(m).filter((r) => matches(r, where)), orderBy).slice(0, take || 1e9).map((r) => shape(m, r)),
    count: async ({ where } = {}) => t(m).filter((r) => matches(r, where)).length,
    create: async ({ data }) => {
      if (m === "crmContactTag" && t(m).some((r) => r.contactId === data.contactId && r.tagId === data.tagId)) {
        const e = new Error("unique")
        e.code = "P2002"
        throw e
      }
      if (data.openKey && t(m).some((r) => r.openKey === data.openKey)) throw Object.assign(new Error("unique openKey"), { code: "P2002" })
      const defaults = m === "crmDelivery" ? { status: "pending", mediaType: "none" } : {}
      const row = { id: `${m}_${++seq}`, createdAt: new Date(), ...defaults, ...data }
      t(m).push(row)
      writes.push({ m, op: "create", data })
      return shape(m, row)
    },
    update: async ({ where, data }) => {
      const row = t(m).find((r) => matches(r, where))
      if (!row) throw new Error(`${m} not found`)
      Object.assign(row, data)
      writes.push({ m, op: "update", where, data })
      return shape(m, row)
    },
    updateMany: async ({ where, data }) => {
      const rows = t(m).filter((r) => matches(r, where))
      rows.forEach((r) => Object.assign(r, data))
      return { count: rows.length }
    },
    upsert: async ({ where, create, update }) => {
      const row = t(m).find((r) => matches(r, where))
      if (row) {
        Object.assign(row, update)
        return { ...row }
      }
      const n = { id: `${m}_${++seq}`, createdAt: new Date(), ...create }
      t(m).push(n)
      return { ...n }
    },
    delete: async ({ where }) => {
      const i = t(m).findIndex((r) => matches(r, where))
      if (i < 0) throw new Error("not found")
      return t(m).splice(i, 1)[0]
    },
    deleteMany: async ({ where }) => {
      const keep = t(m).filter((r) => !matches(r, where))
      const n = t(m).length - keep.length
      tables[m] = keep
      return { count: n }
    },
    groupBy: async () => [],
    aggregate: async () => ({ _sum: {}, _count: {} }),
  })
  const prisma = new Proxy(
    { $transaction: async (fn) => (typeof fn === "function" ? fn(prisma) : Promise.all(fn)), $queryRaw: async () => [] },
    { get: (target, k) => (k in target ? target[k] : typeof k === "string" ? model(k) : undefined) },
  )
  return { prisma, tables, t, writes }
}

module.exports = { createDb, matches }

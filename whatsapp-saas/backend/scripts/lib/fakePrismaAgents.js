/**
 * Banco em memória para os testes dos agentes v2 (sem Postgres, sem rede).
 * Suporta: where com in/notIn/not/lt/lte/gt/gte/has/hasSome/contains, AND/OR, chaves compostas (a_b),
 * orderBy (1 campo), take, select simples, include ignorado, create/update/upsert/delete/many, count, groupBy simples.
 */

const OPS = ["in", "notIn", "not", "equals", "lt", "lte", "gt", "gte", "has", "hasSome", "contains", "startsWith", "mode"]

function isObj(v) {
  return v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)
}

function cmp(a, b) {
  const x = a instanceof Date || typeof a === "string" ? new Date(a).getTime() : a
  const y = b instanceof Date || typeof b === "string" ? new Date(b).getTime() : b
  if (Number.isFinite(x) && Number.isFinite(y)) return x - y
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}

function matchValue(v, cond) {
  if (isObj(cond) && Object.keys(cond).some((k) => OPS.includes(k))) {
    if ("in" in cond && !cond.in.includes(v)) return false
    if ("notIn" in cond && cond.notIn.includes(v)) return false
    if ("not" in cond) {
      if (cond.not === null ? v == null : isObj(cond.not) ? matchValue(v, cond.not) : v === cond.not) return false
    }
    if ("equals" in cond && v !== cond.equals) return false
    if ("lt" in cond && !(v != null && cmp(v, cond.lt) < 0)) return false
    if ("lte" in cond && !(v != null && cmp(v, cond.lte) <= 0)) return false
    if ("gt" in cond && !(v != null && cmp(v, cond.gt) > 0)) return false
    if ("gte" in cond && !(v != null && cmp(v, cond.gte) >= 0)) return false
    if ("has" in cond && !(Array.isArray(v) && v.includes(cond.has))) return false
    if ("hasSome" in cond && !(Array.isArray(v) && cond.hasSome.some((x) => v.includes(x)))) return false
    if ("contains" in cond && !String(v || "").toLowerCase().includes(String(cond.contains).toLowerCase())) return false
    if ("startsWith" in cond && !String(v || "").startsWith(cond.startsWith)) return false
    return true
  }
  if (cond instanceof Date) return v != null && new Date(v).getTime() === cond.getTime()
  if (cond === null) return v == null
  return v === cond
}

function matches(row, where = {}, compound = true) {
  for (const [k, cond] of Object.entries(where || {})) {
    if (cond === undefined) continue
    if (k === "AND") {
      if (!(Array.isArray(cond) ? cond : [cond]).every((w) => matches(row, w))) return false
      continue
    }
    if (k === "OR") {
      if (!cond.some((w) => matches(row, w))) return false
      continue
    }
    if (k === "NOT") {
      if ((Array.isArray(cond) ? cond : [cond]).some((w) => matches(row, w))) return false
      continue
    }
    // chave composta: agentId_version: { agentId, version }
    if (compound && isObj(cond) && k.includes("_") && !(k in row) && !Object.keys(cond).some((x) => OPS.includes(x))) {
      if (!matches(row, cond)) return false
      continue
    }
    // filtro de relação (objeto sem operadores em campo inexistente): ignora
    if (isObj(cond) && !Object.keys(cond).some((x) => OPS.includes(x)) && !(k in row)) continue
    if (!matchValue(row[k], cond)) return false
  }
  return true
}

function pick(row, select) {
  if (!select || !row) return row
  const out = {}
  for (const [k, v] of Object.entries(select)) if (v) out[k] = row[k]
  return out
}

function createDb(seed = {}) {
  const tables = {}
  const t = (m) => (tables[m] = tables[m] || [])
  let seq = 0
  for (const [m, rows] of Object.entries(seed)) for (const r of rows) t(m).push({ createdAt: new Date(), updatedAt: new Date(), ...r })
  const sort = (rows, orderBy) => {
    if (!orderBy) return rows
    const [[k, dir]] = Object.entries(Array.isArray(orderBy) ? orderBy[0] : orderBy)
    return [...rows].sort((a, b) => cmp(a[k], b[k]) * (dir === "desc" ? -1 : 1))
  }
  const uniqueClash = (m, data) => {
    const keys = { crmAiAgentConfigVersion: ["agentId", "version"], crmAiAgentConvState: ["conversationId"], organizationAgentKeys: ["organizationId"], crmContactTag: ["contactId", "tagId"] }[m]
    return keys && t(m).some((r) => keys.every((k) => r[k] === data[k]))
  }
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
  const model = (m) => ({
    findUnique: async ({ where, select } = {}) => pick(shape(m, t(m).find((r) => matches(r, where)) || null), select),
    findFirst: async ({ where, orderBy, select } = {}) => pick(shape(m, sort(t(m).filter((r) => matches(r, where)), orderBy)[0] || null), select),
    findMany: async ({ where, orderBy, take, select } = {}) =>
      sort(t(m).filter((r) => matches(r, where)), orderBy)
        .slice(0, take || 1e9)
        .map((r) => pick(shape(m, r), select)),
    count: async ({ where } = {}) => t(m).filter((r) => matches(r, where)).length,
    create: async ({ data }) => {
      if (uniqueClash(m, data) || (data.openKey && t(m).some((r) => r.openKey === data.openKey))) throw Object.assign(new Error(`unique ${m}`), { code: "P2002" })
      const row = { id: `${m}_${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...data }
      t(m).push(row)
      return { ...row }
    },
    createMany: async ({ data }) => {
      for (const d of data) t(m).push({ id: `${m}_${++seq}`, createdAt: new Date(), ...d })
      return { count: data.length }
    },
    update: async ({ where, data }) => {
      const row = t(m).find((r) => matches(r, where))
      if (!row) throw Object.assign(new Error(`${m} not found`), { code: "P2025" })
      applyData(row, data)
      return { ...row }
    },
    updateMany: async ({ where, data }) => {
      const rows = t(m).filter((r) => matches(r, where))
      rows.forEach((r) => applyData(r, data))
      return { count: rows.length }
    },
    upsert: async ({ where, create, update }) => {
      const row = t(m).find((r) => matches(r, where))
      if (row) {
        applyData(row, update)
        return { ...row }
      }
      const n = { id: `${m}_${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...create }
      t(m).push(n)
      return { ...n }
    },
    delete: async ({ where }) => {
      const i = t(m).findIndex((r) => matches(r, where))
      if (i < 0) throw Object.assign(new Error("not found"), { code: "P2025" })
      return t(m).splice(i, 1)[0]
    },
    deleteMany: async ({ where } = {}) => {
      const keep = t(m).filter((r) => !matches(r, where))
      const n = t(m).length - keep.length
      tables[m] = keep
      return { count: n }
    },
    aggregate: async ({ where, _sum } = {}) => {
      const rows = t(m).filter((r) => matches(r, where))
      const out = { _sum: {}, _count: { _all: rows.length } }
      for (const k of Object.keys(_sum || {})) out._sum[k] = rows.reduce((a, r) => a + Number(r[k] || 0), 0)
      return out
    },
    groupBy: async ({ by, where, _sum, _count, _min, _max } = {}) => {
      const extremo = (sel, g, lado) => (sel ? Object.fromEntries(Object.keys(sel).map((k) => [k, g.rows.map((r) => r[k]).sort((a, b) => lado * cmp(a, b))[0] ?? null])) : undefined)
      const rows = t(m).filter((r) => matches(r, where))
      const groups = new Map()
      for (const r of rows) {
        const key = JSON.stringify(by.map((b) => r[b]))
        if (!groups.has(key)) groups.set(key, { rows: [], vals: Object.fromEntries(by.map((b) => [b, r[b]])) })
        groups.get(key).rows.push(r)
      }
      return [...groups.values()].map((g) => ({
        ...g.vals,
        _sum: Object.fromEntries(Object.keys(_sum || {}).map((k) => [k, g.rows.reduce((a, r) => a + Number(r[k] || 0), 0)])),
        _min: extremo(_min, g, 1),
        _max: extremo(_max, g, -1),
        _count: _count ? { _all: g.rows.length } : undefined,
      }))
    },
  })
  function applyData(row, data) {
    for (const [k, v] of Object.entries(data || {})) {
      if (isObj(v) && "increment" in v) row[k] = Number(row[k] || 0) + v.increment
      else if (isObj(v) && "push" in v) row[k] = [...(row[k] || []), ...[].concat(v.push)]
      else row[k] = v
    }
    row.updatedAt = new Date()
  }
  const prisma = new Proxy(
    { $transaction: async (fn) => (typeof fn === "function" ? fn(prisma) : Promise.all(fn)), $queryRaw: async () => [] },
    { get: (target, k) => (k in target ? target[k] : typeof k === "string" ? model(k) : undefined) },
  )
  return { prisma, tables, t }
}

/** Contador simples de testes. */
function makeChecker(title) {
  let pass = 0
  let fail = 0
  const check = (name, cond, extra) => {
    if (cond) pass += 1
    else {
      fail += 1
      console.log(`  ✗ ${name}${extra !== undefined ? ` → ${typeof extra === "string" ? extra : JSON.stringify(extra)}` : ""}`)
    }
  }
  const done = () => {
    console.log(`${title}: ${pass} ok / ${fail} falha(s)`)
    if (fail) process.exitCode = 1
  }
  return { check, done }
}

module.exports = { createDb, matches, makeChecker }

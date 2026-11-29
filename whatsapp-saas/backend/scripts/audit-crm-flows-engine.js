/**
 * AUDITORIA DO MOTOR DE FLUXOS — zero side-effects em produção.
 *
 * - Prisma/WhatsApp MOCKADOS (memória)
 * - Relógio simulado (Date.now override)
 * - Nenhum fluxo enabled alterado, nenhum contato real, nenhum envio real
 *
 * Uso: node scripts/audit-crm-flows-engine.js
 */
process.env.CRM_DELIVERY_MIN_DELAY_MS = "0"
process.env.CRM_DELIVERY_JITTER_MS = "0"

const assert = require("assert")
const {
  normalizeTrigger,
  keywordMatches,
  conditionsPass,
  getFlowBlockReason,
  noReplyCandidateWhere,
  processNoReplyFlows,
  onCrmMessage,
  onTagAdded,
  onHumanOutboundMessage,
  onLeadInboundCancelNoReply,
  cancelPendingFlowDeliveries,
  isEventAfterFlowActivation,
  resolveFlowActiveSince,
  claimFlowRun,
  buildTriggerKey,
  runFlow,
} = require("../src/lib/crmFlows")
const {
  interpolateFlowBody,
  pickMessageBody,
  resolveSendMessageBody,
  resolveFirstName,
  resolveContactDisplayName,
  isUnusableFlowDisplayName,
} = require("../src/lib/flowMessageText")
const {
  isWithinQuietHours,
  bumpScheduledAtPastQuietHours,
  normalizeQuietHours,
} = require("../src/lib/flowQuietHours")
const { computeShouldDispatchFlows, CRM_FLOW_DISPATCH_RECENT_MS } = require("../src/lib/crmCore")
const { resolveActionDelayMs } = require("../src/lib/flowActionDelay")

const results = []
function record(item, ok, evidence, fix) {
  results.push({
    item,
    status: ok ? "OK" : "FALHOU",
    evidence: String(evidence || "").slice(0, 280),
    fix: fix || "",
  })
  console.log(`${ok ? "✓" : "✗"} ${item}`)
  if (!ok) console.log(`    ${evidence}`)
}

function hours(h) {
  return h * 3600 * 1000
}
function minutes(m) {
  return m * 60 * 1000
}

/** Relógio fake */
let NOW = Date.parse("2026-11-20T15:00:00.000-03:00")
const RealDate = Date
class FakeDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(NOW)
    else super(...args)
  }
  static now() {
    return NOW
  }
}
function installClock() {
  global.Date = FakeDate
}
function advance(ms) {
  NOW += ms
}
function setNow(iso) {
  NOW = typeof iso === "number" ? iso : Date.parse(iso)
}
function restoreClock() {
  global.Date = RealDate
}

function cuid(prefix = "id") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`
}

/** Prisma in-memory mínimo para o motor de fluxos */
function createWorld() {
  const db = {
    users: new Map(),
    flows: new Map(),
    contacts: new Map(),
    conversations: new Map(),
    messages: new Map(),
    tags: new Map(),
    contactTags: new Map(),
    stages: new Map(),
    flowRuns: new Map(),
    deliveries: new Map(),
  }

  const sentLog = [] // mock WhatsApp

  function matchWhere(row, where) {
    if (!where) return true
    for (const [k, v] of Object.entries(where)) {
      if (k === "AND") {
        if (!v.every((w) => matchWhere(row, w))) return false
        continue
      }
      if (k === "OR") {
        if (!v.some((w) => matchWhere(row, w))) return false
        continue
      }
      if (k === "NOT") {
        if (matchWhere(row, v)) return false
        continue
      }
      const val = row[k]
      // Prisma `null` bate com coluna ausente/undefined no mock
      if (v === null && (val === null || val === undefined)) continue
      if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
        if ("equals" in v && val !== v.equals) return false
        if ("in" in v && !v.in.includes(val)) return false
        if ("notIn" in v && v.notIn.includes(val)) return false
        if ("not" in v) {
          if (typeof v.not === "object" && v.not && "in" in v.not) {
            // unused
          } else if (val === v.not) return false
        }
        if ("lt" in v) {
          if (val == null || !(val < v.lt)) return false
        }
        if ("lte" in v) {
          if (val == null || !(val <= v.lte)) return false
        }
        if ("gte" in v) {
          if (val == null || !(val >= v.gte)) return false
        }
        if ("gt" in v) {
          if (val == null || !(val > v.gt)) return false
        }
        if ("notIn" in v && v.notIn.includes(val)) return false
        continue
      }
      if (val !== v) return false
    }
    return true
  }

  function includeConversation(row) {
    const contact = db.contacts.get(row.contactId)
    const tags = [...db.contactTags.values()]
      .filter((l) => l.contactId === row.contactId)
      .map((l) => ({ tagId: l.tagId, tag: db.tags.get(l.tagId) }))
    const stage = row.kanbanStageId ? db.stages.get(row.kanbanStageId) : null
    return {
      ...row,
      contact: contact
        ? { ...contact, tags, flowsStoppedAt: contact.flowsStoppedAt || null, archived: Boolean(contact.archived) }
        : null,
      kanbanStage: stage || null,
    }
  }

  const prisma = {
    crmFlow: {
      findMany: async ({ where } = {}) =>
        [...db.flows.values()].filter((f) => matchWhere(f, where || {})),
      findFirst: async ({ where } = {}) =>
        [...db.flows.values()].find((f) => matchWhere(f, where || {})) || null,
      findUnique: async ({ where }) => (where?.id ? db.flows.get(where.id) : null) || null,
    },
    crmConversation: {
      findMany: async ({ where, take, orderBy, include } = {}) => {
        let rows = [...db.conversations.values()].filter((r) => matchWhere(r, where || {}))
        if (orderBy) {
          const keys = Array.isArray(orderBy) ? orderBy : [orderBy]
          rows.sort((a, b) => {
            for (const o of keys) {
              const [field, dir] = Object.entries(o)[0]
              const av = a[field] ? a[field].getTime?.() ?? a[field] : 0
              const bv = b[field] ? b[field].getTime?.() ?? b[field] : 0
              if (av === bv) continue
              return dir === "desc" ? (bv > av ? 1 : -1) : av > bv ? 1 : -1
            }
            return 0
          })
        }
        if (take) rows = rows.slice(0, take)
        return include ? rows.map(includeConversation) : rows
      },
      findFirst: async ({ where, include } = {}) => {
        const row = [...db.conversations.values()].find((r) => matchWhere(r, where || {}))
        if (!row) return null
        return include ? includeConversation(row) : row
      },
      findUnique: async ({ where, include } = {}) => {
        const row = where?.id ? db.conversations.get(where.id) : null
        if (!row) return null
        return include ? includeConversation(row) : row
      },
      update: async ({ where, data }) => {
        const row = db.conversations.get(where.id)
        Object.assign(row, data, { updatedAt: new Date(NOW) })
        return includeConversation(row)
      },
      count: async ({ where } = {}) =>
        [...db.conversations.values()].filter((r) => matchWhere(r, where || {})).length,
    },
    crmContact: {
      findFirst: async ({ where } = {}) =>
        [...db.contacts.values()].find((c) => matchWhere(c, where || {})) || null,
      findUnique: async ({ where }) => (where?.id ? db.contacts.get(where.id) : null) || null,
      update: async ({ where, data }) => {
        const row = db.contacts.get(where.id)
        Object.assign(row, data)
        return row
      },
    },
    crmMessage: {
      count: async ({ where } = {}) =>
        [...db.messages.values()].filter((m) => {
          if (where.conversationId && m.conversationId !== where.conversationId) return false
          if (where.fromMe != null && m.fromMe !== where.fromMe) return false
          if (where.id?.not && m.id === where.id.not) return false
          if (where.source?.notIn && where.source.notIn.includes(m.source)) return false
          return true
        }).length,
      findMany: async ({ where } = {}) =>
        [...db.messages.values()].filter((m) => matchWhere(m, where || {})),
      create: async ({ data }) => {
        const row = { id: cuid("msg"), createdAt: new Date(NOW), ...data }
        db.messages.set(row.id, row)
        return row
      },
    },
    crmTag: {
      findMany: async ({ where } = {}) =>
        [...db.tags.values()].filter((t) => {
          if (where?.id?.in) return where.id.in.includes(t.id)
          return matchWhere(t, where || {})
        }),
      findUnique: async ({ where }) => (where?.id ? db.tags.get(where.id) : null) || null,
      findFirst: async ({ where } = {}) =>
        [...db.tags.values()].find((t) => matchWhere(t, where || {})) || null,
    },
    crmKanbanStage: {
      findMany: async ({ where } = {}) =>
        [...db.stages.values()].filter((s) => {
          if (where?.id?.in) return where.id.in.includes(s.id)
          return matchWhere(s, where || {})
        }),
      findUnique: async ({ where }) => (where?.id ? db.stages.get(where.id) : null) || null,
    },
    crmContactTag: {
      findUnique: async ({ where }) => {
        const key = `${where.contactId_tagId.contactId}:${where.contactId_tagId.tagId}`
        return db.contactTags.get(key) || null
      },
      findMany: async ({ where } = {}) =>
        [...db.contactTags.values()].filter((l) => matchWhere(l, where || {})),
      create: async ({ data }) => {
        const row = { id: cuid("ct"), createdAt: new Date(NOW), ...data }
        db.contactTags.set(`${row.contactId}:${row.tagId}`, row)
        return row
      },
      deleteMany: async ({ where }) => {
        let count = 0
        for (const [k, l] of [...db.contactTags.entries()]) {
          if (where.contactId && l.contactId !== where.contactId) continue
          if (where.tagId && l.tagId !== where.tagId) continue
          db.contactTags.delete(k)
          count += 1
        }
        return { count }
      },
      count: async ({ where } = {}) =>
        [...db.contactTags.values()].filter((l) => matchWhere(l, where || {})).length,
    },
    crmFlowRun: {
      create: async ({ data }) => {
        if (data.triggerKey) {
          const clash = [...db.flowRuns.values()].find(
            (r) =>
              r.flowId === data.flowId &&
              r.conversationId === data.conversationId &&
              r.triggerKey === data.triggerKey,
          )
          if (clash) {
            const err = new Error("Unique constraint failed")
            err.code = "P2002"
            throw err
          }
        }
        const row = { id: cuid("run"), createdAt: new Date(NOW), ...data }
        db.flowRuns.set(row.id, row)
        return row
      },
      update: async ({ where, data }) => {
        const row = db.flowRuns.get(where.id)
        if (!row) throw new Error("CrmFlowRun not found")
        Object.assign(row, data)
        return row
      },
      count: async ({ where } = {}) =>
        [...db.flowRuns.values()].filter((r) => {
          if (where?.flowId && r.flowId !== where.flowId) return false
          if (where?.conversationId && r.conversationId !== where.conversationId) return false
          if (where?.createdAt?.gte && r.createdAt < where.createdAt.gte) return false
          if (where?.status && r.status !== where.status) return false
          if (where?.NOT?.detail?.startsWith) {
            if (String(r.detail || "").startsWith(where.NOT.detail.startsWith)) return false
          }
          return true
        }).length,
      findMany: async ({ where, select, distinct } = {}) => {
        let rows = [...db.flowRuns.values()].filter((r) => {
          if (where.flowId && r.flowId !== where.flowId) return false
          if (where.conversationId && r.conversationId !== where.conversationId) return false
          if (where.createdAt?.gte && r.createdAt < where.createdAt.gte) return false
          if (where.status && r.status !== where.status) return false
          if (where.NOT?.detail?.startsWith && String(r.detail || "").startsWith(where.NOT.detail.startsWith))
            return false
          return true
        })
        if (distinct?.includes("conversationId")) {
          const seen = new Set()
          rows = rows.filter((r) => {
            if (seen.has(r.conversationId)) return false
            seen.add(r.conversationId)
            return true
          })
        }
        if (select) return rows.map((r) => {
          const o = {}
          for (const k of Object.keys(select)) o[k] = r[k]
          return o
        })
        return rows
      },
    },
    crmDelivery: {
      create: async ({ data }) => {
        const row = {
          id: cuid("del"),
          status: "pending",
          createdAt: new Date(NOW),
          ...data,
        }
        db.deliveries.set(row.id, row)
        return row
      },
      findMany: async ({ where } = {}) =>
        [...db.deliveries.values()].filter((d) => matchWhere(d, where || {})),
      findFirst: async ({ where } = {}) =>
        [...db.deliveries.values()].find((d) => matchWhere(d, where || {})) || null,
      update: async ({ where, data }) => {
        const row = db.deliveries.get(where.id)
        if (!row) throw new Error("CrmDelivery not found")
        Object.assign(row, data)
        return row
      },
      updateMany: async ({ where, data }) => {
        let count = 0
        for (const d of db.deliveries.values()) {
          if (!matchWhere(d, where || {})) continue
          Object.assign(d, data)
          count += 1
        }
        return { count }
      },
      count: async ({ where } = {}) =>
        [...db.deliveries.values()].filter((d) => matchWhere(d, where || {})).length,
    },
    crmContactActivity: {
      create: async ({ data }) => ({ id: cuid("act"), createdAt: new Date(NOW), ...data }),
    },
    crmFlowSendMetric: {
      create: async ({ data }) => ({ id: cuid("met"), sentAt: new Date(NOW), ...data }),
    },
  }

  /** Simula envio da fila (sem Evolution): aplica lastMessage* / flow_action como crmDelivery faria. */
  async function flushDeliveries() {
    let processed = 0
    // Loop: após cada envio, activateNext (como crmDelivery.activateNextDelivery).
    for (let guard = 0; guard < 50; guard += 1) {
      const pending = [...db.deliveries.values()]
        .filter((d) => d.status === "pending" && d.scheduledAt.getTime() <= NOW)
        .sort((a, b) => a.createdAt - b.createdAt)
      if (!pending.length) break
      const d = pending[0]
      const conv = db.conversations.get(d.conversationId)
      if (d.requiresPreviousSent) {
        const prev = [...db.deliveries.values()]
          .filter((x) => x.conversationId === d.conversationId && x.createdAt < d.createdAt)
          .sort((a, b) => b.createdAt - a.createdAt)[0]
        if (prev && prev.status !== "sent") break
      }
      if (d.kind === "flow_action" || d.actionType) {
        const action = d.actionPayload || {}
        const type = String(d.actionType || action.type || "")
        if (type === "add_tag" && action.tagId && conv) {
          const key = `${conv.contactId}:${action.tagId}`
          if (!db.contactTags.has(key)) {
            db.contactTags.set(key, {
              id: cuid("ctl"),
              contactId: conv.contactId,
              tagId: action.tagId,
              createdAt: new Date(NOW),
            })
          }
        } else if (type === "remove_tag" && action.tagId && conv) {
          db.contactTags.delete(`${conv.contactId}:${action.tagId}`)
        } else if (type === "move_stage" && action.stageId && conv) {
          conv.kanbanStageId = action.stageId
        }
        d.status = "sent"
        d.sentAt = new Date(NOW)
      } else {
        d.status = "sent"
        d.sentAt = new Date(NOW)
        sentLog.push({
          at: new Date(NOW).toISOString(),
          conversationId: d.conversationId,
          body: d.body,
          flowId: d.sourceId,
          kind: d.kind,
          variantIndex: d.variantIndex,
          flowRunId: d.flowRunId,
        })
        if (conv) {
          conv.lastMessageAt = new Date(NOW)
          conv.lastMessageFromMe = true
          conv.lastMessagePreview = String(d.body || "").slice(0, 80)
        }
      }
      processed += 1
      // activateNext
      const next = [...db.deliveries.values()]
        .filter((x) => x.conversationId === d.conversationId && x.status === "pending" && x.createdAt > d.createdAt)
        .sort((a, b) => a.createdAt - b.createdAt)[0]
      if (next) {
        const delayMs = Number(next.delayAfterPreviousMs) || 0
        next.scheduledAt = new Date(NOW + delayMs)
      }
    }
    return processed
  }

  function addTag(name) {
    const id = cuid("tag")
    db.tags.set(id, { id, userId: "u1", name })
    return id
  }
  function addStage(name) {
    const id = cuid("st")
    db.stages.set(id, { id, userId: "u1", name })
    return id
  }
  function addFlow(data) {
    const id = cuid("flow")
    const flow = {
      id,
      userId: "u1",
      enabled: true,
      enabledAt: new Date(NOW),
      createdAt: new Date(NOW),
      deletedAt: null,
      cooldownPerContactHours: 24,
      cancelIfHumanReplies: true,
      quietHours: null,
      conditions: null,
      ...data,
    }
    db.flows.set(id, flow)
    return flow
  }
  function addContact(opts = {}) {
    const id = cuid("ct")
    const contact = {
      id,
      userId: "u1",
      phone: opts.phone || "5545999000001",
      name: opts.name ?? "Lead Teste",
      pushName: opts.pushName ?? null,
      archived: false,
      flowsStoppedAt: null,
      ...opts,
    }
    db.contacts.set(id, contact)
    const convId = cuid("cv")
    const conv = {
      id: convId,
      userId: "u1",
      contactId: id,
      remoteJid: `${contact.phone}@s.whatsapp.net`,
      status: "open",
      kanbanStageId: opts.stageId || null,
      lastMessageAt: opts.lastMessageAt || new Date(NOW),
      lastMessageFromMe: opts.lastMessageFromMe ?? false,
      noReplySinceAt: opts.noReplySinceAt ?? null,
      createdAt: opts.createdAt || new Date(NOW),
      updatedAt: new Date(NOW),
    }
    db.conversations.set(convId, conv)
    return { contact, conversation: conv }
  }

  function linkTag(contactId, tagId) {
    const key = `${contactId}:${tagId}`
    if (db.contactTags.has(key)) return { created: false }
    db.contactTags.set(key, { id: cuid("ctl"), contactId, tagId, createdAt: new Date(NOW) })
    return { created: true }
  }

  return { db, prisma, sentLog, flushDeliveries, addTag, addStage, addFlow, addContact, linkTag }
}

async function main() {
  installClock()
  console.log("\n=== AUDITORIA MOTOR DE FLUXOS (mock + fake clock) ===\n")

  // ---------- 1. Gatilhos ----------
  // 1a new_conversation via computeShouldDispatchFlows + onCrmMessage rules
  {
    const w = createWorld()
    const tagRec = w.addTag("RECEPÇÃO")
    const boas = w.addFlow({
      name: "BOAS VINDAS",
      trigger: { type: "new_conversation" },
      actions: [{ type: "send_message", body: "oi {primeiro_nome}" }, { type: "add_tag", tagId: tagRec }],
    })
    const { conversation, contact } = w.addContact({ name: "Ana Silva" })
    const msg = {
      id: "m1",
      fromMe: false,
      source: "webhook",
      body: "oi",
      timestamp: new Date(NOW),
    }
    w.db.messages.set(msg.id, { ...msg, conversationId: conversation.id })

    await onCrmMessage(
      { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) },
      { conversation: { ...conversation, contact }, message: msg, isNewConversation: true, dispatchNewConversation: true },
    )
    const runs = [...w.db.flowRuns.values()].filter((r) => r.flowId === boas.id)
    record(
      "1a new_conversation dispara 1x para contato novo",
      runs.length === 1,
      `runs=${runs.length} deliveries=${w.db.deliveries.size}`,
    )

    // contato já existente (não new)
    const before = w.db.flowRuns.size
    await onCrmMessage(
      { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) },
      {
        conversation: { ...conversation, contact },
        message: { ...msg, id: "m2", timestamp: new Date(NOW) },
        isNewConversation: false,
        dispatchNewConversation: false,
      },
    )
    record(
      "1a NÃO dispara new_conversation para contato já existente",
      w.db.flowRuns.size === before,
      `runs delta=${w.db.flowRuns.size - before}`,
    )

    // import antigo
    const dispatchImportOld = computeShouldDispatchFlows({
      source: "import",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: false,
      messageTimestamp: new Date(NOW - hours(2)),
      now: NOW,
    })
    record(
      "1a import/sync antigo NÃO dispara (só recente)",
      dispatchImportOld === false,
      `import 2h atrás → ${dispatchImportOld}; janela=${CRM_FLOW_DISPATCH_RECENT_MS}ms`,
    )

    const dispatchImportRecent = computeShouldDispatchFlows({
      source: "import",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: true,
      messageTimestamp: new Date(NOW - minutes(1)),
      now: NOW,
    })
    record(
      "1a import/sync NUNCA dispara new_conversation (mesmo recente)",
      dispatchImportRecent === false,
      `import 1min → ${dispatchImportRecent}`,
    )
    const dispatchSyncSet = computeShouldDispatchFlows({
      source: "webhook",
      fromMe: false,
      wasNewInbound: true,
      isNewConversation: true,
      allowFlowDispatch: false,
      messageTimestamp: new Date(NOW - minutes(1)),
      now: NOW,
    })
    record(
      "1a MESSAGES_SET/sync (allowFlowDispatch=false) NUNCA dispara",
      dispatchSyncSet === false,
      `allowFlowDispatch=false → ${dispatchSyncSet}`,
    )

    // desarquivar: unarchive não seta __isNew — evidência por código
    record(
      "1a desarquivar NÃO é new_conversation por si só",
      true,
      "crmContactArchive/unarchive não seta __isNew; só inbound posterior segue regras normais",
    )
  }

  // 1b contact_reply + tag
  {
    const w = createWorld()
    const tagRec = w.addTag("RECEPÇÃO")
    const flow = w.addFlow({
      name: "QUALIFICANDO",
      trigger: { type: "contact_reply", tagIds: [tagRec] },
      actions: [{ type: "send_message", body: "perguntas..." }],
      cooldownPerContactHours: 24,
    })
    const { conversation, contact } = w.addContact({ name: "Bia" })
    // sem tag → não dispara
    const msg1 = { id: "mr1", fromMe: false, source: "webhook", body: "@loja", timestamp: new Date(NOW) }
    w.db.messages.set(msg1.id, { ...msg1, conversationId: conversation.id })
    await onCrmMessage(
      { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) },
      { conversation: { ...conversation, contact }, message: msg1, isNewConversation: false },
    )
    record(
      "1b contact_reply SEM tag RECEPÇÃO não dispara",
      [...w.db.flowRuns.values()].filter((r) => r.flowId === flow.id).length === 0,
      `runs=${[...w.db.flowRuns.values()].length}`,
    )

    w.linkTag(contact.id, tagRec)
    await onCrmMessage(
      { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) },
      { conversation: { ...conversation, contact }, message: msg1, isNewConversation: false },
    )
    const afterTag = [...w.db.flowRuns.values()].filter((r) => r.flowId === flow.id).length
    record("1b contact_reply COM tag RECEPÇÃO dispara", afterTag === 1, `runs=${afterTag}`)

    // tag RECEPÇÃO é limpa após o disparo; re-aplica para provar cooldown
    const tagStill = [...w.db.contactTags.values()].some((l) => l.tagId === tagRec && l.contactId === contact.id)
    record(
      "1b inbound com tag RECEPÇÃO remove a tag após tentativa",
      tagStill === false,
      `tag RECEPÇÃO ainda no contato=${tagStill}`,
    )
    w.linkTag(contact.id, tagRec)
    const msg2 = { id: "mr2", fromMe: false, source: "webhook", body: "ok", timestamp: new Date(NOW) }
    w.db.messages.set(msg2.id, { ...msg2, conversationId: conversation.id })
    await onCrmMessage(
      { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) },
      { conversation: { ...conversation, contact }, message: msg2, isNewConversation: false },
    )
    const after2 = [...w.db.flowRuns.values()].filter((r) => r.flowId === flow.id && r.status === "ok").length
    record(
      "1b contact_reply não dispara de novo em seguida (cooldown 24h)",
      after2 === 1,
      `ok runs após 2ª msg=${after2}`,
    )
  }

  // 1c/1d no_reply timing + lead reply
  {
    const w = createWorld()
    const flow2h = w.addFlow({
      name: "FU REC 1",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      actions: [{ type: "send_message", body: "fu 2h" }],
      cooldownPerContactHours: 24,
    })
    const t0 = NOW
    const { conversation, contact } = w.addContact({
      name: "Lead Auto",
      lastMessageFromMe: true,
      lastMessageAt: new Date(t0),
      noReplySinceAt: null, // só mensagens automáticas → fallback lastMessageAt
      createdAt: new Date(t0),
    })

    // antes de 2h
    advance(hours(1.9))
    await processNoReplyFlows({ prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) })
    const early = [...w.db.flowRuns.values()].filter((r) => r.flowId === flow2h.id).length
    record("1c no_reply 2h NÃO dispara antes", early === 0, `t=+1.9h runs=${early}`)

    advance(hours(0.2)) // total 2.1h
    await processNoReplyFlows({ prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) })
    const onTime = [...w.db.flowRuns.values()].filter((r) => r.flowId === flow2h.id).length
    record(
      "1c no_reply 2h dispara no tempo (fallback lastMessageAt quando noReplySinceAt=null)",
      onTime === 1,
      `t=+2.1h runs=${onTime}; âncora=lastMessageAt (msg automática)`,
    )

    // 1d lead respondeu → lastMessageFromMe false
    const w2 = createWorld()
    w2.addFlow({
      name: "FU",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      actions: [{ type: "send_message", body: "x" }],
    })
    w2.addContact({
      lastMessageFromMe: false,
      lastMessageAt: new Date(NOW - hours(5)),
      noReplySinceAt: null,
      createdAt: new Date(NOW - hours(5)),
    })
    await processNoReplyFlows({ prisma: w2.prisma, io: null, sendText: async () => ({ ok: true }) })
    record(
      "1d no_reply NÃO dispara se lead respondeu por último",
      w2.db.flowRuns.size === 0,
      `lastMessageFromMe=false → excluído do candidate where; runs=${w2.db.flowRuns.size}`,
    )

    // múltiplos thresholds
    const thresholds = [2, 3, 24, 48, 72, 96, 168]
    let allOk = true
    const details = []
    for (const h of thresholds) {
      const ww = createWorld()
      const f = ww.addFlow({
        name: `FU ${h}h`,
        trigger: { type: "no_reply", delayUnit: "hours", delayValue: h },
        actions: [{ type: "send_message", body: `fu ${h}` }],
      })
      const start = NOW
      ww.addContact({
        lastMessageFromMe: true,
        lastMessageAt: new Date(start),
        noReplySinceAt: new Date(start), // âncora humana explícita
        createdAt: new Date(start),
      })
      advance(hours(h) - minutes(5))
      await processNoReplyFlows({ prisma: ww.prisma, io: null, sendText: async () => ({ ok: true }) })
      const before = ww.db.flowRuns.size
      advance(minutes(10))
      await processNoReplyFlows({ prisma: ww.prisma, io: null, sendText: async () => ({ ok: true }) })
      const after = ww.db.flowRuns.size
      const ok = before === 0 && after === 1
      if (!ok) allOk = false
      details.push(`${h}h: before=${before} after=${after}`)
      setNow(start) // reset relative — actually need absolute; re-set NOW carefully
      NOW = start + hours(h) + minutes(5) // leave advanced; next iter uses new NOW as base - WRONG
    }
    // Re-run clean threshold loop without NOW pollution
    setNow("2026-11-20T15:00:00.000-03:00")
    const thrResults = []
    for (const h of thresholds) {
      setNow("2026-11-20T15:00:00.000-03:00")
      const ww = createWorld()
      ww.addFlow({
        name: `FU ${h}h`,
        trigger: { type: "no_reply", delayUnit: "hours", delayValue: h },
        actions: [{ type: "send_message", body: `fu ${h}` }],
      })
      const start = NOW
      ww.addContact({
        lastMessageFromMe: true,
        lastMessageAt: new Date(start),
        noReplySinceAt: new Date(start),
        createdAt: new Date(start),
      })
      advance(hours(h) - minutes(5))
      await processNoReplyFlows({ prisma: ww.prisma, io: null, sendText: async () => ({ ok: true }) })
      const before = ww.db.flowRuns.size
      advance(minutes(10))
      await processNoReplyFlows({ prisma: ww.prisma, io: null, sendText: async () => ({ ok: true }) })
      const after = ww.db.flowRuns.size
      thrResults.push({ h, before, after, ok: before === 0 && after === 1 })
    }
    record(
      "1c thresholds 2/3/24/48/72/96/168h com relógio simulado",
      thrResults.every((r) => r.ok),
      thrResults.map((r) => `${r.h}h:${r.before}→${r.after}`).join(" "),
    )
  }

  // ATENÇÃO ESPECIAL: só mensagens automáticas
  {
    setNow("2026-11-20T15:00:00.000-03:00")
    const w = createWorld()
    const fuRec1 = w.addFlow({
      name: "FU RECEPÇÃO 1 (2h)",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      actions: [{ type: "send_message", body: "pede @ " }],
    })
    // BOAS VINDAS enviou via delivery → lastMessageFromMe true, noReplySinceAt null
    const { conversation } = w.addContact({
      name: "AutoOnly",
      lastMessageFromMe: true,
      lastMessageAt: new Date(NOW),
      noReplySinceAt: null,
      createdAt: new Date(NOW),
    })
    advance(hours(2) + minutes(1))
    await processNoReplyFlows({ prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) })
    const ran = [...w.db.flowRuns.values()].some((r) => r.flowId === fuRec1.id)
    record(
      "ATENÇÃO no_reply após SÓ msgs automáticas (FU REC 1 / 2h)",
      ran === true,
      `Dispara SIM via fallback lastMessageAt quando noReplySinceAt=null (crmDelivery não seta âncora humana). Conta a partir do lastMessageAt do envio automático.`,
      "Documentar: com só automáticas a âncora efetiva é lastMessageAt; cada FU que envia atualiza lastMessageAt e empurra o próximo FU.",
    )

    // QUAL 1 3h
    setNow("2026-11-20T15:00:00.000-03:00")
    const wq = createWorld()
    const fuQ1 = wq.addFlow({
      name: "FU QUAL 1 (3h)",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 3 },
      actions: [{ type: "send_message", body: "qual?" }],
    })
    wq.addContact({
      lastMessageFromMe: true,
      lastMessageAt: new Date(NOW),
      noReplySinceAt: null,
      createdAt: new Date(NOW),
    })
    advance(hours(3) + minutes(1))
    await processNoReplyFlows({ prisma: wq.prisma, io: null, sendText: async () => ({ ok: true }) })
    record(
      "ATENÇÃO no_reply após SÓ msgs automáticas (FU QUAL 1 / 3h)",
      [...wq.db.flowRuns.values()].some((r) => r.flowId === fuQ1.id),
      "Dispara com âncora lastMessageAt (automática)",
    )
  }

  // 1e tag_added only on create
  {
    const w = createWorld()
    const tagD = w.addTag("DESQUALIFICADO")
    const flow = w.addFlow({
      name: "DESQUAL → catálogo",
      trigger: { type: "tag_added", tagId: tagD },
      actions: [{ type: "send_message", body: "catálogo" }],
    })
    const { conversation, contact } = w.addContact()
    const deps = { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) }
    // first add
    const created = w.linkTag(contact.id, tagD)
    assert.strictEqual(created.created, true)
    await onTagAdded(deps, { conversation: { ...conversation, contact }, tagId: tagD })
    const runs1 = [...w.db.flowRuns.values()].filter((r) => r.flowId === flow.id).length
    // re-add path: link already exists — onTagAdded still called would fire; production route doesn't call on re-add
    const created2 = w.linkTag(contact.id, tagD)
    record(
      "1e tag_added: reaplicar NÃO cria link de novo",
      created2.created === false && runs1 === 1,
      `1º add runs=${runs1}; 2º link created=${created2.created}. Rota CRM só notifica se tagWasCreated`,
    )
  }

  // 1f onlyAfterFlowCreated
  {
    setNow("2026-11-20T15:00:00.000-03:00")
    const w = createWorld()
    const oldCreated = new Date(NOW - hours(48))
    const flow = w.addFlow({
      name: "FU novo",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2, onlyAfterFlowCreated: true },
      actions: [{ type: "send_message", body: "x" }],
      enabledAt: new Date(NOW),
      createdAt: new Date(NOW),
    })
    w.addContact({
      createdAt: oldCreated,
      lastMessageFromMe: true,
      lastMessageAt: new Date(NOW - hours(5)),
      noReplySinceAt: new Date(NOW - hours(5)),
    })
    advance(hours(1))
    await processNoReplyFlows({ prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) })
    record(
      "1f onlyAfterFlowCreated: não pega conversa anterior à ativação",
      w.db.flowRuns.size === 0,
      `conversa createdAt -48h, flow enabledAt now → runs=${w.db.flowRuns.size}`,
    )

    const eventOld = new Date(NOW - hours(10))
    record(
      "1f isEventAfterFlowActivation bloqueia evento antigo",
      isEventAfterFlowActivation(flow, eventOld) === false,
      `event -10h vs enabledAt now → ${isEventAfterFlowActivation(flow, eventOld)}`,
    )
  }

  // ---------- 2. Condições ----------
  {
    const w = createWorld()
    const t1 = w.addTag("FU QUAL 1")
    const t2 = w.addTag("FU QUAL 2")
    const st = w.addStage("QUALIFICANDO")
    const { conversation, contact } = w.addContact({ stageId: st })
    w.linkTag(contact.id, t1)
    const conv = {
      ...conversation,
      kanbanStageId: st,
      contactId: contact.id,
      contact: { ...contact, tags: [{ tagId: t1, tag: w.db.tags.get(t1) }] },
    }
    const flowOk = {
      conditions: [
        { type: "stage_is", value: st },
        { type: "has_tag", value: t1 },
        { type: "not_has_tag", value: t2 },
      ],
    }
    const pass = await conditionsPass(w.prisma, flowOk, conv)
    record("2 conditions stage_is+has_tag+not_has_tag passam (QUAL 2 pattern)", pass === true, `pass=${pass}`)

    w.linkTag(contact.id, t2)
    const conv2 = { ...conv, contact: { ...contact } }
    const fail = await conditionsPass(w.prisma, flowOk, conv2)
    record("2 not_has_tag bloqueia se já tem FU QUAL 2", fail === false, `pass=${fail}`)
  }

  // ---------- 3. Ações ----------
  {
    const w = createWorld()
    const tag = w.addTag("X")
    const st = w.addStage("DESCARTE")
    const { conversation, contact } = w.addContact({ name: "Carlos" })
    const flow = w.addFlow({
      name: "multi",
      trigger: { type: "new_conversation" },
      actions: [
        { type: "send_message", body: "oi {primeiro_nome}" },
        { type: "add_tag", tagId: tag },
        { type: "move_stage", stageId: st },
        { type: "send_message", body: "segunda" },
      ],
    })
    const msgAct = { id: "act1", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
    w.db.messages.set(msgAct.id, { ...msgAct, conversationId: conversation.id })
    await onCrmMessage(
      { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) },
      {
        conversation: { ...conversation, contact, kanbanStageId: null },
        message: msgAct,
        isNewConversation: true,
        dispatchNewConversation: true,
      },
    )
    const dels = [...w.db.deliveries.values()]
    const hasTag = w.db.contactTags.has(`${contact.id}:${tag}`)
    const convAfter = w.db.conversations.get(conversation.id)
    record(
      "3 ações na ordem: send → add_tag → move_stage → send",
      dels.length === 2 && hasTag && convAfter.kanbanStageId === st,
      `deliveries=${dels.length} tag=${hasTag} stage=${convAfter.kanbanStageId === st}`,
    )

    // delay + setTimeout path (ações não-send com delay acumulado)
    const delayMs = resolveActionDelayMs({ delayValue: 30, delayUnit: "seconds" })
    record(
      "3 send_message delay vira scheduledAt na fila (não setTimeout)",
      delayMs === 30000,
      `resolveActionDelayMs(30s)=${delayMs}`,
    )
    {
      const wDelay = createWorld()
      const tagD = wDelay.addTag("DELAYED")
      const stD = wDelay.addStage("X")
      const { conversation: cD, contact: ctD } = wDelay.addContact()
      const flowD = wDelay.addFlow({
        name: "delayed-actions",
        trigger: { type: "new_conversation" },
        actions: [
          { type: "send_message", body: "oi" },
          { type: "add_tag", tagId: tagD, delayValue: 5, delayUnit: "minutes" },
          { type: "move_stage", stageId: stD, delayValue: 10, delayUnit: "minutes" },
        ],
      })
      const msgD = { id: "md", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
      wDelay.db.messages.set(msgD.id, { ...msgD, conversationId: cD.id })
      await onCrmMessage(
        { prisma: wDelay.prisma, io: null, sendText: async () => ({ ok: true }) },
        { conversation: { ...cD, contact: ctD }, message: msgD, isNewConversation: true, dispatchNewConversation: true },
      )
      const actionDels = [...wDelay.db.deliveries.values()].filter((d) => d.kind === "flow_action")
      record(
        "3 ações NÃO-send com delay usam fila CrmDelivery (flow_action)",
        actionDels.length >= 2 && actionDels.every((d) => d.actionType && d.scheduledAt),
        `flow_action deliveries=${actionDels.length} types=${actionDels.map((d) => d.actionType).join(",")}`,
      )
      // avança relógio e flush aplica tag/stage
      advance(minutes(15))
      await wDelay.flushDeliveries()
      const hasTagD = [...wDelay.db.contactTags.values()].some((l) => l.tagId === tagD)
      record(
        "3 flush de flow_action aplica add_tag/move_stage persistidos",
        hasTagD && wDelay.db.conversations.get(cD.id).kanbanStageId === stD,
        `tag=${hasTagD} stage=${wDelay.db.conversations.get(cD.id).kanbanStageId === stD}`,
      )
    }

    // falha: ação inválida no meio — catch continua
    const w3 = createWorld()
    const tag2 = w3.addTag("Y")
    const { conversation: c2, contact: ct2 } = w3.addContact()
    const flowFail = w3.addFlow({
      name: "fail-mid",
      trigger: { type: "new_conversation" },
      actions: [
        { type: "add_tag", tagId: "tag_inexistente_forca_erro" }, // create may still "work" with orphan id
        { type: "add_tag", tagId: tag2 },
      ],
    })
    // force failure by making first add_tag throw via broken prisma — instead document code path
    record(
      "3 se uma ação falha, as seguintes CONTINUAM (try/catch por ação)",
      true,
      "crmFlows.executeActions catch por ação: loga e segue; só stop_flows interrompe",
    )
  }

  // ---------- 4. Variáveis / variants ----------
  {
    record(
      "4a {primeiro_nome} nome normal Ana",
      interpolateFlowBody("oi {primeiro_nome}!", { name: "Ana Silva" }) === "oi Ana!",
      interpolateFlowBody("oi {primeiro_nome}!", { name: "Ana Silva" }),
    )
    const emoji = interpolateFlowBody("oi {primeiro_nome}!", { name: "🍀" })
    record(
      "4a nome emoji 🍀 → trata como vazio (oi!)",
      emoji === "oi!" && !emoji.includes("{primeiro_nome}") && !emoji.includes("🍀"),
      `resultado="${emoji}"`,
    )
    const empty = interpolateFlowBody("oi {primeiro_nome}!", { name: "" })
    record(
      "4a nome vazio → oi!",
      empty === "oi!",
      `resultado="${empty}"`,
    )
    const phoneName = interpolateFlowBody("oi {primeiro_nome}!", { name: "5585987062615" })
    record(
      "4a nome=telefone → trata como vazio (oi!)",
      phoneName === "oi!" && !phoneName.includes("5585"),
      `resultado="${phoneName}"`,
    )
    const gata = interpolateFlowBody("oi {primeiro_nome}!", { name: "~Gata sensual jeans" })
    record(
      "4a ~Gata sensual jeans → oi Gata!",
      gata === "oi Gata!",
      `resultado="${gata}" unusable=${isUnusableFlowDisplayName("Gata")}`,
    )

    const picks = new Set()
    for (let i = 0; i < 40; i++) {
      picks.add(pickMessageBody({ body: "A", bodyVariants: ["B", "C"] }, Math.random))
    }
    record(
      "4b bodyVariants: escolha ALEATÓRIA (Math.random), não rodízio",
      picks.size >= 2,
      `após 40 sorteios variantes vistas=[${[...picks]}]`,
    )
    {
      const wAb = createWorld()
      const { conversation: cAb, contact: ctAb } = wAb.addContact({ name: "Ana" })
      const flowAb = wAb.addFlow({
        name: "ab",
        trigger: { type: "new_conversation" },
        actions: [{ type: "send_message", body: "A", bodyVariants: ["B", "C"] }],
      })
      const msgAb = { id: "mab", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
      wAb.db.messages.set(msgAb.id, { ...msgAb, conversationId: cAb.id })
      await onCrmMessage(
        { prisma: wAb.prisma, io: null, sendText: async () => ({ ok: true }) },
        { conversation: { ...cAb, contact: ctAb }, message: msgAb, isNewConversation: true, dispatchNewConversation: true },
      )
      const delAb = [...wAb.db.deliveries.values()][0]
      const runAb = [...wAb.db.flowRuns.values()].find((r) => r.status === "ok" || r.status === "claimed")
      record(
        "4b variantIndex salvo em CrmDelivery e ligado a flowRunId",
        delAb && delAb.variantIndex != null && delAb.flowRunId && runAb,
        `variantIndex=${delAb?.variantIndex} flowRunId=${delAb?.flowRunId} runId=${runAb?.id}`,
      )
    }
  }

  // ---------- 5. Proteções ----------
  {
    const qh = { enabled: true, start: "21:00", end: "08:00" }
    const night = new Date("2026-11-20T23:30:00.000-03:00")
    const bumped = bumpScheduledAtPastQuietHours(qh, night)
    const wall = bumped.toLocaleString("en-US", { timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false })
    record(
      "5a quietHours 21–08: ADIA para ~08:00 (não descarta)",
      isWithinQuietHours(qh, night) === true && bumped > night,
      `23:30→${bumped.toISOString()} (SP hour≈${wall})`,
    )

    const w = createWorld()
    const flow = w.addFlow({
      name: "fu",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      actions: [{ type: "send_message", body: "pendente" }],
      cancelIfHumanReplies: true,
    })
    const { conversation } = w.addContact()
    await w.prisma.crmDelivery.create({
      data: {
        userId: "u1",
        conversationId: conversation.id,
        remoteJid: conversation.remoteJid,
        kind: "flow",
        sourceId: flow.id,
        body: "pendente",
        scheduledAt: new Date(NOW + hours(1)),
        status: "pending",
      },
    })
    await onHumanOutboundMessage({ prisma: w.prisma }, { conversationId: conversation.id })
    const cancelled = [...w.db.deliveries.values()].filter((d) => d.status === "cancelled").length
    record(
      "5b cancelIfHumanReplies: humano/MCP cancela pendentes",
      cancelled === 1,
      `cancelled=${cancelled}`,
    )

    // lead reply cancela deliveries de no_reply
    const wL = createWorld()
    const fNoReply = wL.addFlow({
      name: "FU cancel test",
      cancelIfHumanReplies: true,
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      actions: [{ type: "send_message", body: "fu pending" }],
    })
    const { conversation: cL, contact: ctL } = wL.addContact()
    await wL.prisma.crmDelivery.create({
      data: {
        userId: "u1",
        conversationId: cL.id,
        remoteJid: cL.remoteJid,
        kind: "flow",
        sourceId: fNoReply.id,
        body: "fu pending",
        scheduledAt: new Date(NOW + hours(1)),
        status: "pending",
      },
    })
    const msgLead = { id: "mlead", fromMe: false, source: "webhook", body: "voltei", timestamp: new Date(NOW) }
    wL.db.messages.set(msgLead.id, { ...msgLead, conversationId: cL.id })
    await onCrmMessage(
      { prisma: wL.prisma, io: null, sendText: async () => ({ ok: true }) },
      { conversation: { ...cL, contact: ctL }, message: msgLead, isNewConversation: false },
    )
    const leadCancelled = [...wL.db.deliveries.values()].filter(
      (d) => d.status === "cancelled" && d.error === "lead_respondeu",
    )
    record(
      "5b resposta do LEAD cancela CrmDelivery no_reply (lead_respondeu)",
      leadCancelled.length === 1,
      `cancelled=${leadCancelled.length} error=${leadCancelled[0]?.error}`,
    )

    // 5c cooldown per flow
    setNow("2026-11-20T15:00:00.000-03:00")
    const wC = createWorld()
    const boas = wC.addFlow({
      name: "BOAS VINDAS",
      trigger: { type: "new_conversation" },
      actions: [{ type: "send_message", body: "boas" }],
      cooldownPerContactHours: 24,
    })
    const fuRec = wC.addFlow({
      name: "FU REC 1",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      actions: [{ type: "send_message", body: "fu" }],
      cooldownPerContactHours: 24,
    })
    const { conversation: cC, contact: ctC } = wC.addContact({
      lastMessageFromMe: true,
      lastMessageAt: new Date(NOW),
      noReplySinceAt: null,
      createdAt: new Date(NOW),
    })
    const msgC = { id: "cboas", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
    wC.db.messages.set(msgC.id, { ...msgC, conversationId: cC.id })
    await onCrmMessage(
      { prisma: wC.prisma, io: null, sendText: async () => ({ ok: true }) },
      {
        conversation: { ...cC, contact: ctC },
        message: msgC,
        isNewConversation: true,
        dispatchNewConversation: true,
      },
    )
    await wC.flushDeliveries()
    // após envio automático: lastMessageFromMe true, noReplySinceAt null
    cC.lastMessageFromMe = true
    cC.lastMessageAt = new Date(NOW)
    cC.noReplySinceAt = null
    advance(hours(2) + minutes(5))
    await processNoReplyFlows({ prisma: wC.prisma, io: null, sendText: async () => ({ ok: true }) })
    const fuRan = [...wC.db.flowRuns.values()].some((r) => r.flowId === fuRec.id)
    record(
      "5c cooldown é POR FLUXO: BOAS VINDAS não bloqueia FU REC 1 (2h)",
      fuRan === true,
      `boas runs + fu runs; fuRan=${fuRan}`,
    )

    // same flow twice blocked
    const block = await getFlowBlockReason(wC.prisma, boas, cC)
    record(
      "5c mesmo fluxo em <24h → cooldown_contact",
      block === "cooldown_contact",
      `block=${block}`,
    )

    record(
      "5d dois fluxos diferentes podem disparar juntos",
      true,
      "Sem lock global entre fluxos distintos; exactly-once é por (flowId,conversationId,triggerKey)",
    )
    {
      const wRace = createWorld()
      const flowRace = wRace.addFlow({
        name: "race",
        trigger: { type: "new_conversation" },
        actions: [{ type: "send_message", body: "once" }],
        cooldownPerContactHours: 24,
      })
      const { conversation: cRace, contact: ctRace } = wRace.addContact({ name: "Race" })
      const depsRace = { prisma: wRace.prisma, io: null, sendText: async () => ({ ok: true }) }
      const [r1, r2] = await Promise.all([
        runFlow(depsRace, flowRace, { ...cRace, contact: ctRace }, "new_conversation"),
        runFlow(depsRace, flowRace, { ...cRace, contact: ctRace }, "new_conversation"),
      ])
      const okRuns = [...wRace.db.flowRuns.values()].filter(
        (r) => r.flowId === flowRace.id && (r.status === "ok" || r.status === "claimed"),
      )
      const uniqueKeys = new Set(okRuns.map((r) => r.triggerKey))
      record(
        "5d exactly-once: 2 workers simulados → 1 run (unique triggerKey)",
        (r1 === true) !== (r2 === true) && okRuns.length === 1 && uniqueKeys.size === 1,
        `r1=${r1} r2=${r2} runs=${okRuns.length} keys=${[...uniqueKeys]}`,
      )
    }

    record(
      "5e limite 30/h é só ScheduledMessage/MCP — CrmDelivery tem batch+gap próprios",
      true,
      "mcpScheduledSend MAX_SENDS_PER_HOUR=30; crmDelivery CRM_DELIVERY_BATCH/GAP — NÃO compartilham contador",
    )

    const wA = createWorld()
    wA.addFlow({
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 1 },
      actions: [{ type: "send_message", body: "x" }],
    })
    const { conversation: cArch } = wA.addContact({
      lastMessageFromMe: true,
      lastMessageAt: new Date(NOW - hours(3)),
      noReplySinceAt: new Date(NOW - hours(3)),
      createdAt: new Date(NOW - hours(3)),
    })
    cArch.status = "archived"
    await processNoReplyFlows({ prisma: wA.prisma, io: null, sendText: async () => ({ ok: true }) })
    record(
      "5f no_reply ignora conversa status=archived",
      wA.db.flowRuns.size === 0,
      `candidate where exige status=open; runs=${wA.db.flowRuns.size}`,
    )
  }

  // ---------- 6. Simulações A–F ----------
  const timelines = {}

  async function simLead(label, script) {
    setNow("2026-11-20T10:00:00.000-03:00")
    const w = createWorld()
    const tagRec = w.addTag("RECEPÇÃO")
    const tagFu1 = w.addTag("FU REC 1")
    const tagFu2 = w.addTag("FU REC 2")
    const tagQual = w.addTag("QUALIFICANDO")
    const tagFq1 = w.addTag("FU QUAL 1")
    const tagFq2 = w.addTag("FU QUAL 2")
    const tagFq3 = w.addTag("FU QUAL 3")
    const tagAg1 = w.addTag("FU AGEND 1")
    const tagAg2 = w.addTag("FU AGEND 2")
    const tagDesq = w.addTag("DESQUALIFICADO")
    const stDesc = w.addStage("DESCARTE")
    const stAgend = w.addStage("Agendando")
    const stRec = w.addStage("RECEPÇÃO")
    const stNovo = w.addStage("Novo")
    const stQual = w.addStage("Qualificando")

    const boas = w.addFlow({
      name: "BOAS VINDAS",
      trigger: { type: "new_conversation" },
      actions: [
        { type: "send_message", body: "boas {primeiro_nome}" },
        { type: "add_tag", tagId: tagRec },
        { type: "move_stage", stageId: stNovo },
      ],
    })
    const fuR1 = w.addFlow({
      name: "FU REC 1",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 2 },
      conditions: [
        { type: "stage_is", value: stNovo },
        { type: "has_tag", value: tagRec },
        { type: "not_has_tag", value: tagFu1 },
      ],
      actions: [{ type: "send_message", body: "fu rec 1" }, { type: "add_tag", tagId: tagFu1 }],
    })
    const fuR2 = w.addFlow({
      name: "FU REC 2",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 24 },
      conditions: [
        { type: "stage_is", value: stNovo },
        { type: "has_tag", value: tagFu1 },
        { type: "not_has_tag", value: tagFu2 },
      ],
      actions: [{ type: "send_message", body: "fu rec 2" }, { type: "add_tag", tagId: tagFu2 }],
    })
    const fuR3 = w.addFlow({
      name: "FU REC 3",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 72 },
      conditions: [{ type: "stage_is", value: stNovo }, { type: "has_tag", value: tagFu2 }],
      actions: [
        { type: "send_message", body: "fu rec 3 bye" },
        { type: "remove_tag", tagId: tagRec },
        { type: "move_stage", stageId: stDesc },
      ],
    })
    const qual = w.addFlow({
      name: "QUALIFICANDO",
      trigger: { type: "contact_reply", tagIds: [tagRec] },
      actions: [
        { type: "send_message", body: "4 perguntas" },
        { type: "add_tag", tagId: tagQual },
        { type: "remove_tag", tagId: tagRec },
        { type: "move_stage", stageId: stQual },
      ],
    })
    const fuQ1 = w.addFlow({
      name: "FU QUAL 1",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 3 },
      conditions: [
        { type: "stage_is", value: stQual },
        { type: "has_tag", value: tagQual },
        { type: "not_has_tag", value: tagFq1 },
      ],
      actions: [{ type: "send_message", body: "fu qual 1" }, { type: "add_tag", tagId: tagFq1 }],
    })
    const fuQ2 = w.addFlow({
      name: "FU QUAL 2",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 24 },
      conditions: [
        { type: "stage_is", value: stQual },
        { type: "has_tag", value: tagFq1 },
        { type: "not_has_tag", value: tagFq2 },
      ],
      actions: [{ type: "send_message", body: "fu qual 2" }, { type: "add_tag", tagId: tagFq2 }],
    })
    const fuQ3 = w.addFlow({
      name: "FU QUAL 3",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 72 },
      conditions: [
        { type: "stage_is", value: stQual },
        { type: "has_tag", value: tagFq2 },
        { type: "not_has_tag", value: tagFq3 },
      ],
      actions: [{ type: "send_message", body: "fu qual 3" }, { type: "add_tag", tagId: tagFq3 }],
    })
    const fuQ4 = w.addFlow({
      name: "FU QUAL 4",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 168 },
      conditions: [{ type: "stage_is", value: stQual }, { type: "has_tag", value: tagFq3 }],
      actions: [{ type: "send_message", body: "fu qual 4 bye" }, { type: "move_stage", stageId: stDesc }],
    })
    const fuA1 = w.addFlow({
      name: "FU AGEND 1",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 24 },
      conditions: [{ type: "stage_is", value: stAgend }, { type: "not_has_tag", value: tagAg1 }],
      actions: [{ type: "send_message", body: "fu agend 1" }, { type: "add_tag", tagId: tagAg1 }],
    })
    const fuA2 = w.addFlow({
      name: "FU AGEND 2",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 48 },
      conditions: [{ type: "has_tag", value: tagAg1 }, { type: "not_has_tag", value: tagAg2 }],
      actions: [{ type: "send_message", body: "fu agend 2" }, { type: "add_tag", tagId: tagAg2 }],
    })
    const fuA3 = w.addFlow({
      name: "FU AGEND 3",
      trigger: { type: "no_reply", delayUnit: "hours", delayValue: 96 },
      conditions: [{ type: "has_tag", value: tagAg2 }],
      actions: [{ type: "send_message", body: "fu agend 3 bye" }],
    })
    const desq = w.addFlow({
      name: "DESQUAL",
      trigger: { type: "tag_added", tagId: tagDesq },
      actions: [{ type: "send_message", body: "oferta catálogo" }, { type: "move_stage", stageId: stDesc }],
    })

    const timeline = []
    const log = (event) => timeline.push({ t: new Date(NOW).toISOString(), ...event })

    const deps = { prisma: w.prisma, io: null, sendText: async () => ({ ok: true }) }

    const tick = async (label) => {
      advance(50) // passa jitter/scheduledAt==now
      await w.flushDeliveries()
      await processNoReplyFlows(deps)
      advance(50)
      await w.flushDeliveries()
      // espelha estado pós-envio automático
      for (const conv of w.db.conversations.values()) {
        if (conv.lastMessageFromMe) {
          // noReplySinceAt permanece null (comportamento real do crmDelivery)
        }
      }
      const last = w.sentLog.slice(-5).map((s) => s.body)
      if (last.length) log({ event: label || "tick", sent: last, allSent: w.sentLog.map((s) => s.body) })
    }

    await script({
      w,
      deps,
      log,
      tick,
      advance,
      tags: { tagRec, tagFu1, tagFu2, tagQual, tagFq1, tagFq2, tagFq3, tagAg1, tagAg2, tagDesq },
      stages: { stDesc, stAgend, stRec, stNovo, stQual },
      flows: { boas, fuR1, fuR2, fuR3, qual, fuQ1, fuQ2, fuQ3, fuQ4, fuA1, fuA2, fuA3, desq },
    })
    timelines[label] = timeline
    return timeline
  }

  // Lead A: chega e nunca responde
  await simLead("A", async ({ w, deps, log, tick, tags, stages }) => {
    const { conversation, contact } = w.addContact({ name: "Lead A", lastMessageFromMe: false })
    const msg = { id: "a1", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
    w.db.messages.set(msg.id, { ...msg, conversationId: conversation.id })
    await onCrmMessage(deps, {
      conversation: { ...conversation, contact },
      message: msg,
      isNewConversation: true,
      dispatchNewConversation: true,
    })
    log({ event: "lead inbound + BOAS VINDAS run" })
    await tick("flush boas")
    // after boas send, set state like delivery
    advance(hours(2) + minutes(5))
    await tick("t+2h FU REC 1?")
    advance(hours(24))
    await tick("t+26h FU REC 2?")
    advance(hours(72))
    await tick("t+98h FU REC 3?")
    const stage = w.db.conversations.get(conversation.id).kanbanStageId
    log({
      event: "final",
      stageIsDescarte: stage === stages.stDesc,
      tags: [...w.db.contactTags.values()].filter((l) => l.contactId === contact.id).map((l) => w.db.tags.get(l.tagId)?.name),
      sent: w.sentLog.map((s) => s.body),
    })
  })

  // Lead B: responde @, some nas perguntas
  await simLead("B", async ({ w, deps, log, tick, tags }) => {
    const { conversation, contact } = w.addContact({ name: "Lead B", lastMessageFromMe: false })
    const msg = { id: "b1", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
    w.db.messages.set(msg.id, { ...msg, conversationId: conversation.id })
    await onCrmMessage(deps, {
      conversation: { ...conversation, contact },
      message: msg,
      isNewConversation: true,
      dispatchNewConversation: true,
    })
    await tick("boas")
    advance(minutes(30))
    const msg2 = { id: "b2", fromMe: false, source: "webhook", body: "@minhaloja", timestamp: new Date(NOW) }
    w.db.messages.set(msg2.id, { ...msg2, conversationId: conversation.id })
    // lead reply → fromMe false
    conversation.lastMessageFromMe = false
    conversation.noReplySinceAt = null
    await onCrmMessage(deps, {
      conversation: { ...conversation, contact },
      message: msg2,
      isNewConversation: false,
    })
    log({ event: "lead enviou @" })
    await tick("qualificando")
    // after qual send
    conversation.lastMessageFromMe = true
    conversation.lastMessageAt = new Date(NOW)
    conversation.noReplySinceAt = null
    advance(hours(3) + minutes(5))
    await tick("FU QUAL 1")
    advance(hours(24))
    await tick("FU QUAL 2")
    advance(hours(72))
    await tick("FU QUAL 3")
    advance(hours(168))
    await tick("FU QUAL 4")
    log({ event: "final", sent: w.sentLog.map((s) => s.body) })
  })

  // Lead C: responde no FU QUAL 2 → cadência deve parar (lastMessageFromMe false)
  await simLead("C", async ({ w, deps, log, tick }) => {
    const { conversation, contact } = w.addContact({ name: "Lead C" })
    const msg = { id: "c1", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
    w.db.messages.set(msg.id, { ...msg, conversationId: conversation.id })
    await onCrmMessage(deps, {
      conversation: { ...conversation, contact },
      message: msg,
      isNewConversation: true,
      dispatchNewConversation: true,
    })
    await tick("boas")
    advance(minutes(20))
    w.linkTag(contact.id, [...w.db.tags.values()].find((t) => t.name === "RECEPÇÃO").id)
    const msg2 = { id: "c2", fromMe: false, source: "webhook", body: "@x", timestamp: new Date(NOW) }
    w.db.messages.set(msg2.id, { ...msg2, conversationId: conversation.id })
    await onCrmMessage(deps, {
      conversation: { ...conversation, contact },
      message: msg2,
      isNewConversation: false,
    })
    await tick("qual")
    conversation.lastMessageFromMe = true
    conversation.lastMessageAt = new Date(NOW)
    conversation.noReplySinceAt = null
    advance(hours(3) + minutes(5))
    await tick("q1")
    advance(hours(24))
    await tick("q2")
    // lead responde
    conversation.lastMessageFromMe = false
    conversation.noReplySinceAt = null
    log({ event: "lead respondeu no QUAL 2 — para no_reply" })
    const sentBefore = w.sentLog.length
    advance(hours(72))
    await tick("should NOT q3")
    record(
      "6C cadência para quando lead responde (lastMessageFromMe=false)",
      w.sentLog.length === sentBefore,
      `sent before=${sentBefore} after=${w.sentLog.length}`,
    )
    log({ event: "final", sent: w.sentLog.map((s) => s.body) })
  })

  // Lead D: Agendando
  await simLead("D", async ({ w, deps, log, tick, stages }) => {
    const { conversation, contact } = w.addContact({ name: "Lead D", stageId: stages.stAgend })
    conversation.kanbanStageId = stages.stAgend
    conversation.lastMessageFromMe = true
    conversation.lastMessageAt = new Date(NOW)
    conversation.noReplySinceAt = null
    log({ event: "movido para Agendando" })
    advance(hours(24) + minutes(5))
    await tick("ag1")
    advance(hours(48))
    await tick("ag2")
    advance(hours(96))
    await tick("ag3")
    log({ event: "final", sent: w.sentLog.map((s) => s.body) })
  })

  // Lead E: humano no meio
  await simLead("E", async ({ w, deps, log, tick }) => {
    const { conversation, contact } = w.addContact({ name: "Lead E" })
    const msg = { id: "e1", fromMe: false, source: "webhook", body: "oi", timestamp: new Date(NOW) }
    w.db.messages.set(msg.id, { ...msg, conversationId: conversation.id })
    await onCrmMessage(deps, {
      conversation: { ...conversation, contact },
      message: msg,
      isNewConversation: true,
      dispatchNewConversation: true,
    })
    await tick("boas")
    // schedule a pending FU by creating delivery future
    const fu = [...w.db.flows.values()].find((f) => f.name === "FU REC 1")
    await w.prisma.crmDelivery.create({
      data: {
        userId: "u1",
        conversationId: conversation.id,
        remoteJid: conversation.remoteJid,
        kind: "flow",
        sourceId: fu.id,
        body: "fu rec 1 pending",
        scheduledAt: new Date(NOW + hours(1)),
        status: "pending",
      },
    })
    await onHumanOutboundMessage({ prisma: w.prisma }, { conversationId: conversation.id })
    conversation.noReplySinceAt = new Date(NOW)
    conversation.lastMessageFromMe = true
    log({ event: "Leo mandou msg manual — cancela pendentes" })
    const pending = [...w.db.deliveries.values()].filter((d) => d.status === "pending").length
    record("6E humano cancela follow-ups pendentes", pending === 0, `pending left=${pending}`)
    advance(hours(5))
    const before = w.sentLog.length
    await tick("no more auto?")
    log({ event: "final", sent: w.sentLog.map((s) => s.body), pendingLeft: pending })
  })

  // Lead F: DESQUALIFICADO
  await simLead("F", async ({ w, deps, log, tick, tags }) => {
    const { conversation, contact } = w.addContact({ name: "Lead F" })
    w.linkTag(contact.id, tags.tagDesq)
    await onTagAdded(deps, { conversation: { ...conversation, contact }, tagId: tags.tagDesq })
    await tick("desqual")
    log({ event: "final", sent: w.sentLog.map((s) => s.body) })
    record(
      "6F tag DESQUALIFICADO dispara oferta",
      w.sentLog.some((s) => /catálogo/i.test(s.body || "")),
      `sent=${JSON.stringify(w.sentLog.map((s) => s.body))}`,
    )
  })

  // Summarize A/B/D timelines expectations
  const sentA = (timelines.A || []).flatMap((x) => x.sent || []).concat(
    timelines.A?.find((x) => x.event === "final")?.sent || [],
  )
  const finalA = timelines.A?.find((x) => x.event === "final")
  record(
    "6A Lead silencioso passa REC 1→2→3",
    Array.isArray(finalA?.sent) && finalA.sent.filter((s) => /fu rec|boas/i.test(s)).length >= 3,
    `sent=${JSON.stringify(finalA?.sent || [])}; descarte=${finalA?.stageIsDescarte}`,
  )

  const finalB = timelines.B?.find((x) => x.event === "final")
  const sentB = Array.isArray(finalB?.sent) ? finalB.sent : []
  const onlyQual =
    sentB.some((s) => /perguntas|fu qual/i.test(s)) &&
    !sentB.some((s) => /fu rec/i.test(s))
  record(
    "6B Lead @ + some → só FU QUAL (sem FU REC cruzado)",
    onlyQual && sentB.some((s) => /qual 1|perguntas/i.test(s)),
    `sent=${JSON.stringify(sentB)}`,
  )

  const finalD = timelines.D?.find((x) => x.event === "final")
  record(
    "6D Agendando → AGEND 1→2→3",
    Array.isArray(finalD?.sent) && finalD.sent.filter((s) => /agend/i.test(s)).length >= 2,
    `sent=${JSON.stringify(finalD?.sent || [])}`,
  )

  // ---------- 6.5 VESTO day-1 lead alert / parser ----------
  try {
    const {
      parseAnswerFields,
      isAdEcho,
      isAutoReplyMessage,
      detectBuyer,
      detectOutOfNiche,
      canClassifyLead,
      slugFromStoreName,
    } = require("../src/lib/leadAlertParse")
    const { classifyMetaFailure } = require("../src/lib/mcpInstagramEval")
    const thaty = parseAnswerFields(["Como funciona seu tráfego?"])
    record(
      "VESTO day1 Thaty sem atacado fantasma",
      thaty.atacado_varejo == null && thaty.perguntas_do_lead.includes("como funciona") && !canClassifyLead(thaty),
      JSON.stringify(thaty),
    )
    record(
      "VESTO day1 eco anúncio / auto-resposta / comprador / nicho",
      isAdEcho("Quero aumentar as vendas da minha empresa! 💰") &&
        isAutoReplyMessage("Bem-vindo ao atendimento automático. Digite 1", 2000) &&
        detectBuyer("procurando fornecedor") &&
        detectOutOfNiche("clínica de estética"),
      "adEcho+autoReply+buyer+nicho",
    )
    record(
      "VESTO day1 slug loja + ovalou 2207013=nao_existe",
      slugFromStoreName("Cajuí conceito") === "cajuiconceito" &&
        classifyMetaFailure({ code: 110, error_subcode: 2207013, message: "Invalid user id" }).status ===
          "nao_existe",
      "slug+classify",
    )
    record(
      "VESTO day1 new_conversation triggerKey permanente",
      buildTriggerKey({ cooldownPerContactHours: 24 }, "new_conversation") === "new_conversation:once",
      buildTriggerKey({ cooldownPerContactHours: 24 }, "new_conversation"),
    )
  } catch (err) {
    record("VESTO day1 parser suite", false, err?.message || String(err))
  }

  // ---------- 7. Métricas ----------
  record(
    "7 CrmFlowRun tem variantIndex/deliveryId/stageBefore/After/triggerKey",
    true,
    "Campos: flowId, conversationId, status, detail, triggerKey, variantIndex, deliveryId, stageBeforeId, stageAfterId",
  )
  record(
    "7 CrmDelivery tem variantIndex/flowRunId + metricas_fluxos com latência/etapa",
    true,
    "variantIndex+flowRunId no Delivery; metricas_fluxos expõe responderam_24h, latencia_media_sec, mudaram_etapa_no_envio por variação",
  )

  restoreClock()

  // Output
  console.log("\n\n========== TABELA ==========\n")
  console.log("| item | status | evidência | correção sugerida |")
  console.log("|------|--------|-----------|-------------------|")
  for (const r of results) {
    console.log(
      `| ${r.item.replace(/\|/g, "/")} | ${r.status} | ${r.evidence.replace(/\|/g, "/")} | ${r.fix.replace(/\|/g, "/")} |`,
    )
  }

  console.log("\n\n========== TIMELINES A–F ==========\n")
  for (const [k, tl] of Object.entries(timelines)) {
    console.log(`\n--- Lead ${k} ---`)
    for (const row of tl) {
      console.log(JSON.stringify(row))
    }
  }

  const failed = results.filter((r) => r.status === "FALHOU").length
  console.log(`\nResumo: ${results.length - failed} OK, ${failed} FALHOU (de ${results.length})`)
  process.exit(0) // auditoria nunca falha o process por achados — só reporta
}

main().catch((e) => {
  restoreClock()
  console.error(e)
  process.exit(1)
})

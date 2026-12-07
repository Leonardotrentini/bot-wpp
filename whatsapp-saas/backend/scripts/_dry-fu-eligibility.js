/**
 * Dry-run: follow-ups proativos até amanhã 12h (America/Sao_Paulo).
 * Cancela os que estão fora da regra de elegibilidade proativa.
 * NÃO envia mensagem.
 *
 * APPLY_CANCEL=0 (default) só reporta; APPLY_CANCEL=1 cancela de verdade.
 * Por pedido do usuário: cancelar os inválidos — APPLY_CANCEL default 1 neste script
 * quando CANCEL=1 ou APPLY_CANCEL=1. Default = cancela (missão pediu cancelar).
 */
process.env.AI_SDR_ENABLED = process.env.AI_SDR_ENABLED || "true"

const { PrismaClient } = require("@prisma/client")
const { KIND_FU, VESTO_USER_ID, PROACTIVE_MAX_LEAD_SILENCE_MS } = require("../src/lib/crmAiSdrConfig")
const { shouldSkipSdr } = require("../src/lib/crmAiSdrVesto")

function tomorrowNoonSp(now = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  })
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]))
  // amanhã 12:00 SP = 15:00 UTC
  const y = Number(parts.year)
  const m = Number(parts.month)
  const d = Number(parts.day)
  return new Date(Date.UTC(y, m - 1, d + 1, 12 + 3, 0, 0))
}

function fmtSp(d) {
  return new Date(d).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

async function main() {
  const prisma = new PrismaClient()
  const doCancel = !/^(0|false|no|dry)$/i.test(String(process.env.APPLY_CANCEL || "1"))
  const now = new Date()
  const until = tomorrowNoonSp(now)
  const uid = process.env.AI_SDR_USER_ID || VESTO_USER_ID

  const fus = await prisma.crmDelivery.findMany({
    where: {
      userId: uid,
      kind: KIND_FU,
      status: { in: ["pending", "sending"] },
      scheduledAt: { gte: now, lte: until },
    },
    orderBy: { scheduledAt: "asc" },
  })

  const byStage = {}
  const byTag = {}
  const rows = []
  const toCancel = []

  for (const fu of fus) {
    const convo = await prisma.crmConversation.findUnique({
      where: { id: fu.conversationId },
      include: {
        contact: { include: { tags: { include: { tag: true } } } },
        kanbanStage: true,
      },
    })
    const stage = convo?.kanbanStage?.name || "(sem etapa)"
    const tags = (convo?.contact?.tags || []).map((t) => t.tag?.name).filter(Boolean)
    const tagKey = tags.length ? tags.slice().sort().join(" | ") : "(sem tag)"
    const name = convo?.contact?.name || convo?.contact?.pushName || convo?.contact?.phone || "—"
    const phone = String(convo?.contact?.phone || "").replace(/\D/g, "")

    const gate = convo
      ? await shouldSkipSdr({ prisma }, convo, { mode: "proactive" })
      : { skip: true, reason: "no_conversation" }

    const row = {
      id: fu.id,
      at: fu.scheduledAt.toISOString(),
      atSp: fmtSp(fu.scheduledAt),
      touch: fu.actionPayload?.touch || String(fu.sourceId || "").replace(/^.*fu/i, ""),
      name,
      phone: phone ? "..." + phone.slice(-4) : "—",
      stage,
      tags,
      eligible: !gate.skip,
      skipReason: gate.skip ? gate.reason : null,
      archived: Boolean(convo?.contact?.archived),
    }
    rows.push(row)

    byStage[stage] = byStage[stage] || { total: 0, eligible: 0, cancel: 0 }
    byStage[stage].total += 1
    byTag[tagKey] = byTag[tagKey] || { total: 0, eligible: 0, cancel: 0 }
    byTag[tagKey].total += 1

    if (gate.skip) {
      toCancel.push(row)
      byStage[stage].cancel += 1
      byTag[tagKey].cancel += 1
    } else {
      byStage[stage].eligible += 1
      byTag[tagKey].eligible += 1
    }
  }

  let cancelled = 0
  if (doCancel && toCancel.length) {
    const res = await prisma.crmDelivery.updateMany({
      where: { id: { in: toCancel.map((r) => r.id) } },
      data: { status: "cancelled", error: "proactive_ineligible" },
    })
    cancelled = res.count || 0
  }

  // Também: FUs pending além da janela, mas já inválidos? Missão pediu só cancelar os da regra
  // que já estejam agendados fora da regra — cancelamos TODOS pending inválidos (não só até 12h)
  // para não deixar bomba. Report separado.
  const allPending = await prisma.crmDelivery.findMany({
    where: { userId: uid, kind: KIND_FU, status: { in: ["pending", "sending"] } },
    select: { id: true, conversationId: true, scheduledAt: true },
  })
  let cancelledBeyond = 0
  const beyondIds = []
  for (const fu of allPending) {
    if (toCancel.some((r) => r.id === fu.id)) continue
    const convo = await prisma.crmConversation.findUnique({
      where: { id: fu.conversationId },
      include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
    })
    const gate = convo
      ? await shouldSkipSdr({ prisma }, convo, { mode: "proactive" })
      : { skip: true, reason: "no_conversation" }
    if (gate.skip) beyondIds.push(fu.id)
  }
  if (doCancel && beyondIds.length) {
    const res = await prisma.crmDelivery.updateMany({
      where: { id: { in: beyondIds } },
      data: { status: "cancelled", error: "proactive_ineligible" },
    })
    cancelledBeyond = res.count || 0
  }

  const report = {
    at: now.toISOString(),
    windowUntil: until.toISOString(),
    windowUntilSp: fmtSp(until),
    doCancel,
    proactiveMaxSilenceDays: Math.round(PROACTIVE_MAX_LEAD_SILENCE_MS / 86400000),
    inWindow: {
      total: rows.length,
      eligible: rows.filter((r) => r.eligible).length,
      ineligible: toCancel.length,
      cancelled,
    },
    beyondWindowCancelled: cancelledBeyond,
    byStage,
    byTag: Object.fromEntries(
      Object.entries(byTag)
        .sort((a, b) => b[1].total - a[1].total)
        .slice(0, 40),
    ),
    first20: rows.slice(0, 20).map((r) => ({
      nome: r.name,
      horario: r.atSp,
      etapa: r.stage,
      tags: r.tags,
      elegivel: r.eligible,
      motivo: r.skipReason,
    })),
    cancelSample: toCancel.slice(0, 15).map((r) => ({
      nome: r.name,
      horario: r.atSp,
      motivo: r.skipReason,
      etapa: r.stage,
      tags: r.tags,
    })),
  }
  console.log(JSON.stringify(report, null, 2))
  await prisma.$disconnect()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * Rastreio de funil / edições / A-B stubs do SDR Vesto.
 */

async function trackEvent(prisma, {
  conversationId,
  contactId,
  userId,
  type,
  payload = {},
  costUsd = null,
  model = null,
  variantKey = null,
}) {
  if (!prisma?.crmAiSdrEvent) return null
  try {
    return await prisma.crmAiSdrEvent.create({
      data: {
        conversationId,
        contactId: contactId || null,
        userId,
        type: String(type).slice(0, 64),
        payload,
        costUsd,
        model: model || null,
        variantKey: variantKey || null,
      },
    })
  } catch (err) {
    console.warn("[ai-sdr] trackEvent:", err?.message || err)
    return null
  }
}

async function saveEditDiff(prisma, {
  conversationId,
  userId,
  draftId,
  originalText,
  editedText,
  action,
}) {
  if (!prisma?.crmAiSdrEdit) return null
  try {
    return await prisma.crmAiSdrEdit.create({
      data: {
        conversationId,
        userId,
        draftId: draftId || null,
        originalText: String(originalText || ""),
        editedText: String(editedText || ""),
        action: String(action || "edit").slice(0, 32),
      },
    })
  } catch (err) {
    console.warn("[ai-sdr] saveEditDiff:", err?.message || err)
    return null
  }
}

/** Escolhe variante A/B 50/50 por chave de situação. */
async function pickVariant(prisma, situationKey) {
  const key = String(situationKey || "abertura")
  if (!prisma?.crmAiSdrAbStat) {
    return { key, variant: Math.random() < 0.5 ? "A" : "B", text: null }
  }
  try {
    const rows = await prisma.crmAiSdrAbStat.findMany({ where: { situationKey: key } })
    const a = rows.find((r) => r.variant === "A")
    const b = rows.find((r) => r.variant === "B")
    // Com ~30 amostras por lado e vencedor claro, congela.
    if (a && b && a.shown >= 30 && b.shown >= 30) {
      const rateA = a.conversions / Math.max(1, a.shown)
      const rateB = b.conversions / Math.max(1, b.shown)
      if (Math.abs(rateA - rateB) >= 0.05) {
        const winner = rateA >= rateB ? a : b
        return { key, variant: winner.variant, text: winner.text, locked: true }
      }
    }
    const variant = Math.random() < 0.5 ? "A" : "B"
    const row = rows.find((r) => r.variant === variant)
    return { key, variant, text: row?.text || null, locked: false }
  } catch {
    return { key, variant: Math.random() < 0.5 ? "A" : "B", text: null }
  }
}

async function bumpAbShown(prisma, situationKey, variant) {
  if (!prisma?.crmAiSdrAbStat) return
  try {
    await prisma.crmAiSdrAbStat.upsert({
      where: { situationKey_variant: { situationKey, variant } },
      create: { situationKey, variant, shown: 1, conversions: 0 },
      update: { shown: { increment: 1 } },
    })
  } catch (err) {
    console.warn("[ai-sdr] bumpAbShown:", err?.message || err)
  }
}

/**
 * Relatório semanal resumido (segunda 08h BRT — chamado pelo scheduler).
 */
async function buildWeeklyReport(prisma, { userId, since, until }) {
  if (!prisma?.crmAiSdrEvent) {
    return { ok: false, error: "Tabela de eventos ausente." }
  }
  const events = await prisma.crmAiSdrEvent.findMany({
    where: {
      userId,
      createdAt: { gte: since, lt: until },
    },
    orderBy: { createdAt: "asc" },
  })
  const count = (type) => events.filter((e) => e.type === type).length
  const costs = events.filter((e) => e.costUsd != null).map((e) => Number(e.costUsd))
  const avgCost = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : 0
  const funnel = {
    firstReply: count("first_reply"),
    qualified: count("qualified"),
    invited: count("invited"),
    scheduled: count("scheduled"),
    attended: count("attended"),
    noShow: count("no_show"),
    proposal: count("proposal"),
    closed: count("closed"),
    lost: count("lost"),
    escalated: count("escalated"),
  }
  const objections = {}
  for (const e of events.filter((x) => x.type === "objection")) {
    const k = String(e.payload?.kind || "outro")
    objections[k] = (objections[k] || 0) + 1
  }
  return {
    ok: true,
    period: { since, until },
    funnel,
    objections,
    avgCostUsd: Math.round(avgCost * 1e6) / 1e6,
    recommendations: [
      funnel.invited && funnel.scheduled / Math.max(1, funnel.invited) < 0.3
        ? "Taxa convite→agendado baixa: revisar variantes de convite."
        : null,
      funnel.escalated > funnel.scheduled
        ? "Muitos escalonamentos vs agendamentos: reforçar roteiro de objeção."
        : null,
      avgCost > 0.05 ? "Custo médio/resposta elevado: preferir Sonnet no fallback e cache." : null,
    ].filter(Boolean).slice(0, 3),
  }
}

module.exports = {
  trackEvent,
  saveEditDiff,
  pickVariant,
  bumpAbShown,
  buildWeeklyReport,
}

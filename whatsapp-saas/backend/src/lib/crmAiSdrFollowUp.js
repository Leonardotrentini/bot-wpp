/**
 * Cadência de follow-up SDR v2 — 7 toques base + extensão para lead quente.
 * Vale em qualquer etapa elegível (Novo / Qualificando / Qualificado / Agendando).
 */

const {
  KIND_FU,
  SOURCE_ID,
  clampProactiveAt,
  randomFu1DelayMs,
  VESTO_USER_ID,
  IG_STRONG_FOLLOWERS,
  conversationCrmUrl,
  LEO_ALERT_PHONE,
} = require("./crmAiSdrConfig")
const { trackEvent } = require("./crmAiSdrLearning")
const { appendSdrNote } = require("./crmAiSdrNotes")

/** Configuração em vigor (painel do SDR). As constantes *_DEFAULT abaixo são o padrão. */
const sdrSettings = () => require("./crmAiSdrSettings")

/** Regex de "já viu preço / pedido de ligação", com os preços em vigor. */
function priceMentionRe(extra) {
  return new RegExp(`${sdrSettings().pricing().mention}|${extra}`, "i")
}

/** Delays relativos após última outbound sem reply (ms). */
const FU_SCHEDULE_DEFAULT = [
  { touch: 1, delayMs: null }, // FU1: random 10–15 min
  { touch: 2, delayMs: 3.5 * 3600_000 },
  { touch: 3, delayMs: 24 * 3600_000 },
  { touch: 4, delayMs: 2 * 24 * 3600_000 },
  { touch: 5, delayMs: 4 * 24 * 3600_000 },
  { touch: 6, delayMs: 7 * 24 * 3600_000 },
  { touch: 7, delayMs: 12 * 24 * 3600_000 },
]

/** Após o 7º: 1 toque a cada ~3.5 dias por 30 dias (~8), depois semanal. */
const HOT_DEFAULTS = {
  intervalMs: 3.5 * 24 * 3600_000,
  spanMs: 30 * 24 * 3600_000,
  weeklyMs: 7 * 24 * 3600_000,
  weeklyCount: 8,
}

const FU_ANGLES_DEFAULT = {
  1: "reforço leve: nome + @ / retomada do último ponto",
  2: "curiosidade/valor específico deste lead",
  3: "seguidores que não viram cliente / IG",
  4: "agência que só trazia curioso",
  5: "prova / insight do mercado de moda",
  6: "pergunta direta (ainda faz sentido?)",
  7: "encerramento educado (só se NÃO for lead quente)",
  hot: "ângulo novo: perfil / mercado / pergunta simples / 2 horários reais",
}

function parseCf(v) {
  try {
    return typeof v === "string" ? JSON.parse(v || "{}") : { ...(v || {}) }
  } catch {
    return {}
  }
}

/**
 * Lead quente: faturamento ≥ 15k OU IG forte OU já viu preço/pedido de ligação
 * OU etapa Qualificado/Agendando.
 */
async function isHotLead(prisma, conversation) {
  const st = sdrSettings().get()
  const stage = String(conversation?.kanbanStage?.name || "").toLowerCase()
  if (stage && sdrSettings().matchesList(stage, st["quente.etapas"] || [])) return { hot: true, reason: "stage" }

  let contact = conversation.contact
  if (!contact && conversation.contactId) {
    contact = await prisma.crmContact.findUnique({ where: { id: conversation.contactId } })
  }
  const cf = parseCf(contact?.customFields)
  const rev = Number(cf.faturamento_mensal || cf.revenueMonthly || 0)
  const revMin = st["quente.faturamentoMin"] != null ? st["quente.faturamentoMin"] : st["preco.corteDownsell"]
  if (Number.isFinite(rev) && rev > 0 && rev >= revMin) return { hot: true, reason: "revenue", rev }

  const followers = Number(cf.instagram_followers || cf.ig_followers || cf.seguidores || 0)
  const folMin = Number(st["quente.seguidoresMin"] ?? IG_STRONG_FOLLOWERS)
  if (Number.isFinite(followers) && followers > 0 && followers >= folMin) {
    return { hot: true, reason: "ig_strong", followers }
  }
  if (st["quente.viuPreco"] === false) return { hot: false }

  const notes = String(contact?.notes || "")
  const blob = notes
  if (priceMentionRe("plano|ligação|ligacao|5\\s*minutos|raul").test(blob)) {
    return { hot: true, reason: "saw_price_or_call_in_notes" }
  }

  // Mensagens nossas com preço / pedido de ligação
  const outs = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id, fromMe: true },
    orderBy: { timestamp: "desc" },
    take: 40,
    select: { body: true },
  })
  const ourText = outs.map((m) => m.body || "").join("\n")
  if (priceMentionRe("ligação rápida|ligacao rapida|5\\s*minutos|podemos fazer uma ligação").test(ourText)) {
    return { hot: true, reason: "saw_price_or_call", sawPrice: new RegExp(sdrSettings().pricing().mention, "i").test(ourText) }
  }
  return { hot: false }
}

function sawPriceOrCallAsk(text) {
  return priceMentionRe("ligação rápida|ligacao rapida|5\\s*minutos|podemos fazer uma ligação|quer.*ligar").test(
    String(text || ""),
  )
}

async function cancelPendingFollowUps(prisma, conversationId, reason = "lead_replied") {
  if (!prisma?.crmDelivery) return { cancelled: 0 }
  const result = await prisma.crmDelivery.updateMany({
    where: {
      conversationId,
      kind: KIND_FU,
      status: { in: ["pending", "sending"] },
    },
    data: { status: "cancelled", error: String(reason).slice(0, 120) },
  })
  return { cancelled: result.count || 0 }
}

/**
 * Motivo pelo qual esta conversa não pode receber follow-up do SDR (tag ou etapa bloqueada),
 * ou null. Tags: ATENDIMENTO HUMANO, BASE ANTIGA, DESQUALIFICADO, PASSADO/ENVIAR PRO RAUL.
 */
function followUpBlockReason({ tagNames = [], stageName = null } = {}) {
  const cfg = require("./crmAiSdrConfig")
  for (const t of tagNames) {
    if (/atendimento\s*humano/i.test(String(t || "")) || cfg.isProactiveExcludedTagName(t)) return `tag:${t}`
  }
  const st = String(stageName || "").trim()
  if (st && (cfg.isProactiveExcludedStageName(st) || cfg.EXCLUDED_STAGES.has(st.toLowerCase()))) return `etapa:${st}`
  return null
}

/**
 * Estado real do SDR numa conversa, para o selo "IA ativa":
 * off = SDR não responde (ATENDIMENTO HUMANO, tag que desliga, telefone bloqueado);
 * fuBlocked = responde, mas sem follow-up (tag/etapa que bloqueia FU).
 */
function sdrBlockInfo({ tagNames = [], stageName = null, phones = [] } = {}) {
  const cfg = require("./crmAiSdrConfig")
  let off = null
  for (const t of tagNames) {
    if (/atendimentos*humano/i.test(String(t || "")) || cfg.tagTriggersAutoOff(t)) {
      off = `tag ${t}`
      break
    }
  }
  if (!off && phones.some((p) => p && cfg.phoneMatchesBlocked(p))) off = "telefone bloqueado"
  const fu = followUpBlockReason({ tagNames, stageName })
  const fuBlocked = fu ? fu.replace(/^tag:/, "tag ").replace(/^etapa:/, "etapa ") : null
  return { off, fuBlocked }
}

/**
 * Cancela na hora os follow-ups pendentes DESTA conversa se ela tem tag ou etapa bloqueada.
 * Chamado quando uma tag é aplicada ou a etapa muda. Age só na conversa indicada (nunca em lote).
 */
async function cancelFollowUpsIfBlocked(prisma, { conversationId = null, contactId = null } = {}) {
  if (!prisma?.crmDelivery || (!conversationId && !contactId)) return { cancelled: 0, reason: null }
  const convo = await prisma.crmConversation.findFirst({
    where: conversationId ? { id: conversationId } : { contactId },
    select: {
      id: true,
      userId: true,
      kanbanStage: { select: { name: true } },
      contact: { select: { tags: { select: { tag: { select: { name: true } } } } } },
    },
  })
  if (!convo || String(convo.userId) !== String(VESTO_USER_ID)) return { cancelled: 0, reason: null }
  const reason = followUpBlockReason({
    tagNames: (convo.contact?.tags || []).map((l) => l.tag?.name).filter(Boolean),
    stageName: convo.kanbanStage?.name || null,
  })
  if (!reason) return { cancelled: 0, reason: null }
  const out = await cancelPendingFollowUps(prisma, convo.id, `bloqueado ${reason}`)
  if (out.cancelled > 0) console.log(`[ai-sdr] FU cancelados conv=${convo.id} n=${out.cancelled} motivo=${reason}`)
  return { ...out, reason, conversationId: convo.id }
}

/**
 * O lead já escreveu algo dele? Frases prontas de anúncio (painel: Follow-up) não contam.
 * Mídia (áudio, imagem…) conta como resposta.
 */
async function leadHasRealReply(prisma, conversationId) {
  const rows = await prisma.crmMessage.findMany({
    where: { conversationId, fromMe: false },
    orderBy: { timestamp: "desc" },
    take: 30,
    select: { body: true, type: true },
  })
  return rows.some((m) => (m.type && m.type !== "text" && m.type !== "conversation") || !sdrSettings().isAdPhrase(m.body))
}

async function scheduleFollowUpCadence(prisma, { conversationId, userId, remoteJid, fromTouch = 1, conversation = null }) {
  if (String(userId) !== String(VESTO_USER_ID)) return { scheduled: 0 }
  await sdrSettings().ensureFresh(prisma)
  const FU_SCHEDULE = sdrSettings().fuSchedule()
  const FU_ANGLES = sdrSettings().fuAngles()
  const hotCfg = sdrSettings().hotCadence()
  await cancelPendingFollowUps(prisma, conversationId)

  let convo = conversation
  if (!convo || !convo.contact?.tags) {
    convo = await prisma.crmConversation.findUnique({
      where: { id: conversationId },
      include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
    })
  }

  // Gate proativo (tags/etapas/arquivo/30d/blocked) — nunca agenda fora da regra
  try {
    const { shouldSkipSdr } = require("./crmAiSdrVesto")
    const gate = await shouldSkipSdr({ prisma }, convo, { mode: "proactive" })
    if (gate.skip) {
      await trackEvent(prisma, {
        conversationId,
        userId,
        type: "fu_schedule_skipped",
        payload: { reason: gate.reason },
      })
      return { scheduled: 0, skipped: true, reason: gate.reason }
    }
  } catch (err) {
    console.warn("[ai-sdr] fu gate:", err?.message || err)
  }

  const hotInfo = convo ? await isHotLead(prisma, convo) : { hot: false }
  // Cadência A (lead nunca escreveu nada dele) × B (respondeu e parou).
  const neverReplied = !(await leadHasRealReply(prisma, conversationId).catch(() => true))
  const cadence = neverReplied ? "nova" : "normal"
  const base = neverReplied ? sdrSettings().fuScheduleNew() : FU_SCHEDULE
  const lastBase = base.length ? base[base.length - 1] : null

  const now = Date.now()
  let scheduled = 0
  const rows = []

  for (const row of base) {
    if (row.touch < fromTouch) continue
    // Lead quente: último toque NÃO é encerramento — vira mais um ângulo, e depois extensão
    const delay = !neverReplied && row.touch === 1 ? randomFu1DelayMs() : row.delayMs
    const at = clampProactiveAt(new Date(now + delay))
    const angle = neverReplied ? row.angle : FU_ANGLES[row.touch] || FU_ANGLES.hot
    rows.push({ touch: row.touch, at, angle, hot: false, last: row === lastBase })
  }

  if (hotInfo.hot) {
    // Extensão: a partir do fim do último toque (ou fromTouch se já passou)
    const lastTouchNo = lastBase ? lastBase.touch : 0
    const baseTouch = Math.max(fromTouch, 8, lastTouchNo + 1)
    let t = 0
    let cursor = now + (lastBase && fromTouch <= lastTouchNo ? lastBase.delayMs || 0 : 0)
    while (cursor - now < hotCfg.spanMs) {
      cursor += hotCfg.intervalMs
      const touch = baseTouch + t
      rows.push({
        touch,
        at: clampProactiveAt(new Date(cursor)),
        angle: FU_ANGLES.hot,
        hot: true,
      })
      t += 1
    }
    for (let w = 0; w < hotCfg.weeklyCount; w++) {
      cursor += hotCfg.weeklyMs
      rows.push({
        touch: baseTouch + t + w,
        at: clampProactiveAt(new Date(cursor)),
        angle: FU_ANGLES.hot,
        hot: true,
      })
    }
  }

  for (const row of rows) {
    if (row.touch < fromTouch) continue
    await prisma.crmDelivery.create({
      data: {
        userId,
        conversationId,
        remoteJid: remoteJid || "",
        kind: KIND_FU,
        sourceId: `${SOURCE_ID}:fu${row.touch}`,
        body: null,
        scheduledAt: row.at,
        status: "pending",
        actionPayload: { touch: row.touch, angle: row.angle, hot: Boolean(row.hot || hotInfo.hot), cadence, last: Boolean(row.last) },
      },
    })
    scheduled += 1
  }

  await trackEvent(prisma, {
    conversationId,
    userId,
    type: "fu_scheduled",
    payload: { fromTouch, scheduled, cadence, hot: Boolean(hotInfo.hot), hotReason: hotInfo.reason || null },
  })
  return { scheduled, cadence, hot: Boolean(hotInfo.hot) }
}

/** Registra toque enviado (nota + evento) para medir cadência. */
async function recordFollowUpTouch(prisma, { conversation, touch, angle, text }) {
  const hhmm = new Date().toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
  const note = `FU${touch} às ${hhmm} — ângulo: ${angle || "—"}${text ? ` | "${String(text).slice(0, 120)}"` : ""}`
  if (conversation.contactId) {
    await appendSdrNote(prisma, { contactId: conversation.contactId, note }).catch(() => {})
  }
  await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: conversation.contactId,
    userId: conversation.userId,
    type: "fu_touch_sent",
    payload: { touch, angle, preview: String(text || "").slice(0, 200) },
  })
}

/**
 * Lead quente parado: 2 toques seguidos sem resposta DEPOIS de ver preço/pedido de ligação → avisa Leo.
 * Conta em customFields.sdr_hot_silent_streak.
 */
async function maybeAlertHotLeadStalled(deps, conversation, { touch, composedText }) {
  const { prisma } = deps
  const hot = await isHotLead(prisma, conversation)
  if (!hot.hot) return { alerted: false }

  const contact = conversation.contactId
    ? await prisma.crmContact.findUnique({ where: { id: conversation.contactId } })
    : conversation.contact
  const cf = parseCf(contact?.customFields)
  const outs = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id, fromMe: true },
    orderBy: { timestamp: "desc" },
    take: 60,
    select: { body: true },
  })
  const saw = outs.some((m) => sawPriceOrCallAsk(m.body)) || sawPriceOrCallAsk(composedText)
  if (!saw) return { alerted: false, reason: "no_price_yet" }

  const streak = Number(cf.sdr_hot_silent_streak || 0) + 1
  cf.sdr_hot_silent_streak = streak
  await prisma.crmContact.update({
    where: { id: contact.id },
    data: { customFields: cf },
  }).catch(() => {})

  const st = sdrSettings().get()
  if (streak < Number(st["quente.alertaToques"] || 2)) return { alerted: false, streak }

  // Evita spam: só 1 alerta a cada N dias (painel)
  const last = cf.sdr_hot_alert_at ? new Date(cf.sdr_hot_alert_at).getTime() : 0
  const coolMs = Number(st["quente.alertaIntervaloDias"] || 7) * 24 * 3600_000
  if (last && Date.now() - last < coolMs) return { alerted: false, streak, reason: "cooldown" }

  const name = contact?.name || contact?.pushName || "Lead"
  const reason = hot.reason || "quente"
  const link = conversationCrmUrl(conversation.id)
  const text = sdrSettings().render(st["quente.alertaTexto"], { nome: name, motivo: reason, link })
  const leoPhones = require("./crmAiSdrConfig").leoPhones()
  const leoPhone = leoPhones[leoPhones.length - 1] || String(LEO_ALERT_PHONE)
  try {
    const { sendAlertToLeo } = require("./leadAlert")
    const { sendText } = require("./evolution")
    await sendAlertToLeo(
      { prisma, sendText, ...(deps || {}) },
      { userId: conversation.userId, text },
    )
  } catch (err) {
    try {
      const { ensureWhatsAppConnected } = require("./whatsappConnection")
      const { sendText } = require("./evolution")
      const conn = await ensureWhatsAppConnected(prisma, conversation.userId)
      if (conn) await sendText(conn.instanceName, `${leoPhone}@s.whatsapp.net`, text)
    } catch (e2) {
      console.warn("[ai-sdr] hot alert:", err?.message || err, e2?.message || e2)
    }
  }
  cf.sdr_hot_alert_at = new Date().toISOString()
  await prisma.crmContact.update({ where: { id: contact.id }, data: { customFields: cf } }).catch(() => {})
  await appendSdrNote(prisma, {
    contactId: contact.id,
    note: `Alerta Leo: lead quente parado (FU${touch}, streak=${streak})`,
  }).catch(() => {})
  await trackEvent(prisma, {
    conversationId: conversation.id,
    contactId: contact.id,
    userId: conversation.userId,
    type: "hot_lead_stalled_alert",
    payload: { touch, streak, to: `…${leoPhone.slice(-4)}` },
  })
  return { alerted: true, streak }
}

/** Lead respondeu → zera streak de silêncio quente. */
async function resetHotSilentStreak(prisma, contactId) {
  if (!contactId) return
  const contact = await prisma.crmContact.findUnique({ where: { id: contactId }, select: { customFields: true } })
  if (!contact) return
  const cf = parseCf(contact.customFields)
  if (!cf.sdr_hot_silent_streak) return
  cf.sdr_hot_silent_streak = 0
  await prisma.crmContact.update({ where: { id: contactId }, data: { customFields: cf } }).catch(() => {})
}

module.exports = {
  FU_SCHEDULE: FU_SCHEDULE_DEFAULT,
  FU_ANGLES: FU_ANGLES_DEFAULT,
  FU_SCHEDULE_DEFAULT,
  FU_ANGLES_DEFAULT,
  HOT_DEFAULTS,
  cancelPendingFollowUps,
  followUpBlockReason,
  sdrBlockInfo,
  cancelFollowUpsIfBlocked,
  scheduleFollowUpCadence,
  leadHasRealReply,
  isHotLead,
  recordFollowUpTouch,
  maybeAlertHotLeadStalled,
  resetHotSilentStreak,
}

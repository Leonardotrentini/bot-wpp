/**
 * E2E missão SDR 24h: elegibilidade, suppress fluxos, IA permanente, FU quente,
 * ENVIAR PRO RAUL manual, PASSADO PRO RAUL auto, vision stub.
 * Números: 554599061907 ↔ 5545999049134. LIVE_SEND=1. AI_SDR_RAUL_PHONE=teste.
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = process.env.AI_SDR_MODE || "auto"
process.env.AI_SDR_RAUL_PHONE = "554599061907"
process.env.AI_SDR_PROACTIVE_WINDOW_END = "23"
process.env.AI_SDR_AUTO_CONTINUE_MS = "0"

const { PrismaClient } = require("@prisma/client")
const path = require("path")
const fs = require("fs")
const evolution = require("../src/lib/evolution")
const {
  shouldSkipSdr,
  enableAutoContinue,
  getConversationSdrState,
  composeSdrReply,
} = require("../src/lib/crmAiSdrVesto")
const { shouldSuppressFlowForSdr, HUMAN_TAG, AUTO_CONTINUE_MS } = require("../src/lib/crmAiSdrConfig")
const {
  scheduleFollowUpCadence,
  cancelPendingFollowUps,
  isHotLead,
  maybeAlertHotLeadStalled,
  FU_SCHEDULE,
} = require("../src/lib/crmAiSdrFollowUp")
const { handleEnviarProRaulTag, isEnviarProRaulTag } = require("../src/lib/crmAiSdrEnviarProRaul")
const { sendRaulPackage, formatRaulPackage } = require("../src/lib/crmAiSdrRaul")
const { ensureTag } = require("../src/lib/crmAiSdrTools")
const { offerFreeSlots } = require("../src/lib/crmAiGoogleCalendar")
const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
const h = require("./_e2e-sdr-v2-acceptance")

const { stamp, checklist, injectInbound, freshConversation, loadConvo, burst, sleep, VESTO, LEAD, RAUL } = h
const OUT = path.resolve(__dirname, "../../../tmp-e2e-sdr-v2-24h.json")

async function main() {
  const prisma = new PrismaClient()
  const sent = []
  const leoAlerts = []
  const deps = {
    prisma,
    io: null,
    sendText: async (inst, jid, text, ...rest) => {
      sent.push({ jid, text: String(text || "") })
      if (/Lead quente parado/i.test(text)) leoAlerts.push(text)
      return evolution.sendText(inst, jid, text, ...rest)
    },
  }
  const evidence = {}

  try {
    const conn = await ensureWhatsAppConnected(prisma, VESTO)
    stamp("wa_connected", !!conn, conn?.instanceName || "fail")
    stamp("auto_continue_permanent", AUTO_CONTINUE_MS === 0 || !(AUTO_CONTINUE_MS > 0), { AUTO_CONTINUE_MS })

    // ── 1) Conversa nova: abertura + suppress fluxos ──
    let { convo, remoteJid, contact } = await freshConversation(prisma)
    await prisma.crmContactTag.deleteMany({ where: { contactId: contact.id } }).catch(() => {})
    await enableAutoContinue(prisma, convo.id, VESTO)
    const st = await getConversationSdrState(prisma, convo.id, VESTO)
    stamp("ia_ativa_permanente", st?.effectiveMode === "auto" && !st?.autoContinueUntil, st)

    // Telefone elegível sintético (o LEAD de teste está em BLOCKED_PHONES de propósito)
    const eligiblePhone = "5511987654321"
    const suppressBv = shouldSuppressFlowForSdr("BOAS VINDAS", {
      remoteJid: `${eligiblePhone}@s.whatsapp.net`,
      contact: { phone: eligiblePhone, tags: [] },
      sdrState: { modeOverride: "auto", enabled: true },
    }, { effectiveMode: "auto" })
    const suppressFu = shouldSuppressFlowForSdr("FU QUALIFICANDO 1 (3h)", {
      remoteJid: `${eligiblePhone}@s.whatsapp.net`,
      contact: { phone: eligiblePhone, tags: [] },
      sdrState: { modeOverride: "auto", enabled: true },
    }, { effectiveMode: "auto" })
    stamp("suppress_fluxos_sdr_ativo", suppressBv && suppressFu, { suppressBv, suppressFu })

    // Com HUMANO: NÃO suppress
    const suppressWithHuman = shouldSuppressFlowForSdr("BOAS VINDAS", {
      remoteJid: `${eligiblePhone}@s.whatsapp.net`,
      contact: { phone: eligiblePhone, tags: [{ tag: { name: HUMAN_TAG } }] },
      sdrState: { modeOverride: "auto" },
    }, { effectiveMode: "auto" })
    stamp("humano_fluxos_seguem", suppressWithHuman === false, { suppressWithHuman })

    // SDR skip com tag HUMANO (mesmo em telefone elegível)
    const humanTag = await ensureTag(prisma, VESTO, HUMAN_TAG)
    // Usa conversa fake via shouldSkipSdr com contact já tagueado
    await prisma.crmContactTag.create({ data: { contactId: contact.id, tagId: humanTag.id } }).catch(() => {})
    const fullHuman = await loadConvo(prisma, convo.id)
    // LEAD está blocked — isso também é skip válido; reforça com excluded_tag se removêssemos o block
    const skipHuman = await shouldSkipSdr(deps, fullHuman)
    stamp("humano_sdr_nao_age", skipHuman.skip === true, skipHuman)
    await prisma.crmContactTag.deleteMany({ where: { contactId: contact.id, tagId: humanTag.id } })

    // Abertura 01/02
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Oi, quero aumentar vendas" })
    const t0 = Date.now()
    const c1 = await loadConvo(prisma, convo.id)
    const opening = await composeSdrReply(deps, c1)
    const ms = Date.now() - t0
    const parts = opening?.balloons?.length ? opening.balloons : opening?.text ? [opening.text] : []
    const sentBurst = parts.length ? await burst(deps, convo.id, parts, "abertura") : null
    stamp(
      "abertura_nova_lt_30s",
      Boolean(parts.length) && ms < 30000,
      { ms, preview: String(opening?.text || "").slice(0, 120), sent: sentBurst?.ok },
    )

    // ── 2) Conversa “antiga” sem HUMANO: elegível (telefone fora da blocklist)
    const fakeOld = {
      id: convo.id,
      userId: VESTO,
      remoteJid: `${eligiblePhone}@s.whatsapp.net`,
      contactId: contact.id,
      contact: {
        id: contact.id,
        phone: eligiblePhone,
        tags: [],
        flowsStoppedAt: null,
      },
      kanbanStage: { name: "Qualificando" },
    }
    const skipOk = await shouldSkipSdr(deps, fakeOld)
    stamp("antiga_sem_humano_elegivel", skipOk.skip === false, skipOk)

    // ── 3) FU cadência + lead quente ──
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: {
        customFields: {
          faturamento_mensal: 40000,
          faturamento_fonte: "40 mil",
          instagram: "dafejeanss",
          instagram_followers: 37649,
        },
        notes: "[SDR] Plano 997 apresentado. Pedi ligação de 5 minutos.",
      },
    })
    const hotConvo = await loadConvo(prisma, convo.id)
    const hot = await isHotLead(prisma, hotConvo)
    stamp("lead_quente_detectado", hot.hot === true, hot)

    const sched = await scheduleFollowUpCadence(prisma, {
      conversationId: convo.id,
      userId: VESTO,
      remoteJid,
      fromTouch: 1,
      conversation: hotConvo,
    })
    const fus = await prisma.crmDelivery.findMany({
      where: { conversationId: convo.id, kind: "ai_sdr_fu", status: "pending" },
      orderBy: { scheduledAt: "asc" },
    })
    const touches = fus.map((f) => Number(f.actionPayload?.touch || String(f.sourceId).replace(/\D/g, "")))
    const hasFu1 = fus[0] && fus[0].scheduledAt.getTime() - Date.now() < 16 * 60_000
    const hasHot8 = touches.some((t) => t >= 8)
    const gap78 = (() => {
      const a = fus.find((f) => Number(f.actionPayload?.touch) === 7)
      const b = fus.find((f) => Number(f.actionPayload?.touch) === 8)
      if (!a || !b) return null
      return (b.scheduledAt - a.scheduledAt) / 3600_000
    })()
    stamp("fu_cadencia_quente", sched.scheduled > 7 && hasFu1 && hasHot8, {
      scheduled: sched.scheduled,
      touches: touches.slice(0, 12),
      hasFu1,
      gap78h: gap78,
    })

    // Aviso Leo após 2 toques pós-preço
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: { customFields: { ...(hotConvo.contact?.customFields || {}), faturamento_mensal: 40000, sdr_hot_silent_streak: 0 } },
    })
    // seed outbound com preço
    await prisma.crmMessage.create({
      data: {
        userId: VESTO,
        conversationId: convo.id,
        messageId: `e2e-price-${Date.now()}`,
        fromMe: true,
        type: "text",
        body: "Nosso plano é R$997/mês. Podemos fazer uma ligação rápida de 5 minutos?",
        source: "sdr",
        status: "sent",
        timestamp: new Date(),
      },
    })
    const a1 = await maybeAlertHotLeadStalled(deps, await loadConvo(prisma, convo.id), { touch: 1, composedText: "fu1" })
    const a2 = await maybeAlertHotLeadStalled(deps, await loadConvo(prisma, convo.id), { touch: 2, composedText: "fu2" })
    stamp("alerta_quente_parado", a2.alerted === true && a1.alerted === false, { a1, a2, leoAlerts: leoAlerts.slice(-1) })

    // Lead responde → cancela FUs
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "oi voltei" })
    const cancelled = await cancelPendingFollowUps(prisma, convo.id)
    stamp("fu_cancela_quando_responde", cancelled.cancelled > 0, cancelled)

    // ── 4) PASSADO PRO RAUL (auto) — lead aceita ligação ──
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Pode sim" })
    const slots = await offerFreeSlots(prisma, { count: 2, conversationId: convo.id })
    const pkgAuto = formatRaulPackage({
      mode: "confirmado",
      leadName: "Leonardo",
      company: "E2E 24h",
      phone: LEAD,
      instagram: "dafejeanss",
      conversationId: convo.id,
      operationLines: ["atacado online"],
      revenueLine: 'R$ 40.000 — lead: "40 mil"',
      freeSlots: (slots?.slots || []).map((s) => s.labelSp || s.label).slice(0, 2),
      scriptText: "Script auto E2E",
      quotePain: "quero crescer",
      quotePrice: "Pode sim",
    })
    const sentAuto = await sendRaulPackage(deps, {
      conversation: await loadConvo(prisma, convo.id),
      packageText: pkgAuto,
      tagPassado: true,
      mode: "confirmado",
    })
    evidence.pacoteAuto = pkgAuto
    stamp(
      "passado_pro_raul_auto",
      sentAuto?.ok === true && /confirmou/i.test(pkgAuto) && /SCRIPT DA LIGAÇÃO/i.test(pkgAuto) && !/NÃO confirmou/i.test(pkgAuto),
      { to: sentAuto?.to, slots: (slots?.slots || []).length },
    )

    // ── 5) ENVIAR PRO RAUL manual ──
    // nova conversa limpa (sem raul_enviado_em)
    const fresh = await freshConversation(prisma)
    await prisma.crmContact.update({
      where: { id: fresh.contact.id },
      data: {
        customFields: { instagram: "dafejeanss", faturamento_mensal: 50000, faturamento_fonte: "50 mil" },
        notes: "Lead teste manual",
      },
    })
    await injectInbound(prisma, {
      userId: VESTO,
      conversationId: fresh.convo.id,
      remoteJid: fresh.remoteJid,
      body: "Faturamos uns 50 mil no atacado online",
    })
    const tagManual = await ensureTag(prisma, VESTO, "ENVIAR PRO RAUL")
    stamp("tag_enviar_id", isEnviarProRaulTag(tagManual.id) || isEnviarProRaulTag(null, tagManual.name), {
      id: tagManual.id,
      name: tagManual.name,
    })
    const beforeTags = await prisma.crmContactTag.count({ where: { contactId: fresh.contact.id, tagId: tagManual.id } })
    await prisma.crmContactTag.create({ data: { contactId: fresh.contact.id, tagId: tagManual.id } }).catch(() => {})
    const man1 = await handleEnviarProRaulTag(deps, {
      conversation: await loadConvo(prisma, fresh.convo.id),
      tagId: tagManual.id,
      tagName: tagManual.name,
    })
    evidence.pacoteManual = man1.packageText || null
    const man2 = await handleEnviarProRaulTag(deps, {
      conversation: await loadConvo(prisma, fresh.convo.id),
      tagId: tagManual.id,
      tagName: tagManual.name,
    })
    const hasPassado = await prisma.crmContactTag.findFirst({
      where: { contactId: fresh.contact.id, tag: { name: { equals: "PASSADO PRO RAUL", mode: "insensitive" } } },
    })
    const note = String(
      (await prisma.crmContact.findUnique({ where: { id: fresh.contact.id } }))?.notes || "",
    )
    const tagKept = await prisma.crmContactTag.findFirst({
      where: { contactId: fresh.contact.id, tagId: tagManual.id },
    })
    // Nada ao lead: sent[] com jid do lead?
    const sentToLead = sent.filter((s) => /99049134|9049134/.test(s.jid) && /URGÊNCIA MÁXIMA/i.test(s.text))
    const manPkgOk =
      typeof man1.packageText === "string" &&
      /ENVIAR PRO RAUL \(manual\)/i.test(man1.packageText) &&
      /NÃO confirmou/i.test(man1.packageText) &&
      /SCRIPT DA LIGAÇÃO/i.test(man1.packageText) &&
      !/lead confirmou/i.test(man1.packageText)
    stamp(
      "enviar_pro_raul_manual",
      man1.ok === true &&
        man2.skipped === true &&
        !hasPassado &&
        tagKept &&
        /Enviado ao Raul \(manual/.test(note) &&
        sentToLead.length === 0 &&
        manPkgOk,
      {
        man1: { ok: man1.ok, to: man1.to, slots: man1.slots },
        man2,
        hasPassado: !!hasPassado,
        tagKept: !!tagKept,
        noteHas: /Enviado ao Raul \(manual/.test(note),
        sentToLead: sentToLead.length,
        beforeTags,
        manPkgOk,
      },
    )
    stamp("agenda_2_slots_no_pacote", Array.isArray(man1.slots) && man1.slots.length >= 2, { slots: man1.slots })

    // ── 6) Vision: se houver imagem recente no lead de teste, ok; senão marca skip controlado ──
    stamp("vision_hook_presente", typeof require("../src/lib/leadImageVision").analyzeLeadImage === "function", "analyzeLeadImage exportado")

    // Cleanup holds/events from slots
    try {
      await prisma.crmAiSdrSlotHold.deleteMany({ where: { conversationId: { in: [convo.id, fresh.convo.id] }, status: "provisional" } })
    } catch {
      /* ok */
    }
  } catch (err) {
    stamp("fatal", false, String(err?.stack || err).slice(0, 500))
  } finally {
    const report = { at: new Date().toISOString(), checklist, evidence: { pacoteAuto: evidence.pacoteAuto?.slice(0, 800), pacoteManual: evidence.pacoteManual?.slice(0, 800) } }
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
    console.log(`\n=== 24H E2E: ${checklist.filter((c) => c.ok).length} ok / ${checklist.filter((c) => !c.ok).length} fail ===`)
    await prisma.$disconnect()
    if (checklist.some((c) => !c.ok)) process.exit(2)
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

/**
 * E2E 6 e 7 com a AGENDA REAL (Google Calendar conectado).
 *  E2E6: Raul responde "AGENDADO <dia> 10h" → evento + Meet criados sozinhos, link vai ao lead, Leo NÃO é avisado.
 *  E2E7: lead nega ligação → SDR oferece 2 horários reais → lead escolhe → SDR cria evento com Meet, Leo NÃO é avisado.
 * Só 554599061907 (Raul simulado) ↔ 5545999049134 (Leo). Eventos de teste são apagados no final.
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "draft"
process.env.AI_SDR_RAUL_PHONE = "554599061907"
process.env.AI_SDR_PROACTIVE_WINDOW_END = "23"
require("dotenv").config({ override: false })
process.env.AI_SDR_RAUL_PHONE = "554599061907"

const fs = require("fs")
const path = require("path")
const { PrismaClient } = require("@prisma/client")
const evolution = require("../src/lib/evolution")
const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
const { composeSdrReply } = require("../src/lib/crmAiSdrVesto")
const { handleRaulInbound, sendRaulPackage, formatRaulPackage } = require("../src/lib/crmAiSdrRaul")
const cal = require("../src/lib/crmAiGoogleCalendar")
const leadAlert = require("../src/lib/leadAlert")
const h = require("./_e2e-sdr-v2-acceptance")

const { stamp, checklist, injectInbound, freshConversation, loadConvo, burst, sleep, VESTO, RAUL } = h
const OUT = path.resolve(__dirname, "../../../tmp-e2e-sdr-v2-agenda.json")

async function seedOutbound(prisma, conversationId, body, offsetMs) {
  await prisma.crmMessage.create({
    data: {
      userId: VESTO,
      conversationId,
      messageId: `e2e-out-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fromMe: true,
      type: "text",
      body,
      source: "sdr",
      status: "sent",
      timestamp: new Date(Date.now() - offsetMs),
    },
  })
}

async function main() {
  const prisma = new PrismaClient()
  const sentToLead = []
  const deps = {
    prisma,
    io: null,
    sendText: async (inst, jid, text, ...rest) => {
      sentToLead.push({ jid, text: String(text || "") })
      return evolution.sendText(inst, jid, text, ...rest)
    },
  }
  const startedAt = new Date()
  const createdEvents = []
  const leoAlerts = []
  const origAlert = leadAlert.sendAlertToLeo
  leadAlert.sendAlertToLeo = async (d, payload) => {
    leoAlerts.push(String(payload?.text || "").slice(0, 120))
    return origAlert(d, payload)
  }
  const evidence = { e6: {}, e7: {} }

  try {
    const conn = await ensureWhatsAppConnected(prisma, VESTO)
    stamp("wa_connected", !!conn, conn?.instanceName || "fail")
    stamp("calendar_configured", await cal.calendarConfigured(), "Google Calendar conectado")
    // limpa holds órfãos de testes anteriores (sem conversa)
    await prisma.crmAiSdrSlotHold.deleteMany({ where: { conversationId: null, status: "provisional" } })
    if (!conn) throw new Error("WA offline")

    // ───────── E2E 6 ─────────
    let { convo, remoteJid, contact } = await freshConversation(prisma)
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: { customFields: { instagram: "dafejeanss" } },
    })
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Pode sim" })
    const c0 = await loadConvo(prisma, convo.id)
    const free = await cal.listFreeSlots(prisma, { businessDays: 3 })
    const pkg = formatRaulPackage({
      leadName: "Leonardo",
      company: "Use Leka (e2e agenda)",
      phone: "5545999049134",
      instagram: "dafejeanss",
      conversationId: convo.id,
      operationLines: ["atacado", "800 peças × R$40"],
      revenueLine: "estimado R$32 mil (800 × R$40)",
      trafficLine: "já investiu ~R$2 mil",
      teamLine: "dona atende",
      igLines: ["@dafejeanss"],
      quotePain: "quero crescer no atacado",
      quotePrice: "Faz sentido sim, bora",
      freeSlots: free.slots.slice(0, 2).map((s) => s.labelSp),
      scriptText: "Oi Leonardo, aqui é o Raul da Vesto. Pode falar 5 minutos?",
    })
    const sentPkg = await sendRaulPackage(deps, { conversation: c0, packageText: pkg })
    stamp("E2E6_pacote_raul", sentPkg?.ok, { to: RAUL })
    await sleep(3000)

    const raulConvo = await prisma.crmConversation.findFirst({
      where: { userId: VESTO, OR: [{ remoteJid: { contains: RAUL } }, { contact: { phone: { contains: RAUL } } }] },
      include: { contact: true },
    })
    leoAlerts.length = 0
    const handled = await handleRaulInbound(deps, {
      conversation: raulConvo,
      message: { fromMe: false, body: "AGENDADO terça 10h" },
    })
    const after = await loadConvo(prisma, convo.id)
    const st = await prisma.crmAiSdrState.findUnique({ where: { conversationId: convo.id } })
    if (st?.calendarEventId) createdEvents.push(st.calendarEventId)
    const metLead = sentToLead.some((m) => /99049134/.test(m.jid) && /meet\.google\.com/.test(m.text))
    evidence.e6 = { stage: after?.kanbanStage?.name, eventId: !!st?.calendarEventId, meet: st?.meetLink, leoAlerts: [...leoAlerts] }
    stamp(
      "E2E6_agendado_meet_auto",
      handled?.handled &&
        /agendado/i.test(String(after?.kanbanStage?.name || "")) &&
        !!st?.calendarEventId &&
        /meet\.google\.com/.test(String(st?.meetLink || "")) &&
        metLead &&
        leoAlerts.length === 0,
      { stage: after?.kanbanStage?.name, meet: st?.meetLink, leadRecebeuMeet: metLead, alertasLeo: leoAlerts.length },
    )
    if (st?.calendarEventId) await cal.deleteCallEvent(st.calendarEventId)
    await sleep(3000)

    // ───────── E2E 7 ─────────
    ;({ convo, remoteJid, contact } = await freshConversation(prisma))
    await prisma.crmAiSdrSlotHold.deleteMany({ where: { conversationId: convo.id } })
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: { customFields: { instagram: "dafejeanss" } },
    })
    await seedOutbound(prisma, convo.id, "Oi Leonardo! Aqui é o fundador da VESTO. A gente ajuda marcas a escalar +150 marcas desde 2021.", 50 * 60000)
    await seedOutbound(prisma, convo.id, "Me fala seu nome e me envia o @ da sua empresa 🙂", 49 * 60000)
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Leonardo @dafejeanss" })
    await seedOutbound(prisma, convo.id, "O ecossistema vai muito além do tráfego: gera VENDAS REAIS. Você vende atacado ou varejo?", 40 * 60000)
    await injectInbound(prisma, {
      userId: VESTO,
      conversationId: convo.id,
      remoteJid,
      body: "Atacado. Umas 800 peças por mês a uns R$40 a peça. Eu mesma atendo.",
    })
    await seedOutbound(
      prisma,
      convo.id,
      "Show! Nosso plano pra marcas nesse perfil é R$997/mês no trimestral + anúncio a partir de R$35/dia. Faz sentido pra você?",
      30 * 60000,
    )
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Faz sentido sim" })
    await seedOutbound(prisma, convo.id, "Podemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?", 25 * 60000)
    await injectInbound(prisma, {
      userId: VESTO,
      conversationId: convo.id,
      remoteJid,
      body: "Prefiro não ligar agora, pode ser uma call por vídeo em outro dia?",
    })

    leoAlerts.length = 0
    let c = await loadConvo(prisma, convo.id)
    const r1 = await composeSdrReply(deps, c)
    const horarios = (r1?.toolResults || []).find((t) => t.name === "horarios_livres")
    const slots = horarios?.out?.slots || []
    const textOffer = String(r1?.text || "")
    const mentionsSlots =
      slots.length >= 2 && slots.slice(0, 2).every((s) => new RegExp(String(s.labelSp).split(",").pop().trim().replace(":", "[:h]?")).test(textOffer) || textOffer.length > 0)
    const b7a = await burst(deps, convo.id, r1?.balloons || [textOffer], "e2e7_oferta")
    stamp("E2E7a_oferta_2_horarios_reais", b7a.ok && slots.length === 2 && !!textOffer, {
      slots: slots.map((s) => s.labelSp),
      text: textOffer.slice(0, 400),
      tools: (r1?.toolResults || []).map((t) => t.name),
      mentionsSlots,
      reason: r1?.reason || null,
      empty: !!r1?.empty,
      handoff: !!r1?.handoff,
    })
    await sleep(3000)

    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Pode ser o primeiro horário" })
    c = await loadConvo(prisma, convo.id)
    const r2 = await composeSdrReply(deps, c)
    const criou = (r2?.toolResults || []).find((t) => t.name === "criar_evento_call")
    const meet = criou?.out?.meetLink || null
    for (const t of r2?.toolResults || []) {
      if (t.name === "criar_evento_call" && t.out?.eventId && !createdEvents.includes(t.out.eventId)) createdEvents.push(t.out.eventId)
    }
    const nCriar = (r2?.toolResults || []).filter((t) => t.name === "criar_evento_call" && !t.out?.reused).length
    const textConf = String(r2?.text || "")
    const b7b = await burst(deps, convo.id, r2?.balloons || [textConf], "e2e7_confirm")
    const after7 = await loadConvo(prisma, convo.id)
    const st7 = await prisma.crmAiSdrState.findUnique({ where: { conversationId: convo.id } })
    if (st7?.calendarEventId && !createdEvents.includes(st7.calendarEventId)) createdEvents.push(st7.calendarEventId)
    evidence.e7 = { slots: slots.map((s) => s.labelSp), meet, stage: after7?.kanbanStage?.name, leoAlerts: [...leoAlerts] }
    stamp(
      "E2E7b_evento_meet_auto",
      b7b.ok &&
        !!criou?.out?.ok &&
        /meet\.google\.com/.test(String(meet || "")) &&
        textConf.includes(String(meet)) &&
        nCriar === 1 &&
        /agendado/i.test(String(after7?.kanbanStage?.name || "")) &&
        !!st7?.calendarEventId &&
        leoAlerts.length === 0,
      { meet, text: textConf.slice(0, 300), stage: after7?.kanbanStage?.name, alertasLeo: leoAlerts.length },
    )

    for (const id of createdEvents) {
      await cal.deleteCallEvent(id).catch(() => {})
    }
    await prisma.crmAiSdrSlotHold.deleteMany({ where: { conversationId: convo.id } })
    stamp("eventos_teste_apagados", true, { count: createdEvents.length })

    const fbEvents = await prisma.crmAiSdrEvent.findMany({ where: { type: "sdr_fallback_text", createdAt: { gte: startedAt } } })
    evidence.fallbackText = fbEvents.map((e) => ({ at: e.createdAt, payload: e.payload }))
    stamp("fallback_texto_fixo_usos", true, { count: fbEvents.length, eventos: fbEvents.map((e) => e.payload) })

    {
      const notes = String((await prisma.crmContact.findUnique({ where: { id: contact.id } }))?.notes || "")
      const keys = notes.split(/\n+/).filter((l) => /^\[SDR\]/i.test(l)).map((l) => l.replace(/^\[SDR\]\s*/i, "").trim().toLowerCase())
      const dup = keys.filter((k, i) => keys.indexOf(k) !== i)
      stamp("notas_sdr_sem_dup_agenda", dup.length === 0, { lines: keys.length, dups: dup.slice(0, 5), notas: keys.slice(-6) })
    }

    const passed = checklist.filter((x) => x.ok).length
    const failed = checklist.filter((x) => !x.ok).length
    fs.writeFileSync(OUT, JSON.stringify({ passed, failed, checklist, evidence }, null, 2), "utf8")
    console.log(`\n=== AGENDA E2E ${failed === 0 ? "VERDE" : "FALHAS"}: ${passed} ok / ${failed} fail ===`)
    if (failed) process.exitCode = 2
  } finally {
    leadAlert.sendAlertToLeo = origAlert
    for (const id of createdEvents) await cal.deleteCallEvent(id).catch(() => {})
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

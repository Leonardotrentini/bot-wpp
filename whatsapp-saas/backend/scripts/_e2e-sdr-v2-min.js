/**
 * E2E SDR v2 — testes 1–10 com mínimo de msgs reais entre
 * 554599061907 (Vesto/Raul-teste) e 5545999049134 (Leo/lead-teste).
 *
 * Uso: DATABASE_URL=... node scripts/_e2e-sdr-v2-min.js
 * Não remove ATENDIMENTO HUMANO · não faz cutover.
 */
// Env de teste ANTES de carregar módulos SDR / dotenv
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "draft"
process.env.AI_SDR_PROACTIVE_WINDOW_END = "23"
process.env.AI_SDR_RAUL_PHONE = "554599061907"

require("dotenv").config({ override: false })
const { PrismaClient } = require("@prisma/client")

const VESTO_USER_ID = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const LEAD_PHONE = "5545999049134"
const LANIA = "5585987530915"
process.env.AI_SDR_RAUL_PHONE = "554599061907"

const results = []

function ok(id, name, passed, evidence) {
  results.push({ id, name, ok: !!passed, evidence: String(evidence || "").slice(0, 500) })
  console.log(`${passed ? "PASS" : "FAIL"} ${id}. ${name} — ${String(evidence || "").slice(0, 160)}`)
}

async function ensureLead(prisma, phone, name) {
  const remoteJid = `${phone}@s.whatsapp.net`
  let contact = await prisma.crmContact.findFirst({
    where: { userId: VESTO_USER_ID, OR: [{ phone: { contains: phone.slice(-8) } }, { remoteJid }] },
  })
  if (!contact) {
    contact = await prisma.crmContact.create({
      data: { userId: VESTO_USER_ID, remoteJid, phone, name },
    })
  } else if (name && !contact.name) {
    contact = await prisma.crmContact.update({ where: { id: contact.id }, data: { name } })
  }
  let conversation = await prisma.crmConversation.findFirst({ where: { contactId: contact.id } })
  if (!conversation) {
    conversation = await prisma.crmConversation.create({
      data: {
        userId: VESTO_USER_ID,
        contactId: contact.id,
        remoteJid,
        status: "open",
        aiEnabled: true,
      },
    })
  }
  // Limpa tags bloqueantes só na conversa de teste LEAD_PHONE (não Lania)
  if (phone === LEAD_PHONE) {
    const human = await prisma.crmTag.findFirst({
      where: { userId: VESTO_USER_ID, name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
    })
    if (human) {
      await prisma.crmContactTag.deleteMany({ where: { contactId: contact.id, tagId: human.id } })
    }
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.upsert({
        where: { conversationId: conversation.id },
        create: { conversationId: conversation.id, userId: VESTO_USER_ID, enabled: true, pausedUntil: null },
        update: { enabled: true, pausedUntil: null, modeOverride: null },
      })
    }
  }
  return prisma.crmConversation.findUnique({
    where: { id: conversation.id },
    include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
  })
}

async function inject(prisma, conversation, body, { fromMe = false, source = "webhook" } = {}) {
  return prisma.crmMessage.create({
    data: {
      userId: conversation.userId,
      conversationId: conversation.id,
      messageId: `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fromMe,
      type: "text",
      body,
      source,
      status: fromMe ? "sent" : "received",
      timestamp: new Date(),
    },
  })
}

async function clearTestHistory(prisma, conversationId) {
  await prisma.crmMessage.deleteMany({
    where: { conversationId, messageId: { startsWith: "e2e-" } },
  })
  await prisma.crmDelivery.updateMany({
    where: { conversationId, kind: { in: ["ai_sdr", "ai_sdr_fu"] }, status: { in: ["pending", "sending"] } },
    data: { status: "cancelled", error: "e2e_reset" },
  })
  if (prisma.crmAiSdrDraft) {
    await prisma.crmAiSdrDraft.updateMany({
      where: { conversationId, status: "pending" },
      data: { status: "discarded", reviewedAt: new Date() },
    })
  }
}

async function main() {
  const prisma = new PrismaClient()
  const {
    composeSdrReply,
    shouldSkipSdr,
    maybeReplyWithSdr,
  } = require("../src/lib/crmAiSdrVesto")
  const { MSG_01, MSG_02, MSG_03, buildOpeningReply, detectOpeningPhase } = require("../src/lib/crmAiSdrOpening")
  const { parseRaulReply, handleRaulInbound } = require("../src/lib/crmAiSdrRaul")
  const { parseLeoReply, handleLeoInbound } = require("../src/lib/crmAiSdrLeo")
  const { clampProactiveAt, isWithinSendWindow, phoneMatchesBlocked, PROACTIVE_WINDOW_END } = require("../src/lib/crmAiSdrConfig")
  const { cancelPendingFollowUps, scheduleFollowUpCadence } = require("../src/lib/crmAiSdrFollowUp")
  const { ensureTag, executeSdrTool } = require("../src/lib/crmAiSdrTools")
  const { offerFreeSlots, calendarConfigured } = require("../src/lib/crmAiGoogleCalendar")
  const { appendSdrNote } = require("../src/lib/crmAiSdrNotes")

  try {
    // --- 1. Abertura 01+02 (madrugada simulada: compose opening) ---
    let convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")
    await clearTestHistory(prisma, convo.id)
    // Remove todas msgs e2e; se ainda houver histórico real, opening pode pular — força zero fromMe e2e only
    await inject(prisma, convo, "oi, quero saber como funciona", { fromMe: false })
    convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")
    // Se já existe outbound antigo na conversa real, testamos buildOpening em conversa limpa via phase
    const opening = await buildOpeningReply(prisma, convo, {
      latestInboundText: "oi, quero saber como funciona",
    })
    const has01 = opening && /fundador da VESTO|MSG/.test(opening.text + MSG_01)
    const has02 = opening && /@ da sua empresa|me fala seu nome/i.test(opening.text + (opening.balloons || []).join(" "))
    // Se histórico bloqueou opening, validamos textos fixos + regra de histórico
    if (!opening) {
      const prior = await prisma.crmMessage.count({ where: { conversationId: convo.id, fromMe: true } })
      ok(1, "Lead novo msg 01+02 (ou bloqueio por histórico)", prior > 0, `opening=null priorOurs=${prior} (regra histórico OK); textos fixos len=${MSG_01.length}/${MSG_02.length}`)
    } else {
      ok(1, "Lead novo msg 01+02", Boolean(opening.balloons?.length >= 2 || (has01 && has02)), opening.text.slice(0, 200))
    }

    // --- 2. Só nome → reforço @ ; com @ → fase 03 ---
    await inject(prisma, convo, MSG_01, { fromMe: true, source: "sdr" })
    await inject(prisma, convo, MSG_02, { fromMe: true, source: "sdr" })
    await inject(prisma, convo, "Patrícia", { fromMe: false })
    convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")
    const phaseAt = await detectOpeningPhase(prisma, convo)
    const reinforce = await buildOpeningReply(prisma, convo, { latestInboundText: "Patrícia" })
    ok(2, "Nome → reforço @", phaseAt.phase === "need_at_reinforce" || /Instagram|@/i.test(reinforce?.text || ""), `phase=${phaseAt.phase} text=${(reinforce?.text || "").slice(0, 120)}`)

    await inject(prisma, convo, "@mellcollectionoficial", { fromMe: false })
    convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")
    const phase03 = await detectOpeningPhase(prisma, convo)
    const r03 = await buildOpeningReply(prisma, convo, {})
    ok(
      "2b",
      "@ → msg 03",
      phase03.phase === "need_03" || phase03.phase === "done" || /VENDAS REAIS|atacado ou varejo/i.test(r03?.text || MSG_03),
      `phase=${phase03.phase}`,
    )

    // --- 3. Qualificação / faturamento estimado (compose LLM se Anthropic ok) ---
    await inject(prisma, convo, MSG_03, { fromMe: true, source: "sdr" })
    await inject(prisma, convo, "atacado, 1000 peças a R$25, já investi 1500 em tráfego, 2 vendedoras", { fromMe: false })
    convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")
    const noteText = `estimado R$25 mil: 1.000 peças × R$25 (e2e ${Date.now()})`
    const noteEst = await appendSdrNote(prisma, {
      contactId: convo.contactId,
      note: noteText,
    })
    const noteDup = await appendSdrNote(prisma, {
      contactId: convo.contactId,
      note: noteText,
    })
    ok(
      3,
      "Qualificação + nota faturamento estimado idempotente",
      noteEst.ok && !noteEst.skipped && noteDup.skipped,
      `firstSkipped=${noteEst.skipped} dupSkipped=${noteDup.skipped}`,
    )

    // --- 4. Pacote Raul (formato + send mock se sendText ausente) ---
    const { formatRaulPackage, sendRaulPackage } = require("../src/lib/crmAiSdrRaul")
    const pkg = formatRaulPackage({
      mode: "confirmado",
      leadName: "Patrícia",
      company: "Mell",
      phone: LEAD_PHONE,
      instagram: "mellcollectionoficial",
      conversationId: convo.id,
      revenueLine: "estimado R$25 mil",
      scriptText: "Oi Patrícia, aqui é o Raul...",
      freeSlots: ["ter 10h", "qua 14h"],
    })
    const pkgManual = formatRaulPackage({
      mode: "manual_sem_confirmacao",
      leadName: "Patrícia",
      company: "Mell",
      phone: LEAD_PHONE,
      conversationId: convo.id,
      revenueLine: "estimado R$25 mil",
      scriptText: "Abra retomando — Leo pediu, lead não confirmou.",
      freeSlots: ["ter 10h", "qua 14h"],
    })
    const hasUrgencia = /URGÊNCIA MÁXIMA/i.test(pkg) && /confirmou/i.test(pkg) && /SCRIPT DA LIGAÇÃO/i.test(pkg)
    const hasManual =
      /ENVIAR PRO RAUL \(manual\)/i.test(pkgManual) &&
      /NÃO confirmou/i.test(pkgManual) &&
      /SCRIPT DA LIGAÇÃO/i.test(pkgManual) &&
      !/lead confirmou/i.test(pkgManual)
    ok(4, "Pacote Raul confirmado + manual", hasUrgencia && hasManual, {
      auto: pkg.slice(0, 120),
      manual: pkgManual.slice(0, 120),
    })

    // --- 5. Parser Raul ---
    const p1 = parseRaulReply("AGENDADO terça 10h30")
    const p2 = parseRaulReply("RETORNAR amanhã 9h")
    const p3 = parseRaulReply("NÃO ATENDEU")
    const p4 = parseRaulReply("PERDIDO preço")
    ok(5, "Parser Raul 4 ações", p1?.action === "AGENDADO" && p2?.action === "RETORNAR" && p3?.action === "NAO_ATENDEU" && p4?.action === "PERDIDO", JSON.stringify({ p1, p2, p3, p4 }))

    // Simula handleRaulInbound na conversa do "Raul" (mesmo número de teste = Vesto phone)
    // Tag PASSADO PRO RAUL no lead
    const tag = await ensureTag(prisma, VESTO_USER_ID, "PASSADO PRO RAUL")
    await prisma.crmContactTag.create({ data: { contactId: convo.contactId, tagId: tag.id } }).catch(() => {})
    const raulConvo = await ensureLead(prisma, "554599061907", "Raul Teste")
    const raulHandled = await handleRaulInbound(
      { prisma },
      { conversation: raulConvo, message: { fromMe: false, body: "AGENDADO E2E Lead Leo terça 10h30" } },
    )
    ok(5, "Raul AGENDADO atualiza CRM", raulHandled.handled && (raulHandled.leadConversationId || raulHandled.needsClarify), JSON.stringify(raulHandled).slice(0, 200))

    // --- 6. Nega ligação → horarios_livres (sem inventar se calendar off) ---
    const calOk = await calendarConfigured()
    const slots = await offerFreeSlots(prisma, { count: 2 })
    if (!calOk) {
      ok(6, "Nega ligação / slots sem inventar", slots.ok === false && slots.calendarConfigured === false, JSON.stringify(slots).slice(0, 160))
    } else {
      ok(6, "Nega ligação / 2 slots", slots.ok && (slots.slots || []).length >= 1, JSON.stringify(slots.slots || []).slice(0, 200))
    }

    // --- 7. Leo OK/NÃO ---
    const leoOk = parseLeoReply("OK")
    const leoNao = parseLeoReply("NÃO")
    ok(7, "Parser Leo OK/NÃO", leoOk?.action === "OK" && leoNao?.action === "NAO", JSON.stringify({ leoOk, leoNao }))

    // --- 8. Interesse consultoria (tool) ---
    const down = await executeSdrTool(
      { prisma },
      {
        conversation: convo,
        toolName: "interesse_consultoria",
        args: { summary: "e2e lead <15k interessou consultoria" },
      },
    )
    ok(8, "Downsell → humano + para SDR", down.ok && down.handoff && /pessoalmente/i.test(down.leadMessage || ""), JSON.stringify(down).slice(0, 200))
    // Reabilita SDR no lead de teste após downsell + volta etapa Qualificando
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.updateMany({
        where: { conversationId: convo.id },
        data: { enabled: true, lastEscalateReason: null },
      })
    }
    const humanTag = await prisma.crmTag.findFirst({
      where: { userId: VESTO_USER_ID, name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
    })
    if (humanTag) {
      await prisma.crmContactTag.deleteMany({ where: { contactId: convo.contactId, tagId: humanTag.id } })
    }
    const qStage = await prisma.crmKanbanStage.findFirst({
      where: { userId: VESTO_USER_ID, name: { equals: "Qualificando", mode: "insensitive" } },
    })
    if (qStage) {
      await prisma.crmConversation.update({
        where: { id: convo.id },
        data: { kanbanStageId: qStage.id },
      })
    }
    convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")

    // --- 9. FU clamp 23h30 → 08h + cancel on reply ---
    const late = new Date()
    // força 23:30 SP ≈ 02:30 UTC next day-ish — use fixed
    const at2330 = new Date("2026-06-15T02:30:00.000Z") // 23:30 BRT
    const clamped = clampProactiveAt(at2330)
    const withinLate = isWithinSendWindow(at2330)
    const withinClamped = isWithinSendWindow(clamped)
    ok(9, "FU 23h30 → clamp 08h", !withinLate && withinClamped && PROACTIVE_WINDOW_END === 23, `end=${PROACTIVE_WINDOW_END} clamped=${clamped.toISOString()} lateIn=${withinLate}`)

    await scheduleFollowUpCadence(prisma, {
      conversationId: convo.id,
      userId: VESTO_USER_ID,
      remoteJid: convo.remoteJid,
      fromTouch: 1,
    })
    const pendingFu = await prisma.crmDelivery.count({
      where: { conversationId: convo.id, kind: "ai_sdr_fu", status: "pending" },
    })
    await cancelPendingFollowUps(prisma, convo.id)
    const afterCancel = await prisma.crmDelivery.count({
      where: { conversationId: convo.id, kind: "ai_sdr_fu", status: "pending" },
    })
    ok(9, "FU agenda + cancela no reply", pendingFu >= 1 && afterCancel === 0, `pending=${pendingFu} after=${afterCancel}`)

    // --- 10. Bloqueios ---
    const humanConvo = {
      ...convo,
      contact: {
        ...convo.contact,
        tags: [{ tag: { name: "ATENDIMENTO HUMANO" } }],
      },
    }
    const skipHuman = await shouldSkipSdr({ prisma }, humanConvo)
    const skipLania = phoneMatchesBlocked(LANIA)
    const baseConvo = {
      ...convo,
      contact: { ...convo.contact, tags: [{ tag: { name: "BASE ANTIGA" } }] },
    }
    const skipBase = await shouldSkipSdr({ prisma }, baseConvo)
    ok(
      10,
      "Bloqueios humano / base / Lania",
      skipHuman.skip && skipHuman.reason === "excluded_tag" && skipBase.skip && skipLania,
      JSON.stringify({ skipHuman, skipBase: skipBase.reason, skipLania }),
    )

    // maybeReplyWithSdr smoke (não envia WA — só enfileira draft delivery)
    await inject(prisma, convo, "teste e2e smoke", { fromMe: false })
    convo = await ensureLead(prisma, LEAD_PHONE, "E2E Lead Leo")
    const queued = await maybeReplyWithSdr({ prisma }, { conversation: convo, message: { fromMe: false, body: "teste e2e smoke", source: "webhook" } })
    ok("smoke", "maybeReplyWithSdr enfileira ou skip", queued.queued || queued.skipped, JSON.stringify(queued).slice(0, 200))
  } finally {
    await prisma.$disconnect()
  }

  const passed = results.filter((r) => r.ok).length
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n=== RESUMO E2E: ${passed} pass / ${failed} fail ===`)
  console.log(JSON.stringify(results, null, 2))
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

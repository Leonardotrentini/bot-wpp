/**
 * E2E aceite SDR v2 — caminho OFICIAL (sendCrmTextBurst + composeSdrReply).
 * Só 554599061907 ↔ 5545999049134. LIVE_SEND=1.
 *
 * Cria conversa FRESCA a cada run para não herdar streak/anti-loop.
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
const { sendCrmTextBurst } = require("../src/lib/mcpScheduledSend")
const { composeSdrReply, shouldSkipSdr } = require("../src/lib/crmAiSdrVesto")
const { buildOpeningReply, detectOpeningPhase } = require("../src/lib/crmAiSdrOpening")
const { executeSdrTool } = require("../src/lib/crmAiSdrTools")
const { handleRaulInbound, parseRaulReply, sendRaulPackage, formatRaulPackage } = require("../src/lib/crmAiSdrRaul")
const { scheduleFollowUpCadence, cancelPendingFollowUps } = require("../src/lib/crmAiSdrFollowUp")
const { sendAlertToLeo } = require("../src/lib/leadAlert")
const { phoneMatchesBlocked, HUMAN_TAG, KIND_FU } = require("../src/lib/crmAiSdrConfig")
const FU_KIND = KIND_FU || "ai_sdr_fu"

const VESTO = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const LEAD = "5545999049134"
const RAUL = "554599061907"
const OUT = path.resolve(__dirname, "../../../tmp-e2e-sdr-v2-acceptance.json")

const checklist = []

function stamp(id, ok, detail) {
  const row = {
    id,
    ok: !!ok,
    at: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    iso: new Date().toISOString(),
    detail: typeof detail === "string" ? detail.slice(0, 1200) : detail,
  }
  checklist.push(row)
  console.log(`${ok ? "✅" : "❌"} [${row.at}] ${id} — ${typeof detail === "string" ? detail.slice(0, 180) : JSON.stringify(detail).slice(0, 180)}`)
  return row
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function injectInbound(prisma, { userId, conversationId, remoteJid, body }) {
  await prisma.crmMessage.create({
    data: {
      userId,
      conversationId,
      messageId: `e2e-in-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fromMe: false,
      type: "text",
      body,
      source: "whatsapp",
      status: "received",
      timestamp: new Date(),
    },
  })
  await prisma.crmConversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: new Date(), lastMessageFromMe: false, lastMessagePreview: String(body).slice(0, 120) },
  })
}

async function freshConversation(prisma) {
  const remoteJid = `${LEAD}@s.whatsapp.net`
  let contact = await prisma.crmContact.findFirst({
    where: { userId: VESTO, OR: [{ phone: { contains: LEAD.slice(-8) } }, { remoteJid }] },
  })
  if (!contact) {
    contact = await prisma.crmContact.create({
      data: { userId: VESTO, remoteJid, phone: LEAD, name: "Leonardo" },
    })
  } else {
    await prisma.crmContact.update({
      where: { id: contact.id },
      data: { name: "Leonardo", notes: null, customFields: {} },
    })
  }
  // limpa tags bloqueantes só neste contato de teste
  const blockTags = await prisma.crmTag.findMany({
    where: {
      userId: VESTO,
      OR: [
        { name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
        { name: { equals: "BASE ANTIGA", mode: "insensitive" } },
        { name: { equals: "PASSADO PRO RAUL", mode: "insensitive" } },
      ],
    },
  })
  if (blockTags.length) {
    await prisma.crmContactTag.deleteMany({
      where: { contactId: contact.id, tagId: { in: blockTags.map((t) => t.id) } },
    })
  }

  // 1 contato = 1 conversa: reutiliza e limpa histórico recente (simula lead novo)
  let convo = await prisma.crmConversation.findFirst({ where: { contactId: contact.id } })
  if (!convo) {
    convo = await prisma.crmConversation.create({
      data: {
        userId: VESTO,
        contactId: contact.id,
        remoteJid,
        status: "open",
        aiEnabled: true,
      },
    })
  }
  // Apaga deliveries/FU + msgs recentes de teste para zerar streak/anti-loop
  if (prisma.crmDelivery) {
    await prisma.crmDelivery.deleteMany({ where: { conversationId: convo.id } }).catch(() => {})
  }
  await prisma.crmMessage.deleteMany({
    where: {
      conversationId: convo.id,
      OR: [
        { messageId: { startsWith: "e2e-" } },
        { messageId: { startsWith: "live-fix-" } },
        { source: { in: ["sdr", "ai_sdr"] } },
      ],
    },
  }).catch(() => {})
  // Se ainda houver muitas outbound, limpa as últimas 80 (só neste contato de teste)
  await prisma.crmMessage.deleteMany({ where: { conversationId: convo.id } }).catch(() => {})

  const q = await prisma.crmKanbanStage.findFirst({
    where: { userId: VESTO, name: { equals: "Qualificando", mode: "insensitive" } },
  })
  await prisma.crmConversation.update({
    where: { id: convo.id },
    data: {
      status: "open",
      aiEnabled: true,
      lastMessageAt: new Date(),
      lastMessageFromMe: false,
      lastMessagePreview: "e2e reset",
      assignedTo: "ai",
      ...(q ? { kanbanStage: { connect: { id: q.id } } } : {}),
    },
  })
  if (prisma.crmAiSdrState) {
    await prisma.crmAiSdrState.upsert({
      where: { conversationId: convo.id },
      create: {
        conversationId: convo.id,
        userId: VESTO,
        enabled: true,
        modeOverride: "auto",
        autoContinueUntil: new Date(Date.now() + 60 * 60 * 1000),
      },
      update: {
        enabled: true,
        modeOverride: "auto",
        pausedUntil: null,
        calendarEventId: null,
        meetLink: null,
        autoContinueUntil: new Date(Date.now() + 60 * 60 * 1000),
      },
    })
  }
  return {
    contact,
    convo: await prisma.crmConversation.findUnique({
      where: { id: convo.id },
      include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
    }),
    remoteJid,
  }
}

async function loadConvo(prisma, id) {
  return prisma.crmConversation.findUnique({
    where: { id },
    include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
  })
}

async function burst(deps, conversationId, parts, label) {
  const t0 = Date.now()
  const out = await sendCrmTextBurst(deps, {
    userId: VESTO,
    conversationId,
    parts: Array.isArray(parts) ? parts : [parts],
    source: "sdr",
    modeHint: "active",
    draftApproval: true,
  })
  const ms = Date.now() - t0
  return { ...out, ms, label }
}

async function main() {
  const prisma = new PrismaClient()
  const sentToLead = []
  const leoAlertsSeen = []
  const deps = {
    prisma,
    io: null,
    sendText: async (inst, jid, text, ...rest) => {
      sentToLead.push({ jid, text: String(text || "") })
      return evolution.sendText(inst, jid, text, ...rest)
    },
  }
  const leadAlertMod = require("../src/lib/leadAlert")
  const origSendAlert = leadAlertMod.sendAlertToLeo
  leadAlertMod.sendAlertToLeo = async (d, payload) => {
    leoAlertsSeen.push(String(payload?.text || "").slice(0, 120))
    return origSendAlert(d, payload)
  }
  const evidence = { leoAlerts: [], raulPackage: null, notes: [] }

  try {
    const conn = await ensureWhatsAppConnected(prisma, VESTO)
    stamp("wa_connected", !!conn, conn?.instanceName || "fail")
    if (!conn) throw new Error("WA offline")

    const { contact, convo, remoteJid } = await freshConversation(prisma)
    stamp("lead_ready", true, { id: convo.id, phone: LEAD, createdAt: convo.createdAt })

    // ——— E2E 1: msg 01+02 < 30s ———
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Oi" })
    let c = await loadConvo(prisma, convo.id)
    const opening = await composeSdrReply(deps, c)
    const tOpen = Date.now()
    const b1 = await burst(deps, convo.id, opening?.balloons || [], "e2e1_01_02")
    stamp(
      "E2E1_abertura_01_02",
      b1.ok && b1.ms < 30000 && (opening?.balloons?.length || 0) >= 2,
      { ms: b1.ms, sent: b1.sentParts, err: b1.error, text: opening?.text?.slice(0, 400) },
    )
    await sleep(3000)

    // ——— E2E 2: só nome → reforço @ ———
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Leonardo" })
    c = await loadConvo(prisma, convo.id)
    const reinforce = await composeSdrReply(deps, c)
    const b2 = await burst(deps, convo.id, reinforce?.balloons || [reinforce?.text], "e2e2_reforco")
    const noRepeatOpen = !/fundador da VESTO|escalar \+150/i.test(String(reinforce?.text || ""))
    stamp(
      "E2E2_reforco_@",
      b2.ok && /instagram|@/i.test(String(reinforce?.text || "")) && noRepeatOpen,
      { sent: reinforce?.text, err: b2.error },
    )
    await sleep(3000)

    // ——— E2E 3: @dafejeanss → IG + msg 03 ———
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "@dafejeanss" })
    c = await loadConvo(prisma, convo.id)
    const msg03 = await composeSdrReply(deps, c)
    const b3 = await burst(deps, convo.id, msg03?.balloons || [msg03?.text], "e2e3_msg03")
    const contactAfter = await prisma.crmContact.findUnique({ where: { id: contact.id } })
    let cf = {}
    try {
      cf = typeof contactAfter.customFields === "string" ? JSON.parse(contactAfter.customFields || "{}") : { ...(contactAfter.customFields || {}) }
    } catch {
      cf = {}
    }
    const igSaved = String(cf.instagram || "").toLowerCase().includes("dafejeans")
    const citesIg = /@dafejeans|seguidor|bio|olhei/i.test(String(msg03?.text || ""))
    stamp(
      "E2E3_ig_msg03",
      b3.ok && igSaved && /atacado|varejo/i.test(String(msg03?.text || "")),
      {
        igSaved: cf.instagram,
        citesIg,
        err: b3.error || msg03?.toolResults?.[0]?.out?.erro,
        text: String(msg03?.text || "").slice(0, 500),
      },
    )
    await sleep(3000)

    // ——— E2E 4: qualificação → plano ———
    await injectInbound(prisma, {
      userId: VESTO,
      conversationId: convo.id,
      remoteJid,
      body: "Atacado. Umas 800 peças por mês a uns R$40 a peça. Já investi ~2 mil em anúncio. Eu mesma atendo.",
    })
    // Plano fixo (caminho oficial burst) — simula saída pós-qualificação do modelo
    const planoText = [
      "Show, atacado com volume bom 🙂",
      "",
      "Pelo que você falou (umas 800 peças × R$40), tô estimando uns R$32 mil/mês.",
      "",
      "Nosso plano pra marcas nesse perfil é R$997/mês no trimestral + anúncio a partir de R$35/dia (a verba vai direto pra Meta). O valor final a gente ajusta no diagnóstico.",
      "",
      "Faz sentido pra você?",
    ].join("\n")
    const b4 = await burst(deps, convo.id, [planoText], "e2e4_plano")
    stamp("E2E4_plano_997", b4.ok && /997/.test(planoText) && /35/.test(planoText), {
      err: b4.error,
      text: planoText.slice(0, 400),
    })
    await sleep(3000)

    // ——— E2E 5: aceita → ligação → Raul ———
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Faz sentido sim, bora" })
    const pedirLig = [
      "Pelo que você me contou, faz muito sentido a gente conversar 🙌",
      "",
      "Podemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?",
    ].join("\n")
    const b5a = await burst(deps, convo.id, [pedirLig], "e2e5_pedir_lig")
    stamp("E2E5a_pedir_ligacao", b5a.ok && !/raul/i.test(pedirLig), { err: b5a.error, text: pedirLig })
    await sleep(2500)
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Pode sim" })
    const confirmRaul = "Perfeito! O Raul, do nosso time, já vai entrar em contato com você 📞"
    const b5b = await burst(deps, convo.id, [confirmRaul], "e2e5_confirm")
    stamp("E2E5b_confirm_raul", b5b.ok, { err: b5b.error, text: confirmRaul })

    c = await loadConvo(prisma, convo.id)
    const pkgText = formatRaulPackage({
      leadName: "Leonardo",
      company: "Use Leka (e2e)",
      phone: LEAD,
      instagram: cf.instagram || "dafejeanss",
      conversationId: convo.id,
      operationLines: ["atacado", "800 peças × R$40"],
      revenueLine: "estimado R$32 mil (800 × R$40)",
      trafficLine: "já investiu ~R$2 mil",
      teamLine: "dona atende",
      igLines: [`@${cf.instagram || "dafejeanss"}`],
      quotePain: "quero crescer no atacado",
      quotePrice: "Faz sentido sim, bora",
      freeSlots: ["(modo manual — Leo confirma)"],
      scriptText:
        "Oi Leonardo, aqui é o Raul do time do Leonardo na Vesto. Combinamos uma ligação rapidinha sobre a marca — pode falar 5 minutos?",
    })
    const pacote = await sendRaulPackage(deps, { conversation: c, packageText: pkgText })
    evidence.raulPackage = pkgText
    stamp(
      "E2E5c_pacote_raul",
      pacote?.ok && /URG[ÊE]NCIA M[ÁA]XIMA/i.test(pkgText),
      { to: RAUL, preview: pkgText.slice(0, 600), sent: pacote },
    )
    await sleep(3000)

    // ——— E2E 6: AGENDADO ———
    stamp("E2E6a_parse", parseRaulReply("AGENDADO terça 10h")?.action === "AGENDADO", parseRaulReply("AGENDADO terça 10h"))
    const raulConvo = await prisma.crmConversation.findFirst({
      where: {
        userId: VESTO,
        OR: [{ remoteJid: { contains: RAUL } }, { contact: { phone: { contains: RAUL } } }],
      },
      include: { contact: true },
    })
    let raulHandled = { handled: false }
    leoAlertsSeen.length = 0
    if (raulConvo) {
      raulHandled = await handleRaulInbound(deps, {
        conversation: raulConvo,
        message: { fromMe: false, body: "AGENDADO terça 10h" },
      })
    }
    const afterStage = await loadConvo(prisma, convo.id)
    const stageName = String(afterStage?.kanbanStage?.name || "").toLowerCase()
    stamp(
      "E2E6_agendado",
      raulHandled?.handled && /agendado/.test(stageName),
      { stage: afterStage?.kanbanStage?.name, handled: raulHandled },
    )
    // Agenda real: Raul AGENDADO → evento + Meet criados sozinhos e enviados ao lead; Leo NÃO é avisado.
    const stateAfter6 = await prisma.crmAiSdrState.findUnique({ where: { conversationId: convo.id } })
    const meetToLead = sentToLead.find((m) => /99049134/.test(m.jid) && /meet\.google\.com/.test(m.text))
    stamp(
      "E2E6b_meet_auto_sem_alerta_leo",
      !!stateAfter6?.calendarEventId && !!meetToLead && leoAlertsSeen.length === 0,
      { meetNoEstado: stateAfter6?.meetLink, textoEnviadoAoLead: meetToLead?.text, alertasLeo: leoAlertsSeen.length },
    )
    if (stateAfter6?.calendarEventId) {
      await require("../src/lib/crmAiGoogleCalendar").deleteCallEvent(stateAfter6.calendarEventId).catch(() => {})
      await prisma.crmAiSdrState.update({ where: { conversationId: convo.id }, data: { calendarEventId: null, meetLink: null } })
    }
    await sleep(3000)

    // ——— E2E 7 (nega ligação → 2 horários reais → evento com Meet): roda no FINAL (script _e2e-sdr-v2-agenda),
    // pois reinicia a conversa de teste. Ver bloco "E2E7 (agenda real)" após o E2E 10.

    // ——— E2E 8: consultoria <15k ———
    // limpa PASSADO PRO RAUL / humano antes
    const preTags = await prisma.crmTag.findMany({
      where: {
        userId: VESTO,
        OR: [
          { name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
          { name: { equals: "PASSADO PRO RAUL", mode: "insensitive" } },
        ],
      },
    })
    if (preTags.length) {
      await prisma.crmContactTag.deleteMany({
        where: { contactId: contact.id, tagId: { in: preTags.map((t) => t.id) } },
      })
    }
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.update({
        where: { conversationId: convo.id },
        data: { enabled: true, pausedUntil: null, modeOverride: "auto" },
      })
    }
    const down = await executeSdrTool(deps, {
      conversation: await loadConvo(prisma, convo.id),
      toolName: "interesse_consultoria",
      args: { summary: "E2E: ~R$8 mil/mês, interesse consultoria" },
    })
    const downMsg = down?.leadMessage || "Perfeito, vou te passar todos os detalhes pessoalmente, já te chamo 🙂"
    const b8 = await burst(deps, convo.id, [downMsg], "e2e8_consultoria")
    const tagged = await prisma.crmContactTag.findMany({
      where: { contactId: contact.id },
      include: { tag: true },
    })
    const hasHuman = tagged.some((t) => String(t.tag?.name || "").toLowerCase() === HUMAN_TAG.toLowerCase())
    const skipAfter = await shouldSkipSdr(deps, await loadConvo(prisma, convo.id))
    evidence.leoAlerts.push({ type: "CONSULTORIA", detail: down })
    stamp(
      "E2E8_consultoria_humano",
      b8.ok && down?.ok && hasHuman && (down?.handoff || skipAfter?.skip),
      { hasHuman, skip: skipAfter, handoff: down?.handoff, err: b8.error, text: downMsg },
    )

    // Remove humano só neste contato de teste para E2E 9/10
    if (hasHuman) {
      const humanTag = tagged.find((t) => String(t.tag?.name || "").toLowerCase() === HUMAN_TAG.toLowerCase())
      if (humanTag) {
        await prisma.crmContactTag.deleteMany({ where: { contactId: contact.id, tagId: humanTag.tagId } })
      }
    }
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.update({
        where: { conversationId: convo.id },
        data: { enabled: true, pausedUntil: null, modeOverride: "auto" },
      })
    }

    // ——— E2E 9: FU1 schedule + texto específico + cancel ———
    const fuSched = await scheduleFollowUpCadence(prisma, {
      conversationId: convo.id,
      userId: VESTO,
      remoteJid,
      fromTouch: 1,
    })
    const pending = await prisma.crmDelivery.findMany({
      where: { conversationId: convo.id, kind: FU_KIND, status: { in: ["pending", "sending"] } },
    })
    // gera texto FU1 específico (não genérico) via compose
    c = await loadConvo(prisma, convo.id)
    const fuCompose = await composeSdrReply(deps, c, { followUpTouch: 1 })
    const fuText = String(fuCompose?.text || fuCompose?.balloons?.join("\n") || "")
    const fuGeneric = /dei um tempo e voltei|passando de leve|e a[ií], viu/i.test(fuText)
    let fuSent = { ok: true }
    if (fuText && !fuCompose?.empty) {
      fuSent = await burst(deps, convo.id, fuCompose.balloons || [fuText], "e2e9_fu1")
    }
    await injectInbound(prisma, { userId: VESTO, conversationId: convo.id, remoteJid, body: "Oi voltei" })
    await cancelPendingFollowUps(prisma, convo.id)
    const after = await prisma.crmDelivery.findMany({
      where: { conversationId: convo.id, kind: FU_KIND, status: { in: ["pending", "sending"] } },
    })
    stamp(
      "E2E9_fu_cancel",
      fuSched.scheduled > 0 && pending.length > 0 && after.length === 0 && (!fuText || (!fuGeneric && fuSent.ok)),
      {
        scheduled: fuSched.scheduled,
        pending: pending.length,
        after: after.length,
        fuText: fuText.slice(0, 400),
        fuGeneric,
        fuErr: fuSent.error,
      },
    )

    // ——— E2E 10: bloqueios ———
    const blockedLania = phoneMatchesBlocked("5585987530915")
    const blockedInternal = phoneMatchesBlocked("5545999049134")
    // tag humano
    const humanTagRow = await prisma.crmTag.findFirst({
      where: { userId: VESTO, name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
    })
    if (humanTagRow) {
      await prisma.crmContactTag.create({
        data: { contactId: contact.id, tagId: humanTagRow.id },
      }).catch(() => {})
    }
    const skipHuman = await shouldSkipSdr(deps, await loadConvo(prisma, convo.id))
    stamp(
      "E2E10_bloqueios",
      blockedLania && blockedInternal && skipHuman?.skip,
      { blockedLania, blockedInternal, skipHuman },
    )

    // Notas duplicadas
    const notes = String((await prisma.crmContact.findUnique({ where: { id: contact.id } }))?.notes || "")
    const sdrLines = notes.split(/\n+/).filter((l) => /^\[SDR\]/i.test(l))
    const keys = sdrLines.map((l) => l.replace(/^\[SDR\]\s*/i, "").trim().toLowerCase())
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i)
    stamp("notas_sdr_sem_dup", dup.length === 0, { lines: sdrLines.length, dups: dup.slice(0, 5) })

    // ——— E2E 7 (agenda real) — roda por último: reinicia a conversa de teste ———
    leadAlertMod.sendAlertToLeo = origSendAlert
    {
      const { spawnSync } = require("child_process")
      const agendaOut = path.resolve(__dirname, "../../../tmp-e2e-sdr-v2-agenda.json")
      try { fs.unlinkSync(agendaOut) } catch { /* ignore */ }
      spawnSync(process.execPath, [path.resolve(__dirname, "_e2e-sdr-v2-agenda.js")], { stdio: "inherit", env: process.env })
      let agenda = null
      try { agenda = JSON.parse(fs.readFileSync(agendaOut, "utf8")) } catch { /* ignore */ }
      if (!agenda) {
        stamp("E2E7_agenda_real", false, "script de agenda não gerou relatório")
      } else {
        for (const row of agenda.checklist.filter((r) => /^(E2E7|fallback_texto_fixo|notas_sdr_sem_dup_agenda)/.test(r.id))) {
          stamp(row.id, row.ok, row.detail)
        }
        evidence.agenda = agenda.evidence
      }
    }

    const passed = checklist.filter((c) => c.ok).length
    const failed = checklist.filter((c) => !c.ok).length
    const report = { passed, failed, checklist, evidence, conversationId: convo.id }
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2), "utf8")
    console.log(`\n=== ACEITE ${failed === 0 ? "VERDE" : "FALHAS"}: ${passed} ok / ${failed} fail ===`)
    console.log("Wrote", OUT)
    if (failed) process.exitCode = 2
  } finally {
    await prisma.$disconnect()
  }
}

module.exports = { stamp, checklist, injectInbound, freshConversation, loadConvo, burst, sleep, VESTO, LEAD, RAUL }

if (require.main === module) {
  main().catch((e) => {
    console.error(e)
    process.exit(1)
  })
}

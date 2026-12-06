/**
 * E2E REAL SDR v2 — envia WhatsApp de verdade via Evolution (instância Vesto).
 * Só entre 554599061907 (Vesto/Raul-teste) e 5545999049134 (Leo/lead-teste).
 *
 * LIVE_SEND=1 railway run --service backend node scripts/_e2e-sdr-v2-live.js
 *
 * Não remove ATENDIMENTO HUMANO de leads do pipeline · não faz cutover.
 */
process.env.AI_SDR_ENABLED = "true"
process.env.AI_SDR_MODE = "draft"
process.env.AI_SDR_PROACTIVE_WINDOW_END = "23"
process.env.AI_SDR_RAUL_PHONE = "554599061907"

require("dotenv").config({ override: false })
process.env.AI_SDR_RAUL_PHONE = "554599061907"

const { PrismaClient } = require("@prisma/client")

const VESTO = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const LEAD = "5545999049134"
const LIVE = /^(1|true|yes)$/i.test(String(process.env.LIVE_SEND || "1"))
const log = []

function stamp(step, ok, detail) {
  const row = {
    at: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    iso: new Date().toISOString(),
    step,
    ok: !!ok,
    detail: typeof detail === "string" ? detail.slice(0, 800) : detail,
  }
  log.push(row)
  console.log(`${ok ? "PASS" : "FAIL"} [${row.at}] ${step} — ${typeof detail === "string" ? detail.slice(0, 160) : JSON.stringify(detail).slice(0, 160)}`)
  return row
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function ensureLead(prisma) {
  const remoteJid = `${LEAD}@s.whatsapp.net`
  let contact = await prisma.crmContact.findFirst({
    where: { userId: VESTO, OR: [{ phone: { contains: LEAD.slice(-8) } }, { remoteJid }] },
  })
  if (!contact) {
    contact = await prisma.crmContact.create({
      data: { userId: VESTO, remoteJid, phone: LEAD, name: "E2E Live Lead" },
    })
  }
  // Só limpa tags bloqueantes NESTE número de teste
  const blockTags = await prisma.crmTag.findMany({
    where: {
      userId: VESTO,
      OR: [
        { name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
        { name: { equals: "BASE ANTIGA", mode: "insensitive" } },
      ],
    },
  })
  if (blockTags.length) {
    await prisma.crmContactTag.deleteMany({
      where: { contactId: contact.id, tagId: { in: blockTags.map((t) => t.id) } },
    })
  }
  let convo = await prisma.crmConversation.findFirst({ where: { contactId: contact.id } })
  if (!convo) {
    convo = await prisma.crmConversation.create({
      data: { userId: VESTO, contactId: contact.id, remoteJid, status: "open", aiEnabled: true },
    })
  }
  const q = await prisma.crmKanbanStage.findFirst({
    where: { userId: VESTO, name: { equals: "Qualificando", mode: "insensitive" } },
  })
  if (q) {
    await prisma.crmConversation.update({ where: { id: convo.id }, data: { kanbanStageId: q.id } })
  }
  if (prisma.crmAiSdrState) {
    await prisma.crmAiSdrState.upsert({
      where: { conversationId: convo.id },
      create: { conversationId: convo.id, userId: VESTO, enabled: true, pausedUntil: null },
      update: { enabled: true, pausedUntil: null, modeOverride: null },
    })
  }
  return prisma.crmConversation.findUnique({
    where: { id: convo.id },
    include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
  })
}

async function injectInbound(prisma, convo, body) {
  await prisma.crmMessage.create({
    data: {
      userId: VESTO,
      conversationId: convo.id,
      messageId: `live-in-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      fromMe: false,
      type: "text",
      body,
      source: "webhook",
      status: "received",
      timestamp: new Date(),
    },
  })
  return prisma.crmConversation.update({
    where: { id: convo.id },
    data: { lastMessageAt: new Date(), lastMessageFromMe: false, lastMessagePreview: String(body).slice(0, 120) },
    include: { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true },
  })
}

async function main() {
  const prisma = new PrismaClient()
  const report = { live: LIVE, steps: log }
  try {
    const { MSG_01, MSG_02, MSG_03, MSG_03_Q1, REINFORCE_AT } = require("../src/lib/crmAiSdrOpening")
    const { sendCrmTextBurst } = require("../src/lib/mcpScheduledSend")
    const { formatRaulPackage, sendRaulPackage, handleRaulInbound, parseRaulReply } = require("../src/lib/crmAiSdrRaul")
    const { executeSdrTool, ensureTag, ensureStage } = require("../src/lib/crmAiSdrTools")
    const { sendAlertToLeo } = require("../src/lib/leadAlert")
    const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
    const evolution = require("../src/lib/evolution")
    const deps = {
      prisma,
      io: null,
      sendText: LIVE
        ? evolution.sendText
        : async (_i, _j, text) => ({ dry: true, text }),
      sendMedia: evolution.sendMedia,
      sendWhatsAppAudio: evolution.sendWhatsAppAudio,
    }

    const conn = await ensureWhatsAppConnected(prisma, VESTO)
    stamp("wa_connected", Boolean(conn?.instanceName), conn?.instanceName || "offline")
    if (!conn) {
      report.error = "WhatsApp desconectado"
      console.log(JSON.stringify(report, null, 2))
      process.exit(1)
    }

    let convo = await ensureLead(prisma)
    stamp("lead_ready", true, { id: convo.id, phone: LEAD })

    // --- 1) Abertura 01+02 ---
    const openBurst = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [MSG_01, MSG_02],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("1_abertura_01_02", openBurst.ok, { sent: openBurst.sentParts, err: openBurst.error, text: `${MSG_01}\n---\n${MSG_02}` })
    await sleep(2500)

    // --- 2) Nome sem @ → reforço ---
    convo = await injectInbound(prisma, convo, "Leonardo")
    const reinforce = REINFORCE_AT("Leonardo")
    const r2 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [reinforce],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("2_reforco_@", r2.ok, reinforce)
    await sleep(2500)

    // --- 3) @ → msg 03 (IG best-effort) ---
    convo = await injectInbound(prisma, convo, "@uselekaoficial")
    try {
      const { avaliarInstagram } = require("../src/lib/mcpInstagramEval")
      const ig = await avaliarInstagram(VESTO, {
        usernames: ["uselekaoficial"],
        salvar_no_contato: { contactId: convo.contactId, username: "uselekaoficial" },
      })
      stamp("3a_ig_leitura", !ig?.erro, JSON.stringify(ig).slice(0, 300))
    } catch (err) {
      stamp("3a_ig_leitura", false, err.message)
    }
    const r3 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [MSG_03, MSG_03_Q1],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("3_msg_03", r3.ok, `${MSG_03}\n---\n${MSG_03_Q1}`)
    await sleep(2500)

    // --- 4) Qualificação + faturamento ≥15k ---
    convo = await injectInbound(
      prisma,
      convo,
      "Atacado, umas 800 peças/mês a R$40, já investi uns 2 mil em tráfego, eu mesma atendo",
    )
    const fatTag = await ensureTag(prisma, VESTO, "FATURAMENTO INFORMADO")
    await prisma.crmContactTag.create({ data: { contactId: convo.contactId, tagId: fatTag.id } }).catch(() => {})
    const qual = `Show, atacado com volume bom 🙂\n\nPelo que você falou (umas 800 peças × R$40), tô estimando uns R$32 mil/mês.\n\nNosso plano pra marcas nesse perfil é R$997/mês no trimestral + anúncio a partir de R$35/dia (a verba vai direto pra Meta). O valor final a gente ajusta no diagnóstico.\n\nFaz sentido pra você?`
    const r4 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [qual],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("4_plano_997", r4.ok, qual)
    await sleep(2500)

    // --- 5) Aceita → pedido ligação ---
    convo = await injectInbound(prisma, convo, "Faz sentido sim, bora")
    const askCall = `Pelo que você me contou, faz muito sentido a gente conversar 🙌\n\nPodemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?`
    const r5 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [askCall],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("5_pedir_ligacao", r5.ok, askCall)
    await sleep(2500)

    // --- 6) Confirma → pacote Raul ---
    convo = await injectInbound(prisma, convo, "Pode sim, pode ligar")
    const confirm = `Perfeito! O Raul, do nosso time, já vai entrar em contato com você 📞`
    const r6 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [confirm],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("6_confirm_raul", r6.ok, confirm)

    const pkg = formatRaulPackage({
      leadName: "Leonardo",
      company: "Use Leka (e2e)",
      phone: LEAD,
      instagram: "uselekaoficial",
      conversationId: convo.id,
      operationLines: ["atacado", "800 peças × R$40"],
      revenueLine: "estimado R$32 mil (800 × R$40)",
      trafficLine: "já investiu ~R$2 mil",
      teamLine: "dona atende",
      igLines: ["@uselekaoficial"],
      quotePain: "quero crescer no atacado",
      quotePrice: "Faz sentido sim, bora",
      freeSlots: ["(modo manual — Leo confirma)"],
      scriptText:
        "Oi Leonardo, aqui é o Raul do time do Leonardo na Vesto. Combinamos uma ligação rapidinha, pode falar 5 minutos?",
    })
    const sentPkg = await sendRaulPackage(deps, { conversation: convo, packageText: pkg })
    stamp("6b_pacote_raul", sentPkg.ok, { to: sentPkg.to, preview: pkg.slice(0, 400) })
    report.raulPackage = pkg
    await sleep(2000)

    // --- 7) AGENDADO terça 10h ---
    const raulConvo = await prisma.crmConversation.findFirst({
      where: {
        userId: VESTO,
        OR: [{ remoteJid: { contains: "554599061907" } }, { contact: { phone: { contains: "554599061907" } } }],
      },
      include: { contact: true },
    })
    const agendadoBody = "AGENDADO terça 10h"
    stamp("7a_parse_raul", parseRaulReply(agendadoBody)?.action === "AGENDADO", parseRaulReply(agendadoBody))
    let raulOut = { handled: false }
    if (raulConvo) {
      raulOut = await handleRaulInbound(deps, {
        conversation: raulConvo,
        message: { fromMe: false, body: agendadoBody },
      })
    }
    stamp("7_agendado_crm", Boolean(raulOut.handled), raulOut)
    report.leoAlerts = report.leoAlerts || []
    report.leoAlerts.push("CRIAR EVENTO (via handleRaulInbound se calendar off)")

    // --- 8) Lead nega ligação → AGENDAR CALL ---
    // reset parcial: nova thread sintética no mesmo contato
    convo = await injectInbound(prisma, convo, "Agora não quero ligação, prefiro marcar uma call quinta de manhã")
    const manual = await executeSdrTool(deps, {
      conversation: await prisma.crmConversation.findUnique({
        where: { id: convo.id },
        include: { contact: true },
      }),
      toolName: "pedir_agendamento_manual",
      args: {
        dia: "quinta",
        periodo: "manhã",
        resumo: "E2E: negou ligação, pediu call quinta manhã. Fat. ~32k atacado.",
        empresa: "Use Leka e2e",
      },
    })
    const leadMsg = manual.leadMessage || "Perfeito! Vou confirmar o horário e já te mando o link da chamada 🙂"
    const r8 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [leadMsg],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("8_negar_ligacao_agendar", manual.ok && r8.ok, { tool: manual, sent: leadMsg })
    report.leoAlerts.push("🗓️ AGENDAR CALL — (enviado via pedir_agendamento_manual)")

    // --- 9) <15k consultoria ---
    // limpa humano do teste, aplica interesse_consultoria
    const human = await prisma.crmTag.findFirst({
      where: { userId: VESTO, name: { equals: "ATENDIMENTO HUMANO", mode: "insensitive" } },
    })
    if (human) await prisma.crmContactTag.deleteMany({ where: { contactId: convo.contactId, tagId: human.id } })
    if (prisma.crmAiSdrState) {
      await prisma.crmAiSdrState.updateMany({
        where: { conversationId: convo.id },
        data: { enabled: true },
      })
    }
    convo = await injectInbound(prisma, convo, "Fatura uns 8 mil por mês, tenho interesse nessa consultoria")
    const down = await executeSdrTool(deps, {
      conversation: await prisma.crmConversation.findUnique({
        where: { id: convo.id },
        include: { contact: true },
      }),
      toolName: "interesse_consultoria",
      args: { summary: "E2E: ~R$8 mil/mês, interesse consultoria" },
    })
    const downMsg = down.leadMessage
    const r9 = await sendCrmTextBurst(deps, {
      userId: VESTO,
      conversationId: convo.id,
      parts: [downMsg],
      source: "sdr",
      modeHint: "auto",
    })
    stamp("9_consultoria_downsell", down.ok && down.handoff && r9.ok, { down, sent: downMsg })
    report.leoAlerts.push("💼 Interesse consultoria (via interesse_consultoria)")

    // limpa tag humana do número de teste ao final para não sujar próximo teste
    if (human) {
      await prisma.crmContactTag.deleteMany({ where: { contactId: convo.contactId, tagId: human.id } })
      if (prisma.crmAiSdrState) {
        await prisma.crmAiSdrState.updateMany({
          where: { conversationId: convo.id },
          data: { enabled: true, lastEscalateReason: null },
        })
      }
    }

    const failed = log.filter((x) => !x.ok).length
    stamp("resumo", failed === 0, `${log.filter((x) => x.ok).length} pass / ${failed} fail`)
    report.failed = failed
    console.log("\n=== LOG COMPLETO ===")
    console.log(JSON.stringify(report, null, 2))
    process.exit(failed ? 1 : 0)
  } catch (err) {
    console.error(err)
    stamp("fatal", false, err.message)
    console.log(JSON.stringify({ steps: log, error: err.message }, null, 2))
    process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
}

main()

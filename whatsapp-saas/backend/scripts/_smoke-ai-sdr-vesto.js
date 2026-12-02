/**
 * Smoke SDR Vesto — sem enviar WhatsApp a leads reais.
 * Valida: Anthropic, gates, etapa Agendado, holds de agenda, compose dry-run.
 */
require("dotenv").config()
const { PrismaClient } = require("@prisma/client")

const VESTO_USER_ID = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const TEST_LEAD_PHONE = "5545999049134"

async function main() {
  process.env.AI_SDR_ENABLED = process.env.AI_SDR_ENABLED || "true"
  process.env.AI_SDR_MODE = "draft"

  const { anthropicConfigured, callSdrModel } = require("../src/lib/crmAiAnthropic")
  const { resolveStageBetween } = require("../src/lib/crmAiSdrTools")
  const { offerFreeSlots, calendarConfigured } = require("../src/lib/crmAiGoogleCalendar")
  const {
    isSdrGloballyEnabled,
    getSdrMode,
    loadKnowledgeText,
    composeSdrReply,
  } = require("../src/lib/crmAiSdrVesto")

  const report = {
    passo0_anthropic: false,
    knowledge: false,
    gates: false,
    stage_agendado: false,
    calendar_configured: calendarConfigured(),
    slots: false,
    compose_dry: false,
    errors: [],
  }

  if (!anthropicConfigured()) {
    report.errors.push("ANTHROPIC_API_KEY ausente")
    console.log(JSON.stringify(report, null, 2))
    process.exit(1)
  }

  try {
    const ping = await callSdrModel({
      model: "claude-sonnet-5-5",
      maxTokens: 32,
      messages: [{ role: "user", content: "ok" }],
      systemBlocks: [{ type: "text", text: "Responda só: ok" }],
    })
    report.passo0_anthropic = Boolean(ping?.id || ping?.content != null)
    report.ping_cost = ping.costUsd
    report.ping_model = ping.model
  } catch (err) {
    report.errors.push(`anthropic: ${err.message}`)
  }

  const kb = loadKnowledgeText()
  report.knowledge = kb.includes("Vesto") && kb.includes("Raio-X")
  report.gates = isSdrGloballyEnabled() && getSdrMode() === "draft"

  const prisma = new PrismaClient()
  try {
    const stage = await resolveStageBetween(prisma, VESTO_USER_ID)
    report.stage_agendado = Boolean(stage?.id) && /agendado/i.test(stage.name)

    const slots = await offerFreeSlots(prisma, { count: 2 })
    report.slots = Boolean(slots?.ok && slots.slots?.length >= 1)
    report.slot_sample = slots?.slots?.slice(0, 2)

    // Dry compose em conversa de teste (se existir), sem enviar
    const contact = await prisma.crmContact.findFirst({
      where: {
        userId: VESTO_USER_ID,
        OR: [
          { phone: { contains: TEST_LEAD_PHONE.slice(-8) } },
          { remoteJid: { contains: TEST_LEAD_PHONE } },
        ],
      },
      include: { conversation: true },
    })
    if (contact?.conversation) {
      const composed = await composeSdrReply(
        { prisma, io: null },
        { ...contact.conversation, contact },
      )
      report.compose_dry = Boolean(composed?.text || composed?.handoff || composed?.empty)
      report.compose_preview = String(composed?.text || composed?.reason || "").slice(0, 180)
      report.compose_cost = composed?.costUsd
      report.compose_model = composed?.model
    } else {
      report.compose_dry = "skipped_no_test_conversation"
    }
  } catch (err) {
    report.errors.push(err.message)
  } finally {
    await prisma.$disconnect()
  }

  console.log(JSON.stringify(report, null, 2))
  if (report.errors.length) process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

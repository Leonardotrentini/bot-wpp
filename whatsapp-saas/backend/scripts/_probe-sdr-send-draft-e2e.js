/**
 * E2E: cria rascunho 3 partes + sendDraft(acceptAndContinue) no número de teste.
 */
require("dotenv").config({ override: false })
const { PrismaClient } = require("@prisma/client")

const VESTO = process.env.AI_SDR_USER_ID || "cmwehh3490rbpmt01rfyypirl"
const CONV = process.env.SDR_TEST_CONVERSATION_ID || "cmwehzvl80rermt017ewlpm9z"

async function main() {
  process.env.AI_SDR_ENABLED = "true"
  process.env.AI_SDR_ACTIVE_TYPING_MIN_MS = process.env.AI_SDR_ACTIVE_TYPING_MIN_MS || "700"
  process.env.AI_SDR_ACTIVE_TYPING_MAX_MS = process.env.AI_SDR_ACTIVE_TYPING_MAX_MS || "1000"

  const prisma = new PrismaClient()
  const evolution = require("../src/lib/evolution")
  const { sendDraft } = require("../src/lib/crmAiSdrVesto")

  try {
    await prisma.crmMessage.create({
      data: {
        userId: VESTO,
        conversationId: CONV,
        messageId: `sdr-draft-probe-${Date.now()}`,
        fromMe: false,
        type: "text",
        body: "[probe] lead pergunta de novo — draft e2e",
        source: "webhook",
        status: "received",
        timestamp: new Date(),
      },
    })
    await prisma.crmConversation.update({
      where: { id: CONV },
      data: {
        lastMessageFromMe: false,
        lastMessageAt: new Date(),
        lastMessagePreview: "lead pergunta draft e2e",
      },
    })
    await prisma.crmAiSdrDraft.updateMany({
      where: { conversationId: CONV, status: { in: ["pending", "blocked"] } },
      data: { status: "superseded" },
    })

    const draft = await prisma.crmAiSdrDraft.create({
      data: {
        userId: VESTO,
        conversationId: CONV,
        originalText:
          "Parte A do rascunho (e2e).\n\nParte B do rascunho (e2e).\n\nParte C — pergunta final e2e?",
        status: "pending",
        model: "probe",
        meta: {
          balloons: [
            "Parte A do rascunho (e2e).",
            "Parte B do rascunho (e2e).",
            "Parte C — pergunta final e2e?",
          ],
        },
      },
    })

    const deps = {
      prisma,
      io: null,
      sendText: evolution.sendText,
      sendMedia: evolution.sendMedia,
      sendWhatsAppAudio: evolution.sendWhatsAppAudio,
      fetchChatMessages: evolution.fetchChatMessages,
      findMessageById: evolution.findMessageById,
    }

    const t0 = Date.now()
    const out = await sendDraft(deps, {
      draftId: draft.id,
      userId: VESTO,
      acceptAndContinue: true,
    })
    const state = await prisma.$queryRawUnsafe(
      `SELECT "modeOverride", "autoContinueUntil" FROM "CrmAiSdrState" WHERE "conversationId" = $1`,
      CONV,
    )
    const updated = await prisma.crmAiSdrDraft.findUnique({ where: { id: draft.id } })
    console.log(
      JSON.stringify(
        {
          ok: true,
          out,
          elapsedMs: Date.now() - t0,
          under1min: Date.now() - t0 < 60_000,
          draftStatus: updated?.status,
          autoContinueUntil: state?.[0]?.autoContinueUntil || out.autoContinueUntil || null,
          modeOverride: state?.[0]?.modeOverride || null,
        },
        null,
        2,
      ),
    )
    if (!out?.ok || out.sentParts !== 3) process.exitCode = 2
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          error: err.message,
          blockReason: err.blockReason || null,
          code: err.code || null,
        },
        null,
        2,
      ),
    )
    process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

main()

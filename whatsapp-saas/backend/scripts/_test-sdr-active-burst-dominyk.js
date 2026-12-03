/**
 * Simula o caso Dominyk: lead ativo + rascunho 3 partes → pré-voo libera e
 * burst não aplica cooldown 2h (gap só de digitação).
 *
 * Uso: node scripts/_test-sdr-active-burst-dominyk.js
 * (sem WA real — valida gate + split + política; opcional LIVE=1 com conversationId)
 */
/* eslint-disable no-console */
process.env.AI_SDR_ACTIVE_TYPING_MIN_MS = process.env.AI_SDR_ACTIVE_TYPING_MIN_MS || "50"
process.env.AI_SDR_ACTIVE_TYPING_MAX_MS = process.env.AI_SDR_ACTIVE_TYPING_MAX_MS || "80"
process.env.AI_SDR_SKIP_WINDOW_CHECK = process.env.AI_SDR_SKIP_WINDOW_CHECK || "1"

const assert = require("assert")
const path = require("path")

async function unitGate() {
  const {
    assessOutboundBurstGate,
    isActiveConversation,
  } = require("../src/lib/mcpScheduledSend")
  const { splitBalloons } = require("../src/lib/crmAiSdrVesto")

  const draftText = [
    "Oi Dominyk, tudo bem?",
    "Vi que você chegou pelo anúncio da Vesto.",
    "Qual o faturamento aproximado da sua loja hoje?",
  ].join("\n\n")
  const balloons = splitBalloons(draftText)
  assert.strictEqual(balloons.length, 3, `esperava 3 balões, veio ${balloons.length}`)

  const now = Date.now()
  const conversation = {
    id: "cmwsh2zu20fedpc011130jt7z",
    userId: "user-vesto",
    lastMessageFromMe: false,
    lastMessageAt: new Date(now - 3 * 60 * 1000),
  }

  const prisma = {
    crmMessage: {
      findFirst: async ({ where }) => {
        if (where.fromMe === false) {
          return { timestamp: new Date(now - 3 * 60 * 1000) }
        }
        return { timestamp: new Date(now - 10 * 60 * 1000) }
      },
      count: async () => 1,
    },
    scheduledMessage: {
      count: async () => 0,
    },
  }

  const active = await isActiveConversation(prisma, conversation)
  assert.strictEqual(active, true, "conversa deveria ser ativa (última do lead)")

  const gate = await assessOutboundBurstGate(prisma, conversation, {
    partsCount: balloons.length,
    modeHint: "auto",
  })
  assert.strictEqual(gate.ok, true, `gate deveria liberar: ${gate.error || ""}`)
  assert.strictEqual(gate.isActive, true, "gate.isActive")

  // Proativo (sem inbound recente): cooldown 2h deve travar se última msg nossa há 5 min
  const proactiveConvo = {
    id: "proactive-1",
    userId: "user-vesto",
    lastMessageFromMe: true,
    lastMessageAt: new Date(now - 5 * 60 * 1000),
  }
  const prismaProactive = {
    crmMessage: {
      findFirst: async ({ where }) => {
        if (where.fromMe === false) {
          return { timestamp: new Date(now - 3 * 60 * 60 * 1000) }
        }
        return { timestamp: new Date(now - 5 * 60 * 1000) }
      },
      count: async () => 0,
    },
    scheduledMessage: { count: async () => 0 },
  }
  const gatePro = await assessOutboundBurstGate(prismaProactive, proactiveConvo, {
    partsCount: 1,
    modeHint: "auto",
  })
  assert.strictEqual(gatePro.ok, false, "proativo com outbound recente deveria bloquear")
  assert.ok(
    /2h|cooldown|menos de 2h/i.test(String(gatePro.error || gatePro.code)),
    `erro cooldown: ${gatePro.error}`,
  )

  console.log(
    JSON.stringify(
      {
        ok: true,
        balloons: balloons.length,
        activeGate: { ok: gate.ok, isActive: gate.isActive },
        proactiveBlocked: { ok: gatePro.ok, code: gatePro.code, error: gatePro.error },
        note: "3 partes liberadas em conversa ativa; 2h só no proativo",
      },
      null,
      2,
    ),
  )
}

async function liveBurst() {
  const conversationId = process.env.SDR_TEST_CONVERSATION_ID || "cmwsh2zu20fedpc011130jt7z"
  const { PrismaClient } = require("@prisma/client")
  const prisma = new PrismaClient()
  try {
    const {
      assessOutboundBurstGate,
      isActiveConversation,
    } = require("../src/lib/mcpScheduledSend")
    const convo = await prisma.crmConversation.findUnique({ where: { id: conversationId } })
    if (!convo) {
      console.log(JSON.stringify({ live: false, reason: "conversation_not_found", conversationId }))
      return
    }
    const active = await isActiveConversation(prisma, convo)
    const gate = await assessOutboundBurstGate(prisma, convo, { partsCount: 3, modeHint: "auto" })
    console.log(
      JSON.stringify(
        {
          live: true,
          conversationId,
          active,
          gate,
          lastMessageFromMe: convo.lastMessageFromMe,
          lastMessageAt: convo.lastMessageAt,
        },
        null,
        2,
      ),
    )
  } finally {
    await prisma.$disconnect()
  }
}

async function main() {
  process.chdir(path.join(__dirname, ".."))
  await unitGate()
  if (process.env.LIVE === "1") {
    await liveBurst()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

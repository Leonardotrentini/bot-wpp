/**
 * E2E alerta de lead Qualificando (VESTO OFICIAL):
 * 1) Simula 3 leads A/B/C (mock, sem WhatsApp)
 * 2) Envia 1 alerta REAL TESTE para 5545999049134
 *
 * Uso: node scripts/_e2e-lead-alert.js
 *      SKIP_REAL=1 node scripts/_e2e-lead-alert.js   # só mock
 */
const { execSync } = require("child_process")

function loadEnv() {
  if (!process.env.DATABASE_URL || process.env.DATABASE_URL.includes("railway.internal")) {
    const pg = JSON.parse(
      execSync("railway variables --service Postgres --json", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    )
    process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_PUBLIC_URL não encontrado no Railway")
  }
  // Evolution keys (envio real) — backend service
  if (!process.env.EVOLUTION_API_KEY || !process.env.EVOLUTION_2_API_KEY) {
    const backend = JSON.parse(
      execSync("railway variables --service backend --json", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
    )
    for (const k of [
      "EVOLUTION_BASE_URL",
      "EVOLUTION_API_KEY",
      "EVOLUTION_2_BASE_URL",
      "EVOLUTION_2_API_KEY",
      "EVOLUTION_INSTANCE_TOKEN",
    ]) {
      if (backend[k] && !process.env[k]) process.env[k] = backend[k]
    }
  }
}

loadEnv()

const { prisma } = require("../src/lib/prisma")
const {
  VESTO_USER_ID,
  LEO_PHONE,
  simulateLeadAlerts,
  sendAlertToLeo,
  buildLeadAlertPayload,
} = require("../src/lib/leadAlert")
const { ensureWhatsAppConnected } = require("../src/lib/whatsappConnection")
const { sendText } = require("../src/lib/evolution")

async function main() {
  console.log("=== Simulação A/B/C (mock, sem WA) ===\n")
  const sims = await simulateLeadAlerts({}, { kinds: ["A", "B", "C"] })
  for (const s of sims) {
    console.log(`--- Lead ${s.kind} · classe ${s.classe} · ${s.score} pts ---\n`)
    console.log(s.message)
    console.log("\n")
  }

  if (process.env.SKIP_REAL === "1") {
    console.log("SKIP_REAL=1 — envio real omitido.")
    return
  }

  console.log("=== Envio REAL TESTE →", LEO_PHONE, "===\n")
  const conn = await ensureWhatsAppConnected(prisma, VESTO_USER_ID)
  if (!conn) throw new Error("WhatsApp VESTO desconectado")

  const deps = { prisma, sendText }
  const fakeContact = {
    id: "lead-alert-teste",
    name: "Lead Fictício TESTE",
    phone: "5511988776655",
    pushName: null,
    customFields: {},
  }
  const built = await buildLeadAlertPayload(deps, {
    userId: VESTO_USER_ID,
    conversation: { id: "lead-alert-teste-cv", contactId: fakeContact.id },
    contact: fakeContact,
    since: new Date(),
    forceTest: "TESTE",
  })

  // Registra LeadAlert sent (sem contato real)
  const row = await prisma.leadAlert.create({
    data: {
      userId: VESTO_USER_ID,
      contactId: (
        await prisma.crmContact.findFirst({
          where: { userId: VESTO_USER_ID },
          select: { id: true },
        })
      )?.id || "missing",
      conversationId: (
        await prisma.crmConversation.findFirst({
          where: { userId: VESTO_USER_ID },
          select: { id: true },
        })
      )?.id || "missing",
      status: "pending",
      fingerprint: `teste:${Date.now()}`,
      score: built.score,
      classe: built.classe,
      messageText: built.messageText,
      extraction: built.extraction,
      igSnapshot: built.ig,
      payload: { ...built.payload, teste: true },
    },
  })

  if (row.contactId === "missing" || row.conversationId === "missing") {
    await prisma.leadAlert.delete({ where: { id: row.id } }).catch(() => {})
    throw new Error("Conta VESTO sem contato/conversa para registrar LeadAlert")
  }

  const sendResult = await sendAlertToLeo(deps, {
    userId: VESTO_USER_ID,
    text: built.messageText,
    test: true,
  })

  await prisma.leadAlert.update({
    where: { id: row.id },
    data: {
      status: sendResult.ok ? "sent" : "error",
      error: sendResult.ok ? null : String(sendResult.error || "").slice(0, 500),
      sentAt: sendResult.ok ? new Date() : null,
      providerMessageId: sendResult.messageId || null,
    },
  })

  console.log(built.messageText)
  console.log("\n--- resultado ---")
  console.log(JSON.stringify({ alertId: row.id, ...sendResult, classe: built.classe, score: built.score }, null, 2))
}

main()
  .catch((err) => {
    console.error("FAIL:", err?.message || err)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {})
  })

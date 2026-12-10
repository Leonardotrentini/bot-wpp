/**
 * Diagnóstico SÓ LEITURA de uma conversa do SDR (nenhum update/insert/delete, nenhum envio).
 *   node scripts/_diag-sdr-conversa.js <conversationId> [desdeISO]
 * Mostra: mensagens (origem, horário WhatsApp x horário de gravação), fila de envios (CrmDelivery)
 * e eventos do SDR (CrmAiSdrEvent). Telefones mascarados.
 */
const { PrismaClient } = require("@prisma/client")

const prisma = new PrismaClient()
const mask = (s) => String(s || "").replace(/\d(?=\d{4})/g, "•")
const t = (d) => (d ? new Date(d).toISOString().slice(11, 23) : "—")
const cut = (s, n = 70) => String(s || "").replace(/\s+/g, " ").slice(0, n)

async function main() {
  const id = process.argv[2]
  const since = new Date(process.argv[3] || Date.now() - 24 * 3600 * 1000)
  if (!id) throw new Error("uso: node scripts/_diag-sdr-conversa.js <conversationId> [desdeISO]")
  const conv = await prisma.crmConversation.findUnique({ where: { id }, select: { id: true, remoteJid: true, createdAt: true } })
  console.log("conversa", conv?.id, mask(conv?.remoteJid), "criada", conv?.createdAt?.toISOString())

  const msgs = await prisma.crmMessage.findMany({
    where: { conversationId: id, timestamp: { gte: since } },
    orderBy: { timestamp: "asc" },
    select: { fromMe: true, source: true, timestamp: true, createdAt: true, body: true },
  })
  console.log("\nMENSAGENS (wa=horário WhatsApp · gravada=quando entrou no CRM)")
  for (const m of msgs) console.log(`${m.fromMe ? "nós " : "lead"} src=${String(m.source || "-").padEnd(8)} wa=${t(m.timestamp)} gravada=${t(m.createdAt)} | ${cut(m.body)}`)

  const dels = await prisma.crmDelivery.findMany({
    where: { conversationId: id, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    select: { kind: true, sourceId: true, status: true, error: true, createdAt: true, scheduledAt: true, sentAt: true, updatedAt: true, body: true },
  })
  console.log("\nFILA DE ENVIOS (criada · agendada · enviada · última mudança)")
  for (const d of dels) {
    console.log(`${String(d.kind).padEnd(16)} ${String(d.sourceId || "").padEnd(14)} ${String(d.status).padEnd(14)} criada=${t(d.createdAt)} agendada=${t(d.scheduledAt)} enviada=${t(d.sentAt)} mudou=${t(d.updatedAt)} erro=${cut(d.error, 60)} | ${cut(d.body, 50)}`)
  }

  if (prisma.crmAiSdrEvent) {
    const evs = await prisma.crmAiSdrEvent.findMany({
      where: { conversationId: id, createdAt: { gte: since } },
      orderBy: { createdAt: "asc" },
      select: { type: true, payload: true, createdAt: true, model: true },
    })
    console.log("\nEVENTOS DO SDR")
    for (const e of evs) console.log(`${t(e.createdAt)} ${String(e.type).padEnd(20)} ${e.model || ""} ${cut(JSON.stringify(e.payload || {}), 140)}`)
  }
}

main()
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())

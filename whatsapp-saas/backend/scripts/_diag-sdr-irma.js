/**
 * Diagnóstico SÓ LEITURA: a conversa recebeu linhas de uma conversa-irmã (LID) unificada?
 *   node scripts/_diag-sdr-irma.js <conversationId> <desdeISO> <ateISO>
 * Mostra o remoteJid bruto de cada mensagem do lead e os eventos do SDR do período cujo
 * conversationId não é desta conversa nem existe mais. Telefones/LIDs mascarados.
 */
const { PrismaClient } = require("@prisma/client")

const prisma = new PrismaClient()
const mask = (s) => String(s || "").replace(/\d(?=\d{4})/g, "•")
const t = (d) => (d ? new Date(d).toISOString().slice(11, 23) : "—")

async function main() {
  const [id, from, to] = process.argv.slice(2)
  const since = new Date(from)
  const until = new Date(to)
  const msgs = await prisma.crmMessage.findMany({
    where: { conversationId: id, timestamp: { gte: since, lte: until } },
    orderBy: { timestamp: "asc" },
    select: { id: true, fromMe: true, timestamp: true, raw: true, body: true, messageId: true },
  })
  console.log("MENSAGENS: jid bruto do evento")
  for (const m of msgs) {
    const k = m.raw?.key || m.raw?.data?.key || {}
    console.log(`${m.fromMe ? "nós " : "lead"} ${t(m.timestamp)} id=${m.id.slice(-6)} jid=${mask(k.remoteJid)} alt=${mask(k.remoteJidAlt || k.senderPn || "")} | ${String(m.body || "").slice(0, 40)}`)
  }

  const evs = await prisma.crmAiSdrEvent.findMany({
    where: { createdAt: { gte: since, lte: until } },
    orderBy: { createdAt: "asc" },
    select: { conversationId: true, contactId: true, type: true, payload: true, createdAt: true },
  })
  const ids = [...new Set(evs.map((e) => e.conversationId).filter(Boolean))]
  const alive = new Set((await prisma.crmConversation.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((c) => c.id))
  const contact = (await prisma.crmConversation.findUnique({ where: { id }, select: { contactId: true } }))?.contactId
  console.log("\nEVENTOS DO SDR NO PERÍODO (todas as conversas): conversa apagada ou do mesmo contato")
  for (const e of evs) {
    const gone = e.conversationId && !alive.has(e.conversationId)
    const same = e.conversationId === id
    const sameContact = contact && e.contactId === contact
    if (!gone && !same && !sameContact) continue
    console.log(`${t(e.createdAt)} conv=${String(e.conversationId).slice(-6)} ${same ? "(esta)" : gone ? "(APAGADA)" : "(outra, mesmo contato)"} ${e.type} ${JSON.stringify(e.payload || {}).slice(0, 100)}`)
  }

  const dels = await prisma.crmDelivery.findMany({
    where: { conversationId: id, createdAt: { gte: since, lte: until } },
    select: { id: true, kind: true, remoteJid: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  })
  console.log("\nFILA: jid de destino de cada linha")
  for (const d of dels) console.log(`${t(d.createdAt)} ${d.kind.padEnd(16)} destino=${mask(d.remoteJid)}`)
}

main()
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())

/**
 * Diagnóstico SÓ LEITURA da fila de envios (só contagens, sem conteúdo nem telefone).
 *   node scripts/_diag-fila.js <conversationId>
 * Reproduz a seleção do pickEligibleDeliveries (lote 5 → 20 candidatos por conversationId asc)
 * e diz se a conversa entra nos candidatos.
 */
const { PrismaClient } = require("@prisma/client")

const prisma = new PrismaClient()

async function main() {
  const id = process.argv[2]
  const now = new Date()
  const due = await prisma.crmDelivery.findMany({
    where: { status: "pending", scheduledAt: { lte: now } },
    orderBy: [{ conversationId: "asc" }, { createdAt: "asc" }],
    select: { conversationId: true, kind: true, createdAt: true, scheduledAt: true },
  })
  const convs = [...new Set(due.map((d) => d.conversationId))]
  const byKind = {}
  for (const d of due) byKind[d.kind] = (byKind[d.kind] || 0) + 1
  const old = due.filter((d) => now - d.scheduledAt > 3600_000).length
  console.log(`pendentes vencidas: ${due.length} em ${convs.length} conversas · por tipo ${JSON.stringify(byKind)} · vencidas há >1h: ${old}`)
  const first20 = due.slice(0, 20)
  console.log(`candidatos do lote (20 primeiros): ${new Set(first20.map((d) => d.conversationId)).size} conversas; a da Carol entra? ${first20.some((d) => d.conversationId === id)}`)
  const pos = due.findIndex((d) => d.conversationId === id)
  console.log(`posição da 1ª linha da Carol na ordenação: ${pos}`)
  const sending = await prisma.crmDelivery.count({ where: { status: "sending" } })
  console.log(`linhas em "sending" agora: ${sending}`)
}

main()
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())

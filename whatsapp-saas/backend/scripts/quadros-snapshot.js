/**
 * Fotografia do Kanban por conta (somente leitura) para comparar antes/depois da migração dos quadros.
 *   node scripts/quadros-snapshot.js out.json
 *   node scripts/quadros-snapshot.js --compare antes.json depois.json
 * Por conta: ids das etapas na ordem (sortOrder, id), nome/cor/isDefault, contatos por etapa e "Sem estágio".
 */
require("dotenv").config()
const fs = require("fs")

async function snapshot() {
  const { PrismaClient } = require("@prisma/client")
  const prisma = new PrismaClient()
  try {
    const stages = await prisma.$queryRawUnsafe(
      `SELECT id, "userId", name, color, "sortOrder", "isDefault", "updatedAt" FROM "CrmKanbanStage" ORDER BY "userId", "sortOrder", id`,
    )
    const counts = await prisma.$queryRawUnsafe(
      `SELECT "userId", COALESCE("kanbanStageId", '__sem_estagio__') AS sid, count(*)::int AS n FROM "CrmConversation" GROUP BY 1, 2`,
    )
    const convIds = await prisma.$queryRawUnsafe(`SELECT md5(string_agg(id || ':' || COALESCE("kanbanStageId",'-') || ':' || "kanbanOrder", ',' ORDER BY id)) AS h, count(*)::int AS n FROM "CrmConversation"`)
    const contacts = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "CrmContact"`)
    const accounts = {}
    const acc = (u) => (accounts[u] ||= { etapas: [], contatosPorEtapa: {} })
    for (const s of stages) {
      acc(s.userId).etapas.push({ id: s.id, nome: s.name, cor: s.color, ordem: s.sortOrder, isDefault: s.isDefault, updatedAt: s.updatedAt })
    }
    for (const c of counts) acc(c.userId).contatosPorEtapa[c.sid] = c.n
    return { geradoEm: new Date().toISOString(), totais: { etapas: stages.length, conversas: convIds[0].n, contatos: contacts[0].n, hashConversas: convIds[0].h }, contas: accounts }
  } finally {
    await prisma.$disconnect()
  }
}

function compare(a, b) {
  const diffs = []
  const ids = new Set([...Object.keys(a.contas), ...Object.keys(b.contas)])
  let contasOk = 0
  for (const u of ids) {
    const x = a.contas[u]
    const y = b.contas[u]
    if (!x || !y) {
      diffs.push({ conta: u, erro: "conta ausente num dos lados" })
      continue
    }
    const ex = JSON.stringify(x.etapas)
    const ey = JSON.stringify(y.etapas)
    const cx = JSON.stringify(Object.entries(x.contatosPorEtapa).sort())
    const cy = JSON.stringify(Object.entries(y.contatosPorEtapa).sort())
    if (ex !== ey) diffs.push({ conta: u, erro: "etapas (ids/ordem/nome/cor/isDefault) diferentes" })
    if (cx !== cy) diffs.push({ conta: u, erro: "contatos por etapa diferentes" })
    if (ex === ey && cx === cy) contasOk++
  }
  const totaisOk = JSON.stringify(a.totais) === JSON.stringify(b.totais)
  return { contas: ids.size, contasIdenticas: contasOk, totaisAntes: a.totais, totaisDepois: b.totais, totaisIdenticos: totaisOk, diferencas: diffs, resultado: diffs.length === 0 && totaisOk ? "PASSOU (100%)" : "FALHOU" }
}

;(async () => {
  if (process.argv[2] === "--compare") {
    const r = compare(JSON.parse(fs.readFileSync(process.argv[3], "utf8")), JSON.parse(fs.readFileSync(process.argv[4], "utf8")))
    console.log(JSON.stringify(r, null, 2))
    process.exit(r.resultado.startsWith("PASSOU") ? 0 : 1)
  }
  const snap = await snapshot()
  fs.writeFileSync(process.argv[2] || "quadros-snapshot.json", JSON.stringify(snap, null, 1))
  console.log(`ok: ${Object.keys(snap.contas).length} contas, ${snap.totais.etapas} etapas, ${snap.totais.conversas} conversas`)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})

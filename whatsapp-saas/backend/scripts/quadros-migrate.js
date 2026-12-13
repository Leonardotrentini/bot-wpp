/**
 * Migração dos Quadros (idempotente, não destrutiva).
 *   node scripts/quadros-migrate.js            → dry-run: mostra o que faria (nada é gravado)
 *   node scripts/quadros-migrate.js --apply    → DDL (IF NOT EXISTS) + backfill do quadro "Principal"
 *   node scripts/quadros-migrate.js --rollback → remove quadroId/CrmQuadro/flag (rode o código antigo antes)
 * Usa DATABASE_URL do ambiente.
 */
require("dotenv").config()
const fs = require("fs")
const path = require("path")
const { PrismaClient } = require("@prisma/client")

const DIR = path.join(__dirname, "..", "prisma", "migrations", "20261213200000_quadros")

function splitSql(sql) {
  const out = []
  let cur = ""
  let inDollar = false
  for (const line of sql.split(/\r?\n/)) {
    if (/^\s*--/.test(line) && !inDollar) continue
    cur += line + "\n"
    const n = (line.match(/\$\$/g) || []).length
    if (n % 2 === 1) inDollar = !inDollar
    if (!inDollar && /;\s*$/.test(line)) {
      if (cur.trim()) out.push(cur.trim())
      cur = ""
    }
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

async function main() {
  const mode = process.argv.includes("--apply") ? "apply" : process.argv.includes("--rollback") ? "rollback" : "dry"
  const prisma = new PrismaClient()
  try {
    if (mode === "dry") {
      const [col] = await prisma.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='CrmKanbanStage' AND column_name='quadroId'`,
      )
      const users = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "User"`)
      const stages = await prisma.$queryRawUnsafe(
        col.n ? `SELECT count(*)::int AS n FROM "CrmKanbanStage" WHERE "quadroId" IS NULL` : `SELECT count(*)::int AS n FROM "CrmKanbanStage"`,
      )
      console.log(JSON.stringify({ mode, colunaQuadroIdExiste: Boolean(col.n), contas: users[0].n, etapasSemQuadro: stages[0].n }, null, 2))
      return
    }
    const file = mode === "apply" ? "migration.sql" : "rollback.sql"
    const stmts = splitSql(fs.readFileSync(path.join(DIR, file), "utf8"))
    for (const s of stmts) {
      const n = await prisma.$executeRawUnsafe(s)
      console.log(`[${mode}] ${s.split("\n")[0].slice(0, 90)} → ${n}`)
    }
    console.log(`[${mode}] ok (${stmts.length} comandos)`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

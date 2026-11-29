/** Aplica migration sendMode + seed VESTO/outros. */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")

const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
const { PrismaClient } = require("@prisma/client")
const sql = fs.readFileSync(
  path.join(__dirname, "../prisma/migrations/20261129120000_meta_send_mode/migration.sql"),
  "utf8",
)

async function main() {
  const prisma = new PrismaClient()
  try {
    const parts = sql
      .split(/;\s*\n/)
      .map((s) =>
        s
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim(),
      )
      .filter(Boolean)
    for (const stmt of parts) {
      // eslint-disable-next-line no-await-in-loop
      await prisma.$executeRawUnsafe(stmt.endsWith(";") ? stmt : `${stmt};`)
      console.log("ok:", stmt.slice(0, 100).replace(/\s+/g, " "))
    }
    const counts = await prisma.$queryRaw`
      SELECT "sendMode", COUNT(*)::int AS n
      FROM "MetaIntegration"
      GROUP BY "sendMode"
      ORDER BY n DESC
    `
    console.log(JSON.stringify({ applied: true, counts }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

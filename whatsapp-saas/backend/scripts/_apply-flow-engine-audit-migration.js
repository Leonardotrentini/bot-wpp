/** Aplica migration 20261129193000_flow_engine_audit_fixes via DATABASE_PUBLIC_URL. */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")
const { Client } = require("pg")

const pg = JSON.parse(
  execSync("railway variables --service Postgres --json", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
)
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
if (!process.env.DATABASE_URL) throw new Error("DATABASE_PUBLIC_URL missing")

const sqlPath = path.join(
  __dirname,
  "..",
  "prisma",
  "migrations",
  "20261129193000_flow_engine_audit_fixes",
  "migration.sql",
)
const sql = fs.readFileSync(sqlPath, "utf8")

async function main() {
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  await client.connect()
  try {
    await client.query("BEGIN")
    await client.query(sql)
    // Marca migration no histórico Prisma se a tabela existir
    await client.query(`
      INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
      SELECT gen_random_uuid()::text, '', NOW(), '20261129193000_flow_engine_audit_fixes', NULL, NULL, NOW(), 1
      WHERE NOT EXISTS (
        SELECT 1 FROM "_prisma_migrations" WHERE migration_name = '20261129193000_flow_engine_audit_fixes'
      )
    `).catch(() => {})
    await client.query("COMMIT")
    const cols = await client.query(`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'CrmFlowRun' AND column_name IN ('triggerKey','variantIndex','deliveryId','stageBeforeId','stageAfterId')
      ORDER BY column_name
    `)
    console.log(JSON.stringify({ ok: true, crmFlowRunCols: cols.rows.map((r) => r.column_name) }))
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {})
    throw e
  } finally {
    await client.end()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

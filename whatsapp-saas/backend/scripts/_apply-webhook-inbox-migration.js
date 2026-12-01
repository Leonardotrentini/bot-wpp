/** Aplica migration WebhookInbox + cooldowns no Postgres público. */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")
const { Client } = require("pg")

async function main() {
  const pg = JSON.parse(execSync("railway variables -s Postgres -e production --json", { encoding: "utf8" }))
  const url = pg.DATABASE_PUBLIC_URL
  if (!url) throw new Error("DATABASE_PUBLIC_URL ausente no serviço Postgres")
  const sqlPath = path.join(
    __dirname,
    "../prisma/migrations/20261201210000_webhook_inbox_cooldowns/migration.sql",
  )
  const sql = fs.readFileSync(sqlPath, "utf8")
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: false } })
  await client.connect()
  await client.query(sql)
  const r = await client.query(`SELECT to_regclass('public."WebhookInbox"') AS t`)
  const cols = await client.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'WhatsAppConnection'
      AND column_name IN ('lastSoftRestartAt','lastBackfillAt','lastChatActivityBackfillAt')
    ORDER BY column_name
  `)
  console.log(
    JSON.stringify({
      ok: true,
      table: r.rows[0].t,
      cooldownCols: cols.rows.map((x) => x.column_name),
    }),
  )
  await client.end()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

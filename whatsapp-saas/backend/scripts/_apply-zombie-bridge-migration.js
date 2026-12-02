const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")
const { Client } = require("pg")

async function main() {
  const pg = JSON.parse(execSync("railway variables -s Postgres -e production --json", { encoding: "utf8" }))
  const sql = fs.readFileSync(
    path.join(__dirname, "../prisma/migrations/20261202010000_zombie_bridge_mode/migration.sql"),
    "utf8",
  )
  const client = new Client({ connectionString: pg.DATABASE_PUBLIC_URL, ssl: { rejectUnauthorized: false } })
  await client.connect()
  await client.query(sql)
  const cols = await client.query(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name = 'WhatsAppConnection'
      AND column_name IN ('bridgeMode','needsReconnectQr','lastMessageUpdateAt','bridgeModeAt','needsReconnectQrAt','lastZombieAlertAt')
    ORDER BY 1
  `)
  console.log(JSON.stringify({ ok: true, cols: cols.rows.map((r) => r.column_name) }))
  await client.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

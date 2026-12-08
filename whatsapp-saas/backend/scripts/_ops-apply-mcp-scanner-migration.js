/**
 * Aplica migration do scanner + cria/rotaciona role readonly.
 * Uso: DATABASE_URL=... node scripts/_ops-apply-mcp-scanner-migration.js
 */
const crypto = require("crypto")
const { Client } = require("pg")

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL required")
  const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  await client.connect()
  console.log("connected", new URL(process.env.DATABASE_URL).host)

  const statements = [
    `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "scannerEnabled" BOOLEAN NOT NULL DEFAULT false`,
    `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "scannerEnabledAt" TIMESTAMP(3)`,
    `CREATE TABLE IF NOT EXISTS "ScannerAccessLog" (
      "id" TEXT NOT NULL,
      "actorEmail" TEXT NOT NULL,
      "actorUserId" TEXT,
      "tool" TEXT NOT NULL,
      "accountId" TEXT,
      "paramsJson" JSONB,
      "resultCount" INTEGER NOT NULL DEFAULT 0,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ScannerAccessLog_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE INDEX IF NOT EXISTS "ScannerAccessLog_actorEmail_createdAt_idx" ON "ScannerAccessLog"("actorEmail", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ScannerAccessLog_accountId_createdAt_idx" ON "ScannerAccessLog"("accountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ScannerAccessLog_createdAt_idx" ON "ScannerAccessLog"("createdAt")`,
    `DO $$ BEGIN
      ALTER TABLE "ScannerAccessLog"
        ADD CONSTRAINT "ScannerAccessLog_actorUserId_fkey"
        FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$`,
    `ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "sentBySource" TEXT`,
    `ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "sentByUserId" TEXT`,
    `ALTER TABLE "CrmMessage" ADD COLUMN IF NOT EXISTS "flowId" TEXT`,
    `CREATE INDEX IF NOT EXISTS "CrmMessage_userId_timestamp_idx" ON "CrmMessage"("userId", "timestamp")`,
    `CREATE INDEX IF NOT EXISTS "CrmMessage_conversationId_createdAt_idx" ON "CrmMessage"("conversationId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "CrmMessage_sentByUserId_idx" ON "CrmMessage"("sentByUserId")`,
    `CREATE INDEX IF NOT EXISTS "CrmMessage_flowId_idx" ON "CrmMessage"("flowId")`,
  ]

  for (const sql of statements) {
    try {
      await client.query(sql)
      console.log("ok", sql.slice(0, 60).replace(/\s+/g, " "))
    } catch (e) {
      console.error("FAIL", sql.slice(0, 60), e.message)
      throw e
    }
  }

  // verify
  const verify = await client.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='CrmMessage' AND column_name='sentBySource'`,
  )
  console.log("verify_sentBySource", verify.rows)

  const pass = crypto.randomBytes(24).toString("base64url")
  const exists = await client.query(`SELECT 1 AS x FROM pg_roles WHERE rolname = 'vesto_scanner_ro'`)
  const esc = pass.replace(/'/g, "''")
  if (!exists.rowCount) {
    await client.query(`CREATE ROLE vesto_scanner_ro WITH LOGIN PASSWORD '${esc}'`)
    console.log("role_created")
  } else {
    await client.query(`ALTER ROLE vesto_scanner_ro WITH PASSWORD '${esc}'`)
    console.log("role_password_rotated")
  }

  await client.query(`GRANT CONNECT ON DATABASE railway TO vesto_scanner_ro`)
  await client.query(`GRANT USAGE ON SCHEMA public TO vesto_scanner_ro`)
  await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO vesto_scanner_ro`)
  await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO vesto_scanner_ro`)

  const u = new URL(process.env.DATABASE_URL)
  u.username = "vesto_scanner_ro"
  u.password = pass
  console.log(`READONLY_URL=${u.toString()}`)
  await client.end()
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

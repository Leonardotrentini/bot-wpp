/**
 * Teste de deploy com sobreposição: dispara mensagens SÓ para número interno
 * (5545999049134) durante o deploy e confirma que nenhuma se perde no CRM.
 *
 * Uso:
 *   node scripts/_test-deploy-overlap-internal.js --prepare
 *   node scripts/_test-deploy-overlap-internal.js --fire --count=12 --intervalMs=2000
 *   node scripts/_test-deploy-overlap-internal.js --verify --token=TOKEN
 *
 * Ou all-in-one (dispara em paralelo enquanto espera o caller terminar o deploy):
 *   node scripts/_test-deploy-overlap-internal.js --during-deploy --count=15
 */
const { execSync, spawn } = require("child_process")
const crypto = require("crypto")

function loadVars(service) {
  try {
    return JSON.parse(execSync(`railway variables --service ${service} --json`, { encoding: "utf8" }))
  } catch {
    return {}
  }
}

const args = process.argv.slice(2)
const getArg = (name, def) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split("=").slice(1).join("=") : def
}
const has = (name) => args.includes(`--${name}`)

const INTERNAL = "5545999049134"
const USER_ID = "cmwehh3490rbpmt01rfyypirl"
const INSTANCE = "vesto-cmwehh3490rbpmt01rfyypirl"
const HOST = "secondary"

const pg = loadVars("Postgres")
const be = loadVars("backend")
for (const k of Object.keys(be)) {
  if (k.startsWith("EVOLUTION") && be[k] != null) process.env[k] = String(be[k])
}
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL || pg.DATABASE_URL

const { PrismaClient } = require("@prisma/client")
const { bindInstanceHost, sendText } = require("../src/lib/evolution")
const { isInternalNotifyPhone } = require("../src/lib/internalNotify")

function token() {
  return getArg("token", null) || `depoverlap-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
}

async function fireOne(prisma, runToken, seq) {
  const body = `[DEPLOY-TEST] ${runToken} #${seq} ${new Date().toISOString()}`
  if (!isInternalNotifyPhone(INTERNAL)) {
    throw new Error("INTERNAL phone not allowlisted — abort")
  }
  bindInstanceHost(INSTANCE, HOST)
  const resp = await sendText(INSTANCE, INTERNAL, body)
  const messageId = resp?.key?.id || resp?.messageId || resp?.data?.key?.id || null
  await prisma.deployOverlapProbe
    ?.create?.({ data: { token: runToken, seq, body, messageId, sentAt: new Date() } })
    .catch(() => null)
  return { seq, body, messageId, ok: true }
}

async function verify(prisma, runToken) {
  // Mensagens fromMe no CRM do Leonardo → contato interno
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000)
  const msgs = await prisma.crmMessage.findMany({
    where: {
      conversation: { userId: USER_ID },
      fromMe: true,
      body: { contains: `[DEPLOY-TEST] ${runToken}` },
      timestamp: { gte: since },
    },
    orderBy: { timestamp: "asc" },
    select: { body: true, messageId: true, timestamp: true, source: true },
  })
  const seqs = msgs
    .map((m) => {
      const m2 = String(m.body || "").match(/#(\d+)/)
      return m2 ? Number(m2[1]) : null
    })
    .filter((n) => n != null)
  return {
    token: runToken,
    found: msgs.length,
    seqs,
    bodies: msgs.map((m) => m.body),
  }
}

async function main() {
  if (!isInternalNotifyPhone(INTERNAL)) {
    console.error(JSON.stringify({ ok: false, error: "phone_not_internal" }))
    process.exit(1)
  }

  const prisma = new PrismaClient()
  const count = Math.max(1, Math.min(40, Number(getArg("count", "12"))))
  const intervalMs = Math.max(500, Number(getArg("intervalMs", "2000")))
  const runToken = token()

  if (has("prepare")) {
    // Garante schema inbox (já aplicado) + health
    const healthUrl = `https://${be.RAILWAY_PUBLIC_DOMAIN || "backend-production-7a466.up.railway.app"}/health`
    const res = await fetch(healthUrl)
    const json = await res.json()
    console.log(JSON.stringify({ ok: res.ok, health: json, token: runToken }, null, 2))
    await prisma.$disconnect()
    return
  }

  if (has("verify")) {
    const t = getArg("token", null)
    if (!t) throw new Error("--token= required for verify")
    const result = await verify(prisma, t)
    const expected = Number(getArg("expected", "0")) || result.found
    const missing = []
    if (expected > 0) {
      for (let i = 1; i <= expected; i += 1) if (!result.seqs.includes(i)) missing.push(i)
    }
    console.log(
      JSON.stringify(
        {
          ok: missing.length === 0 && result.found > 0,
          expected: expected || null,
          missing,
          ...result,
        },
        null,
        2,
      ),
    )
    await prisma.$disconnect()
    process.exit(missing.length ? 2 : 0)
  }

  // --fire ou --during-deploy
  console.log(
    JSON.stringify({
      start: true,
      token: runToken,
      count,
      intervalMs,
      to: INTERNAL,
      instance: INSTANCE,
      mode: has("during-deploy") ? "during-deploy" : "fire",
    }),
  )

  const results = []
  for (let i = 1; i <= count; i += 1) {
    try {
      const r = await fireOne(prisma, runToken, i)
      results.push(r)
      console.log(JSON.stringify({ sent: r }))
    } catch (err) {
      results.push({ seq: i, ok: false, error: err?.message || String(err) })
      console.error(JSON.stringify({ sentFail: { seq: i, error: err?.message || String(err) } }))
    }
    if (i < count) await new Promise((r) => setTimeout(r, intervalMs))
  }

  // Espera ingest webhook/CRM
  await new Promise((r) => setTimeout(r, 15_000))
  const checked = await verify(prisma, runToken)
  const missing = []
  for (let i = 1; i <= count; i += 1) if (!checked.seqs.includes(i)) missing.push(i)

  const summary = {
    ok: missing.length === 0,
    token: runToken,
    sentOk: results.filter((r) => r.ok).length,
    sentFail: results.filter((r) => !r.ok).length,
    crmFound: checked.found,
    missing,
    messagesSentToLeads: 0,
    onlyInternal: true,
  }
  console.log(JSON.stringify(summary, null, 2))
  await prisma.$disconnect()
  process.exit(missing.length ? 2 : 0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

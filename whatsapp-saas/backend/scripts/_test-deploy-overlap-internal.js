/**
 * Teste de deploy com sobreposição — SOMENTE número interno.
 *
 * HARD LIMITS (obrigatórios):
 * - no máximo 10 mensagens
 * - intervalo 20–30s
 * - para automaticamente quando o deploy do backend fica SUCCESS/FAILED/CRASHED
 * - sem setInterval / sem loop infinito / sem schedule no CRM
 *
 * Uso:
 *   node scripts/_test-deploy-overlap-internal.js --during-deploy
 *   node scripts/_test-deploy-overlap-internal.js --verify --token=TOKEN --expected=N
 */
const { execSync } = require("child_process")
const crypto = require("crypto")

const HARD_MAX = 10
const HARD_INTERVAL_MIN_MS = 20_000
const HARD_INTERVAL_MAX_MS = 30_000
const INTERNAL = "5545999049134"
const INSTANCE = "vesto-cmwehh3490rbpmt01rfyypirl"
const HOST = "secondary"
const USER_ID = "cmwehh3490rbpmt01rfyypirl"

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

const pg = loadVars("Postgres")
const be = loadVars("backend")
for (const k of Object.keys(be)) {
  if (k.startsWith("EVOLUTION") && be[k] != null) process.env[k] = String(be[k])
}
process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL || pg.DATABASE_URL

const { PrismaClient } = require("@prisma/client")
const { bindInstanceHost, sendText } = require("../src/lib/evolution")
const { isInternalNotifyPhone } = require("../src/lib/internalNotify")

function clampCount(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return HARD_MAX
  return Math.min(HARD_MAX, Math.floor(n))
}

function clampInterval(raw) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return 25_000
  return Math.max(HARD_INTERVAL_MIN_MS, Math.min(HARD_INTERVAL_MAX_MS, Math.floor(n)))
}

function newToken() {
  return `depoverlap-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
}

function latestBackendDeploy() {
  try {
    const raw = execSync("railway deployment list --service backend --json", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    const j = JSON.parse(raw)
    const arr = Array.isArray(j) ? j : j.deployments || []
    return arr[0] || null
  } catch (err) {
    return { error: err?.message || String(err) }
  }
}

function deployTerminal(status) {
  const s = String(status || "").toUpperCase()
  return ["SUCCESS", "FAILED", "CRASHED", "REMOVED", "CANCELED", "CANCELLED"].includes(s)
}

async function verify(prisma, runToken, expected) {
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000)
  const msgs = await prisma.crmMessage.findMany({
    where: {
      conversation: { userId: USER_ID },
      fromMe: true,
      body: { contains: `[DEPLOY-TEST] ${runToken}` },
      timestamp: { gte: since },
    },
    orderBy: { timestamp: "asc" },
    select: { body: true, messageId: true, timestamp: true },
  })
  const seqs = msgs
    .map((m) => {
      const m2 = String(m.body || "").match(/#(\d+)/)
      return m2 ? Number(m2[1]) : null
    })
    .filter((n) => n != null)
  const missing = []
  const exp = Number(expected) || 0
  if (exp > 0) {
    for (let i = 1; i <= exp; i += 1) if (!seqs.includes(i)) missing.push(i)
  }
  return {
    ok: exp > 0 ? missing.length === 0 && msgs.length >= exp : msgs.length > 0,
    token: runToken,
    found: msgs.length,
    seqs,
    missing,
    expected: exp || null,
  }
}

async function main() {
  if (!isInternalNotifyPhone(INTERNAL)) {
    console.error(JSON.stringify({ ok: false, error: "phone_not_internal" }))
    process.exit(1)
  }

  const prisma = new PrismaClient()

  if (has("verify")) {
    const t = getArg("token", null)
    if (!t) throw new Error("--token= required")
    const result = await verify(prisma, t, getArg("expected", "0"))
    console.log(JSON.stringify(result, null, 2))
    await prisma.$disconnect()
    process.exit(result.ok ? 0 : 2)
  }

  // Qualquer modo de envio usa os hard limits.
  const count = clampCount(getArg("count", String(HARD_MAX)))
  const intervalMs = clampInterval(getArg("intervalMs", "25000"))
  const runToken = getArg("token", null) || newToken()
  const watchDeploy = has("during-deploy") || has("fire") || has("watch-deploy")

  const startDeploy = latestBackendDeploy()
  console.log(
    JSON.stringify({
      start: true,
      token: runToken,
      count,
      intervalMs,
      hardMax: HARD_MAX,
      hardIntervalMs: [HARD_INTERVAL_MIN_MS, HARD_INTERVAL_MAX_MS],
      to: INTERNAL,
      instance: INSTANCE,
      watchDeploy,
      deployAtStart: startDeploy
        ? { id: startDeploy.id, status: startDeploy.status, commit: startDeploy.meta?.commitHash }
        : null,
    }),
  )

  bindInstanceHost(INSTANCE, HOST)
  const results = []
  let stopReason = "completed_count"

  for (let i = 1; i <= count; i += 1) {
    if (watchDeploy) {
      const d = latestBackendDeploy()
      const st = String(d?.status || "")
      // Para se o deploy atual (ou o mais recente) já terminou DEPOIS de pelo menos 1 envio
      // e o status é terminal — evita continuar no overlap longo.
      if (i > 1 && deployTerminal(st) && d?.id && startDeploy?.id && d.id === startDeploy.id) {
        stopReason = `deploy_${st.toLowerCase()}`
        console.log(JSON.stringify({ stop: true, reason: stopReason, atSeq: i, deployId: d.id }))
        break
      }
      // Se um deploy novo já concluiu (id mudou e terminal), também para.
      if (i > 1 && d?.id && startDeploy?.id && d.id !== startDeploy.id && deployTerminal(st)) {
        stopReason = `new_deploy_${st.toLowerCase()}`
        console.log(JSON.stringify({ stop: true, reason: stopReason, atSeq: i, deployId: d.id }))
        break
      }
      // Se o deploy que estávamos acompanhando virou SUCCESS/FAILED no mesmo id
      if (i > 1 && startDeploy?.id && d?.id === startDeploy.id && deployTerminal(st) && st !== "DEPLOYING" && st !== "BUILDING") {
        stopReason = `deploy_${st.toLowerCase()}`
        console.log(JSON.stringify({ stop: true, reason: stopReason, atSeq: i, deployId: d.id }))
        break
      }
    }

    const body = `[DEPLOY-TEST] ${runToken} #${i}/${count} ${new Date().toISOString()}`
    try {
      const resp = await sendText(INSTANCE, INTERNAL, body)
      const messageId = resp?.key?.id || resp?.messageId || resp?.data?.key?.id || null
      const row = { seq: i, body, messageId, ok: true }
      results.push(row)
      console.log(JSON.stringify({ sent: row }))
    } catch (err) {
      const row = { seq: i, ok: false, error: err?.message || String(err) }
      results.push(row)
      console.error(JSON.stringify({ sentFail: row }))
    }

    if (i >= count) break
    // Sleep interruptível: checa deploy a cada 2s durante a espera
    const waitUntil = Date.now() + intervalMs
    while (Date.now() < waitUntil) {
      if (watchDeploy) {
        const d = latestBackendDeploy()
        const st = String(d?.status || "")
        if (
          deployTerminal(st) &&
          d?.id &&
          ((startDeploy?.id && d.id === startDeploy.id) ||
            (startDeploy?.id && d.id !== startDeploy.id))
        ) {
          // Só para no meio do wait se o deploy já saiu de BUILDING/DEPLOYING
          if (!["BUILDING", "DEPLOYING", "WAITING", "INITIALIZING"].includes(st)) {
            stopReason = `deploy_${st.toLowerCase()}_during_wait`
            console.log(JSON.stringify({ stop: true, reason: stopReason, afterSeq: i, deployId: d.id }))
            i = count // força saída do for
            break
          }
        }
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
  }

  await new Promise((r) => setTimeout(r, 12_000))
  const checked = await verify(prisma, runToken, results.filter((r) => r.ok).length)
  const summary = {
    ok: checked.missing.length === 0,
    stopReason,
    token: runToken,
    attempted: results.length,
    sentOk: results.filter((r) => r.ok).length,
    sentFail: results.filter((r) => !r.ok).length,
    crmFound: checked.found,
    missing: checked.missing,
    hardMax: HARD_MAX,
    messagesSentToLeads: 0,
    onlyInternal: true,
  }
  console.log(JSON.stringify(summary, null, 2))
  await prisma.$disconnect()
  process.exit(summary.ok ? 0 : 2)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

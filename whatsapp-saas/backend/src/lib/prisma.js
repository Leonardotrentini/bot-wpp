const { PrismaClient } = require("@prisma/client")

/**
 * Railway containers report many host CPUs; Prisma default pool is ~cpus*2+1
 * and can open ~100 connections, starving the app under load.
 *
 * SEMPRE capeia connection_limit (não só quando ausente). Em 2026-12-04 produção
 * tinha connection_limit=97 → pool timeout → webhookInbox.create falhou em cascata
 * (mensagens no celular, CRM "conectado" sem ingestão). Ver docs/sync-rootcause-phase1-*.md
 */
const PRISMA_POOL_CAP = Math.max(
  5,
  Math.min(60, Number(process.env.PRISMA_CONNECTION_LIMIT_CAP || 40)),
)

function withPrismaPoolLimits(url) {
  if (!url || typeof url !== "string") return url
  let next = url
  if (/[?&]connection_limit=/i.test(next)) {
    next = next.replace(/([?&]connection_limit=)(\d+)/i, `$1${PRISMA_POOL_CAP}`)
  } else {
    const join = next.includes("?") ? "&" : "?"
    next = `${next}${join}connection_limit=${PRISMA_POOL_CAP}`
  }
  if (!/[?&]pool_timeout=/i.test(next)) {
    next += `${next.includes("?") ? "&" : "?"}pool_timeout=30`
  }
  if (!/[?&]connect_timeout=/i.test(next)) {
    next += `&connect_timeout=10`
  }
  return next
}

if (process.env.DATABASE_URL) {
  process.env.DATABASE_URL = withPrismaPoolLimits(process.env.DATABASE_URL)
}

const prisma = new PrismaClient()

module.exports = { prisma, withPrismaPoolLimits }

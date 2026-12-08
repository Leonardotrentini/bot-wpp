/**
 * Cliente Prisma somente leitura para o MCP scanner.
 * Exige DATABASE_URL_READONLY — sem fallback para DATABASE_URL.
 */
const { PrismaClient } = require("@prisma/client")
const { withPrismaPoolLimits } = require("./prisma")

let prismaReadonly = null
let bootError = null

function getReadonlyDatabaseUrl() {
  return String(process.env.DATABASE_URL_READONLY || "").trim()
}

function assertReadonlyConfigured() {
  const url = getReadonlyDatabaseUrl()
  if (!url) {
    const err = new Error(
      "DATABASE_URL_READONLY ausente: o MCP scanner não sobe sem conexão somente leitura.",
    )
    err.code = "SCANNER_READONLY_MISSING"
    throw err
  }
  return url
}

function getPrismaReadonly() {
  if (bootError) throw bootError
  if (prismaReadonly) return prismaReadonly
  try {
    const url = assertReadonlyConfigured()
    prismaReadonly = new PrismaClient({
      datasources: { db: { url: withPrismaPoolLimits(url) } },
    })
    return prismaReadonly
  } catch (err) {
    bootError = err
    throw err
  }
}

function isScannerReadonlyReady() {
  try {
    assertReadonlyConfigured()
    return true
  } catch {
    return false
  }
}

module.exports = {
  getPrismaReadonly,
  assertReadonlyConfigured,
  isScannerReadonlyReady,
  getReadonlyDatabaseUrl,
}

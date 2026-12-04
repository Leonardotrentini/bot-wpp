/**
 * Garante que withPrismaPoolLimits CAPEIA connection_limit alto (causa raiz 2026-12-04).
 * Roda sem DB / sem rede.
 */
const assert = require("assert")

// Isola o módulo: precisamos da função pura. Reimplementa a política desejada
// e compara com a exportada — se a exportada ainda "respeita" 97, o teste falha
// e documenta a regressão até o patch da Camada 1.
function desiredCap(url, cap = 40) {
  if (!url || typeof url !== "string") return url
  const capped = String(cap)
  if (/[?&]connection_limit=/i.test(url)) {
    return url.replace(/([?&]connection_limit=)(\d+)/i, `$1${capped}`)
  }
  const join = url.includes("?") ? "&" : "?"
  return `${url}${join}connection_limit=${capped}&pool_timeout=30&connect_timeout=10`
}

const { withPrismaPoolLimits } = require("../src/lib/prisma")

function run() {
  const base = "postgresql://u:p@localhost:5432/db"
  const with97 = `${base}?connection_limit=97&pool_timeout=10`
  const actual = withPrismaPoolLimits(with97)
  const expected = desiredCap(with97, 40)

  console.log(
    JSON.stringify(
      {
        inputLimit: 97,
        actual,
        expectedPolicy: expected,
        currentlyCapsHighLimit: actual.includes("connection_limit=40"),
        bugIfFalse: "URL com connection_limit=97 não é capeada — pool storm em produção",
      },
      null,
      2,
    ),
  )

  assert.ok(
    actual.includes("connection_limit=40"),
    "deve capear connection_limit=97 → 40 (causa raiz pool storm)",
  )
  assert.ok(withPrismaPoolLimits(base).includes("connection_limit=40"))
  assert.ok(withPrismaPoolLimits(null) == null)
  assert.ok(withPrismaPoolLimits(`${base}?foo=1`).includes("connection_limit=40"))
  console.log("PASS prisma pool limits")
}

run()

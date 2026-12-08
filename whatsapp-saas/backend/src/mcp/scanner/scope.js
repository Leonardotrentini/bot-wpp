const { slugify } = require("./mask")

/**
 * Resolve conta (User) a partir de id | slug | nome | telefone conectado.
 * Valida scannerEnabled. Única porta de entrada para accountId nas tools.
 *
 * @param {import("@prisma/client").PrismaClient} db
 * @param {string} conta
 * @param {{ requireEnabled?: boolean }} [opts]
 */
async function scannerScope(db, conta, opts = {}) {
  const requireEnabled = opts.requireEnabled !== false
  const q = String(conta || "").trim()
  if (!q) {
    return { ok: false, erro: "Parâmetro conta é obrigatório." }
  }

  const matches = []

  const byId = await db.user.findUnique({
    where: { id: q },
    select: accountSelect(),
  })
  if (byId) matches.push(byId)

  if (!matches.length) {
    const digits = q.replace(/\D/g, "")
    if (digits.length >= 8) {
      const byPhone = await db.whatsAppConnection.findMany({
        where: {
          OR: [
            { phoneDigits: { contains: digits } },
            { phone: { contains: digits } },
          ],
        },
        take: 10,
        select: { user: { select: accountSelect() } },
      })
      for (const row of byPhone) {
        if (row.user) matches.push(row.user)
      }
    }
  }

  if (!matches.length) {
    const byName = await db.user.findMany({
      where: { name: { equals: q, mode: "insensitive" } },
      take: 10,
      select: accountSelect(),
    })
    matches.push(...byName)
  }

  if (!matches.length) {
    const slugQ = slugify(q)
    if (slugQ) {
      const candidates = await db.user.findMany({
        where: {
          OR: [
            { email: { startsWith: slugQ, mode: "insensitive" } },
            { name: { contains: q, mode: "insensitive" } },
          ],
        },
        take: 30,
        select: accountSelect(),
      })
      for (const u of candidates) {
        if (slugify(u.name) === slugQ || slugify(u.email.split("@")[0]) === slugQ) {
          matches.push(u)
        }
      }
    }
  }

  const unique = dedupeUsers(matches)
  if (!unique.length) {
    return { ok: false, erro: `Conta não encontrada: ${q}` }
  }
  if (unique.length > 1) {
    return {
      ok: false,
      erro: "Conta ambígua. Escolha uma das opções.",
      opcoes: unique.map(summarizeOption),
    }
  }

  const account = unique[0]
  if (requireEnabled && !account.scannerEnabled) {
    return {
      ok: false,
      erro: "scanner não autorizado para esta conta",
      accountId: account.id,
      nome: account.name,
    }
  }

  return {
    ok: true,
    accountId: account.id,
    account,
  }
}

function accountSelect() {
  return {
    id: true,
    name: true,
    email: true,
    phone: true,
    scannerEnabled: true,
    scannerEnabledAt: true,
    createdAt: true,
    whatsappConnection: {
      select: {
        phone: true,
        phoneDigits: true,
        connected: true,
        status: true,
      },
    },
    organizationMember: {
      select: {
        role: true,
        organizationId: true,
        organization: { select: { id: true, name: true } },
      },
    },
  }
}

function dedupeUsers(rows) {
  const map = new Map()
  for (const u of rows) {
    if (u?.id) map.set(u.id, u)
  }
  return [...map.values()]
}

function summarizeOption(u) {
  return {
    id: u.id,
    nome: u.name,
    slug: slugify(u.name),
    email: u.email,
    telefone_conectado: u.whatsappConnection?.phoneDigits || u.whatsappConnection?.phone || null,
  }
}

module.exports = {
  scannerScope,
  accountSelect,
  summarizeOption,
}

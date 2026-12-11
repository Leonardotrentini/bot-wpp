const { slugify, maskPhone } = require("./mask")
const { isAccountBlocked, scannerAccountAliases, normalizeAlias } = require("./config")

/**
 * Resolve conta (User) a partir de id | apelido | telefone conectado (completo ou final) | nome | slug |
 * e-mail completo | nome da empresa (Organization.name, igual e depois "contém").
 * Empresa com várias contas (dono + vendedores) → "conta ambígua" com as opções.
 *
 * Acesso: o actor já passou pela allowlist de e-mails do scanner (admin), então
 * TODAS as contas são legíveis, exceto as da blocklist (SCANNER_BLOCKED_ACCOUNT_IDS).
 * Nunca escolhe sozinho quando há mais de um candidato: devolve "conta ambígua".
 * Única porta de entrada para accountId nas tools.
 *
 * @param {import("@prisma/client").PrismaClient} db
 * @param {string} conta
 */
async function scannerScope(db, conta) {
  const q = String(conta || "").trim()
  if (!q) {
    return { ok: false, erro: "Parâmetro conta é obrigatório." }
  }

  const unique = await findAccountCandidates(db, q)

  if (!unique.length) {
    return { ok: false, erro: `Conta não encontrada: ${q}` }
  }

  const visible = unique.filter((u) => !isAccountBlocked(u.id))
  if (!visible.length) {
    return { ok: false, erro: "scanner bloqueado para esta conta" }
  }
  if (visible.length > 1) {
    return {
      ok: false,
      erro: "Conta ambígua. Repita a chamada com o id de uma das opções.",
      opcoes: visible.map(summarizeOption),
    }
  }

  const account = visible[0]
  return {
    ok: true,
    accountId: account.id,
    account,
  }
}

async function findAccountCandidates(db, q) {
  // 1. id exato
  const byId = await db.user.findUnique({ where: { id: q }, select: accountSelect() })
  if (byId) return [byId]

  // 2. apelido configurado (ex.: "VESTO OFICIAL")
  const aliasId = scannerAccountAliases().get(normalizeAlias(q))
  if (aliasId) {
    const byAlias = await db.user.findUnique({ where: { id: aliasId }, select: accountSelect() })
    if (byAlias) return [byAlias]
  }

  // 3. telefone conectado: completo (>= 8 dígitos) ou final de 4 dígitos
  const digits = q.replace(/\D/g, "")
  const looksLikePhone = digits.length >= 4 && digits.length === q.replace(/[\s()+\-.*]/g, "").length
  if (looksLikePhone) {
    const rows = await db.whatsAppConnection.findMany({
      where:
        digits.length >= 8
          ? { OR: [{ phoneDigits: { contains: digits } }, { phone: { contains: digits } }] }
          : { OR: [{ phoneDigits: { endsWith: digits } }, { phone: { endsWith: digits } }] },
      take: 20,
      select: { user: { select: accountSelect() } },
    })
    const users = dedupeUsers(rows.map((r) => r.user).filter(Boolean))
    if (users.length) return users
  }

  // 4. nome exato (sem diferenciar maiúsculas)
  const byName = await db.user.findMany({
    where: { name: { equals: q, mode: "insensitive" } },
    take: 20,
    select: accountSelect(),
  })
  if (byName.length) return dedupeUsers(byName)

  // 5. slug exato (nome ou parte local do e-mail)
  const slugQ = slugify(q)
  if (!slugQ) return []
  const firstToken = q.split(/\s+/)[0]
  const candidates = await db.user.findMany({
    where: {
      OR: [
        { email: { startsWith: slugQ, mode: "insensitive" } },
        { name: { contains: firstToken, mode: "insensitive" } },
      ],
    },
    take: 50,
    select: accountSelect(),
  })
  const bySlug = candidates.filter(
    (u) => slugify(u.name) === slugQ || slugify(String(u.email || "").split("@")[0]) === slugQ,
  )
  if (bySlug.length) return dedupeUsers(bySlug)

  // 6. e-mail completo cadastrado (igual, sem diferenciar maiúsculas)
  if (q.includes("@")) {
    const byEmail = await db.user.findMany({
      where: { email: { equals: q, mode: "insensitive" } },
      take: 5,
      select: accountSelect(),
    })
    if (byEmail.length) return dedupeUsers(byEmail)
  }

  // 7. nome da empresa: igual, depois "contém" (sem acento, sem diferenciar maiúsculas).
  //    Todas as contas da empresa entram; se forem várias, scannerScope devolve "ambígua".
  const byOrg = await findAccountsByOrganizationName(db, q)
  if (byOrg.length) return byOrg

  // 6. parcial: só vale se houver UM match (senão vira "ambígua")
  const partial = await db.user.findMany({
    where: { name: { contains: q, mode: "insensitive" } },
    take: 20,
    select: accountSelect(),
  })
  return dedupeUsers(partial)
}

async function findAccountsByOrganizationName(db, q) {
  const needle = normalizeAlias(q)
  if (!needle || needle.length < 3 || !db.organization?.findMany) return []
  const orgs = await db.organization.findMany({ select: { id: true, name: true }, take: 5000 })
  const exact = orgs.filter((o) => normalizeAlias(o.name) === needle)
  const matched = exact.length ? exact : orgs.filter((o) => normalizeAlias(o.name).includes(needle))
  if (!matched.length) return []
  const users = await db.user.findMany({
    where: { organizationMember: { organizationId: { in: matched.map((o) => o.id) } } },
    take: 100,
    select: accountSelect(),
  })
  return dedupeUsers(users)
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

/** Opção de conta para desambiguação — sem e-mail e com telefone mascarado. */
function summarizeOption(u) {
  return {
    id: u.id,
    nome: u.name,
    slug: slugify(u.name),
    telefone_conectado: maskPhone(u.whatsappConnection?.phoneDigits || u.whatsappConnection?.phone),
    empresa: u.organizationMember?.organization?.name || null,
    papel: u.organizationMember?.role || null,
  }
}

module.exports = {
  scannerScope,
  accountSelect,
  summarizeOption,
}

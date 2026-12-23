/**
 * Busca de clientes para o orçamento: ignora acento e ordem das palavras, aceita telefone
 * em qualquer formato e, sem termo, traz as conversas mais recentes.
 */

const { Prisma } = require("@prisma/client")
const { phoneLookupVariants } = require("./participantIdentity")

const COM = "áàâãäéèêëíìîïóòôõöúùûüçñ"
const SEM = "aaaaaeeeeiiiiooooouuuucn"

const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
const contem = (s) => `%${s.replace(/[\\%_]/g, "\\$&")}%`

async function buscarContatos(prisma, { userIds, q = "", id = null, limite = 12 }) {
  if (!userIds?.length) return []
  const filtros = [
    Prisma.sql`c."userId" IN (${Prisma.join(userIds)})`,
    Prisma.sql`c."remoteJid" NOT LIKE '%@g.us'`,
  ]
  const termo = semAcento(q).trim().slice(0, 100)
  const nome = Prisma.sql`translate(lower(coalesce(c."name", '') || ' ' || coalesce(c."pushName", '')), ${COM}, ${SEM})`
  let prefixo = Prisma.sql`c."id" IS NULL` // neutro: o Postgres recusa constante no ORDER BY
  if (id) {
    filtros.push(Prisma.sql`c."id" = ${id}`)
  } else if (termo) {
    const palavras = termo.split(/\s+/).slice(0, 6)
    const porNome = Prisma.join(palavras.map((p) => Prisma.sql`${nome} LIKE ${contem(p)}`), " AND ")
    const digitos = termo.replace(/\D/g, "")
    // Só é telefone quando o termo inteiro é número; "Loja 24" continua sendo nome.
    if (/^[\d\s()+.-]+$/.test(termo) && digitos.length >= 3) {
      const tel = [...new Set([digitos, ...phoneLookupVariants(digitos)])].filter((v) => v.length >= 3).slice(0, 12)
      const porTel = Prisma.join(
        tel.map((v) => Prisma.sql`c."phone" LIKE ${contem(v)} OR c."remoteJid" LIKE ${contem(v)}`),
        " OR ",
      )
      filtros.push(Prisma.sql`((${porNome}) OR ${porTel})`)
    } else {
      filtros.push(Prisma.sql`(${porNome})`)
    }
    prefixo = Prisma.sql`${nome} LIKE ${contem(palavras[0]).slice(1)}`
  } else {
    filtros.push(Prisma.sql`NOT c."archived"`)
  }
  const linhas = await prisma.$queryRaw`
    SELECT c."id"
    FROM "CrmContact" c
    LEFT JOIN "CrmConversation" v ON v."contactId" = c."id"
    WHERE ${Prisma.join(filtros, " AND ")}
    ORDER BY c."archived", (${prefixo}) DESC, v."lastMessageAt" DESC NULLS LAST, c."createdAt" DESC
    LIMIT ${limite}`
  const ids = linhas.map((l) => l.id)
  if (!ids.length) return []

  const contatos = await prisma.crmContact.findMany({
    where: { id: { in: ids } },
    include: {
      conversation: { select: { id: true, lastMessageAt: true } },
      // Documento e endereço do último orçamento, para não digitar de novo.
      orcamentos: {
        select: { clienteDocumento: true, clienteEndereco: true },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  })
  const donos =
    userIds.length > 1
      ? new Map((await prisma.user.findMany({ where: { id: { in: contatos.map((c) => c.userId) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
      : new Map()
  const { formatContactRow } = require("./crmCore")
  const porId = new Map(contatos.map((c) => [c.id, c]))
  return ids
    .map((i) => porId.get(i))
    .filter(Boolean)
    .map((c) => {
      const f = formatContactRow(c)
      return {
        id: c.id,
        name: f.name,
        phone: f.phone,
        avatarUrl: f.avatarUrl,
        archived: f.archived,
        conversationId: c.conversation?.id || null,
        lastMessageAt: c.conversation?.lastMessageAt || null,
        vendedor: donos.get(c.userId) || null,
        documento: c.orcamentos[0]?.clienteDocumento || null,
        endereco: c.orcamentos[0]?.clienteEndereco || null,
      }
    })
}

module.exports = { buscarContatos }

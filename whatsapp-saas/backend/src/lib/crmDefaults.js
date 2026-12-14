/**
 * Tags e defaults do CRM criados automaticamente por conta.
 */

const { prisma } = require("./prisma")

const QUALIFIED_TAG_NAME = "QUALIFICADO"
const QUALIFIED_TAG_COLOR = "#3b82f6"

function isQualifiedTagName(name) {
  return String(name || "").trim().toUpperCase() === QUALIFIED_TAG_NAME
}

async function ensureDefaultTags(userId) {
  const existing = await prisma.crmTag.findFirst({
    where: { userId, name: { equals: QUALIFIED_TAG_NAME, mode: "insensitive" } },
  })
  if (existing) return existing

  return prisma.crmTag.create({
    data: { userId, name: QUALIFIED_TAG_NAME, color: QUALIFIED_TAG_COLOR },
  })
}

/**
 * REGRA DE TAGS DA EMPRESA (auditoria de 13/12/2026; docs/QUADROS.md):
 * tag continua sendo por conta (cada conta tem a sua, com id próprio — QUALIFICADO de cada conta segue
 * disparando LeadQualified como sempre). Quando o DONO de uma empresa com quadros ligados cria uma tag,
 * a mesma tag (nome e cor) passa a existir em todas as contas da empresa que ainda não têm uma com esse nome.
 * Nunca renomeia, recolore ou apaga tag de membro. Empresa sem a flag de quadros: nada muda.
 * Devolve os userIds em que a tag foi criada.
 */
async function propagarTagEmpresa(db, ownerUserId, tag) {
  if (!tag?.name || !ownerUserId) return []
  const { orgInfo } = require("./crmQuadrosEmpresa")
  const { isQuadrosEnabled } = require("./crmQuadros")
  const info = await orgInfo(db, ownerUserId)
  if (!info.orgId || !info.isOwner) return []
  if (!(await isQuadrosEnabled(db, ownerUserId))) return []
  const criadas = []
  for (const uid of info.memberIds) {
    if (uid === ownerUserId) continue
    const existing = await db.crmTag.findFirst({ where: { userId: uid, name: { equals: tag.name, mode: "insensitive" } }, select: { id: true } })
    if (existing) continue
    try {
      await db.crmTag.create({ data: { userId: uid, name: tag.name, color: tag.color || "#22c55e" } })
      criadas.push(uid)
    } catch (err) {
      if (err?.code !== "P2002") throw err
    }
  }
  return criadas
}

function tagNameKey(name) {
  return String(name || "").trim().toLowerCase()
}

/**
 * Dono da empresa vê um único chip "QUALIFICADO" (id de qualquer vendedor).
 * O contato só aceita tag do próprio userId — resolve pelo nome na inbox certa.
 */
async function resolveTagForContactUser(db, { tagId, contactUserId, orgUserIds }) {
  const id = String(tagId || "").trim()
  if (!id || !contactUserId) return null

  const ids = Array.isArray(orgUserIds) && orgUserIds.length ? orgUserIds : [contactUserId]
  const requested = await db.crmTag.findFirst({
    where: { id, userId: ids.length === 1 ? ids[0] : { in: ids } },
  })
  if (!requested) return null
  if (requested.userId === contactUserId) return requested

  const owned = await db.crmTag.findFirst({
    where: { userId: contactUserId, name: { equals: requested.name, mode: "insensitive" } },
  })
  if (owned) return owned

  try {
    return await db.crmTag.create({
      data: { userId: contactUserId, name: requested.name, color: requested.color },
    })
  } catch (err) {
    if (err?.code !== "P2002") throw err
    return db.crmTag.findFirst({
      where: { userId: contactUserId, name: { equals: requested.name, mode: "insensitive" } },
    })
  }
}

module.exports = {
  QUALIFIED_TAG_NAME,
  QUALIFIED_TAG_COLOR,
  isQualifiedTagName,
  ensureDefaultTags,
  tagNameKey,
  resolveTagForContactUser,
  propagarTagEmpresa,
}

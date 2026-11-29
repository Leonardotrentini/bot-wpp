/**
 * MCP saude_eventos_meta — somente leitura, cross-tenant (auditoria).
 */
const { prisma } = require("./prisma")
const { assertVestoOrgAllowed } = require("./mcpInstagramEval")

function parseDesde(raw) {
  if (!raw) return new Date(Date.now() - 7 * 86400000)
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(raw).trim())
    ? new Date(`${String(raw).trim()}T00:00:00.000-03:00`)
    : new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

async function resolveEmpresaFilter(empresa) {
  if (!empresa) return null
  const q = String(empresa).trim()
  if (!q) return null

  const byEmail = await prisma.user.findFirst({
    where: { email: { equals: q, mode: "insensitive" } },
    select: { id: true, email: true, name: true },
  })
  if (byEmail) return byEmail

  const org = await prisma.organization.findFirst({
    where: { name: { contains: q, mode: "insensitive" } },
    select: { id: true, name: true },
  })
  if (!org) return null
  const owner = await prisma.organizationMember.findFirst({
    where: { organizationId: org.id, role: "OWNER" },
    select: { userId: true, user: { select: { id: true, email: true, name: true } } },
  })
  return owner?.user ? { ...owner.user, orgName: org.name } : null
}

async function saudeEventosMeta(actorUserId, args = {}) {
  const gate = await assertVestoOrgAllowed(actorUserId)
  if (!gate.ok) return { erro: gate.erro || "recurso não habilitado para esta conta" }

  const desde = parseDesde(args.desde)
  if (!desde) return { erro: "desde inválido" }

  const empresaFilter = args.empresa ? await resolveEmpresaFilter(args.empresa) : null
  if (args.empresa && !empresaFilter) return { erro: `empresa não encontrada: ${args.empresa}` }

  const integrations = await prisma.metaIntegration.findMany({
    where: {
      enabled: true,
      ...(empresaFilter ? { userId: empresaFilter.id } : {}),
    },
    select: {
      userId: true,
      pixelId: true,
      sendMode: true,
      wabaIds: true,
      user: { select: { email: true, name: true } },
    },
  })

  const userIds = integrations.map((i) => i.userId)
  if (!userIds.length) {
    return { desde: desde.toISOString(), empresas: [], total_deliveries: 0 }
  }

  const members = await prisma.organizationMember.findMany({
    where: { userId: { in: userIds } },
    select: {
      userId: true,
      role: true,
      organization: { select: { name: true } },
    },
  })
  const orgName = {}
  for (const m of members) {
    if (!orgName[m.userId] || m.role === "OWNER") orgName[m.userId] = m.organization?.name
  }

  const rows = await prisma.metaEventDelivery.findMany({
    where: { userId: { in: userIds }, createdAt: { gte: desde } },
    select: {
      userId: true,
      eventName: true,
      pixelId: true,
      actionSource: true,
      httpOk: true,
      eventsReceived: true,
      error: true,
      metaMessages: true,
    },
  })

  const byUser = {}
  for (const integ of integrations) {
    byUser[integ.userId] = {
      empresa: orgName[integ.userId] || integ.user?.name || "(sem org)",
      email: integ.user?.email || null,
      sendMode: integ.sendMode || "pixel_site",
      pixel_id: integ.pixelId,
      wabas: integ.wabaIds || [],
      enviados: 0,
      aceitos: 0,
      recusados: 0,
      expirados: 0,
      fallback_2804117: 0,
      por_destino: {},
    }
  }

  for (const r of rows) {
    const bag = byUser[r.userId]
    if (!bag) continue
    bag.enviados += 1
    const accepted = r.httpOk && Number(r.eventsReceived) >= 1 && !r.error
    if (accepted) bag.aceitos += 1
    else bag.recusados += 1

    const err = String(r.error || "")
    if (/expirado/i.test(err)) bag.expirados += 1
    if (/fallback_2804117/i.test(err) || r.metaMessages?.fallback === "fallback_2804117") {
      bag.fallback_2804117 += 1
    }

    const key = `${r.eventName}|${r.pixelId || "?"}|${r.actionSource || "?"}`
    if (!bag.por_destino[key]) {
      bag.por_destino[key] = {
        eventName: r.eventName,
        destino: r.pixelId,
        action_source: r.actionSource,
        aceitos: 0,
        recusados: 0,
        erros: {},
      }
    }
    const b = bag.por_destino[key]
    if (accepted) b.aceitos += 1
    else {
      b.recusados += 1
      const msg = err.slice(0, 160) || "unknown"
      b.erros[msg] = (b.erros[msg] || 0) + 1
    }
  }

  const empresas = Object.values(byUser).map((e) => ({
    ...e,
    por_destino: Object.values(e.por_destino).map((d) => ({
      ...d,
      top_erros: Object.entries(d.erros)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([msg, n]) => ({ n, msg })),
      erros: undefined,
    })),
  }))

  return {
    desde: desde.toISOString(),
    total_deliveries: rows.length,
    filtro_empresa: empresaFilter
      ? { email: empresaFilter.email, nome: empresaFilter.orgName || empresaFilter.name }
      : null,
    empresas,
  }
}

module.exports = { saudeEventosMeta }

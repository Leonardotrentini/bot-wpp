const express = require("express")
const { z } = require("zod")
const bcrypt = require("bcryptjs")
const { prisma } = require("../lib/prisma")
const { authMiddleware, signToken } = require("../lib/auth")
const { requirePermission } = require("../lib/adminAuth")
const { LEVELS, LEVEL_KEYS, levelOf, can, catalog } = require("../lib/adminPermissions")
const { audit, writeAudit, diff } = require("../lib/adminAudit")
const metrics = require("../lib/adminMetrics")
const { ensureDefaultPlans } = require("../lib/ensureBillingDefaults")
const { ensureUserOrganization, backfillAllUserOrganizations, cleanupEmptyOrganizations } = require("../lib/orgScope")
const { purgeUserById, purgeOrganizationById } = require("../lib/adminPurge")
const { compactMessageRawAll } = require("../lib/messageRawCompact")
const { runCrmStorageMaintenance } = require("../lib/crmMaintenance")

const router = express.Router()

const adminUserSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  staffLevel: true,
  suspendedAt: true,
  suspendedReason: true,
  lastSeenAt: true,
  scannerEnabled: true,
  scannerEnabledAt: true,
  quadrosHabilitado: true,
  createdAt: true,
  whatsappConnection: { select: { connected: true, phone: true } },
  organizationMember: {
    include: { organization: { select: { id: true, name: true, suspendedAt: true } } },
  },
  subscriptions: {
    where: { status: "ACTIVE" },
    take: 1,
    orderBy: { startedAt: "desc" },
    select: { plan: { select: { id: true, name: true, slug: true, maxGroups: true } } },
  },
}

const STAFF_PROTECTED = "Esta pessoa é da equipe da plataforma. Remova da equipe antes."

function denied(res, message = "Seu nível de acesso não permite esta ação.") {
  return res.status(403).json({ error: "FORBIDDEN", message })
}

/** Contas da equipe só são alteradas por quem gerencia a equipe (evita um nível menor tomar a conta de um maior). */
function canTouchUser(req, target) {
  return target.role !== "ADMIN" || target.id === req.adminUser.id || can(req.adminUser, "team.manage")
}

function mapAdminUserRow(u) {
  const plan = u.subscriptions[0]?.plan ?? null
  const member = u.organizationMember
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone || "",
    role: u.role,
    scannerEnabled: Boolean(u.scannerEnabled),
    scannerEnabledAt: u.scannerEnabledAt ? u.scannerEnabledAt.toISOString() : null,
    ...(u.quadrosHabilitado !== undefined ? { quadrosHabilitado: Boolean(u.quadrosHabilitado) } : {}),
    createdAt: u.createdAt.toISOString(),
    staffLevel: levelOf(u),
    staffLabel: levelOf(u) ? LEVELS[levelOf(u)].label : null,
    suspendedAt: u.suspendedAt ? u.suspendedAt.toISOString() : null,
    suspendedReason: u.suspendedReason || null,
    lastSeenAt: u.lastSeenAt ? u.lastSeenAt.toISOString() : null,
    whatsappConnected: u.whatsappConnection ? Boolean(u.whatsappConnection.connected) : null,
    plan: plan ? { id: plan.id, name: plan.name, slug: plan.slug, maxGroups: plan.maxGroups } : null,
    organization: member
      ? {
          id: member.organizationId,
          name: member.organization?.name || "",
          role: member.role,
          suspended: Boolean(member.organization?.suspendedAt),
        }
      : null,
  }
}

function scannerAllowlistEmails() {
  const raw = String(process.env.SCANNER_ALLOWED_EMAILS || "vestocooficial@gmail.com")
  return raw
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

function assertScannerToggleAllowed(req) {
  const email = String(req.user?.email || "").trim().toLowerCase()
  if (!email || !scannerAllowlistEmails().includes(email)) {
    const err = new Error("Somente e-mails da allowlist do scanner podem alterar scannerEnabled.")
    err.status = 403
    err.code = "SCANNER_TOGGLE_FORBIDDEN"
    throw err
  }
}

function mapAdminOrganization(org) {
  return {
    id: org.id,
    name: org.name,
    createdAt: org.createdAt.toISOString(),
    members: org.members.map((m) => ({
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      role: m.role,
      joinedAt: m.joinedAt.toISOString(),
      whatsappConnected: Boolean(m.user.whatsappConnection?.connected),
      whatsappPhone: m.user.whatsappConnection?.phone || null,
    })),
    memberCount: org.members.length,
    owner: org.members.find((m) => m.role === "OWNER")?.user || null,
  }
}

const orgInclude = {
  members: {
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          whatsappConnection: { select: { connected: true, phone: true } },
        },
      },
    },
    orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
  },
}

router.get("/users", authMiddleware, requirePermission("users.view"), async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1)
  const pageSize = Math.min(50, Math.max(1, parseInt(req.query.pageSize || "20", 10) || 20))
  const q = typeof req.query.q === "string" ? req.query.q.trim() : ""

  const filter = String(req.query.filter || "")
  const dormantCut = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
  const filters = {
    staff: { role: "ADMIN" },
    suspended: { OR: [{ suspendedAt: { not: null } }, { organizationMember: { organization: { suspendedAt: { not: null } } } }] },
    dormant: { role: "USER", OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: dormantCut } }] },
    no_whatsapp: { role: "USER", OR: [{ whatsappConnection: null }, { whatsappConnection: { connected: false } }] },
  }
  const where = { AND: [] }
  if (q) {
    where.AND.push({
      OR: [
        { email: { contains: q, mode: "insensitive" } },
        { name: { contains: q, mode: "insensitive" } },
        { organizationMember: { organization: { name: { contains: q, mode: "insensitive" } } } },
      ],
    })
  }
  if (Object.hasOwn(filters, filter)) where.AND.push(filters[filter])

  const [total, rows] = await prisma.$transaction([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: adminUserSelect,
    }),
  ])

  res.json({ users: rows.map(mapAdminUserRow), total, page, pageSize })
})

router.post("/users/:id/impersonate", authMiddleware, requirePermission("impersonate.view"), async (req, res) => {
  // Sem "mode" = controle total (compatível com os scripts existentes); o painel sempre informa.
  const mode = req.body?.mode === "view" ? "view" : "full"
  if (mode === "full" && !can(req.adminUser, "impersonate.full")) {
    return denied(res, "Seu nível só permite entrar em modo de visualização.")
  }
  const target = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      avatarUrl: true,
      subscriptions: {
        where: { status: "ACTIVE" },
        take: 1,
        orderBy: { startedAt: "desc" },
        include: { plan: { select: { id: true, name: true, slug: true, maxGroups: true } } },
      },
    },
  })
  if (!target) return res.status(404).json({ error: "NOT_FOUND", message: "Utilizador não encontrado." })
  if (target.role === "ADMIN") {
    return res.status(403).json({ error: "FORBIDDEN", message: "Não é possível acessar a conta de outro administrador." })
  }

  const sub = target.subscriptions[0]
  const token = await signToken(target, { impersonation: { adminId: req.adminUser.id, mode } })
  const orgMember = await prisma.organizationMember.findUnique({
    where: { userId: target.id },
    include: { organization: { select: { id: true, name: true } } },
  })
  // Aqui a auditoria é obrigatória: sem registro, não há entrada na conta.
  await writeAudit(req, {
    action: mode === "full" ? "conta.entrar" : "conta.visualizar",
    targetType: "usuario",
    targetId: target.id,
    targetLabel: `${target.name} (${target.email})`,
    organizationId: orgMember?.organizationId,
  })
  return res.json({
    token,
    mode,
    user: {
      id: target.id,
      name: target.name,
      email: target.email,
      phone: target.phone || "",
      avatar: target.avatarUrl || null,
      role: target.role,
      orgId: orgMember?.organizationId || null,
      orgRole: orgMember?.role || null,
      orgName: orgMember?.organization?.name || null,
      plan: sub?.plan
        ? { id: sub.plan.id, name: sub.plan.name, slug: sub.plan.slug, maxGroups: sub.plan.maxGroups }
        : null,
    },
  })
})

router.patch("/users/:id", authMiddleware, requirePermission("users.view"), async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).optional(),
    email: z.string().trim().email().optional(),
    password: z.string().min(6).max(128).optional(),
    scannerEnabled: z.boolean().optional(),
    /** Feature flag "Quadros" (vários Kanbans) desta conta. */
    quadrosHabilitado: z.boolean().optional(),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

  if (req.body?.role !== undefined || req.body?.staffLevel !== undefined) {
    return res.status(400).json({ error: "USE_TEAM", message: "Níveis de acesso são alterados na aba Equipe." })
  }

  const id = req.params.id
  const existing = await prisma.user.findUnique({
    where: { id },
    include: { organizationMember: { select: { organizationId: true } } },
  })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Utilizador não encontrado." })
  if (!canTouchUser(req, existing)) return denied(res, "Só quem gerencia a equipe altera contas da equipe.")

  const d = parsed.data
  const editsAccount = d.name !== undefined || d.email !== undefined || d.password !== undefined
  const editsFeatures = d.scannerEnabled !== undefined || d.quadrosHabilitado !== undefined
  if (editsAccount && !can(req.adminUser, "users.manage")) return denied(res)
  if (editsFeatures && !can(req.adminUser, "features.manage")) return denied(res)

  if (parsed.data.scannerEnabled !== undefined) {
    try {
      assertScannerToggleAllowed(req)
    } catch (err) {
      return res.status(err.status || 403).json({
        error: err.code || "FORBIDDEN",
        message: err.message,
      })
    }
  }

  if (parsed.data.email) {
    const emailInUse = await prisma.user.findFirst({
      where: { email: parsed.data.email, id: { not: id } },
      select: { id: true },
    })
    if (emailInUse) {
      return res.status(409).json({ error: "EMAIL_IN_USE", message: "Este e-mail já está em uso." })
    }
  }

  const data = {}
  if (parsed.data.name !== undefined) data.name = parsed.data.name
  if (parsed.data.email !== undefined) data.email = parsed.data.email
  if (parsed.data.scannerEnabled !== undefined) {
    data.scannerEnabled = parsed.data.scannerEnabled
    data.scannerEnabledAt = parsed.data.scannerEnabled ? new Date() : null
  }
  if (parsed.data.quadrosHabilitado !== undefined) data.quadrosHabilitado = parsed.data.quadrosHabilitado
  if (parsed.data.password) {
    data.passwordHash = await bcrypt.hash(parsed.data.password, 10)
  }

  if (Object.keys(data).length === 0) {
    return res.status(400).json({ error: "EMPTY_UPDATE", message: "Nada para atualizar." })
  }

  const user = await prisma.user.update({
    where: { id },
    data,
    select: adminUserSelect,
  })
  if (data.quadrosHabilitado === true) {
    // Flag por empresa: ligar no dono cria o Principal de todos os membros (e os espelhos dos quadros, se houver).
    await require("../lib/crmQuadrosEmpresa").syncEmpresa(prisma, id).catch((err) => console.error("[quadros] sync:", err?.message || err))
  }

  const { passwordHash, scannerEnabledAt, ...visible } = data
  await audit(req, {
    action: "usuario.editar",
    targetType: "usuario",
    targetId: id,
    targetLabel: `${user.name} (${user.email})`,
    organizationId: existing.organizationMember?.organizationId,
    detail: { ...diff(existing, visible), ...(passwordHash ? { senha: "redefinida" } : {}) },
  })

  res.json({ user: mapAdminUserRow(user) })
})

router.get("/organizations", authMiddleware, requirePermission("companies.view"), async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1)
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize || "20", 10) || 20))
  const q = typeof req.query.q === "string" ? req.query.q.trim() : ""

  const where = q
    ? {
        OR: [
          { name: { contains: q, mode: "insensitive" } },
          { members: { some: { user: { name: { contains: q, mode: "insensitive" } } } } },
          { members: { some: { user: { email: { contains: q, mode: "insensitive" } } } } },
        ],
      }
    : {}

  const [total, rows] = await prisma.$transaction([
    prisma.organization.count({ where }),
    prisma.organization.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: orgInclude,
    }),
  ])

  res.json({
    organizations: rows.map(mapAdminOrganization),
    total,
    page,
    pageSize,
  })
})

router.get("/organizations/:id", authMiddleware, requirePermission("companies.view"), async (req, res) => {
  const org = await prisma.organization.findUnique({
    where: { id: req.params.id },
    include: orgInclude,
  })
  if (!org) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })
  res.json({ organization: mapAdminOrganization(org) })
})

router.post("/organizations/backfill", authMiddleware, requirePermission("companies.manage"), async (_req, res) => {
  const result = await backfillAllUserOrganizations()
  res.json(result)
})

router.patch("/organizations/:id", authMiddleware, requirePermission("companies.manage"), async (req, res) => {
  const schema = z.object({ name: z.string().trim().min(2).max(120) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Nome inválido." })

  const existing = await prisma.organization.findUnique({ where: { id: req.params.id }, select: { id: true, name: true } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })

  await prisma.organization.update({
    where: { id: req.params.id },
    data: { name: parsed.data.name },
  })
  await audit(req, {
    action: "empresa.renomear",
    targetType: "empresa",
    targetId: existing.id,
    targetLabel: parsed.data.name,
    organizationId: existing.id,
    detail: diff(existing, { name: parsed.data.name }),
  })
  const org = await prisma.organization.findUnique({
    where: { id: req.params.id },
    include: orgInclude,
  })
  res.json({ organization: mapAdminOrganization(org) })
})

router.delete("/organizations/:id", authMiddleware, requirePermission("accounts.delete"), async (req, res) => {
  try {
    const staff = await prisma.organizationMember.findFirst({
      where: { organizationId: req.params.id, user: { role: "ADMIN" } },
      select: { id: true },
    })
    if (staff) return denied(res, "Esta empresa tem alguém da equipe da plataforma. Remova da equipe antes.")
    const result = await purgeOrganizationById(req.params.id, { actorId: req.adminUser.id })
    await audit(req, {
      action: "empresa.excluir",
      targetType: "empresa",
      targetId: result.id,
      targetLabel: result.name,
      organizationId: result.id,
      detail: { contasExcluidas: result.deletedUsers },
    })
    res.json({ ok: true, ...result })
  } catch (err) {
    const status = Number(err?.status) || 500
    if (status >= 500) console.error("[admin] purge org:", err)
    return res.status(status).json({
      error: err.code || "INTERNAL_ERROR",
      message: err.message || "Não foi possível excluir a empresa.",
    })
  }
})

router.post("/organizations/:id/members", authMiddleware, requirePermission("companies.manage"), async (req, res) => {
  const schema = z.object({
    userId: z.string().min(1),
    role: z.enum(["OWNER", "SELLER"]).default("SELLER"),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })

  const orgId = req.params.id
  const org = await prisma.organization.findUnique({ where: { id: orgId } })
  if (!org) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })

  const user = await prisma.user.findUnique({ where: { id: parsed.data.userId } })
  if (!user) return res.status(404).json({ error: "NOT_FOUND", message: "Usuário não encontrado." })
  if (!canTouchUser(req, user)) return denied(res, "Só quem gerencia a equipe altera contas da equipe.")

  const existing = await prisma.organizationMember.findUnique({ where: { userId: parsed.data.userId } })
  if (existing) {
    return res.status(409).json({ error: "ALREADY_MEMBER", message: "Usuário já pertence a uma empresa." })
  }

  if (parsed.data.role === "OWNER") {
    const hasOwner = await prisma.organizationMember.findFirst({
      where: { organizationId: orgId, role: "OWNER" },
    })
    if (hasOwner) {
      return res.status(409).json({ error: "OWNER_EXISTS", message: "Esta empresa já tem um dono." })
    }
  }

  const member = await prisma.organizationMember.create({
    data: {
      organizationId: orgId,
      userId: parsed.data.userId,
      role: parsed.data.role,
      joinedAt: new Date(),
    },
  })

  await audit(req, {
    action: "empresa.membro_adicionar",
    targetType: "usuario",
    targetId: user.id,
    targetLabel: `${user.name} (${user.email})`,
    organizationId: orgId,
    detail: { empresa: org.name, papel: parsed.data.role },
  })
  res.status(201).json({
    member: {
      userId: member.userId,
      role: member.role,
      organizationId: member.organizationId,
    },
  })
})

router.post("/organizations/:id/members/create", authMiddleware, requirePermission("companies.manage"), async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2),
    email: z.string().trim().email(),
    password: z.string().min(6),
    role: z.enum(["OWNER", "SELLER"]).default("SELLER"),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: "VALIDATION_ERROR", message: "Dados inválidos." })
  }

  const orgId = req.params.id
  const org = await prisma.organization.findUnique({ where: { id: orgId } })
  if (!org) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })

  const email = parsed.data.email.toLowerCase()
  const exists = await prisma.user.findUnique({ where: { email } })
  if (exists) return res.status(409).json({ error: "EMAIL_IN_USE", message: "E-mail já cadastrado." })

  if (parsed.data.role === "OWNER") {
    const hasOwner = await prisma.organizationMember.findFirst({
      where: { organizationId: orgId, role: "OWNER" },
    })
    if (hasOwner) {
      return res.status(409).json({ error: "OWNER_EXISTS", message: "Esta empresa já tem um dono." })
    }
  }

  await ensureDefaultPlans()
  const freePlan = await prisma.plan.findUnique({ where: { slug: "free" } })
  if (!freePlan) {
    return res.status(503).json({ error: "NO_DEFAULT_PLAN", message: "Plano padrão indisponível." })
  }

  const passwordHash = await bcrypt.hash(parsed.data.password, 10)
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { name: parsed.data.name, email, passwordHash, role: "USER" },
    })
    await tx.subscription.create({
      data: { userId: u.id, planId: freePlan.id, status: "ACTIVE" },
    })
    await tx.organizationMember.create({
      data: {
        organizationId: orgId,
        userId: u.id,
        role: parsed.data.role,
        joinedAt: new Date(),
      },
    })
    return u
  })

  await audit(req, {
    action: "usuario.criar",
    targetType: "usuario",
    targetId: user.id,
    targetLabel: `${user.name} (${user.email})`,
    organizationId: orgId,
    detail: { empresa: org.name, papel: parsed.data.role },
  })
  res.status(201).json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      organization: { id: orgId, name: org.name, role: parsed.data.role },
    },
  })
})

router.patch("/organizations/:orgId/members/:userId", authMiddleware, requirePermission("companies.manage"), async (req, res) => {
  const schema = z.object({ role: z.enum(["OWNER", "SELLER"]) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Papel inválido." })

  const member = await prisma.organizationMember.findFirst({
    where: { organizationId: req.params.orgId, userId: req.params.userId },
    include: { user: { select: { id: true, name: true, email: true, role: true } }, organization: { select: { name: true } } },
  })
  if (!member) return res.status(404).json({ error: "NOT_FOUND", message: "Membro não encontrado." })
  if (!canTouchUser(req, member.user)) return denied(res, "Só quem gerencia a equipe altera contas da equipe.")

  if (parsed.data.role === "OWNER" && member.role !== "OWNER") {
    const hasOwner = await prisma.organizationMember.findFirst({
      where: { organizationId: req.params.orgId, role: "OWNER" },
    })
    if (hasOwner) {
      return res.status(409).json({ error: "OWNER_EXISTS", message: "Esta empresa já tem um dono." })
    }
  }

  const updated = await prisma.organizationMember.update({
    where: { id: member.id },
    data: { role: parsed.data.role },
  })
  await audit(req, {
    action: "empresa.membro_papel",
    targetType: "usuario",
    targetId: member.userId,
    targetLabel: `${member.user.name} (${member.user.email})`,
    organizationId: member.organizationId,
    detail: { empresa: member.organization.name, ...diff({ papel: member.role }, { papel: parsed.data.role }) },
  })

  res.json({ member: { userId: updated.userId, role: updated.role, organizationId: updated.organizationId } })
})

router.delete("/organizations/:orgId/members/:userId", authMiddleware, requirePermission("companies.manage"), async (req, res) => {
  const member = await prisma.organizationMember.findFirst({
    where: { organizationId: req.params.orgId, userId: req.params.userId },
    include: { user: { select: { id: true, name: true, email: true, role: true } }, organization: { select: { name: true } } },
  })
  if (!member) return res.status(404).json({ error: "NOT_FOUND", message: "Membro não encontrado." })
  if (!canTouchUser(req, member.user)) return denied(res, "Só quem gerencia a equipe altera contas da equipe.")
  if (member.role === "OWNER") {
    return res.status(400).json({ error: "CANNOT_REMOVE_OWNER", message: "Não é possível remover o dono da empresa." })
  }

  await prisma.organizationMember.delete({ where: { id: member.id } })
  await audit(req, {
    action: "empresa.membro_remover",
    targetType: "usuario",
    targetId: member.userId,
    targetLabel: `${member.user.name} (${member.user.email})`,
    organizationId: member.organizationId,
    detail: { empresa: member.organization.name },
  })
  res.json({ ok: true })
})

router.patch("/users/:id/subscription", authMiddleware, requirePermission("plans.manage"), async (req, res) => {
  const schema = z.object({ planId: z.string().min(1) })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Plano inválido." })

  const id = req.params.id
  const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } })
  if (!existing) return res.status(404).json({ error: "NOT_FOUND", message: "Utilizador não encontrado." })

  const plan = await prisma.plan.findUnique({ where: { id: parsed.data.planId } })
  if (!plan || !plan.active) {
    return res.status(404).json({ error: "PLAN_NOT_FOUND", message: "Plano não encontrado." })
  }

  const active = await prisma.subscription.findFirst({
    where: { userId: id, status: "ACTIVE" },
    orderBy: { startedAt: "desc" },
    include: { plan: { select: { name: true } } },
  })

  if (active) {
    await prisma.subscription.update({ where: { id: active.id }, data: { planId: plan.id } })
  } else {
    await prisma.subscription.create({ data: { userId: id, planId: plan.id, status: "ACTIVE" } })
  }

  const user = await prisma.user.findUnique({
    where: { id },
    select: adminUserSelect,
  })

  await audit(req, {
    action: "usuario.plano",
    targetType: "usuario",
    targetId: id,
    targetLabel: `${user.name} (${user.email})`,
    organizationId: user.organizationMember?.organizationId,
    detail: diff({ plano: active?.plan?.name }, { plano: plan.name }),
  })
  res.json({ user: mapAdminUserRow(user) })
})

router.post("/organizations", authMiddleware, requirePermission("companies.manage"), async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(120),
    ownerUserId: z.string().optional(),
    owner: z
      .object({
        name: z.string().trim().min(2),
        email: z.string().trim().email(),
        password: z.string().min(6),
      })
      .optional(),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({
      error: "VALIDATION_ERROR",
      message: "Dados inválidos. Informe o nome da empresa e, se criar o dono, nome, e-mail e senha.",
    })
  }

  if (parsed.data.ownerUserId && parsed.data.owner) {
    return res.status(400).json({ error: "VALIDATION_ERROR", message: "Use o dono existente ou crie um novo, não os dois." })
  }

  if (parsed.data.ownerUserId) {
    const ownerUser = await prisma.user.findUnique({ where: { id: parsed.data.ownerUserId } })
    if (!ownerUser) return res.status(404).json({ error: "NOT_FOUND", message: "Usuário dono não encontrado." })
    const existingMember = await prisma.organizationMember.findUnique({ where: { userId: parsed.data.ownerUserId } })
    if (existingMember) {
      return res.status(409).json({ error: "ALREADY_MEMBER", message: "Usuário já pertence a uma empresa." })
    }
  }

  if (parsed.data.owner) {
    const email = parsed.data.owner.email.toLowerCase()
    const exists = await prisma.user.findUnique({ where: { email } })
    if (exists) return res.status(409).json({ error: "EMAIL_IN_USE", message: "E-mail do dono já cadastrado." })
  }

  await ensureDefaultPlans()
  const freePlan = parsed.data.owner ? await prisma.plan.findUnique({ where: { slug: "free" } }) : null
  if (parsed.data.owner && !freePlan) {
    return res.status(503).json({ error: "NO_DEFAULT_PLAN", message: "Plano padrão indisponível." })
  }

  const org = await prisma.$transaction(async (tx) => {
    const created = await tx.organization.create({ data: { name: parsed.data.name } })
    if (parsed.data.ownerUserId) {
      await tx.organizationMember.create({
        data: {
          organizationId: created.id,
          userId: parsed.data.ownerUserId,
          role: "OWNER",
          joinedAt: new Date(),
        },
      })
    }
    if (parsed.data.owner) {
      const passwordHash = await bcrypt.hash(parsed.data.owner.password, 10)
      const user = await tx.user.create({
        data: {
          name: parsed.data.owner.name,
          email: parsed.data.owner.email.toLowerCase(),
          passwordHash,
          role: "USER",
        },
      })
      await tx.subscription.create({
        data: { userId: user.id, planId: freePlan.id, status: "ACTIVE" },
      })
      await tx.organizationMember.create({
        data: {
          organizationId: created.id,
          userId: user.id,
          role: "OWNER",
          joinedAt: new Date(),
        },
      })
    }
    return created
  })

  const full = await prisma.organization.findUnique({
    where: { id: org.id },
    include: orgInclude,
  })

  await audit(req, {
    action: "empresa.criar",
    targetType: "empresa",
    targetId: full.id,
    targetLabel: full.name,
    organizationId: full.id,
    detail: { dono: full.members[0]?.user.email || null },
  })
  res.status(201).json({
    organization: mapAdminOrganization(full),
  })
})

router.delete("/users/:id", authMiddleware, requirePermission("accounts.delete"), async (req, res) => {
  try {
    const target = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: { role: true, organizationMember: { select: { organizationId: true } } },
    })
    if (target?.role === "ADMIN") return denied(res, STAFF_PROTECTED)
    const gone = await purgeUserById(req.params.id, { actorId: req.adminUser.id })
    await audit(req, {
      action: "usuario.excluir",
      targetType: "usuario",
      targetId: gone.id,
      targetLabel: `${gone.name} (${gone.email})`,
      organizationId: target?.organizationMember?.organizationId,
    })
    await cleanupEmptyOrganizations().catch(() => {})
    res.json({ ok: true })
  } catch (err) {
    const status = Number(err?.status) || 500
    if (status >= 500) console.error("[admin] purge user:", err)
    return res.status(status).json({
      error: err.code || "INTERNAL_ERROR",
      message: err.message || "Não foi possível excluir o usuário.",
    })
  }
})

router.post("/users", authMiddleware, requirePermission("users.manage"), async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2),
    email: z.string().trim().email(),
    password: z.string().min(6),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({
      error: "VALIDATION_ERROR",
      message: parsed.error.issues?.[0]?.message || "Dados inválidos.",
    })
  }

  const { name, password } = parsed.data
  const email = parsed.data.email.toLowerCase()
  const exists = await prisma.user.findUnique({ where: { email } })
  if (exists) {
    return res.status(409).json({ error: "EMAIL_IN_USE", message: "E-mail já cadastrado." })
  }

  await ensureDefaultPlans()
  const freePlan = await prisma.plan.findUnique({ where: { slug: "free" } })
  if (!freePlan) {
    return res.status(503).json({
      error: "NO_DEFAULT_PLAN",
      message: "Não foi possível criar o plano padrão. Verifique a base de dados.",
    })
  }

  const passwordHash = await bcrypt.hash(password, 10)
  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name,
        email,
        passwordHash,
        role: "USER",
      },
      select: { id: true, name: true, email: true, role: true, createdAt: true },
    })
    await tx.subscription.create({
      data: { userId: user.id, planId: freePlan.id, status: "ACTIVE" },
    })
    return user
  })

  await ensureUserOrganization(created.id)

  const full = await prisma.user.findUnique({
    where: { id: created.id },
    select: adminUserSelect,
  })

  await audit(req, {
    action: "usuario.criar",
    targetType: "usuario",
    targetId: full.id,
    targetLabel: `${full.name} (${full.email})`,
    organizationId: full.organizationMember?.organizationId,
  })
  res.status(201).json({ user: mapAdminUserRow(full) })
})

router.get("/plans", authMiddleware, requirePermission("users.view"), async (_req, res) => {
  const plans = await prisma.plan.findMany({
    where: { active: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      priceMonthly: true,
      maxGroups: true,
      active: true,
      sortOrder: true,
      createdAt: true,
    },
  })
  res.json({
    plans: plans.map((p) => ({ ...p, createdAt: p.createdAt.toISOString() })),
  })
})

/**
 * Lista (dry-run) vendas recentes — NÃO reenvia Purchase à Meta.
 * Reenvio histórico polui Compras/ROAS no Ads (event_time = agora).
 * Compras novas: só pelo botão Compra no CRM.
 * POST /api/admin/organizations/:id/meta/resend-purchases
 * body: { days?: number } — máx. 2; sempre dryRun
 */
router.post("/organizations/:id/meta/resend-purchases", authMiddleware, requirePermission("revenue.view"), async (req, res) => {
  const { resolveMetaIntegrationForTracking } = require("../lib/metaConversions")

  const schema = z.object({
    days: z.coerce.number().int().min(1).max(2).optional().default(2),
    force: z.boolean().optional(),
    dryRun: z.boolean().optional(),
  })
  const parsed = schema.safeParse(req.body || {})
  if (!parsed.success) {
    return res.status(400).json({
      error: "VALIDATION",
      message: "Parâmetros inválidos. Máximo 2 dias; envio real desabilitado.",
    })
  }
  const days = parsed.data.days

  if (req.body?.dryRun === false || req.body?.force === true) {
    return res.status(403).json({
      error: "BACKFILL_DISABLED",
      message:
        "Reenvio histórico de Purchase está desabilitado para não poluir o Ads Manager. Só compras novas (botão Compra) enviam à Meta daqui pra frente.",
    })
  }

  const org = await prisma.organization.findUnique({
    where: { id: req.params.id },
    include: {
      members: { select: { userId: true, role: true, user: { select: { name: true, email: true } } } },
    },
  })
  if (!org) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })

  const owner = org.members.find((m) => m.role === "OWNER")
  if (!owner) {
    return res.status(400).json({ error: "NO_OWNER", message: "Empresa sem dono." })
  }

  const metaCtx = await resolveMetaIntegrationForTracking(prisma, owner.userId)
  if (!metaCtx.integration?.enabled || !metaCtx.integration?.accessToken) {
    return res.status(400).json({
      error: "META_NOT_CONFIGURED",
      message: "Pixel Meta do dono não está ativo.",
    })
  }

  const userIds = org.members.map((m) => m.userId)
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  const purchases = await prisma.crmContactActivity.findMany({
    where: {
      userId: { in: userIds },
      type: "purchase_confirmed",
      createdAt: { gte: since },
    },
    include: { contact: true },
    orderBy: { createdAt: "asc" },
  })

  const results = purchases.map((row) => {
    const contact = row.contact
    const amount = Number(row.payload?.amount)
    const payload =
      row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) ? row.payload : {}
    return {
      activityId: row.id,
      contactId: contact?.id || null,
      phone: contact?.phone || null,
      name: contact?.name || contact?.pushName || null,
      amount: Number.isFinite(amount) ? amount : null,
      createdAt: row.createdAt.toISOString(),
      sellerUserId: row.userId,
      status: "dry_run",
      alreadySentOnActivity: Boolean(payload.metaPurchaseSentAt),
      contactPurchaseEventSentAt: contact?.purchaseEventSentAt
        ? contact.purchaseEventSentAt.toISOString()
        : null,
    }
  })

  return res.json({
    organizationId: org.id,
    organizationName: org.name,
    metaSource: metaCtx.source,
    pixelId: metaCtx.integration.pixelId,
    days,
    force: false,
    dryRun: true,
    backfillDisabled: true,
    message:
      "Somente listagem. Envio real desabilitado — use o botão Compra no CRM para Purchase ao vivo.",
    summary: { total: purchases.length, sent: 0, skipped: purchases.length, failed: 0 },
    results,
  })
})

router.post("/maintenance/compact-message-raw", authMiddleware, requirePermission("infra.manage"), async (req, res) => {
  const schema = z.object({
    limit: z.number().int().min(50).max(500).optional(),
    maxBatches: z.number().int().min(1).max(100).optional(),
    target: z.enum(["both", "crm", "group"]).optional(),
  })
  const parsed = schema.safeParse(req.body || {})
  if (!parsed.success) {
    return res.status(400).json({ error: "VALIDATION_ERROR", message: "Parâmetros inválidos." })
  }

  const { limit = 200, maxBatches = 20, target = "both" } = parsed.data
  try {
    const result = await compactMessageRawAll(prisma, { limit, maxBatches, target })
    await audit(req, { action: "infra.manutencao", targetType: "sistema", targetLabel: "Compactar mensagens" })
    return res.json({
      ok: true,
      message: result.finished
        ? "Compactação concluída para todas as mensagens com raw."
        : "Lote executado — rode novamente se finished=false.",
      ...result,
      bytesSavedMb: Math.round((result.bytesSavedTotal / (1024 * 1024)) * 100) / 100,
    })
  } catch (err) {
    console.error("[admin] compact-message-raw:", err)
    return res.status(500).json({
      error: "COMPACT_FAILED",
      message: err?.message || "Falha ao compactar mensagens.",
    })
  }
})

router.post("/maintenance/crm-storage", authMiddleware, requirePermission("infra.manage"), async (req, res) => {
  const schema = z.object({ full: z.boolean().optional() })
  const parsed = schema.safeParse(req.body || {})
  if (!parsed.success) {
    return res.status(400).json({ error: "VALIDATION_ERROR", message: "Parâmetros inválidos." })
  }
  try {
    const result = await runCrmStorageMaintenance(prisma, { full: parsed.data.full !== false })
    await audit(req, { action: "infra.manutencao", targetType: "sistema", targetLabel: "Limpeza do CRM" })
    return res.json({
      ok: true,
      message: "Manutenção CRM executada.",
      ...result,
      compactMb: result.compact
        ? Math.round((result.compact.bytesSavedTotal / (1024 * 1024)) * 100) / 100
        : 0,
    })
  } catch (err) {
    console.error("[admin] crm-storage:", err)
    return res.status(500).json({
      error: "MAINTENANCE_FAILED",
      message: err?.message || "Falha na manutenção CRM.",
    })
  }
})

/** Uso / Performance por Evolution host + conexões (admin). */
router.get("/evo-usage", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { getEvoUsageReport } = require("../lib/evoUsage")
    const unhealthyRaw = String(req.query.unhealthy || "").trim().toLowerCase()
    const payload = await getEvoUsageReport(prisma, {
      q: req.query.q,
      host: req.query.host,
      weight: req.query.weight,
      unhealthy: unhealthyRaw === "1" || unhealthyRaw === "true",
      bypassCache: String(req.query.refresh || "") === "1",
    })
    return res.json(payload)
  } catch (err) {
    console.error("[admin] evo-usage:", err)
    return res.status(500).json({
      error: "EVO_USAGE_FAILED",
      message: err?.message || "Falha ao medir uso das Evolutions.",
    })
  }
})

/** Lista hosts dinâmicos (Evo3+) + capability de provisionamento. */
router.get("/evo-hosts", authMiddleware, requirePermission("infra.view"), async (_req, res) => {
  try {
    const { listEvoHosts, getProvisionCapability } = require("../lib/evoProvision")
    const hosts = await listEvoHosts()
    return res.json({ ok: true, hosts, provision: getProvisionCapability() })
  } catch (err) {
    console.error("[admin] evo-hosts list:", err)
    return res.status(500).json({
      error: "EVO_HOSTS_FAILED",
      message: err?.message || "Falha ao listar hosts Evolution.",
    })
  }
})

/** Provisiona nova Evolution no Railway (EvoN). */
router.post("/evo-hosts", authMiddleware, requirePermission("infra.manage"), async (req, res) => {
  try {
    const { startEvoHostProvision } = require("../lib/evoProvision")
    const host = await startEvoHostProvision({ triggeredBy: req.adminUser.id })
    await audit(req, { action: "infra.criar_servidor", targetType: "servidor", targetId: host?.id, targetLabel: host?.label })
    return res.status(202).json({ ok: true, host })
  } catch (err) {
    console.error("[admin] evo-hosts create:", err)
    const status = err?.code === "EVO_PROVISION_DISABLED" ? 400 : 500
    return res.status(status).json({
      error: err?.code || "EVO_PROVISION_FAILED",
      message: err?.message || "Falha ao provisionar Evolution.",
      missingEnv: err?.missingEnv || undefined,
    })
  }
})

/** Status de um host provisionado. */
router.get("/evo-hosts/:id", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { getEvoHostById } = require("../lib/evoProvision")
    const host = await getEvoHostById(String(req.params.id || "").trim())
    if (!host) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Host não encontrado." })
    }
    return res.json({ ok: true, host })
  } catch (err) {
    console.error("[admin] evo-hosts get:", err)
    return res.status(500).json({
      error: "EVO_HOST_FAILED",
      message: err?.message || "Falha ao obter host Evolution.",
    })
  }
})

/** Métricas de órfãos LID + silêncio de webhook — saúde de sync CRM platform-wide. */
router.get("/crm-sync-health", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { getOrphanLidStats } = require("../lib/crmLidOrphanJob")
    const {
      getWebhookSilenceAlerts,
      WEBHOOK_SILENCE_MS,
      WEBHOOK_SILENCE_BUSINESS_MS,
      BUSINESS_HOURS_ENABLED,
      EMPTY_STORE_CONTACT_MIN,
      effectiveWebhookSilenceMs,
      isBusinessHours,
    } = require("../lib/whatsappSyncHealth")
    const { CRM_SYNC_STUCK_JOB_MS } = require("../lib/crmSync")
    const { queryZombieEvents } = require("../lib/zombieEvents")
    const { alertConfig } = require("../lib/zombieAlerts")
    const limit = Math.min(50, Math.max(5, Number(req.query.limit) || 25))
    const zombieDays = Math.min(30, Math.max(1, Number(req.query.zombieDays) || 7))
    const stats = await getOrphanLidStats(prisma, { limit })
    const silence = await getWebhookSilenceAlerts(prisma, { limit })
    const zombie = await queryZombieEvents(prisma, {
      days: zombieDays,
      host: req.query.host || null,
      instanceName: req.query.instanceName || null,
      limit: Math.min(500, Number(req.query.zombieLimit) || 200),
    }).catch((err) => ({ ok: false, error: err?.message || String(err), events: [] }))
    const partialJobs = await prisma.crmSyncJob.count({
      where: { status: "partial", finishedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } },
    })
    const emptyStorePartials7d = await prisma.crmSyncJob.count({
      where: {
        status: "partial",
        discoveryStatus: "empty_store",
        finishedAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
      },
    })
    const stuckRunning = await prisma.crmSyncJob.count({
      where: {
        status: "running",
        startedAt: { lt: new Date(Date.now() - CRM_SYNC_STUCK_JOB_MS) },
      },
    })
    const runningJobs = await prisma.crmSyncJob.count({ where: { status: "running" } })
    const staleRecovering = await prisma.whatsAppConnection.count({
      where: {
        connected: true,
        syncHealth: { in: ["STALE", "RECOVERING"] },
        status: { not: "NUMBER_CONFLICT" },
      },
    })
    const recoveringNow = await prisma.whatsAppConnection.count({
      where: { connected: true, syncHealth: "RECOVERING", status: { not: "NUMBER_CONFLICT" } },
    })
    return res.json({
      ok: true,
      ...stats,
      partialSyncJobs7d: partialJobs,
      emptyStorePartials7d,
      stuckRunningJobs: stuckRunning,
      runningJobs,
      connectedStaleOrRecovering: staleRecovering,
      recoveringNow,
      webhookSilenceMs: WEBHOOK_SILENCE_MS,
      webhookSilenceBusinessMs: WEBHOOK_SILENCE_BUSINESS_MS,
      businessHoursEnabled: BUSINESS_HOURS_ENABLED,
      businessHoursNow: isBusinessHours(),
      effectiveWebhookSilenceMs: effectiveWebhookSilenceMs(),
      emptyStoreContactMin: EMPTY_STORE_CONTACT_MIN,
      webhookSilence: silence,
      zombieEvents: zombie,
      zombieAlert: alertConfig(),
    })
  } catch (err) {
    console.error("[admin] crm-sync-health:", err)
    return res.status(500).json({
      error: "CRM_SYNC_HEALTH_FAILED",
      message: err?.message || "Falha ao medir órfãos LID.",
    })
  }
})

/** Query pronta: eventos de zumbi / disconnect 7d ou 30d. */
router.get("/zombie-events", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { queryZombieEvents } = require("../lib/zombieEvents")
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 7))
    const result = await queryZombieEvents(prisma, {
      days,
      host: req.query.host || null,
      instanceName: req.query.instanceName || null,
      limit: Math.min(1000, Number(req.query.limit) || 200),
    })
    return res.json(result)
  } catch (err) {
    console.error("[admin] zombie-events:", err)
    return res.status(500).json({
      error: "ZOMBIE_EVENTS_FAILED",
      message: err?.message || "Falha ao listar eventos de zumbi.",
    })
  }
})

/**
 * Status operacional por conta: OK / ZOMBIE / MODO_PONTE / PRECISA_QR
 * GET /api/admin/zombie-status
 */
router.get("/zombie-status", authMiddleware, requirePermission("infra.view"), async (_req, res) => {
  try {
    const { listZombieStatuses } = require("../lib/zombieUpsertSilence")
    const accounts = await listZombieStatuses(prisma)
    const summary = {
      OK: accounts.filter((a) => a.state === "OK").length,
      ZOMBIE: accounts.filter((a) => a.state === "ZOMBIE" || a.state === "ZOMBIE_RECOVERING").length,
      MODO_PONTE: accounts.filter((a) => a.state === "MODO_PONTE").length,
      PRECISA_QR: accounts.filter((a) => a.state === "PRECISA_QR").length,
    }
    return res.json({ ok: true, summary, accounts, ts: new Date().toISOString() })
  } catch (err) {
    console.error("[admin] zombie-status:", err)
    return res.status(500).json({
      error: "ZOMBIE_STATUS_FAILED",
      message: err?.message || "Falha ao listar status zombie.",
    })
  }
})

/**
 * Leads que entraram via modo ponte (atendimento manual).
 * GET /api/admin/bridge-leads?limit=100&attended=false
 */
router.get("/bridge-leads", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { listBridgeLeads } = require("../lib/zombieUpsertSilence")
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100))
    let attended = null
    if (req.query.attended === "true") attended = true
    if (req.query.attended === "false") attended = false
    const leads = await listBridgeLeads(prisma, { limit, attended })
    return res.json({ ok: true, count: leads.length, leads, ts: new Date().toISOString() })
  } catch (err) {
    console.error("[admin] bridge-leads:", err)
    return res.status(500).json({
      error: "BRIDGE_LEADS_FAILED",
      message: err?.message || "Falha ao listar leads da ponte.",
    })
  }
})

/**
 * Relatório de alertas do sistema (sem WhatsApp).
 * GET /api/admin/system-alerts?limit=200
 */
router.get("/system-alerts", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { readRecentAlerts, waAlertsDisabled, REPORT_FILE } = require("../lib/systemAlertReport")
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200))
    const fileAlerts = readRecentAlerts(limit)
    const since = new Date(Date.now() - 7 * 24 * 3600e3)
    const dbAlerts = await prisma.whatsAppZombieEvent
      .findMany({
        where: {
          createdAt: { gte: since },
          OR: [
            { outcome: "recorded_no_wa" },
            { eventType: { in: ["webhook_loss_confirmed", "system_alert", "upsert_silence"] } },
          ],
        },
        orderBy: { createdAt: "desc" },
        take: limit,
      })
      .catch(() => [])
    return res.json({
      ok: true,
      waAlertsDisabled: waAlertsDisabled(),
      reportFile: REPORT_FILE,
      fileAlerts,
      dbAlerts,
      ts: new Date().toISOString(),
    })
  } catch (err) {
    console.error("[admin] system-alerts:", err)
    return res.status(500).json({
      error: "SYSTEM_ALERTS_FAILED",
      message: err?.message || "Falha ao ler alertas.",
    })
  }
})

/**
 * Relatório agregado (peça em 3–5 dias):
 * GET /api/admin/zombie-report?days=5
 * GET /api/admin/zombie-report?days=5&host=primary
 */
router.get("/zombie-report", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { summarizeZombieReport } = require("../lib/zombieEvents")
    const days = Math.min(30, Math.max(1, Number(req.query.days) || 5))
    const result = await summarizeZombieReport(prisma, {
      days,
      host: req.query.host || null,
    })
    return res.json(result)
  } catch (err) {
    console.error("[admin] zombie-report:", err)
    return res.status(500).json({
      error: "ZOMBIE_REPORT_FAILED",
      message: err?.message || "Falha ao montar relatório de zumbis.",
    })
  }
})

/**
 * Relatório da sonda ativa Evo1 vs Evo2 (72h):
 * GET /api/admin/probe-report?hours=72
 */
router.get("/probe-report", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const { buildProbeReport, PROBE_ENABLED, PROBE_AS_HARD_PROOF, PROBE_INTERVAL_MS } = require("../lib/whatsappSocketProbe")
    const hours = Math.min(168, Math.max(1, Number(req.query.hours) || 72))
    const result = await buildProbeReport(prisma, { hours })
    return res.json({
      ...result,
      probeEnabled: PROBE_ENABLED,
      probeIntervalMs: PROBE_INTERVAL_MS,
      probeAsHardProof: PROBE_AS_HARD_PROOF,
    })
  } catch (err) {
    console.error("[admin] probe-report:", err)
    return res.status(500).json({
      error: "PROBE_REPORT_FAILED",
      message: err?.message || "Falha ao montar relatório de sonda.",
    })
  }
})

/** Checagem de sucesso do canário Evolution (72h / findChats / msgs pós-ociosidade). */
router.get("/canary-sync-health", authMiddleware, requirePermission("infra.view"), async (req, res) => {
  try {
    const instanceName = String(req.query.instanceName || "").trim()
    const userId = String(req.query.userId || "").trim() || null
    if (!instanceName && !userId) {
      return res.status(400).json({
        error: "MISSING_INSTANCE",
        message: "Informe instanceName ou userId da conta canário.",
      })
    }
    const { evaluateCanaryInstance } = require("../lib/canarySyncHealth")
    const { findChats } = require("../lib/evolution")
    const result = await evaluateCanaryInstance(
      { prisma, findChats },
      { instanceName, userId, host: req.query.host || "canary" },
    )
    return res.json({ ok: true, canary: result })
  } catch (err) {
    console.error("[admin] canary-sync-health:", err)
    return res.status(500).json({
      error: "CANARY_CHECK_FAILED",
      message: err?.message || "Falha ao avaliar canário.",
    })
  }
})

/** Força resolução LID↔telefone + unify + archive inativo numa conta. */
router.post("/users/:id/crm-lid-resolve", authMiddleware, requirePermission("infra.manage"), async (req, res) => {
  try {
    const userId = String(req.params.id || "").trim()
    const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } })
    if (!conn?.instanceName) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Conta sem WhatsApp conectado." })
    }
    const {
      findChats,
      findChatsPaginated,
      findContacts,
      bindInstanceHost,
    } = require("../lib/evolution")
    bindInstanceHost(conn.instanceName, conn.evolutionHost || "primary")
    const { processAccount } = require("../lib/crmLidOrphanJob")
    const result = await processAccount(
      { prisma, io: req.app?.get?.("io") || null, findChats, findChatsPaginated, findContacts, bindInstanceHost },
      {
        userId,
        instanceName: conn.instanceName,
        evolutionHost: conn.evolutionHost,
      },
    )
    return res.json({ ok: true, ...result })
  } catch (err) {
    console.error("[admin] crm-lid-resolve:", err)
    return res.status(500).json({
      error: "LID_RESOLVE_FAILED",
      message: err?.message || "Falha ao resolver LID.",
    })
  }
})

/** Arquiva só LID legado inativo (sem resolve Evolution) — limpa dívida que o mapa não cobre. */
router.post("/users/:id/crm-lid-archive-inactive", authMiddleware, requirePermission("infra.manage"), async (req, res) => {
  try {
    const userId = String(req.params.id || "").trim()
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } })
    if (!user) {
      return res.status(404).json({ error: "NOT_FOUND", message: "Conta não encontrada." })
    }
    const { archiveInactiveLidOrphans, countOrphanLids, countArchivedLidOrphans, LID_LEGACY_INACTIVE_DAYS } =
      require("../lib/crmLidOrphanJob")
    const inactiveDays = req.body?.inactiveDays != null ? Number(req.body.inactiveDays) : LID_LEGACY_INACTIVE_DAYS
    const limit = req.body?.limit != null ? Number(req.body.limit) : undefined
    const result = await archiveInactiveLidOrphans(prisma, userId, { inactiveDays, limit })
    const orphansAfter = await countOrphanLids(prisma, userId)
    const archivedOrphans = await countArchivedLidOrphans(prisma, userId)
    return res.json({ ok: true, ...result, orphansAfter, archivedOrphans })
  } catch (err) {
    console.error("[admin] crm-lid-archive-inactive:", err)
    return res.status(500).json({
      error: "LID_ARCHIVE_FAILED",
      message: err?.message || "Falha ao arquivar LID inativo.",
    })
  }
})

// ───────── Painel de controle: indicadores, equipe, suspensão e auditoria ─────────

function metricsOptions(req) {
  return {
    days: metrics.normalizeDays(req.query.days),
    refresh: String(req.query.refresh || "") === "1",
    revenue: can(req.adminUser, "revenue.view"),
  }
}

function wrap(fn) {
  return async (req, res) => {
    try {
      await fn(req, res)
    } catch (err) {
      const status = Number(err?.status) || 500
      if (status >= 500) console.error("[admin]", req.method, req.path, err)
      res.status(status).json({
        error: err?.code || "INTERNAL_ERROR",
        message: status >= 500 ? "Não foi possível concluir. Tente de novo." : err.message,
      })
    }
  }
}

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

router.get("/overview", authMiddleware, requirePermission("overview.view"), wrap(async (req, res) => {
  res.json(await metrics.getOverview(metricsOptions(req)))
}))

router.get("/companies", authMiddleware, requirePermission("companies.view"), wrap(async (req, res) => {
  res.json(await metrics.getCompanies(metricsOptions(req)))
}))

router.get("/companies/:id", authMiddleware, requirePermission("companies.view"), wrap(async (req, res) => {
  const detail = await metrics.getCompanyDetail(req.params.id, metricsOptions(req))
  if (!detail) throw fail(404, "NOT_FOUND", "Empresa não encontrada.")
  if (can(req.adminUser, "audit.view")) {
    const rows = await prisma.adminAuditLog.findMany({
      where: { organizationId: req.params.id },
      orderBy: { createdAt: "desc" },
      take: 10,
    })
    detail.audit = rows.map(mapAuditRow)
  }
  res.json(detail)
}))

const suspendSchema = z.object({ suspended: z.boolean(), reason: z.string().trim().max(300).optional() })

router.post("/companies/:id/suspension", authMiddleware, requirePermission("accounts.suspend"), wrap(async (req, res) => {
  const parsed = suspendSchema.safeParse(req.body)
  if (!parsed.success) throw fail(400, "VALIDATION_ERROR", "Dados inválidos.")
  const org = await prisma.organization.findUnique({
    where: { id: req.params.id },
    include: { members: { select: { user: { select: { role: true } } } } },
  })
  if (!org) throw fail(404, "NOT_FOUND", "Empresa não encontrada.")
  const { suspended, reason } = parsed.data
  if (suspended && org.members.some((m) => m.user.role === "ADMIN")) {
    throw fail(403, "FORBIDDEN", "Esta empresa tem alguém da equipe da plataforma e não pode ser suspensa.")
  }
  await prisma.organization.update({
    where: { id: org.id },
    data: { suspendedAt: suspended ? new Date() : null, suspendedReason: suspended ? reason || null : null },
  })
  await audit(req, {
    action: suspended ? "empresa.suspender" : "empresa.reativar",
    targetType: "empresa",
    targetId: org.id,
    targetLabel: org.name,
    organizationId: org.id,
    detail: reason ? { motivo: reason } : undefined,
  })
  res.json({ ok: true, suspended })
}))

router.post("/users/:id/suspension", authMiddleware, requirePermission("accounts.suspend"), wrap(async (req, res) => {
  const parsed = suspendSchema.safeParse(req.body)
  if (!parsed.success) throw fail(400, "VALIDATION_ERROR", "Dados inválidos.")
  const user = await prisma.user.findUnique({
    where: { id: req.params.id },
    include: { organizationMember: { select: { organizationId: true } } },
  })
  if (!user) throw fail(404, "NOT_FOUND", "Usuário não encontrado.")
  if (user.role === "ADMIN") throw fail(403, "FORBIDDEN", STAFF_PROTECTED)
  const { suspended, reason } = parsed.data
  await prisma.user.update({
    where: { id: user.id },
    data: { suspendedAt: suspended ? new Date() : null, suspendedReason: suspended ? reason || null : null },
  })
  await audit(req, {
    action: suspended ? "usuario.suspender" : "usuario.reativar",
    targetType: "usuario",
    targetId: user.id,
    targetLabel: `${user.name} (${user.email})`,
    organizationId: user.organizationMember?.organizationId,
    detail: reason ? { motivo: reason } : undefined,
  })
  res.json({ ok: true, suspended })
}))

function mapTeamRow(u) {
  const level = levelOf(u)
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    level,
    levelLabel: level ? LEVELS[level].label : "Sem nível",
    lastSeenAt: u.lastSeenAt?.toISOString() || null,
    createdAt: u.createdAt.toISOString(),
  }
}

const teamSelect = { id: true, name: true, email: true, role: true, staffLevel: true, lastSeenAt: true, createdAt: true }

router.get("/team", authMiddleware, requirePermission("team.manage"), wrap(async (_req, res) => {
  const rows = await prisma.user.findMany({ where: { role: "ADMIN" }, select: teamSelect, orderBy: { createdAt: "asc" } })
  res.json({ team: rows.map(mapTeamRow), ...catalog() })
}))

/**
 * Muda nível numa transação com trava única: revalida quem pede e nunca deixa a plataforma sem dono,
 * mesmo com dois donos se rebaixando ao mesmo tempo.
 */
async function changeLevel(req, userId, level) {
  if (userId === req.adminUser.id) throw fail(403, "FORBIDDEN", "Você não pode mudar o próprio nível.")
  const { before, after } = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin-team'))`
    const actor = await tx.user.findUnique({ where: { id: req.adminUser.id }, select: { role: true, staffLevel: true } })
    if (!can(actor, "team.manage")) throw fail(403, "FORBIDDEN", "Seu nível de acesso não permite esta ação.")
    const target = await tx.user.findUnique({ where: { id: userId }, select: { ...teamSelect, suspendedAt: true } })
    if (!target) throw fail(404, "NOT_FOUND", "Usuário não encontrado.")
    if (level && target.suspendedAt) throw fail(409, "SUSPENDED", "Reative esta conta antes de colocar na equipe.")
    const updated = await tx.user.update({
      where: { id: userId },
      data: level ? { role: "ADMIN", staffLevel: level } : { role: "USER", staffLevel: null },
      select: teamSelect,
    })
    return { before: target, after: updated }
  })
  await audit(req, {
    action: !level ? "equipe.remover" : before.role === "ADMIN" ? "equipe.nivel" : "equipe.adicionar",
    targetType: "usuario",
    targetId: after.id,
    targetLabel: `${after.name} (${after.email})`,
    detail: diff({ nivel: levelOf(before) && LEVELS[levelOf(before)].label }, { nivel: level ? LEVELS[level].label : null }),
  })
  return after
}

/** Coloca na equipe: promove um e-mail já cadastrado ou cria a conta. */
router.post("/team", authMiddleware, requirePermission("team.manage"), wrap(async (req, res) => {
  const schema = z.object({
    email: z.string().trim().toLowerCase().email(),
    level: z.enum(LEVEL_KEYS),
    name: z.string().trim().min(2).optional(),
    password: z.string().min(8).max(128).optional(),
  })
  const parsed = schema.safeParse(req.body)
  if (!parsed.success) throw fail(400, "VALIDATION_ERROR", "Confira e-mail, nível e senha (mínimo 8 caracteres).")
  const { email, level, name, password } = parsed.data

  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } })
  if (existing) {
    if (existing.role === "ADMIN") throw fail(409, "ALREADY_STAFF", "Esta pessoa já está na equipe.")
    return res.json({ member: mapTeamRow(await changeLevel(req, existing.id, level)), created: false })
  }
  if (!name || !password) {
    throw fail(422, "NEEDS_ACCOUNT", "Este e-mail ainda não tem conta. Informe nome e senha inicial.")
  }
  await ensureDefaultPlans()
  const freePlan = await prisma.plan.findUnique({ where: { slug: "free" } })
  const passwordHash = await bcrypt.hash(password, 10)
  const user = await prisma.user.create({
    data: {
      name,
      email,
      passwordHash,
      role: "ADMIN",
      staffLevel: level,
      ...(freePlan ? { subscriptions: { create: { planId: freePlan.id, status: "ACTIVE" } } } : {}),
    },
    select: teamSelect,
  })
  await audit(req, {
    action: "equipe.adicionar",
    targetType: "usuario",
    targetId: user.id,
    targetLabel: `${user.name} (${user.email})`,
    detail: { nivel: { de: null, para: LEVELS[level].label } },
  })
  res.status(201).json({ member: mapTeamRow(user), created: true })
}))

router.patch("/team/:id", authMiddleware, requirePermission("team.manage"), wrap(async (req, res) => {
  const parsed = z.object({ level: z.enum(LEVEL_KEYS) }).safeParse(req.body)
  if (!parsed.success) throw fail(400, "VALIDATION_ERROR", "Nível inválido.")
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { role: true } })
  if (target?.role !== "ADMIN") throw fail(404, "NOT_FOUND", "Esta pessoa não está na equipe.")
  res.json({ member: mapTeamRow(await changeLevel(req, req.params.id, parsed.data.level)) })
}))

/** Tira da equipe: a conta continua existindo como cliente comum. */
router.delete("/team/:id", authMiddleware, requirePermission("team.manage"), wrap(async (req, res) => {
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { role: true } })
  if (target?.role !== "ADMIN") throw fail(404, "NOT_FOUND", "Esta pessoa não está na equipe.")
  await changeLevel(req, req.params.id, null)
  res.json({ ok: true })
}))

function mapAuditRow(r) {
  return {
    id: r.id,
    actor: { id: r.actorId, name: r.actorName, email: r.actorEmail, level: r.actorLevel },
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    targetLabel: r.targetLabel,
    organizationId: r.organizationId,
    detail: r.detail || null,
    ip: r.ip,
    createdAt: r.createdAt.toISOString(),
  }
}

router.get("/audit", authMiddleware, requirePermission("audit.view"), wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1)
  const pageSize = 30
  const q = typeof req.query.q === "string" ? req.query.q.trim() : ""
  const area = typeof req.query.area === "string" ? req.query.area.trim() : ""
  const where = {
    ...(area ? { action: { startsWith: `${area}.` } } : {}),
    ...(req.query.actorId ? { actorId: String(req.query.actorId) } : {}),
    ...(q
      ? { OR: ["targetLabel", "actorName", "actorEmail"].map((f) => ({ [f]: { contains: q, mode: "insensitive" } })) }
      : {}),
  }
  const [total, rows] = await prisma.$transaction([
    prisma.adminAuditLog.count({ where }),
    prisma.adminAuditLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
  ])
  res.json({ entries: rows.map(mapAuditRow), total, page, pageSize })
}))

module.exports = router

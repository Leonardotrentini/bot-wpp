/**
 * Teste de integração do painel admin (níveis, suspensão, auditoria, indicadores).
 * GRAVA e APAGA dados: só roda em Postgres LOCAL cujo banco tenha "test" no nome, já com o schema aplicado.
 *
 *   DATABASE_URL=postgresql://postgres@localhost:55433/vesto_admin_test npm run test:admin
 */
const url = String(process.env.DATABASE_URL || "")
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\/[^?]*test/.test(url)) {
  console.error("Recusado: DATABASE_URL precisa ser um Postgres local com 'test' no nome do banco.")
  process.exit(2)
}
process.env.JWT_SECRET = process.env.JWT_SECRET || require("crypto").randomBytes(24).toString("hex")

const express = require("express")
const bcrypt = require("bcryptjs")
const { prisma } = require("../src/lib/prisma")
const { signToken, authMiddleware, isUserSuspended } = require("../src/lib/auth")
const { requirePermissionOrImpersonation } = require("../src/lib/adminAuth")
const { LEVELS, permissionsOf, levelOf } = require("../src/lib/adminPermissions")
const { ensureDefaultPlans } = require("../src/lib/ensureBillingDefaults")
const adminRouter = require("../src/routes/admin")
const { handleAcceptInvite } = require("../src/routes/org")

let ok = 0
let failed = 0
// Senhas geradas a cada execução: nada fixo no código para o detector de segredos acusar.
const fakePass = () => require("crypto").randomBytes(9).toString("hex")
const teamPass = fakePass()
const changedPass = fakePass()

function check(name, cond, extra) {
  if (cond) ok++
  else failed++
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${!cond && extra !== undefined ? ` → ${JSON.stringify(extra).slice(0, 400)}` : ""}`)
}
const DAY = 86400000

async function main() {
  await prisma.adminAuditLog.deleteMany({})
  await prisma.organization.deleteMany({})
  await prisma.crmContact.deleteMany({})
  await prisma.user.deleteMany({})
  await ensureDefaultPlans()

  const app = express()
  app.use(express.json())
  app.use("/admin", adminRouter)
  app.post("/invite", handleAcceptInvite)
  app.get("/probe", authMiddleware, (_q, r) => r.json({ ok: true }))
  app.post("/probe", authMiddleware, (_q, r) => r.json({ ok: true }))
  app.get("/analysis", authMiddleware, requirePermissionOrImpersonation("analysis.view"), (_q, r) => r.json({ ok: true }))
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)) })
  const base = `http://127.0.0.1:${server.address().port}`
  const call = async (token, method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  }

  const hash = await bcrypt.hash(fakePass(), 4)
  const mk = (name, data = {}) => prisma.user.create({ data: { name, email: `${name}@t.test`, passwordHash: hash, ...data } })
  const legacy = await mk("legado", { role: "ADMIN" }) // admin anterior ao recurso
  const staff = {}
  for (const l of Object.keys(LEVELS)) staff[l] = await mk(l.toLowerCase(), { role: "ADMIN", staffLevel: l })
  const mkOrg = async (name, members) => {
    const org = await prisma.organization.create({ data: { name } })
    for (const [user, role] of members) await prisma.organizationMember.create({ data: { organizationId: org.id, userId: user.id, role } })
    return org
  }
  const dono = await mk("dono"); const vend = await mk("vend"); const outro = await mk("outro")
  const orgA = await mkOrg("Loja A", [[dono, "OWNER"], [vend, "SELLER"]])
  const orgB = await mkOrg("Loja B", [[outro, "OWNER"]])
  const T = { legado: await signToken(legacy), dono: await signToken(dono), vend: await signToken(vend), outro: await signToken(outro) }
  for (const l of Object.keys(LEVELS)) T[l] = await signToken(staff[l])

  console.log("\n[toda rota do admin tem permissão]")
  const routes = adminRouter.stack.filter((l) => l.route).map((l) => ({ path: l.route.path, mws: l.route.stack.map((s) => s.handle) }))
  check("nenhuma rota sem requirePermission", routes.every((r) => r.mws[0] === authMiddleware && r.mws[1]?.permission), routes.filter((r) => !r.mws[1]?.permission).map((r) => r.path))
  check("permissões das rotas existem no catálogo", routes.every((r) => LEVELS.SUPER.permissions.includes(r.mws[1].permission)))

  console.log("\n[níveis]")
  check("admin antigo sem nível = dono", levelOf(legacy) === "SUPER")
  check("nível desconhecido = nenhuma permissão", permissionsOf({ role: "ADMIN", staffLevel: "XPTO" }).length === 0)
  check("cliente com staffLevel não ganha nada", permissionsOf({ role: "USER", staffLevel: "SUPER" }).length === 0)
  const matrix = [
    ["GET", "/admin/overview", "overview.view"], ["GET", "/admin/companies", "companies.view"], ["GET", "/admin/team", "team.manage"],
    ["GET", "/admin/audit", "audit.view"], ["GET", "/admin/evo-hosts", "infra.view"], ["DELETE", "/admin/users/x", "accounts.delete"],
    ["POST", "/admin/users/x/suspension", "accounts.suspend"], ["PATCH", "/admin/users/x/subscription", "plans.manage"],
  ]
  for (const [m, p, perm] of matrix) {
    const bad = []
    for (const l of Object.keys(LEVELS)) {
      const r = await call(T[l], m, p, m === "GET" ? undefined : {})
      if ((r.status !== 403) !== LEVELS[l].permissions.includes(perm)) bad.push([l, r.status])
    }
    check(`${m} ${p} segue ${perm}`, !bad.length, bad)
  }
  check("cliente não entra no admin", (await call(T.dono, "GET", "/admin/overview")).status === 403)
  check("sem token = 401", (await call(null, "GET", "/admin/overview")).status === 401)

  console.log("\n[escalada de privilégio]")
  const S = staff.SUPER.id
  check("suporte não troca senha do dono", (await call(T.SUPORTE, "PATCH", `/admin/users/${S}`, { password: fakePass() })).status === 403)
  check("suporte edita cliente", (await call(T.SUPORTE, "PATCH", `/admin/users/${vend.id}`, { name: "Vendedor" })).status === 200)
  check("suporte não liga recurso", (await call(T.SUPORTE, "PATCH", `/admin/users/${vend.id}`, { quadrosHabilitado: true })).status === 403)
  check("analista não edita ninguém", (await call(T.ANALISTA, "PATCH", `/admin/users/${vend.id}`, { name: "Hack" })).status === 403)
  check("role não passa pelo PATCH de usuário", (await call(T.SUPER, "PATCH", `/admin/users/${vend.id}`, { role: "ADMIN" })).status === 400)
  const cr = await call(T.GESTOR, "POST", "/admin/users", { name: "Esperto", email: "Esperto@t.test", password: fakePass(), role: "ADMIN" })
  check("criar usuário ignora role ADMIN", cr.status === 201 && cr.body.user.role === "USER", cr)
  check("gestor não promove", (await call(T.GESTOR, "POST", "/admin/team", { email: "vend@t.test", level: "SUPER" })).status === 403)
  check("dono não muda o próprio nível", (await call(T.SUPER, "PATCH", `/admin/team/${S}`, { level: "GESTOR" })).status === 403)
  const inv = await prisma.orgInvite.create({ data: { organizationId: orgA.id, email: "super@t.test", name: "x", token: "tok", expiresAt: new Date(Date.now() + DAY) } })
  const accepted = await call(null, "POST", "/invite", { token: inv.token, password: fakePass() })
  const after = await prisma.user.findUnique({ where: { id: S } })
  check("convite de empresa não redefine senha da equipe", accepted.status === 409 && after.passwordHash === hash, accepted)

  console.log("\n[equipe]")
  check("e-mail novo pede nome e senha", (await call(T.SUPER, "POST", "/admin/team", { email: "novo@t.test", level: "SUPORTE" })).status === 422)
  const novo = await call(T.SUPER, "POST", "/admin/team", { email: "novo@t.test", level: "SUPORTE", name: "Novo", password: teamPass })
  check("cria conta da equipe", novo.status === 201 && novo.body.member.level === "SUPORTE", novo)
  const T2 = await signToken(await prisma.user.findUnique({ where: { id: novo.body.member.id } }))
  check("remover da equipe", (await call(T.SUPER, "DELETE", `/admin/team/${novo.body.member.id}`)).status === 200)
  check("token antigo perde acesso na hora", (await call(T2, "GET", "/admin/overview")).status === 403)
  const [r1, r2] = await Promise.all([
    call(T.SUPER, "DELETE", `/admin/team/${legacy.id}`),
    call(T.legado, "DELETE", `/admin/team/${S}`),
  ])
  const supers = (await prisma.user.findMany({ where: { role: "ADMIN" } })).filter((u) => levelOf(u) === "SUPER").length
  check("dois donos se removendo juntos: sobra um", supers === 1, { r1: r1.status, r2: r2.status, supers })
  await prisma.user.update({ where: { id: S }, data: { role: "ADMIN", staffLevel: "SUPER" } })

  console.log("\n[entrar na conta]")
  check("financeiro não entra", (await call(T.FINANCEIRO, "POST", `/admin/users/${dono.id}/impersonate`, { mode: "view" })).status === 403)
  check("analista não entra com controle total", (await call(T.ANALISTA, "POST", `/admin/users/${dono.id}/impersonate`, { mode: "full" })).status === 403)
  check("analista sem modo informado também não", (await call(T.ANALISTA, "POST", `/admin/users/${dono.id}/impersonate`)).status === 403)
  await prisma.user.update({ where: { id: dono.id }, data: { lastSeenAt: null } })
  const view = await call(T.ANALISTA, "POST", `/admin/users/${dono.id}/impersonate`, { mode: "view" })
  const vt = view.body?.token
  check("só ver: lê", (await call(vt, "GET", "/probe")).status === 200, view)
  const ro = await call(vt, "POST", "/probe", {})
  check("só ver: não grava", ro.status === 403 && ro.body.error === "READ_ONLY", ro)
  const full = (await call(T.SUPORTE, "POST", `/admin/users/${dono.id}/impersonate`, { mode: "full" })).body.token
  check("controle total: grava", (await call(full, "POST", "/probe", {})).status === 200)
  check("ninguém entra na conta da equipe", (await call(T.GESTOR, "POST", `/admin/users/${S}/impersonate`, { mode: "view" })).status === 403)
  check("análise dentro da conta usa o nível de quem entrou", (await call(vt, "GET", "/analysis", null, { "x-vesto-admin-token": T.ANALISTA })).status === 200)
  check("análise barrada para financeiro", (await call(vt, "GET", "/analysis", null, { "x-vesto-admin-token": T.FINANCEIRO })).status === 403)
  await prisma.user.update({ where: { id: staff.SUPORTE.id }, data: { staffLevel: "FINANCEIRO" } })
  check("rebaixado: sessão na conta cai na hora", (await call(full, "GET", "/probe")).status === 401)
  await prisma.user.update({ where: { id: staff.SUPORTE.id }, data: { staffLevel: "SUPORTE" } })
  check("ver conta não conta como acesso do cliente", (await prisma.user.findUnique({ where: { id: dono.id } })).lastSeenAt === null)

  console.log("\n[suspensão]")
  check("suspende empresa", (await call(T.GESTOR, "POST", `/admin/companies/${orgA.id}/suspension`, { suspended: true, reason: "teste" })).status === 200)
  const sus = await call(T.vend, "GET", "/probe")
  check("membro da empresa suspensa cai", sus.status === 401 && sus.body.error === "ACCOUNT_SUSPENDED", sus)
  check("login/MCP veem como suspenso", (await isUserSuspended(dono.id)) === true)
  check("outra empresa segue normal", (await call(T.outro, "GET", "/probe")).status === 200)
  check("equipe ainda consegue ver a conta suspensa", (await call(vt, "GET", "/probe")).status === 200)
  await call(T.GESTOR, "POST", `/admin/companies/${orgA.id}/suspension`, { suspended: false })
  check("reativada volta a entrar", (await call(T.vend, "GET", "/probe")).status === 200)
  check("suspende usuário", (await call(T.GESTOR, "POST", `/admin/users/${vend.id}/suspension`, { suspended: true })).status === 200)
  check("usuário suspenso cai, dono não", (await call(T.vend, "GET", "/probe")).status === 401 && (await call(T.dono, "GET", "/probe")).status === 200)
  check("equipe não pode ser suspensa", (await call(T.SUPER, "POST", `/admin/users/${staff.SUPORTE.id}/suspension`, { suspended: true })).status === 403)
  check("equipe não pode ser excluída", (await call(T.SUPER, "DELETE", `/admin/users/${staff.SUPORTE.id}`)).status === 403)
  const orgS = await mkOrg("Da casa", [[outro, "SELLER"]].slice(1).concat([[staff.GESTOR, "OWNER"]]).filter(Boolean)).catch(() => null)
  const casa = orgS || (await prisma.organization.findFirst({ where: { members: { some: { userId: staff.GESTOR.id } } } }))
  check("empresa com equipe não é excluída", (await call(T.SUPER, "DELETE", `/admin/organizations/${casa.id}`)).status === 403)

  console.log("\n[indicadores]")
  await prisma.whatsAppConnection.create({ data: { userId: dono.id, instanceName: "i-dono", connected: true, status: "CONNECTED", syncHealth: "HEALTHY", lastWebhookAt: new Date(), lastInboundAt: new Date() } })
  const c = await prisma.crmContact.create({ data: { userId: dono.id, remoteJid: "1@s" } })
  const conv = await prisma.crmConversation.create({ data: { userId: dono.id, contactId: c.id, remoteJid: "1@s" } })
  let n = 0
  const msgs = (count, ageDays, extra) => Array.from({ length: count }, () => ({ userId: dono.id, conversationId: conv.id, messageId: `m${n++}`, timestamp: new Date(Date.now() - ageDays * DAY - 60000), ...extra }))
  await prisma.crmMessage.createMany({ data: [...msgs(5, 0, { fromMe: true }), ...msgs(3, 1, { fromMe: false }), ...msgs(2, 1, { fromMe: true, sentBySource: "sdr" }), ...msgs(100, 9, { fromMe: false }), ...msgs(7, 20, { fromMe: false })] })
  await prisma.crmContactActivity.createMany({ data: [
    { userId: dono.id, contactId: c.id, type: "purchase_confirmed", payload: { amount: 150.5 } },
    { userId: dono.id, contactId: c.id, type: "purchase_confirmed", payload: { amount: "49.50" } },
    { userId: dono.id, contactId: c.id, type: "purchase_confirmed", payload: { amount: null } },
    { userId: dono.id, contactId: c.id, type: "purchase_confirmed", payload: { amount: 1000 }, createdAt: new Date(Date.now() - 8 * DAY) },
  ] })
  const comp = await call(T.SUPER, "GET", "/admin/companies?days=7&refresh=1")
  const A = comp.body.companies.find((x) => x.id === orgA.id)
  check("mensagens do período", A.messages.sent === 7 && A.messages.received === 3 && A.messages.ai === 2, A.messages)
  check("período anterior não mistura", A.messages.previous === 100, A.messages)
  check("vendas somadas, inclusive valor em texto", A.sales.count === 3 && A.sales.amount === 200 && A.sales.previousAmount === 1000, A.sales)
  check("situação: em queda", A.situation.key === "em_queda", A.situation)
  check("empresa sem WhatsApp: não ativada", comp.body.companies.find((x) => x.id === orgB.id).situation.key === "nao_ativada")
  check("empresa automática da equipe fica fora", !comp.body.companies.some((x) => x.id === casa.id))
  const sup = await call(T.SUPORTE, "GET", "/admin/companies?days=7")
  check("suporte não recebe faturamento", sup.body.companies.every((x) => x.sales === null))
  const ov = await call(T.SUPER, "GET", "/admin/overview?days=7")
  check("visão geral bate com as empresas", ov.body.messages.total === 10 && ov.body.sales.amount === 200, ov.body)
  check("gráfico soma o mesmo total", ov.body.daily.length === 7 && ov.body.daily.reduce((a, d) => a + d.sent + d.received, 0) === 10, ov.body.daily)
  check("visão geral esconde faturamento do suporte", (await call(T.SUPORTE, "GET", "/admin/overview?days=7")).body.sales === null)
  const det = await call(T.SUPER, "GET", `/admin/companies/${orgA.id}?days=7`)
  check("detalhe traz membros, dias e auditoria", det.body.members.length === 2 && det.body.daily.length === 7 && det.body.audit.length > 0, det.body)
  check("detalhe esconde auditoria de quem não pode", (await call(T.SUPORTE, "GET", `/admin/companies/${orgA.id}?days=7`)).body.audit === undefined)
  for (const f of ["staff", "suspended", "dormant", "no_whatsapp", "constructor"]) {
    const r = await call(T.SUPER, "GET", `/admin/users?filter=${f}`)
    check(`filtro de usuários: ${f}`, r.status === 200 && Array.isArray(r.body.users), r)
  }

  console.log("\n[infraestrutura]")
  const eu = await call(T.TECNICO, "GET", "/admin/evo-usage?refresh=1")
  check("uso/performance responde", eu.status === 200 && Array.isArray(eu.body.hosts), eu)
  const lineOf = (r, uid) => r.body.connections.find((c) => c.userId === uid)
  check("conexão boa aparece como conectada", lineOf(eu, dono.id)?.syncState === "ok" && lineOf(eu, dono.id)?.signal === "ok", lineOf(eu, dono.id))
  await prisma.whatsAppConnection.update({ where: { userId: dono.id }, data: { connected: false, status: "DISCONNECTED", needsReconnectQr: true } })
  const down = await call(T.TECNICO, "GET", "/admin/evo-usage?refresh=1")
  check("conexão que precisa de QR é sinalizada e contada", lineOf(down, dono.id)?.signal === "reconnect" && down.body.summary.unhealthy === eu.body.summary.unhealthy + 1, lineOf(down, dono.id))
  check("lista de servidores responde", (await call(T.TECNICO, "GET", "/admin/evo-hosts")).status === 200)
  check("criar servidor fica travado sem suporte a Evo3+", (await call(T.SUPER, "POST", "/admin/evo-hosts", {})).status === 400)

  console.log("\n[auditoria]")
  const logs = await prisma.adminAuditLog.findMany({})
  const actions = new Set(logs.map((l) => l.action))
  for (const a of ["conta.visualizar", "conta.entrar", "empresa.suspender", "empresa.reativar", "usuario.suspender", "usuario.editar", "usuario.criar", "equipe.adicionar", "equipe.remover"]) check(`registrou ${a}`, actions.has(a))
  await call(T.SUPER, "PATCH", `/admin/users/${vend.id}`, { password: changedPass })
  const dump = JSON.stringify(await prisma.adminAuditLog.findMany({}))
  check("senha e hash nunca vão para a auditoria", !dump.includes(changedPass) && !dump.includes(teamPass) && !/\$2[aby]\$/.test(dump))
  const au = await call(T.GESTOR, "GET", "/admin/audit?area=empresa&q=loja")
  check("filtro da auditoria", au.body.total === 2 && au.body.entries.every((e) => e.action.startsWith("empresa.")), au.body)

  server.close()
  console.log(`\n${ok} ok, ${failed} falha(s)`)
}

main().catch((e) => { console.error(e); failed++ }).finally(async () => { await prisma.$disconnect(); process.exit(failed ? 1 : 0) })

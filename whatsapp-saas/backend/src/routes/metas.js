/** Metas do mês, metas por vendedor, ranking e gamificação. Dinheiro sempre em centavos. */
const express = require("express")
const { z } = require("zod")
const { prisma } = require("../lib/prisma")
const { authMiddleware } = require("../lib/auth")
const { requireOrgOwner } = require("../lib/orgScope")
const { dayKeyInSp } = require("../lib/messageMetrics")
const calc = require("../lib/metasCalculo")
const real = require("../lib/metasRealizado")
const { enviarTeste, lerPrefs } = require("../lib/gamificacao")

const MES = /^20\d{2}-(0[1-9]|1[0-2])$/
const dinheiro = z.number().int().min(1).max(2_000_000_000)
const taxa = z.number().min(0.1).max(100)

const planoSchema = z.object({
  faturamento: dinheiro,
  ticketNovo: dinheiro,
  ticketRecorrente: dinheiro.nullish(),
  pctRecorrente: z.number().min(0).max(100).default(0),
  cpaNovo: dinheiro,
  taxaQualificacao: taxa,
  taxaOrcamento: taxa.nullish(),
  taxaFechamento: taxa,
  investimentoDisponivel: z.number().int().min(0).max(2_000_000_000).nullish(),
  investimentoManual: z.number().int().min(0).max(2_000_000_000).nullish(),
})
const metaSchema = planoSchema.extend({
  vendedores: z
    .array(z.object({ userId: z.string().min(1), faturamento: z.number().int().min(0).max(2_000_000_000), participa: z.boolean().default(true) }))
    .max(300)
    .default([]),
})
const frases = z.array(z.string().trim().min(3).max(120)).max(20)
const configSchema = z
  .object({ ativo: z.boolean(), corrida: z.boolean(), avisarDono: z.boolean(), frasesIncentivo: frases, frasesCorrida: frases })
  .partial()
const prefSchema = z.object({ venda: z.boolean(), incentivo: z.boolean(), corrida: z.boolean(), checklist: z.boolean() }).partial()

const NOMES = {
  faturamento: "meta de faturamento",
  ticketNovo: "ticket médio de cliente novo",
  ticketRecorrente: "ticket médio de cliente antigo",
  pctRecorrente: "% de clientes antigos",
  cpaNovo: "CPA de novos",
  taxaQualificacao: "% de leads que qualificam",
  taxaOrcamento: "% de qualificados com orçamento",
  taxaFechamento: "% de qualificados que compram",
}

function validar(res, schema, body) {
  const r = schema.safeParse(body)
  if (r.success) return r.data
  const campo = r.error.issues[0]?.path?.[0]
  res.status(400).json({
    error: "VALIDATION_ERROR",
    message: NOMES[campo] ? `Confira o campo: ${NOMES[campo]}.` : "Confira os dados informados.",
  })
  return null
}

async function lerMembros(orgId) {
  const membros = await prisma.organizationMember.findMany({
    where: { organizationId: orgId },
    select: { userId: true, role: true, user: { select: { name: true } } },
    orderBy: { joinedAt: "asc" },
  })
  return membros.map((m) => ({ userId: m.userId, nome: m.user.name, dono: m.role === "OWNER" }))
}

async function lerConfig(orgId) {
  const c = await prisma.crmGamificacaoConfig.findUnique({ where: { organizationId: orgId } })
  return {
    ativo: c?.ativo ?? false,
    corrida: c?.corrida ?? true,
    avisarDono: c?.avisarDono ?? true,
    frasesIncentivo: c?.frasesIncentivo ?? [],
    frasesCorrida: c?.frasesCorrida ?? [],
  }
}

async function montarPainel(scope, mes, hoje = dayKeyInSp(new Date())) {
  const { orgId, isOwner, actorId } = scope
  const [membros, config, prefs, meta] = await Promise.all([
    lerMembros(orgId),
    lerConfig(orgId),
    lerPrefs(actorId),
    prisma.crmMeta.findUnique({ where: { organizationId_mes: { organizationId: orgId, mes } }, include: { vendedores: true } }),
  ])
  const base = {
    mes,
    hoje,
    dono: isOwner,
    config: isOwner ? config : { ativo: config.ativo, corrida: config.corrida },
    prefs,
    membros: isOwner ? membros : undefined,
  }
  if (!meta) return { ...base, meta: null }

  const { inicio, fim } = real.intervaloDoMes(mes)
  const linhas = await real.carregarRealizado(orgId, membros.map((m) => m.userId), inicio, fim)
  const plano = calc.calcularPlano(meta)
  const diasMes = calc.diasNoMes(mes)
  const decorridos = calc.diasDecorridos(mes, hoje)
  const alvoPorUsuario = new Map(meta.vendedores.map((v) => [v.userId, v]))

  const vendedores = membros
    .filter((m) => alvoPorUsuario.has(m.userId))
    .map((m) => {
      const v = alvoPorUsuario.get(m.userId)
      const minhas = linhas.filter((l) => l.userId === m.userId)
      const alvos = calc.alvosDoVendedor(plano, v.faturamento)
      return {
        ...m,
        participa: v.participa,
        alvos,
        realizado: real.somar(minhas),
        semanas: calc.quebrarEmSemanas({ mes, hoje, alvos, realizadoPorSemana: real.somarPorSemana(minhas, mes) }),
      }
    })

  // Só % e nº de vendas: vendedor não vê o faturamento dos colegas.
  const ranking = calc
    .montarRanking(
      vendedores.map((v) => ({
        userId: v.userId,
        nome: v.nome,
        participa: v.participa,
        meta: v.alvos.faturamento,
        realizado: v.realizado.faturamento,
        vendas: v.realizado.vendas,
      })),
    )
    .map((l) => ({ posicao: l.posicao, nome: l.nome, pct: l.pct, vendas: l.vendas, voce: l.userId === actorId }))

  const comum = {
    ...base,
    diasMes,
    decorridos,
    ranking,
    eu: vendedores.find((v) => v.userId === actorId) || null,
  }
  if (!isOwner) return { ...comum, meta: { mes } }

  const { id: _id, organizationId: _org, createdAt: _c, updatedAt: _u, vendedores: _v, ...entrada } = meta
  const realizado = real.somar(linhas)
  const semanasRealizado = real.somarPorSemana(linhas, mes)
  const alvosEmpresa = {
    faturamento: plano.faturamento,
    leads: plano.leads,
    qualificados: plano.qualificados,
    orcamentos: plano.orcamentos,
    vendasNovas: plano.vendasNovas,
    vendas: plano.vendas,
    investimento: plano.investimento,
  }

  const ultimoDia = `${mes}-${diasMes}`
  const gasto = decorridos
    ? await real.carregarGasto(orgId, `${mes}-01`, hoje < ultimoDia ? hoje : ultimoDia)
    : { conectado: false, dias: [] }
  const manual = meta.investimentoManual != null
  const investido = manual
    ? meta.investimentoManual
    : gasto.conectado && !gasto.erro
      ? gasto.dias.reduce((a, d) => a + d.gasto, 0)
      : null
  if (manual || investido == null) delete alvosEmpresa.investimento
  else {
    calc.semanasDoMes(mes).forEach((s, i) => {
      semanasRealizado[i].investimento = gasto.dias.filter((d) => d.dia >= s.inicio && d.dia <= s.fim).reduce((a, d) => a + d.gasto, 0)
    })
  }
  const custo = (n) => (investido != null && n > 0 ? Math.round(investido / n) : null)

  return {
    ...comum,
    meta: entrada,
    plano,
    realizado: {
      ...realizado,
      investimento: investido,
      investimentoOrigem: manual ? "manual" : investido != null ? "meta_ads" : null,
      investimentoErro: gasto.erro || null,
      custoLead: custo(realizado.leads),
      custoQualificado: custo(realizado.qualificados),
      cpaNovo: custo(realizado.vendasNovas),
      conversaoNovos: calc.pct(realizado.vendasNovas, realizado.leads),
      conversaoTotal: calc.pct(realizado.vendas, realizado.leads),
      vendasSemTipo: realizado.vendas - realizado.vendasNovas - realizado.vendasRecorrentes,
    },
    semanas: calc.quebrarEmSemanas({ mes, hoje, alvos: alvosEmpresa, realizadoPorSemana: semanasRealizado }),
    vendedores,
  }
}

/** Médias reais dos últimos 90 dias para preencher o formulário. Sem dado = null (nunca chuta). */
async function sugerir(orgId) {
  const membros = await lerMembros(orgId)
  const fim = new Date()
  fim.setSeconds(0, 0)
  const inicio = new Date(fim.getTime() - 90 * 86_400_000)
  const linhas = await real.carregarRealizado(orgId, membros.map((m) => m.userId), inicio, fim)
  const t = real.somar(linhas)
  const gasto = await real.carregarGasto(orgId, dayKeyInSp(inicio), dayKeyInSp(fim))
  const investido = gasto.dias.reduce((a, d) => a + d.gasto, 0)
  const media = (v, n) => (n > 0 && v > 0 ? Math.round(v / n) : null)
  const taxaOuNada = (a, b) => {
    const p = calc.pct(a, b)
    return p ? Math.min(100, Math.max(0.1, Math.round(p * 10) / 10)) : null
  }
  const comTipo = t.faturamentoNovo + t.faturamentoRecorrente
  return {
    dias: 90,
    vendas: t.vendas,
    leads: t.leads,
    ticketNovo: media(t.faturamentoNovo, t.vendasNovas),
    ticketRecorrente: media(t.faturamentoRecorrente, t.vendasRecorrentes),
    pctRecorrente: comTipo > 0 ? Math.round((t.faturamentoRecorrente / comTipo) * 1000) / 10 : null,
    cpaNovo: media(investido, t.vendasNovas),
    taxaQualificacao: taxaOuNada(t.qualificados, t.leads),
    taxaOrcamento: taxaOuNada(t.orcamentos, t.qualificados),
    taxaFechamento: taxaOuNada(t.vendasNovas, t.qualificados),
  }
}

function createMetasRouter({ io = null } = {}) {
  const router = express.Router()
  router.use(authMiddleware)

  const rota = (fn) => async (req, res) => {
    try {
      if (!req.dataScope?.orgId) return res.status(404).json({ error: "NOT_FOUND", message: "Empresa não encontrada." })
      return await fn(req, res)
    } catch (err) {
      console.error("[metas]", err?.message || err)
      return res.status(500).json({ error: "INTERNAL_ERROR", message: "Não foi possível carregar as metas agora." })
    }
  }

  router.get("/sugestao", requireOrgOwner, rota(async (req, res) => res.json(await sugerir(req.dataScope.orgId))))

  router.post("/simular", requireOrgOwner, rota(async (req, res) => {
    const dados = validar(res, planoSchema, req.body)
    if (dados) return res.json({ plano: calc.calcularPlano(dados) })
  }))

  router.put("/config", requireOrgOwner, rota(async (req, res) => {
    const dados = validar(res, configSchema, req.body)
    if (!dados) return
    const organizationId = req.dataScope.orgId
    await prisma.crmGamificacaoConfig.upsert({ where: { organizationId }, create: { organizationId, ...dados }, update: dados })
    return res.json({ config: await lerConfig(organizationId) })
  }))

  router.put("/preferencias", rota(async (req, res) => {
    const dados = validar(res, prefSchema, req.body)
    if (!dados) return
    const userId = req.user.sub
    await prisma.crmGamificacaoPref.upsert({ where: { userId }, create: { userId, ...dados }, update: dados })
    return res.json({ prefs: await lerPrefs(userId) })
  }))

  router.post("/teste", rota(async (req, res) => {
    const dados = validar(res, z.object({ tipo: z.enum(["venda", "incentivo", "corrida"]) }), req.body)
    if (!dados) return
    await enviarTeste(io, req.user.sub, dados.tipo)
    return res.json({ ok: true })
  }))

  router.param("mes", (req, res, next, mes) =>
    MES.test(mes) ? next() : res.status(400).json({ error: "VALIDATION_ERROR", message: "Mês inválido." }),
  )

  router.get("/:mes", rota(async (req, res) => res.json(await montarPainel(req.dataScope, req.params.mes))))

  router.put("/:mes", requireOrgOwner, rota(async (req, res) => {
    const dados = validar(res, metaSchema, req.body)
    if (!dados) return
    const { vendedores, ...campos } = dados
    const organizationId = req.dataScope.orgId
    const mes = req.params.mes
    const ids = vendedores.map((v) => v.userId)
    if (new Set(ids).size !== ids.length || ids.some((id) => !req.dataScope.userIds.includes(id))) {
      return res.status(400).json({ error: "VALIDATION_ERROR", message: "Vendedor fora da empresa." })
    }
    // null explícito limpa o campo opcional que veio vazio.
    for (const c of ["ticketRecorrente", "taxaOrcamento", "investimentoDisponivel", "investimentoManual"]) campos[c] ??= null
    await prisma.$transaction(async (tx) => {
      const meta = await tx.crmMeta.upsert({
        where: { organizationId_mes: { organizationId, mes } },
        create: { organizationId, mes, ...campos },
        update: campos,
      })
      await tx.crmMetaVendedor.deleteMany({ where: { metaId: meta.id } })
      if (vendedores.length) await tx.crmMetaVendedor.createMany({ data: vendedores.map((v) => ({ ...v, metaId: meta.id })) })
    })
    return res.json(await montarPainel(req.dataScope, mes))
  }))

  return router
}

module.exports = { createMetasRouter, montarPainel, sugerir }

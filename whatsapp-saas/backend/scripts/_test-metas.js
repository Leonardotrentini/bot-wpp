/**
 * Testa metas, ranking e avisos contra um banco DESCARTÁVEL.
 * Uso: TEST_DATABASE_URL=postgresql://…@localhost:porta/banco node scripts/_test-metas.js
 */
const url = process.env.TEST_DATABASE_URL || ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("Defina TEST_DATABASE_URL apontando para um Postgres local descartável.")
  process.exit(1)
}
process.env.DATABASE_URL = url
process.env.JWT_SECRET = "segredo-de-teste-apenas-local-0123456789"

const assert = require("node:assert/strict")
const express = require("express")
const jwt = require("jsonwebtoken")
const calc = require("../src/lib/metasCalculo")

const pushes = []
require("../src/lib/webPush").sendPushToUser = async (userId, p) => {
  pushes.push({ userId, ...p })
  return { sent: 1 }
}
let gastoFalha = false
require("../src/lib/metaAds").fetchMetaAdsDailySpend = async (_i, { since }) => {
  if (gastoFalha) throw new Error("falha simulada")
  return [{ dia: since, gasto: 100_000 }]
}
const { prisma } = require("../src/lib/prisma")
const { dayKeyInSp } = require("../src/lib/messageMetrics")
const { processarVenda, FRASES, CORPOS, preencher, escolherMarco } = require("../src/lib/gamificacao")
const { limparCache } = require("../src/lib/metasRealizado")
const { confirmContactPurchase, saveContactQuote } = require("../src/lib/crmContactActivity")

let n = 0
const ok = (nome) => console.log(`ok ${++n} - ${nome}`)
const marca = `m${Date.now()}`

const ENTRADA = {
  faturamento: 10_000_000, ticketNovo: 100_000, ticketRecorrente: 50_000, pctRecorrente: 20,
  cpaNovo: 10_000, taxaQualificacao: 40, taxaOrcamento: 60, taxaFechamento: 25,
}

function contas() {
  const p = calc.calcularPlano({ ...ENTRADA, investimentoDisponivel: 400_000 })
  // 100 mil: 80 mil de novos / 1.000 = 80 vendas; 20 mil / 500 = 40; 80/25% = 320; 320/40% = 800
  assert.deepEqual([p.vendasNovas, p.vendasRecorrentes, p.qualificados, p.leads, p.orcamentos], [80, 40, 320, 800, 192])
  assert.deepEqual([p.investimento, p.custoLead, p.custoQualificado, p.conversaoNovos, p.conversaoTotal, p.roas], [800_000, 1000, 2500, 10, 15, 12.5])
  assert.deepEqual([p.cenario.vendasNovas, p.cenario.falta, p.cenario.pctMeta], [40, 400_000, 60])
  assert.equal(calc.calcularPlano({ ...ENTRADA, pctRecorrente: 100 }).leads, 0)
  assert.equal(calc.calcularPlano({ ...ENTRADA, pctRecorrente: 0, taxaFechamento: 30, faturamento: 300_000 }).qualificados, 10)
  ok("engenharia reversa da meta")

  for (const mes of ["2026-02", "2028-02", "2026-04", "2026-12"]) {
    const s = calc.semanasDoMes(mes)
    assert.equal(s.length, 4)
    assert.equal(s.reduce((a, x) => a + x.dias, 0), calc.diasNoMes(mes))
    for (const total of [0, 1, 3, 799, 10_000_001]) {
      const partes = calc.dividirInteiro(total, s.map((x) => x.dias))
      assert.equal(partes.reduce((a, b) => a + b, 0), total)
      assert.ok(partes.every((x) => x >= 0))
    }
  }
  const semanas = calc.quebrarEmSemanas({
    mes: "2026-02", hoje: "2026-02-10", alvos: { leads: 400, x: null },
    realizadoPorSemana: [{ leads: 40 }, { leads: 5 }, {}, {}],
  })
  assert.deepEqual(semanas.map((s) => s.itens.leads.meta), [100, 100, 100, 100])
  assert.deepEqual(semanas.map((s) => s.itens.leads.ajustada), [null, 120, 120, 120])
  assert.deepEqual(semanas.map((s) => s.situacao), ["fechada", "atual", "futura", "futura"])
  assert.equal(semanas[0].itens.x, undefined)
  ok("4 semanas somam o mês e redistribuem o que faltou")

  const r = calc.montarRanking([
    { nome: "Ana", participa: true, meta: 100, realizado: 50, vendas: 1 },
    { nome: "Bia", participa: true, meta: 1000, realizado: 400, vendas: 9 },
    { nome: "Caio", participa: false, meta: 10, realizado: 10, vendas: 1 },
    { nome: "Duda", participa: true, meta: 0, realizado: 10, vendas: 1 },
    { nome: "Edu", participa: true, meta: 200, realizado: 100, vendas: 1 },
  ])
  assert.deepEqual(r.map((l) => [l.nome, l.posicao]), [["Ana", 1], ["Edu", 1], ["Bia", 3]])
  ok("ranking por % da própria meta, com empate")

  const dados = { nome: "Maximiliano", lider: "Maximiliano", vendas: 12, pct: 100, posicao: 12 }
  const grupos = [
    ...Object.entries(FRASES).map(([g, l]) => [g, l, 32]),
    ...Object.entries(CORPOS).map(([g, l]) => [g, l, 60]),
  ]
  for (const [grupo, lista, limite] of grupos) {
    assert.equal(new Set(lista).size, lista.length, grupo)
    for (const x of lista) {
      const pronta = preencher(x, dados)
      assert.ok(!/[{}]/.test(pronta), pronta)
      assert.match(pronta, /\p{Extended_Pictographic}/u, pronta)
      assert.ok(pronta.length <= limite, pronta)
    }
  }
  const marcoDe = (n) => escolherMarco({ mes: "2026-12", dia: "2026-12-01", antes: 10, depois: 20, vendasHoje: n }).frases
  assert.equal(marcoDe(4), FRASES.embalo)
  assert.equal(marcoDe(5), FRASES.imparavel)
  ok("todas as frases preenchidas, com emoji, sem repetição e curtas")
}

async function main() {
  contas()

  const org = await prisma.organization.create({ data: { name: marca } })
  const outra = await prisma.organization.create({ data: { name: `${marca}-outra` } })
  const criar = async (nome, orgId, role) => {
    const u = await prisma.user.create({ data: { name: nome, email: `${nome.split(" ")[0]}-${marca}@t.local`, passwordHash: "x" } })
    await prisma.organizationMember.create({ data: { userId: u.id, organizationId: orgId, role } })
    return { id: u.id, token: jwt.sign({ sub: u.id, role: "USER" }, process.env.JWT_SECRET) }
  }
  const dono = await criar("Dono", org.id, "OWNER")
  const ana = await criar("Ana Silva", org.id, "SELLER")
  const beto = await criar("Beto Souza", org.id, "SELLER")
  const intruso = await criar("Intruso", outra.id, "OWNER")

  const app = express()
  app.use(express.json())
  app.use("/m", require("../src/routes/metas").createMetasRouter({}))
  const srv = app.listen(0)
  const pedir = async (u, metodo, caminho, corpo) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/m${caminho}`, {
      method: metodo,
      headers: { "content-type": "application/json", ...(u ? { authorization: `Bearer ${u.token}` } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    })
    return { status: r.status, body: await r.json() }
  }
  const hoje = dayKeyInSp(new Date())
  const mes = hoje.slice(0, 7)
  const corpo = {
    ...ENTRADA,
    vendedores: [
      { userId: ana.id, faturamento: 5_000_000 },
      { userId: beto.id, faturamento: 5_000_000 },
    ],
  }

  // Permissões
  assert.equal((await pedir(null, "GET", `/${mes}`)).status, 401)
  for (const [m, c] of [["PUT", `/${mes}`], ["PUT", "/config"], ["GET", "/sugestao"], ["POST", "/simular"]]) {
    assert.equal((await pedir(ana, m, c, m === "GET" ? null : corpo)).status, 403, c)
  }
  assert.equal((await pedir(dono, "GET", "/2026-13")).status, 400)
  assert.equal((await pedir(dono, "PUT", `/${mes}`, { ...corpo, cpaNovo: 0 })).status, 400)
  assert.equal((await pedir(dono, "PUT", `/${mes}`, { ...corpo, vendedores: [{ userId: intruso.id, faturamento: 1 }] })).status, 400)
  assert.equal((await pedir(dono, "GET", `/${mes}`)).body.meta, null)
  assert.equal((await pedir(dono, "PUT", `/${mes}`, corpo)).status, 200)
  assert.equal((await pedir(dono, "PUT", `/${mes}`, corpo)).status, 200)
  assert.equal(await prisma.crmMetaVendedor.count({ where: { meta: { organizationId: org.id } } }), 2)
  assert.equal((await pedir(intruso, "GET", `/${mes}`)).body.meta, null)
  ok("só o dono edita; empresas isoladas; salvar de novo não duplica")

  // Funil real
  const inicioMes = new Date(`${mes}-01T03:00:00.000Z`)
  const contato = async (u, i, { em = new Date(), antes = false } = {}) => {
    const jid = `55119${i}${marca.slice(-7)}@s.whatsapp.net`
    const c = await prisma.crmContact.create({ data: { userId: u.id, remoteJid: jid, name: `Cliente ${i}` } })
    const v = await prisma.crmConversation.create({ data: { userId: u.id, contactId: c.id, remoteJid: jid } })
    const msg = (t, k) => prisma.crmMessage.create({ data: { userId: u.id, conversationId: v.id, messageId: `${marca}${i}${k}`, fromMe: false, body: "oi", timestamp: t } })
    if (antes) await msg(new Date(inicioMes.getTime() - 1000), "a")
    await msg(em, "b")
    return c
  }
  const c1 = await contato(ana, 1)
  await contato(ana, 2, { antes: true })
  const c3 = await contato(beto, 3, { em: inicioMes })
  const tag = await prisma.crmTag.create({ data: { userId: ana.id, name: " Qualificado " } })
  await prisma.crmContactTag.create({ data: { contactId: c1.id, tagId: tag.id } })
  await prisma.crmContactActivity.create({ data: { userId: ana.id, contactId: c1.id, type: "tag_added", payload: { tagName: "QUALIFICADO" } } })
  // Qualificado no mês passado cuja tag foi recriada agora (reatribuição) não conta de novo.
  const tagB = await prisma.crmTag.create({ data: { userId: beto.id, name: "QUALIFICADO" } })
  await prisma.crmContactTag.create({ data: { contactId: c3.id, tagId: tagB.id } })
  await prisma.crmContactActivity.create({ data: { userId: beto.id, contactId: c3.id, type: "tag_added", payload: { tagName: "QUALIFICADO" }, createdAt: new Date(inicioMes.getTime() - 86_400_000) } })
  await saveContactQuote(prisma, null, { userId: ana.id, contactId: c1.id, amount: 1500 })
  await saveContactQuote(prisma, null, { userId: ana.id, contactId: c1.id, amount: 1600 })
  limparCache(org.id)
  let p = (await pedir(dono, "GET", `/${mes}`)).body
  assert.deepEqual([p.realizado.leads, p.realizado.qualificados, p.realizado.orcamentos], [2, 1, 1])
  assert.equal(p.semanas[0].itens.leads.realizado >= 1, true)
  assert.equal(p.semanas.reduce((a, s) => a + s.itens.leads.realizado, 0), 2)
  assert.equal(p.realizado.investimento, null)
  ok("leads, qualificados e orçamentos contados uma vez")

  // Desligado = silêncio
  const vender = (u, c, amount, extra = {}) =>
    confirmContactPurchase(prisma, null, { userId: u.id, contactId: c.id, amount, customerType: "new", skipMeta: true, ...extra })
  const esperar = () => new Promise((r) => setTimeout(r, 400))
  await vender(ana, c1, 1000)
  await esperar()
  assert.equal(pushes.length, 0)
  assert.equal((await pedir(dono, "PUT", "/config", { ativo: true })).status, 200)
  ok("sem ligar a gamificação, nenhum aviso sai")

  // Venda real: vendedor e dono recebem
  await vender(beto, c3, 2000)
  await esperar()
  const de = (u, t) => pushes.filter((x) => x.userId === u.id && x.data.type === `gamificacao_${t}`)
  assert.equal(de(beto, "venda").length, 1)
  assert.match(de(beto, "venda")[0].body, /2\.000,00 · cliente novo · Cliente 3/)
  assert.equal(de(dono, "venda").length, 1)
  assert.match(de(dono, "venda")[0].body, /^🙌 Beto · 💸 R\$/)
  assert.equal(de(ana, "venda").length, 0)
  assert.equal(de(beto, "incentivo").length, 1)
  ok("aviso de venda para quem vendeu e para o dono")

  // Corrida controlada pelo relógio
  const noMeio = new Date(`${hoje}T15:00:00.000Z`)
  const venda = async (u, c, valor, agora, extra = {}) => {
    const a = await prisma.crmContactActivity.create({
      data: { userId: u.id, contactId: c.id, type: "purchase_confirmed", payload: { amount: valor, customerType: "new" }, createdAt: extra.quando || agora },
    })
    return processarVenda(null, { userId: u.id, atividadeId: a.id, valor, customerType: "new", quando: extra.quando || agora, agora })
  }
  await prisma.crmGamificacaoEnvio.deleteMany({ where: { userId: { in: [ana.id, beto.id, dono.id] } } })
  let e = await venda(ana, c1, 5000, noMeio)
  assert.equal(e.filter((x) => x.tipo === "corrida").length, 1)
  assert.equal(e.find((x) => x.tipo === "corrida").userId, beto.id)
  assert.match(e.find((x) => x.tipo === "corrida").titulo, /ana/i)
  assert.ok(!/R\$/.test(e.find((x) => x.tipo === "corrida").corpo))
  e = await venda(beto, c3, 9000, noMeio)
  assert.deepEqual(e.filter((x) => x.tipo === "corrida").map((x) => x.userId), [ana.id])
  e = await venda(ana, c1, 9000, noMeio)
  assert.equal(e.filter((x) => x.tipo === "corrida").length, 0)
  ok("corrida avisa na troca de líder, uma vez por dia, sem expor valores")

  const noite = new Date(`${hoje}T02:30:00.000Z`)
  await prisma.crmGamificacaoEnvio.deleteMany({ where: { tipo: "corrida" } })
  e = await venda(beto, c3, 9000, noite, { quando: noMeio })
  assert.equal(e.filter((x) => x.tipo === "corrida").length, 0)
  assert.equal(e.filter((x) => x.tipo === "venda").length, 2)
  ok("à noite não tem corrida, mas a venda avisa")

  e = await venda(ana, c1, 40_000, noMeio)
  const cem = e.find((x) => x.tipo === "incentivo").titulo
  assert.ok(FRASES.meta100.some((x) => preencher(x, { nome: "Ana" }) === cem), cem)
  await prisma.crmGamificacaoEnvio.deleteMany({ where: { tipo: "incentivo" } })
  let incentivos = 0
  for (let i = 0; i < 5; i++) incentivos += (await venda(beto, c3, 1, noMeio)).filter((x) => x.tipo === "incentivo").length
  assert.equal(incentivos, 2)
  ok("marco de 100% e limite de 2 incentivos por dia")

  await pedir(ana, "PUT", "/preferencias", { venda: false, incentivo: false })
  e = await venda(ana, c1, 10, noMeio)
  assert.deepEqual(e.map((x) => x.userId), [dono.id])
  const antiga = new Date(noMeio.getTime() - 3 * 86_400_000)
  assert.equal(await venda(beto, c3, 10, noMeio, { quando: antiga }), null)
  const ativ = await prisma.crmContactActivity.findFirst({ where: { userId: beto.id, type: "purchase_confirmed" }, orderBy: { createdAt: "desc" } })
  const mesmo = { userId: beto.id, atividadeId: `${ativ.id}x`, valor: 1, customerType: "new", quando: noMeio, agora: noMeio }
  const dupla = await Promise.all([processarVenda(null, mesmo), processarVenda(null, mesmo)])
  assert.equal(dupla.flat().filter((x) => x.tipo === "venda" && x.userId === beto.id).length, 1)
  ok("preferência respeitada, venda antiga não comemora, sem aviso duplicado")

  // Visão do vendedor
  limparCache(org.id)
  p = (await pedir(ana, "GET", `/${mes}`)).body
  assert.deepEqual([p.plano, p.vendedores, p.realizado, p.semanas, p.membros], [undefined, undefined, undefined, undefined, undefined])
  assert.equal(p.eu.userId, ana.id)
  assert.deepEqual(Object.keys(p.ranking[0]).sort(), ["nome", "pct", "posicao", "vendas", "voce"])
  assert.equal(p.ranking.filter((l) => l.voce).length, 1)
  assert.equal(JSON.stringify(p).includes("cpaNovo"), false)
  ok("vendedor vê a própria meta e o ranking, não os números da empresa")

  // Investimento
  await prisma.metaIntegration.create({ data: { userId: dono.id, pixelId: "1", accessToken: "t", adAccountId: "123", adsEnabled: true } })
  p = (await pedir(dono, "GET", `/${mes}`)).body
  assert.deepEqual([p.realizado.investimento, p.realizado.investimentoOrigem, p.semanas[0].itens.investimento.realizado], [100_000, "meta_ads", 100_000])
  assert.equal(p.realizado.custoLead, 50_000)
  await pedir(dono, "PUT", `/${mes}`, { ...corpo, investimentoManual: 40_000 })
  p = (await pedir(dono, "GET", `/${mes}`)).body
  assert.deepEqual([p.realizado.investimento, p.realizado.investimentoOrigem, p.semanas[0].itens.investimento], [40_000, "manual", undefined])
  await pedir(dono, "PUT", `/${mes}`, corpo)
  assert.equal((await pedir(dono, "GET", `/${mes}`)).body.realizado.investimentoOrigem, "meta_ads")
  const futuro = (await pedir(dono, "GET", "/2099-01")).body
  assert.equal(futuro.meta, null)
  const s = (await pedir(dono, "GET", "/sugestao")).body
  assert.equal(s.ticketNovo > 0 && s.taxaQualificacao > 0, true)
  assert.equal(s.ticketRecorrente, null)
  ok("investimento automático, manual e sugestão pelo histórico")

  srv.close()
  await prisma.organization.deleteMany({ where: { id: { in: [org.id, outra.id] } } })
  await prisma.$disconnect()
  console.log("Tudo certo.")
}

main().catch(async (err) => {
  console.error(err)
  process.exit(1)
})

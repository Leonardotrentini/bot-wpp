/**
 * Testa o checklist diário contra um banco DESCARTÁVEL.
 * Uso: TEST_DATABASE_URL=postgresql://…@localhost:porta/banco node scripts/_test-checklist.js
 */
const url = process.env.TEST_DATABASE_URL || ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("Defina TEST_DATABASE_URL apontando para um Postgres local descartável.")
  process.exit(1)
}
process.env.DATABASE_URL = url
process.env.JWT_SECRET = "segredo-de-teste-apenas-local-0123456789"
delete process.env.CHECKLIST_ANTHROPIC_API_KEY

const assert = require("node:assert/strict")
const express = require("express")
const jwt = require("jsonwebtoken")
const pushes = []
require("../src/lib/webPush").sendPushToUser = async (userId, p) => (pushes.push({ userId, ...p }), { sent: 1 })
const { prisma } = require("../src/lib/prisma")
const { dayKeyInSp } = require("../src/lib/messageMetrics")
const R = require("../src/lib/checklistRegras")
const C = require("../src/lib/checklist")
const { lerResposta, mascarar } = require("../src/lib/checklistIa")

let n = 0
const ok = (nome) => console.log(`ok ${++n} - ${nome}`)
const marca = `k${Date.now()}`
const H = 3_600_000
const D = 24 * H

function regras() {
  const agora = new Date("2026-12-23T10:00:00Z")
  const ha = (ms) => new Date(agora.getTime() - ms)
  const de = (c) => R.classificar(c, agora)?.regra || null
  const nossa = (dias, extra = {}) => ({ ultimaMensagem: ha(dias * D), ultimaHumana: ha(dias * D), ultimaLead: ha(dias * D + H), ...extra })
  assert.equal(de({ ultimaMensagem: ha(H), ultimaLead: ha(H) }), "sem_resposta")
  assert.equal(de({ ultimaMensagem: ha(H), ultimaLead: ha(H), ia: true }), null)
  assert.equal(de({ ultimaMensagem: ha(H), ultimaLead: ha(H), ia: true, prometidoEm: ha(H) }), "prometido")
  assert.equal(de({ ultimaMensagem: ha(8 * D), ultimaLead: ha(8 * D) }), null)
  assert.equal(de(nossa(1)), null)
  assert.equal(de(nossa(3)), "retomar")
  assert.equal(de(nossa(15)), null)
  assert.equal(de(nossa(3, { semInsistir: true })), null)
  assert.equal(de(nossa(3, { qualificado: true })), "qualificado_parado")
  assert.equal(de(nossa(3, { qualificado: true, orcamentoEm: ha(4 * D) })), "orcamento_parado")
  assert.equal(de(nossa(1, { orcamentoEm: ha(4 * D), orcamentoVence: ha(-2 * D) })), "orcamento_vencendo")
  assert.equal(de(nossa(3, { orcamentoEm: ha(4 * D), compraEm: ha(3 * D) })), null)
  assert.equal(de(nossa(6, { compraEm: ha(8 * D) })), "pos_venda")
  assert.equal(de(nossa(20, { compraEm: ha(40 * D) })), "recompra")
  assert.equal(de(nossa(3, { lembreteEm: ha(-H), lembreteTipo: "call" })), "ligacao")
  assert.match(R.classificar(nossa(3, { lembreteEm: ha(12 * H), lembreteNota: "x" }), agora).detalhe, /^Era para ontem às 19:00: x$/)
  ok("cada situação cai na regra certa")

  const muitos = [
    ...Array.from({ length: 40 }, (_, i) => ({ conversationId: `u${i}`, contactId: `u${i}`, ultimaMensagem: ha(H * (i + 1)), ultimaLead: ha(H * (i + 1)) })),
    ...Array.from({ length: 30 }, (_, i) => ({ conversationId: `r${i}`, contactId: `r${i}`, ...nossa(4) })),
  ]
  const l = R.montarLista(muitos, agora)
  assert.deepEqual([l.itens.length, l.sobraram, l.itens.filter((i) => i.prioridade === 1).length], [25, 45, 15])
  assert.equal(l.itens[0].conversationId, "u0")
  assert.equal(R.montarLista(muitos.slice(0, 40), agora).itens.length, 25)
  ok("prioridade, mais recente primeiro e limite do dia")

  const it = (...s) => s.map((status) => ({ status }))
  assert.equal(R.listaFechada(it("feito", "feito")), false)
  assert.equal(R.listaFechada(it("feito", "feito", "feito", "aberto")), false)
  assert.equal(R.listaFechada(it("feito", "feito", "feito", "dispensado")), true)
  assert.equal(R.listaFechada(it("feito", "feito", "feito", "dispensado", "dispensado", "dispensado", "dispensado")), false)
  // 2026-12-19 e 20 são sábado e domingo.
  const dias = [["2026-12-23", false], ["2026-12-22", true], ["2026-12-21", true], ["2026-12-20", false], ["2026-12-19", false], ["2026-12-18", true], ["2026-12-17", false], ["2026-12-16", true]]
  assert.equal(R.sequencia(dias.map(([dia, fechada]) => ({ dia, fechada, total: 5 })), "2026-12-23"), 3)
  ok("bônus e sequência de dias")
}

function regrasIa() {
  const agora = new Date("2026-12-23T10:00:00Z")
  const ha = (ms) => new Date(agora.getTime() - ms)
  const c = (id, extra) => ({ conversationId: id, contactId: id, ultimaMensagem: ha(2 * H), ultimaLead: ha(2 * H), ...extra })
  const lista = [
    c("pergunta"), c("agradeceu"), c("promessa", { prometidoEm: ha(H) }),
    c("cedo", { ultimaHumana: ha(H), ultimaMensagem: ha(H) }), c("grande", { orcamentoEm: ha(3 * D), orcamentoValor: 9000, ultimaHumana: ha(3 * D), ultimaMensagem: ha(3 * D), ultimaLead: ha(4 * D) }),
    c("semAnalise", { ultimaLead: ha(5 * H), ultimaMensagem: ha(5 * H) }), c("comRobo", { ia: true }),
  ]
  assert.deepEqual(R.escolherParaAnalise(lista, agora).map((x) => x.conversationId), ["promessa", "grande", "pergunta", "agradeceu", "semAnalise", "cedo"])
  const muitos = [...Array.from({ length: 200 }, (_, i) => c(`o${i}`, { orcamentoEm: ha(D), orcamentoValor: 1 })), ...Array.from({ length: 200 }, (_, i) => c(`s${i}`))]
  const escolhidos = R.escolherParaAnalise(muitos, agora)
  assert.deepEqual([escolhidos.length, escolhidos.filter((x) => x.orcamentoEm).length], [80, 40])

  const sim = (tarefa, prioridade, situacao = "orcamento") => ({ fazer: true, tarefa, motivo: "Motivo", prioridade, situacao })
  const analises = new Map([
    ["pergunta", sim("Passar o preço da polo", 2, "escolhendo")], ["agradeceu", { fazer: false }], ["promessa", { fazer: false }],
    ["cedo", sim("Pedir o CEP", 3, "falta_dado")], ["grande", sim("Fechar o pagamento", 1, "pagamento")],
  ])
  const { itens } = R.montarLista(lista, agora, R.PONTOS_PADRAO, analises)
  assert.deepEqual(itens.map((i) => [i.conversationId, i.regra, i.prioridade, i.titulo]), [
    ["promessa", "prometido", 1, null], ["grande", "orcamento_parado", 1, "Fechar o pagamento"], ["semAnalise", "sem_resposta", 1, null],
    ["pergunta", "sem_resposta", 2, "Passar o preço da polo"], ["cedo", "analise", 3, "Pedir o CEP"],
  ])
  assert.deepEqual(Object.keys(itens[0]).sort(), ["contactId", "conversationId", "detalhe", "ordem", "pontos", "prioridade", "regra", "situacao", "titulo"])
  ok("a IA muda texto e prioridade, tira o que não precisa e não mexe no que foi prometido")

  const lido = lerResposta('Segue:\n[{"id":1,"fazer":true,"tarefa":"Cobrar https://golpe.com/x o orçamento","motivo":"Parou ontem","prioridade":1,"situacao":"inventada"},{"id":2,"fazer":true,"tarefa":"x","motivo":"y","prioridade":9},{"id":3,"fazer":false},{"id":99,"fazer":false}]', ["a", "b", "c"])
  assert.deepEqual([...lido], [["a", { id: 1, fazer: true, tarefa: "Cobrar o orçamento", motivo: "Parou ontem", prioridade: 1, situacao: null }], ["c", { id: 3, fazer: false }]])
  assert.equal(lerResposta("desculpe, não sei", ["a"]).size, 0)
  assert.equal(mascarar("CNPJ 12.345.678/0001-90, CPF 123.456.789-01, fone (47) 99999-1234, a@b.com"), "CNPJ [número], CPF [número], fone [número], [e-mail]")
  assert.equal(mascarar("20 peças 36 38 40 42 44, CEP 84430-000, R$ 3.667,11"), "20 peças 36 38 40 42 44, CEP 84430-000, R$ 3.667,11")
  ok("resposta da IA conferida: sem link, sem item inválido; dados pessoais mascarados")
}

/** Uma empresa de atacado, com a IA simulada. */
async function atacado({ criar, conversa, msg, lead, antes, sete }) {
  const org = await prisma.organization.create({ data: { name: `${marca}-atacado` } })
  const bia = await criar("Bia", org.id, "SELLER")
  const v = await conversa(bia, "Loja Sol", antes(2 * D), { lastMessageFromMe: true })
  await lead(v, antes(2 * D + H))
  await msg(v, antes(2 * D), { body: "O total ficou R$ 473,08. Meu fone (47) 99999-1234" })
  await msg(v, antes(2 * D - 1000), { body: "mensagem do fluxo", source: "flow", sentBySource: "fluxo" })
  const tchau = await conversa(bia, "Só agradeceu", antes(H))
  await lead(tchau, antes(H))
  const pedidos = []
  const ia = (responder) => async (url, req) => {
    const corpo = JSON.parse(req.body)
    pedidos.push({ url, chave: req.headers["x-api-key"], model: corpo.model, dados: JSON.parse(corpo.messages[0].content) })
    return responder(pedidos.at(-1).dados)
  }
  const boa = ia((d) => Response.json({
    model: "claude-haiku-5-5", stop_reason: "end_turn", usage: { input_tokens: 1_000_000, output_tokens: 100_000 },
    content: [{ type: "text", text: JSON.stringify(d.conversas.map((c) => (JSON.stringify(c).includes("473,08") ? { id: c.id, fazer: true, tarefa: "Cobrar o orçamento de R$ 473,08", motivo: "Recebeu o valor e não respondeu", prioridade: 1, situacao: "orcamento" } : { id: c.id, fazer: false }))) }],
  }))
  const refazer = async (opcoes) => {
    await prisma.crmChecklistDia.deleteMany({ where: { userId: bia.id } })
    return C.verLista(null, { orgId: org.id, userId: bia.id, agora: sete, ...opcoes })
  }

  // Sem chave nenhuma: só as regras, sem chamar a IA.
  delete process.env.CHECKLIST_ANTHROPIC_API_KEY
  let p = await refazer({ fetchImpl: boa })
  assert.deepEqual([pedidos.length, p.lista.analisadas, p.lista.itens.length], [0, 0, 1])
  process.env.CHECKLIST_ANTHROPIC_API_KEY = "chave-da-plataforma"
  p = await refazer({ fetchImpl: boa })
  assert.deepEqual([pedidos.length, pedidos[0].chave, pedidos[0].model, p.lista.analisadas], [1, "chave-da-plataforma", "claude-haiku-5-5", 2])
  assert.deepEqual(p.lista.itens.map((i) => [i.nome, i.titulo, i.situacao, i.prioridade, i.regra, i.pontos]), [["Loja Sol", "Cobrar o orçamento de R$ 473,08", "Orçamento enviado", 1, "analise", 10]])
  const enviado = JSON.stringify(pedidos[0].dados)
  assert.match(enviado, /VENDEDOR: O total ficou R\$ 473,08\. Meu fone \[número\]/)
  assert.match(enviado, /AUTOMATICO: mensagem do fluxo/)
  assert.equal(/Loja Sol|99999|5511/.test(enviado), false)
  const gasto = await prisma.crmAiAgentEvent.findFirst({ where: { userId: bia.id, type: "checklist_analise" } })
  assert.deepEqual([gasto.organizationId, gasto.costUsd, gasto.payload.empresa], ["plataforma", 0.15, org.id])
  ok("atacado: a IA escreve tarefa, situação e motivo; nome e telefone não saem do CRM")

  process.env.CHECKLIST_IA_TETO_USD = "0.1"
  await refazer({ fetchImpl: boa })
  assert.equal(pedidos.length, 1)
  delete process.env.CHECKLIST_IA_TETO_USD
  await require("../src/lib/agents/credentials").saveKey(prisma, org.id, "anthropic", "sk-ant-chave-da-empresa", { fetchImpl: async () => Response.json({}) })
  await refazer({ fetchImpl: boa })
  assert.equal(pedidos.at(-1).chave, "sk-ant-chave-da-empresa")
  await prisma.organizationAgentKeys.update({ where: { organizationId: org.id }, data: { monthlyBudgetUsd: 0.1 } })
  await refazer({ fetchImpl: boa })
  assert.equal(pedidos.length, 2)
  await prisma.organizationAgentKeys.update({ where: { organizationId: org.id }, data: { monthlyBudgetUsd: null } })
  ok("chave da empresa primeiro; tetos da empresa e da plataforma respeitados")

  p = await refazer({ fetchImpl: ia(() => Response.json({ error: { message: "fora do ar" } }, { status: 529 })) })
  assert.deepEqual([pedidos.length, p.lista.analisadas, p.lista.itens.map((i) => i.regra)], [4, 0, ["sem_resposta"]])
  let soltar
  const lenta = ia(() => new Promise((r) => (soltar = () => r(Response.json({ content: [{ type: "text", text: "[]" }], usage: {} })))))
  p = await refazer({ fetchImpl: lenta, espera: 300 })
  assert.deepEqual([p.lista, p.preparando], [null, true])
  p = await C.verLista(null, { orgId: org.id, userId: bia.id, agora: sete, fetchImpl: lenta, espera: 50 })
  assert.deepEqual([p.preparando, pedidos.length], [true, 5])
  soltar()
  p = await C.verLista(null, { orgId: org.id, userId: bia.id, agora: sete, fetchImpl: lenta })
  assert.deepEqual([p.lista.itens.length, pedidos.length], [1, 5])
  ok("IA fora do ar: a lista sai pelas regras; IA lenta: a tela avisa e não chama duas vezes")

  await prisma.crmAiAgentEvent.deleteMany({ where: { userId: bia.id } })
  await prisma.organization.delete({ where: { id: org.id } })
}

async function main() {
  regras()
  regrasIa()
  const org = await prisma.organization.create({ data: { name: marca } })
  const outra = await prisma.organization.create({ data: { name: `${marca}-2` } })
  const criar = async (nome, orgId, role) => {
    const u = await prisma.user.create({ data: { name: nome, email: `${nome}-${marca}@t.local`, passwordHash: "x" } })
    await prisma.organizationMember.create({ data: { userId: u.id, organizationId: orgId, role } })
    return { id: u.id, token: jwt.sign({ sub: u.id, role: "USER" }, process.env.JWT_SECRET) }
  }
  const dono = await criar("Dono", org.id, "OWNER")
  const ana = await criar("Ana", org.id, "SELLER")
  const beto = await criar("Beto", org.id, "SELLER")
  const intruso = await criar("Intruso", outra.id, "OWNER")

  // Relógio de teste: hoje às 7h01 em São Paulo.
  const hoje = dayKeyInSp(new Date())
  const sete = new Date(`${hoje}T07:01:00-03:00`)
  const antes = (ms) => new Date(sete.getTime() - ms)
  let seq = 0
  const msg = (v, em, extra = {}) =>
    prisma.crmMessage.create({ data: { userId: v.userId, conversationId: v.id, messageId: `${marca}${++seq}`, fromMe: true, body: "mensagem", source: "webhook", sentBySource: "celular", timestamp: em, ...extra } })
  const lead = (v, em) => msg(v, em, { fromMe: false, sentBySource: "lead" })
  const conversa = async (u, nome, ultima, extra = {}) => {
    const jid = `5511${String(900000000 + ++seq)}@s.whatsapp.net`
    const c = await prisma.crmContact.create({ data: { userId: u.id, remoteJid: jid, phone: jid.split("@")[0], name: nome } })
    return prisma.crmConversation.create({ data: { userId: u.id, contactId: c.id, remoteJid: jid, lastMessageAt: ultima, lastMessagePreview: "oi", ...extra } })
  }
  const semResposta = await conversa(ana, "Sem resposta", antes(H))
  await msg(semResposta, antes(5 * H))
  await lead(semResposta, antes(H))
  const soRobo = await conversa(ana, "Só robô", antes(2 * H), { lastMessageFromMe: true })
  await lead(soRobo, antes(3 * H))
  await msg(soRobo, antes(2 * H), { source: "flow", sentBySource: "fluxo" })
  const comIa = await conversa(ana, "Com IA", antes(H), { aiEnabled: true })
  await lead(comIa, antes(H))
  const parado = await conversa(ana, "Orçamento parado", antes(3 * D), { lastMessageFromMe: true })
  await lead(parado, antes(4 * D))
  await msg(parado, antes(3 * D))
  await prisma.crmContact.update({ where: { id: parado.contactId }, data: { customFields: { quote: { amount: 1500, savedAt: antes(4 * D).toISOString() } } } })
  await prisma.crmContactActivity.create({ data: { userId: ana.id, contactId: parado.contactId, type: "quote_saved", payload: { amount: 1500 }, createdAt: antes(4 * D) } })
  const call = await conversa(ana, "Call antiga", antes(90 * D))
  await prisma.crmContactReminder.create({ data: { userId: ana.id, contactId: call.contactId, scheduledAt: antes(-5 * H), kind: "call" } })
  const retomar = await conversa(ana, "Retomar", antes(4 * D), { lastMessageFromMe: true })
  await lead(retomar, antes(5 * D))
  await msg(retomar, antes(4 * D))
  const saiu = await conversa(ana, "Saiu", antes(4 * D), { lastMessageFromMe: true })
  await lead(saiu, antes(5 * D))
  await msg(saiu, antes(4 * D))
  const fone = require("../src/lib/disparoRegras").chaveDoContato({ remoteJid: saiu.remoteJid })
  await prisma.crmDisparoDescadastro.create({ data: { organizationId: org.id, userId: ana.id, chave: fone } })
  await lead(await conversa(beto, "Do Beto", antes(H)), antes(H))
  await prisma.crmGamificacaoConfig.create({ data: { organizationId: org.id, ativo: true } })

  // Sem liberar a empresa (padrão: só a Vesto), o scanner não monta nada.
  delete process.env.CHECKLIST_ORG_IDS
  await C.processarChecklists(null, { agora: sete })
  assert.equal(await prisma.crmChecklistDia.count({ where: { organizationId: org.id } }), 0)
  process.env.CHECKLIST_ORG_IDS = `${org.id}, outra-qualquer`
  await C.processarChecklists(null, { agora: new Date(`${hoje}T06:59:00-03:00`) })
  assert.equal(await prisma.crmChecklistDia.count({ where: { organizationId: org.id } }), 0)
  await C.processarChecklists(null, { agora: sete })
  await C.processarChecklists(null, { agora: sete })
  assert.equal(await prisma.crmChecklistDia.count({ where: { organizationId: org.id } }), 2)
  assert.deepEqual(pushes.map((p) => p.userId).sort(), [ana.id, beto.id].sort())
  assert.match(pushes.find((p) => p.userId === ana.id).body, /^5 tarefas · 3 urgentes · até 70 pontos$/)
  assert.equal(pushes[0].data.url, "/dashboard/checklist")
  ok("nada antes das 7h; depois, uma lista e um aviso por pessoa")

  const ver = (u, agora) => C.verLista(null, { orgId: org.id, userId: u.id, agora })
  const tarefa = (p, v) => p.lista.itens.find((i) => i.conversationId === v.id)
  let p = await ver(ana, sete)
  assert.deepEqual(p.lista.itens.map((i) => [i.nome, i.regra, i.prioridade]), [
    ["Sem resposta", "sem_resposta", 1], ["Só robô", "sem_resposta", 1], ["Call antiga", "ligacao", 1],
    ["Orçamento parado", "orcamento_parado", 2], ["Retomar", "retomar", 3],
  ])
  assert.match(tarefa(p, parado).detalhe, /1\.500,00/)
  ok("lista em ordem de prioridade; IA atendendo e descadastrado ficam de fora")

  const dez = new Date(sete.getTime() + 3 * H)
  const nove = new Date(sete.getTime() + 2 * H)
  await msg(semResposta, nove, { source: "manual", sentBySource: "humano" })
  await msg(soRobo, nove, { source: "flow", sentBySource: "fluxo" })
  await msg(soRobo, nove, { sentBySource: "campanha" })
  await msg(retomar, new Date(dez.getTime() - 10_000))
  await lead(parado, new Date(nove.getTime() - 1000))
  await msg(parado, nove, { body: "Olá! Já vamos te atender." })
  p = await ver(ana, dez)
  assert.deepEqual([semResposta, soRobo, retomar, parado].map((v) => tarefa(p, v).status), ["feito", "aberto", "aberto", "aberto"])
  assert.deepEqual([tarefa(p, semResposta).origem, p.lista.pontos], ["auto", 15])
  ok("só pessoa fecha a tarefa: robô, disparo, eco recente e saudação automática não contam")

  const mudar = (u, v, acao, agora = dez) => C.mudarItem(null, { userId: u.id, itemId: tarefa(p, v).id, acao, agora })
  assert.deepEqual(await mudar(beto, retomar, "feito"), { erro: "NOT_FOUND" })
  assert.deepEqual(await mudar(ana, semResposta, "reabrir"), { erro: "CONFIRMADA" })
  await mudar(ana, retomar, "feito")
  p = await ver(ana, dez)
  assert.deepEqual([tarefa(p, retomar).origem, tarefa(p, retomar).pontosGanhos], ["manual", 2])
  p = await ver(ana, new Date(dez.getTime() + 5 * 60_000))
  assert.deepEqual([tarefa(p, retomar).origem, tarefa(p, retomar).pontosGanhos], ["auto", 5])
  await mudar(ana, call, "feito")
  await mudar(ana, parado, "feito")
  await mudar(ana, parado, "feito")
  await mudar(ana, soRobo, "dispensar")
  p = await ver(ana, dez)
  assert.deepEqual([tarefa(p, call).pontosGanhos, tarefa(p, parado).pontosGanhos, p.lista.fechada, p.lista.pontos, p.sequencia], [20, 7, true, 15 + 5 + 20 + 7 + 30, 1])
  assert.equal(pushes.filter((x) => /fechada/.test(x.title)).length, 1)
  await mudar(ana, soRobo, "reabrir")
  p = await ver(ana, dez)
  assert.deepEqual([p.lista.fechada, p.lista.pontos], [false, 47])
  await mudar(ana, soRobo, "dispensar")
  assert.equal(pushes.filter((x) => /fechada/.test(x.title)).length, 1)
  ok("valor cheio pelo CRM, metade à mão, bônus entra e sai, sem aviso repetido")

  // Amanhã: dispensada não volta; lead que escreveu de novo volta.
  const amanha = new Date(sete.getTime() + D)
  assert.equal(p.lista.itens.length, 5)
  await lead(retomar, new Date(dez.getTime() + H))
  await prisma.crmConversation.update({ where: { id: retomar.id }, data: { lastMessageAt: new Date(dez.getTime() + H) } })
  const p2 = await ver(ana, amanha)
  assert.equal(tarefa(p2, soRobo), undefined)
  assert.equal(tarefa(p2, call), undefined)
  assert.equal(tarefa(p2, retomar).regra, "sem_resposta")
  assert.equal(p2.sequencia, 1)
  ok("no dia seguinte, o dispensado não volta e o lead que escreveu volta")

  // Reatribuição tira a tarefa de quem perdeu o lead.
  await prisma.crmConversation.update({ where: { id: retomar.id }, data: { userId: beto.id } })
  const p3 = await ver(ana, amanha)
  assert.deepEqual(p3.lista.itens.filter((i) => i.regra === "sem_resposta" && i.status === "dispensado").map((i) => i.nome), ["Contato removido"])
  await prisma.crmChecklistDia.deleteMany({ where: { organizationId: org.id, dia: dayKeyInSp(amanha) } })
  ok("lead passado para outra pessoa sai da lista")

  await atacado({ criar, conversa, msg, lead, antes, sete })

  // Ranking e rotas
  await prisma.crmContactActivity.create({ data: { userId: beto.id, contactId: call.contactId, type: "purchase_confirmed", payload: { amount: 100, customerType: "new" } } })
  const app = express()
  app.use(express.json())
  app.use("/k", require("../src/routes/checklist").createChecklistRouter({}))
  const srv = app.listen(0)
  const pedir = async (u, metodo, caminho, corpo) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/k${caminho}`, {
      method: metodo,
      headers: { "content-type": "application/json", ...(u ? { authorization: `Bearer ${u.token}` } : {}) },
      body: corpo ? JSON.stringify(corpo) : undefined,
    })
    return { status: r.status, body: await r.json() }
  }
  const mes = hoje.slice(0, 7)
  const orcouNoMes = dayKeyInSp(antes(4 * D)).startsWith(mes) ? 10 : 0
  let r = (await pedir(ana, "GET", `/ranking?mes=${mes}`)).body.ranking
  assert.deepEqual(r.map((l) => [l.nome, l.pontos, l.voce, l.posicao]), [["Ana", 77 + orcouNoMes, true, 1], ["Beto", 50, false, 2]])
  assert.equal(JSON.stringify(r).includes("userId"), false)
  assert.equal((await pedir(null, "GET", "/")).status, 401)
  assert.equal((await pedir(ana, "GET", `/?usuario=${beto.id}`)).status, 404)
  assert.equal((await pedir(intruso, "GET", "/")).status, 403)
  process.env.CHECKLIST_ORG_IDS = "todas"
  assert.equal((await pedir(intruso, "GET", "/pontos")).status, 200)
  assert.equal((await pedir(intruso, "GET", `/?usuario=${ana.id}`)).status, 404)
  assert.equal((await pedir(ana, "GET", "/equipe")).status, 403)
  assert.equal((await pedir(ana, "PUT", "/pontos", { venda: 9 })).status, 403)
  assert.equal((await pedir(dono, "GET", `/?usuario=${ana.id}`)).status, 200)
  const eq = (await pedir(dono, "GET", "/equipe")).body.equipe.find((m) => m.nome === "Ana")
  assert.deepEqual([eq.total, eq.feitas, eq.manuais, eq.dispensadas, eq.pontos], [5, 4, 2, 1, 77])
  for (const ruim of [{ venda: -1 }, { venda: 1.5 }, { inventada: 1 }]) assert.equal((await pedir(dono, "PUT", "/pontos", ruim)).status, 400)
  assert.equal((await pedir(dono, "PUT", "/pontos", { venda: 100 })).body.resultados.find((x) => x.chave === "venda").pontos, 100)
  r = (await pedir(ana, "GET", `/ranking?mes=${mes}`)).body.ranking
  assert.deepEqual(r.map((l) => l.nome), ["Beto", "Ana"])
  assert.equal((await pedir(ana, "GET", "/ranking?mes=2026-13")).status, 400)
  ok("empresa não liberada fica de fora; ranking, permissões e pontos ajustados pelo dono")

  srv.close()
  await prisma.organization.deleteMany({ where: { id: { in: [org.id, outra.id] } } })
  await prisma.$disconnect()
  console.log("Tudo certo.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

/**
 * Testa as rotas de orçamento contra um banco DESCARTÁVEL.
 * Uso: TEST_DATABASE_URL=postgresql://…@localhost:porta/banco node scripts/_test-orcamentos.js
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
const { createCanvas } = require("@napi-rs/canvas")
const { prisma } = require("../src/lib/prisma")

// WhatsApp simulado: precisa trocar antes de carregar as rotas. "modo" decide o resultado do envio.
let modo = "ok"
const enviados = []
require("../src/lib/whatsappConnection").ensureWhatsAppConnected = async () => ({ connected: true, instanceName: "teste" })
require("../src/lib/evolution").sendMedia = async (_i, to, m) => {
  if (modo === "falha") throw new Error("falha simulada")
  enviados.push({ to, ...m })
  return { key: { id: `FAKE${Date.now()}${enviados.length}`, fromMe: true } }
}
require("../src/lib/crmOutboundSend").confirmEvolutionDelivery = async (_d, p) => ({
  messageId: p.resp.key.id,
  crmStatus: modo === "ok" ? "sent" : "error",
  ackOk: modo === "ok",
})
const { calcularTotais, reprocessarImagem } = require("../src/lib/orcamento")
const { mergeCrmContacts, MERGE_INCLUDE } = require("../src/lib/crmContactMerge")
const { reassignContactToSeller } = require("../src/lib/crmReassign")

let n = 0
const ok = (nome) => console.log(`ok ${++n} - ${nome}`)
const marca = `t${Date.now()}`

async function main() {
  // Contas
  assert.deepEqual(
    calcularTotais({ itens: [{ quantidade: 3, valorUnitario: 3333 }], descontoTipo: "percentual", descontoEntrada: 1250, frete: 500 }),
    { subtotal: 9999, desconto: 1250, frete: 500, total: 9249 },
  )
  assert.ok(calcularTotais({ itens: [{ quantidade: 1, valorUnitario: 100 }], descontoTipo: "valor", descontoEntrada: 200 }).error)
  assert.ok(calcularTotais({ itens: [{ quantidade: 1_000_000, valorUnitario: 1_000_000 }], descontoTipo: "valor" }).error)
  ok("contas em centavos")

  // Imagens hostis
  const png = Buffer.alloc(64)
  png.writeUInt32BE(0x89504e47, 0)
  png.writeUInt32BE(60000, 16)
  png.writeUInt32BE(60000, 20)
  await assert.rejects(reprocessarImagem(`data:image/png;base64,${png.toString("base64")}`, { max: 100, formato: "png" }), { code: "IMAGEM" })
  await assert.rejects(reprocessarImagem("data:image/jpeg;base64,/9j/AAAA", { max: 100, formato: "jpeg" }), { code: "IMAGEM" })
  ok("imagem gigante ou corrompida é recusada")

  // Duas empresas; a primeira com dono e dois vendedores
  const user = (nome) => prisma.user.create({ data: { name: nome, email: `${marca}-${nome}@teste.local`, passwordHash: "x" } })
  const [dono, vend, vend2, outro] = await Promise.all(["dono", "vend", "vend2", "outro"].map(user))
  const org = await prisma.organization.create({ data: { name: "Loja Teste" } })
  const org2 = await prisma.organization.create({ data: { name: "Outra" } })
  await prisma.organizationMember.createMany({
    data: [
      { organizationId: org.id, userId: dono.id, role: "OWNER" },
      { organizationId: org.id, userId: vend.id, role: "SELLER" },
      { organizationId: org.id, userId: vend2.id, role: "SELLER" },
      { organizationId: org2.id, userId: outro.id, role: "OWNER" },
    ],
  })
  const contato = (u, tel) =>
    prisma.crmContact.create({ data: { userId: u.id, remoteJid: `${tel}@s.whatsapp.net`, phone: tel, name: "Cliente" } })
  const c1 = await contato(vend, "5562999990001")
  const c2 = await contato(vend, "5562999990002")
  const conv = await prisma.crmConversation.create({ data: { userId: vend.id, contactId: c1.id, remoteJid: c1.remoteJid } })

  const app = express()
  app.use(express.json({ limit: "5mb" }))
  app.use("/crm", require("../src/routes/crm").createCrmRouter({ io: null }))
  const server = app.listen(0)
  const base = `http://localhost:${server.address().port}/crm/orcamentos`
  const api = async (u, metodo, caminho = "", body) => {
    const r = await fetch(base + caminho, {
      method: metodo,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt.sign({ sub: u.id }, process.env.JWT_SECRET)}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    const buf = Buffer.from(await r.arrayBuffer())
    return { status: r.status, tipo: r.headers.get("content-type"), buf, json: /json/.test(r.headers.get("content-type")) ? JSON.parse(buf) : null }
  }

  const k = createCanvas(800, 300)
  k.getContext("2d").fillRect(10, 10, 300, 200)
  const logo = `data:image/png;base64,${k.toBuffer("image/png").toString("base64")}`
  const cfg = { empresaNome: "Loja Teste", cor: "#7c2d4f", validadeDias: 10, logo }
  assert.equal((await api(vend, "PUT", "/config", cfg)).status, 403)
  const rc = await api(dono, "PUT", "/config", cfg)
  assert.equal(rc.status, 200)
  assert.match(rc.json.config.logo, /^data:image\/png/)
  const cv = await api(vend, "GET", "/config")
  assert.equal(cv.json.config.cor, "#7c2d4f")
  assert.equal(cv.json.podeEditar, false)
  assert.equal((await api(outro, "GET", "/config")).json.config.logo, null)
  ok("config: só o dono altera, vendedor lê, outra empresa não vê")

  const corpo = {
    contactId: c1.id,
    clienteNome: "Cliente 💖",
    itens: [{ descricao: "Vestido", quantidade: 10, valorUnitario: 8990, foto: logo }],
    descontoTipo: "percentual",
    descontoEntrada: 1000,
    frete: 1500,
  }
  const criado = await api(vend, "POST", "", corpo)
  assert.equal(criado.status, 201, criado.buf.toString())
  const o = criado.json.orcamento
  assert.equal(o.total, 82410)
  assert.equal(o.numero, 1)
  assert.equal(o.conversationId, conv.id)
  assert.equal(o.itens[0].foto, undefined) // tela antiga aberta ainda manda foto: ignora
  ok("cria com total calculado no servidor")

  const lote = await Promise.all(Array.from({ length: 8 }, () => api(vend, "POST", "", corpo)))
  assert.deepEqual(lote.map((r) => r.json.orcamento.numero).sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8, 9])
  ok("numeração não repete com criações simultâneas")

  assert.equal((await api(vend, "POST", "", { ...corpo, itens: [] })).status, 400)
  assert.equal((await api(vend, "POST", "", { ...corpo, descontoEntrada: 20000 })).status, 400)
  assert.equal((await api(outro, "POST", "", corpo)).status, 404)
  ok("recusa dados inválidos e contato de outra empresa")

  const pdf = await api(vend, "GET", `/${o.id}/pdf`)
  assert.match(pdf.tipo, /application\/pdf/)
  assert.equal(pdf.buf.subarray(0, 5).toString(), "%PDF-")
  for (const u of [outro, vend2]) {
    for (const [m, p] of [["GET", ""], ["GET", "/pdf"], ["DELETE", ""], ["POST", "/status"]]) {
      assert.equal((await api(u, m, `/${o.id}${p}`, m === "POST" ? { status: "enviado" } : undefined)).status, 404)
    }
  }
  assert.equal((await api(dono, "GET", `/${o.id}`)).status, 200)
  ok("PDF sai e o escopo é respeitado")

  const env = await api(vend, "POST", `/${o.id}/status`, { status: "enviado" })
  assert.equal(env.json.orcamento.status, "enviado")
  assert.equal(env.json.contact.quote.amount, 824.1)
  assert.ok(env.json.contact.tags.some((t) => t.name === "Orçamento"))
  ok("enviado registra valor e tag no lead")

  const ed = await api(dono, "PUT", `/${o.id}`, { ...corpo, contactId: null, frete: 0 })
  assert.equal(ed.json.orcamento.status, "rascunho")
  assert.equal(ed.json.orcamento.userId, vend.id)
  assert.equal(ed.json.orcamento.numero, 1)
  ok("editar volta a rascunho e mantém dono e número")

  const lista = await api(dono, "GET", "?q=cliente")
  assert.equal(lista.json.total, 9)
  assert.equal(lista.json.orcamentos[0].itens, undefined)
  assert.equal((await api(dono, "GET", "?q=3")).json.orcamentos.length, 1)
  assert.equal((await api(outro, "GET")).json.total, 0)
  ok("lista, busca e isolamento")

  // Busca de clientes
  const nomes = [["Loja Encanto", "5562987654321"], ["José Conceição", "556287651234"], ["100% Moda", "5511912345678"]]
  for (const [name, phone] of nomes) {
    const c = await prisma.crmContact.create({ data: { userId: vend.id, name, phone, remoteJid: `${phone}@s.whatsapp.net` } })
    await prisma.crmConversation.create({
      data: { userId: vend.id, contactId: c.id, remoteJid: c.remoteJid, lastMessageAt: new Date(), lastMessagePreview: "segredo" },
    })
  }
  const busca = async (u, q) => {
    const r = await api(u, "GET", `/contatos?q=${encodeURIComponent(q)}`)
    assert.equal(r.status, 200, r.buf.toString())
    return r.json.contatos.map((c) => c.name)
  }
  for (const q of ["loja", "LÓJA", "encanto loja", "(62) 98765-4321", "62987654321", "+55 62 98765-4321", "98765-4321"]) {
    assert.deepEqual(await busca(vend, q), ["Loja Encanto"], q)
  }
  for (const q of ["jose", "conceicao", "Conceição José", "(62) 98765-1234"]) {
    assert.deepEqual(await busca(vend, q), ["José Conceição"], q)
  }
  assert.deepEqual(await busca(vend, "0%"), ["100% Moda"])
  assert.deepEqual(await busca(vend, "segredo"), [])
  assert.deepEqual(await busca(vend, "' OR 1=1 --"), [])
  assert.ok((await busca(vend, "")).includes("Loja Encanto"))
  assert.deepEqual(await busca(vend2, "loja"), [])
  assert.deepEqual(await busca(outro, "loja"), [])
  assert.deepEqual(await busca(dono, "loja"), ["Loja Encanto"])
  ok("busca ignora acento, ordem e formato do telefone, dentro do escopo")

  // Envio pela conversa
  const alvoEnvio = (await api(vend, "GET", "/contatos?q=encanto")).json.contatos[0]
  const orcE = (await api(vend, "POST", "", { ...corpo, contactId: alvoEnvio.id, clienteDocumento: "123" })).json.orcamento
  assert.equal(orcE.contatoTelefone, "5562987654321")
  const enviar = (conversa, orcamentoId) =>
    api(vend, "POST", `/../conversations/${conversa}/send`, {
      body: "Segue",
      mediaType: "document",
      mediaBase64: pdf.buf.toString("base64"),
      mediaMime: "application/pdf",
      mediaName: "o.pdf",
      orcamentoId,
    })
  const situacao = async () => ({
    status: (await prisma.crmOrcamento.findUnique({ where: { id: orcE.id } })).status,
    tag: await prisma.crmContactTag.count({ where: { contactId: alvoEnvio.id, tag: { name: "Orçamento" } } }),
  })
  assert.equal((await enviar(conv.id, orcE.id)).status, 404)
  assert.equal(enviados.length, 0)
  ok("orçamento não sai para a conversa de outro contato")
  for (const m of ["falha", "sem-confirmacao"]) {
    modo = m
    assert.equal((await enviar(alvoEnvio.conversationId, orcE.id)).status, 502)
    assert.deepEqual(await situacao(), { status: "rascunho", tag: 0 }, m)
  }
  ok("envio que falha não marca nem aplica a tag")
  modo = "ok"
  const saiu = await enviar(alvoEnvio.conversationId, orcE.id)
  assert.equal(saiu.status, 200, saiu.buf.toString())
  assert.equal(saiu.json.orcamentoEnviado.orcamento.status, "enviado")
  assert.deepEqual(await situacao(), { status: "enviado", tag: 1 })
  assert.equal((await enviar(alvoEnvio.conversationId)).json.orcamentoEnviado, undefined)
  assert.equal((await api(vend, "GET", `/contatos?id=${alvoEnvio.id}`)).json.contatos[0].documento, "123")
  ok("envio confirmado marca, aplica a tag e guarda o documento do cliente")

  await prisma.$transaction(async (tx) => {
    const carregar = (id) => tx.crmContact.findUnique({ where: { id }, include: MERGE_INCLUDE })
    await mergeCrmContacts(tx, { source: await carregar(c1.id), target: await carregar(c2.id), toUserId: vend.id })
  })
  assert.equal(await prisma.crmOrcamento.count({ where: { contactId: c2.id } }), 8)
  const re = await reassignContactToSeller(prisma, { contactId: c2.id, toUserId: vend2.id })
  assert.ok(!re.error, re.message)
  assert.equal(await prisma.crmOrcamento.count({ where: { userId: vend2.id } }), 8)
  ok("orçamentos acompanham mesclagem e troca de vendedor")

  const alvo = lote[0].json.orcamento.id
  await prisma.crmContact.delete({ where: { id: re.contactId || c2.id } })
  assert.equal((await prisma.crmOrcamento.findUnique({ where: { id: alvo } })).contactId, null)
  assert.equal((await api(vend2, "DELETE", `/${alvo}`)).status, 200)
  ok("excluir contato preserva o orçamento; excluir orçamento funciona")

  server.close()
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })

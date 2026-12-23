/**
 * Testa o disparo em massa contra um banco DESCARTÁVEL e uma Evolution falsa. Nenhuma mensagem real.
 * Uso: TEST_DATABASE_URL=postgresql://…@localhost:porta/banco node scripts/_test-disparos.js
 */
const url = process.env.TEST_DATABASE_URL || ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
  console.error("Defina TEST_DATABASE_URL apontando para um Postgres local descartável.")
  process.exit(1)
}
process.env.DATABASE_URL = url
process.env.JWT_SECRET = "segredo-de-teste-apenas-local-0123456789"

const assert = require("node:assert/strict")
const http = require("node:http")
const express = require("express")
const jwt = require("jsonwebtoken")

let n = 0
const ok = (nome) => console.log(`ok ${++n} - ${nome}`)
const marca = `d${Date.now()}`
const DIA = 24 * 3600_000

// ——— Evolution falsa ———
const evo = { enviados: [], semWhats: new Set(), erro: null, aoEnviar: null }
const evoServer = http.createServer((req, res) => {
  let corpo = ""
  req.on("data", (c) => (corpo += c))
  req.on("end", async () => {
    const b = corpo ? JSON.parse(corpo) : {}
    const json = (s, d) => res.writeHead(s, { "Content-Type": "application/json" }).end(JSON.stringify(d))
    if (req.url.includes("connectionState")) return json(200, { instance: { state: "open" } })
    if (req.url.includes("whatsappNumbers")) return json(200, b.numbers.map((x) => ({ number: x, exists: !evo.semWhats.has(x.slice(-8)), jid: `${x}@s.whatsapp.net` })))
    if (/send(Text|Media)/.test(req.url)) {
      if (evo.erro) return json(500, { message: evo.erro })
      const id = `M${marca}${evo.enviados.length}`
      evo.enviados.push({ id, para: b.number, texto: b.text ?? b.caption, tipo: b.mediatype, mime: b.mimetype, media: b.media, quando: Date.now() })
      if (evo.aoEnviar) await evo.aoEnviar({ id, para: b.number, texto: b.text })
      return json(200, { key: { id }, status: "PENDING" })
    }
    return json(200, {})
  })
})

async function main() {
  await new Promise((r) => evoServer.listen(0, "127.0.0.1", r))
  process.env.EVOLUTION_BASE_URL = `http://127.0.0.1:${evoServer.address().port}`
  process.env.EVOLUTION_API_KEY = "falsa"

  const { prisma } = require("../src/lib/prisma")
  const R = require("../src/lib/disparoRegras")
  const D = require("../src/lib/disparos")
  const { ingestCrmMessage } = require("../src/lib/crmCore")
  const { processNoReplyFlows } = require("../src/lib/crmFlows")
  const { mergeCrmContacts, MERGE_INCLUDE } = require("../src/lib/crmContactMerge")
  const { sendText, sendMedia } = require("../src/lib/evolution")
  const { enqueueUserSend } = require("../src/lib/sendQueue")
  const deps = { prisma, io: null, sendText, sendMedia }

  // ——— Regras ———
  const v = R.distribuirVariantes(301, 3)
  assert.ok(v.every((x, i) => i === 0 || x !== v[i - 1]))
  assert.ok(Math.max(...[0, 1, 2].map((k) => v.filter((x) => x === k).length)) <= 101)
  assert.equal(R.montarTexto("{Oi|Oi} {primeiro_nome}!", { name: "Ana Paula" }), "Oi Ana!")
  assert.equal(R.montarTexto("Oi, {nome}!", { name: null }), "Oi!")
  assert.equal(R.mensagensSchema.safeParse(["Oi {empresa}"]).success, false)
  assert.equal(R.mensagensSchema.safeParse(["{oi {nome}|olá}"]).success, false)
  assert.equal(R.contarCombinacoes(["{a|b} {c|d}", "x"]), 5)
  ok("variações em rodízio sem repetir, nome e sorteio")

  for (const t of ["SAIR", "sair.", "Parar!", "Não quero receber", "não quero mais receber mensagens", "Para de me mandar mensagem", "me tira da lista", "por favor, sair"]) assert.ok(R.pediuParaSair(t), t)
  for (const t of ["quero sair do aluguel", "vou parar aí amanhã", "não quero receber por correio, retiro aí", "pode parar na loja?", "oi", "", null]) assert.ok(!R.pediuParaSair(t), String(t))
  ok("descadastro reconhece só o pedido inteiro")

  const base = { ...R.RITMOS.seguro, horaInicio: 9, horaFim: 18, dias: [1, 2, 3, 4, 5] }
  const sp = (s) => new Date(`${s}-03:00`)
  assert.ok(R.dentroDaJanela(base, sp("2026-12-21T09:00:00")))
  assert.ok(!R.dentroDaJanela(base, sp("2026-12-21T18:00:00")))
  assert.equal(+R.proximaJanela(base, sp("2026-12-18T18:30:00")), +sp("2026-12-21T09:00:00")) // sexta à noite → segunda
  assert.equal(+R.proximaJanela(base, sp("2026-12-21T03:00:00")), +sp("2026-12-21T09:00:00"))
  assert.equal(+R.amanha(base, sp("2026-12-21T23:30:00")), +sp("2026-12-22T09:00:00"))
  const fim = R.preverTermino(base, 120, sp("2026-12-21T09:00:00"))
  assert.equal(fim.toISOString().slice(0, 10), "2026-12-23") // 50 + 50 + 20
  assert.equal(R.ritmoSchema.safeParse({ ...base, intervaloMin: 5 }).success, false)
  assert.equal(R.ritmoSchema.safeParse({ ...base, limiteDiario: 1000 }).success, false)
  ok("janela, limite diário, previsão e travas do servidor")

  // ——— Cenário ———
  const user = (nome) => prisma.user.create({ data: { name: nome, email: `${marca}-${nome}@teste.local`, passwordHash: "x" } })
  const [dono, vend, vend2, outro] = await Promise.all(["dono", "vend", "vend2", "outro"].map(user))
  const org = await prisma.organization.create({ data: { name: "Loja" } })
  const org2 = await prisma.organization.create({ data: { name: "Outra" } })
  await prisma.organizationMember.createMany({
    data: [
      { organizationId: org.id, userId: dono.id, role: "OWNER" },
      { organizationId: org.id, userId: vend.id, role: "SELLER" },
      { organizationId: org.id, userId: vend2.id, role: "SELLER" },
      { organizationId: org2.id, userId: outro.id, role: "OWNER" },
    ],
  })
  for (const u of [vend, vend2]) await prisma.whatsAppConnection.create({ data: { userId: u.id, instanceName: `i-${u.id}`, connected: true, status: "CONNECTED" } })

  const tag = (u, name) => prisma.crmTag.create({ data: { userId: u.id, name } })
  const [vip, atacado, naoMandar, vip2, tagOutro] = await Promise.all([tag(vend, "VIP"), tag(vend, "Atacado"), tag(vend, "Não mandar"), tag(vend2, "VIP"), tag(outro, "VIP")])
  let seq = Number(String(Date.now()).slice(-7)) * 10
  const fone = () => `55629${String(++seq).padStart(8, "0").slice(-8)}`
  /** ultima: horas desde a última mensagem (null = sem conversa). */
  async function contato(u, tags, { tel = fone(), ultima = 100, fromMe = false, extra = {}, conv = {} } = {}) {
    const c = await prisma.crmContact.create({
      data: { userId: u.id, remoteJid: `${tel}@s.whatsapp.net`, phone: tel, name: `Cliente ${tel.slice(-4)}`, tags: { create: tags.map((t) => ({ tagId: t.id })) }, ...extra },
    })
    if (ultima != null) {
      await prisma.crmConversation.create({
        data: { userId: u.id, contactId: c.id, remoteJid: c.remoteJid, lastMessageAt: new Date(Date.now() - ultima * 3600_000), lastMessageFromMe: fromMe, createdAt: new Date(Date.now() - 5 * DIA), ...conv },
      })
    }
    return c
  }
  const convDe = (c) => prisma.crmConversation.findUnique({ where: { contactId: c.id } })

  const app = express()
  app.use(express.json({ limit: "80mb" }))
  app.use("/crm", require("../src/routes/crm").createCrmRouter({ io: null }))
  process.env.DISPAROS_ORG_IDS = `${org.id}, ${org2.id}`
  const server = app.listen(0)
  const api = async (u, metodo, caminho, body) => {
    const r = await fetch(`http://localhost:${server.address().port}/crm/disparos${caminho}`, {
      method: metodo,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt.sign({ sub: u.id }, process.env.JWT_SECRET)}` },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: r.status, json: await r.json() }
  }
  const TODO_DIA = { horaInicio: 0, horaFim: 24, dias: [0, 1, 2, 3, 4, 5, 6] }
  const corpo = (publico, extra = {}) => ({ nome: "Teste", publico, mensagens: ["Oi {nome}, sair", "Olá {nome}, sair", "E aí {nome}, sair"], ritmo: base, ...extra })
  /** Cria pela API e libera o horário direto no banco, para o teste rodar a qualquer hora. */
  async function criar(u, publico, { ritmo = {}, ...extra } = {}) {
    const r = await api(u, "POST", "", corpo(publico, extra))
    assert.equal(r.status, 201, JSON.stringify(r.json))
    await prisma.crmDisparo.update({ where: { id: r.json.disparo.id }, data: { ritmo: { ...base, ...TODO_DIA, limiteDiario: 300, ...ritmo } } })
    return r.json.disparo.id
  }
  const ler = (id) => prisma.crmDisparo.findUnique({ where: { id }, include: { destinos: { orderBy: { ordem: "asc" } } } })
  const adiantar = (id) => prisma.crmDisparo.updateMany({ where: { id, status: "rodando" }, data: { proximoEnvioEm: new Date(Date.now() - 1000) } })
  async function rodar(id, vezes = 1) {
    for (let i = 0; i < vezes; i += 1) {
      await adiantar(id)
      await D.processarDisparos(deps)
    }
    return ler(id)
  }
  const cancelar = (id) => api(dono, "POST", `/${id}/cancelar`)

  // ——— Público ———
  const telDuplo = fone()
  const a1 = await contato(vend, [vip])
  await contato(vend, [vip, atacado])
  await contato(vend, [vip], { tel: telDuplo })
  await contato(vend, [vip], { tel: telDuplo.slice(0, 4) + telDuplo.slice(5) }) // mesmo celular sem o 9
  await contato(vend, [vip], { extra: { archived: true } })
  await contato(vend, [vip, naoMandar])
  await contato(vend, [vip], { ultima: 1 })
  const lote = await prisma.importBatch.create({ data: { userId: vend.id, tagLote: "Feira" } })
  const daLista = await contato(vend, [], { ultima: null })
  const mesclado = await contato(vend, [], { ultima: null })
  await prisma.importBatchItem.createMany({
    data: [
      { batchId: lote.id, lineNumber: 1, status: "created", contactId: daLista.id, phoneNorm: daLista.phone },
      { batchId: lote.id, lineNumber: 2, status: "created", contactId: null, phoneNorm: mesclado.phone },
      { batchId: lote.id, lineNumber: 3, status: "invalid", contactId: a1.id },
    ],
  })
  const p1 = await api(vend, "POST", "/previa", { publico: { tagIds: [vip.id], listaIds: [lote.id], excluirTagIds: [naoMandar.id] } })
  assert.equal(p1.status, 200, JSON.stringify(p1.json))
  assert.equal(p1.json.total, 5) // a1, vip+atacado, um do duplicado, 2 da lista
  assert.equal(p1.json.semConversa, 2)
  assert.deepEqual(Object.fromEntries(p1.json.excluidos.map((e) => [e.id, e.total])), { arquivado: 1, tag: 1, conversa: 1 })
  const todas = await api(vend, "POST", "/previa", { publico: { tagIds: [vip.id, atacado.id], tagsModo: "todas" } })
  assert.equal(todas.json.total, 1)
  ok("tags, listas (inclusive contato mesclado), exclusões e telefone duplicado")

  // ——— Isolamento ———
  assert.equal((await api(vend, "POST", "/previa", { publico: { tagIds: [tagOutro.id] } })).status, 400)
  assert.equal((await api(vend, "POST", "/previa", { userId: vend2.id, publico: { tagIds: [vip2.id] } })).status, 403)
  assert.equal((await api(outro, "POST", "", corpo({ tagIds: [vip.id] }, { userId: vend.id }))).status, 403)
  assert.equal((await api(dono, "POST", "/previa", { userId: vend.id, publico: { tagIds: [vip.id] } })).status, 200)
  assert.equal((await api(vend, "GET", `/opcoes?userId=${vend2.id}`)).status, 403)
  assert.equal((await api(vend, "GET", "/opcoes")).json.contas.length, 1)
  assert.equal((await api(dono, "GET", "/opcoes")).json.contas.length, 3)
  ok("cada um só usa os próprios números; o dono, os da empresa")

  // ——— Envio ———
  const id1 = await criar(vend, { tagIds: [vip.id], listaIds: [lote.id], excluirTagIds: [naoMandar.id] })
  for (const u of [outro, vend2]) for (const [m, c] of [["GET", ""], ["GET", "/destinos"], ["POST", "/pausar"]]) assert.equal((await api(u, m, `/${id1}${c}`)).status, 404)
  let d = await rodar(id1)
  assert.equal(d.status, "rodando")
  assert.equal(evo.enviados.length, 1)
  const espera = d.proximoEnvioEm - Date.now()
  assert.ok(espera > 55_000 && espera <= 180_000, String(espera))
  await D.processarDisparos(deps)
  assert.equal(evo.enviados.length, 1)
  ok("envia uma e espera o intervalo sorteado")

  await adiantar(id1)
  await Promise.all([D.processarDisparos(deps), D.processarDisparos(deps), D.processarDisparos(deps)])
  assert.equal(evo.enviados.length, 2)
  d = await rodar(id1, 4)
  assert.equal(d.status, "concluido")
  assert.equal(d.travaUserId, null)
  assert.equal(evo.enviados.length, 5)
  assert.equal(new Set(evo.enviados.map((e) => e.para.slice(-8))).size, 5)
  assert.ok(new Set(evo.enviados.map((e) => e.texto.split(" ")[0])).size >= 2)
  ok("ticks simultâneos não duplicam; termina com um envio por pessoa")

  const msg = await prisma.crmMessage.findFirst({ where: { messageId: evo.enviados[0].id } })
  assert.equal(msg.sentBySource, "campanha")
  assert.equal(msg.source, "flow")
  const rep = await api(vend, "POST", "/previa", { publico: { tagIds: [vip.id], excluirTagIds: [naoMandar.id], horasSemConversa: 0 } })
  assert.equal(rep.json.excluidos.find((e) => e.id === "recente").total, 3)
  ok("fica na conversa como campanha e não repete na mesma semana")

  // ——— Um por número, pausa ———
  const t = async (nome, qtd, op) => {
    const tg = await tag(vend, `${nome}-${marca}`)
    const cs = []
    for (let i = 0; i < qtd; i += 1) cs.push(await contato(vend, [tg], op))
    return { tg, cs, publico: { tagIds: [tg.id] } }
  }
  const g1 = await t("g1", 3)
  const g2 = await t("g2", 2)
  const idA = await criar(vend, g1.publico)
  const idB = await criar(vend, g2.publico)
  await D.processarDisparos(deps)
  assert.deepEqual([(await ler(idA)).status, (await ler(idB)).status], ["rodando", "agendado"])
  await assert.rejects(prisma.crmDisparo.update({ where: { id: idB }, data: { travaUserId: vend.id } }), { code: "P2002" })
  // Pausa enquanto a fila da conta está ocupada: não pode sair mais nada.
  let antes = evo.enviados.length
  let soltar
  const ocupada = enqueueUserSend(vend.id, () => new Promise((r) => (soltar = r)))
  await adiantar(idA)
  const tick = D.processarDisparos(deps)
  await new Promise((r) => setTimeout(r, 150))
  assert.equal((await api(vend, "POST", `/${idA}/pausar`)).status, 200)
  soltar()
  await Promise.all([ocupada, tick])
  assert.equal(evo.enviados.length, antes)
  await D.processarDisparos(deps)
  assert.equal((await ler(idB)).status, "rodando")
  assert.equal((await api(vend, "POST", `/${idA}/retomar`)).status, 200)
  assert.equal((await api(vend, "POST", `/${idA}/constructor`)).status, 404)
  await D.processarDisparos(deps)
  assert.equal((await ler(idA)).status, "agendado")
  await cancelar(idA)
  await cancelar(idB)
  ok("um disparo por número, fila de espera, e pausar vale até o último instante")

  // ——— Limite e horário ———
  const g3 = await t("g3", 3)
  const hoje = await D.enviadosHoje(prisma, vend.id)
  const idL = await criar(vend, g3.publico, { ritmo: { limiteDiario: hoje + 1 } })
  antes = evo.enviados.length
  d = await rodar(idL, 3)
  assert.equal(evo.enviados.length, antes + 1)
  assert.ok(d.proximoEnvioEm > new Date(R.inicioDoDia(new Date()).getTime() + DIA))
  const diaSp = new Date(Date.now() - 3 * 3600_000).getUTCDay()
  await prisma.crmDisparo.update({ where: { id: idL }, data: { ritmo: { ...base, ...TODO_DIA, dias: [(diaSp + 2) % 7], limiteDiario: 300 } } })
  await rodar(idL)
  assert.equal(evo.enviados.length, antes + 1)
  await cancelar(idL)
  ok("respeita limite diário do número e dias da semana")

  // ——— Falhas ———
  const g4 = await t("g4", 5)
  const idF = await criar(vend, g4.publico)
  evo.erro = "boom"
  d = await rodar(idF, 3)
  evo.erro = null
  assert.equal(d.status, "pausado")
  assert.match(d.motivoPausa, /3 falhas/)
  assert.equal(d.destinos.filter((x) => x.status === "falhou").length, 3)
  await cancelar(idF)

  const g5 = await t("g5", 6)
  const idR = await criar(vend, g5.publico)
  d = await rodar(idR, 3)
  await prisma.crmMessage.updateMany({ where: { messageId: { in: d.destinos.map((x) => x.providerMessageId).filter(Boolean) } }, data: { status: "failed" } })
  d = await rodar(idR)
  assert.equal(d.status, "pausado")
  assert.match(d.motivoPausa, /recusou/)
  assert.equal((await api(vend, "GET", `/${idR}`)).json.disparo.numeros.falhas, 3)
  await cancelar(idR)

  const g6 = await t("g6", 12)
  const idN = await criar(vend, g6.publico)
  await rodar(idN, 10)
  await prisma.crmDisparo.update({ where: { id: idN }, data: { iniciadoEm: new Date(Date.now() - DIA) } })
  await prisma.crmDisparoDestino.updateMany({ where: { disparoId: idN, status: "enviado" }, data: { enviadoEm: new Date(Date.now() - 20 * 60_000) } })
  d = await rodar(idN)
  assert.equal(d.status, "pausado")
  assert.match(d.motivoPausa, /Nenhuma das últimas 10/)
  assert.equal((await api(vend, "GET", `/${idN}`)).json.disparo.numeros.entregues, 0)
  await cancelar(idN)
  ok("pausa sozinho com falhas, recusas ou nada entregue")

  const g7 = await t("g7", 2)
  const idQ = await criar(vend, g7.publico)
  d = await ler(idQ)
  await prisma.$executeRaw`UPDATE "CrmDisparoDestino" SET status = 'enviando', "updatedAt" = now() - interval '10 minutes' WHERE id = ${d.destinos[0].id}`
  antes = evo.enviados.length
  d = await rodar(idQ, 3)
  assert.match(d.destinos[0].motivo, /incerto/)
  assert.equal(evo.enviados.length, antes + 1)
  assert.equal(d.status, "concluido")
  ok("queda no meio do envio não reenvia")

  const g8 = await t("g8", 1, { ultima: null })
  evo.semWhats.add(g8.cs[0].phone.slice(-8))
  antes = evo.enviados.length
  d = await rodar(await criar(vend, g8.publico), 2)
  assert.equal(d.destinos[0].motivo, "Número sem WhatsApp")
  assert.equal(d.status, "concluido")
  assert.equal(evo.enviados.length, antes)
  assert.equal(await convDe(g8.cs[0]), null)
  ok("número sem WhatsApp é pulado sem criar conversa")

  // ——— Efeitos colaterais ———
  const etapa = await prisma.crmKanbanStage.create({ data: { userId: vend.id, name: "Follow", sortOrder: 9 } })
  await prisma.crmFlow.create({
    data: { userId: vend.id, name: "Sem resposta", enabled: true, enabledAt: new Date(Date.now() - 9 * DIA), createdAt: new Date(Date.now() - 9 * DIA), trigger: { type: "no_reply", minutes: 1, onlyAfterFlowCreated: false }, actions: [{ type: "move_stage", stageId: etapa.id }], cooldownPerContactHours: 0 },
  })
  const controle = await contato(vend, [], { fromMe: true })
  const g9 = await t("g9", 3)
  // Âncora antiga com o lead falando por último, e conversa resolvida.
  await prisma.crmConversation.updateMany({ where: { contactId: g9.cs[0].id }, data: { noReplySinceAt: new Date(Date.now() - 3 * DIA) } })
  await prisma.crmConversation.updateMany({ where: { contactId: g9.cs[1].id }, data: { status: "resolved" } })
  const registro = (jid, id, body, fromMe, quando = new Date()) => ({ key: { remoteJid: jid, id, fromMe }, message: { conversation: body }, messageType: "conversation", messageTimestamp: Math.floor(quando.getTime() / 1000) })
  const ecos = []
  evo.aoEnviar = async ({ id, texto, para }) => {
    // O eco do WhatsApp chega antes da resposta da API.
    ecos.push(await ingestCrmMessage(deps, { userId: vend.id, record: registro(`${para}@s.whatsapp.net`, id, texto, true) }))
  }
  const id9 = await criar(vend, g9.publico)
  d = await rodar(id9, 4)
  evo.aoEnviar = null
  assert.equal(d.status, "concluido")
  assert.equal(ecos.length, 3)
  assert.ok(ecos.every((e) => e.message.source === "flow"))
  const autores = await prisma.crmMessage.findMany({ where: { messageId: { in: d.destinos.map((x) => x.providerMessageId) } } })
  assert.equal(autores.length, 3)
  assert.ok(autores.every((m) => m.sentBySource === "campanha" && m.source === "flow"))
  await prisma.crmConversation.updateMany({ where: { contactId: { in: g9.cs.map((c) => c.id) } }, data: { lastMessageAt: new Date(Date.now() - DIA) } })
  await processNoReplyFlows(deps)
  assert.equal((await convDe(controle)).kanbanStageId, etapa.id)
  for (const c of g9.cs) assert.notEqual((await convDe(c)).kanbanStageId, etapa.id)
  assert.equal((await convDe(g9.cs[1])).status, "resolved")
  ok("disparo não aciona fluxo sem resposta, nem com eco adiantado; resolvida continua resolvida")

  // ——— Respostas e saída ———
  const depois = new Date(Date.now() + 2000)
  const r1 = await ingestCrmMessage(deps, { userId: vend.id, record: registro(g9.cs[0].remoteJid, `R1${marca}`, "Oi, tenho interesse", false, depois) })
  assert.equal(r1.saiuDoDisparo, false)
  assert.equal(r1.shouldDispatchFlows, true)
  assert.equal((await convDe(g9.cs[0])).disparoEm, null)
  const cv2 = await convDe(g9.cs[2])
  await prisma.crmDelivery.createMany({ data: ["flow", "agent_fu"].map((kind) => ({ userId: vend.id, conversationId: cv2.id, remoteJid: cv2.remoteJid, kind, scheduledAt: new Date(Date.now() + DIA) })) })
  const r2 = await ingestCrmMessage(deps, { userId: vend.id, record: registro(g9.cs[2].remoteJid, `R2${marca}`, "Sair", false, depois) })
  assert.equal(r2.saiuDoDisparo, true)
  assert.equal(r2.shouldDispatchFlows, false)
  assert.equal(await prisma.crmDelivery.count({ where: { conversationId: cv2.id, status: "pending" } }), 0)
  const r3 = await ingestCrmMessage(deps, { userId: vend.id, record: registro(controle.remoteJid, `R3${marca}`, "Sair", false, depois) })
  assert.equal(r3.saiuDoDisparo, false) // nunca recebeu disparo
  const num = (await api(vend, "GET", `/${id9}`)).json
  assert.equal(num.disparo.numeros.respostas, 2)
  assert.equal(num.disparo.numeros.saidas, 1)
  assert.equal(num.variantes.reduce((s, x) => s + x.respostas, 0), 2)
  assert.equal((await api(vend, "GET", `/${id9}/destinos?filtro=sairam`)).json.total, 1)
  ok("conta respostas; SAIR descadastra e cancela o que estava agendado")

  const telSaiu = g9.cs[2].phone
  await prisma.crmContact.delete({ where: { id: g9.cs[2].id } })
  const tgVolta = await tag(vend, `volta-${marca}`)
  await contato(vend, [tgVolta], { tel: telSaiu.slice(0, 4) + telSaiu.slice(5) })
  await contato(vend2, [vip2], { tel: telSaiu })
  for (const [u, tg] of [[vend, tgVolta], [vend2, vip2]]) {
    const r = await api(u, "POST", "/previa", { publico: { tagIds: [tg.id], diasSemDisparo: 0 } })
    assert.equal(r.json.total, 0)
    assert.equal(r.json.excluidos[0].id, "saiu")
  }
  ok("quem saiu continua fora: contato recriado, sem o 9 e em outro vendedor")

  const manual = await contato(vend, [tgVolta])
  assert.equal((await api(vend, "POST", "/descadastros", { telefone: manual.phone.slice(2) })).status, 201)
  const lista = (await api(vend, "GET", "/descadastros")).json.descadastros
  assert.equal(lista.length, 2)
  assert.equal((await api(outro, "GET", "/descadastros")).json.descadastros.length, 0)
  const alvo = lista.find((l) => l.origem === "manual")
  assert.equal((await api(outro, "DELETE", `/descadastros/${alvo.id}`)).status, 404)
  assert.equal((await api(vend, "DELETE", `/descadastros/${alvo.id}`)).status, 200)
  ok("descadastro manual e desfazer")

  // Sai depois de criado o disparo, muda de vendedor e mescla: a conferência é na hora do envio.
  const g10 = await t("g10", 4)
  const id10 = await criar(vend, g10.publico)
  await D.descadastrar(prisma, { organizationId: org.id, userId: vend.id, contato: g10.cs[0], origem: "manual" })
  await prisma.crmContact.update({ where: { id: g10.cs[1].id }, data: { userId: vend2.id } })
  await prisma.importBatchItem.create({ data: { batchId: lote.id, lineNumber: 9, status: "created", contactId: g10.cs[2].id } })
  const [source, target] = await Promise.all([g10.cs[2].id, g10.cs[3].id].map((id) => prisma.crmContact.findUnique({ where: { id }, include: MERGE_INCLUDE })))
  await prisma.$transaction((tx) => mergeCrmContacts(tx, { source, target, toUserId: vend.id }))
  assert.equal(await prisma.importBatchItem.count({ where: { contactId: target.id } }), 1)
  antes = evo.enviados.length
  d = await rodar(id10, 5)
  assert.equal(d.status, "concluido")
  const motivos = d.destinos.map((x) => x.motivo).filter(Boolean)
  assert.ok(motivos.includes("Pediu para não receber"))
  assert.ok(motivos.includes("Contato mudou de vendedor"))
  assert.equal(evo.enviados.length, antes + 1) // os dois mesclados são a mesma pessoa agora
  ok("reconfere saída, troca de vendedor e mesclagem na hora do envio")

  // ——— Foto e vídeo ———
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)])
  const foto = { tipo: "image", mime: "image/jpeg", nome: "peca.jpg", base64: jpeg.toString("base64") }
  const g11 = await t("g11", 2)
  const recusa = async (midia, extra = {}) => (await api(vend, "POST", "", corpo(g11.publico, { midia, ...extra }))).status
  assert.equal(await recusa({ ...foto, base64: Buffer.from("<script>").toString("base64") }), 400)
  assert.equal(await recusa({ ...foto, tipo: "video" }), 400)
  assert.equal(await recusa({ ...foto, base64: Buffer.concat([jpeg, Buffer.alloc(6 * 1024 * 1024)]).toString("base64") }), 400) // acima de 5 MB
  assert.equal(await recusa(foto, { mensagens: ["x".repeat(1100)] }), 400)
  const id11 = await criar(vend, g11.publico, { midia: foto })
  d = await rodar(id11)
  const envio11 = evo.enviados.at(-1)
  assert.deepEqual([envio11.tipo, envio11.mime, envio11.media], ["image", "image/jpeg", foto.base64])
  assert.match(envio11.texto, /sair/)
  const msg11 = await prisma.crmMessage.findFirst({ where: { messageId: envio11.id } })
  assert.equal(msg11.type, "image")
  assert.ok(!JSON.stringify(msg11.raw).includes(foto.base64)) // o arquivo não é copiado em cada conversa
  const cab = (u) => ({ headers: { Authorization: `Bearer ${jwt.sign({ sub: u.id }, process.env.JWT_SECRET)}` } })
  const raiz = `http://localhost:${server.address().port}/crm`
  const vista = await (await fetch(`${raiz}/messages/${msg11.id}/media`, cab(vend))).json()
  assert.equal(vista.base64, foto.base64)
  const arq = await fetch(`${raiz}/disparos/${id11}/midia`, cab(vend))
  assert.equal(arq.headers.get("content-type"), "image/jpeg")
  assert.ok(Buffer.from(await arq.arrayBuffer()).equals(jpeg))
  assert.equal((await fetch(`${raiz}/disparos/${id11}/midia`, cab(vend2))).status, 404)
  assert.equal((await api(outro, "POST", "", { ...corpo({ tagIds: [tagOutro.id] }), midiaDe: id11 })).status, 400) // não copia de outra empresa
  await cancelar(id11)
  const g12 = await t("g12", 1)
  const id12 = await criar(vend, g12.publico, { midiaDe: id11 })
  await rodar(id12, 2)
  assert.equal(evo.enviados.at(-1).media, foto.base64)
  ok("foto com legenda, sem cópia por conversa, isolada por conta e reaproveitada ao repetir")

  // ——— Filtros de compra e orçamento ———
  const { confirmContactPurchase, saveContactQuote } = require("../src/lib/crmContactActivity")
  const vender = (c, dias, amount = 100) => confirmContactPurchase(prisma, null, { userId: vend.id, contactId: c.id, amount, customerType: "returning", moveToClosed: false, at: new Date(Date.now() - dias * DIA), skipMeta: true, suppressSideEffects: true })
  const orcar = (c, dias) => saveContactQuote(prisma, null, { userId: vend.id, contactId: c.id, amount: 500, at: new Date(Date.now() - dias * DIA), skipMeta: true, suppressSideEffects: true })
  const g13 = await t("g13", 5)
  const [nunca, recente, sumido, aberto, fechou] = g13.cs
  await vender(recente, 5)
  await vender(sumido, 90)
  await orcar(aberto, 40)
  await vender(aberto, 30)
  await orcar(aberto, 2) // orçou, comprou e orçou de novo: o último está aberto
  await orcar(fechou, 10)
  await vender(fechou, 3)
  const conta = async (f) => (await api(vend, "POST", "/previa", { publico: { ...g13.publico, ...f } })).json.total
  assert.equal(await conta({ compra: "nunca" }), 1)
  assert.equal(await conta({ compra: "recente", diasCompra: 60 }), 3)
  assert.equal(await conta({ compra: "sumiu", diasCompra: 60 }), 1)
  assert.equal(await conta({ compra: "sumiu", diasCompra: 20 }), 2)
  assert.equal(await conta({ orcamento: "aberto" }), 1)
  assert.equal((await api(vend, "POST", "/previa", { publico: { orcamento: "aberto" } })).json.total, 1) // sem tag: todos os contatos
  assert.equal((await api(vend, "POST", "/previa", { publico: {} })).status, 400)
  const id13 = await criar(vend, { ...g13.publico, orcamento: "aberto" })
  await vender(aberto, 0)
  antes = evo.enviados.length
  d = await rodar(id13, 2)
  assert.equal(evo.enviados.length, antes)
  assert.match(d.destinos[0].motivo, /filtro de compra/)
  ok("filtros de compra e orçamento, reconferidos na hora do envio")

  // ——— Vendas por disparo ———
  const g14 = await t("g14", 4)
  const id14 = await criar(vend, g14.publico)
  d = await rodar(id14, 5)
  assert.equal(d.status, "concluido")
  await prisma.crmDisparoDestino.updateMany({ where: { disparoId: id14 }, data: { enviadoEm: new Date(Date.now() - 10 * DIA) } })
  const [x1, x2, x3, x4] = g14.cs
  await vender(x1, 9, 250.5)
  await vender(x1, 8, 100)
  await vender(x2, 11, 999) // antes do envio
  await vender(x3, 1, 999) // mais de 7 dias depois
  await orcar(x4, 7)
  let ns = (await api(vend, "GET", `/${id14}`)).json
  assert.deepEqual([ns.disparo.numeros.vendas, ns.disparo.numeros.receita, ns.disparo.numeros.orcamentos], [2, 350.5, 1])
  assert.equal(ns.variantes.reduce((a, v) => a + v.receita, 0), 350.5)
  const compraram = (await api(vend, "GET", `/${id14}/destinos?filtro=compraram`)).json
  assert.deepEqual([compraram.total, compraram.destinos[0].receita], [1, 350.5])
  // Outro disparo entre o primeiro e a venda: a venda é só do último.
  const id15 = await criar(vend, { ...g14.publico, diasSemDisparo: 0, horasSemConversa: 0 })
  await rodar(id15, 5)
  await prisma.crmDisparoDestino.updateMany({ where: { disparoId: id15 }, data: { enviadoEm: new Date(Date.now() - 8.5 * DIA) } })
  const total = async (id) => (await api(vend, "GET", `/${id}`)).json.disparo.numeros.receita
  assert.deepEqual([await total(id14), await total(id15)], [250.5, 100])
  assert.equal((await api(vend, "GET", "")).status, 200)
  ok("venda e orçamento em até 7 dias contam uma vez, para o último disparo")

  // ——— Aquecimento ———
  const quente = { ...base, limiteDiario: 120, aquecer: true }
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map((k) => R.limiteDoDia(quente, k)), [20, 30, 45, 70, 100, 120, 120])
  assert.equal(R.limiteDoDia({ ...quente, aquecer: false }), 120)
  assert.equal(R.preverTermino(quente, 95, sp("2026-12-21T09:00:00")).toISOString().slice(0, 10), "2026-12-23") // 20 + 30 + 45
  await prisma.whatsAppConnection.create({ data: { userId: dono.id, instanceName: `i-${dono.id}`, connected: true, status: "CONNECTED" } })
  const tagDono = await tag(dono, "Aquecer")
  await contato(dono, [tagDono])
  await prisma.crmDisparoDestino.createMany({ data: Array.from({ length: 20 }, (_, i) => ({ disparoId: id15, organizationId: org.id, userId: dono.id, chave: `q${i}`, ordem: i, variante: 0, status: "enviado", enviadoEm: new Date() })) })
  const id16 = await criar(dono, { tagIds: [tagDono.id] }, { ritmo: { limiteDiario: 120, aquecer: true } })
  antes = evo.enviados.length
  await rodar(id16)
  assert.equal(evo.enviados.length, antes) // 20 hoje já é o teto do primeiro dia
  await prisma.crmDisparoDestino.updateMany({ where: { chave: { in: ["q0"] } }, data: { enviadoEm: new Date(Date.now() - 2 * DIA) } })
  assert.equal(await D.diasUsados(prisma, dono.id), 1)
  await rodar(id16)
  assert.equal(evo.enviados.length, antes + 1) // segundo dia de uso: teto 30
  ok("aquecimento segura o volume nos primeiros dias")

  // ——— Variações por IA ———
  const IA = require("../src/lib/disparoIa")
  const orig = "{Oi|Olá} {primeiro_nome}, vestido por R$ 89,90. Responda SAIR para não receber mais."
  assert.equal((await api(vend, "POST", "/variacoes", { texto: orig })).status, 409) // sem chave da empresa
  const { encryptApiKey } = require("../src/lib/crmAiCredentials")
  await prisma.organizationAgentKeys.create({ data: { organizationId: org.id, anthropicKeyEnc: encryptApiKey("chave-falsa") } })
  let pedido
  const resposta = [
    "{primeiro_nome}, chegou vestido por R$ 89,90! Se não quiser mais, responda SAIR.",
    "{primeiro_nome}, vestido por R$ 79,90. Responda SAIR para parar.", // inventou preço
    "Vestido por R$ 89,90. Responda SAIR para parar.", // perdeu o nome
    "{primeiro_nome}, vestido por R$ 89,90.", // perdeu a saída
  ]
  const fetchImpl = async (_url, op) => {
    pedido = JSON.parse(op.body)
    return new Response(JSON.stringify({ model: pedido.model, content: [{ type: "text", text: "```json\n" + JSON.stringify(resposta) + "\n```" }], stop_reason: "end_turn", usage: { input_tokens: 500, output_tokens: 200 } }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const pedir = () => IA.sugerirVariacoes(prisma, { organizationId: org.id, userId: vend.id, texto: orig, quantas: 3, fetchImpl })
  const sug = await pedir()
  assert.deepEqual(sug.variacoes, [resposta[0]])
  assert.ok(JSON.stringify(pedido.messages).includes("Oi {primeiro_nome}"))
  const custo = await prisma.crmAiAgentEvent.findFirst({ where: { organizationId: org.id, type: "disparo_variacoes" } })
  assert.ok(custo.costUsd > 0)
  await prisma.organizationAgentKeys.update({ where: { organizationId: org.id }, data: { monthlyBudgetUsd: 0 } })
  assert.match((await pedir()).erro, /teto mensal/)
  ok("IA usa a chave da empresa, respeita o teto e descarta versão infiel")

  // ——— Liberação por empresa ———
  const { disparoLiberado } = require("../src/lib/disparoAcesso")
  process.env.DISPAROS_ORG_IDS = org.id
  assert.equal((await api(vend, "GET", "")).status, 200)
  for (const [m, c] of [["GET", ""], ["GET", "/opcoes"], ["POST", ""], ["POST", "/previa"], ["POST", "/variacoes"]]) assert.equal((await api(outro, m, c, m === "POST" ? {} : undefined)).status, 403)
  delete process.env.DISPAROS_ORG_IDS
  assert.equal(disparoLiberado(org.id), false)
  assert.equal(disparoLiberado(null), false)
  assert.equal(disparoLiberado(require("../src/lib/crmAiSdrConfig").VESTO_ORG_ID), true)
  process.env.DISPAROS_ORG_IDS = "todas"
  assert.equal(disparoLiberado(org2.id), true)
  ok("sem configuração, só a Vesto usa; as outras empresas são barradas no servidor")

  server.close()
  evoServer.close()
  await prisma.$disconnect()
  console.log(`\n${n} testes passaram.`)
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

/**
 * Prova que cada modelo da biblioteca de automações grava, dispara e faz o que promete.
 * Usa a rota e o motor de verdade, com um WhatsApp falso. Só roda em banco local descartável.
 * PARTE=1/3 roda um terço dos testes; cada parte precisa do seu próprio banco, porque a varredura lê todas as contas.
 * Uso: DATABASE_URL=postgresql://...@127.0.0.1:PORTA/BANCO_DE_TESTE node scripts/test-biblioteca-automacoes.js
 */
const url = new URL(process.env.DATABASE_URL || "postgresql://sem/banco")
if (!["127.0.0.1", "localhost"].includes(url.hostname) || !/test/i.test(url.pathname)) {
  console.error("Este teste apaga e cria dados. Aponte DATABASE_URL para um banco local com 'teste' no nome.")
  process.exit(1)
}
Object.assign(process.env, { JWT_SECRET: process.env.JWT_SECRET || "teste", CRM_DELIVERY_MIN_DELAY_MS: "0", CRM_DELIVERY_JITTER_MS: "0", CRM_DELIVERY_GAP_MS: "0" })

const assert = require("node:assert/strict")
const path = require("node:path")
const { pathToFileURL } = require("node:url")
const express = require("express")
const { prisma } = require("../src/lib/prisma")
const { signToken } = require("../src/lib/auth")
const { createCrmRouter } = require("../src/routes/crm")
const { CONVERSATION_INCLUDE } = require("../src/lib/crmCore")
const motor = require("../src/lib/crmFlows")
const { processPendingCrmDeliveries } = require("../src/lib/crmDelivery")

const LIB = path.resolve(__dirname, "../../src/components/crm/flows/library")
const HORA = 3600_000
const enviadas = []
let seq = 0
const deps = { prisma, io: null, sendText: async (_inst, to, text) => { enviadas.push({ to, text }); return { key: { id: `TESTE${String(++seq).padStart(16, "0")}` } } } }
const log = console.log
console.log = () => {}
console.warn = () => {}

async function conta(nome) {
  const user = await prisma.user.create({ data: { name: nome, email: `${nome}-${Date.now()}@teste.local`, passwordHash: "x" } })
  await prisma.whatsAppConnection.create({ data: { userId: user.id, instanceName: `inst-${user.id}`, status: "CONNECTED", connected: true } })
  const stages = []
  for (const [i, name] of ["Novo", "Qualificando", "Negociando", "Orçamento", "Venda Realizada", "Pós-venda", "Perdido"].entries()) stages.push(await prisma.crmKanbanStage.create({ data: { userId: user.id, name, sortOrder: i } }))
  return { user, stages, tags: [], token: await signToken(user) }
}
const tagId = (c, nome) => c.tags.find((t) => t.name === nome)?.id
async function garantirTags(c, nomes) {
  for (const name of nomes) if (!tagId(c, name)) c.tags.push(await prisma.crmTag.create({ data: { userId: c.user.id, name } }))
}
async function conversa(c) {
  const phone = `5500${String(++seq).padStart(9, "0")}`
  const contact = await prisma.crmContact.create({ data: { userId: c.user.id, remoteJid: `${phone}@s.whatsapp.net`, phone, pushName: "Ana Teste" } })
  const v = await prisma.crmConversation.create({ data: { userId: c.user.id, contactId: contact.id, remoteJid: contact.remoteJid } })
  return v.id
}
const ler = (id) => prisma.crmConversation.findUnique({ where: { id }, include: CONVERSATION_INCLUDE })
async function chega(id, body, nova = false) {
  // Uma hora entre mensagens: resposta em segundos é tratada como automática pelo motor.
  await prisma.$executeRaw`UPDATE "CrmMessage" SET "timestamp" = "timestamp" - interval '1 hour' WHERE "conversationId" = ${id}`
  const v = await ler(id)
  const message = await prisma.crmMessage.create({ data: { userId: v.userId, conversationId: id, messageId: `in${++seq}`, body, timestamp: new Date() } })
  await prisma.crmConversation.update({ where: { id }, data: { lastMessageAt: message.timestamp, lastMessageFromMe: false, noReplySinceAt: null } })
  await motor.onCrmMessage(deps, { conversation: await ler(id), message, isNewConversation: nova, dispatchNewConversation: nova })
}
/** A loja respondeu há `horas`. */
async function paradoHa(id, horas) {
  const at = new Date(Date.now() - horas * HORA - 60_000)
  await prisma.crmConversation.update({ where: { id }, data: { lastMessageFromMe: true, lastMessageAt: at, noReplySinceAt: at } })
}
async function porTag(c, id, nome) {
  const v = await ler(id)
  await prisma.crmContactTag.upsert({ where: { contactId_tagId: { contactId: v.contactId, tagId: tagId(c, nome) } }, create: { contactId: v.contactId, tagId: tagId(c, nome) }, update: {} })
}
/** Adianta o relógio da fila, sempre pela próxima que sairia. */
async function esvaziar(id) {
  for (let i = 0; i < 200; i++) {
    const next = await prisma.crmDelivery.findFirst({ where: { conversationId: id, status: { in: ["pending", "sending"] } }, orderBy: { scheduledAt: "asc" } })
    if (!next) return
    if (next.status === "pending") await prisma.crmDelivery.updateMany({ where: { id: next.id, status: "pending" }, data: { scheduledAt: new Date(Date.now() - 1000) } })
    await processPendingCrmDeliveries(deps)
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error("a fila não esvaziou")
}
const tagsDe = async (id) => (await ler(id)).contact.tags.map((t) => t.tag?.name || t.name).sort()

async function main() {
  const { FLOWS, GROUP_POSTS, STEPS } = await import(pathToFileURL(path.join(LIB, "templates.js")))
  const { compile, tagsOf, fill, missingFields, PICK_STAGE } = await import(pathToFileURL(path.join(LIB, "compile.js")))
  const { NICHES } = await import(pathToFileURL(path.join(LIB, "niches.js")))
  const { NICHOS } = require("../src/lib/roteiros/nichos")
  const app = express().use(express.json({ limit: "5mb" })).use("/crm", createCrmRouter({ io: null }))
  const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)) })
  const post = async (c, body, rota = "") => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/crm/flows${rota}`, { method: rota ? "PATCH" : "POST", headers: { authorization: `Bearer ${c.token}`, "content-type": "application/json" }, body: JSON.stringify(body) })
    const data = await r.json()
    assert.ok(r.ok, `${r.status} ${JSON.stringify(data)}`)
    return data.flow
  }
  const falhas = []
  let ok = 0
  const [parte, partes] = (process.env.PARTE || "1/1").split("/").map(Number)
  let ordem = 0
  const teste = async (nome, fn) => {
    if (ordem++ % partes !== parte - 1) return
    // A varredura de sem resposta lê todas as contas: as dos testes anteriores saem de cena.
    await prisma.crmFlow.updateMany({ data: { enabled: false } })
    try { await fn(); ok++; log(`ok   ${nome}`) } catch (e) { falhas.push(nome); log(`ERRO ${nome}\n     ${e.message.split("\n").slice(0, 6).join("\n     ")}`) }
  }
  const valores = (t) => Object.fromEntries((t.fields || []).map((f) => [f.id, f.id === "link" ? "https://exemplo.test/catalogo" : f.example]))
  /** Grava pela rota, confere que nasce desligado e liga. */
  const instalar = async (c, t, niche = "camiseta-basica", { silencio = false } = {}) => {
    await garantirTags(c, tagsOf(t))
    const corpo = compile(t, { tags: c.tags, stages: c.stages, niche, values: valores(t) })
    const flow = await post(c, corpo)
    assert.equal(flow.enabled, false, "tem de nascer desligado")
    await post(c, { enabled: true }, `/${flow.id}`)
    await prisma.crmFlow.update({ where: { id: flow.id }, data: { enabledAt: new Date(Date.now() - 2000), ...(silencio ? {} : { quietHours: { enabled: false } }) } })
    return { flow, corpo }
  }
  const disparar = async (c, t, id) => {
    for (const k of t.conditions || []) if (k.tem) await porTag(c, id, k.tem)
    const tr = t.trigger
    if (tr.type === "new_conversation") return chega(id, `Olá, ${t.conditions ? valores(t).frase : "tudo bem"}`, true)
    if (tr.type === "keyword") {
      const w = tr.words[0].startsWith("<") ? fill(tr.words[0], { values: valores(t) }) : tr.words[0]
      return chega(id, tr.exact ? ` ${w.toUpperCase()} ` : `Bom dia, ${w} por favor?`)
    }
    if (tr.type === "contact_reply") { if (tr.tags) await porTag(c, id, tr.tags[0]); return chega(id, "quero ver sim") }
    if (tr.type === "tag_added") { await porTag(c, id, tr.tag); return motor.onTagAdded(deps, { conversation: await ler(id), tagId: tagId(c, tr.tag) }) }
    if (tr.type === "stage_change") {
      const stageId = c.stages.find((s) => s.name === "Venda Realizada").id
      await prisma.crmConversation.update({ where: { id }, data: { kanbanStageId: stageId } })
      return motor.onStageChange(deps, { conversation: await ler(id), stageId })
    }
    await paradoHa(id, tr.hours)
    return motor.processNoReplyFlows(deps)
  }

  await teste("dados: ids únicos, etapas válidas, pares existem", () => {
    const ids = [...FLOWS, ...GROUP_POSTS].map((t) => t.id)
    assert.equal(new Set(ids).size, ids.length)
    for (const t of FLOWS) {
      if (t.goal === "x1") assert.ok(STEPS.some((s) => s.id === t.step), t.id)
      for (const p of [...(t.pairs || []), t.instead].filter(Boolean)) assert.ok(ids.includes(p), `${t.id} cita ${p}`)
    }
    for (const s of STEPS) assert.ok(FLOWS.filter((t) => t.step === s.id).length >= 3, `${s.name} tem poucos modelos`)
    assert.deepEqual(NICHES.map((n) => n.id), NICHOS.map((n) => n.id), "nichos da tela e do servidor têm de ser os mesmos")
  })
  await teste("texto: todo modelo em todo nicho, sem sobra de marcação", () => {
    for (const n of NICHES) for (const t of [...FLOWS, ...GROUP_POSTS]) {
      const textos = t.text ? [t.text] : t.actions.filter((a) => a.msg).map((a) => a.msg)
      for (const bruto of textos) {
        const s = fill(bruto, { niche: n.id, values: valores(t) })
        assert.ok(!/<[a-z_0-9]+>|\[|undefined|—|–/.test(s), `${t.id}/${n.id}: ${s}`)
        assert.ok(s.length <= 600, `${t.id} longo demais`)
      }
      assert.equal(missingFields(t, valores(t)).length, 0)
    }
  })

  for (const [i, t] of FLOWS.entries()) {
    await teste(`dispara: ${t.name}`, async () => {
      const c = await conta(`m${i}`)
      const { flow, corpo } = await instalar(c, t, NICHES[i % NICHES.length].id)
      assert.ok(!JSON.stringify(corpo).includes(PICK_STAGE))
      const antes = enviadas.length
      const id = await conversa(c)
      await disparar(c, t, id)
      await esvaziar(id)
      const recusadas = await prisma.crmDelivery.findMany({ where: { conversationId: id, status: { not: "sent" } }, select: { status: true, error: true, body: true } })
      assert.deepEqual(recusadas, [], "entrega que não saiu")
      const esperadas = corpo.actions.filter((a) => a.type === "send_message").map((a) => a.body.replace(/\{primeiro_nome\}/g, "Ana"))
      assert.deepEqual(enviadas.slice(antes).map((m) => m.text), esperadas)
      const depois = await tagsDe(id)
      for (const a of t.actions) {
        if (a.por) assert.ok(depois.includes(a.por), `faltou a tag ${a.por}; tem ${depois}`)
        if (a.tirar) assert.ok(!depois.includes(a.tirar), `a tag ${a.tirar} ficou`)
        if (a.mover) assert.equal((await ler(id)).kanbanStageId, corpo.actions.find((x) => x.type === "move_stage").stageId)
        if (a.parar) assert.ok((await ler(id)).contact.flowsStoppedAt, "os fluxos tinham de parar")
      }
      if (t.trigger.type === "contact_reply") for (const x of t.trigger.tags || []) assert.ok(!depois.includes(x), `a tag de espera ${x} ficou`)
      const run = await prisma.crmFlowRun.findFirst({ where: { flowId: flow.id } })
      assert.equal(run?.status, "ok")
      // De novo, logo em seguida: quem tem intervalo não repete.
      if ((t.cooldown ?? 24) > 0) {
        await disparar(c, t, id)
        await esvaziar(id)
        assert.equal(enviadas.length - antes, esperadas.length, "repetiu dentro do intervalo")
      }
    })
    if ((t.conditions || []).length) {
      await teste(`não dispara fora da condição: ${t.name}`, async () => {
        const c = await conta(`n${i}`)
        await instalar(c, t)
        const antes = enviadas.length
        for (const k of t.conditions) {
          const id = await conversa(c)
          await disparar(c, { ...t, conditions: k.words ? null : t.conditions.filter((x) => x !== k) }, id)
          if (k.naoTem) {
            const outra = await conversa(c)
            await porTag(c, outra, k.naoTem)
            await disparar(c, t, outra)
            await esvaziar(outra)
            assert.equal((await tagsDe(outra)).includes(k.naoTem), true)
          } else {
            await esvaziar(id)
            assert.equal(enviadas.length, antes, `enviou sem ${JSON.stringify(k)}`)
          }
        }
        // Só a versão sem a tag proibida pode ter enviado.
        assert.ok(enviadas.length - antes <= t.conditions.filter((k) => k.naoTem).length)
      })
    }
  }

  await teste("jornada: quatro cobranças em ordem, uma por prazo, e nada depois", async () => {
    const c = await conta("cobranca")
    for (const id of ["cobranca-1", "cobranca-2", "cobranca-3", "cobranca-4", "voltou"]) await instalar(c, FLOWS.find((t) => t.id === id))
    const id = await conversa(c)
    await porTag(c, id, "Orçamento enviado")
    const conta_ = []
    for (const h of [2, 4, 10, 24, 48, 72, 100, 168, 400]) {
      const antes = enviadas.length
      await paradoHa(id, h)
      await motor.processNoReplyFlows(deps)
      await esvaziar(id)
      conta_.push(enviadas.length - antes)
    }
    assert.deepEqual(conta_, [0, 1, 0, 1, 0, 1, 0, 1, 0])
    await chega(id, "oi, desculpa a demora")
    await esvaziar(id)
    assert.deepEqual(await tagsDe(id), ["Orçamento enviado", "Voltou a falar"])
    assert.equal((await ler(id)).kanbanStageId, c.stages[2].id)
  })
  await teste("jornada: respondeu no meio, a cobrança seguinte não sai", async () => {
    const c = await conta("respondeu")
    for (const id of ["cobranca-1", "cobranca-2", "voltou"]) await instalar(c, FLOWS.find((t) => t.id === id))
    const id = await conversa(c)
    await porTag(c, id, "Orçamento enviado")
    await paradoHa(id, 5)
    await motor.processNoReplyFlows(deps)
    await esvaziar(id)
    await chega(id, "vou querer sim")
    await esvaziar(id)
    const antes = enviadas.length
    await motor.processNoReplyFlows(deps)
    await paradoHa(id, 30)
    await motor.processNoReplyFlows(deps)
    await esvaziar(id)
    assert.equal(enviadas.length, antes)
  })
  await teste("jornada: pediu para parar, nenhum outro fluxo fala mais", async () => {
    const c = await conta("parar")
    for (const id of ["pediu-para-parar", "cobranca-1", "catalogo", "obrigado"]) await instalar(c, FLOWS.find((t) => t.id === id))
    const id = await conversa(c)
    await porTag(c, id, "Orçamento enviado")
    await chega(id, "Não quero mais")
    await esvaziar(id)
    const antes = enviadas.length
    await chega(id, "me manda o catálogo")
    await paradoHa(id, 5)
    await motor.processNoReplyFlows(deps)
    await motor.onStageChange(deps, { conversation: await ler(id), stageId: c.stages[4].id })
    await esvaziar(id)
    assert.equal(enviadas.length, antes)
  })
  await teste("silêncio: cobrança fora de hora espera; pessoa da equipe respondeu, cancela", async () => {
    const c = await conta("silencio")
    const { flow } = await instalar(c, FLOWS.find((t) => t.id === "cobranca-1"), undefined, { silencio: true })
    const hora = (h) => `${String(((h % 24) + 24) % 24).padStart(2, "0")}:00`
    const agora = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "America/Sao_Paulo", hour: "2-digit", hourCycle: "h23" }).format(new Date()))
    await prisma.crmFlow.update({ where: { id: flow.id }, data: { quietHours: { enabled: true, start: hora(agora - 1), end: hora(agora + 3) } } })
    const id = await conversa(c)
    await porTag(c, id, "Orçamento enviado")
    await paradoHa(id, 5)
    const antes = enviadas.length
    await motor.processNoReplyFlows(deps)
    const fila = await prisma.crmDelivery.findFirst({ where: { conversationId: id, status: "pending", kind: "flow" } })
    assert.ok(fila && fila.scheduledAt > new Date(Date.now() + HORA), "tinha de ficar para depois do silêncio")
    assert.equal(enviadas.length, antes)
    await motor.onHumanOutboundMessage(deps, { conversationId: id, userId: c.user.id })
    assert.equal((await prisma.crmDelivery.findUnique({ where: { id: fila.id } })).status, "cancelled")
  })
  await teste("palavras: conversa comum não aciona o fluxo errado", async () => {
    const c = await conta("palavras")
    const chaves = FLOWS.filter((t) => t.trigger.type === "keyword")
    for (const t of chaves) await instalar(c, t)
    const antes = enviadas.length
    for (const frase of ["Agradeço a atenção, bom dia", "vou comparar com calma", "quero preparar minha loja", "obrigada pela ajuda", "pode ser azul marinho", "chegou tudo certinho, amei", "sairei agora, já volto", "não quero mais azul, quero preto", "vocês abrem sábado?"]) {
      const id = await conversa(c)
      await chega(id, frase)
      await esvaziar(id)
      assert.equal(enviadas.length, antes, `"${frase}" acionou: ${enviadas.at(-1)?.text}`)
    }
  })
  await teste("conta sem etapa de venda: o modelo pede para escolher, não chuta", () => {
    const f = compile(FLOWS.find((t) => t.id === "obrigado"), { tags: [], stages: [{ id: "1", name: "Pós-venda" }, { id: "2", name: "Venda perdida" }], values: {} })
    assert.equal(f.trigger.stageId, PICK_STAGE)
  })

  server.close()
  await new Promise((r) => setTimeout(r, 300))
  log(`\n${ok} passaram, ${falhas.length} falharam. ${FLOWS.length} automações e ${GROUP_POSTS.length} textos de grupo.`)
  await prisma.$disconnect()
  process.exit(falhas.length ? 1 : 0)
}
main().catch((e) => { log(e); process.exit(1) })

/**
 * Demonstração local do disparo em massa: dados fictícios + WhatsApp simulado + backend. Nenhuma mensagem real.
 * Uso: DEMO_DATABASE_URL=postgresql://…@127.0.0.1:porta/banco DEMO_SENHA=… node scripts/_local-disparos.js
 * Tela: DEV_API_TARGET=http://localhost:4010 VITE_SOCKET_URL=http://localhost:4010 npx vite --port 5217
 */
const url = process.env.DEMO_DATABASE_URL || ""
const senha = process.env.DEMO_SENHA || ""
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !senha) {
  console.error("Defina DEMO_DATABASE_URL (Postgres local descartável) e DEMO_SENHA.")
  process.exit(1)
}
const PORTA = 4010
const PORTA_EVO = 4011
Object.assign(process.env, {
  DATABASE_URL: url,
  PORT: String(PORTA),
  NODE_ENV: "development",
  DISPAROS_ORG_IDS: "todas",
  JWT_SECRET: "somente-demonstracao-local-0123456789abcdef",
  FRONTEND_URL: "http://localhost:5217",
  EVOLUTION_BASE_URL: `http://127.0.0.1:${PORTA_EVO}`,
  EVOLUTION_API_KEY: "simulada",
  EVOLUTION_2_BASE_URL: "",
  EVOLUTION_2_API_KEY: "",
})
const fs = require("node:fs")
const path = require("node:path")
// IA simulada: nada sai para a internet. As versões abaixo são fixas, só para ver a tela.
const fetchReal = globalThis.fetch
globalThis.fetch = async (url, op) => {
  if (!String(url).startsWith("https://api.anthropic.com/")) return fetchReal(url, op)
  await new Promise((r) => setTimeout(r, 1200))
  const { mensagem } = JSON.parse(JSON.parse(op.body).messages[0].content)
  const sair = /\bsair\b/i.test(mensagem) ? "\n\nSe não quiser mais receber, responda SAIR." : ""
  const nome = /\{primeiro_nome\}/.test(mensagem) ? "{primeiro_nome}" : "tudo bem"
  const textos = [`${nome}, passando para contar que tem novidade na loja. Posso te mandar?`, `Olha só, ${nome}: as peças novas chegaram! Quer ver as fotos?`, `Oi, ${nome}! Separei umas peças que são a sua cara. Te mostro?`].map((t) => t + sair)
  return new Response(JSON.stringify({ model: "claude-sonnet-5-5", stop_reason: "end_turn", usage: { input_tokens: 600, output_tokens: 250 }, content: [{ type: "text", text: JSON.stringify(textos) }] }), { status: 200, headers: { "content-type": "application/json" } })
}
const http = require("node:http")
const { prisma } = require("../src/lib/prisma")

// ——— WhatsApp simulado: confirma entrega, leitura e às vezes responde ———
const RESPOSTAS = ["Oi! Quero ver sim", "Tem tamanho 46?", "Me manda o catálogo", "Qual o pedido mínimo?", "Sair"]
let seq = 0
http
  .createServer((req, res) => {
    let corpo = ""
    req.on("data", (c) => (corpo += c))
    req.on("end", () => {
      const b = corpo ? JSON.parse(corpo) : {}
      const json = (d) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(d))
      if (req.url.includes("connectionState")) return json({ instance: { state: "open" } })
      if (req.url.includes("whatsappNumbers")) return json(b.numbers.map((n) => ({ number: n, exists: true, jid: `${n}@s.whatsapp.net` })))
      if (!/send(Text|Media)/.test(req.url)) return json([])
      const id = `SIM${Date.now()}${++seq}`
      const instance = decodeURIComponent(req.url.split("/").pop())
      const remoteJid = `${b.number}@s.whatsapp.net`
      const avisar = (event, data, ms) =>
        setTimeout(() => {
          fetch(`http://127.0.0.1:${PORTA}/api/evolution/webhook`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ event, instance, data }),
          }).catch(() => {})
        }, ms)
      const ack = (status, ms) => avisar("messages.update", { keyId: id, key: { id, remoteJid, fromMe: true }, remoteJid, fromMe: true, status }, ms)
      ack("DELIVERY_ACK", 2000)
      if (Math.random() < 0.75) ack("READ", 5000)
      if (Math.random() < 0.4) {
        const texto = RESPOSTAS[Math.floor(Math.random() * RESPOSTAS.length)]
        setTimeout(() => avisar("messages.upsert", { key: { id: `${id}R`, remoteJid, fromMe: false }, message: { conversation: texto }, messageType: "conversation", messageTimestamp: Math.floor(Date.now() / 1000) }, 0), 8000)
      }
      return json({ key: { id, remoteJid, fromMe: true }, status: "PENDING" })
    })
  })
  .listen(PORTA_EVO, "127.0.0.1")

async function semear() {
  const email = "demo@local.test"
  if (await prisma.user.findUnique({ where: { email } })) return
  const passwordHash = await require("bcryptjs").hash(senha, 10)
  const org = await prisma.organization.create({ data: { name: "Loja Demonstração" } })
  const dono = await prisma.user.create({ data: { name: "Loja Demonstração", email, passwordHash } })
  const vend = await prisma.user.create({ data: { name: "Vendedora Bia", email: "bia@local.test", passwordHash } })
  await prisma.organizationMember.createMany({
    data: [
      { organizationId: org.id, userId: dono.id, role: "OWNER", joinedAt: new Date() },
      { organizationId: org.id, userId: vend.id, role: "SELLER", joinedAt: new Date() },
    ],
  })
  await prisma.whatsAppConnection.create({ data: { userId: dono.id, instanceName: "demo-loja", connected: true, status: "CONNECTED" } })

  const D = require("../src/lib/disparos")
  const R = require("../src/lib/disparoRegras")
  const tag = (name, color) => prisma.crmTag.create({ data: { userId: dono.id, name, color } })
  const tags = {
    atacado: await tag("Atacado", "#22c55e"),
    varejo: await tag("Varejo", "#38bdf8"),
    vip: await tag("VIP", "#f59e0b"),
    orcamento: await tag("Orçamento", "#a78bfa"),
    feira: await tag("Feira de março", "#6366f1"),
    fornecedor: await tag("Fornecedor", "#ef4444"),
  }
  const etapas = []
  for (const [i, [name, color]] of [["Novo", "#38bdf8"], ["Em atendimento", "#fbbf24"], ["Negociando", "#a78bfa"], ["Fechado", "#34d399"]].entries()) {
    etapas.push(await prisma.crmKanbanStage.create({ data: { userId: dono.id, name, color, sortOrder: i, isDefault: i === 0 } }))
  }
  const nomes = ["Ana", "Bruna", "Carla", "Daniela", "Elisa", "Fernanda", "Gabriela", "Helena", "Iara", "Joana", "Karina", "Larissa", "Marina", "Natália", "Olívia", "Patrícia", "Renata", "Sabrina", "Tatiane", "Vanessa"]
  const sobrenomes = ["Modas", "Boutique", "Souza", "Lima", "Store", "Alves", "Fashion", "Rocha"]
  const lote = await prisma.importBatch.create({ data: { userId: dono.id, fileName: "feira-marco.xlsx", tagLote: "Feira de março", totalRows: 40, createdCount: 40 } })
  for (let i = 0; i < 160; i += 1) {
    const daFeira = i >= 120
    const phone = `5500900${String(100000 + i)}` // DDD 00 não existe: nunca é um número real
    const etiquetas = daFeira ? [tags.feira] : [i % 3 ? tags.varejo : tags.atacado, ...(i % 5 ? [] : [tags.vip]), ...(i % 7 ? [] : [tags.orcamento]), ...(i % 29 === 1 ? [tags.fornecedor] : [])]
    const horas = i % 11 === 0 ? 3 : 200 + i * 5
    const c = await prisma.crmContact.create({
      data: {
        userId: dono.id, remoteJid: `${phone}@s.whatsapp.net`, phone, name: `${nomes[i % 20]} ${sobrenomes[i % 8]}`,
        lastSeenAt: daFeira ? null : new Date(Date.now() - horas * 3600_000),
        tags: { create: etiquetas.map((t) => ({ tagId: t.id })) },
        ...(daFeira ? { importBatchId: lote.id } : { conversation: { create: { userId: dono.id, remoteJid: `${phone}@s.whatsapp.net`, lastMessageAt: new Date(Date.now() - horas * 3600_000), lastMessagePreview: "Obrigada!", kanbanStageId: etapas[i % 4].id } } }),
      },
    })
    if (daFeira) await prisma.importBatchItem.create({ data: { batchId: lote.id, lineNumber: i, status: "created", contactId: c.id, phoneRaw: phone, phoneNorm: phone } })
  }

  const { encryptApiKey } = require("../src/lib/crmAiCredentials")
  await prisma.organizationAgentKeys.create({ data: { organizationId: org.id, anthropicKeyEnc: encryptApiKey("simulada") } })
  const { prepararMidia } = require("../src/lib/disparoMidia")
  const { midia } = await prepararMidia({ tipo: "image", nome: "colecao.jpg", base64: fs.readFileSync(path.join(__dirname, "../../public/vesto-logo-gold.jpg")).toString("base64") })
  const base = { organizationId: org.id, userId: dono.id, criadoPorId: dono.id }
  const publico = (p) => R.publicoSchema.parse(p)
  // Um disparo antigo com resultado, para ver os números.
  const antigo = (
    await D.criarDisparo(prisma, {
      ...base, midia, nome: "Reposição de inverno", publico: publico({ tagIds: [tags.varejo.id] }),
      mensagens: ["{Oi|Olá} {primeiro_nome}, chegou reposição de inverno. Quer ver?\n\nResponda SAIR para não receber mais.", "{primeiro_nome}, o moletom que esgotou voltou! Te mando as fotos?\n\nResponda SAIR para não receber mais.", "{Oi|E aí} {primeiro_nome}! Separei as novidades de inverno para você.\n\nResponda SAIR para não receber mais."],
      ritmo: R.ritmoSchema.parse(R.RITMOS.seguro),
    })
  ).disparo
  const inicio = Date.now() - 12 * 24 * 3600_000
  const destinos = await prisma.crmDisparoDestino.findMany({ where: { disparoId: antigo.id }, include: { contact: { include: { conversation: true } } }, orderBy: { ordem: "asc" } })
  for (const d of destinos) {
    const em = new Date(inicio + d.ordem * 150_000)
    const corpo = R.montarTexto(antigo.mensagens[d.variante], d.contact)
    const responde = d.ordem % [5, 3, 8][d.variante] === 0
    await prisma.crmDisparoDestino.update({ where: { id: d.id }, data: { status: "enviado", corpo, enviadoEm: em, providerMessageId: `ANT${d.ordem}`, respondidoEm: responde ? new Date(+em + 40 * 60_000) : null } })
    await prisma.crmMessage.create({ data: { userId: dono.id, conversationId: d.contact.conversation.id, messageId: `ANT${d.ordem}`, fromMe: true, body: corpo, source: "flow", sentBySource: "campanha", status: d.ordem % 4 ? "read" : d.ordem % 12 ? "delivered" : "sent", timestamp: em } })
  }
  // Orçamentos e vendas registrados no CRM depois do disparo, e algumas compras antigas para os filtros.
  const { confirmContactPurchase, saveContactQuote } = require("../src/lib/crmContactActivity")
  const quieto = { userId: dono.id, skipMeta: true, suppressSideEffects: true }
  const responderam = await prisma.crmDisparoDestino.findMany({ where: { disparoId: antigo.id, respondidoEm: { not: null } }, orderBy: { ordem: "asc" } })
  for (const [i, d] of responderam.entries()) {
    const depois = (dias) => new Date(+d.enviadoEm + dias * 24 * 3600_000)
    if (i % 2 === 0) await saveContactQuote(prisma, null, { ...quieto, contactId: d.contactId, amount: 900 + i * 45, at: depois(1) })
    if (i % 3 === 0) await confirmContactPurchase(prisma, null, { ...quieto, contactId: d.contactId, amount: 780 + i * 62.5, customerType: "returning", moveToClosed: false, at: depois(3) })
  }
  const atacado = await prisma.crmContact.findMany({ where: { userId: dono.id, tags: { some: { tagId: tags.atacado.id } } }, take: 30, select: { id: true } })
  for (const [i, c] of atacado.entries()) if (i % 2) await confirmContactPurchase(prisma, null, { ...quieto, contactId: c.id, amount: 1200 + i * 30, customerType: "returning", moveToClosed: false, at: new Date(Date.now() - (75 + i) * 24 * 3600_000) })
  await prisma.crmDisparo.update({ where: { id: antigo.id }, data: { status: "concluido", createdAt: new Date(inicio), iniciadoEm: new Date(inicio), concluidoEm: new Date(inicio + destinos.length * 150_000) } })

  // Um rodando agora, com ritmo acelerado e a qualquer hora, só para acompanhar ao vivo.
  const vivo = (
    await D.criarDisparo(prisma, {
      ...base, midia, nome: "Coleção de verão (ao vivo)", publico: publico({ tagIds: [tags.atacado.id], excluirTagIds: [tags.fornecedor.id] }),
      mensagens: ["{Oi|Olá} {primeiro_nome}, a coleção de verão chegou! Quer o catálogo?\n\nResponda SAIR para não receber mais.", "{primeiro_nome}, separei as peças de verão mais pedidas. Posso te mandar?\n\nResponda SAIR para não receber mais.", "E aí {primeiro_nome}! Verão novo na loja, com grade completa.\n\nResponda SAIR para não receber mais."],
      ritmo: R.ritmoSchema.parse(R.RITMOS.seguro),
    })
  ).disparo
  await prisma.crmDisparo.update({ where: { id: vivo.id }, data: { ritmo: { ...vivo.ritmo, intervaloMin: 10, intervaloMax: 20, limiteDiario: 300, horaInicio: 0, horaFim: 24, dias: [0, 1, 2, 3, 4, 5, 6] } } })
}

semear()
  .then(() => require("../src/server.js"))
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })

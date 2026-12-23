/** Gerador de Roteiro. Montado em /api/roteiros. Cada pessoa vê só os próprios pedidos. */
const express = require("express")
const { z } = require("zod")
const { prisma } = require("../lib/prisma")
const { authMiddleware } = require("../lib/auth")
const { anthropicConfigured, callAnthropicMessages } = require("../lib/crmAiAnthropic")
const { readUserFilter } = require("../lib/orgScope")
const { NICHOS, nichoPorId } = require("../lib/roteiros/nichos")
const { TIPOS, DESTINOS, ESTILOS } = require("../lib/roteiros/tipos")
const { DESTINOS_MENSAGEM, ETAPAS } = require("../lib/roteiros/mensagens")
const { BIBLIOTECA } = require("../lib/roteiros/biblioteca")
const { gerarRoteiros, pedirJson } = require("../lib/roteiros/gerador")
const { envioSchema, fazerRaioX, raioXSchema } = require("../lib/roteiros/referencia")
const { MOTIVOS, gostoDaLoja } = require("../lib/roteiros/gosto")
const { transcreverReferencia } = require("../lib/roteiros/transcricao")
const { temasDaConta } = require("../lib/roteiros/temas")

const POR_DIA = Math.max(1, Number(process.env.ROTEIRO_POR_DIA || 15))
/** Sem sinal de vida por este tempo: o servidor reiniciou no meio. */
const PARADO_MS = 12 * 60_000

const RAIOX_POR_DIA = Math.max(1, Number(process.env.ROTEIRO_RAIOX_POR_DIA || 20))

const texto = (max) => z.string().trim().max(max).optional().default("")
const pedidoSchema = z
  .object({
    formato: z.enum(["video", "mensagem"]).default("video"),
    destino: z.enum([...new Set([...Object.keys(DESTINOS), ...Object.keys(DESTINOS_MENSAGEM)])]),
    estilo: z.enum(ESTILOS.map((e) => e.id)).default("variado"),
    etapa: z.enum(ETAPAS.map((e) => e.id)).default("chegada"),
    nichos: z.array(z.string()).min(1).max(3).refine((ids) => ids.every(nichoPorId)),
    // Um por vez.
    tipos: z.array(z.enum(TIPOS.map((t) => t.id))).length(1, "Escolha um tipo por vez."),
    referencia: raioXSchema.optional(),
    venda: z.enum(["atacado", "varejo", "ambos"]).default("atacado"),
    loja: texto(80),
    oferta: texto(400),
    prova: texto(400),
    diferenciais: texto(600),
    observacoes: texto(600),
    produto: z.object({ nome: texto(120), preco: texto(80), tecido: texto(200), tamanhos: texto(120), cores: texto(200), detalhes: texto(500), paraQuem: texto(200) }).optional(),
  })
  .refine((p) => (p.formato === "mensagem" ? DESTINOS_MENSAGEM : DESTINOS)[p.destino])
  .refine((p) => p.destino !== "produto" || p.produto?.nome, { message: "Diga qual é o produto." })

const notaSchema = z.object({
  tipo: z.enum(TIPOS.map((t) => t.id)),
  estrelas: z.number().int().min(1).max(5),
  motivos: z.array(z.enum([...MOTIVOS.bom, ...MOTIVOS.ruim])).max(4).default([]),
  comentario: texto(300),
})

const linha = (g) => ({ id: g.id, status: g.status, pedido: g.pedido, roteiros: g.roteiros || [], erro: g.erro, createdAt: g.createdAt.toISOString() })

/** Chave só dos roteiros, para separar o gasto do agente. Sem ela, usa a chave geral. */
const chaveRoteiros = () => String(process.env.ROTEIRO_ANTHROPIC_API_KEY || "").trim()
const chamarComChave = (p) => callAnthropicMessages({ ...p, apiKey: chaveRoteiros() })
const temChave = () => Boolean(chaveRoteiros()) || anthropicConfigured()

function createRoteirosRouter({ chamar = chamarComChave, transcrever = transcreverReferencia, configurada = temChave, db = prisma, auth = authMiddleware } = {}) {
  const router = express.Router()
  router.use(auth)
  const donoDe = (req) => (req.dataScope?.orgId ? { orgId: req.dataScope.orgId } : { userId: req.user.sub, orgId: null })
  /** Raio X por pessoa nas últimas 24 h. Fica na memória: é só um freio de gasto. */
  const raiosX = new Map()

  router.get("/opcoes", (_req, res) =>
    res.json({
      iaPronta: configurada(),
      nichos: NICHOS.map((n) => ({ id: n.id, nome: n.nome, exemplo: n.exemplo })),
      tipos: TIPOS.map((t) => ({ id: t.id, nome: t.nome })),
      estilos: ESTILOS.map((e) => ({ id: e.id, nome: e.nome })),
      etapas: ETAPAS.map((e) => ({ id: e.id, nome: e.nome })),
      motivos: MOTIVOS,
    }),
  )

  router.get("/biblioteca", (req, res) => {
    const nicho = String(req.query.nicho || "")
    return res.json({ roteiros: BIBLIOTECA.filter((r) => !nicho || r.nicho === nicho) })
  })

  router.get("/", async (req, res) => {
    const rows = await db.roteiroGeracao.findMany({ where: { userId: req.user.sub }, orderBy: { createdAt: "desc" }, take: 20 })
    return res.json({ geracoes: rows.map(linha) })
  })

  router.get("/:id", async (req, res) => {
    let g = await db.roteiroGeracao.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    if (!g) return res.status(404).json({ error: "NOT_FOUND", message: "Roteiro não encontrado." })
    if (g.status === "rodando" && Date.now() - g.updatedAt.getTime() > PARADO_MS) {
      g = await db.roteiroGeracao.update({ where: { id: g.id }, data: { status: "erro", erro: "A geração parou no meio. Gere de novo." } })
    }
    const notas = await db.roteiroNota.findMany({ where: { geracaoId: g.id } })
    return res.json({ geracao: { ...linha(g), avaliacoes: Object.fromEntries(notas.map(({ tipo, estrelas, motivos, comentario }) => [tipo, { estrelas, motivos, comentario }])) } })
  })

  /** Estrelas de quem usa. Mudar de ideia troca a nota anterior. */
  router.put("/:id/nota", async (req, res) => {
    const parsed = notaSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Escolha de 1 a 5 estrelas." })
    const g = await db.roteiroGeracao.findFirst({ where: { id: req.params.id, userId: req.user.sub } })
    const { tipo, ...nota } = parsed.data
    const item = (g?.roteiros || []).find((r) => r.tipo === tipo && r.situacao === "pronto")
    if (!item) return res.status(404).json({ error: "NOT_FOUND", message: "Este texto ainda não está pronto." })
    const { titulo, cenas, mensagens } = item
    const dados = { ...nota, texto: { titulo, ...(cenas ? { cenas } : { mensagens }) } }
    await db.roteiroNota.upsert({
      where: { geracaoId_tipo: { geracaoId: g.id, tipo } },
      update: dados,
      create: { geracaoId: g.id, tipo, userId: g.userId, orgId: g.orgId, formato: g.pedido.formato || "video", nichos: g.pedido.nichos || [], ...dados },
    })
    return res.json({ nota })
  })

  router.post("/raio-x", async (req, res) => {
    const parsed = envioSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: "Não deu para ler este vídeo. Tente outro arquivo." })
    if (!configurada()) return res.status(503).json({ error: "AI_NOT_CONFIGURED", message: "A IA ainda não está ligada neste servidor." })
    const userId = req.user.sub
    const recentes = (raiosX.get(userId) || []).filter((t) => t > Date.now() - 86_400_000)
    if (recentes.length >= RAIOX_POR_DIA) return res.status(429).json({ error: "LIMITE_DIA", message: `O limite é de ${RAIOX_POR_DIA} vídeos de referência por dia.` })
    raiosX.set(userId, [...recentes, Date.now()])
    const { quadros, audio, duracao } = parsed.data
    // Sem a fala, os quadros ainda contam a maior parte da história.
    const fala = audio ? await transcrever({ userId, base64: audio }).catch((err) => (console.error("[roteiros] fala da referência:", err?.message || err), "")) : ""
    try {
      const { raioX, custo } = await fazerRaioX({ pedirJson, chamar, quadros, fala, duracao })
      console.info(`[roteiros] raio X: ${quadros.length} quadros, US$ ${custo}`)
      return res.json({ raioX })
    } catch (err) {
      console.error("[roteiros] raio X:", err?.message || err)
      return res.status(502).json({ error: "RAIOX_FALHOU", message: "Não deu para analisar este vídeo agora. Tente de novo." })
    }
  })

  router.post("/", async (req, res) => {
    const parsed = pedidoSchema.safeParse(req.body)
    if (!parsed.success) return res.status(400).json({ error: "VALIDATION_ERROR", message: parsed.error.issues.find((i) => ["Diga qual é o produto.", "Escolha um tipo por vez."].includes(i.message))?.message || "Escolha o destino e pelo menos um nicho." })
    if (!configurada()) return res.status(503).json({ error: "AI_NOT_CONFIGURED", message: "A IA ainda não está ligada neste servidor. Use os roteiros prontos da biblioteca." })
    const userId = req.user.sub
    const orgId = req.dataScope?.orgId || null
    const dono = donoDe(req)
    const vivo = await db.roteiroGeracao.count({ where: { userId, status: "rodando", updatedAt: { gte: new Date(Date.now() - PARADO_MS) } } })
    if (vivo) return res.status(409).json({ error: "JA_GERANDO", message: "Já tem uma geração em andamento. Espere ela terminar." })
    const hoje = await db.roteiroGeracao.count({ where: { ...dono, createdAt: { gte: new Date(Date.now() - 86_400_000) } } })
    if (hoje >= POR_DIA) return res.status(429).json({ error: "LIMITE_DIA", message: `O limite é de ${POR_DIA} gerações por dia. Os roteiros prontos continuam liberados.` })

    const pedido = parsed.data
    const g = await db.roteiroGeracao.create({ data: { userId, orgId, pedido, roteiros: [] } })
    res.status(202).json({ geracao: linha(g) })

    // Segue depois da resposta. As gravações vão em fila para a mais nova nunca ser sobrescrita.
    let fila = Promise.resolve()
    const gravar = (data) => (fila = fila.then(() => db.roteiroGeracao.update({ where: { id: g.id }, data })).catch((err) => console.error("[roteiros] gravar:", err?.message || err)))
    try {
      const temas = await temasDaConta(db, readUserFilter(req.dataScope)).catch(() => null)
      const gosto = await gostoDaLoja(db, dono, pedido).catch((err) => (console.error("[roteiros] notas:", err?.message || err), null))
      const itens = await gerarRoteiros({ chamar, pedido, temas, gosto, aoMudar: (xs) => gravar({ roteiros: JSON.parse(JSON.stringify(xs)) }) })
      const falhou = itens.every((i) => i.situacao === "erro")
      await gravar({ roteiros: itens, status: falhou ? "erro" : "pronto", erro: falhou ? itens[0].erro : null, custoUsd: itens.reduce((s, i) => s + (i.custoUsd || 0), 0) })
    } catch (err) {
      console.error("[roteiros] geração:", err)
      await gravar({ status: "erro", erro: "Não deu para gerar agora. Tente de novo." })
    }
  })

  return router
}

module.exports = { createRoteirosRouter, pedidoSchema }

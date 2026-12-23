/** Disparo em massa: opções de público, prévia, criação, acompanhamento e descadastros. */

const { z } = require("zod")
const D = require("../lib/disparos")
const R = require("../lib/disparoRegras")
const { disparoLiberado } = require("../lib/disparoAcesso")
const { DIAS_ATRIBUICAO, conversoes } = require("../lib/disparoVendas")
const { prepararMidia, MAX_LEGENDA, LIMITE } = require("../lib/disparoMidia")
const { sugerirVariacoes } = require("../lib/disparoIa")

const POR_PAGINA = 50

const midiaSchema = z.object({
  tipo: z.enum(["image", "video"]),
  mime: z.string().max(120).default(""),
  nome: z.string().max(200).default(""),
  base64: z.string().min(1),
})
const legendaLonga = (mensagens) =>
  mensagens.some((m) => m.length > MAX_LEGENDA) ? `Com foto ou vídeo, cada variação pode ter até ${MAX_LEGENDA.toLocaleString("pt-BR")} caracteres.` : null

function mountDisparoRoutes(router, { prisma, scopeWhere, canMutate }) {
  router.use("/disparos", (req, res, next) =>
    disparoLiberado(req.dataScope?.orgId) ? next() : res.status(403).json({ error: "FORBIDDEN", message: "Disparos ainda não está disponível para a sua empresa." }),
  )

  const rota = (fn) => async (req, res) => {
    try {
      return await fn(req, res)
    } catch (err) {
      console.error("[disparos]", err?.message || err)
      return res.status(500).json({ error: "DISPARO_ERROR", message: "Não foi possível concluir. Tente novamente." })
    }
  }
  const invalido = (res, message) => res.status(400).json({ error: "VALIDATION_ERROR", message })
  const naoAchou = (res) => res.status(404).json({ error: "NOT_FOUND", message: "Disparo não encontrado." })
  const semPermissao = (res) => res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para usar este número." })
  const mensagemDoErro = (error) => {
    const m = error.issues[0]?.message || ""
    return /^(Invalid|Too|Unrecognized)/.test(m) || !m ? "Confira os dados do disparo." : m
  }

  /** Conta que envia: a própria ou, para o dono, qualquer uma da empresa. */
  function remetente(req, res) {
    const userId = String(req.body?.userId || req.query?.userId || req.user.sub)
    if (!req.dataScope?.orgId || !canMutate(req, userId)) {
      semPermissao(res)
      return null
    }
    return { userId, organizationId: req.dataScope.orgId }
  }

  async function buscar(req, res) {
    const d = await prisma.crmDisparo.findFirst({ where: { id: req.params.id, ...scopeWhere(req) } })
    if (!d) return naoAchou(res) && null
    return d
  }

  async function formatar(linhas) {
    const soma = await D.numeros(prisma, linhas.map((d) => d.id))
    const contas = await prisma.user.findMany({ where: { id: { in: [...new Set(linhas.map((d) => d.userId))] } }, select: { id: true, name: true } })
    const nomes = new Map(contas.map((u) => [u.id, u.name]))
    const aquecendo = [...new Set(linhas.filter((d) => d.ritmo.aquecer).map((d) => d.userId))]
    const usados = new Map(await Promise.all(aquecendo.map(async (id) => [id, await D.diasUsados(prisma, id)])))
    return linhas.map(({ travaUserId: _t, organizationId: _o, ...d }) => {
      const n = soma.get(d.id)
      const ativo = ["agendado", "rodando", "pausado"].includes(d.status)
      return {
        ...d,
        remetente: nomes.get(d.userId) || null,
        numeros: n,
        naFila: d.status === "agendado" && d.agendadoPara <= new Date(),
        previsao: ativo && d.status !== "pausado" ? R.preverTermino(d.ritmo, n.pendentes, d.proximoEnvioEm || d.agendadoPara, 0, usados.get(d.userId)) : null,
      }
    })
  }

  router.get("/disparos/opcoes", rota(async (req, res) => {
    const r = remetente(req, res)
    if (!r) return undefined
    const { userId } = r
    const [contas, tags, listas, etapas, quadros] = await Promise.all([
      prisma.user.findMany({
        where: { id: { in: req.dataScope.isOwner ? req.dataScope.userIds : [req.user.sub] } },
        select: { id: true, name: true, whatsappConnection: { select: { connected: true, phone: true } } },
        orderBy: { name: "asc" },
      }),
      prisma.crmTag.findMany({
        where: { userId },
        select: { id: true, name: true, color: true, _count: { select: { contacts: true } } },
        orderBy: { name: "asc" },
      }),
      prisma.importBatch.findMany({
        where: { userId, status: "committed" },
        select: { id: true, fileName: true, tagLote: true, matchedCount: true, createdCount: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
      prisma.crmKanbanStage.findMany({
        where: { userId },
        select: { id: true, name: true, color: true, quadroId: true, _count: { select: { conversations: true } } },
        orderBy: [{ quadroId: "asc" }, { sortOrder: "asc" }],
      }),
      prisma.crmQuadro.findMany({ where: { userId }, select: { id: true, nome: true, arquivado: true, naEquipe: true } }),
    ])
    const quadro = new Map(quadros.map((q) => [q.id, q]))
    return res.json({
      userId,
      contas: contas.map((c) => ({ id: c.id, nome: c.name, conectado: Boolean(c.whatsappConnection?.connected), telefone: c.whatsappConnection?.phone || null })),
      tags: tags.map((t) => ({ id: t.id, nome: t.name, cor: t.color, total: t._count.contacts })),
      listas: listas.map((l) => ({ id: l.id, nome: l.tagLote || l.fileName || "Lista importada", total: l.matchedCount + l.createdCount, criadaEm: l.createdAt })),
      etapas: etapas
        .filter((e) => !e.quadroId || (!quadro.get(e.quadroId)?.arquivado && quadro.get(e.quadroId)?.naEquipe !== false))
        .map((e) => ({ id: e.id, nome: e.name, cor: e.color, quadro: quadro.size > 1 ? quadro.get(e.quadroId)?.nome || null : null, total: e._count.conversations })),
      ritmos: R.RITMOS,
      limites: { destinos: R.MAX_DESTINOS, porDia: R.MAX_POR_DIA, legenda: MAX_LEGENDA, foto: LIMITE.image, video: LIMITE.video },
      aquecimento: R.AQUECIMENTO,
      diasUsados: await D.diasUsados(prisma, userId),
    })
  }))

  router.post("/disparos/previa", rota(async (req, res) => {
    const r = remetente(req, res)
    if (!r) return undefined
    const publico = R.publicoSchema.safeParse(req.body?.publico || {})
    if (!publico.success) return invalido(res, mensagemDoErro(publico.error))
    const erro = await D.validarPublico(prisma, r.userId, publico.data)
    if (erro) return invalido(res, erro)
    const p = await D.resolverPublico(prisma, { ...r, publico: publico.data })
    const resposta = {
      encontrados: p.encontrados,
      total: p.destinos.length,
      semConversa: p.semConversa,
      excluidos: p.excluidos,
    }
    // Só o público no primeiro passo; com mensagem e ritmo, a revisão completa.
    if (!req.body.mensagens) return res.json(resposta)
    const mensagens = R.mensagensSchema.safeParse(req.body.mensagens)
    if (!mensagens.success) return invalido(res, mensagemDoErro(mensagens.error))
    const ritmo = R.ritmoSchema.safeParse(req.body.ritmo || {})
    if (!ritmo.success) return invalido(res, mensagemDoErro(ritmo.error))
    const longa = req.body.comMidia && legendaLonga(mensagens.data)
    if (longa) return invalido(res, longa)
    const diasUsados = await D.diasUsados(prisma, r.userId)
    const quando = new Date(req.body.agendadoPara || Date.now())
    const inicio = quando > new Date() ? quando : new Date()
    return res.json({
      ...resposta,
      risco: R.avaliarRisco({ total: p.destinos.length, semConversa: p.semConversa, mensagens: mensagens.data, ritmo: ritmo.data, diasUsados }),
      comeca: R.proximaJanela(ritmo.data, inicio),
      termina: R.preverTermino(ritmo.data, p.destinos.length, inicio, await D.enviadosHoje(prisma, r.userId), diasUsados),
      amostras: p.destinos.slice(0, Math.max(3, mensagens.data.length)).map((c, i) => ({
        nome: c.name || c.pushName || c.phone,
        texto: R.montarTexto(mensagens.data[i % mensagens.data.length], c),
      })),
    })
  }))

  router.post("/disparos", rota(async (req, res) => {
    const r = remetente(req, res)
    if (!r) return undefined
    const schema = z.object({
      nome: z.string().trim().min(1, "Dê um nome ao disparo.").max(80),
      publico: R.publicoSchema,
      mensagens: R.mensagensSchema,
      ritmo: R.ritmoSchema,
      agendadoPara: z.coerce.date().optional().nullable(),
      midia: midiaSchema.optional().nullable(),
      /** Ao repetir um disparo: usa a foto ou o vídeo dele. */
      midiaDe: z.string().max(60).optional().nullable(),
    })
    const p = schema.safeParse(req.body || {})
    if (!p.success) return invalido(res, mensagemDoErro(p.error))
    const erro = await D.validarPublico(prisma, r.userId, p.data.publico)
    if (erro) return invalido(res, erro)
    let midia = null
    if (p.data.midia) {
      const pronta = await prepararMidia(p.data.midia)
      if (pronta.erro) return invalido(res, pronta.erro)
      midia = pronta.midia
    } else if (p.data.midiaDe) {
      midia = await prisma.crmDisparoMidia.findFirst({ where: { disparo: { id: p.data.midiaDe, ...scopeWhere(req) } }, omit: { disparoId: true } })
      if (!midia) return invalido(res, "A foto ou o vídeo do disparo anterior não existe mais. Escolha de novo.")
    }
    const longa = midia && legendaLonga(p.data.mensagens)
    if (longa) return invalido(res, longa)
    const { disparo, erro: falha } = await D.criarDisparo(prisma, { ...p.data, ...r, midia, criadoPorId: req.user.sub })
    if (falha) return invalido(res, falha)
    return res.status(201).json({ disparo: (await formatar([disparo]))[0] })
  }))

  router.post("/disparos/variacoes", rota(async (req, res) => {
    const r = remetente(req, res)
    if (!r) return undefined
    const p = z
      .object({ texto: R.mensagemSchema, quantas: z.number().int().min(1).max(5).default(3), existentes: z.array(z.string().max(2000)).max(10).default([]) })
      .safeParse(req.body || {})
    if (!p.success) return invalido(res, mensagemDoErro(p.error))
    const { variacoes, erro } = await sugerirVariacoes(prisma, { ...r, ...p.data })
    if (erro) return res.status(409).json({ error: "IA", message: erro })
    return res.json({ variacoes })
  }))

  router.get("/disparos", rota(async (req, res) => {
    const linhas = await prisma.crmDisparo.findMany({ where: scopeWhere(req), orderBy: { createdAt: "desc" }, take: 100 })
    const disparos = await formatar(linhas)
    const mes = Date.now() - 30 * 24 * 3600_000
    const resumo = { enviados: 0, entregues: 0, respostas: 0, saidas: 0, vendas: 0, receita: 0, orcamentos: 0 }
    for (const d of disparos) {
      if (new Date(d.createdAt).getTime() < mes) continue
      for (const k of Object.keys(resumo)) resumo[k] += d.numeros[k]
    }
    return res.json({ disparos, resumo })
  }))

  // ——— Descadastros (antes de /:id) ———
  router.get("/disparos/descadastros", rota(async (req, res) => {
    const linhas = await prisma.crmDisparoDescadastro.findMany({
      where: { organizationId: req.dataScope?.orgId || "-", ...scopeWhere(req) },
      orderBy: { createdAt: "desc" },
      take: 500,
    })
    return res.json({ descadastros: linhas.map((l) => ({ id: l.id, nome: l.nome, telefone: /@lid$/.test(l.chave) ? null : l.chave, origem: l.origem, em: l.createdAt })) })
  }))

  router.post("/disparos/descadastros", rota(async (req, res) => {
    const r = remetente(req, res)
    if (!r) return undefined
    const chave = D.canonical(req.body?.telefone)
    if (!chave) return invalido(res, "Informe o telefone com DDD.")
    await D.descadastrar(prisma, { ...r, chave, origem: "manual" })
    return res.status(201).json({ ok: true })
  }))

  router.delete("/disparos/descadastros/:id", rota(async (req, res) => {
    const l = await prisma.crmDisparoDescadastro.findFirst({
      where: { id: req.params.id, organizationId: req.dataScope?.orgId || "-", ...scopeWhere(req) },
    })
    if (!l) return res.status(404).json({ error: "NOT_FOUND", message: "Registro não encontrado." })
    await prisma.crmDisparoDescadastro.delete({ where: { id: l.id } })
    return res.json({ ok: true })
  }))

  router.get("/disparos/:id", rota(async (req, res) => {
    const d = await buscar(req, res)
    if (!d) return undefined
    const [[disparo], variantes] = await Promise.all([formatar([d]), D.numeros(prisma, [d.id], { porVariante: true })])
    return res.json({ disparo, variantes: variantes.map(({ disparoId: _d, ...v }) => v), diasAtribuicao: DIAS_ATRIBUICAO })
  }))

  router.get("/disparos/:id/midia", rota(async (req, res) => {
    const d = await buscar(req, res)
    if (!d) return undefined
    const m = await prisma.crmDisparoMidia.findUnique({ where: { disparoId: d.id } })
    if (!m) return naoAchou(res)
    res.set({ "Content-Type": m.mime, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" })
    return res.send(Buffer.from(m.dados))
  }))

  router.get("/disparos/:id/destinos", rota(async (req, res) => {
    const d = await buscar(req, res)
    if (!d) return undefined
    const ganhos = new Map((await conversoes(prisma, [d.id])).map((g) => [g.id, g]))
    const com = (campo) => ({ id: { in: [...ganhos.values()].filter((g) => g[campo]).map((g) => g.id) } })
    const filtros = {
      compraram: com("vendas"),
      orcaram: com("orcamentos"),
      pendentes: { status: { in: ["pendente", "enviando"] } },
      enviados: { status: "enviado" },
      responderam: { respondidoEm: { not: null } },
      sem_resposta: { status: "enviado", respondidoEm: null },
      sairam: { saiuEm: { not: null } },
      falhas: { status: "falhou" },
      pulados: { status: "pulado" },
    }
    const where = { disparoId: d.id, ...(filtros[req.query.filtro] || {}) }
    const page = Math.min(1000, Math.max(1, parseInt(req.query.page, 10) || 1))
    const [total, linhas] = await Promise.all([
      prisma.crmDisparoDestino.count({ where }),
      prisma.crmDisparoDestino.findMany({
        where,
        orderBy: [{ enviadoEm: { sort: "desc", nulls: "last" } }, { ordem: "asc" }],
        skip: (page - 1) * POR_PAGINA,
        take: POR_PAGINA,
        omit: { organizationId: true, userId: true, chave: true, updatedAt: true },
      }),
    ])
    const ids = linhas.map((l) => l.providerMessageId).filter(Boolean)
    const msgs = ids.length
      ? await prisma.crmMessage.findMany({ where: { userId: d.userId, messageId: { in: ids } }, select: { messageId: true, status: true } })
      : []
    const status = new Map(msgs.map((m) => [m.messageId, m.status]))
    return res.json({
      destinos: linhas.map(({ providerMessageId, ...l }) => ({ ...l, entrega: status.get(providerMessageId) || null, vendas: ganhos.get(l.id)?.vendas || 0, receita: ganhos.get(l.id)?.receita || 0, orcou: Boolean(ganhos.get(l.id)?.orcamentos) })),
      total,
      page,
      pages: Math.max(1, Math.ceil(total / POR_PAGINA)),
    })
  }))

  const ACOES = {
    pausar: { de: ["rodando", "agendado"], data: () => ({ status: "pausado", travaUserId: null, proximoEnvioEm: null, motivoPausa: "Pausado por você." }) },
    // Volta para a fila: o motor inicia quando o número estiver livre.
    retomar: {
      de: ["pausado"],
      data: (d) => ({ status: "agendado", motivoPausa: null, falhasSeguidas: 0, enviadosNoBloco: 0, retomadoEm: new Date(), agendadoPara: d.agendadoPara > new Date() ? d.agendadoPara : new Date() }),
    },
    cancelar: { de: ["rodando", "agendado", "pausado"], data: () => ({ status: "cancelado", travaUserId: null, proximoEnvioEm: null, concluidoEm: new Date() }) },
  }
  router.post("/disparos/:id/:acao", rota(async (req, res) => {
    const acao = Object.hasOwn(ACOES, req.params.acao) ? ACOES[req.params.acao] : null
    if (!acao) return naoAchou(res)
    const d = await buscar(req, res)
    if (!d) return undefined
    if (!canMutate(req, d.userId)) return semPermissao(res)
    const { count } = await prisma.crmDisparo.updateMany({ where: { id: d.id, status: { in: acao.de } }, data: acao.data(d) })
    if (!count) return res.status(409).json({ error: "ESTADO", message: "O disparo mudou de situação. Atualize a página." })
    return res.json({ disparo: (await formatar([await prisma.crmDisparo.findUnique({ where: { id: d.id } })]))[0] })
  }))
}

module.exports = { mountDisparoRoutes }

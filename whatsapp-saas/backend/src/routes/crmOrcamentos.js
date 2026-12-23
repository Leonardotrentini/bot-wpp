/**
 * Orçamentos em PDF. O envio usa a rota normal da conversa (/conversations/:id/send);
 * aqui ficam cadastro, PDF e o registro do valor no lead quando o orçamento é enviado.
 */

const { STATUS, orcamentoSchema, configSchema, calcularTotais, reprocessarImagem } = require("../lib/orcamento")
const { gerarOrcamentoPdf, nomeArquivo } = require("../lib/orcamentoPdf")
const { buscarContatos } = require("../lib/orcamentoContatos")
const { phoneDigitsFromValue } = require("../lib/participantIdentity")
const { saveContactQuote } = require("../lib/crmContactActivity")

const DIA = 24 * 60 * 60 * 1000
const POR_PAGINA = 30

const CONFIG_PADRAO = {
  empresaNome: null, documento: null, telefone: null, email: null, endereco: null, logo: null,
  cor: "#1d4836", validadeDias: 7, pagamentoPadrao: null, observacaoPadrao: null,
}

const COM_CONVERSA = { contact: { select: { name: true, pushName: true, phone: true, remoteJid: true, conversation: { select: { id: true } } } } }

function formatar({ contact, organizationId: _org, ...row }) {
  return {
    ...row,
    conversationId: contact?.conversation?.id || null,
    // Destino real do envio; clienteNome/clienteTelefone são só o texto impresso no PDF.
    contatoNome: contact ? contact.name || contact.pushName || null : null,
    contatoTelefone: contact ? contact.phone || phoneDigitsFromValue(contact.remoteJid) || null : null,
    validadeDias: Math.max(1, Math.round((new Date(row.validoAte) - new Date(row.emitidoEm)) / DIA)),
  }
}

/**
 * Marca como enviado e põe valor, tag "Orçamento", histórico e evento da Meta no lead.
 * Chamado pela rota de envio da conversa só depois que o WhatsApp confirma.
 */
async function registrarEnvio({ prisma, io, orcamento, actor }) {
  const row = await prisma.crmOrcamento.update({
    where: { id: orcamento.id },
    data: { status: "enviado", enviadoEm: new Date() },
    include: COM_CONVERSA,
  })
  let r = {}
  if (orcamento.contactId) {
    r = await saveContactQuote(prisma, io, {
      userId: orcamento.userId,
      contactId: orcamento.contactId,
      amount: orcamento.total / 100,
      ...actor,
    }).catch((err) => {
      console.warn("[orcamentos] valor no lead:", err?.message || err)
      return {}
    })
  }
  return { orcamento: formatar(row), contact: r.contact || null, tracking: r.tracking || null }
}

function mountOrcamentoRoutes(router, { prisma, io, scopeWhere, canMutate, findScopedContact, resolveActorProfile }) {
  const rota = (fn) => async (req, res) => {
    try {
      return await fn(req, res)
    } catch (err) {
      if (err?.code === "IMAGEM") return res.status(400).json({ error: "VALIDATION_ERROR", message: err.message })
      console.error("[orcamentos]", err?.message || err)
      return res.status(500).json({ error: "ORCAMENTO_ERROR", message: "Não foi possível concluir. Tente novamente." })
    }
  }
  const invalido = (res, message) => res.status(400).json({ error: "VALIDATION_ERROR", message })
  const validar = (schema, body) => {
    const p = schema.safeParse(body || {})
    if (p.success) return { data: p.data }
    const m = p.error.issues[0]?.message || ""
    return { erro: /^(Invalid|Too)/.test(m) || !m ? "Confira os dados do orçamento." : m }
  }

  async function lerConfig(orgId) {
    const row = orgId ? await prisma.crmOrcamentoConfig.findUnique({ where: { organizationId: orgId } }) : null
    return Object.fromEntries(Object.keys(CONFIG_PADRAO).map((k) => [k, row ? row[k] : CONFIG_PADRAO[k]]))
  }

  const buscar = (req) =>
    prisma.crmOrcamento.findFirst({ where: { id: req.params.id, ...scopeWhere(req) }, include: COM_CONVERSA })

  /** Orçamento do escopo que a pessoa pode alterar; já responde o erro. */
  async function buscarParaAlterar(req, res) {
    const row = await buscar(req)
    if (!row) {
      res.status(404).json({ error: "NOT_FOUND", message: "Orçamento não encontrado." })
      return null
    }
    if (!canMutate(req, row.userId)) {
      res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para alterar este orçamento." })
      return null
    }
    return row
  }

  /** Valida o corpo e monta os campos do banco. */
  async function montar(req, res, donoPadrao = req.user.sub) {
    const { data: d, erro } = validar(orcamentoSchema, req.body)
    if (erro) return invalido(res, erro) && null
    const totais = calcularTotais(d)
    if (totais.error) return invalido(res, totais.error) && null
    let userId = donoPadrao
    if (d.contactId) {
      const contato = await findScopedContact(req, d.contactId)
      if (!contato) {
        res.status(404).json({ error: "NOT_FOUND", message: "Contato não encontrado." })
        return null
      }
      if (!canMutate(req, contato.userId)) {
        res.status(403).json({ error: "FORBIDDEN", message: "Sem permissão para criar orçamento neste lead." })
        return null
      }
      userId = contato.userId
    }
    const itens = []
    for (const item of d.itens) {
      itens.push({ ...item, foto: await reprocessarImagem(item.foto, { max: 360, formato: "jpeg" }) })
    }
    const { validadeDias, contactId, itens: _itens, ...campos } = d
    const emitidoEm = new Date()
    return {
      ...campos,
      ...totais,
      itens,
      userId,
      contactId: contactId || null,
      emitidoEm,
      validoAte: new Date(emitidoEm.getTime() + validadeDias * DIA),
    }
  }

  // ——— Dados da empresa (antes de /:id) ———
  router.get("/orcamentos/config", rota(async (req, res) => {
    const config = await lerConfig(req.dataScope?.orgId)
    if (!config.empresaNome) config.empresaNome = req.dataScope?.organization?.name || null
    return res.json({ config, podeEditar: Boolean(req.dataScope?.isOwner) })
  }))

  router.put("/orcamentos/config", rota(async (req, res) => {
    const organizationId = req.dataScope?.orgId
    if (!req.dataScope?.isOwner || !organizationId) {
      return res.status(403).json({ error: "FORBIDDEN", message: "Só o dono da empresa altera os dados do orçamento." })
    }
    const { data, erro } = validar(configSchema, req.body)
    if (erro) return invalido(res, erro)
    data.logo = await reprocessarImagem(data.logo, { max: 700, formato: "png" })
    await prisma.crmOrcamentoConfig.upsert({
      where: { organizationId },
      create: { organizationId, ...data },
      update: data,
    })
    return res.json({ config: await lerConfig(organizationId), podeEditar: true })
  }))

  // ——— Clientes do CRM ———
  router.get("/orcamentos/contatos", rota(async (req, res) => {
    const contatos = await buscarContatos(prisma, {
      userIds: req.dataScope?.userIds || [],
      q: String(req.query.q || ""),
      id: req.query.id ? String(req.query.id) : null,
    })
    return res.json({ contatos })
  }))

  // ——— Orçamentos ———
  router.get("/orcamentos", rota(async (req, res) => {
    const where = scopeWhere(req)
    const { q, status, contactId } = req.query
    if (STATUS.includes(status)) where.status = status
    if (contactId) where.contactId = String(contactId)
    const termo = String(q || "").trim().slice(0, 100)
    if (termo) {
      where.OR = [
        { clienteNome: { contains: termo, mode: "insensitive" } },
        { clienteTelefone: { contains: termo } },
      ]
      const numero = Number(termo.replace(/^#/, ""))
      if (Number.isInteger(numero) && numero > 0 && numero < 2 ** 31) where.OR.push({ numero })
    }
    const page = Math.min(10_000, Math.max(1, parseInt(req.query.page, 10) || 1))
    const [total, rows] = await Promise.all([
      prisma.crmOrcamento.count({ where }),
      prisma.crmOrcamento.findMany({
        where,
        omit: { itens: true },
        include: COM_CONVERSA,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * POR_PAGINA,
        take: POR_PAGINA,
      }),
    ])
    return res.json({ orcamentos: rows.map(formatar), total, page, pages: Math.max(1, Math.ceil(total / POR_PAGINA)) })
  }))

  router.get("/orcamentos/:id", rota(async (req, res) => {
    const row = await buscar(req)
    if (!row) return res.status(404).json({ error: "NOT_FOUND", message: "Orçamento não encontrado." })
    return res.json({ orcamento: formatar(row) })
  }))

  router.get("/orcamentos/:id/pdf", rota(async (req, res) => {
    const row = await buscar(req)
    if (!row) return res.status(404).json({ error: "NOT_FOUND", message: "Orçamento não encontrado." })
    const config = await lerConfig(req.dataScope?.orgId)
    if (!config.empresaNome) config.empresaNome = req.dataScope?.organization?.name || null
    const pdf = await gerarOrcamentoPdf(row, config)
    res.set("Content-Disposition", `inline; filename="${nomeArquivo(row)}"`)
    res.set("Cache-Control", "no-store")
    return res.type("application/pdf").send(pdf)
  }))

  router.post("/orcamentos", rota(async (req, res) => {
    const organizationId = req.dataScope?.orgId
    if (!organizationId) return res.status(403).json({ error: "FORBIDDEN", message: "Conta sem empresa vinculada." })
    const campos = await montar(req, res)
    if (!campos) return undefined
    const { actorName } = await resolveActorProfile(req)
    // Fora da transação: criar a linha em paralelo não pode invalidar a numeração.
    await prisma.crmOrcamentoConfig.createMany({ data: [{ organizationId }], skipDuplicates: true })
    const row = await prisma.$transaction(async (tx) => {
      const { ultimoNumero } = await tx.crmOrcamentoConfig.update({
        where: { organizationId },
        data: { ultimoNumero: { increment: 1 } },
        select: { ultimoNumero: true },
      })
      return tx.crmOrcamento.create({
        data: { ...campos, organizationId, numero: ultimoNumero, criadoPorId: req.user.sub, vendedorNome: actorName },
        include: COM_CONVERSA,
      })
    })
    return res.status(201).json({ orcamento: formatar(row) })
  }))

  router.put("/orcamentos/:id", rota(async (req, res) => {
    const atual = await buscarParaAlterar(req, res)
    if (!atual) return undefined
    const campos = await montar(req, res, atual.userId)
    if (!campos) return undefined
    // Mudou depois de enviado: volta a rascunho, porque o cliente tem a versão antiga.
    const row = await prisma.crmOrcamento.update({
      where: { id: atual.id },
      data: { ...campos, status: "rascunho", enviadoEm: null },
      include: COM_CONVERSA,
    })
    return res.json({ orcamento: formatar(row) })
  }))

  router.post("/orcamentos/:id/status", rota(async (req, res) => {
    const status = String(req.body?.status || "")
    if (!STATUS.includes(status)) return invalido(res, "Status inválido.")
    const atual = await buscarParaAlterar(req, res)
    if (!atual) return undefined
    if (status === "enviado") {
      return res.json(await registrarEnvio({ prisma, io, orcamento: atual, actor: await resolveActorProfile(req) }))
    }
    const row = await prisma.crmOrcamento.update({
      where: { id: atual.id },
      data: { status },
      include: COM_CONVERSA,
    })
    return res.json({ orcamento: formatar(row), contact: null, tracking: null })
  }))

  router.delete("/orcamentos/:id", rota(async (req, res) => {
    const atual = await buscarParaAlterar(req, res)
    if (!atual) return undefined
    await prisma.crmOrcamento.delete({ where: { id: atual.id } })
    return res.json({ ok: true })
  }))
}

module.exports = { mountOrcamentoRoutes, registrarEnvio }

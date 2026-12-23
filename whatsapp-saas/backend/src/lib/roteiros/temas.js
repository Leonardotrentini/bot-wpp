/**
 * O que os clientes desta conta mais perguntam, contado por assunto.
 * Só a contagem sai daqui: nenhum texto, nome ou telefone de cliente vai para a IA.
 */
const TEMAS = [
  ["preco", "preço", /\b(preco|valor|quanto (custa|e|ta|fica|sai)|tabela)\b/],
  ["minimo", "pedido mínimo", /\b(minimo|minima|quantas pecas|a partir de quant)/],
  ["tamanho", "tamanho e grade", /\b(tamanho|tamanhos|grade|numeracao|plus|veste|medida|medidas|g1|g2|gg|xg)\b/],
  ["frete", "frete e entrega", /\b(frete|entrega|entregam|envia|enviam|correio|correios|transportadora|excursao|prazo|chega em)\b/],
  ["catalogo", "catálogo e fotos", /\b(catalogo|foto|fotos|modelos|site|video|videos)\b/],
  ["tecido", "tecido e qualidade", /\b(tecido|malha|algodao|poliester|suplex|gramatura|transparente|qualidade|encolhe|desbota|bolinha)\b/],
  ["cor", "cores e estampas", /\b(cor|cores|estampa|estampas|preto|branco)\b/],
  ["pagamento", "forma de pagamento", /\b(pix|cartao|boleto|parcela|parcelar|pagamento|sinal)\b/],
  ["local", "onde fica a loja", /\b(onde fica|endereco|loja fisica|localizacao|qual cidade|sao de onde)\b/],
  ["confianca", "se é de confiança", /\b(golpe|confiavel|confianca|cnpj|nota fiscal|e seguro)\b/],
  ["estoque", "pronta entrega", /\b(tem estoque|pronta entrega|disponivel|tem ainda|acabou)\b/],
]
const limpo = (s) => String(s || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

/** Conta conversas (não mensagens), para uma pessoa insistente não pesar mais. */
function contarTemas(mensagens) {
  const conversas = new Map()
  for (const m of mensagens) {
    const set = conversas.get(m.conversationId) || new Set()
    const t = limpo(m.body)
    for (const [id, , re] of TEMAS) if (re.test(t)) set.add(id)
    conversas.set(m.conversationId, set)
  }
  const total = conversas.size
  const temas = TEMAS.map(([id, nome]) => ({ id, nome, conversas: [...conversas.values()].filter((s) => s.has(id)).length }))
    .filter((t) => t.conversas > 0)
    .sort((a, b) => b.conversas - a.conversas)
  return { total, temas }
}

async function temasDaConta(prisma, donos, { dias = 30, limite = 4000 } = {}) {
  const mensagens = await prisma.crmMessage.findMany({
    where: { ...donos, fromMe: false, timestamp: { gte: new Date(Date.now() - dias * 86_400_000) }, body: { not: "" } },
    select: { conversationId: true, body: true },
    orderBy: { timestamp: "desc" },
    take: limite,
  })
  return { dias, ...contarTemas(mensagens) }
}

module.exports = { TEMAS, contarTemas, temasDaConta }

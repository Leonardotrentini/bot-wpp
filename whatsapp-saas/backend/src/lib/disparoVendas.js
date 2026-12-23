/**
 * Compras e orçamentos dos contatos, lidos do histórico do CRM. Vale para o orçamento registrado à mão
 * e para o orçamento em PDF: os dois passam por saveContactQuote.
 */

const { Prisma } = require("@prisma/client")

const DIA = 24 * 3600_000
/** Venda ou orçamento até 7 dias depois do envio conta para o disparo. */
const DIAS_ATRIBUICAO = 7

/** Data do último orçamento, em UTC. Texto fora do formato vira nulo em vez de quebrar a consulta. */
const ORCADO_EM = Prisma.sql`CASE WHEN c."customFields"->'quote'->>'savedAt' ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$'
  THEN (c."customFields"->'quote'->>'savedAt')::timestamptz AT TIME ZONE 'UTC' END`

/** @returns Map contactId -> { compra: Date|null, orcamento: Date|null } */
async function comprasEOrcamentos(prisma, { userId, contactIds = null }) {
  const linhas = await prisma.$queryRaw`
    SELECT c."id", MAX(a."createdAt") FILTER (WHERE a."type" = 'purchase_confirmed') AS compra,
      COALESCE(${ORCADO_EM}, MAX(a."createdAt") FILTER (WHERE a."type" = 'quote_saved')) AS orcamento
    FROM "CrmContact" c
    JOIN "CrmContactActivity" a ON a."contactId" = c."id" AND a."type" IN ('purchase_confirmed', 'quote_saved')
    WHERE c."userId" = ${userId} ${contactIds ? Prisma.sql`AND c."id" = ANY(${contactIds})` : Prisma.empty}
    GROUP BY c."id"`
  return new Map(linhas.map((l) => [l.id, l]))
}

const temFiltro = (p) => (p.compra || "todos") !== "todos" || (p.orcamento || "todos") !== "todos"

function passaNoFiltro(publico, dados, agora = Date.now()) {
  const compra = dados?.compra ? +new Date(dados.compra) : null
  const orcamento = dados?.orcamento ? +new Date(dados.orcamento) : null
  const corte = agora - (publico.diasCompra || 60) * DIA
  if (publico.compra === "nunca" && compra) return false
  if (publico.compra === "recente" && !(compra >= corte && compra)) return false
  if (publico.compra === "sumiu" && !(compra && compra < corte)) return false
  if (publico.orcamento === "aberto" && !(orcamento && !(compra >= orcamento))) return false
  return true
}

/**
 * Vendas e orçamentos por destino. Cada um conta só para o último disparo recebido antes dele,
 * então a mesma venda nunca aparece em dois disparos.
 */
async function conversoes(prisma, disparoIds) {
  if (!disparoIds.length) return []
  return prisma.$queryRaw`
    WITH alvo AS (SELECT DISTINCT "contactId" AS id FROM "CrmDisparoDestino" WHERE "disparoId" = ANY(${disparoIds}) AND status = 'enviado' AND "contactId" IS NOT NULL),
    evento AS (
      SELECT a."contactId", a."createdAt" AS em, true AS venda,
        CASE WHEN jsonb_typeof(a."payload"->'amount') = 'number' THEN (a."payload"->>'amount')::float8 ELSE 0 END AS valor
      FROM "CrmContactActivity" a JOIN alvo ON alvo.id = a."contactId" WHERE a."type" = 'purchase_confirmed'
      UNION ALL
      SELECT o.id, o.em, false, 0 FROM (SELECT c."id", ${ORCADO_EM} AS em FROM "CrmContact" c JOIN alvo ON alvo.id = c."id") o WHERE o.em IS NOT NULL
    )
    SELECT u."id", u."disparoId", u."variante",
      COUNT(*) FILTER (WHERE e.venda)::int AS vendas,
      COALESCE(SUM(e.valor), 0)::float8 AS receita,
      COUNT(*) FILTER (WHERE NOT e.venda)::int AS orcamentos
    FROM evento e
    JOIN LATERAL (
      SELECT d."id", d."disparoId", d."variante" FROM "CrmDisparoDestino" d
      WHERE d."contactId" = e."contactId" AND d.status = 'enviado'
        AND d."enviadoEm" <= e.em AND d."enviadoEm" > e.em - make_interval(days => ${DIAS_ATRIBUICAO}::int)
        AND NOT EXISTS (SELECT 1 FROM "CrmMessage" m WHERE m."userId" = d."userId" AND m."messageId" = d."providerMessageId" AND m.status = 'failed')
      ORDER BY d."enviadoEm" DESC LIMIT 1
    ) u ON true
    WHERE u."disparoId" = ANY(${disparoIds})
    GROUP BY 1, 2, 3`
}

module.exports = { DIAS_ATRIBUICAO, comprasEOrcamentos, temFiltro, passaNoFiltro, conversoes }

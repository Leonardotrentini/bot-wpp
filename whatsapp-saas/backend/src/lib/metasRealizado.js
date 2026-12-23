/**
 * Realizado do mês por vendedor e por dia (America/Sao_Paulo).
 * O crédito é sempre da conta dona do lead (userId), mesmo quando o dono da empresa registra por ela.
 */
const { Prisma } = require("@prisma/client")
const { prisma } = require("./prisma")
const { fetchMetaAdsDailySpend, formatAdsFields } = require("./metaAds")
const { QUALIFIED_TAG_NAME } = require("./crmDefaults")
const { diasNoMes, semanasDoMes } = require("./metasCalculo")

const CAMPOS = ["leads", "qualificados", "orcamentos", "vendas", "vendasNovas", "vendasRecorrentes", "faturamento", "faturamentoNovo", "faturamentoRecorrente"]

function vazio() {
  return Object.fromEntries(CAMPOS.map((c) => [c, 0]))
}

function intervaloDoMes(mes) {
  return {
    inicio: new Date(`${mes}-01T00:00:00.000-03:00`),
    fim: new Date(`${mes}-${diasNoMes(mes)}T23:59:59.999-03:00`),
  }
}

const diaSp = (coluna) => Prisma.sql`to_char(${coluna} AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD')`

/** As colunas guardam UTC sem fuso: comparar assim independe do fuso da sessão do banco. */
const utc = (data) => Prisma.sql`CAST(${data.toISOString().slice(0, -1)} AS timestamp)`

async function vendasPorDia(ids, inicio, fim) {
  if (!ids.length) return []
  const valor = Prisma.sql`CASE WHEN jsonb_typeof(a.payload->'amount') = 'number' THEN round((a.payload->>'amount')::numeric * 100) ELSE 0 END`
  const linhas = await prisma.$queryRaw`
    SELECT a."userId", ${diaSp(Prisma.sql`a."createdAt"`)} AS dia,
      COUNT(*)::int AS vendas,
      COUNT(*) FILTER (WHERE a.payload->>'customerType' = 'new')::int AS "vendasNovas",
      COUNT(*) FILTER (WHERE a.payload->>'customerType' = 'returning')::int AS "vendasRecorrentes",
      SUM(${valor})::float8 AS faturamento,
      COALESCE(SUM(${valor}) FILTER (WHERE a.payload->>'customerType' = 'new'), 0)::float8 AS "faturamentoNovo",
      COALESCE(SUM(${valor}) FILTER (WHERE a.payload->>'customerType' = 'returning'), 0)::float8 AS "faturamentoRecorrente"
    FROM "CrmContactActivity" a
    WHERE a."userId" IN (${Prisma.join(ids)}) AND a.type = 'purchase_confirmed'
      AND a."createdAt" >= ${utc(inicio)} AND a."createdAt" <= ${utc(fim)}
    GROUP BY 1, 2`
  return linhas
}

async function orcamentosPorDia(ids, inicio, fim) {
  return prisma.$queryRaw`
    SELECT a."userId", ${diaSp(Prisma.sql`a."createdAt"`)} AS dia, COUNT(DISTINCT a."contactId")::int AS orcamentos
    FROM "CrmContactActivity" a
    WHERE a."userId" IN (${Prisma.join(ids)}) AND a.type = 'quote_saved'
      AND a."createdAt" >= ${utc(inicio)} AND a."createdAt" <= ${utc(fim)}
    GROUP BY 1, 2`
}

/**
 * Qualificado = contato com a tag QUALIFICADO (ou já contado no funil da Meta).
 * Vale a data mais antiga: reatribuir o lead recria a tag e não pode contar de novo.
 */
async function qualificadosPorDia(ids, inicio, fim) {
  return prisma.$queryRaw`
    WITH q AS (
      SELECT c.id, c."userId", LEAST(
        c."qualifiedEventSentAt",
        (SELECT MIN(ct."createdAt") FROM "CrmContactTag" ct JOIN "CrmTag" t ON t.id = ct."tagId"
          WHERE ct."contactId" = c.id AND upper(btrim(t.name)) = ${QUALIFIED_TAG_NAME}),
        (SELECT MIN(a."createdAt") FROM "CrmContactActivity" a
          WHERE a."contactId" = c.id AND a.type = 'tag_added' AND upper(btrim(a.payload->>'tagName')) = ${QUALIFIED_TAG_NAME})
      ) AS quando
      FROM "CrmContact" c
      WHERE c."userId" IN (${Prisma.join(ids)}) AND c.archived = false
        AND ((c."qualifiedEventSentAt" >= ${utc(inicio)} AND c."qualifiedEventSentAt" <= ${utc(fim)})
          OR c.id IN (SELECT ct."contactId" FROM "CrmContactTag" ct JOIN "CrmTag" t ON t.id = ct."tagId"
            WHERE t."userId" IN (${Prisma.join(ids)}) AND upper(btrim(t.name)) = ${QUALIFIED_TAG_NAME}
              AND ct."createdAt" >= ${utc(inicio)}))
    )
    SELECT "userId", ${diaSp(Prisma.sql`quando`)} AS dia, COUNT(*)::int AS qualificados
    FROM q WHERE quando >= ${utc(inicio)} AND quando <= ${utc(fim)} GROUP BY 1, 2`
}

/** Lead = conversa cuja 1ª mensagem recebida cai no período (mesma regra da Visão geral). */
async function leadsPorDia(ids, inicio, fim) {
  return prisma.$queryRaw`
    WITH p AS (
      SELECT cv.id, cv."userId", MIN(m.timestamp) AS quando
      FROM "CrmMessage" m
      JOIN "CrmConversation" cv ON cv.id = m."conversationId"
      JOIN "CrmContact" c ON c.id = cv."contactId" AND c.archived = false
      WHERE m."userId" IN (${Prisma.join(ids)}) AND m."fromMe" = false
        AND m.timestamp >= ${utc(inicio)} AND m.timestamp <= ${utc(fim)}
      GROUP BY cv.id, cv."userId"
    )
    SELECT "userId", ${diaSp(Prisma.sql`quando`)} AS dia, COUNT(*)::int AS leads
    FROM p
    WHERE NOT EXISTS (
      SELECT 1 FROM "CrmMessage" x
      WHERE x."conversationId" = p.id AND x."fromMe" = false AND x.timestamp < ${utc(inicio)}
    )
    GROUP BY 1, 2`
}

/** Memória curta: várias abas da equipe abrem a mesma tela ao mesmo tempo. */
const cache = new Map()
function comCache(chave, ttlMs, carregar) {
  const agora = Date.now()
  const achado = cache.get(chave)
  if (achado && agora - achado.em < ttlMs) return achado.promessa
  for (const [k, v] of cache) if (agora - v.em > 600_000) cache.delete(k)
  const promessa = carregar()
  cache.set(chave, { em: agora, promessa })
  promessa.catch(() => cache.delete(chave))
  return promessa
}

function limparCache(orgId) {
  for (const k of cache.keys()) if (k.startsWith(`real|${orgId}|`)) cache.delete(k)
}

/** Linhas { userId, dia, ...campos }. */
async function carregarRealizado(orgId, ids, inicio, fim) {
  if (!ids.length) return []
  return comCache(`real|${orgId}|${inicio.getTime()}|${fim.getTime()}|${[...ids].sort().join(",")}`, 30_000, async () => {
    const partes = await Promise.all([
      vendasPorDia(ids, inicio, fim),
      orcamentosPorDia(ids, inicio, fim),
      qualificadosPorDia(ids, inicio, fim),
      leadsPorDia(ids, inicio, fim),
    ])
    return partes.flat()
  })
}

function somar(linhas, filtro = () => true) {
  const total = vazio()
  for (const l of linhas) {
    if (!filtro(l)) continue
    for (const c of CAMPOS) total[c] += Number(l[c] || 0)
  }
  return total
}

function somarPorSemana(linhas, mes) {
  return semanasDoMes(mes).map((s) => somar(linhas, (l) => l.dia >= s.inicio && l.dia <= s.fim))
}

/** Gasto diário da Meta Ads da empresa (conta do dono). Falha não derruba a tela. */
async function carregarGasto(orgId, inicioDia, fimDia) {
  const integracao = await prisma.metaIntegration.findFirst({
    where: { adsEnabled: true, user: { organizationMember: { organizationId: orgId, role: "OWNER" } } },
  })
  if (!integracao || !formatAdsFields(integracao).adsConnected) return { conectado: false, dias: [] }
  try {
    const dias = await comCache(`gasto|${orgId}|${inicioDia}|${fimDia}`, 600_000, () =>
      fetchMetaAdsDailySpend(integracao, { since: inicioDia, until: fimDia }),
    )
    return { conectado: true, dias }
  } catch (err) {
    console.warn("[metas] gasto Meta Ads:", err?.message || err)
    return { conectado: true, dias: [], erro: "Não consegui ler o gasto na Meta Ads agora." }
  }
}

/** Só o que vale ponto (vendas, orçamentos e qualificados), sem contar mensagens. */
async function carregarPontuaveis(orgId, ids, inicio, fim) {
  if (!ids.length) return []
  return comCache(`real|${orgId}|pontos|${inicio.getTime()}|${fim.getTime()}|${[...ids].sort().join(",")}`, 30_000, async () =>
    (await Promise.all([vendasPorDia(ids, inicio, fim), orcamentosPorDia(ids, inicio, fim), qualificadosPorDia(ids, inicio, fim)])).flat(),
  )
}

module.exports = {
  CAMPOS,
  utc,
  intervaloDoMes,
  vendasPorDia,
  carregarRealizado,
  carregarPontuaveis,
  carregarGasto,
  somar,
  somarPorSemana,
  limparCache,
}

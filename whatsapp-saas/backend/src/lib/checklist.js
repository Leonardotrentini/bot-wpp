/**
 * Checklist diário: às 7h (America/Sao_Paulo) varre o CRM de cada pessoa e monta a lista do dia.
 * Nas empresas de atacado a IA lê as conversas antes (checklistIa.js). Nada é escrito para o lead.
 * A tarefa fecha sozinha quando uma PESSOA responde ao lead; robô, fluxo e disparo não contam.
 */
const { Prisma } = require("@prisma/client")
const { prisma } = require("./prisma")
const { dayKeyInSp, hourInSp } = require("./messageMetrics")
const { intervaloDoMes, carregarPontuaveis, utc } = require("./metasRealizado")
const { comprasEOrcamentos } = require("./disparoVendas")
const { chaveDoContato } = require("./disparoRegras")
const { isInternalNotifyPhone } = require("./internalNotify")
const { avisarChecklist } = require("./gamificacao")
const { empresasLiberadas } = require("./checklistAcesso")
const { analisar, emParalelo } = require("./checklistIa")
const R = require("./checklistRegras")

const DIA = 86_400_000
const HORA_LISTA = 7
/** Servidor voltou tarde: a lista sai, mas sem notificação fora de hora. */
const AVISO_ATE = 10
/** Vendedores analisados ao mesmo tempo. */
const LISTAS_JUNTAS = 3
/** Quem abre a tela espera até isto; passou, a tela mostra que a lista está sendo preparada. */
const ESPERA_TELA = 2500
const SEM_INSISTIR = /perdid|desqualific|descart|cancelad/i
const FECHADA = /fechado|ganho|vendido/i

/** Mensagem nossa escrita por uma pessoa (painel, celular ou atalho). */
const DE_PESSOA = Prisma.sql`m."fromMe" = true
  AND m.source NOT IN ('ai', 'ai_sdr', 'sdr', 'flow', 'agent_media', 'system', 'echo', 'status')
  AND COALESCE(m."sentBySource", '') NOT IN ('agente_ia', 'fluxo', 'sdr', 'campanha')`

const inicioDoDia = (dia) => new Date(`${dia}T00:00:00.000-03:00`)
const fimDoDia = (dia) => new Date(inicioDoDia(dia).getTime() + DIA - 1)
const horaSp = (d) => hourInSp(d) % 24

async function lerPontos(orgId) {
  const c = await prisma.crmGamificacaoConfig.findUnique({ where: { organizationId: orgId }, select: { pontos: true } })
  return R.lerPontos(c?.pontos)
}

/** Situação de cada conversa ativa da pessoa, já com tudo que as regras precisam. */
async function carregarCandidatos(orgId, userId, agora) {
  const dia = dayKeyInSp(agora)
  const corte = new Date(agora.getTime() - 60 * DIA)
  const lembretes = await prisma.crmContactReminder.findMany({
    where: { userId, status: { in: ["pending", "done"] }, dismissedAt: null, scheduledAt: { gte: new Date(inicioDoDia(dia).getTime() - DIA), lte: fimDoDia(dia) } },
    orderBy: { scheduledAt: "asc" },
    select: { contactId: true, scheduledAt: true, kind: true, note: true },
  })
  const comLembrete = [...new Set(lembretes.map((l) => l.contactId))]
  const [conversas, vendas, pendencias, orcamentos, saidas, fechadas] = await Promise.all([
    prisma.$queryRaw`
      SELECT v.id AS "conversationId", v."contactId", v."lastMessageAt" AS "ultimaMensagem", v."aiEnabled" AS ia,
        c.phone, c."remoteJid", c."lidJid", c."customFields"->'quote'->>'amount' AS valor, e.name AS etapa,
        x."ultimaLead", x."ultimaHumana",
        (c."qualifiedEventSentAt" IS NOT NULL OR EXISTS (SELECT 1 FROM "CrmContactTag" ct JOIN "CrmTag" t ON t.id = ct."tagId"
          WHERE ct."contactId" = c.id AND upper(btrim(t.name)) = 'QUALIFICADO')) AS qualificado
      FROM "CrmConversation" v
      JOIN "CrmContact" c ON c.id = v."contactId" AND c.archived = false
      LEFT JOIN "CrmKanbanStage" e ON e.id = v."kanbanStageId"
      LEFT JOIN LATERAL (
        SELECT MAX(m.timestamp) FILTER (WHERE m."fromMe" = false) AS "ultimaLead",
          MAX(m.timestamp) FILTER (WHERE ${DE_PESSOA}) AS "ultimaHumana"
        FROM "CrmMessage" m WHERE m."conversationId" = v.id AND m.timestamp >= ${utc(corte)}
      ) x ON true
      WHERE v."userId" = ${userId} AND v.status IN ('open', 'pending') AND v."remoteJid" NOT LIKE '%@g.us'
        AND (v."lastMessageAt" >= ${utc(corte)} OR v."contactId" = ANY(${comLembrete}))`,
    comprasEOrcamentos(prisma, { userId }),
    prisma.crmHumanPending.findMany({ where: { userId, status: "open" }, select: { conversationId: true, reason: true, createdAt: true } }),
    prisma.crmOrcamento.findMany({
      where: { userId, contactId: { not: null }, status: { not: "rascunho" }, createdAt: { gte: corte } },
      orderBy: { createdAt: "asc" },
      select: { contactId: true, status: true, validoAte: true },
    }),
    prisma.crmDisparoDescadastro.findMany({ where: { organizationId: orgId }, select: { chave: true, lidJid: true } }),
    prisma.crmChecklistItem.findMany({
      where: { userId, fechadoEm: { gte: new Date(agora.getTime() - 7 * DIA) } },
      orderBy: { fechadoEm: "asc" },
      select: { contactId: true, fechadoEm: true, status: true, origem: true },
    }),
  ])
  const pendente = new Map(pendencias.map((p) => [p.conversationId, p]))
  const orcamento = new Map(orcamentos.map((o) => [o.contactId, o]))
  const sairam = new Set(saidas.flatMap((s) => [s.chave, s.lidJid].filter(Boolean)))
  const fechada = new Map(fechadas.map((f) => [f.contactId, f.fechadoEm]))
  // Dispensada ou resolvida por fora: não volta por 7 dias, a não ser que o lead escreva de novo.
  const adiada = new Map(fechadas.filter((f) => f.status === "dispensado" || f.origem === "manual").map((f) => [f.contactId, f.fechadoEm]))
  /** Lembrete que já passou só entra se ninguém falou com o lead nem fechou a tarefa desde então. */
  const lembreteDe = (c) =>
    lembretes.find((l) => l.contactId === c.contactId && (l.scheduledAt > agora ||
      (!(c.ultimaHumana > l.scheduledAt) && !(fechada.has(c.contactId) && dayKeyInSp(fechada.get(c.contactId)) >= dayKeyInSp(l.scheduledAt)))))

  return conversas
    .filter((c) => !isInternalNotifyPhone(c.phone || c.remoteJid))
    .map((c) => {
      const p = pendente.get(c.conversationId)
      const l = lembreteDe(c)
      const o = orcamento.get(c.contactId)
      const v = vendas.get(c.contactId)
      const fechadoEm = adiada.get(c.contactId)
      if (fechadoEm && !p && !l && !(c.ultimaLead && c.ultimaLead > fechadoEm)) return null
      return {
        ...c,
        prometidoEm: p?.createdAt,
        prometidoMotivo: p?.reason,
        lembreteEm: l?.scheduledAt,
        lembreteTipo: l?.kind,
        lembreteNota: l?.note,
        compraEm: v?.compra,
        orcamentoEm: v?.orcamento,
        orcamentoValor: Number(c.valor) || 0,
        orcamentoVence: o?.status === "enviado" ? o.validoAte : null,
        semInsistir:
          sairam.has(chaveDoContato(c)) || sairam.has(c.lidJid) || o?.status === "recusado" ||
          SEM_INSISTIR.test(c.etapa || "") || (FECHADA.test(c.etapa || "") && !v?.compra),
      }
    })
    .filter(Boolean)
}

const gerando = new Map()

/** Monta a lista de hoje. Devolve null se ela já existia. Pedidos ao mesmo tempo esperam a mesma análise. */
function gerarLista(p) {
  if (!gerando.has(p.userId)) gerando.set(p.userId, montar(p).finally(() => gerando.delete(p.userId)))
  return gerando.get(p.userId)
}

async function montar({ orgId, userId, agora = new Date(), fetchImpl }) {
  const dia = dayKeyInSp(agora)
  const where = { userId_dia: { userId, dia } }
  if (await prisma.crmChecklistDia.findUnique({ where, select: { id: true } })) return null
  const [candidatos, pontos] = await Promise.all([carregarCandidatos(orgId, userId, agora), lerPontos(orgId)])
  const analises = await analisar({ orgId, userId, candidatos, agora, dePessoa: DE_PESSOA, fetchImpl })
  const { itens, sobraram } = R.montarLista(candidatos, agora, pontos, analises)
  try {
    return await prisma.crmChecklistDia.create({
      data: { organizationId: orgId, userId, dia, geradoEm: agora, sobraram, analisadas: analises.size, itens: { create: itens.map((i) => ({ ...i, userId })) } },
      include: { itens: true },
    })
  } catch (err) {
    // Outro processo montou primeiro.
    if (err?.code === "P2002") return null
    throw err
  }
}

async function avisarListaPronta(io, lista) {
  if (!lista?.itens.length) return
  const n = lista.itens.length
  const urgentes = lista.itens.filter((i) => i.prioridade === 1).length
  const total = lista.itens.reduce((a, i) => a + i.pontos, 0)
  await avisarChecklist(io, {
    orgId: lista.organizationId,
    userId: lista.userId,
    dia: lista.dia,
    chave: "pronta",
    titulo: "Sua lista de hoje está pronta ☀️",
    corpo: [`${n} ${n === 1 ? "tarefa" : "tarefas"}`, urgentes && `${urgentes} ${urgentes === 1 ? "urgente" : "urgentes"}`, `até ${total} pontos`].filter(Boolean).join(" · "),
  })
}

/** Dá o bônus quando a lista fecha e tira se ela reabrir no mesmo dia. */
async function acertarBonus(io, diaId) {
  const lista = await prisma.crmChecklistDia.findUnique({ where: { id: diaId }, include: { itens: { select: { status: true } } } })
  if (!lista) return
  const fechada = R.listaFechada(lista.itens)
  if (fechada === Boolean(lista.bonusEm)) return
  const bonus = fechada ? (await lerPontos(lista.organizationId)).lista_fechada : 0
  const mudou = await prisma.crmChecklistDia.updateMany({
    where: { id: diaId, bonusEm: fechada ? null : { not: null } },
    data: { bonus, bonusEm: fechada ? new Date() : null },
  })
  if (fechada && mudou.count) {
    await avisarChecklist(io, {
      orgId: lista.organizationId, userId: lista.userId, dia: lista.dia, chave: "fechada",
      titulo: "Lista do dia fechada! 🏁", corpo: `Você ganhou ${bonus} pontos de bônus.`,
    })
  }
}

/**
 * Fecha as tarefas já cumpridas: alguém da equipe escreveu ao lead depois das 7h e no mesmo dia.
 * Marcada à mão e confirmada depois pelo CRM passa a valer tudo.
 * Envio do sistema chega sem autor por instantes e a saudação do WhatsApp Business sai em segundos: nenhum dos dois conta.
 */
async function conferir(io, { userId = null, agora = new Date() } = {}) {
  const desde = dayKeyInSp(new Date(agora.getTime() - DIA))
  const doDono = userId ? Prisma.sql`AND i."userId" = ${userId}` : Prisma.empty
  const feitas = await prisma.$queryRaw`
    SELECT i.id, i."diaId", i.pontos, h.quando
    FROM "CrmChecklistItem" i
    JOIN "CrmChecklistDia" d ON d.id = i."diaId" AND d.dia >= ${desde}
    JOIN "CrmConversation" v ON v.id = i."conversationId" AND v."userId" = i."userId"
    JOIN LATERAL (
      SELECT m.timestamp AS quando FROM "CrmMessage" m
      WHERE m."conversationId" = i."conversationId" AND ${DE_PESSOA} AND m.status <> 'failed'
        AND m.timestamp > d."geradoEm"
        AND m.timestamp < (d.dia::date + 1)::timestamp + interval '3 hours'
        AND (m."sentBySource" IN ('humano', 'atalho') OR (
          m.timestamp < ${utc(new Date(agora.getTime() - 90_000))}
          AND NOT EXISTS (SELECT 1 FROM "CrmMessage" l WHERE l."conversationId" = m."conversationId" AND l."fromMe" = false
            AND l.timestamp <= m.timestamp AND l.timestamp >= m.timestamp - interval '5 seconds' AND length(COALESCE(m.body, '')) >= 12)))
      ORDER BY m.timestamp LIMIT 1
    ) h ON true
    WHERE (i.status = 'aberto' OR (i.status = 'feito' AND i.origem = 'manual' AND i."pontosGanhos" < i.pontos)) ${doDono}`
  const mexidos = new Set()
  for (const f of feitas) {
    const r = await prisma.crmChecklistItem.updateMany({
      where: { id: f.id, status: { in: ["aberto", "feito"] } },
      data: { status: "feito", origem: "auto", pontosGanhos: f.pontos, fechadoEm: f.quando },
    })
    if (r.count) mexidos.add(f.diaId)
  }
  // Lead passado para outra pessoa, arquivado ou apagado: a tarefa sai sem prejudicar a lista.
  const orfas = await prisma.$queryRaw`
    SELECT i.id, i."diaId" FROM "CrmChecklistItem" i
    JOIN "CrmChecklistDia" d ON d.id = i."diaId" AND d.dia >= ${desde}
    LEFT JOIN "CrmConversation" v ON v.id = i."conversationId" AND v."userId" = i."userId"
    LEFT JOIN "CrmContact" c ON c.id = v."contactId" AND c.archived = false
    WHERE i.status = 'aberto' AND c.id IS NULL ${doDono}`
  if (orfas.length) {
    await prisma.crmChecklistItem.updateMany({
      where: { id: { in: orfas.map((o) => o.id) }, status: "aberto" },
      data: { status: "dispensado", origem: "auto", fechadoEm: agora },
    })
    for (const o of orfas) mexidos.add(o.diaId)
  }
  for (const id of mexidos) await acertarBonus(io, id)
  return feitas.length
}

let ocupado = false
/** Quem falhou espera 10 min para não travar a fila dos outros. */
const falhas = new Map()

/** Roda a cada minuto: monta as listas que faltam depois das 7h e confere as abertas. */
async function processarChecklists(io, { agora = new Date(), fetchImpl } = {}) {
  if (ocupado) return 0
  ocupado = true
  let geradas = 0
  try {
    await conferir(io, { agora }).catch((err) => console.error("[checklist] conferir:", err?.message || err))
    const hora = horaSp(agora)
    if (hora < HORA_LISTA) return 0
    const dia = dayKeyInSp(agora)
    const empresas = empresasLiberadas()
    const faltam = await prisma.$queryRaw`
      SELECT o."userId", o."organizationId" FROM "OrganizationMember" o
      JOIN "User" u ON u.id = o."userId" AND u."suspendedAt" IS NULL
      WHERE NOT EXISTS (SELECT 1 FROM "CrmChecklistDia" d WHERE d."userId" = o."userId" AND d.dia = ${dia})
        AND EXISTS (SELECT 1 FROM "CrmConversation" v WHERE v."userId" = o."userId" AND v."lastMessageAt" >= ${utc(new Date(agora.getTime() - 60 * DIA))})
        ${empresas ? Prisma.sql`AND o."organizationId" = ANY(${empresas})` : Prisma.empty}`
    await emParalelo(faltam, LISTAS_JUNTAS, async (m) => {
      if ((falhas.get(m.userId) || 0) > Date.now()) return
      try {
        const lista = await gerarLista({ orgId: m.organizationId, userId: m.userId, agora, fetchImpl })
        falhas.delete(m.userId)
        if (!lista) return
        geradas += 1
        if (hora < AVISO_ATE) await avisarListaPronta(io, lista)
      } catch (err) {
        falhas.set(m.userId, Date.now() + 600_000)
        console.error("[checklist] lista:", err?.message || err)
      }
    })
    if (geradas) console.log(`[checklist] ${geradas} lista(s) de ${dia}`)
    return geradas
  } finally {
    ocupado = false
  }
}

async function lerSequencias(ids, hoje) {
  const desde = dayKeyInSp(new Date(inicioDoDia(hoje).getTime() - 90 * DIA))
  const dias = await prisma.crmChecklistDia.findMany({
    where: { userId: { in: ids }, dia: { gte: desde } },
    select: { userId: true, dia: true, bonusEm: true, _count: { select: { itens: true } } },
  })
  return new Map(ids.map((id) => [id, R.sequencia(dias.filter((d) => d.userId === id).map((d) => ({ dia: d.dia, fechada: Boolean(d.bonusEm), total: d._count.itens })), hoje)]))
}

/** Lista de hoje de uma pessoa. Depois das 7h, monta na hora se ainda não existir. */
async function verLista(io, { orgId, userId, agora = new Date(), fetchImpl, espera = ESPERA_TELA }) {
  const hoje = dayKeyInSp(agora)
  let pronta = true
  if (horaSp(agora) >= HORA_LISTA) {
    const lista = gerarLista({ orgId, userId, agora, fetchImpl })
    let relogio
    pronta = await Promise.race([lista.then(() => true), new Promise((r) => { relogio = setTimeout(r, espera, false) })]).finally(() => clearTimeout(relogio))
    if (!pronta) lista.catch((err) => console.error("[checklist] lista:", err?.message || err))
  }
  await conferir(io, { userId, agora })
  const [lista, sequencias] = await Promise.all([
    prisma.crmChecklistDia.findUnique({ where: { userId_dia: { userId, dia: hoje } }, include: { itens: { orderBy: { ordem: "asc" } } } }),
    lerSequencias([userId], hoje),
  ])
  const base = { hoje, sequencia: sequencias.get(userId) }
  if (!lista) return { ...base, lista: null, preparando: !pronta }
  const conversas = await prisma.crmConversation.findMany({
    where: { id: { in: lista.itens.map((i) => i.conversationId) }, userId },
    select: { id: true, lastMessagePreview: true, lastMessageFromMe: true, contact: { select: { name: true, pushName: true, phone: true } } },
  })
  const porId = new Map(conversas.map((c) => [c.id, c]))
  return {
    ...base,
    lista: {
      geradoEm: lista.geradoEm,
      sobraram: lista.sobraram,
      analisadas: lista.analisadas,
      bonus: lista.bonus,
      fechada: Boolean(lista.bonusEm),
      pontos: lista.bonus + lista.itens.reduce((a, i) => a + i.pontosGanhos, 0),
      itens: lista.itens.map((i) => {
        const c = porId.get(i.conversationId)
        return {
          id: i.id,
          regra: i.regra,
          titulo: i.titulo || R.REGRAS[i.regra]?.titulo || i.regra,
          situacao: R.SITUACOES[i.situacao] || null,
          prioridade: i.prioridade,
          detalhe: i.detalhe,
          pontos: i.pontos,
          pontosSeManual: R.pontosDaTarefa(i, "manual"),
          pontosGanhos: i.pontosGanhos,
          status: i.status,
          origem: i.origem,
          conversationId: c ? i.conversationId : null,
          nome: c?.contact?.name || c?.contact?.pushName || c?.contact?.phone || "Contato removido",
          ultima: c?.lastMessageFromMe ? null : c?.lastMessagePreview?.slice(0, 140) || null,
        }
      }),
    },
  }
}

/** acao: feito | dispensar | reabrir. Só a própria pessoa e só na lista de hoje. */
async function mudarItem(io, { userId, itemId, acao, agora = new Date() }) {
  const item = await prisma.crmChecklistItem.findFirst({ where: { id: itemId, userId, lista: { dia: dayKeyInSp(agora) } } })
  if (!item) return { erro: "NOT_FOUND" }
  if (acao === "reabrir") {
    // O que o CRM confirmou não volta: a resposta foi mesmo enviada.
    if (item.origem !== "manual") return { erro: "CONFIRMADA" }
    await prisma.crmChecklistItem.updateMany({
      where: { id: item.id, origem: "manual" },
      data: { status: "aberto", origem: null, pontosGanhos: 0, fechadoEm: null },
    })
  } else {
    // Se a resposta já está no CRM, vale o valor cheio.
    if (acao === "feito") await conferir(io, { userId, agora })
    const feito = acao === "feito"
    await prisma.crmChecklistItem.updateMany({
      where: { id: item.id, status: "aberto" },
      data: { status: feito ? "feito" : "dispensado", origem: "manual", pontosGanhos: feito ? R.pontosDaTarefa(item, "manual") : 0, fechadoEm: agora },
    })
  }
  await acertarBonus(io, item.diaId)
  return { ok: true }
}

async function lerEquipe(orgId) {
  const membros = await prisma.organizationMember.findMany({
    where: { organizationId: orgId },
    select: { userId: true, role: true, user: { select: { name: true } } },
    orderBy: { joinedAt: "asc" },
  })
  return membros.map((m) => ({ userId: m.userId, nome: m.user.name, dono: m.role === "OWNER" }))
}

/** Progresso de hoje de cada um (só para o dono da empresa). */
async function verEquipe(orgId, agora = new Date()) {
  const hoje = dayKeyInSp(agora)
  const equipe = await lerEquipe(orgId)
  const ids = equipe.map((m) => m.userId)
  const [listas, sequencias] = await Promise.all([
    prisma.crmChecklistDia.findMany({ where: { userId: { in: ids }, dia: hoje }, include: { itens: { select: { status: true, prioridade: true, origem: true, pontosGanhos: true } } } }),
    lerSequencias(ids, hoje),
  ])
  const de = new Map(listas.map((l) => [l.userId, l]))
  return equipe.map((m) => {
    const l = de.get(m.userId)
    const itens = l?.itens || []
    const conta = (f) => itens.filter(f).length
    return {
      ...m,
      temLista: Boolean(l),
      total: itens.length,
      feitas: conta((i) => i.status === "feito"),
      manuais: conta((i) => i.status === "feito" && i.origem === "manual"),
      dispensadas: conta((i) => i.status === "dispensado"),
      urgentesAbertas: conta((i) => i.status === "aberto" && i.prioridade === 1),
      pontos: (l?.bonus || 0) + itens.reduce((a, i) => a + i.pontosGanhos, 0),
      sequencia: sequencias.get(m.userId),
    }
  })
}

/** Ranking de pontos do mês: tarefas, listas fechadas, vendas, orçamentos e qualificados. */
async function rankingPontos({ orgId, mes, actorId }) {
  const [equipe, pontos, meta] = await Promise.all([
    lerEquipe(orgId),
    lerPontos(orgId),
    prisma.crmMeta.findUnique({ where: { organizationId_mes: { organizationId: orgId, mes } }, select: { vendedores: { select: { userId: true, participa: true } } } }),
  ])
  const fora = new Set((meta?.vendedores || []).filter((v) => !v.participa).map((v) => v.userId))
  const participantes = equipe.filter((m) => !fora.has(m.userId))
  const ids = participantes.map((m) => m.userId)
  const { inicio, fim } = intervaloDoMes(mes)
  const noMes = { startsWith: `${mes}-` }
  const [tarefas, bonus, resultados] = await Promise.all([
    prisma.crmChecklistItem.groupBy({ by: ["userId"], where: { userId: { in: ids }, status: "feito", lista: { dia: noMes } }, _sum: { pontosGanhos: true }, _count: true }),
    prisma.crmChecklistDia.groupBy({ by: ["userId"], where: { userId: { in: ids }, dia: noMes, bonusEm: { not: null } }, _sum: { bonus: true }, _count: true }),
    carregarPontuaveis(orgId, ids, inicio, fim),
  ])
  const linhas = participantes
    .map((m) => {
      const t = tarefas.find((x) => x.userId === m.userId)
      const b = bonus.find((x) => x.userId === m.userId)
      const soma = (campo) => resultados.reduce((a, l) => a + (l.userId === m.userId ? Number(l[campo] || 0) : 0), 0)
      const partes = {
        tarefas: t?._sum.pontosGanhos || 0,
        listas: b?._sum.bonus || 0,
        resultados: Object.entries(R.RESULTADOS).reduce((a, [k, r]) => a + (r.campo ? soma(r.campo) * pontos[k] : 0), 0),
      }
      return { nome: m.nome, dono: m.dono, voce: m.userId === actorId, tarefasFeitas: t?._count || 0, ...partes, pontos: partes.tarefas + partes.listas + partes.resultados }
    })
    // O dono só entra se também pontua.
    .filter((l) => !l.dono || l.pontos > 0)
    .sort((a, b) => b.pontos - a.pontos || a.nome.localeCompare(b.nome, "pt-BR"))
  return linhas.map((l) => ({ ...l, posicao: linhas.findIndex((x) => x.pontos === l.pontos) + 1 }))
}

async function tabelaDePontos(orgId) {
  const pontos = await lerPontos(orgId)
  const linha = ([chave, r]) => ({ chave, titulo: r.titulo, ajuda: r.ajuda || null, prioridade: r.prioridade || null, pontos: pontos[chave], padrao: r.pontos })
  return { tarefas: Object.entries(R.REGRAS).map(linha), resultados: Object.entries(R.RESULTADOS).map(linha) }
}

async function salvarPontos(orgId, novos) {
  const pontos = { ...(await lerPontos(orgId)), ...novos }
  await prisma.crmGamificacaoConfig.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, pontos }, update: { pontos } })
  return tabelaDePontos(orgId)
}

module.exports = { HORA_LISTA, gerarLista, conferir, processarChecklists, verLista, mudarItem, verEquipe, rankingPontos, tabelaDePontos, salvarPontos }

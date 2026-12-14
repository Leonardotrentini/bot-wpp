/**
 * Quadros (vários Kanbans por conta).
 *
 * Regras de compatibilidade (nada muda para quem não usa):
 *  - Etapa com quadroId = null pertence ao quadro PADRÃO da conta (etapas legadas e as criadas
 *    por código que não conhece quadros: SDR, importação, packs...).
 *  - Toda resolução de etapa POR NOME olha só o quadro padrão (defaultBoardStageWhere). Numa conta
 *    com um quadro só isso é exatamente o conjunto de etapas de antes.
 *  - Conta sem nenhuma linha em CrmQuadro (migração ainda não rodou) = um quadro implícito, igual a hoje.
 *  - Feature flag por conta: User.quadrosHabilitado (padrão false). Desligada, a UI não mostra nada novo
 *    e as rotas/ferramentas novas recusam criar quadros.
 */

const PRINCIPAL_NOME = "Principal"

/** Prefixo do id do quadro padrão: sempre `qdp_<userId>` (migração e ensureQuadros; não há outro caminho que crie padrão). */
const DEFAULT_BOARD_ID_PREFIX = "qdp_"
function defaultBoardId(userId) {
  return `${DEFAULT_BOARD_ID_PREFIX}${userId}`
}

/**
 * Filtro Prisma: etapa pertence ao quadro padrão = quadroId null ou quadroId do quadro padrão (qdp_...).
 *  - Sem JOIN com CrmQuadro de propósito: a consulta continua na mesma tabela e com o mesmo plano de antes,
 *    então até a ordem de etapas com sortOrder empatado fica igual (verificado no teste de retrocompatibilidade).
 *  - Forma NOT{objeto}: o Prisma falso do simulador do SDR (testar_sdr) ignora filtros compostos em objeto,
 *    então a simulação fica igual a antes.
 */
function defaultBoardStageFilter() {
  return {
    NOT: {
      AND: [{ quadroId: { not: null } }, { NOT: { quadroId: { startsWith: DEFAULT_BOARD_ID_PREFIX } } }],
    },
  }
}

/** where de CrmKanbanStage para "etapas do quadro padrão da conta" (combinável com name, isDefault...). */
function defaultBoardStageWhere(userId, extra = {}) {
  if (extra.NOT || extra.AND) return { userId, ...extra, AND: [...(extra.AND || []), defaultBoardStageFilter()] }
  return { userId, ...extra, ...defaultBoardStageFilter() }
}

/**
 * Dados para criar uma etapa "no quadro padrão": { quadroId } do Principal se a conta já tem quadros,
 * senão {} (conta sem quadros: etapa sem quadroId, exatamente como antes). Evita etapa solta sem quadro.
 */
async function principalQuadroData(prisma, userId) {
  const def = await prisma.crmQuadro.findFirst({ where: { userId, padrao: true }, select: { id: true }, orderBy: { createdAt: "asc" } })
  return def ? { quadroId: def.id } : {}
}

/** where de CrmKanbanStage para as etapas de um quadro (objeto CrmQuadro). */
function boardStageWhere(board, extra = {}) {
  if (!board) return { ...extra }
  const own = board.padrao ? { OR: [{ quadroId: null }, { quadroId: board.id }] } : { quadroId: board.id }
  return { userId: board.userId, ...extra, AND: [...(extra.AND || []), own] }
}

/**
 * Flag por empresa: vale a da própria conta OU a do dono da empresa (ligar no dono liga para os vendedores).
 * Conta sem empresa / dono: só a própria flag (igual a antes).
 */
async function isQuadrosEnabled(prisma, userId) {
  if (!userId) return false
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { quadrosHabilitado: true } }).catch(() => null)
  if (u?.quadrosHabilitado) return true
  if (!prisma.organizationMember) return false
  const m = await prisma.organizationMember
    .findUnique({ where: { userId }, select: { organizationId: true, role: true } })
    .catch(() => null)
  if (!m || m.role === "OWNER") return false
  const owner = await prisma.organizationMember
    .findFirst({ where: { organizationId: m.organizationId, role: "OWNER" }, select: { user: { select: { quadrosHabilitado: true } } } })
    .catch(() => null)
  return Boolean(owner?.user?.quadrosHabilitado)
}

/** Chave do quadro na empresa: Principal = null; quadro do dono = o próprio id; espelho = id do quadro do dono. */
function boardKey(board) {
  if (!board || board.padrao) return null
  return board.chave || board.id
}

/** Espelho de vendedor (quadro da empresa que pertence ao dono)? Vendedor não altera o quadro nem as etapas dele. */
function isMirrorBoard(board) {
  return Boolean(board && !board.padrao && board.chave && board.chave !== board.id)
}

function formatQuadro(q, extra = {}) {
  if (!q) return null
  return {
    id: q.id,
    nome: q.nome,
    ordem: q.ordem,
    padrao: q.padrao,
    entradaDeLeads: q.entradaDeLeads,
    arquivado: q.arquivado,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    ...extra,
  }
}

/**
 * Garante o quadro "Principal" (padrão + entrada) e liga a ele as etapas sem quadro.
 * Idempotente; mesmo id determinístico da migração (qdp_<userId>).
 */
async function ensureQuadros(prisma, userId) {
  let boards = await prisma.crmQuadro.findMany({ where: { userId }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }] })
  if (!boards.some((b) => b.padrao)) {
    const hasEntry = boards.some((b) => b.entradaDeLeads && !b.arquivado)
    await prisma.crmQuadro
      .upsert({
        where: { id: defaultBoardId(userId) },
        create: { id: defaultBoardId(userId), userId, nome: PRINCIPAL_NOME, ordem: 0, padrao: true, entradaDeLeads: !hasEntry },
        update: {},
      })
      .catch((err) => {
        if (err?.code !== "P2002") throw err
      })
    boards = await prisma.crmQuadro.findMany({ where: { userId }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }] })
  }
  const def = boards.find((b) => b.padrao)
  if (def) {
    await prisma.crmKanbanStage.updateMany({ where: { userId, quadroId: null }, data: { quadroId: def.id } })
  }
  if (!boards.some((b) => b.entradaDeLeads && !b.arquivado) && def) {
    await prisma.crmQuadro.update({ where: { id: def.id }, data: { entradaDeLeads: true } })
    def.entradaDeLeads = true
  }
  return boards
}

/** Quadros da conta (sem criar nada). Lista vazia = conta ainda sem quadros (um quadro implícito). */
async function listQuadros(prisma, userId, { incluirArquivados = false } = {}) {
  return prisma.crmQuadro.findMany({
    where: { userId, ...(incluirArquivados ? {} : { arquivado: false }) },
    orderBy: [{ ordem: "asc" }, { createdAt: "asc" }],
  })
}

async function getDefaultBoard(prisma, userId) {
  return prisma.crmQuadro.findFirst({ where: { userId, padrao: true }, orderBy: { createdAt: "asc" } })
}

/** Quadro de entrada de leads. Sem quadros (ou nenhum marcado) → quadro padrão (null se a conta não tem quadros). */
async function getEntryBoard(prisma, userId) {
  const entry = await prisma.crmQuadro.findFirst({
    where: { userId, entradaDeLeads: true, arquivado: false },
    orderBy: { createdAt: "asc" },
  })
  return entry || getDefaultBoard(prisma, userId)
}

/**
 * Resolve um quadro da conta por id ou nome (sem diferenciar maiúsculas). ref vazio → quadro padrão.
 * Retorna { ok, board } ou { ok:false, error, message }. board null = conta sem quadros (quadro implícito).
 */
async function resolveBoard(prisma, userId, ref, { permitirArquivado = false } = {}) {
  const r = ref == null ? "" : String(ref).trim()
  if (!r) return { ok: true, board: await getDefaultBoard(prisma, userId) }
  let board = await prisma.crmQuadro.findFirst({ where: { id: r, userId } })
  if (!board) {
    const byName = await prisma.crmQuadro.findMany({
      where: { userId, nome: { equals: r, mode: "insensitive" } },
      orderBy: [{ arquivado: "asc" }, { ordem: "asc" }],
    })
    board = byName[0] || null
  }
  if (!board) return { ok: false, error: "QUADRO_NOT_FOUND", message: `Quadro "${r}" não encontrado nesta conta.` }
  if (board.arquivado && !permitirArquivado) {
    return { ok: false, error: "QUADRO_ARQUIVADO", message: `O quadro "${board.nome}" está arquivado.` }
  }
  return { ok: true, board }
}

/** Etapas de um quadro (ordem do quadro). board null = todas as etapas da conta (conta sem quadros). */
async function listBoardStages(prisma, userId, board) {
  return prisma.crmKanbanStage.findMany({
    where: board ? boardStageWhere(board) : { userId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  })
}

/** O quadro a que uma etapa pertence (null quadroId → quadro padrão da conta). */
async function boardOfStage(prisma, stage) {
  if (!stage) return null
  if (stage.quadroId) return prisma.crmQuadro.findUnique({ where: { id: stage.quadroId } })
  return getDefaultBoard(prisma, stage.userId)
}

/** id do quadro efetivo de uma etapa (resolve null → padrão) a partir de uma lista de quadros já carregada. */
function effectiveBoardId(stage, boards) {
  if (!stage) return null
  if (stage.quadroId) return stage.quadroId
  return (boards || []).find((b) => b.padrao)?.id || null
}

/**
 * Cláusula de CrmConversation para "cards deste quadro" (Kanban filtrado por quadro).
 *  - quadro padrão: tudo, menos conversas em etapas de quadros NÃO padrão (mantém o remapeamento por
 *    nome da equipe do dono, como hoje); "Sem estágio" só se ele for o quadro de entrada.
 *  - outro quadro: só etapas dele; "Sem estágio" só se ele for o de entrada.
 */
function conversationBoardClause(board) {
  if (!board) return null
  const semEstagio = board.entradaDeLeads ? [{ kanbanStageId: null }] : []
  if (board.padrao) {
    return {
      OR: [
        ...semEstagio,
        {
          kanbanStageId: { not: null },
          NOT: { kanbanStage: { is: { quadro: { is: { padrao: false } } } } },
        },
      ],
    }
  }
  // Quadro da empresa: o quadro do dono e os espelhos dos vendedores têm a mesma chave (Kanban do dono soma a equipe).
  const key = boardKey(board)
  const doQuadro = key && key !== board.id
    ? { kanbanStage: { is: { OR: [{ quadroId: board.id }, { quadro: { is: { chave: key } } }] } } }
    : { kanbanStage: { is: { OR: [{ quadroId: board.id }, { quadro: { is: { chave: board.id } } }] } } }
  return { OR: [...semEstagio, doQuadro] }
}

/**
 * Etapa inicial de lead novo: a etapa isDefault do quadro de entrada (regra de hoje, restrita ao quadro).
 * Conta com um quadro só (ou sem quadros) = exatamente a busca antiga.
 */
async function resolveEntryStage(prisma, userId) {
  const entry = await getEntryBoard(prisma, userId)
  return prisma.crmKanbanStage.findFirst({
    where: entry ? boardStageWhere(entry, { isDefault: true }) : { userId, isDefault: true },
    orderBy: { sortOrder: "asc" },
  })
}

/**
 * A conversa está no quadro? (etapa do quadro, ou sem etapa e o quadro é o de entrada).
 * board null = conta sem quadros → sempre true.
 */
async function conversationInBoard(prisma, { conversation, board }) {
  if (!board) return true
  const stageId = conversation?.kanbanStageId || null
  if (!stageId) return Boolean(board.entradaDeLeads)
  const stage = await prisma.crmKanbanStage.findUnique({ where: { id: stageId }, select: { id: true, userId: true, quadroId: true } })
  if (!stage) return Boolean(board.entradaDeLeads)
  if (stage.userId !== board.userId) return Boolean(board.padrao) // etapa da equipe (remapeada por nome no quadro padrão)
  if (stage.quadroId && stage.quadroId !== board.id && boardKey(board)) {
    const sb = await prisma.crmQuadro.findUnique({ where: { id: stage.quadroId }, select: { id: true, chave: true, padrao: true } })
    if (sb && !sb.padrao && boardKey(sb) === boardKey(board)) return true
  }
  if (stage.quadroId) return stage.quadroId === board.id
  return Boolean(board.padrao)
}

/**
 * Agente IA v2: a conversa está no quadro do funil do agente?
 *  - config.funil.quadroId (opcional) vale para a conta dona daquele quadro; demais contas → quadro padrão.
 *  - Conta com 0 ou 1 quadro → sempre true (comportamento de antes, sem consulta extra além da contagem).
 */
/**
 * Quadro do funil quando funil.quadroId não foi preenchido (ex.: agente montado pelo MCP, só com etapaId):
 * o quadro das etapas mapeadas, se TODAS estão num mesmo quadro que não é o Principal. Senão null (= padrão, como antes).
 * Bug de 14/12/2026 (Baseset): etapas no quadro "Agente IA" e quadroId vazio → o agente comparava com o Principal
 * e descartava toda mensagem em silêncio.
 */
async function inferAgentBoardId(prisma, config) {
  const f = config?.funil || {}
  const ids = new Set()
  for (const s of f.estagios || []) {
    if (s?.etapaId) ids.add(String(s.etapaId))
  }
  if (!ids.size) return null
  const stages = await prisma.crmKanbanStage.findMany({ where: { id: { in: [...ids] } }, select: { quadroId: true } })
  const qids = [...new Set(stages.map((s) => s.quadroId).filter(Boolean))]
  if (qids.length !== 1 || stages.some((s) => !s.quadroId)) return null
  const board = await prisma.crmQuadro.findUnique({ where: { id: qids[0] }, select: { id: true, padrao: true, chave: true } })
  if (!board || board.padrao) return null
  return board.chave || board.id
}

async function agentBoardAllows(prisma, config, conversation) {
  const userId = conversation?.userId
  if (!userId || !prisma.crmQuadro) return true
  const n = await prisma.crmQuadro.count({ where: { userId } })
  if (n <= 1) return true
  const board = await agentBoardFor(prisma, config, userId)
  return conversationInBoard(prisma, { conversation, board })
}

/** Quadro do funil do agente numa conta (quadroId, ou o das etapas mapeadas, ou o padrão). */
async function agentBoardFor(prisma, config, userId) {
  const qid = config?.funil?.quadroId || (await inferAgentBoardId(prisma, config))
  // Quadro da empresa: na conta do dono é o próprio quadro; na do vendedor, o espelho (mesma chave).
  let board = qid
    ? await prisma.crmQuadro.findFirst({ where: { userId, OR: [{ id: String(qid) }, { chave: String(qid) }] }, orderBy: { createdAt: "asc" } })
    : null
  if (!board) board = await getDefaultBoard(prisma, userId)
  return board
}

/** Próxima ordem de etapa dentro do quadro. */
async function nextStageOrder(prisma, userId, board) {
  const max = await prisma.crmKanbanStage.aggregate({
    where: board ? boardStageWhere(board) : { userId },
    _max: { sortOrder: true },
  })
  return (max._max.sortOrder ?? -1) + 1
}

/** Cria um quadro (com flag ligada). Nome único entre os quadros ativos da conta. */
async function createQuadro(prisma, userId, { nome, etapas = [] } = {}) {
  const n = String(nome || "").trim().slice(0, 60)
  if (!n) return { ok: false, error: "VALIDATION_ERROR", message: "Informe o nome do quadro." }
  await ensureQuadros(prisma, userId)
  const dup = await prisma.crmQuadro.findFirst({ where: { userId, arquivado: false, nome: { equals: n, mode: "insensitive" } } })
  if (dup) return { ok: false, error: "QUADRO_DUPLICADO", message: `Já existe um quadro "${dup.nome}".` }
  const max = await prisma.crmQuadro.aggregate({ where: { userId }, _max: { ordem: true } })
  const board = await prisma.$transaction(async (tx) => {
    const created = await tx.crmQuadro.create({ data: { userId, nome: n, ordem: (max._max.ordem ?? 0) + 1 } })
    // chave = o próprio id: é o identificador do quadro na empresa (os espelhos dos vendedores apontam para ele).
    const q = await tx.crmQuadro.update({ where: { id: created.id }, data: { chave: created.id } })
    let i = 0
    for (const e of etapas) {
      const nm = String(e?.nome || e?.name || e || "").trim().slice(0, 40)
      if (!nm) continue
      await tx.crmKanbanStage.create({
        data: { userId, quadroId: q.id, name: nm, color: e?.cor || e?.color || "#64748b", sortOrder: i, isDefault: i === 0 },
      })
      i++
    }
    return q
  })
  return { ok: true, board }
}

/** Define o quadro de entrada de leads (exatamente um por conta). */
async function setEntryBoard(prisma, userId, boardId) {
  const board = await prisma.crmQuadro.findFirst({ where: { id: boardId, userId } })
  if (!board) return { ok: false, error: "QUADRO_NOT_FOUND", message: "Quadro não encontrado." }
  if (board.arquivado) return { ok: false, error: "QUADRO_ARQUIVADO", message: "Quadro arquivado não pode receber leads." }
  await prisma.$transaction([
    prisma.crmQuadro.updateMany({ where: { userId, NOT: { id: board.id } }, data: { entradaDeLeads: false } }),
    prisma.crmQuadro.update({ where: { id: board.id }, data: { entradaDeLeads: true } }),
  ])
  return { ok: true, board: { ...board, entradaDeLeads: true } }
}

/** Contatos (conversas) num quadro — usado para bloquear o arquivamento. */
async function countConversationsInBoard(prisma, board) {
  const clause = conversationBoardClause({ ...board, entradaDeLeads: false })
  return prisma.crmConversation.count({ where: { userId: board.userId, ...clause } })
}

/**
 * Arquiva um quadro. Nunca apaga. Bloqueado se: é o padrão, é o de entrada, ou tem contatos
 * (a menos que moverParaEtapaId seja uma etapa de OUTRO quadro ativo da conta: os contatos vão para lá antes).
 */
async function archiveQuadro(prisma, userId, boardId, { moverParaEtapaId = null } = {}) {
  const board = await prisma.crmQuadro.findFirst({ where: { id: boardId, userId } })
  if (!board) return { ok: false, error: "QUADRO_NOT_FOUND", message: "Quadro não encontrado." }
  if (board.arquivado) return { ok: true, board, moved: 0 }
  if (board.padrao) return { ok: false, error: "QUADRO_PADRAO", message: "O quadro padrão não pode ser arquivado." }
  if (board.entradaDeLeads) {
    return { ok: false, error: "QUADRO_ENTRADA", message: "Escolha outro quadro de entrada de leads antes de arquivar este." }
  }
  const total = await countConversationsInBoard(prisma, board)
  let moved = 0
  if (total > 0) {
    if (!moverParaEtapaId) {
      return {
        ok: false,
        error: "QUADRO_COM_CONTATOS",
        message: `O quadro "${board.nome}" tem ${total} contato(s). Mova-os para outro quadro antes de arquivar.`,
        contatos: total,
      }
    }
    const dest = await prisma.crmKanbanStage.findFirst({ where: { id: String(moverParaEtapaId), userId } })
    const destBoard = dest ? await boardOfStage(prisma, dest) : null
    if (!dest || !destBoard || destBoard.id === board.id || destBoard.arquivado) {
      return { ok: false, error: "ETAPA_DESTINO_INVALIDA", message: "Escolha uma etapa de outro quadro ativo para receber os contatos." }
    }
    const stageIds = (await prisma.crmKanbanStage.findMany({ where: { quadroId: board.id }, select: { id: true } })).map((s) => s.id)
    const convos = await prisma.crmConversation.findMany({
      where: { userId, kanbanStageId: { in: stageIds } },
      select: { id: true, contactId: true },
    })
    const r = await prisma.crmConversation.updateMany({
      where: { id: { in: convos.map((c) => c.id) } },
      data: { kanbanStageId: dest.id },
    })
    moved = r.count
    // Histórico de movimentação igual ao de hoje (stage_changed por contato).
    const { logContactActivity } = require("./crmContactActivity")
    for (const c of convos) {
      await logContactActivity(prisma, {
        userId,
        contactId: c.contactId,
        type: "stage_changed",
        payload: { stageId: dest.id, stageName: dest.name, source: "arquivar_quadro", quadroOrigem: board.nome },
      }).catch(() => {})
    }
  }
  const updated = await prisma.crmQuadro.update({ where: { id: board.id }, data: { arquivado: true } })
  return { ok: true, board: updated, moved }
}

module.exports = {
  agentBoardFor,
  PRINCIPAL_NOME,
  defaultBoardStageFilter,
  defaultBoardId,
  defaultBoardStageWhere,
  principalQuadroData,
  boardStageWhere,
  isQuadrosEnabled,
  boardKey,
  isMirrorBoard,
  formatQuadro,
  ensureQuadros,
  listQuadros,
  getDefaultBoard,
  getEntryBoard,
  resolveBoard,
  listBoardStages,
  boardOfStage,
  effectiveBoardId,
  conversationBoardClause,
  resolveEntryStage,
  conversationInBoard,
  agentBoardAllows,
  inferAgentBoardId,
  nextStageOrder,
  createQuadro,
  setEntryBoard,
  countConversationsInBoard,
  archiveQuadro,
}

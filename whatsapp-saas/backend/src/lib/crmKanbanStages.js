/**
 * Estágios do Kanban são por userId. Dono da org vê leads da equipe com
 * colunas do próprio board — precisa mapear estágio por nome entre usuários.
 */

const { defaultBoardStageWhere, defaultBoardStageFilter } = require("./crmQuadros")

function stageNameKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
}

/**
 * Resolve o estágio a gravar na conversa (targetUserId) a partir do id
 * enviado pelo cliente (geralmente coluna do board do ator/dono).
 */
async function resolveStageForConversationUser(prisma, { stageId, targetUserId, dataScope }) {
  if (stageId == null || stageId === "") {
    return { ok: true, stageId: null, stage: null }
  }

  const id = String(stageId)
  const direct = await prisma.crmKanbanStage.findFirst({
    where: { id, userId: targetUserId },
  })
  if (direct) return { ok: true, stageId: direct.id, stage: direct }

  const source = await prisma.crmKanbanStage.findFirst({ where: { id } })
  if (!source) return { ok: false, error: "STAGE_NOT_FOUND", message: "Estágio inválido." }

  // Só aceita mapear estágio de alguém do mesmo escopo da empresa.
  const allowed =
    source.userId === targetUserId ||
    (Array.isArray(dataScope?.userIds) && dataScope.userIds.includes(source.userId))
  if (!allowed) {
    return { ok: false, error: "STAGE_NOT_FOUND", message: "Estágio inválido." }
  }

  // Quadros da empresa: etapa de um quadro da empresa → etapa de mesmo nome no espelho da conta alvo.
  if (source.quadroId && !String(source.quadroId).startsWith("qdp_")) {
    const srcBoard = await prisma.crmQuadro.findUnique({ where: { id: source.quadroId } })
    if (srcBoard && !srcBoard.padrao) {
      const empresa = require("./crmQuadrosEmpresa")
      let target = await empresa.boardInAccount(prisma, targetUserId, srcBoard)
      if (!target) {
        await empresa.syncEmpresa(prisma, targetUserId)
        target = await empresa.boardInAccount(prisma, targetUserId, srcBoard)
      }
      if (!target) return { ok: false, error: "STAGE_NOT_FOUND", message: "Este quadro não existe para a conta do contato." }
      if (target.naEquipe === false) {
        return { ok: false, error: "FORA_DA_EQUIPE", message: "O vendedor deste contato não atua neste quadro." }
      }
      const st = await empresa.ensureStageByName(prisma, target, source)
      return { ok: true, stageId: st.id, stage: st, mappedFrom: source.id }
    }
  }

  // Quadros: o mapeamento por nome entre contas só vale no quadro padrão (nomes podem repetir entre quadros).
  const byName = await prisma.crmKanbanStage.findFirst({
    where: defaultBoardStageWhere(targetUserId, { name: { equals: source.name, mode: "insensitive" } }),
  })
  if (byName) return { ok: true, stageId: byName.id, stage: byName, mappedFrom: source.id }

  const max = await prisma.crmKanbanStage.aggregate({
    where: defaultBoardStageWhere(targetUserId),
    _max: { sortOrder: true },
  })
  const created = await prisma.crmKanbanStage.create({
    data: {
      userId: targetUserId,
      ...(await require("./crmQuadros").principalQuadroData(prisma, targetUserId)),
      name: source.name,
      color: source.color || "#64748b",
      sortOrder: (max._max.sortOrder ?? -1) + 1,
      isDefault: Boolean(source.isDefault),
    },
  })
  return { ok: true, stageId: created.id, stage: created, mappedFrom: source.id, created: true }
}

/**
 * Mapa foreignStageId → viewerStageId (mesmo nome), para o board do dono
 * mostrar cards da equipe nas colunas certas.
 */
async function buildViewerStageRemap(prisma, { viewerUserId, stageIds }) {
  const ids = [...new Set((stageIds || []).filter(Boolean).map(String))]
  if (!ids.length) return new Map()

  // Quadro padrão: remapeamento por nome, como sempre.
  const viewerStages = await prisma.crmKanbanStage.findMany({
    where: defaultBoardStageWhere(viewerUserId),
    select: { id: true, name: true },
  })
  const viewerByName = new Map(viewerStages.map((s) => [stageNameKey(s.name), s.id]))
  const viewerIdSet = new Set(viewerStages.map((s) => s.id))

  const foreignIds = ids.filter((id) => !viewerIdSet.has(id))
  if (!foreignIds.length) return new Map()

  const foreignStages = await prisma.crmKanbanStage.findMany({
    where: { id: { in: foreignIds }, ...defaultBoardStageFilter() },
    select: { id: true, name: true },
  })

  const remap = new Map()
  for (const fs of foreignStages) {
    const target = viewerByName.get(stageNameKey(fs.name))
    if (target) remap.set(fs.id, target)
  }

  // Quadros da empresa: etapa do espelho do vendedor → etapa de mesmo nome no quadro do dono (mesma chave).
  // Só consulta se houver etapa estrangeira fora do quadro padrão (conta sem quadros extras: nada muda).
  const rest = foreignIds.filter((id) => !remap.has(id) && !foreignStages.some((f) => f.id === id))
  if (rest.length) {
    const extra = await prisma.crmKanbanStage.findMany({
      where: { id: { in: rest } },
      select: { id: true, name: true, quadro: { select: { id: true, chave: true, padrao: true } } },
    })
    const keys = [...new Set(extra.map((e) => e.quadro && !e.quadro.padrao ? e.quadro.chave || e.quadro.id : null).filter(Boolean))]
    if (keys.length) {
      const viewerBoards = await prisma.crmQuadro.findMany({
        where: { userId: viewerUserId, padrao: false, OR: [{ id: { in: keys } }, { chave: { in: keys } }] },
        select: { id: true, chave: true, etapas: { select: { id: true, name: true } } },
      })
      const byKey = new Map()
      for (const vb of viewerBoards) {
        byKey.set(vb.chave || vb.id, new Map(vb.etapas.map((e) => [stageNameKey(e.name), e.id])))
      }
      for (const e of extra) {
        const key = e.quadro && !e.quadro.padrao ? e.quadro.chave || e.quadro.id : null
        const target = key ? byKey.get(key)?.get(stageNameKey(e.name)) : null
        if (target) remap.set(e.id, target)
      }
    }
  }
  return remap
}

function applyViewerStageRemap(conversationRow, remap) {
  if (!conversationRow || !remap?.size) return conversationRow
  const current = conversationRow.kanbanStageId
  if (!current || !remap.has(current)) return conversationRow
  return { ...conversationRow, kanbanStageId: remap.get(current) }
}

module.exports = {
  stageNameKey,
  resolveStageForConversationUser,
  buildViewerStageRemap,
  applyViewerStageRemap,
}

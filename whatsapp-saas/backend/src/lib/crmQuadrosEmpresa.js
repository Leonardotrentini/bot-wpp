/**
 * Quadros da EMPRESA (dono + vendedores).
 *
 *  - Quem cria e gerencia é o dono (ou conta sem empresa). Os quadros do dono valem para a empresa toda.
 *  - MODELO (decidido na auditoria de 13/12/2026): o quadro é UM SÓ para a empresa (o do dono é a fonte da verdade),
 *    guardado como CÓPIA (espelho) na conta de cada membro: CrmQuadro com chave = id do quadro do dono.
 *    Contatos, etapas, fluxos e tags continuam por conta (ids próprios), como sempre foram no CRM.
 *  - Só quem está NA EQUIPE do quadro ganha etapas nele. Quem está fora tem só uma linha de controle
 *    (espelho arquivado, naEquipe=false, SEM etapas): não aparece no Kanban, no MCP nem recebe leads.
 *    As etapas são criadas quando a pessoa entra na equipe.
 *  - Vendedor que entra na empresa depois NÃO entra sozinho nos quadros: o dono marca na equipe.
 *    (Chamada antiga sem equipe — API/MCP — continua valendo para todos, como antes.)
 *  - Documentação: whatsapp-saas/docs/QUADROS.md
 *  - O quadro "Principal" (padrão) de cada conta continua independente, exatamente como antes.
 *  - Nada é apagado aqui; a sincronização só cria espelhos/etapas que faltam e copia nome/ordem/arquivado/entrada.
 *
 * Empresa sem quadros extras = nenhuma escrita além do ensureQuadros (Principal) que já existia.
 */

const quadros = require("./crmQuadros")

const PERM_USAR = "usar"
const PERM_EDITAR = "editar_etapas"
const PERMISSOES = [PERM_USAR, PERM_EDITAR]

/** Espelho em que o vendedor pode editar as etapas (a edição é feita no quadro do dono e propagada). */
function podeEditarEspelho(board) {
  return quadros.isMirrorBoard(board) && board.naEquipe !== false && board.permissao === PERM_EDITAR
}

function nameKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
}

/** Empresa da conta: dono, membros e se a conta é a dona. Sem empresa = a própria conta é "dona". */
async function orgInfo(prisma, userId) {
  const m = await prisma.organizationMember
    .findUnique({ where: { userId }, select: { organizationId: true, role: true } })
    .catch(() => null)
  if (!m) return { orgId: null, ownerId: userId, memberIds: [userId], isOwner: true }
  const members = await prisma.organizationMember.findMany({
    where: { organizationId: m.organizationId },
    select: { userId: true, role: true },
    orderBy: { userId: "asc" },
  })
  const owner = members.find((x) => x.role === "OWNER")
  const ownerId = owner?.userId || userId
  return { orgId: m.organizationId, ownerId, memberIds: members.map((x) => x.userId), isOwner: ownerId === userId }
}

/** Quadro equivalente na conta `userId` (Principal ↔ Principal; quadro da empresa ↔ espelho de mesma chave). */
async function boardInAccount(prisma, userId, board) {
  if (!board) return null
  if (board.userId === userId) return board
  if (board.padrao) return quadros.getDefaultBoard(prisma, userId)
  const key = quadros.boardKey(board)
  return prisma.crmQuadro.findFirst({ where: { userId, padrao: false, chave: key }, orderBy: { createdAt: "asc" } })
}

/** Etapa equivalente (mesmo nome) num quadro de outra conta; cria no fim do quadro se faltar. */
async function ensureStageByName(prisma, board, source) {
  const stages = await quadros.listBoardStages(prisma, board.userId, board)
  const hit = stages.find((s) => nameKey(s.name) === nameKey(source.name))
  if (hit) return hit
  const next = stages.reduce((m, s) => Math.max(m, s.sortOrder), -1) + 1
  return prisma.crmKanbanStage.create({
    data: {
      userId: board.userId,
      quadroId: board.id,
      name: source.name,
      color: source.color || "#64748b",
      sortOrder: next,
      isDefault: stages.length === 0,
    },
  })
}

/**
 * Sincroniza os quadros da empresa a partir do dono:
 *  - garante o Principal de cada membro;
 *  - cria o espelho que falta em cada vendedor (com as etapas do dono) e copia nome/ordem/arquivado;
 *  - cria nos espelhos as etapas que faltam (por nome) — nunca apaga nem renomeia aqui;
 *  - quadro de entrada dos vendedores = o mesmo quadro da empresa que o dono marcou.
 */
async function syncEmpresa(prisma, userId, { novosEspelhos = null } = {}) {
  const info = await orgInfo(prisma, userId)
  for (const id of info.memberIds) await quadros.ensureQuadros(prisma, id)
  const ownerBoards = await prisma.crmQuadro.findMany({
    where: { userId: info.ownerId },
    orderBy: [{ ordem: "asc" }, { createdAt: "asc" }],
  })
  // Quadros do dono criados antes da chave: chave = próprio id.
  for (const ob of ownerBoards) {
    if (!ob.padrao && !ob.chave) {
      await prisma.crmQuadro.update({ where: { id: ob.id }, data: { chave: ob.id } })
      ob.chave = ob.id
    }
  }
  const ownerPrincipal = ownerBoards.find((b) => b.padrao) || null
  const companyBoards = ownerBoards.filter((b) => !b.padrao)
  const ownerStages = new Map()
  for (const ob of companyBoards) ownerStages.set(ob.id, await quadros.listBoardStages(prisma, info.ownerId, ob))

  const sellers = info.memberIds.filter((id) => id !== info.ownerId)
  for (const sid of sellers) {
    const mine = await prisma.crmQuadro.findMany({ where: { userId: sid } })
    const principal = mine.find((b) => b.padrao) || null
    if (principal && ownerPrincipal && principal.nome !== ownerPrincipal.nome) {
      await prisma.crmQuadro.update({ where: { id: principal.id }, data: { nome: ownerPrincipal.nome } })
    }
    for (const ob of companyBoards) {
      const key = ob.chave || ob.id
      let mb = mine.find((b) => !b.padrao && b.chave === key)
      if (!mb) {
        // Equipe do quadro: na criação o dono escolhe quem atua (novosEspelhos); depois, vendedor novo entra na equipe.
        const eq = novosEspelhos?.[key]?.[sid] || { naEquipe: false, permissao: PERM_USAR }
        const data = { nome: ob.nome, ordem: ob.ordem, arquivado: ob.arquivado || !eq.naEquipe, naEquipe: eq.naEquipe, permissao: eq.permissao || PERM_USAR }
        mb = await prisma.crmQuadro.create({ data: { userId: sid, chave: key, entradaDeLeads: false, ...data } })
        // Fora da equipe: nenhuma etapa na conta (bug do George, 13/12/2026).
        for (const st of eq.naEquipe ? ownerStages.get(ob.id) || [] : []) {
          await prisma.crmKanbanStage.create({
            data: { userId: sid, quadroId: mb.id, name: st.name, color: st.color, sortOrder: st.sortOrder, isDefault: st.isDefault },
          })
        }
        mine.push(mb)
        continue
      }
      // Fora da equipe = espelho arquivado (some das abas do vendedor e não recebe leads).
      const want = { nome: ob.nome, ordem: ob.ordem, arquivado: ob.arquivado || mb.naEquipe === false }
      if (mb.nome !== want.nome || mb.ordem !== want.ordem || mb.arquivado !== want.arquivado) {
        await prisma.crmQuadro.update({ where: { id: mb.id }, data: want })
        Object.assign(mb, want)
      }
      if (mb.naEquipe === false) continue // fora da equipe: não cria etapas
      const have = new Set((await quadros.listBoardStages(prisma, sid, mb)).map((s) => nameKey(s.name)))
      for (const st of ownerStages.get(ob.id) || []) {
        if (!have.has(nameKey(st.name))) await ensureStageByName(prisma, mb, st)
      }
    }
    // Entrada de leads é por pessoa (definida em criar/equipe/"Receber leads"). Aqui só garante que exista uma
    // ativa: se o quadro de entrada do vendedor foi arquivado ou ele saiu da equipe, volta para o Principal.
    const curEntry = mine.find((b) => b.entradaDeLeads && !b.arquivado) || null
    if (!curEntry && principal) await quadros.setEntryBoard(prisma, sid, principal.id)
  }
  return info
}

/** Erro padrão para vendedor tentando gerenciar. */
function soDono(info) {
  if (info.isOwner) return null
  return { ok: false, status: 403, error: "SO_DONO", message: "Só o dono da empresa cria e gerencia os quadros." }
}

async function ownerBoard(prisma, info, boardId) {
  return prisma.crmQuadro.findFirst({ where: { id: String(boardId || ""), userId: info.ownerId } })
}

async function criarQuadroEmpresa(prisma, userId, { nome, etapas = [], entradaDeLeads = false, equipe = null } = {}) {
  const info = await orgInfo(prisma, userId)
  const deny = soDono(info)
  if (deny) return deny
  const r = await quadros.createQuadro(prisma, info.ownerId, { nome, etapas })
  if (!r.ok) return r
  // entradaDeLeads = do DONO. Sem equipe (chamada antiga), vale para a empresa toda como antes;
  // com equipe, cada vendedor escolhe em equipe[].recebeLeads.
  if (entradaDeLeads) await quadros.setEntryBoard(prisma, info.ownerId, r.board.id)
  // equipe = vendedores que atuam no quadro ([{ userId, permissao }]). Sem equipe (chamada antiga) = todos, como antes.
  let novosEspelhos = null
  if (!Array.isArray(equipe)) {
    const todos = {}
    for (const sid of info.memberIds.filter((id) => id !== info.ownerId)) todos[sid] = { naEquipe: true, permissao: PERM_USAR }
    novosEspelhos = { [r.board.id]: todos }
  } else {
    const porVendedor = {}
    const escolhidos = new Map(equipe.map((e) => [String(e.userId), e]))
    for (const sid of info.memberIds.filter((id) => id !== info.ownerId)) {
      const e = escolhidos.get(sid)
      porVendedor[sid] = e ? { naEquipe: true, permissao: PERMISSOES.includes(e.permissao) ? e.permissao : PERM_USAR } : { naEquipe: false }
    }
    novosEspelhos = { [r.board.id]: porVendedor }
  }
  await syncEmpresa(prisma, info.ownerId, { novosEspelhos })
  const sellers = info.memberIds.filter((id) => id !== info.ownerId)
  if (Array.isArray(equipe)) {
    for (const e of equipe) {
      if (e.recebeLeads && sellers.includes(String(e.userId))) await definirEntradaPessoa(prisma, String(e.userId), r.board, true)
    }
  } else if (entradaDeLeads) {
    for (const sid of sellers) await definirEntradaPessoa(prisma, sid, r.board, true)
  }
  return { ok: true, board: r.board }
}

/**
 * Entrada de leads de UMA pessoa: recebe=true → este quadro (o equivalente dela, se estiver ativo);
 * recebe=false → se este quadro era a entrada dela, volta para o Principal.
 */
async function definirEntradaPessoa(prisma, uid, board, recebe) {
  const b = await boardInAccount(prisma, uid, board)
  if (!b) return
  if (recebe) {
    if (!b.arquivado && !b.entradaDeLeads) await quadros.setEntryBoard(prisma, uid, b.id)
  } else if (b.entradaDeLeads) {
    const principal = await quadros.getDefaultBoard(prisma, uid)
    if (principal && principal.id !== b.id) await quadros.setEntryBoard(prisma, uid, principal.id)
  }
}

/** Vendedores da empresa e a situação de cada um num quadro do dono (para a tela de equipe). */
async function equipeDoQuadro(prisma, info, board) {
  const sellers = info.memberIds.filter((id) => id !== info.ownerId)
  if (!sellers.length || !board || board.padrao) return []
  const users = await prisma.user.findMany({ where: { id: { in: sellers } }, select: { id: true, name: true, email: true } })
  const out = []
  for (const u of users) {
    const mb = await boardInAccount(prisma, u.id, board)
    out.push({
      userId: u.id,
      nome: u.name || u.email,
      naEquipe: mb ? mb.naEquipe !== false : false,
      permissao: mb?.permissao || PERM_USAR,
      recebeLeads: Boolean(mb && mb.entradaDeLeads && !mb.arquivado),
      contatos: mb ? await quadros.countConversationsInBoard(prisma, mb) : 0,
    })
  }
  return out.sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"))
}

/** Vendedores da empresa (para montar a equipe ao criar um quadro). */
async function vendedoresDaEmpresa(prisma, info) {
  const sellers = info.memberIds.filter((id) => id !== info.ownerId)
  if (!sellers.length) return []
  const users = await prisma.user.findMany({ where: { id: { in: sellers } }, select: { id: true, name: true, email: true } })
  return users.map((u) => ({ userId: u.id, nome: u.name || u.email })).sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR"))
}

/**
 * Define quem atua num quadro da empresa e a permissão de cada vendedor.
 * equipe = [{ userId, naEquipe, permissao }]. Tirar um vendedor que tem contatos no quadro exige moverParaEtapaId
 * (etapa do dono em OUTRO quadro ativo; cada vendedor recebe na etapa de mesmo nome do quadro equivalente dele).
 * Nada é apagado: o espelho de quem sai fica arquivado e volta se o vendedor entrar de novo.
 */
async function definirEquipeQuadro(prisma, userId, boardId, { equipe = [], moverParaEtapaId = null, donoRecebeLeads } = {}) {
  const info = await orgInfo(prisma, userId)
  const deny = soDono(info)
  if (deny) return deny
  const board = await ownerBoard(prisma, info, boardId)
  if (!board) return { ok: false, status: 404, error: "QUADRO_NOT_FOUND", message: "Quadro não encontrado." }
  if (board.padrao) return { ok: false, status: 400, error: "QUADRO_PADRAO", message: "O quadro Principal é de cada conta: não tem equipe." }
  // Vendedor sem espelho (entrou na empresa depois) e marcado agora: o espelho nasce já na equipe.
  const novos = {}
  for (const e of equipe || []) {
    if (e?.naEquipe === false) continue
    novos[String(e?.userId || "")] = { naEquipe: true, permissao: PERMISSOES.includes(e?.permissao) ? e.permissao : PERM_USAR }
  }
  await syncEmpresa(prisma, info.ownerId, { novosEspelhos: { [quadros.boardKey(board)]: novos } })
  const sellers = new Set(info.memberIds.filter((id) => id !== info.ownerId))
  const mudancas = []
  for (const e of equipe || []) {
    const sid = String(e?.userId || "")
    if (!sellers.has(sid)) continue
    const mb = await boardInAccount(prisma, sid, board)
    if (!mb) continue
    const naEquipe = e.naEquipe !== false
    const permissao = PERMISSOES.includes(e.permissao) ? e.permissao : mb.permissao || PERM_USAR
    mudancas.push({ sid, mb, naEquipe, permissao, sai: mb.naEquipe !== false && !naEquipe, recebeLeads: e.recebeLeads })
  }
  // 1) Valida quem sai com contatos antes de mudar qualquer coisa.
  const comContatos = []
  for (const m of mudancas.filter((x) => x.sai)) {
    const n = await quadros.countConversationsInBoard(prisma, m.mb)
    if (n > 0) comContatos.push({ userId: m.sid, contatos: n })
  }
  let dest = null
  let destBoard = null
  if (comContatos.length) {
    const total = comContatos.reduce((a, c) => a + c.contatos, 0)
    if (!moverParaEtapaId) {
      return {
        ok: false,
        status: 409,
        error: "QUADRO_COM_CONTATOS",
        message: `Quem sai do quadro tem ${total} contato(s) nele. Escolha para onde movê-los.`,
        contatos: total,
        vendedores: comContatos,
      }
    }
    dest = await prisma.crmKanbanStage.findFirst({ where: { id: String(moverParaEtapaId), userId: info.ownerId } })
    destBoard = dest ? await quadros.boardOfStage(prisma, dest) : null
    if (!dest || !destBoard || destBoard.id === board.id || destBoard.arquivado) {
      return { ok: false, status: 409, error: "ETAPA_DESTINO_INVALIDA", message: "Escolha uma etapa de outro quadro ativo para receber os contatos." }
    }
    for (const c of comContatos) {
      const db = await boardInAccount(prisma, c.userId, destBoard)
      if (!db || db.arquivado) {
        return { ok: false, status: 409, error: "ETAPA_DESTINO_INVALIDA", message: "O quadro de destino não está ativo para um dos vendedores." }
      }
    }
  }
  // 2) Aplica.
  let moved = 0
  for (const m of mudancas) {
    if (m.sai) {
      if (m.mb.entradaDeLeads) {
        const principal = await quadros.getDefaultBoard(prisma, m.sid)
        if (principal) await quadros.setEntryBoard(prisma, m.sid, principal.id)
      }
      let destId = null
      if (dest && comContatos.some((c) => c.userId === m.sid)) {
        destId = (await ensureStageByName(prisma, await boardInAccount(prisma, m.sid, destBoard), dest)).id
      }
      const r = await quadros.archiveQuadro(prisma, m.sid, m.mb.id, { moverParaEtapaId: destId })
      if (!r.ok) return { ...r, status: 409 }
      moved += r.moved || 0
    }
    const data = { naEquipe: m.naEquipe, permissao: m.permissao }
    if (!m.sai && m.naEquipe && m.mb.naEquipe === false) data.arquivado = board.arquivado
    await prisma.crmQuadro.update({ where: { id: m.mb.id }, data })
  }
  await syncEmpresa(prisma, info.ownerId)
  // 3) Entrada de leads por pessoa (depois do sync: espelhos já reativados/arquivados).
  for (const m of mudancas) {
    if (typeof m.recebeLeads === "boolean") await definirEntradaPessoa(prisma, m.sid, board, m.naEquipe && m.recebeLeads)
  }
  if (typeof donoRecebeLeads === "boolean") await definirEntradaPessoa(prisma, info.ownerId, board, donoRecebeLeads)
  return { ok: true, moved }
}

/**
 * Vendedor com permissão "editar_etapas" num espelho: a edição vai para o quadro do dono (fonte da verdade)
 * e é propagada para todos os espelhos. Devolve a etapa do dono equivalente (mesmo nome) ou null.
 */
async function etapaDoDonoEquivalente(prisma, mirrorStage) {
  const mb = mirrorStage?.quadroId ? await prisma.crmQuadro.findUnique({ where: { id: mirrorStage.quadroId } }) : null
  if (!quadros.isMirrorBoard(mb)) return null
  const ob = await prisma.crmQuadro.findUnique({ where: { id: mb.chave } })
  if (!ob) return null
  const stages = await quadros.listBoardStages(prisma, ob.userId, ob)
  return { ownerBoard: ob, stage: stages.find((s) => nameKey(s.name) === nameKey(mirrorStage.name)) || null, stages }
}

/** Quadro do dono de um espelho. */
async function quadroDoDono(prisma, mirrorBoard) {
  if (!quadros.isMirrorBoard(mirrorBoard)) return null
  return prisma.crmQuadro.findUnique({ where: { id: mirrorBoard.chave } })
}

async function atualizarQuadroEmpresa(prisma, userId, boardId, { nome, entradaDeLeads } = {}) {
  const info = await orgInfo(prisma, userId)
  const deny = soDono(info)
  if (deny) return deny
  const board = await ownerBoard(prisma, info, boardId)
  if (!board) return { ok: false, status: 404, error: "QUADRO_NOT_FOUND", message: "Quadro não encontrado." }
  if (nome && nome !== board.nome) {
    const dup = await prisma.crmQuadro.findFirst({
      where: { userId: info.ownerId, arquivado: false, NOT: { id: board.id }, nome: { equals: nome, mode: "insensitive" } },
    })
    if (dup) return { ok: false, status: 400, error: "QUADRO_DUPLICADO", message: `Já existe um quadro "${dup.nome}".` }
    await prisma.crmQuadro.update({ where: { id: board.id }, data: { nome } })
  }
  if (entradaDeLeads) {
    const r = await quadros.setEntryBoard(prisma, info.ownerId, board.id)
    if (!r.ok) return { ...r, status: 400 }
  }
  await syncEmpresa(prisma, info.ownerId)
  // "Receber leads" no Gerenciar: vale para o dono e para todos que atuam no quadro (quem está fora não muda).
  if (entradaDeLeads) {
    for (const sid of info.memberIds.filter((id) => id !== info.ownerId)) await definirEntradaPessoa(prisma, sid, board, true)
  }
  return { ok: true }
}

async function reordenarQuadrosEmpresa(prisma, userId, order) {
  const info = await orgInfo(prisma, userId)
  const deny = soDono(info)
  if (deny) return deny
  const owned = new Set((await quadros.listQuadros(prisma, info.ownerId, { incluirArquivados: true })).map((b) => b.id))
  const ids = (order || []).filter((id) => owned.has(id))
  await prisma.$transaction(ids.map((id, i) => prisma.crmQuadro.update({ where: { id }, data: { ordem: i } })))
  await syncEmpresa(prisma, info.ownerId)
  return { ok: true }
}

async function desarquivarQuadroEmpresa(prisma, userId, boardId) {
  const info = await orgInfo(prisma, userId)
  const deny = soDono(info)
  if (deny) return deny
  const board = await ownerBoard(prisma, info, boardId)
  if (!board) return { ok: false, status: 404, error: "QUADRO_NOT_FOUND", message: "Quadro não encontrado." }
  await prisma.crmQuadro.update({ where: { id: board.id }, data: { arquivado: false } })
  await syncEmpresa(prisma, info.ownerId)
  return { ok: true }
}

/** Contatos do quadro na empresa inteira (dono + espelhos). */
async function contarContatosEmpresa(prisma, info, board) {
  let total = 0
  for (const uid of info.memberIds) {
    const b = await boardInAccount(prisma, uid, board)
    if (b) total += await quadros.countConversationsInBoard(prisma, b)
  }
  return total
}

/**
 * Arquiva um quadro da empresa. Nunca apaga. Bloqueado no Principal, no de entrada e com contatos
 * (a menos que moverParaEtapaId seja uma etapa do dono em OUTRO quadro ativo: cada conta move os seus
 * contatos para a etapa de mesmo nome no quadro equivalente dela).
 */
async function arquivarQuadroEmpresa(prisma, userId, boardId, { moverParaEtapaId = null } = {}) {
  const info = await orgInfo(prisma, userId)
  const deny = soDono(info)
  if (deny) return deny
  const board = await ownerBoard(prisma, info, boardId)
  if (!board) return { ok: false, status: 404, error: "QUADRO_NOT_FOUND", message: "Quadro não encontrado." }
  if (board.arquivado) return { ok: true, moved: 0 }
  if (board.padrao) return { ok: false, status: 409, error: "QUADRO_PADRAO", message: "O quadro padrão não pode ser arquivado." }
  if (board.entradaDeLeads) {
    return { ok: false, status: 409, error: "QUADRO_ENTRADA", message: "Escolha outro quadro de entrada de leads antes de arquivar este." }
  }
  await syncEmpresa(prisma, info.ownerId)
  const total = await contarContatosEmpresa(prisma, info, board)
  let dest = null
  let destBoard = null
  if (total > 0) {
    if (!moverParaEtapaId) {
      return {
        ok: false,
        status: 409,
        error: "QUADRO_COM_CONTATOS",
        message: `O quadro "${board.nome}" tem ${total} contato(s) na empresa. Mova-os para outro quadro antes de arquivar.`,
        contatos: total,
      }
    }
    dest = await prisma.crmKanbanStage.findFirst({ where: { id: String(moverParaEtapaId), userId: info.ownerId } })
    destBoard = dest ? await quadros.boardOfStage(prisma, dest) : null
    if (!dest || !destBoard || destBoard.id === board.id || destBoard.arquivado) {
      return { ok: false, status: 409, error: "ETAPA_DESTINO_INVALIDA", message: "Escolha uma etapa de outro quadro ativo para receber os contatos." }
    }
  }
  let moved = 0
  // Vendedores primeiro, dono por último (se algo falhar no meio, o quadro do dono continua ativo).
  const ordem = [...info.memberIds.filter((id) => id !== info.ownerId), info.ownerId]
  for (const uid of ordem) {
    const b = await boardInAccount(prisma, uid, board)
    if (!b || b.arquivado) continue
    let destId = null
    if (dest && (await quadros.countConversationsInBoard(prisma, b)) > 0) {
      const db = await boardInAccount(prisma, uid, destBoard)
      if (!db) return { ok: false, status: 409, error: "ETAPA_DESTINO_INVALIDA", message: "Quadro de destino não existe para um vendedor." }
      destId = (await ensureStageByName(prisma, db, dest)).id
    }
    const r = await quadros.archiveQuadro(prisma, uid, b.id, { moverParaEtapaId: destId })
    if (!r.ok) return { ...r, status: 409 }
    moved += r.moved || 0
  }
  return { ok: true, moved }
}

/**
 * Etapas dos quadros da empresa (o dono editando em "Estágios"): repete a mudança nos espelhos.
 * Principal nunca é propagado (cada conta continua com as suas etapas, como hoje).
 */
async function propagarEtapa(prisma, ownerStage, { acao, nomeAntes = null } = {}) {
  if (!ownerStage?.quadroId) return
  const board = await prisma.crmQuadro.findUnique({ where: { id: ownerStage.quadroId } })
  if (!board || board.padrao || quadros.isMirrorBoard(board)) return
  const info = await orgInfo(prisma, ownerStage.userId)
  if (info.ownerId !== ownerStage.userId) return
  const key = quadros.boardKey(board)
  const mirrors = await prisma.crmQuadro.findMany({ where: { chave: key, padrao: false, userId: { in: info.memberIds }, NOT: { id: board.id } } })
  for (const mb of mirrors) {
    if (mb.naEquipe === false && acao !== "excluir") continue // fora da equipe: não ganha etapas
    const stages = await quadros.listBoardStages(prisma, mb.userId, mb)
    const ref = nameKey(nomeAntes != null ? nomeAntes : ownerStage.name)
    const hit = stages.find((s) => nameKey(s.name) === ref)
    if (acao === "criar") {
      if (!hit) await ensureStageByName(prisma, mb, ownerStage)
    } else if (acao === "editar") {
      if (hit) {
        if (ownerStage.isDefault && !hit.isDefault) {
          await prisma.crmKanbanStage.updateMany({ where: quadros.boardStageWhere(mb), data: { isDefault: false } })
        }
        await prisma.crmKanbanStage.update({
          where: { id: hit.id },
          data: { name: ownerStage.name, color: ownerStage.color, isDefault: ownerStage.isDefault },
        })
      } else {
        await ensureStageByName(prisma, mb, ownerStage)
      }
    } else if (acao === "excluir") {
      if (hit && stages.length > 1) await prisma.crmKanbanStage.delete({ where: { id: hit.id } })
    }
  }
}

/** Reordenação do dono: aplica a mesma ordem (por nome) nas etapas dos espelhos dos quadros da empresa. */
async function propagarOrdem(prisma, ownerId) {
  const info = await orgInfo(prisma, ownerId)
  if (info.ownerId !== ownerId) return
  const boards = await prisma.crmQuadro.findMany({ where: { userId: ownerId, padrao: false } })
  for (const ob of boards) {
    const order = (await quadros.listBoardStages(prisma, ownerId, ob)).map((s) => nameKey(s.name))
    const mirrors = await prisma.crmQuadro.findMany({
      where: { chave: quadros.boardKey(ob), padrao: false, userId: { in: info.memberIds }, NOT: { id: ob.id } },
    })
    for (const mb of mirrors) {
      const stages = await quadros.listBoardStages(prisma, mb.userId, mb)
      const sorted = [...stages].sort((a, b) => {
        const ia = order.indexOf(nameKey(a.name))
        const ib = order.indexOf(nameKey(b.name))
        return (ia < 0 ? 1e6 + a.sortOrder : ia) - (ib < 0 ? 1e6 + b.sortOrder : ib)
      })
      const ups = sorted.map((s, i) => (s.sortOrder !== i ? prisma.crmKanbanStage.update({ where: { id: s.id }, data: { sortOrder: i } }) : null)).filter(Boolean)
      if (ups.length) await prisma.$transaction(ups)
    }
  }
}

module.exports = {
  PERM_USAR,
  PERM_EDITAR,
  podeEditarEspelho,
  equipeDoQuadro,
  vendedoresDaEmpresa,
  definirEquipeQuadro,
  etapaDoDonoEquivalente,
  quadroDoDono,
  orgInfo,
  boardInAccount,
  ensureStageByName,
  syncEmpresa,
  criarQuadroEmpresa,
  atualizarQuadroEmpresa,
  reordenarQuadrosEmpresa,
  desarquivarQuadroEmpresa,
  arquivarQuadroEmpresa,
  contarContatosEmpresa,
  propagarEtapa,
  propagarOrdem,
}

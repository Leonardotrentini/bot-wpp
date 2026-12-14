/**
 * Limpeza de produção dos QUADROS (auditoria de 13/12/2026). Separado, idempotente.
 *
 *   SIMULAR (padrão; transação READ ONLY, nada é gravado):
 *     DATABASE_URL=... node scripts/_quadros-limpeza-prod.js
 *   APLICAR (grava; antes salva backup JSON das linhas afetadas):
 *     DATABASE_URL=... node scripts/_quadros-limpeza-prod.js --aplicar [--backup-dir=./backups]
 *
 * Faz só isto:
 *  a) Apaga as 8 etapas criadas por engano na conta do George (quadro "Agente IA" em que ele está FORA da equipe),
 *     cada uma só se: pertence ao George, está num espelho com naEquipe=false, 0 contatos, nenhuma etiqueta WhatsApp,
 *     e nenhum fluxo, agente (rascunho ou versão) ou outro JSON pequeno do banco cita o id.
 *  b) Cria o quadro Principal (id qdp_<userId>) para conta que tem etapas sem quadro e nenhum Principal, e liga a ele
 *     as etapas sem quadro (ids, nomes e ordem intactos). Escopo: só contas de empresas/contas com quadros ligados
 *     (contas sem a flag ficam como estão: lá "sem quadro" é o comportamento esperado).
 *  c) Regra de tags (docs/QUADROS.md): a tag ATENDIMENTO HUMANO criada pelo dono da Baseset passa a existir (mesmo
 *     nome e cor) nas contas da empresa que ainda não têm tag com esse nome. Nunca altera tag existente.
 */
const fs = require("fs")
const path = require("path")
const { PrismaClient } = require("@prisma/client")
const quadrosLib = require("../src/lib/crmQuadros")

const APLICAR = process.argv.includes("--aplicar")
const BACKUP_DIR = (process.argv.find((a) => a.startsWith("--backup-dir=")) || "").split("=")[1] || path.join(process.cwd(), "backups")

const GEORGE = "cmrkrlwow0bibs70pzdmkwh6t"
const ETAPAS_GEORGE = [
  "cmxmlo6ab009brz025tyi90mw", // Lead novo
  "cmxmlo6ae009drz02kxkh603g", // Qualificação
  "cmxmlo6ah009frz02vyfp3ahf", // Negociação
  "cmxmlo6ak009hrz02u7w2zqbk", // Orçamento
  "cmxmlo6an009jrz0227gi2p9j", // Venda realizada
  "cmxmlo6ar009lrz02xtcakwtm", // Descarte
  "cmxmlo6au009nrz0272zeew0f", // Não agora
  "cmxmlo6ax009prz025yjfh2bj", // Personalizado
]
const TAG_DONO = "cmxmlok0p00aarz02v88euomb" // ATENDIMENTO HUMANO (conta do Luis, dono da Baseset)
// Tabelas de histórico/mensagens (grandes) que não "apontam" para etapa: não entram na varredura genérica de JSON.
const TABELAS_HISTORICO = new Set(["CrmMessage", "CrmContactActivity", "CrmFlowRun", "CrmFlowRunStep", "AuditLog", "McpAuditLog", "CrmAiAgentLog"])

const prisma = new PrismaClient()

/** Referências às etapas (todas de uma vez: uma varredura por tabela/coluna). Devolve Map id → [motivos]. */
async function referencias(tx, stageIds, jsonCols) {
  const refs = new Map(stageIds.map((id) => [id, []]))
  const add = (txt, motivo) => {
    for (const id of stageIds) if (String(txt).includes(id)) refs.get(id).push(motivo)
  }
  const re = `(${stageIds.join("|")})`
  for (const c of await tx.crmConversation.groupBy({ by: ["kanbanStageId"], where: { kanbanStageId: { in: stageIds } }, _count: true })) {
    refs.get(c.kanbanStageId).push(`${c._count} conversa(s)`)
  }
  for (const l of await tx.crmWhatsappLabelLink.findMany({ where: { stageId: { in: stageIds } }, select: { stageId: true } })) {
    refs.get(l.stageId).push("etiqueta WhatsApp")
  }
  for (const f of await tx.$queryRawUnsafe(`SELECT name, trigger::text || actions::text AS t FROM "CrmFlow" WHERE (trigger::text || actions::text) ~ $1`, re)) add(f.t, `fluxo "${f.name}"`)
  for (const a of await tx.$queryRawUnsafe(`SELECT name, row_to_json(a)::text AS t FROM "CrmAiAgent" a WHERE row_to_json(a)::text ~ $1`, re)) add(a.t, `agente "${a.name}"`)
  for (const v of await tx.$queryRawUnsafe(`SELECT "agentId", version, config::text AS t FROM "CrmAiAgentConfigVersion" WHERE config::text ~ $1`, re)) add(v.t, `versão ${v.version} do agente ${v.agentId}`)
  for (const c of jsonCols) {
    const rows = await tx.$queryRawUnsafe(`SELECT "${c.column}"::text AS t FROM "${c.table}" WHERE "${c.column}"::text ~ $1 LIMIT 20`, re)
    for (const r of rows) add(r.t, `${c.table}.${c.column}`)
  }
  return refs
}

async function colunasJsonPequenas(tx) {
  const cols = await tx.$queryRawUnsafe(`
    SELECT c.table_name AS table, c.column_name AS column, COALESCE(s.n_live_tup, 0)::bigint AS linhas
      FROM information_schema.columns c
      LEFT JOIN pg_stat_user_tables s ON s.relname = c.table_name
     WHERE c.table_schema = 'public' AND c.data_type IN ('json', 'jsonb')`)
  const ja = new Set(["CrmFlow", "CrmAiAgent", "CrmAiAgentConfigVersion"])
  const usar = []
  const puladas = []
  for (const c of cols) {
    if (ja.has(c.table)) continue
    if (TABELAS_HISTORICO.has(c.table) || Number(c.linhas) > 200000) puladas.push(`${c.table}.${c.column} (${c.linhas} linhas)`)
    else usar.push(c)
  }
  return { usar, puladas }
}

async function planejar(tx) {
  const plano = { a_etapas_george: [], b_principal: [], b_fora_do_escopo: 0, c_tag: [], avisos: [] }
  const backup = { geradoEm: new Date().toISOString(), etapas: [], quadros: [], etapasSemQuadro: [], tags: [] }

  // a)
  const { usar, puladas } = await colunasJsonPequenas(tx)
  if (puladas.length) plano.avisos.push(`Varredura genérica de JSON pulou tabelas de histórico/grandes: ${puladas.join("; ")}`)
  const refs = await referencias(tx, ETAPAS_GEORGE, usar)
  for (const id of ETAPAS_GEORGE) {
    const st = await tx.crmKanbanStage.findUnique({ where: { id } })
    if (!st) {
      plano.a_etapas_george.push({ id, acao: "nada", motivo: "já não existe" })
      continue
    }
    const board = st.quadroId ? await tx.crmQuadro.findUnique({ where: { id: st.quadroId } }) : null
    const motivos = []
    if (st.userId !== GEORGE) motivos.push("não é da conta do George")
    if (!board || board.padrao || board.naEquipe !== false) motivos.push("não está num quadro em que o George está fora da equipe")
    motivos.push(...new Set(refs.get(id)))
    plano.a_etapas_george.push({ id, nome: st.name, quadro: board?.nome || null, acao: motivos.length ? "manter" : "apagar", motivo: motivos.join("; ") || "vazia e sem referências" })
    if (!motivos.length) backup.etapas.push(st)
  }

  // b)
  const semQuadro = await tx.$queryRawUnsafe(`
    SELECT s."userId", COUNT(*)::int AS etapas FROM "CrmKanbanStage" s
     WHERE s."quadroId" IS NULL
       AND NOT EXISTS (SELECT 1 FROM "CrmQuadro" q WHERE q."userId" = s."userId" AND q.padrao)
     GROUP BY s."userId"`)
  for (const row of semQuadro) {
    const uid = row.userId
    const m = await tx.organizationMember.findUnique({ where: { userId: uid } })
    const ids = m ? (await tx.organizationMember.findMany({ where: { organizationId: m.organizationId }, select: { userId: true } })).map((x) => x.userId) : [uid]
    const comFlag = await tx.user.count({ where: { id: { in: ids }, quadrosHabilitado: true } })
    if (!comFlag) {
      plano.b_fora_do_escopo++
      continue
    }
    const etapas = await tx.crmKanbanStage.findMany({ where: { userId: uid, quadroId: null }, orderBy: { sortOrder: "asc" } })
    const quadros = await tx.crmQuadro.findMany({ where: { userId: uid } })
    plano.b_principal.push({
      userId: uid,
      criarQuadro: quadrosLib.defaultBoardId(uid),
      entradaDeLeads: !quadros.some((q) => q.entradaDeLeads && !q.arquivado),
      ligarEtapas: etapas.map((e) => `${e.id} ${e.name} (ordem ${e.sortOrder})`),
    })
    backup.etapasSemQuadro.push(...etapas)
    backup.quadros.push(...quadros)
  }

  // c)
  const tag = await tx.crmTag.findUnique({ where: { id: TAG_DONO } })
  if (!tag) plano.avisos.push(`Tag ${TAG_DONO} não encontrada: item c sem efeito.`)
  else {
    const m = await tx.organizationMember.findUnique({ where: { userId: tag.userId } })
    const membros = m ? await tx.organizationMember.findMany({ where: { organizationId: m.organizationId } }) : []
    const dono = membros.find((x) => x.role === "OWNER")
    if (!dono || dono.userId !== tag.userId) plano.avisos.push("A tag não é do dono da empresa: item c sem efeito.")
    else {
      for (const mb of membros) {
        if (mb.userId === tag.userId) continue
        const ex = await tx.crmTag.findFirst({ where: { userId: mb.userId, name: { equals: tag.name, mode: "insensitive" } } })
        plano.c_tag.push({ userId: mb.userId, tag: tag.name, cor: tag.color, acao: ex ? "nada" : "criar", motivo: ex ? `já tem (${ex.id})` : "não tem" })
        if (ex) backup.tags.push(ex)
      }
    }
  }
  return { plano, backup, tag }
}

async function main() {
  if (!APLICAR) {
    const out = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
        return planejar(tx)
      },
      { timeout: 600000, maxWait: 30000 },
    )
    console.log(JSON.stringify({ modo: "SIMULAÇÃO (nada gravado)", ...out.plano }, null, 2))
    return
  }
  const res = await prisma.$transaction(
    async (tx) => {
      const { plano, backup, tag } = await planejar(tx)
      fs.mkdirSync(BACKUP_DIR, { recursive: true })
      const arq = path.join(BACKUP_DIR, `quadros-limpeza-${Date.now()}.json`)
      fs.writeFileSync(arq, JSON.stringify({ plano, backup }, null, 2))
      const feito = { backup: arq, etapasApagadas: 0, principaisCriados: 0, etapasLigadas: 0, tagsCriadas: 0 }
      const apagar = plano.a_etapas_george.filter((x) => x.acao === "apagar").map((x) => x.id)
      if (apagar.length) {
        const r = await tx.crmKanbanStage.deleteMany({ where: { id: { in: apagar }, userId: GEORGE, conversations: { none: {} } } })
        feito.etapasApagadas = r.count
      }
      for (const b of plano.b_principal) {
        const antes = await tx.crmKanbanStage.count({ where: { userId: b.userId, quadroId: null } })
        await quadrosLib.ensureQuadros(tx, b.userId)
        feito.principaisCriados++
        feito.etapasLigadas += antes - (await tx.crmKanbanStage.count({ where: { userId: b.userId, quadroId: null } }))
      }
      for (const c of plano.c_tag.filter((x) => x.acao === "criar")) {
        await tx.crmTag.create({ data: { userId: c.userId, name: tag.name, color: tag.color } })
        feito.tagsCriadas++
      }
      return { plano, feito }
    },
    { timeout: 600000, maxWait: 30000 },
  )
  console.log(JSON.stringify({ modo: "APLICADO", ...res }, null, 2))
}

main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())

/**
 * "Duplicar para outro número": cópia fiel de um agente para outra conta da MESMA empresa.
 *
 * O duplicar comum zera etapas, atalhos permitidos e avisos (serve também para outra empresa). Aqui tudo é mantido
 * e o que pertence à conta de origem (etapas do Kanban, quadro, fluxos, atalhos, campos) é trocado pelo
 * equivalente da conta nova, pelo nome. O que não existe lá sai da cópia e volta em `avisos`.
 * A cópia nasce desligada e só vale para conversas criadas a partir de agora. O agente de origem não muda.
 */

const cfgLib = require("./config")
const store = require("./store")
const quadros = require("../crmQuadros")

const nomeDe = (v) => String(v || "").trim().toLowerCase()

/** Troca, em qualquer lugar da config, cada id conhecido pelo equivalente (null = tira da lista / limpa o campo). */
function trocarIds(value, mapa) {
  if (typeof value === "string") return mapa.has(value) ? mapa.get(value) : value
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" && mapa.has(v) ? mapa.get(v) : trocarIds(v, mapa))).filter((v) => v !== null)
  if (value && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trocarIds(v, mapa)]))
  return value
}

/** Config da cópia + avisos. Só leitura. */
async function configParaConta(prisma, { config, targetUserId, now = new Date() }) {
  const cfg = JSON.parse(JSON.stringify(cfgLib.normalizeConfig(config)))
  const origem = (cfg.escopo.contas || []).filter((u) => u !== targetUserId)
  const contas = [...origem, targetUserId]
  const [etapas, fluxos, atalhos, campos, conexao, alvo] = await Promise.all([
    prisma.crmKanbanStage.findMany({ where: { userId: { in: contas } }, orderBy: { sortOrder: "asc" } }),
    prisma.crmFlow.findMany({ where: { userId: { in: contas } }, select: { id: true, userId: true, name: true } }),
    prisma.crmQuickReply.findMany({ where: { userId: { in: contas } }, select: { id: true, userId: true, shortcut: true } }),
    prisma.crmCustomFieldDef.findMany({ where: { userId: targetUserId }, select: { key: true } }),
    prisma.whatsAppConnection.findFirst({ where: { userId: targetUserId }, select: { phone: true, phoneDigits: true, connected: true } }),
    prisma.user.findUnique({ where: { id: targetUserId }, select: { name: true } }),
  ])
  const nomeConta = alvo?.name || "a conta escolhida"
  // Quadro da empresa: dono e vendedores têm espelhos com a mesma chave.
  const qOrigem = cfg.funil.quadroId ? await prisma.crmQuadro.findUnique({ where: { id: cfg.funil.quadroId }, select: { id: true, chave: true } }) : null
  const quadro = await quadros.agentBoardFor(prisma, { funil: { ...cfg.funil, quadroId: qOrigem?.chave || cfg.funil.quadroId } }, targetUserId)
  const temQuadros = quadro ? (await prisma.crmQuadro.count({ where: { userId: targetUserId } })) > 1 : false
  const doQuadro = etapas.filter((e) => e.userId === targetUserId && (!quadro || e.quadroId === quadro.id || (!e.quadroId && quadro.padrao)))
  const porNome = new Map([...doQuadro].reverse().map((e) => [nomeDe(e.name), e.id]))

  const mapa = new Map()
  for (const e of etapas) if (e.userId !== targetUserId) mapa.set(e.id, porNome.get(nomeDe(e.name)) || null)
  for (const f of fluxos) if (f.userId !== targetUserId) mapa.set(f.id, fluxos.find((x) => x.userId === targetUserId && nomeDe(x.name) === nomeDe(f.name))?.id || null)
  // Atalho permitido vale por nome: o motor procura na conta do agente e, se não achar, na do dono.
  for (const q of atalhos) if (q.userId !== targetUserId) mapa.set(q.id, q.shortcut)
  for (const u of origem) mapa.set(u, targetUserId)

  const nova = trocarIds(cfg, mapa)
  nova.escopo.contas = [targetUserId]
  nova.escopo.cutoverAfter = now.toISOString()
  nova.funil.quadroId = quadro && !quadro.padrao ? quadro.id : null
  for (const s of nova.funil.estagios) if (!s.etapaId) s.etapaId = porNome.get(nomeDe(s.etapaNome || s.nome)) || null
  const chaves = new Set(campos.map((c) => c.key))
  for (const c of nova.ficha.campos) if (c.campoKey && !chaves.has(c.campoKey)) c.campoKey = null

  const avisos = []
  const semEtapa = nova.funil.estagios.filter((s) => !s.etapaId).map((s) => s.nome)
  if (semEtapa.length) avisos.push(`Faltam etapas no Kanban de ${nomeConta}: ${semEtapa.join(", ")}. Abra a cópia, aba Funil, e crie as que faltam.`)
  if (quadro && temQuadros && !quadro.entradaDeLeads) {
    avisos.push(`Os leads novos de ${nomeConta} não entram no quadro "${quadro.nome}", e o agente só atende quem está nele. Para atender todos, marque "${quadro.nome}" como quadro de entrada desta conta.`)
  }
  if (!conexao?.connected) avisos.push(`O WhatsApp de ${nomeConta} não está conectado.`)
  const fone = String(conexao?.phoneDigits || conexao?.phone || "").replace(/\D/g, "")
  if (fone.length >= 10 && nova.alertas.destinatarios.some((d) => String(d.telefone || "").replace(/\D/g, "").endsWith(fone.slice(-8)))) {
    avisos.push("Um dos avisos vai para o próprio número que o agente atende. Troque o destinatário na aba Alertas.")
  }
  return { config: nova, avisos, completa: !semEtapa.length }
}

/** Cria a cópia (desligada) e, se nada ficou faltando, já publica a v1 para o interruptor funcionar. */
async function duplicarParaConta(prisma, { agentId, organizationId, targetUserId, name = null, actor, actorName = null, now = new Date() }) {
  const src = await store.getAgentForOrg(prisma, agentId, organizationId)
  const { memberUserIds, sdrUserId } = await store.validationContext(prisma, organizationId)
  if (!memberUserIds.includes(targetUserId)) throw store.httpError(400, "VALIDATION", "Escolha uma conta desta empresa.")
  if (targetUserId === sdrUserId) throw store.httpError(400, "VALIDATION", "Esta conta é atendida pelo SDR Vesto.")
  // O que está no ar é "o mesmo agente"; rascunho só quando nunca foi publicado.
  const base = (await store.publishedConfig(prisma, src)) || src.draftConfig
  if (!base) throw store.httpError(400, "VALIDATION", "Este agente ainda não tem configuração para copiar.")
  if ((base.escopo?.contas || []).includes(targetUserId)) throw store.httpError(400, "VALIDATION", "Este agente já atende essa conta.")
  const { config, avisos, completa } = await configParaConta(prisma, { config: base, targetUserId, now })
  let agent = await store.createAgent(prisma, { organizationId, ownerUserId: src.userId, name: name || `${src.name} (cópia)`, config, manterVinculos: true, actor })
  let publicada = false
  if (completa) {
    try {
      agent = (await store.publish(prisma, { agentId: agent.id, organizationId, note: `Cópia de "${src.name}"`, actor, actorName })).agent
      publicada = true
    } catch (err) {
      if (err?.code !== "INVALID") throw err
      avisos.push(`A cópia ficou em rascunho: ${err.errors?.[0]?.msg || err.message}`)
    }
  }
  return { agent, avisos, publicada }
}

module.exports = { configParaConta, duplicarParaConta, trocarIds }

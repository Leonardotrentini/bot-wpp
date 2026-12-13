/**
 * Fase 1 — agentes v2: rascunho/publicar/versões, chaves por empresa sem fallback, escopo isolado por empresa.
 * Roda sem banco e sem rede:  node scripts/test-agents-fase1.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-fase1"
// Chaves "da Vesto" no ambiente: nenhum agente v2 pode usá-las.
process.env.ANTHROPIC_API_KEY = "sk-ant-ENV-VESTO-NAO-USAR"
process.env.OPENAI_API_KEY = "sk-ENV-VESTO-NAO-USAR"

const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const store = require("../src/lib/agents/store")
const creds = require("../src/lib/agents/credentials")
const cfgLib = require("../src/lib/agents/config")
const { VESTO_USER_ID } = require("../src/lib/crmAiSdrConfig")

const { check, done } = makeChecker("Fase 1 (dados, chaves, escopo)")

const ORG_A = "org_baseset"
const ORG_B = "org_outra"
const A_OWNER = "u_baseset_dono"
const A_ALE = "u_alessandra"
const B_USER = "u_outra"

function seed() {
  return createDb({
    organizationMember: [
      { id: "m1", organizationId: ORG_A, userId: A_OWNER, role: "OWNER" },
      { id: "m2", organizationId: ORG_A, userId: A_ALE, role: "SELLER" },
      { id: "m3", organizationId: ORG_B, userId: B_USER, role: "OWNER" },
      { id: "m4", organizationId: "org_vesto", userId: VESTO_USER_ID, role: "OWNER" },
    ],
    whatsAppConnection: [
      { id: "c1", userId: A_ALE, phone: "5511911112222", phoneDigits: "5511911112222", status: "CONNECTED" },
      { id: "c2", userId: B_USER, phone: "5521933334444", phoneDigits: "5521933334444", status: "CONNECTED" },
    ],
  })
}

const okFetch = async () => ({ ok: true, status: 200, json: async () => ({}) })
const badFetch = async () => ({ ok: false, status: 401, json: async () => ({}) })

async function main() {
  const { prisma, t } = seed()

  // ── criar a partir do template ──
  const agent = await store.createAgent(prisma, { organizationId: ORG_A, ownerUserId: A_OWNER, name: "Ana Baseset", templateKey: "atacado_moda", actor: A_OWNER })
  check("nasce v2 e desligado", agent.engine === "v2" && agent.status === "desligado" && agent.enabled === false)
  check("nasce sem versão publicada", agent.publishedVersion == null)
  const draft0 = cfgLib.normalizeConfig(agent.draftConfig)
  check("template traz 8 estágios", draft0.funil.estagios.length === 8, draft0.funil.estagios.map((s) => s.key))
  check("template marca Orçamento como humano", draft0.funil.estagios.find((s) => s.key === "orcamento").quemAtua === "humano")
  check("template tem critério QUALIFICADO explícito", draft0.funil.qualificado.ativo && draft0.funil.qualificado.criterio.length > 20)
  check("template personalizado põe ATENDIMENTO HUMANO", draft0.humano.gatilhos.find((g) => g.key === "personalizado").acao.tags.includes("ATENDIMENTO HUMANO"))
  check("template é cópia independente", draft0 !== cfgLib.templateAtacadoModa() && JSON.stringify(cfgLib.templateAtacadoModa().identidade) === JSON.stringify(draft0.identidade))

  // ── escopo: conta de outra empresa e conta do SDR são recusadas ──
  let r = await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, patch: { escopo: { contas: [B_USER] } }, actor: A_OWNER })
  check("conta de outra empresa vira erro", r.errors.some((e) => e.path === "escopo.contas" && /fora desta empresa/.test(e.msg)))
  r = await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, patch: { escopo: { contas: [VESTO_USER_ID] } }, actor: A_OWNER })
  check("conta do SDR Vesto vira erro", r.errors.some((e) => /SDR Vesto/.test(e.msg)))

  // ── publicar com erro falha; nada muda no ar ──
  let threw = null
  try {
    await store.publish(prisma, { agentId: agent.id, organizationId: ORG_A, actor: A_OWNER })
  } catch (err) {
    threw = err
  }
  check("publicar com erro é recusado", threw?.code === "INVALID" && threw.errors.length > 0)
  check("continua sem versão publicada", (await prisma.crmAiAgent.findFirst({ where: { id: agent.id } })).publishedVersion == null)

  // ── alerta para número conectado no CRM vira aviso ──
  r = await store.saveDraft(prisma, {
    agentId: agent.id,
    organizationId: ORG_A,
    patch: { escopo: { contas: [A_ALE], piloto: { ativo: true, telefones: ["5511999990001", "5511999990002"] } }, alertas: { destinatarios: [{ nome: "Dono", telefone: "5521933334444", tipos: ["*"] }] } },
    actor: A_OWNER,
  })
  check("rascunho válido", r.errors.length === 0, r.errors)
  check("aviso de destinatário que é instância do CRM", r.warnings.some((w) => /instância/.test(w.msg)))

  // ── publicar v1 ──
  const p1 = await store.publish(prisma, { agentId: agent.id, organizationId: ORG_A, note: "primeira", actor: A_OWNER })
  check("publica v1", p1.version === 1 && p1.agent.publishedVersion === 1)
  check("escopo espelhado na publicação", JSON.stringify(p1.agent.scopeUserIds) === JSON.stringify([A_ALE]))

  // ── rascunho muda, publicado não ──
  await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_A, patch: { identidade: { nome: "Bia" } }, actor: A_OWNER })
  const a1 = await prisma.crmAiAgent.findFirst({ where: { id: agent.id } })
  const pub1 = await store.publishedConfig(prisma, a1)
  check("publicado segue com o nome antigo", pub1.identidade.nome === "Ana")
  const d = await store.draftDiff(prisma, { agentId: agent.id, organizationId: ORG_A })
  check("diff mostra a troca de nome", d.changes.some((c) => c.path === "identidade.nome" && c.antes === "Ana" && c.depois === "Bia"))

  let noChange = null
  const p2 = await store.publish(prisma, { agentId: agent.id, organizationId: ORG_A, actor: A_OWNER })
  check("publica v2", p2.version === 2)
  try {
    await store.publish(prisma, { agentId: agent.id, organizationId: ORG_A, actor: A_OWNER })
  } catch (err) {
    noChange = err
  }
  check("publicar sem mudança é recusado", noChange?.code === "NO_CHANGES")

  // ── rollback em 1 clique ──
  const rb = await store.restore(prisma, { agentId: agent.id, organizationId: ORG_A, version: 1, actor: A_OWNER })
  const a3 = await prisma.crmAiAgent.findFirst({ where: { id: agent.id } })
  const pub3 = await store.publishedConfig(prisma, a3)
  check("rollback cria v3", rb.version === 3 && a3.publishedVersion === 3)
  check("v3 é igual à v1", cfgLib.diffConfigs(pub1, pub3).length === 0)
  const versions = await store.listVersions(prisma, { agentId: agent.id, organizationId: ORG_A })
  check("histórico com 3 versões e origem do rollback", versions.length === 3 && versions[0].restoredFrom === 1)

  // ── isolamento: outra empresa não enxerga o agente ──
  let iso = null
  try {
    await store.getAgentForOrg(prisma, agent.id, ORG_B)
  } catch (err) {
    iso = err
  }
  check("empresa B recebe 404 no agente da A", iso?.status === 404)
  iso = null
  try {
    await store.saveDraft(prisma, { agentId: agent.id, organizationId: ORG_B, patch: { identidade: { nome: "X" } }, actor: B_USER })
  } catch (err) {
    iso = err
  }
  check("empresa B não edita rascunho da A", iso?.status === 404)

  // ── sem chave da empresa não liga (mesmo com chaves no ambiente) ──
  let nr = null
  try {
    await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG_A, status: "auto", actor: A_OWNER })
  } catch (err) {
    nr = err
  }
  check("sem chave Anthropic da empresa não liga", nr?.code === "NOT_READY" && nr.reasons.some((x) => /Anthropic/.test(x)), nr?.reasons)
  check("sem chave OpenAI o áudio aparece como motivo", nr?.reasons?.some((x) => /áudio/.test(x)))
  const keysNone = await creds.resolveOrgKeys(prisma, ORG_A)
  check("resolveOrgKeys não usa ANTHROPIC_API_KEY do ambiente", keysNone.anthropic === null)
  check("resolveOrgKeys não usa OPENAI_API_KEY do ambiente", keysNone.openai === null)

  // ── chaves: validação e armazenamento cifrado ──
  let bad = null
  try {
    await creds.saveKey(prisma, ORG_A, "anthropic", "sk-errada-123456", { fetchImpl: okFetch })
  } catch (err) {
    bad = err
  }
  check("chave Anthropic sem prefixo é recusada", bad?.code === "VALIDATION")
  const inval = await creds.saveKey(prisma, ORG_A, "anthropic", "sk-ant-api03-INVALIDA-0000", { fetchImpl: badFetch })
  check("chave recusada pela API fica marcada como inválida", inval.anthropic.status === "invalida")
  const saved = await creds.saveKey(prisma, ORG_A, "anthropic", "sk-ant-api03-BASESET-abcd", { fetchImpl: okFetch })
  await creds.saveKey(prisma, ORG_A, "openai", "sk-proj-BASESET-wxyz", { fetchImpl: okFetch })
  const row = t("organizationAgentKeys").find((x) => x.organizationId === ORG_A)
  check("chave salva cifrada (texto puro não aparece)", !JSON.stringify(row).includes("BASESET-abcd") && saved.anthropic.last4 === "abcd")
  const keysA = await creds.resolveOrgKeys(prisma, ORG_A)
  check("resolve a chave da própria empresa", keysA.anthropic === "sk-ant-api03-BASESET-abcd" && keysA.openai === "sk-proj-BASESET-wxyz")
  const keysB = await creds.resolveOrgKeys(prisma, ORG_B)
  check("empresa B não herda chave da A", keysB.anthropic === null && keysB.openai === null)

  const on = await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG_A, status: "auto", actor: A_OWNER })
  check("com chaves e publicado, liga", on.status === "auto" && on.enabled === true)

  // ── roteamento por conta, isolado por empresa ──
  store.invalidate()
  const found = await store.findActiveAgentForUser(prisma, A_ALE)
  check("conta da Alessandra encontra o agente", found?.agent?.id === agent.id && found.config.identidade.nome === "Ana")
  check("conta da outra empresa não encontra", (await store.findActiveAgentForUser(prisma, B_USER)) === null)
  // escopo adulterado no banco (conta de B) continua isolado
  const rowA = t("crmAiAgent").find((x) => x.id === agent.id)
  rowA.scopeUserIds = [A_ALE, B_USER]
  store.invalidate()
  check("escopo adulterado com conta de B é ignorado", (await store.findActiveAgentForUser(prisma, B_USER)) === null)
  rowA.scopeUserIds = [A_ALE]
  store.invalidate()

  // ── kill switch: desligar sempre funciona ──
  const off = await store.setStatus(prisma, { agentId: agent.id, organizationId: ORG_A, status: "desligado", actor: A_OWNER })
  store.invalidate()
  check("desliga na hora", off.status === "desligado" && (await store.findActiveAgentForUser(prisma, A_ALE)) === null)

  // ── agente antigo migra como desligado ──
  const legacy = await prisma.crmAiAgent.create({
    data: { userId: A_OWNER, organizationId: ORG_A, name: "Antigo", enabled: true, systemPrompt: "Seja gentil.", engine: "legacy", knowledgeText: "Preço X", handoffKeywords: ["humano"] },
  })
  const migrated = await store.migrateLegacy(prisma, { legacyId: legacy.id, organizationId: ORG_A, actor: A_OWNER })
  const mcfg = cfgLib.normalizeConfig(migrated.draftConfig)
  check("migrado nasce v2 desligado", migrated.engine === "v2" && migrated.status === "desligado")
  check("migrado leva instruções, base e gatilho", mcfg.identidade.instrucoes === "Seja gentil." && /Preço X/.test(mcfg.conhecimento.texto) && mcfg.humano.gatilhos.some((g) => g.key === "pediu_humano"))
  check("antigo fica desligado", t("crmAiAgent").find((x) => x.id === legacy.id).enabled === false)

  // ── exportar e importar: cópia sem nada da origem ──
  const stripped = cfgLib.stripForCopy(pub3)
  check("export tira contas, telefones e alertas", stripped.escopo.contas.length === 0 && stripped.escopo.piloto.telefones.length === 0 && stripped.alertas.destinatarios.length === 0)
  const imported = await store.createAgent(prisma, { organizationId: ORG_B, ownerUserId: B_USER, name: "Importado", config: pub3, actor: B_USER })
  const icfg = cfgLib.normalizeConfig(imported.draftConfig)
  check("importado na empresa B não traz a conta da A", imported.organizationId === ORG_B && icfg.escopo.contas.length === 0)

  // ── auditoria ──
  const acts = t("crmAiAgentAudit").filter((x) => x.agentId === agent.id).map((x) => x.action)
  check("auditoria registra criar/salvar/publicar/restaurar/status", ["criar_agente", "salvar_rascunho", "publicar", "restaurar_versao", "status"].every((a) => acts.includes(a)), acts)

  done()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

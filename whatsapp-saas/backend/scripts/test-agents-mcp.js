/**
 * Fase 8 — MCP dos agentes: só rascunho, nunca publica/liga/envia, auditado, isolado por empresa.
 * Sem banco e sem rede:  node scripts/test-agents-mcp.js
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "teste-segredo-mcp"
process.env.ANTHROPIC_API_KEY = "sk-ant-ENV-VESTO-NAO-USAR"

const { createDb, makeChecker } = require("./lib/fakePrismaAgents")
const { encryptApiKey } = require("../src/lib/crmAiCredentials")

const db = createDb({
  organizationMember: [
    { id: "m1", organizationId: "org_a", userId: "dono_a", role: "OWNER" },
    { id: "m2", organizationId: "org_a", userId: "vend_a", role: "SELLER" },
    { id: "m3", organizationId: "org_b", userId: "dono_b", role: "OWNER" },
  ],
  organizationAgentKeys: [{ id: "k", organizationId: "org_a", anthropicKeyEnc: encryptApiKey("sk-ant-api03-EMPRESA-A-9999"), anthropicLast4: "9999" }],
  crmKanbanStage: [{ id: "st1", userId: "dono_a", name: "Novo", sortOrder: 0 }],
})
// O módulo usa o prisma global: troca pelo banco em memória antes de carregar.
require.cache[require.resolve("../src/lib/prisma")] = { id: "prisma", filename: "prisma", loaded: true, exports: { prisma: db.prisma } }

const tools = require("../src/mcp/agentsTools")
const store = require("../src/lib/agents/store")
const { check, done } = makeChecker("MCP dos agentes (só rascunho)")

const calls = []
const fetchImpl = async (url, opts) => {
  calls.push({ url, key: opts?.headers?.["x-api-key"] })
  return { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: "Oi! Como posso ajudar? 😊" }], stop_reason: "end_turn", usage: { input_tokens: 800, output_tokens: 20 }, model: "claude-sonnet-5-5" }) }
}

async function main() {
  // Ferramentas registradas: nenhuma publica, liga ou envia.
  const names = []
  tools.registerAgentTools({ registerTool: (n) => names.push(n) }, "dono_a", { logToolCall: () => {}, textResult: (x) => x })
  check("11 ferramentas registradas", names.length === 11, names)
  check("nenhuma ferramenta de publicar/ligar/enviar", !names.some((n) => /publi|ligar|status|enviar|send|restaur|rollback|excluir|apagar/.test(n)), names)
  check("ferramentas pedidas na seção 17 existem", ["listar_agentes", "ver_agente", "criar_agente_rascunho", "atualizar_rascunho", "diff_rascunho", "testar_agente", "ver_atividade_agente"].every((n) => names.includes(n)))

  const h = tools.handlers({ fetchImpl })

  // Vendedor não cria
  const sell = await h.criar_agente_rascunho("vend_a", { nome: "X" })
  check("vendedor não cria agente", /dono/.test(sell.erro || ""))

  // Dono cria: sempre desligado
  const c = await h.criar_agente_rascunho("dono_a", { nome: "Ana Baseset", template: "atacado_moda", alteracoes: { identidade: { nomeAgente: "Ana", empresa: "Baseset" } } })
  check("cria agente desligado, sem versão publicada", c.criado && c.status === "desligado" && !c.versaoPublicada, c)
  const id = c.id

  // Campos sensíveis bloqueados
  const b1 = await h.atualizar_rascunho("dono_a", { agente_id: id, alteracoes: { escopo: { contas: ["dono_a"] } } })
  check("MCP não muda contas do escopo", b1.codigo === "BLOCKED", b1)
  const b2 = await h.atualizar_rascunho("dono_a", { agente_id: id, alteracoes: { alertas: { destinatarios: [{ telefone: "5511999999999", tipos: ["*"] }] } } })
  check("MCP não muda destinatários de alerta", b2.codigo === "BLOCKED")
  const b3 = await h.atualizar_rascunho("dono_a", { agente_id: id, alteracoes: { escopo: { piloto: { ativo: false } } } })
  check("MCP não desliga o piloto", b3.codigo === "BLOCKED")

  // Edita o rascunho normalmente
  const u = await h.atualizar_rascunho("dono_a", { agente_id: id, alteracoes: { cerebro: { modelo: "claude-sonnet-5-5", modeloInterno: "claude-haiku-5-5" }, identidade: { emoji: "pouco" }, midia: { audio: { ativo: false }, imagem: { ativo: false } } } })
  check("atualiza o rascunho", u.ok === true && u.mudancasNoRascunho > 0, u)

  // Diff
  const d = await h.diff_rascunho("dono_a", { agente_id: id, secao: "identidade" })
  check("diff mostra mudanças do rascunho", d.total > 0 && d.mudancas.some((m) => m.campo === "identidade.empresa" && m.depois === "Baseset"), d.mudancas?.slice(0, 3))

  // Sem chave OpenAI e com áudio ligado, recusaria (testado no fase1); aqui o áudio foi desligado no rascunho.
  // Teste (simulação) com chave da empresa
  const t = await h.testar_agente("dono_a", { agente_id: id, mensagens: [{ de: "lead", texto: "oi" }, { de: "agente", texto: "Oi! Procura pra revenda?" }, { de: "lead", texto: "sim, tenho loja" }] })
  check("testar_agente simula o rascunho", t.ok && t.baloes?.length >= 1, t)
  check("simulação com a chave da empresa (nunca a do ambiente)", calls.length >= 1 && calls.every((x) => x.key === "sk-ant-api03-EMPRESA-A-9999"))

  // Não consegue publicar: estado do agente inalterado
  const row = await db.prisma.crmAiAgent.findUnique({ where: { id } })
  check("depois de tudo: segue desligado e sem versão publicada", row.status === "desligado" && row.publishedVersion == null && row.enabled === false)
  check("nenhuma versão criada pelo MCP", db.t("crmAiAgentConfigVersion").length === 0)
  check("nada no CRM (entregas, mensagens, tags, estados)", ["crmDelivery", "crmMessage", "crmContactTag", "crmAiAgentConvState"].every((x) => db.t(x).length === 0))

  // Publicação pelo painel continua funcionando (humano) e o MCP vê a versão
  // (o escopo é obrigatório para publicar; é preenchido no painel)
  await store.saveDraft(db.prisma, { agentId: id, organizationId: "org_a", patch: { escopo: { contas: ["dono_a"], piloto: { ativo: true, telefones: ["5511988887777"] } } }, actor: "dono_a" })
  await store.publish(db.prisma, { agentId: id, organizationId: "org_a", actor: "dono_a" }).catch((e) => console.log("publish", e.errors || e.message))
  const v = await h.ver_agente("dono_a", { agente_id: id, versao: "publicada" })
  check("ver_agente mostra versão publicada com telefones mascarados", v.versaoPublicada === 1 && v.config.escopo.piloto.telefones[0].includes("•••"), v.config?.escopo)
  check("ver_agente não expõe chave", !JSON.stringify(v).includes("EMPRESA-A-9999") && v.chaves)

  // Isolamento
  const iso = await h.ver_agente("dono_b", { agente_id: id })
  check("empresa B não vê agente da A", iso.codigo === "NOT_FOUND")
  const isoU = await h.atualizar_rascunho("dono_b", { agente_id: id, alteracoes: { identidade: { emoji: "nenhum" } } })
  check("empresa B não edita agente da A", isoU.codigo === "NOT_FOUND")
  const listB = await h.listar_agentes("dono_b", {})
  check("listar_agentes da B vem vazio", listB.agentes.length === 0)

  // Scanner: admin escolhe a empresa por `conta`; escrita só com a trava SCANNER_WRITE_*
  {
    const writeOpen = new Set(["dono_a", "vend_a"])
    const deps = {
      scopeDb: () => null,
      scannerScope: async (_db, conta) => (["dono_a", "vend_a", "dono_b"].includes(conta) ? { ok: true, accountId: conta } : { ok: false, erro: `Conta não encontrada: ${conta}` }),
      checkScannerWriteAllowed: (acc) => (writeOpen.has(acc) ? { ok: true } : { ok: false, erro: `Conta ${acc} não está em SCANNER_WRITE_CONTAS — escrita recusada. Nada foi feito.` }),
    }
    const admin = { userId: "admin_vesto", email: "admin@vesto" }
    const hs = tools.handlers({ fetchImpl, resolveCtx: tools.scannerResolver(admin, deps), channel: "mcp_scanner" })
    const la = await hs.listar_agentes(admin, { conta: "vend_a" })
    check("scanner: conta de vendedor resolve a empresa A", Array.isArray(la.agentes) && la.agentes.some((a) => a.id === id), la)
    const lb = await hs.listar_agentes(admin, { conta: "dono_b" })
    check("scanner: conta da B só vê agentes da B", Array.isArray(lb.agentes) && !lb.agentes.some((a) => a.id === id))
    const nf = await hs.listar_agentes(admin, { conta: "nao_existe" })
    check("scanner: conta inexistente é recusada", /não encontrada/.test(nf.erro || ""))
    const cs = await hs.criar_agente_rascunho(admin, { conta: "dono_a", nome: "Criado pelo Scanner" })
    const created = db.t("crmAiAgent").find((a) => a.id === cs.id)
    check("scanner: cria rascunho na empresa da conta, desligado", created && created.organizationId === "org_a" && created.status === "desligado", cs)
    check("scanner: dono do agente é o dono da empresa", created && created.userId === "dono_a")
    const lockB = await hs.criar_agente_rascunho(admin, { conta: "dono_b", nome: "Não pode" })
    check("scanner: escrita fora de SCANNER_WRITE_CONTAS é recusada", /SCANNER_WRITE_CONTAS/.test(lockB.erro || "") && !db.t("crmAiAgent").some((a) => a.name === "Não pode"))
    const lockT = await hs.testar_agente(admin, { conta: "dono_b", agente_id: id, mensagens: [{ de: "lead", texto: "oi" }] })
    check("scanner: testar (gasta a chave) também respeita a trava", /SCANNER_WRITE_CONTAS/.test(lockT.erro || ""))
    const blocked = await hs.atualizar_rascunho(admin, { conta: "dono_a", agente_id: id, alteracoes: { escopo: { contas: ["dono_a"] } } })
    check("scanner: contas/piloto/alertas continuam bloqueados", /Pelo MCP não dá/.test(blocked.erro || ""))
    const crossB = await hs.ver_agente(admin, { conta: "dono_b", agente_id: id })
    check("scanner: agente da A não aparece pela conta da B", Boolean(crossB.erro))
    const sa = db.t("crmAiAgentAudit").filter((a) => a.channel === "mcp_scanner")
    check("scanner: chamadas auditadas com canal mcp_scanner e ator admin", sa.length >= 8 && sa.every((a) => a.actor === "admin_vesto"), sa.map((a) => [a.action, a.actor]))
    check("scanner: nenhuma ferramenta de publicar/ligar/enviar", !tools.AGENT_TOOL_NAMES.some((n) => /publicar|ligar|enviar|status/.test(n)))
  }

  // Auditoria: toda chamada, inclusive as recusadas
  const audits = db.t("crmAiAgentAudit").filter((a) => a.channel === "mcp")
  check("auditoria registra chamadas MCP", audits.length >= 10, audits.length)
  check("auditoria registra recusas com ok=false", audits.filter((a) => a.ok === false).length >= 6)
  check("auditoria de recusa da B fica sem dados da A", audits.filter((a) => a.actor === "dono_b" && a.ok === false).every((a) => a.organizationId === "org_b"))

  done()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

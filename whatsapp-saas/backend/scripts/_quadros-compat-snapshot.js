/**
 * Retrocompatibilidade (flag desligada): roda as MESMAS chamadas antigas (sem `quadro`) contra uma árvore de código
 * (main ou branch) e grava as saídas normalizadas em JSON.
 *   node compat-snapshot.js <backendRoot> <out.json>
 * DATABASE_URL precisa ser local. Nenhuma rede: Anthropic interceptada com resposta fixa (request gravado).
 */
const path = require("path")
const fs = require("fs")
const root = path.resolve(process.argv[2])
const outFile = process.argv[3]
const url = String(process.env.DATABASE_URL || "")
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) throw new Error("DATABASE_URL precisa ser local")
process.env.DATABASE_URL_READONLY = url
process.env.JWT_SECRET = "compat-local"
const VESTO = process.env.COMPAT_VESTO_ID || "u_vesto_oficial"
process.env.AI_SDR_USER_ID = VESTO
process.env.ANTHROPIC_API_KEY = "sk-ant-fake-local"
process.env.IG_TOOL_ALLOWED_ORG_ID = process.env.COMPAT_ORG || "org_a"
const T0 = Date.now()

const anthropicReqs = []
const realFetch = global.fetch
global.fetch = async (input, init) => {
  const u = String(input?.url || input)
  if (u.includes("api.anthropic.com")) {
    anthropicReqs.push(JSON.parse(init?.body || "null"))
    return new Response(
      JSON.stringify({
        id: "msg_local",
        type: "message",
        role: "assistant",
        model: "fixo",
        content: [{ type: "text", text: "Oi! Tudo bem? Me conta mais do seu negócio." }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )
  }
  if (/^http:\/\/127\.0\.0\.1:/.test(u)) return realFetch(input, init)
  throw new Error(`rede bloqueada: ${u}`)
}

const req = (p) => require(path.join(root, p))
const express = req("node_modules/express")
const jwt = req("node_modules/jsonwebtoken")
const { Client } = req("node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js")
const { InMemoryTransport } = req("node_modules/@modelcontextprotocol/sdk/dist/cjs/inMemory.js")
const { prisma } = req("src/lib/prisma")
const { createCrmRouter } = req("src/routes/crm")
const { createCrmMcpServer } = req("src/mcp/createServer")
const { createScannerMcpServer } = req("src/mcp/scanner/createScannerServer")
const funnel = req("src/lib/crmFunnelMetrics")

function norm(v) {
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && Date.parse(v) >= T0 - 5000) return "<agora>"
    if (/^c[a-z0-9]{24}$/.test(v)) return "<cuid>"
    return v
  }
  if (Array.isArray(v)) return v.map(norm)
  if (v && typeof v === "object") {
    const o = {}
    for (const k of Object.keys(v)) {
      if (["ms", "duracao_ms", "elapsedMs", "gerado_em", "geradoEm", "now", "agora"].includes(k)) continue
      o[k] = norm(v[k])
    }
    return o
  }
  return v
}

async function mcpClient(server) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  const client = new Client({ name: "compat", version: "1" })
  await client.connect(b)
  return client
}
async function call(client, name, args) {
  try {
    const r = await client.callTool({ name, arguments: args })
    const txt = r?.content?.[0]?.text
    try {
      return norm(JSON.parse(txt))
    } catch {
      return norm(txt)
    }
  } catch (err) {
    return { excecao: String(err?.message || err).slice(0, 200) }
  }
}

async function main() {
  const out = { contas: {}, sdr: {}, ferramentas: {} }
  const app = express()
  app.use(express.json())
  app.use("/api/crm", createCrmRouter({ io: { to: () => ({ emit() {} }), emit() {} } }))
  const server = await new Promise((r) => {
    const s = app.listen(0, () => r(s))
  })
  const base = `http://127.0.0.1:${server.address().port}/api/crm`

  const users = await prisma.user.findMany({ select: { id: true, email: true, name: true, role: true }, orderBy: { id: "asc" } })
  for (const u of users) {
    const m = await prisma.organizationMember.findFirst({ where: { userId: u.id } })
    const tok = jwt.sign({ sub: u.id, email: u.email, name: u.name, role: u.role, orgId: m?.organizationId || null, orgRole: m?.role || null }, process.env.JWT_SECRET)
    const get = async (p) => {
      const r = await fetch(base + p, { headers: { authorization: `Bearer ${tok}` } })
      return { status: r.status, body: norm(await r.json().catch(() => null)) }
    }
    const c = {}
    c.rest_stages = await get("/stages")
    const firstStage = c.rest_stages.body?.stages?.[1]?.name || c.rest_stages.body?.stages?.[0]?.name || "Novo"
    c.funil_metricas = norm(await funnel.buildCrmFunnelByStage([u.id]).catch((e) => ({ erro: e.message })))

    const crm = await mcpClient(createCrmMcpServer(u.id))
    if (!out.ferramentas.crm) out.ferramentas.crm = (await crm.listTools()).tools.map((t) => t.name).sort()
    c.mcp_listar_etapas_e_tags = await call(crm, "listar_etapas_e_tags", {})
    c.mcp_resumo_funil = await call(crm, "resumo_funil", {})
    c.mcp_buscar_contatos_etapa = await call(crm, "buscar_contatos", { etapa: firstStage, limite: 50 })
    c.mcp_buscar_contatos = await call(crm, "buscar_contatos", { limite: 50 })
    c.mcp_listar_recursos_crm_agente = await call(crm, "listar_recursos_crm_agente", {})
    // prévias (sem confirmar = nada grava) das ferramentas de etapa do crm vesto
    c.mcp_mover_etapa_em_lote_previa = await call(crm, "mover_etapa_em_lote", { filtro: { etapa: firstStage }, etapa: firstStage })
    c.mcp_excluir_etapa_previa = await call(crm, "excluir_etapa", { nome: firstStage })
    c.mcp_renomear_etapa_previa = await call(crm, "renomear_etapa", { nome: firstStage, novo_nome: `${firstStage} X` })
    await crm.close()

    const sc = await mcpClient(createScannerMcpServer({ email: "compat@local", userId: process.env.COMPAT_ACTOR || "u_seed_01" }))
    if (!out.ferramentas.scanner) out.ferramentas.scanner = (await sc.listTools()).tools.map((t) => t.name).sort()
    c.scanner_resumo_conta = await call(sc, "resumo_conta", { conta: u.id })
    c.scanner_buscar_contatos = await call(sc, "buscar_contatos", { conta: u.id, etapa: firstStage, limite: 30 })
    await sc.close()
    // por último: a listagem do CRM pode unificar/arquivar duplicatas (LID) e mudar o banco para as chamadas seguintes
    c.rest_conversations = await get("/conversations?limit=500")
    out.contas[u.id] = c
  }

  // SDR Vesto v2 (conta VESTO OFICIAL)
  const sdrMcp = req("src/lib/crmAiSdrMcp")
  out.sdr.ver_config_sdr = norm(await sdrMcp.verConfigSdr(VESTO, {}).catch((e) => ({ erro: e.message })))
  const n0 = anthropicReqs.length
  out.sdr.testar_sdr = norm(
    await sdrMcp
      .testarSdr(VESTO, { mensagens: [{ de: "lead", texto: "Oi, vi o anúncio, quero saber mais" }], nome: "Ana", etapa: "Novo" })
      .catch((e) => ({ erro: e.message })),
  )
  out.sdr.testar_sdr_conversa = norm(
    await sdrMcp
      .testarSdr(VESTO, {
        mensagens: [
          { de: "lead", texto: "Oi, vi o anúncio, quero saber mais" },
          { de: "sdr", texto: "Prazer, aqui é o Leonardo, fundador da VESTO. Me fala seu nome e o @ da sua empresa?" },
          { de: "lead", texto: "Sou a Ana, da @lojadaana, faturamos uns 80 mil por mês" },
        ],
        nome: "Ana",
        etapa: "Qualificando",
        tags: ["RESPONDEU"],
      })
      .catch((e) => ({ erro: e.message })),
  )
  out.sdr.testar_sdr_requests_modelo = norm(anthropicReqs.slice(n0))
  // helpers de etapa do SDR que leem/criam por nome (conta VESTO)
  const sdrTools = req("src/lib/crmAiSdrTools")
  const pick = (s) => (s ? { id: s.id, name: s.name, sortOrder: s.sortOrder, isDefault: s.isDefault } : s)
  out.sdr.ensureStage_existente = norm(pick(await sdrTools.ensureStage(prisma, VESTO, "Novo")))
  out.sdr.resolveStageBetween = norm(pick(await sdrTools.resolveStageBetween(prisma, VESTO)))
  out.sdr.stages_depois = norm(
    await prisma.crmKanbanStage.findMany({ where: { userId: VESTO }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id: true, name: true, sortOrder: true, isDefault: true } }),
  )

  server.close()
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1))
  console.log(`ok: ${Object.keys(out.contas).length} contas, ${anthropicReqs.length} chamadas ao modelo interceptadas`)
  await prisma.$disconnect()
  process.exit(0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})

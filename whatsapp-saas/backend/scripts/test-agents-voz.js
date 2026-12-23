/**
 * Chave MiniMax da empresa, lista de vozes e prévia (rotas reais por HTTP).
 * Banco em memória e MiniMax falsa: nada é gravado, gasto nem enviado.
 *
 * Uso: node scripts/test-agents-voz.js
 */
process.env.JWT_SECRET = "segredo-de-teste"
delete process.env.AI_CREDENTIALS_SECRET
const http = require("http")
const express = require("express")
const F = require("./lib/fakePrismaAgents")
const { check, done } = F.makeChecker("Voz MiniMax")

const inject = (path, exports) => {
  const id = require.resolve(path)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}
const { prisma, t } = F.createDb()
let scope = { orgId: "org_a", isOwner: true }
inject("../src/lib/prisma", { prisma })
inject("../src/lib/auth", {
  ...require("../src/lib/auth"),
  authMiddleware: (req, _res, next) => {
    req.user = { sub: "dono" }
    req.dataScope = scope
    next()
  },
})
const creds = require("../src/lib/agents/credentials")
const voice = require("../src/lib/agents/minimaxVoice")
const { createAgentsV2Router } = require("../src/routes/crmAgentsV2")

const KEY = "chave-minimax-SECRETA-9876"
const MP3 = Buffer.from("ID3-audio-falso")
const realFetch = global.fetch
let calls = []
let reply = null
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const okVoices = {
  system_voice: [
    { voice_id: "English_X", voice_name: "X", description: [] },
    { voice_id: "Portuguese_SereneWoman", voice_name: "Serene Woman", description: ["Calma."] },
    { voice_id: "Portuguese_CalmLeader", voice_name: "Calm Leader", description: [] },
  ],
  voice_cloning: [{ voice_id: "minhaVoz01", description: [] }],
  voice_generation: null,
  base_resp: { status_code: 0 },
}
global.fetch = async (url, init) => {
  if (!String(url).startsWith("https://")) return realFetch(url, init)
  calls.push({ url: String(url), auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null })
  if (reply) return reply()
  if (String(url).endsWith("/get_voice")) return json(okVoices)
  if (String(url).endsWith("/t2a_v2")) return json({ data: { audio: MP3.toString("hex"), status: 2 }, extra_info: { usage_characters: 200, audio_length: 9000 }, base_resp: { status_code: 0 } })
  return json({})
}

async function main() {
  const app = express()
  app.use(express.json())
  app.use("/api/agents", createAgentsV2Router())
  const server = http.createServer(app)
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  const req = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/agents${path}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, body: await r.json() }
  }
  const row = () => t("organizationAgentKeys").find((x) => x.organizationId === "org_a")
  const code = (n, status) => () => json({ base_resp: { status_code: n, status_msg: "x" } }, status)
  const amostra = { voiceId: "Portuguese_SereneWoman", model: "speech-2.8-turbo", text: "Oi, tudo bem?" }

  let r = await req("GET", "/voices")
  check("sem chave: pede para conectar", r.status === 400 && r.body.error === "NO_KEY", r)

  await req("PUT", "/keys/openai", { apiKey: "sk-proj-OPENAI-wxyz" })
  await req("PUT", "/keys/anthropic", { apiKey: "sk-ant-api03-CLAUDE-abcd" })
  r = await req("PUT", "/keys/minimax", { apiKey: KEY })
  check("chave MiniMax salva e verificada", r.status === 200 && r.body.minimax.configured && r.body.minimax.status === "ok" && r.body.minimax.last4 === "9876", r)
  check("a resposta e o banco não têm a chave em texto puro", !JSON.stringify([r.body, row(), t("crmAiAgentAudit")]).includes("SECRETA"))
  check("validar não gera áudio", !calls.some((c) => c.url.endsWith("/t2a_v2")))
  let keys = await creds.resolveOrgKeys(prisma, "org_a")
  check("salvar MiniMax NÃO mexe na OpenAI nem na Anthropic", keys.openai === "sk-proj-OPENAI-wxyz" && keys.anthropic === "sk-ant-api03-CLAUDE-abcd" && keys.minimax === KEY, keys)
  check("outra empresa não enxerga a chave", (await creds.resolveOrgKeys(prisma, "org_b")).minimax === null)

  r = await req("GET", "/voices")
  check("lista: voz própria primeiro, depois só as em português", r.body.voices?.map((v) => v.id).join() === "minhaVoz01,Portuguese_CalmLeader,Portuguese_SereneWoman", r.body)

  r = await req("POST", "/voices/preview", amostra)
  const sent = calls.at(-1)
  check("prévia devolve o MP3", r.status === 200 && Buffer.from(r.body.base64, "base64").equals(MP3) && r.body.mime === "audio/mpeg", r)
  check("custo pelos caracteres cobrados (200 × US$ 60/M)", r.body.costUsd === 0.012, r.body.costUsd)
  check("pedido usa a chave da empresa, português e a voz escolhida", sent.auth === `Bearer ${KEY}` && sent.body.language_boost === "Portuguese" && sent.body.voice_setting.voice_id === amostra.voiceId, sent.body)
  check("prévia fica na auditoria", t("crmAiAgentAudit").some((a) => a.action === "previa_voz"))
  check("prévia não coloca nada na fila do WhatsApp", !t("crmDelivery").length)

  let n = calls.length
  for (const [nome, extra] of [["texto longo", { text: "a".repeat(voice.PREVIEW_MAX_CHARS + 1) }], ["texto vazio", { text: "  " }], ["modelo estranho", { model: "outro" }], ["sem voz", { voiceId: "" }], ["voz não-texto", { voiceId: { a: 1 } }]]) {
    r = await req("POST", "/voices/preview", { ...amostra, ...extra })
    check(`${nome}: recusado sem gastar`, r.status === 400 && calls.length === n, r)
  }

  for (const [nome, rep, status, err] of [
    ["1004 com HTTP 200 = chave inválida (e não 401)", code(1004), 400, "INVALID_KEY"],
    ["HTTP 401 da MiniMax não vira 401 no painel", code(0, 401), 400, "INVALID_KEY"],
    ["1008 = sem saldo", code(1008), 400, "NO_BALANCE"],
    ["1002 = limite por minuto", code(1002), 429, "RATE_LIMIT"],
    ["áudio vazio", () => json({ data: null, base_resp: { status_code: 0 } }), 400, "EMPTY_AUDIO"],
    ["resposta que não é JSON", () => new Response("<html>", { status: 502 }), 400, "PROVIDER_ERROR"],
    ["sem conexão", () => { throw new Error("ECONNRESET") }, 400, "NO_CONNECTION"],
  ]) {
    reply = rep
    r = await req("POST", "/voices/preview", amostra)
    check(nome, r.status === status && r.body.error === err && !JSON.stringify(r.body).includes("SECRETA"), r)
  }
  reply = code(1004)
  r = await req("PUT", "/keys/minimax", { apiKey: "chave-errada-000000" })
  check("chave recusada fica marcada como inválida", r.body.minimax?.status === "invalida", r)
  reply = null

  scope = { orgId: "org_a", isOwner: false }
  n = calls.length
  const vend = [await req("GET", "/voices"), await req("POST", "/voices/preview", amostra), await req("PUT", "/keys/minimax", { apiKey: KEY }), await req("DELETE", "/keys/minimax")]
  check("vendedor não lista, não gera, não salva e não remove", vend.every((x) => x.status === 403) && calls.length === n, vend)
  scope = { orgId: "org_a", isOwner: true }

  r = await req("DELETE", "/keys/provedorqualquer")
  keys = await creds.resolveOrgKeys(prisma, "org_a")
  check("remover provedor desconhecido é recusado e não apaga a OpenAI", r.status === 400 && keys.openai === "sk-proj-OPENAI-wxyz", r)
  await req("DELETE", "/keys/minimax")
  keys = await creds.resolveOrgKeys(prisma, "org_a")
  check("remover MiniMax só apaga a dela", keys.minimax === null && keys.openai === "sk-proj-OPENAI-wxyz" && keys.anthropic === "sk-ant-api03-CLAUDE-abcd", keys)

  // ── chaves conectadas em outro lugar (só informação no painel) ──
  const { encryptApiKey } = require("../src/lib/crmAiCredentials")
  const { VESTO_ORG_ID } = require("../src/lib/crmAiSdrConfig")
  process.env.ANTHROPIC_API_KEY = "sk-ant-SERVIDOR-aaaa"
  process.env.OPENAI_API_KEY = "sk-SERVIDOR-bbbb"
  const legado = (organizationId, baseUrl) => ({ organizationId, apiKeyEnc: encryptApiKey("sk-LEGADO-8YoA"), apiKeyLast4: "8YoA", baseUrl })
  t("organizationAiConfig").push(legado("org_a", "https://api.openai.com/v1"), legado(VESTO_ORG_ID, "https://api.openai.com/v1"), legado("org_c", "https://openrouter.ai/api/v1"))
  r = await req("GET", "/keys")
  check("outra empresa vê só a chave antiga dela, nunca as do servidor", JSON.stringify(r.body.outras) === JSON.stringify({ anthropic: [], openai: [{ onde: "agentes antigos", last4: "8YoA" }], minimax: [] }), r.body)
  scope = { orgId: VESTO_ORG_ID, isOwner: true }
  r = await req("GET", "/")
  check("Vesto vê também as do SDR, só os 4 últimos dígitos", r.body.keys?.outras?.anthropic[0]?.last4 === "aaaa" && r.body.keys.outras.openai.map((o) => o.last4).join() === "8YoA,bbbb" && !/SERVIDOR|LEGADO/.test(JSON.stringify(r.body)), r.body)
  check("mostrar não faz o agente novo usar essas chaves", r.body.keys?.openai.configured === false && (await creds.resolveOrgKeys(prisma, VESTO_ORG_ID)).openai === null)
  scope = { orgId: VESTO_ORG_ID, isOwner: false }
  r = await req("GET", "/keys")
  check("vendedor não vê onde há chaves", r.status === 200 && !("outras" in r.body), r)
  scope = { orgId: "org_c", isOwner: true }
  r = await req("GET", "/keys")
  check("chave antiga de outro provedor não aparece como OpenAI", r.body.outras.openai.length === 0, r.body.outras)
  server.close()
}

main()
  .then(() => done())
  .catch((err) => {
    console.error(err)
    process.exit(1)
  })

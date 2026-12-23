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
let cloneReply = null
let deleteReply = null
const FILE_ID = "123456789012345683" // maior que o Number do JS aguenta sem arredondar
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
  calls.push({ url: String(url), auth: init.headers.Authorization, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body || null, raw: init.body })
  if (reply) return reply()
  if (String(url).endsWith("/get_voice")) return json(okVoices)
  if (String(url).endsWith("/files/upload")) return new Response(`{"file":{"file_id":${FILE_ID}},"base_resp":{"status_code":0}}`)
  if (String(url).endsWith("/delete_voice")) return deleteReply ? deleteReply(JSON.parse(init.body)) : json({ base_resp: { status_code: 0 } })
  if (String(url).endsWith("/voice_clone")) return cloneReply ? cloneReply() : json({ demo_audio: "https://cdn.exemplo/x.mp3", extra_info: { usage_characters: 100 }, base_resp: { status_code: 0 } })
  if (String(url).endsWith("/t2a_v2")) return json({ data: { audio: MP3.toString("hex"), status: 2 }, extra_info: { usage_characters: 200, audio_length: 9000 }, base_resp: { status_code: 0 } })
  return json({})
}

async function main() {
  const app = express()
  app.use(express.json({ limit: "80mb" }))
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

  // ── gravar a própria voz ──
  const { execFileSync } = require("child_process")
  const grava = (seg) => execFileSync(require("ffmpeg-static"), ["-loglevel", "error", "-f", "lavfi", "-i", `sine=frequency=300:duration=${seg}`, "-c:a", "libopus", "-f", "webm", "-"], { maxBuffer: 1e8 }).toString("base64")
  await req("PUT", "/keys/minimax", { apiKey: KEY })
  const pedido = { nome: "  Leonardo  ", audioBase64: grava(12), text: "Oi!", model: "speech-2.8-turbo", autorizado: true }
  n = calls.length
  for (const [nome, extra, err] of [
    ["sem autorização", { autorizado: "true" }, "CONSENT"],
    ["sem nome", { nome: " " }, "VALIDATION"],
    ["áudio curto", { audioBase64: grava(5) }, "VALIDATION"],
    ["arquivo que não é áudio", { audioBase64: Buffer.from("nada disso").toString("base64") }, "VALIDATION"],
    ["sem áudio", { audioBase64: null }, "VALIDATION"],
  ]) {
    r = await req("POST", "/voices/clone", { ...pedido, ...extra })
    check(`clonar ${nome}: recusado sem chamar a MiniMax`, r.status === 400 && r.body.error === err && calls.length === n, r)
  }
  for (const [codigo, err] of [[2038, "CLONE_NOT_ALLOWED"], [1026, "AUDIO_REJECTED"]]) {
    cloneReply = code(codigo)
    r = await req("POST", "/voices/clone", pedido)
    check(`clonar com erro ${codigo}: explica e não cadastra`, r.status === 400 && r.body.error === err && !row().minimaxVoices, r)
  }
  cloneReply = null
  r = await req("POST", "/voices/clone", pedido)
  const [up, cl] = calls.slice(-2)
  const arquivo = up.body.get("file")
  check("webm do navegador vira MP3 no envio", arquivo.type === "audio/mpeg" && up.body.get("purpose") === "voice_clone" && arquivo.size > 1000, arquivo)
  check("file_id grande chega sem arredondar", cl.raw.includes(`"file_id":${FILE_ID},`), cl.raw)
  const novo = r.body.voice?.id
  check("voz criada com nome, amostra e id aceito pela MiniMax", r.status === 200 && r.body.voice.name === "Leonardo" && r.body.demoUrl && /^[A-Za-z][\w-]{6,254}[A-Za-z0-9]$/.test(novo), r)
  check("a gravação não fica no banco", !JSON.stringify([row(), t("crmAiAgentAudit")]).includes(pedido.audioBase64.slice(0, 200)))
  r = await req("GET", "/voices")
  check("voz nova aparece antes do 1º uso", r.body.voices[0].id === novo && r.body.voices[0].pending === true, r.body.voices[0])
  n = calls.length
  r = await req("POST", "/voices/preview", { ...amostra, voiceId: novo })
  check("1º uso pede confirmação da taxa, sem gastar", r.status === 409 && r.body.error === "VOICE_FEE" && calls.length === n, r)
  reply = code(1008)
  await req("POST", "/voices/preview", { ...amostra, voiceId: novo, aceitaTaxa: true })
  reply = null
  check("falha no 1º uso não marca como usada", row().minimaxVoices[0].used === false)
  r = await req("POST", "/voices/preview", { ...amostra, voiceId: novo, aceitaTaxa: true })
  check("com o OK gera, soma a taxa e marca como usada", r.status === 200 && Math.abs(r.body.costUsd - 1.512) < 1e-9 && row().minimaxVoices[0].used === true, r.body.costUsd)
  r = await req("POST", "/voices/preview", { ...amostra, voiceId: novo })
  check("2º uso não pede nem soma a taxa", r.status === 200 && r.body.costUsd === 0.012, r)
  await req("PUT", "/voices/name", { voiceId: "minhaVoz01", nome: "Tamires" })
  r = await req("GET", "/voices")
  check("voz antiga ganha nome no lugar do código", r.body.voices.find((v) => v.id === "minhaVoz01").name === "Tamires", r.body.voices)
  r = await req("PUT", "/voices/name", { voiceId: "Portuguese_CalmLeader", nome: "X" })
  check("não renomeia voz do catálogo", r.status === 404, r)
  row().minimaxVoices.find((v) => v.id === novo).createdAt = new Date(Date.now() - 8 * 864e5).toISOString()
  r = await req("GET", "/voices")
  check("voz que a MiniMax já apagou some depois de 7 dias", !r.body.voices.some((v) => v.id === novo))
  row().minimaxVoices.find((v) => v.id === novo).createdAt = new Date().toISOString()
  await req("PUT", "/keys/minimax", { apiKey: "outra-conta-minimax-1111" })
  r = await req("GET", "/voices")
  check("voz nova não aparece com a chave de outra conta", !r.body.voices.some((v) => v.id === novo))
  check("clonar não coloca nada na fila do WhatsApp", !t("crmDelivery").length)

  // ── voz ainda não usada que a MiniMax já lista ──
  await req("PUT", "/keys/minimax", { apiKey: KEY })
  const cedo = (await req("POST", "/voices/clone", { ...pedido, nome: "Cedo" })).body.voice.id
  okVoices.voice_cloning.push({ voice_id: cedo, description: [] })
  const lista = async () => (await req("GET", "/voices")).body.voices.filter((v) => v.id === cedo)
  r = await lista()
  check("voz listada antes do 1º uso mantém o aviso da taxa, sem duplicar", r.length === 1 && r[0].pending === true && r[0].name === "Cedo", r)
  await req("POST", "/voices/preview", { ...amostra, voiceId: cedo, aceitaTaxa: true })
  r = await lista()
  check("depois do 1º uso o aviso some", r.length === 1 && r[0].pending === false, r)
  okVoices.voice_cloning.pop()

  // ── velocidade na prévia ──
  await req("POST", "/voices/preview", { ...amostra, velocidade: 1.2 })
  check("prévia usa a velocidade escolhida", calls.at(-1).body.voice_setting.speed === 1.2)
  await req("POST", "/voices/preview", amostra)
  check("sem velocidade: normal", calls.at(-1).body.voice_setting.speed === 1)
  n = calls.length
  r = [await req("POST", "/voices/preview", { ...amostra, velocidade: 9 }), await req("POST", "/voices/preview", { ...amostra, velocidade: null })]
  check("velocidade inválida é recusada sem gastar", r.every((x) => x.status === 400) && calls.length === n, r)

  // ── apagar voz ──
  await req("PUT", "/keys/minimax", { apiKey: KEY })
  const nova = async (nome) => (await req("POST", "/voices/clone", { ...pedido, nome })).body.voice.id
  const [v1, v2, v3] = [await nova("v1"), await nova("v2"), await nova("v3")]
  const ids = () => row().minimaxVoices.map((v) => v.id)
  n = calls.filter((c) => c.url.endsWith("/delete_voice")).length
  r = await req("POST", "/voices/delete", { voiceId: "Portuguese_CalmLeader" })
  check("não apaga voz do catálogo", r.status === 404 && calls.filter((c) => c.url.endsWith("/delete_voice")).length === n, r)
  r = await req("POST", "/voices/delete", {})
  check("sem escolher voz: não apaga nada", r.status === 404 && [v1, v2, v3].every((v) => ids().includes(v)), r)
  r = await req("POST", "/voices/delete", { voiceId: v1 })
  check("apaga só a voz pedida, na MiniMax e no CRM", r.status === 200 && r.body.apagadaNaMinimax === true && calls.at(-1).body.voice_id === v1 && !ids().includes(v1) && ids().includes(v2) && ids().includes(v3), r)
  deleteReply = code(2013)
  r = await req("POST", "/voices/delete", { voiceId: v2 })
  check("voz nunca usada que a MiniMax não reconhece sai da lista e isso é dito", r.status === 200 && r.body.apagadaNaMinimax === false && !ids().includes(v2) && ids().includes(v3), r)
  deleteReply = code(2054)
  r = await req("POST", "/voices/delete", { voiceId: "minhaVoz01" })
  check("voz em uso que a MiniMax não apagou continua na lista", r.status === 400 && ids().includes("minhaVoz01"), r)
  deleteReply = code(1002)
  r = await req("POST", "/voices/delete", { voiceId: v3 })
  check("limite por minuto: não tira da lista", r.status === 429 || (r.status === 400 && r.body.error === "RATE_LIMIT") ? ids().includes(v3) : false, r)
  deleteReply = (b) => json({ base_resp: { status_code: b.voice_type === "voice_generation" ? 0 : 2013 } })
  r = await req("POST", "/voices/delete", { voiceId: "minhaVoz01" })
  check("voz criada por texto também é apagada", r.status === 200 && r.body.apagadaNaMinimax === true, r)
  deleteReply = null

  scope = { orgId: "org_a", isOwner: false }
  n = calls.length
  const vend = [await req("POST", "/voices/delete", { voiceId: v3 }), await req("POST", "/voices/clone", pedido), await req("PUT", "/voices/name", { voiceId: "minhaVoz01", nome: "Y" }), await req("GET", "/voices"), await req("POST", "/voices/preview", amostra), await req("PUT", "/keys/minimax", { apiKey: KEY }), await req("DELETE", "/keys/minimax")]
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

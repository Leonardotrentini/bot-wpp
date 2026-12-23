/**
 * Chaves de IA da EMPRESA para os agentes v2.
 *
 * Regra inegociável: nunca usa ANTHROPIC_API_KEY / OPENAI_API_KEY do ambiente (são do SDR da Vesto).
 * Sem chave da empresa → o agente não roda e o painel mostra o motivo.
 */

const { encryptApiKey, decryptApiKey, last4 } = require("../crmAiCredentials")

const ANTHROPIC_URL = "https://api.anthropic.com/v1"
const OPENAI_URL = "https://api.openai.com/v1"

/** Provedor → prefixo das colunas em OrganizationAgentKeys. Provedor fora daqui é recusado (nunca cai na coluna de outro). */
const PROVIDERS = ["anthropic", "openai", "minimax"]

function assertProvider(provider) {
  if (!PROVIDERS.includes(provider)) throw Object.assign(new Error("Provedor inválido."), { code: "VALIDATION" })
}

function keyFields(provider, { enc = null, tail = null, status = null, checkedAt = null } = {}) {
  assertProvider(provider)
  return { [`${provider}KeyEnc`]: enc, [`${provider}Last4`]: tail, [`${provider}Status`]: status, [`${provider}CheckedAt`]: checkedAt }
}

function maskedStatus(row) {
  return {
    anthropic: {
      configured: Boolean(row?.anthropicKeyEnc),
      last4: row?.anthropicLast4 || null,
      status: row?.anthropicStatus || null,
      checkedAt: row?.anthropicCheckedAt || null,
    },
    openai: {
      configured: Boolean(row?.openaiKeyEnc),
      last4: row?.openaiLast4 || null,
      status: row?.openaiStatus || null,
      checkedAt: row?.openaiCheckedAt || null,
    },
    minimax: {
      configured: Boolean(row?.minimaxKeyEnc),
      last4: row?.minimaxLast4 || null,
      status: row?.minimaxStatus || null,
      checkedAt: row?.minimaxCheckedAt || null,
    },
    budget: {
      monthlyUsd: row?.monthlyBudgetUsd ?? null,
      action: row?.budgetAction || "pausar",
    },
  }
}

async function getRow(prisma, organizationId) {
  if (!organizationId || !prisma.organizationAgentKeys) return null
  return prisma.organizationAgentKeys.findUnique({ where: { organizationId } })
}

/**
 * Chaves já conectadas FORA deste cadastro, só para o painel mostrar onde estão (4 últimos dígitos).
 * Os agentes v2 continuam sem usá-las. As do servidor (SDR) só aparecem para a empresa Vesto.
 */
async function keysElsewhere(prisma, organizationId, { env = process.env } = {}) {
  const out = { anthropic: [], openai: [], minimax: [] }
  if (!organizationId) return out
  const legacy = await prisma.organizationAiConfig.findUnique({ where: { organizationId } })
  if (legacy?.apiKeyEnc && /^https:\/\/api\.openai\.com(\/|$)/i.test(legacy.baseUrl || `${OPENAI_URL}/`)) {
    out.openai.push({ onde: "agentes antigos", last4: legacy.apiKeyLast4 || null })
  }
  if (organizationId === require("../crmAiSdrConfig").VESTO_ORG_ID) {
    for (const [provider, name] of [["anthropic", "ANTHROPIC_API_KEY"], ["openai", "OPENAI_API_KEY"]]) {
      const key = String(env[name] || "").trim()
      if (key) out[provider].push({ onde: "SDR Vesto", last4: last4(key) })
    }
  }
  return out
}

/**
 * Chaves decifradas da empresa. Devolve { anthropic, openai, minimax } (string|null).
 * Nunca lê o ambiente.
 */
async function resolveOrgKeys(prisma, organizationId) {
  const row = await getRow(prisma, organizationId)
  const out = { organizationId, anthropic: null, openai: null, minimax: null }
  if (!row) return out
  try {
    if (row.anthropicKeyEnc) out.anthropic = decryptApiKey(row.anthropicKeyEnc)
  } catch {
    out.anthropic = null
  }
  try {
    if (row.openaiKeyEnc) out.openai = decryptApiKey(row.openaiKeyEnc)
  } catch {
    out.openai = null
  }
  try {
    if (row.minimaxKeyEnc) out.minimax = decryptApiKey(row.minimaxKeyEnc)
  } catch {
    out.minimax = null
  }
  return out
}

/** Testa a chave chamando a API de listagem de modelos (sem custo de tokens). */
async function probeKey(provider, apiKey, { fetchImpl = fetch } = {}) {
  if (provider === "minimax") return require("./minimaxVoice").probe(apiKey, { fetchImpl })
  try {
    const url = provider === "anthropic" ? `${ANTHROPIC_URL}/models?limit=1` : `${OPENAI_URL}/models`
    const headers =
      provider === "anthropic"
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : { Authorization: `Bearer ${apiKey}` }
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15000) })
    if (res.ok) return { ok: true, status: "ok" }
    if (res.status === 401 || res.status === 403) return { ok: false, status: "invalida" }
    return { ok: false, status: `erro_${res.status}` }
  } catch (err) {
    return { ok: false, status: "sem_conexao", error: err?.message || String(err) }
  }
}

async function saveKey(prisma, organizationId, provider, apiKey, { actor = null, fetchImpl } = {}) {
  assertProvider(provider)
  const key = String(apiKey || "").trim()
  if (key.length < 12) throw Object.assign(new Error("Chave muito curta."), { code: "VALIDATION" })
  if (provider === "anthropic" && !key.startsWith("sk-ant-")) {
    throw Object.assign(new Error("A chave Anthropic começa com sk-ant-."), { code: "VALIDATION" })
  }
  const probe = await probeKey(provider, key, { fetchImpl })
  const fields = keyFields(provider, { enc: encryptApiKey(key), tail: last4(key), status: probe.status, checkedAt: new Date() })
  const row = await prisma.organizationAgentKeys.upsert({
    where: { organizationId },
    create: { organizationId, ...fields, updatedBy: actor },
    update: { ...fields, updatedBy: actor },
  })
  return { ...maskedStatus(row), probe }
}

async function removeKey(prisma, organizationId, provider, { actor = null } = {}) {
  const fields = keyFields(provider)
  const row = await prisma.organizationAgentKeys.upsert({
    where: { organizationId },
    create: { organizationId, updatedBy: actor },
    update: { ...fields, updatedBy: actor },
  })
  return maskedStatus(row)
}

async function saveBudget(prisma, organizationId, { monthlyUsd, action }, { actor = null } = {}) {
  const val = monthlyUsd == null || monthlyUsd === "" ? null : Number(monthlyUsd)
  if (val != null && (!Number.isFinite(val) || val < 0)) throw Object.assign(new Error("Teto inválido."), { code: "VALIDATION" })
  const act = action === "so_responder" ? "so_responder" : "pausar"
  const row = await prisma.organizationAgentKeys.upsert({
    where: { organizationId },
    create: { organizationId, monthlyBudgetUsd: val, budgetAction: act, updatedBy: actor },
    update: { monthlyBudgetUsd: val, budgetAction: act, updatedBy: actor },
  })
  return maskedStatus(row)
}

/** Que chaves uma config precisa (principal, reserva, interno, áudio/imagem). */
function requiredProviders(config) {
  const { providerOf } = require("./pricing")
  const need = new Set()
  const c = config?.cerebro || {}
  if (c.modelo) need.add(providerOf(c.modelo))
  if (c.modeloReserva) need.add(providerOf(c.modeloReserva))
  if (c.modeloInterno && !require("./config").usaRegrasNovas(config)) need.add(providerOf(c.modeloInterno))
  if (config?.midia?.audio?.ativo) need.add("openai")
  if (config?.midia?.imagem?.ativo && c.modeloImagem) need.add(providerOf(c.modeloImagem))
  return [...need]
}

/** Motivos que impedem o agente de rodar por falta de chave (texto do painel). */
function missingKeyReasons(config, keys) {
  const out = []
  const main = config?.cerebro?.modelo
  const { providerOf } = require("./pricing")
  if (main && !keys?.[providerOf(main)]) {
    out.push(`Falta a chave ${providerOf(main) === "anthropic" ? "Anthropic" : "OpenAI"} da empresa (modelo principal ${main}).`)
  }
  // Nenhuma tarefa usa este modelo. Só versões publicadas antes disso continuam exigindo a chave (nada muda nelas).
  const interno = require("./config").usaRegrasNovas(config) ? null : config?.cerebro?.modeloInterno
  if (interno && !keys?.[providerOf(interno)]) {
    out.push(`Falta a chave ${providerOf(interno) === "anthropic" ? "Anthropic" : "OpenAI"} para o modelo de tarefas internas (${interno}).`)
  }
  if (config?.midia?.audio?.ativo && !keys?.openai) out.push("Transcrição de áudio ligada sem chave OpenAI da empresa.")
  return out
}

module.exports = {
  PROVIDERS,
  maskedStatus,
  getRow,
  keysElsewhere,
  resolveOrgKeys,
  probeKey,
  saveKey,
  removeKey,
  saveBudget,
  requiredProviders,
  missingKeyReasons,
}

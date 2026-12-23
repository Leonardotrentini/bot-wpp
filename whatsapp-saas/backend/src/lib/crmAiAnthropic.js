/**
 * Cliente Anthropic Messages API (SDR Vesto).
 * Nunca loga ANTHROPIC_API_KEY. Registra custo por chamada.
 */

const PRIMARY_MODEL = process.env.AI_SDR_MODEL || "claude-opus-5-5"
const FALLBACK_MODEL = process.env.AI_SDR_FALLBACK_MODEL || "claude-sonnet-5-5"
const TIMEOUT_MS = Number(process.env.AI_SDR_TIMEOUT_MS || 90000)
const ANTHROPIC_VERSION = process.env.ANTHROPIC_VERSION || "2023-06-01"

/** USD / MTok — base Anthropic (prompt cache read = 10% input / Opus&Sonnet 5% per docs). */
const PRICE = {
  "claude-opus-5-6": { in: 4, out: 20, cacheWrite: 5, cacheRead: 0.2 },
  "claude-opus-5-5": { in: 4, out: 20, cacheWrite: 5, cacheRead: 0.4 },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
}

function getApiKey() {
  return String(process.env.ANTHROPIC_API_KEY || "").trim()
}

function anthropicConfigured() {
  return Boolean(getApiKey())
}

function estimateCostUsd(model, usage = {}) {
  const p = PRICE[model] || PRICE["claude-sonnet-5-5"]
  const input = Number(usage.input_tokens || 0)
  const output = Number(usage.output_tokens || 0)
  const cacheCreate = Number(usage.cache_creation_input_tokens || 0)
  const cacheRead = Number(usage.cache_read_input_tokens || 0)
  const usd =
    (input / 1e6) * p.in +
    (output / 1e6) * p.out +
    (cacheCreate / 1e6) * (p.cacheWrite || p.in * 1.25) +
    (cacheRead / 1e6) * (p.cacheRead || p.in * 0.1)
  return Math.round(usd * 1e6) / 1e6
}

function toAnthropicTools(openaiTools = []) {
  return (openaiTools || [])
    .map((t) => {
      const fn = t?.function || t
      if (!fn?.name) return null
      return {
        name: fn.name,
        description: fn.description || "",
        input_schema: fn.parameters || { type: "object", properties: {} },
      }
    })
    .filter(Boolean)
}

function extractText(content) {
  if (typeof content === "string") return content.trim()
  if (!Array.isArray(content)) return ""
  return content
    .filter((b) => b?.type === "text" && b.text)
    .map((b) => b.text)
    .join("\n")
    .trim()
}

function extractToolUses(content) {
  if (!Array.isArray(content)) return []
  return content
    .filter((b) => b?.type === "tool_use")
    .map((b) => ({
      id: b.id,
      function: {
        name: b.name,
        arguments: JSON.stringify(b.input || {}),
      },
    }))
}

/**
 * @param {object} opts
 * @param {Array} opts.systemBlocks - [{type:'text', text, cache_control?}]
 * @param {Array} opts.messages - Anthropic messages
 * @param {Array} [opts.tools]
 * @param {string} [opts.model]
 * @param {number} [opts.maxTokens]
 * @param {string} [opts.apiKey] - chave própria de quem chama; sem ela, usa ANTHROPIC_API_KEY
 */
async function callAnthropicMessages(opts = {}) {
  const apiKey = String(opts.apiKey || "").trim() || getApiKey()
  if (!apiKey) {
    const err = new Error("ANTHROPIC_API_KEY não configurada.")
    err.code = "AI_NOT_CONFIGURED"
    throw err
  }

  const model = opts.model || PRIMARY_MODEL
  const body = {
    model,
    max_tokens: opts.maxTokens || 800,
    messages: opts.messages || [],
  }
  if (opts.systemBlocks?.length) body.system = opts.systemBlocks
  else if (opts.system) body.system = opts.system
  if (opts.tools?.length) {
    body.tools = toAnthropicTools(opts.tools)
    body.tool_choice = opts.toolChoice || { type: "auto" }
  }
  if (opts.effort) {
    body.output_config = { effort: opts.effort }
  }
  if (opts.outputSchema) {
    body.output_config = { ...body.output_config, format: { type: "json_schema", schema: opts.outputSchema } }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || TIMEOUT_MS)
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      const err = new Error(data?.error?.message || `Anthropic HTTP ${res.status}`)
      err.code = data?.error?.type || "AI_HTTP_ERROR"
      err.status = res.status
      err.raw = data
      throw err
    }
    const usage = data.usage || {}
    const costUsd = estimateCostUsd(model, usage)
    return {
      model,
      content: extractText(data.content),
      toolCalls: extractToolUses(data.content),
      rawContent: data.content,
      stopReason: data.stop_reason,
      usage,
      costUsd,
      id: data.id,
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Tenta o modelo principal; em falha de modelo/overload cai no reserva (painel: Cérebro). */
async function callSdrModel(opts = {}) {
  const { fallbackModel, ...rest } = opts
  const primary = opts.model || PRIMARY_MODEL
  const fallback = fallbackModel || FALLBACK_MODEL
  try {
    return await callAnthropicMessages({ ...rest, model: primary })
  } catch (err) {
    const msg = String(err?.message || "")
    const retryable =
      err?.status === 404 ||
      err?.status === 529 ||
      /not_found|overloaded|retired|unavailable/i.test(msg) ||
      err?.code === "not_found_error" ||
      err?.code === "overloaded_error"
    if (!retryable || primary === fallback) throw err
    console.warn(`[ai-sdr] fallback ${fallback}:`, msg.slice(0, 160))
    return callAnthropicMessages({ ...rest, model: fallback })
  }
}

module.exports = {
  PRIMARY_MODEL,
  FALLBACK_MODEL,
  anthropicConfigured,
  estimateCostUsd,
  toAnthropicTools,
  callAnthropicMessages,
  callSdrModel,
}

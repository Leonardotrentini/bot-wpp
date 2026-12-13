/**
 * Cliente de IA dos agentes v2 — Anthropic (Messages API) e OpenAI (chat/completions), por fetch.
 *
 * - A chave vem SEMPRE do chamador (chaves da empresa). Este módulo não lê o ambiente.
 * - runWithTools: laço de ferramentas append-only (o conteúdo do assistente volta sem edição),
 *   com troca para o modelo reserva em erro de disponibilidade e soma de tokens/custo.
 */

const { providerOf, costUsd } = require("./pricing")

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
const OPENAI_URL = "https://api.openai.com/v1/chat/completions"
const ANTHROPIC_VERSION = "2023-06-01"
/** Modelos com fallback de recusa no servidor (forma "default"). */
const SERVER_FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2"])

class LlmError extends Error {
  constructor(message, { status = null, code = null, retryable = false } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.retryable = retryable
  }
}

function emptyUsage() {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function addUsage(a, b) {
  return {
    inputTokens: a.inputTokens + (b.inputTokens || 0),
    outputTokens: a.outputTokens + (b.outputTokens || 0),
    cacheReadTokens: a.cacheReadTokens + (b.cacheReadTokens || 0),
    cacheWriteTokens: a.cacheWriteTokens + (b.cacheWriteTokens || 0),
  }
}

// ───────────────────────────── Anthropic ─────────────────────────────

function toAnthropicTools(tools) {
  return (tools || []).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
}

async function anthropicCall({ apiKey, model, system, messages, tools, toolChoice, maxTokens, effort, timeoutMs, fetchImpl }) {
  const body = {
    model,
    max_tokens: Math.max(256, Number(maxTokens) || 1500),
    system,
    messages,
  }
  if (tools?.length) {
    body.tools = toAnthropicTools(tools)
    body.tool_choice = toolChoice === "none" ? { type: "none" } : { type: "auto" }
  }
  if (effort) body.output_config = { effort }
  const headers = {
    "content-type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": ANTHROPIC_VERSION,
  }
  if (SERVER_FALLBACK_MODELS.has(model)) {
    body.fallbacks = "default"
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01"
  }
  let res
  try {
    res = await fetchImpl(ANTHROPIC_URL, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new LlmError(`Sem resposta da Anthropic: ${err?.message || err}`, { code: "TIMEOUT", retryable: true })
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`
    const retryable = [404, 408, 429, 500, 502, 503, 504, 529].includes(res.status) || /overloaded|not_found|unavailable/i.test(msg)
    throw new LlmError(`Anthropic: ${msg}`, { status: res.status, code: data?.error?.type || null, retryable })
  }
  const content = Array.isArray(data.content) ? data.content : []
  const text = content
    .filter((b) => b?.type === "text")
    .map((b) => b.text)
    .join("")
    .trim()
  const toolCalls = content.filter((b) => b?.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input || {} }))
  const u = data.usage || {}
  return {
    text,
    toolCalls,
    rawContent: content,
    stopReason: data.stop_reason || null,
    model: data.model || model,
    usage: {
      inputTokens: Number(u.input_tokens || 0),
      outputTokens: Number(u.output_tokens || 0),
      cacheReadTokens: Number(u.cache_read_input_tokens || 0),
      cacheWriteTokens: Number(u.cache_creation_input_tokens || 0),
    },
  }
}

// ───────────────────────────── OpenAI ─────────────────────────────

function toOpenAiTools(tools) {
  return (tools || []).map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }))
}

async function openaiCall({ apiKey, model, system, messages, tools, toolChoice, maxTokens, timeoutMs, fetchImpl }) {
  const sysText = (system || []).map((b) => b.text).join("\n\n")
  const body = {
    model,
    max_tokens: Math.max(128, Number(maxTokens) || 800),
    messages: [{ role: "system", content: sysText }, ...messages],
  }
  if (tools?.length) {
    body.tools = toOpenAiTools(tools)
    body.tool_choice = toolChoice === "none" ? "none" : "auto"
  }
  let res
  try {
    res = await fetchImpl(OPENAI_URL, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw new LlmError(`Sem resposta da OpenAI: ${err?.message || err}`, { code: "TIMEOUT", retryable: true })
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`
    const retryable = [404, 408, 429, 500, 502, 503, 504].includes(res.status)
    throw new LlmError(`OpenAI: ${msg}`, { status: res.status, code: data?.error?.code || null, retryable })
  }
  const choice = data.choices?.[0]?.message || {}
  const toolCalls = (choice.tool_calls || []).map((tc) => {
    let input = {}
    try {
      input = JSON.parse(tc.function?.arguments || "{}")
    } catch {
      input = {}
    }
    return { id: tc.id, name: tc.function?.name, input }
  })
  const u = data.usage || {}
  const cached = Number(u.prompt_tokens_details?.cached_tokens || 0)
  return {
    text: String(choice.content || "").trim(),
    toolCalls,
    rawMessage: choice,
    stopReason: data.choices?.[0]?.finish_reason || null,
    model: data.model || model,
    usage: {
      inputTokens: Math.max(0, Number(u.prompt_tokens || 0) - cached),
      outputTokens: Number(u.completion_tokens || 0),
      cacheReadTokens: cached,
      cacheWriteTokens: 0,
    },
  }
}

// ───────────────────────────── API comum ─────────────────────────────

/**
 * Uma chamada simples (sem ferramentas). Usada em tarefas internas (resumo de alerta, ficha, estágio).
 * keys: { anthropic, openai } da empresa.
 */
async function complete({ keys, model, fallbackModel = null, system, user, maxTokens = 600, effort = null, timeoutMs = 60000, fetchImpl = fetch }) {
  const r = await runWithTools({
    keys,
    model,
    fallbackModel,
    system: [{ type: "text", text: system }],
    messages: [{ role: "user", content: user }],
    tools: [],
    maxTokens,
    effort,
    timeoutMs,
    fetchImpl,
  })
  return r
}

function keyFor(keys, model) {
  const prov = providerOf(model)
  const k = keys?.[prov]
  if (!k) {
    throw new LlmError(`Sem chave ${prov === "anthropic" ? "Anthropic" : "OpenAI"} da empresa para ${model}.`, {
      code: "NO_KEY",
      retryable: false,
    })
  }
  return { provider: prov, apiKey: k }
}

/**
 * Laço de ferramentas.
 * - system: blocos [{type:'text', text, cache_control?}]
 * - messages: histórico [{role:'user'|'assistant', content:string}] terminando em user.
 * - tools: [{name, description, parameters}] ; executeTool(name, input) → objeto (pode ter stop:true).
 * Devolve { text, toolResults:[{name,input,out}], usage, costUsd, model, stopReason, stopped, calls }.
 */
async function runWithTools({
  keys,
  model,
  fallbackModel = null,
  system,
  messages,
  tools = [],
  executeTool = null,
  maxRounds = 5,
  maxTokens = 1500,
  effort = null,
  timeoutMs = 90000,
  fetchImpl = fetch,
}) {
  let executedAny = false
  const attempt = async (useModel) => {
    const { provider, apiKey } = keyFor(keys, useModel)
    let usage = emptyUsage()
    let cost = 0
    const toolResults = []
    let calls = 0
    let convo = messages.map((m) => ({ role: m.role, content: m.content }))
    const callOnce = async (opts) => {
      calls += 1
      const fn = provider === "anthropic" ? anthropicCall : openaiCall
      const r = await fn({
        apiKey,
        model: useModel,
        system,
        messages: convo,
        tools,
        toolChoice: opts.toolChoice || "auto",
        maxTokens: opts.maxTokens || maxTokens,
        effort: provider === "anthropic" ? opts.effort || effort : null,
        timeoutMs,
        fetchImpl,
      })
      usage = addUsage(usage, r.usage)
      cost += costUsd(r.model || useModel, r.usage)
      return r
    }

    let r = await callOnce({})
    let rounds = 0
    let stopped = false
    while (r.toolCalls?.length && executeTool && rounds < maxRounds) {
      rounds += 1
      const results = []
      for (const call of r.toolCalls) {
        let out
        try {
          out = await executeTool(call.name, call.input || {})
        } catch (err) {
          out = { ok: false, error: err?.message || String(err) }
        }
        executedAny = true
        toolResults.push({ name: call.name, input: call.input || {}, out })
        results.push({ call, out })
        if (out?.stop) stopped = true
      }
      // Append-only: o conteúdo do assistente volta exatamente como veio.
      if (provider === "anthropic") {
        convo = [
          ...convo,
          { role: "assistant", content: r.rawContent },
          {
            role: "user",
            content: [
              ...results.map(({ call, out }) => ({
                type: "tool_result",
                tool_use_id: call.id,
                content: JSON.stringify(out ?? {}).slice(0, 8000),
                ...(out?.ok === false ? { is_error: true } : {}),
              })),
              {
                type: "text",
                text: stopped
                  ? "[Sistema: ação concluída. Se houver mensagem ao lead definida pela ferramenta, ela já será enviada; responda só OK.]"
                  : "[Sistema: as ferramentas acima já foram executadas. Escreva agora a mensagem final ao lead. Só chame outra ferramenta se faltar algo essencial.]",
              },
            ],
          },
        ]
      } else {
        convo = [
          ...convo,
          { role: "assistant", content: r.rawMessage?.content || null, tool_calls: r.rawMessage?.tool_calls || [] },
          ...results.map(({ call, out }) => ({ role: "tool", tool_call_id: call.id, content: JSON.stringify(out ?? {}).slice(0, 8000) })),
        ]
      }
      if (stopped) break
      const last = rounds >= maxRounds - 1
      r = await callOnce({ toolChoice: last ? "none" : "auto", maxTokens: Math.max(800, Math.min(maxTokens, 1500)) })
    }
    // Resposta vazia (ex.: só raciocínio): 1 nova tentativa pedindo só o texto.
    if (!stopped && !r.text && !r.toolCalls?.length) {
      if (provider === "anthropic" && Array.isArray(r.rawContent) && r.rawContent.length) {
        convo = [...convo, { role: "assistant", content: r.rawContent }, { role: "user", content: "[Sistema: escreva agora só o texto da mensagem ao lead.]" }]
      }
      r = await callOnce({ toolChoice: "none", maxTokens: maxTokens + 500, effort: "low" })
    }
    return {
      text: stopped ? "" : r.text,
      toolResults,
      usage,
      costUsd: Math.round(cost * 1e6) / 1e6,
      model: r.model || useModel,
      stopReason: r.stopReason,
      stopped,
      calls,
      refused: r.stopReason === "refusal",
    }
  }

  try {
    return await attempt(model)
  } catch (err) {
    // Nunca repete ferramentas já executadas: reserva só se a falha foi antes de qualquer ação.
    if (fallbackModel && fallbackModel !== model && err instanceof LlmError && err.retryable && !executedAny) {
      const out = await attempt(fallbackModel)
      return { ...out, usedFallback: true, primaryError: err.message }
    }
    throw err
  }
}

module.exports = { runWithTools, complete, LlmError, emptyUsage, addUsage }

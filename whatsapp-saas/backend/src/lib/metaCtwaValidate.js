/**
 * Validação CTWA / WABA — diagnóstico para Integrações Meta.
 * Não altera envio de funil; só lê Graph + probes opcionais com test_event_code.
 */

const { parseFacebookPageId, listIntegrationWabaIds } = require("./metaMessaging")
const { getMetaIntegrationCredentials, resolveWabaDatasetId } = require("./metaConversions")

const GRAPH = "v22.0"

const CTWA_SCOPES = [
  "whatsapp_business_manage_events",
  "whatsapp_business_management",
  "ads_management",
  "business_management",
]

function statusOf(ok, warn = false) {
  if (ok) return "ok"
  if (warn) return "warn"
  return "fail"
}

async function graphGet(path, token, params = {}) {
  const q = new URLSearchParams({ access_token: token, ...params })
  const res = await fetch(`https://graph.facebook.com/${GRAPH}/${path}?${q}`)
  const json = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, json }
}

function pickScopes(debugData) {
  const scopes = Array.isArray(debugData?.scopes) ? debugData.scopes.map(String) : []
  const granular = Array.isArray(debugData?.granular_scopes)
    ? debugData.granular_scopes.map((g) => String(g?.scope || "")).filter(Boolean)
    : []
  const all = [...new Set([...scopes, ...granular])]
  const hasWhatsapp = all.some(
    (s) =>
      s === "whatsapp_business_manage_events" ||
      s === "whatsapp_business_management" ||
      s.includes("whatsapp_business"),
  )
  return { all, hasWhatsapp }
}

function formatGraphError(json) {
  const err = json?.error
  if (!err) return "Falha na Graph API"
  const title = err.error_user_title || err.message || "Erro Meta"
  const msg = err.error_user_msg || err.message || ""
  const code = err.error_subcode || err.code
  return code ? `${title} — ${msg} (código ${code})`.trim() : `${title}${msg ? ` — ${msg}` : ""}`
}

/**
 * @param {object} prisma
 * @param {string} userId
 * @param {{ wabaIds?: string[], accessToken?: string, pixelId?: string, runBmProbe?: boolean }} [overrides]
 */
async function validateCtwaIntegration(prisma, userId, overrides = {}) {
  const saved = await getMetaIntegrationCredentials(prisma, userId)
  if (!saved?.pixelId && !overrides.pixelId) {
    return {
      error: "NOT_CONFIGURED",
      message: "Configure o Pixel e o token antes de validar o CTWA.",
    }
  }

  const token = String(overrides.accessToken || saved?.accessToken || "").trim()
  if (!token) {
    return {
      error: "NOT_CONFIGURED",
      message: "Token da API de Conversões ausente. Cole um token e salve (ou envie no teste).",
    }
  }

  const pixelId = String(overrides.pixelId || saved.pixelId || "").replace(/\D/g, "")
  const overrideWabas = Array.isArray(overrides.wabaIds)
    ? overrides.wabaIds.map((id) => String(id || "").replace(/\D/g, "")).filter(Boolean)
    : null
  const wabaIds = overrideWabas?.length
    ? overrideWabas
    : listIntegrationWabaIds(saved).map((id) => String(id).replace(/\D/g, "")).filter(Boolean)

  const checks = []
  const nextSteps = []

  // A) Token
  const debug = await graphGet("debug_token", token, { input_token: token })
  const debugData = debug.json?.data || null
  const tokenValid = Boolean(debug.ok && debugData?.is_valid)
  const { all: scopes, hasWhatsapp } = pickScopes(debugData)
  checks.push({
    id: "token",
    label: "Token válido",
    status: statusOf(tokenValid),
    detail: tokenValid
      ? `Tipo: ${debugData?.type || "—"} · App: ${debugData?.app_id || "—"}`
      : formatGraphError(debug.json) || "Token inválido ou expirado.",
  })
  if (!tokenValid) {
    nextSteps.push("Gere um novo token de System User no Business Manager e cole em Integrações → Meta.")
  }

  // B) Scopes
  const missingScopes = CTWA_SCOPES.filter((s) => !scopes.includes(s))
  checks.push({
    id: "scopes",
    label: "Permissões do token (CTWA)",
    status: statusOf(hasWhatsapp, scopes.length > 0 && !hasWhatsapp),
    detail: hasWhatsapp
      ? `Scopes WhatsApp OK. Presentes: ${scopes.slice(0, 12).join(", ") || "—"}`
      : scopes.length
        ? `Sem permissão WhatsApp. Scopes atuais: ${scopes.join(", ") || "(vazio)"}. Faltam tipicamente: whatsapp_business_manage_events, whatsapp_business_management.`
        : "Nenhum scope útil listado no token.",
    scopes,
    missingSuggested: missingScopes,
  })
  if (!hasWhatsapp) {
    nextSteps.push(
      "No System User, atribua o token com whatsapp_business_manage_events + whatsapp_business_management e acesso à conta WhatsApp (WABA).",
    )
  }

  // C) WABA ids
  if (!wabaIds.length) {
    checks.push({
      id: "waba_configured",
      label: "WABA informado",
      status: "fail",
      detail: "Nenhum ID de conta WhatsApp Business (WABA) preenchido.",
    })
    nextSteps.push(
      "Meta Business Suite → Contas do WhatsApp → Configurações → ID da conta. Não use ID do Pixel nem da Página.",
    )
  } else {
    checks.push({
      id: "waba_configured",
      label: "WABA informado",
      status: "ok",
      detail: `IDs: ${wabaIds.join(", ")}`,
    })
  }

  const wabaResults = []
  for (const raw of wabaIds) {
    const wabaId = parseFacebookPageId(raw) || raw
    const wabaGet = await graphGet(String(wabaId), token, {
      fields: "id,name,account_review_status,business_verification_status",
    })
    const wabaOk = Boolean(wabaGet.ok && wabaGet.json?.id)
    const wabaCheck = {
      id: `waba_${wabaId}`,
      label: `WABA ${wabaId} acessível`,
      status: statusOf(wabaOk),
      detail: wabaOk
        ? `Nome: ${wabaGet.json?.name || "—"} · id=${wabaGet.json.id}`
        : formatGraphError(wabaGet.json) ||
          "ID inválido, sem permissão, ou não é uma conta WhatsApp Business (WABA).",
      wabaId: String(wabaId),
    }
    checks.push(wabaCheck)

    let datasetId = null
    let datasetError = null
    // Sempre tenta dataset: às vezes GET do objeto falha, mas /dataset ainda responde.
    try {
      datasetId = await resolveWabaDatasetId(wabaId, token)
    } catch (err) {
      datasetError = err?.message || String(err)
    }
    const datasetOk = Boolean(datasetId)
    checks.push({
      id: `dataset_${wabaId}`,
      label: `Dataset WhatsApp (WABA ${wabaId})`,
      status: statusOf(datasetOk),
      detail: datasetOk
        ? `Dataset ID: ${datasetId} — use esta fonte no Events Manager para campanhas de mensagem.`
        : datasetError || "Não foi possível criar/ler o dataset do WABA.",
      datasetId: datasetId || null,
    })
    if (!datasetOk) {
      nextSteps.push(
        `WABA ${wabaId}: corrija o ID e/ou as permissões do token até o dataset WhatsApp responder.`,
      )
    }

    wabaResults.push({
      wabaId: String(wabaId),
      accessible: wabaOk,
      datasetId,
      datasetError,
      name: wabaGet.json?.name || null,
    })
  }

  // D) Pixel reachability (soft)
  let pixelOk = false
  if (pixelId) {
    const pixelGet = await graphGet(pixelId, token, { fields: "id,name" })
    pixelOk = Boolean(pixelGet.ok && pixelGet.json?.id)
    checks.push({
      id: "pixel",
      label: `Pixel ${pixelId}`,
      status: statusOf(pixelOk, !pixelOk),
      detail: pixelOk
        ? `OK (${pixelGet.json?.name || pixelId})`
        : `${formatGraphError(pixelGet.json)}. O envio CAPI ao Pixel ainda pode funcionar mesmo com este GET falhando.`,
    })
  }

  // E) Probe opcional BM no Pixel (com test code) — explica 2804132
  const testCode = String(saved?.testEventCode || "").trim()
  const runBmProbe = overrides.runBmProbe !== false && Boolean(testCode) && wabaIds.length > 0
  if (runBmProbe) {
    const wabaId = wabaIds[0]
    const now = Math.floor(Date.now() / 1000)
    const payload = {
      event_name: "QualifiedLead",
      event_time: now,
      event_id: `vesto-ctwa-validate-${userId}-${Date.now()}`,
      action_source: "business_messaging",
      messaging_channel: "whatsapp",
      user_data: {
        whatsapp_business_account_id: Number(String(wabaId).replace(/\D/g, "")),
        ctwa_clid: `AfValidateOnly${Date.now()}DoNotOptimize`,
      },
      custom_data: {
        content_category: "qualified_lead",
        event_source: "ctwa",
        lead_event_source: "Vesto",
      },
    }
    const body = { data: [payload], test_event_code: testCode }
    const res = await fetch(
      `https://graph.facebook.com/${GRAPH}/${pixelId}/events?access_token=${encodeURIComponent(token)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    )
    const json = await res.json().catch(() => ({}))
    const received = Number(json.events_received) || 0
    const sub = json?.error?.error_subcode
    let detail
    let st
    if (res.ok && received >= 1) {
      st = "ok"
      detail = `Pixel aceitou business_messaging com este WABA (teste ${testCode}).`
    } else if (sub === 2804132) {
      st = "fail"
      detail =
        "Pixel sem WABA vinculado (erro 2804132). Campanhas de mensagem precisam do dataset WhatsApp, não só do Pixel."
      nextSteps.push(
        "Events Manager → dataset do WABA (não o Pixel) OU vincule a conta WhatsApp ao conjunto de dados do Pixel.",
      )
    } else if (sub === 2804116 || sub === 2804070) {
      st = "fail"
      detail = formatGraphError(json)
    } else {
      st = "warn"
      detail = formatGraphError(json) || `Probe BM no Pixel: HTTP ${res.status}`
    }
    checks.push({
      id: "bm_pixel_probe",
      label: "Probe business_messaging → Pixel (teste)",
      status: st,
      detail,
      errorSubcode: sub || null,
    })
  } else if (!testCode) {
    checks.push({
      id: "bm_pixel_probe",
      label: "Probe business_messaging → Pixel (teste)",
      status: "warn",
      detail: "Configure o código de teste (ex.: TEST70847) para rodar o probe sem poluir otimização.",
    })
  }

  const hardFails = checks.filter((c) => c.status === "fail")
  const hasDataset = wabaResults.some((w) => w.datasetId)
  const readyForMessagingCampaigns = Boolean(tokenValid && hasWhatsapp && hasDataset)

  let overall = "fail"
  if (readyForMessagingCampaigns) overall = "ok"
  else if (tokenValid && pixelId && hardFails.length <= 2) overall = "warn"

  const summary = readyForMessagingCampaigns
    ? "CTWA pronto: WABA + dataset acessíveis. Campanhas de mensagem podem computar no dataset WhatsApp."
    : hardFails.length
      ? `CTWA incompleto: ${hardFails.length} falha(s). Corrija WABA/token antes de esperar colunas na campanha de mensagem.`
      : "CTWA parcial: Pixel pode receber eventos, mas campanha de mensagem exige dataset WABA."

  // Dedup next steps
  const uniqueSteps = [...new Set(nextSteps)]

  return {
    ok: readyForMessagingCampaigns,
    overall,
    summary,
    readyForMessagingCampaigns,
    pixelId,
    wabaResults,
    checks,
    nextSteps: uniqueSteps,
    token: tokenValid
      ? {
          type: debugData?.type || null,
          appId: debugData?.app_id || null,
          scopes,
          hasWhatsappScopes: hasWhatsapp,
        }
      : null,
    testedAt: new Date().toISOString(),
  }
}

module.exports = {
  validateCtwaIntegration,
  CTWA_SCOPES,
}

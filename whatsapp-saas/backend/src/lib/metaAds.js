/**
 * Meta Marketing API — leitura de conta de anúncios (gastos, campanhas, criativos).
 * Token manual: System User com permissão ads_read no Business Manager.
 */

const GRAPH_API_VERSION = "v22.0"

const DATE_PRESETS = {
  today: "today",
  yesterday: "yesterday",
  "7d": "last_7d",
  "30d": "last_30d",
  month: "this_month",
}

/** YYYY-MM-DD válido para time_range da Graph API. */
function normalizeInsightDate(value) {
  const s = String(value || "").trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  return null
}

/**
 * Resolve date_preset OU time_range (nunca os dois).
 * Períodos custom/2d usam since/until do painel para bater com o Ads Manager.
 */
function resolveInsightsDateParams({ period = "7d", startDate, endDate } = {}) {
  const since = normalizeInsightDate(startDate)
  const until = normalizeInsightDate(endDate) || since
  const useRange = period === "custom" || period === "2d" || (since && until && !DATE_PRESETS[period])

  if (useRange && since && until) {
    return {
      mode: "time_range",
      params: { time_range: JSON.stringify({ since, until }) },
      label: `${since}/${until}`,
    }
  }

  const datePreset = DATE_PRESETS[period] || DATE_PRESETS["7d"]
  return {
    mode: "date_preset",
    params: { date_preset: datePreset },
    label: datePreset,
  }
}

function formatMetaError(json) {
  const err = json?.error
  if (!err) return "Erro desconhecido na API da Meta"
  const parts = [err.message || "Erro na API da Meta"]
  if (err.error_user_msg && err.error_user_msg !== err.message) {
    parts.push(err.error_user_msg)
  }
  if (err.error_subcode) parts.push(`código ${err.error_subcode}`)
  return parts.join(" — ")
}

function normalizeAdAccountId(raw) {
  const digits = String(raw || "")
    .trim()
    .replace(/^act_/i, "")
    .replace(/\D/g, "")
  if (!digits) return null
  return `act_${digits}`
}

function resolveAdsToken(integration) {
  const adsToken = String(integration?.adsAccessToken || "").trim()
  if (adsToken) return adsToken
  return String(integration?.accessToken || "").trim()
}

function formatAdsFields(row) {
  if (!row) {
    return {
      adAccountId: "",
      adsEnabled: false,
      hasAdsAccessToken: false,
      adsAccessTokenHint: null,
      adsConfigured: false,
      adsVerified: false,
      adsConnected: false,
      lastAdsSyncAt: null,
      lastAdsError: null,
    }
  }

  const adsToken = String(row.adsAccessToken || "")
  const fallbackToken = String(row.accessToken || "")
  const hasAdsToken = adsToken.length > 0 || fallbackToken.length > 0
  const adAccountId = row.adAccountId || ""
  const adsConfigured = Boolean(adAccountId && hasAdsToken)
  const adsVerified = Boolean(adsConfigured && row.lastAdsSyncAt && !row.lastAdsError)

  return {
    adAccountId,
    adsEnabled: row.adsEnabled === true,
    hasAdsAccessToken: adsToken.length > 0,
    adsAccessTokenHint: adsToken.length >= 4 ? `••••${adsToken.slice(-4)}` : null,
    adsConfigured,
    adsVerified,
    adsConnected: Boolean(adsConfigured && row.adsEnabled),
    lastAdsSyncAt: row.lastAdsSyncAt ? row.lastAdsSyncAt.toISOString() : null,
    lastAdsError: row.lastAdsError || null,
  }
}

function parseMetricNumber(value) {
  if (value == null || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function mapAdCreatives(ads) {
  return ads.map((ad) => {
    const creativeRaw = ad.creative?.data || ad.creative || {}
    return {
      id: ad.id,
      name: ad.name || creativeRaw.name || "—",
      status: ad.effective_status || ad.status || "—",
      campaignName: ad.campaign?.name || "—",
      thumbnailUrl: creativeRaw.thumbnail_url || creativeRaw.image_url || null,
      destinationUrl: extractCreativeDestinationUrl(creativeRaw),
      body: creativeRaw.body ? String(creativeRaw.body).slice(0, 140) : null,
      title: creativeRaw.title || null,
      callToAction: null,
    }
  })
}

function extractCreativeDestinationUrl(creative) {
  if (!creative || typeof creative !== "object") return null
  if (creative.object_url) return String(creative.object_url)
  if (creative.link_url) return String(creative.link_url)

  const spec = creative.object_story_spec
  if (spec?.link_data?.link) return String(spec.link_data.link)
  if (spec?.video_data?.call_to_action?.value?.link) {
    return String(spec.video_data.call_to_action.value.link)
  }

  const feedLinks = creative.asset_feed_spec?.link_urls
  if (Array.isArray(feedLinks) && feedLinks[0]) {
    const first = feedLinks[0]
    if (typeof first === "string") return first
    if (first?.website_url) return String(first.website_url)
    if (first?.display_url) return String(first.display_url)
  }

  return null
}

/** Post publicado do criativo (PAGEID_POSTID → facebook.com/PAGEID/posts/POSTID). */
function buildStoryUrl(storyId) {
  const s = String(storyId || "").trim()
  if (!s) return null
  const idx = s.indexOf("_")
  if (idx > 0) {
    return `https://www.facebook.com/${s.slice(0, idx)}/posts/${s.slice(idx + 1)}`
  }
  return null
}

function buildAdsManagerAdUrl(accountDigits, adId) {
  if (!accountDigits || !adId) return null
  return `https://www.facebook.com/adsmanager/manage/ads?act=${accountDigits}&selected_ad_ids=${adId}`
}

function pickCreativePayload(row) {
  if (!row || typeof row !== "object") return {}
  if (row.creative && typeof row.creative === "object") return row.creative
  const list = row.adcreatives?.data
  if (Array.isArray(list) && list[0]) return list[0]
  return {}
}

/**
 * Batch GET (até 50) — substitui root `?ids=` (depreciado na Graph API).
 * Falha de um item não derruba o lote; retorno { [id]: json| {error} }.
 */
async function graphBatchGet(accessToken, relativeUrls) {
  const urls = (relativeUrls || []).map((u) => String(u || "").replace(/^\//, "")).filter(Boolean)
  const byId = {}
  const BATCH_LIMIT = 50

  for (let i = 0; i < urls.length; i += BATCH_LIMIT) {
    const chunk = urls.slice(i, i + BATCH_LIMIT)
    const batch = chunk.map((relative_url) => ({ method: "GET", relative_url }))
    const body = new URLSearchParams()
    body.set("access_token", accessToken)
    body.set("batch", JSON.stringify(batch))

    const res = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    })
    const json = await res.json().catch(() => null)
    if (!res.ok || !Array.isArray(json)) {
      const msg = formatMetaError(json) || `batch HTTP ${res.status}`
      throw new Error(msg)
    }

    for (let j = 0; j < chunk.length; j++) {
      const relative = chunk[j]
      const id = relative.split("?")[0]
      const item = json[j]
      let parsed = {}
      try {
        parsed = typeof item?.body === "string" ? JSON.parse(item.body) : item?.body || {}
      } catch {
        parsed = { error: { message: "invalid batch body" } }
      }
      if (!item || item.code !== 200) {
        byId[id] = { error: parsed?.error || parsed || { message: `code ${item?.code}` } }
      } else {
        byId[id] = parsed
      }
    }
  }

  return byId
}

async function enrichTopAdsWithCreatives(token, ads) {
  if (!ads.length) return ads

  const ids = ads.map((a) => a.id).filter(Boolean)
  if (!ids.length) return ads

  const adFields =
    "preview_shareable_link,creative{id,thumbnail_url,image_url,object_url,link_url,effective_object_story_id,object_story_id,object_story_spec,asset_feed_spec},adcreatives.limit(1){thumbnail_url,image_url,object_url,link_url,effective_object_story_id,object_story_id,object_story_spec}"

  try {
    const batch = await graphBatchGet(
      token,
      ids.map((id) => `${id}?fields=${encodeURIComponent(adFields)}`),
    )

    const creativeIds = []
    for (const ad of ads) {
      const row = batch?.[ad.id]
      if (!row || row.error) continue
      const creative = pickCreativePayload(row)
      if (creative.id && !creative.thumbnail_url && !creative.image_url && !creative.effective_object_story_id) {
        creativeIds.push(String(creative.id))
      }
    }

    let creativesById = {}
    const uniqueCreativeIds = [...new Set(creativeIds)]
    if (uniqueCreativeIds.length) {
      try {
        const creativeFields =
          "thumbnail_url,image_url,object_url,link_url,effective_object_story_id,object_story_id,object_story_spec,asset_feed_spec"
        creativesById = await graphBatchGet(
          token,
          uniqueCreativeIds.map((id) => `${id}?fields=${encodeURIComponent(creativeFields)}`),
        )
      } catch (err) {
        console.warn("[metaAds] creative id batch failed:", err.message)
      }
    }

    return ads.map((ad) => {
      const row = batch?.[ad.id]
      if (!row || row.error) return ad
      let creative = pickCreativePayload(row)
      if (creative.id && creativesById[creative.id] && !creativesById[creative.id].error) {
        creative = { ...creative, ...creativesById[creative.id] }
      }
      const storyId = creative.effective_object_story_id || creative.object_story_id || null
      const previewUrl = row.preview_shareable_link ? String(row.preview_shareable_link) : ad.previewUrl || null
      const storyUrl = buildStoryUrl(storyId) || ad.storyUrl || null
      return {
        ...ad,
        thumbnailUrl: creative.thumbnail_url || creative.image_url || ad.thumbnailUrl || null,
        destinationUrl: extractCreativeDestinationUrl(creative) || ad.destinationUrl || null,
        previewUrl,
        storyUrl,
      }
    })
  } catch (err) {
    console.warn("[metaAds] creative enrichment failed:", err.message)
    return ads
  }
}

async function graphGet(path, accessToken, params = {}, init = undefined) {
  const url = new URL(`https://graph.facebook.com/${GRAPH_API_VERSION}/${path}`)
  url.searchParams.set("access_token", accessToken)
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "") url.searchParams.set(key, String(value))
  }

  const res = await fetch(url.toString(), init)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(formatMetaError(json))
    err.metaResponse = json
    throw err
  }
  return json
}

async function recordAdsSyncResult(prisma, userId, { error } = {}) {
  await prisma.metaIntegration
    .update({
      where: { userId },
      data: {
        lastAdsSyncAt: new Date(),
        lastAdsError: error ? String(error).slice(0, 500) : null,
      },
    })
    .catch(() => {})
}

async function fetchMetaAdsDashboard(prisma, userId, integration, { period = "7d", startDate, endDate } = {}) {
  const adAccountId = normalizeAdAccountId(integration.adAccountId)
  const token = resolveAdsToken(integration)

  if (!adAccountId || !token) {
    return { error: "NOT_CONFIGURED", message: "Configure o ID da conta de anúncios e o token com permissão ads_read." }
  }

  const dateQuery = resolveInsightsDateParams({ period, startDate, endDate })

  try {
    const account = await graphGet(adAccountId, token, {
      fields: "name,account_status,currency,timezone_name",
    })

    const accountInsights = await graphGet(`${adAccountId}/insights`, token, {
      fields: "spend,impressions,clicks,cpc,cpm,reach,ctr",
      ...dateQuery.params,
    })
    const insightRow = accountInsights.data?.[0] || {}

    const campaignInsights = await graphGet(`${adAccountId}/insights`, token, {
      fields: "campaign_id,campaign_name,spend,impressions,clicks,cpc,ctr",
      level: "campaign",
      ...dateQuery.params,
      limit: 25,
    })

    let creatives = []
    try {
      const ads = await graphGet(`${adAccountId}/ads`, token, {
        fields:
          "id,name,status,effective_status,campaign{id,name},creative{id,name,thumbnail_url,body,title,image_url}",
        limit: 20,
      })
      creatives = mapAdCreatives(ads.data || [])
    } catch (creativeErr) {
      console.warn("[metaAds] creatives fetch failed:", creativeErr.message)
    }

    const campaigns = (campaignInsights.data || [])
      .map((row) => ({
        id: row.campaign_id,
        name: row.campaign_name || "—",
        spend: parseMetricNumber(row.spend) || 0,
        impressions: parseInt(row.impressions || 0, 10) || 0,
        clicks: parseInt(row.clicks || 0, 10) || 0,
        cpc: parseMetricNumber(row.cpc),
        ctr: parseMetricNumber(row.ctr),
      }))
      .sort((a, b) => b.spend - a.spend)

    let topAdsByClicks = []
    try {
      const adInsights = await graphGet(`${adAccountId}/insights`, token, {
        fields: "ad_id,ad_name,campaign_name,clicks,spend,ctr,impressions",
        level: "ad",
        ...dateQuery.params,
        limit: 100,
      })
      const accountDigits = adAccountId.replace(/^act_/, "")
      topAdsByClicks = (adInsights.data || [])
        .map((row) => ({
          id: row.ad_id,
          name: row.ad_name || "—",
          campaignName: row.campaign_name || "—",
          clicks: parseInt(row.clicks || 0, 10) || 0,
          spend: parseMetricNumber(row.spend) || 0,
          ctr: parseMetricNumber(row.ctr),
          impressions: parseInt(row.impressions || 0, 10) || 0,
          adsManagerUrl: buildAdsManagerAdUrl(accountDigits, row.ad_id),
        }))
        .sort((a, b) => b.clicks - a.clicks)

      // Enriquecer top 25 para rankear por leads/vendas depois (frontend/backend cruzam atribuição).
      const toEnrich = topAdsByClicks.slice(0, 25)
      const enriched = await enrichTopAdsWithCreatives(token, toEnrich)
      topAdsByClicks = enriched
    } catch (adErr) {
      console.warn("[metaAds] ad-level insights failed:", adErr.message)
    }

    await recordAdsSyncResult(prisma, userId, {})

    return {
      ok: true,
      period,
      datePreset: dateQuery.mode === "date_preset" ? dateQuery.label : null,
      timeRange: dateQuery.mode === "time_range" ? dateQuery.label : null,
      account: {
        id: account.id,
        name: account.name,
        currency: account.currency || "BRL",
        status: account.account_status,
        timezone: account.timezone_name,
      },
      summary: {
        spend: parseMetricNumber(insightRow.spend) || 0,
        impressions: parseInt(insightRow.impressions || 0, 10) || 0,
        clicks: parseInt(insightRow.clicks || 0, 10) || 0,
        cpc: parseMetricNumber(insightRow.cpc),
        cpm: parseMetricNumber(insightRow.cpm),
        reach: insightRow.reach != null ? parseInt(insightRow.reach, 10) : null,
        ctr: parseMetricNumber(insightRow.ctr),
      },
      campaigns,
      topAdsByClicks,
      creatives,
      syncedAt: new Date().toISOString(),
    }
  } catch (err) {
    await recordAdsSyncResult(prisma, userId, { error: err.message })
    return { error: "META_API_ERROR", message: err.message }
  }
}

function extractIframeSrc(html) {
  const m = String(html || "").match(/\bsrc=["']([^"']+)["']/i)
  if (!m?.[1]) return null
  return m[1].replace(/&amp;/g, "&")
}

/**
 * Prévia visual do anúncio (mesmo recurso do botão Prévia no Ads Manager).
 * GET /{ad-id}/previews?ad_format=...
 */
async function fetchMetaAdPreview(integration, adId, { adFormat } = {}) {
  const token = resolveAdsToken(integration)
  if (!token) {
    return { error: "NOT_CONFIGURED", message: "Configure o token da Marketing API." }
  }

  const id = String(adId || "").replace(/\D/g, "")
  if (!id || id.length < 5) {
    return { error: "VALIDATION", message: "ID do anúncio inválido." }
  }

  const formats = [
    adFormat,
    "MOBILE_FEED_STANDARD",
    "DESKTOP_FEED_STANDARD",
    "INSTAGRAM_STANDARD",
    "INSTAGRAM_STORY",
  ].filter((f, i, arr) => f && arr.indexOf(f) === i)

  let lastError = null
  for (const format of formats) {
    try {
      const json = await graphGet(`${id}/previews`, token, { ad_format: format })
      const html = json?.data?.[0]?.body ? String(json.data[0].body) : null
      if (!html) continue
      return {
        ok: true,
        adId: id,
        adFormat: format,
        html,
        iframeSrc: extractIframeSrc(html),
      }
    } catch (err) {
      lastError = err
    }
  }

  return {
    error: "NO_PREVIEW",
    message: lastError?.message || "A Meta não retornou prévia para este anúncio.",
  }
}

async function testMetaAdsConnection(prisma, userId, integration, overrides = {}) {
  const requestedId = normalizeAdAccountId(overrides.adAccountId || integration.adAccountId)
  const overrideToken = String(overrides.adsAccessToken || "").trim()
  const token = overrideToken || resolveAdsToken(integration)

  if (!requestedId || !token) {
    return { error: "NOT_CONFIGURED", message: "Configure o ID da conta de anúncios e o token." }
  }

  try {
    const account = await graphGet(requestedId, token, {
      fields: "name,account_status,currency",
    })
    const returnedId = normalizeAdAccountId(account.id) || requestedId
    const matchesRequested = returnedId === requestedId
    if (matchesRequested) {
      await recordAdsSyncResult(prisma, userId, {})
    }
    return {
      ok: matchesRequested,
      matchesRequested,
      requestedAdAccountId: requestedId,
      message: matchesRequested
        ? `Conexão ok: ${account.name} (${returnedId}, ${account.currency || "BRL"}).`
        : `A Meta respondeu outra conta: ${account.name} (${returnedId}). Você pediu ${requestedId}. Confira o ID no Gerenciador de Anúncios.`,
      account: {
        id: returnedId,
        name: account.name,
        currency: account.currency || "BRL",
        status: account.account_status,
      },
    }
  } catch (err) {
    await recordAdsSyncResult(prisma, userId, { error: err.message })
    return { error: "META_API_ERROR", message: err.message }
  }
}

/** Gasto por dia (centavos) para comparar com a meta. Só contas em BRL. */
async function fetchMetaAdsDailySpend(integration, { since, until }) {
  const json = await graphGet(
    `${normalizeAdAccountId(integration.adAccountId)}/insights`,
    resolveAdsToken(integration),
    {
      fields: "spend,account_currency",
      time_range: JSON.stringify({ since, until }),
      time_increment: 1,
      limit: 100,
    },
    { signal: AbortSignal.timeout(12000) },
  )
  const rows = json.data || []
  const moeda = rows.find((r) => r.account_currency)?.account_currency
  if (moeda && moeda !== "BRL") throw new Error(`Conta de anúncios em ${moeda}, não em BRL.`)
  return rows.map((r) => ({ dia: r.date_start, gasto: Math.round((parseMetricNumber(r.spend) || 0) * 100) }))
}

module.exports = {
  fetchMetaAdsDailySpend,
  normalizeAdAccountId,
  resolveAdsToken,
  formatAdsFields,
  fetchMetaAdsDashboard,
  fetchMetaAdPreview,
  testMetaAdsConnection,
  resolveInsightsDateParams,
  DATE_PRESETS,
}

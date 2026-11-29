/**
 * Provisiona uma nova Evolution API (EvoN) no Railway e registra em EvolutionApiHost.
 */
const crypto = require("crypto")
const { prisma } = require("./prisma")
const {
  nextEvoSlug,
  rememberDynamicHost,
  refreshDynamicHostsFromDb,
  setPreferredNewHost,
  hostLabel,
} = require("./evolutionHosts")
const { clearEvoUsageCache, getProvisionCapability } = require("./evoUsage")

const RAILWAY_GQL = "https://backboard.railway.com/graphql/v2"

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function railwayToken() {
  return process.env.RAILWAY_TOKEN?.trim() || ""
}

async function railwayGql(query, variables = {}) {
  const token = railwayToken()
  if (!token) {
    const err = new Error("RAILWAY_TOKEN ausente")
    err.code = "RAILWAY_TOKEN_MISSING"
    throw err
  }
  const res = await fetch(RAILWAY_GQL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query, variables }),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || json.errors?.length) {
    const msg = json.errors?.map((e) => e.message).join("; ") || `HTTP ${res.status}`
    const err = new Error(msg)
    err.code = "RAILWAY_GQL_FAILED"
    err.details = json.errors
    throw err
  }
  return json.data
}

function generateApiKey() {
  return crypto.randomBytes(24).toString("hex")
}

function buildWebhookUrl() {
  const explicit = process.env.EVOLUTION_WEBHOOK_URL?.trim()
  if (explicit) return explicit
  const publicUrl = process.env.BACKEND_PUBLIC_URL?.trim()?.replace(/\/+$/, "")
  if (!publicUrl) return ""
  const base = `${publicUrl}/api/evolution/webhook`
  const secret = process.env.EVOLUTION_WEBHOOK_SECRET?.trim()
  return secret ? `${base}?secret=${encodeURIComponent(secret)}` : base
}

async function updateHost(id, data) {
  return prisma.evolutionApiHost.update({ where: { id }, data })
}

async function fetchSourceVariables(sourceServiceId, environmentId) {
  const data = await railwayGql(
    `query($serviceId: String!, $environmentId: String!) {
      variables(serviceId: $serviceId, environmentId: $environmentId)
    }`,
    { serviceId: sourceServiceId, environmentId },
  )
  const vars = data?.variables
  if (vars && typeof vars === "object" && !Array.isArray(vars)) return { ...vars }
  return {}
}

async function createRailwayService({ projectId, name, image }) {
  const data = await railwayGql(
    `mutation($input: ServiceCreateInput!) {
      serviceCreate(input: $input) { id name }
    }`,
    {
      input: {
        projectId,
        name,
        source: { image },
      },
    },
  )
  return data.serviceCreate
}

async function setServiceVariables({ projectId, environmentId, serviceId, variables }) {
  await railwayGql(
    `mutation($input: VariableCollectionUpsertInput!) {
      variableCollectionUpsert(input: $input)
    }`,
    {
      input: {
        projectId,
        environmentId,
        serviceId,
        variables,
        skipDeploys: false,
      },
    },
  )
}

async function generateServiceDomain(serviceId, environmentId) {
  const data = await railwayGql(
    `mutation($serviceId: String!, $environmentId: String!) {
      serviceDomainCreate(input: { serviceId: $serviceId, environmentId: $environmentId }) {
        id
        domain
      }
    }`,
    { serviceId, environmentId },
  )
  return data?.serviceDomainCreate?.domain || null
}

async function createVolume(projectId, environmentId, serviceId, mountPath = "/evolution/instances") {
  try {
    const data = await railwayGql(
      `mutation($input: VolumeCreateInput!) {
        volumeCreate(input: $input) { id }
      }`,
      {
        input: {
          projectId,
          environmentId,
          serviceId,
          mountPath,
        },
      },
    )
    return data?.volumeCreate?.id || null
  } catch (err) {
    console.warn("[evoProvision] volumeCreate skipped:", err?.message || err)
    return null
  }
}

async function probeEvolutionReady(baseUrl, apiKey, { attempts = 24, delayMs = 10000 } = {}) {
  const url = `${String(baseUrl).replace(/\/+$/, "")}/instance/fetchInstances`
  let lastErr = null
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        headers: { apikey: apiKey },
        signal: AbortSignal.timeout(15000),
      })
      if (res.ok) return true
      lastErr = `HTTP ${res.status}`
    } catch (err) {
      lastErr = err?.message || String(err)
    }
    await sleep(delayMs)
  }
  const err = new Error(`Evolution não respondeu a tempo: ${lastErr || "unknown"}`)
  err.code = "EVO_PROBE_TIMEOUT"
  throw err
}

function pickImage(sourceVars) {
  return (
    process.env.EVO_PROVISION_IMAGE?.trim() ||
    sourceVars?.RAILWAY_DOCKERFILE_IMAGE ||
    "atendai/evolution-api:v2.2.3"
  )
}

function buildEvoVariables({ apiKey, serverUrl, sourceVars }) {
  const out = { ...sourceVars }
  // Não copiar segredos de sessão de instâncias; só infra.
  delete out.AUTHENTICATION_API_KEY
  out.AUTHENTICATION_API_KEY = apiKey
  out.SERVER_URL = serverUrl
  if (buildWebhookUrl()) {
    // webhook costuma ser por-instância; SERVER_URL basta para callbacks relativos
  }
  // Garantir porta
  if (!out.SERVER_PORT && !out.PORT) out.PORT = "8080"
  return out
}

/**
 * Inicia provisionamento (async fire-and-forget após criar row).
 */
async function startEvoHostProvision({ triggeredBy } = {}) {
  const cap = getProvisionCapability()
  if (!cap.canProvision) {
    const err = new Error(
      cap.enabled
        ? `Provisionamento indisponível. Configure: ${cap.missingEnv.join(", ")}`
        : "Provisionamento desabilitado (EVO_PROVISION_ENABLED=false)",
    )
    err.code = "EVO_PROVISION_DISABLED"
    err.missingEnv = cap.missingEnv
    throw err
  }

  const existing = await prisma.evolutionApiHost.findMany({ select: { slug: true } }).catch(() => [])
  const slug = nextEvoSlug(existing.map((r) => r.slug))
  const apiKey = generateApiKey()
  const label = hostLabel(slug)

  const row = await prisma.evolutionApiHost.create({
    data: {
      slug,
      label,
      baseUrl: "https://pending.invalid",
      apiKey,
      status: "provisioning",
      provisionStep: "queued",
    },
  })

  // Background — não bloqueia a request HTTP além do create
  setImmediate(() => {
    runProvisionJob(row.id, { slug, apiKey, label, triggeredBy }).catch((err) => {
      console.error("[evoProvision] job failed", row.id, err)
    })
  })

  return serializeHost(row)
}

async function runProvisionJob(hostId, { slug, apiKey, label }) {
  const projectId = process.env.RAILWAY_PROJECT_ID.trim()
  const environmentId = process.env.RAILWAY_ENVIRONMENT_ID.trim()
  const sourceServiceId = process.env.EVO_PROVISION_SOURCE_SERVICE_ID?.trim() || ""

  try {
    await updateHost(hostId, { provisionStep: "load_source_vars", lastError: null })

    let sourceVars = {}
    if (sourceServiceId) {
      sourceVars = await fetchSourceVariables(sourceServiceId, environmentId)
    }

    const image = pickImage(sourceVars)
    await updateHost(hostId, { provisionStep: "create_service" })
    const service = await createRailwayService({
      projectId,
      name: `evolution-api-${slug}`,
      image,
    })

    await updateHost(hostId, {
      railwayServiceId: service.id,
      provisionStep: "create_volume",
    })
    await createVolume(projectId, environmentId, service.id)

    await updateHost(hostId, { provisionStep: "create_domain" })
    let domain = await generateServiceDomain(service.id, environmentId)
    if (!domain) {
      // fallback: alguns projetos já geram domain no create
      domain = `${service.name || slug}.up.railway.app`
    }
    const baseUrl = `https://${String(domain).replace(/^https?:\/\//, "")}`

    await updateHost(hostId, {
      baseUrl,
      provisionStep: "set_variables",
    })

    const variables = buildEvoVariables({ apiKey, serverUrl: baseUrl, sourceVars })
    await setServiceVariables({
      projectId,
      environmentId,
      serviceId: service.id,
      variables,
    })

    await updateHost(hostId, { provisionStep: "waiting_ready", baseUrl })
    await probeEvolutionReady(baseUrl, apiKey)

    const ready = await updateHost(hostId, {
      status: "ready",
      provisionStep: "ready",
      lastError: null,
      label,
      baseUrl,
      apiKey,
    })

    rememberDynamicHost(ready)
    await refreshDynamicHostsFromDb(prisma)
    setPreferredNewHost(slug)
    clearEvoUsageCache()
    console.warn(`[evoProvision] ${slug} ready at ${baseUrl}`)
    return ready
  } catch (err) {
    const message = err?.message || String(err)
    await updateHost(hostId, {
      status: "error",
      provisionStep: "error",
      lastError: message.slice(0, 2000),
    }).catch(() => {})
    clearEvoUsageCache()
    throw err
  }
}

function serializeHost(row) {
  if (!row) return null
  return {
    id: row.id,
    slug: row.slug,
    label: row.label,
    baseUrl: row.status === "ready" ? row.baseUrl : row.baseUrl?.includes("pending") ? null : row.baseUrl,
    status: row.status,
    railwayServiceId: row.railwayServiceId || null,
    provisionStep: row.provisionStep || null,
    lastError: row.lastError || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

async function getEvoHostById(id) {
  const row = await prisma.evolutionApiHost.findUnique({ where: { id } })
  return serializeHost(row)
}

async function listEvoHosts() {
  try {
    const rows = await prisma.evolutionApiHost.findMany({ orderBy: { createdAt: "asc" } })
    return rows.map(serializeHost)
  } catch {
    return []
  }
}

module.exports = {
  startEvoHostProvision,
  getEvoHostById,
  listEvoHosts,
  getProvisionCapability,
  serializeHost,
}

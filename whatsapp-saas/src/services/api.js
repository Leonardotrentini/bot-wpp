import axios from 'axios'
import {
  mockUser,
  mockGroups,
  mockGroupMembersByGroup,
  mockMembersGlobal,
  mockDashboardMetrics,
  mockMessageHistory,
  mockAnalytics,
  mockWhatsAppStatus,
  mockGroupSettings,
} from '../utils/mockData.js'
import { resolveApiBaseURL, resolveUseRealApi } from '../lib/runtimeEnv.js'

const delay = (ms = 400) => new Promise((r) => setTimeout(r, ms))

export const apiClient = axios.create({
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
})

apiClient.interceptors.request.use((config) => {
  config.baseURL = resolveApiBaseURL()
  const token = localStorage.getItem('vg_auth_token')
  if (token) config.headers.Authorization = `Bearer ${token}`
  const adminToken = sessionStorage.getItem('vg_admin_token')
  if (adminToken) config.headers['X-Vesto-Admin-Token'] = adminToken
  return config
})

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    // Senha atual errada também vem como 401, mas a sessão continua valendo.
    if (error?.response?.status === 401 && error.response.data?.error !== 'INVALID_PASSWORD' && typeof window !== 'undefined') {
      // Resposta atrasada de um token que já foi trocado (entrou/saiu da conta de um cliente): não derruba a sessão atual.
      const current = localStorage.getItem('vg_auth_token')
      const sent = String(error.config?.headers?.Authorization || '').replace(/^Bearer /, '')
      if (sent && current && sent !== current) return Promise.reject(error)
      // Acesso à conta do cliente expirou ou foi encerrado: volta para a sessão da equipe.
      if (sessionStorage.getItem('vg_impersonating') && sessionStorage.getItem('vg_admin_token')) {
        exitImpersonation()
        window.location.href = '/dashboard/admin'
        return Promise.reject(error)
      }
      localStorage.removeItem('vg_auth_token')
      localStorage.removeItem('vg_auth')
      const path = window.location.pathname || ''
      if (!path.startsWith('/login') && !path.startsWith('/register')) {
        if (path.startsWith('/dashboard')) sessionStorage.setItem('vg_back', path + window.location.search)
        window.location.href = error.response.data?.error === 'ACCOUNT_SUSPENDED' ? '/login?expired=1&suspended=1' : '/login?expired=1'
      }
    }
    return Promise.reject(error)
  },
)

/** Simula resposta JSON — substitua por apiClient.post(...) quando o backend existir */
async function mockResponse(data) {
  await delay()
  return { data }
}

let sessionUser = null
let whatsappConnected = mockWhatsAppStatus.connected

export async function login(email, password) {
  if (resolveUseRealApi()) {
    const { data } = await apiClient.post('/auth/login', { email, password })
    sessionUser = data.user
    localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
    localStorage.setItem('vg_auth_token', data.token)
    const { resetRealtimeAndCaches } = await import('../lib/sessionIsolation.js')
    resetRealtimeAndCaches()
    return { data }
  }
  await delay()
  if (!email || !password) throw new Error('E-mail e senha são obrigatórios')
  const asAdmin = /admin/i.test(String(email))
  sessionUser = {
    ...mockUser,
    email,
    role: asAdmin ? 'ADMIN' : mockUser.role,
    ...(asAdmin ? { staffLevel: 'SUPER', staffLabel: 'Dono da plataforma', permissions: ['overview.view', 'users.view', 'infra.view'] } : {}),
  }
  localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
  const { clearSessionScopedCaches } = await import('../lib/sessionIsolation.js')
  clearSessionScopedCaches()
  return mockResponse({ user: sessionUser, token: 'mock-jwt-token' })
}

export async function register(name, email, password) {
  if (resolveUseRealApi()) {
    const { data } = await apiClient.post('/auth/register', { name, email, password })
    sessionUser = data.user
    localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
    localStorage.setItem('vg_auth_token', data.token)
    const { resetRealtimeAndCaches } = await import('../lib/sessionIsolation.js')
    resetRealtimeAndCaches()
    return { data }
  }
  await delay()
  if (!name || !email || !password) throw new Error('Preencha todos os campos')
  sessionUser = { ...mockUser, name, email }
  localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
  const { clearSessionScopedCaches } = await import('../lib/sessionIsolation.js')
  clearSessionScopedCaches()
  return mockResponse({ user: sessionUser, token: 'mock-jwt-token' })
}

/** Atualiza sessão a partir do servidor (role, plano). Usar após login ou ao montar a app. */
export async function fetchMe() {
  if (!resolveUseRealApi()) {
    const u = loadSessionFromStorage()
    return { user: u }
  }
  const { data } = await apiClient.get('/auth/me')
  sessionUser = data.user
  localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
  return data
}

export async function updateProfile(payload = {}) {
  if (resolveUseRealApi()) {
    const { data } = await apiClient.put('/auth/profile', payload)
    sessionUser = { ...(sessionUser || {}), ...(data?.user || {}) }
    localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
    return data
  }
  await delay()
  sessionUser = { ...(sessionUser || mockUser), ...payload }
  if (payload.newPassword) delete sessionUser.newPassword
  localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
  return { user: sessionUser }
}

export async function getAdminUsers(params = {}) {
  if (!resolveUseRealApi()) {
    await delay()
    return {
      data: {
        users: [
          {
            id: 'u-mock',
            name: mockUser.name,
            email: mockUser.email,
            role: 'USER',
            createdAt: new Date().toISOString(),
            plan: { id: 'plan-free', name: 'ILIMITADO', slug: 'free' },
          },
        ],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    }
  }
  return apiClient.get('/admin/users', { params })
}

export async function getAdminPlans() {
  if (!resolveUseRealApi()) {
    await delay()
    return {
      data: {
        plans: [
          { id: 'plan-free', name: 'ILIMITADO', slug: 'free', maxGroups: 50 },
          { id: 'plan-pro', name: 'Pro', slug: 'pro', maxGroups: 50 },
        ],
      },
    }
  }
  return apiClient.get('/admin/plans')
}

const mockEvoHostsState = {
  hosts: [],
}

export async function getAdminEvoUsage(params = {}) {
  if (!resolveUseRealApi()) {
    await delay()
    return {
      data: {
        ok: true,
        generatedAt: new Date().toISOString(),
        thresholds: {
          heavyContactsMin: 2000,
          heavyMsgs24hMin: 400,
          heavyCap: 12,
          yellowHeavy: 8,
          yellowOpen: 40,
          redOpen: 55,
          yellowUnhealthy: 2,
          redUnhealthy: 3,
          redEmptyStore7d: 5,
        },
        hosts: [
          {
            id: 'primary',
            label: 'Evo 1',
            configured: true,
            open: 42,
            total: 55,
            heavy: 9,
            heavyCap: 12,
            stale: 2,
            recovering: 1,
            unknown: 3,
            healthy: 36,
            emptyStorePartials7d: 4,
            healthPct: 38,
            level: 'red',
            advice: 'Sobrecarga — hora de subir outra Evolution (9/12 pesadas, 42 OPEN)',
          },
          {
            id: 'secondary',
            label: 'Evo 2',
            configured: true,
            open: 8,
            total: 10,
            heavy: 1,
            heavyCap: 12,
            stale: 0,
            recovering: 0,
            unknown: 1,
            healthy: 7,
            emptyStorePartials7d: 0,
            healthPct: 91,
            level: 'green',
            advice: 'Capacidade ok',
          },
          ...mockEvoHostsState.hosts
            .filter((h) => h.status === 'ready')
            .map((h) => ({
              id: h.slug,
              label: h.label,
              configured: true,
              open: 0,
              total: 0,
              heavy: 0,
              heavyCap: 12,
              stale: 0,
              recovering: 0,
              unknown: 0,
              healthy: 0,
              emptyStorePartials7d: 0,
              healthPct: 100,
              level: 'green',
              advice: 'Capacidade ok',
            })),
        ],
        connections: [
          {
            userId: 'u-luis',
            email: 'basesetatacado@gmail.com',
            name: 'Luis - Baseset',
            orgId: 'org-baseset',
            orgName: 'Luis - Baseset',
            instanceName: 'vesto-luis',
            evolutionHost: 'primary',
            hostLabel: 'Evo 1',
            connected: true,
            status: 'OPEN',
            syncHealth: 'STALE',
            needsManualReconnect: true,
            lastWebhookAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
            phone: null,
            contacts: 6545,
            msgs24h: 0,
            weight: 'heavy',
            signal: 'reconnect',
          },
          {
            userId: 'u-alice',
            email: 'alice_homelisas@vesto.com',
            name: 'Alice',
            orgId: 'org-hl',
            orgName: 'HOME LISAS 1',
            instanceName: 'vesto-alice',
            evolutionHost: 'primary',
            hostLabel: 'Evo 1',
            connected: true,
            status: 'OPEN',
            syncHealth: 'HEALTHY',
            needsManualReconnect: false,
            lastWebhookAt: new Date(Date.now() - 4 * 60_000).toISOString(),
            phone: null,
            contacts: 4200,
            msgs24h: 840,
            weight: 'heavy',
            signal: 'ok',
          },
          {
            userId: 'u-larissa',
            email: 'larissa_homelisas@vesto.com',
            name: 'Larissa',
            orgId: 'org-hl',
            orgName: 'HOME LISAS 1',
            instanceName: 'vesto-larissa',
            evolutionHost: 'primary',
            hostLabel: 'Evo 1',
            connected: true,
            status: 'OPEN',
            syncHealth: 'RECOVERING',
            needsManualReconnect: false,
            lastWebhookAt: new Date(Date.now() - 50 * 60_000).toISOString(),
            phone: null,
            contacts: 3900,
            msgs24h: 510,
            weight: 'heavy',
            signal: 'recovering',
          },
          {
            userId: 'u-tarot',
            email: 'tarot@vesto.com',
            name: 'Tarot',
            orgId: 'org-tarot',
            orgName: 'Tarot',
            instanceName: 'vesto-tarot',
            evolutionHost: 'secondary',
            hostLabel: 'Evo 2',
            connected: true,
            status: 'OPEN',
            syncHealth: 'HEALTHY',
            needsManualReconnect: false,
            lastWebhookAt: new Date(Date.now() - 90_000).toISOString(),
            phone: null,
            contacts: 800,
            msgs24h: 95,
            weight: 'light',
            signal: 'ok',
          },
        ],
        summary: { totalConnections: 65, open: 50, heavy: 10, unhealthy: 3, avgHealthPct: 58 },
        provision: {
          enabled: true,
          canProvision: true,
          missingEnv: [],
          mock: true,
        },
      },
    }
  }
  return apiClient.get('/admin/evo-usage', { params })
}

export async function createAdminEvoHost() {
  if (!resolveUseRealApi()) {
    await delay(400)
    const n = mockEvoHostsState.hosts.length + 3
    const host = {
      id: `mock-evo-${Date.now()}`,
      slug: `evo${n}`,
      label: `Evo ${n}`,
      baseUrl: null,
      status: 'provisioning',
      railwayServiceId: null,
      provisionStep: 'create_service',
      lastError: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    mockEvoHostsState.hosts.push(host)
    setTimeout(() => {
      host.status = 'ready'
      host.provisionStep = 'ready'
      host.baseUrl = `https://evolution-api-${host.slug}-mock.up.railway.app`
      host.updatedAt = new Date().toISOString()
    }, 2500)
    return { data: { ok: true, host } }
  }
  return apiClient.post('/admin/evo-hosts')
}

export async function getAdminEvoHost(id) {
  if (!resolveUseRealApi()) {
    await delay(150)
    const host = mockEvoHostsState.hosts.find((h) => h.id === id)
    if (!host) throw new Error('Host não encontrado.')
    return { data: { ok: true, host: { ...host } } }
  }
  return apiClient.get(`/admin/evo-hosts/${encodeURIComponent(id)}`)
}

// Os indicadores varrem muitas mensagens na primeira carga; depois saem do cache do servidor.
const ADMIN_METRICS_TIMEOUT = 90000

function adminCall(run) {
  if (!resolveUseRealApi()) return Promise.reject(new Error('Disponível apenas com API real.'))
  return run()
}

export const getAdminOverview = (params) =>
  adminCall(() => apiClient.get('/admin/overview', { params, timeout: ADMIN_METRICS_TIMEOUT }))
export const getAdminCompanies = (params) =>
  adminCall(() => apiClient.get('/admin/companies', { params, timeout: ADMIN_METRICS_TIMEOUT }))
export const getAdminCompany = (id, params) =>
  adminCall(() => apiClient.get(`/admin/companies/${encodeURIComponent(id)}`, { params, timeout: ADMIN_METRICS_TIMEOUT }))
export const setAdminCompanySuspension = (id, body) =>
  adminCall(() => apiClient.post(`/admin/companies/${encodeURIComponent(id)}/suspension`, body))
export const setAdminUserSuspension = (id, body) =>
  adminCall(() => apiClient.post(`/admin/users/${encodeURIComponent(id)}/suspension`, body))
export const getAdminTeam = () => adminCall(() => apiClient.get('/admin/team'))
export const addAdminTeamMember = (body) => adminCall(() => apiClient.post('/admin/team', body))
export const setAdminTeamLevel = (id, level) =>
  adminCall(() => apiClient.patch(`/admin/team/${encodeURIComponent(id)}`, { level }))
export const removeAdminTeamMember = (id) => adminCall(() => apiClient.delete(`/admin/team/${encodeURIComponent(id)}`))
export const getAdminAudit = (params) => adminCall(() => apiClient.get('/admin/audit', { params }))

export async function getAdminOrganizations(params = {}) {
  if (!resolveUseRealApi()) {
    await delay()
    return { data: { organizations: [], total: 0, page: 1, pageSize: 20 } }
  }
  return apiClient.get('/admin/organizations', { params })
}

export async function getAdminOrganization(orgId) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.get(`/admin/organizations/${encodeURIComponent(orgId)}`)
}

export async function createAdminOrganization(body) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.post('/admin/organizations', body)
}

export async function patchAdminOrganization(orgId, body) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.patch(`/admin/organizations/${orgId}`, body)
}

export async function deleteAdminOrganization(orgId) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.delete(`/admin/organizations/${encodeURIComponent(orgId)}`)
}

export async function createAdminOrgMember(orgId, body) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.post(`/admin/organizations/${orgId}/members/create`, body)
}

export async function patchAdminOrgMember(orgId, userId, body) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.patch(`/admin/organizations/${orgId}/members/${userId}`, body)
}

export async function deleteAdminOrgMember(orgId, userId) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.delete(`/admin/organizations/${orgId}/members/${userId}`)
}

export async function patchAdminUser(userId, body) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.patch(`/admin/users/${encodeURIComponent(userId)}`, body)
}

export async function patchAdminUserPlan(userId, planId) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.patch(`/admin/users/${encodeURIComponent(userId)}/subscription`, { planId })
}

export async function deleteAdminUser(userId) {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  return apiClient.delete(`/admin/users/${encodeURIComponent(userId)}`)
}

export function getImpersonationInfo() {
  try {
    const raw = sessionStorage.getItem('vg_impersonating')
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function readStashedStaffPermissions() {
  try {
    return JSON.parse(sessionStorage.getItem('vg_admin_auth') || '{}').permissions || []
  } catch {
    return []
  }
}

function stashAdminSessionForImpersonation() {
  const token = localStorage.getItem('vg_auth_token')
  const auth = localStorage.getItem('vg_auth')
  if (token) sessionStorage.setItem('vg_admin_token', token)
  if (auth) sessionStorage.setItem('vg_admin_auth', auth)
}

/** mode: 'view' (só ver) | 'full' (controle total). */
export async function impersonateAdminUser(userId, mode = 'view') {
  if (!resolveUseRealApi()) throw new Error('Disponível apenas com API real.')
  const { data } = await apiClient.post(`/admin/users/${encodeURIComponent(userId)}/impersonate`, { mode })
  stashAdminSessionForImpersonation()
  sessionStorage.setItem(
    'vg_impersonating',
    JSON.stringify({
      userId: data.user.id,
      name: data.user.name,
      email: data.user.email,
      mode: data.mode,
      staffPermissions: readStashedStaffPermissions(),
    }),
  )
  sessionUser = data.user
  localStorage.setItem('vg_auth', JSON.stringify(data.user))
  localStorage.setItem('vg_auth_token', data.token)
  // Troca de conta: zera caches + reconnect socket com o token do alvo
  const { resetRealtimeAndCaches } = await import('../lib/sessionIsolation.js')
  resetRealtimeAndCaches()
  return data
}

export function exitImpersonation() {
  const adminToken = sessionStorage.getItem('vg_admin_token')
  const adminAuth = sessionStorage.getItem('vg_admin_auth')
  sessionStorage.removeItem('vg_admin_token')
  sessionStorage.removeItem('vg_admin_auth')
  sessionStorage.removeItem('vg_impersonating')
  if (adminToken) localStorage.setItem('vg_auth_token', adminToken)
  else localStorage.removeItem('vg_auth_token')
  if (adminAuth) {
    localStorage.setItem('vg_auth', adminAuth)
    try {
      sessionUser = JSON.parse(adminAuth)
    } catch {
      sessionUser = null
    }
  } else {
    localStorage.removeItem('vg_auth')
    sessionUser = null
  }
  import('../lib/sessionIsolation.js').then(({ resetRealtimeAndCaches }) => resetRealtimeAndCaches()).catch(() => {})
  return sessionUser
}

export async function createAdminUser(body) {
  if (!resolveUseRealApi()) {
    await delay()
    return {
      data: {
        user: {
          id: `u-${Date.now()}`,
          name: body?.name || 'Novo usuário',
          email: body?.email || 'novo@exemplo.com',
          role: body?.role || 'USER',
          createdAt: new Date().toISOString(),
          plan: { name: 'ILIMITADO', slug: 'free' },
        },
      },
    }
  }
  return apiClient.post('/admin/users', body)
}

export function loadSessionFromStorage() {
  try {
    const raw = localStorage.getItem('vg_auth') || localStorage.getItem('gf_auth')
    if (raw) sessionUser = JSON.parse(raw)
  } catch {
    sessionUser = null
  }
  // Demo local: sessão antiga sem orgRole não via Integrações (ownerOnly)
  if (!resolveUseRealApi() && sessionUser && !sessionUser.orgRole) {
    sessionUser = { ...sessionUser, orgRole: mockUser.orgRole || 'OWNER' }
    try {
      localStorage.setItem('vg_auth', JSON.stringify(sessionUser))
    } catch {
      /* ignore */
    }
  }
  return sessionUser
}

export function logout() {
  sessionUser = null
  localStorage.removeItem('vg_auth')
  localStorage.removeItem('vg_auth_token')
  sessionStorage.removeItem('vg_admin_token')
  sessionStorage.removeItem('vg_admin_auth')
  sessionStorage.removeItem('vg_impersonating')
  import('../lib/sessionIsolation.js').then(({ resetRealtimeAndCaches }) => resetRealtimeAndCaches()).catch(() => {})
}

export async function getGroups() {
  if (resolveUseRealApi()) return apiClient.get('/groups')
  return mockResponse({ groups: mockGroups })
}

export async function discoverGroups() {
  if (resolveUseRealApi()) return apiClient.post('/groups/discover')
  return mockResponse({
    groups: mockGroups.map((group) => ({ ...group, status: 'pendente', monitoringEnabled: false, messageSyncStatus: 'IDLE' })),
    sync: { status: 'GROUPS_FOUND', progress: 100, groupsCount: mockGroups.length },
    import: { status: 'IDLE', total: 0, done: 0, backfillDays: 2 },
  })
}

export async function selectGroups(groupIds = []) {
  if (resolveUseRealApi()) return apiClient.post('/groups/select', { groupIds })
  const selected = new Set(groupIds)
  return mockResponse({
    groups: mockGroups.map((group) => ({
      ...group,
      monitoringEnabled: selected.has(group.id),
      messageSyncStatus: selected.has(group.id) ? 'READY' : 'IDLE',
      messagesSyncedCount: selected.has(group.id) ? 42 : 0,
      status: selected.has(group.id) ? 'ativo' : group.status,
    })),
    import: { status: 'READY', total: groupIds.length, done: groupIds.length, backfillDays: 2 },
  })
}

export async function setGroupsStatus(groupIds = [], status = 'ativo') {
  if (resolveUseRealApi()) return apiClient.post('/groups/status', { groupIds, status })
  const sel = new Set(groupIds)
  return mockResponse({
    groups: mockGroups.map((g) => (sel.has(g.id) ? { ...g, status, monitoringEnabled: status === 'ativo' } : g)),
  })
}

export async function syncGroups(groupIds = []) {
  if (resolveUseRealApi()) {
    const body = groupIds?.length ? { groupIds } : {}
    return apiClient.post('/groups/sync', body)
  }
  return mockResponse({ groups: mockGroups, import: { status: 'READY', total: mockGroups.length, done: mockGroups.length, backfillDays: 2 } })
}

export async function getGroupMessages(id, limit = 100) {
  if (resolveUseRealApi()) return apiClient.get(`/groups/${encodeURIComponent(id)}/messages`, { params: { limit } })
  return mockResponse({ groupName: 'Grupo', messages: [] })
}

export async function getGroupDetails(id) {
  if (resolveUseRealApi()) return apiClient.get(`/groups/${encodeURIComponent(id)}`)
  await delay()
  const group = mockGroups.find((g) => g.id === id)
  if (!group) throw new Error('Grupo não encontrado')
  const rawMembers = mockGroupMembersByGroup[id] || mockGroupMembersByGroup.g1
  const members = rawMembers.map((m) => ({
    ...m,
    lastActivity: m.lastActivity || new Date().toISOString(),
    joinedAt: m.joinedAt || new Date(Date.now() - 1000 * 60 * 60 * 24 * 5).toISOString(),
    messageCount: m.messageCount ?? 2,
  }))
  const activity = mockDashboardMetrics.messagesLast7Days.map((d, i) => ({
    day: d.day,
    msgs: Math.round(40 + Math.random() * 80 + i * 5),
  }))
  return mockResponse({ group, members, activity, settings: { ...mockGroupSettings } })
}

export async function getGroupMemberTimeline(groupId, memberId) {
  if (resolveUseRealApi()) {
    return apiClient.get(
      `/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}/timeline`,
    )
  }
  await delay()
  const now = Date.now()
  return mockResponse({
    member: {
      id: memberId,
      name: 'Membro',
      phone: '—',
      status: 'ativo',
      joinedAt: new Date(now - 86400000 * 5).toISOString(),
      lastActivity: new Date(now - 3600000).toISOString(),
      messageCount: 2,
    },
    events: [
      {
        type: 'message',
        at: new Date(now - 3600000).toISOString(),
        label: 'Olá, tenho interesse no catálogo',
        messageType: 'text',
      },
      {
        type: 'joined',
        at: new Date(now - 86400000 * 5).toISOString(),
        label: 'Registrado no grupo (primeira sincronização)',
      },
    ],
    meta: { retentionDays: 2, source: 'mock', messageSyncStatus: 'READY', messagesSyncedCount: 10 },
  })
}

export async function syncGroupMessages(groupId) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/groups/${encodeURIComponent(groupId)}/messages/sync`)
  }
  await delay()
  return mockResponse({ ok: true, message: 'Sincronização iniciada (mock).' })
}

export async function updateGroupConfig(groupId, payload = {}) {
  if (resolveUseRealApi()) return apiClient.put(`/groups/${encodeURIComponent(groupId)}/config`, payload)
  return mockResponse({ ok: true, ...payload })
}

export async function getGroupX1Deliveries(groupId, limit = 30) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/groups/${encodeURIComponent(groupId)}/x1/deliveries`, { params: { limit } })
  }
  return mockResponse({ deliveries: [] })
}

export async function testGroupX1(groupId, { kind, participantJid }) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/groups/${encodeURIComponent(groupId)}/x1/test`, { kind, participantJid })
  }
  await delay()
  return mockResponse({
    ok: true,
    delivery: {
      id: `x1-${Date.now()}`,
      kind,
      participantJid,
      status: 'sent',
      source: 'test',
      createdAt: new Date().toISOString(),
    },
  })
}

export async function setGroupParticipantsStatus(groupId, participantIds = [], status = 'ativo') {
  if (resolveUseRealApi()) {
    return apiClient.post(`/groups/${encodeURIComponent(groupId)}/participants/status`, { participantIds, status })
  }
  await delay()
  return mockResponse({ updated: participantIds.length, status })
}

export async function sendMessage({
  groupIds,
  templateId,
  body,
  mediaType,
  mediaBase64,
  mediaMime,
  mediaName,
  mentionsJson,
  linkPreview,
}) {
  if (resolveUseRealApi()) {
    return apiClient.post(
      '/messages/send',
      {
        groupIds,
        templateId,
        body,
        mediaType,
        mediaBase64,
        mediaMime,
        mediaName,
        mentionsJson,
        linkPreview,
      },
      { timeout: mediaBase64 ? 600000 : 120000 },
    )
  }
  await delay()
  return mockResponse({ results: (groupIds || []).map((id) => ({ groupJid: id, status: 'entregue' })), sent: groupIds?.length || 0 })
}

export async function getTemplates() {
  if (resolveUseRealApi()) return apiClient.get('/messages/templates')
  return mockResponse({ templates: [] })
}

export async function getTemplate(id) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/messages/templates/${encodeURIComponent(id)}`, { timeout: 120000 })
  }
  return mockResponse({ template: { id, name: '', body: '', mediaType: 'none' } })
}

export async function createTemplate(payload) {
  if (resolveUseRealApi()) {
    return apiClient.post('/messages/templates', payload, { timeout: payload?.mediaBase64 ? 600000 : 120000 })
  }
  return mockResponse({ template: { id: `tpl-${Date.now()}`, ...payload } })
}

export async function updateTemplate(id, payload) {
  if (resolveUseRealApi()) {
    return apiClient.put(`/messages/templates/${encodeURIComponent(id)}`, payload, {
      timeout: payload?.mediaBase64 ? 600000 : 120000,
    })
  }
  return mockResponse({ template: { id, ...payload } })
}

export async function deleteTemplate(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/messages/templates/${encodeURIComponent(id)}`)
  return mockResponse({ ok: true })
}

export async function updateAutomation(id, payload) {
  if (resolveUseRealApi()) return apiClient.patch(`/automations/${encodeURIComponent(id)}`, payload)
  return mockResponse({ automation: { id, ...payload } })
}

export async function deleteAutomation(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/automations/${encodeURIComponent(id)}`)
  return mockResponse({ ok: true })
}

export async function putAutomation(id, payload) {
  if (resolveUseRealApi()) {
    return apiClient.put(`/automations/${encodeURIComponent(id)}`, payload, {
      timeout: payload?.mediaBase64 ? 600000 : 120000,
    })
  }
  return mockResponse({ automation: { id, ...payload } })
}

export async function getSendJob(id) {
  if (resolveUseRealApi()) return apiClient.get(`/messages/jobs/${encodeURIComponent(id)}`)
  return mockResponse({ job: { id, status: 'done', total: 1, done: 1, sent: 1, failed: 0 } })
}

export async function getCadences() {
  if (resolveUseRealApi()) return apiClient.get('/cadences')
  return mockResponse({ cadences: [] })
}

export async function createCadence(name) {
  if (resolveUseRealApi()) return apiClient.post('/cadences', { name })
  return mockResponse({ cadence: { id: `cad-${Date.now()}`, name } })
}

export async function renameCadence(id, name) {
  if (resolveUseRealApi()) return apiClient.patch(`/cadences/${encodeURIComponent(id)}`, { name })
  return mockResponse({ cadence: { id, name } })
}

export async function deleteCadence(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/cadences/${encodeURIComponent(id)}`)
  return mockResponse({ ok: true })
}

export async function setCadenceAutomations(id, automationIds) {
  if (resolveUseRealApi()) return apiClient.post(`/cadences/${encodeURIComponent(id)}/automations`, { automationIds })
  return mockResponse({ automations: [] })
}

export async function setCadenceStatus(id, status) {
  if (resolveUseRealApi()) return apiClient.post(`/cadences/${encodeURIComponent(id)}/status`, { status })
  return mockResponse({ automations: [] })
}

export async function getMessageHistory(params = {}) {
  if (resolveUseRealApi()) return apiClient.get('/messages/history', { params })
  return mockResponse({ items: mockMessageHistory, total: mockMessageHistory.length, limit: 50, offset: 0 })
}

export async function getGroupMessageActivity(limit = 40) {
  if (resolveUseRealApi()) return apiClient.get('/messages/activity', { params: { limit } })
  return mockResponse({ items: [], meta: { messageRetentionDays: 2 } })
}

export async function createAutomation(payload) {
  if (resolveUseRealApi()) {
    return apiClient.post('/automations', payload, { timeout: payload?.mediaBase64 ? 600000 : 120000 })
  }
  await delay()
  return mockResponse({ automation: { id: `auto-${Date.now()}`, status: 'ativa', ...payload } })
}

export async function getAutomations() {
  if (resolveUseRealApi()) return apiClient.get('/automations')
  return mockResponse({ automations: [] })
}

export async function getAutomation(id) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/automations/${encodeURIComponent(id)}`, { timeout: 120000 })
  }
  return mockResponse({ automation: { id, name: '', mediaType: 'none' } })
}

export async function getMembers(params = {}, config = {}) {
  if (resolveUseRealApi()) return apiClient.get('/members', { params, timeout: 60000, ...config })
  await delay()
  let members = [...mockMembersGlobal].map((m) => {
    const hasGroup = (m.groupIds || []).length > 0
    const hasX1 = Boolean(m.hasX1 || m.isCrmLead)
    const origin = hasX1 && hasGroup ? 'both' : hasX1 ? 'x1' : 'group'
    return { ...m, hasX1, hasGroup, origin, groupNames: m.groups || [] }
  })
  const activeOnly = params.activeGroupsOnly === '1' || params.activeGroupsOnly === true
  const activeIds = new Set(mockGroups.filter((g) => g.status === 'ativo').map((g) => g.id))
  if (activeOnly) {
    members = members
      .map((m) => {
        const ids = (m.groupIds || []).filter((id) => activeIds.has(id))
        const names = ids.map((id) => mockGroups.find((g) => g.id === id)?.name).filter(Boolean)
        const hasGroup = ids.length > 0
        const hasX1 = Boolean(m.hasX1 || m.isCrmLead)
        return {
          ...m,
          groupIds: ids,
          groups: names,
          groupNames: names,
          hasGroup,
          hasX1,
          origin: hasX1 && hasGroup ? 'both' : hasX1 ? 'x1' : 'group',
        }
      })
      .filter((m) => m.groupIds.length > 0 || m.hasX1)
  }
  if (params.groupId) members = members.filter((m) => (m.groupIds || []).includes(params.groupId))
  if (params.origin) members = members.filter((m) => m.origin === params.origin)
  if (params.tag) {
    const t = String(params.tag).toLowerCase()
    members = members.filter(
      (m) =>
        (m.tags || []).some((x) => String(x).toLowerCase() === t) ||
        (m.crmTags || []).some((x) => String(x).toLowerCase() === t),
    )
  }
  if (params.dateFrom || params.dateTo) {
    const from = params.dateFrom ? new Date(`${params.dateFrom}T00:00:00`).getTime() : null
    const to = params.dateTo ? new Date(`${params.dateTo}T23:59:59.999`).getTime() : null
    members = members.filter((m) => {
      const last = new Date(m.lastActivity).getTime()
      if (Number.isNaN(last)) return false
      if (from != null && last < from) return false
      if (to != null && last > to) return false
      return true
    })
  }
  if (params.q) {
    const q = String(params.q).toLowerCase()
    members = members.filter((m) => m.name.toLowerCase().includes(q) || m.phone.includes(q))
  }
  const filteredX1Only = members.filter((m) => m.origin === 'x1').length
  const filteredGroupOnly = members.filter((m) => m.origin === 'group').length
  const filteredBoth = members.filter((m) => m.origin === 'both').length
  return mockResponse({
    members,
    groups: mockGroups,
    total: members.length,
    meta: {
      groupsTotal: mockGroups.length,
      groupsWithParticipants: mockGroups.length,
      filteredTotal: members.length,
      filteredX1Only,
      filteredGroupOnly,
      filteredBoth,
    },
  })
}

export async function syncMembersParticipants(maxGroups = 8) {
  if (resolveUseRealApi()) return apiClient.post('/members/sync-participants', { maxGroups })
  return mockResponse({ synced: mockGroups.filter((g) => g.status === 'ativo').length, failed: 0, attempted: maxGroups })
}

export async function getMemberDetails(id) {
  await delay()
  const m = mockMembersGlobal.find((x) => x.id === id)
  if (!m) throw new Error('Membro não encontrado')
  return mockResponse({ member: m })
}

export async function getAnalytics(period = '2d', { startDate, endDate } = {}) {
  if (resolveUseRealApi()) {
    const params = { period }
    if (startDate) params.startDate = startDate
    if (endDate) params.endDate = endDate
    return apiClient.get('/analytics', { params })
  }
  await delay()
  return mockResponse({ ...mockAnalytics, period })
}

export async function getOverview({ groupIds = [], period = '2d' } = {}) {
  if (resolveUseRealApi()) {
    const params = { period }
    if (groupIds?.length) params.groupIds = groupIds.join(',')
    return apiClient.get('/overview', { params })
  }
  await delay()
  return mockResponse(mockDashboardMetrics)
}

export async function refreshOverview({ groupIds = [], period = '2d' } = {}) {
  if (resolveUseRealApi()) {
    const body = { period }
    if (groupIds?.length) body.groupIds = groupIds
    return apiClient.post('/overview/refresh', body)
  }
  return getOverview({ groupIds, period })
}

export async function getReportDashboard({
  period = '7d',
  startDate,
  endDate,
  groupIds = [],
  metaPeriod,
  sellerUserId,
  funnelTagGroups = '',
} = {}) {
  if (resolveUseRealApi()) {
    const params = { period }
    // Datas custom só no período personalizado (evita contaminar hoje/7d/30d).
    if (period === 'custom') {
      if (startDate) params.startDate = startDate
      if (endDate) params.endDate = endDate
    }
    if (metaPeriod) params.metaPeriod = metaPeriod
    if (groupIds?.length) params.groupIds = groupIds.join(',')
    if (sellerUserId) params.sellerUserId = sellerUserId
    if (funnelTagGroups) params.funnelTagGroups = funnelTagGroups
    // Relatório agrega CRM + grupos + Meta Ads: o padrão de 15s abortava o painel inteiro.
    return apiClient.get('/reports/dashboard', { params, timeout: 60000 })
  }
  await delay()
  return mockResponse(mockDashboardMetrics)
}

/** @deprecated use getOverview */
export async function getDashboardSummary() {
  return getOverview()
}

export async function getIntegrations() {
  if (resolveUseRealApi()) return apiClient.get('/integrations')
  return mockResponse({
    integrations: [
      {
        id: 'meta',
        name: 'Meta (Facebook)',
        description: 'Envia orçamentos e vendas do CRM para o Pixel.',
        connected: false,
        provider: 'meta',
      },
    ],
  })
}

export async function getMetaIntegration(params = {}) {
  if (resolveUseRealApi()) {
    const query = {}
    if (params.enrich) query.enrich = '1'
    return apiClient.get('/integrations/meta', { params: query })
  }
  return mockResponse({ integration: null })
}

export async function saveMetaLpSettings(payload) {
  if (resolveUseRealApi()) return apiClient.patch('/integrations/meta/lp', payload)
  return mockResponse({
    integration: {
      allowedOrigins: payload.allowedOrigins || [],
      lpWhatsapp: payload.lpSellers?.[0]?.phone || '',
      lpWhatsappMsg: payload.lpWhatsappMsg || payload.lpMessages?.[0]?.message || '',
      lpMessages: payload.lpMessages || [],
      lpRotatorMode: payload.lpRotatorMode || 'sequential',
      lpSellers: payload.lpSellers || [],
      lpGroupInviteUrl: payload.lpGroupInviteUrl || '',
      vestoPublicKey: 'vpk_demo123',
    },
  })
}

export async function saveMetaIntegration(payload) {
  if (resolveUseRealApi()) return apiClient.put('/integrations/meta', payload)
  return mockResponse({
    integration: {
      pixelId: payload.pixelId,
      facebookPageId: payload.facebookPageId || payload.wabaIds?.[0] || '',
      wabaIds: payload.wabaIds || (payload.facebookPageId ? [payload.facebookPageId] : []),
      enabled: payload.enabled !== false,
      sendQuotes: payload.sendQuotes !== false,
      sendPurchases: payload.sendPurchases !== false,
      testEventCode: payload.testEventCode || '',
      allowedOrigins: payload.allowedOrigins || [],
      lpWhatsapp: payload.lpWhatsapp || payload.lpSellers?.[0]?.phone || '',
      lpWhatsappMsg: payload.lpWhatsappMsg || '',
      lpRotatorMode: payload.lpRotatorMode || 'sequential',
      lpSellers: payload.lpSellers || [],
      vestoPublicKey: 'vpk_demo123',
      hasAccessToken: true,
      connected: true,
    },
  })
}

export async function testMetaIntegration() {
  if (resolveUseRealApi()) return apiClient.post('/integrations/meta/test')
  return mockResponse({ ok: true, message: 'Eventos de teste enviados (simulado).' })
}

/** Valida WABA + token + dataset WhatsApp (CTWA / campanhas de mensagem). */
export async function validateMetaCtwa(payload = {}) {
  if (resolveUseRealApi()) return apiClient.post('/integrations/meta/validate-ctwa', payload)
  return mockResponse({
    ok: false,
    overall: 'warn',
    summary: 'Validação CTWA simulada (API real desligada).',
    readyForMessagingCampaigns: false,
    checks: [],
    nextSteps: [],
    wabaResults: [],
  })
}

export async function getMetaAdsDashboard(period = '7d') {
  if (resolveUseRealApi()) return apiClient.get('/integrations/meta/ads', { params: { period } })
  return mockResponse({
    ok: true,
    period,
    account: { id: 'act_000', name: 'Conta demo', currency: 'BRL' },
    summary: { spend: 1250.5, impressions: 45000, clicks: 890, cpc: 1.4 },
    campaigns: [
      { id: '1', name: 'Campanha LP WhatsApp', spend: 800, impressions: 30000, clicks: 520, cpc: 1.54 },
      { id: '2', name: 'CTWA Mensagem', spend: 450.5, impressions: 15000, clicks: 370, cpc: 1.22 },
    ],
    creatives: [
      {
        id: 'ad-1',
        name: 'Criativo vídeo 01',
        status: 'ACTIVE',
        campaignName: 'Campanha LP WhatsApp',
        thumbnailUrl: null,
        title: 'Fale conosco no WhatsApp',
        body: 'Orçamento rápido para seu projeto.',
      },
    ],
    syncedAt: new Date().toISOString(),
  })
}

export async function getMetaAdPreview(adId, { format } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/reports/meta/ads/${encodeURIComponent(adId)}/preview`, {
      params: format ? { format } : undefined,
    })
  }
  return mockResponse({
    ok: true,
    adId,
    adFormat: format || 'MOBILE_FEED_STANDARD',
    html: '<div style="padding:24px;font-family:sans-serif">Prévia simulada do anúncio</div>',
    iframeSrc: null,
  })
}

export async function testMetaAdsConnection(payload = {}) {
  if (resolveUseRealApi()) return apiClient.post('/integrations/meta/ads/test', payload)
  return mockResponse({
    ok: true,
    matchesRequested: true,
    requestedAdAccountId: payload.adAccountId || 'act_123',
    message: 'Conta de anúncios conectada (simulado).',
    account: { id: 'act_123', name: 'Conta teste', currency: 'BRL', status: 1 },
  })
}

export async function connectWhatsApp(payload = {}) {
  if (resolveUseRealApi()) return apiClient.post('/whatsapp/connect', payload || {})
  await delay(600)
  whatsappConnected = true
  return mockResponse({ connected: true, qr: null, pairingCode: null })
}

export async function disconnectWhatsApp() {
  if (resolveUseRealApi()) return apiClient.post('/whatsapp/disconnect')
  await delay(400)
  whatsappConnected = false
  return mockResponse({ connected: false })
}

export async function getWhatsAppStatus() {
  if (resolveUseRealApi()) return apiClient.get('/whatsapp/status')
  return mockResponse({ connected: whatsappConnected, lastSync: mockWhatsAppStatus.lastSync })
}

// ============================= CRM =============================

const MOCK_CRM_CONVERSATIONS = [
  {
    id: 'mock-c1',
    remoteJid: '5511999990001@s.whatsapp.net',
    lastMessageAt: new Date(Date.now() - 3600_000).toISOString(),
    lastMessagePreview: 'claro! Segunda cedinho te dou um toque aqui…',
    lastMessageFromMe: false,
    unreadCount: 2,
    aiEnabled: false,
    contact: {
      id: 'mock-ct1',
      name: 'Dalizz jeans',
      savedName: 'Dalizz jeans',
      phone: '5511999990001',
      avatarUrl: null,
      tags: [{ id: 't1', name: 'QUALIFICADO', color: '#38bdf8' }],
    },
  },
  {
    id: 'mock-c2',
    remoteJid: '5511988880002@s.whatsapp.net',
    lastMessageAt: new Date(Date.now() - 86_400_000).toISOString(),
    lastMessagePreview: 'Oi, ainda tem interesse?',
    lastMessageFromMe: false,
    unreadCount: 0,
    aiEnabled: false,
    contact: {
      id: 'mock-ct2',
      name: 'Patricia',
      savedName: 'Patricia',
      phone: '5511988880002',
      avatarUrl: null,
      tags: [],
    },
  },
]

const MOCK_CRM_MESSAGES = {
  'mock-c1': [
    {
      id: 'm1',
      conversationId: 'mock-c1',
      fromMe: true,
      type: 'text',
      body: 'Oi! Tudo bem? Passando para saber se ainda faz sentido conversarmos.',
      status: 'read',
      timestamp: new Date(Date.now() - 7200_000).toISOString(),
    },
    {
      id: 'm2',
      conversationId: 'mock-c1',
      fromMe: false,
      type: 'text',
      body: 'claro! Segunda cedinho te dou um toque aqui 😊',
      status: 'delivered',
      timestamp: new Date(Date.now() - 3600_000).toISOString(),
    },
  ],
  'mock-c2': [
    {
      id: 'm3',
      conversationId: 'mock-c2',
      fromMe: true,
      type: 'text',
      body: 'Oi Patricia! Tudo bem?',
      status: 'read',
      timestamp: new Date(Date.now() - 90_000_000).toISOString(),
    },
  ],
}

export async function getCrmConversations(params = {}) {
  if (resolveUseRealApi()) {
    // Inbox org (dona + vendedoras) pode passar de 15s sob carga de mídia/sync.
    return apiClient.get('/crm/conversations', { params, timeout: 45000 })
  }
  return mockResponse({
    conversations: MOCK_CRM_CONVERSATIONS,
    total: MOCK_CRM_CONVERSATIONS.length,
    limit: 100,
    offset: 0,
  })
}

export async function getCrmConversation(id) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/conversations/${encodeURIComponent(id)}`)
  const conversation = MOCK_CRM_CONVERSATIONS.find((c) => c.id === id) || null
  return mockResponse({ conversation })
}

export async function getCrmConversationMessages(id, params = {}) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/conversations/${encodeURIComponent(id)}/messages`, { params })
  return mockResponse({ messages: MOCK_CRM_MESSAGES[id] || [], hasMore: false })
}

export async function getCrmMessageMedia(messageId) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/crm/messages/${encodeURIComponent(messageId)}/media`, { timeout: 120000 })
  }
  return mockResponse({ kind: 'audio', mimetype: 'audio/ogg', base64: '' })
}

export async function getGroupMessageMedia(messageId) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/groups/messages/${encodeURIComponent(messageId)}/media`, { timeout: 120000 })
  }
  return mockResponse({ kind: 'image', mimetype: 'image/jpeg', base64: '' })
}

export async function sendCrmMessage(id, payload) {
  if (resolveUseRealApi()) {
    const hasMedia = Boolean(payload?.mediaBase64)
    return apiClient.post(`/crm/conversations/${encodeURIComponent(id)}/send`, payload, {
      timeout: hasMedia ? 600000 : 120000,
    })
  }
  const message = {
    id: `mock-sent-${Date.now()}`,
    conversationId: id,
    fromMe: true,
    type: payload?.mediaType && payload.mediaType !== 'none' ? payload.mediaType : 'text',
    body: payload?.body || payload?.mediaName || '',
    mediaMime: payload?.mediaMime || null,
    status: 'sent',
    timestamp: new Date().toISOString(),
  }
  if (!MOCK_CRM_MESSAGES[id]) MOCK_CRM_MESSAGES[id] = []
  MOCK_CRM_MESSAGES[id].push(message)
  const conversation = MOCK_CRM_CONVERSATIONS.find((c) => c.id === id) || null
  if (conversation) {
    conversation.lastMessageAt = message.timestamp
    conversation.lastMessagePreview = message.body
    conversation.lastMessageFromMe = true
  }
  return mockResponse({ message, conversation })
}

export async function markCrmConversationRead(id) {
  if (resolveUseRealApi()) return apiClient.post(`/crm/conversations/${encodeURIComponent(id)}/read`)
  return mockResponse({ conversation: null })
}

export async function editCrmMessage(conversationId, messageId, body) {
  if (resolveUseRealApi()) {
    return apiClient.patch(
      `/crm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
      { body },
    )
  }
  return mockResponse({ message: { id: messageId, body, edited: true } })
}

export async function deleteCrmMessage(conversationId, messageId) {
  if (resolveUseRealApi()) {
    return apiClient.delete(
      `/crm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    )
  }
  return mockResponse({ message: { id: messageId, deleted: true, type: 'deleted', body: '' } })
}

export async function forwardCrmMessage(conversationId, messageId, targetConversationIds) {
  if (resolveUseRealApi()) {
    return apiClient.post(
      `/crm/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/forward`,
      { targetConversationIds },
    )
  }
  return mockResponse({ forwarded: targetConversationIds?.length || 0, results: [] })
}

export async function patchCrmConversation(id, payload) {
  if (resolveUseRealApi()) return apiClient.patch(`/crm/conversations/${encodeURIComponent(id)}`, payload)
  return mockResponse({ conversation: null })
}

export async function patchCrmContact(id, payload) {
  if (resolveUseRealApi()) return apiClient.patch(`/crm/contacts/${encodeURIComponent(id)}`, payload)
  return mockResponse({ contact: null })
}

export async function createCrmContact({ phone, name, notes, sellerUserId } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.post('/crm/contacts', {
      phone,
      ...(name != null ? { name } : {}),
      ...(notes != null ? { notes } : {}),
      ...(sellerUserId ? { sellerUserId } : {}),
    })
  }
  return mockResponse({
    created: true,
    message: 'Contato criado (simulado).',
    contact: { id: 'mock-contact', phone, name: name || null },
    conversation: { id: 'mock-convo', contact: { id: 'mock-contact', phone, name: name || null } },
  })
}

export async function createCrmSale(payload = {}) {
  if (resolveUseRealApi()) return apiClient.post('/crm/sales', payload)
  return mockResponse({
    ok: true,
    contactCreated: Boolean(payload.phone && !payload.contactId),
    message: 'Venda registrada (simulada).',
    contact: { id: payload.contactId || 'mock-contact' },
    conversation: null,
    tracking: null,
  })
}

export async function saveCrmContact(id, { name, saveOnWhatsapp = false }) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/${encodeURIComponent(id)}/save`, {
      name,
      saveOnWhatsapp: Boolean(saveOnWhatsapp),
    })
  }
  return mockResponse({ contact: { id, name, savedName: name }, whatsappSaved: false })
}

export async function reassignCrmContact(id, { sellerUserId }) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/${encodeURIComponent(id)}/reassign`, { sellerUserId })
  }
  return mockResponse({
    ok: true,
    merged: false,
    message: 'Lead atribuído (simulado).',
    conversation: null,
    contact: { id, userId: sellerUserId },
  })
}

export async function deleteCrmContact(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/contacts/${encodeURIComponent(id)}`)
  return mockResponse({ ok: true, contactId: id, conversationId: null })
}

export async function bulkDeleteCrmContacts(contactIds, { confirmPhrase = 'EXCLUIR' } = {}) {
  const ids = [...new Set((contactIds || []).map(String).filter(Boolean))]
  if (!ids.length) {
    return { data: { ok: true, deleted: 0, deletedIds: [], notFound: [], forbidden: [] } }
  }
  if (!resolveUseRealApi()) {
    return mockResponse({ ok: true, deleted: ids.length, deletedIds: ids, notFound: [], forbidden: [] })
  }

  const CHUNK = 500
  const aggregated = { ok: true, deleted: 0, deletedIds: [], notFound: [], forbidden: [] }

  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const res = await apiClient.post('/crm/contacts/bulk-delete', {
      contactIds: chunk,
      confirmPhrase,
    })
    const data = res.data || {}
    aggregated.deleted += data.deleted ?? 0
    aggregated.deletedIds.push(...(data.deletedIds || []))
    aggregated.notFound.push(...(data.notFound || []))
    aggregated.forbidden.push(...(data.forbidden || []))
  }

  return { data: aggregated }
}

export async function bulkArchiveCrmContacts(contactIds) {
  const ids = [...new Set((contactIds || []).map(String).filter(Boolean))]
  if (!ids.length) return { data: { ok: true, archived: 0 } }
  if (!resolveUseRealApi()) {
    return mockResponse({ ok: true, archived: ids.length })
  }
  const CHUNK = 500
  let archived = 0
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const res = await apiClient.post('/crm/contacts/bulk-archive', { contactIds: chunk })
    archived += res.data?.archived ?? chunk.length
  }
  return { data: { ok: true, archived } }
}

export async function bulkUnarchiveCrmContacts(contactIds) {
  const ids = [...new Set((contactIds || []).map(String).filter(Boolean))]
  if (!ids.length) return { data: { ok: true, unarchived: 0 } }
  if (!resolveUseRealApi()) {
    return mockResponse({ ok: true, unarchived: ids.length })
  }
  const CHUNK = 500
  let unarchived = 0
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK)
    const res = await apiClient.post('/crm/contacts/bulk-unarchive', { contactIds: chunk })
    unarchived += res.data?.unarchived ?? chunk.length
  }
  return { data: { ok: true, unarchived } }
}

export async function previewCrmContactImport({ rows, tagLote, etapaPadrao, fileName } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.post('/crm/contacts/import/preview', { rows, tagLote, etapaPadrao, fileName })
  }
  return mockResponse({
    previa: true,
    total: rows?.length || 0,
    matchedCount: 0,
    createdCount: rows?.length || 0,
    invalidCount: 0,
    duplicateCount: 0,
    amostras: { matched: [], created: [], invalid: [], duplicates: [] },
  })
}

export async function confirmCrmContactImport({ rows, tagLote, etapaPadrao, fileName } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.post('/crm/contacts/import/confirm', { rows, tagLote, etapaPadrao, fileName })
  }
  return mockResponse({
    previa: false,
    batchId: 'mock-batch',
    total: rows?.length || 0,
    matchedCount: 0,
    createdCount: rows?.length || 0,
    invalidCount: 0,
    duplicateCount: 0,
    report: [],
  })
}

export async function listCrmImportBatches({ limit } = {}) {
  if (resolveUseRealApi()) return apiClient.get('/crm/contacts/import/batches', { params: { limit } })
  return mockResponse({ importacoes: [] })
}

export async function undoCrmImportBatch(batchId) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/import/batches/${encodeURIComponent(batchId)}/undo`)
  }
  return mockResponse({ ok: true, batchId, contactsDeleted: 0, tagsRemoved: 0 })
}

export function crmImportBatchReportUrl(batchId) {
  return `/crm/contacts/import/batches/${encodeURIComponent(batchId)}/report`
}

export async function downloadCrmImportBatchReport(batchId) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/crm/contacts/import/batches/${encodeURIComponent(batchId)}/report`, {
      responseType: 'blob',
    })
  }
  return mockResponse(new Blob(['lineNumber,status\n'], { type: 'text/csv' }))
}

export async function addCrmContactTag(contactId, tagId) {
  if (resolveUseRealApi()) return apiClient.post(`/crm/contacts/${encodeURIComponent(contactId)}/tags`, { tagId })
  return mockResponse({ contact: null })
}

export async function removeCrmContactTag(contactId, tagId) {
  if (resolveUseRealApi()) {
    return apiClient.delete(`/crm/contacts/${encodeURIComponent(contactId)}/tags/${encodeURIComponent(tagId)}`)
  }
  return mockResponse({ contact: null })
}

export async function getCrmContactActivity(contactId) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/contacts/${encodeURIComponent(contactId)}/activity`)
  return mockResponse({ activities: [] })
}

export async function deleteCrmContactActivity(contactId, activityId) {
  if (resolveUseRealApi()) {
    return apiClient.delete(
      `/crm/contacts/${encodeURIComponent(contactId)}/activity/${encodeURIComponent(activityId)}`,
    )
  }
  return mockResponse({ ok: true })
}

export async function updateCrmContactActivity(contactId, activityId, payload) {
  if (resolveUseRealApi()) {
    return apiClient.patch(
      `/crm/contacts/${encodeURIComponent(contactId)}/activity/${encodeURIComponent(activityId)}`,
      payload,
    )
  }
  return mockResponse({ activity: { id: activityId, ...payload }, contact: { id: contactId } })
}

/** Disparo em massa. Na demonstração não há dados nem envio. */
const disparosApi = (metodo, caminho = '', dados = undefined) => {
  if (!resolveUseRealApi()) return Promise.reject(new Error('Indisponível no modo demonstração.'))
  const url = `/crm/disparos${caminho}`
  if (metodo === 'get') return apiClient.get(url, { params: dados, timeout: 60000 })
  if (metodo === 'delete') return apiClient.delete(url)
  return apiClient.post(url, dados, { timeout: dados?.midia ? 180000 : 60000 })
}
export const getDisparos = () => disparosApi('get')
export const getDisparo = (id) => disparosApi('get', `/${encodeURIComponent(id)}`)
export const getDisparoDestinos = (id, params) => disparosApi('get', `/${encodeURIComponent(id)}/destinos`, params)
export const getDisparoOpcoes = (userId) => disparosApi('get', '/opcoes', userId ? { userId } : {})
export const previaDisparo = (payload) => disparosApi('post', '/previa', payload)
export const criarDisparo = (payload) => disparosApi('post', '', payload)
/** Foto ou vídeo do disparo, como Blob. */
export const getDisparoMidia = (id) =>
  resolveUseRealApi()
    ? apiClient.get(`/crm/disparos/${encodeURIComponent(id)}/midia`, { responseType: 'blob', timeout: 60000 })
    : Promise.reject(new Error('Indisponível no modo demonstração.'))
export const sugerirVariacoes = (payload) => disparosApi('post', '/variacoes', payload)
/** acao: pausar | retomar | cancelar */
export const acaoDisparo = (id, acao) => disparosApi('post', `/${encodeURIComponent(id)}/${acao}`)
export const getDescadastros = () => disparosApi('get', '/descadastros')
export const criarDescadastro = (telefone) => disparosApi('post', '/descadastros', { telefone })
export const desfazerDescadastro = (id) => disparosApi('delete', `/descadastros/${encodeURIComponent(id)}`)

export async function getCrmSales({ from, to, q, page, limit, sellerUserId, tagId, customerType } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.get('/crm/sales', {
      params: {
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(q ? { q } : {}),
        ...(sellerUserId ? { sellerUserId } : {}),
        ...(tagId ? { tagId } : {}),
        ...(customerType === 'new' || customerType === 'returning' ? { customerType } : {}),
        ...(page ? { page } : {}),
        ...(limit ? { limit } : {}),
      },
    })
  }
  return mockResponse({
    sales: [],
    summary: { count: 0, totalAmount: 0, averageAmount: 0 },
    pagination: { page: 1, limit: 30, total: 0, pages: 0 },
  })
}

const SEM_ORCAMENTO_NA_DEMO = () => Promise.reject(new Error('Indisponível no modo demonstração.'))

export async function getOrcamentoConfig() {
  if (resolveUseRealApi()) return apiClient.get('/crm/orcamentos/config')
  return mockResponse({ config: { cor: '#1d4836', validadeDias: 7 }, podeEditar: false })
}

export async function saveOrcamentoConfig(payload) {
  if (resolveUseRealApi()) return apiClient.put('/crm/orcamentos/config', payload, { timeout: 60000 })
  return SEM_ORCAMENTO_NA_DEMO()
}

/** Clientes do CRM para o orçamento. Sem `q`, os mais recentes. */
export async function getOrcamentoContatos(params = {}) {
  if (resolveUseRealApi()) return apiClient.get('/crm/orcamentos/contatos', { params })
  return mockResponse({ contatos: [] })
}

export async function getOrcamentos(params = {}) {
  if (resolveUseRealApi()) return apiClient.get('/crm/orcamentos', { params })
  return mockResponse({ orcamentos: [], total: 0, page: 1, pages: 1 })
}

export async function getOrcamento(id) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/orcamentos/${encodeURIComponent(id)}`, { timeout: 60000 })
  return SEM_ORCAMENTO_NA_DEMO()
}

export async function getOrcamentoPdf(id) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/crm/orcamentos/${encodeURIComponent(id)}/pdf`, { responseType: 'blob', timeout: 60000 })
  }
  return SEM_ORCAMENTO_NA_DEMO()
}

/** Sem id cria; com id atualiza. */
export async function saveOrcamento(id, payload) {
  if (resolveUseRealApi()) {
    return id
      ? apiClient.put(`/crm/orcamentos/${encodeURIComponent(id)}`, payload, { timeout: 60000 })
      : apiClient.post('/crm/orcamentos', payload, { timeout: 60000 })
  }
  return SEM_ORCAMENTO_NA_DEMO()
}

export async function setOrcamentoStatus(id, status) {
  if (resolveUseRealApi()) return apiClient.post(`/crm/orcamentos/${encodeURIComponent(id)}/status`, { status })
  return SEM_ORCAMENTO_NA_DEMO()
}

export async function deleteOrcamento(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/orcamentos/${encodeURIComponent(id)}`)
  return SEM_ORCAMENTO_NA_DEMO()
}

export async function saveCrmContactQuote(contactId, { amount }) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/${encodeURIComponent(contactId)}/quote`, { amount })
  }
  return mockResponse({
    contact: {
      id: contactId,
      quote: { amount, currency: 'BRL', savedAt: new Date().toISOString() },
    },
  })
}

export async function confirmCrmContactPurchase(
  contactId,
  { amount, ticket, customerType, moveToClosed = true, at },
) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/${encodeURIComponent(contactId)}/purchase/confirm`, {
      amount,
      ticket,
      customerType,
      moveToClosed,
      at: at || undefined,
    })
  }
  return mockResponse({
    contact: {
      id: contactId,
      purchase: {
        amount,
        ticket,
        customerType,
        currency: 'BRL',
        confirmedAt: new Date().toISOString(),
      },
    },
    conversation: null,
  })
}

export async function getCrmContactReminders(contactId) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/contacts/${encodeURIComponent(contactId)}/reminders`)
  return mockResponse({ reminders: [] })
}

export async function createCrmContactReminder(contactId, { scheduledAt, note }) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/${encodeURIComponent(contactId)}/reminders`, { scheduledAt, note })
  }
  const reminder = {
    id: `rem-${Date.now()}`,
    note: note || '',
    scheduledAt,
    status: 'pending',
    createdAt: new Date().toISOString(),
  }
  return mockResponse({
    reminder,
    contact: { id: contactId, reminders: [reminder], nextReminder: reminder },
  })
}

export async function cancelCrmContactReminder(contactId, reminderId) {
  if (resolveUseRealApi()) {
    return apiClient.delete(
      `/crm/contacts/${encodeURIComponent(contactId)}/reminders/${encodeURIComponent(reminderId)}`,
    )
  }
  return mockResponse({ contact: { id: contactId, reminders: [], nextReminder: null } })
}

export async function getCrmReminderAlerts() {
  if (resolveUseRealApi()) return apiClient.get('/crm/reminders/alerts')
  return mockResponse({ alerts: [] })
}

export async function dismissCrmReminderAlert(reminderId) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/reminders/${encodeURIComponent(reminderId)}/dismiss`)
  }
  return mockResponse({ ok: true })
}

let mockCrmTags = [
  { id: 'tag-follow', name: 'Follow-up', color: '#f59e0b' },
  { id: 'tag-quente', name: 'Lead quente', color: '#ef4444' },
]

let mockCrmStages = [
  { id: 'stage-novo', name: 'Novo', color: '#38bdf8', sortOrder: 0, isDefault: true },
  { id: 'stage-atend', name: 'Em atendimento', color: '#fbbf24', sortOrder: 1, isDefault: false },
  { id: 'stage-neg', name: 'Negociando', color: '#a78bfa', sortOrder: 2, isDefault: false },
  { id: 'stage-fech', name: 'Fechado', color: '#34d399', sortOrder: 3, isDefault: false },
]

let mockCrmFlows = []

export async function getCrmTags() {
  if (resolveUseRealApi()) return apiClient.get('/crm/tags')
  return mockResponse({ tags: mockCrmTags })
}

export async function createCrmTag(payload) {
  if (resolveUseRealApi()) return apiClient.post('/crm/tags', payload)
  const tag = { id: `tag-${Date.now()}`, color: '#38bdf8', ...payload }
  mockCrmTags = [...mockCrmTags, tag]
  return mockResponse({ tag })
}

export async function updateCrmTag(id, payload) {
  if (resolveUseRealApi()) return apiClient.patch(`/crm/tags/${encodeURIComponent(id)}`, payload)
  mockCrmTags = mockCrmTags.map((t) => (t.id === id ? { ...t, ...payload } : t))
  return mockResponse({ tag: { id, ...payload } })
}

export async function deleteCrmTag(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/tags/${encodeURIComponent(id)}`)
  mockCrmTags = mockCrmTags.filter((t) => t.id !== id)
  return mockResponse({ ok: true })
}

export async function getCrmStages(params = undefined) {
  // params.quadroId: 'all' (todas, com quadroId) ou id do quadro. Sem params = igual a antes.
  if (resolveUseRealApi()) return params ? apiClient.get('/crm/stages', { params }) : apiClient.get('/crm/stages')
  return mockResponse({ stages: mockCrmStages })
}

// ------------------------- Quadros (vários Kanbans; flag por conta) -------------------------

export async function getCrmQuadros() {
  if (resolveUseRealApi()) return apiClient.get('/crm/quadros', { timeout: 45000 })
  return mockResponse({ habilitado: false, quadros: [] })
}

export async function createCrmQuadro(payload) {
  return apiClient.post('/crm/quadros', payload)
}

export async function updateCrmQuadro(id, payload) {
  return apiClient.patch(`/crm/quadros/${encodeURIComponent(id)}`, payload)
}

export async function reorderCrmQuadros(order) {
  return apiClient.post('/crm/quadros/reorder', { order })
}

export async function archiveCrmQuadro(id, payload = {}) {
  return apiClient.post(`/crm/quadros/${encodeURIComponent(id)}/arquivar`, payload)
}

/** Equipe do quadro: [{ userId, naEquipe, permissao: 'usar'|'editar_etapas' }] (+ moverParaEtapaId ao tirar quem tem contatos). */
export async function setCrmQuadroEquipe(id, payload) {
  return apiClient.put(`/crm/quadros/${encodeURIComponent(id)}/equipe`, payload)
}

export async function unarchiveCrmQuadro(id) {
  return apiClient.post(`/crm/quadros/${encodeURIComponent(id)}/desarquivar`, {})
}

export async function createCrmStage(payload) {
  if (resolveUseRealApi()) return apiClient.post('/crm/stages', payload)
  const stage = {
    id: `stage-${Date.now()}`,
    color: '#64748b',
    sortOrder: mockCrmStages.length,
    isDefault: false,
    ...payload,
  }
  mockCrmStages = [...mockCrmStages, stage]
  return mockResponse({ stage })
}

export async function updateCrmStage(id, payload) {
  if (resolveUseRealApi()) return apiClient.patch(`/crm/stages/${encodeURIComponent(id)}`, payload)
  mockCrmStages = mockCrmStages.map((s) => (s.id === id ? { ...s, ...payload } : s))
  return mockResponse({ stage: { id, ...payload } })
}

export async function reorderCrmStages(order) {
  if (resolveUseRealApi()) return apiClient.post('/crm/stages/reorder', { order })
  const byId = new Map(mockCrmStages.map((s) => [s.id, s]))
  mockCrmStages = order.map((id, i) => ({ ...byId.get(id), sortOrder: i })).filter(Boolean)
  return mockResponse({ stages: mockCrmStages })
}

export async function deleteCrmStage(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/stages/${encodeURIComponent(id)}`)
  mockCrmStages = mockCrmStages.filter((s) => s.id !== id)
  return mockResponse({ ok: true })
}

export async function getCrmWhatsappLabels() {
  if (resolveUseRealApi()) return apiClient.get('/crm/whatsapp-labels')
  return mockResponse({
    connection: { id: 'mock-conn', phone: '5511999999999', instanceName: 'mock', connected: true },
    qualified: {
      name: 'QUALIFICADO',
      kind: 'qualified',
      effect: 'Aplica tag no CRM → dispara LeadQualified → Meta',
      linked: false,
      waLabelId: null,
      waLabelName: null,
    },
    stages: (mockCrmStages || []).map((s) => ({
      stageId: s.id,
      name: s.name,
      color: s.color,
      linked: false,
      waLabelId: null,
      waLabelName: null,
    })),
    linkedCount: 0,
    pendingCount: 1 + (mockCrmStages?.length || 0),
  })
}

export async function syncCrmWhatsappLabels() {
  if (resolveUseRealApi()) return apiClient.post('/crm/whatsapp-labels/sync')
  return mockResponse({
    ok: true,
    linked: [],
    missing: [],
    message: 'Mock: sincronização simulada.',
  })
}

export async function getCrmQuickReplies() {
  if (resolveUseRealApi()) return apiClient.get('/crm/quick-replies')
  return mockResponse({ quickReplies: [] })
}

export async function createCrmQuickReply(payload) {
  if (resolveUseRealApi()) return apiClient.post('/crm/quick-replies', payload, { timeout: 120000 })
  return mockResponse({ quickReply: { id: `qr-${Date.now()}`, ...payload } })
}

export async function updateCrmQuickReply(id, payload) {
  if (resolveUseRealApi()) return apiClient.put(`/crm/quick-replies/${encodeURIComponent(id)}`, payload, { timeout: 120000 })
  return mockResponse({ quickReply: { id, ...payload } })
}

export async function deleteCrmQuickReply(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/quick-replies/${encodeURIComponent(id)}`)
  return mockResponse({ ok: true })
}

export async function getCrmQuickReplyContent(id) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/quick-replies/${encodeURIComponent(id)}/content`)
  return mockResponse({ quickReply: null })
}

export async function getCrmFlows() {
  if (resolveUseRealApi()) return apiClient.get('/crm/flows')
  return mockResponse({ flows: mockCrmFlows })
}

export async function createCrmFlow(payload) {
  if (resolveUseRealApi()) return apiClient.post('/crm/flows', payload, { timeout: 120000 })
  const flow = { id: `flow-${Date.now()}`, createdAt: new Date().toISOString(), ...payload }
  mockCrmFlows = [flow, ...mockCrmFlows]
  return mockResponse({ flow })
}

export async function updateCrmFlow(id, payload) {
  if (resolveUseRealApi()) return apiClient.put(`/crm/flows/${encodeURIComponent(id)}`, payload, { timeout: 120000 })
  mockCrmFlows = mockCrmFlows.map((f) => (f.id === id ? { ...f, ...payload } : f))
  return mockResponse({ flow: { id, ...payload } })
}

export async function toggleCrmFlow(id, enabled, flowPayload) {
  if (resolveUseRealApi()) {
    if (flowPayload) {
      return apiClient.put(`/crm/flows/${encodeURIComponent(id)}`, { ...flowPayload, enabled }, { timeout: 120000 })
    }
    return apiClient.patch(`/crm/flows/${encodeURIComponent(id)}`, { enabled })
  }
  mockCrmFlows = mockCrmFlows.map((f) => (f.id === id ? { ...f, enabled } : f))
  return mockResponse({ flow: mockCrmFlows.find((f) => f.id === id) || { id, enabled } })
}

export async function deleteCrmFlow(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/flows/${encodeURIComponent(id)}`)
  mockCrmFlows = mockCrmFlows.filter((f) => f.id !== id)
  return mockResponse({ ok: true })
}

export async function importCrmPack(pack) {
  if (resolveUseRealApi()) {
    return apiClient.post('/crm/packs/import', pack, { timeout: 120000 })
  }
  const { importCrmPackLocal } = await import('../lib/crmPackImportLocal.js')
  try {
    const store = { tags: mockCrmTags, stages: mockCrmStages, flows: mockCrmFlows }
    const result = importCrmPackLocal(pack, store)
    mockCrmTags = store.tags
    mockCrmStages = store.stages
    mockCrmFlows = store.flows
    return mockResponse(result)
  } catch (err) {
    throw new Error(err?.message || 'Pack inválido.')
  }
}

export async function getCrmFlowRuns(id) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/flows/${encodeURIComponent(id)}/runs`)
  return mockResponse({ runs: [] })
}

export async function testCrmFlow(id, conversationId) {
  if (resolveUseRealApi()) {
    return apiClient.post(
      `/crm/flows/${encodeURIComponent(id)}/test`,
      { conversationId },
      { timeout: 120000 },
    )
  }
  return mockResponse({ ok: true, detail: ['send_message'], message: 'Teste enviado (modo demonstração).' })
}

export async function testCrmFlowDraft(flow, conversationId) {
  if (resolveUseRealApi()) {
    return apiClient.post('/crm/flows/test', { flow, conversationId }, { timeout: 120000 })
  }
  return mockResponse({ ok: true, detail: ['send_message'], message: 'Teste enviado (modo demonstração).' })
}

export async function getSdrStatus() {
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/status')
  return { data: { enabled: false, mode: 'draft' } }
}

export async function getSdrDrafts(conversationId) {
  if (resolveUseRealApi()) {
    return apiClient.get('/crm/sdr/drafts', {
      params: conversationId ? { conversationId } : {},
    })
  }
  return { data: { drafts: [], pendingCount: 0 } }
}

export async function sendSdrDraft(draftId, text, { acceptAndContinue = false } = {}) {
  if (resolveUseRealApi()) {
    const body = {}
    if (text != null) body.text = text
    if (acceptAndContinue) body.acceptAndContinue = true
    return apiClient.post(`/crm/sdr/drafts/${encodeURIComponent(draftId)}/send`, body)
  }
  return { data: { ok: false } }
}

export async function getSdrConversationState(conversationId) {
  if (resolveUseRealApi()) {
    return apiClient.get(`/crm/sdr/conversations/${encodeURIComponent(conversationId)}/state`)
  }
  return { data: { effectiveMode: 'draft', autoContinueUntil: null } }
}

export async function stopSdrAutoContinue(conversationId) {
  if (resolveUseRealApi()) {
    return apiClient.patch(`/crm/sdr/conversations/${encodeURIComponent(conversationId)}`, {
      stopAutoContinue: true,
    })
  }
  return { data: { ok: false } }
}

/** Painel somente leitura do SDR (só admin da VESTO OFICIAL; demais recebem 403). */
export async function getSdrPanel() {
  // Painel agrega várias consultas: prazo maior que o padrão (15 s) para o card não sumir.
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/panel', { timeout: 60000 })
  // Modo demonstração: sem backend, o card do SDR não aparece.
  return { data: (typeof window !== 'undefined' && window.__SDR_PANEL_DEMO__) || null }
}

/** Rascunho da configuração do SDR: nada muda no atendimento até publicar. Sem backend (demonstração) não salva nada. */
export async function getSdrConfigDraft() {
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/config/draft')
  return { data: { exists: false, currentVersion: 0 } }
}

/** changes = campos alterados; remove = campos que saem do rascunho. */
export async function saveSdrConfigDraft(changes, remove) {
  if (resolveUseRealApi()) return apiClient.put('/crm/sdr/config/draft', { changes, remove })
  return { data: { exists: false, currentVersion: 0 } }
}

export async function discardSdrConfigDraft() {
  if (resolveUseRealApi()) return apiClient.delete('/crm/sdr/config/draft')
  return { data: { ok: true } }
}

/** rev e expectedVersion = o que a pessoa viu na comparação. */
export async function publishSdrConfigDraft({ rev, expectedVersion, acceptStale, note }) {
  if (resolveUseRealApi()) return apiClient.post('/crm/sdr/config/publish', { rev, expectedVersion, acceptStale, note })
  return { data: { ok: true, version: 1, changes: [] } }
}

/** "Esperando a gente": leads aguardando uma pessoa e avisos internos que não chegaram. */
export async function getCrmWaiting() {
  if (resolveUseRealApi()) return apiClient.get('/crm/waiting')
  return { data: { total: 0, itens: [], avisos: [] } }
}

export async function closeCrmWaiting(id) {
  if (resolveUseRealApi()) return apiClient.post(`/crm/waiting/${id}/close`)
  return { data: { ok: true } }
}

/** acao: 'retry' | 'dismiss' */
export async function handleCrmFailedAlert(id, acao) {
  if (resolveUseRealApi()) return apiClient.post(`/crm/waiting/alerts/${id}/${acao}`)
  return { data: { ok: true } }
}

/** Vídeo "como funciona" de uma campanha: o servidor converte e guarda, por isso o prazo maior. */
export const uploadSdrCampaignVideo = (payload) =>
  resolveUseRealApi() ? apiClient.post('/crm/sdr/campanhas/video', payload, { timeout: 300000 }) : Promise.reject(new Error('Indisponível no modo demonstração.'))
export const getSdrCampaignVideo = (id) =>
  resolveUseRealApi()
    ? apiClient.get(`/crm/sdr/campanhas/video/${encodeURIComponent(id)}`, { responseType: 'blob', timeout: 60000 })
    : Promise.reject(new Error('Indisponível no modo demonstração.'))

/** Pausa de emergência do SDR. */
export async function setSdrPaused(paused, reason) {
  if (resolveUseRealApi()) return apiClient.post('/crm/sdr/pause', { paused, reason })
  return { data: { ok: true, paused } }
}

export async function getSdrConfigVersions() {
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/config/versions')
  return { data: { current: 0, versions: [] } }
}

export async function restoreSdrConfig(version) {
  if (resolveUseRealApi()) return apiClient.post('/crm/sdr/config/restore', { version })
  return { data: { ok: true, version: 1, changes: [] } }
}

/** Prévia de uma regra de passagem com dados de exemplo. Não envia nada. */
export async function previewSdrRule(rule) {
  return apiClient.post('/crm/sdr/config/rule-preview', { rule })
}

export async function testSdrConfig(payload) {
  if (resolveUseRealApi()) return apiClient.post('/crm/sdr/config/test', payload, { timeout: 180000 })
  return {
    data: (typeof window !== 'undefined' && window.__SDR_TEST_DEMO__) || {
      ok: true,
      simulated: true,
      sent: false,
      balloons: ['(modo demonstração: sem backend não há simulação)'],
      actions: [],
      toolsCalled: [],
    },
  }
}

export async function getSdrMetrics(days = 7) {
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/metrics', { params: { days } })
  return { data: {} }
}

export async function discardSdrDraft(draftId) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/sdr/drafts/${encodeURIComponent(draftId)}/discard`)
  }
  return { data: { ok: false } }
}

export async function setSdrConversationEnabled(conversationId, enabled) {
  if (resolveUseRealApi()) {
    return apiClient.patch(`/crm/sdr/conversations/${encodeURIComponent(conversationId)}`, { enabled })
  }
  return { data: { ok: false } }
}

export async function setSdrConversationMode(conversationId, mode) {
  if (resolveUseRealApi()) {
    return apiClient.patch(`/crm/sdr/conversations/${encodeURIComponent(conversationId)}`, { mode })
  }
  return { data: { ok: false } }
}

export async function getGoogleCalendarStatus() {
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/google/status')
  return { data: { connected: false } }
}

export async function startGoogleCalendarConnect() {
  if (resolveUseRealApi()) return apiClient.get('/crm/sdr/google/connect')
  return { data: { url: null } }
}

export async function disconnectGoogleCalendar() {
  if (resolveUseRealApi()) return apiClient.delete('/crm/sdr/google/connect')
  return { data: { ok: false } }
}

export async function testGoogleCalendar() {
  if (resolveUseRealApi()) return apiClient.post('/crm/sdr/google/test', {}, { timeout: 60000 })
  return { data: { ok: false } }
}

export async function getCrmAgents() {
  if (resolveUseRealApi()) return apiClient.get('/crm/agents')
  return mockResponse({ agents: [], aiConfigured: false, aiKeyLast4: null })
}

export async function getCrmAiSettings() {
  if (resolveUseRealApi()) return apiClient.get('/crm/ai/settings')
  return mockResponse({ configured: false, last4: null, baseUrl: 'https://api.openai.com/v1' })
}

export async function saveCrmAiSettings({ apiKey, baseUrl }) {
  if (resolveUseRealApi()) return apiClient.put('/crm/ai/settings', { apiKey, baseUrl })
  return mockResponse({ configured: true, last4: String(apiKey || '').slice(-4), baseUrl: baseUrl || 'https://api.openai.com/v1' })
}

export async function generateCrmAgentPrompt({ brief, name }) {
  if (resolveUseRealApi()) return apiClient.post('/crm/ai/generate-prompt', { brief, name }, { timeout: 90000 })
  return mockResponse({ systemPrompt: 'Você é {{NOME}} da {{MARCA}}.\n\nBASE DE CONHECIMENTO\n{{KNOWLEDGE}}' })
}

export async function deleteCrmAiSettings() {
  if (resolveUseRealApi()) return apiClient.delete('/crm/ai/settings')
  return mockResponse({ configured: false, last4: null })
}

export async function createCrmAgent(payload) {
  if (resolveUseRealApi()) return apiClient.post('/crm/agents', payload)
  return mockResponse({ agent: { id: `agent-${Date.now()}`, ...payload } })
}

export async function updateCrmAgent(id, payload) {
  if (resolveUseRealApi()) return apiClient.put(`/crm/agents/${encodeURIComponent(id)}`, payload)
  return mockResponse({ agent: { id, ...payload } })
}

export async function deleteCrmAgent(id) {
  if (resolveUseRealApi()) return apiClient.delete(`/crm/agents/${encodeURIComponent(id)}`)
  return mockResponse({ ok: true })
}

export async function testCrmAgent(id, message, history = []) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/agents/${encodeURIComponent(id)}/test`, { message, history }, { timeout: 90000 })
  }
  return mockResponse({ reply: 'Resposta de teste (modo demonstração).', actions: [] })
}

export async function getCrmAiStatus() {
  if (resolveUseRealApi()) return apiClient.get('/crm/ai/status')
  return mockResponse({ aiConfigured: false, defaultModel: 'gpt-4o-mini' })
}

export async function getCrmAgentKnowledge(agentId) {
  if (resolveUseRealApi()) return apiClient.get(`/crm/agents/${encodeURIComponent(agentId)}/knowledge`)
  return mockResponse({ items: [] })
}

export async function addCrmAgentKnowledge(agentId, payload) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/agents/${encodeURIComponent(agentId)}/knowledge`, payload, { timeout: 120000 })
  }
  return mockResponse({ item: { id: `k-${Date.now()}`, name: payload.name, type: payload.type } })
}

export async function reorderCrmAgentKnowledge(agentId, ids) {
  if (resolveUseRealApi()) {
    return apiClient.put(`/crm/agents/${encodeURIComponent(agentId)}/knowledge/order`, { ids })
  }
  return mockResponse({ ok: true })
}

export async function deleteCrmAgentKnowledge(agentId, kid) {
  if (resolveUseRealApi()) {
    return apiClient.delete(`/crm/agents/${encodeURIComponent(agentId)}/knowledge/${encodeURIComponent(kid)}`)
  }
  return mockResponse({ ok: true })
}

export async function startCrmSync(payload = {}) {
  if (resolveUseRealApi()) return apiClient.post('/crm/sync', payload)
  return mockResponse({ started: true, job: null })
}

export async function getCrmSyncStatus() {
  if (resolveUseRealApi()) return apiClient.get('/crm/sync/status')
  return mockResponse({ job: null })
}

export async function cancelCrmSync() {
  if (resolveUseRealApi()) return apiClient.post('/crm/sync/cancel')
  return mockResponse({ ok: true, cancelled: true, job: null })
}

export async function refreshCrmContactAvatar(contactId) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/contacts/${encodeURIComponent(contactId)}/refresh-avatar`)
  }
  return mockResponse({ avatarUrl: null, contact: null })
}

export async function enqueueCrmAvatars({ contactIds, limit } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.post('/crm/avatars/enqueue', { contactIds, limit })
  }
  return mockResponse({ ok: true, queued: contactIds?.length || 0, candidates: contactIds?.length || 0 })
}

export async function refreshCrmProfiles() {
  if (resolveUseRealApi()) return apiClient.post('/crm/profiles/refresh')
  return mockResponse({ ok: true, enriched: 0, queued: 0, directorySize: 0 })
}

export async function getCrmOverview() {
  if (resolveUseRealApi()) return apiClient.get('/crm/overview')
  return mockResponse({ open: 0, pending: 0, resolved: 0, unread: 0, contacts: 0, aiConfigured: false })
}

export async function getCrmScheduledMessages({ status, batchId, limit } = {}) {
  if (resolveUseRealApi()) {
    return apiClient.get('/crm/scheduled-messages', { params: { status, batchId, limit } })
  }
  return mockResponse({ items: [] })
}

export async function cancelCrmScheduledMessage(id) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/scheduled-messages/${encodeURIComponent(id)}/cancel`)
  }
  return mockResponse({ item: null })
}

export async function cancelCrmScheduledBatch(batchId) {
  if (resolveUseRealApi()) {
    return apiClient.post(`/crm/scheduled-messages/batch/${encodeURIComponent(batchId)}/cancel`)
  }
  return mockResponse({ cancelados: 0 })
}

export async function fetchOrg() {
  if (resolveUseRealApi()) return (await apiClient.get('/org')).data
  return { organization: { id: 'mock-org', name: 'Minha empresa' }, role: 'OWNER', isOwner: true }
}

export async function fetchOrgMembers() {
  if (resolveUseRealApi()) return (await apiClient.get('/org/members')).data
  return {
    members: [
      { userId: mockUser.id, name: mockUser.name, email: mockUser.email, role: 'OWNER' },
      { userId: 'u-seller-1', name: 'Alessandra', email: 'alessandra@empresa.com.br', role: 'SELLER' },
      { userId: 'u-seller-2', name: 'Luis Baseset', email: 'luis@baseset.com.br', role: 'SELLER' },
    ],
    pendingInvites: [],
  }
}

export async function fetchOrgSellers() {
  if (resolveUseRealApi()) return (await apiClient.get('/org/sellers')).data
  return { sellers: [] }
}

export async function inviteOrgMember({ name, email }) {
  if (resolveUseRealApi()) return (await apiClient.post('/org/members/invite', { name, email })).data
  return { invite: { inviteUrl: 'https://example.com/accept-invite?token=mock' } }
}

export async function removeOrgMember(userId) {
  if (resolveUseRealApi()) return (await apiClient.delete(`/org/members/${userId}`)).data
  return { ok: true }
}

export async function updateOrgMemberAvatar(userId, { avatar }) {
  if (resolveUseRealApi()) {
    return (await apiClient.patch(`/org/members/${encodeURIComponent(userId)}/avatar`, { avatar })).data
  }
  return { member: { userId, avatarUrl: avatar || null } }
}

export async function acceptOrgInvite({ token, password }) {
  if (resolveUseRealApi()) return (await apiClient.post('/auth/accept-invite', { token, password })).data
  return { user: mockUser, token: 'mock-jwt-token' }
}

// ------------------------- Análise de conversas (IA) -------------------------

export async function getAnalysisStatus() {
  if (resolveUseRealApi()) return (await apiClient.get('/crm/analysis/status')).data
  return { aiConfigured: false }
}

export async function fetchAnalysisDefaults() {
  if (resolveUseRealApi()) return (await apiClient.get('/crm/analysis/defaults')).data
  return { criteria: [], systemPrompt: '' }
}

export async function fetchAnalysisProfiles() {
  if (resolveUseRealApi()) return (await apiClient.get('/crm/analysis/profiles')).data
  return { profiles: [] }
}

export async function createDefaultAnalysisProfile() {
  if (resolveUseRealApi()) return (await apiClient.post('/crm/analysis/profiles/default')).data
  return { profile: null, created: false }
}

export async function saveAnalysisProfile(id, payload) {
  if (resolveUseRealApi()) {
    if (id) return (await apiClient.put(`/crm/analysis/profiles/${id}`, payload)).data
    return (await apiClient.post('/crm/analysis/profiles', payload)).data
  }
  return { profile: { id: 'mock', ...payload } }
}

export async function deleteAnalysisProfile(id) {
  if (resolveUseRealApi()) return (await apiClient.delete(`/crm/analysis/profiles/${id}`)).data
  return { ok: true }
}

export async function previewAnalysisRun({
  profileId,
  sellerUserIds,
  periodFrom,
  periodTo,
  maxConversations,
  minMessages,
} = {}) {
  if (resolveUseRealApi()) {
    const params = new URLSearchParams()
    if (profileId) params.set('profileId', profileId)
    if (sellerUserIds?.length) params.set('sellerUserIds', sellerUserIds.join(','))
    if (periodFrom) params.set('periodFrom', periodFrom)
    if (periodTo) params.set('periodTo', periodTo)
    if (maxConversations) params.set('maxConversations', String(maxConversations))
    if (minMessages) params.set('minMessages', String(minMessages))
    const qs = params.toString()
    return (await apiClient.get(`/crm/analysis/preview${qs ? `?${qs}` : ''}`)).data
  }
  return { totalEligible: 0, willAnalyze: 0, capped: false }
}

export async function startAnalysisRun(payload) {
  if (resolveUseRealApi()) return (await apiClient.post('/crm/analysis/runs', payload)).data
  return { run: { id: 'mock-run', status: 'done', totalConversations: 0, doneConversations: 0 } }
}

export async function getAnalysisRun(runId) {
  if (resolveUseRealApi()) return (await apiClient.get(`/crm/analysis/runs/${runId}`)).data
  return { run: null }
}

export async function getAnalysisRunResults(runId, { sellerUserId, limit } = {}) {
  if (resolveUseRealApi()) {
    const params = new URLSearchParams()
    if (sellerUserId) params.set('sellerUserId', sellerUserId)
    if (limit) params.set('limit', String(limit))
    const qs = params.toString()
    return (await apiClient.get(`/crm/analysis/runs/${runId}/results${qs ? `?${qs}` : ''}`)).data
  }
  return { run: null, results: [] }
}

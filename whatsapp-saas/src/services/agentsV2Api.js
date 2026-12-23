// Cliente da API dos Agentes IA v2 (/api/agents). Tudo por empresa; o backend decide permissões.
import { apiClient } from './api.js'

const LONG = { timeout: 120000 }

export const agentsV2 = {
  meta: () => apiClient.get('/agents/meta'),
  list: () => apiClient.get('/agents'),
  get: (id) => apiClient.get(`/agents/${id}`),
  create: (body) => apiClient.post('/agents', body),
  importJson: (json, name) => apiClient.post('/agents/import', { json, name }),
  migrateLegacy: (legacyId) => apiClient.post(`/agents/legacy/${legacyId}/migrate`),
  saveDraft: (id, { config, patch, name } = {}) => apiClient.put(`/agents/${id}/draft`, { config, patch, name }),
  discardDraft: (id) => apiClient.post(`/agents/${id}/draft/discard`),
  diff: (id) => apiClient.get(`/agents/${id}/diff`),
  publish: (id, note) => apiClient.post(`/agents/${id}/publish`, { note }),
  versions: (id) => apiClient.get(`/agents/${id}/versions`),
  version: (id, v) => apiClient.get(`/agents/${id}/versions/${v}`),
  restore: (id, version) => apiClient.post(`/agents/${id}/restore`, { version }),
  setStatus: (id, status) => apiClient.post(`/agents/${id}/status`, { status }),
  exportJson: (id, from = 'draft') => apiClient.get(`/agents/${id}/export`, { params: { from } }),
  duplicate: (id, name) => apiClient.post(`/agents/${id}/duplicate`, { name }),
  duplicateTo: (id, userId, name) => apiClient.post(`/agents/${id}/duplicate-to`, { userId, name }),
  remove: (id) => apiClient.delete(`/agents/${id}`),
  createMissingStages: (id, userId) => apiClient.post(`/agents/${id}/stages/create-missing`, { userId }),

  keys: () => apiClient.get('/agents/keys'),
  saveKey: (provider, apiKey) => apiClient.put(`/agents/keys/${provider}`, { apiKey }, LONG),
  removeKey: (provider) => apiClient.delete(`/agents/keys/${provider}`),
  voices: () => apiClient.get('/agents/voices', LONG),
  previewVoice: (body) => apiClient.post('/agents/voices/preview', body, LONG),
  cloneVoice: (body) => apiClient.post('/agents/voices/clone', body, { timeout: 240000 }),
  renameVoice: (voiceId, nome) => apiClient.put('/agents/voices/name', { voiceId, nome }, LONG),
  deleteVoice: (voiceId) => apiClient.post('/agents/voices/delete', { voiceId }, LONG),
  saveBudget: (body) => apiClient.put('/agents/budget', body),

  simulate: (id, body) => apiClient.post(`/agents/${id}/simulate`, body, LONG),
  replay: (id, body) => apiClient.post(`/agents/${id}/replay`, body, { timeout: 300000 }),
  promptPreview: (id, publicada = false) => apiClient.get(`/agents/${id}/prompt-preview`, { params: publicada ? { publicada: 1 } : {} }),
  alertPreview: (id, config, tipo) => apiClient.post(`/agents/${id}/alert-preview`, { config, tipo }),
  rulePreview: (id, config, gatilho) => apiClient.post(`/agents/${id}/alert-preview`, { config, gatilho }),
  followupPreview: (id) => apiClient.get(`/agents/${id}/followup-preview`),
  activity: (id, dias = 14) => apiClient.get(`/agents/${id}/activity`, { params: { dias } }),
  events: (id, params = {}) => apiClient.get(`/agents/${id}/events`, { params }),
  conversations: (id, filtro = 'todas') => apiClient.get(`/agents/${id}/conversations`, { params: { filtro } }),
  catalogPreview: (id, slug) => apiClient.get(`/agents/${id}/catalog/preview`, { params: { slug }, ...LONG }),
  catalogSync: (id, slug) => apiClient.post(`/agents/${id}/catalog/sync`, { slug }, LONG),
  extractDocument: (id, body) => apiClient.post(`/agents/${id}/documents/extract`, body, LONG),
  templates: () => apiClient.get('/agents/templates/list'),
  saveAsTemplate: (id, body) => apiClient.post(`/agents/templates/from/${id}`, body),
  audit: (params = {}) => apiClient.get('/agents/audit/list', { params }),

  pendingDrafts: (conversationId) => apiClient.get('/agents/drafts/pending', { params: conversationId ? { conversationId } : {} }),
  approveDraft: (draftId, text) => apiClient.post(`/agents/drafts/${draftId}/approve`, { text }, LONG),
  discardSuggestion: (draftId, motivo) => apiClient.post(`/agents/drafts/${draftId}/discard`, { motivo }),

  convPanel: (conversationId) => apiClient.get(`/agents/conv/${conversationId}/panel`),
  convControl: (conversationId, body) => apiClient.post(`/agents/conv/${conversationId}/control`, body),
  convStage: (conversationId, estagio) => apiClient.post(`/agents/conv/${conversationId}/stage`, { estagio }),
  cancelFollowUp: (conversationId, deliveryId) => apiClient.post(`/agents/conv/${conversationId}/followups/${deliveryId}/cancel`),
  postponeFollowUp: (conversationId, deliveryId, ate) => apiClient.post(`/agents/conv/${conversationId}/followups/${deliveryId}/postpone`, { ate }),
}

export function apiError(err, fallback = 'Algo deu errado.') {
  const d = err?.response?.data
  if (d?.errors?.length) return `${d.message || fallback} ${d.errors.slice(0, 3).map((e) => e.msg || e.message || e).join(' ')}`
  if (d?.reasons?.length) return `${d.message || fallback} ${d.reasons.slice(0, 3).join(' ')}`
  // Sem resposta do servidor: o texto do navegador vem em inglês e não ajuda.
  if (err?.isAxiosError && !err.response) return 'Sem conexão com o Vesto. Tente de novo.'
  // Falha do servidor (5xx) vem com texto interno; as de regra (4xx) explicam o que corrigir.
  if (err?.response?.status >= 500) return fallback
  if (err?.response || err?.isAxiosError) return d?.message || fallback
  return err?.message || fallback
}

export const STATUS_LABEL = { desligado: 'Desligado', rascunho: 'Sugere (rascunho)', auto: 'Automático' }

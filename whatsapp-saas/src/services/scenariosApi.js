// Cenários salvos e métricas por versão. Mesmas rotas para o SDR e para os agentes do construtor.
import { apiClient } from './api.js'

const make = (base) => ({
  list: () => apiClient.get(`${base}/scenarios`),
  conversations: () => apiClient.get(`${base}/scenarios/conversations`),
  fromConversation: (conversationId) => apiClient.post(`${base}/scenarios/from-conversation`, { conversationId }),
  save: (body) => (body.id ? apiClient.put(`${base}/scenarios/${body.id}`, body) : apiClient.post(`${base}/scenarios`, body)),
  remove: (id) => apiClient.delete(`${base}/scenarios/${id}`),
  run: (id) => apiClient.post(`${base}/scenarios/${id}/run`, {}, { timeout: 180000 }),
  metrics: () => apiClient.get(`${base}/version-metrics`, { timeout: 60000 }),
})

export const sdrScenarios = make('/crm/sdr')
const cache = {}
export const agentScenarios = (id) => (cache[id] ||= make(`/agents/${id}`))

export const scenarioError = (err, fallback) => err?.response?.data?.message || fallback

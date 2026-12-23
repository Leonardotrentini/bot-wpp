// Cliente do checklist diário e dos pontos (/api/checklist).
import { apiClient } from './api.js'

export const checklistApi = {
  lista: (usuario) => apiClient.get('/checklist', { params: usuario ? { usuario } : {}, timeout: 40000 }),
  mudar: (id, acao) => apiClient.post(`/checklist/itens/${id}/${acao}`),
  equipe: () => apiClient.get('/checklist/equipe'),
  ranking: (mes) => apiClient.get('/checklist/ranking', { params: { mes }, timeout: 40000 }),
  pontos: () => apiClient.get('/checklist/pontos'),
  salvarPontos: (corpo) => apiClient.put('/checklist/pontos', corpo),
}

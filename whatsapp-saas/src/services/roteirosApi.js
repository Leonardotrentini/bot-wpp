// Gerador de Roteiro: estudo dos nichos, roteiros prontos e gerações com IA.
import { apiClient } from './api.js'

export const roteirosApi = {
  opcoes: () => apiClient.get('/roteiros/opcoes'),
  prontos: (nicho) => apiClient.get('/roteiros/biblioteca', { params: { nicho } }),
  lista: () => apiClient.get('/roteiros'),
  ver: (id) => apiClient.get(`/roteiros/${id}`),
  avaliar: (id, nota) => apiClient.put(`/roteiros/${id}/nota`, nota),
  raioX: (envio) => apiClient.post('/roteiros/raio-x', envio, { timeout: 180000 }),
  gerar: (pedido) => apiClient.post('/roteiros', pedido),
}

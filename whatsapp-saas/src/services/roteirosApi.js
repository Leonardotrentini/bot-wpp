// Gerador de Roteiro: estudo dos nichos, roteiros prontos e gerações com IA.
import { apiClient } from './api.js'

export const roteirosApi = {
  opcoes: () => apiClient.get('/roteiros/opcoes'),
  prontos: (nicho) => apiClient.get('/roteiros/biblioteca', { params: { nicho } }),
  lista: () => apiClient.get('/roteiros'),
  ver: (id) => apiClient.get(`/roteiros/${id}`),
  gerar: (pedido) => apiClient.post('/roteiros', pedido),
}

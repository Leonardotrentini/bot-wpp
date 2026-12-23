// Cliente das metas e da gamificação (/api/metas). Dinheiro sempre em centavos.
import { apiClient } from './api.js'

export const metasApi = {
  painel: (mes) => apiClient.get(`/metas/${mes}`, { timeout: 40000 }),
  salvar: (mes, corpo) => apiClient.put(`/metas/${mes}`, corpo, { timeout: 40000 }),
  sugestao: () => apiClient.get('/metas/sugestao', { timeout: 60000 }),
  simular: (corpo) => apiClient.post('/metas/simular', corpo),
  salvarConfig: (corpo) => apiClient.put('/metas/config', corpo),
  salvarPrefs: (corpo) => apiClient.put('/metas/preferencias', corpo),
  testar: (tipo) => apiClient.post('/metas/teste', { tipo }),
}

/**
 * Empresas que usam o Checklist diário. Em teste, só a Vesto.
 * CHECKLIST_ORG_IDS: ids separados por vírgula, ou "todas" para liberar para todos os clientes.
 */
const { VESTO_ORG_ID } = require("./crmAiSdrConfig")

/** Lista de ids, ou null = todas. */
function empresasLiberadas() {
  const lista = String(process.env.CHECKLIST_ORG_IDS || VESTO_ORG_ID).split(",").map((x) => x.trim()).filter(Boolean)
  return lista.includes("todas") ? null : lista
}

function checklistLiberado(organizationId) {
  const lista = empresasLiberadas()
  return Boolean(organizationId) && (!lista || lista.includes(organizationId))
}

module.exports = { checklistLiberado, empresasLiberadas }

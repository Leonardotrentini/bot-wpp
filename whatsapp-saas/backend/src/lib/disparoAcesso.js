/**
 * Empresas que podem usar a aba Disparos. Em teste, só a Vesto.
 * DISPAROS_ORG_IDS: ids separados por vírgula, ou "todas" para liberar para todos os clientes.
 */
const { VESTO_ORG_ID } = require("./crmAiSdrConfig")

function disparoLiberado(organizationId) {
  const lista = String(process.env.DISPAROS_ORG_IDS || VESTO_ORG_ID).split(",").map((x) => x.trim()).filter(Boolean)
  return Boolean(organizationId) && (lista.includes("todas") || lista.includes(organizationId))
}

module.exports = { disparoLiberado }

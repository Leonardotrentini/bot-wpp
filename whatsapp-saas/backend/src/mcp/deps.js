/**
 * Deps compartilhadas do CRM para tools MCP de ação (io, sendText, etc.).
 * Preenchido no boot do server.js via setMcpCrmDeps(getCrmDeps).
 */

let getter = null

function setMcpCrmDeps(fn) {
  getter = typeof fn === "function" ? fn : null
}

function getMcpCrmDeps() {
  if (!getter) {
    throw new Error("MCP CRM deps não inicializadas")
  }
  return getter()
}

module.exports = { setMcpCrmDeps, getMcpCrmDeps }

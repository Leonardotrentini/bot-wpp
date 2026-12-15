/**
 * Alertas do agente v2 para o WhatsApp dos responsáveis da empresa.
 * Modelo com variáveis, destinatários por tipo, instância de envio, re-alerta de SLA.
 */

const { fill, baseVars, stageByKey } = require("./prompt")

const CRM_BASE = String(process.env.FRONTEND_URL || process.env.APP_PUBLIC_URL || "https://vestogroup.up.railway.app").replace(/\/$/, "")

function convLink(conversationId) {
  return conversationId ? `${CRM_BASE}/dashboard/chat?c=${encodeURIComponent(conversationId)}` : ""
}

function digits(v) {
  return String(v || "").replace(/\D/g, "")
}

/** Destinatários que recebem um tipo de alerta. */
function recipientsFor(config, tipo) {
  return (config.alertas.destinatarios || []).filter((d) => {
    if (d.ativo === false || digits(d.telefone).length < 10) return false
    const tipos = d.tipos?.length ? d.tipos : ["*"]
    if (tipos.includes("*")) return true
    if (tipos.includes(tipo)) return true
    // "humano" cobre todos os gatilhos de passagem
    return tipos.includes("humano") && !["sla", "erro", "gasto", "relatorio"].includes(tipo)
  })
}

const DEFAULT_TEMPLATE = "{{urgencia}} *{{motivo}}*\n👤 {{nome}} · {{telefone}}\n📍 {{estagio}}\n📝 {{resumo}}\n💬 \"{{ultimo_trecho}}\"\n🔗 {{link}}"

function renderAlert(config, vars) {
  const tpl = String(config.alertas.template || "").trim() || DEFAULT_TEMPLATE
  const all = { ...baseVars(config), ...vars }
  const lines = []
  for (const line of tpl.split("\n")) {
    const keys = [...line.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map((m) => m[1])
    // Linha com variáveis e todas vazias: some (ex.: "📦 CEP: {{cep}}" sem CEP).
    if (keys.length && keys.every((k) => all[k] == null || String(all[k]).trim() === "")) continue
    lines.push(fill(line, all).replace(/\s*[·|–-]\s*$/, ""))
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

/** Variáveis do alerta a partir da conversa. */
function alertVars(config, { alert = {}, lead = {}, state = {}, conversationId = null, lastInbound = "" }) {
  const st = stageByKey(config, state?.stageKey || config.funil.estagioInicial)
  return {
    nome: lead.nome || "(sem nome)",
    telefone: lead.telefone || "",
    motivo: alert.motivo || alert.nome || "Atenção",
    estagio: st?.nome || "",
    pedido: alert.pedido || "",
    cep: alert.cep || state?.ficha?.cep || "",
    ultimo_trecho: String(lastInbound || "").replace(/\s+/g, " ").slice(0, 220),
    resumo: alert.resumo || "",
    link: convLink(conversationId),
    urgencia: alert.urgente || alert.tipo === "sla" ? "🔴" : "🟡",
  }
}

/** Prévia para o painel. */
function previewAlert(config) {
  return renderAlert(config, {
    nome: "Maria Souza",
    telefone: "5511999998888",
    motivo: "Pronto para orçamento",
    estagio: "Negociação",
    pedido: "Peruana preta e off-white, P a GG, 120 peças",
    cep: "01001-000",
    ultimo_trecho: "Quero fechar 120 peças, quanto fica com frete?",
    resumo: "Lojista de SP, quer 120 Peruanas em 2 cores.",
    link: convLink("exemplo"),
    urgencia: "🟡",
  })
}

/**
 * Envia o alerta. deps.sendText(instanceName, number, text). Instância = alertas.instanciaUserId ou a conta da conversa.
 * Nunca lança: devolve { sent, failed, skipped }.
 */
async function sendAlert(deps, { config, tipo, text, fallbackUserId }) {
  const out = { sent: 0, failed: 0, skipped: 0, to: [], failedTo: [] }
  const recips = recipientsFor(config, tipo)
  if (!recips.length) {
    out.skipped = 1
    return out
  }
  const userId = config.alertas.instanciaUserId || fallbackUserId
  let conn = null
  try {
    const ensure = deps.ensureWhatsAppConnected || require("../whatsappConnection").ensureWhatsAppConnected
    conn = await ensure(deps.prisma, userId)
  } catch {
    conn = null
  }
  if (!conn || typeof deps.sendText !== "function") {
    out.failed = recips.length
    out.failedTo = recips.map((r) => ({ to: digits(r.telefone), error: conn ? "envio indisponível" : "WhatsApp desconectado" }))
    return out
  }
  for (const r of recips) {
    try {
      await deps.sendText(conn.instanceName, digits(r.telefone), text)
      out.sent += 1
      out.to.push(digits(r.telefone).slice(-4))
    } catch (err) {
      out.failed += 1
      out.failedTo.push({ to: digits(r.telefone), error: String(err?.message || err).slice(0, 200) })
    }
  }
  return out
}

/** Telefone é de um destinatário de alerta? (essas conversas o agente nunca atende). */
function isAlertRecipient(config, phone) {
  const p = digits(phone)
  if (p.length < 10) return false
  return (config.alertas.destinatarios || []).some((d) => {
    const x = digits(d.telefone)
    return x.length >= 10 && (x === p || x.endsWith(p.slice(-10)) || p.endsWith(x.slice(-10)))
  })
}

module.exports = { recipientsFor, renderAlert, alertVars, previewAlert, sendAlert, isAlertRecipient, convLink, DEFAULT_TEMPLATE }

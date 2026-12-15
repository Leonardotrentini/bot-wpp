/**
 * Ferramentas SÓ LEITURA do SDR Vesto v2 para o MCP crm_vesto:
 *  - ver_config_sdr: configuração em vigor, por seção, sem segredos (telefones mascarados).
 *  - testar_sdr: simula a resposta do SDR com uma conversa inventada. Nada é gravado nem enviado.
 * Só a conta VESTO OFICIAL tem acesso.
 */

const { prisma } = require("./prisma")
const cfg = require("./crmAiSdrConfig")
const settings = require("./crmAiSdrSettings")

const SECTION_TITLES = {
  mensagens: "Mensagens",
  formato: "Formato",
  follow_up: "Follow-up",
  qualificacao_preco: "Qualificação e preço",
  raul: "Passagem pro Raul",
  agenda: "Agenda",
  onde_atua: "Onde atua",
  cerebro: "Cérebro",
}

function maskPhone(p) {
  const d = String(p || "").replace(/\D/g, "")
  if (d.length <= 4) return d
  return `${"•".repeat(d.length - 4)}${d.slice(-4)}`
}

function assertVesto(userId) {
  if (!cfg.isVestoOfficialUser(userId)) {
    const err = new Error("Disponível só para a conta VESTO OFICIAL.")
    err.code = "FORBIDDEN"
    throw err
  }
}

/** Valor seguro para sair do servidor: telefones mascarados, nada de env/segredo. */
function safeValue(def, v) {
  if (def.type === "phone") return v ? maskPhone(v) : null
  if (def.type === "phones") return (Array.isArray(v) ? v : []).map(maskPhone)
  return v
}

async function verConfigSdr(userId, { secao = null } = {}) {
  assertVesto(userId)
  await settings.ensureFresh(prisma)
  const current = settings.get()
  const defaults = settings.buildDefaults()
  const overrides = settings.currentOverrides()
  const out = {}
  for (const def of settings.FIELD_DEFS) {
    const sec = def.section || "outros"
    if (secao && sec !== secao) continue
    if (!out[sec]) out[sec] = { titulo: SECTION_TITLES[sec] || sec, campos: {} }
    const changed = Object.prototype.hasOwnProperty.call(overrides, def.key)
    out[sec].campos[def.key] = {
      rotulo: def.label,
      valor: safeValue(def, current[def.key]),
      padrao: safeValue(def, defaults[def.key]),
      origem: changed ? `painel (versão ${settings.currentVersion()})` : "padrão",
    }
  }
  const vars = settings.promptVars()
  return {
    versao: settings.currentVersion(),
    sdr_ligado: cfg.isSdrGloballyEnabled(),
    modo: cfg.getSdrMode(),
    gerados: {
      faixasFaturamento: vars.faixasFaturamento,
      faixaBaloes: vars.faixaBaloes,
      agendaAberta: vars.agendaAberta,
      resumoFollowUp: vars.resumoFollowUp,
    },
    campos_sem_efeito: settings.inactiveFields().map((f) => ({ campo: f.key, rotulo: f.label, motivo: f.reason })),
    secoes: out,
    aviso: "Só leitura. Para mudar, use CRM > Agentes IA > SDR Vesto v2 > Editar. Segredos e chaves não aparecem aqui.",
  }
}

async function testarSdr(userId, { mensagens = [], alteracoes = null, nome = null, etapa = null, tags = [] } = {}) {
  assertVesto(userId)
  await settings.ensureFresh(prisma)
  if (alteracoes && typeof alteracoes === "object") {
    const check = settings.validateOverrides({ ...settings.currentOverrides(), ...alteracoes })
    if (!check.ok) return { erro: "Alterações inválidas", detalhes: check.errors }
  }
  const { simulateSdrReply } = require("./crmAiSdrSimulate")
  const out = await simulateSdrReply({
    messages: (mensagens || []).map((m) => ({ from: m?.de === "sdr" ? "sdr" : "lead", text: m?.texto })),
    overrides: alteracoes && typeof alteracoes === "object" ? { ...settings.currentOverrides(), ...alteracoes } : null,
    leadName: nome || undefined,
    stage: etapa || undefined,
    tags: Array.isArray(tags) ? tags.slice(0, 10) : [],
  })
  return { ...out, aviso: "Simulação: nada foi gravado nem enviado." }
}

module.exports = { verConfigSdr, testarSdr, SECTION_TITLES }

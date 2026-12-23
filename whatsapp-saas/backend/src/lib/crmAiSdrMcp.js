/**
 * Ferramentas do SDR Vesto v2 para o MCP crm_vesto:
 *  - ver_config_sdr, listar_versoes_sdr, diff_rascunho_sdr: só leitura, telefones mascarados.
 *  - testar_sdr: simula a resposta (configuração em vigor ou rascunho). Nada é gravado nem enviado.
 *  - atualizar_rascunho_sdr, descartar_rascunho_sdr: gravam SÓ no rascunho.
 * Publicar, restaurar versão e pausar/retomar o SDR são feitos por uma pessoa no painel.
 * Só a conta VESTO OFICIAL tem acesso.
 */

const { prisma } = require("./prisma")
const cfg = require("./crmAiSdrConfig")
const settings = require("./crmAiSdrSettings")
const draftLib = require("./crmAiSdrConfigDraft")
const pauseLib = require("./crmAiSdrPause")
const { audit } = require("./agents/store")

const SECTION_TITLES = {
  mensagens: "Mensagens",
  formato: "Formato",
  audio: "Áudio",
  follow_up: "Follow-up",
  qualificacao_preco: "Qualificação e preço",
  ofertas: "Ofertas com roteiro",
  campanhas: "Campanhas",
  regras: "Quando chamar uma pessoa",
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

const PHONE_TYPES = ["phone", "phones"]
const typeOf = (key) => settings.FIELD_BY_KEY.get(key)?.type
const safeByKey = (key, v) => safeValue(settings.FIELD_BY_KEY.get(key) || {}, v)

const LONG_TEXT = 1500
/** Antes/depois seguro. Texto muito longo: só o trecho que mudou, com um pouco de contexto. */
function safeChange({ key, label, before, after }) {
  const a = safeByKey(key, before)
  const b = safeByKey(key, after)
  const out = { campo: key, rotulo: label, antes: a, depois: b }
  if (typeof a !== "string" || typeof b !== "string" || Math.max(a.length, b.length) <= LONG_TEXT) return out
  let start = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start += 1
  let end = 0
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
  const cut = (t) => {
    const from = Math.max(0, start - 80)
    const to = Math.min(t.length, t.length - end + 80)
    return `${from > 0 ? "…" : ""}${t.slice(from, to)}${to < t.length ? "…" : ""}`
  }
  return { ...out, antes: cut(a), depois: cut(b), trecho: true }
}

function safeDraft(d) {
  if (!d.exists) return { existe: false, versao_publicada: d.currentVersion }
  return {
    existe: true,
    versao_base: d.baseVersion,
    versao_publicada: d.currentVersion,
    ...(d.stale
      ? { aviso_base: `O rascunho começou na v${d.baseVersion}, mas a versão em vigor é a v${d.currentVersion}. Ao publicar, só os campos abaixo mudam.` }
      : {}),
    ...(d.conflicts.length
      ? {
          conflitos: d.conflicts.map((c) => ({
            campo: c.key,
            rotulo: c.label,
            na_base: safeByKey(c.key, c.base),
            em_vigor: safeByKey(c.key, c.current),
            no_rascunho: safeByKey(c.key, c.draft),
          })),
        }
      : {}),
    alterado_por: d.updatedBy,
    alterado_via: d.channel,
    alterado_em: d.updatedAt,
    mudancas: d.changes.map(safeChange),
    ...(d.errors.length ? { erros: d.errors } : {}),
    ...(d.warnings.length ? { avisos: d.warnings } : {}),
    campos_sem_efeito: d.inactiveFields.map((f) => ({ campo: f.key, rotulo: f.label, motivo: f.reason })),
    aviso: "É só rascunho: o atendimento continua na versão publicada. Publicar é feito por uma pessoa no painel (Agentes IA > SDR Vesto v2).",
  }
}

const auditSdr = (userId, action, detail, ok = true) =>
  audit(prisma, { organizationId: cfg.VESTO_ORG_ID, actor: userId, channel: "mcp", action, detail, ok })

async function diffRascunhoSdr(userId) {
  assertVesto(userId)
  return safeDraft(await draftLib.describeDraft(prisma))
}

async function atualizarRascunhoSdr(userId, { alteracoes = {}, remover = [] } = {}) {
  assertVesto(userId)
  const keys = [...Object.keys(alteracoes || {}), ...(remover || [])]
  if (!keys.length) return { erro: "Informe `alteracoes` ou `remover`." }
  const unknown = keys.filter((k) => !settings.FIELD_BY_KEY.has(k))
  if (unknown.length) return { erro: "Campo desconhecido. Use as chaves de ver_config_sdr.", campos: unknown }
  const phones = keys.filter((k) => PHONE_TYPES.includes(typeOf(k)))
  if (phones.length) {
    await auditSdr(userId, "sdr_rascunho_recusado", { campos: phones }, false)
    return { erro: "Telefones só podem ser alterados no painel. Nada foi gravado.", campos: phones }
  }
  try {
    const actor = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }).catch(() => null)
    const d = await draftLib.saveDraft(prisma, {
      changes: alteracoes || {},
      remove: remover || [],
      actorId: userId,
      actorName: actor?.name || actor?.email || userId,
      channel: "mcp",
    })
    await auditSdr(userId, "sdr_rascunho_atualizado", { alterados: Object.keys(alteracoes || {}), removidos: remover || [] })
    return safeDraft(d)
  } catch (err) {
    if (err?.code === "VALIDATION") return { erro: "Alterações inválidas. Nada foi gravado.", detalhes: err.errors || [err.message] }
    if (err?.code === "NO_CHANGE" || err?.code === "CONFLICT") return { erro: err.message }
    throw err
  }
}

async function descartarRascunhoSdr(userId) {
  assertVesto(userId)
  try {
    const d = await draftLib.discardDraft(prisma)
    const mudancas = d.changes.map(safeChange)
    await auditSdr(userId, "sdr_rascunho_descartado", { mudancas })
    return { descartado: true, mudancas_descartadas: mudancas, versao_publicada: d.currentVersion }
  } catch (err) {
    if (err?.code === "NOT_FOUND" || err?.code === "CONFLICT") return { erro: err.message }
    throw err
  }
}

async function listarVersoesSdr(userId, { limite = 10 } = {}) {
  assertVesto(userId)
  await settings.refresh(prisma)
  const rows = await settings.listVersions(prisma, { take: Math.min(30, Math.max(1, Number(limite) || 10)) })
  return {
    versao_publicada: settings.currentVersion(),
    versoes: rows.map((v) => ({
      versao: v.version,
      publicada_em: v.at,
      publicada_por: v.by,
      motivo: v.note,
      ...(v.restoredFrom != null ? { restaurada_da: v.restoredFrom } : {}),
      mudancas: v.changes.map(safeChange),
    })),
    aviso: "Restaurar uma versão é feito por uma pessoa no painel (Histórico).",
  }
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
  const pause = await pauseLib.getPause(prisma)
  const draft = await draftLib.getDraft(prisma).catch(() => null)
  return {
    versao: settings.currentVersion(),
    sdr_ligado: cfg.isSdrGloballyEnabled(),
    pausado: pause.paused,
    ...(pause.paused ? { pausado_em: pause.pausedAt, motivo_da_pausa: pause.reason } : {}),
    rascunho: draft ? { existe: true, versao_base: draft.baseVersion, campos: Object.keys(draft.changes) } : { existe: false },
    modo: cfg.getSdrMode(),
    gerados: {
      faixasFaturamento: vars.faixasFaturamento,
      faixaBaloes: vars.faixaBaloes,
      agendaAberta: vars.agendaAberta,
      resumoFollowUp: vars.resumoFollowUp,
      vozes_ativadas: await require("./crmAiSdrAudio").vozesAtivadas(prisma),
      /** A consultoria de hoje no formato de ofertas.lista, desligada e ainda sem a regra do aceite. */
      oferta_da_consultoria: settings.offerFromDownsell(),
    },
    campos_sem_efeito: settings.inactiveFields().map((f) => ({ campo: f.key, rotulo: f.label, motivo: f.reason })),
    secoes: out,
    aviso: "Valores em vigor. Para propor mudanças, use atualizar_rascunho_sdr; publicar é feito por uma pessoa no painel. Segredos e chaves não aparecem aqui.",
  }
}

async function testarSdr(userId, { mensagens = [], alteracoes = null, usar_rascunho = false, nome = null, etapa = null, tags = [] } = {}) {
  assertVesto(userId)
  await settings.ensureFresh(prisma)
  let overrides = null
  if (usar_rascunho) {
    overrides = await draftLib.draftOverrides(prisma)
    if (!overrides) return { erro: "Não há rascunho para testar. Crie um com atualizar_rascunho_sdr ou teste sem usar_rascunho." }
  }
  if (alteracoes && typeof alteracoes === "object") overrides = { ...(overrides || settings.currentOverrides()), ...alteracoes }
  if (overrides) {
    const check = settings.validateOverrides(overrides)
    if (!check.ok) return { erro: "Alterações inválidas", detalhes: check.errors }
  }
  const { simulateSdrReply } = require("./crmAiSdrSimulate")
  const out = await simulateSdrReply({
    messages: (mensagens || []).map((m) => ({ from: m?.de === "sdr" ? "sdr" : "lead", text: m?.texto })),
    overrides,
    leadName: nome || undefined,
    stage: etapa || undefined,
    tags: Array.isArray(tags) ? tags.slice(0, 10) : [],
  })
  return { ...out, configuracao_testada: usar_rascunho ? "rascunho" : "em vigor", aviso: "Simulação: nada foi gravado nem enviado." }
}

module.exports = {
  verConfigSdr,
  testarSdr,
  diffRascunhoSdr,
  atualizarRascunhoSdr,
  descartarRascunhoSdr,
  listarVersoesSdr,
  SECTION_TITLES,
}

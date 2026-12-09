/**
 * Configuração EDITÁVEL do SDR Vesto v2 (por conta), com fallback para os valores do código/env.
 *
 * - Padrões = exatamente o que o código e as variáveis de ambiente já definem hoje.
 * - O banco guarda só o que foi alterado na tela (CrmAiSdrConfigVersion.overrides); a versão
 *   mais recente é a ativa. Sem versão salva (ou sem a tabela) → vale 100% o padrão.
 * - Kill switch (AI_SDR_ENABLED / AI_SDR_MODE) e segredos NÃO passam por aqui: continuam no ambiente.
 * - get() é síncrono (cache em memória). Os pontos de entrada do SDR chamam ensureFresh() antes.
 * - O "Testar" roda com valores de rascunho dentro de um AsyncLocalStorage: nunca vaza para
 *   respostas reais que estejam sendo geradas ao mesmo tempo.
 */

const { AsyncLocalStorage } = require("async_hooks")

const als = new AsyncLocalStorage()
const TTL_MS = 20_000

let cache = { overrides: {}, version: 0, loadedAt: 0, effective: null }
/** prisma visto por último em ensureFresh(): permite que get() (síncrono) renove o cache em segundo plano. */
let boundPrisma = null
let refreshing = null
let defaultsMemo = null

const HOUR = 3600_000

// ───────────────────────── modelos de texto padrão ─────────────────────────

/** Instruções fixas do system prompt. Os {{campos}} são preenchidos a cada resposta. */
const DEFAULT_INSTRUCTIONS = `Você é o Leonardo (SDR da Vesto) no WhatsApp da VESTO OFICIAL.
Modo: rascunho/auto interno — responda como Leonardo (1ª pessoa).
Regras inegociáveis da base de conhecimento (v2).
Ferramentas: horários, tags, etapas, escalar, IG, pacote Raul, aviso Leo, criar_evento_call (Meet automático).
AGENDA REAL (Google Calendar conectado): nunca invente horário. Se o lead negou a ligação ou quer agendar, chame horarios_livres e ofereça EXATAMENTE os 2 horários retornados (labelSp), ex.: "Consegue segunda às 10h ou terça às 10h?". Quando escolher, chame criar_evento_call (startAt/endAt/holdId do slot) e envie SOMENTE o meetLink retornado por essa chamada — nunca invente nem reutilize link antigo; se já existe eventId e o lead quer outro horário, use remarcar_evento_call. Não avise o Leo nesse caminho.
Se o lead pedir horário fora da agenda (seg–sex 08–20, sáb 08–12, dom fechado): NÃO confirme; diga "deixa eu confirmar esse horário e já te retorno" e use avisar_leo (fluxo OK/NÃO do Leo).
Só se horarios_livres voltar manualMode (Google fora do ar): pergunte dia + manhã/tarde e use pedir_agendamento_manual ("Perfeito! Vou confirmar o horário e já te mando o link da chamada 🙂").
Máximo 1–3 balões curtos. Separe balões com linha em branco. Máx. 1 emoji por bloco.
Nunca use {nome} literal. Provas só: +150 marcas / desde 2021.
NOME: só use 1º nome se for nome de pessoa. Nunca chame o lead pelo nome da loja, apelido ou emoji do WhatsApp. Sem nome próprio → não use nome.
Leia TODA a conversa + notas + customFields antes de escrever. Nunca pergunte o que já foi respondido. Nunca cite literalmente msgs curtas (Sim/Ok) — parafraseie.
Proibido genérico: "Dei um tempo e voltei por aqui", "Passando de leve", "e aí, viu?". Toda mensagem proativa = contexto + dado específico deste lead + 1 pergunta fácil.
Fora do nicho moda → etapa DESCARTE + MOTIVO: FORA DO PERFIL, sem pitch.
Faturamento: NÃO confunda investimento em tráfego com faturamento e NÃO invente número (siga a linha FATURAMENTO abaixo). {{regraPreco}} Lead aceitou a ligação → só então enviar_pacote_raul (antes disso nunca cite o Raul).
Faturamento < {{corteDownsell}} ou achou caro → downsell consultoria SEM preço/link; se interessar → interesse_consultoria.
Se áudio não transcreveu ou pediu Leo / desconto / contrato / reclamação → escalar_humano.
Tag QUALIFICADO já dispara Meta — não invente evento CAPI.
Estado: etapa={{etapa}} tags={{tags}}
eventId={{eventId}} meet={{meet}}
{{ficha}}
{{faturamento}}
{{horarios}}
Variante A/B ({{variante}}): {{varianteTexto}}.{{followup}}`

const DEFAULT_REVENUE_KNOWN = `FATURAMENTO INFORMADO PELO LEAD: R$ {{valor}}/mês{{faixa}} — trecho: "{{trecho}}". Use este valor para decidir (≥ {{corteDownsell}} plano; < {{corteDownsell}} downsell). Não pergunte faturamento de novo.`

const DEFAULT_REVENUE_UNKNOWN = `FATURAMENTO: o lead AINDA NÃO disse um número. Nunca trate tráfego, seguidores ou preço de peça como faturamento. Se ele disse peças × preço, você pode citar a conta como ESTIMATIVA explícita ("tô estimando uns R$ X"); sem isso, se precisar decidir plano/downsell, pergunte pelas faixas: "até 10 mil, 10 a 30 mil, 30 a 100 mil ou mais de 100 mil por mês?".`

const DEFAULT_QUICK_ANSWER = `Vi tua mensagem 🙂 Em resumo: a gente monta o crescimento da marca (anúncio + Instagram + atendimento) focado em venda — te explico melhor em seguida.`

const DEFAULT_REINFORCE_NAMED = `Prazer, {nome}! 🙂 Me manda o @ do Instagram da empresa? Assim eu já dou uma olhada no perfil de vocês antes de te explicar tudo 👀`
const DEFAULT_REINFORCE_PLAIN = `Me manda o @ do Instagram da empresa? Assim eu já dou uma olhada no perfil de vocês antes de te explicar tudo 👀`

// ───────────────────────── definição dos campos ─────────────────────────

const INSTRUCTION_PLACEHOLDERS = ["regraPreco", "corteDownsell", "etapa", "tags", "ficha", "faturamento", "horarios"]

/**
 * type: text | long | money | moneyOrEmpty | hour | number | int | phone
 * requires: {{campos}} que o texto precisa manter.
 */
const FIELD_DEFS = [
  // Mensagens
  { key: "mensagens.msg01", section: "mensagens", label: "Msg 01", type: "long", max: 1500 },
  { key: "mensagens.msg02", section: "mensagens", label: "Msg 02", type: "long", max: 1500 },
  { key: "mensagens.respostaPergunta", section: "mensagens", label: "Balão extra quando a 1ª mensagem do lead traz pergunta", type: "long", max: 1500 },
  { key: "mensagens.reforcoComNome", section: "mensagens", label: "Reforço do @ (com nome)", type: "long", max: 1500, hint: "Use {nome} onde entra o nome do lead." },
  { key: "mensagens.reforcoSemNome", section: "mensagens", label: "Reforço do @ (sem nome)", type: "long", max: 1500 },
  { key: "mensagens.msg03", section: "mensagens", label: "Msg 03", type: "long", max: 3000 },
  { key: "mensagens.pergunta1", section: "mensagens", label: "1ª pergunta da qualificação", type: "long", max: 1000 },
  // Cérebro
  {
    key: "prompt.instrucoes",
    section: "cerebro",
    label: "System prompt — bloco 1 (instruções fixas)",
    type: "long",
    max: 20000,
    requires: INSTRUCTION_PLACEHOLDERS,
    hint: "Mantenha os campos entre {{chaves}}: são preenchidos a cada resposta.",
  },
  {
    key: "prompt.conhecimento",
    section: "cerebro",
    label: "System prompt — bloco 2 (base de conhecimento)",
    type: "long",
    max: 60000,
    requires: ["tabelaPreco", "notaTier2"],
    hint: "{{tabelaPreco}} e {{notaTier2}} são gerados a partir dos campos de preço.",
  },
  {
    key: "prompt.faturamentoInformado",
    section: "cerebro",
    label: "Linha de faturamento — quando o lead já informou",
    type: "long",
    max: 2000,
    requires: ["valor"],
  },
  {
    key: "prompt.faturamentoNaoInformado",
    section: "cerebro",
    label: "Linha de faturamento — quando o lead ainda não informou (faixas da pergunta, versão do prompt)",
    type: "long",
    max: 2000,
  },
  // Preço
  { key: "preco.corteDownsell", section: "qualificacao_preco", label: "Corte do downsell (R$/mês)", type: "money", min: 1000, max: 10_000_000 },
  { key: "preco.corteTier2", section: "qualificacao_preco", label: "Corte do tier 2 (R$/mês) — vazio desliga o tier 2", type: "moneyOrEmpty", min: 1000, max: 100_000_000 },
  { key: "preco.plano1Preco", section: "qualificacao_preco", label: "Proposta 1 — mensalidade (R$)", type: "money", min: 1, max: 1_000_000 },
  { key: "preco.plano1Verba", section: "qualificacao_preco", label: "Proposta 1 — verba de anúncio (R$/dia)", type: "money", min: 1, max: 100_000 },
  { key: "preco.plano2Preco", section: "qualificacao_preco", label: "Proposta 2 (tier 2) — mensalidade (R$)", type: "money", min: 1, max: 1_000_000 },
  { key: "preco.plano2Verba", section: "qualificacao_preco", label: "Proposta 2 (tier 2) — verba de anúncio (R$/dia)", type: "money", min: 1, max: 100_000 },
  // Raul
  { key: "raul.telefone", section: "raul", label: "Número do Raul", type: "phone" },
  { key: "horarios.raulSemanaInicio", section: "raul", label: "Ligação do Raul — seg a sex, início (h)", type: "hour" },
  { key: "horarios.raulSemanaFim", section: "raul", label: "Ligação do Raul — seg a sex, fim (h)", type: "hour" },
  { key: "horarios.raulSabInicio", section: "raul", label: "Ligação do Raul — sábado, início (h)", type: "hour" },
  { key: "horarios.raulSabFim", section: "raul", label: "Ligação do Raul — sábado, fim (h)", type: "hour" },
  // Horários
  { key: "horarios.proativoInicio", section: "onde_atua", label: "Janela proativa / follow-up — início (h)", type: "hour" },
  { key: "horarios.proativoFim", section: "onde_atua", label: "Janela proativa / follow-up — fim (h, exclusivo)", type: "hour" },
  { key: "horarios.agendaSemanaAbre", section: "agenda", label: "Agenda seg a sex — abre (h)", type: "hour" },
  { key: "horarios.agendaSemanaFecha", section: "agenda", label: "Agenda seg a sex — fecha (h)", type: "hour" },
  { key: "horarios.agendaSemanaPrefAbre", section: "agenda", label: "Preferência seg a sex — de (h)", type: "hour" },
  { key: "horarios.agendaSemanaPrefFecha", section: "agenda", label: "Preferência seg a sex — até (h)", type: "hour" },
  { key: "horarios.agendaSabAbre", section: "agenda", label: "Agenda sábado — abre (h)", type: "hour" },
  { key: "horarios.agendaSabFecha", section: "agenda", label: "Agenda sábado — fecha (h)", type: "hour" },
  { key: "horarios.agendaSabPrefAbre", section: "agenda", label: "Preferência sábado — de (h)", type: "hour" },
  { key: "horarios.agendaSabPrefFecha", section: "agenda", label: "Preferência sábado — até (h)", type: "hour" },
  // Cadência
  { key: "cadencia.fu1MinMinutos", section: "follow_up", label: "Toque 1 — mínimo (min)", type: "number", min: 1, max: 1440 },
  { key: "cadencia.fu1MaxMinutos", section: "follow_up", label: "Toque 1 — máximo (min)", type: "number", min: 1, max: 1440 },
  { key: "cadencia.toque2Horas", section: "follow_up", label: "Toque 2 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque3Horas", section: "follow_up", label: "Toque 3 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque4Horas", section: "follow_up", label: "Toque 4 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque5Horas", section: "follow_up", label: "Toque 5 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque6Horas", section: "follow_up", label: "Toque 6 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.toque7Horas", section: "follow_up", label: "Toque 7 — após (horas)", type: "number", min: 0.1, max: 8760 },
  { key: "cadencia.angulo1", section: "follow_up", label: "Ângulo do toque 1", type: "text", max: 300 },
  { key: "cadencia.angulo2", section: "follow_up", label: "Ângulo do toque 2", type: "text", max: 300 },
  { key: "cadencia.angulo3", section: "follow_up", label: "Ângulo do toque 3", type: "text", max: 300 },
  { key: "cadencia.angulo4", section: "follow_up", label: "Ângulo do toque 4", type: "text", max: 300 },
  { key: "cadencia.angulo5", section: "follow_up", label: "Ângulo do toque 5", type: "text", max: 300 },
  { key: "cadencia.angulo6", section: "follow_up", label: "Ângulo do toque 6", type: "text", max: 300 },
  { key: "cadencia.angulo7", section: "follow_up", label: "Ângulo do toque 7", type: "text", max: 300 },
  { key: "cadencia.anguloQuente", section: "follow_up", label: "Ângulo dos toques de lead quente", type: "text", max: 300 },
  { key: "cadencia.quenteIntervaloHoras", section: "follow_up", label: "Lead quente — intervalo após o toque 7 (horas)", type: "number", min: 1, max: 8760 },
  { key: "cadencia.quenteDuracaoDias", section: "follow_up", label: "Lead quente — duração dessa fase (dias)", type: "number", min: 1, max: 365 },
  { key: "cadencia.quenteSemanalDias", section: "follow_up", label: "Lead quente — depois, um toque a cada (dias)", type: "number", min: 1, max: 365 },
  { key: "cadencia.quenteSemanalQtd", section: "follow_up", label: "Lead quente — quantidade desses toques", type: "int", min: 0, max: 52 },
]

const FIELD_BY_KEY = new Map(FIELD_DEFS.map((f) => [f.key, f]))

// ───────────────────────── padrões (código + env) ─────────────────────────

/** Linhas da tabela de preço em config/sdr-vesto.md que viram campos gerados ({{tabelaPreco}} / {{notaTier2}}). */
const KB_PRICE_LINES = [
  "| < R$15 mil/mês | Downsell consultoria (manual) — ver abaixo |",
  "| ≥ R$15 mil | Plano R$997/mês trimestral + anúncio a partir de R$35/dia (verba vai pra Meta). Valor final ajustado no diagnóstico. |",
]
const KB_TIER2_LINE = "Tier2 R$1.397 + R$50/dia: só se PRICE_TIER2_MIN_REVENUE configurado; senão sempre 997+35."

/**
 * Transforma o arquivo da base no modelo editável. Com tier 2 desligado e preços padrão,
 * render(modelo) devolve o arquivo byte a byte (teste: scripts/test-sdr-settings.js).
 */
function knowledgeTemplate(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n"
  const table = KB_PRICE_LINES.join(eol)
  if (!raw.includes(table) || !raw.includes(KB_TIER2_LINE)) {
    // Arquivo diferente do esperado: anexa os campos no fim para o preço continuar vindo da configuração.
    return `${raw}${eol}${eol}{{tabelaPreco}}${eol}{{notaTier2}}${eol}`
  }
  return raw.replace(table, "{{tabelaPreco}}").replace(KB_TIER2_LINE, "{{notaTier2}}")
}

function buildDefaults() {
  if (defaultsMemo) return defaultsMemo
  const cfg = require("./crmAiSdrConfig")
  const opening = require("./crmAiSdrOpening")
  const fu = require("./crmAiSdrFollowUp")
  const fs = require("fs")
  const path = require("path")
  let knowledge = "Vesto — agência de crescimento para moda."
  for (const p of [path.join(__dirname, "../../config/sdr-vesto.md"), path.join(process.cwd(), "config/sdr-vesto.md")]) {
    try {
      if (fs.existsSync(p)) {
        knowledge = fs.readFileSync(p, "utf8")
        break
      }
    } catch {
      /* próximo */
    }
  }
  knowledge = knowledgeTemplate(knowledge)
  const delay = (touch) => fu.FU_SCHEDULE_DEFAULT.find((r) => r.touch === touch).delayMs / HOUR
  defaultsMemo = Object.freeze({
    "mensagens.msg01": opening.MSG_01,
    "mensagens.msg02": opening.MSG_02,
    "mensagens.respostaPergunta": DEFAULT_QUICK_ANSWER,
    "mensagens.reforcoComNome": DEFAULT_REINFORCE_NAMED,
    "mensagens.reforcoSemNome": DEFAULT_REINFORCE_PLAIN,
    "mensagens.msg03": opening.MSG_03_BASE,
    "mensagens.pergunta1": opening.MSG_03_Q1,
    "prompt.instrucoes": DEFAULT_INSTRUCTIONS,
    "prompt.conhecimento": knowledge,
    "prompt.faturamentoInformado": DEFAULT_REVENUE_KNOWN,
    "prompt.faturamentoNaoInformado": DEFAULT_REVENUE_UNKNOWN,
    "preco.corteDownsell": cfg.DISQUALIFY_REVENUE,
    // Decisão de 09/12/2026: tier 2 ativo a partir de R$50 mil. Env PRICE_TIER2_MIN_REVENUE, se definida, troca o padrão.
    "preco.corteTier2": cfg.PRICE_TIER2_MIN_REVENUE || 50000,
    "preco.plano1Preco": 997,
    "preco.plano1Verba": 35,
    "preco.plano2Preco": 1397,
    "preco.plano2Verba": 50,
    "raul.telefone": cfg.RAUL_PHONE,
    "horarios.raulSemanaInicio": 9,
    "horarios.raulSemanaFim": 19,
    "horarios.raulSabInicio": 9,
    "horarios.raulSabFim": 12,
    "horarios.proativoInicio": cfg.PROACTIVE_WINDOW_START,
    "horarios.proativoFim": cfg.PROACTIVE_WINDOW_END,
    "horarios.agendaSemanaAbre": 8,
    "horarios.agendaSemanaFecha": 20,
    "horarios.agendaSemanaPrefAbre": 10,
    "horarios.agendaSemanaPrefFecha": 16,
    "horarios.agendaSabAbre": 8,
    "horarios.agendaSabFecha": 12,
    "horarios.agendaSabPrefAbre": 10,
    "horarios.agendaSabPrefFecha": 12,
    "cadencia.fu1MinMinutos": cfg.FU1_MIN_MS / 60_000,
    "cadencia.fu1MaxMinutos": cfg.FU1_MAX_MS / 60_000,
    "cadencia.toque2Horas": delay(2),
    "cadencia.toque3Horas": delay(3),
    "cadencia.toque4Horas": delay(4),
    "cadencia.toque5Horas": delay(5),
    "cadencia.toque6Horas": delay(6),
    "cadencia.toque7Horas": delay(7),
    "cadencia.angulo1": fu.FU_ANGLES_DEFAULT[1],
    "cadencia.angulo2": fu.FU_ANGLES_DEFAULT[2],
    "cadencia.angulo3": fu.FU_ANGLES_DEFAULT[3],
    "cadencia.angulo4": fu.FU_ANGLES_DEFAULT[4],
    "cadencia.angulo5": fu.FU_ANGLES_DEFAULT[5],
    "cadencia.angulo6": fu.FU_ANGLES_DEFAULT[6],
    "cadencia.angulo7": fu.FU_ANGLES_DEFAULT[7],
    "cadencia.anguloQuente": fu.FU_ANGLES_DEFAULT.hot,
    "cadencia.quenteIntervaloHoras": fu.HOT_DEFAULTS.intervalMs / HOUR,
    "cadencia.quenteDuracaoDias": fu.HOT_DEFAULTS.spanMs / (24 * HOUR),
    "cadencia.quenteSemanalDias": fu.HOT_DEFAULTS.weeklyMs / (24 * HOUR),
    "cadencia.quenteSemanalQtd": fu.HOT_DEFAULTS.weeklyCount,
  })
  return defaultsMemo
}

/** De onde vem o padrão de cada campo (mostrado na tela). */
function defaultOrigin(key) {
  const env = {
    "preco.corteDownsell": "AI_SDR_MIN_PLAN_REVENUE",
    "preco.corteTier2": "PRICE_TIER2_MIN_REVENUE",
    "raul.telefone": "AI_SDR_RAUL_PHONE",
    "horarios.proativoInicio": "AI_SDR_PROACTIVE_WINDOW_START",
    "horarios.proativoFim": "AI_SDR_PROACTIVE_WINDOW_END",
    "cadencia.fu1MinMinutos": "AI_SDR_FU1_MIN_MS",
    "cadencia.fu1MaxMinutos": "AI_SDR_FU1_MAX_MS",
  }[key]
  if (key === "prompt.conhecimento") return "arquivo (backend/config/sdr-vesto.md)"
  if (env && process.env[env] != null && String(process.env[env]).trim() !== "") return `env ${env}`
  return env ? `código (padrão; env ${env} não definida)` : "código (padrão)"
}

// ───────────────────────── validação ─────────────────────────

function normalizeValue(def, raw) {
  const fail = (msg) => ({ error: `${def.label}: ${msg}` })
  if (def.type === "text" || def.type === "long") {
    if (typeof raw !== "string") return fail("precisa ser texto")
    const v = raw.replace(/\r\n/g, "\n")
    if (!v.trim()) return fail("não pode ficar vazio")
    if (v.length > (def.max || 5000)) return fail(`passou do limite de ${def.max || 5000} caracteres`)
    for (const ph of def.requires || []) {
      if (!v.includes(`{{${ph}}}`)) return fail(`falta o campo {{${ph}}}`)
    }
    return { value: v }
  }
  if (def.type === "phone") {
    const d = String(raw || "").replace(/\D/g, "")
    if (d.length < 12 || d.length > 13) return fail("informe DDI + DDD + número (12 ou 13 dígitos)")
    return { value: d }
  }
  if (def.type === "moneyOrEmpty" && (raw === null || raw === "" || raw === undefined)) return { value: null }
  const n = typeof raw === "string" ? Number(raw.replace(/\./g, "").replace(",", ".")) : Number(raw)
  if (!Number.isFinite(n)) return fail("precisa ser um número")
  if (def.type === "hour") {
    if (!Number.isInteger(n) || n < 0 || n > 24) return fail("precisa ser uma hora inteira de 0 a 24")
    return { value: n }
  }
  if (def.type === "int" && !Number.isInteger(n)) return fail("precisa ser um número inteiro")
  if (def.min != null && n < def.min) return fail(`mínimo ${def.min}`)
  if (def.max != null && n > def.max) return fail(`máximo ${def.max}`)
  return { value: n }
}

function sameValue(a, b) {
  if (a === b) return true
  if (typeof a === "string" && typeof b === "string") return a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n")
  return false
}

/**
 * Valida um conjunto de overrides. Devolve só os que diferem do padrão.
 * @returns {{ ok: boolean, errors: string[], overrides: object }}
 */
function validateOverrides(input) {
  const defaults = buildDefaults()
  const errors = []
  const overrides = {}
  for (const [key, raw] of Object.entries(input || {})) {
    const def = FIELD_BY_KEY.get(key)
    if (!def) {
      errors.push(`Campo desconhecido: ${key}`)
      continue
    }
    const out = normalizeValue(def, raw)
    if (out.error) {
      errors.push(out.error)
      continue
    }
    if (!sameValue(out.value, defaults[key])) overrides[key] = out.value
  }
  const eff = { ...defaults, ...overrides }
  const pair = (a, b, msg) => {
    if (!(eff[a] < eff[b])) errors.push(msg)
  }
  pair("horarios.proativoInicio", "horarios.proativoFim", "Janela proativa: o início precisa ser antes do fim")
  pair("horarios.agendaSemanaAbre", "horarios.agendaSemanaFecha", "Agenda seg a sex: abre precisa ser antes de fecha")
  pair("horarios.agendaSabAbre", "horarios.agendaSabFecha", "Agenda sábado: abre precisa ser antes de fecha")
  pair("horarios.agendaSemanaPrefAbre", "horarios.agendaSemanaPrefFecha", "Preferência seg a sex: de precisa ser antes de até")
  pair("horarios.agendaSabPrefAbre", "horarios.agendaSabPrefFecha", "Preferência sábado: de precisa ser antes de até")
  pair("horarios.raulSemanaInicio", "horarios.raulSemanaFim", "Ligação do Raul seg a sex: início precisa ser antes do fim")
  pair("horarios.raulSabInicio", "horarios.raulSabFim", "Ligação do Raul sábado: início precisa ser antes do fim")
  if (eff["cadencia.fu1MinMinutos"] > eff["cadencia.fu1MaxMinutos"]) errors.push("Toque 1: o mínimo não pode ser maior que o máximo")
  for (let t = 3; t <= 7; t += 1) {
    if (!(eff[`cadencia.toque${t - 1}Horas`] < eff[`cadencia.toque${t}Horas`])) {
      errors.push(`Cadência: o toque ${t} precisa vir depois do toque ${t - 1}`)
    }
  }
  if (eff["preco.corteTier2"] != null && !(eff["preco.corteTier2"] > eff["preco.corteDownsell"])) {
    errors.push("Preço: o corte do tier 2 precisa ser maior que o corte do downsell")
  }
  return { ok: errors.length === 0, errors, overrides }
}

// ───────────────────────── leitura ─────────────────────────

function effectiveFrom(overrides) {
  const defaults = buildDefaults()
  const eff = { ...defaults }
  for (const [k, v] of Object.entries(overrides || {})) {
    if (FIELD_BY_KEY.has(k)) eff[k] = v
  }
  return eff
}

/** Configuração efetiva (síncrono). Dentro do "Testar" devolve o rascunho da simulação. */
function get() {
  const store = als.getStore()
  if (store?.settings) return store.settings
  if (boundPrisma && !refreshing && Date.now() - cache.loadedAt >= TTL_MS) {
    refreshing = refresh(boundPrisma).finally(() => {
      refreshing = null
    })
  }
  if (!cache.effective) cache.effective = effectiveFrom(cache.overrides)
  return cache.effective
}

function isSimulation() {
  return Boolean(als.getStore()?.settings)
}

/** Roda fn com uma configuração de rascunho, isolada das respostas reais. */
function runWith(overrides, fn) {
  return als.run({ settings: effectiveFrom(overrides) }, fn)
}

function tableOf(prisma) {
  return prisma?.crmAiSdrConfigVersion || null
}

async function refresh(prisma) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) {
    cache.loadedAt = Date.now()
    return cache
  }
  try {
    const row = await table.findFirst({ where: { userId: cfg.VESTO_USER_ID }, orderBy: { version: "desc" } })
    const raw = row?.overrides && typeof row.overrides === "object" ? row.overrides : {}
    // Revalida o que veio do banco: valor inválido é ignorado (fica o padrão), nunca derruba o SDR.
    const clean = {}
    for (const [k, v] of Object.entries(raw)) {
      const def = FIELD_BY_KEY.get(k)
      if (!def) continue
      const out = normalizeValue(def, v)
      if (!out.error) clean[k] = out.value
    }
    cache = { overrides: clean, version: row?.version || 0, loadedAt: Date.now(), effective: effectiveFrom(clean) }
  } catch (err) {
    // Tabela ainda não criada ou banco fora: mantém o que já estava em memória (ou o padrão).
    cache.loadedAt = Date.now()
    if (!cache.warned) {
      cache.warned = true
      console.warn("[sdr-settings] usando padrão/cache:", String(err?.message || err).slice(0, 160))
    }
  }
  return cache
}

/** Garante cache recente. Nunca lança. */
async function ensureFresh(prisma) {
  if (als.getStore()?.settings) return
  if (prisma?.crmAiSdrConfigVersion) boundPrisma = prisma
  if (refreshing) {
    await refreshing
    return
  }
  if (Date.now() - cache.loadedAt < TTL_MS) return
  await refresh(prisma)
}

function currentVersion() {
  return cache.version || 0
}

function currentOverrides() {
  return { ...cache.overrides }
}

// ───────────────────────── gravação (versões) ─────────────────────────

function diffKeys(a, b) {
  const defaults = buildDefaults()
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})])
  const out = []
  for (const k of keys) {
    const before = k in (a || {}) ? a[k] : defaults[k]
    const after = k in (b || {}) ? b[k] : defaults[k]
    if (!sameValue(before, after)) out.push({ key: k, label: FIELD_BY_KEY.get(k)?.label || k, before, after })
  }
  return out
}

/**
 * Salva uma nova versão. `overrides` é o conjunto COMPLETO de campos alterados em relação ao padrão.
 */
async function saveVersion(prisma, { overrides, note, actorId, actorName, restoredFrom = null }) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) {
    const err = new Error("Tabela de configuração do SDR ainda não existe no banco.")
    err.code = "NO_TABLE"
    throw err
  }
  const checked = validateOverrides(overrides)
  if (!checked.ok) {
    const err = new Error(checked.errors.join(" · "))
    err.code = "VALIDATION"
    err.errors = checked.errors
    throw err
  }
  const last = await table.findFirst({ where: { userId: cfg.VESTO_USER_ID }, orderBy: { version: "desc" } })
  const prev = last?.overrides && typeof last.overrides === "object" ? last.overrides : {}
  const changes = diffKeys(prev, checked.overrides)
  if (!changes.length) {
    const err = new Error("Nada mudou em relação à versão atual.")
    err.code = "NO_CHANGE"
    throw err
  }
  const row = await table.create({
    data: {
      userId: cfg.VESTO_USER_ID,
      version: (last?.version || 0) + 1,
      overrides: checked.overrides,
      changes,
      note: note ? String(note).slice(0, 300) : null,
      createdById: actorId || null,
      createdByName: actorName ? String(actorName).slice(0, 120) : null,
      restoredFrom,
    },
  })
  await refresh(prisma)
  return { version: row.version, changes }
}

async function listVersions(prisma, { take = 30 } = {}) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) return []
  const rows = await table.findMany({
    where: { userId: cfg.VESTO_USER_ID },
    orderBy: { version: "desc" },
    take,
    select: { version: true, note: true, changes: true, createdByName: true, restoredFrom: true, createdAt: true },
  })
  return rows.map((r) => ({
    version: r.version,
    note: r.note,
    by: r.createdByName || "—",
    at: r.createdAt,
    restoredFrom: r.restoredFrom,
    changes: Array.isArray(r.changes) ? r.changes : [],
  }))
}

/** Restaura: cria uma NOVA versão com o conteúdo de uma anterior (0 = padrão do código). */
async function restoreVersion(prisma, { version, actorId, actorName }) {
  const cfg = require("./crmAiSdrConfig")
  const table = tableOf(prisma)
  if (!table) {
    const err = new Error("Tabela de configuração do SDR ainda não existe no banco.")
    err.code = "NO_TABLE"
    throw err
  }
  let overrides = {}
  if (Number(version) > 0) {
    const row = await table.findFirst({ where: { userId: cfg.VESTO_USER_ID, version: Number(version) } })
    if (!row) {
      const err = new Error("Versão não encontrada.")
      err.code = "NOT_FOUND"
      throw err
    }
    overrides = row.overrides && typeof row.overrides === "object" ? row.overrides : {}
  }
  return saveVersion(prisma, {
    overrides,
    note: Number(version) > 0 ? `Restaurada a versão ${version}` : "Restaurado o padrão do código",
    actorId,
    actorName,
    restoredFrom: Number(version) || 0,
  })
}

// ───────────────────────── textos derivados ─────────────────────────

/** Troca {{campo}} pelos valores. Campo desconhecido fica como está. */
function render(template, vars) {
  return String(template || "").replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k] ?? "") : m))
}

const brl = (n) => Number(n).toLocaleString("pt-BR")
/** 15000 → "R$15 mil"; 49999 → "R$49.999". */
function moneyShort(n) {
  const v = Number(n)
  return v >= 1000 && v % 1000 === 0 ? `R$${brl(v / 1000)} mil` : `R$${brl(v)}`
}
const price = (n) => `R$${brl(n)}`

/** Fecho obrigatório de toda resposta que apresenta proposta (R$997 / R$1.397). */
const PEDIDO_LIGACAO = "faz sentido pra você? se fizer, podemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?"
const REGRA_PEDIDO_LIGACAO = `Sempre que apresentar a proposta, a MESMA resposta termina com o pedido de ligação, neste texto: "${PEDIDO_LIGACAO}". Não cite o Raul antes de o lead aceitar a ligação.`

function pricing(s = get()) {
  const cut = s["preco.corteDownsell"]
  const t2 = s["preco.corteTier2"]
  const p1 = s["preco.plano1Preco"]
  const v1 = s["preco.plano1Verba"]
  const p2 = s["preco.plano2Preco"]
  const v2 = s["preco.plano2Verba"]
  const plan1 = `plano ${price(p1)}/mês trimestral + anúncio a partir de ${price(v1)}/dia`
  const plan2 = `plano ${price(p2)}/mês trimestral + anúncio a partir de ${price(v2)}/dia`
  const tier2On = t2 != null
  const regraPreco = tier2On
    ? `De ${moneyShort(cut)} até ${price(t2 - 1)} → ${plan1}. A partir de ${moneyShort(t2)} → ${plan2}. Apresente SOMENTE a proposta da linha PROPOSTA abaixo (nunca as duas; faixa de faturamento = menor valor; sem faturamento informado nunca use a de ${price(p2)}). ${REGRA_PEDIDO_LIGACAO}`
    : `≥ ${moneyShort(cut)} → ${plan1}. ${REGRA_PEDIDO_LIGACAO}`
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1)
  const tail = " (verba vai pra Meta). Valor final ajustado no diagnóstico. |"
  const tabelaPreco = tier2On
    ? [
        `| < ${moneyShort(cut)}/mês | Downsell consultoria (manual) — ver abaixo |`,
        `| ${moneyShort(cut)} a ${price(t2 - 1)} | ${cap(plan1)}${tail}`,
        `| ≥ ${moneyShort(t2)} | ${cap(plan2)}${tail}`,
      ].join("\n")
    : [`| < ${moneyShort(cut)}/mês | Downsell consultoria (manual) — ver abaixo |`, `| ≥ ${moneyShort(cut)} | ${cap(plan1)}${tail}`].join("\n")
  const notaTier2 = tier2On
    ? `Duas propostas, pelo faturamento informado (faixa = menor valor). Apresente só a proposta da linha PROPOSTA das instruções. Sem faturamento informado, nunca apresente a de ${price(p2)}.`
    : `Tier2 ${price(p2)} + ${price(v2)}/dia: só se PRICE_TIER2_MIN_REVENUE configurado; senão sempre ${p1}+${v1}.`
  /** Linha PROPOSTA (só existe com tier 2 ligado). */
  const proposta = (revenue) => {
    if (!tier2On) return ""
    const rev = Number(revenue)
    if (!Number.isFinite(rev) || rev <= 0) {
      return `PROPOSTA: faturamento ainda não informado. Se precisar apresentar plano pelos sinais alternativos, use SOMENTE ${plan1}. Nunca apresente a proposta de ${price(p2)} sem faturamento informado.`
    }
    if (rev < cut) return `PROPOSTA PARA ESTE LEAD: downsell consultoria (faturamento abaixo de ${moneyShort(cut)}). Não apresente plano.`
    if (rev >= t2) return `PROPOSTA PARA ESTE LEAD: ${plan2}. Não cite a outra proposta. Termine a mesma resposta com: "${PEDIDO_LIGACAO}"`
    return `PROPOSTA PARA ESTE LEAD: ${plan1}. Não cite a outra proposta. Termine a mesma resposta com: "${PEDIDO_LIGACAO}"`
  }
  /** Trecho de regex que reconhece menção de preço nas nossas mensagens. */
  const forms = (n) => [String(n), brl(n).replace(/\./g, "\\.")]
  const mention = [...new Set([...forms(p1), ...(tier2On ? forms(p2) : [])])].join("|")
  return { cut, tier2: t2, tier2On, plan1, plan2, pedidoLigacao: PEDIDO_LIGACAO, regraPreco, tabelaPreco, notaTier2, proposta, mention, cutLabel: moneyShort(cut) }
}

function knowledgeText(s = get()) {
  const p = pricing(s)
  const tpl = String(s["prompt.conhecimento"] || "")
  const eol = tpl.includes("\r\n") ? "\r\n" : "\n"
  return render(tpl, { tabelaPreco: p.tabelaPreco.replace(/\n/g, eol), notaTier2: p.notaTier2 })
}

/** Linha FATURAMENTO do system prompt (+ linha PROPOSTA quando o tier 2 está ligado). */
function revenueBlock(rev, s = get()) {
  const p = pricing(s)
  let line
  if (rev?.valor_mensal) {
    line = render(s["prompt.faturamentoInformado"], {
      valor: Number(rev.valor_mensal).toLocaleString("pt-BR"),
      faixa: rev.faixa ? ` (faixa dita: "${rev.faixa}"; decida pelo menor valor)` : "",
      trecho: rev.fonte_texto,
      corteDownsell: p.cutLabel,
    })
  } else {
    line = render(s["prompt.faturamentoNaoInformado"], { corteDownsell: p.cutLabel })
  }
  const proposta = p.proposta(rev?.valor_mensal)
  return proposta ? `${line}\n${proposta}` : line
}

/** Bloco 1 do system prompt (instruções fixas) com os campos preenchidos. */
function renderInstructions(vars, s = get()) {
  const p = pricing(s)
  return render(s["prompt.instrucoes"], { regraPreco: p.regraPreco, corteDownsell: p.cutLabel, ...vars })
}

function fuSchedule(s = get()) {
  return [
    { touch: 1, delayMs: null },
    ...[2, 3, 4, 5, 6, 7].map((t) => ({ touch: t, delayMs: s[`cadencia.toque${t}Horas`] * HOUR })),
  ]
}

function fuAngles(s = get()) {
  const out = { hot: s["cadencia.anguloQuente"] }
  for (let t = 1; t <= 7; t += 1) out[t] = s[`cadencia.angulo${t}`]
  return out
}

function hotCadence(s = get()) {
  return {
    intervalMs: s["cadencia.quenteIntervaloHoras"] * HOUR,
    spanMs: s["cadencia.quenteDuracaoDias"] * 24 * HOUR,
    weeklyMs: s["cadencia.quenteSemanalDias"] * 24 * HOUR,
    weeklyCount: s["cadencia.quenteSemanalQtd"],
  }
}

function randomFu1DelayMs(s = get()) {
  const lo = Math.min(s["cadencia.fu1MinMinutos"], s["cadencia.fu1MaxMinutos"]) * 60_000
  const hi = Math.max(s["cadencia.fu1MinMinutos"], s["cadencia.fu1MaxMinutos"]) * 60_000
  return Math.round(lo + Math.floor(Math.random() * (hi - lo + 1)))
}

function reinforceAt(name, s = get()) {
  const n = String(name || "").trim()
  return n ? String(s["mensagens.reforcoComNome"]).replace(/\{nome\}/g, n) : s["mensagens.reforcoSemNome"]
}

/** Janela da agenda por dia da semana ("Sat" | "Sun" | outro). */
function agendaWindow(weekday, allowOutsideWindow, s = get()) {
  const week = {
    open: s["horarios.agendaSemanaAbre"],
    close: s["horarios.agendaSemanaFecha"],
    prefOpen: s["horarios.agendaSemanaPrefAbre"],
    prefClose: s["horarios.agendaSemanaPrefFecha"],
  }
  if (allowOutsideWindow) return week
  if (weekday === "Sun") return null
  if (weekday === "Sat") {
    return {
      open: s["horarios.agendaSabAbre"],
      close: s["horarios.agendaSabFecha"],
      prefOpen: s["horarios.agendaSabPrefAbre"],
      prefClose: s["horarios.agendaSabPrefFecha"],
    }
  }
  return week
}

module.exports = {
  FIELD_DEFS,
  FIELD_BY_KEY,
  INSTRUCTION_PLACEHOLDERS,
  DEFAULT_INSTRUCTIONS,
  buildDefaults,
  defaultOrigin,
  validateOverrides,
  effectiveFrom,
  get,
  isSimulation,
  runWith,
  refresh,
  ensureFresh,
  currentVersion,
  currentOverrides,
  saveVersion,
  listVersions,
  restoreVersion,
  diffKeys,
  render,
  moneyShort,
  pricing,
  knowledgeText,
  revenueBlock,
  renderInstructions,
  fuSchedule,
  fuAngles,
  hotCadence,
  randomFu1DelayMs,
  reinforceAt,
  agendaWindow,
}

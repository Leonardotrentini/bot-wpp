/**
 * Painel do SDR Vesto v2 (aba CRM > Agentes IA).
 *
 * Regras:
 *  - Montar o painel não altera nada: lê a configuração em vigor (crmAiSdrSettings), constantes
 *    exportadas, o texto-fonte do que ainda vive no código e faz SELECTs no banco.
 *  - Itens com `edit` são editáveis no painel (salvos como nova versão em CrmAiSdrConfigVersion).
 *  - Nunca devolve chave, token ou segredo: só "definida"/"não definida".
 *  - Cada item informa a origem (código / env / banco / arquivo).
 */

const fs = require("fs")
const path = require("path")
const cfg = require("./crmAiSdrConfig")
const settingsMod = require("./crmAiSdrSettings")

const LIB_DIR = __dirname
const KB_PATH = path.join(__dirname, "../../config/sdr-vesto.md")

function readSource(file) {
  try {
    return fs.readFileSync(path.join(LIB_DIR, file), "utf8").replace(/\r\n/g, "\n")
  } catch {
    return ""
  }
}

/** Extrai o template literal (`...`) que começa depois de `marker`. Devolve null se não achar. */
function extractTemplate(src, marker) {
  const at = src.indexOf(marker)
  if (at < 0) return null
  const start = src.indexOf("`", at)
  if (start < 0) return null
  let depth = 0
  for (let i = start + 1; i < src.length; i += 1) {
    const ch = src[i]
    if (ch === "\\") {
      i += 1
      continue
    }
    if (ch === "$" && src[i + 1] === "{") {
      depth += 1
      i += 1
      continue
    }
    if (depth > 0) {
      if (ch === "{") depth += 1
      else if (ch === "}") depth -= 1
      continue
    }
    if (ch === "`") return src.slice(start + 1, i)
  }
  return null
}

/** Lê `const NAME = <expressão numérica>` direto do fonte (mantém o painel em sincronia com o código). */
function numConst(src, name) {
  const m = src.match(new RegExp(`const ${name} = ([0-9_.*+\\-\\s()]+?)\\s*(?:\\n|//|;)`))
  if (!m) return null
  const expr = m[1].replace(/_/g, "").trim()
  if (!/^[0-9.*+\-\s()]+$/.test(expr)) return null
  try {
    const v = Function(`"use strict"; return (${expr})`)()
    return Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

/** Seção de um markdown: do título `## heading` até o próximo `## `. */
function mdSection(md, heading) {
  const lines = String(md || "").split("\n")
  const from = lines.findIndex((l) => l.startsWith("## ") && l.toLowerCase().includes(heading.toLowerCase()))
  if (from < 0) return null
  let to = lines.length
  for (let i = from + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith("## ")) {
      to = i
      break
    }
  }
  return lines.slice(from + 1, to).join("\n").trim()
}

function envSet(name) {
  const v = process.env[name]
  return v != null && String(v).trim() !== ""
}

/** Origem de um valor que vem de env com padrão no código. */
function envOrigin(name, file = "crmAiSdrConfig.js") {
  return envSet(name) ? `env ${name}` : `código (padrão em ${file}; env ${name} não definida)`
}

function secretStatus(name) {
  return envSet(name) ? "definida ✓" : "não definida"
}

function maskPhone(p) {
  const d = String(p || "").replace(/\D/g, "")
  if (d.length <= 4) return d
  return `${"•".repeat(d.length - 4)}${d.slice(-4)}`
}

function phoneItem(label, phone, origin, note) {
  return { label, kind: "phone", value: maskPhone(phone), reveal: String(phone || ""), origin, note }
}

function fmtMs(ms) {
  const n = Number(ms)
  if (!Number.isFinite(n)) return "—"
  if (n === 0) return "0"
  const fmt = (v) => String(Math.round(v * 10) / 10).replace(".", ",")
  if (n < 60_000) return `${fmt(n / 1000)} s`
  if (n < 3600_000) return `${fmt(n / 60_000)} min`
  if (n < 86400_000) return `${fmt(n / 3600_000)} h`
  const days = n / 86400_000
  return `${fmt(days)} ${days === 1 ? "dia" : "dias"}`
}

const pad2 = (n) => String(n).padStart(2, "0")
const hourRange = (a, b) => `${pad2(a)}h–${pad2(b)}h`

/** Valor de um campo editável formatado para leitura. */
function fmtFieldValue(def, v) {
  if (v == null || v === "") return def.type === "moneyOrEmpty" ? "desligado (vazio)" : "—"
  if (def.type === "hour") return `${pad2(v)}h`
  if (def.type === "money" || def.type === "moneyOrEmpty") return `R$ ${Number(v).toLocaleString("pt-BR")}`
  if (def.type === "number" || def.type === "int") return String(v).replace(".", ",")
  return String(v)
}

/** Item de painel para um campo editável (valor em vigor + metadados de edição + origem). */
function fieldItem(key, extra = {}) {
  const def = settingsMod.FIELD_BY_KEY.get(key)
  if (!def) throw new Error(`campo desconhecido no painel: ${key}`)
  const current = settingsMod.get()[key]
  const overridden = Object.prototype.hasOwnProperty.call(settingsMod.currentOverrides(), key)
  const base = {
    label: def.label,
    origin: overridden ? `banco (painel · versão ${settingsMod.currentVersion()})` : settingsMod.defaultOrigin(key),
    changed: overridden,
    edit: {
      key,
      type: def.type,
      value: current,
      defaultValue: settingsMod.buildDefaults()[key],
      hint: def.hint || null,
      requires: def.requires || null,
      max: def.max || null,
      min: def.min ?? null,
    },
    ...extra,
  }
  if (def.type === "phone") return { ...base, kind: "phone", value: maskPhone(current), reveal: String(current || "") }
  if (def.type === "long") return { kind: "long", copy: true, ...base, value: String(current ?? "") }
  return { ...base, value: fmtFieldValue(def, current) }
}

/**
 * Textos do painel que resumem lógica escrita em código (sem constante exportada).
 * `mustContain` são trechos do fonte: se algum sumir, o painel avisa que o resumo pode estar defasado.
 */
const MIRRORS = [
  {
    id: "agenda_janela",
    file: "crmAiGoogleCalendar.js",
    mustContain: [
      "businessDays = 3",
      "bufferMinutes = 60",
    ],
  },
  {
    id: "raul_respostas",
    file: "crmAiSdrRaul.js",
    mustContain: [
      "Tentamos te ligar agora e não te alcançamos 🙂 Qual o melhor horário pra gente conectar — ${slotText}",
      'msg = `Fechado${parsed.when ? `, ${parsed.when}` : ""}! Link do Meet: ${meetLink}`',
      '"Qual lead? Responde ex.: AGENDADO Patrícia terça 10h30"',
      '? "Não agora"',
    ],
  },
  {
    id: "tools_mensagens",
    file: "crmAiSdrTools.js",
    mustContain: [
      '"Perfeito, vou te passar todos os detalhes pessoalmente, já te chamo 🙂"',
      'leadMessage: "Perfeito! Vou confirmar o horário e já te mando o link da chamada 🙂"',
      "Lead ainda não confirmou a ligação.",
    ],
  },
  {
    id: "lead_quente",
    file: "crmAiSdrFollowUp.js",
    mustContain: [
      'if (/qualificado|agendando/.test(stage)) return { hot: true, reason: "stage" }',
      "if (streak < 2) return { alerted: false, streak }",
      "Date.now() - last < 7 * 24 * 3600_000",
      "const text = `🔥 Lead quente parado — sugiro ENVIAR PRO RAUL: ${name} · ${reason} · ${link}`",
    ],
  },
  {
    id: "modelo_chamada",
    file: "crmAiSdrVesto.js",
    mustContain: [
      "maxTokens: followUpTouch ? 500 : 1500,",
      'effort: followUpTouch ? "low" : "medium",',
      "const until = new Date(Date.now() + 24 * 3600 * 1000)",
      'const tag = await ensureTag(prisma, conversation.userId, "SEM RESPOSTA SDR", "#64748b")',
    ],
  },
  {
    id: "leo_fora_agenda",
    file: "crmAiSdrLeo.js",
    mustContain: ["fora da agenda. Responde *OK* ou *NÃO*`"],
  },
]

function checkMirrors() {
  const stale = []
  for (const m of MIRRORS) {
    const src = readSource(m.file)
    const missing = m.mustContain.filter((s) => !src.includes(s))
    if (missing.length) stale.push({ id: m.id, file: m.file, missing: missing.length })
  }
  return stale
}

function summarizeEventPayload(payload) {
  if (!payload || typeof payload !== "object") return ""
  const keys = [
    "reason",
    "code",
    "kind",
    "phase",
    "action",
    "when",
    "touch",
    "fuTouch",
    "fromTouch",
    "scheduled",
    "hot",
    "hotReason",
    "parts",
    "mode",
    "permanent",
    "streak",
    "vip",
  ]
  const bits = []
  for (const k of keys) {
    const v = payload[k]
    if (v == null || typeof v === "object") continue
    bits.push(`${k}=${String(v).slice(0, 60)}`)
  }
  return bits.join(" · ").slice(0, 200)
}

// ───────────────────────── seções de configuração (sem banco) ─────────────────────────

function buildStatusSection() {
  const enabled = cfg.isSdrGloballyEnabled()
  const mode = cfg.getSdrMode()
  const cutover = cfg.getSdrCutoverAfter()
  const startedAt = new Date(Date.now() - process.uptime() * 1000)
  const commit = String(process.env.RAILWAY_GIT_COMMIT_SHA || "").slice(0, 7)
  return {
    id: "status",
    title: "Status",
    items: [
      { label: "SDR", value: enabled ? "Ligado" : "Desligado", badge: enabled ? "success" : "muted", origin: "env AI_SDR_ENABLED" },
      {
        label: "Modo global",
        value: mode === "auto" ? "auto (envia sozinho)" : "draft (gera rascunho para aprovar)",
        origin: envOrigin("AI_SDR_MODE"),
        note: "Pode ser sobreposto por conversa (banco CrmAiSdrState.modeOverride).",
      },
      {
        label: "Cutover",
        value: cutover ? cutover.toISOString() : "não definido",
        origin: "env AI_SDR_CUTOVER_AFTER",
        note: "Quando definido, só silencia BOAS VINDAS / QUALIFICANDO em conversas criadas depois dessa data. Não decide onde o SDR atua.",
      },
      {
        label: "Último deploy",
        value: `processo no ar desde ${startedAt.toISOString()}${commit ? ` · commit ${commit}` : ""}`,
        kind: "datetime",
        datetime: startedAt.toISOString(),
        suffix: commit ? `commit ${commit}` : null,
        origin: "servidor (início do processo; env RAILWAY_GIT_COMMIT_SHA)",
      },
      { label: "Chave Anthropic", value: secretStatus("ANTHROPIC_API_KEY"), origin: "env ANTHROPIC_API_KEY" },
      { label: "Conta", value: cfg.VESTO_USER_ID, origin: envOrigin("AI_SDR_USER_ID"), note: "O SDR só roda nesta conta." },
    ],
  }
}

function buildScopeSection() {
  const vesto = readSource("crmAiSdrVesto.js")
  const maxStreak = numConst(vesto, "MAX_OUTBOUND_WITHOUT_REPLY")
  const blocked = [...cfg.BLOCKED_PHONES]
  return {
    id: "onde_atua",
    title: "Onde atua",
    items: [
      {
        label: "Requisitos para atuar",
        kind: "list",
        value: [
          "SDR ligado (AI_SDR_ENABLED)",
          "Chave Anthropic definida",
          "Conta VESTO OFICIAL",
          "Conversa 1:1 (grupo, broadcast e newsletter ficam de fora)",
        ],
        origin: "código (crmAiSdrVesto.js · isSdrCandidate)",
      },
      phoneItem("Número da instância", cfg.VESTO_INSTANCE_PHONE, envOrigin("AI_SDR_INSTANCE_PHONE")),
      {
        label: "Tag que bloqueia resposta e follow-up",
        value: cfg.HUMAN_TAG,
        origin: "código (crmAiSdrConfig.js · HUMAN_TAG)",
      },
      {
        label: "Telefones bloqueados",
        kind: "phones",
        value: blocked.map(maskPhone),
        reveal: blocked,
        origin: envOrigin("AI_SDR_BLOCKED_PHONES"),
      },
      {
        label: "Tags que desligam o SDR na conversa",
        kind: "list",
        value: [...cfg.AUTO_OFF_TAGS],
        origin: "código (crmAiSdrConfig.js · AUTO_OFF_TAGS)",
      },
      {
        label: "Tags que bloqueiam follow-up / proativo",
        kind: "list",
        value: [...cfg.EXCLUDED_TAGS],
        origin: "código (crmAiSdrConfig.js · EXCLUDED_TAGS)",
      },
      {
        label: "Etapas que bloqueiam follow-up / proativo",
        kind: "list",
        value: [...new Set([...cfg.EXCLUDED_STAGES, ...cfg.PROACTIVE_EXCLUDED_STAGES])],
        origin: "código (crmAiSdrConfig.js · EXCLUDED_STAGES, PROACTIVE_EXCLUDED_STAGES)",
      },
      {
        label: "Outros bloqueios de follow-up",
        kind: "list",
        value: [
          "Contato arquivado",
          "Contato com fluxos parados (flowsStoppedAt)",
          `Lead sem mensagem há mais de ${fmtMs(cfg.PROACTIVE_MAX_LEAD_SILENCE_MS)}`,
        ],
        origin: `código (crmAiSdrVesto.js · shouldSkipSdr) · ${envOrigin("AI_SDR_PROACTIVE_MAX_SILENCE_MS")}`,
      },
      {
        label: "Trava de sequência",
        value: maxStreak != null ? `máx. ${maxStreak} mensagens nossas seguidas sem resposta do lead` : "não foi possível ler do código",
        origin: "código (crmAiSdrVesto.js · MAX_OUTBOUND_WITHOUT_REPLY)",
      },
      {
        label: "Resposta humana manual",
        value: "pausa o SDR nessa conversa por 24 h e descarta rascunhos pendentes",
        origin: "código (crmAiSdrVesto.js · pauseSdrForManualReply)",
      },
      {
        label: "Debounce (junta mensagens picadas)",
        value: `${fmtMs(Number(process.env.AI_SDR_DEBOUNCE_MIN_MS || 15000))} a ${fmtMs(Number(process.env.AI_SDR_DEBOUNCE_MAX_MS || 20000))} (sorteado)`,
        origin: `${envOrigin("AI_SDR_DEBOUNCE_MIN_MS")} · ${envOrigin("AI_SDR_DEBOUNCE_MAX_MS")}`,
      },
      {
        label: "Resposta a lead",
        value:
          cfg.ACTIVE_WINDOW_START === 0 && cfg.ACTIVE_WINDOW_END === 24
            ? "24 horas"
            : hourRange(cfg.ACTIVE_WINDOW_START, cfg.ACTIVE_WINDOW_END),
        origin: `${envOrigin("AI_SDR_ACTIVE_WINDOW_START")} · ${envOrigin("AI_SDR_ACTIVE_WINDOW_END")}`,
      },
      fieldItem("horarios.proativoInicio", { note: "America/Sao_Paulo. Fora da janela, follow-up e mensagem proativa esperam a próxima abertura." }),
      fieldItem("horarios.proativoFim", { note: "Exclusivo: fim 23 = último envio às 22:59." }),
      {
        label: "Conversa considerada ativa",
        value: `lead falou nos últimos ${fmtMs(cfg.ACTIVE_IDLE_MS)}`,
        origin: envOrigin("AI_SDR_ACTIVE_IDLE_MS"),
      },
      {
        label: "Intervalo entre balões",
        value: `${fmtMs(cfg.ACTIVE_TYPING_MIN_MS)} a ${fmtMs(cfg.ACTIVE_TYPING_MAX_MS)}`,
        origin: `${envOrigin("AI_SDR_ACTIVE_TYPING_MIN_MS")} · ${envOrigin("AI_SDR_ACTIVE_TYPING_MAX_MS")}`,
      },
      {
        label: "Pipeline de 1º contato (só simulação)",
        value: `${hourRange(cfg.PIPELINE_WINDOW_START, cfg.PIPELINE_WINDOW_END)} · máx. ${cfg.PIPELINE_MAX_PER_DAY}/dia · intervalo ${fmtMs(cfg.PIPELINE_GAP_MS)}`,
        origin: "env AI_SDR_PIPELINE_* (usado só no dry-run do pipeline)",
      },
    ],
  }
}

function buildBrainSection(knowledge) {
  const anth = require("./crmAiAnthropic")
  const vesto = readSource("crmAiSdrVesto.js")
  const revenue = readSource("crmAiSdrRevenue.js")
  const manualRaul = readSource("crmAiSdrEnviarProRaul.js")
  const { buildSdrTools } = require("./crmAiSdrTools")
  const fuHint = extractTemplate(vesto, "const fuHint = followUpTouch")
  const kbRangesLine = String(knowledge || "")
    .split("\n")
    .find((l) => /faixas\s+"/i.test(l))
  const tools = buildSdrTools().map((t) => `${t.function.name} — ${t.function.description}`)
  const missing = "Não foi possível ler este texto do código-fonte."
  return {
    id: "cerebro",
    title: "Cérebro",
    items: [
      { label: "Modelo principal", value: anth.PRIMARY_MODEL, origin: envOrigin("AI_SDR_MODEL", "crmAiAnthropic.js") },
      {
        label: "Modelo reserva",
        value: `${anth.FALLBACK_MODEL} (entra se o principal der 404, 529 ou sobrecarga; também faz a extração de faturamento e o pacote manual do Raul)`,
        origin: envOrigin("AI_SDR_FALLBACK_MODEL", "crmAiAnthropic.js"),
      },
      {
        label: "Temperatura",
        value: "não é enviada (vale o padrão da API). O controle é por esforço de raciocínio.",
        origin: "código (crmAiAnthropic.js · callAnthropicMessages)",
      },
      {
        label: "Esforço e limite de tokens",
        value: "resposta: esforço médio, 1500 tokens · follow-up: esforço baixo, 500 tokens",
        origin: "código (crmAiSdrVesto.js · composeSdrReply)",
        mirror: "modelo_chamada",
      },
      {
        label: "Tempo máximo por chamada",
        value: fmtMs(Number(process.env.AI_SDR_TIMEOUT_MS || 90000)),
        origin: envOrigin("AI_SDR_TIMEOUT_MS", "crmAiAnthropic.js"),
      },
      {
        label: "Contexto enviado",
        value: `últimas ${numConst(vesto, "CONTEXT_LIMIT") ?? "?"} mensagens da conversa · até 4 áudios transcritos · até ${numConst(vesto, "MAX_TOOL_ROUNDS") ?? "?"} rodadas de ferramentas`,
        origin: "código (crmAiSdrVesto.js · CONTEXT_LIMIT, MAX_TOOL_ROUNDS)",
      },
      fieldItem("prompt.instrucoes", {
        note: "Os campos {{...}} são preenchidos a cada resposta: preço/proposta, etapa, tags, ficha do lead, faturamento e horários já oferecidos.",
      }),
      fieldItem("prompt.conhecimento", {
        note: "{{tabelaPreco}} e {{notaTier2}} são gerados pelos campos de preço (seção Qualificação e preço).",
      }),
      fieldItem("prompt.faturamentoInformado", {
        note: "{{valor}} = faturamento salvo · {{faixa}} = faixa dita · {{trecho}} = fala do lead · {{corteDownsell}}. Com o tier 2 ligado, a linha PROPOSTA vem logo abaixo.",
      }),
      fieldItem("prompt.faturamentoNaoInformado", {
        note: "Contém as faixas da pergunta de faturamento — versão do PROMPT.",
      }),
      {
        label: "Faixas da pergunta de faturamento — versão da BASE DE CONHECIMENTO",
        value: kbRangesLine ? kbRangesLine.trim() : "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Qualificação) — editável no bloco 2",
        note: "As duas versões são mantidas como estão: o modelo recebe as duas.",
      },
      {
        label: "Instrução extra em follow-up",
        kind: "long",
        copy: true,
        value: fuHint || missing,
        origin: "código (crmAiSdrVesto.js · fuHint)",
      },
      {
        label: "System prompt — extração de faturamento",
        kind: "long",
        copy: true,
        value: extractTemplate(revenue, "const SYSTEM = ") || missing,
        origin: "código (crmAiSdrRevenue.js · SYSTEM)",
      },
      {
        label: "System prompt — pacote manual do Raul (ENVIAR PRO RAUL)",
        kind: "long",
        copy: true,
        value: extractTemplate(manualRaul, "text: `Você monta o briefing do Raul") || missing,
        origin: "código (crmAiSdrEnviarProRaul.js · buildManualRaulPackage)",
      },
      {
        label: `Ferramentas do modelo (${tools.length})`,
        kind: "list",
        value: tools,
        origin: "código (crmAiSdrTools.js · TOOL_DEFS)",
        note: "Follow-up roda sem ferramentas.",
      },
    ],
  }
}

function buildMessagesSection(knowledge) {
  const op = require("./crmAiSdrOpening")
  const opening = readSource("crmAiSdrOpening.js")
  const quick = extractTemplate(opening, "balloons.unshift(")
  return {
    id: "mensagens",
    title: "Mensagens",
    items: [
      fieldItem("mensagens.msg01"),
      fieldItem("mensagens.msg02"),
      fieldItem("mensagens.respostaPergunta", {
        note: "Vai antes da msg 01. Detecta “?” ou termos como preço, valor, quanto custa, como funciona.",
      }),
      fieldItem("mensagens.reforcoComNome", { note: "Enviado uma vez só, quando o lead responde sem o @." }),
      fieldItem("mensagens.reforcoSemNome"),
      fieldItem("mensagens.msg03", {
        note: "Quando há dados do perfil, vem precedida de “Olhei o @perfil (seguidores · bio · último post) 🙂”.",
      }),
      fieldItem("mensagens.pergunta1"),
      {
        label: "Regra da abertura",
        value: "Lead que já tem alguma mensagem nossa no histórico nunca recebe as msgs 01/02 de novo.",
        origin: "código (crmAiSdrOpening.js · buildOpeningReply)",
      },
      {
        label: "Tom",
        kind: "long",
        value: mdSection(knowledge, "Tom") || "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Tom)",
      },
      {
        label: "Pedido de ligação e confirmação",
        kind: "long",
        copy: true,
        value: mdSection(knowledge, "Qualificado") || "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Qualificado → ligação)",
        note: "Texto orientado ao modelo: ele escreve a mensagem seguindo este roteiro.",
      },
      {
        label: "Encerramento",
        value:
          "No toque 7 do follow-up, se o lead NÃO for quente: mensagem de encerramento escrita pelo modelo, tags SEM RESPOSTA SDR e MOTIVO: SUMIU, etapa Recuperar.",
        origin: "código (crmAiSdrVesto.js · materializeSdrDelivery)",
        mirror: "modelo_chamada",
      },
      {
        label: "Textos de reserva (quando o modelo devolve vazio)",
        kind: "list",
        value: ["“Fechado! Call agendada pra {dia e hora} 🙂”", "“Consegue {horário 1} ou {horário 2}?”"],
        origin: "código (crmAiSdrVesto.js · composeSdrReply)",
      },
    ],
  }
}

function buildQualificationSection(knowledge) {
  const visionSrc = readSource("leadImageVision.js")
  const pricing = settingsMod.pricing()
  return {
    id: "qualificacao_preco",
    title: "Qualificação e preço",
    items: [
      {
        label: "Ordem e roteiro da qualificação",
        kind: "long",
        value: mdSection(knowledge, "Qualificação") || "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Qualificação)",
      },
      {
        label: "Leitura do perfil do Instagram",
        value: "Quando o lead manda o @, o perfil é avaliado, o @ é salvo no contato (customFields.instagram) e a msg 03 cita dados reais do perfil.",
        origin: "código (crmAiSdrVesto.js · composeSdrReply → mcpInstagramEval.js)",
      },
      {
        label: "Print de Instagram (visão)",
        value: `As 3 imagens mais recentes do lead são analisadas. Modelo ${process.env.OPENAI_VISION_MODEL || "gpt-4o-mini"} (OpenAI) · limite ${numConst(visionSrc, "MAX_PER_DAY") ?? "?"}/dia · até ${fmtBytes(numConst(visionSrc, "MAX_BYTES"))} por imagem.`,
        origin: `código (leadImageVision.js) · ${envOrigin("OPENAI_VISION_MODEL", "leadImageVision.js")}`,
      },
      {
        label: "Prompt da visão",
        kind: "long",
        copy: true,
        value: extractTemplate(visionSrc, "const prompt = ") || "Não foi possível ler este texto do código-fonte.",
        origin: "código (leadImageVision.js · callVision)",
      },
      { label: "Chave OpenAI (visão e transcrição de áudio)", value: secretStatus("OPENAI_API_KEY"), origin: "env OPENAI_API_KEY" },
      {
        label: "Instagram forte",
        value: `a partir de ${cfg.IG_STRONG_FOLLOWERS.toLocaleString("pt-BR")} seguidores (com sinais de fábrica/atacado; ver base de conhecimento)`,
        origin: envOrigin("AI_SDR_IG_STRONG_FOLLOWERS"),
      },
      {
        label: "Extração de faturamento",
        value:
          "Feita pelo modelo reserva, só com as falas do lead. O valor precisa aparecer literalmente no trecho citado; faixa vira o menor valor. Grava em customFields.faturamento_mensal / _faixa / _fonte.",
        origin: "código (crmAiSdrRevenue.js) · banco (CrmContact.customFields)",
      },
      {
        label: "Regra de proposta em vigor",
        kind: "long",
        value: [
          `< ${pricing.cutLabel}/mês → downsell consultoria (manual: alerta ao Leo + ATENDIMENTO HUMANO + SDR para)`,
          pricing.tier2On
            ? `${pricing.cutLabel} até R$ ${(pricing.tier2 - 1).toLocaleString("pt-BR")} → ${pricing.plan1}`
            : `≥ ${pricing.cutLabel} → ${pricing.plan1}`,
          pricing.tier2On ? `≥ ${settingsMod.moneyShort(pricing.tier2)} → ${pricing.plan2}` : "Tier 2 desligado (corte vazio).",
          "Faixa de faturamento (ex.: “40 a 60 mil”) → vale o menor valor.",
          pricing.tier2On ? "Sem faturamento informado → sinais alternativos, nunca a proposta do tier 2." : null,
          "Achou caro / foge da realidade → downsell (manual).",
        ]
          .filter(Boolean)
          .join("\n"),
        origin: "gerada a partir dos campos abaixo",
        badge: pricing.tier2On ? "success" : null,
      },
      fieldItem("preco.corteDownsell"),
      fieldItem("preco.corteTier2"),
      fieldItem("preco.plano1Preco"),
      fieldItem("preco.plano1Verba"),
      fieldItem("preco.plano2Preco"),
      fieldItem("preco.plano2Verba"),
      {
        label: "Tabela de decisão",
        kind: "long",
        value: mdSection(knowledge, "Decisão") || "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Decisão)",
      },
      {
        label: "Downsell (abaixo do corte ou achou caro)",
        kind: "long",
        value: mdSection(knowledge, "Downsell") || "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Downsell) · código (crmAiSdrTools.js · interesse_consultoria)",
        note: "A ferramenta interesse_consultoria avisa o Leo, aplica ATENDIMENTO HUMANO, move para Consultoria (downsell) e para o SDR.",
        mirror: "tools_mensagens",
      },
      {
        label: "VIP",
        value: `a partir de R$ ${cfg.VIP_REVENUE.toLocaleString("pt-BR")}/mês: só marca o alerta como VIP, o atendimento segue normal`,
        origin: envOrigin("AI_SDR_VIP_REVENUE"),
      },
    ],
  }
}

function fmtBytes(n) {
  if (!Number.isFinite(Number(n))) return "?"
  return `${Math.round(Number(n) / (1024 * 1024))} MB`
}

function buildRaulSection() {
  const { formatRaulPackage } = require("./crmAiSdrRaul")
  const sample = (mode, urgenciaAmanha = false) =>
    formatRaulPackage({
      mode,
      urgenciaAmanha,
      leadName: "{nome do lead}",
      company: "{empresa}",
      phone: "",
      instagram: "",
      conversationId: "",
      operationLines: ["{resumo da operação}"],
      revenueLine: "{faturamento, com o trecho dito pelo lead}",
      trafficLine: "{tráfego}",
      teamLine: "{equipe}",
      igLines: ["{resumo do Instagram}"],
      quotePain: "{fala do lead}",
      quotePrice: "{reação ao preço}",
      freeSlots: ["{horário 1}", "{horário 2}"],
      scriptText: "{script personalizado escrito pelo modelo}",
    })
  return {
    id: "raul",
    title: "Passagem pro Raul",
    items: [
      fieldItem("raul.telefone"),
      {
        label: "Trava de envio",
        value: "O pacote automático só sai se a última fala do lead confirmar a ligação.",
        origin: "código (crmAiSdrTools.js · enviar_pacote_raul)",
        mirror: "tools_mensagens",
      },
      {
        label: "Horário de ligação do Raul",
        value: `seg–sex ${hourRange(S()["horarios.raulSemanaInicio"], S()["horarios.raulSemanaFim"])} · sáb ${hourRange(S()["horarios.raulSabInicio"], S()["horarios.raulSabFim"])} · domingo não. Fora disso o cabeçalho vira “LIGAR AMANHÃ CEDO”.`,
        origin: "campos abaixo",
        note: "A env RAUL_CALL_HOURS não é usada.",
      },
      fieldItem("horarios.raulSemanaInicio"),
      fieldItem("horarios.raulSemanaFim"),
      fieldItem("horarios.raulSabInicio"),
      fieldItem("horarios.raulSabFim"),
      {
        label: "Modelo do pacote — lead confirmou (automático)",
        kind: "long",
        copy: true,
        value: sample("confirmado"),
        origin: "código (crmAiSdrRaul.js · formatRaulPackage)",
      },
      {
        label: "Modelo do pacote — manual (lead não confirmou)",
        kind: "long",
        copy: true,
        value: sample("manual_sem_confirmacao"),
        origin: "código (crmAiSdrRaul.js · formatRaulPackage)",
      },
      {
        label: "Tag PASSADO PRO RAUL (automática)",
        value: "Aplicada pelo SDR ao enviar o pacote confirmado. Move para a etapa Agendando.",
        origin: "código (crmAiSdrRaul.js · sendRaulPackage)",
      },
      {
        label: `Tag ${cfg.ENVIAR_PRO_RAUL_TAG_NAME} (manual)`,
        value:
          "Aplicada só pelo Leo. Monta o pacote manual, envia ao Raul, não avisa o lead, não aplica PASSADO PRO RAUL, move para Agendando. Só reenvia se a tag for removida e reaplicada.",
        origin: `código (crmAiSdrEnviarProRaul.js) · ${envOrigin("AI_SDR_ENVIAR_PRO_RAUL_TAG_ID")}`,
      },
      {
        label: "Comandos de resposta do Raul",
        kind: "list",
        value: [
          "AGENDADO + dia/hora → etapa Agendado, cria o evento com Meet e manda o link ao lead (“Fechado, …! Link do Meet: …”)",
          "RETORNAR + quando → só registra nota no contato",
          "NÃO ATENDEU → lead recebe “Tentamos te ligar agora e não te alcançamos 🙂 Qual o melhor horário pra gente conectar — …” com 2 horários",
          "PERDIDO + motivo → etapa “Não agora” (motivo cita preço, momento, agência ou pesquisa) ou DESCARTE, mais tag MOTIVO",
          "Mais de um lead em aberto e sem nome → pergunta “Qual lead? Responde ex.: AGENDADO Patrícia terça 10h30”",
        ],
        origin: "código (crmAiSdrRaul.js · parseRaulReply, handleRaulInbound)",
        mirror: "raul_respostas",
      },
    ],
  }
}

function buildAgendaSection(knowledge, google) {
  const cal = require("./crmAiGoogleCalendar")
  const calSrc = readSource("crmAiGoogleCalendar.js")
  const envCreds =
    envSet("GOOGLE_CALENDAR_CLIENT_ID") && envSet("GOOGLE_CALENDAR_CLIENT_SECRET") && envSet("GOOGLE_CALENDAR_REFRESH_TOKEN")
  let conn
  if (google?.connected) {
    conn = `conectado ✓ pelo painel${google.last4 ? ` (token termina em ${google.last4})` : ""}${google.accountEmail ? ` · ${google.accountEmail}` : ""}`
  } else if (envCreds) {
    conn = "conectado ✓ por credenciais de ambiente"
  } else {
    conn = "não conectado (agenda em modo manual)"
  }
  return {
    id: "agenda",
    title: "Agenda",
    items: [
      {
        label: "Conexão com o Google Agenda",
        value: conn,
        badge: google?.connected || envCreds ? "success" : "warning",
        origin: "banco (OrganizationGoogleCalendar) · env GOOGLE_CALENDAR_*",
        note: "Indica credencial configurada. A validade do token só é confirmada quando o SDR consulta a agenda.",
      },
      {
        label: "Credenciais de ambiente",
        kind: "list",
        value: [
          `GOOGLE_CALENDAR_CLIENT_ID: ${secretStatus("GOOGLE_CALENDAR_CLIENT_ID")}`,
          `GOOGLE_CALENDAR_CLIENT_SECRET: ${secretStatus("GOOGLE_CALENDAR_CLIENT_SECRET")}`,
          `GOOGLE_CALENDAR_REFRESH_TOKEN: ${secretStatus("GOOGLE_CALENDAR_REFRESH_TOKEN")}`,
        ],
        origin: "env GOOGLE_CALENDAR_*",
      },
      {
        label: "Calendário",
        value: google?.connected ? google.calendarId || "primary" : process.env.GOOGLE_CALENDAR_ID || "primary",
        origin: google?.connected ? "banco (OrganizationGoogleCalendar.calendarId)" : envOrigin("GOOGLE_CALENDAR_ID", "crmAiGoogleCalendar.js"),
      },
      {
        label: "Horário aberto",
        value: `seg–sex ${hourRange(S()["horarios.agendaSemanaAbre"], S()["horarios.agendaSemanaFecha"])} · sáb ${hourRange(S()["horarios.agendaSabAbre"], S()["horarios.agendaSabFecha"])} · domingo fechado (America/Sao_Paulo)`,
        origin: "campos abaixo",
      },
      {
        label: "Preferência (oferecida primeiro)",
        value: `seg–sex ${hourRange(S()["horarios.agendaSemanaPrefAbre"], S()["horarios.agendaSemanaPrefFecha"])} · sáb ${hourRange(S()["horarios.agendaSabPrefAbre"], S()["horarios.agendaSabPrefFecha"])} · em dias diferentes quando possível`,
        origin: "campos abaixo",
        note: "O texto do prompt (“seg–sex 08–20, sáb 08–12”) não muda sozinho: ajuste também o bloco 1 se mudar a agenda.",
      },
      fieldItem("horarios.agendaSemanaAbre"),
      fieldItem("horarios.agendaSemanaFecha"),
      fieldItem("horarios.agendaSemanaPrefAbre"),
      fieldItem("horarios.agendaSemanaPrefFecha"),
      fieldItem("horarios.agendaSabAbre"),
      fieldItem("horarios.agendaSabFecha"),
      fieldItem("horarios.agendaSabPrefAbre"),
      fieldItem("horarios.agendaSabPrefFecha"),
      {
        label: "Slots",
        value: `${cal.SLOT_MINUTES} min · 2 horários por oferta · próximos 3 dias úteis · 1 h de antecedência mínima · reserva provisória de ${fmtMs(numConst(calSrc, "HOLD_MS"))}`,
        origin: "código (crmAiGoogleCalendar.js · SLOT_MINUTES, HOLD_MS, buildCandidates)",
        mirror: "agenda_janela",
      },
      {
        label: "Horário pedido fora da agenda",
        value:
          "O SDR não confirma: diz “deixa eu confirmar esse horário e já te retorno” e o Leo recebe “🗓️ {lead} pediu call {quando}, fora da agenda. Responde *OK* ou *NÃO*”. OK cria o evento; NÃO oferece 2 horários livres.",
        origin: "código (crmAiSdrLeo.js · requestOutOfHoursConfirm, handleLeoInbound)",
        mirror: "leo_fora_agenda",
      },
      phoneItem("Número do Leo (alertas)", cfg.LEO_ALERT_PHONE, `${envOrigin("AI_SDR_LEO_PHONE")} · env LEAD_ALERT_TO ${envSet("LEAD_ALERT_TO") ? "definida" : "não definida"}`),
      {
        label: "Regras da agenda passadas ao modelo",
        kind: "long",
        value: mdSection(knowledge, "Agenda do Leo") || "—",
        origin: "arquivo (backend/config/sdr-vesto.md · Agenda do Leo)",
      },
    ],
  }
}

function buildFollowUpSection(knowledge) {
  const sched = settingsMod.fuSchedule()
  const angles = settingsMod.fuAngles()
  const hotCfg = settingsMod.hotCadence()
  const fu1 = `${fmtMs(S()["cadencia.fu1MinMinutos"] * 60_000)} a ${fmtMs(S()["cadencia.fu1MaxMinutos"] * 60_000)}`
  const timeline = sched.map((row) => ({
    touch: row.touch,
    after: row.touch === 1 ? fu1 : fmtMs(row.delayMs),
    angle: angles[row.touch] || "",
    hot: false,
  }))
  // Mesma conta de scheduleFollowUpCadence (fromTouch = 1).
  {
    let touch = 8
    let cursor = sched[sched.length - 1].delayMs
    while (cursor < hotCfg.spanMs) {
      cursor += hotCfg.intervalMs
      timeline.push({ touch, after: fmtMs(cursor), angle: angles.hot, hot: true })
      touch += 1
    }
    for (let w = 0; w < hotCfg.weeklyCount; w += 1) {
      cursor += hotCfg.weeklyMs
      timeline.push({ touch, after: fmtMs(cursor), angle: angles.hot, hot: true })
      touch += 1
    }
  }
  return {
    id: "follow_up",
    title: "Follow-up",
    items: [
      {
        label: "Cadência",
        kind: "timeline",
        value: timeline,
        origin: "campos abaixo (toques, ângulos e lead quente)",
        note: "Tempos contados a partir da última resposta nossa ao lead, ajustados para a janela proativa. Toques marcados como “quente” só existem para lead quente.",
      },
      {
        label: "Cancelamento",
        value: "Lead respondeu → todos os follow-ups pendentes da conversa são cancelados na hora.",
        origin: "código (crmAiSdrVesto.js · maybeReplyWithSdr)",
      },
      {
        label: "Lead quente",
        kind: "list",
        value: [
          "Etapa Qualificado ou Agendando",
          `Faturamento salvo a partir de R$ ${S()["preco.corteDownsell"].toLocaleString("pt-BR")}/mês (corte do downsell)`,
          `Instagram com ${cfg.IG_STRONG_FOLLOWERS.toLocaleString("pt-BR")} seguidores ou mais`,
          "Já viu o preço ou o pedido de ligação (nas nossas mensagens ou nas notas)",
        ],
        origin: "código (crmAiSdrFollowUp.js · isHotLead)",
        mirror: "lead_quente",
      },
      {
        label: "Lead quente no toque 7",
        value: "Não recebe encerramento: o toque 7 vira mais um ângulo e a cadência continua pelos toques “quente”.",
        origin: "código (crmAiSdrFollowUp.js · scheduleFollowUpCadence)",
      },
      {
        label: "Alerta “🔥 Lead quente parado”",
        value:
          "Enviado ao Leo após 2 follow-ups seguidos sem resposta depois de o lead ter visto o preço ou o pedido de ligação. No máximo 1 alerta a cada 7 dias por contato. Texto: “🔥 Lead quente parado — sugiro ENVIAR PRO RAUL: {nome} · {motivo} · {link}”.",
        origin: "código (crmAiSdrFollowUp.js · maybeAlertHotLeadStalled)",
        mirror: "lead_quente",
      },
      {
        label: "Regra passada ao modelo",
        kind: "long",
        value: mdSection(knowledge, "Follow-up") || "—",
        origin: "base de conhecimento (bloco 2) · Follow-up",
      },
      fieldItem("cadencia.fu1MinMinutos"),
      fieldItem("cadencia.fu1MaxMinutos"),
      ...[2, 3, 4, 5, 6, 7].map((t) => fieldItem(`cadencia.toque${t}Horas`, { note: t === 2 ? "Contado a partir da última mensagem nossa." : undefined })),
      ...[1, 2, 3, 4, 5, 6, 7].map((t) => fieldItem(`cadencia.angulo${t}`)),
      fieldItem("cadencia.anguloQuente"),
      fieldItem("cadencia.quenteIntervaloHoras"),
      fieldItem("cadencia.quenteDuracaoDias"),
      fieldItem("cadencia.quenteSemanalDias"),
      fieldItem("cadencia.quenteSemanalQtd"),
    ],
  }
}

async function buildFlowsSection(prisma, userId) {
  let rows = null
  let error = null
  try {
    const flows = await prisma.crmFlow.findMany({
      where: { userId },
      select: { id: true, name: true, enabled: true, deletedAt: true },
    })
    rows = cfg.SDR_ACTIVE_SUPPRESS_FLOWS.map((target) => {
      const hits = flows.filter((f) => !f.deletedAt && cfg.flowNameInList(f.name, [target]))
      return {
        target,
        found: hits.map((f) => ({ name: f.name, enabled: Boolean(f.enabled) })),
      }
    })
  } catch (err) {
    error = String(err?.message || err).slice(0, 200)
  }
  return {
    id: "fluxos",
    title: "Fluxos suprimidos",
    items: [
      {
        label: "Fluxos antigos silenciados onde o SDR está ativo",
        kind: "flows",
        value: rows || cfg.SDR_ACTIVE_SUPPRESS_FLOWS.map((target) => ({ target, found: null })),
        origin: "código (crmAiSdrConfig.js · SDR_ACTIVE_SUPPRESS_FLOWS) · banco (CrmFlow)",
        note: "O nome casa por “contém”. “Ativo” aqui é o interruptor do fluxo no CRM: mesmo ativo, ele é pulado nas conversas em que o SDR atua.",
        error,
      },
      {
        label: "Quando o fluxo antigo continua rodando",
        kind: "list",
        value: [
          "Grupo ou broadcast",
          "Contato com ATENDIMENTO HUMANO ou outra tag excluída",
          "Telefone bloqueado",
          "Conversa em draft explícito ou com o SDR desligado",
        ],
        origin: "código (crmAiSdrConfig.js · shouldSuppressFlowForSdr)",
      },
      {
        label: "Fluxos pausados na virada total",
        kind: "list",
        value: cfg.FLOWS_TO_PAUSE_ON_AUTO,
        origin: "código (crmAiSdrConfig.js · FLOWS_TO_PAUSE_ON_AUTO; crmAiSdrFlows.js)",
        note: "Só são pausados se a virada total for executada. A virada parcial não pausa nada.",
      },
    ],
  }
}

async function buildActivity(prisma, userId) {
  const out = {
    lastActivityAt: null,
    conversations: { withState: null, active: null, paused: null, disabled: null, recent: [] },
    followUps: { pending: null, next: [] },
    events: [],
    errors: [],
    abVariants: [],
    loadErrors: [],
  }
  const now = new Date()
  const guard = async (label, fn) => {
    try {
      await fn()
    } catch (err) {
      out.loadErrors.push(`${label}: ${String(err?.message || err).slice(0, 160)}`)
    }
  }
  const names = new Map()
  const loadNames = async (ids) => {
    const need = [...new Set(ids.filter((id) => id && id !== "system" && !names.has(id)))]
    if (!need.length) return
    const rows = await prisma.crmConversation.findMany({
      where: { id: { in: need }, userId },
      select: { id: true, contact: { select: { name: true } } },
    })
    for (const r of rows) names.set(r.id, r.contact?.name || "Lead")
  }
  const nameOf = (id) => names.get(id) || (id === "system" ? "sistema" : "—")

  await guard("estado das conversas", async () => {
    const globalAuto = cfg.getSdrMode() === "auto"
    const notPaused = { OR: [{ pausedUntil: null }, { pausedUntil: { lte: now } }] }
    // Mesmo critério de resolveEffectiveSdrMode: em auto global só sai quem está em draft explícito.
    const modeCond = globalAuto
      ? { OR: [{ modeOverride: null }, { modeOverride: { not: "draft" } }, { autoContinueUntil: { gt: now } }] }
      : { OR: [{ modeOverride: "auto" }, { autoContinueUntil: { gt: now } }] }
    const activeWhere = { userId, enabled: true, AND: [notPaused, modeCond] }
    const [withState, active, paused, disabled, recent] = await Promise.all([
      prisma.crmAiSdrState.count({ where: { userId } }),
      prisma.crmAiSdrState.count({ where: activeWhere }),
      prisma.crmAiSdrState.count({ where: { userId, pausedUntil: { gt: now } } }),
      prisma.crmAiSdrState.count({ where: { userId, enabled: false } }),
      prisma.crmAiSdrState.findMany({
        where: activeWhere,
        orderBy: { updatedAt: "desc" },
        take: 20,
        select: { conversationId: true, modeOverride: true, updatedAt: true, calendarEventId: true },
      }),
    ])
    await loadNames(recent.map((r) => r.conversationId))
    out.conversations = {
      withState,
      active,
      paused,
      disabled,
      recent: recent.map((r) => ({
        conversationId: r.conversationId,
        name: nameOf(r.conversationId),
        mode: r.modeOverride || `global (${cfg.getSdrMode()})`,
        hasEvent: Boolean(r.calendarEventId),
        updatedAt: r.updatedAt,
      })),
    }
  })

  await guard("follow-ups agendados", async () => {
    const where = { userId, kind: cfg.KIND_FU, status: "pending" }
    const [pending, next] = await Promise.all([
      prisma.crmDelivery.count({ where }),
      prisma.crmDelivery.findMany({
        where,
        orderBy: { scheduledAt: "asc" },
        take: 20,
        select: { conversationId: true, scheduledAt: true, actionPayload: true, sourceId: true },
      }),
    ])
    await loadNames(next.map((r) => r.conversationId))
    out.followUps = {
      pending,
      next: next.map((r) => ({
        conversationId: r.conversationId,
        name: nameOf(r.conversationId),
        scheduledAt: r.scheduledAt,
        touch: Number(r.actionPayload?.touch || String(r.sourceId || "").match(/fu(\d+)/i)?.[1] || 0) || null,
        hot: Boolean(r.actionPayload?.hot),
      })),
    }
  })

  await guard("eventos", async () => {
    const rows = await prisma.crmAiSdrEvent.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { conversationId: true, type: true, payload: true, model: true, createdAt: true },
    })
    await loadNames(rows.map((r) => r.conversationId))
    out.lastActivityAt = rows[0]?.createdAt || null
    out.events = rows.map((r) => ({
      at: r.createdAt,
      type: r.type,
      conversationId: r.conversationId,
      name: nameOf(r.conversationId),
      model: r.model || null,
      detail: summarizeEventPayload(r.payload),
    }))
  })

  await guard("erros", async () => {
    const [evs, dels] = await Promise.all([
      prisma.crmAiSdrEvent.findMany({
        where: { userId, type: { in: ["send_blocked", "sdr_fallback_text"] } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { conversationId: true, type: true, payload: true, createdAt: true },
      }),
      prisma.crmDelivery.findMany({
        where: {
          userId,
          kind: { in: [cfg.KIND, cfg.KIND_FU] },
          OR: [{ status: "failed" }, { error: "compose_error" }],
        },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { conversationId: true, kind: true, status: true, error: true, createdAt: true },
      }),
    ])
    await loadNames([...evs, ...dels].map((r) => r.conversationId))
    const merged = [
      ...evs.map((r) => ({
        at: r.createdAt,
        type: r.type,
        conversationId: r.conversationId,
        name: nameOf(r.conversationId),
        detail: summarizeEventPayload(r.payload),
      })),
      ...dels.map((r) => ({
        at: r.createdAt,
        type: r.kind === cfg.KIND_FU ? "follow_up_falhou" : "resposta_falhou",
        conversationId: r.conversationId,
        name: nameOf(r.conversationId),
        detail: `${r.status}${r.error ? ` · ${String(r.error).slice(0, 160)}` : ""}`,
      })),
    ]
    merged.sort((a, b) => new Date(b.at) - new Date(a.at))
    out.errors = merged.slice(0, 20)
  })

  await guard("variantes A/B", async () => {
    const rows = await prisma.crmAiSdrAbStat.findMany({ orderBy: [{ situationKey: "asc" }, { variant: "asc" }] })
    out.abVariants = rows.map((r) => ({
      key: r.situationKey,
      variant: r.variant,
      text: r.text || null,
      shown: r.shown,
      conversions: r.conversions,
    }))
  })

  return out
}

/**
 * Monta o painel completo. Só leitura.
 * @param {object} prisma
 * @param {{ userId?: string, organizationId?: string }} [opts]
 */
async function buildSdrPanel(prisma, { userId = cfg.VESTO_USER_ID, organizationId = cfg.VESTO_ORG_ID } = {}) {
  await settingsMod.ensureFresh(prisma)
  let knowledge = ""
  try {
    knowledge = settingsMod.knowledgeText().replace(/\r\n/g, "\n")
  } catch {
    knowledge = ""
  }

  let google = null
  try {
    const { publicCalendarStatus } = require("./crmAiGoogleOAuth")
    const st = await publicCalendarStatus(prisma, organizationId)
    google = {
      connected: Boolean(st?.connected),
      accountEmail: st?.accountEmail || null,
      last4: st?.last4 || null,
      connectedAt: st?.connectedAt || null,
      calendarId: st?.calendarId || null,
    }
  } catch {
    google = null
  }

  const activity = await buildActivity(prisma, userId)
  const status = buildStatusSection()
  status.items.splice(4, 0, {
    label: "Última atividade",
    kind: "datetime",
    datetime: activity.lastActivityAt ? new Date(activity.lastActivityAt).toISOString() : null,
    value: activity.lastActivityAt ? new Date(activity.lastActivityAt).toISOString() : "sem eventos registrados",
    origin: "banco (CrmAiSdrEvent)",
  })

  const sections = [
    status,
    buildScopeSection(),
    buildBrainSection(knowledge),
    buildMessagesSection(knowledge),
    buildQualificationSection(knowledge),
    buildRaulSection(),
    buildAgendaSection(knowledge, google),
    buildFollowUpSection(knowledge),
    await buildFlowsSection(prisma, userId),
  ]

  const abItem = {
    label: "Variantes A/B da abertura",
    kind: "list",
    value: activity.abVariants.length
      ? activity.abVariants.map(
          (v) => `${v.key} · ${v.variant}: ${v.text ? `“${v.text}”` : "sem texto (padrão da base)"} — exibida ${v.shown}×, ${v.conversions} conversões`,
        )
      : ["Nenhuma variante cadastrada: o modelo recebe “padrão da base”."],
    origin: "banco (CrmAiSdrAbStat)",
  }
  sections[2].items.push(abItem)

  return {
    name: "SDR Vesto v2",
    kind: "system",
    readOnly: false,
    config: {
      version: settingsMod.currentVersion(),
      changedFields: Object.keys(settingsMod.currentOverrides()).length,
      killSwitch: "AI_SDR_ENABLED e AI_SDR_MODE continuam só no Railway.",
    },
    generatedAt: new Date().toISOString(),
    enabled: cfg.isSdrGloballyEnabled(),
    mode: cfg.getSdrMode(),
    staleSummaries: checkMirrors(),
    sections,
    activity: {
      lastActivityAt: activity.lastActivityAt,
      conversations: activity.conversations,
      followUps: activity.followUps,
      events: activity.events,
      errors: activity.errors,
      loadErrors: activity.loadErrors,
    },
  }
}

/** Atalho: configuração em vigor. */
function S() {
  return settingsMod.get()
}

module.exports = {
  buildSdrPanel,
  extractTemplate,
  numConst,
  mdSection,
  maskPhone,
  checkMirrors,
  summarizeEventPayload,
  MIRRORS,
}

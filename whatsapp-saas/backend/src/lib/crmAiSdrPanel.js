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
  if (def.type === "bool") return v ? "ligado" : "desligado"
  if (v == null || v === "") return def.type === "moneyOrEmpty" ? "desligado (vazio)" : "—"
  if (def.type === "enum") return (settingsMod.enumOptions(def).find((o) => o.value === v) || {}).label || String(v)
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
  const inactive = settingsMod.inactiveFields().find((f) => f.key === key)
  if (inactive) base.inactive = inactive.reason
  if (def.type === "enum") base.edit.options = settingsMod.enumOptions(def)
  if (def.type === "phone") return { ...base, kind: "phone", value: maskPhone(current), reveal: String(current || "") }
  if (def.type === "phones") {
    const list = Array.isArray(current) ? current : []
    return { ...base, kind: "phones", value: list.map(maskPhone), reveal: list }
  }
  if (def.type === "list") return { ...base, kind: "list", value: Array.isArray(current) ? current : [] }
  if (def.type === "touches") {
    return {
      ...base,
      kind: "timeline",
      value: (current || []).map((t, i) => ({ touch: i + 1, after: fmtMs(t.horas * 3600_000), angle: `${t.angulo}${t.ativo === false ? " (desligado)" : ""}`, hot: false })),
    }
  }
  if (def.type === "rules") {
    const rules = Array.isArray(current) ? current : []
    return {
      ...base,
      kind: "list",
      value: rules.length ? rules.map((r) => `${r.nome}${r.ativo ? "" : " (desligada)"}: ${r.descricao}`) : ["Nenhuma regra: valem só as passagens de sempre do SDR."],
    }
  }
  if (def.type === "offers") {
    const estado = { desligada: "desligada", teste: "só testes", ligada: "ligada" }
    const list = Array.isArray(current) ? current : []
    return {
      ...base,
      kind: "list",
      value: list.length ? list.map((o) => `${o.nome} (${estado[o.estado]}): ${o.etapas.length} etapa(s)${o.preco ? `, ${require("./offers").dinheiro(o.preco)}` : ""}`) : ["Nenhuma oferta com roteiro: vale o texto de consultoria de sempre."],
    }
  }
  if (def.type === "campaigns") {
    const list = Array.isArray(current) ? current : []
    return {
      ...base,
      kind: "list",
      value: list.length ? list.map((c) => `${c.nome} (${c.ativo ? "ligada" : "desligada"}): “${c.frases.join("” ou “")}”${c.video ? ", com vídeo" : ", sem vídeo"}`) : ["Nenhuma campanha: todo lead recebe a abertura de sempre."],
    }
  }
  if (def.type === "long") return { kind: "long", copy: true, ...base, value: String(current ?? "") }
  return { ...base, value: fmtFieldValue(def, current) }
}

/**
 * Textos do painel que resumem lógica escrita em código (sem constante exportada).
 * `mustContain` são trechos do fonte: se algum sumir, o painel avisa que o resumo pode estar defasado.
 */
const MIRRORS = [
  {
    id: "raul_respostas",
    file: "crmAiSdrRaul.js",
    mustContain: [
      'get()["mensagens.raulNaoAtendeu"]',
      'msg = `Fechado${parsed.when ? `, ${parsed.when}` : ""}! Link do Meet: ${meetLink}`',
      '"Qual lead? Responde ex.: AGENDADO Patrícia terça 10h30"',
      '? "Não agora"',
    ],
  },
  {
    id: "tools_mensagens",
    file: "crmAiSdrTools.js",
    mustContain: ['["mensagens.downsellLead"]', '["mensagens.agendamentoManual"]', "Lead ainda não confirmou a ligação."],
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

/** vozes = as da empresa já ativadas em "Ouvir vozes" (null = não deu para ler). */
function buildAudioSection(vozes) {
  const voz = fieldItem("audio.voz", {
    note: vozes?.length ? 'Só aparecem as vozes já ativadas em "Ouvir vozes" (Agentes IA).' : 'Nenhuma voz ativada encontrada. Ative uma em "Ouvir vozes" (Agentes IA) e volte aqui.',
  })
  const atual = voz.edit.value
  const options = [{ value: "", label: "Nenhuma voz escolhida" }, ...(vozes || []).map((v) => ({ value: v.id, label: v.nome }))]
  if (atual && !options.some((o) => o.value === atual)) options.push({ value: atual, label: `${atual} (não ativada)` })
  voz.edit = { ...voz.edit, type: "enum", options }
  voz.value = options.find((o) => o.value === atual)?.label || "Nenhuma voz escolhida"
  return {
    id: "audio",
    title: "Áudio",
    items: [
      fieldItem("audio.ativo", { note: "Só respostas ao lead. Abertura, follow-up, sugestões e alertas continuam em texto. Se o áudio falhar, a mesma resposta sai em texto." }),
      voz,
      fieldItem("audio.quando"),
      fieldItem("audio.limiteConversaDia"),
      fieldItem("audio.maxCaracteres", { note: "Preço, número, link, Pix, horário, dia da semana, endereço e lista sempre saem em texto." }),
      fieldItem("audio.telefonesTeste", { note: 'Com "Liberar para todos" desligado, só estes números recebem áudio. Números bloqueados no SDR não são respondidos, nem em áudio.' }),
      fieldItem("audio.liberarTodos", { note: "Ligado, qualquer lead que mandar áudio pode receber áudio." }),
    ],
  }
}

function buildScopeSection() {
  const vesto = readSource("crmAiSdrVesto.js")
  const maxStreak = numConst(vesto, "MAX_OUTBOUND_WITHOUT_REPLY")
  const envBlocked = [...cfg.BLOCKED_PHONES]
  const all = cfg.blockedPhones()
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
      fieldItem("onde.tagsDesligam", { note: "Ao aplicar uma destas tags, o SDR é desligado na conversa." }),
      fieldItem("onde.tagsBloqueiamFu", { note: "Bloqueiam follow-up e mensagem proativa (o SDR ainda responde quem escrever, exceto ATENDIMENTO HUMANO)." }),
      fieldItem("onde.etapasBloqueiamFu", { note: "Só follow-up e mensagem proativa: se o lead escrever, o SDR responde." }),
      fieldItem("onde.etapasNaoResponde", { note: "Nestas etapas o SDR fica em silêncio até a conversa mudar de etapa. Ninguém é avisado quando o lead escreve." }),
      fieldItem("onde.telefonesBloqueados", {
        note: `Soma com a env AI_SDR_BLOCKED_PHONES (${envBlocked.length} número(s)). Em vigor agora: ${all.length} número(s) — ${all.map(maskPhone).join(", ") || "nenhum"}.`,
      }),
      {
        label: "Telefones bloqueados pelo ambiente",
        kind: "phones",
        value: envBlocked.map(maskPhone),
        reveal: envBlocked,
        origin: envOrigin("AI_SDR_BLOCKED_PHONES"),
        note: "Só muda no Railway.",
      },
      fieldItem("onde.diasSemMensagem"),
      fieldItem("onde.etapaEncerramento"),
      {
        label: "Outros bloqueios de follow-up",
        kind: "list",
        value: ["Contato arquivado", "Contato com fluxos parados (flowsStoppedAt)"],
        origin: "código (crmAiSdrVesto.js · shouldSkipSdr)",
      },
      {
        label: "Trava de sequência (resposta)",
        value: maxStreak != null ? `máx. ${maxStreak} mensagens nossas seguidas sem resposta do lead` : "não foi possível ler do código",
        origin: "código (crmAiSdrVesto.js · MAX_OUTBOUND_WITHOUT_REPLY)",
        note: "Trava de segurança. O limite das primeiras 24 h fica em Follow-up.",
      },
      {
        label: "Resposta humana manual",
        value: "pausa o SDR nessa conversa por 24 h e descarta rascunhos pendentes",
        origin: "código (crmAiSdrVesto.js · pauseSdrForManualReply)",
      },
      {
        label: "Resposta a lead",
        value:
          cfg.ACTIVE_WINDOW_START === 0 && cfg.ACTIVE_WINDOW_END === 24
            ? "24 horas"
            : hourRange(cfg.ACTIVE_WINDOW_START, cfg.ACTIVE_WINDOW_END),
        origin: `${envOrigin("AI_SDR_ACTIVE_WINDOW_START")} · ${envOrigin("AI_SDR_ACTIVE_WINDOW_END")}`,
      },
      {
        label: "Conversa considerada ativa",
        value: `lead falou nos últimos ${fmtMs(cfg.ACTIVE_IDLE_MS)}`,
        origin: envOrigin("AI_SDR_ACTIVE_IDLE_MS"),
      },
      {
        label: "Pipeline de 1º contato (só simulação)",
        value: `${hourRange(cfg.PIPELINE_WINDOW_START, cfg.PIPELINE_WINDOW_END)} · máx. ${cfg.PIPELINE_MAX_PER_DAY}/dia · intervalo ${fmtMs(cfg.PIPELINE_GAP_MS)}`,
        origin: "env AI_SDR_PIPELINE_* (usado só no dry-run do pipeline)",
      },
    ],
  }
}

function buildFormatSection() {
  return {
    id: "formato",
    title: "Formato",
    items: [
      fieldItem("formato.maxBaloes", { note: "Também entra no prompt ({{faixaBaloes}} no Tom e nas instruções)." }),
      fieldItem("formato.maxBaloesFu", { note: "Aplicado no código: o excedente é juntado no último balão, nada é cortado." }),
      fieldItem("formato.maxLinhasFu", { note: "Aplicado no código: linhas a mais são juntadas na última linha." }),
      fieldItem("formato.intervaloMinSeg"),
      fieldItem("formato.intervaloMaxSeg"),
      fieldItem("formato.debounceMinSeg", { note: "Espera depois da última mensagem do lead antes de responder (junta mensagens picadas)." }),
      fieldItem("formato.debounceMaxSeg"),
      fieldItem("horarios.proativoInicio", { note: "America/Sao_Paulo. Fora da janela, follow-up e mensagem proativa esperam a próxima abertura." }),
      fieldItem("horarios.proativoFim", { note: "Exclusivo: fim 23 = último envio às 22:59." }),
    ],
  }
}

function buildBrainSection(knowledge) {
  const vesto = readSource("crmAiSdrVesto.js")
  const revenue = readSource("crmAiSdrRevenue.js")
  const manualRaul = readSource("crmAiSdrEnviarProRaul.js")
  const { buildSdrTools } = require("./crmAiSdrTools")
  const fuHint = extractTemplate(vesto, "const fuHint = followUpTouch")
  const tools = buildSdrTools().map((t) => `${t.function.name} — ${t.function.description}`)
  const missing = "Não foi possível ler este texto do código-fonte."
  const costNote = "Custo: Opus ≈ 2× Sonnet; Haiku é o mais barato. Mais tokens e esforço alto aumentam custo e tempo de resposta."
  return {
    id: "cerebro",
    title: "Cérebro",
    items: [
      fieldItem("cerebro.modelo", { note: costNote }),
      fieldItem("cerebro.modeloReserva", {
        note: "Entra se o principal der 404, 529 ou sobrecarga. A extração de faturamento e o pacote manual do Raul seguem no modelo reserva do ambiente.",
      }),
      fieldItem("cerebro.esforco", { note: costNote }),
      fieldItem("cerebro.tokens"),
      fieldItem("cerebro.esforcoFu"),
      fieldItem("cerebro.tokensFu"),
      fieldItem("cerebro.contexto", { note: "Mais mensagens = mais contexto e mais custo por resposta." }),
      {
        label: "Temperatura",
        value: "não é enviada (vale o padrão da API). O controle é por esforço de raciocínio.",
        origin: "código (crmAiAnthropic.js · callAnthropicMessages)",
      },
      {
        label: "Tempo máximo por chamada",
        value: fmtMs(Number(process.env.AI_SDR_TIMEOUT_MS || 90000)),
        origin: envOrigin("AI_SDR_TIMEOUT_MS", "crmAiAnthropic.js"),
      },
      {
        label: "Outros limites do contexto",
        value: `até 4 áudios transcritos · até ${numConst(vesto, "MAX_TOOL_ROUNDS") ?? "?"} rodadas de ferramentas`,
        origin: "código (crmAiSdrVesto.js · MAX_TOOL_ROUNDS)",
      },
      fieldItem("prompt.instrucoes", {
        note: "Os campos {{...}} são preenchidos a cada resposta a partir dos outros campos do painel (preço, balões, agenda, downsell) e da conversa (etapa, tags, ficha, faturamento, horários oferecidos).",
      }),
      fieldItem("prompt.conhecimento", {
        note: "Tom, perguntas, faixas, critérios de Instagram, pedido de ligação, downsell, agenda, cadência e VIP entram por {{...}}: edite nos campos de cada seção.",
      }),
      fieldItem("prompt.faturamentoInformado", {
        note: "{{valor}} = faturamento salvo · {{faixa}} = faixa dita · {{trecho}} = fala do lead · {{corteDownsell}}. Com o tier 2 ligado, a linha PROPOSTA vem logo abaixo.",
      }),
      fieldItem("prompt.faturamentoNaoInformado", { note: "{{faixasFaturamento}} é gerada pelos cortes (seção Qualificação e preço)." }),
      {
        label: "Instrução extra em follow-up",
        kind: "long",
        copy: true,
        value: fuHint || missing,
        origin: "código (crmAiSdrVesto.js · fuHint) — ângulos, encerramento e formato vêm dos campos",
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

function buildMessagesSection() {
  return {
    id: "mensagens",
    title: "Mensagens",
    items: [
      fieldItem("mensagens.msg01"),
      fieldItem("mensagens.msg02"),
      fieldItem("mensagens.respostaPergunta", {
        note: "Balão extra antes da msg 01 quando a 1ª mensagem traz pergunta (“?”, preço, valor, quanto custa, como funciona). Frase pronta do anúncio não conta.",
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
      fieldItem("mensagens.pedidoLigacao", { note: "Vai no prompt ({{pedidoLigacao}}) e na regra de proposta." }),
      fieldItem("mensagens.confirmacaoLigacao"),
      fieldItem("mensagens.downsellLead"),
      fieldItem("mensagens.encerramento", {
        note: `No último toque, se o lead NÃO for quente: o modelo segue esta instrução; depois tags SEM RESPOSTA SDR e MOTIVO: SUMIU e etapa ${S()["onde.etapaEncerramento"]}.`,
      }),
      fieldItem("mensagens.agendamentoManual"),
      fieldItem("mensagens.foraDaAgenda"),
      fieldItem("mensagens.raulNaoAtendeu"),
      {
        label: "Textos de reserva (quando o modelo devolve vazio)",
        kind: "list",
        value: ["“Fechado! Call agendada pra {dia e hora} 🙂”", "“Consegue {horário 1} ou {horário 2}?”"],
        origin: "código (crmAiSdrVesto.js · composeSdrReply)",
      },
      fieldItem("prompt.tom", { note: "Bloco de TOM, separado do resto do prompt. Entra na base como {{tom}}." }),
    ],
  }
}

function buildQualificationSection() {
  const visionSrc = readSource("leadImageVision.js")
  const pricing = settingsMod.pricing()
  const vars = settingsMod.promptVars()
  return {
    id: "qualificacao_preco",
    title: "Qualificação e preço",
    items: [
      fieldItem("qualificacao.perguntas", { note: "Arraste para reordenar. Entra na base como {{perguntasQualificacao}}." }),
      {
        label: "Pergunta de faixa de faturamento (gerada)",
        value: `“${vars.faixasFaturamento}?”`,
        origin: "gerada dos cortes abaixo (base e prompt usam a mesma)",
      },
      {
        label: "Regra de proposta em vigor",
        kind: "long",
        value: [
          `< ${pricing.cutLabel}/mês → ${settingsMod.downsellOffer() ? `oferta ${settingsMod.downsellOffer().nome}, com roteiro` : "downsell consultoria"} (${settingsMod.downsellOffer() ? "o SDR apresenta; a regra do aceite avisa" : S()["downsell.modo"] === "sdr" ? "o SDR apresenta" : "manual: alerta ao Leo + ATENDIMENTO HUMANO + SDR para"})`,
          pricing.tier2On
            ? `${pricing.cutLabel} até R$ ${(pricing.tier2 - 1).toLocaleString("pt-BR")} → ${pricing.plan1}`
            : `≥ ${pricing.cutLabel} → ${pricing.plan1}`,
          pricing.tier2On ? `≥ ${settingsMod.moneyShort(pricing.tier2)} → ${pricing.plan2}` : "Tier 2 desligado (corte vazio).",
          "Faixa de faturamento (ex.: “40 a 60 mil”) → vale o menor valor; “até X” → abaixo de X.",
          pricing.tier2On ? "Sem faturamento informado → sinais alternativos, nunca a proposta do tier 2." : null,
          "Achou caro / foge da realidade → downsell.",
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
      fieldItem("preco.vip", { note: "Só marca o alerta como VIP; o atendimento segue normal." }),
      fieldItem("ig.forteSeguidores"),
      fieldItem("ig.fracoSeguidores"),
      fieldItem("ig.criterios", { note: "{{igForte}} e {{igFraco}} vêm dos dois campos acima." }),
      fieldItem("downsell.modo", { note: "Manual = o SDR não fala preço nem link. “SDR apresenta” exige o FAQ todo respondido." }),
      fieldItem("downsell.preco"),
      fieldItem("downsell.parcelas"),
      fieldItem("downsell.calls"),
      fieldItem("downsell.explicacao"),
      fieldItem("downsell.faq", { note: "Uma pergunta por linha: “pergunta → resposta”. {{parcelas}} e {{preco}} vêm dos campos." }),
      {
        label: "Bloco de downsell que vai para o modelo (gerado)",
        kind: "long",
        copy: true,
        value: vars.downsell,
        origin: "gerado dos campos de downsell",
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
        label: "Extração de faturamento",
        value:
          "Feita pelo modelo reserva, só com as falas do lead. O valor precisa aparecer literalmente no trecho citado; faixa vira o menor valor. Grava em customFields.faturamento_mensal / _faixa / _fonte.",
        origin: "código (crmAiSdrRevenue.js) · banco (CrmContact.customFields)",
      },
    ],
  }
}

function buildOffersSection() {
  const item = fieldItem("ofertas.lista", {
    note: "“Só testes” aparece no Testar, nunca para um lead. A regra do aceite só vale com a oferta ligada e depois que o preço foi enviado.",
  })
  item.edit.rules = (settingsMod.get()["regras.passagem"] || []).map((r) => ({ key: r.key, nome: r.nome, ativo: r.ativo }))
  item.edit.modelo = settingsMod.offerFromDownsell()
  return { id: "ofertas", title: "Ofertas com roteiro", items: [item] }
}

function buildCampaignsSection(stages) {
  const item = fieldItem("campanhas.lista", {
    note: "Só pega lead novo, cuja primeira mensagem é a frase do anúncio (ou começa com ela). Os outros seguem como sempre. Desligar a campanha não tira do roteiro quem já entrou.",
  })
  item.edit.stages = stages
  return { id: "campanhas", title: "Campanhas", items: [item] }
}

/** stages = etapas do funil, para o editor avisar quando o nome não existe. */
function buildRulesSection(stages) {
  const item = fieldItem("regras.passagem", {
    note: "O aviso vai para os mesmos telefones dos outros avisos do SDR. Um aviso por evento: a mesma regra só avisa de novo depois que uma pessoa responde, a conversa volta para o SDR ou passam 24 h.",
  })
  item.edit.stages = stages
  return { id: "regras", title: "Quando chamar uma pessoa", items: [
    item,
    fieldItem("pendencia.prazoMin", { note: "Vale para toda passagem do SDR (regras, escalar, consultoria, Raul, pedido de call). Depois do prazo o lead aparece como atrasado em “Esperando a gente”, no topo da aba Agentes IA." }),
    fieldItem("pendencia.lembrar", { note: "Desligado = o lead só aparece na lista. Ligado = vai um aviso para os mesmos telefones dos outros avisos do SDR, até uma pessoa responder. Regra com lembretes próprios usa os dela." }),
    fieldItem("pendencia.maxLembretes", { note: "Só vale com o lembrete acima ligado." }),
    fieldItem("pendencia.janelaInicio", { note: "Fora desta janela, o prazo e o lembrete ficam para a abertura dela." }),
    fieldItem("pendencia.janelaFim"),
  ] }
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
  const vars =
    "{{cabecalho}} {{nome}} {{empresa}} {{whatsapp}} {{instagram}} {{crm}} {{operacao}} {{faturamento}} {{trafego}} {{equipe}} {{igLinhas}} {{dorDoLead}} {{reacaoPreco}} {{objetivo}} {{horarios}} {{script}}"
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
        value: `seg–sex ${hourRange(S()["horarios.raulSemanaInicio"], S()["horarios.raulSemanaFim"])} · sáb ${hourRange(S()["horarios.raulSabInicio"], S()["horarios.raulSabFim"])} · domingo não. Fora disso o cabeçalho vira o de “amanhã”.`,
        origin: "campos abaixo",
        note: "A env RAUL_CALL_HOURS não é usada.",
      },
      fieldItem("horarios.raulSemanaInicio"),
      fieldItem("horarios.raulSemanaFim"),
      fieldItem("horarios.raulSabInicio"),
      fieldItem("horarios.raulSabFim"),
      fieldItem("raul.cabecalhoAgora"),
      fieldItem("raul.cabecalhoAmanha"),
      fieldItem("raul.pacoteConfirmado", { note: `Campos: ${vars}` }),
      fieldItem("raul.scriptConfirmado", { note: "Instrução para o modelo escrever o script quando o lead confirmou." }),
      fieldItem("raul.pacoteManual", { note: `Campos: ${vars}` }),
      fieldItem("raul.scriptManual", { note: "Instrução para o modelo escrever o script no ENVIAR PRO RAUL (manual)." }),
      {
        label: "Prévia — lead confirmou (automático)",
        kind: "long",
        copy: true,
        value: sample("confirmado"),
        origin: "gerada dos campos acima",
      },
      {
        label: "Prévia — manual (lead não confirmou)",
        kind: "long",
        copy: true,
        value: sample("manual_sem_confirmacao"),
        origin: "gerada dos campos acima",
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
          "NÃO ATENDEU → lead recebe a mensagem “Raul não atendeu” (seção Mensagens) com 2 horários",
          "PERDIDO + motivo → etapa “Não agora” (motivo cita preço, momento, agência ou pesquisa) ou DESCARTE, mais tag MOTIVO",
          "Mais de um lead em aberto e sem nome → pergunta “Qual lead? Responde ex.: AGENDADO Patrícia terça 10h30”",
        ],
        origin: "código (crmAiSdrRaul.js · parseRaulReply, handleRaulInbound)",
        mirror: "raul_respostas",
      },
    ],
  }
}

function buildAgendaSection(google) {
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
  const vars = settingsMod.promptVars()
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
        label: "Como entra no prompt (gerado)",
        kind: "list",
        value: [
          `Aberta: ${vars.agendaAberta}`,
          `Preferência: ${vars.agendaPreferencia}`,
          `${vars.qtdHorarios} horários por oferta · próximos ${vars.diasUteis} dias úteis · call de ${vars.duracaoCall} min`,
        ],
        origin: "gerado dos campos abaixo (America/Sao_Paulo)",
      },
      fieldItem("horarios.agendaSemanaAbre"),
      fieldItem("horarios.agendaSemanaFecha"),
      fieldItem("horarios.agendaSemanaPrefAbre"),
      fieldItem("horarios.agendaSemanaPrefFecha"),
      fieldItem("horarios.agendaSabAbre"),
      fieldItem("horarios.agendaSabFecha"),
      fieldItem("horarios.agendaSabPrefAbre"),
      fieldItem("horarios.agendaSabPrefFecha"),
      fieldItem("agenda.duracaoMin"),
      fieldItem("agenda.qtdHorarios"),
      fieldItem("agenda.antecedenciaMin"),
      fieldItem("agenda.diasUteis"),
      {
        label: "Reserva provisória do horário oferecido",
        value: fmtMs(numConst(calSrc, "HOLD_MS")),
        origin: "código (crmAiGoogleCalendar.js · HOLD_MS)",
      },
      {
        label: "Horário pedido fora da agenda",
        value:
          "O SDR não confirma: manda a mensagem “Fora da agenda” (seção Mensagens) e o Leo recebe “🗓️ {lead} pediu call {quando}, fora da agenda. Responde *OK* ou *NÃO*”. OK cria o evento; NÃO oferece horários livres.",
        origin: "código (crmAiSdrLeo.js · requestOutOfHoursConfirm, handleLeoInbound)",
        mirror: "leo_fora_agenda",
      },
      fieldItem("agenda.telefoneLeo", {
        note: `Precisa estar em INTERNAL_NOTIFY_NUMBERS para valer. Os alertas gerais do Leo seguem a env LEAD_ALERT_TO (${envSet("LEAD_ALERT_TO") ? "definida" : "não definida"}).`,
      }),
    ],
  }
}

function buildFollowUpSection() {
  const sched = settingsMod.fuSchedule()
  const schedNew = settingsMod.fuScheduleNew()
  const angles = settingsMod.fuAngles()
  const hotCfg = settingsMod.hotCadence()
  const fu1 = `${fmtMs(S()["cadencia.fu1MinMinutos"] * 60_000)} a ${fmtMs(S()["cadencia.fu1MaxMinutos"] * 60_000)}`
  const timelineNew = schedNew.map((row) => ({ touch: row.touch, after: fmtMs(row.delayMs), angle: row.angle, hot: false }))
  const timeline = sched.map((row) => ({
    touch: row.touch,
    after: row.touch === 1 ? fu1 : fmtMs(row.delayMs),
    angle: angles[row.touch] || "",
    hot: false,
  }))
  // Mesma conta de scheduleFollowUpCadence (fromTouch = 1).
  if (sched.length) {
    let touch = Math.max(8, sched[sched.length - 1].touch + 1)
    let cursor = sched[sched.length - 1].delayMs || 0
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
  const q = S()
  return {
    id: "follow_up",
    title: "Follow-up",
    items: [
      {
        label: "a) Lead que NUNCA respondeu",
        kind: "timeline",
        value: timelineNew,
        origin: "campo “Toques do lead que nunca respondeu”",
        note: "Vale quando o lead só mandou a frase pronta do anúncio. Tempos a partir da nossa última mensagem, ajustados à janela proativa.",
      },
      fieldItem("cadenciaNova.toques"),
      {
        label: "b) Lead que respondeu e parou",
        kind: "timeline",
        value: timeline,
        origin: "campos abaixo (toques, ângulos e lead quente)",
        note: "Tempos contados a partir da última resposta nossa ao lead, ajustados para a janela proativa. Toques marcados como “quente” só existem para lead quente.",
      },
      fieldItem("cadencia.fu1MinMinutos"),
      fieldItem("cadencia.fu1MaxMinutos"),
      ...[2, 3, 4, 5, 6, 7].map((t) => fieldItem(`cadencia.toque${t}Horas`, { note: t === 2 ? "Contado a partir da última mensagem nossa." : undefined })),
      ...[1, 2, 3, 4, 5, 6, 7].map((t) => fieldItem(`cadencia.toque${t}Ativo`)),
      ...[1, 2, 3, 4, 5, 6, 7].map((t) => fieldItem(`cadencia.angulo${t}`)),
      fieldItem("cadencia.limite24h", {
        note: "Mensagens nossas sem resposta nas primeiras 24 h desde a 1ª mensagem do lead (msg 01 + 02 contam 2). Passou do limite, o toque espera fechar as 24 h.",
      }),
      fieldItem("cadencia.frasesAnuncio", {
        note: "Não contam como fala do lead: não disparam o balão de pergunta, não viram “você comentou que…” e mantêm a cadência a).",
      }),
      {
        label: "Cancelamento",
        value: "Lead respondeu → todos os follow-ups pendentes da conversa são cancelados na hora.",
        origin: "código (crmAiSdrVesto.js · maybeReplyWithSdr)",
      },
      {
        label: "Lead quente (critérios em vigor)",
        kind: "list",
        value: [
          `Etapa: ${(q["quente.etapas"] || []).join(", ") || "—"}`,
          `Faturamento salvo a partir de ${settingsMod.moneyShort(q["quente.faturamentoMin"] ?? q["preco.corteDownsell"])}/mês${q["quente.faturamentoMin"] == null ? " (corte do downsell)" : ""}`,
          `Instagram com ${Number(q["quente.seguidoresMin"]).toLocaleString("pt-BR")} seguidores ou mais`,
          q["quente.viuPreco"] ? "Já viu o preço ou o pedido de ligação (nas nossas mensagens ou nas notas)" : "Ver preço/pedido de ligação: não conta",
        ],
        origin: "campos abaixo",
      },
      fieldItem("quente.etapas"),
      fieldItem("quente.faturamentoMin", { note: "Vazio = usa o corte do downsell." }),
      fieldItem("quente.seguidoresMin"),
      fieldItem("quente.viuPreco"),
      {
        label: "Lead quente no último toque",
        value: "Não recebe encerramento: o último toque vira mais um ângulo e a cadência continua pelos toques “quente”.",
        origin: "código (crmAiSdrFollowUp.js · scheduleFollowUpCadence)",
      },
      fieldItem("cadencia.anguloQuente"),
      fieldItem("cadencia.quenteIntervaloHoras"),
      fieldItem("cadencia.quenteDuracaoDias"),
      fieldItem("cadencia.quenteSemanalDias"),
      fieldItem("cadencia.quenteSemanalQtd"),
      fieldItem("quente.alertaTexto", { note: "Alerta ao Leo: {{nome}}, {{motivo}}, {{link}}." }),
      fieldItem("quente.alertaToques"),
      fieldItem("quente.alertaIntervaloDias"),
    ],
  }
}

function fmtBytes(n) {
  if (!Number.isFinite(Number(n))) return "?"
  return `${Math.round(Number(n) / (1024 * 1024))} MB`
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
  const phones = new Map()
  const blockedIds = new Set()
  const loadNames = async (ids) => {
    const need = [...new Set(ids.filter((id) => id && id !== "system" && !names.has(id)))]
    if (!need.length) return
    const rows = await prisma.crmConversation.findMany({
      where: { id: { in: need }, userId },
      select: { id: true, remoteJid: true, contact: { select: { name: true, phone: true } } },
    })
    for (const r of rows) {
      names.set(r.id, r.contact?.name || "Lead")
      const raw = r.contact?.phone || String(r.remoteJid || "").split("@")[0]
      phones.set(r.id, raw ? maskPhone(String(raw).replace(/\D/g, "")) : "—")
      if (cfg.phoneMatchesBlocked(r.remoteJid) || cfg.phoneMatchesBlocked(r.contact?.phone)) blockedIds.add(r.id)
    }
  }
  const tasks = []
  const nameOf = (id) => names.get(id) || (id === "system" ? "sistema" : "—")
  const phoneOf = (id) => phones.get(id) || null

  tasks.push(guard("estado das conversas", async () => {
    const globalAuto = cfg.getSdrMode() === "auto"
    const notPaused = { OR: [{ pausedUntil: null }, { pausedUntil: { lte: now } }] }
    // Mesmo critério de resolveEffectiveSdrMode: em auto global só sai quem está em draft explícito.
    const modeCond = globalAuto
      ? { OR: [{ modeOverride: null }, { modeOverride: { not: "draft" } }, { autoContinueUntil: { gt: now } }] }
      : { OR: [{ modeOverride: "auto" }, { autoContinueUntil: { gt: now } }] }
    const activeWhere = { userId, enabled: true, AND: [notPaused, modeCond] }
    const [withState, activeRows, paused, disabled] = await Promise.all([
      prisma.crmAiSdrState.count({ where: { userId } }),
      prisma.crmAiSdrState.findMany({
        where: activeWhere,
        orderBy: { updatedAt: "desc" },
        take: 2000,
        select: { conversationId: true, modeOverride: true, updatedAt: true, calendarEventId: true },
      }),
      prisma.crmAiSdrState.count({ where: { userId, pausedUntil: { gt: now } } }),
      prisma.crmAiSdrState.count({ where: { userId, enabled: false } }),
    ])
    // Telefones bloqueados (env + painel) nunca contam como ativos.
    await loadNames(activeRows.map((r) => r.conversationId))
    const activeOk = activeRows.filter((r) => !blockedIds.has(r.conversationId))
    const active = activeOk.length
    const recent = activeOk.slice(0, 20)
    out.conversations = {
      withState,
      active,
      blockedHidden: activeRows.length - activeOk.length,
      paused,
      disabled,
      recent: recent.map((r) => ({
        conversationId: r.conversationId,
        name: nameOf(r.conversationId),
        phone: phoneOf(r.conversationId),
        mode: r.modeOverride || `global (${cfg.getSdrMode()})`,
        hasEvent: Boolean(r.calendarEventId),
        updatedAt: r.updatedAt,
      })),
    }
  }))

  tasks.push(guard("follow-ups agendados", async () => {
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
        phone: phoneOf(r.conversationId),
        scheduledAt: r.scheduledAt,
        touch: Number(r.actionPayload?.touch || String(r.sourceId || "").match(/fu(\d+)/i)?.[1] || 0) || null,
        hot: Boolean(r.actionPayload?.hot),
      })),
    }
  }))

  tasks.push(guard("eventos", async () => {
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
  }))

  tasks.push(guard("erros", async () => {
    const [evs, dels] = await Promise.all([
      prisma.crmAiSdrEvent.findMany({
        where: { userId, type: { in: ["send_blocked", "sdr_fallback_text", "leo_alert_failed"] } },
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
  }))

  tasks.push(guard("variantes A/B", async () => {
    const rows = await prisma.crmAiSdrAbStat.findMany({ orderBy: [{ situationKey: "asc" }, { variant: "asc" }] })
    out.abVariants = rows.map((r) => ({
      key: r.situationKey,
      variant: r.variant,
      text: r.text || null,
      shown: r.shown,
      conversions: r.conversions,
    }))
  }))

  await Promise.all(tasks)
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

  const activityP = buildActivity(prisma, userId)
  const flowsP = buildFlowsSection(prisma, userId)
  const activity = await activityP
  const pauseLib = require("./crmAiSdrPause")
  const pause = await pauseLib.getPause(prisma)
  const warn = (what) => (err) => {
    console.warn(`[sdr-panel] ${what}:`, err?.message || err)
    return null
  }
  const waiting = await pauseLib.waitingConversations(prisma, pause).catch(warn("conversas da pausa"))
  const draft = await require("./crmAiSdrConfigDraft").describeDraft(prisma).catch(warn("rascunho"))
  const stages = await prisma.crmKanbanStage
    .findMany({ where: require("./crmQuadros").defaultBoardStageWhere(cfg.VESTO_USER_ID, {}), select: { name: true } })
    .then((rows) => rows.map((r) => r.name))
    .catch(() => [])
  const vozes = await require("./crmAiSdrAudio").vozesAtivadas(prisma)
  const status = buildStatusSection()
  status.items.splice(1, 0, {
    label: "Pausa de emergência",
    value: pause.paused ? "Pausado: nada automático do SDR sai" : "Sem pausa",
    badge: pause.paused ? "warning" : "muted",
    origin: "banco (CrmAiSdrControl)",
  })
  status.items.splice(4, 0, {
    label: "Última atividade",
    kind: "datetime",
    datetime: activity.lastActivityAt ? new Date(activity.lastActivityAt).toISOString() : null,
    value: activity.lastActivityAt ? new Date(activity.lastActivityAt).toISOString() : "sem eventos registrados",
    origin: "banco (CrmAiSdrEvent)",
  })

  const sections = [
    status,
    buildMessagesSection(),
    buildFormatSection(),
    buildAudioSection(vozes),
    buildFollowUpSection(),
    buildQualificationSection(),
    buildOffersSection(),
    buildCampaignsSection(stages),
    buildRulesSection(stages),
    buildRaulSection(),
    buildAgendaSection(google),
    buildScopeSection(),
    buildBrainSection(knowledge),
    await flowsP,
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
      killSwitch: "AI_SDR_ENABLED e AI_SDR_MODE continuam só no Railway; a pausa de emergência fica no painel.",
    },
    generatedAt: new Date().toISOString(),
    enabled: cfg.isSdrGloballyEnabled(),
    mode: cfg.getSdrMode(),
    /** waiting = escreveram durante a pausa e seguem sem resposta (null = não deu para ler). */
    pause: { ...pause, waiting },
    /** null = não deu para ler o rascunho. */
    draft,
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

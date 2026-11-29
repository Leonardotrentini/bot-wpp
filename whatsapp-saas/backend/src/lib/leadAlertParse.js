/**
 * Parser determinístico das 4 respostas QUALIFICANDO + sinais (robô/nicho/comprador/IG).
 * Nunca usa nome do contato, pushName, referral ou texto do anúncio.
 */

const QUESTIONS_MARKERS = [
  /vende\s+mais\s+no\s+atacado\s+ou\s+varejo/i,
  /loja\s+f[ií]sica\s+ou\s+online/i,
  /quanto\s+fatura/i,
  /investiu\s+em\s+tr[aá]fego/i,
]

const AD_ECHO_RE =
  /quero\s+(aumentar|escalar)\s+(as\s+)?vendas|quero\s+aumentar\s+as\s+vendas\s+da\s+minha\s+empresa/i

/** Janela máxima após nossa msg para considerar auto-resposta/ausência. */
const AUTO_REPLY_WINDOW_MS = 15_000

/**
 * Padrões de menu/robô + ausência/saudação do WhatsApp Business.
 * Manter em sync com o filtro SQL de CrmFlowSendMetric (mcpAdmin.metricasFluxos).
 */
const AUTO_REPLY_RE =
  /atendimento\s+autom[aá]tico|nos\s+envie\s+(seu|o)\s+nome|bem-?vind[oa]|boas?\s+vindas|menu\s*(de\s+op[cç][oõ]es)?|digite\s+\d|escolha\s+(uma\s+)?op[cç][aã]o|✅|responda\s+com\s+\d|n[aã]o\s+estamos\s+dispon[ií]veis|entraremos\s+em\s+contato|no\s+momento|fora\s+do\s+hor[aá]rio|assim\s+que\s+poss[ií]vel|retornaremos|mensagem\s+autom[aá]tica|obrigad[oa]\s+pelo\s+contato|agradecemos\s+sua\s+mensagem/i

/** Fragmento PostgreSQL ~* — usar dentro de template literal Prisma (`\\s` → `\s` no SQL). */
const AUTO_REPLY_SQL_RE =
  "(atendimento\\s+autom[aá]tico|nos\\s+envie\\s+(seu|o)\\s+nome|bem-?vind|boas?\\s+vindas|menu\\s|digite\\s+\\d|escolha\\s+(uma\\s+)?op[cç][aã]o|n[aã]o\\s+estamos\\s+dispon[ií]veis|entraremos\\s+em\\s+contato|no\\s+momento|fora\\s+do\\s+hor[aá]rio|assim\\s+que\\s+poss[ií]vel|retornaremos|mensagem\\s+autom[aá]tica|obrigad[oa]\\s+pelo\\s+contato|agradecemos\\s+sua\\s+mensagem)"

/**
 * Flags Baileys/Evolution de mensagem automática (away/greeting/business bot).
 * @param {any} raw
 */
function isAutomatedBusinessMessage(raw) {
  if (!raw || typeof raw !== "object") return false
  const msg = raw.message || raw.data?.message || raw
  if (!msg || typeof msg !== "object") return false
  if (msg.highlyStructuredMessage || msg.templateMessage || msg.interactiveMessage?.header?.title) {
    // template/estrutura sozinho não basta; só se parecer greeting/away
  }
  const ctx = msg.messageContextInfo || raw.contextInfo || raw.messageContextInfo || {}
  if (
    ctx.automatedGreetingMessage ||
    ctx.isAutomatedGreetingMessage ||
    ctx.isAutoReply ||
    ctx.botMessage ||
    ctx.botReply ||
    String(ctx.entryPointConversionSource || "").toLowerCase().includes("greeting") ||
    String(ctx.entryPointConversionApp || "").toLowerCase().includes("greeting")
  ) {
    return true
  }
  const type = String(raw.messageType || raw.type || "").toLowerCase()
  if (
    type.includes("automation") ||
    type.includes("away") ||
    type === "business_automation" ||
    type === "automated_greeting"
  ) {
    return true
  }
  if (raw.automated === true || raw.isAutomated === true || raw.bizAutomated === true) return true
  // Alguns payloads Evolution/Baileys
  if (msg.buttonsMessage?.contentText && /dispon[ií]veis|autom[aá]tic/i.test(String(msg.buttonsMessage.contentText))) {
    return true
  }
  return false
}

const NICHO_RE =
  /cl[ií]nica|est[eé]tica|consult[oó]rio|dentista|restaurante|hamburguer|pizzaria|sal[aã]o\s+de\s+beleza|barbearia|advogad|contabil|psic[oó]log|fisioterap|nutri(cionista)?|pet\s*shop|oficina\s+mec[aâ]nica/i

const COMPRADOR_RE =
  /procurando\s+fornecedor|quero\s+comprar\s+atacado|onde\s+compro|preciso\s+de\s+fornecedor|quero\s+revender|voc[eê]s\s+(vendem|fazem)\s+pra\s+pessoa\s+f[ií]sica/i

const ASK_PRICE_RE = /\?|quanto\s+(custa|fica|é|sai)|pre[cç]o|valor(es)?|como\s+funciona/i

function isFourQuestionsMessage(body) {
  const t = String(body || "")
  let hits = 0
  for (const re of QUESTIONS_MARKERS) {
    if (re.test(t)) hits += 1
  }
  return hits >= 3
}

function normalizeText(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

function stripAccents(s) {
  return String(s || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
}

function slugFromStoreName(raw) {
  const s = stripAccents(String(raw || "").trim())
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
  if (s.length < 3 || s.length > 40) return null
  if (/^(oi|ola|bomdia|boatarde|boanoite|sim|nao|ok|obrigad[oa])$/.test(s)) return null
  return s
}

function extractInstagramCandidates(text) {
  const t = String(text || "")
  const out = []
  const at = t.match(/@([a-zA-Z0-9._]{2,30})/g) || []
  for (const a of at) out.push({ username: a.replace(/^@/, ""), strength: "at" })
  const links = t.match(/instagram\.com\/([a-zA-Z0-9._]{2,30})/gi) || []
  for (const l of links) {
    const m = l.match(/instagram\.com\/([a-zA-Z0-9._]{2,30})/i)
    if (m) out.push({ username: m[1].replace(/\/$/, ""), strength: "link" })
  }
  return out
}

function parseAnswerFields(texts) {
  const result = {
    atacado_varejo: null,
    fisica_online: null,
    faturamento: null,
    faturamento_mensal: null,
    faturamento_ambiguo: false,
    trafego_antes: null,
    trafego_obs: null,
    perguntas_do_lead: [],
    answeredCount: 0,
  }

  const blob = texts.map((t) => String(t || "").trim()).filter(Boolean)
  if (!blob.length) return result

  // Perguntas reais do lead (? ou quanto/valor/preço/como funciona)
  for (const line of blob) {
    if (!ASK_PRICE_RE.test(line)) continue
    if (!/\?|quanto|pre[cç]o|valor|como\s+funciona/i.test(line)) continue
    if (/como\s+funciona/i.test(line) && !result.perguntas_do_lead.includes("como funciona")) {
      result.perguntas_do_lead.push("como funciona")
    } else if (/valores/i.test(line)) {
      if (!result.perguntas_do_lead.includes("valores")) result.perguntas_do_lead.push("valores")
    } else if (/pre[cç]o|valor|quanto/i.test(line) && !result.perguntas_do_lead.includes("preço") && !result.perguntas_do_lead.includes("valores")) {
      result.perguntas_do_lead.push("preço")
    } else if (/\?/.test(line)) {
      const snippet = String(line).replace(/\s+/g, " ").trim().slice(0, 80)
      if (snippet && !result.perguntas_do_lead.includes(snippet)) {
        result.perguntas_do_lead.push(snippet)
      }
    }
  }

  const joined = blob.join("\n")

  // Numerado: "1 atacado" / "1- varejo"
  const numbered = {}
  for (const line of blob) {
    const m = line.match(/^\s*([1-4])\s*[-).:]?\s*(.+)$/i)
    if (m) numbered[Number(m[1])] = m[2].trim()
  }

  const pickAv = (s) => {
    const n = normalizeText(s)
    if (/ambos|os\s+dois|atacado\s+e\s+varejo|varejo\s+e\s+atacado/.test(n)) return "ambos"
    if (/atacado/.test(n) && !/varejo/.test(n)) return "atacado"
    if (/varejo/.test(n) && !/atacado/.test(n)) return "varejo"
    if (/atacado/.test(n) && /varejo/.test(n)) return "ambos"
    return null
  }
  const pickFo = (s) => {
    const n = normalizeText(s)
    if (/ambos|os\s+dois|fisica\s+e\s+online|online\s+e\s+fisica/.test(n)) return "os dois"
    if (/online|e-?commerce|instagram|so\s+net|somente\s+net/.test(n) && !/fisica|presencial|loja\s+fisica/.test(n))
      return "online"
    if (/fisica|presencial|loja\s+fisica|rua|shopping/.test(n) && !/online|e-?commerce/.test(n)) return "física"
    if ((/fisica|presencial/.test(n) && /online/.test(n)) || /os\s+dois/.test(n)) return "os dois"
    return null
  }
  const pickFat = (s) => {
    const n = normalizeText(s)
    if (/pe[cç]as/.test(n)) return { value: null, ambiguo: true, label: "ambíguo (peças)" }
    const m = n.match(/(\d[\d.\s]{0,14})\s*(mil|k|reais|r\$)?/)
    if (!m) return null
    let num = Number(String(m[1]).replace(/[^\d]/g, ""))
    if (!num) return null
    if (/mil|\bk\b/.test(m[2] || "") && num < 10000) num *= 1000
    if (/^\d{1,3}$/.test(String(m[1]).replace(/\D/g, "")) && !m[2] && num < 500) {
      // "50" sem unidade → provavelmente 50 mil no contexto moda
      num *= 1000
    }
    return { value: num, ambiguo: false, label: `R$ ${num.toLocaleString("pt-BR")}` }
  }
  const pickTraf = (s) => {
    const n = normalizeText(s)
    if (/^nao\b|nunca|ainda\s+nao|jamais/.test(n)) return { value: "não", obs: null }
    if (/^sim\b|ja\s+(fiz|investi|testei)|ja\s+invisti/.test(n)) {
      let obs = null
      if (/depois\s+nao|no\s+comeco|parou|nao\s+deu/.test(n)) obs = String(s).trim().slice(0, 120)
      return { value: "sim", obs }
    }
    if (/tr[aá]fego|an[uú]ncio|meta\s*ads|facebook\s*ads/.test(n)) return { value: "mencionado", obs: String(s).trim().slice(0, 120) }
    return null
  }

  if (numbered[1]) result.atacado_varejo = pickAv(numbered[1])
  if (numbered[2]) result.fisica_online = pickFo(numbered[2])
  if (numbered[3]) {
    const f = pickFat(numbered[3])
    if (f) {
      result.faturamento_mensal = f.value
      result.faturamento_ambiguo = f.ambiguo
      result.faturamento = f.label
    }
  }
  if (numbered[4]) {
    const t = pickTraf(numbered[4])
    if (t) {
      result.trafego_antes = t.value
      result.trafego_obs = t.obs
    }
  }

  // Sem numeração: varrer linhas / blob (só keywords explícitas)
  if (!result.atacado_varejo) {
    for (const line of blob) {
      const v = pickAv(line)
      if (v) {
        result.atacado_varejo = v
        break
      }
    }
  }
  if (!result.fisica_online) {
    for (const line of blob) {
      const v = pickFo(line)
      if (v) {
        result.fisica_online = v
        break
      }
    }
  }
  if (!result.faturamento && !result.faturamento_ambiguo) {
    for (const line of blob) {
      const f = pickFat(line)
      if (f) {
        result.faturamento_mensal = f.value
        result.faturamento_ambiguo = f.ambiguo
        result.faturamento = f.label
        break
      }
    }
  }
  if (!result.trafego_antes) {
    for (const line of blob) {
      const t = pickTraf(line)
      if (t) {
        result.trafego_antes = t.value
        result.trafego_obs = t.obs
        break
      }
    }
  }

  result.answeredCount = [
    result.atacado_varejo,
    result.fisica_online,
    result.faturamento_mensal != null || result.faturamento_ambiguo,
    result.trafego_antes,
  ].filter(Boolean).length

  // Evitar falso positivo: "instagram" sozinho no blob de anúncio não conta física_online
  if (result.fisica_online === "online" && AD_ECHO_RE.test(joined) && blob.length <= 1) {
    result.fisica_online = null
    result.answeredCount = [
      result.atacado_varejo,
      result.fisica_online,
      result.faturamento_mensal != null || result.faturamento_ambiguo,
      result.trafego_antes,
    ].filter(Boolean).length
  }

  return result
}

function isAdEcho(text, previousBodies = []) {
  const n = normalizeText(text)
  if (!n || n.length < 12) return false
  if (AD_ECHO_RE.test(text)) return true
  for (const prev of previousBodies) {
    if (normalizeText(prev) === n) return true
  }
  return false
}

/**
 * Detecta auto-resposta / ausência do WhatsApp Business.
 * Regra: (<15s após nossa msg) E (padrão OU texto já visto neste contato OU flag automática da API).
 * Flag automática da API também conta mesmo sem padrão textual.
 *
 * @param {string} text
 * @param {number|null} msAfterOurMsg
 * @param {{ previousBodies?: string[], raw?: any, windowMs?: number }} [opts]
 */
function isAutoReplyMessage(text, msAfterOurMsg, opts = {}) {
  const windowMs = Number(opts.windowMs) > 0 ? Number(opts.windowMs) : AUTO_REPLY_WINDOW_MS
  const automated = Boolean(opts.automatedFlag) || isAutomatedBusinessMessage(opts.raw)
  if (msAfterOurMsg != null && msAfterOurMsg > windowMs) return false
  // Sem outbound nosso: só aceita se a API marcar como automática.
  if (msAfterOurMsg == null) return automated

  if (automated) return true
  if (AUTO_REPLY_RE.test(String(text || ""))) return true

  const n = normalizeText(text)
  if (n && n.length >= 24 && Array.isArray(opts.previousBodies)) {
    for (const prev of opts.previousBodies) {
      if (normalizeText(prev) === n) return true
    }
  }
  return false
}

function detectOutOfNiche(text, igBio = "") {
  return NICHO_RE.test(`${text || ""} ${igBio || ""}`)
}

function detectBuyer(text) {
  return COMPRADOR_RE.test(String(text || ""))
}

function canClassifyLead(answers) {
  if (!answers) return false
  if (answers.answeredCount >= 3) return true
  if (answers.answeredCount >= 2 && answers.faturamento_mensal != null) return true
  return false
}

module.exports = {
  QUESTIONS_MARKERS,
  isFourQuestionsMessage,
  normalizeText,
  stripAccents,
  slugFromStoreName,
  extractInstagramCandidates,
  parseAnswerFields,
  isAdEcho,
  isAutoReplyMessage,
  isAutomatedBusinessMessage,
  detectOutOfNiche,
  detectBuyer,
  canClassifyLead,
  ASK_PRICE_RE,
  AD_ECHO_RE,
  AUTO_REPLY_RE,
  AUTO_REPLY_SQL_RE,
  AUTO_REPLY_WINDOW_MS,
}

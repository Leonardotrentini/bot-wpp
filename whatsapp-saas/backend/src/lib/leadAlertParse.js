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

/**
 * Divulgação de lista/broadcast (catálogo, coleção, "lojista", link de loja).
 * Exige padrões de marketing — tamanho sozinho NÃO basta (respostas longas numeradas às 4Q passam).
 */
const BROADCAST_KEYWORD_RE =
  /\b(lojista|cat[aá]logo|cole[cç][aã]o|fa[cç]a\s+seu\s+pedido|acesse\s+nosso\s+site|garanta\s+(j[aá]|o\s+seu)|lan[cç]amento|pe[cç]as\s+limitadas|contagem\s+regressiva|atacado\s+e\s+varejo\s+no\s+mesmo)\b/i

const BROADCAST_LINK_RE =
  /https?:\/\/[^\s]*(closetty|catalogo|cat[aá]logo|loja|shopify|lojaintegrada|nuvemshop|woocommerce|lnk\.bio)[^\s]*/i

/** Fragmento PostgreSQL ~* — excluir broadcast das métricas de resposta. */
const BROADCAST_SQL_RE =
  "(lojista|cat[aá]logo|cole[cç][aã]o|fa[cç]a\\s+seu\\s+pedido|acesse\\s+nosso\\s+site|garanta\\s+(j[aá]|o\\s+seu)|lan[cç]amento|pe[cç]as\\s+limitadas|contagem\\s+regressiva|closetty|catalogo)"

function countEmojis(text) {
  const m = String(text || "").match(/\p{Extended_Pictographic}/gu)
  return m ? m.length : 0
}

function countBoldMarkers(text) {
  const m = String(text || "").match(/\*[^*\n]{2,80}\*/g)
  return m ? m.length : 0
}

/**
 * true se parece divulgação de lista/broadcast (não resposta a nós).
 * Lucivania (bloco numerado 1–4) NÃO casa: tem perguntas respondidas e poucos sinais de loja.
 */
function isBroadcastListMessage(text) {
  const raw = String(text || "").trim()
  if (!raw) return false
  // Resposta numerada às 4 perguntas → nunca broadcast
  if (numberedLooksLikeQualAnswers(raw)) return false

  const len = raw.length
  const keywords = BROADCAST_KEYWORD_RE.test(raw)
  const link = BROADCAST_LINK_RE.test(raw)
  const emojis = countEmojis(raw)
  const bolds = countBoldMarkers(raw)
  const hasDirectedQuestion =
    /\?\s*$/m.test(raw) &&
    /(voc[eê]s?|seu|sua|me\s+(fala|diz|explica)|como\s+funciona\s+(o\s+)?(seu|de\s+voc))/i.test(raw)

  if (hasDirectedQuestion && !keywords && !link) return false

  let score = 0
  if (len >= 300) score += 2
  else if (len >= 180) score += 1
  if (keywords) score += 2
  if (link) score += 2
  if (emojis >= 4) score += 1
  if (bolds >= 2) score += 1
  if (/🚨|🛍️|🤩|⏰|🔥/.test(raw)) score += 1

  // Precisa de sinal de divulgação (keyword ou link) — tamanho/emoji sozinhos não bastam
  if (!keywords && !link) return false
  return score >= 4
}

function numberedLooksLikeQualAnswers(text) {
  const lines = String(text || "").split(/\n+/)
  let hits = 0
  for (const line of lines) {
    const m = line.match(/^\s*([1-4])\s*[-).:]?\s*(.+)$/)
    if (!m) continue
    const body = m[2] || ""
    if (
      /atacado|varejo|f[ií]sica|online|mil|fatur|tr[aá]fego|invest|n[aã]o|sim/i.test(body) ||
      body.trim().length >= 3
    ) {
      hits += 1
    }
  }
  return hits >= 3
}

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
    // Freestyle: tipo de negócio fora do binário atacado/varejo (ex.: aluguel de roupa)
    if (/aluguel|brech[oó]|confec[cç]|atelier|ateli[eê]|trabalho\s+com|revend/.test(n)) {
      return "outro"
    }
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
    if (/pe[cç]as/.test(n) && !/fatur|mensal|\/\s*m[eê]s|por\s*m[eê]s/.test(n)) {
      return { value: null, ambiguo: true, label: "ambíguo (peças)" }
    }
    // Não confundir investimento em tráfego / preço de peça com faturamento
    if (
      /tr[aá]fego|an[uú]ncio|meta\s*ads|facebook\s*ads|investi|invisti|gastei|or[cç]amento\s+de\s+ads/.test(n) &&
      !/fatur|faturamento|vendas?\s+de|giro|mensal/.test(n)
    ) {
      return null
    }
    if (
      /r\$\s*\d+[\d.,]*\s*(a\s*pe[cç]a|\/\s*pe[cç]a|a\s*unidade)/.test(n) ||
      /pe[cç]a\s+(sai|fica|custa|por)\s*a?\s*r\$/.test(n) ||
      /a\s+partir\s+de\s+r\$\s*\d+/.test(n) ||
      /plano|997|mensalidade|trimestral/.test(n)
    ) {
      return null
    }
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
    // Preferir linhas que falam de faturamento/mensal; só depois varrer o resto
    const fatFirst = blob.filter((line) =>
      /fatur|mensal|por\s*m[eê]s|\/\s*m[eê]s|giro|vendas?\s+de|acima\s+de\s+\d|at[eé]\s+\d+\s*mil/.test(
        normalizeText(line),
      ),
    )
    const ordered = [...fatFirst, ...blob.filter((l) => !fatFirst.includes(l))]
    for (const line of ordered) {
      const f = pickFat(line)
      if (f && f.value != null) {
        result.faturamento_mensal = f.value
        result.faturamento_ambiguo = f.ambiguo
        result.faturamento = f.label
        break
      }
      if (f?.ambiguo && !result.faturamento_ambiguo) {
        result.faturamento_ambiguo = true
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

  // Freestyle: ≥3 respostas textuais distintas às perguntas (mesmo fora do padrão).
  const freestyle = countFreestyleQualAnswers(blob)
  result.freestyleAnswerCount = freestyle
  if (freestyle > result.answeredCount) result.answeredCount = freestyle

  return result
}

/** Linhas que parecem resposta (não pergunta, não eco de anúncio, não saudação). */
function isAnswerLikeLine(line) {
  const t = String(line || "").trim()
  if (t.length < 3 || t.length > 280) return false
  if (AD_ECHO_RE.test(t)) return false
  if (isBroadcastListMessage(t)) return false
  if (/^(oi|ol[aá]|bom\s+dia|boa\s+tarde|boa\s+noite|ok|certo|pode|sim|n[aã]o|obrigad)/i.test(t) && t.length < 18) {
    return false
  }
  // Pergunta do lead para nós → não conta como resposta às 4Q
  if (/\?\s*$/.test(t) && /(voc[eê]|atende|tem\s+um\s+plano|como\s+funciona)/i.test(t)) return false
  if (ASK_PRICE_RE.test(t) && /\?/.test(t)) return false
  return true
}

/**
 * Conta respostas textuais soltas (≥3 linhas/segmentos = completo para FU QUAL).
 * Ex.: "trabalho com aluguel" + "loja física" + "já investi".
 */
function countFreestyleQualAnswers(texts) {
  const lines = []
  for (const t of texts || []) {
    for (const part of String(t || "").split(/\n+/)) {
      const s = part.trim()
      if (!s) continue
      // "1. texto" → usa o texto
      const m = s.match(/^\s*[1-4]\s*[-).:]?\s*(.+)$/)
      lines.push(m ? m[1].trim() : s)
    }
  }
  const seen = new Set()
  let count = 0
  for (const line of lines) {
    if (!isAnswerLikeLine(line)) continue
    const key = normalizeText(line).slice(0, 80)
    if (!key || seen.has(key)) continue
    seen.add(key)
    count += 1
    if (count >= 4) break
  }
  return count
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
  countFreestyleQualAnswers,
  isBroadcastListMessage,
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
  BROADCAST_KEYWORD_RE,
  BROADCAST_LINK_RE,
  BROADCAST_SQL_RE,
}

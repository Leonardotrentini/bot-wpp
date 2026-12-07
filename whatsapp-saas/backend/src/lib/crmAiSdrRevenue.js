/**
 * Extração de FATURAMENTO MENSAL pelo modelo (saída estruturada via tool forçada).
 *
 * Regras:
 *  - Considera SOMENTE mensagens do LEAD (nunca notas [SDR], mensagens nossas, "mínimo", regras da Vesto).
 *  - Sem número dito pelo lead ("baixo", "pouco") → valor null (o SDR pergunta pelas faixas).
 *  - Faixa ("120, 150 mil", "entre 20 e 40 mil") → valor_mensal = MENOR valor (decisão) + faixa guardada.
 *  - Anti-invenção: o valor precisa aparecer NUMERICAMENTE no trecho citado (fonte_texto), e o trecho precisa
 *    existir literalmente numa mensagem do lead. Caso contrário vira null.
 */
const { callSdrModel, FALLBACK_MODEL, anthropicConfigured } = require("./crmAiAnthropic")

const TOOL_NAME = "registrar_faturamento"

const TOOL = {
  type: "function",
  function: {
    name: TOOL_NAME,
    description:
      "Registra o faturamento MENSAL dito pelo lead. Use null quando o lead não disse um número de faturamento mensal.",
    parameters: {
      type: "object",
      properties: {
        valor_mensal: {
          type: ["number", "null"],
          description:
            "Faturamento mensal em reais. Se o lead deu uma faixa, o MENOR valor da faixa. null se não houve número.",
        },
        faixa: {
          type: ["string", "null"],
          description: 'Faixa como o lead disse (ex.: "120 a 150 mil"), ou null.',
        },
        fonte_texto: {
          type: ["string", "null"],
          description: "Trecho EXATO, copiado da mensagem do LEAD, onde ele diz o faturamento. null se valor_mensal é null.",
        },
        confianca: { type: "string", enum: ["alta", "media", "baixa"] },
      },
      required: ["valor_mensal", "faixa", "fonte_texto", "confianca"],
    },
  },
}

const SYSTEM = `Você extrai o FATURAMENTO MENSAL (R$/mês) de mensagens de um lead de moda no WhatsApp.
Você recebe SOMENTE falas do lead. Responda SEMPRE e SOMENTE chamando a ferramenta ${TOOL_NAME} (obrigatório, mesmo quando o valor for null).
Regras:
- Faturamento = quanto a empresa FATURA/VENDE por mês. NÃO é: investimento em tráfego/anúncio, preço de peça, número de seguidores, número de peças, preço de plano, idade da marca.
- Aceite formatos: "60 mil", "40k", "3.000", "3 mil", "R$ 40.000", "40.000 mes", "uns 100 mil", respostas de 1 linha logo após a pergunta de faturamento (ex.: "60 mil meia" = 60 mil).
- Se o lead só descreveu qualitativamente ("baixo", "pouco", "estamos começando") → valor_mensal=null, faixa=null.
- Se deu faixa ("120, 150 mil", "entre 20 e 40 mil", "de 10 a 20") → valor_mensal = MENOR valor, faixa = texto da faixa.
- "Menos de 5 mil" / "até 5 mil" → valor_mensal=5000, faixa="até 5 mil".
- "acima de 20 mil" → valor_mensal=20000, faixa="acima de 20 mil".
- Se há várias menções, use a mais recente que seja claramente faturamento mensal.
- fonte_texto deve ser um trecho copiado LITERALMENTE da fala do lead. Nunca invente nem calcule (não multiplique peças × preço).
- Na dúvida, null.`

function normText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

/** Candidatos numéricos (em reais) que um trecho pode representar. */
function moneyCandidates(text) {
  const t = normText(text).replace(/r\$\s*/g, "")
  const out = new Set()
  const re = /(\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)\s*(mil|k)?/g
  let m
  while ((m = re.exec(t)) !== null) {
    const raw = m[1]
    const suffix = m[2]
    let n
    if (/^\d{1,3}(\.\d{3})+$/.test(raw)) n = Number(raw.replace(/\./g, ""))
    else n = Number(raw.replace(",", "."))
    if (!Number.isFinite(n)) continue
    if (suffix) n *= 1000
    out.add(Math.round(n))
    // "3.000" lido como 3 mil já coberto; "3,5 mil" → 3500 coberto pelo suffix
  }
  // faixa "120, 150 mil" / "20 a 40 mil" → número sem sufixo herda o "mil" do último
  const range = t.match(/(\d+(?:[.,]\d+)?)\s*(?:,|a|e|-|ate)\s*(\d+(?:[.,]\d+)?)\s*(mil|k)\b/)
  if (range) {
    out.add(Math.round(Number(range[1].replace(",", ".")) * 1000))
    out.add(Math.round(Number(range[2].replace(",", ".")) * 1000))
  }
  return [...out]
}

function validateExtraction(raw, leadTexts) {
  const none = { valor_mensal: null, faixa: null, fonte_texto: null, confianca: "baixa", rejeitado: null }
  if (!raw || raw.valor_mensal == null) return { ...none, confianca: raw?.confianca || "baixa" }
  const valor = Number(raw.valor_mensal)
  const fonte = String(raw.fonte_texto || "").trim()
  if (!Number.isFinite(valor) || valor <= 0 || !fonte) return { ...none, rejeitado: "sem_valor_ou_fonte" }
  const nFonte = normText(fonte)
  const inLead = leadTexts.some((t) => normText(t).includes(nFonte))
  if (!inLead) return { ...none, rejeitado: "fonte_nao_esta_nas_falas_do_lead" }
  if (!moneyCandidates(fonte).some((c) => Math.abs(c - valor) <= Math.max(1, valor * 0.001))) {
    return { ...none, rejeitado: "valor_nao_aparece_no_trecho" }
  }
  return {
    valor_mensal: Math.round(valor),
    faixa: raw.faixa ? String(raw.faixa).slice(0, 80) : null,
    fonte_texto: fonte.slice(0, 200),
    confianca: ["alta", "media", "baixa"].includes(raw.confianca) ? raw.confianca : "media",
    rejeitado: null,
  }
}

/**
 * @param {string[]} leadMessages — SOMENTE falas do lead (ordem cronológica)
 * @returns {Promise<{valor_mensal:number|null, faixa:string|null, fonte_texto:string|null, confianca:string, rejeitado:string|null, costUsd?:number}>}
 */
async function extractRevenueFromLead(leadMessages) {
  const msgs = (leadMessages || []).map((m) => String(m || "").trim()).filter(Boolean).slice(-40)
  const none = { valor_mensal: null, faixa: null, fonte_texto: null, confianca: "baixa", rejeitado: null }
  if (!msgs.length) return none
  // Pré-filtro barato: sem nenhum dígito/“mil”/“k” nas falas do lead não há como existir valor.
  if (!msgs.some((m) => /\d|\bmil\b|\d\s*k\b/i.test(m))) return none
  if (!anthropicConfigured()) return { ...none, rejeitado: "anthropic_nao_configurada" }

  const content = msgs.map((m, i) => `[${i + 1}] ${m.slice(0, 600)}`).join("\n")
  let raw = null
  let call = null
  let costUsd = 0
  // O modelo não aceita tool_choice forçado → tool_choice auto + até 2 tentativas.
  for (let attempt = 0; attempt < 2 && !call; attempt++) {
    const res = await callSdrModel({
      model: FALLBACK_MODEL,
      systemBlocks: [{ type: "text", text: SYSTEM }],
      messages: [{ role: "user", content: `Falas do lead (cronológicas):\n${content}\n\nChame ${TOOL_NAME}.` }],
      tools: [TOOL],
      toolChoice: { type: "auto" },
      maxTokens: 400,
    })
    costUsd += res.costUsd || 0
    call = (res.toolCalls || []).find((c) => c.function?.name === TOOL_NAME) || null
  }
  if (call) {
    try {
      raw = JSON.parse(call.function.arguments || "{}")
    } catch {
      raw = null
    }
  } else {
    return { ...none, rejeitado: "modelo_nao_chamou_ferramenta", costUsd }
  }
  const valid = validateExtraction(raw, msgs)
  return { ...valid, costUsd }
}

function parseCf(v) {
  try {
    return typeof v === "string" ? JSON.parse(v || "{}") : { ...(v || {}) }
  } catch {
    return {}
  }
}

/**
 * Lê as falas do lead, extrai o faturamento (só se as últimas falas têm número) e grava na ficha
 * (customFields.faturamento_mensal/_faixa/_fonte) + nota [SDR] — somente quando muda.
 * Erro do modelo nunca derruba a resposta: devolve o que já estava salvo.
 */
async function syncRevenueFromLead(prisma, conversation, { dryRun = false } = {}) {
  const contact = await prisma.crmContact.findUnique({
    where: { id: conversation.contactId },
    select: { customFields: true },
  })
  const cf = parseCf(contact?.customFields)
  const stored = cf.faturamento_mensal
    ? { valor_mensal: Number(cf.faturamento_mensal), faixa: cf.faturamento_faixa || null, fonte_texto: cf.faturamento_fonte || null }
    : { valor_mensal: null, faixa: null, fonte_texto: null }

  const rows = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id, fromMe: false },
    orderBy: { timestamp: "desc" },
    take: 40,
    select: { body: true },
  })
  const leadTexts = rows.map((r) => String(r.body || "").trim()).filter(Boolean).reverse()
  const recentHasNumber = leadTexts.slice(-3).some((m) => /\d|\bmil\b/i.test(m))
  if (!recentHasNumber) return stored

  let ext
  try {
    ext = await extractRevenueFromLead(leadTexts)
  } catch (err) {
    console.warn("[ai-sdr] revenue extract:", err?.message || err)
    return stored
  }
  if (ext.valor_mensal == null) return stored
  if (ext.valor_mensal === stored.valor_mensal && (ext.faixa || null) === (stored.faixa || null)) return stored
  if (!dryRun) {
    try {
      cf.faturamento_mensal = ext.valor_mensal
      if (ext.faixa) cf.faturamento_faixa = ext.faixa
      else delete cf.faturamento_faixa
      cf.faturamento_fonte = ext.fonte_texto
      await prisma.crmContact.update({ where: { id: conversation.contactId }, data: { customFields: cf } })
      const { appendSdrNote } = require("./crmAiSdrNotes")
      await appendSdrNote(prisma, {
        contactId: conversation.contactId,
        note: `Faturamento: R$ ${ext.valor_mensal.toLocaleString("pt-BR")}/mês${ext.faixa ? ` (faixa "${ext.faixa}")` : ""} — lead disse: "${ext.fonte_texto}"`,
      })
    } catch (err) {
      console.warn("[ai-sdr] revenue save:", err?.message || err)
    }
  }
  return ext
}

module.exports = { syncRevenueFromLead, extractRevenueFromLead, validateExtraction, moneyCandidates, normText }

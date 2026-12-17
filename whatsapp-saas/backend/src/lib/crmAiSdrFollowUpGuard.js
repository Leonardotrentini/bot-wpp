/**
 * Proteções do follow-up do SDR (casos Joyce e Nay, dez/2026).
 *
 * O follow-up mandava ao lead QUALQUER texto que o modelo escrevesse. Quando o modelo decidia não enviar,
 * a explicação dele ("nota interna: não enviar…") ia para o WhatsApp do lead, às vezes cortada no meio.
 *
 *  1. O follow-up responde num formato fixo (enviar sim/não). Fora do formato = não sai nada.
 *  2. Trava antes de todo envio: texto com cara de nota interna não sai.
 *  3. Pausa por data: o lead disse "só em janeiro" → nenhum follow-up até lá, mesmo que ele volte a escrever.
 */

const PAUSE_KEY = "sdr_fu_pausado_ate"
const PAUSE_REASON_KEY = "sdr_fu_pausado_motivo"
const MAX_PAUSE_DAYS = 365

const FU_OUTPUT_CONTRACT = `FORMATO DE SAÍDA DO FOLLOW-UP (obrigatório): responda SOMENTE com um objeto JSON, sem nada antes ou depois:
{"enviar": true, "mensagem": "texto exato que o lead vai ler", "motivo": "", "ate": null}
- "mensagem" é só o texto do WhatsApp para o lead. Nunca coloque nela explicação, análise, título ou nota para a equipe.
- Se NÃO for hora de escrever (o lead disse que agora não, pediu para falar depois, pediu para parar, recusou ou já combinou o próximo passo), use "enviar": false, "mensagem": "" e explique curto em "motivo".
- "ate": se o lead indicou quando retomar (ex.: "em janeiro", "depois do dia 20"), a data em AAAA-MM-DD; senão null.`

const FU_REPLY_PUSH = "Responda só com o JSON do formato de saída do follow-up."

/** JSON do modelo: tolera cerca de código, texto em volta e quebra de linha crua dentro de string. */
function parseLooseJson(text) {
  const raw = String(text || "")
  const start = raw.indexOf("{")
  const end = raw.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  const body = raw.slice(start, end + 1)
  try {
    return JSON.parse(body)
  } catch {
    /* tenta corrigir quebras de linha cruas */
  }
  let out = ""
  let inString = false
  let escaped = false
  for (const ch of body) {
    if (inString && !escaped && (ch === "\n" || ch === "\r" || ch === "\t")) {
      out += ch === "\n" ? "\\n" : ch === "\t" ? "\\t" : ""
      continue
    }
    if (ch === '"' && !escaped) inString = !inString
    escaped = ch === "\\" && !escaped
    out += ch
  }
  try {
    return JSON.parse(out)
  } catch {
    return null
  }
}

/** Data da pausa (AAAA-MM-DD) válida, futura e em até 1 ano; senão null. */
function normalizePauseDate(value, now = new Date()) {
  const m = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return null
  const ymd = `${m[1]}-${m[2]}-${m[3]}`
  const at = new Date(`${ymd}T00:00:00-03:00`)
  if (Number.isNaN(at.getTime())) return null
  // 31/02 e afins: o Date "anda" para o mês seguinte; aqui é recusado.
  if (new Date(`${ymd}T12:00:00Z`).toISOString().slice(0, 10) !== ymd) return null
  if (at <= now || at.getTime() - now.getTime() > MAX_PAUSE_DAYS * 86400e3) return null
  return ymd
}

/** Lê a decisão do follow-up. null = fora do formato (não enviar). */
function parseFollowUpOutput(text) {
  const obj = parseLooseJson(text)
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.enviar !== "boolean") return null
  const mensagem = typeof obj.mensagem === "string" ? obj.mensagem.trim() : ""
  if (obj.enviar && !mensagem) return null
  return {
    enviar: obj.enviar,
    mensagem: obj.enviar ? mensagem : "",
    motivo: String(obj.motivo || "").trim().slice(0, 300),
    ate: normalizePauseDate(obj.ate),
  }
}

const LEAK_ALWAYS = [
  [/\bnota interna\b|\buso interno\b/i, "nota interna"],
  [/\bn[aã]o_enviar\b|^\W*n[aã]o enviar\b/im, "não enviar"],
  [/\b(nota|aviso|mensagem|recado)\b.{0,30}\b(s[oó]|somente|apenas)\s+(para|pra)\s+a\s+equipe\b/i, "só para a equipe"],
  [/^\s*\[/, "começa com colchete"],
  [/^\s*(```|\{\s*")/, "código"],
]
const LEAK_FOLLOW_UP = [
  [/\b(s[oó]|somente|apenas)\s+(para|pra)\s+a\s+equipe\b/i, "só para a equipe"],
  [/\bfollow-?\s?up\s+(toque|\d)|\b(sem|este|esse|novo|pr[oó]ximo|enviar|mandar|pausar|encerrar)\s+(o\s+)?follow-?\s?up\b/i, "fala de follow-up"],
  [/\b(o|a|este|esta|esse|essa)\s+lead\s+(disse|pediu|falou|informou|mencionou|solicitou|sinalizou|recusou|respondeu)\b/i, "fala do lead em 3ª pessoa"],
  [/^\s*\*\*/m, "título em markdown"],
]

/** Motivo pelo qual este texto parece nota interna (e não pode ir ao lead), ou null. */
function internalLeakReason(text, { followUp = false } = {}) {
  const raw = String(text || "")
  for (const [re, why] of followUp ? [...LEAK_ALWAYS, ...LEAK_FOLLOW_UP] : LEAK_ALWAYS) {
    if (re.test(raw)) return why
  }
  return null
}

/** Resposta cortada no limite: fica só até a última frase completa ("" se não houver nenhuma). */
function trimToCompleteSentence(text) {
  const m = String(text || "").match(/^[\s\S]*[.!?…](?=\s|$)/)
  return m ? m[0].trim() : ""
}

function parseCf(raw) {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw || "{}") : raw
    return v && typeof v === "object" && !Array.isArray(v) ? { ...v } : {}
  } catch {
    return {}
  }
}

/** Data até quando o follow-up está pausado (AAAA-MM-DD), ou null se não há pausa valendo. */
function pausedUntil(customFields, now = new Date()) {
  const m = String(parseCf(customFields)[PAUSE_KEY] || "").match(/^\d{4}-\d{2}-\d{2}/)
  if (!m) return null
  const at = new Date(`${m[0]}T00:00:00-03:00`)
  return !Number.isNaN(at.getTime()) && at > now ? m[0] : null
}

/** Lê do banco (a conversa em mãos pode ter sido carregada antes da pausa). */
async function followUpPausedUntil(prisma, { contactId, contact }) {
  const fresh = contactId
    ? await prisma.crmContact.findUnique({ where: { id: contactId }, select: { customFields: true } }).catch(() => null)
    : null
  return pausedUntil((fresh || contact)?.customFields)
}

/** Grava (ou tira, com ate=null) a pausa e cancela os follow-ups pendentes da conversa. */
async function setFollowUpPause(prisma, { conversation, ate, motivo = "" }) {
  const contactId = conversation.contactId
  const row = await prisma.crmContact.findUnique({ where: { id: contactId }, select: { customFields: true } })
  const cf = parseCf(row?.customFields)
  if (ate) {
    cf[PAUSE_KEY] = ate
    cf[PAUSE_REASON_KEY] = String(motivo || "").slice(0, 200)
  } else {
    delete cf[PAUSE_KEY]
    delete cf[PAUSE_REASON_KEY]
  }
  await prisma.crmContact.update({ where: { id: contactId }, data: { customFields: cf } })
  const br = ate ? ate.split("-").reverse().join("/") : null
  await require("./crmAiSdrNotes").appendSdrNote(prisma, {
    contactId,
    note: ate ? `Follow-up pausado até ${br}${motivo ? `: ${String(motivo).slice(0, 200)}` : ""}` : "Pausa do follow-up retirada",
  })
  if (ate) await require("./crmAiSdrFollowUp").cancelPendingFollowUps(prisma, conversation.id, `pausado_ate_${ate}`)
  await require("./crmAiSdrLearning").trackEvent(prisma, {
    conversationId: conversation.id,
    contactId,
    userId: conversation.userId,
    type: ate ? "fu_paused" : "fu_resumed",
    payload: { ate: ate || null, motivo: String(motivo || "").slice(0, 200) },
  })
}

module.exports = {
  PAUSE_KEY,
  FU_OUTPUT_CONTRACT,
  FU_REPLY_PUSH,
  parseFollowUpOutput,
  normalizePauseDate,
  internalLeakReason,
  trimToCompleteSentence,
  pausedUntil,
  followUpPausedUntil,
  setFollowUpPause,
}

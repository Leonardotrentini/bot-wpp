/**
 * candidatos_marcacao (somente leitura): contatos com sinais de que precisam de marcação.
 *
 * - venda: lead mandou imagem/PDF; palavras de pagamento (pix, paguei, comprovante, transferi,
 *   pago, segue); valores em R$ na fala do lead.
 * - orcamento: atendente mandou valor (R$), de preferência com "total/pedido/orçamento/valor/fica".
 * - qualificado: lead respondeu ≥ N vezes depois da 1ª resposta do atendente (N por conta,
 *   SCANNER_CONTA_CONFIG; default 2) e o contato ainda não tem a tag QUALIFICADO.
 */

const { normalizeMessageMediaKind } = require("../../lib/crmCore")
const { maskPhone, formatSp, truncateText } = require("./mask")
const { resolveLeadOrigin, loadFirstLeadMessages } = require("./origin")

const PAY_RE = /\b(pix|paguei|pagamento feito|comprovante|transferi|transferido|pago|segue)\b/i
const MONEY_RE = /R\$\s?\d[\d.]*(?:,\d{1,2})?/gi
const QUOTE_WORDS_RE = /\b(total|pedido|or[cç]amento|valor|fica|ficou|sai por|frete)\b/i
const DUP_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

function parseMoney(str) {
  const digits = String(str).replace(/R\$\s?/i, "").replace(/\s/g, "")
  let n
  if (/,\d{1,2}$/.test(digits)) n = Number(digits.replace(/\./g, "").replace(",", "."))
  else if (/\.\d{1,2}$/.test(digits) && !/\.\d{3}$/.test(digits)) n = Number(digits.replace(/,/g, ""))
  else n = Number(digits.replace(/[.,]/g, ""))
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null
}

function extractMoney(body) {
  const out = []
  for (const m of String(body || "").matchAll(MONEY_RE)) {
    const v = parseMoney(m[0])
    if (v != null) out.push(v)
  }
  return out
}

/**
 * Sinais de UMA conversa. messages = ordenadas por timestamp asc
 * ({ id, fromMe, type, body, timestamp }).
 */
function detectSignals(messages, { minRespostasLead = 2 } = {}) {
  const venda = []
  const orcamento = []
  for (const m of messages) {
    const kind = normalizeMessageMediaKind(m.type)
    const body = String(m.body || "")
    const money = extractMoney(body)
    if (!m.fromMe) {
      const sinais = []
      if (kind === "image" || kind === "document") sinais.push(kind === "image" ? "lead enviou imagem" : "lead enviou documento/PDF")
      const pay = body.match(PAY_RE)
      if (pay) sinais.push(`palavra de pagamento: "${pay[0].toLowerCase()}"`)
      if (money.length) sinais.push(`valor citado pelo lead: ${money.join(", ")}`)
      if (sinais.length) venda.push({ m, sinais, valores: money })
    } else if (money.length) {
      const forte = QUOTE_WORDS_RE.test(body)
      orcamento.push({ m, sinais: [`atendente mandou valor ${money.join(", ")}${forte ? " (com total/pedido/valor)" : ""}`], valores: money, forte })
    }
  }

  let qualificado = null
  const firstLead = messages.findIndex((m) => !m.fromMe)
  if (firstLead !== -1) {
    const firstReply = messages.findIndex((m, i) => i > firstLead && m.fromMe)
    if (firstReply !== -1) {
      const after = messages.slice(firstReply + 1).filter((m) => !m.fromMe)
      if (after.length >= minRespostasLead) {
        qualificado = {
          respostas_lead_apos_atendente: after.length,
          evidencia: after[minRespostasLead - 1],
        }
      }
    }
  }
  return { venda, orcamento, qualificado }
}

function evidenceRow(m, sinais) {
  return {
    message_id: m.id,
    horario: formatSp(m.timestamp),
    horario_iso: m.timestamp?.toISOString?.() || null,
    autor: m.fromMe ? "atendente" : "lead",
    tipo: normalizeMessageMediaKind(m.type) || m.type || "text",
    trecho: m.body ? truncateText(String(m.body).trim(), 160) : null,
    sinais,
  }
}

function parseDay(v, end) {
  if (!v) return null
  const s = String(v).trim()
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T${end ? "23:59:59.999" : "00:00:00.000"}-03:00`) : new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

async function candidatosMarcacaoCore({ db, accountId, args = {}, cfg }) {
  const desde = parseDay(args.desde, false)
  const ate = parseDay(args.ate, true)
  if (!desde || !ate) return { erro: "desde e ate são obrigatórios (YYYY-MM-DD)." }
  const tipo = args.tipo ? String(args.tipo) : null
  if (tipo && !["venda", "orcamento", "qualificado"].includes(tipo)) {
    return { erro: "tipo deve ser venda | orcamento | qualificado" }
  }
  const limite = Math.min(100, Math.max(1, Number(args.limite) || 30))
  const minRespostasLead = cfg.qualificado_min_respostas_lead

  const msgs = await db.crmMessage.findMany({
    where: { userId: accountId, timestamp: { gte: desde, lte: ate } },
    select: { id: true, conversationId: true, fromMe: true, type: true, body: true, timestamp: true },
    orderBy: { timestamp: "asc" },
    take: 40000,
  })
  const byConvo = new Map()
  for (const m of msgs) {
    if (!byConvo.has(m.conversationId)) byConvo.set(m.conversationId, [])
    byConvo.get(m.conversationId).push(m)
  }
  const convoIds = [...byConvo.keys()]
  if (!convoIds.length) return { total: 0, retornados: 0, candidatos: [], criterios: { qualificado_min_respostas_lead: minRespostasLead } }

  const convos = await db.crmConversation.findMany({
    where: {
      id: { in: convoIds },
      userId: accountId,
      NOT: { remoteJid: { endsWith: "@g.us" } },
      contact: { archived: false },
    },
    include: { contact: { include: { tags: { include: { tag: true } } } } },
  })
  const contactIds = convos.map((c) => c.contactId)
  const [acts, marks, firstMsgs] = await Promise.all([
    db.crmContactActivity.findMany({
      where: { userId: accountId, contactId: { in: contactIds }, type: { in: ["quote_saved", "purchase_confirmed"] } },
      orderBy: { createdAt: "asc" },
    }),
    db.scannerMarcacao
      ? db.scannerMarcacao
          .findMany({ where: { contaId: accountId, contatoId: { in: contactIds }, dryRun: false, desfeitoEm: null } })
          .catch(() => [])
      : [],
    loadFirstLeadMessages(db, accountId, convos.map((c) => c.id)),
  ])
  const actsBy = new Map()
  for (const a of acts) {
    if (!actsBy.has(a.contactId)) actsBy.set(a.contactId, [])
    actsBy.get(a.contactId).push(a)
  }
  const marksBy = new Map()
  for (const m of marks) marksBy.set(m.contatoId, (marksBy.get(m.contatoId) || 0) + 1)

  const out = []
  for (const convo of convos) {
    const contact = convo.contact
    const sig = detectSignals(byConvo.get(convo.id) || [], { minRespostasLead })
    const tags = (contact.tags || []).map((t) => t.tag?.name).filter(Boolean)
    const temQualificado = tags.some((t) => String(t).trim().toUpperCase() === "QUALIFICADO")
    const contactActs = actsBy.get(contact.id) || []
    const quote = [...contactActs].reverse().find((a) => a.type === "quote_saved") || null
    const vendas = contactActs.filter((a) => a.type === "purchase_confirmed")

    const tipos = []
    const motivos = []
    const evid = []
    const valores = new Set()
    let prioridade = 0

    if ((!tipo || tipo === "venda") && sig.venda.length) {
      const lastEvidence = sig.venda[sig.venda.length - 1].m.timestamp
      const jaTemVendaPerto = vendas.some(
        (v) => Math.abs(new Date(v.createdAt).getTime() - new Date(lastEvidence).getTime()) <= DUP_WINDOW_MS,
      )
      tipos.push("venda")
      motivos.push(
        `venda: ${sig.venda.length} sinal(is) do lead${jaTemVendaPerto ? " — já existe venda registrada perto dessas datas" : ""}`,
      )
      for (const s of sig.venda) {
        evid.push(evidenceRow(s.m, s.sinais))
        s.valores.forEach((v) => valores.add(v))
      }
      prioridade += jaTemVendaPerto ? 5 : 30 + sig.venda.length
      if (sig.venda.some((s) => normalizeMessageMediaKind(s.m.type))) prioridade += 10
    }
    if ((!tipo || tipo === "orcamento") && sig.orcamento.length) {
      tipos.push("orcamento")
      motivos.push(`orçamento: atendente citou valor ${sig.orcamento.length}x${quote ? " — contato já tem orçamento" : ""}`)
      for (const s of sig.orcamento) {
        evid.push(evidenceRow(s.m, s.sinais))
        s.valores.forEach((v) => valores.add(v))
      }
      prioridade += quote ? 2 : 15 + (sig.orcamento.some((s) => s.forte) ? 5 : 0)
    }
    if ((!tipo || tipo === "qualificado") && sig.qualificado && !temQualificado) {
      tipos.push("qualificado")
      motivos.push(
        `qualificado: lead respondeu ${sig.qualificado.respostas_lead_apos_atendente}x após a 1ª resposta do atendente (mínimo ${minRespostasLead})`,
      )
      evid.push(evidenceRow(sig.qualificado.evidencia, ["resposta do lead que atinge o critério de qualificado"]))
      prioridade += 5
    }
    if (!tipos.length) continue

    const origem = resolveLeadOrigin(contact, firstMsgs.get(convo.id) || null, cfg)
    evid.sort((a, b) => String(a.horario_iso).localeCompare(String(b.horario_iso)))
    out.push({
      contato_id: contact.id,
      conversation_id: convo.id,
      nome: contact.name || contact.pushName || "Sem nome",
      telefone: maskPhone(contact.phone),
      tipos,
      motivos,
      prioridade,
      ...origem,
      valores_citados: [...valores],
      evidencias: evid.slice(0, 12),
      ja_marcado: {
        qualificado: temQualificado,
        orcamento: quote ? { valor: Number(quote.payload?.amount) || null, data: formatSp(quote.createdAt) } : null,
        vendas: vendas.map((v) => ({ valor: Number(v.payload?.amount) || null, data: formatSp(v.createdAt) })),
        marcacoes_scanner_ativas: marksBy.get(contact.id) || 0,
        tags,
      },
    })
  }

  out.sort((a, b) => b.prioridade - a.prioridade)
  return {
    total: out.length,
    retornados: Math.min(limite, out.length),
    criterios: {
      qualificado_min_respostas_lead: minRespostasLead,
      config_personalizada: Boolean(cfg.personalizado),
      nota: "Sinais calculados só com as mensagens dentro de desde/ate.",
    },
    candidatos: out.slice(0, limite),
  }
}

module.exports = { candidatosMarcacaoCore, detectSignals, extractMoney, parseMoney }

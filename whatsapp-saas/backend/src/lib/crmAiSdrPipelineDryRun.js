/**
 * Dry-run do pipeline — sem abertura 01/02/03; pedir_ligacao só ≥15k + plano visto/aceito.
 */

const {
  VESTO_USER_ID,
  phoneMatchesBlocked,
  normalizePhone,
  HUMAN_TAG,
  EXCLUDED_STAGES,
  PIPELINE_MAX_PER_DAY,
  PIPELINE_WINDOW_START,
  PIPELINE_WINDOW_END,
  PIPELINE_GAP_MS,
  DISQUALIFY_REVENUE,
} = require("./crmAiSdrConfig")

const AUTO_EXCLUDE_STAGES = new Set(
  [
    "fechado",
    "agendado",
    "consultoria (downsell)",
    "consultoria",
    "reunião realizada",
    "reuniao realizada",
    "descarte",
  ].map((s) => s.toLowerCase()),
)

const BOT_SOURCES = new Set(["sdr", "ai_sdr", "ai", "flow", "agent_media"])
const THIN_REPLY = /^(sim+|ok+|bom+|oi+|oii+|olá|ola|show+|valeu|obrigad[oa]|entendi|blz|beleza|tá|ta|hmm+|uhum|sss+|kk+|haha+|👍|🙂|😊|.\s*){1,3}$/i

function priorityScore(row) {
  let s = 0
  if (row.action === "pedir_ligacao") s += 2000
  if (row.action === "pedir_ligacao_ou_aguardar_raul") s += 1800
  if (row.revenueOk && row.planSeen) s += 500
  if (row.lastMessageFrom === "lead") s += 400
  if (row.hasRespondedTag) s += 200
  if (row.lastMessageAt) s += new Date(row.lastMessageAt).getTime() / 1e12
  return s
}

function parseCustomFields(cf) {
  try {
    return typeof cf === "string" ? JSON.parse(cf || "{}") : { ...(cf || {}) }
  } catch {
    return {}
  }
}

function extractRevenueHint(notes, tags, msgsText) {
  const raw = `${notes || ""}\n${(tags || []).join(" ")}\n${msgsText || ""}`
  const blob = raw.toLowerCase()

  // Remover trechos que NÃO são faturamento (tráfego, seguidores, preço de plano/peça, perguntas nossas)
  const cleaned = blob
    .replace(/[^\n]*(tr[aá]fego|an[uú]ncio|meta\s*ads|facebook\s*ads|investi|invisti|gastei)[^\n]*/gi, " ")
    .replace(/[^\n]*([\d.,]+)\s*mil\s*seg(uidor)?[^\n]*/gi, " ")
    .replace(/[^\n]*seguidores?[^\n]*/gi, " ")
    .replace(/[^\n]*(r\$\s*)?997[^\n]*/gi, " ")
    .replace(/[^\n]*(r\$\s*)?1[.,]?500[^\n]*m[eê]s[^\n]*/gi, " ")
    .replace(/r\$\s*\d+[\d.,]*\s*(a\s*pe[cç]a|\/\s*pe[cç]a)[^\n]*/gi, " ")
    // faixas que NÓS perguntamos (não resposta do lead)
    .replace(/[^\n]*at[eé]\s*5\s*mil[^\n]*5[^\n]*20[^\n]*20\s*mil[^\n]*/gi, " ")
    .replace(/[^\n]*at[eé]\s*10\s*mil[^\n]*10[^\n]*20[^\n]*acima[^\n]*/gi, " ")
    // pergunta nossa sem resposta numérica na mesma linha
    .replace(/[^\n]*quanto[^\n]{0,40}fatura[^\n]{0,40}\?[^\n]*$/gim, (line) =>
      /\d+\s*mil|\d{2,3}[.,]\d{3}/i.test(line) ? line : " ",
    )
    .replace(/[^\n]*falta:\s*faturamento[^\n]*/gi, " ")

  const m =
    cleaned.match(/estimado\s*r\$?\s*([\d.,]+)\s*mil/i) ||
    cleaned.match(/faturamento[:\s]*(?:uns\s*|de\s*)?r\$?\s*([\d.,]+)\s*mil/i) ||
    cleaned.match(/fatur(?:a|amento)?[^\n]{0,50}?([\d.,]+)\s*mil/i) ||
    cleaned.match(/r\$\s*([\d.,]+)\s*mil\s*\/?\s*m[eê]s/i) ||
    cleaned.match(/([\d.,]+)\s*mil\s*(por\s*m[eê]s|\/m[eê]s|mensal)/i) ||
    cleaned.match(/(?:giro|vendas?\s+de)[^\n]{0,40}?([\d.,]+)\s*mil/i) ||
    // "Fatura hj em média 40.000 mes" / "média de faturamento entre 20 e 40 mil"
    cleaned.match(/fatur[^\n]{0,40}?([\d]{2,3})[.,](\d{3})\s*(?:mes|m[eê]s)?/i) ||
    cleaned.match(/entre\s*([\d.,]+)\s*e\s*([\d.,]+)\s*mil/i) ||
    cleaned.match(/([\d.,]+)\s*[–\-]\s*([\d.,]+)\s*mil/i) ||
    cleaned.match(/([\d.,]+)\s*,\s*([\d.,]+)\s*mil/i)
  if (m) {
    // ranges → pega o maior
    const a = Number(String(m[1]).replace(/\./g, "").replace(",", "."))
    const b = m[2] != null ? Number(String(m[2]).replace(/\./g, "").replace(",", ".")) : null
    if (m[0] && /fatur[^\n]{0,40}?[\d]{2,3}[.,]\d{3}/i.test(m[0]) && b != null && b < 1000) {
      // 40.000 → 40000
      const n = a * 1000 + b
      if (n >= 1000) return n
    }
    let n = b != null && Number.isFinite(b) ? Math.max(a, b) : a
    if (Number.isFinite(n) && n > 0 && n !== 997) {
      // "20 e 40 mil" → max 40 → *1000
      if (n < 500) n *= 1000
      return n
    }
  }

  // Estimativa peças × preço (ex.: 800 peças × 40) — preço típico de peça < R$500
  const pcs = cleaned.match(/(\d[\d.]{0,6})\s*pe[cç]as?[^\n]{0,40}?(?:r\$\s*|a\s*|x\s*|×\s*)(\d{1,3}(?:[.,]\d{1,2})?)/i)
  if (pcs) {
    const q = Number(String(pcs[1]).replace(/\D/g, ""))
    const price = Number(String(pcs[2]).replace(",", "."))
    if (q >= 10 && price >= 5 && price <= 500) {
      const est = q * price
      if (est >= 1000) return est
    }
  }

  // "R$ 25000" só colado a faturamento
  const m2 = cleaned.match(/fatur[^\n]{0,30}r\$\s*([\d.]+)/i)
  if (m2) {
    const n = Number(String(m2[1]).replace(/\./g, ""))
    if (n >= 1000 && n !== 997 && n !== 1500) return n
  }
  if ((tags || []).some((t) => /faturamento informado/i.test(t))) {
    if (/acima de 20|mais de 20|20 mil|\b15 mil|\b30 mil|\b40 mil|\b50 mil|\b100 mil/i.test(cleaned)) return 20000
  }
  return null
}

function planSeenOrAccepted(msgsText) {
  const t = String(msgsText || "").toLowerCase()
  const presented = /r\$?\s*997|997\s*\/\s*m[eê]s|plano trimestral|35\s*\/?\s*dia|r\$?\s*35/.test(t)
  const accepted =
    /bora|pode ser|fechado|quero sim|aceito|vamos|combinado|pode mandar|quero a liga|pode ligar|faz sentido/.test(t) &&
    presented
  return { presented, accepted: accepted || (presented && /qualificado|passado pro raul/.test(t)) }
}

function isThin(text) {
  const t = String(text || "").trim()
  if (!t) return true
  if (t.length <= 12 && !/\d{2,}/.test(t)) return true
  if (THIN_REPLY.test(t.replace(/\s+/g, " "))) return true
  if (/^entnde|^entendi|^ssim/i.test(t) && t.length < 40) return true
  return false
}

function paraphraseLead(text, notes) {
  const raw = String(text || "").trim().replace(/\s+/g, " ")
  if (!raw || isThin(raw)) {
    const fromNotes = String(notes || "").match(/\[SDR\]\s*([^\n]{20,120})/i)
    if (fromNotes) {
      const n = fromNotes[1].replace(/^IG[@:\s]*/i, "").slice(0, 100)
      // notes também não entram literais — só se parecer resumo útil
      if (n && !isThin(n) && !/já avisei|equipe|algu[eé]m vai te/i.test(n)) {
        return "a gente já tinha avançado um pouco na conversa"
      }
    }
    return null
  }
  // parafraseia SEM citar literal (proibido aspas de msgs curtas/sem conteúdo)
  const p = raw
  if (/atacado/i.test(p) && /varejo/i.test(p)) return "você comentou que trabalha com atacado e varejo"
  if (/atacado/i.test(p)) return "você me falou que o foco é atacado"
  if (/varejo/i.test(p)) return "você me falou que vende mais no varejo"
  if (/iniciando|começando|comecei/i.test(p)) return "você comentou que está começando agora"
  if (/tr[aá]fego|an[uú]ncio|meta|facebook/i.test(p)) return "você falou sobre tráfego/anúncio"
  if (/fatur|mil|pe[cç]as|pre[cç]o/i.test(p)) return "a gente já tocou no volume/faturamento"
  if (/instagram|@|ig\b/i.test(p)) return "você mandou o Instagram pra eu olhar"
  if (/loja|box|polo|online/i.test(p)) return "a gente falou de loja/online"
  if (/whats|atende|equipe|time/i.test(p)) return "a gente falou de quem atende o WhatsApp"
  if (/liga[cç][aã]o|call|agend/i.test(p)) return "a gente tinha falado de ligar/agendar"
  if (/consulta|interesse|quero|bora/i.test(p)) return "você mostrou interesse em seguir"
  // bot/handoff boilerplate ou texto curto sem gancho → sem citação
  if (/j[aá] avisei|algu[eé]m vai te|equipe|amigo|fica n[aã]o|entendo que voc[eê]/i.test(p)) {
    return "a gente tinha parado no meio da conversa"
  }
  if (p.length < 40) return "a gente tinha parado no meio da conversa"
  return "a gente já tinha avançado um pouco na conversa"
}

function igSnippet(cf, notes) {
  const ig = cf?.instagram || cf?.ig
  const handle = ig ? `@${String(ig).replace(/^@/, "")}` : null
  const fromNotes = String(notes || "")
  const seg =
    fromNotes.match(/([\d.,]+)\s*k\s*seguidor/i) ||
    fromNotes.match(/([\d.,]+)\s*seguidores/i) ||
    fromNotes.match(/seguidores[:\s]+([\d.,]+\s*k?)/i)
  const bio = fromNotes.match(/bio[:\s]+([^\n.]{10,80})/i)
  const parts = []
  if (handle) parts.push(handle)
  if (seg) {
    let followers = String(seg[1]).trim()
    if (/^\d+,\d$/.test(followers)) followers = `${followers}k` // "7,3" → "7,3k"
    if (!/seguidor/i.test(followers)) followers = `${followers} seguidores`
    parts.push(followers)
  }
  if (bio) parts.push(`bio: ${bio[1].trim()}`)
  if (!parts.length && handle) return `vi o ${handle}`
  if (!parts.length) return null
  return `olhei o ${parts.join(" · ")}`
}

const QUESTION_BANK = [
  {
    id: "av",
    q: "vocês vendem mais no atacado ou no varejo?",
    answered: (b) => /atacado|varejo|os dois|ambos/.test(b),
  },
  {
    id: "pcs",
    q: "quantas peças saem por mês, mais ou menos?",
    answered: (b) => /pe[cç]as|volume|unidades/.test(b) && /\d/.test(b),
  },
  {
    id: "ads",
    q: "já rodaram anúncio alguma vez?",
    answered: (b) => /an[uú]ncio|tr[aá]fego|meta\s*ads|facebook\s*ads|nunca\s+anunc|n[aã]o\s+rod/.test(b),
  },
  {
    id: "team",
    q: "quem atende o WhatsApp hoje — você ou tem time?",
    answered: (b) => /vendedora|equipe|time|eu\s+atendo|dona\s+atende|s[oó]\s+eu/.test(b),
  },
  {
    id: "ig",
    q: "me manda o @ do Instagram da marca?",
    answered: (b, cf) =>
      Boolean(cf?.instagram || cf?.ig) ||
      /@[a-z0-9._]{2,}/i.test(b) ||
      /instagram salvo:\s*@/i.test(b) ||
      /lead\s*@[a-z0-9._]{2,}/i.test(b),
  },
  {
    id: "fat",
    q: "o faturamento mensal fica mais pra até 10 mil, 10–20 ou acima de 20?",
    answered: (b) => /fatur|mil\s*\/?\s*m[eê]s|acima\s+de\s+20|10\s*a\s*20|at[eé]\s*10/.test(b) || /\d+\s*mil/.test(b),
  },
  {
    id: "loja",
    q: "tem loja/box em polo ou é mais online?",
    answered: (b) => /loja|box|polo|shopping|s[oó]\s+online|e-?commerce/.test(b),
  },
]

/** Só usa 1º nome se parecer nome de pessoa (não loja/emoji/apelido). */
function personFirstName(raw) {
  const full = String(raw || "").trim()
  if (!full || full === "—" || full === "-") return null
  // emoji / só símbolos
  if (/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\s.❤️✨🍀💖🧿]+$/u.test(full)) return null
  const first = full.split(/\s+/)[0].replace(/[^\p{L}'-]/gu, "")
  if (!first || first.length < 2 || first.length > 18) return null
  // loja / marca / gerúndio de marca
  if (
    /^(use|loja|store|mod[ao]|atacado|jeans|fitnes|fitness|collection|oficial|the|a|o|studio|brecho|brech[oó]|costurando|blindada|atrevida|dalizz|taxima)$/i.test(
      first,
    )
  ) {
    return null
  }
  if (/jeans|store|moda|atacado|oficial|shop|wear|fitness|sonhos|stylist/i.test(full)) {
    const rest = full.split(/\s+/).slice(1).join(" ")
    if (rest && /jeans|store|moda|atacado|oficial|shop|wear|fitness|sonhos|stylist|hair/i.test(rest)) return null
    // "Lana Jeans", "USE LEKA", "Taxima Store"
    if (full.split(/\s+/).length >= 2 && /jeans|store|leka|moda|atacado/i.test(full)) return null
  }
  if (first === first.toUpperCase() && first.length <= 4) return null // BK, USE
  if (first === first.toLowerCase() && first.length <= 8 && !/^(ana|lia|lua|eva|nia|bia|leo)$/i.test(first)) {
    // "atrevida", "levy" curto minúsculo: levy ok; marcas minúsculas longas → skip se tem emoji no full
    if (/\p{Extended_Pictographic}/u.test(full)) return null
  }
  if (!/^[\p{L}][\p{L}'-]*$/u.test(first)) return null
  // Nome próprio costuma ter maiúscula inicial em pushName; se tudo minúsculo e 1 palavra, só aceitar se comum
  if (full === first.toLowerCase() && first.length > 6) return null
  return first
}

function pickQuestion(seed, used, blob, cf) {
  const b = String(blob || "").toLowerCase()
  const unanswered = QUESTION_BANK.filter((item) => !item.answered(b, cf))
  const pool = unanswered.length ? unanswered : QUESTION_BANK
  for (let i = 0; i < pool.length; i++) {
    const item = pool[(seed + i) % pool.length]
    if (!used.has(item.q)) return item.q
  }
  return pool[seed % pool.length].q
}

function specificLeadFact(ctx, row) {
  const ig = igSnippet(ctx.cf, ctx.notes)
  if (ig) return ig
  if (row.revenue != null) {
    const k = Math.round(row.revenue / 1000)
    return `pelo volume que você citou (~R$${k}k/mês)`
  }
  if (/atacado/i.test(ctx.blob || "")) return "vi que o foco de vocês é atacado"
  if (/varejo/i.test(ctx.blob || "")) return "vi que vocês trabalham mais no varejo"
  if (/an[uú]ncio|tr[aá]fego/i.test(ctx.blob || "")) return "lembrei que vocês já tocaram em anúncio"
  const para = paraphraseLead(ctx.lastLeadText, ctx.notes)
  return para || null
}

function buildUniqueMessage(row, ctx, usedTexts) {
  const seed = [...String(row.conversationId || row.phone)].reduce((a, c) => a + c.charCodeAt(0), 0)
  const name = personFirstName(row.name)
  const hi = name ? `Oii, ${name}!` : "Oii!"

  if (row.action === "pedir_ligacao" || row.action === "pedir_ligacao_ou_aguardar_raul") {
    const variants = [
      `${hi} Pelo que você me contou, faz muito sentido a gente conversar 🙌\n\nPodemos fazer uma ligação rápida de 5 minutos, só pra alinhar alguns pontos?`,
      `${hi} Com o que você já me passou, acho que vale a gente se ouvir rapidinho.\n\nTopa uma ligação de 5 minutos pra eu te alinhar os próximos passos?`,
      `${hi} Já deu pra ver que tem potencial aqui.\n\nA gente faz uma ligação bem curta (uns 5 min) pra eu te explicar o caminho?`,
    ]
    return variants[seed % variants.length]
  }

  if (row.action === "reabordagem") {
    const variants = [
      `${hi} Vi que a gente não chegou a avançar por aqui 🙂\n\nMe fala teu nome e o @ da empresa que eu te explico como a Vesto trabalha com moda?`,
      `${hi} Queria te mostrar um caminho diferente do “só tráfego”.\n\nComo te chamo e qual o @ da marca?`,
      `${hi} Ainda faz sentido pra marca de vocês?\n\nMe manda teu nome + @ que eu já olho o perfil.`,
    ]
    return variants[seed % variants.length]
  }

  const waitingOnUs = ctx.lastFromMe && !ctx.leadRepliedAfterOurs
  const fact = specificLeadFact(ctx, row)
  const q = pickQuestion(
    seed,
    usedTexts.questions || new Set(),
    `${ctx.blob || ""}\n${ctx.notes || ""}`,
    ctx.cf,
  )

  let msg
  if (waitingOnUs) {
    const soft = [
      `${hi} Sem cobrança — só retomando com calma 🙂\n\n${fact ? `${fact}. ` : ""}${q}`,
      `${hi} Voltei no seu contato com calma.\n\n${fact ? `${fact}. ` : ""}${q}`,
      `${hi} Quando puder, me responde só isso:\n\n${fact ? `(${fact}) ` : ""}${q}`,
    ]
    msg = soft[seed % soft.length]
  } else {
    const mid = fact || "a gente tinha parado no meio da conversa"
    const openings = [
      `${hi} Retomando: ${mid}.\n\n${q}`,
      `${hi} Voltando no fio — ${mid}.\n\n${q}`,
      `${hi} Só pra não perder o ponto: ${mid}.\n\n${q}`,
    ]
    msg = openings[seed % openings.length]
  }

  if (usedTexts.bodies.has(msg)) {
    msg = `${msg}\n\n(responde no seu tempo)`
  }
  usedTexts.bodies.add(msg)
  if (!usedTexts.questions) usedTexts.questions = new Set()
  usedTexts.questions.add(q)
  return msg
}

function decideAction(conversation, tags, lastMsg, ctx) {
  const stage = String(conversation.kanbanStage?.name || "").toLowerCase()
  const tagSet = new Set(tags.map((t) => t.toLowerCase()))

  if (phoneMatchesBlocked(conversation.remoteJid) || phoneMatchesBlocked(conversation.contact?.phone)) {
    return { action: "nada", reason: "blocked_phone" }
  }
  if (AUTO_EXCLUDE_STAGES.has(stage)) {
    return { action: "nada", reason: "excluded_stage" }
  }
  if (tagSet.has("base antiga") || tagSet.has("lista/broadcast") || tagSet.has("auto-resposta")) {
    return { action: "nada", reason: "excluded_tag" }
  }

  if (lastMsg?.fromMe && lastMsg.source && !BOT_SOURCES.has(String(lastMsg.source))) {
    const age = Date.now() - new Date(lastMsg.timestamp || lastMsg.createdAt).getTime()
    if (age < 24 * 3600_000) return { action: "nada", reason: "leo_replied_24h" }
  }
  if (lastMsg && !lastMsg.fromMe) {
    const age = Date.now() - new Date(lastMsg.timestamp || lastMsg.createdAt).getTime()
    if (age < 3600_000) return { action: "nada", reason: "lead_waiting_under_1h" }
  }

  const revenueOk = ctx.revenue != null && ctx.revenue >= DISQUALIFY_REVENUE
  const planOk = Boolean(ctx.plan.presented || ctx.plan.accepted)
  const readyForCall = revenueOk && planOk

  if (tagSet.has("passado pro raul") || stage === "agendando") {
    if (readyForCall || tagSet.has("passado pro raul")) {
      return { action: "pedir_ligacao_ou_aguardar_raul", reason: "ja_no_raul_ou_agendando" }
    }
    return { action: "retomar_qualificacao", reason: "agendando_sem_15k_e_plano" }
  }

  if (readyForCall) {
    return { action: "pedir_ligacao", reason: "15k_e_plano" }
  }

  if (tagSet.has("qualificado") || stage === "qualificado") {
    return { action: "retomar_qualificacao", reason: "qualificado_sem_prova_15k_plano" }
  }

  if (ctx.hasOurOutbound && !ctx.hasLeadReply) {
    return { action: "reabordagem", reason: "sem_resposta_boas_vindas" }
  }
  return { action: "retomar_qualificacao", reason: ctx.hasLeadReply ? "ja_conversou" : "pipeline" }
}

async function runPipelineDryRun(prisma, { userId = VESTO_USER_ID, limit = 300 } = {}) {
  const conversations = await prisma.crmConversation.findMany({
    where: {
      userId,
      lastMessageAt: { not: null },
      contact: { archived: false, isLid: false },
      kanbanStage: {
        name: { in: ["Novo", "Qualificando", "Qualificado", "Agendando", "Não agora", "Recuperar"] },
      },
    },
    include: {
      contact: { include: { tags: { include: { tag: true } } } },
      kanbanStage: true,
    },
    orderBy: { lastMessageAt: "desc" },
    take: limit,
  })

  const ids = conversations.map((c) => c.id)
  const lastMsgs = ids.length
    ? await prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("conversationId") "conversationId", "fromMe", body, source, timestamp, "createdAt"
         FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[])
         ORDER BY "conversationId", timestamp DESC`,
        ids,
      ).catch(() => [])
    : []
  const lastByConvo = new Map((lastMsgs || []).map((m) => [m.conversationId, m]))

  const stats = ids.length
    ? await prisma.$queryRawUnsafe(
        `SELECT "conversationId",
            SUM(CASE WHEN "fromMe" = false THEN 1 ELSE 0 END)::int AS lead_n,
            SUM(CASE WHEN "fromMe" = true THEN 1 ELSE 0 END)::int AS our_n
         FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[])
         GROUP BY "conversationId"`,
        ids,
      ).catch(() => [])
    : []
  const statsBy = new Map((stats || []).map((s) => [s.conversationId, s]))

  const lastLeadBy = new Map()
  const lastOursBy = new Map()
  const sampleTextBy = new Map()
  if (ids.length) {
    try {
      const leadRows = await prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("conversationId") "conversationId", body, timestamp
         FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[]) AND "fromMe" = false
         ORDER BY "conversationId", timestamp DESC`,
        ids,
      )
      for (const r of leadRows || []) lastLeadBy.set(r.conversationId, r)
      const oursRows = await prisma.$queryRawUnsafe(
        `SELECT DISTINCT ON ("conversationId") "conversationId", body, timestamp, source
         FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[]) AND "fromMe" = true
         ORDER BY "conversationId", timestamp DESC`,
        ids,
      )
      for (const r of oursRows || []) lastOursBy.set(r.conversationId, r)
      const samples = await prisma.$queryRawUnsafe(
        `SELECT "conversationId", string_agg(left(coalesce(body,''), 180), ' || ' ORDER BY timestamp DESC) AS blob
         FROM (
           SELECT "conversationId", body, timestamp,
             row_number() OVER (PARTITION BY "conversationId" ORDER BY timestamp DESC) AS rn
           FROM "CrmMessage" WHERE "conversationId" = ANY($1::text[])
         ) x WHERE rn <= 25
         GROUP BY "conversationId"`,
        ids,
      )
      for (const r of samples || []) sampleTextBy.set(r.conversationId, r.blob || "")
    } catch {
      /* ok */
    }
  }

  const usedTexts = { bodies: new Set(), questions: new Set() }
  const rows = []
  const candidates = []
  const excluded = []

  for (const c of conversations) {
    const phone = normalizePhone(c.contact?.phone || c.remoteJid)
    if (!phone || phone.length < 12 || phone.length > 13) continue
    if (phoneMatchesBlocked(phone) || phoneMatchesBlocked(c.remoteJid)) {
      excluded.push({ phone, reason: "blocked_phone", name: c.contact?.name || "—" })
      continue
    }

    const tags = (c.contact?.tags || []).map((t) => t.tag?.name || "").filter(Boolean)
    const lastMsg = lastByConvo.get(c.id) || null
    const st = statsBy.get(c.id) || {}
    const notes = c.contact?.notes || ""
    const cf = parseCustomFields(c.contact?.customFields)
    const blob = sampleTextBy.get(c.id) || ""
    const revenue = extractRevenueHint(notes, tags, blob)
    const plan = planSeenOrAccepted(blob)
    const hasLeadReply = Number(st.lead_n || 0) > 0 || Boolean(lastLeadBy.get(c.id))
    const hasOurOutbound = Number(st.our_n || 0) > 0 || Boolean(lastOursBy.get(c.id))
    const lastLead = lastLeadBy.get(c.id)
    const lastOurs = lastOursBy.get(c.id)
    const leadRepliedAfterOurs =
      lastLead && lastOurs ? new Date(lastLead.timestamp) > new Date(lastOurs.timestamp) : hasLeadReply

    const decision = decideAction(c, tags, lastMsg, {
      revenue,
      plan,
      hasLeadReply,
      hasOurOutbound,
    })

    const rowBase = {
      conversationId: c.id,
      name: c.contact?.name || c.contact?.pushName || "—",
      phone,
      stage: c.kanbanStage?.name || "—",
      tags,
      hasHumanTag: tags.some((t) => t.toLowerCase() === HUMAN_TAG.toLowerCase()),
      hasRespondedTag: tags.some((t) => t.toLowerCase() === "respondeu"),
      revenue,
      revenueOk: revenue != null && revenue >= DISQUALIFY_REVENUE,
      planSeen: plan.presented,
      planAccepted: plan.accepted,
      lastMessageFrom: lastMsg ? (lastMsg.fromMe ? "nos" : "lead") : null,
      lastMessageAt: lastMsg?.timestamp || lastMsg?.createdAt || c.lastMessageAt || null,
      lastMessagePreview: String(lastMsg?.body || c.lastMessagePreview || "").slice(0, 160),
      lastContactLabel: (() => {
        const at = lastMsg?.timestamp || lastMsg?.createdAt || c.lastMessageAt
        if (!at) return "—"
        const who = lastMsg ? (lastMsg.fromMe ? "nós" : "lead") : "?"
        const when = new Date(at).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })
        return `${who} · ${when}`
      })(),
      action: decision.action,
      reason: decision.reason,
    }

    if (decision.action === "nada") {
      excluded.push(rowBase)
      rows.push(rowBase)
      continue
    }

    const firstMessage = buildUniqueMessage(rowBase, {
      lastLeadText: lastLead?.body,
      lastOursText: lastOurs?.body,
      lastFromMe: Boolean(lastMsg?.fromMe),
      leadRepliedAfterOurs,
      notes,
      cf,
      blob,
    }, usedTexts)

    const row = { ...rowBase, firstMessage }
    rows.push(row)
    candidates.push(row)
  }

  candidates.sort((a, b) => priorityScore(b) - priorityScore(a))

  return {
    generatedAt: new Date().toISOString(),
    userId,
    total: rows.length,
    candidates: candidates.length,
    excluded: excluded.length,
    pipelineRules: {
      maxPerDay: PIPELINE_MAX_PER_DAY,
      window: `${PIPELINE_WINDOW_START}h–${PIPELINE_WINDOW_END}h SP`,
      gapMs: PIPELINE_GAP_MS,
      minRevenueForCall: DISQUALIFY_REVENUE,
      noOpeningOnHistory: true,
      uniqueMessages: true,
    },
    note:
      "Dry-run. pedir_ligacao só ≥15k + plano visto. Msgs únicas. Internos/Lania excluídos. Não remover ATENDIMENTO HUMANO sem OK.",
    candidatesList: candidates,
    excludedList: excluded.slice(0, 80),
  }
}

function toMarkdownTable(candidates, { limit = 100 } = {}) {
  const lines = [
    "| # | Nome | Telefone | Etapa | Último contato | Fat. | Plano | Ação | Primeira mensagem |",
    "|---|------|----------|-------|----------------|------|-------|------|-------------------|",
  ]
  candidates.slice(0, limit).forEach((r, i) => {
    const msg = String(r.firstMessage || "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, "<br>")
    const name = String(r.name || "—").replace(/\|/g, "\\|")
    const fat = r.revenue != null ? `R$${Math.round(r.revenue / 1000)}k` : "—"
    const plan = r.planSeen ? (r.planAccepted ? "visto+ok" : "visto") : "—"
    lines.push(
      `| ${i + 1} | ${name}${r.hasHumanTag ? " 👤" : ""} | ${r.phone} | ${r.stage} | ${r.lastContactLabel} | ${fat} | ${plan} | ${r.action} | ${msg} |`,
    )
  })
  return lines.join("\n")
}

module.exports = {
  runPipelineDryRun,
  decideAction,
  buildUniqueMessage,
  extractRevenueHint,
  personFirstName,
  toMarkdownTable,
  AUTO_EXCLUDE_STAGES,
  EXCLUDED_STAGES,
}

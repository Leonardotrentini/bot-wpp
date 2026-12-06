/**
 * Roteiro de abertura fixo SDR v2 (msgs 01 / 02 / 03).
 */

const MSG_01 = `Prazer, aqui é o Leonardo, fundador da VESTO 🤝
Já ajudamos a escalar +150 marcas de moda 🚀
E atuamos nesse mercado desde 2021...`

const MSG_02 = `Mas agora me fala seu nome e me envia o @ da sua empresa que em seguida vou te explicar mais sobre nosso trabalho!`

const MSG_03_BASE = `A Vesto é diferente de qualquer agência convencional que você já viu 🔥

A gente não te entrega só mensagens ou seguidores. Nosso ecossistema vai muito além do tráfego e gera VENDAS REAIS, transformando investimento em lucro de verdade 💰

Tudo isso com uma metodologia validada e aplicada em dezenas de empresas de moda.

Mas pra te apresentar a solução certa, preciso entender se de fato faz sentido pra você 👇`

/** @deprecated use MSG_03_BASE / buildMsg03 */
const MSG_03 = MSG_03_BASE

const MSG_03_Q1 = `Me conta: vocês vendem mais no atacado ou no varejo?`

/**
 * Monta msg 03 citando algo real do perfil IG quando houver.
 * @param {{ handle?: string, followers?: string|number, bio?: string, lastPost?: string }|null} ig
 */
function buildMsg03(ig = null) {
  const bits = []
  const handle = ig?.handle ? String(ig.handle).replace(/^@/, "") : null
  if (handle) bits.push(`@${handle}`)
  if (ig?.followers != null && String(ig.followers).trim()) {
    bits.push(`${ig.followers} seguidores`)
  }
  if (ig?.bio) {
    const bio = String(ig.bio).replace(/\s+/g, " ").trim().slice(0, 90)
    if (bio) bits.push(`bio: ${bio}`)
  }
  if (ig?.lastPost) {
    const lp = String(ig.lastPost).replace(/\s+/g, " ").trim().slice(0, 70)
    if (lp) bits.push(`último post: ${lp}`)
  }
  if (!bits.length) return MSG_03_BASE
  const tip =
    bits.length === 1
      ? `Olhei o ${bits[0]} 🙂`
      : `Olhei o ${bits[0]}${bits[1] ? ` (${bits.slice(1).join(" · ")})` : ""} 🙂`
  return `${tip}\n\n${MSG_03_BASE}`
}

const REINFORCE_AT = (name) => {
  const n = String(name || "").trim()
  if (n) {
    return `Prazer, ${n}! 🙂 Me manda o @ do Instagram da empresa? Assim eu já dou uma olhada no perfil de vocês antes de te explicar tudo 👀`
  }
  return `Me manda o @ do Instagram da empresa? Assim eu já dou uma olhada no perfil de vocês antes de te explicar tudo 👀`
}

function extractInstagramHandle(text) {
  const raw = String(text || "")
  const m =
    raw.match(/(?:instagram\.com\/|@)([A-Za-z0-9._]{2,30})/i) ||
    raw.match(/(?:^|\s)@([A-Za-z0-9._]{2,30})\b/)
  if (!m) return null
  return String(m[1] || "")
    .replace(/^@/, "")
    .toLowerCase()
}

function looksLikeNameOnly(text) {
  const t = String(text || "")
    .trim()
    .replace(/\s+/g, " ")
  if (!t || t.length > 40) return false
  if (extractInstagramHandle(t)) return false
  if (/https?:\/\//i.test(t)) return false
  if (/\d{5,}/.test(t)) return false
  // 1–3 palavras, sem muita pontuação
  const words = t.split(/\s+/).filter(Boolean)
  if (words.length < 1 || words.length > 3) return false
  return /^[\p{L}\s'.-]+$/u.test(t)
}

function firstMessageHasQuestion(text) {
  const t = String(text || "").toLowerCase()
  return (
    /\?/.test(t) ||
    /quanto custa|preço|valor|como funciona|vocês fazem|trabalham com/i.test(t)
  )
}

/**
 * Detecta fase da abertura na conversa.
 * @returns {'need_01_02'|'need_at_reinforce'|'need_03'|'done'|null}
 */
async function detectOpeningPhase(prisma, conversation) {
  // Usa as 40 mais recentes (conversas longas: asc take 40 pegava só o começo antigo)
  const recent = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { timestamp: "desc" },
    take: 40,
    select: { fromMe: true, body: true, source: true, timestamp: true },
  })
  const msgs = recent.slice().reverse()
  const ours = msgs.filter((m) => m.fromMe && ["sdr", "ai_sdr", "ai", "flow"].includes(m.source))
  const theirs = msgs.filter((m) => !m.fromMe)
  const ourText = ours.map((m) => String(m.body || "")).join("\n")
  const theirText = theirs.map((m) => String(m.body || "")).join("\n")

  const sent01 = /fundador da VESTO|escalar \+150 marcas/i.test(ourText)
  const sent02 = /me fala seu nome e me envia o @|@ da sua empresa/i.test(ourText)
  const sent03 = /ecossistema vai muito além do tráfego|gera VENDAS REAIS/i.test(ourText)
  const reinforcedAt = /Me manda o @ do Instagram/i.test(ourText)

  const igFromContact = (() => {
    try {
      const cf = conversation.contact?.customFields
      const obj = typeof cf === "string" ? JSON.parse(cf) : cf
      return obj?.instagram || obj?.ig || null
    } catch {
      return null
    }
  })()
  const igFromChat = extractInstagramHandle(theirText)
  const hasIg = Boolean(igFromContact || igFromChat)
  const saidNoIg = /não tenho (instagram|ig)|nao tenho (instagram|ig)|sem instagram/i.test(theirText)

  if (!sent01 || !sent02) return { phase: "need_01_02", hasIg, ig: igFromChat || igFromContact }
  if (!hasIg && !saidNoIg && !sent03) {
    const lastTheir = [...theirs].reverse()[0]
    if (lastTheir && looksLikeNameOnly(lastTheir.body) && !reinforcedAt) {
      return {
        phase: "need_at_reinforce",
        name: String(lastTheir.body || "").trim(),
        hasIg: false,
      }
    }
    if (!reinforcedAt && theirs.length >= 1 && !hasIg) {
      // Lead respondeu sem @ — reforça
      const maybeName = looksLikeNameOnly(lastTheir?.body) ? String(lastTheir.body).trim() : null
      return { phase: "need_at_reinforce", name: maybeName, hasIg: false }
    }
  }
  if ((hasIg || saidNoIg) && !sent03) {
    return { phase: "need_03", hasIg, ig: igFromChat || igFromContact, saidNoIg }
  }
  if (sent03) return { phase: "done", hasIg, ig: igFromChat || igFromContact }
  return { phase: "done", hasIg, ig: igFromChat || igFromContact }
}

/**
 * Monta balões de abertura (sem LLM) quando ainda no roteiro 01–03.
 * Retorna null se já passou da abertura (deixa o LLM).
 */
async function buildOpeningReply(prisma, conversation, { latestInboundText } = {}) {
  const detected = await detectOpeningPhase(prisma, conversation)
  if (!detected || detected.phase === "done") return null

  // Lead com histórico (já houve outbound nosso) NUNCA recebe abertura 01/02 nova.
  // Só continua reforço/@ e msg 03 se o roteiro fixo v2 já tiver começado.
  if (detected.phase === "need_01_02") {
    const priorOurs = await prisma.crmMessage.count({
      where: { conversationId: conversation.id, fromMe: true },
    })
    if (priorOurs > 0) return null
  }

  if (detected.phase === "need_01_02") {
    const balloons = [MSG_01, MSG_02]
    const inbound = String(latestInboundText || "").trim()
    if (inbound && firstMessageHasQuestion(inbound)) {
      balloons.unshift(
        `Vi tua mensagem 🙂 Em resumo: a gente monta o crescimento da marca (anúncio + Instagram + atendimento) focado em venda — te explico melhor em seguida.`,
      )
    }
    return {
      balloons: balloons.slice(0, 3),
      text: balloons.join("\n\n"),
      openingPhase: "01_02",
      model: "fixed-opening",
      costUsd: 0,
      toolResults: [],
    }
  }

  if (detected.phase === "need_at_reinforce") {
    const text = REINFORCE_AT(detected.name)
    return {
      balloons: [text],
      text,
      openingPhase: "at_reinforce",
      model: "fixed-opening",
      costUsd: 0,
      toolResults: [],
    }
  }

  if (detected.phase === "need_03") {
    // igHint pode ser preenchido depois (composeSdrReply) com dados reais do perfil
    const msg03 = buildMsg03(detected.igHint || (detected.ig ? { handle: detected.ig } : null))
    return {
      balloons: [msg03, MSG_03_Q1],
      text: `${msg03}\n\n${MSG_03_Q1}`,
      openingPhase: "03",
      ig: detected.ig || null,
      model: "fixed-opening",
      costUsd: 0,
      toolResults: [],
      saveInstagram: detected.ig || null,
      needsIgEval: Boolean(detected.ig),
    }
  }

  return null
}

module.exports = {
  MSG_01,
  MSG_02,
  MSG_03,
  MSG_03_BASE,
  MSG_03_Q1,
  REINFORCE_AT,
  buildMsg03,
  extractInstagramHandle,
  looksLikeNameOnly,
  firstMessageHasQuestion,
  detectOpeningPhase,
  buildOpeningReply,
}

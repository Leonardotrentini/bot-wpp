/**
 * SDR Vesto v2 — uma pessoa, uma conversa.
 *
 * O WhatsApp às vezes entrega a mensagem do lead com o identificador oculto (@lid) em vez do
 * número. O CRM cria uma conversa-irmã sem histórico e só depois a unifica com a conversa do
 * número. Sem cuidado, o SDR trata a irmã como lead novo: manda a abertura de novo e responde em
 * paralelo à conversa principal (caso Carol, 10/12).
 *
 * Aqui:
 *  - resolveSdrConversation: antes de agir numa conversa @lid, tenta unificar com a do número;
 *    se não der, procura um "gêmeo provável" (mesmo nome, conversa por número recente com
 *    mensagem nossa) para o SDR não responder como se fosse lead novo;
 *  - openingGuard: checagem NO CÓDIGO, imediatamente antes do envio, de que a abertura
 *    (msg 01/02) e o reforço do @ não se repetem.
 *
 * Tudo aqui só lê, exceto a unificação (mesma rotina que o CRM já usa).
 */

const KIND = "ai_sdr"

const isLidJid = (jid) => /@lid$/i.test(String(jid || ""))
const normName = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
const GENERIC_NAMES = new Set(["", "lead", "cliente", "contato", "whatsapp", "usuario", "user"])
const TWIN_WINDOW_MS = 24 * 3600 * 1000

const CONV_INCLUDE = { contact: { include: { tags: { include: { tag: true } } } }, kanbanStage: true }

/** Conversa por número (não @lid), recente, com o mesmo nome e com mensagem nossa: é provavelmente a mesma pessoa. */
async function findProbableTwin(prisma, conversation, { now = Date.now() } = {}) {
  if (!conversation?.id || !isLidJid(conversation.remoteJid)) return null
  const name = normName(conversation.contact?.name || conversation.contact?.pushName)
  if (!name || name.length < 3 || GENERIC_NAMES.has(name)) return null
  const rows = await prisma.crmConversation.findMany({
    where: {
      userId: conversation.userId,
      id: { not: conversation.id },
      lastMessageAt: { gte: new Date(now - TWIN_WINDOW_MS) },
      NOT: { remoteJid: { endsWith: "@lid" } },
    },
    select: { id: true, remoteJid: true, contact: { select: { name: true, pushName: true } } },
    orderBy: { lastMessageAt: "desc" },
    take: 300,
  })
  for (const r of rows) {
    if (normName(r.contact?.name || r.contact?.pushName) !== name) continue
    const ours = await prisma.crmMessage.count({ where: { conversationId: r.id, fromMe: true } })
    if (ours > 0) return { id: r.id, remoteJid: r.remoteJid }
  }
  return null
}

/**
 * @returns {Promise<{ conversation:object, merged:boolean, twin:{id,remoteJid}|null, removedConversationId?:string }>}
 */
async function resolveSdrConversation(deps, conversation) {
  const { prisma } = deps
  if (!conversation?.id || !isLidJid(conversation.remoteJid)) return { conversation, merged: false, twin: null }
  if (conversation.contactId) {
    try {
      const { unifyContactSiblings } = require("./crmContactMerge")
      const r = await unifyContactSiblings(prisma, { userId: conversation.userId, contactId: conversation.contactId })
      if (r?.merged && r.conversationId) {
        const kept = await prisma.crmConversation.findUnique({ where: { id: r.conversationId }, include: CONV_INCLUDE })
        if (kept) return { conversation: kept, merged: true, twin: null, removedConversationId: r.removedConversationId || null }
      }
    } catch (err) {
      console.warn("[ai-sdr] unificar @lid:", err?.message || err)
    }
  }
  let twin = null
  try {
    twin = await findProbableTwin(prisma, conversation)
  } catch (err) {
    console.warn("[ai-sdr] gêmeo @lid:", err?.message || err)
  }
  return { conversation, merged: false, twin }
}

function settings() {
  return require("./crmAiSdrSettings").get()
}

const squash = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()

/** O balão é a msg 01, a msg 02 ou o reforço do @ (texto atual do painel ou o original)? */
function openingKind(text) {
  const t = squash(text)
  if (!t) return null
  const s = settings()
  const starts = (ref) => {
    const r = squash(ref)
    return r.length >= 20 && (t.startsWith(r.slice(0, 40)) || r.startsWith(t.slice(0, 40)))
  }
  if (/fundador da vesto/.test(t) && /escalar \+150 marcas/.test(t)) return "msg01"
  if (starts(s["mensagens.msg01"])) return "msg01"
  if (/me fala seu nome e me envia o @/.test(t)) return "msg02"
  if (starts(s["mensagens.msg02"])) return "msg02"
  if (/me manda o @ do instagram/.test(t)) return "reforco"
  if (starts(s["mensagens.reforcoSemNome"])) return "reforco"
  const comNome = String(s["mensagens.reforcoComNome"] || "")
  const tail = comNome.includes("{nome}") ? comNome.split("{nome}").pop() : comNome
  if (squash(tail).length >= 20 && t.includes(squash(tail).slice(0, 40))) return "reforco"
  return null
}

/**
 * Checagem final, antes do envio. Remove da lista os balões de abertura que não podem sair.
 *  - msg 01/02: nunca, se a conversa já tem QUALQUER mensagem nossa, ou se é @lid com gêmeo provável;
 *  - reforço do @: no máximo 1 vez por conversa;
 *  - campanha = os balões são a abertura de uma campanha: mesma regra das msgs 01/02.
 * @returns {Promise<{ parts:string[], dropped:{kind:string,reason:string}[] }>}
 */
async function openingGuard(prisma, conversation, parts, { campanha = false } = {}) {
  const list = Array.isArray(parts) ? parts : [parts]
  const kinds = campanha ? list.map(() => "campanha") : list.map(openingKind)
  if (!kinds.some(Boolean)) return { parts: list, dropped: [] }
  const ours = await prisma.crmMessage.findMany({
    where: { conversationId: conversation.id, fromMe: true },
    select: { body: true },
    orderBy: { timestamp: "desc" },
    take: 200,
  })
  const hasOurs = ours.length > 0
  const reinforced = ours.some((m) => openingKind(m.body) === "reforco")
  let twin = null
  if (!hasOurs && isLidJid(conversation.remoteJid)) twin = await findProbableTwin(prisma, conversation)
  const out = []
  const dropped = []
  list.forEach((p, i) => {
    const k = kinds[i]
    if (["msg01", "msg02", "campanha"].includes(k) && (hasOurs || twin)) {
      dropped.push({ kind: k, reason: hasOurs ? "conversa_com_historico" : "lid_gemeo" })
      return
    }
    if (k === "reforco" && reinforced) {
      dropped.push({ kind: k, reason: "reforco_ja_enviado" })
      return
    }
    out.push(p)
  })
  return { parts: out, dropped }
}

module.exports = {
  KIND,
  isLidJid,
  normName,
  findProbableTwin,
  resolveSdrConversation,
  openingKind,
  openingGuard,
  CONV_INCLUDE,
}

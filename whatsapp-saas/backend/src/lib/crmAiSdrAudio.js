/**
 * Resposta em áudio do SDR Vesto v2 (seção Áudio do painel).
 * Só decide o que sai falado e envia: não muda o que o SDR escreve, decide ou agenda.
 * As regras do que pode ser falado, a MiniMax e o envio são os mesmos dos agentes v2 (agents/voiceReply.js).
 *
 * Regra geral: na dúvida, texto.
 */

const cfg = require("./crmAiSdrConfig")

const FUSO = "America/Sao_Paulo"
/** Qualidade e velocidade aprovadas pelo dono no teste de voz. */
const MODELO = "speech-2.8-hd"
const VELOCIDADE = 1
/** Também usado em crmDelivery.recoverStaleSendingDeliveries (áudio interrompido não é reenviado). */
const SOURCE_ID = "sdr:audio"
const GRAVANDO_MS = 3000

const voiceReply = () => require("./agents/voiceReply")
const settings = () => require("./crmAiSdrSettings").get()
const digits = (v) => String(v || "").replace(/\D/g, "")
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

/** DDD + 8 últimos dígitos: o WhatsApp às vezes omite o nono dígito. */
function chaveTelefone(v) {
  const d = digits(v).replace(/^55(?=\d{10,11}$)/, "")
  return d.length === 10 || d.length === 11 ? d.slice(0, 2) + d.slice(-8) : d
}

function telefoneLiberado(conversation, s = settings()) {
  if (s["audio.liberarTodos"]) return true
  const jid = String(conversation?.remoteJid || "")
  const doLead = [conversation?.contact?.phone, /@lid$/i.test(jid) ? "" : jid.split("@")[0]].map(chaveTelefone).filter(Boolean)
  return (s["audio.telefonesTeste"] || []).some((t) => doLead.includes(chaveTelefone(t)))
}

/** Vozes da empresa cadastradas no CRM e já ativadas (taxa do 1º uso aceita em "Ouvir vozes"). */
async function vozesAtivadas(prisma) {
  try {
    const row = await require("./agents/credentials").getRow(prisma, cfg.VESTO_ORG_ID)
    const lista = Array.isArray(row?.minimaxVoices) ? row.minimaxVoices : []
    return lista.filter((v) => v?.id && v.used !== false).map((v) => ({ id: v.id, nome: v.name || v.id }))
  } catch (err) {
    console.warn("[sdr-audio] vozes:", err?.message || err)
    return []
  }
}

/** Avisos da tela (não impedem de publicar). */
function avisos(s) {
  if (!s["audio.ativo"]) return []
  const out = []
  if (!s["audio.voz"]) out.push("Áudio: nenhuma voz escolhida, então tudo continua saindo em texto.")
  if (s["audio.liberarTodos"]) return out
  const testes = s["audio.telefonesTeste"] || []
  if (!testes.length) out.push("Áudio: sem telefone de teste e sem liberar para todos, nenhum lead recebe áudio.")
  const { isInternalNotifyPhone } = require("./internalNotify")
  for (const t of testes) {
    if (!cfg.phoneMatchesBlocked(t) && !isInternalNotifyPhone(t)) continue
    out.push(`Áudio: o telefone de teste final ${digits(t).slice(-4)} é bloqueado ou interno, e o SDR não responde a ele. Use outro número para testar.`)
  }
  return out
}

/** Tem áudio entre as mensagens do lead que esta resposta atende? (desde a nossa última mensagem) */
async function leadMandouAudio(prisma, conversation, ate) {
  const { mediaKind } = require("./agents/compose")
  const conversationId = conversation.id
  const [ultimaNossa, ultimaResposta] = await Promise.all([
    prisma.crmMessage.findFirst({ where: { conversationId, fromMe: true }, orderBy: { timestamp: "desc" }, select: { timestamp: true } }),
    prisma.crmDelivery.findFirst({ where: { conversationId, kind: cfg.KIND, status: "sent" }, orderBy: { sentAt: "desc" }, select: { sentAt: true, actionPayload: true } }),
  ])
  // O lead pode ter escrito enquanto os balões da resposta anterior saíam: aí vale até onde ela leu.
  const coberto = ultimaResposta?.actionPayload?.coveredUntil
  const nadaDepois = coberto && (!ultimaNossa || new Date(ultimaNossa.timestamp) <= new Date(ultimaResposta.sentAt))
  const desde = nadaDepois ? { createdAt: { gt: new Date(coberto) } } : ultimaNossa ? { timestamp: { gt: new Date(ultimaNossa.timestamp) } } : {}
  const rows = await prisma.crmMessage.findMany({
    where: { conversationId, fromMe: false, ...desde },
    orderBy: { timestamp: "desc" },
    take: 20,
    select: { type: true, createdAt: true },
  })
  return rows.some((m) => mediaKind(m) === "audio" && !(ate && new Date(m.createdAt) > ate))
}

/** Balões da resposta com, no máximo, um item { falar, baloes }. null = tudo em texto. */
async function planejar(deps, { conversation, parts, reativa, genStart, registrar }) {
  const { prisma } = deps
  const s = settings()
  if (!s["audio.ativo"] || !reativa || s["audio.quando"] !== "lead_audio") return null
  if (!telefoneLiberado(conversation, s)) return null
  if (!(await leadMandouAudio(prisma, conversation, genStart))) return null
  const vr = voiceReply()
  const emTexto = async (motivo) => {
    await registrar({ type: vr.EVENT_TEXTO, payload: { motivo } })
    return null
  }
  const vozId = s["audio.voz"]
  const escolhida = vozId ? (await vozesAtivadas(prisma)).find((v) => v.id === vozId) : null
  const voz = {
    vozId,
    vozNome: escolhida?.nome || "",
    modelo: MODELO,
    velocidade: VELOCIDADE,
    limiteConversaDia: s["audio.limiteConversaDia"],
    maxCaracteres: s["audio.maxCaracteres"],
  }
  const plano = await vr.planejar(prisma, {
    organizationId: cfg.VESTO_ORG_ID,
    voz,
    baloes: parts,
    contarHoje: () => prisma.crmAiSdrEvent.count({ where: { conversationId: conversation.id, type: vr.EVENT_OK, createdAt: { gte: vr.inicioDoDia(FUSO) } } }),
  })
  if (plano.motivo) return emTexto(plano.motivo)
  // Voz que o CRM não conhece pode cobrar a taxa do 1º uso: só com o aceite do dono na tela.
  if (!escolhida) return emTexto('voz ainda não ativada em "Ouvir vozes"')
  // Mesmas travas do envio de texto, para a resposta inteira. Se alguma barrar, o envio de texto é que responde por ela.
  const envio = require("./mcpScheduledSend")
  const gate = await envio.assessOutboundBurstGate(prisma, conversation, { partsCount: parts.length, modeHint: "auto" })
  if (!gate.ok || (await envio.wouldEchoLastInbound(prisma, conversation.id, parts))) return null
  return { items: plano.items, voz }
}

/**
 * Envia a resposta do SDR. Sem áudio, é uma única chamada de enviarTexto(parts), como sempre foi.
 * Devolve o mesmo formato de sendCrmTextBurst.
 */
async function enviarResposta(deps, { conversation, parts, reativa, genStart = null, enviarTexto }) {
  const { prisma } = deps
  const registrar = (e) =>
    require("./crmAiSdrLearning").trackEvent(prisma, { conversationId: conversation.id, contactId: conversation.contactId, userId: conversation.userId, ...e })
  let plano = null
  try {
    plano = await planejar(deps, { conversation, parts, reativa, genStart, registrar })
  } catch (err) {
    console.warn("[sdr-audio] preparar:", err?.message || err)
    await registrar({ type: voiceReply().EVENT_TEXTO, payload: { motivo: "falha ao preparar o áudio" } })
  }
  if (!plano) return enviarTexto(parts)

  const onde = plano.items.findIndex((x) => x?.falar)
  const item = plano.items[onde]
  const antes = plano.items.slice(0, onde)
  let depois = plano.items.slice(onde + 1)
  const pausa = () => (deps.noTyping ? null : espera(cfg.randomActiveTypingGapMs()))
  let enviados = 0
  let isActive = true

  if (antes.length) {
    const b = await enviarTexto(antes)
    if (!b.ok) return b
    enviados += b.sentParts
    isActive = b.isActive
  }

  let nota
  try {
    nota = await voiceReply().enviarNota(deps, {
      organizationId: cfg.VESTO_ORG_ID,
      sourceId: SOURCE_ID,
      conv: conversation,
      voz: plano.voz,
      item,
      presenceMs: GRAVANDO_MS,
      registrar,
      textoSeRecusado: true,
    })
  } catch (err) {
    // Erro depois de chamar o WhatsApp (ex.: banco): não dá para saber se o áudio saiu. Confere antes de repetir em texto.
    console.warn("[sdr-audio] envio:", err?.message || err)
    const saiu = await prisma.crmMessage
      .findFirst({ where: { conversationId: conversation.id, fromMe: true, source: "agent_media", body: item.falar, createdAt: { gte: genStart || new Date(Date.now() - 300_000) } }, select: { id: true } })
      .catch(() => null)
    nota = { ok: Boolean(saiu) }
    await registrar(saiu ? { type: voiceReply().EVENT_OK, payload: { caracteres: item.falar.length } } : { type: voiceReply().EVENT_TEXTO, payload: { motivo: "falha no envio do áudio" } })
  }
  if (nota.ok) {
    enviados += 1
    // Como no balão de texto: a contagem de "sem resposta do lead" começa agora.
    await prisma.crmConversation.update({ where: { id: conversation.id }, data: { noReplySinceAt: new Date() } }).catch(() => {})
  } else {
    depois = [...item.baloes, ...depois]
  }

  if (depois.length) {
    if (enviados) await pausa()
    const b = await enviarTexto(depois)
    if (!b.ok) return { ...b, sentParts: enviados + (b.sentParts || 0), partial: enviados > 0 || Boolean(b.partial) }
    enviados += b.sentParts
    isActive = b.isActive
  }
  return { ok: true, sentParts: enviados, isActive }
}

module.exports = { SOURCE_ID, telefoneLiberado, vozesAtivadas, avisos, leadMandouAudio, enviarResposta }

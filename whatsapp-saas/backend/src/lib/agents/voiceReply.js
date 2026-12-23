/**
 * Resposta em áudio do agente (MiniMax): decide o que pode ser falado, gera e envia a nota de voz.
 *
 * Regra geral: na dúvida, texto. Qualquer falha antes do envio devolve o mesmo conteúdo em texto.
 */

const creds = require("./credentials")
const voice = require("./minimaxVoice")
const ops = require("./crmOps")
const { mediaKind } = require("./compose")
const { parts, localToDate } = require("./timeutil")

/** Fase de teste: áudio só sai para telefones do piloto. Liberar para todos os clientes = decisão do dono. */
const SO_TELEFONES_DO_PILOTO = true

const EVENT_OK = "audio_enviado"
const EVENT_TEXTO = "audio_em_texto"

const norm = (t) =>
  String(t || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()

/** O cliente precisa copiar ou conferir: preço, link, Pix, endereço, prazo, qualquer número e listas. */
const SO_TEXTO = [
  /\d/,
  /https?:|www\.|@|\b[a-z0-9-]+\.(com|br|net|org|shop|store|site|link|app|me|io|ly|gl)\b/,
  /\b(reais|centavos|pix|boleto|cnpj|cpf|por cento|parcel\w*|a vista|frete gratis|desconto)\b|r\$|%/,
  /\b(dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|seiscent[oa]s|setecent[oa]s|oitocent[oa]s|novecent[oa]s|mil|duzias?)\b/,
  /\b(rua|avenida|av|travessa|rodovia|alameda|bairro|cep|endereco|quadra|galeria)\b/,
  /\b(prazos?|dias? ut(il|eis)|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|(semana|mes|ano) que vem|proxim[oa] (semana|mes|dia)|meio[- ]dia|meia[- ]noite)\b/,
  /\b(cheg|entreg|envi|despach|receb|sai)\w*\b.{0,40}\b(hoje|dias?|semanas?|mes|meses|horas?)\b/s,
  /^\s*([-•*]|[a-z]\))\s+/m,
]

function precisaTexto(balao) {
  const t = norm(balao)
  return SO_TEXTO.some((re) => re.test(t))
}

/** Texto como deve ser lido em voz alta (sem emoji, sem marcação do WhatsApp, sem comandos de pausa da MiniMax). */
function textoFalado(balao) {
  const t = String(balao || "")
    .replace(/[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}\u200d\ufe0f\u20e3]/gu, "")
    .replace(/[*_~`<>#]/g, "")
    .replace(/\s*\n+\s*/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ +([.,!?;:])/g, "$1")
    .trim()
  return /\p{L}/u.test(t) ? t : ""
}

/**
 * Separa a resposta mantendo a ordem: no máximo um áudio, com os balões seguidos que podem ser falados.
 * Devolve { items: [string | { falar, baloes }], motivo } (motivo só quando nada pode virar áudio).
 */
function separar(baloes, maxCaracteres) {
  const lista = (baloes || []).map((b) => String(b || "").trim()).filter(Boolean)
  const falas = lista.map((b) => (precisaTexto(b) ? "" : textoFalado(b)))
  const ini = falas.findIndex((f) => f && f.length <= maxCaracteres)
  if (ini < 0) {
    return { items: lista, motivo: falas.some(Boolean) ? "resposta maior que o tamanho máximo" : "resposta com preço, link, Pix, endereço, prazo ou número" }
  }
  let fim = ini
  let falar = falas[ini]
  while (falas[fim + 1] && `${falar}\n${falas[fim + 1]}`.length <= maxCaracteres) {
    fim += 1
    falar += `\n${falas[fim]}`
  }
  return { items: [...lista.slice(0, ini), { falar, baloes: lista.slice(ini, fim + 1) }, ...lista.slice(fim + 1)], motivo: null }
}

/** O lead mandou áudio nas mensagens que esta resposta atende? */
async function leadMandouAudio(prisma, conv, state) {
  const outros = await prisma.crmMessage.findFirst({
    where: { conversationId: conv.id, fromMe: true, ...(state?.answeredUntil ? { source: { notIn: ["ai", "agent_media"] } } : {}) },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  const desde = Math.max(state?.answeredUntil ? new Date(state.answeredUntil).getTime() : 0, outros ? new Date(outros.timestamp).getTime() : 0)
  const rows = await prisma.crmMessage.findMany({
    where: { conversationId: conv.id, fromMe: false, timestamp: { gt: new Date(desde) } },
    orderBy: { timestamp: "desc" },
    take: 20,
    select: { type: true },
  })
  return rows.some((m) => mediaKind(m) === "audio")
}

/** Começo do dia de hoje no fuso dado. */
function inicioDoDia(tz, now = new Date()) {
  const p = parts(now, tz)
  return localToDate(p.y, p.mo, p.d, 0, 0, tz)
}

async function audiosHoje(prisma, conv, tz, now) {
  return prisma.crmAiAgentEvent.count({ where: { conversationId: conv.id, type: EVENT_OK, createdAt: { gte: inicioDoDia(tz, now) } } })
}

/**
 * Parte comum aos agentes v2 e ao SDR: conteúdo, chave, voz ativada e limite do dia.
 * contarHoje = quantos áudios já saíram hoje nesta conversa. Devolve { items, motivo }.
 */
async function planejar(prisma, { organizationId, voz, baloes, contarHoje }) {
  const texto = (motivo) => ({ items: baloes, motivo })
  const plano = separar(baloes, voz.maxCaracteres)
  if (plano.motivo) return plano
  const row = await creds.getRow(prisma, organizationId)
  if (!row?.minimaxKeyEnc) return texto("falta a chave MiniMax da empresa")
  if (!voz.vozId) return texto("nenhuma voz escolhida")
  // O 1º uso de uma voz clonada cobra uma taxa: só o dono aceita isso, no painel.
  if (voice.isPending(row, voz.vozId)) return texto('voz ainda não ativada em "Ouvir vozes"')
  if ((await contarHoje()) >= voz.limiteConversaDia) return texto("limite de áudios do dia nesta conversa")
  return plano
}

/**
 * Decide se a resposta (ou parte dela) sai em áudio.
 * Devolve { items, motivo }: items vai para o envio; motivo explica por que ficou tudo em texto (null = áudio desligado ou não era o caso).
 */
async function preparar(deps, { agent, conv, config, baloes, audioDoLead, telefoneDePiloto, now = new Date() }) {
  const voz = config.midia?.voz
  const texto = (motivo = null) => ({ items: baloes || [], motivo })
  if (!voz?.ativo || !(baloes || []).length) return texto()
  if (voz.quando !== "sempre" && !audioDoLead) return texto()
  try {
    if (SO_TELEFONES_DO_PILOTO && !telefoneDePiloto) return texto("por enquanto o áudio só sai para telefones do piloto")
    return await planejar(deps.prisma, { organizationId: agent.organizationId, voz, baloes, contarHoje: () => audiosHoje(deps.prisma, conv, config.equipe.timezone, now) })
  } catch (err) {
    console.warn("[agents] preparar áudio:", err?.message || err)
    return texto("falha ao preparar o áudio")
  }
}

async function registrarTexto(deps, { agent, conv, motivo, audio = null }) {
  await ops.logEvent(deps.prisma, { agent, conv, type: EVENT_TEXTO, payload: { motivo }, model: audio?.model || null, costUsd: audio?.costUsd || 0 })
}

/**
 * Gera e envia a nota de voz agora (não entra na fila: ela esperaria follow-ups agendados mais antigos).
 * Devolve { ok: true } | { ok: false, texto: true } (nada saiu: mande em texto) | { ok: false, error }.
 */
async function enviar(deps, { agent, conv, config, item, presenceMs = 0 }) {
  return enviarNota(deps, {
    organizationId: agent.organizationId,
    sourceId: `agent:${agent.id}`,
    conv,
    voz: config.midia.voz,
    item,
    presenceMs,
    registrar: (e) => ops.logEvent(deps.prisma, { agent, conv, ...e }),
  })
}

/**
 * Envio comum aos agentes v2 e ao SDR. registrar({ type, payload, model, costUsd }) grava o evento de quem chamou.
 * textoSeRecusado: o WhatsApp devolveu erro para o áudio → { texto: true } (o padrão é não mandar mais nada).
 */
async function enviarNota(deps, { organizationId, sourceId, conv, voz, item, presenceMs = 0, registrar, textoSeRecusado = false }) {
  const { prisma } = deps
  const emTexto = async (motivo) => {
    await registrar({ type: EVENT_TEXTO, payload: { motivo: String(motivo).slice(0, 200) }, model: audio?.model || null, costUsd: audio?.costUsd || 0 })
    return { ok: false, texto: true }
  }
  let audio = null
  let row = null
  try {
    const { minimax } = await creds.resolveOrgKeys(prisma, organizationId)
    if (!minimax) throw new Error("falta a chave MiniMax da empresa")
    audio = await voice.synthesize(minimax, { voiceId: voz.vozId, model: voz.modelo, text: item.falar, speed: voz.velocidade }, { fetchImpl: deps.fetchImpl || fetch, timeoutMs: 30000 })
    row = await prisma.crmDelivery.create({
      data: {
        userId: conv.userId,
        conversationId: conv.id,
        remoteJid: conv.remoteJid,
        kind: "agent_media",
        sourceId,
        body: item.falar,
        mediaType: "audio",
        mediaBase64: audio.base64,
        mediaMime: audio.mime,
        mediaName: "voz.mp3",
        presenceDelayMs: presenceMs || null,
        status: "sending", // reservado: o tick da fila não pega
        scheduledAt: new Date(),
      },
    })
    await (deps.deliverCrmRow || require("../crmDelivery").processOneDelivery)(deps, row, { chain: false })
  } catch (err) {
    console.warn("[agents] áudio:", err?.message || err)
    if (!row) return emTexto(err?.message || err)
  }
  const fim = await prisma.crmDelivery.findUnique({ where: { id: row.id } })
  if (fim?.status === "sent" || (fim?.providerMessageId && !textoSeRecusado)) {
    await registrar({ type: EVENT_OK, payload: { caracteres: audio.chars, duracaoSeg: audio.durationMs ? Math.round(audio.durationMs / 1000) : null, voz: voz.vozNome || voz.vozId }, model: audio.model, costUsd: audio.costUsd })
    return fim.status === "sent" ? { ok: true } : { ok: false, error: fim.error || "WhatsApp não confirmou o áudio." }
  }
  // Não saiu: garante que a fila não tente de novo depois do texto.
  if (["pending", "sending"].includes(fim?.status)) await prisma.crmDelivery.update({ where: { id: row.id }, data: { status: "cancelled", error: "Áudio trocado por texto.", mediaBase64: null } })
  return emTexto(`o áudio não saiu: ${fim?.error || "falha no envio"}`)
}

module.exports = { EVENT_OK, EVENT_TEXTO, SO_TELEFONES_DO_PILOTO, precisaTexto, textoFalado, separar, leadMandouAudio, inicioDoDia, planejar, preparar, registrarTexto, enviar, enviarNota }

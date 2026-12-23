/** Disparo em massa: público, motor de envio, respostas e números. Regras puras em disparoRegras.js. */

const { enqueueUserSend } = require("./sendQueue")
const { ensureWhatsAppConnected } = require("./whatsappConnection")
const { numberExistsOnWhatsapp } = require("./evolution")
const { confirmEvolutionDelivery, assertOutboundRecipient } = require("./crmOutboundSend")
const { isInternalNotifyPhone } = require("./internalNotify")
const { canonicalBrazilMobileDigits, phoneLookupVariants } = require("./participantIdentity")
const { registrarEnvio } = require("./disparoEco")
const R = require("./disparoRegras")
const V = require("./disparoVendas")
const { buildOutboundMessageRaw } = require("./crmMedia")
const {
  CONVERSATION_INCLUDE, emitCrmEvent, ensureContactAndConversation,
  formatConversationRow, formatMessageRow, previewFromBody, resolveContactDisplayName,
} = require("./crmCore")

const MIN = 60_000
const DIA = 24 * 60 * MIN
const RESPOSTA_ATE = 7 * DIA

// ───────────── público ─────────────

/** Confere se tags, listas e etapas são mesmo da conta que envia. */
async function validarPublico(prisma, userId, publico) {
  const tags = [...new Set([...publico.tagIds, ...publico.excluirTagIds])]
  const listas = [...new Set(publico.listaIds)]
  const etapas = [...new Set(publico.etapaIds)]
  if (!publico.tagIds.length && !listas.length && !etapas.length && !V.temFiltro(publico)) return "Escolha pelo menos uma tag, lista, etapa ou filtro de compra."
  const [t, l, e] = await Promise.all([
    prisma.crmTag.count({ where: { id: { in: tags }, userId } }),
    prisma.importBatch.count({ where: { id: { in: listas }, userId, status: "committed" } }),
    prisma.crmKanbanStage.count({ where: { id: { in: etapas }, userId } }),
  ])
  if (t !== tags.length || l !== listas.length || e !== etapas.length) return "Alguma tag, lista ou etapa não existe mais neste número. Escolha de novo."
  return null
}

async function carregarBloqueios(prisma, { organizationId, dias }) {
  const [saidas, recentes] = await Promise.all([
    prisma.crmDisparoDescadastro.findMany({ where: { organizationId }, select: { chave: true, lidJid: true } }),
    dias
      ? prisma.crmDisparoDestino.findMany({
          where: { organizationId, status: "enviado", enviadoEm: { gte: new Date(Date.now() - dias * DIA) } },
          select: { chave: true },
          distinct: ["chave"],
        })
      : [],
  ])
  return {
    saidas: new Set(saidas.flatMap((s) => [s.chave, s.lidJid].filter(Boolean))),
    recentes: new Set(recentes.map((r) => r.chave)),
  }
}

const MOTIVOS = {
  arquivado: "Contato arquivado",
  saiu: "Pediu para não receber",
  tag: "Tem tag excluída",
  recente: "Recebeu disparo há poucos dias",
  conversa: "Conversa em andamento",
  invalido: "Sem número válido",
}

function motivoParaPular(c, publico, bloqueios, agora = Date.now()) {
  const chave = R.chaveDoContato(c)
  if (!chave || /@g\.us$/i.test(c.remoteJid) || isInternalNotifyPhone(c.phone || c.remoteJid)) return "invalido"
  if (bloqueios.saidas.has(chave) || (c.lidJid && bloqueios.saidas.has(c.lidJid))) return "saiu"
  if (c.archived) return "arquivado"
  if (c.tags.some((t) => publico.excluirTagIds.includes(t.tagId))) return "tag"
  if (bloqueios.recentes.has(chave)) return "recente"
  const ultima = c.conversation?.lastMessageAt
  if (publico.horasSemConversa && ultima && agora - new Date(ultima).getTime() < publico.horasSemConversa * 60 * MIN) return "conversa"
  return null
}

const CONTATO = {
  id: true, userId: true, name: true, pushName: true, phone: true, remoteJid: true, lidJid: true, archived: true, lastSeenAt: true,
  tags: { select: { tagId: true } },
  conversation: { select: { id: true, lastMessageAt: true } },
}

async function resolverPublico(prisma, { organizationId, userId, publico }) {
  const OR = []
  if (publico.tagIds.length) {
    OR.push(
      publico.tagsModo === "todas"
        ? { AND: publico.tagIds.map((tagId) => ({ tags: { some: { tagId } } })) }
        : { tags: { some: { tagId: { in: publico.tagIds } } } },
    )
  }
  if (publico.etapaIds.length) OR.push({ conversation: { kanbanStageId: { in: publico.etapaIds } } })
  if (publico.listaIds.length) {
    const daLista = { batchId: { in: publico.listaIds }, status: { in: ["matched", "created"] } }
    OR.push({ importItems: { some: daLista } })
    // Linhas cujo contato foi mesclado ou recriado: acha pelo telefone.
    const soltos = await prisma.importBatchItem.findMany({
      where: { ...daLista, contactId: null, phoneNorm: { not: null } },
      select: { phoneNorm: true },
    })
    if (soltos.length) OR.push({ phone: { in: [...new Set(soltos.flatMap((s) => phoneLookupVariants(s.phoneNorm)))] } })
  }
  const filtrar = V.temFiltro(publico)
  const [achados, bloqueios, comercial] = await Promise.all([
    // Sem tag, lista nem etapa, o filtro de compra ou orçamento vale para todos os contatos do número.
    prisma.crmContact.findMany({ where: { userId, ...(OR.length ? { OR } : {}) }, select: CONTATO, orderBy: { createdAt: "asc" } }),
    carregarBloqueios(prisma, { organizationId, dias: publico.diasSemDisparo }),
    filtrar ? V.comprasEOrcamentos(prisma, { userId }) : null,
  ])
  const contatos = filtrar ? achados.filter((c) => V.passaNoFiltro(publico, comercial.get(c.id))) : achados
  const vistos = new Set()
  const destinos = []
  const fora = {}
  let encontrados = 0
  for (const c of contatos) {
    const chave = R.chaveDoContato(c)
    if (chave && vistos.has(chave)) continue
    if (chave) vistos.add(chave)
    encontrados += 1
    const motivo = motivoParaPular(c, publico, bloqueios)
    if (motivo) fora[motivo] = (fora[motivo] || 0) + 1
    else destinos.push({ ...c, chave })
  }
  return {
    encontrados,
    destinos,
    semConversa: destinos.filter((c) => !c.lastSeenAt && !c.conversation?.lastMessageAt).length,
    excluidos: Object.entries(fora).map(([id, total]) => ({ id, motivo: MOTIVOS[id], total })),
  }
}

/** Quanto o número já enviou hoje: disparos e mensagens agendadas pelo Claude, que saem do mesmo WhatsApp. */
async function enviadosHoje(prisma, userId) {
  const desde = R.inicioDoDia(new Date())
  const [a, b] = await Promise.all([
    prisma.crmDisparoDestino.count({ where: { userId, status: { in: ["enviado", "enviando"] }, OR: [{ enviadoEm: { gte: desde } }, { status: "enviando" }] } }),
    prisma.scheduledMessage.count({ where: { userId, status: "sent", sentAt: { gte: desde } } }),
  ])
  return a + b
}

/** Em quantos dias diferentes, antes de hoje e nas últimas duas semanas, o número já fez disparos. */
async function diasUsados(prisma, userId) {
  const hoje = R.inicioDoDia(new Date())
  const [r] = await prisma.$queryRaw`
    SELECT COUNT(DISTINCT date_trunc('day', "enviadoEm" - interval '3 hours'))::int AS dias FROM "CrmDisparoDestino"
    WHERE "userId" = ${userId} AND status = 'enviado' AND "enviadoEm" >= ${new Date(+hoje - 14 * DIA)} AND "enviadoEm" < ${hoje}`
  return r.dias
}

async function criarDisparo(prisma, { organizationId, userId, criadoPorId, nome, publico, mensagens, ritmo, agendadoPara, midia = null }) {
  const { destinos } = await resolverPublico(prisma, { organizationId, userId, publico })
  if (!destinos.length) return { erro: "Ninguém entrou neste público. Ajuste a seleção ou os filtros." }
  if (destinos.length > R.MAX_DESTINOS) return { erro: `O máximo é ${R.MAX_DESTINOS} contatos por disparo. Divida em partes.` }
  const variantes = R.distribuirVariantes(destinos.length, mensagens.length)
  const disparo = await prisma.$transaction(
    async (tx) => {
      const d = await tx.crmDisparo.create({
        data: { organizationId, userId, criadoPorId, nome, publico, mensagens, ritmo, agendadoPara: agendadoPara || new Date(), midiaTipo: midia?.tipo || null },
      })
      if (midia) await tx.crmDisparoMidia.create({ data: { disparoId: d.id, ...midia } })
      await tx.crmDisparoDestino.createMany({
        data: R.embaralhar(destinos).map((c, i) => ({
          disparoId: d.id, organizationId, userId, contactId: c.id, conversationId: c.conversation?.id || null,
          chave: c.chave, nome: resolveContactDisplayName(c) || null, telefone: c.phone || null, ordem: i, variante: variantes[i],
        })),
      })
      return d
    },
    { timeout: 30_000 },
  )
  return { disparo }
}

// ───────────── motor ─────────────

const emAndamento = new Set() // contas com envio em curso neste processo

const pausar = (prisma, id, motivoPausa) =>
  prisma.crmDisparo.updateMany({
    where: { id, status: "rodando" },
    data: { status: "pausado", travaUserId: null, motivoPausa, proximoEnvioEm: null },
  })

/** Agendados que já podem começar; se o número está ocupado, ficam na fila. */
async function iniciarAgendados(prisma) {
  const prontos = await prisma.crmDisparo.findMany({
    where: { status: "agendado", agendadoPara: { lte: new Date() } },
    orderBy: { agendadoPara: "asc" },
    select: { id: true, userId: true, iniciadoEm: true },
    take: 200,
  })
  const ocupados = new Set(
    prontos.length
      ? (await prisma.crmDisparo.findMany({ where: { travaUserId: { not: null } }, select: { travaUserId: true } })).map((d) => d.travaUserId)
      : [],
  )
  for (const d of prontos) {
    if (ocupados.has(d.userId)) continue
    ocupados.add(d.userId)
    const agora = new Date()
    await prisma.crmDisparo
      .updateMany({
        where: { id: d.id, status: "agendado" },
        data: { status: "rodando", travaUserId: d.userId, iniciadoEm: d.iniciadoEm || agora, proximoEnvioEm: agora, motivoPausa: null },
      })
      .catch((err) => {
        if (err?.code !== "P2002") throw err // outro processo pegou o número primeiro
      })
  }
}

async function processarDisparos(deps) {
  const { prisma } = deps
  await prisma.crmDisparoDestino.updateMany({
    where: { status: "enviando", updatedAt: { lt: new Date(Date.now() - 5 * MIN) } },
    data: { status: "falhou", motivo: "Envio incerto: o sistema reiniciou no meio. Não reenviamos para não duplicar." },
  })
  await iniciarAgendados(prisma)
  const prontos = await prisma.crmDisparo.findMany({
    where: { status: "rodando", proximoEnvioEm: { lte: new Date() } },
    select: { id: true, userId: true },
  })
  await Promise.all(
    prontos
      .filter((d) => !emAndamento.has(d.userId))
      .map(async (d) => {
        emAndamento.add(d.userId)
        try {
          // Tudo dentro da fila da conta: pausar ou cancelar vale até o último instante antes do envio.
          await enqueueUserSend(d.userId, () => passo(deps, d.id))
        } catch (err) {
          console.error("[disparos]", d.id, err?.message || err)
          await prisma.crmDisparo
            .updateMany({ where: { id: d.id, status: "rodando" }, data: { proximoEnvioEm: new Date(Date.now() + MIN) } })
            .catch(() => {})
        } finally {
          emAndamento.delete(d.userId)
        }
      }),
  )
}

/** Sinais de número restrito nos últimos envios. A falha real só chega depois, pelo webhook. */
async function sinalDeBloqueio(prisma, d) {
  const desde = d.retomadoEm || d.iniciadoEm || d.createdAt
  const envios = await prisma.crmDisparoDestino.findMany({
    where: { disparoId: d.id, status: "enviado", enviadoEm: { gte: desde }, providerMessageId: { not: null } },
    orderBy: { enviadoEm: "desc" },
    take: 40,
    select: { providerMessageId: true, enviadoEm: true, respondidoEm: true },
  })
  if (envios.length < 3) return null
  const msgs = await prisma.crmMessage.findMany({
    where: { userId: d.userId, messageId: { in: envios.map((e) => e.providerMessageId) } },
    select: { messageId: true, status: true },
  })
  const status = new Map(msgs.map((m) => [m.messageId, m.status]))
  if (envios.slice(0, 3).every((e) => status.get(e.providerMessageId) === "failed")) {
    return "O WhatsApp recusou as 3 últimas mensagens. O número pode estar restrito: confira no celular antes de retomar."
  }
  const antigos = envios.filter((e) => Date.now() - e.enviadoEm.getTime() > 10 * MIN).slice(0, 10)
  if (antigos.length === 10 && !antigos.some((e) => e.respondidoEm || ["delivered", "read"].includes(status.get(e.providerMessageId)))) {
    return "Nenhuma das últimas 10 mensagens foi entregue. O número pode estar restrito: confira no celular antes de retomar."
  }
  return null
}

async function passo(deps, disparoId) {
  const { prisma } = deps
  const agora = new Date()
  // Reserva: outro processo (deploy) não pega o mesmo passo. O horário certo é gravado no fim.
  const reserva = await prisma.crmDisparo.updateMany({
    where: { id: disparoId, status: "rodando", proximoEnvioEm: { lte: agora } },
    data: { proximoEnvioEm: new Date(agora.getTime() + 5 * MIN) },
  })
  if (!reserva.count) return
  const d = await prisma.crmDisparo.findUnique({ where: { id: disparoId } })
  const { ritmo, publico, mensagens } = d
  const marcar = (data) => prisma.crmDisparo.updateMany({ where: { id: d.id, status: "rodando" }, data })

  if (!R.dentroDaJanela(ritmo, agora)) {
    // Alguns minutos de folga para não começar sempre na hora cheia.
    return marcar({ enviadosNoBloco: 0, proximoEnvioEm: new Date(R.proximaJanela(ritmo, agora).getTime() + R.entre(0, 8 * MIN)) })
  }
  const usados = ritmo.aquecer ? await diasUsados(prisma, d.userId) : 0
  if ((await enviadosHoje(prisma, d.userId)) >= R.limiteDoDia(ritmo, usados)) {
    return marcar({ enviadosNoBloco: 0, proximoEnvioEm: new Date(R.amanha(ritmo, agora).getTime() + R.entre(0, 8 * MIN)) })
  }
  const bloqueio = await sinalDeBloqueio(prisma, d)
  if (bloqueio) return pausar(prisma, d.id, bloqueio)
  const conn = await ensureWhatsAppConnected(prisma, d.userId)
  if (!conn) return pausar(prisma, d.id, "WhatsApp desconectado. Reconecte e retome.")

  const resultado = await enviarProximo(deps, { d, conn, publico, mensagens })
  if (resultado === "fim") {
    return marcar({ status: "concluido", travaUserId: null, concluidoEm: new Date(), proximoEnvioEm: null })
  }
  if (resultado === "seguir") return marcar({ proximoEnvioEm: new Date() })

  const falhas = resultado === "enviado" ? 0 : d.falhasSeguidas + 1
  if (falhas >= 3) {
    await marcar({ falhasSeguidas: 0 })
    return pausar(prisma, d.id, "3 falhas seguidas. Confira a conexão do WhatsApp antes de retomar.")
  }
  const bloco = d.enviadosNoBloco + (resultado === "enviado" ? 1 : 0)
  const fazPausa = resultado === "enviado" && ritmo.pausaCada > 0 && bloco >= ritmo.pausaCada
  const espera =
    R.entre(ritmo.intervaloMin * 1000, ritmo.intervaloMax * 1000) +
    (fazPausa ? R.entre(ritmo.pausaMin * MIN, ritmo.pausaMax * MIN) : 0)
  return marcar({ falhasSeguidas: falhas, enviadosNoBloco: fazPausa ? 0 : bloco, proximoEnvioEm: new Date(Date.now() + espera) })
}

/** @returns "enviado" | "falhou" | "seguir" (só pulou gente) | "fim" */
async function enviarProximo(deps, { d, conn, publico, mensagens }) {
  const { prisma, io, sendText, sendMedia, fetchChatMessages, findMessageById } = deps
  const midia = d.midiaTipo ? await prisma.crmDisparoMidia.findUnique({ where: { disparoId: d.id } }) : null
  if (d.midiaTipo && !midia) throw new Error("mídia do disparo não encontrada")
  const bloqueios = await carregarBloqueios(prisma, { organizationId: d.organizationId, dias: publico.diasSemDisparo })
  const fila = await prisma.crmDisparoDestino.findMany({
    where: { disparoId: d.id, status: "pendente" },
    orderBy: { ordem: "asc" },
    take: 50,
    include: { contact: { select: CONTATO } },
  })
  if (!fila.length) return "fim"

  for (const destino of fila) {
    const pular = (motivo) =>
      prisma.crmDisparoDestino.updateMany({ where: { id: destino.id, status: "pendente" }, data: { status: "pulado", motivo } })
    const c = destino.contact
    if (!c) { await pular("Contato excluído"); continue }
    if (c.userId !== d.userId) { await pular("Contato mudou de vendedor"); continue }
    if (bloqueios.saidas.has(destino.chave)) { await pular(MOTIVOS.saiu); continue }
    const motivo = motivoParaPular(c, publico, bloqueios)
    if (motivo) { await pular(MOTIVOS[motivo]); continue }
    // Comprou ou fechou o orçamento depois que o disparo foi criado.
    if (V.temFiltro(publico) && !V.passaNoFiltro(publico, (await V.comprasEOrcamentos(prisma, { userId: d.userId, contactIds: [c.id] })).get(c.id))) {
      await pular("Saiu do filtro de compra ou orçamento")
      continue
    }

    // Dois destinos que viraram a mesma pessoa numa mesclagem.
    if (await prisma.crmDisparoDestino.count({ where: { disparoId: d.id, contactId: c.id, status: "enviado" } })) {
      await pular("Já recebeu este disparo")
      continue
    }

    // Primeira conversa: número sem WhatsApp não é tentado (insistir em número inválido pesa contra a conta).
    if (c.phone && !c.conversation?.lastMessageAt) {
      const r = await numberExistsOnWhatsapp(conn.instanceName, c.phone).catch(() => ({ ok: false }))
      if (!r.ok) return "falhou" // não deu para conferir: continua pendente e tenta depois
      if (!r.exists) { await pular("Número sem WhatsApp"); continue }
    }

    const { conversation: conversa } = await ensureContactAndConversation(prisma, d.userId, c.remoteJid, { phone: c.phone })
    const texto = R.montarTexto(mensagens[destino.variante] || mensagens[0], c)

    // Última conferência e posse do destino, já na vez dele.
    const atual = await prisma.crmDisparo.findUnique({ where: { id: d.id }, select: { status: true } })
    if (atual?.status !== "rodando") return "seguir"
    const meu = await prisma.crmDisparoDestino.updateMany({
      where: { id: destino.id, status: "pendente" },
      data: { status: "enviando", corpo: texto, conversationId: conversa.id },
    })
    if (!meu.count) continue

    let envio
    try {
      const to = assertOutboundRecipient(conversa)
      registrarEnvio(d.userId, texto)
      const resp = midia
        ? await sendMedia(conn.instanceName, to, {
            mediatype: midia.tipo, media: Buffer.from(midia.dados).toString("base64"), mimetype: midia.mime, fileName: midia.nome, caption: texto, jaConvertido: true,
          })
        : await sendText(conn.instanceName, to, texto)
      envio = await confirmEvolutionDelivery(
        { fetchChatMessages, findMessageById },
        { instanceName: conn.instanceName, conversation: conversa, to, resp, context: "disparo", mediaType: midia?.tipo || "none" },
      )
      // Só a referência do WhatsApp: copiar o arquivo em cada conversa encheria o banco.
      if (midia) envio.raw = buildOutboundMessageRaw({ providerMessageId: envio.messageId, remoteJid: conversa.remoteJid, evolutionResp: resp })
    } catch (err) {
      const incerto = err?.code === "EVOLUTION_TIMEOUT"
      await prisma.crmDisparoDestino.update({
        where: { id: destino.id },
        data: {
          status: "falhou",
          motivo: incerto ? "Envio incerto: o WhatsApp não respondeu a tempo. Não reenviamos para não duplicar." : String(err?.message || "Falha ao enviar").slice(0, 300),
        },
      })
      return "falhou"
    }

    const quando = new Date()
    // Primeiro o destino: se o resto falhar, a mensagem não é contada como incerta.
    await prisma.crmDisparoDestino.update({
      where: { id: destino.id },
      data: { status: "enviado", providerMessageId: envio.messageId, enviadoEm: quando },
    })
    try {
      await gravarNaConversa(prisma, io, { d, conversa, envio, texto, quando, midia })
    } catch (err) {
      console.error("[disparos] gravar na conversa:", err?.message || err)
    }
    return "enviado"
  }
  return "seguir"
}

async function gravarNaConversa(prisma, io, { d, conversa, envio, texto, quando, midia }) {
  const tipo = midia?.tipo || "text"
  const autoria = { source: "flow", sentBySource: "campanha", sentByUserId: d.criadoPorId }
  const message = await prisma.crmMessage.upsert({
    where: { conversationId_messageId: { conversationId: conversa.id, messageId: envio.messageId } },
    create: {
      userId: d.userId, conversationId: conversa.id, messageId: envio.messageId, fromMe: true, type: tipo,
      ...(midia ? { mediaMime: midia.mime, raw: envio.raw } : {}),
      body: texto, status: envio.crmStatus || "sent", timestamp: quando, ...autoria,
    },
    update: { body: texto, ...autoria },
  })
  // Não reabre conversa resolvida nem reinicia o relógio dos fluxos "sem resposta".
  const conversation = await prisma.crmConversation.update({
    where: { id: conversa.id },
    data: {
      lastMessageAt: quando,
      lastMessagePreview: previewFromBody(texto, tipo),
      lastMessageFromMe: true,
      disparoEm: quando,
      ...(conversa.lastMessageFromMe ? {} : { noReplySinceAt: null }),
    },
    include: CONVERSATION_INCLUDE,
  })
  emitCrmEvent(io, d.userId, "crm:message", {
    conversationId: conversa.id,
    message: formatMessageRow(message),
    conversation: formatConversationRow(conversation),
  })
}

// ───────────── respostas e descadastro ─────────────

async function descadastrar(prisma, { organizationId, userId, contato, chave, origem }) {
  const k = chave || R.chaveDoContato(contato)
  if (!k) return null
  return prisma.crmDisparoDescadastro.upsert({
    where: { organizationId_chave: { organizationId, chave: k } },
    create: { organizationId, userId, chave: k, lidJid: contato ? R.lidDoContato(contato) : null, nome: contato ? resolveContactDisplayName(contato) || null : null, origem },
    update: {},
  })
}

/** Mensagem do lead: marca a resposta e trata o "SAIR". @returns true se a pessoa pediu para sair. */
async function aoResponderDisparo(prisma, { conversation, message }) {
  const c = conversation?.contact
  if (!c) return false
  const chaves = [R.chaveDoContato(c), c.lidJid].filter(Boolean)
  const destino = await prisma.crmDisparoDestino.findFirst({
    where: {
      status: "enviado",
      enviadoEm: { lt: message.timestamp },
      OR: [{ contactId: c.id }, { userId: conversation.userId, chave: { in: chaves } }],
    },
    orderBy: { enviadoEm: "desc" },
  })
  if (!destino) return false
  const saiu = R.pediuParaSair(message.body)
  const data = {}
  if (!destino.respondidoEm && message.timestamp - destino.enviadoEm < RESPOSTA_ATE) data.respondidoEm = message.timestamp
  if (saiu && !destino.saiuEm) data.saiuEm = message.timestamp
  if (Object.keys(data).length) await prisma.crmDisparoDestino.update({ where: { id: destino.id }, data })
  if (!saiu) return false

  await descadastrar(prisma, { organizationId: destino.organizationId, userId: conversation.userId, contato: c, origem: "resposta" })
  // Nada automático continua agendado para quem pediu para sair.
  await require("./crmFlows").cancelPendingFlowDeliveries(prisma, conversation.id, { reason: "Pediu para sair." })
  await prisma.crmDelivery.updateMany({
    where: { conversationId: conversation.id, status: "pending" },
    data: { status: "cancelled", error: "Pediu para sair." },
  })
  return true
}

// ───────────── números ─────────────

const NUMEROS_VAZIOS = { total: 0, pendentes: 0, enviados: 0, entregues: 0, lidas: 0, falhas: 0, pulados: 0, respostas: 0, saidas: 0, vendas: 0, receita: 0, orcamentos: 0 }

/** Resultado por disparo (e por variação). "Entregue" vem do WhatsApp, não do envio. */
async function numeros(prisma, disparoIds, { porVariante = false } = {}) {
  if (!disparoIds.length) return []
  const [rows, ganhos] = await Promise.all([prisma.$queryRaw`
    SELECT d."disparoId", d."variante",
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE d.status IN ('pendente','enviando'))::int AS pendentes,
      COUNT(*) FILTER (WHERE d.status = 'enviado' AND m.status IS DISTINCT FROM 'failed')::int AS enviados,
      COUNT(*) FILTER (WHERE d.status = 'enviado' AND (m.status IN ('delivered','read') OR d."respondidoEm" IS NOT NULL))::int AS entregues,
      COUNT(*) FILTER (WHERE d.status = 'enviado' AND m.status = 'read')::int AS lidas,
      COUNT(*) FILTER (WHERE d.status = 'falhou' OR (d.status = 'enviado' AND m.status = 'failed'))::int AS falhas,
      COUNT(*) FILTER (WHERE d.status = 'pulado')::int AS pulados,
      COUNT(d."respondidoEm")::int AS respostas,
      COUNT(d."saiuEm")::int AS saidas
    FROM "CrmDisparoDestino" d
    LEFT JOIN LATERAL (
      SELECT status FROM "CrmMessage" WHERE "userId" = d."userId" AND "messageId" = d."providerMessageId" LIMIT 1
    ) m ON true
    WHERE d."disparoId" = ANY(${disparoIds})
    GROUP BY 1, 2 ORDER BY 1, 2`, V.conversoes(prisma, disparoIds)])
  for (const r of rows) {
    const meus = ganhos.filter((g) => g.disparoId === r.disparoId && g.variante === r.variante)
    for (const k of ["vendas", "receita", "orcamentos"]) r[k] = meus.reduce((s, g) => s + g[k], 0)
  }
  if (porVariante) return rows
  const soma = new Map(disparoIds.map((id) => [id, { ...NUMEROS_VAZIOS }]))
  for (const r of rows) for (const k of Object.keys(NUMEROS_VAZIOS)) soma.get(r.disparoId)[k] += r[k]
  return soma
}

module.exports = {
  validarPublico, resolverPublico, criarDisparo, enviadosHoje, diasUsados, processarDisparos,
  aoResponderDisparo, descadastrar, numeros, canonical: canonicalBrazilMobileDigits,
}

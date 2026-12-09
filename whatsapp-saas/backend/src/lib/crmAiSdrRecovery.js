/**
 * Mensagens perdidas (SDR Vesto v2).
 *
 * Quando a instância da Vesto reconecta (boot do backend ou volta do CONNECTING), o backfill
 * já existente busca na Evolution o que chegou e importa no CRM o que faltava (source "import",
 * sem disparar fluxos). Aqui tratamos SÓ as mensagens do lead importadas nesta rodada:
 *
 *  - conversa NOVA (criada por esta importação) → o SDR responde normalmente
 *    (no máximo MAX_AUTO conversas por rodada e só se a mensagem tem até MAX_AGE);
 *  - mensagem antiga de conversa que já existia → só registra, sem resposta automática;
 *  - se houve qualquer mensagem recuperada, o Leo recebe a lista.
 *
 * Nunca olha mensagens que já estavam no CRM antes da rodada.
 */

const MAX_AUTO = Math.max(0, Number(process.env.AI_SDR_RECOVERY_MAX_AUTO || 5))
const MAX_AGE_MS = Math.max(10 * 60 * 1000, Number(process.env.AI_SDR_RECOVERY_MAX_AGE_MS || 6 * 3600 * 1000))
const MIN_LOOKBACK_MS = 30 * 60 * 1000
const MAX_LOOKBACK_MS = 24 * 3600 * 1000

const cfg = () => require("./crmAiSdrConfig")
const digits = (v) => String(v || "").replace(/\D/g, "")

function recoveryEnabled() {
  const raw = String(process.env.AI_SDR_RECOVERY_ENABLED ?? "true").trim().toLowerCase()
  return !["0", "false", "off", "no"].includes(raw)
}

function fmtTime(d) {
  try {
    return new Date(d).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
  } catch {
    return String(d)
  }
}

/**
 * Trata as mensagens do lead importadas a partir de runStart (uma rodada de recuperação).
 * @returns {{ recovered:number, newAnswered:string[], newNotAnswered:string[], existing:string[], alertOk:boolean|null }}
 */
async function postProcessRecoveredMessages(deps, { userId, runStart, reason = "recovery", now = Date.now() } = {}) {
  const { prisma } = deps
  const out = { recovered: 0, newAnswered: [], newNotAnswered: [], existing: [], alertOk: null }
  if (!recoveryEnabled() || !prisma?.crmMessage || !runStart) return out
  if (String(userId) !== String(cfg().VESTO_USER_ID)) return out

  const rows = await prisma.crmMessage.findMany({
    where: { userId, fromMe: false, source: "import", createdAt: { gte: runStart } },
    orderBy: { timestamp: "asc" },
    take: 300,
  })
  if (!rows.length) return out

  const byConv = new Map()
  for (const m of rows) {
    if (!byConv.has(m.conversationId)) byConv.set(m.conversationId, [])
    byConv.get(m.conversationId).push(m)
  }

  const lines = []
  let autoCount = 0
  for (const [conversationId, msgs] of byConv) {
    const conversation = await prisma.crmConversation.findUnique({
      where: { id: conversationId },
      include: { contact: { include: { tags: { include: { tag: true } } } } },
    })
    if (!conversation || cfg().isGroupOrBroadcast(conversation.remoteJid)) continue
    out.recovered += msgs.length
    const last = msgs[msgs.length - 1]
    const name = conversation.contact?.name || "Lead"
    const phone = digits(conversation.contact?.phone || conversation.remoteJid)
    const preview = String(last.body || `[${last.type || "mensagem"}]`).replace(/\s+/g, " ").slice(0, 60)
    const label = `${name} (${phone ? `+${phone}` : "sem número"}) ${fmtTime(last.timestamp)} — "${preview}"${msgs.length > 1 ? ` (+${msgs.length - 1})` : ""}`

    const isNew = conversation.createdAt && new Date(conversation.createdAt).getTime() >= new Date(runStart).getTime() - 5000
    const priorOurs = isNew
      ? await prisma.crmMessage.count({ where: { conversationId, fromMe: true } })
      : 1
    if (isNew && priorOurs === 0) {
      const age = now - new Date(last.timestamp).getTime()
      if (autoCount < MAX_AUTO && age <= MAX_AGE_MS) {
        autoCount += 1
        const message = { ...last, source: "recovery" }
        let res = null
        try {
          const sdr = require("./crmAiSdrVesto")
          res = await sdr.maybeReplyWithSdr(deps, { conversation, message })
        } catch (err) {
          res = { skipped: true, reason: err?.message || String(err) }
        }
        try {
          const { maybeScheduleOpeningFallback } = require("./crmAiSdrFallback")
          await maybeScheduleOpeningFallback(deps, { conversation, message: last })
        } catch {
          /* ignore */
        }
        const note = res?.queued ? "SDR respondendo" : `SDR não atuou (${res?.reason || "?"})`
        out.newAnswered.push(conversationId)
        lines.push(`🆕 ${label} · ${note}`)
      } else {
        out.newNotAnswered.push(conversationId)
        lines.push(`🆕 ${label} · sem resposta automática (${age > MAX_AGE_MS ? "mensagem antiga" : "limite da rodada"})`)
      }
    } else {
      out.existing.push(conversationId)
      lines.push(`📌 ${label} · só registrada`)
    }
  }

  if (lines.length) {
    const text = [
      `📥 Mensagens recuperadas após reconexão (${reason}): ${out.recovered}`,
      ...lines.slice(0, 15),
      lines.length > 15 ? `… e mais ${lines.length - 15} conversa(s)` : null,
      "🆕 = conversa nova (SDR responde) · 📌 = conversa existente (só registrada, sem resposta automática)",
    ]
      .filter(Boolean)
      .join("\n")
    try {
      const { sendAlertToLeo } = require("./leadAlert")
      const r = await sendAlertToLeo(deps, { userId, text })
      out.alertOk = Boolean(r?.ok)
      if (!r?.ok) console.warn("[ai-sdr] recovery alerta Leo:", r?.error)
    } catch (err) {
      out.alertOk = false
      console.warn("[ai-sdr] recovery alerta Leo:", err?.message || err)
    }
  }
  console.log(
    `[ai-sdr] recovery ${reason}: recuperadas=${out.recovered} novas_respondidas=${out.newAnswered.length} novas_sem_resposta=${out.newNotAnswered.length} existentes=${out.existing.length}`,
  )
  return out
}

/** Janela de busca: desde a última mensagem registrada da conta (com folga), entre 30 min e 24 h. */
async function lookbackSinceLastMessage(prisma, userId, now = Date.now()) {
  const last = await prisma.crmMessage.findFirst({
    where: { userId },
    orderBy: { timestamp: "desc" },
    select: { timestamp: true },
  })
  const lastMs = last?.timestamp ? new Date(last.timestamp).getTime() : now - MAX_LOOKBACK_MS
  return Math.min(MAX_LOOKBACK_MS, Math.max(MIN_LOOKBACK_MS, now - lastMs + 10 * 60 * 1000))
}

/**
 * Boot do backend: se a instância da Vesto está conectada, busca na Evolution o que chegou
 * desde a última mensagem registrada e trata o que foi importado.
 */
async function runVestoBootRecovery(deps) {
  const { prisma } = deps
  if (!recoveryEnabled()) return { skipped: true, reason: "disabled" }
  const userId = cfg().VESTO_USER_ID
  const conn = await prisma.whatsAppConnection.findUnique({ where: { userId } }).catch(() => null)
  if (!conn?.connected || !conn.instanceName) return { skipped: true, reason: "disconnected" }
  const sinceMs = await lookbackSinceLastMessage(prisma, userId)
  const runStart = new Date()
  const { backfillRecentCrmAfterRecovery } = require("./whatsappSyncHealth")
  const bf = await backfillRecentCrmAfterRecovery(deps, { userId, instanceName: conn.instanceName, sinceMs, mode: "reconnect" })
  console.log(
    `[ai-sdr] boot recovery ${conn.instanceName}: janela=${Math.round(sinceMs / 60000)}min imported=${bf?.importedTotal ?? bf?.imported ?? 0} skipped=${bf?.skipped || false} reason=${bf?.reason || ""}`,
  )
  const post = await postProcessRecoveredMessages(deps, { userId, runStart, reason: "boot" })
  return { backfill: bf, post }
}

module.exports = {
  MAX_AUTO,
  MAX_AGE_MS,
  recoveryEnabled,
  postProcessRecoveredMessages,
  lookbackSinceLastMessage,
  runVestoBootRecovery,
}

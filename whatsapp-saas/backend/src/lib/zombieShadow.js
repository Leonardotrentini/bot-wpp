/**
 * MODO SOMBRA do detector de zombie (zombieUpsertSilence).
 *
 * Só LEITURA: calcula o que regras mais rígidas decidiriam e devolve um objeto
 * para ser anexado ao `meta` do evento `soft_restart` que já é gravado hoje.
 * Não reinicia, não escreve em tabela nenhuma, não muda flags de conexão.
 * Qualquer erro/timeout vira `{ error }` — nunca propaga para o detector.
 *
 * Fatos coletados:
 *  - inbound1to1: mensagens RECEBIDAS (1:1) que a Evolution tem na janela
 *  - missingInCrm: quantas dessas não existem no CRM (prova real de perda)
 *  - storeMsgs: total de mensagens que a Evolution devolveu na janela; 0 = servidor
 *    sem histórico (ou conta muda) → evidence/wouldRestart ficam null (desconhecido)
 *  - restartsTodayBrt: reinícios executados hoje (dia de Brasília) segundo a
 *    tabela de auditoria — o contador em memória zera a cada deploy
 *
 * Kill switch: ZOMBIE_SHADOW_DISABLED=true
 */

const SHADOW_VERSION = 1
const SHADOW_TIMEOUT_MS = Number(process.env.ZOMBIE_SHADOW_TIMEOUT_MS || 8000)
const SHADOW_MAX_WINDOW_MS = 12 * 3600e3
/** Folga para webhooks ainda em processamento não contarem como "faltando". */
const SHADOW_GRACE_MS = 90 * 1000
const SHADOW_PAGE_SIZE = 200
const BRT_OFFSET_MS = 3 * 3600e3

function isShadowEnabled() {
  return String(process.env.ZOMBIE_SHADOW_DISABLED || "").toLowerCase() !== "true"
}

/** Início do dia corrente em Brasília (UTC−3, sem horário de verão). */
function brtDayStart(now = Date.now()) {
  const shifted = new Date(now - BRT_OFFSET_MS)
  shifted.setUTCHours(0, 0, 0, 0)
  return new Date(shifted.getTime() + BRT_OFFSET_MS)
}

function recordTsMs(rec) {
  const raw = rec?.messageTimestamp
  const n = Number(raw?.low ?? raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  return n < 1e12 ? n * 1000 : n
}

function isOneToOneJid(jid) {
  const s = String(jid || "")
  if (!s) return false
  if (s.endsWith("@g.us") || s.endsWith("@broadcast") || s.endsWith("@newsletter")) return false
  return true
}

/** Extrai as mensagens recebidas 1:1 dentro da janela (filtro no cliente). */
function pickInboundOneToOne(records, { fromMs, toMs }) {
  const out = new Map()
  for (const rec of records || []) {
    const key = rec?.key || {}
    if (key.fromMe) continue
    if (!isOneToOneJid(key.remoteJid)) continue
    const id = String(key.id || "").trim()
    if (!id) continue
    const ts = recordTsMs(rec)
    if (!ts || ts < fromMs || ts > toMs) continue
    if (!out.has(id)) out.set(id, ts)
  }
  return out
}

function shadowWindow(row, now = Date.now()) {
  const upsertAt = row?.lastWebhookAt ? new Date(row.lastWebhookAt).getTime() : 0
  const since = upsertAt ? now - upsertAt + 3600e3 : 7 * 3600e3
  const span = Math.min(SHADOW_MAX_WINDOW_MS, Math.max(90 * 60 * 1000, since))
  return { fromMs: now - span, toMs: now - SHADOW_GRACE_MS }
}

async function computeShadowInner(deps, row, proof) {
  const { prisma, findRecentMessages, restartMaxPerDay = 3 } = deps
  const now = Date.now()
  const { fromMs, toMs } = shadowWindow(row, now)
  const out = {
    v: SHADOW_VERSION,
    proof: proof?.reason || null,
    windowMin: Math.round((toMs - fromMs) / 60000),
  }

  // 1) Teto diário pela auditoria (durável), dia de Brasília.
  if (prisma?.whatsAppEvolutionActionAudit) {
    const n = await prisma.whatsAppEvolutionActionAudit.count({
      where: {
        instanceName: row.instanceName,
        action: "restart",
        manual: false,
        allowed: true,
        result: "ok",
        createdAt: { gte: brtDayStart(now) },
      },
    })
    out.restartsTodayBrt = n
    out.capWouldBlock = n >= restartMaxPerDay
  }

  // 2) Prova real: mensagem recebida na Evolution que não está no CRM.
  const page = await findRecentMessages(row.instanceName, {
    fromMs,
    toMs: now,
    pageSize: SHADOW_PAGE_SIZE,
  })
  const inbound = pickInboundOneToOne(page?.records, { fromMs, toMs })
  out.inbound1to1 = inbound.size
  out.truncated = Boolean(page?.pages > 1)
  // Evolution sem histórico gravado (DATABASE_SAVE_DATA_NEW_MESSAGE=false) devolve
  // zero mensagens de qualquer tipo: aí não há como provar nada — veredito "desconhecido".
  out.storeMsgs = Number(page?.total) || (page?.records || []).length
  const storeBlind = out.storeMsgs === 0

  let missing = 0
  let oldestMissing = 0
  if (inbound.size) {
    const ids = [...inbound.keys()]
    const found = await prisma.crmMessage.findMany({
      where: { userId: row.userId, messageId: { in: ids } },
      select: { messageId: true },
    })
    const have = new Set(found.map((m) => m.messageId))
    for (const [id, ts] of inbound.entries()) {
      if (have.has(id)) continue
      missing += 1
      if (!oldestMissing || ts < oldestMissing) oldestMissing = ts
    }
  }
  out.missingInCrm = missing
  if (oldestMissing) out.oldestMissingAgeMin = Math.round((now - oldestMissing) / 60000)

  // Veredito das regras em teste (não aplicado a nada).
  out.evidence = storeBlind ? null : missing > 0
  out.wouldRestart = storeBlind ? null : missing > 0 && !out.capWouldBlock
  out.ms = Date.now() - now
  return out
}

/**
 * Nunca lança. Retorna null se desligado; `{ v, error }` se falhar/estourar o tempo.
 */
async function computeZombieShadow(deps, row, proof) {
  if (!isShadowEnabled()) return null
  let timer = null
  try {
    return await Promise.race([
      computeShadowInner(deps, row, proof),
      new Promise((resolve) => {
        timer = setTimeout(
          () => resolve({ v: SHADOW_VERSION, proof: proof?.reason || null, error: "timeout" }),
          SHADOW_TIMEOUT_MS,
        )
      }),
    ])
  } catch (err) {
    return {
      v: SHADOW_VERSION,
      proof: proof?.reason || null,
      error: String(err?.message || err).slice(0, 160),
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

module.exports = {
  SHADOW_VERSION,
  SHADOW_TIMEOUT_MS,
  isShadowEnabled,
  brtDayStart,
  pickInboundOneToOne,
  shadowWindow,
  computeZombieShadow,
}

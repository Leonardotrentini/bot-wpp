/**
 * Arquivo comprimido das mensagens antigas da Evolution 2 (banco próprio dela, NÃO o do CRM).
 *
 * A Evolution relê/ordena todas as mensagens da instância a cada findChats; mensagem velha só
 * encarece. Esta rotina tira da tabela "Message" o que passou do prazo e guarda em
 * archive_vesto.message_chunk (gzip), no mesmo banco — fora do caminho das buscas.
 *
 * Garantias por lote (uma transação):
 *  1. trava as linhas, comprime, grava o arquivo
 *  2. relê o arquivo do banco, descomprime e confere o hash
 *  3. só então apaga da "Message" — e confere a contagem; qualquer divergência desfaz tudo
 *
 * Desligado por padrão. Ver docs/evo-archive.md.
 */
const zlib = require("zlib")
const crypto = require("crypto")

const TIMEZONE = "America/Sao_Paulo"

function intEnv(env, name, fallback, min, max) {
  const raw = env[name]
  const n = raw == null || String(raw).trim() === "" ? fallback : Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

function readConfig(env = process.env) {
  const list = String(env.EVO_ARCHIVE_INSTANCES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
  return {
    enabled: env.EVO_ARCHIVE_ENABLED === "true",
    // Só move de verdade com "false" explícito.
    dryRun: env.EVO_ARCHIVE_DRY_RUN !== "false",
    databaseUrl: String(env.EVO_ARCHIVE_DATABASE_URL || "").trim(),
    /** Vazio = nenhuma; "*" = todas. Evita ligar para todo mundo sem querer. */
    instances: list,
    days: intEnv(env, "EVO_ARCHIVE_DAYS", 15, 7, 365),
    keepLast: intEnv(env, "EVO_ARCHIVE_KEEP_LAST", 20, 1, 500),
    chunkSize: intEnv(env, "EVO_ARCHIVE_CHUNK_SIZE", 500, 1, 2000),
    maxPerRun: intEnv(env, "EVO_ARCHIVE_MAX_PER_RUN", 50000, 1, 1000000),
    maxRunMs: intEnv(env, "EVO_ARCHIVE_MAX_RUN_MINUTES", 45, 1, 180) * 60_000,
    pauseMs: intEnv(env, "EVO_ARCHIVE_PAUSE_MS", 100, 0, 10_000),
    startHour: intEnv(env, "EVO_ARCHIVE_START_HOUR", 2, 0, 23),
    endHour: intEnv(env, "EVO_ARCHIVE_END_HOUR", 5, 1, 24),
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex")

async function ensureSchema(db) {
  await db.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS archive_vesto`)
  await db.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS archive_vesto.message_chunk (
      id bigserial PRIMARY KEY,
      instance_id text NOT NULL,
      instance_name text NOT NULL,
      remote_jid text NOT NULL,
      first_ts integer NOT NULL,
      last_ts integer NOT NULL,
      message_count integer NOT NULL,
      update_count integer NOT NULL,
      raw_bytes integer NOT NULL,
      sha256 text NOT NULL,
      payload bytea NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`)
  // Já vem em gzip: não gastar CPU tentando comprimir de novo.
  await db.$executeRawUnsafe(
    `ALTER TABLE archive_vesto.message_chunk ALTER COLUMN payload SET STORAGE EXTERNAL`,
  )
  await db.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS message_chunk_chat_idx
    ON archive_vesto.message_chunk (instance_id, remote_jid, last_ts DESC)`)
}

async function listInstances(db, cfg) {
  const rows = await db.$queryRawUnsafe(`SELECT id, name FROM "Instance" ORDER BY name`)
  if (cfg.instances.includes("*")) return rows
  return rows.filter((r) => cfg.instances.includes(r.name))
}

/** Velhas (antes do corte) E fora das últimas N da conversa. Mídia em "Media" fica de fora (cascade). */
const CANDIDATES_SQL = `
  SELECT id, jid, ts FROM (
    SELECT m.id, m.key->>'remoteJid' AS jid, m."messageTimestamp" AS ts,
      row_number() OVER (
        PARTITION BY m.key->>'remoteJid' ORDER BY m."messageTimestamp" DESC, m.id DESC
      ) AS rn
    FROM "Message" m WHERE m."instanceId" = $1
  ) x
  WHERE rn > $2 AND ts < $3 AND jid IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "Media" md WHERE md."messageId" = x.id)`

const cutoffSec = (days, now) => Math.floor(now / 1000) - days * 86400

async function simulate(db, cfg, { now = Date.now() } = {}) {
  const out = []
  for (const inst of await listInstances(db, cfg)) {
    const [r] = await db.$queryRawUnsafe(
      `SELECT count(*)::int AS n, count(DISTINCT jid)::int AS chats FROM (${CANDIDATES_SQL}) c`,
      inst.id,
      cfg.keepLast,
      cutoffSec(cfg.days, now),
    )
    out.push({ instance: inst.name, messages: r.n, chats: r.chats })
  }
  return out
}

async function archiveChunk(db, inst, jid, ids) {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '2s'`)
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '20s'`)
      // Deploy com overlap = 2 backends vivos: só um arquiva por vez.
      const [lock] = await tx.$queryRawUnsafe(
        `SELECT pg_try_advisory_xact_lock(hashtext('evo-archive')) AS ok`,
      )
      if (!lock.ok) return { busy: true, messages: 0, updates: 0 }

      const msgs = await tx.$queryRawUnsafe(
        `SELECT id, "messageTimestamp" AS ts, row_to_json(m)::text AS j
         FROM "Message" m WHERE id = ANY($1::text[]) ORDER BY "messageTimestamp", id FOR UPDATE`,
        ids,
      )
      if (!msgs.length) return { messages: 0, updates: 0 }
      const lockedIds = msgs.map((m) => m.id)
      const ups = await tx.$queryRawUnsafe(
        `SELECT row_to_json(u)::text AS j FROM "MessageUpdate" u
         WHERE "messageId" = ANY($1::text[]) ORDER BY id FOR UPDATE`,
        lockedIds,
      )

      // Uma linha JSON por registro, em texto puro do Postgres (sem passar por JSON.parse).
      const raw = Buffer.from(
        [...msgs.map((m) => `M${m.j}`), ...ups.map((u) => `U${u.j}`)].join("\n"),
        "utf8",
      )
      const hash = sha256(raw)
      const [chunk] = await tx.$queryRawUnsafe(
        `INSERT INTO archive_vesto.message_chunk
           (instance_id, instance_name, remote_jid, first_ts, last_ts, message_count, update_count, raw_bytes, sha256, payload)
         VALUES ($1,$2,$3,$4::int,$5::int,$6::int,$7::int,$8::int,$9,$10::bytea) RETURNING id`,
        inst.id,
        inst.name,
        jid,
        msgs[0].ts,
        msgs[msgs.length - 1].ts,
        msgs.length,
        ups.length,
        raw.length,
        hash,
        zlib.gzipSync(raw),
      )

      const [saved] = await tx.$queryRawUnsafe(
        `SELECT payload FROM archive_vesto.message_chunk WHERE id = $1::bigint`,
        chunk.id,
      )
      if (sha256(zlib.gunzipSync(Buffer.from(saved.payload))) !== hash) {
        throw new Error("arquivo gravado não confere com o original")
      }

      const delUps = await tx.$executeRawUnsafe(
        `DELETE FROM "MessageUpdate" WHERE "messageId" = ANY($1::text[])`,
        lockedIds,
      )
      const delMsgs = await tx.$executeRawUnsafe(
        `DELETE FROM "Message" WHERE id = ANY($1::text[])`,
        lockedIds,
      )
      if (delMsgs !== msgs.length || delUps !== ups.length) {
        throw new Error(`contagem divergente: msgs ${delMsgs}/${msgs.length}, updates ${delUps}/${ups.length}`)
      }
      return { messages: msgs.length, updates: ups.length }
    },
    { timeout: 60_000, maxWait: 10_000 },
  )
}

async function archiveRun(db, cfg, { now = Date.now(), shouldStop = () => false } = {}) {
  const started = Date.now()
  const summary = { messages: 0, updates: 0, chunks: 0, errors: 0, stopped: null }
  await ensureSchema(db)

  for (const inst of await listInstances(db, cfg)) {
    const left = cfg.maxPerRun - summary.messages
    if (left <= 0) break
    const rows = await db.$queryRawUnsafe(
      `${CANDIDATES_SQL} ORDER BY jid, ts, id LIMIT $4::int`,
      inst.id,
      cfg.keepLast,
      cutoffSec(cfg.days, now),
      left,
    )

    for (let i = 0; i < rows.length; ) {
      if (shouldStop()) summary.stopped = "requested"
      else if (Date.now() - started > cfg.maxRunMs) summary.stopped = "time"
      if (summary.stopped) return { ...summary, done: false, durationMs: Date.now() - started }

      const jid = rows[i].jid
      let end = i
      while (end < rows.length && rows[end].jid === jid && end - i < cfg.chunkSize) end += 1
      const ids = rows.slice(i, end).map((r) => r.id)
      i = end
      try {
        const r = await archiveChunk(db, inst, jid, ids)
        if (r.busy) return { ...summary, stopped: "busy", done: false, durationMs: Date.now() - started }
        if (r.messages) {
          summary.messages += r.messages
          summary.updates += r.updates
          summary.chunks += 1
        }
      } catch (err) {
        // Transação desfeita: nada saiu da tabela. Repetindo, para a rodada em vez de insistir.
        summary.errors += 1
        console.warn(`[evo-archive] lote desfeito ${inst.name}:`, err?.message || err)
        if (summary.errors >= 5) return { ...summary, stopped: "errors", done: false, durationMs: Date.now() - started }
      }
      if (cfg.pauseMs) await sleep(cfg.pauseMs)
    }
  }

  if (summary.messages) {
    // VACUUM simples não bloqueia leitura/escrita; deixa o espaço reutilizável.
    await db.$executeRawUnsafe(`VACUUM (ANALYZE) "Message"`).catch((err) =>
      console.warn("[evo-archive] vacuum:", err?.message || err),
    )
  }
  return {
    ...summary,
    done: summary.messages < cfg.maxPerRun && summary.errors === 0,
    durationMs: Date.now() - started,
  }
}

/** Devolve um pedaço do arquivo para a Evolution e o remove do arquivo, na mesma transação. */
async function restoreChunk(db, chunkId) {
  return db.$transaction(
    async (tx) => {
      const [c] = await tx.$queryRawUnsafe(
        `SELECT * FROM archive_vesto.message_chunk WHERE id = $1::bigint FOR UPDATE`,
        BigInt(chunkId),
      )
      if (!c) return { messages: 0, updates: 0 }
      const raw = zlib.gunzipSync(Buffer.from(c.payload))
      if (sha256(raw) !== c.sha256) throw new Error(`arquivo ${chunkId} corrompido`)
      const lines = raw.toString("utf8").split("\n")
      const msgs = lines.filter((l) => l[0] === "M").map((l) => l.slice(1))
      const ups = lines.filter((l) => l[0] === "U").map((l) => l.slice(1))

      const ids = (
        await tx.$queryRawUnsafe(`SELECT (j::json)->>'id' AS id FROM unnest($1::text[]) j`, msgs)
      ).map((r) => r.id)
      await tx.$executeRawUnsafe(
        `INSERT INTO "Message"
         SELECT r.* FROM unnest($1::text[]) j, json_populate_record(null::"Message", j::json) r
         ON CONFLICT (id) DO NOTHING`,
        // Sessão de chatbot pode ter sido apagada depois do arquivamento (FK é SET NULL).
        await nullMissingSessions(tx, msgs),
      )
      await tx.$executeRawUnsafe(
        `INSERT INTO "MessageUpdate"
         SELECT r.* FROM unnest($1::text[]) j, json_populate_record(null::"MessageUpdate", j::json) r
         ON CONFLICT (id) DO NOTHING`,
        ups,
      )
      const [n] = await tx.$queryRawUnsafe(
        `SELECT count(*)::int AS n FROM "Message" WHERE id = ANY($1::text[])`,
        ids,
      )
      if (n.n !== c.message_count) throw new Error(`restauração incompleta: ${n.n}/${c.message_count}`)
      await tx.$executeRawUnsafe(`DELETE FROM archive_vesto.message_chunk WHERE id = $1::bigint`, c.id)
      return { messages: msgs.length, updates: ups.length }
    },
    { timeout: 120_000, maxWait: 10_000 },
  )
}

async function nullMissingSessions(tx, msgs) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT CASE
        WHEN (j::jsonb)->>'sessionId' IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM "IntegrationSession" s WHERE s.id = (j::jsonb)->>'sessionId')
        THEN jsonb_set(j::jsonb, '{sessionId}', 'null')::text ELSE j END AS j
     FROM unnest($1::text[]) WITH ORDINALITY t(j, o) ORDER BY o`,
    msgs,
  )
  return rows.map((r) => r.j)
}

async function restoreInstance(db, instanceName, { remoteJid = null } = {}) {
  const chunks = await db.$queryRawUnsafe(
    `SELECT id FROM archive_vesto.message_chunk
     WHERE instance_name = $1 AND ($2::text IS NULL OR remote_jid = $2::text) ORDER BY id`,
    instanceName,
    remoteJid,
  )
  const total = { chunks: 0, messages: 0, updates: 0 }
  for (const c of chunks) {
    const r = await restoreChunk(db, c.id)
    total.chunks += 1
    total.messages += r.messages
    total.updates += r.updates
  }
  return total
}

function openEvoDb(databaseUrl) {
  const { PrismaClient } = require("@prisma/client")
  const url = new URL(databaseUrl)
  url.searchParams.set("connection_limit", "1")
  url.searchParams.set("pool_timeout", "30")
  return new PrismaClient({ datasourceUrl: url.toString() })
}

function localClock(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  )
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) }
}

function inWindow(hour, { startHour, endHour }) {
  return startHour < endHour ? hour >= startHour && hour < endHour : hour >= startHour || hour < endHour
}

/** Regra diária: uma rodada por madrugada. Retorna false quando está desligada. */
function startEvoArchiveSchedule({ env = process.env, shouldStop = () => false } = {}) {
  const cfg = readConfig(env)
  if (!cfg.enabled) return false
  if (!cfg.databaseUrl || !cfg.instances.length) {
    console.warn("[evo-archive] ligado sem EVO_ARCHIVE_DATABASE_URL ou EVO_ARCHIVE_INSTANCES — nada será feito.")
    return false
  }
  let busy = false
  let lastDay = null
  const tick = async () => {
    const { day, hour } = localClock()
    if (busy || lastDay === day || !inWindow(hour, cfg) || shouldStop()) return
    busy = true
    lastDay = day
    let db = null
    try {
      db = openEvoDb(cfg.databaseUrl)
      const stop = () => shouldStop() || !inWindow(localClock().hour, cfg)
      const result = cfg.dryRun ? await simulate(db, cfg) : await archiveRun(db, cfg, { shouldStop: stop })
      console.log("[evo-archive]", JSON.stringify({ dryRun: cfg.dryRun, days: cfg.days, result }))
    } catch (err) {
      console.error("[evo-archive]", err?.message || err)
    } finally {
      await db?.$disconnect().catch(() => {})
      busy = false
    }
  }
  setInterval(() => void tick(), 10 * 60_000).unref?.()
  console.log(
    `[evo-archive] regra diária ativa (${cfg.startHour}h–${cfg.endHour}h, >${cfg.days}d, mantém ${cfg.keepLast}/conversa, dryRun=${cfg.dryRun}).`,
  )
  return true
}

module.exports = {
  readConfig,
  ensureSchema,
  simulate,
  archiveRun,
  restoreChunk,
  restoreInstance,
  openEvoDb,
  localClock,
  inWindow,
  startEvoArchiveSchedule,
}

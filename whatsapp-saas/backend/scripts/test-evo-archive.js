/**
 * Testa o arquivo da Evolution num Postgres DESCARTÁVEL (recria as tabelas).
 *   TEST_EVO_DATABASE_URL=postgresql://postgres@127.0.0.1:55439/evo_archive_test npm run test:evo-archive
 * Recusa qualquer host que não seja local.
 */
const assert = require("node:assert/strict")
const a = require("../src/lib/evoArchive")

const URL_ = process.env.TEST_EVO_DATABASE_URL || ""
if (!/^postgres(ql)?:\/\/[^/]*(127\.0\.0\.1|localhost)(:\d+)?\/\w*test\w*$/.test(URL_)) {
  console.error("TEST_EVO_DATABASE_URL precisa ser local e o banco ter 'test' no nome.")
  process.exit(1)
}

const DAY = 86400
const NOW = Date.now()
const nowSec = Math.floor(NOW / 1000)
const cfg = (over = {}) => ({
  ...a.readConfig({ EVO_ARCHIVE_PAUSE_MS: "0", EVO_ARCHIVE_INSTANCES: "inst-a" }),
  ...over,
})

async function reset(db) {
  for (const sql of [
    `DROP SCHEMA IF EXISTS archive_vesto CASCADE`,
    `DROP TABLE IF EXISTS "Media","MessageUpdate","Message","IntegrationSession","Instance" CASCADE`,
    `DROP TYPE IF EXISTS "DeviceMessage"`,
    `CREATE TYPE "DeviceMessage" AS ENUM ('ios','android','web','unknown','desktop')`,
    `CREATE TABLE "Instance"(id text PRIMARY KEY, name text UNIQUE)`,
    `CREATE TABLE "IntegrationSession"(id text PRIMARY KEY)`,
    `CREATE TABLE "Message"(id text PRIMARY KEY, key jsonb NOT NULL, "pushName" varchar(100), participant varchar(100),
       "messageType" varchar(100) NOT NULL, message jsonb NOT NULL, "contextInfo" jsonb, source "DeviceMessage" NOT NULL,
       "messageTimestamp" integer NOT NULL, "chatwootMessageId" integer, "chatwootInboxId" integer,
       "chatwootConversationId" integer, "chatwootContactInboxSourceId" varchar(100), "chatwootIsRead" boolean,
       "instanceId" text NOT NULL REFERENCES "Instance"(id) ON DELETE CASCADE, "webhookUrl" varchar(500),
       "sessionId" text REFERENCES "IntegrationSession"(id) ON DELETE SET NULL, status varchar(30))`,
    `CREATE INDEX ON "Message"("instanceId")`,
    `CREATE TABLE "MessageUpdate"(id text PRIMARY KEY, "keyId" varchar(100) NOT NULL, "remoteJid" varchar(100) NOT NULL,
       "fromMe" boolean NOT NULL, participant varchar(100), "pollUpdates" jsonb, status varchar(30) NOT NULL,
       "messageId" text NOT NULL REFERENCES "Message"(id) ON DELETE CASCADE,
       "instanceId" text NOT NULL REFERENCES "Instance"(id) ON DELETE CASCADE)`,
    `CREATE INDEX ON "MessageUpdate"("messageId")`,
    `CREATE TABLE "Media"(id text PRIMARY KEY, "messageId" text UNIQUE REFERENCES "Message"(id) ON DELETE CASCADE)`,
    `INSERT INTO "Instance" VALUES ('a','inst-a'),('b','inst-b')`,
    `INSERT INTO "IntegrationSession" VALUES ('s1')`,
  ])
    await db.$executeRawUnsafe(sql)

  // ativa: 60 velhas + 30 novas | parada: 50 velhas | curta: 10 velhas | outra instância: 60 velhas
  const add = (inst, jid, n, fromDay) =>
    db.$executeRawUnsafe(
      `INSERT INTO "Message"(id,key,"pushName","messageType",message,source,"messageTimestamp","instanceId",status)
       SELECT $1||'-'||$2||'-'||$4||'-'||g, jsonb_build_object('id','K'||g,'remoteJid',$2::text,'fromMe',g%2=0), 'João 😀 "x"',
         'conversation', jsonb_build_object('conversation', E'linha1\\nlinha2 \\\\ ção '||g, 'big', 12345678901234567890.123, 'nulo', null),
         'android', $5::int - $4::int*86400 + g, $1, 'READ' FROM generate_series(1,$3::int) g`,
      inst, jid, n, fromDay, nowSec,
    )
  await add("a", "ativa@s.whatsapp.net", 60, 40)
  await add("a", "ativa@s.whatsapp.net", 30, 2)
  await add("a", "parada@s.whatsapp.net", 50, 45)
  await add("a", "curta@s.whatsapp.net", 10, 45)
  await add("b", "outra@s.whatsapp.net", 60, 45)
  await db.$executeRawUnsafe(
    `INSERT INTO "MessageUpdate"(id,"keyId","remoteJid","fromMe",status,"messageId","instanceId","pollUpdates")
     SELECT 'u-'||id, 'k', key->>'remoteJid', true, 'READ', id, "instanceId", '{"v":1}' FROM "Message"`,
  )
  await db.$executeRawUnsafe(`UPDATE "Message" SET "sessionId"='s1' WHERE id='a-parada@s.whatsapp.net-45-1'`)
}

const one = async (db, sql, ...p) => (await db.$queryRawUnsafe(sql, ...p))[0]
const count = async (db, where = "true") => (await one(db, `SELECT count(*)::int n FROM "Message" WHERE ${where}`)).n
const digest = async (db) =>
  (await one(db, `SELECT (SELECT md5(string_agg(m::text,'|' ORDER BY id)) FROM "Message" m) ||
                         (SELECT md5(string_agg(u::text,'|' ORDER BY id)) FROM "MessageUpdate" u) d`)).d

const tests = {
  "configuração nasce desligada, em simulação e sem instância"() {
    const c = a.readConfig({})
    assert.deepEqual([c.enabled, c.dryRun, c.instances, c.days, c.keepLast], [false, true, [], 15, 20])
    assert.equal(a.readConfig({ EVO_ARCHIVE_DAYS: "1" }).days, 7)
    assert.equal(a.readConfig({ EVO_ARCHIVE_DAYS: "abc" }).days, 15)
    assert.equal(a.startEvoArchiveSchedule({ env: {} }), false)
    assert.equal(a.startEvoArchiveSchedule({ env: { EVO_ARCHIVE_ENABLED: "true", EVO_ARCHIVE_DATABASE_URL: "x" } }), false)
  },
  "janela e fuso de Brasília"() {
    assert.deepEqual(a.localClock(new Date("2026-12-20T02:30:00Z")), { day: "2026-12-19", hour: 23 })
    const w = { startHour: 2, endHour: 5 }
    assert.deepEqual([1, 2, 4, 5].map((h) => a.inWindow(h, w)), [false, true, true, false])
    assert.equal(a.inWindow(23, { startHour: 22, endHour: 3 }), true)
  },
  async "simulação conta e não altera nada"(db) {
    const before = await digest(db)
    // ativa: 60 velhas (30 novas já cobrem as 20 últimas); parada: 50-20; curta: 0
    assert.deepEqual(await a.simulate(db, cfg()), [{ instance: "inst-a", messages: 90, chats: 2 }])
    assert.equal(await digest(db), before)
  },
  async "arquiva só o previsto e mantém as 20 últimas"(db) {
    const r = await a.archiveRun(db, cfg({ chunkSize: 25 }), { now: NOW })
    assert.deepEqual([r.messages, r.updates, r.errors, r.done], [90, 90, 0, true])
    assert.equal(await count(db, `key->>'remoteJid' LIKE 'ativa%'`), 30)
    assert.equal(await count(db, `key->>'remoteJid' LIKE 'parada%'`), 20)
    assert.equal((await one(db, `SELECT min("messageTimestamp") t FROM "Message" WHERE key->>'remoteJid' LIKE 'parada%'`)).t, nowSec - 45 * DAY + 31)
    assert.equal(await count(db, `key->>'remoteJid' LIKE 'curta%'`), 10)
    assert.equal(await count(db, `"instanceId"='b'`), 60)
    const again = await a.archiveRun(db, cfg(), { now: NOW })
    assert.equal(again.messages, 0)
  },
  async "restaurar devolve tudo idêntico"(db) {
    const before = await digest(db)
    await a.archiveRun(db, cfg({ chunkSize: 7 }), { now: NOW })
    assert.notEqual(await digest(db), before)
    const r = await a.restoreInstance(db, "inst-a")
    assert.deepEqual([r.messages, r.updates], [90, 90])
    assert.equal(await digest(db), before)
    assert.equal((await one(db, `SELECT count(*)::int n FROM archive_vesto.message_chunk`)).n, 0)
  },
  async "restaurar uma conversa só, com sessão de chatbot já apagada"(db) {
    await a.archiveRun(db, cfg(), { now: NOW })
    await db.$executeRawUnsafe(`DELETE FROM "IntegrationSession"`)
    const r = await a.restoreInstance(db, "inst-a", { remoteJid: "parada@s.whatsapp.net" })
    assert.equal(r.messages, 30)
    assert.equal(await count(db, `key->>'remoteJid' LIKE 'parada%'`), 50)
    assert.equal(await count(db, `key->>'remoteJid' LIKE 'ativa%'`), 30)
  },
  async "falha ao apagar desfaz tudo"(db) {
    const before = await digest(db)
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`)
    await db.$executeRawUnsafe(`CREATE TRIGGER t BEFORE DELETE ON "Message" FOR EACH ROW EXECUTE FUNCTION boom()`)
    const warn = console.warn
    console.warn = () => {}
    const r = await a.archiveRun(db, cfg({ chunkSize: 5 }), { now: NOW }).finally(() => (console.warn = warn))
    assert.deepEqual([r.messages, r.errors, r.stopped, r.done], [0, 5, "errors", false])
    assert.equal(await digest(db), before)
    assert.equal((await one(db, `SELECT count(*)::int n FROM archive_vesto.message_chunk`)).n, 0)
  },
  async "arquivo corrompido não é restaurado nem apagado"(db) {
    await a.archiveRun(db, cfg(), { now: NOW })
    const n = await count(db)
    await db.$executeRawUnsafe(`UPDATE archive_vesto.message_chunk SET sha256='x'`)
    await assert.rejects(a.restoreInstance(db, "inst-a"), /corrompido/)
    assert.equal(await count(db), n)
    assert.ok((await one(db, `SELECT count(*)::int n FROM archive_vesto.message_chunk`)).n > 0)
  },
  async "respeita limite, pedido de parada e mídia vinculada"(db) {
    await db.$executeRawUnsafe(`INSERT INTO "Media" VALUES ('m1','a-parada@s.whatsapp.net-45-2')`)
    const stop = await a.archiveRun(db, cfg(), { now: NOW, shouldStop: () => true })
    assert.deepEqual([stop.messages, stop.stopped], [0, "requested"])
    const lim = await a.archiveRun(db, cfg({ maxPerRun: 10 }), { now: NOW })
    assert.deepEqual([lim.messages, lim.done], [10, false])
    const rest = await a.archiveRun(db, cfg(), { now: NOW })
    assert.equal(rest.messages, 79)
    assert.equal(await count(db, `id='a-parada@s.whatsapp.net-45-2'`), 1)
  },
  async "dois backends ao mesmo tempo não arquivam juntos"(db, db2) {
    await a.ensureSchema(db)
    await db2.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('evo-archive'))::text`)
      const r = await a.archiveRun(db, cfg(), { now: NOW })
      assert.deepEqual([r.messages, r.stopped], [0, "busy"])
    })
  },
}

;(async () => {
  const db = a.openEvoDb(URL_)
  const db2 = a.openEvoDb(URL_)
  let failed = 0
  for (const [name, fn] of Object.entries(tests)) {
    try {
      if (fn.length) await reset(db)
      await fn(db, db2)
      console.log("ok   ", name)
    } catch (err) {
      failed += 1
      console.log("FALHA", name, "\n", err?.message || err)
    }
  }
  await db.$disconnect()
  await db2.$disconnect()
  console.log(failed ? `${failed} falha(s)` : "todos passaram")
  process.exit(failed ? 1 : 0)
})()

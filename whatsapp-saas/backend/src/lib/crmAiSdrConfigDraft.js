/**
 * Rascunho da configuração do SDR Vesto v2 (painel e MCP): editar → testar → comparar → publicar ou descartar.
 *
 * - Existe no máximo um rascunho. Ele nunca é lido pelo atendimento: só vira configuração ao publicar.
 * - Guarda SÓ os campos alterados. Publicar aplica esses campos por cima da versão em vigor, então não desfaz
 *   o que outra pessoa publicou depois que o rascunho começou.
 * - baseVersion = versão em vigor quando o rascunho começou. Se já não é a publicada, publicar pede confirmação.
 * - rev muda a cada gravação: só é publicado exatamente o que a pessoa viu na comparação.
 */

const settings = require("./crmAiSdrSettings")

const cfg = () => require("./crmAiSdrConfig")
const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k)

function fail(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra })
}

function tableOf(prisma) {
  if (!prisma?.crmAiSdrConfigDraft) throw fail("NO_TABLE", "Tabela de rascunho do SDR ainda não existe no banco.")
  return prisma.crmAiSdrConfigDraft
}

async function getDraft(prisma) {
  const row = await tableOf(prisma).findUnique({ where: { userId: cfg().VESTO_USER_ID } })
  if (!row) return null
  return { ...row, changes: row.changes && typeof row.changes === "object" ? row.changes : {} }
}

/** Campos que o rascunho muda em relação à versão em vigor, já validados. */
function resolve(changes) {
  const live = settings.currentOverrides()
  const checked = settings.validateOverrides({ ...live, ...changes })
  return { ...checked, diff: settings.diffKeys(live, checked.overrides) }
}

/** Configuração completa (overrides) com o rascunho aplicado, para o "Testar". */
async function draftOverrides(prisma) {
  const d = await getDraft(prisma)
  return d ? { ...settings.currentOverrides(), ...d.changes } : null
}

/** Estado do rascunho comparado com a versão em vigor. */
async function describeDraft(prisma) {
  await settings.refresh(prisma)
  const currentVersion = settings.currentVersion()
  const d = await getDraft(prisma)
  if (!d) return { exists: false, currentVersion }
  const r = resolve(d.changes)
  const stale = d.baseVersion !== currentVersion
  const eff = settings.effectiveFrom(r.overrides)
  const inactive = settings.inactiveFields(eff)
  return {
    exists: true,
    rev: d.rev,
    baseVersion: d.baseVersion,
    currentVersion,
    stale,
    /** Campos do rascunho que também mudaram na versão publicada depois que ele começou. */
    conflicts: stale ? await conflictsSince(prisma, d.baseVersion, r.diff) : [],
    changes: r.diff,
    errors: r.errors,
    warnings: settings.warnings(eff),
    inactiveFields: inactive.filter((f) => has(d.changes, f.key)),
    updatedAt: d.updatedAt,
    updatedBy: d.updatedByName || "—",
    channel: d.channel,
  }
}

async function conflictsSince(prisma, baseVersion, diff) {
  const base = await settings.versionOverrides(prisma, baseVersion)
  const moved = new Map(settings.diffKeys(base, settings.currentOverrides()).map((c) => [c.key, c]))
  return diff.filter((c) => moved.has(c.key)).map((c) => ({ key: c.key, label: c.label, base: moved.get(c.key).before, current: c.before, draft: c.after }))
}

/**
 * Grava no rascunho. `changes` = campos novos; `remove` = campos que voltam a ser iguais aos da versão em vigor.
 * Os demais campos do rascunho ficam como estão (painel e MCP podem editar campos diferentes sem se atropelar).
 */
async function saveDraft(prisma, { changes = {}, remove = [], actorId = null, actorName = null, channel = "painel" }) {
  const table = tableOf(prisma)
  const userId = cfg().VESTO_USER_ID
  await require("./crmAiSdrCampanhas").conferirVideos(prisma, changes["campanhas.lista"])
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await settings.refresh(prisma)
    const prev = await getDraft(prisma)
    const merged = { ...(prev?.changes || {}), ...changes }
    for (const k of remove) if (!has(changes, k)) delete merged[k]
    const r = resolve(merged)
    if (!r.ok) throw fail("VALIDATION", r.errors.join(" · "), { errors: r.errors })
    const next = Object.fromEntries(r.diff.map((c) => [c.key, c.after]))
    const who = { updatedById: actorId, updatedByName: actorName ? String(actorName).slice(0, 120) : null, channel }
    if (prev) {
      const where = { userId, rev: prev.rev }
      const out = Object.keys(next).length
        ? await table.updateMany({ where, data: { changes: next, rev: prev.rev + 1, ...who } })
        : await table.deleteMany({ where })
      if (out.count) return describeDraft(prisma)
    } else {
      if (!Object.keys(next).length) throw fail("NO_CHANGE", "Nada mudou em relação à versão em vigor.")
      try {
        // rev começa no relógio: um rascunho novo nunca repete o número de um já descartado.
        const rev = Math.floor(Date.now() / 1000)
        await table.create({ data: { userId, changes: next, baseVersion: settings.currentVersion(), rev, ...who } })
        return describeDraft(prisma)
      } catch (err) {
        if (err?.code !== "P2002") throw err
      }
    }
  }
  throw fail("CONFLICT", "O rascunho está sendo alterado por outra pessoa. Tente de novo.")
}

async function discardDraft(prisma) {
  const before = await describeDraft(prisma)
  if (!before.exists) throw fail("NOT_FOUND", "Não há rascunho para descartar.")
  const out = await tableOf(prisma).deleteMany({ where: { userId: cfg().VESTO_USER_ID, rev: before.rev } })
  if (!out.count) throw fail("CONFLICT", "O rascunho mudou agora há pouco. Confira de novo antes de descartar.")
  return before
}

/**
 * Publica o rascunho como versão nova. Só o painel chama (o MCP não publica).
 * rev e expectedVersion = o que a pessoa viu na comparação.
 */
async function publishDraft(prisma, { rev, expectedVersion, acceptStale = false, note, actorId = null, actorName = null }) {
  const reason = String(note || "").trim()
  if (reason.length < 3) throw fail("VALIDATION", "Escreva o motivo da publicação.")
  const d = await describeDraft(prisma)
  if (!d.exists) throw fail("NOT_FOUND", "Não há rascunho para publicar.")
  if (d.rev !== Number(rev)) throw fail("CONFLICT", "O rascunho mudou depois que você abriu a comparação. Confira de novo.")
  if (d.currentVersion !== Number(expectedVersion)) {
    throw fail("CONFLICT", `A versão em vigor agora é a v${d.currentVersion}. Confira a comparação de novo.`)
  }
  if (d.errors.length) throw fail("VALIDATION", d.errors.join(" · "), { errors: d.errors })
  if (d.stale && !acceptStale) {
    throw fail("STALE_DRAFT", `Este rascunho começou na v${d.baseVersion}, mas a versão em vigor é a v${d.currentVersion}.`)
  }
  const row = await getDraft(prisma)
  if (!row || row.rev !== d.rev) throw fail("CONFLICT", "O rascunho mudou depois que você abriu a comparação. Confira de novo.")
  const out = await settings.saveVersion(prisma, {
    overrides: { ...settings.currentOverrides(), ...row.changes },
    note: reason,
    actorId,
    actorName,
    expectedVersion: d.currentVersion,
  })
  // Se alguém editou o rascunho neste instante, ele continua lá (e vai avisar que a base é antiga).
  await tableOf(prisma)
    .deleteMany({ where: { userId: cfg().VESTO_USER_ID, rev: d.rev } })
    .catch((err) => console.warn("[sdr-rascunho] publicado, mas não apagado:", err?.message || err))
  return { ...out, inactiveFields: d.inactiveFields }
}

module.exports = { getDraft, draftOverrides, describeDraft, saveDraft, discardDraft, publishDraft }

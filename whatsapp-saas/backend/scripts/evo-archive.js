/**
 * Arquivo da Evolution 2 — operação manual (roda dentro do serviço backend, via railway ssh).
 *   node scripts/evo-archive.js simular  --instance=NOME|*
 *   node scripts/evo-archive.js arquivar --instance=NOME|* --confirmar
 *   node scripts/evo-archive.js restaurar --instance=NOME [--jid=JID] --confirmar
 * Antes de restaurar, desligue EVO_ARCHIVE_ENABLED — senão a regra arquiva de novo.
 */
const a = require("../src/lib/evoArchive")

async function main() {
  const [action, ...rest] = process.argv.slice(2)
  const opt = (n) => rest.find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3)
  const instance = opt("instance")
  if (!["simular", "arquivar", "restaurar"].includes(action) || !instance) {
    throw new Error("uso: simular|arquivar|restaurar --instance=NOME [--jid=JID] [--confirmar]")
  }
  if (action !== "simular" && !rest.includes("--confirmar")) throw new Error("faltou --confirmar")
  if (action === "restaurar" && instance === "*") throw new Error("restaure uma instância por vez")
  const cfg = { ...a.readConfig(), instances: [instance] }
  if (!cfg.databaseUrl) throw new Error("falta EVO_ARCHIVE_DATABASE_URL")
  const db = a.openEvoDb(cfg.databaseUrl)
  try {
    const r =
      action === "simular"
        ? await a.simulate(db, cfg)
        : action === "arquivar"
          ? await a.archiveRun(db, cfg)
          : await a.restoreInstance(db, instance, { remoteJid: opt("jid") || null })
    console.log(JSON.stringify(r, null, 2))
  } finally {
    await db.$disconnect()
  }
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

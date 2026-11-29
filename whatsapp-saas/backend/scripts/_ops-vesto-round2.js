/**
 * Round 2 VESTO: Taxima score B, IG explícito, Ivone/Rosiane, aberturas.
 * Uso: node scripts/_ops-vesto-round2.js
 *      APPLY=1 node scripts/_ops-vesto-round2.js
 */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")

const APPLY = process.env.APPLY === "1"
const VESTO_USER_ID = "cmwehh3490rbpmt01rfyypirl"
const ORG_ID = "cmwehh30r0rbomt01nbgz19zm"

function loadEnv() {
  const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
  const be = JSON.parse(execSync("railway variables --service backend --json", { encoding: "utf8" }))
  for (const [k, v] of Object.entries(be)) {
    if (v == null || k === "RAILWAY_TOKEN" || k === "DATABASE_URL") continue
    if (process.env[k] == null) process.env[k] = String(v)
  }
}
loadEnv()

const { PrismaClient } = require("@prisma/client")
const { recordChange } = require("../src/lib/mcpAdminCore")
const { avaliarInstagram } = require("../src/lib/mcpInstagramEval")
const { scoreLead, resolveQualificandoOpening } = require("../src/lib/leadAlert")

const EXPLICIT_IG = [
  { phone: "5583999878355", username: "taximastore", confirmado: true, label: "Taxima" },
  { phone: "5585999191301", username: "male_beach", confirmado: true, label: "Patrícia" },
  { phone: "5581921446833", username: "bkmodaatacado", confirmado: true, label: "BK" },
]

async function findByPhone(prisma, phone) {
  const digits = String(phone).replace(/\D/g, "")
  return prisma.crmContact.findFirst({
    where: { userId: VESTO_USER_ID, phone: { contains: digits.slice(-11) } },
    include: { tags: { include: { tag: true } } },
  })
}

async function main() {
  const prisma = new PrismaClient()
  const report = {
    apply: APPLY,
    changeIds: [],
    taximaScore: null,
    igExplicit: [],
    igGeneral: { scanned: 0, found: 0, items: [] },
    igGeneralWhyZeroBefore: null,
    ivone: null,
    rosiane: null,
    openings: [],
  }

  try {
    // --- A1 Taxima score ---
    await prisma.instagramProfileCache.deleteMany({ where: { username: "taximastore" } }).catch(() => {})
    const taxima = await findByPhone(prisma, "5583999878355")
    const igRes = await avaliarInstagram(VESTO_USER_ID, {
      usernames: ["taximastore"],
      tentar_variacoes: false,
      salvar_no_contato: false,
    })
    const ig = igRes?.perfis?.[0] || null
    const custom = taxima?.customFields?.custom || {}
    const scored = scoreLead({
      answers: {
        atacado_varejo: custom.atacado_varejo || "atacado",
        fisica_online: custom.fisica_online || "online",
        faturamento_mensal: custom.faturamento_mensal || 30000,
        trafego_antes: custom.trafego_antes || "sim",
        answeredCount: 4,
        perguntas_do_lead: [],
      },
      ig,
      transcript: "",
      repliedFast: false,
    })
    report.taximaScore = {
      contactId: taxima?.id,
      ig: {
        bio: ig?.bio,
        site: ig?.site,
        sinais: ig?.sinais,
        legendas: ig?.ultimas_legendas,
        seguidores: ig?.seguidores,
      },
      scored,
      note:
        "Polo só conta com match na bio/site. Sinais cacheados antigos com 'moda center' NÃO entram no polo. Mistura com Ingrid/Toritama: não — Toritama nunca esteve no score da Taxima; o +15 vinha de 'moda center' em sinais STALE do cache.",
    }

    if (APPLY && taxima) {
      const cf = taxima.customFields && typeof taxima.customFields === "object" ? { ...taxima.customFields } : {}
      cf.custom = { ...(cf.custom || {}) }
      cf.custom.lead_score = scored.score
      cf.custom.classe_lead = scored.classe
      cf.custom.lead_score_evidence = scored.evidence
      cf.instagram_sugerido = "taximastore"
      cf.instagram_resumo = {
        seguidores: ig?.seguidores ?? null,
        ultimo_post: ig?.ultimo_post_em ?? null,
        sinais: ig?.sinais || [],
        precisa_confirmar: !scored /* keep */,
      }
      // User: taximastore confirmado (existe + nome do perfil)
      if (ig?.nome && /taxima/i.test(ig.nome)) {
        cf.instagram = "taximastore"
        delete cf.instagram_sugerido
        cf.instagram_resumo.precisa_confirmar = false
      }
      await prisma.crmContact.update({ where: { id: taxima.id }, data: { customFields: cf } })

      // Tags LEAD A/B
      for (const name of ["LEAD A", "LEAD B", "LEAD C"]) {
        const tag = await prisma.crmTag.findFirst({ where: { userId: VESTO_USER_ID, name } })
        if (!tag) continue
        if (name === `LEAD ${scored.classe}`) {
          await prisma.crmContactTag.upsert({
            where: { contactId_tagId: { contactId: taxima.id, tagId: tag.id } },
            create: { contactId: taxima.id, tagId: tag.id },
            update: {},
          })
        } else {
          await prisma.crmContactTag.deleteMany({ where: { contactId: taxima.id, tagId: tag.id } })
        }
      }
      const id = await recordChange(prisma, {
        orgId: ORG_ID,
        entidade: "contact",
        entidadeId: taxima.id,
        acao: "recalc_taxima_score_round2",
        antes: { classe: custom.classe_lead, score: custom.lead_score },
        depois: { classe: scored.classe, score: scored.score, evidence: scored.evidence },
      })
      report.changeIds.push(id)
    }

    // --- A2 explicit IG ---
    for (const row of EXPLICIT_IG) {
      const c = await findByPhone(prisma, row.phone)
      const item = { ...row, contactId: c?.id || null, name: c?.name || c?.pushName || null }
      if (!c) {
        item.error = "contact_not_found"
        report.igExplicit.push(item)
        continue
      }
      const evalIg = await avaliarInstagram(VESTO_USER_ID, {
        usernames: [row.username],
        tentar_variacoes: false,
        salvar_no_contato: false,
      })
      const perf = evalIg?.perfis?.[0]
      item.igStatus = perf?.status
      item.igNome = perf?.nome
      item.seguidores = perf?.seguidores
      if (APPLY && perf && (perf.status === "ok" || !perf.erro)) {
        const cf = c.customFields && typeof c.customFields === "object" ? { ...c.customFields } : {}
        if (row.confirmado) {
          cf.instagram = row.username
          delete cf.instagram_sugerido
        } else {
          cf.instagram_sugerido = row.username
        }
        cf.instagram_resumo = {
          seguidores: perf.seguidores ?? null,
          ultimo_post: perf.ultimo_post_em ?? null,
          sinais: perf.sinais || [],
          precisa_confirmar: !row.confirmado,
        }
        await prisma.crmContact.update({ where: { id: c.id }, data: { customFields: cf } })
        const id = await recordChange(prisma, {
          orgId: ORG_ID,
          entidade: "contact",
          entidadeId: c.id,
          acao: "ig_capture_explicita_round2",
          antes: { instagram: c.customFields?.instagram || null },
          depois: { username: row.username, confirmado: row.confirmado },
        })
        report.changeIds.push(id)
        item.applied = true
      }
      report.igExplicit.push(item)
    }

    report.igGeneralWhyZeroBefore =
      "O job geral filtrava conversas updatedAt>=20/11 com customFields=null (quase ninguém) e só tentava IG se extractInstagramCandidates/slugFromStoreName achasse texto — sem lista de phones. Contatos que já tinham qualquer customFields (meta ctwa etc.) eram pulados."

    // General job since 20/11: contacts without instagram
    const since = new Date("2026-11-20T03:00:00.000Z")
    const convos = await prisma.crmConversation.findMany({
      where: { userId: VESTO_USER_ID, updatedAt: { gte: since } },
      include: { contact: true },
      take: 120,
    })
    for (const cv of convos) {
      const c = cv.contact
      if (!c) continue
      report.igGeneral.scanned += 1
      const cf = c.customFields && typeof c.customFields === "object" ? c.customFields : {}
      if (cf.instagram || cf.instagram_sugerido) continue
      const msgs = await prisma.crmMessage.findMany({
        where: {
          conversationId: cv.id,
          fromMe: false,
          timestamp: { gte: since },
          source: { notIn: ["flow", "ai", "import"] },
        },
        orderBy: { timestamp: "asc" },
        take: 40,
        select: { body: true },
      })
      const { extractInstagramCandidates, slugFromStoreName } = require("../src/lib/leadAlertParse")
      const texts = msgs.map((m) => String(m.body || "").trim()).filter(Boolean)
      const cands = []
      for (const t of texts) {
        for (const x of extractInstagramCandidates(t)) cands.push(x.username)
        if (!/\?/.test(t) && t.length <= 40) {
          const s = slugFromStoreName(t)
          if (s) cands.push(s)
        }
      }
      if (!cands.length) continue
      const user = cands[0]
      try {
        const ev = await avaliarInstagram(VESTO_USER_ID, {
          usernames: [user],
          tentar_variacoes: !user.includes("."),
          max_variacoes: 3,
          salvar_no_contato: false,
        })
        const perf = ev?.perfis?.[0]
        if (perf && perf.status === "ok") {
          report.igGeneral.found += 1
          report.igGeneral.items.push({
            contactId: c.id,
            phone: c.phone,
            username: perf.encontrado_como || user,
            name: c.name || c.pushName,
          })
          if (APPLY) {
            const next = { ...cf, instagram_sugerido: perf.encontrado_como || user }
            next.instagram_resumo = {
              seguidores: perf.seguidores,
              ultimo_post: perf.ultimo_post_em,
              sinais: perf.sinais || [],
              precisa_confirmar: true,
            }
            await prisma.crmContact.update({ where: { id: c.id }, data: { customFields: next } })
            const id = await recordChange(prisma, {
              orgId: ORG_ID,
              entidade: "contact",
              entidadeId: c.id,
              acao: "ig_capture_geral_round2",
              antes: {},
              depois: { username: perf.encontrado_como || user },
            })
            report.changeIds.push(id)
          }
        }
      } catch {
        /* ignore */
      }
    }

    // --- A3 Ivone remove FU QUAL 1 ---
    const ivone = await findByPhone(prisma, "5585985660352")
    if (ivone) {
      const fuTag = await prisma.crmTag.findFirst({
        where: { userId: VESTO_USER_ID, name: { contains: "FU QUAL", mode: "insensitive" } },
      })
      const tags = await prisma.crmTag.findMany({
        where: { userId: VESTO_USER_ID, name: { contains: "FU QUAL", mode: "insensitive" } },
      })
      const removed = []
      for (const t of tags) {
        if (!/FU\s*QUAL.*1/i.test(t.name) && t.name !== "FU QUAL 1" && !/QUALIFICANDO 1/i.test(t.name)) continue
        const n = await prisma.crmContactTag.count({ where: { contactId: ivone.id, tagId: t.id } })
        if (n && APPLY) {
          await prisma.crmContactTag.deleteMany({ where: { contactId: ivone.id, tagId: t.id } })
          const id = await recordChange(prisma, {
            orgId: ORG_ID,
            entidade: "contact",
            entidadeId: ivone.id,
            acao: "remove_fu_qual_1_sem_envio",
            antes: { tag: t.name },
            depois: { tag: null },
          })
          report.changeIds.push(id)
        }
        if (n) removed.push(t.name)
      }
      // Also match exact names used in flows
      for (const exact of ["FU QUAL 1", "FU QUALIFICANDO 1", "FU QUALIFICANDO 1 (3h)"]) {
        const t = await prisma.crmTag.findFirst({ where: { userId: VESTO_USER_ID, name: exact } })
        if (!t) continue
        const n = await prisma.crmContactTag.count({ where: { contactId: ivone.id, tagId: t.id } })
        if (n) {
          if (APPLY) {
            await prisma.crmContactTag.deleteMany({ where: { contactId: ivone.id, tagId: t.id } })
            const id = await recordChange(prisma, {
              orgId: ORG_ID,
              entidade: "contact",
              entidadeId: ivone.id,
              acao: "remove_fu_qual_1_sem_envio",
              antes: { tag: t.name },
              depois: { tag: null },
            })
            report.changeIds.push(id)
          }
          if (!removed.includes(t.name)) removed.push(t.name)
        }
      }
      report.ivone = { contactId: ivone.id, removed, apply: APPLY }
    }

    // --- A4 Rosiane ---
    const rosiane = await findByPhone(prisma, "5592991790467")
    if (rosiane) {
      const descarte = await prisma.crmKanbanStage.findFirst({
        where: { userId: VESTO_USER_ID, name: { contains: "DESCARTE", mode: "insensitive" } },
      })
      let comprador = await prisma.crmTag.findFirst({ where: { userId: VESTO_USER_ID, name: "COMPRADOR?" } })
      if (!comprador && APPLY) {
        comprador = await prisma.crmTag.create({
          data: { userId: VESTO_USER_ID, name: "COMPRADOR?", color: "#38bdf8" },
        })
      }
      if (APPLY) {
        if (comprador) {
          await prisma.crmContactTag.upsert({
            where: { contactId_tagId: { contactId: rosiane.id, tagId: comprador.id } },
            create: { contactId: rosiane.id, tagId: comprador.id },
            update: {},
          })
        }
        await prisma.crmContact.update({
          where: { id: rosiane.id },
          data: { flowsStoppedAt: new Date() },
        })
        if (descarte) {
          await prisma.crmConversation.updateMany({
            where: { contactId: rosiane.id, userId: VESTO_USER_ID },
            data: { kanbanStageId: descarte.id },
          })
        }
        const id = await recordChange(prisma, {
          orgId: ORG_ID,
          entidade: "contact",
          entidadeId: rosiane.id,
          acao: "rosiane_comprador_descarte",
          antes: {},
          depois: { tag: "COMPRADOR?", stage: descarte?.name || "DESCARTE", flowsStopped: true },
        })
        report.changeIds.push(id)
      }
      report.rosiane = {
        contactId: rosiane.id,
        descarteId: descarte?.id,
        descarteName: descarte?.name,
        apply: APPLY,
      }
    }

    // --- A5 openings (dry text) ---
    const cases = [
      { label: "@ avaliado", texts: ["@atacadodoscroppeds"], contact: { customFields: {} } },
      { label: "pergunta", texts: ["quais os valores?"], contact: {} },
      { label: "midia", texts: ["[áudio]"], contact: {} },
      { label: "outro", texts: ["Cajuí conceito"], contact: {} },
    ]
    const template =
      "show, já vou dar uma olhada aqui 👀\n\n1- vende mais no atacado ou varejo?\n2- hoje é mais loja física ou online?\n3- quanto fatura em média por mês?\n4- já investiu em tráfego antes?"
    for (const c of cases) {
      const opening = resolveQualificandoOpening(c.contact, c.texts)
      const lines = template.split("\n")
      lines[0] = opening
      report.openings.push({ label: c.label, opening, fullText: lines.join("\n") })
    }

    const out = path.join(__dirname, "_tmp-vesto-round2.json")
    fs.writeFileSync(out, JSON.stringify(report, null, 2), "utf8")
    console.log(
      JSON.stringify(
        {
          wrote: out,
          apply: APPLY,
          taximaClasse: report.taximaScore?.scored?.classe,
          taximaScore: report.taximaScore?.scored?.score,
          igExplicit: report.igExplicit.length,
          igGeneralFound: report.igGeneral.found,
          ivoneRemoved: report.ivone?.removed,
          changeIds: report.changeIds.length,
        },
        null,
        2,
      ),
    )
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

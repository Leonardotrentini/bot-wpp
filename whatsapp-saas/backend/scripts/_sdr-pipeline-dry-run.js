/**
 * Dry-run do pipeline SDR v2 (seção 11) — NÃO envia nada.
 * Os N primeiros candidatos "enviáveis" (sem ATENDIMENTO HUMANO) recebem a mensagem GERADA PELO MESMO
 * composer do SDR (composeSdrReply, dryRun=true: sem tools, sem eventos, sem escrita), lendo conversa + ficha.
 *
 * node scripts/_sdr-pipeline-dry-run.js            (N=20)
 * DRYRUN_LLM_COUNT=0 node ...                      (só templates, sem modelo)
 */
const fs = require("fs")
const path = require("path")
const { PrismaClient } = require("@prisma/client")
const { runPipelineDryRun, toMarkdownTable } = require("../src/lib/crmAiSdrPipelineDryRun")
const { composeSdrReply } = require("../src/lib/crmAiSdrVesto")

const GENERIC = [
  /sem cobran[cç]a/i,
  /voltei no seu contato/i,
  /voltando no fio/i,
  /s[oó] retomando/i,
  /quando puder, me responde/i,
  /passando de leve/i,
  /dei um tempo/i,
  /e a[ií],? viu\??/i,
  /voc[eê] mostrou interesse em seguir/i,
  /lembrei que voc[eê]s j[aá] tocaram em an[uú]ncio/i,
  /a gente tinha parado no meio/i,
  /s[oó] pra n[aã]o perder o ponto/i,
  /tudo bem\?? ?$/i,
]

function hasEmoji(s) {
  return /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2764}]/u.test(s)
}

/** Primeiro nome "de pessoa" que o texto usa como vocativo (Oi, Fulana! / Oii Fulana,). */
function vocative(text) {
  const m = /^(?:oi+|ol[aá]|e a[ií]|bom dia|boa tarde|boa noite)[,!\s]+([A-ZÀ-Ú][\p{L}'’-]{1,20})/iu.exec(String(text || "").trim())
  return m ? m[1] : null
}

const LOOKS_LIKE_STORE =
  /(store|moda|modas|atacado|jeans|fitness|confec|boutique|brech[oó]|outlet|atendimento|vendedor|oficial|loja|shop|wear|hair|stylist|^\W+$)/i

function checkRow(r, answeredHints) {
  const msg = String(r.firstMessage || "")
  const issues = []
  const voc = vocative(msg)
  if (voc) {
    const nm = String(r.name || "")
    if (LOOKS_LIKE_STORE.test(nm) && new RegExp(voc, "i").test(nm) && nm.split(/\s+/).length > 1) {
      issues.push(`nome de loja/apelido como nome (${voc})`)
    }
    if (hasEmoji(voc)) issues.push("emoji como nome")
  }
  if (hasEmoji(String(r.name || "")) && voc && String(r.name || "").includes(voc)) issues.push("emoji do WhatsApp usado como nome")
  for (const re of GENERIC) if (re.test(msg)) issues.push(`frase genérica (${re.source.slice(0, 28)})`)
  // pergunta já respondida (pelas tags/ficha)
  const q = msg.toLowerCase()
  if (answeredHints.revenueKnown && /faturamento|quanto (voc[eê]s )?(fatura|vend)/.test(q)) issues.push("pergunta faturamento (já informado)")
  if (answeredHints.igKnown && /(me manda|manda).{0,20}@|qual.{0,15}(instagram|@)/.test(q)) issues.push("pede @ já salvo")
  if (answeredHints.wholesaleKnown && /atacado ou (no )?varejo|mais no atacado/.test(q)) issues.push("pergunta atacado/varejo (já dito)")
  // dado específico
  const specific =
    /@\w{3,}|\d|r\$|seguidor|atacado|varejo|box|polo|moda center|brás|bras|toritama|jeans|fitness|praia|infantil|plus|bio|feed|post|anúncio|anuncio|tráfego|trafego|pe[cç]as|pre[cç]o|plano|997|call|ligação|ligacao|proposta|diagn[oó]stico|equipe|time|atende/i.test(msg)
  if (!specific) issues.push("sem dado específico")
  if (msg.length < 25) issues.push("mensagem curta/incompleta")
  if (!/\?\s*$/m.test(msg)) issues.push("sem pergunta")
  return issues
}

async function main() {
  const N = Number(process.env.DRYRUN_LLM_COUNT ?? 20)
  const prisma = new PrismaClient()
  try {
    const out = await runPipelineDryRun(prisma)
    const sendable = (out.candidatesList || []).filter((r) => !r.hasHumanTag)
    const first = sendable.slice(0, N)
    const deps = { prisma, sendText: null, io: null }
    const checks = []
    for (const [i, row] of first.entries()) {
      const conv = await prisma.crmConversation.findUnique({
        where: { id: row.conversationId },
        include: { contact: true, kanbanStage: true },
      })
      row.firstMessageTemplate = row.firstMessage
      try {
        const res = await composeSdrReply(deps, conv, { followUpTouch: 1, dryRun: true })
        const text = (res?.balloons || []).join("\n\n")
        row.firstMessage = text || row.firstMessageTemplate
        row.firstMessageSource = text ? "modelo (composeSdrReply dryRun)" : "template (modelo vazio)"
        row.costUsd = res?.costUsd || null
      } catch (err) {
        row.firstMessageSource = `template (erro modelo: ${String(err?.message || err).slice(0, 80)})`
      }
      const cf = (() => {
        try {
          return typeof conv?.contact?.customFields === "string" ? JSON.parse(conv.contact.customFields || "{}") : conv?.contact?.customFields || {}
        } catch {
          return {}
        }
      })()
      const blob = `${conv?.contact?.notes || ""} ${row.tags.join(" ")}`
      const hints = {
        revenueKnown: row.revenue != null || /FATURAMENTO INFORMADO/i.test(blob),
        igKnown: Boolean(cf.instagram || cf.ig),
        wholesaleKnown: /atacado|varejo/i.test(String(conv?.contact?.notes || "")),
      }
      row.issues = checkRow(row, hints)
      checks.push({ n: i + 1, name: row.name, ok: row.issues.length === 0, issues: row.issues })
      console.error(`[${i + 1}/${first.length}] ${row.name} — ${row.issues.length ? "⚠ " + row.issues.join("; ") : "ok"}`)
    }

    const dest = path.join(__dirname, "../../../tmp-sdr-pipeline-dryrun.json")
    const mdDest = path.join(__dirname, "../../../tmp-sdr-pipeline-dryrun.md")
    fs.writeFileSync(dest, JSON.stringify({ ...out, first20: first, first20Checks: checks }, null, 2), "utf8")
    const md = [
      `# Dry-run pipeline SDR v2`,
      ``,
      `Gerado: ${out.generatedAt}`,
      `Candidatos: **${out.candidates}** · Excluídos: ${out.excluded}`,
      `Regras lote: máx ${out.pipelineRules.maxPerDay}/dia · ${out.pipelineRules.window} · gap ${out.pipelineRules.gapMs}ms`,
      `👤 = tem ATENDIMENTO HUMANO (o SDR pula; não remover sem OK)`,
      ``,
      `## 20 primeiros enviáveis (mensagem gerada pelo composer do SDR)`,
      ``,
      toMarkdownTable(first, { limit: N }),
      ``,
    ].join("\n")
    fs.writeFileSync(mdDest, md, "utf8")
    const okN = checks.filter((c) => c.ok).length
    console.log(JSON.stringify({ saved: dest, markdown: mdDest, total: out.total, candidates: out.candidates, first: first.length, okSemProblemas: okN, comProblemas: checks.length - okN }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

/**
 * Replays dry-run dos casos 29/11 — sem WhatsApp a leads, sem Meta.
 * Uso: node scripts/_test-vesto-lead-alert-day1-replays.js
 */
const { execSync } = require("child_process")
const fs = require("fs")
const path = require("path")

function loadDb() {
  const pg = JSON.parse(execSync("railway variables --service Postgres --json", { encoding: "utf8" }))
  process.env.DATABASE_URL = pg.DATABASE_PUBLIC_URL
}
loadDb()

const {
  parseAnswerFields,
  isAdEcho,
  isAutoReplyMessage,
  detectBuyer,
  detectOutOfNiche,
  canClassifyLead,
  isFourQuestionsMessage,
  slugFromStoreName,
  extractInstagramCandidates,
} = require("../src/lib/leadAlertParse")
const { resolveQualificandoOpening, scoreLead } = require("../src/lib/leadAlert")
const { classifyMetaFailure } = require("../src/lib/mcpInstagramEval")

const results = []
function check(name, expected, got, pass) {
  results.push({ name, expected, got, pass: Boolean(pass) })
  console.log(`${pass ? "OK" : "FAIL"} ${name}`)
  if (!pass) console.log("  expected:", expected, "\n  got:", got)
}

function main() {
  // Parser: Thaty — só pergunta, sem inventar atacado/online
  {
    const a = parseAnswerFields(["Como funciona seu tráfego?"])
    check(
      "Thaty: sem atacado/online inventado",
      { av: null, fo: null, ask: ["como funciona"] },
      { av: a.atacado_varejo, fo: a.fisica_online, ask: a.perguntas_do_lead },
      a.atacado_varejo == null && a.fisica_online == null && a.perguntas_do_lead.includes("como funciona"),
    )
    check("Thaty: sem LEAD classificado", false, canClassifyLead(a), !canClassifyLead(a))
  }

  // Taxima respostas
  {
    const a = parseAnswerFields(["1 atacado", "2 os dois", "3 40 mil", "4 não"])
    check(
      "Taxima: 4 respostas parseadas",
      { av: "atacado", fo: "os dois", fat: 40000, traf: "não", n: 4 },
      {
        av: a.atacado_varejo,
        fo: a.fisica_online,
        fat: a.faturamento_mensal,
        traf: a.trafego_antes,
        n: a.answeredCount,
      },
      a.atacado_varejo === "atacado" &&
        a.fisica_online === "os dois" &&
        a.faturamento_mensal === 40000 &&
        a.trafego_antes === "não" &&
        canClassifyLead(a),
    )
    const sc = scoreLead({ answers: a, ig: { seguidores: 5000, ultimo_post_em: new Date().toISOString() }, transcript: "1 atacado\n2 os dois", repliedFast: true })
    check("Taxima: classe B possível (não fantasma 30 só por atacado)", "B|A", sc.classe, sc.classe === "B" || sc.classe === "A")
  }

  // Ad echo
  {
    const ad = "Quero aumentar as vendas da minha empresa! 💰"
    check("Fran/Rosiane: eco de anúncio ignorado", true, isAdEcho(ad), isAdEcho(ad))
    check("Fran: duplicata idêntica", true, isAdEcho(ad, [ad]), isAdEcho(ad, [ad]))
  }

  // Auto-resposta
  {
    check(
      "Fran: auto-resposta <10s",
      true,
      isAutoReplyMessage("Olá! Bem-vindo ao atendimento automático. Digite 1", 3000),
      isAutoReplyMessage("Olá! Bem-vindo ao atendimento automático. Digite 1", 3000),
    )
  }

  // Comprador / nicho
  {
    check("Rosiane: comprador", true, detectBuyer("estou procurando fornecedor de cropped"), detectBuyer("estou procurando fornecedor de cropped"))
    check("Fran: fora do nicho clínica", true, detectOutOfNiche("clínica de estética facial"), detectOutOfNiche("clínica de estética facial"))
  }

  // Aberturas
  {
    check(
      "Ingrid abertura IG",
      "show, dei uma olhada no teu perfil 👀",
      resolveQualificandoOpening({}, ["@atacadodoscroppeds"]),
      resolveQualificandoOpening({}, ["@atacadodoscroppeds"]) === "show, dei uma olhada no teu perfil 👀",
    )
    check(
      "Aline abertura pergunta",
      "boa pergunta, já te explico direitinho 🙂",
      resolveQualificandoOpening({}, ["quais os valores?"]),
      resolveQualificandoOpening({}, ["quais os valores?"]) === "boa pergunta, já te explico direitinho 🙂",
    )
    {
      const a = parseAnswerFields(["quais os valores?"])
      check(
        "Aline: perguntou valores (1x)",
        ["valores"],
        a.perguntas_do_lead,
        a.perguntas_do_lead.length === 1 && a.perguntas_do_lead[0] === "valores",
      )
    }
    check(
      "Paula abertura mídia",
      "recebi aqui 🙂",
      resolveQualificandoOpening({}, ["[áudio]"]),
      resolveQualificandoOpening({}, ["[áudio]"]) === "recebi aqui 🙂",
    )
    check(
      "Gaby abertura nome loja",
      "show 👀",
      resolveQualificandoOpening({}, ["Cajuí conceito"]),
      resolveQualificandoOpening({}, ["Cajuí conceito"]) === "show 👀",
    )
  }

  // IG slug
  {
    check("Taxima slug", "taximastore", slugFromStoreName("Taximastore"), slugFromStoreName("Taximastore") === "taximastore")
    check("Gaby slug", "cajuiconceito", slugFromStoreName("Cajuí conceito"), slugFromStoreName("Cajuí conceito") === "cajuiconceito")
    check("Ingrid @", "atacadodoscroppeds", extractInstagramCandidates("@atacadodoscroppeds")[0]?.username, extractInstagramCandidates("@atacadodoscroppeds")[0]?.username === "atacadodoscroppeds")
  }

  // 4Q detector
  {
    const body = `1- vende mais no atacado ou varejo?\n2- hoje é mais loja física ou online?\n3- quanto fatura em média por mês?\n4- já investiu em tráfego antes?`
    check("4Q detector", true, isFourQuestionsMessage(body), isFourQuestionsMessage(body))
  }

  // ovalou / 2207013
  {
    const mapped = classifyMetaFailure({
      code: 110,
      error_subcode: 2207013,
      message: "Unsupported get request",
      error_user_msg: "Não foi possível encontrar o usuário",
    })
    check("ovalou 2207013 → nao_existe", "nao_existe", mapped.status, mapped.status === "nao_existe")
  }

  // Ivone: sem inventar
  {
    const a = parseAnswerFields(["Ovalou", "Dás pesa"])
    check(
      "Ivone: sem dados inventados",
      { av: null, fo: null, ask: [] },
      { av: a.atacado_varejo, fo: a.fisica_online, ask: a.perguntas_do_lead },
      a.atacado_varejo == null && a.fisica_online == null && a.perguntas_do_lead.length === 0,
    )
  }

  const failed = results.filter((r) => !r.pass)
  const out = path.join(__dirname, "_tmp-vesto-day1-replays.json")
  fs.writeFileSync(out, JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2), "utf8")
  console.log(JSON.stringify({ wrote: out, total: results.length, failed: failed.length }))
  if (failed.length) process.exitCode = 1
}

main()

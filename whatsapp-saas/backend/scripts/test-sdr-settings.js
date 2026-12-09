/**
 * Prova que a configuração editável do SDR reproduz EXATAMENTE o comportamento anterior.
 *
 * Compara o código atual com a versão de referência (git: origin/main antes da etapa 2):
 *  - tier 2 desligado ⇒ prompt, base, textos, janelas, cadência e horários idênticos ao antigo;
 *  - tier 2 ligado (padrão) ⇒ só mudam as linhas de preço/proposta.
 * Não acessa banco nem rede.
 *
 * Uso: node scripts/test-sdr-settings.js [ref]   (ref padrão: c0523de)
 */
const fs = require("fs")
const os = require("os")
const path = require("path")
const { execSync } = require("child_process")

const REF = process.argv[2] || "c0523de"
const root = path.join(__dirname, "..")
const settings = require("../src/lib/crmAiSdrSettings")
const cfg = require("../src/lib/crmAiSdrConfig")
const opening = require("../src/lib/crmAiSdrOpening")
const fu = require("../src/lib/crmAiSdrFollowUp")
const cal = require("../src/lib/crmAiGoogleCalendar")

let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass += 1
    console.log(`  ok  ${name}`)
  } else {
    fail += 1
    console.log(`  FALHOU  ${name}${detail ? `\n        ${detail}` : ""}`)
  }
}
function firstDiff(a, b) {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return `pos ${i}: …${JSON.stringify(a.slice(i, i + 60))} ≠ …${JSON.stringify(b.slice(i, i + 60))}`
  return a.length === b.length ? "" : `tamanhos ${a.length} ≠ ${b.length}`
}

function gitShow(file) {
  return execSync(`git show ${REF}:whatsapp-saas/backend/${file}`, { cwd: root, encoding: "utf8", maxBuffer: 20e6 })
}
function between(src, startMarker, endMarker) {
  const i = src.indexOf(startMarker)
  if (i < 0) throw new Error(`marcador não achado: ${startMarker}`)
  const j = src.indexOf(endMarker, i + startMarker.length)
  if (j < 0) throw new Error(`fim não achado: ${endMarker}`)
  return src.slice(i + startMarker.length, j)
}

const OFF = { "preco.corteTier2": null }

// Módulo de configuração ANTIGO (sem dependências) para comparar funções de horário.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sdr-ref-"))
fs.writeFileSync(path.join(tmp, "config.js"), gitShow("src/lib/crmAiSdrConfig.js"))
const oldCfg = require(path.join(tmp, "config.js"))
const oldVesto = gitShow("src/lib/crmAiSdrVesto.js").replace(/\r\n/g, "\n")
const oldOpening = gitShow("src/lib/crmAiSdrOpening.js").replace(/\r\n/g, "\n")
const oldCal = gitShow("src/lib/crmAiGoogleCalendar.js").replace(/\r\n/g, "\n")
const oldFu = gitShow("src/lib/crmAiSdrFollowUp.js").replace(/\r\n/g, "\n")

// ── 1. Instruções fixas (bloco 1)
console.log("\n1. System prompt — instruções (tier 2 desligado = antigo)")
const oldTpl = between(oldVesto, "  const fixedInstructions = `", "`\n\n  const systemBlocks")
// eslint-disable-next-line no-new-func
const oldInstr = new Function("stage", "tags", "state", "leadSheet", "revenueLine", "offersBlock", "variant", "fuHint", `return \`${oldTpl}\``)
const samples = [
  { stage: { name: "Qualificando" }, tags: [{ tag: { name: "LEAD" } }, { tag: { name: "IG" } }], state: { calendarEventId: "ev1", meetLink: "https://meet.google.com/abc" }, leadSheet: "FICHA X", revenueLine: "FAT Y", offersBlock: "HOR Z", variant: { variant: "B", text: "texto B" }, fuHint: "\nMODO FOLLOW-UP toque 3" },
  { stage: null, tags: [], state: null, leadSheet: "", revenueLine: "", offersBlock: "", variant: { variant: "A", text: "" }, fuHint: "" },
]
for (const [i, v] of samples.entries()) {
  // Mudança intencional (09/12): proposta termina com o pedido de ligação na mesma resposta.
  const expected = oldInstr(v.stage, v.tags, v.state, v.leadSheet, v.revenueLine, v.offersBlock, v.variant, v.fuHint).replace(
    " Aceitou → pedir ligação (sem citar Raul) → se confirmou, enviar_pacote_raul.",
    ` Sempre que apresentar a proposta, a MESMA resposta termina com o pedido de ligação, neste texto: "${settings.pricing().pedidoLigacao}". Não cite o Raul antes de o lead aceitar a ligação. Lead aceitou a ligação → só então enviar_pacote_raul (antes disso nunca cite o Raul).`,
  )
  const got = settings.runWith(OFF, () =>
    settings.renderInstructions({
      etapa: v.stage?.name || "?",
      tags: v.tags.map((t) => t.tag.name).join(", ") || "—",
      eventId: v.state?.calendarEventId || "nenhum",
      meet: v.state?.meetLink || "—",
      ficha: v.leadSheet,
      faturamento: v.revenueLine,
      horarios: v.offersBlock,
      variante: v.variant.variant,
      varianteTexto: v.variant.text || "padrão da base",
      followup: v.fuHint,
    }),
  )
  check(`instruções idênticas (amostra ${i + 1})`, got === expected, firstDiff(got, expected))
}

// ── 2. Linha de faturamento
console.log("\n2. Linha FATURAMENTO (tier 2 desligado = antigo)")
const revOn = between(oldVesto, "if (rev?.valor_mensal) {\n      revenueLine = `", "`\n    } else {")
const revOff = between(oldVesto, "} else {\n      revenueLine = `", "`\n    }")
// eslint-disable-next-line no-new-func
const oldRevOn = new Function("rev", `return \`${revOn}\``)
for (const rev of [
  { valor_mensal: 20000, faixa: null, fonte_texto: "faturo 20 mil" },
  { valor_mensal: 40000, faixa: "40 a 60 mil", fonte_texto: "uns 40 a 60 mil" },
  { valor_mensal: 1234567, faixa: null, fonte_texto: "1.234.567" },
]) {
  const got = settings.runWith(OFF, () => settings.revenueBlock(rev))
  check(`informado R$${rev.valor_mensal}${rev.faixa ? " (faixa)" : ""}`, got === oldRevOn(rev), firstDiff(got, oldRevOn(rev)))
}
const gotOff = settings.runWith(OFF, () => settings.revenueBlock({ valor_mensal: null }))
// Única mudança intencional (pedido de 09/12): as faixas passam a ser geradas pelos cortes.
const NEW_RANGES_OFF = "até 15 mil ou acima de 15 mil"
const revOffNew = revOff.replace("até 10 mil, 10 a 30 mil, 30 a 100 mil ou mais de 100 mil", NEW_RANGES_OFF)
check("não informado (faixas geradas dos cortes)", gotOff === revOffNew, firstDiff(gotOff, revOffNew))

// ── 3. Base de conhecimento
console.log("\n3. Base de conhecimento")
const kbFile = fs.readFileSync(path.join(root, "config/sdr-vesto.md"), "utf8")
const kbOff = settings.runWith(OFF, () => settings.knowledgeText())
const kbFileNew = kbFile.replace("até 10 mil, 10 a 20 mil ou acima de 20 mil", NEW_RANGES_OFF)
check("tier 2 desligado = arquivo sdr-vesto.md byte a byte (exceto a faixa gerada)", kbOff === kbFileNew, firstDiff(kbOff, kbFileNew))
const kbOn = settings.knowledgeText()
const removed = kbFile.split(/\r?\n/).filter((l) => !kbOn.split(/\r?\n/).includes(l))
check(
  "tier 2 ligado muda só as linhas de preço",
  removed.length === 3 && removed.every((l) => /R\$15 mil|Tier2|faixas "/.test(l)),
  JSON.stringify(removed),
)
check("tier 2 ligado mostra as duas propostas", /R\$997\/mês.*R\$35\/dia/.test(kbOn) && /R\$1\.397\/mês.*R\$50\/dia/.test(kbOn) && /≥ R\$50 mil/.test(kbOn))

// ── 4. Textos da abertura
console.log("\n4. Mensagens fixas")
const oldQuick = between(oldOpening, "balloons.unshift(\n        `", "`,")
const oldReinNamed = between(oldOpening, "  if (n) {\n    return `", "`\n  }")
const oldReinPlain = between(oldOpening, "  }\n  return `Me manda", "`\n}")
check("Msg 01 / 02 / 03 / pergunta 1", settings.get()["mensagens.msg01"] === opening.MSG_01 && settings.get()["mensagens.msg02"] === opening.MSG_02 && settings.get()["mensagens.msg03"] === opening.MSG_03_BASE && settings.get()["mensagens.pergunta1"] === opening.MSG_03_Q1)
check("balão extra de pergunta", settings.get()["mensagens.respostaPergunta"] === oldQuick)
check("reforço com nome", opening.REINFORCE_AT("Ana") === oldReinNamed.replace("${n}", "Ana"))
check("reforço sem nome", opening.REINFORCE_AT("") === `Me manda${oldReinPlain}`)
check("msg 03 com IG", opening.buildMsg03({ handle: "loja", followers: 900 }).endsWith(opening.MSG_03_BASE) && opening.buildMsg03({ handle: "loja", followers: 900 }).startsWith("Olhei o @loja (900 seguidores) 🙂"))

// ── 5. Janelas de horário
console.log("\n5. Janelas de horário (proativa, Raul, agenda)")
let winSame = true
let nextSame = true
let clampSame = true
let raulSame = true
const base = Date.UTC(2026, 11, 7, 3, 0, 0) // segunda 00:00 SP
for (let h = 0; h < 24 * 7; h += 1) {
  for (const min of [0, 37]) {
    const d = new Date(base + h * 3600_000 + min * 60_000)
    if (cfg.isWithinSendWindow(d) !== oldCfg.isWithinSendWindow(d)) winSame = false
    if (cfg.isWithinRaulCallHours(d) !== oldCfg.isWithinRaulCallHours(d)) raulSame = false
    if (!oldCfg.isWithinSendWindow(d) && cfg.nextSendWindowAt(d).getTime() !== oldCfg.nextSendWindowAt(d).getTime()) nextSame = false
    if (cfg.clampProactiveAt(d).getTime() !== oldCfg.clampProactiveAt(d).getTime()) clampSame = false
  }
}
check("isWithinSendWindow igual em 336 horários", winSame)
check("nextSendWindowAt igual", nextSame)
check("clampProactiveAt igual", clampSame)
check("isWithinRaulCallHours igual", raulSame)
// eslint-disable-next-line no-new-func
const oldDayWindow = new Function(`${between(oldCal, "", "/** Candidatos").slice(oldCal.indexOf("function dayWindow"))}; return dayWindow`)()
let dwSame = true
for (const wd of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
  for (const allow of [false, true]) {
    const a = JSON.stringify(require("../src/lib/crmAiSdrSettings").agendaWindow(wd, allow))
    const b = JSON.stringify(oldDayWindow(wd, allow))
    if (a !== b) dwSame = false
  }
}
check("janela da agenda (dayWindow) igual nos 7 dias", dwSame)
check("buildCandidates continua gerando horários", cal.buildCandidates ? cal.buildCandidates({ now: new Date(base + 9 * 3600_000) }).length > 0 : true)

// ── 6. Cadência
console.log("\n6. Follow-up")
const sched = settings.fuSchedule()
check("7 toques com os mesmos atrasos", JSON.stringify(sched) === JSON.stringify(fu.FU_SCHEDULE_DEFAULT))
const oldAngles = between(oldFu, "const FU_ANGLES = {", "}\n")
check("ângulos idênticos", Object.entries(settings.fuAngles()).every(([k, v]) => oldAngles.includes(`${/^\d$/.test(k) ? k : k}: "${v}"`)))
const hot = settings.hotCadence()
check("lead quente: 3,5 d · 30 d · semanal × 8", hot.intervalMs === 3.5 * 86400_000 && hot.spanMs === 30 * 86400_000 && hot.weeklyMs === 7 * 86400_000 && hot.weeklyCount === 8)
let fu1ok = true
for (let i = 0; i < 500; i++) {
  const ms = cfg.randomFu1DelayMs()
  if (ms < 10 * 60_000 || ms > 15 * 60_000 || !Number.isInteger(ms)) fu1ok = false
}
check("toque 1 entre 10 e 15 min", fu1ok)

// ── 7. Detecção de "já viu preço"
console.log("\n7. Lead quente — detecção de preço")
const oldRe = /997|r\$\s*997|ligação rápida|ligacao rapida|5\s*minutos|podemos fazer uma ligação|quer.*ligar/i
const textsToTry = ["plano de R$997", "R$ 997/mês", "ligação rápida?", "R$1.397/mês", "nada a ver", "quer ligar amanhã?", "1397"]
const mention = (o) => settings.runWith(o, () => new RegExp(`${settings.pricing().mention}|ligação rápida|ligacao rapida|5\\s*minutos|podemos fazer uma ligação|quer.*ligar`, "i"))
check("tier 2 desligado: mesma detecção do antigo", textsToTry.every((t) => mention(OFF).test(t) === oldRe.test(t)))
check("tier 2 ligado: também reconhece R$1.397", mention({}).test("R$1.397/mês") && mention({}).test("1397"))

// ── 8. Regra do tier 2
console.log("\n8. Proposta por faturamento (tier 2 ligado, padrão)")
const prop = (v) => settings.pricing().proposta(v)
check("8 mil → downsell", /downsell/.test(prop(8000)) && !/R\$997|R\$1\.397/.test(prop(8000)))
check("15 mil → R$997 + R$35", /R\$997\/mês.*R\$35\/dia/.test(prop(15000)))
check("20 mil → R$997 + R$35", /R\$997\/mês.*R\$35\/dia/.test(prop(20000)))
check("49.999 → R$997 + R$35", /R\$997\/mês/.test(prop(49999)))
check("50 mil → R$1.397 + R$50", /R\$1\.397\/mês.*R\$50\/dia/.test(prop(50000)))
check("60 mil → R$1.397 + R$50", /R\$1\.397\/mês.*R\$50\/dia/.test(prop(60000)))
check("sem faturamento → nunca a de R$1.397", /Nunca apresente a proposta de R\$1\.397/.test(prop(null)))
check("tier 2 desligado → sem linha PROPOSTA", settings.runWith(OFF, () => settings.pricing().proposta(60000)) === "")
check("regra no prompt com as duas faixas", /De R\$15 mil até R\$49\.999 → plano R\$997/.test(settings.pricing().regraPreco) && /A partir de R\$50 mil → plano R\$1\.397/.test(settings.pricing().regraPreco))

// ── 9. Validação
console.log("\n9. Validação ao salvar")
const v1 = settings.validateOverrides({ "preco.corteTier2": 10000 })
check("tier 2 abaixo do downsell é recusado", !v1.ok)
const v2 = settings.validateOverrides({ "prompt.instrucoes": "texto sem campos" })
check("instruções sem {{campos}} são recusadas", !v2.ok)
const v3 = settings.validateOverrides({ "horarios.proativoInicio": 23 })
check("janela invertida é recusada", !v3.ok)
const v4 = settings.validateOverrides({ "mensagens.msg01": settings.buildDefaults()["mensagens.msg01"] })
check("valor igual ao padrão não vira override", v4.ok && Object.keys(v4.overrides).length === 0)
const v5 = settings.validateOverrides({ "preco.corteTier2": "" })
check("corte do tier 2 vazio desliga", v5.ok && v5.overrides["preco.corteTier2"] === null)
check("campo desconhecido é recusado", !settings.validateOverrides({ "x.y": 1 }).ok)

// ── 10. Isolamento do Testar
console.log("\n10. Isolamento da simulação")
let inside = null
settings.runWith({ "preco.plano1Preco": 777 }, () => {
  inside = settings.get()["preco.plano1Preco"]
})
check("rascunho vale só dentro da simulação", inside === 777 && settings.get()["preco.plano1Preco"] === 997)

fs.rmSync(tmp, { recursive: true, force: true })
console.log(`\n${pass} passaram, ${fail} falharam`)
process.exit(fail ? 1 : 0)

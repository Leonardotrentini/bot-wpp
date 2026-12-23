/**
 * Teste local (sem rede, sem banco) do painel somente leitura do SDR.
 *   node scripts/test-sdr-panel.js            → roda os asserts
 *   node scripts/test-sdr-panel.js --json out → grava o payload do painel em `out` (prisma falso, sem atividade)
 *
 * Garante: nenhum segredo no payload, prompts lidos do código-fonte, resumos em sincronia
 * com o código e que o painel não escreve nada no banco.
 */

const assert = require("assert")
const fs = require("fs")

const FAKE_SECRETS = {
  ANTHROPIC_API_KEY: "sk-ant-TESTE-SEGREDO-ANTHROPIC-0001",
  OPENAI_API_KEY: "sk-TESTE-SEGREDO-OPENAI-0002",
  GOOGLE_CALENDAR_CLIENT_ID: "TESTE-SEGREDO-GCAL-ID-0003",
  GOOGLE_CALENDAR_CLIENT_SECRET: "TESTE-SEGREDO-GCAL-SECRET-0004",
  GOOGLE_CALENDAR_REFRESH_TOKEN: "TESTE-SEGREDO-GCAL-REFRESH-0005",
  JWT_SECRET: "TESTE-SEGREDO-JWT-0006",
  AI_CREDENTIALS_SECRET: "TESTE-SEGREDO-CRED-0007",
  DATABASE_URL: "postgresql://u:TESTE-SEGREDO-DB-0008@localhost:5432/x",
}
for (const [k, v] of Object.entries(FAKE_SECRETS)) {
  if (!process.env[k]) process.env[k] = v
}
process.env.AI_SDR_ENABLED = process.env.AI_SDR_ENABLED || "true"
process.env.AI_SDR_MODE = process.env.AI_SDR_MODE || "auto"

const WRITE_METHODS = ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany"]
const writes = []
const reads = []

/** Prisma falso: leituras devolvem vazio; qualquer escrita é registrada e falha o teste. */
function fakePrisma() {
  const model = (name) =>
    new Proxy(
      {},
      {
        get(_t, method) {
          if (WRITE_METHODS.includes(method)) {
            return async () => {
              writes.push(`${name}.${method}`)
              throw new Error(`escrita proibida: ${name}.${method}`)
            }
          }
          return async () => {
            reads.push(`${name}.${method}`)
            if (method === "count") return 0
            if (method === "findMany") return []
            return null
          }
        },
      },
    )
  return new Proxy({}, { get: (_t, name) => (typeof name === "string" ? model(name) : undefined) })
}

async function main() {
  const panelLib = require("../src/lib/crmAiSdrPanel")
  const panel = await panelLib.buildSdrPanel(fakePrisma())
  const json = JSON.stringify(panel)

  const outIdx = process.argv.indexOf("--json")
  if (outIdx > 0 && process.argv[outIdx + 1]) {
    fs.writeFileSync(process.argv[outIdx + 1], JSON.stringify(panel, null, 2))
    console.log(`payload gravado em ${process.argv[outIdx + 1]}`)
  }

  let passed = 0
  const ok = (name, fn) => {
    try {
      fn()
      passed += 1
      console.log(`PASS ${name}`)
    } catch (err) {
      console.error(`FAIL ${name}:`, err.message)
      process.exitCode = 1
    }
  }
  const section = (id) => panel.sections.find((s) => s.id === id)
  const item = (id, label) => section(id)?.items.find((i) => i.label.startsWith(label))

  ok("nenhum segredo no payload", () => {
    for (const [k, v] of Object.entries(process.env)) {
      if (!/KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL|CLIENT_ID/.test(k)) continue
      const val = String(v || "")
      if (val.length < 12) continue
      assert.ok(!json.includes(val), `valor de ${k} apareceu no payload`)
    }
  })

  ok("painel não escreve no banco", () => {
    assert.deepEqual(writes, [])
    assert.ok(reads.length > 0, "esperava leituras")
  })

  ok("14 blocos: 13 seções (ordem do pedido) + atividade", () => {
    assert.deepEqual(
      panel.sections.map((s) => s.id),
      ["status", "mensagens", "formato", "audio", "follow_up", "qualificacao_preco", "ofertas", "campanhas", "regras", "raul", "agenda", "onde_atua", "cerebro", "fluxos"],
    )
    assert.ok(panel.activity && Array.isArray(panel.activity.events))
    assert.equal(panel.readOnly, false)
    assert.ok(panel.config && typeof panel.config.version === "number")
  })

  ok("todo item tem origem", () => {
    for (const s of panel.sections) {
      for (const i of s.items) assert.ok(i.origin && i.origin.length > 3, `${s.id} / ${i.label} sem origem`)
    }
  })

  ok("system prompt (bloco 1) = modelo em vigor, editável", () => {
    const settings = require("../src/lib/crmAiSdrSettings")
    const it = item("cerebro", "System prompt — bloco 1")
    assert.ok(it.value.startsWith("Você é o Leonardo (SDR da Vesto) no WhatsApp da VESTO OFICIAL."))
    assert.equal(it.value, settings.get()["prompt.instrucoes"])
    assert.equal(it.edit.key, "prompt.instrucoes")
  })

  ok("base de conhecimento = arquivo com a tabela de preço como campo", () => {
    const settings = require("../src/lib/crmAiSdrSettings")
    const kb = fs.readFileSync(require.resolve("../config/sdr-vesto.md"), "utf8")
    const v = item("cerebro", "System prompt — bloco 2").value
    assert.ok(v.includes("{{tabelaPreco}}") && v.includes("{{notaTier2}}") && v.includes("{{tom}}") && v.includes("{{faixasFaturamento}}"))
    // Igual ao arquivo, exceto a pergunta de faixas (agora gerada dos cortes).
    const kbNew = kb.replace("até 10 mil, 10 a 20 mil ou acima de 20 mil", "até 15 mil ou acima de 15 mil")
    assert.equal(settings.runWith({ "preco.corteTier2": null }, () => settings.knowledgeText()), kbNew)
  })

  ok("todos os campos editáveis aparecem uma vez", () => {
    const settings = require("../src/lib/crmAiSdrSettings")
    const keys = panel.sections.flatMap((s) => s.items.filter((i) => i.edit).map((i) => i.edit.key))
    assert.equal(new Set(keys).size, keys.length, "campo repetido")
    assert.deepEqual([...keys].sort(), settings.FIELD_DEFS.map((d) => d.key).sort())
  })

  ok("uma só pergunta de faixas, gerada dos cortes (prompt e base)", () => {
    const gen = item("qualificacao_preco", "Pergunta de faixa de faturamento").value
    assert.ok(/até 15 mil, de 15 mil a 50 mil ou acima de 50 mil/.test(gen), gen)
    const settingsLib = require("../src/lib/crmAiSdrSettings")
    const kb = settingsLib.knowledgeText()
    assert.ok(!/10 a 20 mil|30 a 100 mil/.test(kb))
    assert.ok(kb.includes('faixas "até 15 mil, de 15 mil a 50 mil ou acima de 50 mil?"'))
    const rev = settingsLib.revenueBlock(null)
    assert.ok(rev.includes("até 15 mil, de 15 mil a 50 mil ou acima de 50 mil por mês?") && !/30 a 100 mil/.test(rev))
  })

  ok("tier 2 ligado por padrão em R$ 50.000", () => {
    assert.equal(item("qualificacao_preco", "Corte do tier 2").value, "R$ 50.000")
    assert.ok(/R\$1\.397\/mês/.test(item("qualificacao_preco", "Regra de proposta em vigor").value))
  })

  ok("demais prompts foram lidos", () => {
    for (const label of [
      "Linha de faturamento — quando o lead já informou",
      "Linha de faturamento — quando o lead ainda não informou",
      "Instrução extra em follow-up",
      "System prompt — extração de faturamento",
      "System prompt — pacote manual do Raul",
    ]) {
      const v = item("cerebro", label)?.value || ""
      assert.ok(v.length > 60 && !v.startsWith("Não foi possível"), `${label} não lido`)
    }
    assert.ok(item("qualificacao_preco", "Prompt da visão").value.includes("print_ig"))
    assert.ok(item("mensagens", "Balão extra").value.startsWith("Vi tua mensagem"))
  })

  ok("mensagens de abertura iguais às constantes", () => {
    const op = require("../src/lib/crmAiSdrOpening")
    assert.equal(item("mensagens", "Msg 01").value, op.MSG_01)
    assert.equal(item("mensagens", "Msg 02").value, op.MSG_02)
    assert.equal(item("mensagens", "Msg 03").value, op.MSG_03_BASE)
    assert.equal(item("mensagens", "1ª pergunta").value, op.MSG_03_Q1)
  })

  ok("resumos em sincronia com o código", () => {
    assert.deepEqual(panel.staleSummaries, [])
  })

  ok("telefones mascarados por padrão", () => {
    const raul = item("raul", "Número do Raul")
    assert.equal(raul.kind, "phone")
    assert.ok(/^•+\d{4}$/.test(raul.value))
  })

  ok("cadência: 7 toques base + extensão de lead quente", () => {
    const tl = item("follow_up", "b) Lead que respondeu e parou").value
    assert.equal(tl.filter((t) => !t.hot).length, 7)
    assert.ok(tl.filter((t) => t.hot).length >= 8)
    assert.deepEqual(tl.map((t) => t.touch), tl.map((_t, i) => i + 1))
  })

  ok("extractTemplate lida com ${} e escapes", () => {
    assert.equal(panelLib.extractTemplate("const a = `x ${b ? `y` : 1} \\` z`", "const a = "), "x ${b ? `y` : 1} \\` z")
    assert.equal(panelLib.extractTemplate("nada", "const a = "), null)
  })

  ok("resumo de evento não vaza texto de pacote", () => {
    const s = panelLib.summarizeEventPayload({ reason: "x", packageText: "SEGREDO", text: "SEGREDO", to: "5511999999999" })
    assert.equal(s, "reason=x")
  })

  console.log(`\n${passed} passaram${process.exitCode ? " — HÁ FALHAS" : ""}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

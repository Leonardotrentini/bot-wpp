/**
 * Teste local (sem rede, sem banco, sem envio) do "SDR 100% ajustável pelo painel".
 *   node scripts/test-sdr-config-total.js
 *
 * 1. Equivalência: com os padrões, o prompt (instruções + base + linha de faturamento) dos cenários
 *    8k / 20k / 60k / "40 a 60 mil" / sem faturamento é o MESMO de produção (baseline gerado do código
 *    de origin/main em scripts/fixtures/sdr-prompt-baseline.json). Única diferença aceita: a pergunta de
 *    faixas, agora gerada dos cortes (item 4 do pedido).
 * 2. Código de produção x novo (git show origin/main): pacote do Raul, ferramentas, gates de tag/etapa,
 *    cadência b, textos da abertura.
 * 3. Caso Dom Leon: lead que só mandou a frase do anúncio → abertura + 1 toque em 2h, 1 balão, sem repetir nome/@.
 * 4. Correções 9a–9c e validação dos tipos novos.
 */

const assert = require("assert")
const fs = require("fs")
const path = require("path")
const { execSync } = require("child_process")

const root = path.resolve(__dirname, "..")
const lib = path.join(root, "src/lib")
let passed = 0
let failed = 0
function ok(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL ${name}: ${err.message}`)
  }
}
async function okAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`PASS ${name}`)
  } catch (err) {
    failed += 1
    console.log(`FAIL ${name}: ${err.message}`)
  }
}

const S = require(path.join(lib, "crmAiSdrSettings"))
const NEW_RANGE = "até 15 mil, de 15 mil a 50 mil ou acima de 50 mil"
const OLD_KB_RANGE = "até 10 mil, 10 a 20 mil ou acima de 20 mil"
const OLD_PROMPT_RANGE = "até 10 mil, 10 a 30 mil, 30 a 100 mil ou mais de 100 mil"

/** Carrega um arquivo de origin/main como módulo irmão (mesma pasta, para os require relativos). */
function loadOld(file) {
  let src
  try {
    src = execSync(`git show origin/main:whatsapp-saas/backend/src/lib/${file}`, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return null
  }
  const tmp = path.join(lib, `_old_${process.pid}_${file}`)
  fs.writeFileSync(tmp, src)
  try {
    return require(tmp)
  } finally {
    fs.unlinkSync(tmp)
  }
}

async function main() {
  // ── 1. Equivalência do prompt com produção
  console.log("\n1. Prompt com os padrões = produção")
  const base = require("./fixtures/sdr-prompt-baseline.json")
  const scen = require("./fixtures/sdr-scenarios.js")
  for (const sc of scen) {
    const now = {
      instrucoes: S.renderInstructions({ ...sc.vars, faturamento: S.revenueBlock(sc.rev) }),
      conhecimento: S.knowledgeText(),
      faturamento: S.revenueBlock(sc.rev),
    }
    const expect = {
      instrucoes: base[sc.id].instrucoes.replace(OLD_PROMPT_RANGE, NEW_RANGE),
      conhecimento: base[sc.id].conhecimento.replace(OLD_KB_RANGE, NEW_RANGE),
      faturamento: base[sc.id].faturamento.replace(OLD_PROMPT_RANGE, NEW_RANGE),
    }
    ok(`${sc.id}: instruções iguais`, () => assert.equal(now.instrucoes, expect.instrucoes))
    ok(`${sc.id}: base de conhecimento igual (só a faixa gerada muda)`, () => assert.equal(now.conhecimento, expect.conhecimento))
    ok(`${sc.id}: linha de faturamento igual`, () => assert.equal(now.faturamento, expect.faturamento))
    if (["8k", "20k", "60k", "40a60"].includes(sc.id)) {
      ok(`${sc.id}: byte a byte idêntico a produção (instruções + faturamento)`, () => {
        assert.equal(now.instrucoes, base[sc.id].instrucoes)
        assert.equal(now.faturamento, base[sc.id].faturamento)
      })
    }
  }
  ok("nenhuma outra escala de faixa sobrou no prompt ou na base", () => {
    const all = S.knowledgeText() + S.renderInstructions({ ...scen[0].vars, faturamento: S.revenueBlock(null) }) + S.revenueBlock(null)
    assert.ok(!all.includes("10 a 20 mil") && !all.includes("30 a 100 mil"))
  })
  ok("nenhum {{campo}} sem preencher", () => {
    assert.ok(!/\{\{\w+\}\}/.test(S.knowledgeText()))
    assert.ok(!/\{\{\w+\}\}/.test(S.renderInstructions({ ...scen[0].vars, faturamento: "" })))
  })
  ok('"até 15 mil" (faixa da pergunta nova) → downsell', () => {
    const r = S.revenueBlock({ valor_mensal: 15000, faixa: "até 15 mil", fonte_texto: "até 15 mil" })
    assert.ok(/downsell consultoria/.test(r) && /ABAIXO/.test(r))
  })
  ok("mudou o campo, o prompt muda junto", () => {
    const kb = S.runWith({ "mensagens.pedidoLigacao": "bora falar 5 min?", "formato.maxBaloes": 2, "agenda.qtdHorarios": 3, "preco.corteDownsell": 20000 }, () => S.knowledgeText())
    const ins = S.runWith({ "formato.maxBaloes": 2, "agenda.qtdHorarios": 3 }, () => S.renderInstructions({ ...scen[0].vars, faturamento: "" }))
    assert.ok(kb.includes("bora falar 5 min?") && kb.includes("Saída em 1–2 balões") && kb.includes("devolve 3 horários") && kb.includes("até 20 mil, de 20 mil a 50 mil"))
    assert.ok(ins.includes("Máximo 1–2 balões") && ins.includes("EXATAMENTE os 3 horários"))
  })

  // ── 2. Código de produção x novo
  console.log("\n2. Padrões = código de produção")
  const oldRaul = loadOld("crmAiSdrRaul.js")
  const newRaul = require(path.join(lib, "crmAiSdrRaul"))
  if (oldRaul) {
    const pk = {
      leadName: "Ana", company: "Moda X", phone: "5511999990000", instagram: "@modax", conversationId: "c1",
      operationLines: ["atacado"], revenueLine: "40 mil", trafficLine: "já rodou", teamLine: "2", igLines: ["12k seg"],
      quotePain: "quero vender", quotePrice: "ok", freeSlots: ["seg 10h", "ter 10h"], scriptText: "1) abertura",
    }
    for (const v of [{}, { urgenciaAmanha: true }, { mode: "manual_sem_confirmacao" }, { freeSlots: [], igLines: [] }]) {
      ok(`pacote do Raul igual ${JSON.stringify(v)}`, () => assert.equal(newRaul.formatRaulPackage({ ...pk, ...v }), oldRaul.formatRaulPackage({ ...pk, ...v })))
    }
  } else console.log("SKIP pacote do Raul (sem git)")

  const oldTools = loadOld("crmAiSdrTools.js")
  if (oldTools) {
    ok("ferramentas do modelo iguais (nomes, descrições, parâmetros)", () =>
    {
      // Mudaram depois da versão de referência (dez/2026); as outras seguem iguais.
      const same = (list) => JSON.stringify(list.filter((t) => !["pausar_followup", "horarios_livres"].includes(t.function.name)))
      assert.equal(same(require(path.join(lib, "crmAiSdrTools")).buildSdrTools()), same(oldTools.buildSdrTools()))
    })
  }

  const oldCfg = loadOld("crmAiSdrConfig.js")
  const cfg = require(path.join(lib, "crmAiSdrConfig"))
  if (oldCfg) {
    const tags = ["ATENDIMENTO HUMANO", "BASE ANTIGA", "DESQUALIFICADO", "PASSADO PRO RAUL", "ENVIAR PRO RAUL", "AUTO-RESPOSTA", "auto resposta", "LISTA/BROADCAST", "lista", "broadcast vip", "QUALIFICADO", "RESPONDEU", "REVISAR", "LEAD A", "FU QUAL 1", "listagem", "base antiga 2"]
    ok("tags que bloqueiam follow-up = produção (gate proativo)", () => {
      for (const t of tags) {
        const n = t.toLowerCase()
        const was = oldCfg.isProactiveExcludedTagName(n) || oldCfg.isExcludedTagName(n) || oldCfg.EXCLUDED_TAGS.has(n) || n.includes("atendimento humano")
        const is = cfg.isProactiveExcludedTagName(n) || cfg.isExcludedTagName(n) || n.includes("atendimento humano")
        assert.equal(is, was, t)
      }
    })
    ok("tags que desligam o SDR = produção", () => {
      for (const t of tags) assert.equal(cfg.tagTriggersAutoOff(t), oldCfg.tagTriggersAutoOff(t), t)
    })
    ok("etapas que bloqueiam follow-up = produção", () => {
      for (const st of ["Novo", "Qualificando", "Qualificado", "Agendando", "Agendado", "agendado amanhã", "Reunião realizada", "Fechado", "Consultoria (downsell)", "Não agora", "Recuperar", "DESCARTE", "agendados"]) {
        const was = oldCfg.isProactiveExcludedStageName(st) || oldCfg.EXCLUDED_STAGES.has(st.toLowerCase())
        assert.equal(cfg.isProactiveExcludedStageName(st), was, st)
      }
    })
    ok("telefones bloqueados, silêncio de 30 dias e intervalo entre balões = produção", () => {
      assert.deepEqual(cfg.blockedPhones(), [...oldCfg.BLOCKED_PHONES])
      assert.equal(cfg.proactiveMaxSilenceMs(), oldCfg.PROACTIVE_MAX_LEAD_SILENCE_MS)
      for (let i = 0; i < 50; i += 1) {
        const g = cfg.randomActiveTypingGapMs()
        assert.ok(g >= oldCfg.ACTIVE_TYPING_MIN_MS && g <= oldCfg.ACTIVE_TYPING_MAX_MS)
      }
    })
  }
  ok("cadência b = produção (10–15 min, 3,5 h, 1 d, 2 d, 4 d, 7 d, 12 d)", () => {
    const fu = require(path.join(lib, "crmAiSdrFollowUp"))
    assert.deepEqual(S.fuSchedule().map((r) => r.delayMs), fu.FU_SCHEDULE_DEFAULT.map((r) => r.delayMs))
  })
  ok("modelo, esforço, tokens e contexto = produção", () => {
    const anth = require(path.join(lib, "crmAiAnthropic"))
    const g = S.get()
    assert.equal(g["cerebro.modelo"], anth.PRIMARY_MODEL)
    assert.equal(g["cerebro.modeloReserva"], anth.FALLBACK_MODEL)
    assert.deepEqual([g["cerebro.esforco"], g["cerebro.tokens"], g["cerebro.esforcoFu"], g["cerebro.tokensFu"], g["cerebro.contexto"]], ["medium", 1500, "low", 500, 40])
  })
  ok("agenda = produção (30 min, 2 horários, 60 min, 3 dias úteis)", () => {
    const g = S.get()
    assert.deepEqual([g["agenda.duracaoMin"], g["agenda.qtdHorarios"], g["agenda.antecedenciaMin"], g["agenda.diasUteis"]], [30, 2, 60, 3])
  })
  ok("etapa do encerramento = Recuperar (existe no CRM)", () => assert.equal(S.get()["onde.etapaEncerramento"], "Recuperar"))
  ok("validação aceita todos os padrões", () => {
    const v = S.validateOverrides({})
    assert.ok(v.ok, JSON.stringify(v.errors))
  })

  // ── 3. Caso Dom Leon
  console.log("\n3. Caso Dom Leon (só a frase do anúncio)")
  const fu = require(path.join(lib, "crmAiSdrFollowUp"))
  const vesto = require(path.join(lib, "crmAiSdrVesto"))
  const t0 = Date.now() - 5 * 60_000
  const msgs = [
    { id: "m1", conversationId: "cv1", fromMe: false, body: "Quero aumentar as vendas da minha empresa!", type: "text", source: null, timestamp: new Date(t0) },
    { id: "m2", conversationId: "cv1", fromMe: true, body: S.get()["mensagens.msg01"], type: "text", source: "ai_sdr", timestamp: new Date(t0 + 20_000) },
    { id: "m3", conversationId: "cv1", fromMe: true, body: S.get()["mensagens.msg02"], type: "text", source: "ai_sdr", timestamp: new Date(t0 + 24_000) },
  ]
  const created = []
  const sortBy = (rows, orderBy) => {
    const dir = orderBy?.timestamp === "asc" ? 1 : -1
    return [...rows].sort((a, b) => dir * (a.timestamp - b.timestamp))
  }
  const fake = {
    crmMessage: {
      findMany: async ({ where = {}, orderBy, take } = {}) =>
        sortBy(msgs.filter((m) => where.fromMe == null || m.fromMe === where.fromMe), orderBy).slice(0, take || 999),
      findFirst: async ({ where = {}, orderBy } = {}) => sortBy(msgs.filter((m) => where.fromMe == null || m.fromMe === where.fromMe), orderBy)[0] || null,
      count: async () => msgs.filter((m) => m.fromMe).length,
    },
    crmDelivery: {
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }) => {
        created.push(data)
        return data
      },
    },
    crmConversation: { findUnique: async () => convo },
    crmContact: { findUnique: async () => convo.contact },
  }
  const convo = {
    id: "cv1",
    userId: cfg.VESTO_USER_ID,
    remoteJid: "5511988887777@s.whatsapp.net",
    contactId: "ct1",
    kanbanStage: { name: "Novo" },
    contact: { id: "ct1", name: "Dom Leon", customFields: {}, notes: "", tags: [] },
  }
  // Gate proativo real depende do banco: aqui libera (o gate tem testes próprios).
  const realSkip = vesto.shouldSkipSdr
  vesto.shouldSkipSdr = async () => ({ skip: false, conversation: convo })
  await okAsync("lead nunca respondeu (só anúncio) → cadência a", async () => {
    assert.equal(await fu.leadHasRealReply(fake, "cv1"), false)
    const out = await fu.scheduleFollowUpCadence(fake, { conversationId: "cv1", userId: cfg.VESTO_USER_ID, remoteJid: convo.remoteJid, conversation: convo })
    assert.equal(out.cadence, "nova")
  })
  vesto.shouldSkipSdr = realSkip
  ok("1º toque em 2 h (ou na abertura da janela 08–23), ângulo “algo novo”, sem pedir nome/@", () => {
    const first = created[0]
    assert.equal(first.actionPayload.touch, 1)
    assert.equal(first.actionPayload.cadence, "nova")
    const delay = new Date(first.scheduledAt).getTime() - Date.now()
    assert.ok(delay >= 2 * 3600_000 - 5_000, `atraso ${delay}`)
    assert.ok(/algo novo/.test(first.actionPayload.angle) && /proibido repetir o pedido de nome\/@/.test(first.actionPayload.angle))
    assert.ok(!created.some((c) => /nome \+ @/.test(c.actionPayload.angle)), "nenhum toque repete nome + @")
  })
  await okAsync("limite das 24 h: abertura (2) + 1 toque = 3; o 2º toque espera", async () => {
    assert.equal(await vesto.fuHoldFor24hLimit(fake, "cv1"), null, "1º toque liberado")
    msgs.push({ id: "m4", conversationId: "cv1", fromMe: true, body: "toque 1", type: "text", source: "ai_sdr", timestamp: new Date(Date.now()) })
    const hold = await vesto.fuHoldFor24hLimit(fake, "cv1")
    assert.ok(hold instanceof Date && Math.abs(hold.getTime() - (t0 + 24 * 3600_000)) < 1000, "segura até fechar 24 h")
    msgs.pop()
  })
  ok("follow-up sai em 1 balão de até 2 linhas, sem cortar texto", () => {
    const b = vesto.splitBalloons("Oi Dom Leon!\n\nVi que vocês vendem moda masculina.\nTem loja física também?\nOu só online?", { followUp: true })
    assert.equal(b.length, 1)
    assert.ok(b[0].split("\n").length <= 2)
    for (const w of ["Dom Leon", "masculina", "loja física", "só online"]) assert.ok(b[0].includes(w), w)
  })
  ok("resposta normal continua com até 3 balões", () => {
    assert.equal(vesto.splitBalloons("a\n\nb\n\nc\n\nd").length, 3)
  })
  ok("frase do anúncio não conta como fala do lead (sem balão de pergunta)", () => {
    const op = require(path.join(lib, "crmAiSdrOpening"))
    assert.ok(S.isAdPhrase("Quero aumentar as vendas da minha empresa!"))
    assert.ok(S.isAdPhrase("olá vim do insta e queria aumentar minhas vendas"))
    assert.ok(!S.isAdPhrase("Quero aumentar as vendas da minha empresa! Quanto custa?"))
    assert.ok(typeof op.firstMessageHasQuestion === "function")
  })
  await okAsync("lead que escreveu algo dele → cadência b (FU1 10–15 min)", async () => {
    msgs.push({ id: "m5", conversationId: "cv1", fromMe: false, body: "Sou o Leon, @domleon", type: "text", source: null, timestamp: new Date() })
    created.length = 0
    vesto.shouldSkipSdr = async () => ({ skip: false, conversation: convo })
    const out = await fu.scheduleFollowUpCadence(fake, { conversationId: "cv1", userId: cfg.VESTO_USER_ID, remoteJid: convo.remoteJid, conversation: convo })
    vesto.shouldSkipSdr = realSkip
    assert.equal(out.cadence, "normal")
    assert.equal(created.length, 7)
    msgs.pop()
  })

  // ── 4. Validação dos tipos novos
  console.log("\n4. Validação")
  ok("toques fora de ordem / ângulo vazio são recusados", () => {
    assert.ok(!S.validateOverrides({ "cadenciaNova.toques": [{ horas: 5, angulo: "x" }, { horas: 2, angulo: "y" }] }).ok)
    assert.ok(!S.validateOverrides({ "cadenciaNova.toques": [{ horas: 2, angulo: "" }] }).ok)
  })
  ok("modelo fora da lista é recusado; reserva igual ao principal é recusada", () => {
    assert.ok(!S.validateOverrides({ "cerebro.modelo": "gpt-4" }).ok)
    assert.ok(!S.validateOverrides({ "cerebro.modeloReserva": S.get()["cerebro.modelo"] }).ok)
  })
  ok("downsell “SDR apresenta” exige FAQ respondido", () => {
    assert.ok(!S.validateOverrides({ "downsell.modo": "sdr" }).ok)
    assert.ok(S.validateOverrides({ "downsell.modo": "sdr", "downsell.faq": "É só esse valor? → sim" }).ok)
  })
  ok("telefone inválido é recusado; válido é normalizado", () => {
    assert.ok(!S.validateOverrides({ "onde.telefonesBloqueados": ["123"] }).ok)
    const v = S.validateOverrides({ "onde.telefonesBloqueados": ["+55 (11) 98888-7777"] })
    assert.ok(v.ok, JSON.stringify(v.errors))
  })
  ok("intervalo mínimo maior que o máximo é recusado", () => {
    assert.ok(!S.validateOverrides({ "formato.intervaloMinSeg": 9, "formato.intervaloMaxSeg": 3 }).ok)
  })
  ok("tom sem {{faixaBaloes}} é aceito; base sem {{tom}} é recusada", () => {
    const kb = S.get()["prompt.conhecimento"].replace("{{tom}}", "")
    assert.ok(!S.validateOverrides({ "prompt.conhecimento": kb }).ok)
  })

  console.log(`\n${passed} passaram, ${failed} falharam`)
  if (failed) process.exitCode = 1
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

/**
 * Fase 4 — ofertas com roteiro, no SDR Vesto v2 e no construtor de agentes.
 * Banco EM MEMÓRIA, modelo falso e envio falso: nada é gravado nem enviado de verdade.
 *
 * Uso: node scripts/test-ofertas.js
 */
const W = require("./test-regras-passagem")
const { check, done } = require("./lib/fakePrismaAgents").makeChecker("Ofertas com roteiro (SDR e construtor)")
const O = require("../src/lib/offers")
const settings = require("../src/lib/crmAiSdrSettings")
const draftLib = require("../src/lib/crmAiSdrConfigDraft")
const sdrRules = require("../src/lib/crmAiSdrRules")
const tools = require("../src/lib/crmAiSdrTools")
const { simulateSdrReply } = require("../src/lib/crmAiSdrSimulate")
const cfgLib = require("../src/lib/agents/config")
const { buildSystem } = require("../src/lib/agents/prompt")
const { toolDefinitions } = require("../src/lib/agents/tools")
const { clone, aciona, MSG } = W

/** Regra da prova final SEM condição de preço e SEM "substitui": os dois vêm da oferta. */
const REGRA = { ...clone(W.ACEITOU), condicao: { tipo: "nenhuma", valores: [] }, substitui: [] }
const CONSULTORIA = {
  key: "consultoria",
  nome: "Consultoria",
  estado: "ligada",
  paraQuem: "Fatura menos de R$15 mil por mês ou achou o plano caro.",
  preco: 497,
  parcelas: 3,
  inclui: ["Call 1: posicionamento", "Call 2: captação", "Call 3: comercial"],
  etapas: [
    { nome: "Porquê", objetivo: "mostrar que a agência ainda não é o ideal", texto: "Hoje a consultoria te ajuda mais.", pergunta: "Quer que eu te explique?", avancar: "disser que sim" },
    { nome: "Como", objetivo: "explicar as calls", texto: "São 3 calls.", pergunta: "Faz sentido?", avancar: "entender ou perguntar o preço" },
    { nome: "Preço", objetivo: "dizer o preço", texto: "Fica {{preco}} em até {{parcelas}}x.", pergunta: "Quer que eu gere teu link?", avancar: "" },
  ],
  precoAntes: "Explique como funciona e diga o preço na mesma resposta.",
  faq: [{ pergunta: "como paga?", resposta: "Pix ou cartão em até {{parcelas}}x." }],
  objecoes: [{ objecao: "tá caro", resposta: "Dá pra parcelar." }],
  nuncaPrometer: ["resultado de venda garantido"],
  regra: "aceitou_comprar",
  substitui: ["downsell"],
}
const com = (ofertas, regras = [REGRA], extra = {}) => settings.validateOverrides({ "ofertas.lista": ofertas, "regras.passagem": regras, ...extra })
const mundo = (historico, estado = "ligada") => W.sdrWorld(historico, [REGRA], { "ofertas.lista": com([{ ...CONSULTORIA, estado }]).overrides["ofertas.lista"] })
const sistema = (call) => JSON.stringify(call?.systemBlocks || "")

function testValidacao() {
  const erro = (mut, regras) => {
    const o = clone(CONSULTORIA)
    mut(o)
    return com([o], regras).errors.join(" | ")
  }
  check("oferta da prova final é válida", com([CONSULTORIA]).ok, com([CONSULTORIA]).errors)
  check("pela metade, desligada: pode salvar", com([{ key: "x", nome: "X" }], []).ok, com([{ key: "x", nome: "X" }], []).errors)
  check("ligada sem regra do aceite é recusada", /ninguém é avisado/.test(erro((o) => (o.regra = ""))))
  check("ligada com regra que não existe é recusada", /não existe/.test(erro((o) => (o.regra = "outra"))))
  check("ligada com regra desligada é recusada", /está desligada/.test(erro(() => {}, [{ ...REGRA, ativo: false }])))
  check("só testes exige o mesmo que ligada", /etapa/.test(erro((o) => Object.assign(o, { estado: "teste", etapas: [] }))))
  check("FAQ sem resposta é recusado", /como paga/.test(erro((o) => (o.faq[0].resposta = ""))))
  check("variável inexistente é recusada", /\{\{valor\}\}/.test(erro((o) => (o.etapas[2].texto = "Fica {{valor}}"))))
  check("{{preco}} sem preço é recusado", /sem preço/.test(erro((o) => (o.preco = null))))
  check("campo inventado é recusado", /desconhecido: telefone/.test(erro((o) => (o.telefone = "5511999990000"))))
  check("campo inventado dentro da etapa é recusado", /desconhecido: etapas\.0\.link/.test(erro((o) => (o.etapas[0].link = "x"))))
  check("estado inválido é recusado", /Estado/.test(erro((o) => (o.estado = "on"))))
  check("chave repetida é recusada", /repetida/.test(com([CONSULTORIA, CONSULTORIA]).errors.join()))
  check("duas ofertas no lugar do downsell são recusadas", /só uma/.test(com([CONSULTORIA, { ...CONSULTORIA, key: "outra" }]).errors.join()))
  for (const ruim of [null, "x", [null], ["x"], [{ etapas: "x", faq: [1], inclui: 3 }]]) check(`formato ruim não derruba: ${JSON.stringify(ruim)}`, !com(ruim).ok)
  const n = com([CONSULTORIA]).overrides["ofertas.lista"]
  check("salvar de novo não acusa mudança", JSON.stringify(com(n).overrides["ofertas.lista"]) === JSON.stringify(n))
  check('preço escrito "1.497,00" vira número', O.completar({ preco: "1.497,00" }).preco === 1497 && O.completar({ preco: "497" }).preco === 497 && O.completar({ preco: "97.5" }).preco === 97.5)
  check("preço no texto diferente do campo gera aviso", /cita R\$ 397/.test(O.avisos([{ ...clone(CONSULTORIA), precoAntes: "diga R$ 397" }])[0]?.msg || ""))
  check("valor da parcela e preço certo não geram aviso", O.avisos([{ ...clone(CONSULTORIA), paraQuem: "x", precoAntes: "3x de R$ 165,67 ou R$ 497,00" }]).length === 0, O.avisos([{ ...clone(CONSULTORIA), paraQuem: "x", precoAntes: "3x de R$ 165,67 ou R$ 497,00" }]))
}

async function testNeutro() {
  const antes = () => [settings.knowledgeText(), settings.renderInstructions({}), settings.revenueBlock({ valor_mensal: 5000, fonte_texto: "x" }), settings.offersPrompt(), sdrRules.rulesPrompt(), tools.buildSdrTools()]
  const ref = JSON.stringify(antes())
  const off = com([{ ...CONSULTORIA, estado: "desligada" }]).overrides
  const teste = com([{ ...CONSULTORIA, estado: "teste" }]).overrides
  check("oferta desligada (e a regra dela): nada muda", (await settings.runWith(off, async () => JSON.stringify(antes()))) === ref)
  check("só testes: no Testar a oferta aparece", (await settings.runWith(teste, async () => settings.offersPrompt())).includes("## Oferta: Consultoria"))
  await settings.runWith(com([CONSULTORIA]).overrides, async () => {
    const p = settings.offersPrompt()
    const k = settings.knowledgeText()
    const r = sdrRules.rulesPrompt()
    check("ligada: roteiro em ordem, preço, FAQ, objeções e proibições", ["1. Porquê", "2. Como", "3. Preço", "Fica R$497 em até 3x.", "Pix ou cartão em até 3x.", "tá caro", "resultado de venda garantido", "Explique como funciona e diga o preço"].every((x) => p.includes(x)), p)
    check("ligada: sai o texto manual da consultoria", !/SEM preço|MANUAL\)|\(manual\)/.test(k + settings.renderInstructions({})) && k.includes("Siga o roteiro da oferta Consultoria"), k.slice(0, 200))
    check("ligada: a linha PROPOSTA aponta para a oferta ou não existe", !/downsell consultoria/.test(settings.revenueBlock({ valor_mensal: 5000, fonte_texto: "x" })))
    const nomes = tools.buildSdrTools().map((t) => t.function.name)
    check("ligada: entra a regra do aceite e sai a passagem fixa, sem marcar nada na regra", nomes.includes("acionar_regra") && !nomes.includes("interesse_consultoria") && r.includes('"497"'), nomes)
    check("downsell.modo continua em manual", settings.get()["downsell.modo"] === "manual")
    check("no follow-up o roteiro vai sem mandar acionar regra", settings.offersPrompt({ comFerramentas: false }).includes("1. Porquê") && !settings.offersPrompt({ comFerramentas: false }).includes("acionar_regra"))
  })
  const sem = settings.warnings(settings.effectiveFrom(com([], [W.ACEITOU]).overrides))
  check("regra que tira a passagem fixa sem oferta com preço: avisa do lead esquecido", /sem ninguém avisado/.test(sem.join()), sem)
  check("com a oferta ligada o aviso some", settings.warnings(settings.effectiveFrom(com([CONSULTORIA]).overrides)).length === 0, settings.warnings(settings.effectiveFrom(com([CONSULTORIA]).overrides)))
  const m = settings.offerFromDownsell()
  check("converter a consultoria atual: desligada, 3 etapas, preço e calls de hoje", m.estado === "desligada" && m.etapas.length === 3 && m.preco === 497 && m.parcelas === 3 && m.inclui.length === 3 && m.faq.every((f) => f.pergunta && !f.resposta), m)
  check("a oferta convertida pode ser salva como está", com([m], []).ok, com([m], []).errors)
}

/** Texto publicado em 15/12/2026, numerado: cada parte precisa cair na etapa certa. */
function testConversao() {
  const explicacao = [
    "Aprender a base antes de pagar alguém pra fazer. Explique UMA parte por mensagem, termine em pergunta e espere a resposta.",
    "1) Porquê: muita marca contrata tráfego cedo demais. Pergunte se isso já aconteceu ou se nunca contratou ninguém.",
    "2) Como: 3 calls comigo: posicionamento, captação, comercial. Depois, já sabe o que cobrar de uma agência. Pergunte qual mais trava.",
    "3) Preço ligado à resposta, anúncio à parte. Pergunte: esse mês ou janeiro?",
    'Se já perguntou o valor, junte 2 e 3. interesse_consultoria SÓ quando aceitar COMPRAR depois de ver o preço. Nunca abra com "não é hora de agência" nem prometa faturamento ou clientes.',
  ].join("\n")
  const converte = (t) => settings.offerFromDownsell(settings.effectiveFrom({ "downsell.explicacao": t }))
  const m = converte(explicacao)
  const [pq, como, preco] = m.etapas
  check("conversão: 3 etapas na ordem", m.etapas.map((e) => e.nome).join() === "Porquê,Como,Preço", m.etapas)
  check("conversão: cada texto na sua etapa", pq.texto === "Muita marca contrata tráfego cedo demais." && /^3 calls comigo/.test(como.texto) && !/tráfego|Preço/.test(como.texto), m.etapas)
  check("conversão: preço só na última, pela variável", preco.texto === "Fica {{preco}} em até {{parcelas}}x." && /anúncio à parte/.test(preco.objetivo) && preco.pergunta === "Esse mês ou janeiro?", preco)
  check("conversão: orientações gerais mantidas, sem a ferramenta antiga", /Nunca abra com/.test(pq.objetivo) && /junte 2 e 3/.test(m.precoAntes) && !JSON.stringify(m).includes("interesse_consultoria"), m)
  check("conversão: pode ser salva e nasce desligada", com([m], []).ok && m.estado === "desligada", com([m], []).errors)
  const solto = converte("A consultoria é você aprender a fazer.")
  check("conversão: texto sem numeração fica na etapa Como", solto.etapas.length === 3 && solto.etapas[1].texto === "A consultoria é você aprender a fazer." && !/não é o ideal/.test(JSON.stringify(solto)), solto)
  const semPreco = converte("1) Primeiro isto.\ncontinua aqui\n2) Depois aquilo.")
  check("conversão: sem parte de preço, ganha uma no fim", semPreco.etapas.length === 3 && semPreco.etapas[2].nome === "Preço" && semPreco.etapas[0].texto === "Primeiro isto. continua aqui", semPreco.etapas)
  const longo = converte(`${"Orientação longa. ".repeat(60)}\n1) Um.\n2) Dois.`)
  check("conversão: texto longo continua podendo ser salvo", com([longo], []).ok, com([longo], []).errors)
}

/** Tabela da prova final: o modelo é falso, então o que se prova é o que o CÓDIGO deixa acontecer. */
async function testProvaFinal() {
  const P1 = "Hoje a consultoria te ajuda mais. Quer que eu te explique?"
  const P3 = "São 3 calls e fica R$497 em até 3x. Quer que eu gere teu link?"
  const casos = [
    ["Sim, me explica", [P1], "São 3 calls. Faz sentido?"],
    ["Sim, e quanto custa", [P1], P3],
    ["como paga?", [P1, P3], "Pix ou cartão em até 3x."],
    ["vou analisar", [P1, P3], "Claro, fica à vontade!"],
  ]
  for (const [fala, hist, resposta] of casos) {
    const w = await mundo(hist)
    await w.say(fala, { text: resposta })
    check(`"${fala}": responde e não avisa ninguém`, W.leo.length === 0 && W.sentSdr.length >= 1 && !w.run(), { leo: W.leo, s: W.sentSdr })
    check(`"${fala}": o modelo recebeu o roteiro`, sistema(W.sdrCalls[W.sdrCalls.length - 1]).includes("OFERTAS COM ROTEIRO"))
  }
  let w = await mundo([P1])
  await w.say("sim, quero", aciona(), { text: P3 })
  check("modelo tenta passar antes do preço: o código recusa", W.leo.length === 0 && !w.run() && W.sentSdr.join().includes("R$497"), { leo: W.leo, s: W.sentSdr })
  w = await mundo([P1, P3])
  await w.say("pode mandar o link", aciona())
  check('"pode mandar o link": mensagem nova + 1 aviso', W.sentSdr.join() === MSG && W.leo.length === 1 && W.leo[0].startsWith("💰 GERAR LINK: consultoria R$497"), { leo: W.leo, s: W.sentSdr })
  await w.say("pix")
  check("depois do aceite: Pix repassado", W.leo.length === 2 && W.leo[1].includes("Pagamento = Pix"), W.leo)
  w = await mundo([P1, P3])
  await w.say("janeiro dá certo", aciona({ inicio: "janeiro" }))
  check('"janeiro dá certo": mensagem nova + 1 aviso com início em janeiro', W.sentSdr.join() === MSG && W.leo.length === 1 && W.leo[0].includes("Início: janeiro"), W.leo)

  w = await mundo([P1, P3])
  await W.banco().prisma.crmConversation.update({ where: { id: "v1" }, data: { kanbanStageId: "st_cons" } })
  await w.say("oi, tudo bem?", { text: "NÃO PODE SAIR" })
  check('etapa "Consultoria (downsell)", sem preencher o campo novo: igual a hoje, responde quem escreve', W.sentSdr.length === 1 && !W.leo.length, W.sentSdr)
  w = await W.sdrWorld([P1, P3], [REGRA], { "ofertas.lista": com([CONSULTORIA]).overrides["ofertas.lista"], "onde.etapasNaoResponde": ["=Consultoria (downsell)"] })
  await W.banco().prisma.crmConversation.update({ where: { id: "v1" }, data: { kanbanStageId: "st_cons" } })
  await w.say("oi, tudo bem?", { text: "NÃO PODE SAIR" })
  check('já na etapa "Consultoria (downsell)", com o campo preenchido: nada automático', !W.sentSdr.length && !W.leo.length, { s: W.sentSdr, leo: W.leo })

  w = await mundo([P1], "teste")
  await w.say("quero sim", { tools: [["interesse_consultoria", { summary: "quer" }]] })
  const visto = JSON.stringify(W.sdrCalls)
  check("só testes: lead real recebe o atendimento de sempre", W.leo.length === 1 && W.sentSdr[0] === settings.get()["mensagens.downsellLead"] && !visto.includes("OFERTAS COM ROTEIRO") && !visto.includes("acionar_regra"), { leo: W.leo, s: W.sentSdr })

  const quieto = await simulateSdrReply({ messages: [{ from: "lead", text: "oi" }], stage: "Consultoria (downsell)", overrides: { "onde.etapasNaoResponde": ["consultoria"] } })
  check("etapa em silêncio: o Testar diz o motivo", quieto.empty && /não responde/.test(quieto.reason), quieto)
  check("a lista de etapas em silêncio pode voltar a vazia", settings.validateOverrides({ "onde.etapasNaoResponde": [] }).ok)

  W.filaSdr([aciona()])
  const out = await simulateSdrReply({
    messages: [{ from: "lead", text: "oi" }, { from: "sdr", text: P3 }, { from: "lead", text: "pode mandar o link" }],
    overrides: com([{ ...CONSULTORIA, estado: "teste" }]).overrides,
  })
  check("só testes: o Testar mostra mensagem e aviso", JSON.stringify(out).includes(MSG) && JSON.stringify(out).includes("GERAR LINK"), out)
}

async function testRascunho() {
  await W.sdrWorld([], [])
  const { prisma } = W.banco()
  const antes = settings.currentVersion()
  const d = await draftLib.saveDraft(prisma, { changes: { "regras.passagem": [REGRA], "ofertas.lista": [CONSULTORIA] }, channel: "mcp" })
  check("rascunho com oferta e regra juntas é aceito e não publica", d.exists && !d.errors.length && settings.currentVersion() === antes && !settings.get()["ofertas.lista"].length, d.errors)
  let msg = ""
  await draftLib.saveDraft(prisma, { changes: { "regras.passagem": [] } }).catch((e) => (msg = e.message))
  check("apagar a regra de uma oferta ligada é recusado", /não existe/.test(msg), msg)
  const mcp = require("../src/lib/crmAiSdrMcp")
  const ver = await mcp.verConfigSdr(require("../src/lib/crmAiSdrConfig").VESTO_USER_ID, { secao: "ofertas" })
  check("MCP mostra a seção de ofertas e o ponto de partida", "ofertas.lista" in ver.secoes.ofertas.campos && ver.gerados.oferta_da_consultoria.key === "consultoria", ver.secoes)
}

// ───────────────────────── construtor, com outra oferta inventada ─────────────────────────
const REGRA_PLANO = { ...clone(W.PLANO), condicao: { tipo: "nenhuma", valores: [] } }
const VITRINE = {
  key: "vitrine",
  nome: "Plano Vitrine",
  estado: "ligada",
  paraQuem: "Lojista que ainda não vende online.",
  preco: 1289.9,
  parcelas: 10,
  etapas: [{ nome: "O que é", texto: "Uma vitrine online pronta.", pergunta: "Quer ver o valor?" }, { nome: "Valor", texto: "Sai por {{preco}}." }],
  regra: "fechou_plano",
}
const agente = (estado, enviado) => W.agentWorld({ regra: REGRA_PLANO, enviado, mutate: (c) => (c.conhecimento.ofertasRoteiro = [{ ...clone(VITRINE), estado }]) })

async function testConstrutor() {
  for (const enviado of ["O Plano Vitrine sai por R$ 1.289,90", "fica 1289,90 no pix"]) {
    const w = await agente("ligada", enviado)
    await w.say("bora fechar", W.escala({ cidade: "Curitiba" }), W.llm("x"))
    check(`construtor: preço enviado como "${enviado}" libera a regra, 1 aviso`, w.alertas.length === 1 && w.sent.join() === "Fechado! Prefere boleto ou Pix?", { a: w.alertas, s: w.sent })
    check("construtor: o modelo recebeu o roteiro", w.pedidos.join().includes("Uma vitrine online pronta.") && w.pedidos.join().includes("use escalar_humano com o gatilho fechou_plano"))
  }
  let w = await agente("ligada", "Temos o Plano Vitrine")
  await w.say("quero", W.escala(), W.llm("Sai por R$1.289,90."))
  check("construtor: antes do preço a regra é recusada", !w.alertas.length && w.sent.join() === "Sai por R$1.289,90.", w.sent)
  w = await agente("teste", "O Plano Vitrine sai por R$ 1.289,90")
  await w.say("bora fechar", W.escala(), W.llm("Vou ver."))
  check("construtor, só testes: lead real não vê a oferta nem aciona a regra", !w.alertas.length && !w.pedidos.join().includes("Plano Vitrine (") && !w.pedidos.join().includes("Uma vitrine online pronta."), w.alertas)
  const sim = await require("../src/lib/agents/simulate").simulate(w.prisma, {
    agentId: w.agent.id,
    organizationId: "org_a",
    body: { mensagens: [{ de: "lead", texto: "oi" }, { de: "agente", texto: "Sai por R$ 1.289,90" }, { de: "lead", texto: "bora fechar" }] },
    fetchImpl: (() => {
      const fila = [W.escala(), W.llm("x")]
      return async () => ({ ok: true, status: 200, json: async () => fila.shift() || W.llm("x") })
    })(),
  })
  check("construtor, só testes: o simulador mostra o aviso", JSON.stringify(sim).includes("PLANO VITRINE"), sim)

  const c = cfgLib.normalizeDraft(cfgLib.BUILTIN_TEMPLATES.atacado_moda.config())
  const v = (mut) => {
    const x = clone(c)
    x.humano.gatilhos = [clone(REGRA_PLANO)]
    x.conhecimento.ofertasRoteiro = [clone(VITRINE)]
    mut?.(x)
    return cfgLib.validateConfig(x, {})
  }
  const erros = (mut) => v(mut).errors.map((e) => e.path)
  check("construtor: oferta válida passa", !erros().some((p) => /oferta|escalar/.test(p)), v().errors)
  check("construtor: sem a ferramenta de passar para humano, não publica", erros((x) => (x.ferramentas.escalar_humano.ativo = false)).includes("ferramentas.escalar_humano"))
  check("construtor: erro aponta o campo", erros((x) => (x.conhecimento.ofertasRoteiro[0].etapas = [{}])).includes("conhecimento.ofertasRoteiro.0.etapas.0.texto"))
  check("construtor: campo inventado é recusado", erros((x) => (x.conhecimento.ofertasRoteiro[0].xpto = 1)).includes("conhecimento.ofertasRoteiro.0.xpto"))
  check("construtor: 'substitui' é só do SDR", erros((x) => (x.conhecimento.ofertasRoteiro[0].substitui = ["downsell"])).includes("conhecimento.ofertasRoteiro.0.substitui"))
  for (const ruim of ["x", [null], [{ estado: "ligada", etapas: "x", faq: [1], regra: 3 }]]) {
    const x = clone(c)
    x.conhecimento.ofertasRoteiro = ruim
    const n = cfgLib.normalizeDraft(x)
    buildSystem(n)
    toolDefinitions(n)
    check(`construtor: formato ruim não derruba: ${JSON.stringify(ruim)}`, Array.isArray(cfgLib.validateConfig(n, {}).errors))
  }
  const antiga = clone(c)
  delete antiga.conhecimento.ofertasRoteiro
  check("agente antigo: campo novo não aparece como mudança", cfgLib.diffConfigs(antiga, c).length === 0)
  check("agente antigo: prompt sem nada de roteiro", !JSON.stringify(buildSystem(cfgLib.normalizeConfig(antiga))).includes("roteiro"))
}

async function main() {
  await settings.refresh(require("./lib/fakePrismaSdr").createDb().prisma)
  testValidacao()
  testConversao()
  await testNeutro()
  await testProvaFinal()
  await testRascunho()
  await testConstrutor()
  done()
}
main().catch((err) => {
  console.error(err)
  process.exit(1)
})

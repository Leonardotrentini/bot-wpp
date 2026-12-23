/**
 * Gerador de Roteiro de ponta a ponta com IA de mentira: laço do juiz, regras, rota e limites.
 * Só roda em banco local descartável. Uso: DATABASE_URL=postgresql://...@127.0.0.1:PORTA/BANCO_DE_TESTE node scripts/test-roteiros.js
 */
const url = new URL(process.env.DATABASE_URL || "postgresql://sem/banco")
if (!["127.0.0.1", "localhost"].includes(url.hostname) || !/test/i.test(url.pathname)) {
  console.error("Aponte DATABASE_URL para um banco local com 'teste' no nome.")
  process.exit(1)
}
process.env.JWT_SECRET ||= "teste"
process.env.ROTEIRO_POR_DIA = "3"

const assert = require("node:assert/strict")
const express = require("express")
const { prisma } = require("../src/lib/prisma")
const { signToken } = require("../src/lib/auth")
const { createRoteirosRouter, pedidoSchema } = require("../src/routes/roteiros")
const { conferirRoteiro } = require("../src/lib/roteiros/regras")
const { fecharNota, CRITERIOS } = require("../src/lib/roteiros/juiz")
const { criarRoteiro, ESQUEMA_ROTEIRO } = require("../src/lib/roteiros/gerador")
const { conferirMensagem } = require("../src/lib/roteiros/mensagens")
const { FECHO, roteiroComFecho, mensagemComFecho, textoComFecho } = require("../src/lib/roteiros/fecho")
const { BIBLIOTECA } = require("../src/lib/roteiros/biblioteca")
const { contarTemas } = require("../src/lib/roteiros/temas")
const { NICHOS } = require("../src/lib/roteiros/nichos")
const { TIPOS } = require("../src/lib/roteiros/tipos")

const espera = (ms) => new Promise((r) => setTimeout(r, ms))
const pedido = { destino: "anuncio", nichos: ["fitness"], tipos: ["oferta"], venda: "atacado", oferta: "a partir de 6 peças" }
const roteiro = (titulo = "Bom") => ({
  titulo,
  cenas: [
    { bloco: "HOOK", segundos: 3, imagem: "Mão puxa a legging contra a luz", fala: "Essa preta marca? Vem ver.", textoNaTela: "" },
    { bloco: "BODY", segundos: 4, imagem: "Close no tecido", fala: "Eu puxo e ele fecha de novo.", textoNaTela: "" },
    { bloco: "BODY", segundos: 4, imagem: "Peças na mesa", fala: "Com 6 peças você já mistura tudo.", textoNaTela: "6 peças" },
    { bloco: "CTA", segundos: 3, imagem: "Celular na mão", fala: "Me chama e escreve legging.", textoNaTela: "" },
  ],
  legenda: "Escreve legging.",
  dica: "Grave perto da janela.",
})
const parecer = (n, extra = {}) => ({ notas: Object.fromEntries(CRITERIOS.map((c) => [c.id, n])), fatoSemBase: [], problemas: n < 9 ? ["Gancho comum"] : [], comoMelhorar: n < 9 ? "Troque o gancho" : "", ...extra })
const resposta = (dados, stopReason = "end_turn") => ({ content: typeof dados === "string" ? dados : JSON.stringify(dados), stopReason, costUsd: 0.01 })
/** Uma IA que responde o roteiro e, no papel de juiz, dá as notas na ordem pedida. */
function ia({ notas = [9.5], escreve = () => roteiro(), julga } = {}) {
  const chamadas = []
  let v = 0
  const fn = async (p) => {
    const juiz = p.outputSchema !== ESQUEMA_ROTEIRO
    chamadas.push({ juiz, texto: p.messages[0].content, sistema: p.systemBlocks.map((b) => b.text).join("\n") })
    if (!juiz) return resposta(escreve(chamadas.filter((c) => !c.juiz).length))
    const n = v++
    return resposta(julga ? julga(n) : parecer(notas[Math.min(n, notas.length - 1)]))
  }
  fn.chamadas = chamadas
  return fn
}

let certo = 0
let errado = 0
async function teste(nome, fn) {
  try {
    await fn()
    certo++
    console.info(`ok   ${nome}`)
  } catch (err) {
    errado++
    console.info(`ERRO ${nome}\n     ${String(err?.stack || err).split("\n").slice(0, 8).join("\n     ")}`)
  }
}
async function api(router) {
  const app = express().use(express.json()).use("/api/roteiros", router)
  const srv = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)) })
  const base = `http://127.0.0.1:${srv.address().port}/api/roteiros`
  const pede = async (user, metodo, caminho, body) => {
    const r = await fetch(base + caminho, { method: metodo, headers: { "Content-Type": "application/json", ...(user ? { Authorization: `Bearer ${await signToken(user)}` } : {}) }, body: body && JSON.stringify(body) })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  return { pede, fechar: () => srv.close() }
}
let n = 0
const usuario = () => prisma.user.create({ data: { name: "Roteiro", email: `rot-${Date.now()}-${n++}@teste.local`, passwordHash: "x" } })

async function main() {
  const oferta = TIPOS[0]
  await teste("juiz: aprova de primeira quando chega na meta", async () => {
    const chamar = ia({ notas: [6.5] })
    const r = await criarRoteiro({ chamar, pedido, tipo: oferta })
    assert.deepEqual([r.aprovado, r.nota, r.rodadas, chamar.chamadas.length], [true, 6.5, [6.5], 2])
  })
  await teste("juiz: abaixo da meta volta para o redator com a crítica, e para quando passa", async () => {
    const chamar = ia({ notas: [5.5, 6.4, 7.4], escreve: (v) => roteiro(`Versão ${"ABCD"[v - 1]}`) })
    const r = await criarRoteiro({ chamar, pedido, tipo: oferta, maxRodadas: 3 })
    assert.deepEqual([r.rodadas, r.titulo, r.aprovado], [[5.5, 6.4, 7.4], "Versão C", true])
    const [, segunda, terceira] = chamar.chamadas.filter((c) => !c.juiz)
    assert.match(segunda.texto, /Gancho comum[\s\S]*Troque o gancho/)
    assert.match(terceira.texto, /Abandone o gancho/)
  })
  await teste("juiz: se nunca chega na meta, entrega a melhor versão e avisa", async () => {
    const r = await criarRoteiro({ chamar: ia({ notas: [6, 6.4, 6.2, 6], escreve: (v) => roteiro(`Versão ${"ABCD"[v - 1]}`) }), pedido, tipo: oferta, maxRodadas: 4 })
    assert.deepEqual([r.aprovado, r.nota, r.titulo, r.pendencias], [false, 6.4, "Versão B", ["Gancho comum"]])
  })
  await teste("juiz: não sabe a rodada nem vê a nota anterior", async () => {
    const chamar = ia({ notas: [6, 7.5] })
    await criarRoteiro({ chamar, pedido, tipo: oferta })
    for (const c of chamar.chamadas.filter((x) => x.juiz)) assert.doesNotMatch(c.texto, /auditoria>|Nota \d|versao_anterior|rodada/)
  })
  await teste("juiz: para em duas versões por padrão", async () => {
    assert.equal((await criarRoteiro({ chamar: ia({ notas: [5] }), pedido, tipo: oferta })).rodadas.length, 2)
  })
  await teste("juiz: preço fora do pedido nunca passa; afirmação sem base vai para a pessoa conferir e para o redator", async () => {
    const frase = "Diz que tem dez anos de mercado"
    assert.deepEqual(fecharNota(parecer(8, { fatoSemBase: [frase] })).conferir, [frase])
    const chamar = ia({ julga: (v) => parecer(v ? 8 : 6, { fatoSemBase: [frase] }) })
    const final = await criarRoteiro({ chamar, pedido, tipo: oferta })
    assert.deepEqual([final.aprovado, final.conferir], [true, [frase]])
    assert.match(chamar.chamadas[2].texto, /Sem base no pedido: Diz que tem dez anos/)
    const r = roteiro()
    r.cenas[1].fala = "Sai por 39,90 cada uma."
    const erros = conferirRoteiro(r, pedido)
    assert.ok(erros.some((e) => e.includes("39,90")))
    assert.equal(fecharNota(parecer(10), erros).aprovado, false)
  })
  await teste("juiz: um critério fraco não se esconde na média", async () => {
    const p = parecer(10)
    p.notas.cta = 4
    assert.equal(fecharNota(p).aprovado, false)
  })
  await teste("regras: mais de 50 s, cena longa, fala que não cabe e ordem trocada são barrados", async () => {
    const com = (f) => { const r = roteiro(); f(r.cenas); return conferirRoteiro(r, pedido) }
    assert.deepEqual(com(() => {}), [])
    assert.ok(com((c) => c.push(...Array.from({ length: 10 }, () => ({ ...c[3], segundos: 5 })))).some((e) => /limite é 50/.test(e)))
    assert.ok(com((c) => (c[1].segundos = 9)).some((e) => /Cena 2 dura 9/.test(e)))
    assert.ok(com((c) => (c[1].fala = "palavra ".repeat(30))).some((e) => /Não dá tempo/.test(e)))
    assert.ok(com((c) => c.reverse()).some((e) => /HOOK, BODY e CTA/.test(e)))
    assert.ok(com((c) => (c[3].fala = "Últimas peças, corre.")).some((e) => /urgência/.test(e)))
  })
  await teste("nichos: cada um leva só o próprio estudo para a IA", async () => {
    for (const x of NICHOS) {
      const chamar = ia()
      await criarRoteiro({ chamar, pedido: { ...pedido, nichos: [x.id] }, tipo: oferta })
      const nomes = [...chamar.chamadas[0].sistema.matchAll(/<nicho nome="([^"]+)"/g)].map((m) => m[1])
      assert.deepEqual(nomes, [x.nome])
    }
  })
  await teste("IA: resposta cortada tenta de novo; recusa vira mensagem clara", async () => {
    let k = 0
    const boa = ia()
    const r = await criarRoteiro({ chamar: async (p) => (k++ === 0 ? resposta('{"titulo":', "max_tokens") : boa(p)), pedido, tipo: oferta })
    assert.equal(r.aprovado, true)
    await assert.rejects(criarRoteiro({ chamar: async () => resposta("", "refusal"), pedido, tipo: oferta }), /recusou/)
  })
  await teste("vídeo: o estilo escolhido chega ao redator e ao juiz", async () => {
    const chamar = ia()
    await criarRoteiro({ chamar, pedido: { ...pedido, estilo: "narrado" }, tipo: oferta })
    for (const c of chamar.chamadas) assert.match(c.texto, /estilo_de_gravacao>Narrado, sem aparecer/)
  })
  const msg = { titulo: "Grade", mensagens: ["Dá para montar a primeira grade com 6 peças, misturando modelos.", "Quer que eu te mande as cores que tenho hoje?"], dica: "Mande com uma foto." }
  await teste("mensagem: usa ofício, momento e régua próprios, e passa pelo mesmo juiz", async () => {
    const chamadas = []
    const notas = [6, 7.3]
    const chamar = async (p) => {
      const juiz = "notas" in p.outputSchema.properties
      chamadas.push({ juiz, texto: p.messages[0].content, sistema: p.systemBlocks[0].text })
      if (!juiz) return resposta(msg)
      const n = notas.shift()
      return resposta({ notas: Object.fromEntries(p.outputSchema.properties.notas.required.map((k) => [k, n])), fatoSemBase: [], problemas: ["Fraca"], comoMelhorar: "Encurte" })
    }
    const r = await criarRoteiro({ chamar, pedido: { ...pedido, formato: "mensagem", destino: "conversa", etapa: "orcamento" }, tipo: oferta })
    assert.deepEqual([r.rodadas, r.aprovado, r.mensagens.length, "clareza" in r.notas, "cena" in r.notas], [[6, 7.3], true, 2, true, false])
    for (const c of chamadas) {
      assert.match(c.texto, /<momento>Orçamento enviado/)
      assert.doesNotMatch(c.texto + c.sistema, /HOOK|estilo_de_gravacao|undefined/)
    }
  })
  await teste("mensagem: tamanho, balões, número inventado e urgência são barrados", async () => {
    const p = { ...pedido, formato: "mensagem", destino: "conversa" }
    const com = (mensagens, extra) => conferirMensagem({ mensagens }, { ...p, ...extra })
    assert.deepEqual(com(msg.mensagens), [])
    assert.ok(com([]).length && com(["a".repeat(351)]).length && com(["a", "b", "c", "d"]).length)
    assert.ok(com(["Sai por 39,90."]).some((e) => e.includes("39,90")))
    assert.ok(com(["Últimas peças, corre."]).some((e) => /urgência/.test(e)))
    assert.ok(com(msg.mensagens, { destino: "anuncio" }).some((e) => /um balão/.test(e)))
  })
  await teste("temas da conta: só contagem, sem texto de cliente", async () => {
    const t = contarTemas([{ conversationId: "a", body: "Qual o preço?" }, { conversationId: "a", body: "e o valor do frete, sou a Maria" }, { conversationId: "b", body: "tem catálogo" }])
    assert.equal(t.total, 2)
    assert.equal(t.temas.find((x) => x.id === "preco").conversas, 1)
    assert.doesNotMatch(JSON.stringify(t), /Maria/)
  })

  await teste("rota: gera um por vez, guarda e lista só para quem pediu", async () => {
    const { pede, fechar } = await api(createRoteirosRouter({ chamar: ia({ notas: [9.3] }), configurada: () => true }))
    const [a, b] = [await usuario(), await usuario()]
    assert.equal((await pede(null, "GET", "/opcoes")).status, 401)
    assert.equal((await pede(a, "GET", "/opcoes")).body.nichos.length, NICHOS.length)
    const novo = await pede(a, "POST", "/", pedido)
    assert.equal(novo.status, 202)
    let g
    for (let i = 0; i < 100 && (g = (await pede(a, "GET", `/${novo.body.geracao.id}`)).body.geracao).status === "rodando"; i++) await espera(30)
    assert.equal(g.status, "pronto")
    assert.deepEqual(g.roteiros.map((r) => r.tipo), ["oferta"])
    for (const tipos of [[], ["oferta", "humor"], undefined]) assert.equal((await pede(a, "POST", "/", { ...pedido, tipos })).status, 400)
    assert.ok(g.roteiros.every((r) => r.aprovado && r.nota >= 7 && r.duracao <= 50))
    assert.equal((await pede(b, "GET", `/${g.id}`)).status, 404)
    assert.equal((await pede(b, "GET", "/")).body.geracoes.length, 0)
    fechar()
  })
  await teste("rota: recusa da IA vira erro com explicação", async () => {
    const { pede, fechar } = await api(createRoteirosRouter({ chamar: async () => resposta("", "refusal"), configurada: () => true }))
    const a = await usuario()
    const { body } = await pede(a, "POST", "/", pedido)
    let g
    for (let i = 0; i < 100 && (g = (await pede(a, "GET", `/${body.geracao.id}`)).body.geracao).status === "rodando"; i++) await espera(30)
    assert.equal(g.status, "erro")
    assert.match(g.erro, /recusou/)
    fechar()
  })
  await teste("rota: valida o pedido, uma por vez, limite do dia, sem chave e geração travada", async () => {
    let soltar
    const trava = new Promise((r) => (soltar = r))
    const boa = ia()
    const { pede, fechar } = await api(createRoteirosRouter({ chamar: async (p) => { await trava; return boa(p) }, configurada: () => true }))
    const a = await usuario()
    for (const ruim of [{ ...pedido, nichos: [] }, { ...pedido, nichos: ["inexistente"] }, { ...pedido, destino: "produto" }, { ...pedido, destino: "x" }, { ...pedido, destino: "conversa" }, { ...pedido, estilo: "x" }, { ...pedido, formato: "mensagem", destino: "conversa", etapa: "x" }]) assert.equal((await pede(a, "POST", "/", ruim)).status, 400)
    const um = await pede(a, "POST", "/", { ...pedido, tipos: ["humor"] })
    assert.equal((await pede(a, "POST", "/", pedido)).status, 409)
    await espera(300) // a primeira gravação do andamento já terminou
    await prisma.$executeRaw`UPDATE "RoteiroGeracao" SET "updatedAt" = now() - interval '13 minutes' WHERE id = ${um.body.geracao.id}`
    assert.equal((await pede(a, "GET", `/${um.body.geracao.id}`)).body.geracao.status, "erro")
    soltar()
    await espera(300)
    const { orgId } = await prisma.roteiroGeracao.findUnique({ where: { id: um.body.geracao.id } })
    await prisma.roteiroGeracao.createMany({ data: [1, 2].map(() => ({ userId: a.id, orgId, pedido, roteiros: [], status: "pronto" })) })
    assert.equal((await pede(a, "POST", "/", pedido)).status, 429)
    fechar()
    const semChave = await api(createRoteirosRouter({ chamar: ia(), configurada: () => false }))
    assert.equal((await semChave.pede(await usuario(), "POST", "/", pedido)).status, 503)
    semChave.fechar()
  })
  await teste("fecho: vídeo, legenda e texto do anúncio sempre terminam em Saiba mais; conversa não", async () => {
    const r = roteiroComFecho(roteiro())
    assert.deepEqual([r.cenas.at(-1).fala, r.cenas.at(-1).textoNaTela, r.legenda], [FECHO, "Saiba mais", FECHO])
    assert.deepEqual(conferirRoteiro(r, pedido), [])
    assert.equal(roteiroComFecho({ ...r, cenas: [{ bloco: "CTA", segundos: 2, fala: "Gostou? Clique em Saiba mais.", textoNaTela: "" }] }).cenas[0].fala, "Gostou? Clique em Saiba mais.")
    assert.equal(textoComFecho("Sai por [preço. ou faixa]. Me chama no WhatsApp!"), "Sai por [preço. ou faixa]. Clique em Saiba mais.")
    assert.equal(mensagemComFecho({ mensagens: ["Tecido grosso. Me chama."] }, { destino: "anuncio" }).mensagens[0], "Tecido grosso. Clique em Saiba mais.")
    assert.equal(textoComFecho("Linha um.\n\nPedido mínimo: [mínimo]. Vem ver.\n\nChame no WhatsApp."), "Linha um.\n\nPedido mínimo: [mínimo]. Vem ver.\n\nClique em Saiba mais.")
    assert.equal(textoComFecho("Cós e costura. Dúvida? Manda no WhatsApp [seu número]. Preço: [seu preço]."), "Cós e costura. Preço: [seu preço]. Clique em Saiba mais.")
    assert.equal(textoComFecho("Atendemos no WhatsApp até as 18h. Sai hoje."), "Atendemos no WhatsApp até as 18h. Sai hoje. Clique em Saiba mais.")
    assert.equal(mensagemComFecho(msg, { destino: "conversa" }), msg)
    const feito = await criarRoteiro({ chamar: ia(), pedido, tipo: oferta })
    assert.equal(feito.cenas.at(-1).fala, FECHO)
    assert.ok(BIBLIOTECA.every((x) => /Saiba mais/.test(x.cenas.at(-1).fala) && !/whats/i.test(x.cenas.at(-1).fala + x.legenda)))
  })
  await teste("rascunho: aparece antes da nota e nunca vem com nota", async () => {
    const passos = []
    await criarRoteiro({ chamar: ia({ notas: [5, 7], escreve: (v) => roteiro(`Versão ${"AB"[v - 1]}`) }), pedido, tipo: oferta, aoAvancar: (p) => passos.push(p) })
    assert.deepEqual(passos.map((p) => [p.etapa, p.rascunho?.titulo]), [["escrevendo", undefined], ["julgando", "Versão A"], ["escrevendo", undefined], ["julgando", "Versão A"]])
    assert.ok(passos[1].rascunho.duracao > 0 && !("nota" in passos[1].rascunho))
  })
  const RAIO = { resumo: "Teste de tecido", gancho: "Mão estica a peça", porQuePrende: "Dúvida se marca", partes: [{ inicio: 0, fim: 3, funcao: "Dúvida", acontece: "Estica" }], ritmo: "Rápido", tecnicas: ["Close"], manter: ["Teste no começo"], angulo: "detalhes", estilo: "narrado" }
  const FALA = "olha só como essa peça branca não fica transparente nem contra a luz da janela"
  await teste("referência: redator recebe o esqueleto, não a fala, e cópia é barrada", async () => {
    const com = { ...pedido, referencia: { ...RAIO, fala: FALA, duracao: 20 } }
    const chamar = ia()
    await criarRoteiro({ chamar, pedido: com, tipo: oferta })
    assert.match(chamar.chamadas[0].texto, /video_de_referencia[\s\S]*Mão estica a peça/)
    for (const c of chamar.chamadas) assert.ok(!c.texto.includes(FALA))
    const r = roteiroComFecho(roteiro())
    r.cenas[1].fala = "Essa peça branca não fica transparente nem marca."
    assert.ok(conferirRoteiro(r, com).some((e) => /Copiou a fala/.test(e)))
    assert.ok(!conferirRoteiro(r, pedido).some((e) => /Copiou/.test(e)))
  })
  await teste("raio X: manda quadros e fala ao modelo barato, aceita ficar sem fala e barra arquivo errado", async () => {
    const pedidos = []
    let falha = false
    const chamar = async (p) => (pedidos.push(p), resposta(RAIO))
    const { pede, fechar } = await api(createRoteirosRouter({ chamar, transcrever: async () => { if (falha) throw new Error("fora"); return FALA }, configurada: () => true }))
    const a = await usuario()
    const envio = { duracao: 20, audio: "AAAA", quadros: [0, 1, 2].map((t) => ({ t, jpeg: "/9j/AAAA" })) }
    const { status, body } = await pede(a, "POST", "/raio-x", envio)
    assert.deepEqual([status, body.raioX.angulo, body.raioX.fala], [200, "detalhes", FALA])
    assert.match(pedidos[0].model, /haiku/)
    assert.equal(pedidos[0].messages[0].content.filter((x) => x.type === "image").length, 3)
    falha = true
    assert.equal((await pede(a, "POST", "/raio-x", envio)).body.raioX.fala, "")
    for (const ruim of [{ ...envio, quadros: [] }, { ...envio, quadros: envio.quadros.map((q) => ({ ...q, jpeg: "iVBORw0K" })) }, { ...envio, duracao: 0 }]) assert.equal((await pede(a, "POST", "/raio-x", ruim)).status, 400)
    // O raio X devolvido volta no pedido sem erro de validação.
    assert.ok(pedidoSchema.safeParse({ ...pedido, referencia: body.raioX }).success)
    fechar()
  })
  await teste("estrelas: guarda, troca, só o dono avalia, e o próximo pedido da mesma loja aprende", async () => {
    const chamar = ia({ escreve: () => roteiro("Teste da janela") })
    const { pede, fechar } = await api(createRoteirosRouter({ chamar, configurada: () => true }))
    const [a, b] = [await usuario(), await usuario()]
    const gera = async (u) => {
      const id = (await pede(u, "POST", "/", pedido)).body.geracao.id
      let g
      for (let i = 0; i < 100 && (g = (await pede(u, "GET", `/${id}`)).body.geracao).status === "rodando"; i++) await espera(30)
      return g
    }
    const g = await gera(a)
    assert.equal(g.roteiros[0].aprendeu, 0)
    assert.doesNotMatch(chamar.chamadas[0].texto, /gosto_da_loja/)
    assert.equal((await pede(b, "PUT", `/${g.id}/nota`, { tipo: "oferta", estrelas: 5 })).status, 404)
    for (const estrelas of [0, 6, 2.5]) assert.equal((await pede(a, "PUT", `/${g.id}/nota`, { tipo: "oferta", estrelas })).status, 400)
    assert.equal((await pede(a, "PUT", `/${g.id}/nota`, { tipo: "oferta", estrelas: 2, motivos: ["Muito genérico"] })).status, 200)
    assert.equal((await pede(a, "PUT", `/${g.id}/nota`, { tipo: "oferta", estrelas: 5, motivos: ["Fala natural"], comentario: "parece eu" })).status, 200)
    assert.deepEqual((await pede(a, "GET", `/${g.id}`)).body.geracao.avaliacoes, { oferta: { estrelas: 5, motivos: ["Fala natural"], comentario: "parece eu" } })
    let antes = chamar.chamadas.length
    assert.equal((await gera(a)).roteiros[0].aprendeu, 1)
    assert.match(chamar.chamadas[antes].texto, /gosto_da_loja[\s\S]*Fala natural; parece eu[\s\S]*Teste da janela/)
    assert.doesNotMatch(chamar.chamadas[antes + 1].texto, /gosto_da_loja/)
    antes = chamar.chamadas.length
    assert.equal((await gera(b)).roteiros[0].aprendeu, 0)
    assert.doesNotMatch(chamar.chamadas[antes].texto, /gosto_da_loja/)
    fechar()
  })
  console.info(`\n${certo} passaram, ${errado} falharam.`)
}
main()
  .catch((err) => { console.error(err); errado++ })
  .finally(async () => { await prisma.$disconnect(); process.exit(errado ? 1 : 0) })

/**
 * Avisos de gamificação: venda realizada, incentivo e corrida do ranking.
 *
 * Regras que protegem o vendedor:
 * - só sai aviso por um fato real (venda registrada); nada de "volte aqui";
 * - incentivo celebra o que já aconteceu, nunca cobra em dia fraco;
 * - a corrida só avisa quando a liderança muda, uma vez por dia por pessoa, das 8h às 20h;
 * - cada pessoa desliga o que não quiser.
 */
const { prisma } = require("./prisma")
const { sendPushToUser } = require("./webPush")
const { dayKeyInSp, hourInSp } = require("./messageMetrics")
const { montarRanking } = require("./metasCalculo")
const { intervaloDoMes, vendasPorDia, limparCache } = require("./metasRealizado")

const URL_METAS = "/dashboard/metas"
const URL_CHECKLIST = "/dashboard/checklist"
const MAX_INCENTIVOS_DIA = 2
const CORRIDA_DAS = 8
const CORRIDA_ATE = 20
/** Venda registrada com data antiga entra na meta, mas não comemora. */
const VENDA_RECENTE_MS = 24 * 60 * 60 * 1000

/**
 * Curtas e explosivas: o título cabe inteiro na tela bloqueada.
 * Só afirmam o que o aviso já sabe (venda, nº de vendas, % e posição) e não supõem gênero.
 * {NOME} e {LIDER} em maiúsculas saem em maiúsculas.
 */
const FRASES = {
  venda: [
    "💥 VENDEU!",
    "🚨 VENDAAAA!",
    "💰 CAIU!",
    "🤑 NA CONTA!",
    "🔔 PLIM! VENDA!",
    "🤝 FECHOU!",
    "⚡ MAIS UMA!",
    "🎉 É VENDA!",
    "🎯 NA MOSCA!",
    "🥳 SIM! VENDEU!",
  ],
  primeira: ["⚽ GOOOL! 1ª DO DIA!", "🚀 DECOLOU!", "☀️ ABRIU O PLACAR!", "🔥 COMEÇOU PEGANDO FOGO!", "💥 1ª DO DIA! BORA!", "⚡ JÁ SAIU VENDENDO!"],
  embalo: [
    "🔥🔥🔥 {vendas} HOJE!",
    "🚀 {vendas} VENDAS! VOOU!",
    "🤯 {vendas} HOJE?! QUE ISSO!",
    "⚡ TURBO LIGADO! {vendas} HOJE!",
    "😎 {vendas} VENDAS! QUE FASE!",
    "💣 {vendas} HOJE! EXPLODIU!",
    "🏎️ {NOME} TÁ VOANDO!",
  ],
  imparavel: ["👑 {vendas} VENDAS! LENDA!", "🌋 {vendas} HOJE! ERUPÇÃO!", "🦁 IMPARÁVEL! {vendas} HOJE!", "🤯🔥 {vendas} VENDAS! SURREAL!", "🎆 {vendas} HOJE! QUE SHOW!"],
  meta50: ["💪 METADE JÁ FOI!", "⚡ 50% DA META!", "🔥 MEIA META NO BOLSO!"],
  meta80: ["😱 80%! TÁ QUASE!", "🏁 RETA FINAL! 80%!", "👀 80%! FALTA POUCO!"],
  meta100: ["🏆 META! META! META!", "🏆🎉 BATEU A META!", "👑 100%! {NOME} CONSEGUIU!", "🎆 META BATIDAAAA!"],
  lider: ["🥇 Nº 1! É VOCÊ!", "👑 O TOPO É SEU!", "🏎️💨 ULTRAPASSOU!", "🚀 {NOME} NA PONTA!"],
  corrida: ["👀 {LIDER} PASSOU!", "🚨 {LIDER} NA PONTA!", "🏎️💨 {LIDER} ACELEROU!", "👑 {LIDER} PEGOU A COROA!", "😏 {LIDER} TÁ NA FRENTE!", "🔥 {LIDER} NO TOPO!"],
}

const CORPOS = {
  incentivo: ["🔥 {pct}% da meta!", "📈 {pct}% da meta já é sua!", "💚 {pct}% da meta. Mérito seu!", "⚡ {pct}% da meta e subindo!"],
  semMeta: ["✨ Mérito seu!", "👏 Que momento!", "💚 Curte, é seu!"],
  metaBatida: ["🥹 {pct}% da meta! COMEMORA!", "🍾 {pct}%! É TUDO SEU!"],
  corrida: ["👀 Vai deixar? Você: {posicao}º, {pct}% da meta.", "🏁 Bora buscar! Você: {posicao}º, {pct}% da meta.", "💪 Dá o troco! Você: {posicao}º, {pct}% da meta."],
}

function escolher(lista, semente) {
  let h = 0
  for (const c of String(semente)) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return lista[h % lista.length]
}

function preencher(frase, dados) {
  return frase.replace(/\{(\w+)\}/g, (tudo, chave) => {
    if (dados[chave] != null) return String(dados[chave])
    const valor = dados[chave.toLowerCase()]
    return valor != null && chave === chave.toUpperCase() ? String(valor).toLocaleUpperCase("pt-BR") : tudo
  })
}

function primeiroNome(nome) {
  return String(nome || "").trim().split(/\s+/)[0] || "Vendedor"
}

function brl(centavos) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(centavos / 100)
}

const PREF_PADRAO = { venda: true, incentivo: true, corrida: true, checklist: true }

async function lerPrefs(userId) {
  const p = await prisma.crmGamificacaoPref.findUnique({ where: { userId } })
  return p ? { venda: p.venda, incentivo: p.incentivo, corrida: p.corrida, checklist: p.checklist } : { ...PREF_PADRAO }
}

/** Reserva a chave antes de enviar: dois processos ao mesmo tempo não repetem o aviso. */
async function reservar(userId, tipo, chave, dia) {
  try {
    await prisma.crmGamificacaoEnvio.create({ data: { userId, tipo, chave, dia } })
    return true
  } catch (err) {
    if (err?.code === "P2002") return false
    throw err
  }
}

async function entregar(io, userId, { tipo, titulo, corpo, tag, url = URL_METAS }) {
  if (io) io.to(`user:${userId}`).emit("gamificacao:aviso", { tipo, titulo, corpo })
  await sendPushToUser(userId, { title: titulo, body: corpo, tag, data: { url, type: `gamificacao_${tipo}` } })
}

/** Aviso do checklist: respeita a chave da empresa, a escolha da pessoa e sai uma vez por dia. */
async function avisarChecklist(io, { orgId, userId, dia, chave, titulo, corpo }) {
  const config = await prisma.crmGamificacaoConfig.findUnique({ where: { organizationId: orgId } })
  if (!config?.ativo || !(await lerPrefs(userId)).checklist) return false
  if (!(await reservar(userId, "checklist", `checklist:${chave}:${dia}`, dia))) return false
  await entregar(io, userId, { tipo: "checklist", titulo, corpo, tag: `checklist-${dia}`, url: URL_CHECKLIST })
  return true
}

/** Um marco por venda, do mais importante para o menos. */
function escolherMarco({ mes, dia, antes, depois, vendasHoje, assumiuLideranca }) {
  for (const alvo of [100, 80, 50]) {
    if (depois != null && antes < alvo && depois >= alvo) return { frases: FRASES[`meta${alvo}`], chave: `meta:${mes}:${alvo}` }
  }
  if (assumiuLideranca) return { frases: FRASES.lider, chave: `lider:${dia}` }
  if (vendasHoje >= 3) return { frases: vendasHoje >= 5 ? FRASES.imparavel : FRASES.embalo, chave: `embalo:${dia}:${vendasHoje}`, geral: true }
  if (vendasHoje === 1) return { frases: FRASES.primeira, chave: `primeira:${dia}` }
  return null
}

/** Carrega participantes e vendas do mês e devolve o ranking antes e depois desta venda. */
async function compararRanking({ orgId, mes, userId, valor }) {
  const meta = await prisma.crmMeta.findUnique({
    where: { organizationId_mes: { organizationId: orgId, mes } },
    include: { vendedores: true },
  })
  const { inicio, fim } = intervaloDoMes(mes)
  const membros = await prisma.organizationMember.findMany({
    where: { organizationId: orgId },
    select: { userId: true, user: { select: { name: true } } },
  })
  const nomes = new Map(membros.map((m) => [m.userId, m.user.name]))
  const vendedores = (meta?.vendedores || []).filter((v) => nomes.has(v.userId))
  const vendas = await vendasPorDia([...new Set([userId, ...vendedores.map((v) => v.userId)])], inicio, fim)
  const soma = (id, campo) => vendas.reduce((acc, l) => acc + (l.userId === id ? Number(l[campo] || 0) : 0), 0)
  const linhas = vendedores.map((v) => ({
    userId: v.userId,
    nome: nomes.get(v.userId),
    participa: v.participa,
    meta: v.faturamento,
    realizado: soma(v.userId, "faturamento"),
    vendas: soma(v.userId, "vendas"),
  }))
  const depois = montarRanking(linhas)
  const antes = montarRanking(
    linhas.map((l) => (l.userId === userId ? { ...l, realizado: l.realizado - valor, vendas: l.vendas - 1 } : l)),
  )
  const propria = linhas.find((l) => l.userId === userId && l.meta > 0)
  return {
    antes,
    depois,
    pctAntes: propria ? ((propria.realizado - valor) / propria.meta) * 100 : null,
    pctDepois: propria ? (propria.realizado / propria.meta) * 100 : null,
    vendasNoDia: (dia) => vendas.filter((l) => l.userId === userId && l.dia === dia).reduce((a, l) => a + l.vendas, 0),
  }
}

const liderUnico = (ranking) => {
  const topo = ranking.filter((l) => l.posicao === 1 && l.realizado > 0)
  return topo.length === 1 ? topo[0].userId : null
}

async function processarVenda(io, { userId, atividadeId, valor, customerType, contatoNome, quando, agora = new Date() }) {
  const membro = await prisma.organizationMember.findUnique({
    where: { userId },
    select: { organizationId: true, user: { select: { name: true } } },
  })
  if (!membro) return null
  const orgId = membro.organizationId
  limparCache(orgId)
  const config = await prisma.crmGamificacaoConfig.findUnique({ where: { organizationId: orgId } })
  if (!config?.ativo) return null
  if (agora.getTime() - new Date(quando).getTime() > VENDA_RECENTE_MS) return null

  const dia = dayKeyInSp(agora)
  const mes = dayKeyInSp(quando).slice(0, 7)
  const nome = primeiroNome(membro.user.name)
  const centavos = Math.round(valor * 100)
  const tipoCliente = customerType === "new" ? "cliente novo" : "cliente antigo"
  const enviados = []

  async function enviar(paraId, tipo, chave, conteudo) {
    if (!(await lerPrefs(paraId))[tipo]) return false
    if (!(await reservar(paraId, tipo, chave, dia))) return false
    await entregar(io, paraId, { tipo, ...conteudo })
    enviados.push({ userId: paraId, tipo, ...conteudo })
    return true
  }

  // 1. Venda realizada: vendedor e dono(s).
  const tituloVenda = escolher(FRASES.venda, atividadeId)
  const tag = `venda-${atividadeId}`
  const detalhe = [`💸 ${brl(centavos)}`, tipoCliente, contatoNome].filter(Boolean).join(" · ")
  await enviar(userId, "venda", `venda:${atividadeId}`, { titulo: tituloVenda, corpo: detalhe, tag })
  if (config.avisarDono) {
    const donos = await prisma.organizationMember.findMany({
      where: { organizationId: orgId, role: "OWNER", userId: { not: userId } },
      select: { userId: true },
    })
    for (const d of donos) {
      await enviar(d.userId, "venda", `venda:${atividadeId}`, { titulo: tituloVenda, corpo: `🙌 ${nome} · ${detalhe}`, tag })
    }
  }

  const r = await compararRanking({ orgId, mes, userId, valor: centavos })
  const novoLider = liderUnico(r.depois)
  const assumiuLideranca = r.depois.length > 1 && novoLider === userId && liderUnico(r.antes) !== userId

  // 2. Incentivo para quem vendeu.
  const vendasHoje = r.vendasNoDia(dia)
  const marco = escolherMarco({ mes, dia, antes: r.pctAntes, depois: r.pctDepois, vendasHoje, assumiuLideranca })
  if (marco) {
    const jaHoje = await prisma.crmGamificacaoEnvio.count({ where: { userId, tipo: "incentivo", dia } })
    if (jaHoje < MAX_INCENTIVOS_DIA || marco.chave.startsWith("meta:")) {
      const frases = marco.geral ? [...marco.frases, ...config.frasesIncentivo] : marco.frases
      const titulo = preencher(escolher(frases, `${userId}${marco.chave}`), { nome, vendas: vendasHoje })
      const pct = r.pctDepois != null ? Math.floor(r.pctDepois) : null
      const corpos = pct == null ? CORPOS.semMeta : pct >= 100 ? CORPOS.metaBatida : CORPOS.incentivo
      const corpo = preencher(escolher(corpos, `${userId}${marco.chave}`), { pct })
      await enviar(userId, "incentivo", marco.chave, { titulo, corpo, tag: "gamificacao-incentivo" })
    }
  }

  // 3. Corrida: avisa os outros participantes quando a liderança muda.
  const hora = hourInSp(agora) % 24
  if (assumiuLideranca && config.corrida && hora >= CORRIDA_DAS && hora < CORRIDA_ATE) {
    const frases = [...FRASES.corrida, ...config.frasesCorrida]
    for (const l of r.depois) {
      if (l.userId === userId) continue
      const titulo = preencher(escolher(frases, `${l.userId}${dia}`), { lider: nome, nome: primeiroNome(l.nome) })
      await enviar(l.userId, "corrida", `corrida:${dia}`, {
        titulo,
        corpo: preencher(escolher(CORPOS.corrida, `${l.userId}${dia}`), { posicao: l.posicao, pct: Math.floor(l.pct) }),
        tag: "gamificacao-corrida",
      })
    }
  }
  return enviados
}

/** Nunca atrasa nem derruba o registro da venda. */
function aoRegistrarVenda(io, dados) {
  setImmediate(() => {
    processarVenda(io, dados).catch((err) => console.error("[gamificacao] venda:", err?.message || err))
  })
}

async function enviarTeste(io, userId, tipo) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } })
  const nome = primeiroNome(user?.name)
  // Sorteia a frase: cada toque em "Testar" mostra uma variação.
  const sortear = (lista, dados) => preencher(lista[Math.floor(Math.random() * lista.length)], dados)
  const exemplos = {
    venda: { titulo: sortear(FRASES.venda), corpo: "💸 R$ 1.250,00 · cliente novo · Teste" },
    incentivo: {
      titulo: sortear(FRASES.embalo, { nome, vendas: 3 }),
      corpo: `${sortear(CORPOS.incentivo, { pct: 62 })} (teste)`,
    },
    corrida: {
      titulo: sortear(FRASES.corrida, { lider: "Ana", nome }),
      corpo: `${sortear(CORPOS.corrida, { posicao: 2, pct: 62 })} (teste)`,
    },
  }
  await entregar(io, userId, { tipo, ...exemplos[tipo], tag: `gamificacao-teste-${tipo}` })
}

module.exports = {
  FRASES,
  CORPOS,
  preencher,
  aoRegistrarVenda,
  processarVenda,
  enviarTeste,
  lerPrefs,
  avisarChecklist,
  escolherMarco,
  PREF_PADRAO,
}

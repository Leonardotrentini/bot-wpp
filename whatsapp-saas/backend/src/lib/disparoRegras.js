/** Regras puras do disparo em massa: validação, sorteio de texto, janela de envio, risco e descadastro. */

const { z } = require("zod")
const { interpolateFlowBody } = require("./flowMessageText")
const { canonicalBrazilMobileDigits, phoneDigitsFromJid } = require("./participantIdentity")

const MAX_DESTINOS = 5000
const MAX_POR_DIA = 300
const MIN_INTERVALO = 20
const HORA = 3600_000
const DIA = 24 * HORA
/** America/Sao_Paulo: UTC-3 fixo, sem horário de verão desde 2019. */
const FUSO = 3 * HORA

/** Regras práticas para reduzir risco; o WhatsApp não publica limites para este tipo de conexão. */
const RITMOS = {
  seguro: { intervaloMin: 60, intervaloMax: 180, pausaCada: 20, pausaMin: 10, pausaMax: 20, limiteDiario: 50 },
  moderado: { intervaloMin: 40, intervaloMax: 120, pausaCada: 25, pausaMin: 8, pausaMax: 15, limiteDiario: 120 },
  rapido: { intervaloMin: 25, intervaloMax: 60, pausaCada: 30, pausaMin: 5, pausaMax: 10, limiteDiario: 200 },
}

const ids = z.array(z.string().min(1).max(60)).max(200).default([])
const publicoSchema = z.object({
  tagIds: ids,
  tagsModo: z.enum(["qualquer", "todas"]).default("qualquer"),
  listaIds: ids,
  etapaIds: ids,
  excluirTagIds: ids,
  diasSemDisparo: z.number().int().min(0).max(90).default(7),
  horasSemConversa: z.number().int().min(0).max(720).default(24),
  /** Refinam a seleção; sozinhos, valem para todos os contatos do número. */
  compra: z.enum(["todos", "nunca", "recente", "sumiu"]).default("todos"),
  diasCompra: z.number().int().min(1).max(730).default(60),
  orcamento: z.enum(["todos", "aberto"]).default("todos"),
})

const SORTEIO = /\{([^{}]*\|[^{}]*)\}/g
const VARIAVEL = /\{(nome|primeiro_nome)\}/gi

const mensagemSchema = z
  .string()
  .trim()
  .min(1, "Escreva o texto de todas as variações.")
  .max(2000, "Cada variação pode ter até 2.000 caracteres.")
  .superRefine((texto, ctx) => {
    const sobra = texto.replace(SORTEIO, "").replace(VARIAVEL, "").match(/\{[^{}]*\}?|\}/)
    if (sobra) ctx.addIssue({ code: "custom", message: `Não entendi "${sobra[0].slice(0, 40)}". Use {nome}, {primeiro_nome} ou {oi|olá}.` })
  })
const mensagensSchema = z.array(mensagemSchema).min(1, "Escreva a mensagem.").max(10, "Use até 10 variações.")

const ritmoSchema = z
  .object({
    intervaloMin: z.number().int().min(MIN_INTERVALO, `O intervalo mínimo é de ${MIN_INTERVALO} segundos.`).max(3600),
    intervaloMax: z.number().int().max(3600),
    pausaCada: z.number().int().min(0).max(200),
    pausaMin: z.number().int().min(0).max(240),
    pausaMax: z.number().int().min(0).max(240),
    limiteDiario: z.number().int().min(1).max(MAX_POR_DIA, `O limite diário vai até ${MAX_POR_DIA}.`),
    horaInicio: z.number().int().min(7).max(21).default(9),
    horaFim: z.number().int().min(8).max(22).default(18),
    dias: z.array(z.number().int().min(0).max(6)).min(1, "Escolha pelo menos um dia da semana.").default([1, 2, 3, 4, 5]),
    aquecer: z.boolean().default(false),
  })
  .refine((r) => r.intervaloMax >= r.intervaloMin, "O intervalo máximo precisa ser maior que o mínimo.")
  .refine((r) => r.pausaMax >= r.pausaMin, "A pausa máxima precisa ser maior que a mínima.")
  .refine((r) => r.horaFim > r.horaInicio, "O horário final precisa ser depois do inicial.")

/** Aquecimento: o número começa com poucos envios e sobe a cada dia usado, até o limite escolhido. */
const AQUECIMENTO = [20, 30, 45, 70, 100, 150, 220]
const limiteDoDia = (ritmo, diasUsados = 0) =>
  Math.min(ritmo.limiteDiario, MAX_POR_DIA, ritmo.aquecer ? AQUECIMENTO[diasUsados] ?? MAX_POR_DIA : MAX_POR_DIA)

const entre = (min, max, rand = Math.random) => min + Math.floor(rand() * (max - min + 1))

function embaralhar(lista, rand = Math.random) {
  const a = [...lista]
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** Rodízio embaralhado: usa todas as variações por igual e nunca repete a mesma em seguida. */
function distribuirVariantes(total, quantas, rand = Math.random) {
  const out = []
  while (out.length < total) {
    const rodada = embaralhar([...Array(quantas).keys()], rand)
    if (quantas > 1 && rodada[0] === out[out.length - 1]) rodada.push(rodada.shift())
    out.push(...rodada)
  }
  return out.slice(0, total)
}

function montarTexto(modelo, contato, rand = Math.random) {
  const sorteado = String(modelo).replace(SORTEIO, (_, opcoes) => {
    const o = opcoes.split("|")
    return o[Math.floor(rand() * o.length)]
  })
  return interpolateFlowBody(sorteado, contato).trim()
}

function contarCombinacoes(mensagens) {
  return mensagens.reduce((soma, m) => {
    const n = [...m.matchAll(SORTEIO)].reduce((t, [, o]) => t * new Set(o.split("|")).size, 1)
    return soma + n
  }, 0)
}

// ——— Janela de envio ———
const noFuso = (data) => new Date(data.getTime() - FUSO)
const inicioDoDia = (data) => new Date(Math.floor((data.getTime() - FUSO) / DIA) * DIA + FUSO)

function dentroDaJanela(ritmo, data = new Date()) {
  const sp = noFuso(data)
  return ritmo.dias.includes(sp.getUTCDay()) && sp.getUTCHours() >= ritmo.horaInicio && sp.getUTCHours() < ritmo.horaFim
}

/** Próximo instante permitido a partir de `data` (ela mesma, se já estiver na janela). */
function proximaJanela(ritmo, data = new Date()) {
  if (dentroDaJanela(ritmo, data)) return data
  for (let d = 0; d <= 7; d += 1) {
    const abre = new Date(inicioDoDia(data).getTime() + d * DIA + ritmo.horaInicio * HORA)
    if (abre > data && dentroDaJanela(ritmo, abre)) return abre
  }
  return new Date(data.getTime() + DIA)
}

const amanha = (ritmo, data = new Date()) => proximaJanela(ritmo, new Date(inicioDoDia(data).getTime() + DIA))

/** Previsão do último envio, com os tempos médios. */
function preverTermino(ritmo, total, inicio = new Date(), enviadosHoje = 0, diasUsados = 0) {
  if (!total) return null
  const medio = ((ritmo.intervaloMin + ritmo.intervaloMax) / 2) * 1000
  const pausa = ((ritmo.pausaMin + ritmo.pausaMax) / 2) * 60_000
  let t = proximaJanela(ritmo, inicio)
  let hoje = inicioDoDia(t).getTime() === inicioDoDia(inicio).getTime() ? enviadosHoje : 0
  for (let i = 1; i <= total; i += 1) {
    if (hoje >= limiteDoDia(ritmo, diasUsados)) {
      t = amanha(ritmo, t)
      hoje = 0
      diasUsados += 1
    }
    hoje += 1
    if (i === total) break
    const dia = inicioDoDia(t).getTime()
    t = proximaJanela(ritmo, new Date(t.getTime() + medio + (ritmo.pausaCada && i % ritmo.pausaCada === 0 ? pausa : 0)))
    if (inicioDoDia(t).getTime() !== dia) {
      hoje = 0
      diasUsados += 1
    }
  }
  return t
}

function avaliarRisco({ total, semConversa, mensagens, ritmo, diasUsados = 0 }) {
  const pontos = []
  const ponto = (nivel, texto) => pontos.push({ nivel, texto })
  const frio = total ? semConversa / total : 0
  if (frio > 0.2) {
    ponto(frio > 0.5 ? "alto" : "medio", `${Math.round(frio * 100)}% do público nunca conversou com este número. É o que mais gera denúncia e bloqueio.`)
  }
  const n = contarCombinacoes(mensagens)
  if (n < 3 && total > 10) ponto(n === 1 ? "alto" : "medio", n === 1 ? "Todos recebem o mesmo texto. Crie pelo menos 3 variações." : "Poucas variações. O ideal é 3 ou mais.")
  if (ritmo.intervaloMin < 40) ponto(ritmo.intervaloMin < 25 ? "alto" : "medio", `Intervalo mínimo curto (${ritmo.intervaloMin} s). Prefira 60 s ou mais.`)
  if (ritmo.limiteDiario > 80 && total > 80) ponto(ritmo.limiteDiario > 150 ? "alto" : "medio", `Até ${ritmo.limiteDiario} mensagens por dia. Suba o volume aos poucos, principalmente em número novo.`)
  if (diasUsados < 3 && total > AQUECIMENTO[0] && !ritmo.aquecer) ponto("medio", "Este número quase não fez disparos ainda. Ligue o aquecimento para começar com poucos por dia.")
  if (mensagens.some((m) => /https?:\/\/|www\./i.test(m))) ponto("medio", "Há link no texto. Link para quem não espera aumenta as denúncias.")
  if (!mensagens.every((m) => /\bsair\b/i.test(m))) ponto("medio", 'Falta dizer como sair em alguma variação. Ex.: "Responda SAIR para não receber mais".')
  const nivel = pontos.some((p) => p.nivel === "alto") ? "alto" : pontos.length > 1 ? "medio" : "baixo"
  return { nivel, pontos, combinacoes: n }
}

// ——— Pessoas ———
/** Chave única da pessoa: telefone com 9º dígito ou, sem telefone, o JID @lid. */
function chaveDoContato(c) {
  const fone = canonicalBrazilMobileDigits(c?.phone) || canonicalBrazilMobileDigits(phoneDigitsFromJid(c?.remoteJid))
  return fone || lidDoContato(c)
}
function lidDoContato(c) {
  if (/@lid$/i.test(c?.remoteJid || "")) return c.remoteJid
  return c?.lidJid || null
}

const SAIDA = [
  /^(quero |eu quero )?(sair|parar|pare|stop|descadastrar|descadastre|me descadastr[ae]|sair da lista)$/,
  /^me (tir[ae]|remov[ae])( d(a|essa|esta) lista)?$/,
  /^(eu )?nao quero (mais )?receber( mais)?( (essas |suas |as )?(mensage(m|ns)|msgs?|nada|isso|promocoes))?$/,
  /^(para|pare|parem) de (me )?(mandar|enviar)( mais)?( (essas )?(mensage(m|ns)|msgs?|isso))?$/,
]
/** Só a mensagem inteira conta: "quero sair do aluguel" não é descadastro. */
function pediuParaSair(texto) {
  const t = String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^por favor /, "")
    .replace(/( por favor| pf| obrigad[oa])+$/, "")
  return SAIDA.some((r) => r.test(t))
}

module.exports = {
  MAX_DESTINOS, MAX_POR_DIA, RITMOS, AQUECIMENTO, limiteDoDia, publicoSchema, mensagemSchema, mensagensSchema, ritmoSchema,
  entre, embaralhar, distribuirVariantes, montarTexto, contarCombinacoes,
  inicioDoDia, dentroDaJanela, proximaJanela, amanha, preverTermino, avaliarRisco,
  chaveDoContato, lidDoContato, pediuParaSair,
}

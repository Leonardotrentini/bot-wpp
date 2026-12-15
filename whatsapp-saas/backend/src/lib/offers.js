/**
 * Ofertas com roteiro por etapas (Fase 4) — parte comum ao construtor de agentes e ao SDR Vesto v2.
 *
 * Só contas e texto: sem banco e sem envio. Lista vazia (o padrão) não muda nada em nenhum dos dois.
 * A oferta aponta para uma regra de passagem (Fase 3), que é quem avisa a pessoa quando o lead aceita:
 *  - oferta fora do ar → a regra ligada a ela também não vale;
 *  - oferta com preço → a regra só vale depois que o preço foi enviado ao lead.
 */

const { contemTexto } = require("./handoffRules")

const ESTADOS = ["desligada", "teste", "ligada"]
const MAX_OFERTAS = 10
const MAX_ETAPAS = 8
const VARIAVEIS = ["preco", "parcelas", "oferta"]

const etapaBase = () => ({ nome: "", objetivo: "", texto: "", pergunta: "", avancar: "" })
const faqBase = () => ({ pergunta: "", resposta: "" })
const objecaoBase = () => ({ objecao: "", resposta: "" })
/** substitui: só o SDR usa ("downsell" = entra no lugar do texto fixo da consultoria). */
const ofertaBase = () => ({
  key: "",
  nome: "",
  estado: "desligada",
  paraQuem: "",
  preco: null,
  parcelas: 1,
  inclui: [],
  etapas: [],
  precoAntes: "",
  faq: [],
  objecoes: [],
  nuncaPrometer: [],
  regra: "",
  substitui: [],
})

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v)
const texto = (v) => (typeof v === "string" ? v.trim() : "")
const lista = (v) => (Array.isArray(v) ? v : [])
const textos = (v) => lista(v).map(texto).filter(Boolean)

/** Completa com o padrão e sempre na mesma ordem (a comparação depende disso). Campo desconhecido fica, para validar() acusar. */
function completar(raw) {
  const merge = (base, over) => {
    if (!isObj(over)) return over === undefined || over === null ? base : over
    const out = {}
    for (const k of Object.keys(base)) {
      const v = over[k]
      out[k] = v === undefined || v === null ? base[k] : typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : v
    }
    for (const k of Object.keys(over)) if (!(k in base)) out[k] = over[k]
    return out
  }
  const o = merge(ofertaBase(), raw)
  if (!isObj(o)) return o
  for (const [k, base] of [["etapas", etapaBase], ["faq", faqBase], ["objecoes", objecaoBase]]) {
    if (Array.isArray(o[k])) o[k] = o[k].map((x) => merge(base(), x))
  }
  for (const k of ["inclui", "nuncaPrometer", "substitui"]) {
    if (Array.isArray(o[k])) o[k] = o[k].map((x) => (typeof x === "string" ? x.trim() : x)).filter((x) => x !== "")
  }
  // "1.497,00" escrito à mão vira número.
  for (const k of ["preco", "parcelas"]) {
    if (typeof o[k] !== "string") continue
    const t = o[k].replace(/r\$|\s/gi, "")
    const n = t === "" ? null : Number(/,/.test(t) || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "").replace(",", ".") : t)
    o[k] = n === null ? ofertaBase()[k] : Number.isFinite(n) ? n : o[k]
  }
  return o
}

const noAr = (o, { teste = false } = {}) => o?.estado === "ligada" || (teste && o?.estado === "teste")
/** Ofertas que valem agora. "Só testes" entra apenas no "Testar". */
const ativas = (ofertas, opts) => lista(ofertas).filter((o) => noAr(o, opts))
/** Lista como o "Testar" a enxerga: "só testes" conta como ligada. */
const paraTeste = (ofertas) => lista(ofertas).map((o) => (o?.estado === "teste" ? { ...o, estado: "ligada" } : o))

// ───────────────────────── preço ─────────────────────────

const temPreco = (o) => typeof o?.preco === "number" && o.preco > 0
const dinheiro = (n) => `R$${Number(n).toLocaleString("pt-BR", Number.isInteger(n) ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** Jeitos de o preço aparecer nas nossas mensagens: 1497 → "1497" e "1.497". */
function formasDoPreco(n) {
  const fmt = dinheiro(n).slice(2)
  return [...new Set([fmt, fmt.replace(/\./g, "")])]
}
const textoPreco = (o) => `${dinheiro(o.preco)}${o.parcelas > 1 ? ` em até ${o.parcelas}x` : " à vista"}`

const preencher = (t, o) =>
  texto(t).replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k) =>
    k === "preco" ? (temPreco(o) ? dinheiro(o.preco) : "") : k === "parcelas" ? String(o.parcelas || 1) : k === "oferta" ? texto(o.nome) : m,
  )

// ───────────────────────── ligação com as regras ─────────────────────────

/**
 * Regras que valem agora, dadas as ofertas. Regra sem oferta passa intacta (o mesmo objeto).
 * substituiPor(oferta) = ferramentas que a regra do aceite tira do caminho (só o SDR usa).
 */
function regrasComOfertas(regras, ofertas, { teste = false, substituiPor = null } = {}) {
  const todas = lista(ofertas)
  if (!todas.length) return regras
  return regras.flatMap((r) => {
    const minhas = todas.filter((o) => o?.regra && o.regra === r.key)
    if (!minhas.length) return [r]
    const vivas = ativas(minhas, { teste })
    if (!vivas.length) return []
    const out = { ...r }
    if ((r.condicao?.tipo || "nenhuma") === "nenhuma" && vivas.every(temPreco)) {
      out.condicao = { tipo: "texto_enviado", valores: [...new Set(vivas.flatMap((o) => formasDoPreco(o.preco)))] }
    }
    const extra = substituiPor ? vivas.flatMap(substituiPor) : []
    if (extra.length) out.substitui = [...new Set([...lista(r.substitui), ...extra])]
    return [out]
  })
}

// ───────────────────────── o que o modelo lê ─────────────────────────

/** acao(regra) = como o modelo aciona a regra do aceite neste sistema; null = sem ferramentas nesta resposta. */
function textoOferta(o, { acao = null } = {}) {
  const f = (t) => preencher(t, o).replace(/\s*\n\s*/g, "\n   ")
  const L = [`## Oferta: ${o.nome}`]
  if (texto(o.paraQuem)) L.push(`Para quem: ${f(o.paraQuem)}`)
  L.push(temPreco(o) ? `Preço: ${textoPreco(o)}. Nunca diga outro valor nem dê desconto.` : "Preço: não definido. Não diga valor nenhum; se perguntarem, diga que vai confirmar.")
  if (textos(o.inclui).length) L.push(`Inclui: ${textos(o.inclui).map(f).join(" · ")}`)
  const etapas = lista(o.etapas).filter(isObj)
  if (etapas.length) {
    L.push("Roteiro, nesta ordem:")
    etapas.forEach((e, i) => {
      L.push(`${i + 1}. ${texto(e.nome) || `Etapa ${i + 1}`}${texto(e.objetivo) ? ` (objetivo: ${f(e.objetivo)})` : ""}`)
      if (texto(e.texto)) L.push(`   Texto-base: ${f(e.texto)}`)
      if (texto(e.pergunta)) L.push(`   Termine com: ${f(e.pergunta)}`)
      if (texto(e.avancar)) L.push(`   Passe para a próxima quando: ${f(e.avancar)}`)
    })
  }
  if (texto(o.precoAntes)) L.push(`Se perguntar o preço antes da hora: ${f(o.precoAntes)}`)
  const faq = lista(o.faq).filter((x) => texto(x?.pergunta) && texto(x?.resposta))
  if (faq.length) L.push(`Perguntas frequentes (responda com isto, sem inventar):\n${faq.map((x) => `- ${f(x.pergunta)} → ${f(x.resposta)}`).join("\n")}`)
  const obj = lista(o.objecoes).filter((x) => texto(x?.objecao) && texto(x?.resposta))
  if (obj.length) L.push(`Objeções:\n${obj.map((x) => `- "${f(x.objecao)}" → ${f(x.resposta)}`).join("\n")}`)
  if (textos(o.nuncaPrometer).length) L.push(`Nunca prometa: ${textos(o.nuncaPrometer).map(f).join("; ")}.`)
  if (acao && texto(o.regra)) {
    L.push(`Aceite: quando o lead aceitar comprar${temPreco(o) ? ", já sabendo o preço" : ""}, ${acao(o.regra)}. Pedir explicação, perguntar preço ou forma de pagamento, ou dizer que vai pensar NÃO é aceite: responda e siga o roteiro.`)
  }
  return L.join("\n")
}

const COMO_USAR =
  "Ofereça só a oferta que serve para este lead (veja \"Para quem\"). Siga o roteiro na ordem, uma etapa por resposta: olhe na conversa o que você já explicou e continue dali, sem repetir. O texto-base é a referência: adapte ao que o lead disse, sem mudar valores, condições ou o que está incluso."

/** Bloco das ofertas no ar. Vazio quando não há nenhuma. */
function promptOfertas(ofertas, { titulo = "# OFERTAS COM ROTEIRO", teste = false, acao = null } = {}) {
  const on = ativas(ofertas, { teste })
  if (!on.length) return ""
  return [`${titulo}\n${COMO_USAR}`, ...on.map((o) => textoOferta(o, { acao }))].join("\n\n")
}

// ───────────────────────── validação ─────────────────────────

/**
 * Valida uma oferta já completada. Devolve [{ path, msg }].
 * Desligada pode estar pela metade; em "só testes" ou "ligada" precisa estar pronta.
 * regras = regras de passagem [{ key, ativo }] (undefined = não confere a ligação aqui).
 */
function validar(o, { regras, substituiveis = [] } = {}) {
  const errs = []
  const err = (path, msg) => errs.push({ path, msg })
  if (!isObj(o)) return [{ path: "", msg: "Formato inválido." }]

  const desconhecidos = (base, v, p) => Object.keys(v).filter((k) => !(k in base)).forEach((k) => err(p + k, `Campo desconhecido: ${p}${k}.`))
  desconhecidos(ofertaBase(), o, "")
  const str = (path, v, max) => {
    if (typeof v !== "string") return err(path, `${path}: precisa ser texto.`)
    if (v.length > max) return err(path, `${path}: passou de ${max} caracteres.`)
    const ruins = [...v.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]).filter((k) => !VARIAVEIS.includes(k))
    if (ruins.length) err(path, `Variável que não existe na oferta: ${[...new Set(ruins)].map((k) => `{{${k}}}`).join(", ")}. Use ${VARIAVEIS.map((k) => `{{${k}}}`).join(", ")}.`)
    else if (/\{\{\s*preco\s*\}\}/.test(v) && !temPreco(o)) err(path, "Usa {{preco}}, mas a oferta está sem preço.")
  }
  const itens = (path, max, base, limites) => {
    if (!Array.isArray(o[path]) || o[path].some((x) => !isObj(x))) return err(path, `${path}: precisa ser uma lista de itens.`)
    if (o[path].length > max) err(path, `${path}: no máximo ${max}.`)
    o[path].forEach((x, i) => {
      desconhecidos(base(), x, `${path}.${i}.`)
      for (const [k, lim] of Object.entries(limites)) str(`${path}.${i}.${k}`, x[k], lim)
    })
  }

  if (!/^[a-z0-9_]{1,40}$/.test(String(o.key || ""))) err("key", "Chave da oferta: minúsculas, números e _ (até 40).")
  if (!ESTADOS.includes(o.estado)) err("estado", `Estado: use ${ESTADOS.join(", ")}.`)
  str("nome", o.nome, 80)
  if (!texto(o.nome)) err("nome", "Dê um nome à oferta.")
  str("paraQuem", o.paraQuem, 600)
  str("precoAntes", o.precoAntes, 600)
  if (typeof o.regra !== "string") err("regra", "regra: precisa ser a chave de uma regra de passagem.")
  if (o.preco !== null && !(typeof o.preco === "number" && o.preco > 0 && o.preco <= 1_000_000)) err("preco", "Preço: um valor acima de zero, ou vazio se ainda não foi definido.")
  if (!(Number.isInteger(o.parcelas) && o.parcelas >= 1 && o.parcelas <= 36)) err("parcelas", "Parcelas: de 1 a 36.")
  for (const k of ["inclui", "nuncaPrometer"]) {
    if (!Array.isArray(o[k]) || o[k].some((x) => typeof x !== "string") || o[k].length > 20) err(k, `${k}: lista de até 20 textos.`)
    else o[k].forEach((x, i) => str(`${k}.${i}`, x, 200))
  }
  itens("etapas", MAX_ETAPAS, etapaBase, { nome: 80, objetivo: 400, texto: 2000, pergunta: 400, avancar: 400 })
  itens("faq", 30, faqBase, { pergunta: 300, resposta: 1000 })
  itens("objecoes", 30, objecaoBase, { objecao: 300, resposta: 1000 })
  if (!Array.isArray(o.substitui) || o.substitui.some((x) => !substituiveis.includes(x))) {
    err("substitui", substituiveis.length ? `substitui: só pode ser ${substituiveis.join(", ")}.` : "substitui: não existe neste agente.")
  }

  if (errs.length || o.estado === "desligada") return errs
  if (!texto(o.paraQuem)) err("paraQuem", "Diga para quem é a oferta antes de colocar no ar.")
  if (!o.etapas.length) err("etapas", "Escreva pelo menos uma etapa do roteiro.")
  o.etapas.forEach((e, i) => {
    if (!e.texto && !e.objetivo) err(`etapas.${i}.texto`, `Etapa ${i + 1}: escreva o objetivo ou o texto-base.`)
  })
  o.faq.forEach((x, i) => {
    if (!x.pergunta || !x.resposta) err(`faq.${i}.resposta`, `Pergunta frequente ${i + 1}${x.pergunta ? ` ("${x.pergunta}")` : ""} está sem ${x.pergunta ? "resposta" : "pergunta"}.`)
  })
  o.objecoes.forEach((x, i) => {
    if (!x.objecao || !x.resposta) err(`objecoes.${i}.resposta`, `Objeção ${i + 1} está incompleta.`)
  })
  if (regras) {
    const r = regras.find((x) => x.key === o.regra)
    if (!o.regra) err("regra", "Escolha a regra de passagem do aceite. Sem ela, ninguém é avisado quando o lead comprar.")
    else if (!r) err("regra", `A regra de passagem "${o.regra}" não existe.`)
    else if (!r.ativo) err("regra", `A regra de passagem "${r.nome || r.key}" está desligada: ninguém seria avisado quando o lead comprar.`)
  }
  return errs
}

const nomeOuChave = (o) => texto(o?.nome) || texto(o?.key) || "sem nome"

/** Valida a lista toda. Devolve [{ path: "0.preco", msg }] com o nome da oferta na mensagem. */
function validarLista(ofertas, opts = {}) {
  if (!Array.isArray(ofertas)) return [{ path: "", msg: "Ofertas: precisa ser uma lista." }]
  const errs = []
  if (ofertas.length > MAX_OFERTAS) errs.push({ path: "", msg: `No máximo ${MAX_OFERTAS} ofertas.` })
  const keys = new Set()
  ofertas.forEach((o, i) => {
    for (const e of validar(o, opts)) errs.push({ path: e.path ? `${i}.${e.path}` : String(i), msg: `Oferta "${nomeOuChave(o)}": ${e.msg}` })
    if (o?.key && keys.has(o.key)) errs.push({ path: `${i}.key`, msg: `Oferta "${nomeOuChave(o)}": chave repetida (${o.key}).` })
    keys.add(o?.key)
  })
  return errs
}

/** Coisas que não impedem de salvar, mas costumam ser engano. Só olha ofertas em teste ou ligadas. */
function avisos(ofertas, regras = []) {
  const out = []
  lista(ofertas).forEach((o, i) => {
    if (!noAr(o, { teste: true }) || !temPreco(o)) return
    const livres = [o.precoAntes, ...textos(o.inclui), ...lista(o.etapas).flatMap((e) => [e.texto, e.pergunta, e.objetivo]), ...lista(o.faq).map((x) => x.resposta), ...lista(o.objecoes).map((x) => x.resposta)].map(texto).join("\n")
    const doPreco = [o.preco, o.preco / (o.parcelas || 1)].map((n) => Math.round(n * 100))
    const outros = [...livres.matchAll(/r\$\s*(\d[\d.]*(?:,\d{1,2})?)/gi)]
      .filter((m) => !/^\s*(mil|k)\b/i.test(livres.slice(m.index + m[0].length)))
      .map((m) => m[1].replace(/\.$/, ""))
      .filter((v) => !doPreco.includes(Math.round(Number(v.replace(/\./g, "").replace(",", ".")) * 100)))
    if (outros.length) out.push({ path: String(i), msg: `Oferta "${nomeOuChave(o)}": o texto cita R$ ${[...new Set(outros)].join(", R$ ")}, mas o preço é ${dinheiro(o.preco)}. Use {{preco}} para não divergir.` })
    const r = regras.find((x) => x.key === o.regra)
    const valores = r?.condicao?.tipo === "texto_enviado" ? lista(r.condicao.valores) : []
    const frase = `${livres}\n${formasDoPreco(o.preco).join("\n")}`
    if (valores.length && !valores.some((v) => contemTexto(preencher(frase, o), v))) {
      out.push({ path: String(i), msg: `Oferta "${nomeOuChave(o)}": a regra "${r.nome || r.key}" só vale depois de enviar "${valores.join('" ou "')}", e isso não aparece na oferta. Ninguém seria avisado do aceite.` })
    }
  })
  return out
}

module.exports = {
  ESTADOS,
  VARIAVEIS,
  ofertaBase,
  completar,
  noAr,
  ativas,
  paraTeste,
  dinheiro,
  formasDoPreco,
  regrasComOfertas,
  promptOfertas,
  validarLista,
  avisos,
}

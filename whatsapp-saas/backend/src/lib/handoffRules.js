/**
 * Regras de passagem editáveis (Fase 3) — parte comum ao construtor de agentes e ao SDR Vesto v2.
 *
 * A base é o `humano.gatilhos` do construtor. Aqui ficam só os campos novos, com padrão neutro: regra sem
 * eles funciona exatamente como antes. Sem banco e sem envio (isso fica em handoffRuns.js), para o
 * atendimento, o "Testar" e a prévia usarem as mesmas contas.
 */

const { parts, inHourWindow, clampToWindow } = require("./agents/timeutil")

const TZ = "America/Sao_Paulo"
const CONDICOES = ["nenhuma", "texto_enviado", "tag"]
const MAX_LEMBRETES = 5
const KEY_RE = /^[a-z][a-z_]{1,30}$/
/** Variáveis que o sistema preenche sozinho: não podem virar nome de dado da regra. */
const VARS_SISTEMA = [
  "nome", "telefone", "whatsapp", "motivo", "regra", "estagio", "etapa", "ultimo_trecho", "frase_lead", "resumo",
  "link", "urgencia", "agente", "empresa", "responsavel", "quando", "dado", "valor",
]
/** Outros parâmetros que as ferramentas já têm. */
const PARAMS_FIXOS = ["gatilho", "pedido", "cep"]

const COLETA_AVISO = "✅ *{{regra}}*: {{dado}} = {{valor}}\n👤 {{nome}} · {{telefone}}\n💬 \"{{frase_lead}}\"\n🔗 {{link}}"

/** Campos novos da regra, todos neutros. Vai dentro do gatilho do construtor e da regra do SDR. */
const extrasRegra = () => ({ naoDispara: [], condicao: { tipo: "nenhuma", valores: [] }, dados: [] })
const extrasAcao = () => ({
  mensagemForaHorario: "",
  aviso: "",
  coletar: { ativo: false, chave: "", nome: "", opcoes: [], aviso: "", mensagemJaInformado: "" },
  lembretes: { ativo: false, minutos: [15, 60], inicio: 8, fim: 23 },
})

const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim()

const texto = (v) => String(v ?? "").trim()
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// ───────────────────────── condição prévia ─────────────────────────

/** "497" acha "R$ 497" e "497,00", mas não "1497", "1.497" nem "4970". */
function contemTexto(body, procurado) {
  const limpa = (s) => norm(s).replace(/r\$\s*/g, "r$")
  const alvo = limpa(procurado)
  if (!alvo) return false
  const antes = /^\d/.test(alvo) ? "(?<!\\d)(?<!\\d[.,])" : ""
  const depois = /\d$/.test(alvo) ? "(?!\\d)(?!\\.\\d{3})" : ""
  return new RegExp(antes + escapeRe(alvo) + depois).test(limpa(body))
}

const temCondicao = (regra) => ["texto_enviado", "tag"].includes(regra?.condicao?.tipo)

/** A condição prévia já aconteceu nesta conversa? enviados = textos que NÓS mandamos; tags = do contato. */
function condicaoCumprida(regra, { enviados = [], tags = [] } = {}) {
  if (!temCondicao(regra)) return true
  const valores = (regra.condicao.valores || []).filter((v) => texto(v))
  if (regra.condicao.tipo === "texto_enviado") return enviados.some((b) => valores.some((v) => contemTexto(b, v)))
  const minhas = tags.map(norm)
  return valores.some((v) => minhas.includes(norm(v)))
}

function textoCondicao(regra) {
  if (!temCondicao(regra)) return ""
  const v = (regra.condicao.valores || []).map((x) => `"${x}"`).join(" ou ")
  return regra.condicao.tipo === "texto_enviado" ? `já termos enviado ao lead ${v}` : `o contato ter a tag ${v}`
}

const erroCondicao = (regra) =>
  `A regra "${regra.nome || regra.key}" só vale depois de ${textoCondicao(regra)}, e isso ainda não aconteceu. Ninguém foi avisado. Continue atendendo o lead normalmente, sem dizer que vai passar para alguém.`

// ───────────────────────── o que o modelo lê ─────────────────────────

/** Complemento da descrição da regra. Vazio quando nenhum campo novo é usado (prompt igual ao de antes). */
function instrucoesExtras(regra) {
  const L = []
  const nao = (regra.naoDispara || []).filter((x) => texto(x))
  if (nao.length) L.push(`NÃO use nestes casos (continue a conversa): ${nao.map((x) => `"${x}"`).join("; ")}.`)
  if (temCondicao(regra)) L.push(`Só vale depois de ${textoCondicao(regra)}.`)
  const ds = dadosDaRegra(regra)
  if (ds.length) L.push(`Preencha só com o que o lead disse (senão deixe vazio): ${ds.map((d) => d.chave).join(", ")}.`)
  return L.map((l) => `\n  ${l}`).join("")
}

/** Dados que o modelo preenche ao acionar a regra: os da regra + o que ela coleta. */
function dadosDaRegra(regra) {
  const out = []
  for (const d of regra.dados || []) if (texto(d.chave)) out.push({ chave: d.chave, nome: d.nome || d.chave })
  const c = regra.acao?.coletar
  if (c?.ativo && c.chave && !out.some((d) => d.chave === c.chave)) out.push({ chave: c.chave, nome: c.nome || c.chave, opcoes: nomesOpcoes(c) })
  return out
}

/** Parâmetros extras da ferramenta, somando todas as regras ligadas. */
function parametrosExtras(regras) {
  const props = {}
  for (const r of regras) {
    for (const d of dadosDaRegra(r)) {
      if (PARAMS_FIXOS.includes(d.chave) || props[d.chave]) continue
      props[d.chave] = { type: "string", description: `${d.nome}${d.opcoes?.length ? ` (${d.opcoes.join(" ou ")})` : ""}. Só se o lead disse; senão deixe vazio.` }
    }
  }
  return props
}

const VAZIO_RE = /^(-+|n\/?a|nao (informad|sei|diss|mencion|consta)\w*.*|nenhum\w*|desconhecid\w*|vazi\w*|null|undefined|a definir|sem informacao)$/

/** Valores que o modelo mandou, sem "não informado" e afins. */
function lerDados(regra, args = {}) {
  const out = {}
  for (const d of dadosDaRegra(regra)) {
    const v = texto(args[d.chave]).replace(/\s+/g, " ").slice(0, 200)
    out[d.chave] = v && !VAZIO_RE.test(norm(v)) ? v : ""
  }
  return out
}

// ───────────────────────── coleta de um dado ─────────────────────────

/** Opção no painel: "Cartão" ou "Cartão|crédito|débito" (a primeira é o nome, as outras são sinônimos). */
const opcoesDe = (coletar) =>
  (coletar?.opcoes || [])
    .map((o) => String(o).split("|").map((x) => x.trim()).filter(Boolean))
    .filter((o) => o.length)
const nomesOpcoes = (coletar) => opcoesDe(coletar).map((o) => o[0])

/**
 * O texto do lead responde o dado? Devolve o valor ou null.
 * Com opções: o nome da opção citada; se citou mais de uma ou negou alguma, a frase como ele escreveu.
 * Sem opções: a própria frase.
 */
function valorColetado(coletar, fala) {
  const frase = texto(fala).replace(/\s+/g, " ").slice(0, 200)
  if (!frase) return null
  const ops = opcoesDe(coletar)
  if (!ops.length) return frase
  const t = ` ${norm(frase).replace(/[^a-z0-9]+/g, " ").trim()} `
  const achou = ops.filter((o) => o.some((s) => t.includes(` ${norm(s).replace(/[^a-z0-9]+/g, " ").trim()} `)))
  if (!achou.length) return null
  return achou.length > 1 || t.includes(" nao ") ? frase : achou[0][0]
}

// ───────────────────────── textos ─────────────────────────

const preencher = (t, vars) => String(t || "").replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, k) => (vars[k] != null && vars[k] !== "" ? String(vars[k]) : ""))

/** Preenche o modelo; linha com variáveis e todas vazias some. */
function preencherLinhas(tpl, vars) {
  const lines = []
  for (const line of String(tpl || "").split("\n")) {
    const keys = [...line.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map((m) => m[1])
    if (keys.length && keys.every((k) => vars[k] == null || String(vars[k]).trim() === "")) continue
    lines.push(preencher(line, vars).replace(/\s*[·|–-]\s*$/, ""))
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

/** Mensagem ao lead quando ele já deu o dado que a regra coletaria. Vazia = usa a mensagem normal (que pergunta). */
function mensagemJaInformado(regra, valor) {
  if (!temColeta(regra) || !valor) return ""
  const col = regra.acao.coletar
  // Com opções, "pix ou cartão, tanto faz" e "cartão não" ainda não são uma escolha: aí a pergunta continua valendo.
  if (nomesOpcoes(col).length && !nomesOpcoes(col).includes(valor)) return ""
  return texto(col.mensagemJaInformado)
}

function avisoColeta(regra, vars) {
  return preencherLinhas(texto(regra.acao.coletar.aviso) || COLETA_AVISO, vars)
}

function textoLembrete({ aviso, n, total, desde, now }) {
  const min = Math.max(1, Math.round((now - desde) / 60000))
  const ha = min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`
  return `⏰ Lembrete ${n} de ${total}: o lead está esperando há ${ha}\n\n${aviso}`
}

// ───────────────────────── lembretes ─────────────────────────

function listaMinutos(l) {
  return [...new Set((l?.minutos || []).map(Number).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
}

const temLembretes = (regra) => Boolean(regra?.acao?.lembretes?.ativo && listaMinutos(regra.acao.lembretes).length)
/** A mensagem ao lead diz que alguém vai voltar a falar com ele? */
const prometeRetorno = (regra) =>
  /\b(j[áa] (te|lhe) (chamo|chama|chamamos|retorno|respondo|mando|aviso)|te (retorno|chamo)|vou te (chamar|retornar|responder|mandar)|vai te (chamar|retornar|responder)|algu[ée]m .{0,40}(fala|chama|retorna|responde)|entra(r)? em contato|retornamos|te chamamos)/i.test(
    [regra?.acao?.mensagem, regra?.acao?.mensagemForaHorario].filter(Boolean).join("\n"),
  )
const temColeta = (regra) => Boolean(regra?.acao?.coletar?.ativo && regra.acao.coletar.chave)
const janelaDe = (l) => ({ inicio: Number(l.inicio), fim: Number(l.fim) })
const dentroDaJanela = (l, date, tz = TZ) => Number(l.inicio) === Number(l.fim) || inHourWindow(date, janelaDe(l), tz)

/**
 * Horário do lembrete nº `indice` (0 = primeiro). `anterior` = hora do aviso (primeiro) ou do lembrete anterior.
 * Fora da janela espera a abertura; os seguintes mantêm a distância entre eles.
 * Ex.: 15 e 60 min, 8h–23h, aviso às 2h → 8h00 e 8h45.
 */
function horaLembrete(lembretes, indice, anterior, tz = TZ) {
  const m = listaMinutos(lembretes)
  if (indice >= m.length) return null
  const at = new Date(new Date(anterior).getTime() + (m[indice] - (indice ? m[indice - 1] : 0)) * 60000)
  return dentroDaJanela(lembretes, at, tz) ? at : clampToWindow(at, janelaDe(lembretes), { tz })
}

/** Todos os horários previstos (para "Testar" e prévia). */
function previsaoLembretes(regra, now, tz = TZ) {
  if (!temLembretes(regra)) return []
  const out = []
  let t = now
  for (let i = 0; i < listaMinutos(regra.acao.lembretes).length; i += 1) {
    t = horaLembrete(regra.acao.lembretes, i, t, tz)
    const p = parts(t, tz)
    out.push(`${String(p.d).padStart(2, "0")}/${String(p.mo).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`)
  }
  return out
}

// ───────────────────────── validação ─────────────────────────

const ehTexto = (v) => typeof v === "string"
const ehLista = (v) => Array.isArray(v)

/**
 * Valida os campos novos de uma regra já completa. extras = variáveis próprias do sistema que a usa.
 * Devolve [{ path, msg }] com path relativo à regra.
 */
function validarExtras(r, { variaveis = [] } = {}) {
  const errs = []
  const err = (path, msg) => errs.push({ path, msg })
  const a = r.acao || {}

  if (!ehLista(r.naoDispara) || r.naoDispara.some((x) => !ehTexto(x))) err("naoDispara", "O que não dispara precisa ser uma lista de textos.")
  else if (r.naoDispara.length > 20 || r.naoDispara.some((x) => x.length > 200)) err("naoDispara", "No máximo 20 exemplos de até 200 caracteres.")

  const c = r.condicao || {}
  if (!CONDICOES.includes(c.tipo)) err("condicao.tipo", `Condição prévia: use ${CONDICOES.join(", ")}.`)
  else if (!ehLista(c.valores) || c.valores.some((x) => !ehTexto(x))) err("condicao.valores", "Condição prévia: os valores precisam ser uma lista de textos.")
  else if (temCondicao(r) && !c.valores.some((x) => texto(x))) err("condicao.valores", c.tipo === "tag" ? "Condição prévia: escolha a tag." : "Condição prévia: escreva o texto que precisa ter sido enviado (ex.: 497).")

  const dados = ehLista(r.dados) ? r.dados : null
  if (!dados) err("dados", "Dados da regra: precisa ser uma lista.")
  const chaves = new Set()
  const checaChave = (path, k, repetida) => {
    if (!KEY_RE.test(String(k || ""))) err(path, "Chave do dado: minúsculas e _ , de 2 a 31 letras (ex.: pagamento).")
    else if (VARS_SISTEMA.includes(k) || PARAMS_FIXOS.includes(k)) err(path, `"${k}" já é preenchido pelo sistema; use outro nome.`)
    else if (repetida) err(path, `Dado repetido: ${k}.`)
  }
  if (dados && dados.length > 10) err("dados", "No máximo 10 dados por regra.")
  for (const [i, d] of (dados || []).entries()) {
    checaChave(`dados.${i}.chave`, d?.chave, chaves.has(d?.chave))
    chaves.add(d?.chave)
  }

  const col = a.coletar || {}
  if (col.ativo) {
    checaChave("acao.coletar.chave", col.chave, false)
    chaves.add(col.chave)
    if (a.parar === false) err("acao.coletar.ativo", "Para coletar um dado, o agente precisa parar no resto: escolha parar ou coletar.")
    if (!ehLista(col.opcoes) || col.opcoes.some((x) => !ehTexto(x))) err("acao.coletar.opcoes", "Opções do dado: precisa ser uma lista de textos.")
    if (!texto(a.mensagem)) err("acao.mensagem", "Para coletar um dado, a mensagem ao lead precisa fazer a pergunta.")
  }

  const l = a.lembretes || {}
  if (l.ativo) {
    const m = listaMinutos(l)
    if (!m.length || m.length > MAX_LEMBRETES || m.length !== (l.minutos || []).length) err("acao.lembretes.minutos", `Lembretes: de 1 a ${MAX_LEMBRETES} tempos diferentes, em minutos.`)
    else if (m[0] < 1 || m[m.length - 1] > 2880) err("acao.lembretes.minutos", "Lembretes: de 1 minuto a 48 horas (2880).")
  }
  for (const k of ["inicio", "fim"]) {
    if (!Number.isInteger(l[k]) || l[k] < 0 || l[k] > 24) err(`acao.lembretes.${k}`, "Horário: hora inteira de 0 a 24.")
  }

  // Variável que não existe sairia vazia para o responsável sem ninguém perceber.
  const ok = new Set([...VARS_SISTEMA, ...variaveis, ...chaves])
  for (const [path, t, max] of [
    ["acao.aviso", a.aviso, 2000],
    ["acao.coletar.aviso", col.aviso, 2000],
    ["acao.mensagemForaHorario", a.mensagemForaHorario, 1000],
    ["acao.coletar.mensagemJaInformado", col.mensagemJaInformado ?? "", 1000],
  ]) {
    if (!ehTexto(t)) {
      err(path, "Precisa ser texto.")
      continue
    }
    if (t.length > max) err(path, `Passou do limite de ${max} caracteres.`)
    const ruins = [...t.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]).filter((k) => !ok.has(k))
    if (ruins.length) err(path, `Variável que não existe: ${[...new Set(ruins)].map((k) => `{{${k}}}`).join(", ")}.`)
  }
  return errs
}

module.exports = {
  TZ,
  CONDICOES,
  VARS_SISTEMA,
  COLETA_AVISO,
  extrasRegra,
  extrasAcao,
  contemTexto,
  temCondicao,
  condicaoCumprida,
  erroCondicao,
  instrucoesExtras,
  dadosDaRegra,
  parametrosExtras,
  lerDados,
  nomesOpcoes,
  valorColetado,
  preencher,
  preencherLinhas,
  avisoColeta,
  mensagemJaInformado,
  textoLembrete,
  listaMinutos,
  temLembretes,
  prometeRetorno,
  temColeta,
  dentroDaJanela,
  horaLembrete,
  previsaoLembretes,
  validarExtras,
}

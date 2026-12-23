/** Regras do checklist diário: o que entra, com que prioridade e quantos pontos vale. Sem banco, só contas. */

const HORA = 3_600_000
const DIA = 24 * HORA
const LIMITE_DIA = 25
/** Os urgentes não podem ocupar a lista toda. */
const LIMITE_URGENTES = 15
/** Menos tarefas que isto não rende bônus de lista fechada. */
const MINIMO_BONUS = 3

/** Ordem do objeto = ordem dentro da mesma prioridade. */
const REGRAS = {
  prometido: { prioridade: 1, pontos: 20, titulo: "Dar o retorno prometido", ajuda: "O agente de IA avisou que uma pessoa responderia." },
  sem_resposta: { prioridade: 1, pontos: 15, titulo: "Responder o contato", ajuda: "O contato falou por último e ninguém da equipe respondeu." },
  ligacao: { prioridade: 1, pontos: 20, titulo: "Fazer a call marcada", ajuda: "Call marcada para hoje.", livre: true },
  lembrete: { prioridade: 2, pontos: 15, titulo: "Cumprir o lembrete", ajuda: "Lembrete marcado para hoje.", livre: true },
  orcamento_vencendo: { prioridade: 2, pontos: 15, titulo: "Fechar antes de o orçamento vencer", ajuda: "Orçamento enviado que vence hoje ou nos próximos 2 dias." },
  orcamento_parado: { prioridade: 2, pontos: 15, titulo: "Retomar o orçamento", ajuda: "Orçamento sem compra e sem conversa há 2 dias ou mais." },
  qualificado_parado: { prioridade: 2, pontos: 10, titulo: "Mandar proposta ao qualificado", ajuda: "Contato qualificado, sem orçamento e parado há 2 dias ou mais." },
  analise: { prioridade: 2, pontos: 10, titulo: "Dar o próximo passo", ajuda: "Tarefa que a IA encontrou lendo as conversas (só nas empresas de atacado)." },
  pos_venda: { prioridade: 3, pontos: 10, titulo: "Fazer o pós-venda", ajuda: "Comprou de 7 a 14 dias atrás e não teve conversa nos últimos 5 dias." },
  recompra: { prioridade: 3, pontos: 10, titulo: "Oferecer recompra", ajuda: "Última compra de 30 a 60 dias atrás, sem conversa há 15 dias." },
  retomar: { prioridade: 3, pontos: 5, titulo: "Retomar a conversa", ajuda: "Contato que respondeu e parou de 3 a 14 dias atrás." },
}

/** A IA melhora o texto destas, mas não tira da lista nem rebaixa: alguém marcou ou prometeu. */
const FIXAS = new Set(["prometido", "ligacao", "lembrete"])

/** Em que ponto da venda está o cliente, segundo a IA. */
const SITUACOES = {
  novo: "Primeiro contato",
  escolhendo: "Escolhendo produtos",
  falta_dado: "Falta dado para orçar",
  orcamento: "Orçamento enviado",
  pagamento: "Aguardando pagamento",
  pedido: "Pedido em andamento",
  parou: "Parou de responder",
  pos_venda: "Já comprou",
}

/** Conversas que a IA lê por vendedor a cada manhã, e quantas vagas ficam para quem já tem orçamento ou é qualificado. */
const LIMITE_ANALISE = 80
const VAGAS_NEGOCIO = 40

/** Resultados que também valem pontos no mês. */
const RESULTADOS = {
  venda: { pontos: 50, titulo: "Venda registrada", campo: "vendas" },
  orcamento: { pontos: 10, titulo: "Orçamento feito", campo: "orcamentos" },
  qualificado: { pontos: 5, titulo: "Contato qualificado", campo: "qualificados" },
  lista_fechada: { pontos: 30, titulo: "Lista do dia fechada" },
}

const PONTOS_PADRAO = Object.fromEntries([...Object.entries(REGRAS), ...Object.entries(RESULTADOS)].map(([k, r]) => [k, r.pontos]))

function lerPontos(salvos) {
  const out = { ...PONTOS_PADRAO }
  for (const k of Object.keys(out)) if (Number.isInteger(salvos?.[k])) out[k] = salvos[k]
  return out
}

function ha(ms) {
  if (ms < HORA) return "há menos de 1 h"
  if (ms < DIA) return `há ${Math.floor(ms / HORA)} h`
  const d = Math.floor(ms / DIA)
  return d === 1 ? "há 1 dia" : `há ${d} dias`
}

const horaSp = (d) => new Date(d).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" })
const diaSp = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })
const brl = (v) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v)
const tempo = (d) => (d ? new Date(d).getTime() : null)

/**
 * A tarefa mais importante deste contato, ou null.
 * c: ultimaLead, ultimaHumana, ultimaMensagem, ia, semInsistir, qualificado, compraEm, orcamentoEm, orcamentoValor,
 *    orcamentoVence, prometidoEm, prometidoMotivo, lembreteEm, lembreteTipo, lembreteNota
 * peso: o maior vem primeiro dentro da mesma regra.
 */
function classificar(c, agora) {
  const t = agora.getTime()
  const parado = t - (tempo(c.ultimaMensagem) ?? 0)
  const compra = tempo(c.compraEm)
  const orcado = tempo(c.orcamentoEm)
  const vence = tempo(c.orcamentoVence)
  const lead = tempo(c.ultimaLead)
  const humana = tempo(c.ultimaHumana)
  const tarefa = (regra, detalhe, peso = 0) => ({ regra, detalhe: detalhe.slice(0, 200), peso })

  if (c.prometidoEm) return tarefa("prometido", `${c.prometidoMotivo || "Pediu uma pessoa"}, ${ha(t - tempo(c.prometidoEm))}`, tempo(c.prometidoEm))
  if (c.lembreteEm) {
    const call = c.lembreteTipo === "call"
    const passou = tempo(c.lembreteEm) < t
    const quando = `${passou ? `Era para ${diaSp(c.lembreteEm) === diaSp(agora) ? "hoje" : "ontem"}` : "Hoje"} às ${horaSp(c.lembreteEm)}`
    return tarefa(call ? "ligacao" : "lembrete", c.lembreteNota ? `${quando}: ${c.lembreteNota}` : quando, -tempo(c.lembreteEm))
  }
  // Com a IA atendendo, quem responde é ela; se ela pediu uma pessoa, a regra acima já pegou.
  if (c.ia) return null
  if (lead && t - lead <= 7 * DIA && (humana == null || lead > humana)) {
    return tarefa("sem_resposta", `Esperando ${ha(t - lead)}`, lead)
  }
  // Daqui para baixo é a gente que puxa assunto: quem pediu para sair, recusou ou foi perdido fica de fora.
  if (c.semInsistir) return null
  // Compra depois do orçamento encerra o orçamento.
  if (orcado && !(compra && compra >= orcado)) {
    const valor = c.orcamentoValor > 0 ? `Orçamento de ${brl(c.orcamentoValor)}` : "Orçamento"
    if (vence && vence >= t && vence - t <= 3 * DIA && parado >= 12 * HORA) return tarefa("orcamento_vencendo", `${valor} vence em ${new Date(vence).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" })}`, -vence)
    if (parado >= 2 * DIA && t - orcado <= 30 * DIA) return tarefa("orcamento_parado", `${valor}, sem conversa ${ha(parado)}`, c.orcamentoValor || 0)
  }
  if (c.qualificado && !compra && !orcado && parado >= 2 * DIA && parado <= 21 * DIA) return tarefa("qualificado_parado", `Qualificado, sem conversa ${ha(parado)}`, -parado)
  if (compra) {
    const desde = t - compra
    if (desde >= 7 * DIA && desde <= 14 * DIA && parado >= 5 * DIA) return tarefa("pos_venda", `Comprou ${ha(desde)}`, compra)
    if (desde >= 30 * DIA && desde <= 60 * DIA && parado >= 15 * DIA) return tarefa("recompra", `Última compra ${ha(desde)}`, compra)
    return null
  }
  if (!orcado && lead && humana && parado >= 3 * DIA && parado <= 14 * DIA) return tarefa("retomar", `Sem conversa ${ha(parado)}`, -parado)
  return null
}

const ORDEM = Object.keys(REGRAS)

/** Quem a IA lê: compromissos, negócios em aberto, quem espera resposta e o resto que se mexeu há pouco. */
function escolherParaAnalise(candidatos, agora) {
  const parado = (c) => agora.getTime() - (tempo(c.ultimaMensagem) ?? 0)
  const grupos = [[], [], [], []]
  for (const c of candidatos) {
    const regra = classificar(c, agora)?.regra
    if (FIXAS.has(regra)) grupos[0].push(c)
    else if (c.ia || (c.semInsistir && regra !== "sem_resposta") || !c.ultimaLead) continue
    else if ((c.orcamentoEm || c.qualificado) && !(c.compraEm && c.compraEm >= (c.orcamentoEm || 0)) && parado(c) <= 30 * DIA) grupos[1].push(c)
    else if (regra === "sem_resposta") grupos[2].push(c)
    else if (regra || parado(c) <= 14 * DIA) grupos[3].push(c)
  }
  for (const g of grupos) g.sort((a, b) => parado(a) - parado(b))
  const [fixas, negocios, esperando, resto] = grupos
  return [...fixas, ...negocios.slice(0, VAGAS_NEGOCIO), ...esperando, ...resto, ...negocios.slice(VAGAS_NEGOCIO)].slice(0, LIMITE_ANALISE)
}

/** Junta a regra com o que a IA leu. Sem análise, vale a regra; com análise, a IA decide, menos nas fixas. */
function juntar(c, tarefa, analise, pontos) {
  const fixa = FIXAS.has(tarefa?.regra)
  if (!tarefa && !analise?.fazer) return null
  if (analise && !analise.fazer && !fixa) return null
  const regra = tarefa?.regra || "analise"
  const ia = analise?.fazer ? analise : null
  return {
    contactId: c.contactId,
    conversationId: c.conversationId,
    regra,
    titulo: ia?.tarefa || null,
    situacao: ia?.situacao || null,
    detalhe: [tarefa?.detalhe, ia?.motivo].filter(Boolean).join(" · ").slice(0, 400),
    prioridade: ia && !fixa ? ia.prioridade : REGRAS[regra].prioridade,
    pontos: pontos[regra],
    peso: tarefa?.peso || 0,
    fixa,
    valor: c.orcamentoValor || 0,
    recente: tempo(c.ultimaMensagem) || 0,
  }
}

/** Ordena por prioridade e corta no limite do dia. analises: Map conversationId → resposta da IA. */
function montarLista(candidatos, agora, pontos = PONTOS_PADRAO, analises = new Map()) {
  // Com a IA, a ordem segue o dinheiro e o que é mais recente; sem ela, a ordem das regras.
  const desempate = analises.size
    ? (a, b) => b.fixa - a.fixa || Boolean(b.titulo) - Boolean(a.titulo) || b.valor - a.valor || b.recente - a.recente
    : (a, b) => ORDEM.indexOf(a.regra) - ORDEM.indexOf(b.regra) || b.peso - a.peso
  const todas = candidatos
    .map((c) => juntar(c, classificar(c, agora), analises.get(c.conversationId), pontos))
    .filter(Boolean)
    .sort((a, b) => a.prioridade - b.prioridade || desempate(a, b))
  const urgentes = todas.filter((x) => x.prioridade === 1)
  const outras = todas.filter((x) => x.prioridade !== 1)
  // Sobrando espaço, os urgentes ocupam o que as outras não usam.
  const cabem = Math.max(LIMITE_URGENTES, LIMITE_DIA - outras.length)
  const itens = [...urgentes.slice(0, cabem), ...outras].slice(0, LIMITE_DIA).map(({ peso: _p, fixa: _f, valor: _v, recente: _r, ...x }, ordem) => ({ ...x, ordem }))
  return { itens, sobraram: todas.length - itens.length }
}

/** Conferida no CRM vale tudo; marcada à mão vale metade, menos nas que acontecem fora do CRM (call, lembrete). */
function pontosDaTarefa(item, origem) {
  return origem === "auto" || REGRAS[item.regra]?.livre ? item.pontos : Math.floor(item.pontos / 2)
}

/** Lista fechada: nada em aberto, um mínimo feito e mais feitas do que dispensadas. */
function listaFechada(itens) {
  const feitas = itens.filter((i) => i.status === "feito").length
  return feitas >= MINIMO_BONUS && feitas * 2 >= itens.length && itens.every((i) => i.status !== "aberto")
}

/** Dias seguidos com a lista fechada. Hoje em andamento, dia sem tarefa e fim de semana não quebram. */
function sequencia(dias, hoje) {
  let n = 0
  for (const d of [...dias].sort((a, b) => b.dia.localeCompare(a.dia))) {
    if (d.fechada) n += 1
    else {
      const semana = new Date(`${d.dia}T12:00:00Z`).getUTCDay()
      if (d.dia !== hoje && d.total > 0 && semana !== 0 && semana !== 6) break
    }
  }
  return n
}

module.exports = { SITUACOES, LIMITE_ANALISE, escolherParaAnalise, REGRAS, RESULTADOS, PONTOS_PADRAO, LIMITE_DIA, lerPontos, classificar, montarLista, pontosDaTarefa, listaFechada, sequencia }

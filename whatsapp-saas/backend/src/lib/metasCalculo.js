/**
 * Engenharia reversa da meta: do faturamento até quantas mensagens precisam chegar.
 * Só contas, sem banco. Dinheiro em centavos, taxas em % (0–100).
 */

/** Teto que ignora o resto de ponto flutuante (ex.: 30 / 0.3). */
function teto(n) {
  return Math.max(0, Math.ceil(n - 1e-9))
}

function pct(parte, todo) {
  return todo > 0 ? Math.round((parte / todo) * 10000) / 100 : null
}

function dividirDinheiro(valor, qtd) {
  return qtd > 0 ? Math.round(valor / qtd) : null
}

function calcularPlano(m) {
  const faturamentoRecorrente = Math.round((m.faturamento * (m.pctRecorrente || 0)) / 100)
  const faturamentoNovo = m.faturamento - faturamentoRecorrente
  const ticketRecorrente = m.ticketRecorrente || m.ticketNovo

  const vendasNovas = teto(faturamentoNovo / m.ticketNovo)
  const vendasRecorrentes = teto(faturamentoRecorrente / ticketRecorrente)
  const qualificados = teto(vendasNovas / (m.taxaFechamento / 100))
  const leads = teto(qualificados / (m.taxaQualificacao / 100))
  const orcamentos = m.taxaOrcamento ? Math.max(vendasNovas, teto((qualificados * m.taxaOrcamento) / 100)) : null
  const vendas = vendasNovas + vendasRecorrentes
  const investimento = vendasNovas * m.cpaNovo

  let cenario = null
  if (m.investimentoDisponivel != null) {
    const novas = Math.min(vendasNovas, Math.floor(m.investimentoDisponivel / m.cpaNovo))
    const faturamento = Math.min(m.faturamento, novas * m.ticketNovo + faturamentoRecorrente)
    cenario = {
      investimento: m.investimentoDisponivel,
      falta: Math.max(0, investimento - m.investimentoDisponivel),
      vendasNovas: novas,
      faturamento,
      pctMeta: pct(faturamento, m.faturamento),
    }
  }

  return {
    faturamento: m.faturamento,
    faturamentoNovo,
    faturamentoRecorrente,
    leads,
    qualificados,
    orcamentos,
    vendas,
    vendasNovas,
    vendasRecorrentes,
    investimento,
    custoLead: dividirDinheiro(investimento, leads),
    custoQualificado: dividirDinheiro(investimento, qualificados),
    cpaNovo: m.cpaNovo,
    conversaoNovos: pct(vendasNovas, leads),
    conversaoTotal: pct(vendas, leads),
    roas: investimento > 0 ? Math.round((m.faturamento / investimento) * 100) / 100 : null,
    cenario,
  }
}

function diasNoMes(mes) {
  const [ano, m] = mes.split("-").map(Number)
  return new Date(Date.UTC(ano, m, 0)).getUTCDate()
}

/** 4 blocos: 1–7, 8–14, 15–21 e 22 até o fim do mês. */
function semanasDoMes(mes) {
  const ultimo = diasNoMes(mes)
  const dia = (d) => `${mes}-${String(d).padStart(2, "0")}`
  return [[1, 7], [8, 14], [15, 21], [22, ultimo]].map(([a, b], i) => ({
    numero: i + 1,
    inicio: dia(a),
    fim: dia(b),
    dias: b - a + 1,
  }))
}

/** Divide um total inteiro pelos pesos sem perder nem criar unidades. */
function dividirInteiro(total, pesos) {
  const soma = pesos.reduce((a, b) => a + b, 0)
  if (!soma) return pesos.map(() => 0)
  let peso = 0
  let anterior = 0
  return pesos.map((p) => {
    peso += p
    const ate = Math.round((total * peso) / soma)
    const parte = ate - anterior
    anterior = ate
    return parte
  })
}

/** Dias do mês já concluídos até hoje, contando hoje. 0 = mês futuro. */
function diasDecorridos(mes, hoje) {
  if (hoje.slice(0, 7) < mes) return 0
  if (hoje.slice(0, 7) > mes) return diasNoMes(mes)
  return Number(hoje.slice(8, 10))
}

/**
 * Meta de cada semana e, para a atual e as próximas, o alvo ajustado:
 * o que faltou (ou sobrou) nas semanas fechadas é redistribuído nas que restam.
 */
function quebrarEmSemanas({ mes, hoje, alvos, realizadoPorSemana }) {
  const semanas = semanasDoMes(mes).map((s) => ({
    ...s,
    situacao: hoje > s.fim ? "fechada" : hoje < s.inicio ? "futura" : "atual",
    itens: {},
  }))
  const pesos = semanas.map((s) => s.dias)
  for (const [chave, total] of Object.entries(alvos)) {
    if (total == null) continue
    const base = dividirInteiro(total, pesos)
    const feito = semanas.map((_, i) => realizadoPorSemana[i]?.[chave] || 0)
    const fechado = semanas.reduce((acc, s, i) => acc + (s.situacao === "fechada" ? feito[i] : 0), 0)
    const ajuste = dividirInteiro(
      Math.max(0, total - fechado),
      semanas.map((s) => (s.situacao === "fechada" ? 0 : s.dias)),
    )
    semanas.forEach((s, i) => {
      s.itens[chave] = {
        meta: base[i],
        realizado: feito[i],
        ajustada: s.situacao === "fechada" ? null : ajuste[i],
      }
    })
  }
  return semanas
}

/** Alvos do vendedor: mesma proporção do funil da empresa. */
function alvosDoVendedor(plano, faturamentoVendedor) {
  const parte = plano.faturamento > 0 ? faturamentoVendedor / plano.faturamento : 0
  const n = (v) => (v == null ? null : teto(v * parte))
  return {
    faturamento: faturamentoVendedor,
    leads: n(plano.leads),
    qualificados: n(plano.qualificados),
    orcamentos: n(plano.orcamentos),
    vendas: n(plano.vendas),
  }
}

/**
 * Ranking por % da própria meta: compara esforço, não carteira.
 * Quem empata fica na mesma posição.
 */
function montarRanking(linhas) {
  const ordenadas = linhas
    .filter((l) => l.participa && l.meta > 0)
    .map((l) => ({ ...l, pct: Math.round((l.realizado / l.meta) * 1000) / 10 }))
    .sort((a, b) => b.pct - a.pct || b.vendas - a.vendas || a.nome.localeCompare(b.nome))
  ordenadas.forEach((l, i) => {
    const antes = ordenadas[i - 1]
    l.posicao = antes && antes.pct === l.pct && antes.vendas === l.vendas ? antes.posicao : i + 1
  })
  return ordenadas
}

module.exports = {
  calcularPlano,
  semanasDoMes,
  dividirInteiro,
  diasNoMes,
  diasDecorridos,
  quebrarEmSemanas,
  alvosDoVendedor,
  montarRanking,
  pct,
}

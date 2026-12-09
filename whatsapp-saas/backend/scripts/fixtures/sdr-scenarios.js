/** Cenários da prova de equivalência do prompt (baseline gerado com o código de produção de 09/12/2026). */
const vars = {
  etapa: "Qualificando",
  tags: "RESPONDEU",
  eventId: "nenhum",
  meet: "—",
  ficha: "FICHA DO LEAD — teste",
  horarios: "",
  variante: "A",
  varianteTexto: "padrão da base",
  followup: "",
}
module.exports = [
  { id: "8k", vars, rev: { valor_mensal: 8000, faixa: null, fonte_texto: "uns 8 mil por mês" } },
  { id: "20k", vars, rev: { valor_mensal: 20000, faixa: null, fonte_texto: "uns 20 mil por mês" } },
  { id: "60k", vars, rev: { valor_mensal: 60000, faixa: null, fonte_texto: "uns 60 mil por mês" } },
  { id: "40a60", vars, rev: { valor_mensal: 40000, faixa: "40 a 60 mil", fonte_texto: "entre 40 e 60 mil" } },
  { id: "sem_faturamento", vars, rev: null },
]

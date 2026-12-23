/**
 * O que a loja achou dos textos anteriores. As estrelas viram exemplo do que repetir e do que evitar;
 * nenhum modelo é treinado, só muda o que vai junto no próximo pedido.
 */
const MOTIVOS = {
  bom: ["Gancho forte", "Fala natural", "Fácil de gravar", "A cara da loja"],
  ruim: ["Gancho fraco", "Fala artificial", "Difícil de gravar", "Muito genérico"],
}
const OLHAR = 60
const EXEMPLOS = 2

const conta = (xs) => [...xs.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1])

/** `dono` é a empresa, ou a pessoa quando ela não tem empresa. Uma loja nunca aprende com a outra. */
async function gostoDaLoja(db, dono, pedido) {
  const formato = pedido.formato || "video"
  const notas = await db.roteiroNota.findMany({ where: { ...dono, formato }, orderBy: { updatedAt: "desc" }, take: OLHAR })
  if (!notas.length) return null
  const perto = (n) => (n.tipo === pedido.tipos?.[0] ? 2 : 0) + (n.nichos.some((x) => pedido.nichos.includes(x)) ? 1 : 0)
  const escolhe = (ok, ordem) => notas.filter(ok).sort((a, b) => ordem(a, b) || perto(b) - perto(a)).slice(0, EXEMPLOS)
  const bons = escolhe((n) => n.estrelas >= 4, (a, b) => b.estrelas - a.estrelas)
  const ruins = escolhe((n) => n.estrelas <= 2, (a, b) => a.estrelas - b.estrelas)
  return {
    total: notas.length,
    bons,
    ruins,
    elogios: conta(notas.filter((n) => n.estrelas >= 4).flatMap((n) => n.motivos)).slice(0, 3),
    queixas: conta(notas.filter((n) => n.estrelas <= 3).flatMap((n) => n.motivos)).slice(0, 3),
  }
}

const corpo = (t) => (t.cenas ? { cenas: t.cenas.map((c) => ({ bloco: c.bloco, imagem: c.imagem, fala: c.fala })) } : { mensagens: t.mensagens })
const porque = (n) => [...n.motivos, n.comentario].filter(Boolean).join("; ")

function textoDoGosto(g) {
  if (!g || !(g.bons.length || g.ruins.length || g.elogios.length || g.queixas.length)) return ""
  const partes = ["Notas que esta loja deu, de 1 a 5 estrelas. Siga o jeito do que ela gostou e evite o que ela não gostou. Não repita a ideia, as frases nem os fatos."]
  if (g.elogios.length) partes.push(`Mais elogiado: ${g.elogios.map(([m, n]) => `${m} (${n})`).join(", ")}`)
  if (g.queixas.length) partes.push(`Mais criticado: ${g.queixas.map(([m, n]) => `${m} (${n})`).join(", ")}`)
  for (const n of g.bons) partes.push(`Gostou, ${n.estrelas} estrelas${porque(n) ? `, porque: ${porque(n)}` : ""}\n${JSON.stringify({ titulo: n.texto.titulo, ...corpo(n.texto) })}`)
  for (const n of g.ruins) {
    const inicio = n.texto.cenas?.[0]?.fala || n.texto.mensagens?.[0] || ""
    partes.push(`Não gostou, ${n.estrelas} estrela${n.estrelas > 1 ? "s" : ""}${porque(n) ? `, porque: ${porque(n)}` : ""}. Começava com: ${JSON.stringify(inicio)}`)
  }
  return `<gosto_da_loja>\n${partes.join("\n")}\n</gosto_da_loja>`
}

module.exports = { MOTIVOS, gostoDaLoja, textoDoGosto }

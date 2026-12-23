/** Contas e textos do roteiro, sem tela. */
export const FORMATO = { mensagem: 'Mensagem', video: 'Roteiro de vídeo' }
const DESTINOS = {
  video: { anuncio: 'Anúncio', grupo: 'Vídeo para o grupo', produto: 'Produto específico' },
  mensagem: { conversa: 'Conversa', grupo: 'Grupo', anuncio: 'Texto do anúncio', produto: 'Produto específico' },
}
export const destinosDe = (formato) => DESTINOS[formato] || DESTINOS.video
/** Uma linha do pedido na lista: o que é e para onde vai. */
export const pedidoHint = (p) => [FORMATO[p?.formato] || FORMATO.video, p?.produto?.nome ? destinosDe(p.formato)[p.destino] : ''].filter(Boolean).join(' · ')

export const fillGaps = (text, gaps) => String(text || '').replace(/\[[^\]]+\]/g, (m) => gaps[m]?.trim() || m)
export const gapLabel = (gap) => {
  const s = gap.slice(1, -1)
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Cenas com início e fim, para gravar com o relógio na mão. */
export function timeline(cenas) {
  let at = 0
  return (cenas || []).map((c) => {
    const from = at
    at += Number(c.segundos) || 0
    return { ...c, from, to: at }
  })
}

export function roteiroAsText(r, gaps = {}) {
  const f = (s) => fillGaps(s, gaps)
  const scenes = timeline(r.cenas).map((c) =>
    [`${c.from} a ${c.to} s · ${c.bloco}`, `Cena: ${f(c.imagem)}`, `Fala: ${f(c.fala)}`, c.textoNaTela ? `Na tela: ${f(c.textoNaTela)}` : ''].filter(Boolean).join('\n'),
  )
  return [`${r.nome}: ${f(r.titulo)} (${r.duracao} s)`, ...scenes, r.legenda ? `Legenda: ${f(r.legenda)}` : '', r.dica ? `Para gravar: ${f(r.dica)}` : ''].filter(Boolean).join('\n\n')
}

/** O que precisa mudar antes de enviar. Objeto vazio = pode gerar. */
export function pedidoProblems(p) {
  const out = {}
  if (!p.nichos.length) out.nichos = 'Escolha pelo menos um segmento.'
  if (!p.tipos.length) out.tipos = 'Escolha pelo menos um.'
  if (p.destino === 'produto' && !p.produto.nome.trim()) out.produto = 'Diga qual é o produto.'
  return out
}
export const pedidoTitle = (g) => {
  const p = g.pedido || {}
  const onde = destinosDe(p.formato)[p.destino]
  return p.produto?.nome || (p.formato === 'mensagem' && onde ? `Mensagem: ${onde.toLowerCase()}` : onde) || 'Roteiros'
}

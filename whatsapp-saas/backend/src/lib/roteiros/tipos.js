/** Os cinco ângulos que saem em toda geração e o que cada um tem de fazer. */
const TIPOS = [
  {
    id: "oferta",
    nome: "Oferta",
    missao: "Fazer a pessoa certa entender a condição e chamar agora. A oferta aparece no gancho ou logo depois dele, com o motivo de ela existir.",
    cuidado: "Só existe a condição que foi informada. Sem condição informada, deixe lacuna entre colchetes. Nada de falsa urgência.",
  },
  {
    id: "humor",
    nome: "Meme ou copy engraçada",
    missao: "Uma situação que o público vive e reconhece na hora, com uma virada que só fecha por causa do produto. A piada carrega o argumento de venda.",
    cuidado: "Ria da situação, nunca do corpo, da renda, da região ou da fé de alguém. Não cite meme de outra pessoa, música nem personagem protegido.",
  },
  {
    id: "diferenciais",
    nome: "Mostrando diferenciais",
    missao: "Provar em cena por que comprar aqui e não do concorrente. Cada diferencial vira uma demonstração que a câmera consegue mostrar.",
    cuidado: "No máximo três diferenciais. Adjetivo sem demonstração não conta. Não cite concorrente.",
  },
  {
    id: "detalhes",
    nome: "Apresentação com detalhes",
    missao: "Responder, em close, o que o cliente perguntaria com a peça na mão: tecido, caimento, costura, transparência, tamanho, cor.",
    cuidado: "Fale do detalhe junto do que ele muda no uso ou na revenda. Composição, gramatura e grade só se foram informadas.",
  },
  {
    id: "prova",
    nome: "Prova social",
    missao: "Mostrar evidência real: pedido saindo, recompra, print autorizado, cliente usando. A prova aparece na tela, não só na fala.",
    cuidado: "Nunca invente depoimento, cliente, quantidade ou nota. Sem prova informada, o roteiro ensina a filmar a prova verdadeira e usa lacuna.",
  },
]

const DESTINOS = {
  grupo: {
    nome: "Vídeo para o grupo",
    regra: "Quem assiste já conhece a loja. Tom de conversa, sem apresentação longa. O CTA pede uma resposta simples no grupo ou no privado.",
  },
  anuncio: {
    nome: "Anúncio",
    regra: "Quem assiste nunca ouviu falar da loja e está rolando a tela. O gancho seleciona o público, o corpo reduz o medo de comprar de desconhecido e o CTA leva ao WhatsApp com uma ação só.",
  },
  produto: {
    nome: "Produto específico",
    regra: "Quem assiste já tem interesse nesta peça. O roteiro gira só em torno dela, com os dados informados, e o CTA pede tamanho, cor ou quantidade.",
  },
}

/** Como o vídeo é gravado. Vale para todos os ângulos da geração. */
const ESTILOS = [
  { id: "variado", nome: "Variado", regra: "Escolha o jeito de gravar que melhor serve a este ângulo." },
  { id: "camera", nome: "Falando para a câmera", regra: "Uma pessoa fala olhando para a câmera, com a peça na mão ou no corpo. Closes curtos entram por cima da fala para mostrar o que ela diz." },
  { id: "narrado", nome: "Narrado, sem aparecer", regra: "Ninguém mostra o rosto. Só mãos, peças e loja em cena; a fala é narração gravada depois." },
  { id: "provador", nome: "Vestindo a peça", regra: "A peça aparece no corpo na maior parte das cenas: vestir, virar, sentar, andar. A fala comenta o que se vê." },
  { id: "bastidor", nome: "Bastidor da loja", regra: "Mostra o trabalho acontecendo: separar, dobrar, conferir, embalar, abrir caixa. A venda nasce do que está sendo feito." },
  { id: "dialogo", nome: "Vendedor e cliente", regra: "Cena encenada entre vendedor e cliente. A mesma pessoa pode fazer os dois, trocando de lado. Em cada fala, diga na imagem quem está falando. Não apresente a encenação como cliente real." },
]

module.exports = { TIPOS, DESTINOS, ESTILOS }

/**
 * Mensagens prontas por momento da conversa. <uso>, <mostra>, <medida>, <pecas> e <segmento> mudam com o segmento
 * (../crm/flows/library/niches.js); o que muda de loja para loja fica entre colchetes. Sem React, para o teste usar o mesmo código.
 */
import { fill } from '../crm/flows/library/compile.js'
import { nicheById } from '../crm/flows/library/niches.js'

export const MOMENTOS = [
  { id: 'chegada', nome: 'Primeiro contato' },
  { id: 'qualificar', nome: 'Entender o pedido' },
  { id: 'produto', nome: 'Catálogo e produto' },
  { id: 'orcamento', nome: 'Orçamento enviado' },
  { id: 'objecao', nome: 'Dúvida ou objeção' },
  { id: 'pagamento', nome: 'Pagamento' },
  { id: 'pos', nome: 'Pós-venda' },
  { id: 'recompra', nome: 'Recompra' },
  { id: 'grupo', nome: 'Grupo' },
  { id: 'anuncio', nome: 'Texto do anúncio' },
]

const m = (momento, titulo, mensagens, dica) => ({ momento, titulo, mensagens, dica })
const MODELOS = [
  m('chegada', 'Catálogo na primeira resposta', ['Oi! Já te mando o catálogo: [link do catálogo]', 'Enquanto abre, me ajuda com uma coisa. <uso>'], 'Mande na hora em que a pessoa chamar. O link vai primeiro.'),
  m('chegada', 'Veio pelo anúncio', ['Oi! Vi que você veio pelo anúncio. O que apareceu nele está disponível, sim.', '<uso> Assim eu já te passo o valor certo.'], 'Confira o estoque antes de enviar.'),
  m('chegada', 'Quem atende', ['Oi, aqui é [seu nome], e sou eu que vou cuidar do seu pedido.', 'Me manda a foto do que te chamou a atenção que eu confiro para você agora.'], 'Boa para quem chega de anúncio e ainda desconfia.'),
  m('chegada', 'Perguntou só o preço', ['Sai por [preço], e a partir de [quantidade mínima] <pecas> cai para [preço de atacado].', 'Qual dos dois serve para você?'], 'Responda o preço primeiro. Quem pergunta e não recebe vai embora.'),
  m('chegada', 'Chamou fora do horário', ['Oi! Vi sua mensagem agora. Você ainda está procurando?', 'Se estiver, me manda o modelo que eu já confiro para você.'], 'Mande na primeira hora do expediente.'),

  m('qualificar', 'A pergunta que muda tudo', ['Para eu não te mandar coisa que não serve: <uso>'], 'Mande sozinha. Uma pergunta só recebe resposta.'),
  m('qualificar', 'Primeira compra para revenda', ['Você já vende <segmento> ou está começando agora?', 'Pergunto porque quem começa costuma ir melhor com pouca quantidade e modelo variado. Eu te ajudo a montar.'], 'Use quando a pessoa disser que é para revender.'),
  m('qualificar', 'Acertar o tamanho', ['Para eu te indicar sem chute, me diz <medida>.'], 'Peça antes de falar de cor. Tamanho errado vira troca.'),
  m('qualificar', 'Quanto quer gastar', ['Você já tem um valor em mente para esse pedido?', 'Me fala mais ou menos quanto, e eu monto uma sugestão que cabe nele.'], 'Boa para quem pediu muita coisa e parou.'),
  m('qualificar', 'Tem data?', ['Você precisa receber até algum dia?', 'Se tiver data, eu vejo o frete primeiro e só te mostro o que dá tempo de chegar.'], 'Pergunte antes de fechar, nunca depois.'),

  m('produto', 'Três escolhas em vez de cem', ['O catálogo é grande, então separei três para você começar: [três modelos].', 'Qual chega mais perto do que você quer?'], 'Mande as três fotos junto, na mesma ordem do texto.'),
  m('produto', 'Vídeo antes da pergunta', ['Foto não mostra tudo. Gravei um vídeo curto mostrando <mostra>.', 'Dá uma olhada e me fala se era isso que você imaginava.'], 'Grave com a peça que a pessoa pediu, na luz do dia.'),
  m('produto', 'Abriu e sumiu', ['Conseguiu abrir o catálogo?', 'Se não quiser olhar tudo, me diz só a cor ou o modelo, e eu te mando o que tenho.'], 'Mande algumas horas depois do catálogo.'),
  m('produto', 'Acabou, mas tem parecido', ['Esse acabou. O mais próximo que tenho é [modelo parecido]: muda [diferença].', 'Quer ver ou prefere que eu avise se o outro voltar?'], 'Diga a diferença logo. Descobrir depois quebra a confiança.'),
  m('produto', 'Montar o pedido junto', ['Vamos montar juntos? Você escolhe o primeiro modelo, e eu te digo quais combinam com ele no mesmo pedido.', 'Qual vai ser o primeiro?'], 'Funciona com quem gostou de tudo e não decide.'),

  m('orcamento', 'Vídeo em vez de cobrança', ['Separei a peça do seu orçamento e gravei um vídeo mostrando <mostra>.', 'Era isso que faltava ver?'], 'Mande um dia depois do orçamento, com o vídeo junto.'),
  m('orcamento', 'Orçamento menor', ['Se o valor ficou alto para agora, dá para começar com [quantidade menor] e completar depois.', 'Quer que eu refaça assim?'], 'Só ofereça se a sua loja aceitar essa quantidade.'),
  m('orcamento', 'O que ficou faltando', ['Sobre o seu orçamento: o que está pegando, o valor, o frete ou o modelo?', 'Se eu souber qual é, consigo te ajudar de verdade.'], 'Dar três opções facilita a resposta.'),
  m('orcamento', 'Aviso de estoque verdadeiro', ['Passando para avisar: do seu orçamento, [modelo] está com pouca quantidade.', 'Quer que eu separe ou posso liberar?'], 'Use só quando for verdade. Mentira aqui aparece rápido.'),
  m('orcamento', 'Última mensagem', ['Vou encerrar seu orçamento por aqui para não ficar te chamando.', 'Se mudar de ideia, é só responder esta mensagem que eu retomo de onde paramos.'], 'Mande uma vez só, depois de duas tentativas.'),

  m('objecao', 'Achou caro', ['Entendo. Me conta: ficou caro perto de outro que você viu ou acima do que queria gastar?', 'Se for outro, me manda a foto que eu te mostro a diferença, se tiver.'], 'São duas dúvidas diferentes, e cada uma pede uma resposta.'),
  m('objecao', 'Medo de golpe', ['Faz bem em desconfiar. Nosso CNPJ é [CNPJ], e o endereço é [endereço]. Pode pesquisar com calma.', 'Se quiser, faço uma chamada de vídeo agora e te mostro a loja.'], 'Só ofereça a chamada se puder fazer na hora.'),
  m('objecao', 'E se não servir?', ['A troca funciona assim: [regra de troca].', 'Mas vamos tentar acertar de primeira. Me diz <medida>?'], 'Escreva a regra inteira, até a parte ruim.'),
  m('objecao', 'Frete caro', ['O frete para você ficou em [valor do frete]. Com mais [quantidade] <pecas> no pedido, ele se divide e pesa menos em cada uma.', 'Quer que eu simule?'], 'Simule antes de enviar, para falar com número.'),
  m('objecao', 'Vou pensar', ['Claro, pensa com calma.', 'Só me diz uma coisa: a dúvida é na peça ou no momento de comprar? Se for na peça, eu resolvo agora.'], 'Mande logo depois do "vou pensar", não no dia seguinte.'),

  m('pagamento', 'Resumo antes do Pix', ['Confere para mim: [itens do pedido]. Com frete, fica [valor total].', 'Está tudo certo? Aí eu te mando a chave do Pix.'], 'O resumo evita erro e deixa a pessoa segura para pagar.'),
  m('pagamento', 'O que acontece depois de pagar', ['Chave do Pix: [chave Pix], no nome de [nome que aparece].', 'Quando cair, eu separo, te mando a foto do pedido e depois o rastreio.'], 'Avise o nome que aparece no banco. É ali que muita gente trava.'),
  m('pagamento', 'Pix que não caiu', ['O Pix ainda não apareceu aqui. Deu algum erro ou ficou para depois?', 'Se preferir, também aceito [outra forma de pagamento].'], 'Mande no mesmo dia, em tom de ajuda.'),
  m('pagamento', 'Reserva com hora', ['Deixei seu pedido separado até [dia e hora].', 'Se precisar de mais tempo, me avisa que eu vejo o que consigo.'], 'Só escreva a hora se for cumprir.'),
  m('pagamento', 'Pagamento confirmado', ['Pagamento confirmado, obrigado!', 'Agora vou separar. Me confirma o endereço de entrega com CEP e o nome de quem recebe?'], 'Mande assim que cair. Silêncio depois do Pix assusta.'),

  m('pos', 'Foto do pedido pronto', ['Seu pedido está pronto. Olha ele aqui antes de eu fechar a caixa.', 'Está tudo como você pediu?'], 'Mande a foto junto, com o pedido aberto na mesa.'),
  m('pos', 'Rastreio sem a pessoa pedir', ['Seu pedido saiu hoje. O rastreio é [código de rastreio].', 'O código pode demorar um pouco para aparecer no site. Qualquer coisa estranha, me chama que eu resolvo.'], 'Mande no dia do envio.'),
  m('pos', 'Chegou?', ['Chegou tudo certinho por aí?', 'Se alguma coisa veio diferente do que você esperava, me fala primeiro, que eu quero resolver.'], 'Mande um ou dois dias depois da entrega.'),
  m('pos', 'Pedir uma foto', ['Quero ver como ficou. Me manda uma foto?', 'Se você deixar, eu mostro para outras pessoas que têm a mesma dúvida que você tinha.'], 'Guarde a autorização escrita antes de postar.'),
  m('pos', 'O que girou primeiro', ['Me conta: qual modelo saiu primeiro aí na sua venda?', 'Assim, no próximo pedido, eu já separo mais do que gira para você.'], 'Para quem revende, uns quinze dias depois.'),

  m('recompra', 'Novidade com motivo', ['Lembrei de você: chegou [novidade], no estilo do que você levou da última vez.', 'Quer que eu mande as fotos?'], 'Olhe a última compra antes de escrever.'),
  m('recompra', 'Repor o que vendeu', ['Como está o seu estoque de [modelo que levou]?', 'Ainda tenho aqui. Se quiser repor, me diz só a quantidade.'], 'Para quem revende. Confira se o modelo ainda existe.'),
  m('recompra', 'Mesmo tamanho, tudo mais fácil', ['Já tenho seu tamanho anotado aqui da última compra. Continua o mesmo?', 'Se sim, te mando só o que serve em você.'], 'Poupa tempo da pessoa e mostra cuidado.'),
  m('recompra', 'Antes da data', ['[data ou festa] está chegando, e o que é bom acaba na semana dela.', 'Quer escolher o seu agora, com calma?'], 'Mande umas três semanas antes.'),
  m('recompra', 'Sumiu faz tempo', ['Faz um tempo que a gente não se fala. Foi alguma coisa no último pedido ou só falta de necessidade?', 'Pode falar a verdade, isso me ajuda.'], 'Não ofereça nada nesta mensagem.'),

  m('grupo', 'Escolha rápida', ['Preciso da opinião de vocês: [um modelo] ou [outro modelo]?', 'O mais votado eu mostro em vídeo ainda hoje.'], 'Mande as duas fotos juntas e cumpra o vídeo.'),
  m('grupo', 'Chegou agora', ['Acabei de abrir a caixa: chegou [novidade].', 'Quem quer ver <mostra> antes de eu guardar? Responde "eu" que eu mando.'], 'Mande com a foto da caixa aberta.'),
  m('grupo', 'Condição do dia', ['Hoje no grupo: [condição], para quem pedir até [horário].', 'Me chama no privado com o modelo e a quantidade.'], 'Encerre mesmo no horário. O grupo aprende.'),
  m('grupo', 'Só vim olhar', ['Confissão do dia: quem já abriu o catálogo "só para olhar" e saiu com sacola?', 'O de hoje está aqui: [link do catálogo]. Boa sorte. 😅'], 'Bom para grupo parado. Mande no fim da tarde.'),
  m('grupo', 'Dúvida que serve para todos', ['Me perguntaram hoje como acertar o tamanho sem provar. O jeito é me mandar <medida>.', 'Quem quiser, me chama no privado que eu confiro na hora.'], 'Troque pela dúvida que você recebeu de verdade.'),

  m('anuncio', 'Para quem revende', ['Quem revende <segmento> sabe: o que encalha é o que foi comprado sem ver direito.\n\nAqui você recebe vídeo mostrando <mostra> antes de fechar o pedido.\n\nPedido mínimo: [pedido mínimo]. Chame no WhatsApp e peça o catálogo.'], 'Use com vídeo da peça na mão, não com arte pronta.'),
  m('anuncio', 'Para quem vai usar', ['Comprar sem provar dá medo. Por isso a gente mostra antes.\n\nVocê me chama, eu gravo um vídeo mostrando <mostra>, e você decide com calma.\n\nToque no botão e me diga o modelo.'], 'O vídeo prometido precisa mesmo sair.'),
  m('anuncio', 'Primeira compra pequena', ['Quer começar a revender <segmento>, mas não quer encher a casa de estoque?\n\nO pedido mínimo é [pedido mínimo], e eu te ajudo a escolher os modelos.\n\nChame no WhatsApp e escreva "quero começar".'], 'Deixe essa frase como atalho na sua resposta rápida.'),
  m('anuncio', 'Loja de verdade', ['A loja fica em [cidade], tem CNPJ e gente que responde.\n\nAntes de pagar, você pode pedir uma chamada de vídeo e ver a peça ao vivo.\n\nMande "quero ver" no WhatsApp.'], 'Só publique se a equipe puder fazer a chamada.'),
  m('anuncio', 'Tamanho sem chute', ['Tamanho muda de uma marca para outra. Por isso a gente não pergunta só o número.\n\nVocê me manda <medida>, e eu confiro com a peça antes de separar.\n\nChame no WhatsApp e comece pela medida.'], 'Combina com vídeo de fita métrica na peça.'),
]

/** Como se fala do segmento em "você já vende ...". Sem entrada aqui, vale o nome do segmento. */
const SEGMENTO = {
  'camiseta-basica': 'camisetas', streetwear: 'streetwear', infantil: 'roupa infantil', jeans: 'jeans', pijama: 'pijamas', social: 'roupa social', uniformes: 'uniformes',
  tecidos: 'tecidos', country: 'moda country', inverno: 'roupa de inverno', 'marca-propria': 'roupa', festa: 'vestidos de festa', noivas: 'vestidos de noiva e madrinha',
  gestante: 'moda gestante', bebe: 'roupa de bebê', juvenil: 'roupa juvenil', 'resort-linho': 'roupa de linho', 'croche-artesanal': 'crochê', times: 'camisas esportivas',
  'praticas-esportivas': 'roupa de esporte', 'pesca-camping': 'roupa de pesca', danca: 'roupa de dança', jalecos: 'jalecos', trabalho: 'roupa de trabalho', modeladores: 'modeladores',
  couro: 'peças de couro', alternativo: 'moda alternativa', familia: 'conjuntos de família', fantasias: 'fantasias', tenis: 'tênis', sandalias: 'sandálias', bones: 'bonés',
  brecho: 'roupa de brechó', outlet: 'ponta de estoque', beleza: 'produtos de beleza', aviamentos: 'aviamentos', pet: 'roupa pet', multimarcas: 'roupa', bolsas: 'bolsas',
  'acessorios-cabelo': 'acessórios de cabelo', 'malas-mochilas': 'mochilas',
}
const segmentoDe = (id) => SEGMENTO[id] || nicheById(id).name.toLowerCase()
const GAP = /\[[^\]]+\]/g
export const mensagensDe = (nicho) =>
  MODELOS.map((x, i) => {
    const mensagens = x.mensagens.map((t) => fill(t.replace(/<segmento>/g, segmentoDe(nicho)), { niche: nicho }))
    return { ...x, id: `${nicho}-${x.momento}-${i}`, mensagens, lacunas: [...new Set(mensagens.join(' ').match(GAP) || [])] }
  })

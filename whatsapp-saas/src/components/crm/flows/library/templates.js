/**
 * Biblioteca de automações. Só dados.
 *
 * Saiu da leitura de conversas reais de atacado e varejo de moda: onde a venda andou, onde parou e o que o cliente perguntou.
 * Regras que todo modelo segue: um pedido por mensagem, nenhuma promessa que a loja não informou,
 * no máximo quatro cobranças sem resposta e cada cobrança traz algo novo.
 *
 * <peca>, <uso>, <mostra>, <medida> mudam com o segmento. Os outros <campos> a pessoa preenche antes de usar.
 */
export const GOALS = [
  { id: 'x1', name: 'Mensagens de X1', hint: 'Do primeiro oi à recompra' },
  { id: 'anuncio', name: 'Anúncios', hint: 'Quem chega pelo tráfego' },
  { id: 'grupo', name: 'Conteúdo para grupo', hint: 'Textos prontos para os grupos' },
]
export const STEPS = [
  { id: 'chegada', name: 'Primeiro contato' },
  { id: 'qualificar', name: 'Entender o pedido' },
  { id: 'produto', name: 'Catálogo e produto' },
  { id: 'orcamento', name: 'Orçamento' },
  { id: 'objecao', name: 'Dúvidas e objeções' },
  { id: 'pagamento', name: 'Pagamento' },
  { id: 'pos', name: 'Pós-venda' },
  { id: 'recompra', name: 'Recompra' },
]

const F = {
  minimo: { id: 'minimo', label: 'Pedido mínimo', example: '6 peças, pode misturar modelos' },
  preco: { id: 'preco', label: 'Preço de partida e condição', example: 'R$ 39,90 a peça a partir de 6 peças' },
  link: { id: 'link', label: 'Link do catálogo', example: 'https://' },
  tecido: { id: 'tecido', label: 'Tecido e composição', example: 'malha penteada, 100% algodão' },
  envio: { id: 'envio', label: 'Como e quando você envia', example: 'Correios ou transportadora, até 2 dias úteis depois do pagamento' },
  pagamento: { id: 'pagamento', label: 'Formas de pagamento', example: 'Pix ou cartão em até 3 vezes, com o acréscimo da maquininha' },
  prova: { id: 'prova', label: 'Onde a loja fica ou aparece', example: 'loja na rua X, número Y, e o Instagram @sualoja' },
  troca: { id: 'troca', label: 'Regra de troca', example: 'até 7 dias depois de receber, sem uso e com etiqueta' },
  palavra: { id: 'palavra', label: 'Palavra combinada no vídeo ou no grupo', example: 'quero' },
  frase: { id: 'frase', label: 'Frase que já vem pronta no seu anúncio', example: 'vim pelo anúncio' },
  condicao: { id: 'condicao', label: 'O que a pessoa recebe', example: 'a tabela com preços e tamanhos' },
  novidade: { id: 'novidade', label: 'O que chegou', example: 'oversized em 4 cores, do P ao GG' },
}
const DAY = 24

const x1 = (step, id, name, when, why, rest) => ({ goal: 'x1', step, id, name, when, why, ...rest })
const ad = (id, name, when, why, rest) => ({ goal: 'anuncio', id, name, when, why, ...rest })

const X1 = [
  // Primeiro contato
  x1('chegada', 'boas-vindas-catalogo', 'Boas-vindas já com o catálogo', 'Chega conversa nova', 'Prometer o catálogo e fazer perguntas antes costuma travar a conversa. Aqui o cliente recebe o que pediu, o mínimo e uma pergunta só.', {
    trigger: { type: 'new_conversation' },
    fields: [F.link, F.minimo],
    actions: [{ msg: 'Oi, {primeiro_nome}! Aqui está o catálogo: <link>\n\nPedido mínimo: <minimo>.\n\n<uso>', wait: [5, 'seconds'] }, { por: 'Esperando resposta' }],
    quiet: false,
    instead: 'boas-vindas',
  }),
  x1('chegada', 'boas-vindas', 'Boas-vindas sem catálogo', 'Chega conversa nova', 'Para quem não tem catálogo pronto. Quem espera horas pela primeira resposta costuma já ter chamado outro fornecedor. A mensagem segura a conversa e já descobre se é revenda ou uso próprio.', {
    trigger: { type: 'new_conversation' },
    actions: [{ msg: 'Oi, {primeiro_nome}! Recebi sua mensagem e já vou te atender.\n\nPara eu te passar o preço certo: <uso>', wait: [5, 'seconds'] }, { por: 'Esperando resposta' }],
    quiet: false,
  }),
  x1('chegada', 'segunda-pergunta', 'Respondeu a primeira pergunta', 'O cliente com a tag Esperando resposta responde', 'Uma pergunta por vez rende mais que um questionário. Esta pede só modelo e quantidade, que é o que falta para montar o orçamento.', {
    // A tag vai na condição, não no gatilho: no gatilho, o motor a remove e cancela a mensagem que ainda está na fila.
    trigger: { type: 'contact_reply' },
    conditions: [{ tem: 'Esperando resposta' }],
    actions: [{ msg: 'Boa! E quais <pecas> você tem em mente? Me fala o modelo e mais ou menos a quantidade. Se tiver foto, pode mandar.', wait: [10, 'seconds'] }, { tirar: 'Esperando resposta' }, { por: 'Em qualificação' }],
    quiet: false,
    cooldown: 168,
    pairs: ['boas-vindas'],
  }),
  x1('chegada', 'sumiu-no-oi', 'Mandou oi e sumiu', '3 horas sem resposta, com a tag Esperando resposta', 'Quem só mandou "oi" ainda não sabe o que pedir. Trocar a pergunta aberta por duas opções facilita a volta.', {
    trigger: { type: 'no_reply', hours: 3 },
    conditions: [{ tem: 'Esperando resposta' }],
    actions: [{ msg: '{primeiro_nome}, para facilitar, responde só com o número:\n\n1. Quero ajuda para escolher\n2. Quero saber preço e frete' }],
    cooldown: 720,
    pairs: ['boas-vindas'],
  }),
  // Entender o pedido
  x1('qualificar', 'revenda', 'É para revenda', 'O contato ganha a tag Revenda', 'Lojista decide por mínimo e condição. Dizer isso logo evita que ele monte um pedido que não fecha.', {
    trigger: { type: 'tag_added', tag: 'Revenda' },
    fields: [F.minimo],
    actions: [{ msg: 'Certo, {primeiro_nome}, então é preço de revenda. O pedido mínimo é: <minimo>.\n\nQuais tamanhos saem mais com a sua clientela? Assim eu já te mostro o que tem pronto.' }],
    cooldown: 720,
  }),
  x1('qualificar', 'uso-proprio', 'É para uso próprio', 'O contato ganha a tag Uso próprio', 'Quem compra para si trava no tamanho. Pedir a medida no começo evita troca e mostra cuidado.', {
    trigger: { type: 'tag_added', tag: 'Uso próprio' },
    actions: [{ msg: 'Perfeito, {primeiro_nome}. Para eu indicar o tamanho sem chute, me diz <medida>?' }],
    cooldown: 720,
  }),
  x1('qualificar', 'parou-qualificacao', 'Parou no meio das perguntas', '1 dia sem resposta, com a tag Em qualificação', 'O cliente parou porque escolher deu trabalho. Você tira esse trabalho e pede só um "pode".', {
    trigger: { type: 'no_reply', hours: DAY },
    conditions: [{ tem: 'Em qualificação' }],
    actions: [{ msg: '{primeiro_nome}, se quiser eu separo três opções de <pecas> e você só me diz qual chegou mais perto. Pode ser?' }],
    cooldown: 720,
    pairs: ['segunda-pergunta'],
  }),
  // Catálogo e produto
  x1('produto', 'catalogo', 'Pediu o catálogo', 'O cliente escreve "catálogo" ou "modelos disponíveis"', 'Catálogo sozinho vira link esquecido. Pedir para voltar com duas escolhas dá um próximo passo.', {
    trigger: { type: 'keyword', words: ['catálogo', 'catalogo', 'modelos disponíveis', 'ver os modelos'] },
    conditions: [{ naoTem: 'Catálogo enviado' }],
    fields: [F.link],
    actions: [{ msg: 'Aqui está: <link>\n\nMarca duas que você gostou e me manda o print. Eu confiro cor e tamanho na hora.', wait: [5, 'seconds'] }, { por: 'Catálogo enviado' }],
    quiet: false,
    cooldown: 72,
  }),
  x1('produto', 'viu-catalogo', 'Recebeu o catálogo e parou', '1 dia sem resposta, com a tag Catálogo enviado', 'Em vez de "conseguiu ver?", oferece o que o catálogo não mostra: a peça de verdade.', {
    trigger: { type: 'no_reply', hours: DAY },
    conditions: [{ tem: 'Catálogo enviado' }, { naoTem: 'Orçamento enviado' }],
    actions: [{ msg: '{primeiro_nome}, foto de catálogo não mostra tudo. Quer que eu grave um vídeo mostrando <mostra>? Me diz só qual modelo.' }],
    cooldown: 720,
    pairs: ['catalogo'],
  }),
  x1('produto', 'tamanho', 'Dúvida de tamanho', 'O cliente fala em tabela de medidas ou qual tamanho', 'Tamanho é o medo número um de quem compra sem provar. A resposta pede o dado que faltava para indicar.', {
    trigger: { type: 'keyword', words: ['tabela de medida', 'qual tamanho', 'que tamanho', 'medidas', 'veste pequeno', 'veste grande'] },
    actions: [{ msg: 'Eu te ajudo a acertar. Me manda <medida>, e eu confiro com a medida da peça.', wait: [8, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  x1('produto', 'tecido', 'Pergunta do tecido', 'O cliente pergunta qual é o tecido ou se é algodão', 'Responde a composição e oferece a prova. Quem vai revender quer ver, não só ler.', {
    trigger: { type: 'keyword', words: ['qual o tecido', 'qual tecido', 'que tecido', 'qual a malha', 'composição', 'é algodão', 'é transparente'] },
    fields: [F.tecido],
    actions: [{ msg: 'É <tecido>.\n\nQuer ver de perto? Eu gravo um vídeo mostrando <mostra>.', wait: [8, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  x1('produto', 'minimo', 'Pergunta do pedido mínimo', 'O cliente pergunta pedido mínimo ou quantidade mínima', 'Quem pergunta o mínimo está fazendo conta. Resposta direta, sem mistério.', {
    trigger: { type: 'keyword', words: ['pedido mínimo', 'pedido minimo', 'quantidade mínima', 'mínimo de peças', 'qual o mínimo', 'qual é o mínimo'] },
    fields: [F.minimo],
    actions: [{ msg: 'O pedido mínimo é: <minimo>.\n\nQuer que eu monte uma sugestão nessa quantidade para você ver quanto fica?', wait: [5, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  x1('produto', 'cnpj', 'Pergunta se precisa de CNPJ', 'O cliente pergunta "precisa de CNPJ" ou "compro com CPF"', 'Quem está começando quase sempre pergunta isso antes de tudo. A resposta certa libera a compra na hora.', {
    trigger: { type: 'keyword', words: ['precisa de cnpj', 'precisa ter cnpj', 'preciso de cnpj', 'preciso ter cnpj', 'sem cnpj', 'não tenho cnpj', 'com cpf', 'no cpf'] },
    fields: [{ id: 'cnpj', label: 'Sua regra para CPF e CNPJ', example: 'vendemos no CPF ou no CNPJ, com o mesmo preço' }],
    actions: [{ msg: 'Funciona assim: <cnpj>.\n\nVocê já revende ou vai fazer a primeira compra?', wait: [5, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  x1('produto', 'chamada-video', 'Escolher por vídeo', 'O contato ganha a tag Quer vídeo', 'Quem vê a peça ao vivo tira a dúvida na hora e decide mais rápido. O que trava é marcar a hora, então ofereça duas.', {
    trigger: { type: 'tag_added', tag: 'Quer vídeo' },
    fields: [{ id: 'horarios', label: 'Dois horários para a chamada', example: '10h30 ou 15h' }],
    actions: [{ msg: '{primeiro_nome}, eu te mostro as <pecas> ao vivo e você escolhe uma por uma. Fica melhor <horarios>?\n\nMe manda antes os tamanhos, que eu já deixo separado.' }],
    cooldown: 24,
  }),
  x1('produto', 'amostra', 'Quer começar com poucas', 'O contato ganha a tag Amostra', 'Muito pedido grande começou com uma ou duas peças para sentir o tecido. Trate a amostra como o primeiro passo, não como venda pequena.', {
    trigger: { type: 'tag_added', tag: 'Amostra' },
    actions: [{ msg: 'Faz sentido testar antes, {primeiro_nome}. Me diz modelo, tamanho, cor e CEP que eu calculo.\n\nQuando chegar, veste, lava e me conta. Se gostar, a gente monta o próximo pedido juntos.' }],
    cooldown: 72,
  }),
  // Orçamento
  x1('orcamento', 'preco', 'Perguntou o preço', 'O cliente escreve "quanto custa", "qual o valor"', 'Esconder preço faz o cliente ir perguntar em outro lugar. Passe a faixa e peça o que falta para fechar a conta.', {
    trigger: { type: 'keyword', words: ['quanto custa', 'quanto é', 'quanto fica', 'quanto sai', 'qual o valor', 'qual o preço', 'os valores', 'tabela de preço'] },
    conditions: [{ naoTem: 'Orçamento enviado' }],
    fields: [F.preco],
    actions: [{ msg: 'Fica assim: <preco>.\n\nMe diz o modelo e a quantidade que eu já te passo o total.', wait: [6, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  x1('orcamento', 'pedido-pronto', 'Chegou com o pedido montado', 'O contato ganha a tag Pedido recebido', 'Quem já escolheu no catálogo quer total, frete e prazo. Conferir o estoque antes de cobrar evita trocar peça depois do Pix.', {
    trigger: { type: 'tag_added', tag: 'Pedido recebido' },
    actions: [{ msg: 'Recebi seu pedido, {primeiro_nome}! Vou conferir o estoque de cada peça antes de fechar, para não faltar nada depois.\n\nMe manda o CEP que eu já volto com o total, o frete e o prazo. Se acabar alguma cor, posso te sugerir outra parecida?' }],
    cooldown: 24,
  }),
  x1('orcamento', 'cobranca-1', 'Cobrança 1: tirar a dúvida', '4 horas sem resposta, com a tag Orçamento enviado', 'No mesmo dia o cliente ainda lembra do pedido. A mensagem pergunta o que travou, com três saídas fáceis.', {
    trigger: { type: 'no_reply', hours: 4 },
    conditions: [{ tem: 'Orçamento enviado' }, { naoTem: 'Cobrança 1' }],
    actions: [{ msg: '{primeiro_nome}, ficou alguma dúvida no orçamento? Pode ser tamanho, frete ou forma de pagamento, eu resolvo por aqui.' }, { por: 'Cobrança 1' }],
    cooldown: 168,
    poeTag: 'Orçamento enviado',
  }),
  x1('orcamento', 'cobranca-2', 'Cobrança 2: mostrar a peça', '1 dia sem resposta, depois da cobrança 1', 'Pedir licença antes do áudio é educado e faz a pessoa responder. Se ele aceitar, mande no mesmo dia.', {
    trigger: { type: 'no_reply', hours: DAY },
    conditions: [{ tem: 'Cobrança 1' }, { naoTem: 'Cobrança 2' }],
    actions: [{ msg: '{primeiro_nome}, posso te mandar um áudio rápido sobre o seu orçamento? Se preferir ver, eu gravo um vídeo mostrando <mostra>.' }, { por: 'Cobrança 2' }],
    cooldown: 168,
    pairs: ['cobranca-1'],
  }),
  x1('orcamento', 'cobranca-3', 'Cobrança 3: ajustar o pedido', '3 dias sem resposta, depois da cobrança 2', 'Muitas vezes o total assustou. Dar a opção de um pedido menor salva a venda sem dar desconto.', {
    trigger: { type: 'no_reply', hours: 3 * DAY },
    conditions: [{ tem: 'Cobrança 2' }, { naoTem: 'Cobrança 3' }],
    actions: [{ msg: '{primeiro_nome}, se o total passou do que você queria gastar agora, dá para ajustar o pedido. Prefere trocar algum modelo ou diminuir a quantidade?' }, { por: 'Cobrança 3' }],
    cooldown: 168,
    pairs: ['cobranca-2'],
  }),
  x1('orcamento', 'cobranca-4', 'Cobrança 4: encerrar com educação', '7 dias sem resposta, depois da cobrança 3', 'A última mensagem não pressiona. Deixa a porta aberta e tira o contato da fila.', {
    trigger: { type: 'no_reply', hours: 7 * DAY },
    conditions: [{ tem: 'Cobrança 3' }, { naoTem: 'Cobrança encerrada' }],
    actions: [{ msg: '{primeiro_nome}, vou parar de te chamar sobre esse orçamento para não incomodar. Quando quiser retomar, é só responder aqui que eu confiro o que ainda tem.' }, { por: 'Cobrança encerrada' }],
    cooldown: 720,
    pairs: ['cobranca-3'],
  }),
  x1('orcamento', 'voltou', 'Voltou a falar depois da cobrança', 'Responde com uma das tags de cobrança', 'Tira as tags de cobrança sozinho e avisa a equipe pela tag. Assim ninguém cobra quem já respondeu.', {
    trigger: { type: 'contact_reply', tags: ['Cobrança 1', 'Cobrança 2', 'Cobrança 3', 'Cobrança encerrada'] },
    actions: [{ por: 'Voltou a falar' }, { mover: 'negociando' }],
    quiet: false,
    cooldown: 0,
    pairs: ['cobranca-1'],
  }),
  // Dúvidas e objeções
  x1('objecao', 'golpe', 'Medo de golpe', 'O cliente escreve "é confiável", "golpe", "é seguro"', 'Quem já perdeu dinheiro com fornecedor não quer ouvir "pode confiar". Quer ver a loja ao vivo.', {
    trigger: { type: 'keyword', words: ['golpe', 'é confiável', 'são confiáveis', 'é seguro', 'loja física', 'já fui enganad', 'medo de comprar'] },
    fields: [F.prova],
    actions: [{ msg: 'Você está certo em conferir antes. A gente fica aqui: <prova>.\n\nSe preferir, eu te chamo por vídeo e mostro o estoque e o seu pedido separado antes de você pagar. Qual horário fica bom?', wait: [15, 'seconds'] }],
    quiet: false,
    cooldown: 168,
  }),
  x1('objecao', 'caro', 'Achou caro ou pediu desconto', 'O cliente escreve "tá caro", "desconto", "melhor preço"', 'Desconto na primeira pergunta ensina a pedir sempre. Entender a comparação mostra se o problema é preço ou quantidade.', {
    trigger: { type: 'keyword', words: ['ta caro', 'está caro', 'muito caro', 'achei caro', 'tem desconto', 'faz desconto', 'melhor preço', 'mais barato'] },
    actions: [{ msg: 'Entendi. Me ajuda com uma coisa: você está comparando com outra peça ou o total ficou acima do que queria gastar agora?\n\nSe for o total, eu ajusto o pedido. Se for a peça, eu te mostro <mostra> para comparar direito.', wait: [20, 'seconds'] }],
    quiet: false,
    cooldown: 168,
  }),
  x1('objecao', 'frete', 'Pergunta de frete e entrega', 'O cliente escreve "frete", "entrega" ou "transportadora"', 'Frete só fecha com CEP. Responder como envia e já pedir o CEP corta uma ida e volta.', {
    trigger: { type: 'keyword', words: ['frete', 'transportadora', 'entregam em', 'entrega em', 'envia para', 'enviam para', 'prazo de entrega'] },
    fields: [F.envio],
    actions: [{ msg: 'Nosso envio funciona assim: <envio>.\n\nMe passa o CEP e a quantidade que eu calculo o frete.', wait: [6, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  x1('objecao', 'vai-pensar', 'Vai pensar ou falar com o sócio', 'O cliente escreve "vou pensar", "vou falar com", "te aviso"', 'Quem decide junto precisa de algo para mostrar. O resumo ajuda a venda a acontecer sem você na conversa.', {
    trigger: { type: 'keyword', words: ['vou pensar', 'vou ver com', 'vou falar com', 'falar com meu sócio', 'falar com minha sócia', 'te aviso', 'depois te falo'] },
    actions: [{ msg: 'Claro, sem pressa. Quer que eu mande um resumo com modelos, quantidades, total e prazo? Fica fácil de mostrar para quem decide com você.', wait: [20, 'seconds'] }, { por: 'Vai pensar' }],
    quiet: false,
    cooldown: 168,
  }),
  x1('objecao', 'retomar-pensar', 'Retomar quem foi pensar', '2 dias sem resposta, com a tag Vai pensar', 'Retoma a conversa pelo motivo dela, sem parecer cobrança.', {
    trigger: { type: 'no_reply', hours: 2 * DAY },
    conditions: [{ tem: 'Vai pensar' }],
    actions: [{ msg: 'Oi, {primeiro_nome}. Conseguiu conversar sobre o pedido? Se surgiu alguma pergunta que você não soube responder, me manda que eu respondo.' }, { tirar: 'Vai pensar' }],
    cooldown: 720,
    pairs: ['vai-pensar'],
  }),
  x1('objecao', 'troca', 'Pergunta de troca e defeito', 'O cliente escreve "posso trocar", "defeito", "não servir"', 'Regra clara antes da compra diminui o medo e evita discussão depois.', {
    trigger: { type: 'keyword', words: ['posso trocar', 'como funciona a troca', 'faz troca', 'e se não servir', 'se vier com defeito', 'veio com defeito'] },
    fields: [F.troca],
    actions: [{ msg: 'A troca funciona assim: <troca>.\n\nSe for sobre um pedido que você já recebeu, me manda uma foto da peça que eu vejo agora.', wait: [8, 'seconds'] }],
    quiet: false,
    cooldown: 72,
  }),
  // Pagamento
  x1('pagamento', 'como-pagar', 'Pedido fechado, falta pagar', 'O contato ganha a tag Aguardando pagamento', 'Avisar o acréscimo do cartão antes evita o "pensei que era o mesmo valor" na hora de pagar.', {
    trigger: { type: 'tag_added', tag: 'Aguardando pagamento' },
    fields: [F.pagamento],
    actions: [{ msg: 'Pedido anotado, {primeiro_nome}! Você pode pagar assim: <pagamento>.\n\nQual prefere? Confirma também os tamanhos e as cores antes, para sair tudo certo.' }],
    cooldown: 72,
  }),
  x1('pagamento', 'pecas-separadas', 'Peças separadas, antes do Pix', 'O contato ganha a tag Pedido separado', 'Ver as próprias peças na mesa tira o medo de pagar para quem não conhece. Grave o vídeo do pedido e mande logo depois desta mensagem.', {
    trigger: { type: 'tag_added', tag: 'Pedido separado' },
    fields: [F.pagamento],
    actions: [{ msg: '{primeiro_nome}, seu pedido está separado. Vou te mandar um vídeo das peças para você conferir cor e tamanho.\n\nEstando tudo certo, o pagamento pode ser assim: <pagamento>. Qual você prefere?' }],
    cooldown: 24,
  }),
  x1('pagamento', 'lembrar-pagamento', 'Lembrete de pagamento', '1 dia sem resposta, com a tag Aguardando pagamento', 'Pergunta se deu problema em vez de cobrar. Muita gente parou porque o cartão não passou ou o Pix venceu.', {
    trigger: { type: 'no_reply', hours: DAY },
    conditions: [{ tem: 'Aguardando pagamento' }],
    actions: [{ msg: '{primeiro_nome}, deu algum problema no pagamento? Se quiser trocar a forma de pagar ou mudar alguma peça, eu ajusto por aqui.' }],
    cooldown: 168,
    pairs: ['como-pagar'],
  }),
  x1('pagamento', 'paga-amanha', 'Combinou de pagar amanhã', 'O contato ganha a tag Paga amanhã', 'Cliente que marca o dia e não recebe retorno compra de outro. O lembrete sai sozinho 1 dia depois, no tom do que foi combinado.', {
    trigger: { type: 'tag_added', tag: 'Paga amanhã' },
    actions: [{ msg: 'Oi, {primeiro_nome}! Passando como a gente combinou ontem. Posso te mandar os dados para o pagamento do seu pedido?', wait: [24, 'hours'] }, { tirar: 'Paga amanhã' }],
    cooldown: 24,
  }),
  x1('pagamento', 'avisou-que-pagou', 'Cliente avisou que pagou', 'O cliente escreve "paguei", "fiz o pix", "comprovante"', 'Depois de pagar, o silêncio assusta. Responde na hora sem confirmar o que ninguém conferiu ainda.', {
    trigger: { type: 'keyword', words: ['paguei', 'fiz o pix', 'pix feito', 'segue o comprovante', 'comprovante', 'pagamento feito', 'transferi'] },
    actions: [{ msg: 'Recebi seu aviso! Vou conferir o pagamento e te confirmo por aqui.\n\nEnquanto isso, me manda nome completo, CPF ou CNPJ e endereço com CEP para o envio.', wait: [4, 'seconds'] }, { tirar: 'Aguardando pagamento' }, { por: 'Conferir pagamento' }],
    quiet: false,
    cooldown: 24,
  }),
  // Pós-venda
  x1('pos', 'obrigado', 'Venda feita', 'A conversa entra na etapa de venda', 'Diz o que acontece agora. É a pergunta que mais chega depois do pagamento.', {
    trigger: { type: 'stage_change', stage: 'venda' },
    fields: [F.envio],
    actions: [{ msg: 'Obrigado pela compra, {primeiro_nome}! Agora vou separar e conferir seu pedido. O envio é assim: <envio>.\n\nTe aviso aqui assim que sair.' }, { por: 'Cliente' }],
    cooldown: 72,
  }),
  x1('pos', 'saiu', 'Pedido enviado', 'O contato ganha a tag Pedido enviado', 'Avisar antes de perguntarem corta as mensagens de "cadê meu pedido".', {
    trigger: { type: 'tag_added', tag: 'Pedido enviado' },
    actions: [{ msg: '{primeiro_nome}, seu pedido saiu! Já te passo o rastreio por aqui. Quando chegar, abre com calma e confere as peças. Se faltar alguma coisa, me chama.' }],
    cooldown: 24,
  }),
  x1('pos', 'rastreio', 'Perguntou do rastreio', 'O cliente escreve "rastreio", "já postou" ou "cadê meu pedido"', 'É a pergunta que mais aparece depois do pagamento. Responder na hora acalma, mesmo que o código venha depois.', {
    trigger: { type: 'keyword', words: ['rastreio', 'rastreamento', 'já postou', 'já enviou', 'já foi enviado', 'cadê meu pedido', 'meu pedido já saiu'] },
    fields: [F.envio],
    actions: [{ msg: 'Já vou olhar o seu pedido e te passo o rastreio.\n\nSó para lembrar, o envio funciona assim: <envio>. Depois de postado, o código pode demorar um pouco para atualizar.', wait: [6, 'seconds'] }, { por: 'Quer rastreio' }],
    quiet: false,
    cooldown: 24,
  }),
  x1('pos', 'chegou', 'Pedido entregue', 'O contato ganha a tag Pedido entregue', 'Uma pergunta que dá para responder em uma palavra. Se deu problema, você descobre antes da reclamação.', {
    trigger: { type: 'tag_added', tag: 'Pedido entregue' },
    actions: [{ msg: 'Oi, {primeiro_nome}! Chegou tudo certo com o seu pedido? As <pecas> eram como você esperava?', wait: [3, 'hours'] }],
    cooldown: 72,
  }),
  x1('pos', 'pedir-prova', 'Pedir foto ou depoimento', 'O contato ganha a tag Cliente satisfeito', 'Pede a autorização junto. É daqui que sai a prova social verdadeira dos seus vídeos.', {
    trigger: { type: 'tag_added', tag: 'Cliente satisfeito' },
    actions: [{ msg: 'Que bom que você gostou, {primeiro_nome}! Você me mandaria uma foto ou um vídeo curto com as <pecas>?\n\nE posso mostrar nas nossas redes? Se preferir, eu não coloco seu nome.' }],
    cooldown: 720,
  }),
  // Recompra
  x1('recompra', 'repor', 'Hora de repor', '20 dias sem conversa, com a tag Cliente', 'Pergunta o que vendeu, não se quer comprar. A resposta já é o próximo pedido.', {
    trigger: { type: 'no_reply', hours: 20 * DAY },
    conditions: [{ tem: 'Cliente' }],
    actions: [{ msg: 'Oi, {primeiro_nome}! Como saíram as <pecas> do último pedido? Me conta qual foi primeiro que eu vejo se ainda tenho para você repor.' }],
    cooldown: 720,
  }),
  x1('recompra', 'anotar-reposicao', 'Avisar quando chegar', 'O contato ganha a tag Avisar reposição', 'Sem o tamanho agora não quer dizer venda perdida. Deixa combinado o que avisar.', {
    trigger: { type: 'tag_added', tag: 'Avisar reposição' },
    actions: [{ msg: 'Anotei, {primeiro_nome}. Quando chegar, eu te aviso por aqui antes de colocar no grupo. Me confirma só a cor e o tamanho que você quer?' }],
    cooldown: 24,
  }),
  x1('recompra', 'reposicao-chegou', 'Chegou o que ele pediu', 'O contato ganha a tag Reposição chegou', 'Vai só para quem pediu para ser avisado. É a mensagem que menos parece propaganda.', {
    trigger: { type: 'tag_added', tag: 'Reposição chegou' },
    fields: [F.novidade],
    actions: [{ msg: '{primeiro_nome}, lembra que você pediu para eu avisar? Chegou: <novidade>.\n\nQuer que eu separe a sua?' }, { tirar: 'Avisar reposição' }],
    cooldown: 24,
    pairs: ['anotar-reposicao'],
  }),
]

const ADS = [
  ad('veio-do-anuncio', 'Chegou pelo anúncio', 'Conversa nova com a frase pronta do anúncio', 'Quem veio do anúncio não conhece a loja. A resposta diz o que ele vai receber e faz uma pergunta só.', {
    trigger: { type: 'new_conversation' },
    conditions: [{ words: ['<frase>'] }],
    fields: [F.frase, F.condicao],
    actions: [{ msg: 'Oi, {primeiro_nome}! Que bom que o anúncio chegou até você. Já vou te mandar <condicao>.\n\nSó me diz antes: <uso>', wait: [4, 'seconds'] }, { por: 'Veio do anúncio' }],
    quiet: false,
    instead: 'boas-vindas',
  }),
  ad('palavra-do-video', 'Pediu pela palavra do vídeo', 'O cliente manda só a palavra combinada', 'Fecha a conta com o vídeo: ele pede a palavra e a resposta chega na hora com o que foi prometido.', {
    trigger: { type: 'keyword', words: ['<palavra>'], exact: true },
    fields: [F.palavra, F.condicao, F.link],
    actions: [{ msg: 'Oi, {primeiro_nome}! Aqui está <condicao>: <link>\n\nQual <peca> do vídeo chamou sua atenção?', wait: [3, 'seconds'] }, { por: 'Veio do anúncio' }],
    quiet: false,
    cooldown: 24,
  }),
  ad('anuncio-sumiu', 'Clicou no anúncio e sumiu', '2 horas sem resposta, com a tag Veio do anúncio', 'O lead de anúncio esfria rápido. No mesmo dia ele ainda lembra do vídeo.', {
    trigger: { type: 'no_reply', hours: 2 },
    conditions: [{ tem: 'Veio do anúncio' }, { naoTem: 'Anúncio: chamado' }],
    actions: [{ msg: '{primeiro_nome}, quer que eu te mostre a <peca> do anúncio de perto? Eu gravo um vídeo com <mostra>.' }, { por: 'Anúncio: chamado' }],
    cooldown: 168,
    pairs: ['veio-do-anuncio'],
  }),
  ad('anuncio-ultimo', 'Última chamada do anúncio', '2 dias sem resposta, depois da primeira chamada', 'Pede uma resposta de uma palavra e respeita quem não quer.', {
    trigger: { type: 'no_reply', hours: 2 * DAY },
    conditions: [{ tem: 'Anúncio: chamado' }, { naoTem: 'Anúncio: encerrado' }],
    actions: [{ msg: 'Oi, {primeiro_nome}. Ainda está procurando <pecas>? Se sim, me responde "sim" que eu continuo daqui. Se já resolveu, tudo bem também.' }, { por: 'Anúncio: encerrado' }],
    cooldown: 720,
    pairs: ['anuncio-sumiu'],
  }),
  ad('anuncio-respondeu', 'Lead do anúncio respondeu', 'Responde com a tag de chamada do anúncio', 'Limpa as tags da cadência e põe a conversa na sua frente, para um humano assumir quente.', {
    trigger: { type: 'contact_reply', tags: ['Anúncio: chamado', 'Anúncio: encerrado'] },
    actions: [{ por: 'Voltou a falar' }, { mover: 'negociando' }],
    quiet: false,
    cooldown: 0,
    pairs: ['anuncio-sumiu'],
  }),
  ad('anuncio-revenda', 'Anúncio para lojista', 'Conversa nova com a frase do anúncio de atacado', 'Coloca o pedido mínimo na primeira resposta. Filtra quem quer uma peça e ganha a confiança de quem revende.', {
    trigger: { type: 'new_conversation' },
    conditions: [{ words: ['<frase>'] }],
    fields: [{ ...F.frase, example: 'quero revender' }, F.minimo, F.link],
    actions: [{ msg: 'Oi, {primeiro_nome}! Para revenda, o pedido mínimo é: <minimo>.\n\nO catálogo está aqui: <link>\n\nVocê já tem loja ou está começando agora?', wait: [4, 'seconds'] }, { por: 'Veio do anúncio' }, { por: 'Revenda' }],
    quiet: false,
    instead: 'boas-vindas',
  }),
]

const SAFETY = {
  goal: 'x1',
  step: 'chegada',
  id: 'pediu-para-parar',
  name: 'Pediu para parar',
  when: 'O cliente responde só "parar", "sair" ou "não quero mais"',
  why: 'Respeita quem não quer mais mensagem e protege seu número de denúncia. Ligue este antes de qualquer cobrança.',
  trigger: { type: 'keyword', words: ['parar', 'pare', 'sair', 'não quero mais', 'nao quero mais', 'não tenho interesse', 'me tira da lista', 'para de mandar mensagem'], exact: true },
  actions: [{ msg: 'Tudo bem, não vou mais te mandar mensagem automática. Se precisar, é só chamar.' }, { por: 'Não chamar' }, { parar: true, wait: [1, 'minutes'] }],
  quiet: false,
  keepGoing: true,
  cooldown: 24,
}

/** Todo fluxo da biblioteca. */
export const FLOWS = [...X1, SAFETY, ...ADS]

const g = (id, name, when, why, text, fields = [], extra = {}) => ({ goal: 'grupo', id, name, when, why, text, fields, ...extra })
const f = (id, label, example) => ({ id, label, example })

/** Textos para grupos. Viram modelo de mensagem; quem escolhe grupo e horário é a pessoa. */
export const GROUP_POSTS = [
  g('novidade', 'Chegou novidade', 'No dia em que a peça entra no estoque', 'Diz o que chegou e pede uma palavra. Quem responde já levantou a mão.', 'Acabou de entrar: <novidade>.\n\nVou postar <mostra> aqui embaixo.\n\nQuem quer preço e tamanhos responde *<palavra>* no meu privado.', [F.novidade, F.palavra]),
  g('oferta', 'Oferta com condição clara', 'De manhã, uma vez por semana', 'Preço, quantidade e validade na mesma mensagem. Sem isso, o grupo vira fila de perguntas.', '*<novidade>*\n\nPreço: <preco>\nVale até: <validade>\n\nPara separar, me chama no privado com cor e tamanho.', [F.novidade, F.preco, f('validade', 'Até quando vale de verdade', 'sexta, 18h')]),
  g('enquete', 'O grupo escolhe', 'No começo da semana, antes de repor', 'Todo mundo tem opinião e responder é fácil. Você ainda descobre o que comprar.', 'Vou repor essa semana e quero ouvir vocês.\n\n1. <opcao1>\n2. <opcao2>\n\nResponde com o número. O mais votado vem primeiro.', [f('opcao1', 'Primeira opção', 'cores claras'), f('opcao2', 'Segunda opção', 'cores escuras')]),
  g('bastidor', 'Pedido saindo', 'No fim da tarde, com foto da separação', 'Pedido real saindo é a prova que o grupo entende sem você dizer que é confiável. Cubra nome e endereço.', 'Separando os pedidos de hoje. Esse aqui vai para <destino>.\n\nAntes de fechar a caixa eu confiro cor, tamanho e quantidade.\n\nQuer que o próximo seja o seu? Me chama no privado.', [f('destino', 'Cidade ou estado do pedido', 'interior de Minas')]),
  g('duvida', 'A dúvida da semana', 'No meio da semana, sem vender nada', 'A pergunta que uma pessoa fez no privado, dez tiveram e não perguntaram.', 'Me perguntaram essa semana: *<pergunta>*\n\n<resposta>\n\nTem outra dúvida sobre as <pecas>? Pergunta aqui que eu respondo para todo mundo.', [f('pergunta', 'Pergunta que um cliente fez', 'essa malha fica transparente?'), f('resposta', 'Sua resposta', 'A branca eu mostro no vídeo contra a luz.')]),
  g('de-perto', 'A peça de perto', 'Junto de um vídeo de até 30 segundos', 'Foto todo mundo tem. Mostrar o que a foto esconde é o motivo de assistir.', 'Olha de perto antes de escolher: nesse vídeo eu mostro <mostra>.\n\nTecido: <tecido>\nTamanhos: <tamanhos>\n\nFicou alguma dúvida? Pergunta aqui.', [F.tecido, f('tamanhos', 'Tamanhos disponíveis', 'P ao GG')]),
  g('sugestao', 'Pedido pronto para copiar', 'Quando o grupo tem muita gente começando', 'Quem está começando trava na escolha. Um pedido montado resolve, e quem já compra ajusta.', 'Quer revender e não sabe por onde começar? Eu montaria assim:\n\n<sugestao>\n\nTotal: <total>\n\nQuer igual ou quer trocar alguma coisa? Me chama no privado.', [f('sugestao', 'O pedido montado', '2 pretas M, 2 brancas G, 2 off white GG'), f('total', 'Total desse pedido', 'R$ 239,40 mais o frete')]),
  g('reposicao', 'Voltou o que tinha acabado', 'Na hora em que a reposição chega', 'Quem ficou sem da outra vez decide rápido.', 'Voltou: *<novidade>*.\n\nQuem tinha me pedido já está avisado. O restante eu separo por ordem de mensagem no privado.', [F.novidade]),
  g('grade-final', 'O que sobrou de cada tamanho', 'Quando restam poucas peças de verdade', 'Mostrar o número real convence mais que escrever "últimas peças". Só use com a contagem certa.', 'Contei agora o que ainda tem de *<novidade>*:\n\n<contagem>\n\nEssa cor não tem reposição marcada. Quer alguma? Me manda o tamanho no privado.', [F.novidade, f('contagem', 'Contagem real por tamanho', 'M: 4, G: 2, GG: 1')]),
  g('recesso', 'Aviso de recesso ou feriado', 'Uma semana antes', 'Data clara evita cobrança e adianta quem ia deixar para depois.', 'Aviso de calendário: a gente para de <inicio> a <fim>.\n\nPedido pago até <limite> ainda sai antes. Depois disso, só na volta.\n\nPrecisa repor? Me chama hoje.', [f('inicio', 'Primeiro dia parado', '24 de dezembro'), f('fim', 'Último dia parado', '4 de janeiro'), f('limite', 'Último dia para pagar', '20 de dezembro, 12h')]),
  g('regras', 'Boas-vindas e regras do grupo', 'Na descrição, e quando entra muita gente', 'Quem sabe o que vai receber fica. Quem não quer sai sem denunciar.', 'Bem-vindo ao grupo da <loja>!\n\nAqui você recebe novidade, reposição e oferta de <pecas>.\n\nPedido mínimo: <minimo>\nCatálogo: <link>\nPedidos e dúvidas de preço: no privado.\n\nSe não quiser mais receber, pode sair sem problema.', [f('loja', 'Nome da loja', 'Sua loja'), F.minimo, F.link]),
  g('humor', 'Mensagem leve', 'Sexta no fim do dia', 'Conversa sem venda faz o grupo responder, e a próxima oferta aparece para mais gente.', 'Pesquisa séria de sexta-feira:\n\nQuem aqui comprou <pecas> para revender e ficou com uma para si?\n\nPode confessar. Ninguém vai contar para o seu caixa.', []),
]

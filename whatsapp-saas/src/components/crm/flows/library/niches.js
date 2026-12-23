/**
 * O que muda na mensagem de um segmento para outro. Mesmos ids de backend/src/lib/roteiros/nichos.js.
 * uso: a primeira pergunta. mostra: o que dá segurança para quem compra sem tocar. medida: o que perguntar para acertar o tamanho.
 */
const n = (id, name, peca, pecas, uso, mostra, medida) => ({ id, name, peca, pecas, uso, mostra, medida })

export const NICHES = [
  n('camiseta-basica', 'Camisetas e básicos', 'camiseta', 'camisetas', 'É para revender, para estampar ou para usar?', 'a gola, o avesso e a malha contra a luz', 'a sua altura e o tamanho que você costuma usar'),
  n('streetwear', 'Streetwear', 'peça', 'peças', 'É para a sua loja, para a sua marca ou para usar?', 'o caimento no corpo, a malha e a estampa de perto', 'a sua altura e se você gosta mais solto ou mais justo'),
  n('moda-feminina', 'Moda feminina', 'peça', 'peças', 'É para revender ou para usar?', 'a peça no corpo, o forro e o tecido de perto', 'as medidas de busto, cintura e quadril'),
  n('fitness', 'Moda fitness', 'peça', 'peças', 'É para revender ou para treinar?', 'o agachamento, o cós e o tecido esticado', 'o número de calça que você usa e as medidas de cintura e quadril'),
  n('plus-size', 'Plus size', 'peça', 'peças', 'É para revender ou para usar? Qual numeração você procura?', 'a peça no corpo e as medidas na fita', 'as medidas de busto, cintura e quadril'),
  n('infantil', 'Infantil', 'conjunto', 'conjuntos', 'É para revender ou para alguma criança da família?', 'o avesso, a gola e o elástico de perto', 'a idade, a altura e o peso da criança'),
  n('jeans', 'Jeans', 'calça', 'calças', 'É para revender ou para usar?', 'o cós, a lavagem e a calça no corpo', 'o número que você usa e as medidas de cintura e quadril'),
  n('praia', 'Moda praia', 'peça', 'peças', 'É para revender ou para usar?', 'o forro, a regulagem e a peça molhada', 'as medidas de busto e quadril'),
  n('intima', 'Moda íntima', 'peça', 'peças', 'É para revender ou para usar?', 'a costura, o elástico e o forro de perto', 'as medidas de busto, tórax e quadril'),
  n('pijama', 'Pijamas', 'pijama', 'pijamas', 'É para revender, para presente ou para usar?', 'o tecido, o elástico e o acabamento', 'o tamanho de blusa e de calça que a pessoa usa'),
  n('evangelica', 'Moda modesta', 'peça', 'peças', 'É para revender ou para usar?', 'o comprimento no corpo, o forro e a manga', 'a sua altura e as medidas de busto, cintura e quadril'),
  n('social', 'Social e alfaiataria', 'peça', 'peças', 'É para revender ou para uma data especial?', 'o ombro, o forro e o caimento', 'a sua altura e o tamanho de camisa e calça que você usa'),
  n('uniformes', 'Uniformes e personalizados', 'peça', 'peças', 'É para empresa, evento, igreja ou time?', 'o bordado e a estampa de perto, em uma peça pronta', 'quantas pessoas são e quantas usam cada tamanho'),
  n('calcados', 'Calçados', 'par', 'pares', 'É para revender ou para usar?', 'a sola, a palmilha e o par no pé', 'o número que você usa e o comprimento do pé em centímetros'),
  n('bolsas', 'Bolsas e acessórios', 'peça', 'peças', 'É para revender, para presente ou para usar?', 'o interior, o zíper e o tamanho no ombro', 'o que você precisa carregar no dia a dia'),
  n('semijoias', 'Semijoias', 'peça', 'peças', 'É para revender, para presente ou para usar?', 'o brilho, o fecho e a peça no corpo', 'se você prefere peça delicada ou maior'),
  n('tecidos', 'Malhas, tecidos e cama', 'produto', 'produtos', 'É para confecção, para costurar em casa ou para a casa?', 'a trama, o caimento e a medida na régua', 'a medida que você precisa e o que vai fazer com ele'),
  n('country', 'Country', 'peça', 'peças', 'É para revender ou para usar?', 'o bordado, a costura e a peça no corpo', 'a sua altura e o número que você usa'),
  n('inverno', 'Tricô e inverno', 'peça', 'peças', 'É para revender ou para usar?', 'o ponto, o punho e o toque do tecido', 'o tamanho que você usa e se gosta mais solto'),
  n('marca-propria', 'Marca própria', 'peça', 'peças', 'Você já tem a marca ou está começando agora?', 'a peça piloto, a etiqueta e o acabamento', 'quantos modelos e quantas peças de cada um você imagina'),
]
export const nicheById = (id) => NICHES.find((x) => x.id === id) || NICHES[0]
